package com.framelingo.app;

import android.app.Activity;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.DocumentsContract;
import android.util.Log;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import org.json.JSONObject;

import java.io.IOException;
import java.util.ArrayList;

/**
 * 帧语 FrameLingo 的 Android 单 Activity 壳：
 *  - 启动本机回环 HTTP 服务并加载打包在 APK 里的前端
 *  - 通过 SAF 让用户选择「视频文件夹」和「笔记文件夹」，持久化授权
 *  - 注入原生桥（安全区、沉浸式、返回键、网络、写盘）
 */
public class MainActivity extends Activity {
    private static final String TAG = "FrameLingo";
    public static final int REQ_VIDEO = 1001;
    public static final int REQ_NOTES = 1002;
    public static final int REQ_FILE = 1003;
    public static final int REQ_OBSIDIAN = 1004;

    private WebView webView;
    private LocalServer server;
    private LibraryStore library;
    private NativeBridge bridge;
    private ValueCallback<Uri[]> fileCallback;
    private boolean immersive = false;
    private boolean lightBars = false;
    private int port;
    private String baseUrl;
    private long lastBackAt = 0;

    // 当前安全区与输入法高度（CSS 像素）
    private int insetTop = -1, insetRight = -1, insetBottom = -1, insetLeft = -1, insetIme = 0;
    private boolean pageReady = false;
    private final Handler main = new Handler(Looper.getMainLooper());

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        library = new LibraryStore(this);
        server = new LocalServer(this, library);
        try {
            int preferredPort = library.getServerPort();
            port = server.start(preferredPort);
            // 首次启动记录端口，之后每次沿用同一端口，保证 WebView 的存储来源（origin）不变
            if (preferredPort <= 0) library.setServerPort(port);
        } catch (IOException e) {
            Log.e(TAG, "本机服务启动失败", e);
            FrameLayout root = new FrameLayout(this);
            root.setBackgroundColor(Color.parseColor("#0E1116"));
            setContentView(root);
            return;
        }
        baseUrl = "http://127.0.0.1:" + port + "/index.html";

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.parseColor("#0E1116"));
        webView = new WebView(this);
        root.addView(webView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        setContentView(root);
        // DecorView 安装之后再配置 edge-to-edge 与系统栏外观
        setupEdgeToEdge();
        configureWebView();

        // 使用 FrameLayout 接住系统栏 / 刘海 / 输入法 insets，再下发给 WebView
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            updateInsets(insets);
            return insets;
        });
        root.requestApplyInsets();
        webView.loadUrl(baseUrl);
    }

    private void setupEdgeToEdge() {
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            getWindow().setStatusBarColor(Color.TRANSPARENT);
            getWindow().setNavigationBarColor(Color.TRANSPARENT);
            if (Build.VERSION.SDK_INT >= 29) {
                getWindow().setNavigationBarContrastEnforced(false);
                getWindow().setStatusBarContrastEnforced(false);
            }
            applyLightBars(lightBars);
        } else {
            getWindow().setStatusBarColor(Color.TRANSPARENT);
            getWindow().setNavigationBarColor(Color.parseColor("#0E1116"));
            getWindow().getDecorView().setSystemUiVisibility(
                    View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                            | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                            | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
        }
        if (Build.VERSION.SDK_INT >= 28) {
            WindowManager.LayoutParams lp = getWindow().getAttributes();
            lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            getWindow().setAttributes(lp);
        }
    }

    /** 浅色界面（如纸张笔记编辑器）时把状态栏/导航栏图标切换为深色。 */
    void applyLightBars(final boolean light) {
        lightBars = light;
        int mask = 0, flags = 0;
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController c = getWindow().getInsetsController();
            if (c == null) return;
            mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
            flags = light ? mask : 0;
            c.setSystemBarsAppearance(flags, mask);
        } else {
            View decor = getWindow().getDecorView();
            int vis = decor.getSystemUiVisibility();
            int lightFlag = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            vis = light ? (vis | lightFlag) : (vis & ~lightFlag);
            decor.setSystemUiVisibility(vis);
        }
    }

    private void configureWebView() {
        boolean debuggable = (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
        if (debuggable) WebView.setWebContentsDebuggingEnabled(true);

        WebSettings ws = webView.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setDatabaseEnabled(true);
        ws.setMediaPlaybackRequiresUserGesture(false);
        ws.setAllowFileAccess(false);
        ws.setAllowContentAccess(true);
        ws.setSupportZoom(false);
        ws.setBuiltInZoomControls(false);
        ws.setDisplayZoomControls(false);
        ws.setTextZoom(100);
        ws.setJavaScriptCanOpenWindowsAutomatically(false);
        ws.setCacheMode(WebSettings.LOAD_DEFAULT);
        ws.setUserAgentString(ws.getUserAgentString() + " FrameLingoAndroid/1.0.0");
        webView.setBackgroundColor(Color.parseColor("#0E1116"));
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);

        bridge = new NativeBridge(this, library);
        webView.addJavascriptInterface(bridge, "FrameLingoNative");

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri u = request.getUrl();
                return !(u != null && "127.0.0.1".equals(u.getHost()) && u.getPort() == port);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                if (url != null && url.startsWith("http://127.0.0.1:" + port)) {
                    pageReady = true;
                    pushInsets(true);
                    String lib = JSONObject.quote(library.currentLibrary().toString());
                    evalJs("window.__frameLingoNativeReady && window.__frameLingoNativeReady(" + lib + ")");
                }
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage msg) {
                if (msg != null) {
                    String line = msg.message() + " @" + msg.lineNumber() + " " + msg.sourceId();
                    if (msg.messageLevel() == ConsoleMessage.MessageLevel.ERROR) Log.e(TAG, line);
                    else Log.d(TAG, line);
                }
                return true;
            }

            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (fileCallback != null) {
                    try { fileCallback.onReceiveValue(null); } catch (Exception ignored) { /* ignore */ }
                }
                fileCallback = callback;
                try {
                    Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                    i.addCategory(Intent.CATEGORY_OPENABLE);
                    i.setType("*/*");
                    i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                    i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    startActivityForResult(i, REQ_FILE);
                    return true;
                } catch (Exception e) {
                    fileCallback = null;
                    return false;
                }
            }
        });
    }

    // ---------------- 安全区 ----------------

    private void updateInsets(WindowInsets insets) {
        if (insets == null) return;
        int top, bottom, left, right, ime = 0;
        float d = getResources().getDisplayMetrics().density;
        if (Build.VERSION.SDK_INT >= 30) {
            if (immersive) {
                Insets cut = insets.getInsets(WindowInsets.Type.displayCutout());
                top = 0; bottom = 0; left = cut.left; right = cut.right;
            } else {
                Insets all = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                top = all.top; bottom = all.bottom; left = all.left; right = all.right;
                Insets imeInsets = insets.getInsets(WindowInsets.Type.ime());
                ime = Math.round(imeInsets.bottom / d);
            }
        } else {
            if (immersive) {
                top = 0; bottom = 0; left = 0; right = 0;
            } else {
                top = insets.getSystemWindowInsetTop();
                bottom = insets.getSystemWindowInsetBottom();
                left = insets.getSystemWindowInsetLeft();
                right = insets.getSystemWindowInsetRight();
            }
        }
        int t = Math.round(top / d), b = Math.round(bottom / d), l = Math.round(left / d), r = Math.round(right / d);
        if (t != insetTop || b != insetBottom || l != insetLeft || r != insetRight || ime != insetIme) {
            insetTop = t; insetBottom = b; insetLeft = l; insetRight = r; insetIme = ime;
            pushInsets(false);
        }
    }

    private void pushInsets(boolean force) {
        if (webView == null) return;
        if (insetTop < 0) return;
        final String js = "window.__frameLingoSetInsets && window.__frameLingoSetInsets({top:" + insetTop
                + ",right:" + insetRight + ",bottom:" + insetBottom + ",left:" + insetLeft + ",ime:" + insetIme + "})";
        if (force) {
            // 页面刚加载完：延迟一点再发一次，确保模块脚本已经挂好回调
            main.postDelayed(() -> evalJs(js), 60);
        }
        evalJs(js);
    }

    // ---------------- 沉浸式 ----------------

    void applyImmersive(final boolean on) {
        if (immersive == on) return;
        immersive = on;
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController c = getWindow().getInsetsController();
            if (c != null) {
                if (on) {
                    c.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                    c.hide(WindowInsets.Type.systemBars());
                } else {
                    c.show(WindowInsets.Type.systemBars());
                }
            }
        } else {
            View decor = getWindow().getDecorView();
            int flags = decor.getSystemUiVisibility();
            if (on) {
                flags |= View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                        | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION;
            } else {
                flags &= ~(View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
            }
            decor.setSystemUiVisibility(flags);
        }
        View root = webView == null ? null : (View) webView.getParent();
        if (root != null) root.requestApplyInsets();
        if (webView != null) webView.requestApplyInsets();
        main.postDelayed(() -> {
            View r = webView == null ? null : (View) webView.getParent();
            if (r != null) r.requestApplyInsets();
            if (webView != null) webView.requestApplyInsets();
            applyLightBars(lightBars);
        }, 150);
    }

    // ---------------- 文件夹选择与扫描 ----------------

    void launchFolderPicker(final int req) {
        runOnUiThread(() -> {
            try {
                Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
                i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                        | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
                Uri initial = null;
                if (req == REQ_VIDEO) {
                    initial = library.getVideoTree();
                    if (initial == null) {
                        try { initial = DocumentsContract.buildDocumentUri("com.android.externalstorage.documents", "primary:Movies"); } catch (Exception ignored) { /* ignore */ }
                    }
                } else if (req == REQ_NOTES) {
                    initial = library.getNotesTree();
                    if (initial == null) {
                        try { initial = DocumentsContract.buildDocumentUri("com.android.externalstorage.documents", "primary:Documents"); } catch (Exception ignored) { /* ignore */ }
                    }
                } else if (req == REQ_OBSIDIAN) {
                    initial = library.getObsidianTree();
                    if (initial == null) {
                        try { initial = DocumentsContract.buildDocumentUri("com.android.externalstorage.documents", "primary:Documents"); } catch (Exception ignored) { /* ignore */ }
                    }
                }
                if (initial != null) {
                    try { i.putExtra("android.provider.extra.INITIAL_URI", initial); } catch (Exception ignored) { /* ignore */ }
                }
                startActivityForResult(i, req);
            } catch (Exception e) {
                Log.e(TAG, "无法打开文件夹选择器", e);
                evalJs("window.__frameLingoNativeToast && window.__frameLingoNativeToast('无法打开系统文件夹选择器')");
            }
        });
    }

    void rescanAndNotify() {
        evalJs("window.__frameLingoOnLibraryScanning && window.__frameLingoOnLibraryScanning()");
        Thread t = new Thread(() -> {
            final String json = library.rescan();
            evalJs("window.__frameLingoNativeLibrary && window.__frameLingoNativeLibrary(" + JSONObject.quote(json) + ")");
        }, "fl-scan");
        t.setDaemon(true);
        t.start();
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_FILE) {
            ValueCallback<Uri[]> cb = fileCallback;
            fileCallback = null;
            if (cb == null) return;
            if (resultCode != RESULT_OK || data == null) { cb.onReceiveValue(null); return; }
            ArrayList<Uri> uris = new ArrayList<>();
            ClipData clip = data.getClipData();
            if (clip != null) {
                for (int i = 0; i < clip.getItemCount(); i++) {
                    Uri u = clip.getItemAt(i).getUri();
                    if (u != null) uris.add(u);
                }
            } else if (data.getData() != null) {
                uris.add(data.getData());
            }
            cb.onReceiveValue(uris.isEmpty() ? null : uris.toArray(new Uri[0]));
            return;
        }
        if (resultCode != RESULT_OK || data == null || data.getData() == null) return;
        Uri uri = data.getData();
        if (requestCode == REQ_VIDEO) {
            int take = Intent.FLAG_GRANT_READ_URI_PERMISSION;
            try {
                getContentResolver().takePersistableUriPermission(uri, (data.getFlags() & Intent.FLAG_GRANT_READ_URI_PERMISSION) | take);
            } catch (Exception e) {
                try { getContentResolver().takePersistableUriPermission(uri, take); } catch (Exception ignored) { /* ignore */ }
            }
            library.setVideoTree(uri);
            rescanAndNotify();
            String json = JSONObject.quote(library.currentLibrary().toString());
            evalJs("window.__frameLingoOnVideoFolderPicked && window.__frameLingoOnVideoFolderPicked(" + json + ")");
        } else if (requestCode == REQ_NOTES) {
            try {
                int take = (data.getFlags() & (Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION))
                        | Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION;
                getContentResolver().takePersistableUriPermission(uri, take);
            } catch (Exception e) {
                try { getContentResolver().takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION); } catch (Exception ignored) { /* ignore */ }
            }
            library.setNotesTree(uri);
            String json = JSONObject.quote(library.currentLibrary().toString());
            evalJs("window.__frameLingoNativeLibrary && window.__frameLingoNativeLibrary(" + json + ")");
            evalJs("window.__frameLingoOnNotesFolderPicked && window.__frameLingoOnNotesFolderPicked(" + json + ")");
        } else if (requestCode == REQ_OBSIDIAN) {
            try {
                int take = (data.getFlags() & (Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION))
                        | Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION;
                getContentResolver().takePersistableUriPermission(uri, take);
            } catch (Exception e) {
                try { getContentResolver().takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION); } catch (Exception ignored) { /* ignore */ }
            }
            library.setObsidianTree(uri);
            String json = JSONObject.quote(library.currentLibrary().toString());
            evalJs("window.__frameLingoNativeLibrary && window.__frameLingoNativeLibrary(" + json + ")");
            evalJs("window.__frameLingoOnObsidianFolderPicked && window.__frameLingoOnObsidianFolderPicked(" + json + ")");
        }
    }

    // ---------------- 返回键与生命周期 ----------------

    @Override
    public void onBackPressed() {
        if (webView == null) { super.onBackPressed(); return; }
        webView.evaluateJavascript(
                "(function(){ try { return (window.__frameLingoHandleBack && window.__frameLingoHandleBack()) ? true : false; } catch(e){ return false; } })()",
                value -> {
                    boolean handled = "true".equals(value) || "\"true\"".equals(value) || "1".equals(value) || "\"1\"".equals(value);
                    if (handled) return;
                    long now = SystemClock.elapsedRealtime();
                    if (now - lastBackAt < 2000) { finish(); return; }
                    lastBackAt = now;
                    evalJs("window.__frameLingoNativeToast && window.__frameLingoNativeToast('再按一次返回键退出帧语')");
                });
    }

    @Override
    protected void onPause() {
        super.onPause();
        evalJs("window.__frameLingoOnPause && window.__frameLingoOnPause()");
        if (webView != null) webView.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) webView.onResume();
        evalJs("window.__frameLingoOnResume && window.__frameLingoOnResume()");
        applyLightBars(lightBars);
        View root = webView == null ? null : (View) webView.getParent();
        if (root != null) root.requestApplyInsets();
    }

    @Override
    protected void onDestroy() {
        if (server != null) server.stop();
        if (webView != null) {
            try {
                webView.removeJavascriptInterface("FrameLingoNative");
                webView.destroy();
            } catch (Exception ignored) { /* ignore */ }
            webView = null;
        }
        super.onDestroy();
    }

    // ---------------- 供桥调用的工具 ----------------

    void evalJs(final String js) {
        runOnUiThread(() -> {
            if (webView == null) return;
            try { webView.evaluateJavascript(js, null); } catch (Exception ignored) { /* ignore */ }
        });
    }
}
