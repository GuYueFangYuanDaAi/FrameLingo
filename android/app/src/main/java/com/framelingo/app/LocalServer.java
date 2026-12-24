package com.framelingo.app;

import android.content.ContentResolver;
import android.content.Context;
import android.content.res.AssetManager;
import android.net.Uri;
import android.os.ParcelFileDescriptor;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URI;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 仅监听 127.0.0.1 随机端口的本机 HTTP 服务：
 *  - 同源提供打包在 assets/web 里的前端页面/脚本/样式（模块脚本需要 http 源）
 *  - /saf-video/<id>：带 Range/206 的视频流，直接读取 SAF 授权目录里的视频
 */
public class LocalServer {
    private final Context ctx;
    private final AssetManager assets;
    private final LibraryStore library;
    private final ContentResolver resolver;
    private final ConcurrentHashMap<String, byte[]> assetCache = new ConcurrentHashMap<>();
    private final Map<String, String> mimeMap = new HashMap<>();
    private ServerSocket serverSocket;
    private ExecutorService pool;
    private Thread acceptThread;
    private volatile boolean running = false;
    private int port = -1;

    private static final int MAX_ASSET_CACHE = 40 * 1024 * 1024;
    private static final int COPY_BUF = 64 * 1024;

    public LocalServer(Context context, LibraryStore library) {
        this.ctx = context.getApplicationContext();
        this.assets = ctx.getAssets();
        this.library = library;
        this.resolver = ctx.getContentResolver();
        mimeMap.put("html", "text/html; charset=utf-8");
        mimeMap.put("css", "text/css; charset=utf-8");
        mimeMap.put("js", "text/javascript; charset=utf-8");
        mimeMap.put("mjs", "text/javascript; charset=utf-8");
        mimeMap.put("json", "application/json; charset=utf-8");
        mimeMap.put("svg", "image/svg+xml");
        mimeMap.put("png", "image/png");
        mimeMap.put("jpg", "image/jpeg");
        mimeMap.put("jpeg", "image/jpeg");
        mimeMap.put("webp", "image/webp");
        mimeMap.put("ico", "image/x-icon");
        mimeMap.put("webm", "video/webm");
        mimeMap.put("mp4", "video/mp4");
        mimeMap.put("srt", "text/plain; charset=utf-8");
        mimeMap.put("vtt", "text/vtt; charset=utf-8");
        mimeMap.put("txt", "text/plain; charset=utf-8");
        mimeMap.put("md", "text/markdown; charset=utf-8");
        mimeMap.put("woff2", "font/woff2");
    }

    public int start(int preferredPort) throws IOException {
        InetAddress loopback = InetAddress.getByName("127.0.0.1");
        ServerSocket chosen = null;
        if (preferredPort > 1024 && preferredPort < 65000) {
            try {
                ServerSocket s = new ServerSocket();
                s.setReuseAddress(true);
                s.bind(new InetSocketAddress(loopback, preferredPort), 24);
                chosen = s;
            } catch (IOException ignored) {
                chosen = null;
            }
        }
        if (chosen == null) {
            chosen = new ServerSocket();
            chosen.setReuseAddress(true);
            chosen.bind(new InetSocketAddress(loopback, 0), 24);
        }
        serverSocket = chosen;
        port = serverSocket.getLocalPort();
        running = true;
        pool = Executors.newCachedThreadPool(r -> {
            Thread t = new Thread(r, "fl-http");
            t.setDaemon(true);
            return t;
        });
        acceptThread = new Thread(() -> {
            while (running) {
                try {
                    final Socket s = serverSocket.accept();
                    pool.execute(() -> handle(s));
                } catch (IOException e) {
                    if (!running) break;
                } catch (Exception e) {
                    if (!running) break;
                }
            }
        }, "fl-http-accept");
        acceptThread.setDaemon(true);
        acceptThread.start();
        return port;
    }

    public int getPort() { return port; }

