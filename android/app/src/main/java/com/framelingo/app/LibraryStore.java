package com.framelingo.app;

import android.content.ContentResolver;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.UriPermission;
import android.database.Cursor;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.zip.CRC32;

/**
 * 文件夹库：保存用户通过 SAF 选定的视频文件夹与笔记文件夹，
 * 负责递归扫描视频/字幕，以及把笔记 Markdown 写入笔记文件夹。
 */
public class LibraryStore {
    private static final String PREFS = "fl_library";
    private static final String K_VIDEO_TREE = "video_tree";
    private static final String K_VIDEO_NAME = "video_name";
    private static final String K_NOTES_TREE = "notes_tree";
    private static final String K_NOTES_NAME = "notes_name";
    private static final String K_OBSIDIAN_TREE = "obsidian_tree";
    private static final String K_OBSIDIAN_NAME = "obsidian_name";
    private static final String K_NOTE_FILES = "note_files";
    private static final String K_NOTE_FOLDERS = "note_folders";
    private static final String K_SCAN_VIDEOS = "scan_videos";
    private static final String K_SCAN_AT = "scan_at";
    private static final String K_SCAN_ERROR = "scan_error";
    private static final String K_SERVER_PORT = "server_port";

    private static final int MAX_DEPTH = 5;
    private static final int MAX_SUBTITLE_BYTES = 384 * 1024;
    private static final int MAX_FOLDER_SUBS = 24;

    public static final Set<String> VIDEO_EXTS = new HashSet<>(Arrays.asList(
            "mp4", "m4v", "webm", "mov", "mkv", "avi", "ogv", "ogg", "ts", "m2ts", "flv", "3gp", "mpg", "mpeg"));
    private static final Set<String> SUB_EXTS = new HashSet<>(Arrays.asList("srt", "vtt"));
    private static final Set<String> SKIP_DIRS = new HashSet<>(Arrays.asList(
            "android", "lost.dir", "tmp", "thumbnails", ".thumbnails"));

    public static class VideoItem {
        public String id;
        public String name;
        public String uri;
        public String mime;
        public long size;
        public long lastModified;
        public String folderName;
        public String subName;
        public String subText;
        public List<SubtitleInfo> subtitles = new ArrayList<>();
    }

    public static class SubtitleInfo {
        public String name;
        public String uri;
    }

    private static class DocEntry {
        String docId;
        String name;
        String mime;
        String uri;
        long size;
        long lastModified;
        String folder;
        String folderName;
    }

    private final Context ctx;
    private final ContentResolver resolver;
    private final SharedPreferences prefs;
    private final Object lock = new Object();
    private final Map<String, VideoItem> videoIndex = new HashMap<>();
    private final AtomicBoolean scanning = new AtomicBoolean(false);
    private volatile long lastScanAt = 0;
    private volatile String lastScanError = "";

    public LibraryStore(Context context) {
        this.ctx = context.getApplicationContext();
        this.resolver = ctx.getContentResolver();
        this.prefs = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        lastScanAt = prefs.getLong(K_SCAN_AT, 0);
        lastScanError = prefs.getString(K_SCAN_ERROR, "");
    }

    // ---------------- 文件夹 URI 与权限 ----------------

    private Uri parseUri(String s) {
        if (s == null || s.isEmpty()) return null;
        try { return Uri.parse(s); } catch (Exception e) { return null; }
    }

    public Uri getVideoTree() { return parseUri(prefs.getString(K_VIDEO_TREE, "")); }
    public Uri getNotesTree() { return parseUri(prefs.getString(K_NOTES_TREE, "")); }
    public Uri getObsidianTree() { return parseUri(prefs.getString(K_OBSIDIAN_TREE, "")); }

    /** 本机回环服务的固定端口：端口稳定才能让 WebView 的 localStorage / IndexedDB 保持同一来源。 */
    public int getServerPort() {
        return prefs.getInt(K_SERVER_PORT, 0);
    }

    public void setServerPort(int port) {
        prefs.edit().putInt(K_SERVER_PORT, port).apply();
    }

    private boolean hasPermission(Uri tree, boolean needWrite) {
        if (tree == null) return false;
        try {
            for (UriPermission p : resolver.getPersistedUriPermissions()) {
                if (p.getUri().toString().equals(tree.toString()) && p.isReadPermission()
                        && (!needWrite || p.isWritePermission())) {
                    return true;
                }
            }
        } catch (Exception ignored) { /* ignore */ }
        return false;
    }

    public void setVideoTree(Uri uri) {
        String name = queryDisplayName(uri, DocumentsContract.getTreeDocumentId(uri));
        prefs.edit()
                .putString(K_VIDEO_TREE, uri.toString())
                .putString(K_VIDEO_NAME, name == null || name.isEmpty() ? "视频文件夹" : name)
                .putLong(K_SCAN_AT, 0)
                .putString(K_SCAN_ERROR, "")
                .apply();
        synchronized (lock) {
            videoIndex.clear();
            prefs.edit().remove(K_SCAN_VIDEOS).apply();
            lastScanAt = 0;
            lastScanError = "";
        }
    }

    public void setNotesTree(Uri uri) {
        String name = queryDisplayName(uri, DocumentsContract.getTreeDocumentId(uri));
        // 换了新的笔记文件夹：旧映射不再适用，让笔记在下次保存时重新写入新目录
        prefs.edit()
                .putString(K_NOTES_TREE, uri.toString())
                .putString(K_NOTES_NAME, name == null || name.isEmpty() ? "笔记文件夹" : name)
                .putString(K_NOTE_FILES, "{}")
                .apply();
    }

    public void setObsidianTree(Uri uri) {
        String name = queryDisplayName(uri, DocumentsContract.getTreeDocumentId(uri));
        prefs.edit()
                .putString(K_OBSIDIAN_TREE, uri.toString())
                .putString(K_OBSIDIAN_NAME, name == null || name.isEmpty() ? "Obsidian 文件夹" : name)
                .apply();
    }

