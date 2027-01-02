// 与 Android 壳（FrameLingoNative）通信。非 Android 环境里全部函数都有安全回退。
const pendingHttp = new Map();
let httpSeq = 0;

export function isNative() {
  return typeof window.FrameLingoNative !== 'undefined' && window.FrameLingoNative !== null;
}

function native() {
  return window.FrameLingoNative;
}

function parseJsonSafe(raw, fallback = null) {
  if (raw && typeof raw === 'object') return raw;
  try { return JSON.parse(String(raw || '')); } catch { return fallback; }
}

export function getNativeLibrary() {
  if (!isNative()) return {};
  try { return parseJsonSafe(native().getLibrary(), {}) || {}; } catch { return {}; }
}

/** 读取某个视频所在文件夹里的全部字幕（名称 + 文本）；旧壳没有该方法时返回 null 由调用方回退到 subName / subText。 */
export function fetchVideoSubtitles(videoId) {
  if (!isNative() || !videoId || typeof native().getVideoSubtitles !== 'function') return null;
  try {
    const res = parseJsonSafe(native().getVideoSubtitles(String(videoId)), null);
    if (!res || res.ok === false || !Array.isArray(res.subs)) return null;
    return res.subs
      .filter((s) => s && typeof s.name === 'string' && typeof s.text === 'string' && s.text.trim())
      .map((s) => ({ name: s.name, text: s.text }));
  } catch { return null; }
}

export function chooseVideoFolder() {
  if (!isNative()) return false;
  try { native().chooseVideoFolder(); return true; } catch { return false; }
}

export function rescanVideoFolder() {
  if (!isNative()) return false;
  try { native().rescanFolder(); return true; } catch { return false; }
}

export function chooseNotesFolder() {
  if (!isNative()) return false;
  try { native().chooseNotesFolder(); return true; } catch { return false; }
}

export function chooseObsidianFolder() {
  if (!isNative() || typeof native().chooseObsidianFolder !== 'function') return false;
  try { native().chooseObsidianFolder(); return true; } catch { return false; }
}