    public void stop() {
        running = false;
        try { if (serverSocket != null) serverSocket.close(); } catch (IOException ignored) { /* ignore */ }
        if (pool != null) pool.shutdownNow();
    }

    // ---------------- 连接处理 ----------------

    private void handle(Socket socket) {
        try {
            socket.setSoTimeout(15000);
            BufferedInputStream in = new BufferedInputStream(socket.getInputStream());
            String head = readHead(in);
            if (head == null) return;
            String[] lines = head.split("\r\n");
            if (lines.length == 0) return;
            String[] reqLine = lines[0].split(" ");
            if (reqLine.length < 2) return;
            String method = reqLine[0].toUpperCase(Locale.ROOT);
            String target = reqLine[1];
            Map<String, String> headers = new HashMap<>();
            for (int i = 1; i < lines.length; i++) {
                int colon = lines[i].indexOf(':');
                if (colon <= 0) continue;
                headers.put(lines[i].substring(0, colon).trim().toLowerCase(Locale.ROOT), lines[i].substring(colon + 1).trim());
            }
            String path;
            try {
                path = new URI(target).getPath();
            } catch (Exception e) {
                path = target;
            }
            if (path == null || path.isEmpty()) path = "/";
            OutputStream out = socket.getOutputStream();
            boolean isHead = "HEAD".equals(method);
            if (!"GET".equals(method) && !isHead) {
                sendText(out, 405, "Method Not Allowed", "仅支持 GET / HEAD", null);
                return;
            }
            if (path.startsWith("/saf-video/")) {
                String id = path.substring("/saf-video/".length());
                serveSaf(out, isHead, id, headers.get("range"), socket);
                return;
            }
            if (path.equals("/")) path = "/index.html";
            serveAsset(out, isHead, path, headers.get("range"));
        } catch (Exception ignored) {
            // 客户端断开或请求异常：直接关闭连接
        } finally {
            try { socket.close(); } catch (IOException ignored) { /* ignore */ }
        }
    }

    private String readHead(InputStream in) throws IOException {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        int state = 0;
        int b;
        while ((b = in.read()) != -1) {
            bos.write(b);
            if (bos.size() > 32768) return null;
            if (state == 0 && b == '\r') state = 1;
            else if (state == 1 && b == '\n') state = 2;
            else if (state == 2 && b == '\r') state = 3;
            else if (state == 3 && b == '\n') return bos.toString("UTF-8");
            else state = (b == '\r') ? 1 : 0;
        }
        return null;
    }

    // ---------------- 静态资源 ----------------

    private byte[] loadAsset(String rel) {
        if (rel.contains("..") || rel.startsWith("/") || rel.contains("\\") || rel.indexOf('\0') >= 0) return null;
        byte[] cached = assetCache.get(rel);
        if (cached != null) return cached;
        try (InputStream is = assets.open("web/" + rel)) {
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            byte[] buf = new byte[COPY_BUF];
            int n, total = 0;
            while ((n = is.read(buf)) > 0) {
                total += n;
                if (total > 80 * 1024 * 1024) return null;
                bos.write(buf, 0, n);
            }
            byte[] data = bos.toByteArray();
            if (data.length <= MAX_ASSET_CACHE) assetCache.put(rel, data);
            return data;
        } catch (IOException e) {
            return null;
        }
    }