    public JSONObject currentLibrary() {
        JSONObject o = new JSONObject();
        try {
            Uri vTree = getVideoTree();
            Uri nTree = getNotesTree();
            Uri oTree = getObsidianTree();
            boolean vOk = vTree != null && hasPermission(vTree, false);
            boolean nOk = nTree != null && hasPermission(nTree, true);
            boolean oOk = oTree != null && hasPermission(oTree, true);
            o.put("native", true);
            o.put("hasVideoFolder", vOk);
            o.put("videoFolderName", prefs.getString(K_VIDEO_NAME, ""));
            o.put("videoPermissionLost", vTree != null && !vOk);
            o.put("hasNotesFolder", nOk);
            o.put("notesFolderName", prefs.getString(K_NOTES_NAME, ""));
            o.put("notesPermissionLost", nTree != null && !nOk);
            o.put("hasObsidianFolder", oOk);
            o.put("obsidianFolderName", prefs.getString(K_OBSIDIAN_NAME, ""));
            o.put("obsidianPermissionLost", oTree != null && !oOk);
            o.put("scanning", scanning.get());
            o.put("scannedAt", lastScanAt);
            o.put("error", lastScanError == null ? "" : lastScanError);
            JSONArray arr;
            synchronized (lock) {
                String cached = prefs.getString(K_SCAN_VIDEOS, "[]");
                try { arr = new JSONArray(cached); } catch (Exception e) { arr = new JSONArray(); }
            }
            o.put("videos", arr);
        } catch (Exception e) {
            try { o.put("error", String.valueOf(e.getMessage())); } catch (Exception ignored) { /* ignore */ }
        }
        return o;
    }

    public VideoItem findVideo(String id) {
        if (id == null) return null;
        synchronized (lock) {
            return videoIndex.get(id);
        }
    }

    // ---------------- 扫描 ----------------

    public String rescan() {
        if (!scanning.compareAndSet(false, true)) return currentLibrary().toString();
        try {
            Uri tree = getVideoTree();
            List<DocEntry> videos = new ArrayList<>();
            List<DocEntry> subs = new ArrayList<>();
            Map<String, VideoItem> fresh = new HashMap<>();
            if (tree == null) {
                lastScanError = "";
            } else if (!hasPermission(tree, false)) {
                lastScanError = "视频文件夹的读取权限已失效，请重新选择文件夹";
            } else {
                try {
                    String rootId = DocumentsContract.getTreeDocumentId(tree);
                    String rootName = prefs.getString(K_VIDEO_NAME, "");
                    if (rootName == null) rootName = "";
                    collect(tree, rootId, rootName, 0, videos, subs);
                    Collections.sort(videos, (a, b) -> a.name.compareToIgnoreCase(b.name));
                    Collections.sort(subs, (a, b) -> a.name.compareToIgnoreCase(b.name));
                    // 按视频所在文件夹分组字幕：打开视频时自动把同一文件夹里的全部字幕加入字幕选择
                    Map<String, List<DocEntry>> subsByFolder = new HashMap<>();
                    for (DocEntry s : subs) {
                        String key = s.folder == null ? "" : s.folder;
                        List<DocEntry> list = subsByFolder.get(key);
                        if (list == null) { list = new ArrayList<>(); subsByFolder.put(key, list); }
                        list.add(s);
                    }
                    JSONArray arr = new JSONArray();
                    Set<String> used = new HashSet<>();
                    for (DocEntry v : videos) {
                        VideoItem item = new VideoItem();
                        item.name = v.name;
                        item.uri = v.uri;
                        item.size = v.size;
                        item.lastModified = v.lastModified;
                        item.mime = mimeForVideo(v.name);
                        item.folderName = v.folderName == null ? "" : v.folderName;
                        item.id = uniqueId(v.docId, used);
                        List<DocEntry> candidates = folderSubtitlesFor(v.name, subsByFolder.get(v.folder == null ? "" : v.folder));
                        if (candidates.isEmpty()) {
                            DocEntry fallback = matchSubtitle(v.name, subs);
                            if (fallback != null) candidates.add(fallback);
                        }
                        JSONArray subNames = new JSONArray();
                        for (DocEntry s : candidates) {
                            SubtitleInfo info = new SubtitleInfo();
                            info.name = s.name;
                            info.uri = s.uri;
                            item.subtitles.add(info);
                            subNames.put(s.name);
                        }
                        if (!candidates.isEmpty()) {
                            DocEntry primary = candidates.get(0);
                            item.subName = primary.name;
                            item.subText = readText(Uri.parse(primary.uri), MAX_SUBTITLE_BYTES);
                        }
                        fresh.put(item.id, item);
                        JSONObject vo = new JSONObject();
                        vo.put("id", item.id);
                        vo.put("name", item.name);
                        vo.put("size", item.size);
                        vo.put("mime", item.mime);
                        vo.put("lastModified", item.lastModified);
                        vo.put("url", "/saf-video/" + item.id);
                        vo.put("folderName", item.folderName);
                        vo.put("subName", item.subName == null ? "" : item.subName);
                        vo.put("subText", item.subText == null ? "" : item.subText);
                        vo.put("subs", subNames);
                        arr.put(vo);
                    }
                    synchronized (lock) {
                        videoIndex.clear();
                        videoIndex.putAll(fresh);
                        prefs.edit().putString(K_SCAN_VIDEOS, arr.toString()).apply();
                    }
                    lastScanError = "";
                    lastScanAt = System.currentTimeMillis();
                    prefs.edit().putLong(K_SCAN_AT, lastScanAt).putString(K_SCAN_ERROR, "").apply();
                } catch (SecurityException se) {
                    lastScanError = "无法读取视频文件夹（权限可能已失效），请重新选择文件夹";
                } catch (Exception e) {
                    lastScanError = "扫描视频文件夹失败：" + (e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage());
                }
            }
            if (!lastScanError.isEmpty()) {
                prefs.edit().putString(K_SCAN_ERROR, lastScanError).apply();
            }
        } finally {
            scanning.set(false);
        }
        return currentLibrary().toString();
    }

    private String uniqueId(String docId, Set<String> used) {
        CRC32 crc = new CRC32();
        crc.update(docId.getBytes(StandardCharsets.UTF_8));
        String base = "v" + Long.toHexString(crc.getValue());
        String id = base;
        int n = 1;
        while (!used.add(id)) { id = base + "-" + (n++); }
        return id;
    }