export function writeObsidianFile(relativePath, mime, base64) {
  if (!isNative() || typeof native().writeObsidianFile !== 'function') {
    return { ok: false, code: 'unsupported', error: '当前环境不支持写入 Obsidian 文件夹' };
  }
  try {
    return parseJsonSafe(native().writeObsidianFile(String(relativePath || ''), String(mime || ''), String(base64 || '')), { ok: false, error: '写入失败' });
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
}

export function readObsidianFile(relativePath, maxBytes = 2 * 1024 * 1024) {
  if (!isNative() || typeof native().readObsidianFile !== 'function') {
    return { ok: false, code: 'unsupported', error: '当前版本不支持读取 Obsidian 文件，请更新 APK' };
  }
  try {
    return parseJsonSafe(native().readObsidianFile(String(relativePath || ''), Number(maxBytes) || 2 * 1024 * 1024), { ok: false, error: '读取失败' });
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
}

export function deleteObsidianPath(relativePath, recursive = true) {
  if (!isNative() || typeof native().deleteObsidianPath !== 'function') {
    return { ok: false, code: 'unsupported', error: '当前版本不支持清理 Obsidian 附件，请更新 APK' };
  }
  try {
    return parseJsonSafe(native().deleteObsidianPath(String(relativePath || ''), Boolean(recursive)), { ok: false, error: '删除失败' });
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
}

export function finishApp() {
  if (!isNative()) return;
  try { native().finishApp(); } catch { /* noop */ }
}

export function setNativeImmersive(on) {
  if (!isNative()) return false;
  try { native().setImmersive(Boolean(on)); return true; } catch { return false; }
}

export function setNativeLightBars(on) {
  if (!isNative() || typeof native().setLightBars !== 'function') return false;
  try { native().setLightBars(Boolean(on)); return true; } catch { return false; }
}

export function saveNativeTextFile(filename, mime, text) {
  if (!isNative() || typeof native().saveTextFile !== 'function') {
    return { ok: false, code: 'unsupported', error: '当前环境不支持原生保存' };
  }
  try {
    return parseJsonSafe(native().saveTextFile(String(filename), String(mime || ''), String(text || '')), { ok: false, error: '保存失败' });
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
}

export function syncNoteFile(id, filename, markdown, subfolder = '') {
  if (!isNative() || typeof native().syncNoteFile !== 'function') return { ok: true, skipped: true };
  try {
    return parseJsonSafe(native().syncNoteFile(String(id), String(filename), String(markdown || ''), String(subfolder || '')), { ok: true });
  } catch { return { ok: false }; }
}

/** 把一段原声（base64）写成笔记文件夹里的旁路音频文件；key 形如 `<noteId>#a1`，随笔记改名 / 删除一并处理。 */
export function syncNoteAudioFile(id, filename, mime, base64, subfolder = '') {
  if (!isNative() || typeof native().syncNoteAudio !== 'function') return { ok: true, skipped: true };
  try {
    return parseJsonSafe(native().syncNoteAudio(String(id), String(filename), String(mime || 'audio/wav'), String(base64 || ''), String(subfolder || '')), { ok: true });
  } catch { return { ok: false }; }
}

export function removeNoteFile(id) {
  if (!isNative() || typeof native().removeNoteFile !== 'function') return;
  try { native().removeNoteFile(String(id)); } catch { /* noop */ }
}

// 通过原生 HttpURLConnection 发起请求（Android 上不存在本机 Node 代理）。
// 返回 { ok, status, headers, body } 或 { ok:false, aborted?, error, detail }。
export function nativeHttp({ url, method = 'POST', headers = {}, body = '', timeoutMs = 120000, signal } = {}) {
  return new Promise((resolve, reject) => {
    if (!isNative() || typeof native().httpRequest !== 'function') {
      const err = new Error('当前环境没有原生网络桥');
      err.code = 'ENOBRIDGE';
      reject(err);
      return;
    }
    if (signal?.aborted) {
      const err = new Error('Aborted');
      err.name = 'AbortError';
      reject(err);
      return;
    }
    const id = `h${++httpSeq}`;
    const entry = { resolve, reject, signal, onAbort: null };
    entry.onAbort = () => {
      if (!pendingHttp.has(id)) return;
      pendingHttp.delete(id);
      try { native().cancelHttp(id); } catch { /* noop */ }
      const err = new Error('Aborted');
      err.name = 'AbortError';
      reject(err);
    };
    pendingHttp.set(id, entry);
    try { signal?.addEventListener('abort', entry.onAbort, { once: true }); } catch { /* noop */ }
    try {
      native().httpRequest(id, String(url), String(method), JSON.stringify(headers || {}), String(body ?? ''), Number(timeoutMs) || 120000);
    } catch (err) {
      pendingHttp.delete(id);
      reject(err);
    }
  });
}

// 注册 Android 壳注入到 window 上的回调；桌面浏览器里不会调用，安全无副作用。
const nativeHandlers = {};

export function installNativeCallbacks(handlers = {}) {
  Object.assign(nativeHandlers, handlers || {});
  if (typeof window === 'undefined') return;
  const safe = (fn) => (...args) => {
    try { return fn ? fn(...args) : undefined; } catch (err) { console.error('[FrameLingo] native callback error', err); return undefined; }
  };
  window.__frameLingoNativeResolve = resolveNativeHttp;
  window.__frameLingoSetInsets = (o) => {
    const root = document.documentElement;
    const px = (v) => `${Math.max(0, Math.round(Number(v) || 0))}px`;
    root.style.setProperty('--inset-top', px(o?.top));
    root.style.setProperty('--inset-right', px(o?.right));
    root.style.setProperty('--inset-bottom', px(o?.bottom));
    root.style.setProperty('--inset-left', px(o?.left));
    root.style.setProperty('--inset-ime', px(o?.ime));
    root.classList.add('is-native');
  };
  window.__frameLingoNativeReady = safe((json) => nativeHandlers.ready?.(parseJsonSafe(json, {}) || {}));
  window.__frameLingoNativeLibrary = safe((json) => nativeHandlers.library?.(parseJsonSafe(json, {}) || {}));
  window.__frameLingoOnLibraryScanning = safe(() => nativeHandlers.scanning?.());
  window.__frameLingoOnVideoFolderPicked = safe((json) => nativeHandlers.videoPicked?.(parseJsonSafe(json, {}) || {}));
  window.__frameLingoOnNotesFolderPicked = safe((json) => nativeHandlers.notesPicked?.(parseJsonSafe(json, {}) || {}));
  window.__frameLingoOnObsidianFolderPicked = safe((json) => nativeHandlers.obsidianPicked?.(parseJsonSafe(json, {}) || {}));
  window.__frameLingoOnPause = safe(() => nativeHandlers.pause?.());
  window.__frameLingoOnResume = safe(() => nativeHandlers.resume?.());
  window.__frameLingoNativeToast = safe((msg) => nativeHandlers.toast?.(String(msg || '')));
  window.__frameLingoHandleBack = () => {
    try { return Boolean(nativeHandlers.back?.()); } catch (err) { console.error('[FrameLingo] back handler error', err); return false; }
  };
}

export function resolveNativeHttp(id, rawJson) {
  const key = String(id || '');
  const entry = pendingHttp.get(key);
  if (!entry) return;
  pendingHttp.delete(key);
  try { entry.signal?.removeEventListener('abort', entry.onAbort); } catch { /* noop */ }
  const data = parseJsonSafe(rawJson, null);
  if (!data) {
    entry.resolve({ ok: false, error: '原生网络返回无法解析', detail: String(rawJson || '').slice(0, 300) });
    return;
  }
  entry.resolve(data);
}