    private void serveAsset(OutputStream out, boolean isHead, String path, String rangeHeader) throws IOException {
        String rel = path.startsWith("/") ? path.substring(1) : path;
        if (rel.isEmpty() || rel.contains("..") || rel.contains("\\")) {
            sendText(out, 400, "Bad Request", "Bad path", null);
            return;
        }
        byte[] data = loadAsset(rel);
        if (data == null) {
            sendText(out, 404, "Not Found", "Not Found", null);
            return;
        }
        String ext = LibraryStore.extOf(rel);
        String mime = mimeMap.getOrDefault(ext, "application/octet-stream");
        long size = data.length;
        Map<String, String> h = new HashMap<>();
        h.put("Content-Type", mime);
        h.put("Accept-Ranges", "bytes");
        h.put("Cache-Control", ext.equals("html") || ext.equals("js") || ext.equals("css") ? "no-cache" : "no-store");
        long[] range = parseRange(rangeHeader, size);
        if (range != null && range[0] == -1) {
            h.put("Content-Range", "bytes */" + size);
            h.put("Content-Length", "0");
            writeHead(out, 416, "Range Not Satisfiable", h);
            return;
        }
        long start = 0, end = size - 1;
        int status = 200;
        String reason = "OK";
        if (range != null) {
            start = range[0];
            end = range[1];
            status = 206;
            reason = "Partial Content";
            h.put("Content-Range", "bytes " + start + "-" + end + "/" + size);
        }
        long length = (size == 0) ? 0 : (end - start + 1);
        h.put("Content-Length", String.valueOf(length));
        writeHead(out, status, reason, h);
        if (!isHead && length > 0) {
            out.write(data, (int) start, (int) length);
            out.flush();
        }
    }

    // ---------------- SAF 视频流 ----------------

    private void serveSaf(OutputStream out, boolean isHead, String id, String rangeHeader, Socket socket) throws IOException {
        LibraryStore.VideoItem v = library.findVideo(id);
        if (v == null) {
            sendText(out, 404, "Not Found", "视频不存在或文件夹已变化，请重新扫描", null);
            return;
        }
        Uri uri = Uri.parse(v.uri);
        ParcelFileDescriptor pfd = null;
        try {
            pfd = resolver.openFileDescriptor(uri, "r");
            if (pfd == null) {
                sendText(out, 404, "Not Found", "无法打开视频文件", null);
                return;
            }
            long size = pfd.getStatSize();
            if (size <= 0) size = v.size;
            FileInputStream fis = new FileInputStream(pfd.getFileDescriptor());
            FileChannel ch = fis.getChannel();
            if (size <= 0) {
                try { size = ch.size(); } catch (IOException ignored) { /* unknown */ }
            }
            boolean seekable = true;
            if (size > 0) {
                try { ch.read(ByteBuffer.allocate(1), 0); } catch (IOException e) { seekable = false; }
            }
            String mime = v.mime == null || v.mime.isEmpty() ? "application/octet-stream" : v.mime;
            Map<String, String> h = new HashMap<>();
            h.put("Content-Type", mime);
            h.put("Accept-Ranges", "bytes");
            h.put("Cache-Control", "no-store");

            if (size > 0 && seekable) {
                long[] range = parseRange(rangeHeader, size);
                if (range != null && range[0] == -1) {
                    h.put("Content-Range", "bytes */" + size);
                    h.put("Content-Length", "0");
                    writeHead(out, 416, "Range Not Satisfiable", h);
                    return;
                }
                long start = 0, end = size - 1;
                int status = 200;
                String reason = "OK";
                if (range != null) {
                    start = range[0];
                    end = range[1];
                    status = 206;
                    reason = "Partial Content";
                    h.put("Content-Range", "bytes " + start + "-" + end + "/" + size);
                }
                long length = end - start + 1;
                h.put("Content-Length", String.valueOf(length));
                writeHead(out, status, reason, h);
                if (isHead) return;
                ByteBuffer buf = ByteBuffer.allocate(COPY_BUF);
                long pos = start, remaining = length;
                while (remaining > 0) {
                    buf.clear();
                    int want = (int) Math.min(buf.capacity(), remaining);
                    buf.limit(want);
                    int n = ch.read(buf, pos);
                    if (n <= 0) break;
                    out.write(buf.array(), 0, n);
                    pos += n;
                    remaining -= n;
                }
                out.flush();
                return;
            }

            // 无法获得长度 / 不可定位：退化为整文件流式输出（不支持 Range）
            try { ch.close(); } catch (IOException ignored) { /* ignore */ }
            try { pfd.close(); } catch (IOException ignored) { /* ignore */ }
            pfd = null;
            InputStream in = resolver.openInputStream(uri);
            if (in == null) {
                sendText(out, 404, "Not Found", "无法读取视频文件", null);
                return;
            }
            try {
                if (size > 0) h.put("Content-Length", String.valueOf(size));
                h.put("Connection", "close");
                writeHead(out, 200, "OK", h);
                if (isHead) return;
                byte[] buf = new byte[COPY_BUF];
                int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                out.flush();
            } finally {
                try { in.close(); } catch (IOException ignored) { /* ignore */ }
            }
        } catch (SecurityException se) {
            sendText(out, 403, "Forbidden", "没有读取该视频的权限，请重新选择视频文件夹", null);
        } catch (IOException ioe) {
            // 连接被播放器主动关闭时很常见：静默处理
        } finally {
            if (pfd != null) { try { pfd.close(); } catch (IOException ignored) { /* ignore */ } }
        }
    }