    private void collect(Uri tree, String parentDocId, String parentFolderName, int depth, List<DocEntry> videos, List<DocEntry> subs) {
        if (depth > MAX_DEPTH) return;
        Uri childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(tree, parentDocId);
        String[] projection = new String[]{
                DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                DocumentsContract.Document.COLUMN_MIME_TYPE,
                DocumentsContract.Document.COLUMN_SIZE,
                DocumentsContract.Document.COLUMN_LAST_MODIFIED
        };
        Cursor c = null;
        try {
            c = resolver.query(childrenUri, projection, null, null, null);
            if (c == null) return;
            while (c.moveToNext()) {
                String docId = c.getString(0);
                String name = c.getString(1);
                String mime = c.getString(2);
                long size = c.isNull(3) ? 0 : c.getLong(3);
                long modified = c.isNull(4) ? 0 : c.getLong(4);
                if (docId == null || name == null) continue;
                if (name.startsWith(".")) continue;
                if (DocumentsContract.Document.MIME_TYPE_DIR.equals(mime)) {
                    if (depth < MAX_DEPTH && !SKIP_DIRS.contains(name.toLowerCase(Locale.ROOT))) {
                        collect(tree, docId, name, depth + 1, videos, subs);
                    }
                    continue;
                }
                String ext = extOf(name);
                if (!VIDEO_EXTS.contains(ext) && !SUB_EXTS.contains(ext)) continue;
                DocEntry e = new DocEntry();
                e.docId = docId;
                e.name = name;
                e.mime = mime;
                e.size = size;
                e.lastModified = modified;
                e.folder = parentDocId;
                e.folderName = parentFolderName == null ? "" : parentFolderName;
                e.uri = DocumentsContract.buildDocumentUriUsingTree(tree, docId).toString();
                if (VIDEO_EXTS.contains(ext)) videos.add(e);
                else subs.add(e);
            }
        } catch (Exception ignored) {
            // 单个子目录读取失败不影响其它目录
        } finally {
            if (c != null) { try { c.close(); } catch (Exception ignored) { /* ignore */ } }
        }
    }

    private int subtitleRank(String videoName, String subName) {
        String stem = baseName(videoName).toLowerCase(Locale.ROOT);
        String s = subName.toLowerCase(Locale.ROOT);
        String base = baseName(s);
        int group = 2;
        if (base.equals(stem)) group = 0;
        else if (s.startsWith(stem + ".") || s.startsWith(stem + "_") || s.startsWith(stem + "-") || s.startsWith(stem + " ")) group = 1;
        return group * 2 + (extOf(s).equals("srt") ? 0 : 1);
    }

    /** 同一个文件夹里的全部字幕：同名优先（srt 优先于 vtt）→ 同系列前缀 → 其它，最多 MAX_FOLDER_SUBS 个。 */
    private List<DocEntry> folderSubtitlesFor(String videoName, List<DocEntry> folderSubs) {
        List<DocEntry> list = new ArrayList<>();
        if (folderSubs != null) {
            for (DocEntry s : folderSubs) if (s != null && s.name != null && !s.name.startsWith(".")) list.add(s);
        }
        Collections.sort(list, (a, b) -> {
            int ra = subtitleRank(videoName, a.name);
            int rb = subtitleRank(videoName, b.name);
            if (ra != rb) return ra - rb;
            int c = a.name.compareToIgnoreCase(b.name);
            return c != 0 ? c : a.name.compareTo(b.name);
        });
        if (list.size() > MAX_FOLDER_SUBS) return new ArrayList<>(list.subList(0, MAX_FOLDER_SUBS));
        return list;
    }

    /** 读取某个视频所在文件夹里的全部字幕文本（供 JS 加入「字幕来源」选择）。 */
    public String videoSubtitles(String id) {
        JSONObject out = new JSONObject();
        try {
            VideoItem v = findVideo(id);
            if (v == null) {
                out.put("ok", false);
                out.put("error", "视频不存在或文件夹已变化，请重新扫描");
                return out.toString();
            }
            JSONArray arr = new JSONArray();
            if (v.subtitles != null && !v.subtitles.isEmpty()) {
                for (SubtitleInfo info : v.subtitles) {
                    if (info == null || info.name == null || info.uri == null) continue;
                    String text = readText(Uri.parse(info.uri), MAX_SUBTITLE_BYTES);
                    if (text == null) text = "";
                    if (text.isEmpty() && v.subName != null && info.name.equals(v.subName) && v.subText != null) text = v.subText;
                    JSONObject so = new JSONObject();
                    so.put("name", info.name);
                    so.put("text", text);
                    arr.put(so);
                }
            } else if (v.subName != null && !v.subName.isEmpty()) {
                JSONObject so = new JSONObject();
                so.put("name", v.subName);
                so.put("text", v.subText == null ? "" : v.subText);
                arr.put(so);
            }
            out.put("ok", true);
            out.put("subs", arr);
        } catch (Exception e) {
            try { out.put("ok", false); out.put("error", e.getMessage() == null ? "读取字幕失败" : e.getMessage()); } catch (Exception ignored) { /* ignore */ }
        }
        return out.toString();
    }

    private DocEntry matchSubtitle(String videoName, List<DocEntry> subs) {
        String stem = baseName(videoName).toLowerCase(Locale.ROOT);
        DocEntry best = null;
        for (DocEntry s : subs) {
            if (!baseName(s.name).toLowerCase(Locale.ROOT).equals(stem)) continue;
            if (best == null) { best = s; continue; }
            boolean sSrt = extOf(s.name).equals("srt");
            boolean bSrt = extOf(best.name).equals("srt");
            if (sSrt && !bSrt) best = s;
        }
        return best;
    }

    private String readText(Uri uri, int maxBytes) {
        InputStream in = null;
        try {
            in = resolver.openInputStream(uri);
            if (in == null) return "";
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int total = 0, n;
            while ((n = in.read(buf)) > 0) {
                int keep = Math.min(n, maxBytes - total);
                if (keep > 0) { bos.write(buf, 0, keep); total += keep; }
                if (total >= maxBytes) break;
            }
            String text = new String(bos.toByteArray(), StandardCharsets.UTF_8);
            if (!text.isEmpty() && text.charAt(0) == '\uFEFF') text = text.substring(1);
            return text;
        } catch (Exception e) {
            return "";
        } finally {
            if (in != null) { try { in.close(); } catch (Exception ignored) { /* ignore */ } }
        }
    }

