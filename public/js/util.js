// 通用工具：DOM、时间、图标、提示条、Markdown
import { isNative, saveNativeTextFile } from './bridge.js';

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function esc(value = '') {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function clamp(v, min, max) { return Math.min(max, Math.max(min, v)); }

export function uid(prefix = 'id') {
  const s = (globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`);
  return `${prefix}-${s}`;
}

export function formatTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) sec = 0;
  const total = Math.floor(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function relativeTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const now = new Date();
  const diff = Date.now() - ts;
  if (diff < 60_000) return '刚刚';
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  if (ts >= dayStart) return `今天 ${hm}`;
  if (ts >= dayStart - 86400_000) return `昨天 ${hm}`;
  if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}

export function truncate(str = '', n = 40) {
  const s = String(str).replace(/\s+/g, ' ').trim();
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

export function getExt(name = '') {
  const clean = String(name).split(/[?#]/)[0];
  const i = clean.lastIndexOf('.');
  return i >= 0 ? clean.slice(i + 1).toLowerCase() : '';
}

const VIDEO_EXTS = new Set(['mp4', 'm4v', 'webm', 'mov', 'mkv', 'avi', 'ogv', 'ogg', 'ts', 'm2ts', 'flv', '3gp', 'mpg', 'mpeg']);
const SUB_EXTS = new Set(['srt', 'vtt']);
export function isVideoFile(file) {
  if (!file) return false;
  const ext = getExt(file.name);
  if (VIDEO_EXTS.has(ext)) return true;
  return /^video\//i.test(file.type || '') && !SUB_EXTS.has(ext);
}
export function isSubtitleFile(file) {
  if (!file) return false;
  const ext = getExt(file.name);
  return SUB_EXTS.has(ext) || /^text\/(vtt|plain)$/i.test(file.type || '') && ext !== 'txt' ? SUB_EXTS.has(ext) : SUB_EXTS.has(ext);
}

export function baseName(name = '') {
  return String(name).replace(/\.[^.]+$/, '');
}

// ---------- 下载 / 保存 ----------
export function downloadBlob(filename, blob) {
  if (isNative()) {
    blob.text().then((text) => {
      const res = saveNativeTextFile(filename, blob.type || 'text/plain;charset=utf-8', text);
      if (!res.ok) nativeSaveFailed(res);
    }).catch((err) => toast(`保存失败：${err.message}`, { type: 'error' }));
    return true;
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  return true;
}
function nativeSaveFailed(res) {
  if (res?.code === 'no-folder') {
    toast('还没有指定笔记文件夹：先回到首页，在「笔记文件夹」里选一个目录', { type: 'warn', duration: 5200 });
  } else {
    toast(`保存到笔记文件夹失败：${res?.error || '未知错误'}`, { type: 'error', duration: 5200 });
  }
}
export function downloadText(filename, text, mime = 'text/plain;charset=utf-8') {
  if (isNative()) {
    const res = saveNativeTextFile(filename, mime, text);
    if (!res.ok) { nativeSaveFailed(res); return false; }
    return true;
  }
  return downloadBlob(filename, new Blob([text], { type: mime }));
}

// ---------- 图标（24px 线性） ----------
const ICONS = {
  sparkles: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3z"/><path d="M19 15.2l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8.8-2z"/>',
  play: '<path d="M8 5.2v13.6L19 12 8 5.2z" fill="currentColor" stroke="none"/>',
  pause: '<rect x="6.5" y="5" width="4" height="14" rx="1.2" fill="currentColor" stroke="none"/><rect x="13.5" y="5" width="4" height="14" rx="1.2" fill="currentColor" stroke="none"/>',
  replay: '<path d="M4 12a8 8 0 108-8H8.5"/><path d="M8 1.5L4.5 4 8 6.5"/>',
  note: '<path d="M5 4.5A1.5 1.5 0 016.5 3H18a1.5 1.5 0 011.5 1.5V21l-7.2-4.2L5 21V4.5z"/><path d="M9 8h6M9 11.5h4"/>',
  noteAdd: '<path d="M5 4.5A1.5 1.5 0 016.5 3H18a1.5 1.5 0 011.5 1.5V21l-7.2-4.2L5 21V4.5z"/><path d="M12 7.5v5M9.5 10h5"/>',
  copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="2"/><path d="M15.5 8.5V6a1.5 1.5 0 00-1.5-1.5H6A1.5 1.5 0 004.5 6v8A1.5 1.5 0 006 15.5h2.5"/>',
  check: '<path d="M4.5 12.5l5 5 10-11"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  trash: '<path d="M4 7h16M9 7V4.8h6V7M6.5 7l.9 12.2A1.5 1.5 0 008.9 20.5h6.2a1.5 1.5 0 001.5-1.3L17.5 7"/><path d="M10 11v5.5M14 11v5.5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  pen: '<path d="M4 20l1.2-4.2L16.4 4.6a1.8 1.8 0 012.5 0l.5.5a1.8 1.8 0 010 2.5L8.2 18.8 4 20z"/><path d="M14.5 6.5l3 3"/>',
  marker: '<path d="M9 14.5l-3.8 3.8-1.7 1.9 2.7-.5 4.3-3.8"/><path d="M10.5 15.8L18.7 7.6a1.8 1.8 0 00-2.5-2.5L7.9 13.2l2.6 2.6z"/><path d="M5 21h14"/>',
  eraser: '<path d="M8.5 19.5L3.8 14.8a1.6 1.6 0 010-2.3l9-9a1.6 1.6 0 012.3 0l5.2 5.2a1.6 1.6 0 010 2.3l-7.5 8.5H8.5z"/><path d="M8.5 8.5l7 7M9.5 19.5H20"/>',
  undo: '<path d="M8.5 5.5L4 10l4.5 4.5"/><path d="M4 10h10a5.5 5.5 0 010 11h-2.5"/>',
  volume: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9a4.2 4.2 0 010 6"/><path d="M18.2 6.5a7.8 7.8 0 010 11"/>',
  mute: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M16 9.5l5 5M21 9.5l-5 5"/>',
  cc: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="M10.5 10.2a2.4 2.4 0 100 3.6M17 10.2a2.4 2.4 0 100 3.6"/>',
  fullscreen: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  exitFullscreen: '<path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/>',
  settings: '<circle cx="12" cy="12" r="3.2"/><path d="M19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.9 2.9l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.9-2.9l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.9-2.9l.1.1a1.7 1.7 0 001.8.3h.1a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.9 2.9l-.1.1a1.7 1.7 0 00-.3 1.8v.1a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z"/>',
  upload: '<path d="M12 16V4M7.5 8.5L12 4l4.5 4.5"/><path d="M4 15v3.5A1.5 1.5 0 005.5 20h13a1.5 1.5 0 001.5-1.5V15"/>',
  download: '<path d="M12 4v12M7.5 11.5L12 16l4.5-4.5"/><path d="M4 16v2.5A1.5 1.5 0 005.5 20h13a1.5 1.5 0 001.5-1.5V16"/>',
  book: '<path d="M4 5.5A2.5 2.5 0 016.5 3H20v15.5H6.5A2.5 2.5 0 004 21V5.5z"/><path d="M4 18.5A2.5 2.5 0 016.5 16H20"/><path d="M8.5 7.5h7M8.5 11h4.5"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>',
  speaker: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9a4.2 4.2 0 010 6"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  camera: '<path d="M4 8h3l1.5-2.5h7L17 8h3a1.5 1.5 0 011.5 1.5V18A1.5 1.5 0 0120 19.5H4A1.5 1.5 0 012.5 18V9.5A1.5 1.5 0 014 8z"/><circle cx="12" cy="13.5" r="3.4"/>',
  frame: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/><circle cx="12" cy="12" r="3"/>',
  alert: '<path d="M12 3.5L2.8 19.5h18.4L12 3.5z"/><path d="M12 9.5v4.5M12 17h.01"/>',
  info: '<circle cx="12" cy="12" r="8.8"/><path d="M12 11v5.5M12 7.6h.01"/>',
  arrowRight: '<path d="M4.5 12h15M13.5 6l6 6-6 6"/>',
  arrowLeft: '<path d="M19.5 12h-15M10.5 6l-6 6 6 6"/>',
  chevronDown: '<path d="M6 9l6 6 6-6"/>',
  chevronLeft: '<path d="M15 5l-7 7 7 7"/>',
  chevronRight: '<path d="M9 5l7 7-7 7"/>',
  stepBack: '<path d="M6 5v14"/><path d="M19 6.5v11L9.5 12 19 6.5z" fill="currentColor" stroke="none"/>',
  stepFwd: '<path d="M18 5v14"/><path d="M5 6.5v11L14.5 12 5 6.5z" fill="currentColor" stroke="none"/>',
  folder: '<path d="M3.5 7A1.5 1.5 0 015 5.5h4.2l2 2.2H19a1.5 1.5 0 011.5 1.5V18a1.5 1.5 0 01-1.5 1.5H5A1.5 1.5 0 013.5 18V7z"/>',
  key: '<circle cx="8" cy="15.5" r="3.7"/><path d="M10.8 12.8L20 3.5M16.2 7.3l2.6 2.6M13.6 9.9l2 2"/>',
  eye: '<path d="M2.8 12S6.2 5.8 12 5.8 21.2 12 21.2 12 17.8 18.2 12 18.2 2.8 12 2.8 12z"/><circle cx="12" cy="12" r="2.8"/>',
  eyeOff: '<path d="M4 4l16 16M10 6.1A9.7 9.7 0 0112 5.8c5.8 0 9.2 6.2 9.2 6.2a16 16 0 01-2.7 3.5M6.2 7.9A16 16 0 002.8 12s3.4 6.2 9.2 6.2c1.1 0 2.1-.2 3-.5"/>',
  refresh: '<path d="M20 11a8 8 0 10-2.3 6.3"/><path d="M20 4.5V11h-6.3"/>',
  loop: '<path d="M17 2.8l3.2 3.2L17 9.2"/><path d="M3.8 11.4V10a4 4 0 014-4h12.4"/><path d="M7 21.2L3.8 18 7 14.8"/><path d="M20.2 12.6V14a4 4 0 01-4 4H3.8"/>',
  scissors: '<circle cx="6" cy="6.5" r="2.4"/><circle cx="6" cy="17.5" r="2.4"/><path d="M8.2 8.1L20 17.6M8.2 15.9L20 6.4"/>',
  sliders: '<path d="M4 7h8M16.5 7H20M4 17h3.5M12 17h8"/><circle cx="14.2" cy="7" r="2.1"/><circle cx="9.8" cy="17" r="2.1"/>',
  stop: '<rect x="6.5" y="6.5" width="11" height="11" rx="2.6" fill="currentColor" stroke="none"/>',
  spark: '<path d="M12 2.5l2.3 7.2 7.2 2.3-7.2 2.3L12 21.5l-2.3-7.2L2.5 12l7.2-2.3L12 2.5z"/>',
  medal: '<circle cx="12" cy="14.2" r="5.2"/><path d="M8.6 9.6L6.2 3.2h4.9L12 6.6l.9-3.4h4.9l-2.4 6.4"/><path d="M12 11.8l.9 1.9 2.1.3-1.5 1.5.4 2.1-1.9-1-1.9 1 .4-2.1-1.5-1.5 2.1-.3.9-1.9z"/>',
  trophy: '<path d="M7.5 4h9v5.2a4.5 4.5 0 01-9 0V4z"/><path d="M7.5 6H4.8v1.8a3 3 0 003 3M16.5 6h2.7v1.8a3 3 0 01-3 3M12 13.7V17M8.8 20h6.4M10 17h4v3"/>',
  crown: '<path d="M4 8.2l4.1 3.1L12 4.8l3.9 6.5L20 8.2l-1.7 10.2H5.7L4 8.2z"/><path d="M5.7 18.4h12.6"/>',
  chat: '<path d="M4 5.5h16a1.5 1.5 0 011.5 1.5v8.5a1.5 1.5 0 01-1.5 1.5H10l-4.5 3.5V17H4a1.5 1.5 0 01-1.5-1.5V7A1.5 1.5 0 014 5.5z"/>',
  keyboard: '<rect x="2.5" y="6" width="19" height="12" rx="2.5"/><path d="M6.5 10h.01M10 10h.01M13.5 10h.01M17 10h.01M7 14h10"/>',
  external: '<path d="M14 4h6v6M20 4l-9 9M18 14v4.5a1.5 1.5 0 01-1.5 1.5h-11A1.5 1.5 0 014 18.5v-11A1.5 1.5 0 015.5 6H10"/>',
};

export function icon(name, cls = '') {
  return `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`;
}

// ---------- Toast ----------
export function toast(message, opts = {}) {
  const { type = 'info', duration, action = null } = opts;
  const host = $('#toasts');
  if (!host) return null;
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.setAttribute('role', type === 'error' ? 'alert' : 'status');
  const ic = type === 'success' ? 'check' : type === 'error' ? 'alert' : type === 'warn' ? 'alert' : 'info';
  el.innerHTML = `<span class="toast-ic">${icon(ic)}</span><span class="toast-msg"></span>`;
  el.querySelector('.toast-msg').textContent = message;
  let timer = null;
  const close = () => {
    if (!el.isConnected) return;
    el.classList.add('is-leaving');
    setTimeout(() => el.remove(), 220);
  };
  if (action && action.label) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'toast-action';
    btn.textContent = action.label;
    btn.addEventListener('click', () => {
      try { action.onClick?.(); } catch (e) { console.error(e); }
      close();
    });
    el.appendChild(btn);
  }
  const x = document.createElement('button');
  x.type = 'button';
  x.className = 'toast-x';
  x.setAttribute('aria-label', '关闭提示');
  x.innerHTML = icon('x');
  x.addEventListener('click', close);
  el.appendChild(x);
  host.appendChild(el);
  while (host.children.length > 4) host.firstElementChild.remove();
  const ms = duration ?? (action ? 6500 : type === 'error' ? 5200 : 3600);
  timer = setTimeout(close, ms);
  el.addEventListener('mouseenter', () => clearTimeout(timer));
  el.addEventListener('mouseleave', () => { timer = setTimeout(close, 1600); });
  return { close, el };
}

// ---------- 自定义确认框 ----------
export function confirmDialog({ title = '请确认', message = '', confirmText = '确定', cancelText = '取消', danger = false } = {}) {
  return new Promise((resolve) => {
    const modal = $('#modal-confirm');
    const ok = $('#confirm-ok');
    const cancel = $('#confirm-cancel');
    const titleEl = $('#confirm-title');
    const msgEl = $('#confirm-message');
    if (!modal || !ok) { resolve(window.confirm(message || title)); return; }
    titleEl.textContent = title;
    msgEl.textContent = message;
    ok.textContent = confirmText;
    cancel.textContent = cancelText;
    ok.classList.toggle('btn-danger', danger);
    ok.classList.toggle('btn-primary', !danger);
    modal.classList.remove('hidden');
    const prevFocus = document.activeElement;
    let done = false;
    const finish = (val) => {
      if (done) return;
      done = true;
      modal.classList.add('hidden');
      ok.removeEventListener('click', onOk);
      cancel.removeEventListener('click', onCancel);
      modal.removeEventListener('mousedown', onBackdrop);
      document.removeEventListener('keydown', onKey, true);
      if (prevFocus && typeof prevFocus.focus === 'function') { try { prevFocus.focus({ preventScroll: true }); } catch { /* noop */ } }
      resolve(val);
    };
    const onOk = () => finish(true);
    const onCancel = () => finish(false);
    const onBackdrop = (e) => { if (e.target === modal) finish(false); };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); }
      else if (e.key === 'Enter' && (e.target === ok || e.target === cancel)) { e.preventDefault(); e.stopPropagation(); finish(e.target === ok); }
    };
    ok.addEventListener('click', onOk);
    cancel.addEventListener('click', onCancel);
    modal.addEventListener('mousedown', onBackdrop);
    document.addEventListener('keydown', onKey, true);
    setTimeout(() => (danger ? cancel : ok).focus({ preventScroll: true }), 20);
  });
}

// ---------- 轻量 Markdown 渲染（先转义，安全） ----------
function inlineMd(text) {
  return esc(text)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
}

export function renderMarkdown(md = '') {
  const lines = String(md || '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let i = 0;
  const isSpecial = (t) => /^(#{1,4}\s|>\s?|[-*•]\s+|\d+[.)、]\s+|(-{3,}|\*{3,})$)/.test(t);
  while (i < lines.length) {
    const t = lines[i].trim();
    if (!t) { i++; continue; }
    let m;
    if ((m = /^(#{1,4})\s+(.*)$/.exec(t))) {
      const level = Math.min(4, m[1].length + 1);
      out.push(`<h${level}>${inlineMd(m[2])}</h${level}>`);
      i++;
      continue;
    }
    if (/^>\s?/.test(t)) {
      const buf = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        buf.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      out.push(`<blockquote>${buf.map(inlineMd).join('<br>')}</blockquote>`);
      continue;
    }
    if (/^[-*•]\s+/.test(t)) {
      const items = [];
      while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
        let item = lines[i].trim().replace(/^[-*•]\s+/, '');
        i++;
        while (i < lines.length && lines[i].trim() && !isSpecial(lines[i].trim())) {
          item += ` ${lines[i].trim()}`;
          i++;
        }
        items.push(`<li>${inlineMd(item)}</li>`);
      }
      out.push(`<ul>${items.join('')}</ul>`);
      continue;
    }
    if (/^\d+[.)、]\s+/.test(t)) {
      const items = [];
      while (i < lines.length && /^\d+[.)、]\s+/.test(lines[i].trim())) {
        let item = lines[i].trim().replace(/^\d+[.)、]\s+/, '');
        i++;
        while (i < lines.length && lines[i].trim() && !isSpecial(lines[i].trim())) {
          item += ` ${lines[i].trim()}`;
          i++;
        }
        items.push(`<li>${inlineMd(item)}</li>`);
      }
      out.push(`<ol>${items.join('')}</ol>`);
      continue;
    }
    if (/^(-{3,}|\*{3,})$/.test(t)) { out.push('<hr>'); i++; continue; }
    const buf = [t];
    i++;
    while (i < lines.length && lines[i].trim() && !isSpecial(lines[i].trim())) {
      buf.push(lines[i].trim());
      i++;
    }
    out.push(`<p>${buf.map(inlineMd).join('<br>')}</p>`);
  }
  return out.join('\n');
}

export function stripMarkdown(md = '') {
  return String(md || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^#{1,4}\s+/gm, '')
    .replace(/^>\s?/gm, '')
    .replace(/^[-*•]\s+/gm, '')
    .replace(/^\d+[.)、]\s+/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

export function escapeRegExp(s = '') {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function highlightText(text = '', query = '') {
  const q = String(query || '').trim();
  if (!q) return esc(text);
  const re = new RegExp(`(${escapeRegExp(q)})`, 'gi');
  const parts = String(text).split(re);
  return parts.map((p, idx) => (idx % 2 === 1 ? `<mark>${esc(p)}</mark>` : esc(p))).join('');
}

export function deepClone(obj) {
  try { return structuredClone(obj); } catch { return JSON.parse(JSON.stringify(obj)); }
}