    // ---------------- HTTP 工具 ----------------

    private static String reasonFor(int status) {
        switch (status) {
            case 200: return "OK";
            case 206: return "Partial Content";
            case 400: return "Bad Request";
            case 403: return "Forbidden";
            case 404: return "Not Found";
            case 405: return "Method Not Allowed";
            case 416: return "Range Not Satisfiable";
            default: return "Error";
        }
    }

    private void writeHead(OutputStream out, int status, String reason, Map<String, String> headers) throws IOException {
        StringBuilder sb = new StringBuilder();
        sb.append("HTTP/1.1 ").append(status).append(' ').append(reason).append("\r\n");
        for (Map.Entry<String, String> e : headers.entrySet()) {
            sb.append(e.getKey()).append(": ").append(e.getValue()).append("\r\n");
        }
        sb.append("X-Content-Type-Options: nosniff\r\n");
        sb.append("Connection: close\r\n\r\n");
        out.write(sb.toString().getBytes(StandardCharsets.ISO_8859_1));
        out.flush();
    }

    private void sendText(OutputStream out, int status, String reason, String text, Map<String, String> extra) throws IOException {
        byte[] body = (text == null ? "" : text).getBytes(StandardCharsets.UTF_8);
        Map<String, String> h = new HashMap<>();
        if (extra != null) h.putAll(extra);
        h.put("Content-Type", "text/plain; charset=utf-8");
        h.put("Content-Length", String.valueOf(body.length));
        h.put("Cache-Control", "no-store");
        writeHead(out, status, reasonFor(status).equals(reason) ? reason : reason, h);
        out.write(body);
        out.flush();
    }

    /**
     * 解析 Range: bytes=start-end。
     * 返回 null 表示没有 Range；返回 {-1,-2} 表示 Range 不合法（416）。
     */
    static long[] parseRange(String header, long size) {
        if (header == null || size <= 0) return null;
        String h = header.trim().toLowerCase(Locale.ROOT);
        if (!h.startsWith("bytes=")) return null;
        String spec = h.substring(6).trim();
        int comma = spec.indexOf(',');
        if (comma >= 0) spec = spec.substring(0, comma).trim();
        int dash = spec.indexOf('-');
        if (dash < 0) return new long[]{-1, -2};
        String a = spec.substring(0, dash).trim();
        String b = spec.substring(dash + 1).trim();
        try {
            long start, end;
            if (a.isEmpty()) {
                if (b.isEmpty()) return new long[]{-1, -2};
                long suffix = Long.parseLong(b);
                if (suffix <= 0) return new long[]{-1, -2};
                start = Math.max(0, size - suffix);
                end = size - 1;
            } else {
                start = Long.parseLong(a);
                end = b.isEmpty() ? size - 1 : Long.parseLong(b);
                if (end >= size) end = size - 1;
            }
            if (start < 0 || start >= size || end < start) return new long[]{-1, -2};
            return new long[]{start, end};
        } catch (NumberFormatException e) {
            return new long[]{-1, -2};
        }
    }
}