    private String queryDisplayName(Uri uri, String fallbackDocId) {
        Cursor c = null;
        try {
            Uri docUri = uri;
            String treeId = null;
            try { treeId = DocumentsContract.getTreeDocumentId(uri); } catch (Exception ignored) { /* not a tree uri */ }
            if (treeId != null) docUri = DocumentsContract.buildDocumentUriUsingTree(uri, fallbackDocId != null ? fallbackDocId : treeId);
            c = resolver.query(docUri, new String[]{DocumentsContract.Document.COLUMN_DISPLAY_NAME}, null, null, null);
            if (c != null && c.moveToFirst()) {
                String n = c.getString(0);
                if (n != null && !n.isEmpty()) return n;
            }
        } catch (Exception ignored) { /* ignore */ } finally {
            if (c != null) { try { c.close(); } catch (Exception ignored) { /* ignore */ } }
        }
        String s = uri.toString();
        int idx = s.lastIndexOf("%3A");
        if (idx >= 0) {
            String tail = Uri.decode(s.substring(idx + 3));
            int slash = tail.lastIndexOf('/');
            return slash >= 0 ? tail.substring(slash + 1) : tail;
        }
        return "";
    }

    // ---------------- 写笔记到文件夹 ----------------

    private static JSONObject fail(String code, String message) {
        JSONObject o = new JSONObject();
        try { o.put("ok", false); o.put("code", code); o.put("error", message == null ? "" : message); } catch (Exception ignored) { /* ignore */ }
        return o;
    }

