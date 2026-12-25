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
    private static final String K_NOTE_FILES = "note_files";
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

    public JSONObject currentLibrary() {
        JSONObject o = new JSONObject();
        try {
            Uri vTree = getVideoTree();
            Uri nTree = getNotesTree();
            boolean vOk = vTree != null && hasPermission(vTree, false);
            boolean nOk = nTree != null && hasPermission(nTree, true);
            o.put("native", true);
            o.put("hasVideoFolder", vOk);
            o.put("videoFolderName", prefs.getString(K_VIDEO_NAME, ""));
            o.put("videoPermissionLost", vTree != null && !vOk);
            o.put("hasNotesFolder", nOk);
            o.put("notesFolderName", prefs.getString(K_NOTES_NAME, ""));
            o.put("notesPermissionLost", nTree != null && !nOk);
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
                    collect(tree, rootId, 0, videos, subs);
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

    private void collect(Uri tree, String parentDocId, int depth, List<DocEntry> videos, List<DocEntry> subs) {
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
                        collect(tree, docId, depth + 1, videos, subs);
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

    /** 新建或覆盖（必要时重命名）一条笔记对应的 Markdown 文件。 */
    public JSONObject syncNoteFile(String id, String filename, String markdown) {
        synchronized (lock) {
            Uri tree = getNotesTree();
            if (tree == null) return fail("no-folder", "还没有指定笔记文件夹");
            if (!hasPermission(tree, true)) return fail("permission", "笔记文件夹的写入权限已失效，请回到首页重新选择笔记文件夹");
            String desired = sanitizeFilename(filename, ".md");
            String content = markdown == null ? "" : markdown;
            Map<String, String> map = loadNoteMap();
            String oldUriStr = map.get(id);
            try {
                Uri docUri = null;
                if (oldUriStr != null && !oldUriStr.isEmpty()) {
                    Uri old = Uri.parse(oldUriStr);
                    if (docExists(old)) {
                        docUri = old;
                        String oldName = docName(old);
                        if (oldName == null || !oldName.equals(desired)) {
                            try {
                                Uri renamed = DocumentsContract.renameDocument(resolver, old, desired);
                                if (renamed != null) docUri = renamed;
                            } catch (Exception ignored) {
                                // 重命名失败（例如重名）时保留旧文件名，内容照常更新
                            }
                        }
                    }
                }
                if (docUri == null) {
                    Uri parent = DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree));
                    Uri created = null;
                    try { created = DocumentsContract.createDocument(resolver, parent, "text/markdown", desired); } catch (Exception ignored) { /* 某些文档提供方不支持 text/markdown */ }
                    if (created == null) created = DocumentsContract.createDocument(resolver, parent, "text/plain", desired);
                    if (created == null) return fail("create-failed", "无法在笔记文件夹里创建文件");
                    docUri = created;
                }
                writeText(docUri, content);
                map.put(id, docUri.toString());
                saveNoteMap(map);
                JSONObject ok = new JSONObject();
                ok.put("ok", true);
                String actual = docName(docUri);
                ok.put("name", actual == null ? desired : actual);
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
            ArrayList<String> keys = new ArrayList<>();
            keys.add(id);
            // 随笔记一起删掉它的原声旁路文件（key 形如 <noteId>#a1）
            for (String k : new ArrayList<>(map.keySet())) {
                if (k != null && k.startsWith(id + "#")) keys.add(k);
            }
            boolean changed = false;
            for (String k : keys) {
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
        }
    }

    /** 新建 / 改名 / 覆盖一条笔记对应的原声旁路文件（key 形如 <noteId>#a1，内容为 base64 解码后的 WAV 字节）。 */
    public JSONObject syncNoteAudio(String key, String filename, String mime, String base64) {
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
            String oldUriStr = map.get(key);
            try {
                Uri docUri = null;
                if (oldUriStr != null && !oldUriStr.isEmpty()) {
                    Uri old = Uri.parse(oldUriStr);
                    if (docExists(old)) {
                        docUri = old;
                        String oldName = docName(old);
                        if (oldName != null && !oldName.equals(desired)) {
                            try {
                                Uri renamed = DocumentsContract.renameDocument(resolver, old, desired);
                                if (renamed != null) docUri = renamed;
                            } catch (Exception ignored) { /* 重命名失败则保留旧名，内容照常写入 */ }
                        }
                    }
                }
                if (docUri == null) {
                    Uri parent = DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree));
                    String m = (mime == null || mime.isEmpty()) ? "audio/wav" : mime.split(";")[0];
                    Uri created = null;
                    try { created = DocumentsContract.createDocument(resolver, parent, m, desired); } catch (Exception ignored) { /* fallback */ }
                    if (created == null) created = DocumentsContract.createDocument(resolver, parent, "application/octet-stream", desired);
                    if (created == null) return fail("create-failed", "无法在笔记文件夹里创建原声文件");
                    docUri = created;
                }
                writeBytes(docUri, bytes);
                map.put(key, docUri.toString());
                saveNoteMap(map);
                JSONObject ok = new JSONObject();
                ok.put("ok", true);
                String actual = docName(docUri);
                ok.put("name", actual == null ? desired : actual);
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
