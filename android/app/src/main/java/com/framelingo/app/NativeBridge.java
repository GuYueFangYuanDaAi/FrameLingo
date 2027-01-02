package com.framelingo.app;

import android.os.Handler;
import android.os.Looper;
import android.text.TextUtils;
import android.webkit.JavascriptInterface;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * 暴露给 WebView 的原生桥（window.FrameLingoNative）。
 * 方法名与参数顺序必须与 public/js/bridge.js 中的调用契约保持一致。
 * 注意：@JavascriptInterface 方法运行在 WebView 的 JavaBridge 线程，而不是 UI 线程。
 */
public class NativeBridge {
    private static final int CONNECT_TIMEOUT_MS = 20000;
    private static final int MAX_RESPONSE_BYTES = 24 * 1024 * 1024;

    private static class HttpCall {
        volatile HttpURLConnection conn;
        volatile boolean cancelled = false;
    }

    private final MainActivity activity;
    private final LibraryStore library;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ConcurrentHashMap<String, HttpCall> calls = new ConcurrentHashMap<>();

    public NativeBridge(MainActivity activity, LibraryStore library) {
        this.activity = activity;
        this.library = library;
    }

    // ---------------- 文件夹库 ----------------

    @JavascriptInterface
    public String getLibrary() {
        return library.currentLibrary().toString();
    }

    @JavascriptInterface
    public void chooseVideoFolder() {
        activity.launchFolderPicker(MainActivity.REQ_VIDEO);
    }

    @JavascriptInterface
    public void chooseNotesFolder() {
        activity.launchFolderPicker(MainActivity.REQ_NOTES);
    }

    @JavascriptInterface
    public void chooseObsidianFolder() {
        activity.launchFolderPicker(MainActivity.REQ_OBSIDIAN);
    }

    @JavascriptInterface
    public void rescanFolder() {
        activity.rescanAndNotify();
    }

    @JavascriptInterface
    public void finishApp() {
        main.post(activity::finish);
    }

    @JavascriptInterface
    public void setImmersive(final boolean on) {
        main.post(() -> activity.applyImmersive(on));
    }

    @JavascriptInterface
    public void setLightBars(final boolean light) {
        main.post(() -> activity.applyLightBars(light));
    }

    // ---------------- 笔记与导出写盘 ----------------

    @JavascriptInterface
    public String saveTextFile(String filename, String mime, String text) {
        return library.saveTextFile(filename, mime, text).toString();
    }

    @JavascriptInterface
    public String syncNoteFile(String id, String filename, String markdown, String subfolder) {
        return library.syncNoteFile(id, filename, markdown, subfolder).toString();
    }

    @JavascriptInterface
    public String syncNoteAudio(String id, String filename, String mime, String base64, String subfolder) {
        return library.syncNoteAudio(id, filename, mime, base64, subfolder).toString();
    }

    @JavascriptInterface
    public String writeObsidianFile(String relativePath, String mime, String base64) {
        return library.writeObsidianFile(relativePath, mime, base64).toString();
    }

    @JavascriptInterface
    public String readObsidianFile(String relativePath, long maxBytes) {
        return library.readObsidianFile(relativePath, maxBytes).toString();
    }

    @JavascriptInterface
    public String deleteObsidianPath(String relativePath, boolean recursive) {
        return library.deleteObsidianPath(relativePath, recursive).toString();
    }

    @JavascriptInterface
    public String getVideoSubtitles(String id) {
        return library.videoSubtitles(id);
    }

    @JavascriptInterface
    public void removeNoteFile(String id) {
        library.removeNoteFile(id);
    }

    // ---------------- 原生网络请求（AI 解析 / 测试连接） ----------------

    @JavascriptInterface
    public void httpRequest(final String id, final String url, final String method, final String headersJson, final String body, final long timeoutMs) {
        final HttpCall call = new HttpCall();
        calls.put(id, call);
        Thread t = new Thread(() -> runHttp(id, call, url, method, headersJson, body, timeoutMs), "fl-net-" + id);
        t.setDaemon(true);
        t.start();
    }

    @JavascriptInterface
    public void cancelHttp(String id) {
        HttpCall c = calls.remove(id);
        if (c == null) return;
        c.cancelled = true;
        HttpURLConnection conn = c.conn;
        if (conn != null) {
            try { conn.disconnect(); } catch (Exception ignored) { /* ignore */ }
        }
    }