    public static String sanitizeFilename(String raw, String ext) {
        String name = raw == null ? "" : raw;
        if (name.toLowerCase(Locale.ROOT).endsWith(ext)) name = name.substring(0, name.length() - ext.length());
        name = name.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]+", " ").replaceAll("\\s+", " ").trim();
        while (name.startsWith(".")) name = name.substring(1).trim();
        if (name.length() > 56) name = name.substring(0, 56).trim();
        if (name.isEmpty()) name = "未命名笔记";
        return name + ext;
    }

    private Map<String, String> loadNoteMap() {
        Map<String, String> map = new HashMap<>();
        try {
            JSONObject o = new JSONObject(prefs.getString(K_NOTE_FILES, "{}"));
            Iterator<String> it = o.keys();
            while (it.hasNext()) { String k = it.next(); map.put(k, o.optString(k, "")); }
        } catch (Exception ignored) { /* ignore */ }
        return map;
    }

    private void saveNoteMap(Map<String, String> map) {
        JSONObject o = new JSONObject();
        try {
            for (Map.Entry<String, String> e : map.entrySet()) o.put(e.getKey(), e.getValue());
        } catch (Exception ignored) { /* ignore */ }
        prefs.edit().putString(K_NOTE_FILES, o.toString()).apply();
    }

    private boolean docExists(Uri uri) {
        Cursor c = null;
        try {
            c = resolver.query(uri, new String[]{DocumentsContract.Document.COLUMN_DOCUMENT_ID}, null, null, null);
            return c != null && c.moveToFirst();
        } catch (Exception e) {
            return false;
        } finally {
            if (c != null) { try { c.close(); } catch (Exception ignored) { /* ignore */ } }
        }
    }

    private String docName(Uri uri) {
        Cursor c = null;
        try {
            c = resolver.query(uri, new String[]{DocumentsContract.Document.COLUMN_DISPLAY_NAME}, null, null, null);
            if (c != null && c.moveToFirst()) return c.getString(0);
        } catch (Exception ignored) { /* ignore */ } finally {
            if (c != null) { try { c.close(); } catch (Exception ignored) { /* ignore */ } }
        }
        return null;
    }

    private void writeText(Uri uri, String text) throws Exception {
        writeBytes(uri, text.getBytes(StandardCharsets.UTF_8));
    }

    private void writeBytes(Uri uri, byte[] data) throws Exception {
        OutputStream os;
        try {
            os = resolver.openOutputStream(uri, "wt");
        } catch (Exception e) {
            os = resolver.openOutputStream(uri, "w");
        }
        if (os == null) throw new IllegalStateException("无法打开文件写入流");
        try {
            os.write(data == null ? new byte[0] : data);
            os.flush();
        } finally {
            try { os.close(); } catch (Exception ignored) { /* ignore */ }
        }
    }

    /** 树根目录（用户选定的笔记文件夹）文档 URI。 */
    private Uri rootDocUri(Uri tree) {
        return DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree));
    }

    /** 归类子文件夹名清理：去掉 SAF 不允许的字符，最长 48 字；空串表示根目录。 */
    public static String sanitizeFolderName(String raw) {
        String name = raw == null ? "" : raw;
        name = name.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]+", " ").replaceAll("\\s+", " ").trim();
        while (name.startsWith(".")) name = name.substring(1).trim();
        if (name.length() > 48) name = name.substring(0, 48).trim();
        return name;
    }

    private Map<String, String> loadFolderMap() {
        Map<String, String> map = new HashMap<>();
        try {
            JSONObject o = new JSONObject(prefs.getString(K_NOTE_FOLDERS, "{}"));
            Iterator<String> it = o.keys();
            while (it.hasNext()) { String k = it.next(); map.put(k, o.optString(k, "")); }
        } catch (Exception ignored) { /* ignore */ }
        return map;
    }

    private void saveFolderMap(Map<String, String> map) {
        JSONObject o = new JSONObject();
        try {
            for (Map.Entry<String, String> e : map.entrySet()) o.put(e.getKey(), e.getValue() == null ? "" : e.getValue());
        } catch (Exception ignored) { /* ignore */ }
        prefs.edit().putString(K_NOTE_FOLDERS, o.toString()).apply();
    }

    /** 在指定父目录下查找名为 name 的子项；wantDir=true 只匹配目录，否则只匹配文件或任意。 */
    private Uri findChild(Uri tree, Uri parent, String name, boolean wantDir) {
        Cursor c = null;
        try {
            String parentId = DocumentsContract.getDocumentId(parent);
            Uri children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, parentId);
            String[] projection = new String[]{
                    DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                    DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                    DocumentsContract.Document.COLUMN_MIME_TYPE
            };
            c = resolver.query(children, projection, null, null, null);
            if (c != null) {
                while (c.moveToNext()) {
                    String id = c.getString(0);
                    String dn = c.getString(1);
                    String mime = c.getString(2);
                    boolean isDir = DocumentsContract.Document.MIME_TYPE_DIR.equals(mime);
                    if (dn != null && dn.equals(name) && id != null && (!wantDir || isDir)) {
                        return DocumentsContract.buildDocumentUriUsingTree(tree, id);
                    }
                }
            }
        } catch (Exception ignored) { /* ignore */ } finally {
            if (c != null) { try { c.close(); } catch (Exception ignored) { /* ignore */ } }
        }
        return null;
    }

    /** 在笔记文件夹根目录下查找名为 name 的子文件夹；找不到返回 null。 */
    private Uri findChildFolder(Uri tree, String name) {
        return findChild(tree, rootDocUri(tree), name, true);
    }

    /** 取得（必要时创建）指定父目录下的子文件夹；创建失败返回 null。 */
    private Uri ensureChildFolder(Uri tree, Uri parent, String name) {
        Uri existing = findChild(tree, parent, name, true);
        if (existing != null) return existing;
        try {
            return DocumentsContract.createDocument(resolver, parent, DocumentsContract.Document.MIME_TYPE_DIR, name);
        } catch (Exception ignored) {
            return null;
        }
    }

    /** 取得（必要时创建）笔记文件夹根目录下的子文件夹；创建失败返回 null。 */
    private Uri ensureChildFolder(Uri tree, String name) {
        return ensureChildFolder(tree, rootDocUri(tree), name);
    }

    /** Obsidian 导入：按相对路径写入（自动创建多级目录，已存在文件覆盖写入）。 */
    public JSONObject writeObsidianFile(String relativePath, String mime, String base64) {
        synchronized (lock) {
            Uri tree = getObsidianTree();
            if (tree == null) return fail("no-folder", "还没有指定 Obsidian 文件夹");
            if (!hasPermission(tree, true)) return fail("permission", "Obsidian 文件夹的写入权限已失效，请重新选择文件夹");
            String rel = relativePath == null ? "" : relativePath.replace('\\', '/').replaceAll("^/+|/+$", "");
            String[] parts = rel.split("/");
            if (parts.length == 0) return fail("bad-path", "文件路径为空");
            for (String p : parts) {
                if (p == null || p.isEmpty() || p.equals(".") || p.equals("..")) return fail("bad-path", "文件路径不合法");
            }
            byte[] bytes;
            try {
                bytes = Base64.decode(base64 == null ? "" : base64, Base64.DEFAULT);
            } catch (Exception e) {
                return fail("bad-data", "文件内容无法解码");
            }
            if (bytes == null) bytes = new byte[0];
            try {
                Uri parent = rootDocUri(tree);
                for (int i = 0; i < parts.length - 1; i += 1) {
                    String seg = cleanObsidianSegment(parts[i], true);
                    if (seg.isEmpty()) return fail("bad-path", "文件夹名不合法");
                    Uri next = ensureChildFolder(tree, parent, seg);
                    if (next == null) return fail("create-failed", "无法创建子文件夹：" + seg);
                    parent = next;
                }
                String fileName = cleanObsidianSegment(parts[parts.length - 1], false);
                if (fileName.isEmpty()) return fail("bad-path", "文件名不合法");
                Uri docUri = findChild(tree, parent, fileName, false);
                if (docUri == null) {
                    String m = (mime == null || mime.isEmpty()) ? "application/octet-stream" : mime.split(";")[0].trim();
                    docUri = createFileDoc(parent, m, "application/octet-stream", fileName);
                    if (docUri == null) return fail("create-failed", "无法在 Obsidian 文件夹里创建文件：" + fileName);
                }
                writeBytes(docUri, bytes);
                JSONObject ok = new JSONObject();
                ok.put("ok", true);
                ok.put("path", rel);
                ok.put("bytes", bytes.length);
                String actual = docName(docUri);
                ok.put("name", actual == null ? fileName : actual);
                return ok;
            } catch (SecurityException se) {
                return fail("permission", "没有写入 Obsidian 文件夹的权限，请重新选择文件夹");
            } catch (Exception e) {
                return fail("write-failed", e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage());
            }
        }
    }

    /** Obsidian 增量导入：读取已选文件夹里的文本文件（例如 .framelingo-export.json 清单），返回 UTF-8 文本。 */
    public JSONObject readObsidianFile(String relativePath, long maxBytes) {
        synchronized (lock) {
            Uri tree = getObsidianTree();
            if (tree == null) return fail("no-folder", "还没有指定 Obsidian 文件夹");
            if (!hasPermission(tree, false)) return fail("permission", "Obsidian 文件夹的读取权限已失效，请重新选择文件夹");
            String rel = relativePath == null ? "" : relativePath.replace('\\', '/').replaceAll("^/+|/+$", "");
            String[] parts = rel.split("/");
            if (parts.length == 0) return fail("bad-path", "文件路径为空");
            for (String p : parts) {
                if (p == null || p.isEmpty() || p.equals(".") || p.equals("..")) return fail("bad-path", "文件路径不合法");
            }
            try {
                Uri parent = rootDocUri(tree);
                for (int i = 0; i < parts.length - 1; i += 1) {
                    String seg = cleanObsidianSegment(parts[i], true);
                    if (seg.isEmpty()) return fail("bad-path", "文件夹名不合法");
                    Uri next = findChild(tree, parent, seg, true);
                    if (next == null) return notFound(rel);
                    parent = next;
                }
                String fileName = cleanObsidianSegment(parts[parts.length - 1], false);
                if (fileName.isEmpty()) return fail("bad-path", "文件名不合法");
                Uri target = findChild(tree, parent, fileName, false);
                if (target == null) return notFound(rel);
                long cap = maxBytes > 0 ? Math.min(maxBytes, 2L * 1024 * 1024) : 2L * 1024 * 1024;
                ByteArrayOutputStream bos = new ByteArrayOutputStream();
                InputStream in = resolver.openInputStream(target);
                if (in == null) return fail("read-failed", "无法打开 Obsidian 文件");
                try {
                    byte[] buf = new byte[16384];
                    int n;
                    long total = 0;
                    while ((n = in.read(buf)) > 0) {
                        total += n;
                        if (total > cap) return fail("too-large", "文件超过读取上限");
                        bos.write(buf, 0, n);
                    }
                } finally {
                    try { in.close(); } catch (Exception ignored) { /* ignore */ }
                }
                byte[] bytes = bos.toByteArray();
                JSONObject ok = new JSONObject();
                ok.put("ok", true);
                ok.put("path", rel);
                ok.put("bytes", bytes.length);
                ok.put("text", new String(bytes, StandardCharsets.UTF_8));
                return ok;
            } catch (SecurityException se) {
                return fail("permission", "没有读取 Obsidian 文件夹的权限，请重新选择文件夹");
            } catch (Exception e) {
                return fail("read-failed", e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage());
            }
        }
    }

    /** Obsidian 清理：删除相对路径对应的文件或目录；recursive=true 时递归删除整个附件目录。 */
    public JSONObject deleteObsidianPath(String relativePath, boolean recursive) {
        synchronized (lock) {
            Uri tree = getObsidianTree();
            if (tree == null) return fail("no-folder", "还没有指定 Obsidian 文件夹");
            if (!hasPermission(tree, true)) return fail("permission", "Obsidian 文件夹的权限已失效，请重新选择文件夹");
            String rel = relativePath == null ? "" : relativePath.replace('\\', '/').replaceAll("^/+|/+$", "");
            String[] parts = rel.split("/");
            if (parts.length == 0) return fail("bad-path", "路径为空");
            for (String p : parts) {
                if (p == null || p.isEmpty() || p.equals(".") || p.equals("..")) return fail("bad-path", "路径不合法");
            }
            try {
                Uri parent = rootDocUri(tree);
                for (int i = 0; i < parts.length - 1; i += 1) {
                    String seg = cleanObsidianSegment(parts[i], true);
                    if (seg.isEmpty()) return fail("bad-path", "文件夹名不合法");
                    Uri next = findChild(tree, parent, seg, true);
                    if (next == null) return notFound(rel);
                    parent = next;
                }
                String name = cleanObsidianSegment(parts[parts.length - 1], false);
                if (name.isEmpty()) return fail("bad-path", "文件名不合法");
                Uri target = findChild(tree, parent, name, false);
                if (target == null) return notFound(rel);
                int removed;
                if (recursive) {
                    removed = deleteDocRecursive(tree, target);
                } else {
                    boolean ok = DocumentsContract.deleteDocument(resolver, target);
                    if (!ok) return fail("delete-failed", "无法删除：" + name);
                    removed = 1;
                }
                JSONObject out = new JSONObject();
                out.put("ok", true);
                out.put("path", rel);
                out.put("removed", removed);
                return out;
            } catch (SecurityException se) {
                return fail("permission", "没有写入 Obsidian 文件夹的权限，请重新选择文件夹");
            } catch (Exception e) {
                return fail("delete-failed", e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage());
            }
        }
    }

    private static JSONObject notFound(String rel) {
        JSONObject o = new JSONObject();
        try {
            o.put("ok", false);
            o.put("code", "not-found");
            o.put("path", rel == null ? "" : rel);
            o.put("error", "未找到");
        } catch (Exception ignored) { /* ignore */ }
        return o;
    }

    private String docMime(Uri doc) {
        Cursor c = null;
        try {
            c = resolver.query(doc, new String[]{DocumentsContract.Document.COLUMN_MIME_TYPE}, null, null, null);
            if (c != null && c.moveToFirst()) return c.getString(0);
        } catch (Exception ignored) { /* ignore */ } finally {
            if (c != null) { try { c.close(); } catch (Exception ignored) { /* ignore */ } }
        }
        return null;
    }

    /** 递归删除 SAF 文档目录 / 文件，返回删除的文档数量。 */
    private int deleteDocRecursive(Uri tree, Uri doc) throws Exception {
        int removed = 0;
        if (DocumentsContract.Document.MIME_TYPE_DIR.equals(docMime(doc))) {
            String docId = DocumentsContract.getDocumentId(doc);
            Uri children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, docId);
            List<String> childIds = new ArrayList<>();
            Cursor c = null;
            try {
                c = resolver.query(children, new String[]{DocumentsContract.Document.COLUMN_DOCUMENT_ID}, null, null, null);
                if (c != null) {
                    while (c.moveToNext()) {
                        String id = c.getString(0);
                        if (id != null && !id.isEmpty()) childIds.add(id);
                    }
                }
            } finally {
                if (c != null) { try { c.close(); } catch (Exception ignored) { /* ignore */ } }
            }
            for (String id : childIds) {
                Uri child = DocumentsContract.buildDocumentUriUsingTree(tree, id);
                removed += deleteDocRecursive(tree, child);
            }
        }
        boolean ok = DocumentsContract.deleteDocument(resolver, doc);
        if (!ok) throw new IllegalStateException("无法删除附件");
        return removed + 1;
    }

    /** Obsidian 相对路径每一段的安全清理（保留中文 / 空格 / 扩展名）。 */
    private static String cleanObsidianSegment(String raw, boolean dir) {
        String s = raw == null ? "" : raw;
        s = s.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]+", " ").replaceAll("\\s+", " ").trim();
        while (s.startsWith(".")) s = s.substring(1).trim();
        if (s.endsWith(".")) s = s.replaceAll("[. ]+$", "").trim();
        if (s.isEmpty()) return "";
        if (s.length() > 120) {
            if (!dir) {
                int dot = s.lastIndexOf('.');
                String ext = dot > 0 ? s.substring(dot) : "";
                int keep = Math.max(8, 120 - ext.length());
                s = s.substring(0, Math.min(s.length(), keep)).trim() + ext;
            } else {
                s = s.substring(0, 120).trim();
            }
        }
        return s;
    }

    private Uri createFileDoc(Uri parent, String mime, String fallbackMime, String desired) {
        Uri created = null;
        if (mime != null && !mime.isEmpty()) {
            try { created = DocumentsContract.createDocument(resolver, parent, mime, desired); } catch (Exception ignored) { /* fallback */ }
        }
        if (created == null) {
            try { created = DocumentsContract.createDocument(resolver, parent, fallbackMime, desired); } catch (Exception ignored) { /* ignore */ }
        }
        return created;
    }

    /** 新建或覆盖（必要时重命名 / 移动到归类子文件夹）一条笔记对应的 Markdown 文件。 */
    public JSONObject syncNoteFile(String id, String filename, String markdown) {
        return syncNoteFile(id, filename, markdown, "");
    }

    public JSONObject syncNoteFile(String id, String filename, String markdown, String subfolder) {
        synchronized (lock) {
            Uri tree = getNotesTree();
            if (tree == null) return fail("no-folder", "还没有指定笔记文件夹");
            if (!hasPermission(tree, true)) return fail("permission", "笔记文件夹的写入权限已失效，请回到首页重新选择笔记文件夹");
            String desired = sanitizeFilename(filename, ".md");
            String content = markdown == null ? "" : markdown;
            Map<String, String> map = loadNoteMap();
            Map<String, String> folders = loadFolderMap();
            try {
                Uri root = rootDocUri(tree);
                String targetFolder = sanitizeFolderName(subfolder);
                Uri targetParent = root;
                if (!targetFolder.isEmpty()) {
                    Uri sub = ensureChildFolder(tree, targetFolder);
                    if (sub != null) targetParent = sub;
                    else targetFolder = ""; // 文档提供方不支持创建子文件夹：退回根目录
                }
                String oldUriStr = map.get(id);
                String oldFolder = folders.containsKey(id) ? (folders.get(id) == null ? "" : folders.get(id)) : "";
                Uri docUri = null;
                if (oldUriStr != null && !oldUriStr.isEmpty()) {
                    Uri old = Uri.parse(oldUriStr);
                    if (docExists(old)) {
                        if (oldFolder.equals(targetFolder)) {
                            docUri = old;
                            String oldName = docName(old);
                            if (oldName == null || !oldName.equals(desired)) {
                                try {
                                    Uri renamed = DocumentsContract.renameDocument(resolver, old, desired);
                                    if (renamed != null) docUri = renamed;
                                } catch (Exception ignored) { /* 改名失败保留旧名，内容照常更新 */ }
                            }
                        } else {
                            // 归类变化或开关切换：把已有文件移动到目标子文件夹（失败则新建后删除旧文件）
                            Uri oldParent = root;
                            if (!oldFolder.isEmpty()) {
                                Uri op = findChildFolder(tree, oldFolder);
                                if (op != null) oldParent = op;
                            }
                            Uri moved = null;
                            try { moved = DocumentsContract.moveDocument(resolver, old, oldParent, targetParent); } catch (Exception ignored) { /* fallback */ }
                            if (moved != null) {
                                docUri = moved;
                                try {
                                    Uri renamed = DocumentsContract.renameDocument(resolver, moved, desired);
                                    if (renamed != null) docUri = renamed;
                                } catch (Exception ignored) { /* ignore */ }
                            } else {
                                Uri created = createFileDoc(targetParent, "text/markdown", "text/plain", desired);
                                if (created == null) return fail("create-failed", "无法在笔记文件夹里创建文件");
                                docUri = created;
                                try { DocumentsContract.deleteDocument(resolver, old); } catch (Exception ignored) { /* ignore */ }
                            }
                        }
                    }
                }
                if (docUri == null) {
                    docUri = createFileDoc(targetParent, "text/markdown", "text/plain", desired);
                    if (docUri == null) return fail("create-failed", "无法在笔记文件夹里创建文件");
                }
                writeText(docUri, content);
                map.put(id, docUri.toString());
                folders.put(id, targetFolder);
                saveNoteMap(map);
                saveFolderMap(folders);
                JSONObject ok = new JSONObject();
                ok.put("ok", true);
                String actual = docName(docUri);
                ok.put("name", actual == null ? desired : actual);
                ok.put("folder", targetFolder);
                ok.put("bytes", content.getBytes(StandardCharsets.UTF_8).length);
                return ok;
            } catch (SecurityException se) {
                return fail("permission", "没有写入笔记文件夹的权限，请重新选择笔记文件夹");
            } catch (Exception e) {
                return fail("write-failed", e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage());
            }
        }
    }

    public void removeNoteFile(String id) {
        synchronized (lock) {
            Uri tree = getNotesTree();
            if (tree == null) return;
            Map<String, String> map = loadNoteMap();
            Map<String, String> folders = loadFolderMap();
            ArrayList<String> keys = new ArrayList<>();
            keys.add(id);
            // 随笔记一起删掉它的原声旁路文件（key 形如 <noteId>#a1）
            for (String k : new ArrayList<>(map.keySet())) {
                if (k != null && k.startsWith(id + "#")) keys.add(k);
            }
            boolean changed = false;
            boolean foldersChanged = false;
            for (String k : keys) {
                if (folders.remove(k) != null) foldersChanged = true;
                String uriStr = map.remove(k);
                if (uriStr == null) continue;
                changed = true;
                try {
                    if (hasPermission(tree, true) && docExists(Uri.parse(uriStr))) {
                        DocumentsContract.deleteDocument(resolver, Uri.parse(uriStr));
                    }
                } catch (Exception ignored) { /* ignore */ }
            }
            if (changed) saveNoteMap(map);
            if (foldersChanged) saveFolderMap(folders);
        }
    }

    /** 新建 / 改名 / 移动 / 覆盖一条笔记对应的原声旁路文件（key 形如 <noteId>#a1，内容为 base64 解码后的 WAV 字节）。 */
    public JSONObject syncNoteAudio(String key, String filename, String mime, String base64) {
        return syncNoteAudio(key, filename, mime, base64, "");
    }

    public JSONObject syncNoteAudio(String key, String filename, String mime, String base64, String subfolder) {
        synchronized (lock) {
            Uri tree = getNotesTree();
            if (tree == null) return fail("no-folder", "还没有指定笔记文件夹");
            if (!hasPermission(tree, true)) return fail("permission", "笔记文件夹的写入权限已失效，请回到首页重新选择笔记文件夹");
            String desired = sanitizeFilename(filename, ".wav");
            byte[] bytes;
            try {
                bytes = Base64.decode(base64 == null ? "" : base64, Base64.DEFAULT);
            } catch (Exception e) {
                return fail("bad-data", "原声数据无法解码");
            }
            if (bytes == null || bytes.length == 0) return fail("bad-data", "原声数据为空");
            Map<String, String> map = loadNoteMap();
            Map<String, String> folders = loadFolderMap();
            try {
                Uri root = rootDocUri(tree);
                String targetFolder = sanitizeFolderName(subfolder);
                Uri targetParent = root;
                if (!targetFolder.isEmpty()) {
                    Uri sub = ensureChildFolder(tree, targetFolder);
                    if (sub != null) targetParent = sub;
                    else targetFolder = "";
                }
                String oldUriStr = map.get(key);
                String oldFolder = folders.containsKey(key) ? (folders.get(key) == null ? "" : folders.get(key)) : "";
                Uri docUri = null;
                if (oldUriStr != null && !oldUriStr.isEmpty()) {
                    Uri old = Uri.parse(oldUriStr);
                    if (docExists(old)) {
                        if (oldFolder.equals(targetFolder)) {
                            docUri = old;
                            String oldName = docName(old);
                            if (oldName != null && !oldName.equals(desired)) {
                                try {
                                    Uri renamed = DocumentsContract.renameDocument(resolver, old, desired);
                                    if (renamed != null) docUri = renamed;
                                } catch (Exception ignored) { /* 重命名失败则保留旧名，内容照常写入 */ }
                            }
                        } else {
                            Uri oldParent = root;
                            if (!oldFolder.isEmpty()) {
                                Uri op = findChildFolder(tree, oldFolder);
                                if (op != null) oldParent = op;
                            }
                            Uri moved = null;
                            try { moved = DocumentsContract.moveDocument(resolver, old, oldParent, targetParent); } catch (Exception ignored) { /* fallback */ }
                            if (moved != null) {
                                docUri = moved;
                                try {
                                    Uri renamed = DocumentsContract.renameDocument(resolver, moved, desired);
                                    if (renamed != null) docUri = renamed;
                                } catch (Exception ignored) { /* ignore */ }
                            } else {
                                String mimeGuess = (mime == null || mime.isEmpty()) ? "audio/wav" : mime.split(";")[0];
                                Uri created = createFileDoc(targetParent, mimeGuess, "application/octet-stream", desired);
                                if (created == null) return fail("create-failed", "无法在笔记文件夹里创建原声文件");
                                docUri = created;
                                try { DocumentsContract.deleteDocument(resolver, old); } catch (Exception ignored) { /* ignore */ }
                            }
                        }
                    }
                }
                if (docUri == null) {
                    String m = (mime == null || mime.isEmpty()) ? "audio/wav" : mime.split(";")[0];
                    docUri = createFileDoc(targetParent, m, "application/octet-stream", desired);
                    if (docUri == null) return fail("create-failed", "无法在笔记文件夹里创建原声文件");
                }
                writeBytes(docUri, bytes);
                map.put(key, docUri.toString());
                folders.put(key, targetFolder);
                saveNoteMap(map);
                saveFolderMap(folders);
                JSONObject ok = new JSONObject();
                ok.put("ok", true);
                String actual = docName(docUri);
                ok.put("name", actual == null ? desired : actual);
                ok.put("folder", targetFolder);
                ok.put("bytes", bytes.length);
                return ok;
            } catch (SecurityException se) {
                return fail("permission", "没有写入笔记文件夹的权限，请重新选择笔记文件夹");
            } catch (Exception e) {
                return fail("write-failed", e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage());
            }
        }
    }

    /** 导出备份 / Markdown 等：在笔记文件夹里创建一个新文件。 */
    public JSONObject saveTextFile(String filename, String mime, String text) {
        synchronized (lock) {
            Uri tree = getNotesTree();
            if (tree == null) return fail("no-folder", "还没有指定笔记文件夹");
            if (!hasPermission(tree, true)) return fail("permission", "笔记文件夹的写入权限已失效，请回到首页重新选择笔记文件夹");
            String ext = ".md";
            String m = mime == null ? "" : mime.toLowerCase(Locale.ROOT);
            if (m.contains("json")) ext = ".json";
            else if (m.startsWith("text/plain")) ext = ".txt";
            String desired = sanitizeFilename(filename, ext);
            String content = text == null ? "" : text;
            try {
                Uri parent = DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree));
                Uri created = null;
                try { created = DocumentsContract.createDocument(resolver, parent, mime == null || mime.isEmpty() ? "text/plain" : mime.split(";")[0], desired); } catch (Exception ignored) { /* fallback */ }
                if (created == null) created = DocumentsContract.createDocument(resolver, parent, "application/octet-stream", desired);
                if (created == null) return fail("create-failed", "无法在笔记文件夹里创建文件");
                writeText(created, content);
                JSONObject ok = new JSONObject();
                ok.put("ok", true);
                String actual = docName(created);
                ok.put("name", actual == null ? desired : actual);
                return ok;
            } catch (SecurityException se) {
                return fail("permission", "没有写入笔记文件夹的权限，请重新选择笔记文件夹");
            } catch (Exception e) {
                return fail("write-failed", e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage());
            }
        }
    }

    // ---------------- 工具 ----------------

    public static String extOf(String name) {
        if (name == null) return "";
        int i = name.lastIndexOf('.');
        return i >= 0 ? name.substring(i + 1).toLowerCase(Locale.ROOT) : "";
    }

    public static String baseName(String name) {
        if (name == null) return "";
        int i = name.lastIndexOf('.');
        return i > 0 ? name.substring(0, i) : name;
    }

    public static String mimeForVideo(String name) {
        switch (extOf(name)) {
            case "mp4": case "m4v": return "video/mp4";
            case "webm": return "video/webm";
            case "mov": return "video/quicktime";
            case "mkv": return "video/x-matroska";
            case "avi": return "video/x-msvideo";
            case "ogv": case "ogg": return "video/ogg";
            case "ts": case "m2ts": return "video/mp2t";
            case "flv": return "video/x-flv";
            case "3gp": return "video/3gpp";
            case "mpg": case "mpeg": return "video/mpeg";
            default: return "application/octet-stream";
        }
    }
}