    private void runHttp(String id, HttpCall call, String url, String method, String headersJson, String body, long timeoutMs) {
        HttpURLConnection conn = null;
        try {
            URL u = new URL(url);
            String proto = u.getProtocol() == null ? "" : u.getProtocol().toLowerCase(Locale.ROOT);
            if (!proto.equals("http") && !proto.equals("https")) {
                throw new IOException("仅支持 http / https 接口地址");
            }
            conn = (HttpURLConnection) u.openConnection();
            call.conn = conn;
            if (call.cancelled) return;
            int readTimeout = (int) Math.max(5000L, Math.min(timeoutMs > 0 ? timeoutMs : 120000L, 180000L));
            conn.setConnectTimeout(CONNECT_TIMEOUT_MS);
            conn.setReadTimeout(readTimeout);
            conn.setUseCaches(false);
            conn.setDoInput(true);
            conn.setInstanceFollowRedirects(true);
            String m = method == null || method.trim().isEmpty() ? "POST" : method.trim().toUpperCase(Locale.ROOT);
            conn.setRequestMethod(m);
            JSONObject h = new JSONObject(headersJson == null || headersJson.isEmpty() ? "{}" : headersJson);
            Iterator<String> keys = h.keys();
            while (keys.hasNext()) {
                String k = keys.next();
                String lk = k.toLowerCase(Locale.ROOT);
                // 这些请求头由 HttpURLConnection 自己管理，手动设置会被忽略或破坏连接
                if (lk.equals("host") || lk.equals("connection") || lk.equals("content-length")
                        || lk.equals("upgrade") || lk.equals("accept-encoding") || lk.equals("transfer-encoding")) {
                    continue;
                }
                String v = h.optString(k, "");
                try { conn.setRequestProperty(k, v); } catch (IllegalArgumentException ignored) { /* 非法头名直接跳过 */ }
            }
            byte[] payload = (body == null ? "" : body).getBytes(StandardCharsets.UTF_8);
            boolean sendsBody = payload.length > 0 || "POST".equals(m) || "PUT".equals(m) || "PATCH".equals(m);
            if (sendsBody) {
                conn.setDoOutput(true);
                conn.setFixedLengthStreamingMode(payload.length);
                try (OutputStream os = conn.getOutputStream()) {
                    os.write(payload);
                    os.flush();
                }
            } else {
                conn.setDoOutput(false);
            }
            if (call.cancelled) return;
            int status = conn.getResponseCode();
            if (call.cancelled) return;
            InputStream is;
            try {
                is = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
            } catch (IOException e) {
                is = conn.getErrorStream();
            }
            String respBody = readAll(is);
            JSONObject out = new JSONObject();
            out.put("ok", status >= 200 && status < 300);
            out.put("status", status);
            JSONObject respHeaders = new JSONObject();
            Map<String, List<String>> hf = conn.getHeaderFields();
            if (hf != null) {
                for (Map.Entry<String, List<String>> e : hf.entrySet()) {
                    if (e.getKey() == null || e.getValue() == null) continue;
                    respHeaders.put(e.getKey().toLowerCase(Locale.ROOT), TextUtils.join(", ", e.getValue()));
                }
            }
            out.put("headers", respHeaders);
            out.put("body", respBody);
            if (calls.remove(id, call)) deliver(id, out.toString());
        } catch (Exception e) {
            if (call.cancelled) return;
            calls.remove(id, call);
            String msg = e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage();
            String lower = msg.toLowerCase(Locale.ROOT);
            if (e instanceof SocketTimeoutException || lower.contains("timed out") || lower.contains("timeout")) {
                msg = "请求超时：" + msg;
            }
            try {
                JSONObject out = new JSONObject();
                out.put("ok", false);
                out.put("status", 0);
                out.put("error", msg);
                out.put("detail", e.getClass().getSimpleName() + ": " + msg);
                deliver(id, out.toString());
            } catch (Exception ignored) { /* ignore */ }
        } finally {
            if (conn != null && call.cancelled) {
                try { conn.disconnect(); } catch (Exception ignored) { /* ignore */ }
            }
        }
    }

    private String readAll(InputStream is) throws IOException {
        if (is == null) return "";
        try (InputStream in = is) {
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            int n, total = 0;
            while ((n = in.read(buf)) > 0) {
                total += n;
                if (total > MAX_RESPONSE_BYTES) break;
                bos.write(buf, 0, n);
            }
            return new String(bos.toByteArray(), StandardCharsets.UTF_8);
        }
    }

    private void deliver(final String id, final String json) {
        final String js = "window.__frameLingoNativeResolve && window.__frameLingoNativeResolve("
                + JSONObject.quote(id) + "," + JSONObject.quote(json) + ")";
        activity.evalJs(js);
    }
}
