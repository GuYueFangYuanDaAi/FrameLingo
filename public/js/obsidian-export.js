// Obsidian 一键导入的纯数据逻辑（无 DOM 依赖，可在 Node 中直接测试）：
// - 把帧语笔记整理成 Obsidian 原生结构：按视频归类文件夹平行放置 + 每篇笔记同名 .assets 附件目录
// - Markdown 使用 YAML frontmatter + ![[Wikilink]] 嵌入批注图 / 原图 / 原声 WAV
// - 批注图、原图、原声 WAV 与完整结构化数据 JSON（strokes / analysis / comments 等）全部保留
// - 生成 store ZIP 导入包（不依赖第三方库）
import { sanitizeAudioClips, formatAudioClock } from './audio-clip.js';
import { categoryFolderName, sanitizeCategory } from './note-category.js';
import { noteGrowth } from './note-growth.js';

export const OBSIDIAN_EXPORT_VERSION = 1;
export const OBSIDIAN_UNCATEGORIZED = '未归类';
export const OBSIDIAN_FRONTMATTER_SOURCE = 'framelingo';
export const OBSIDIAN_MANIFEST_NAME = '.framelingo-export.json';

const enc = new TextEncoder();
const pad2 = (n) => String(n).padStart(2, '0');

function formatClock(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = Math.floor(s % 60);
  return h > 0 ? `${h}:${pad2(m)}:${pad2(ss)}` : `${pad2(m)}:${pad2(ss)}`;
}

export function bytesToBase64(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  let bin = '';
  const CH = 0x8000;
  for (let i = 0; i < u8.length; i += CH) {
    bin += String.fromCharCode.apply(null, u8.subarray(i, Math.min(u8.length, i + CH)));
  }
  if (typeof btoa === 'function') return btoa(bin);
  return Buffer.from(u8).toString('base64');
}

export function base64ToBytes(b64) {
  const s = String(b64 || '').replace(/\s+/g, '');
  if (!s) return new Uint8Array(0);
  if (typeof atob === 'function') {
    const bin = atob(s);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
    return out;
  }
  return new Uint8Array(Buffer.from(s, 'base64'));
}

/** data URL → { mime, base64, bytes }；不合法返回 null。 */
export function parseDataUrl(dataUrl) {
  const m = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/i.exec(String(dataUrl || '').trim());
  if (!m) return null;
  const mime = String(m[1] || 'application/octet-stream').toLowerCase();
  const base64 = m[2] ? String(m[3] || '').replace(/\s+/g, '') : '';
  const bytes = m[2] ? base64ToBytes(base64) : enc.encode(decodeURIComponent(m[3] || ''));
  if (!bytes.length) return null;
  return { mime, base64: m[2] ? base64 : bytesToBase64(bytes), bytes };
}

/** Obsidian 安全文件名：去掉 \\ / : * ? " < > | # ^ [ ] 与控制字符，压缩空白，去首尾点，限制长度。 */
export function sanitizeObsidianFilename(raw, fallback = '未命名笔记', maxLen = 64) {
  let s = String(raw ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/[\\/:*?"<>|#^[\]]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  while (s.startsWith('.')) s = s.slice(1).trim();
  s = s.replace(/[. ]+$/g, '');
  if (s.length > maxLen) s = s.slice(0, maxLen).trimEnd();
  return s || fallback;
}

export function sanitizeObsidianTag(raw) {
  let s = String(raw ?? '').replace(/^#+/, '').replace(/\s+/g, '-').replace(/[,;[\]{}:]/g, '').trim();
  while (s.startsWith('.')) s = s.slice(1);
  return s.slice(0, 40);
}

export function obsidianFolderForNote(note) {
  const c = sanitizeCategory(note?.category);
  return categoryFolderName(c) || OBSIDIAN_UNCATEGORIZED;
}

export function mimeExt(mime, fallback = 'bin') {
  const m = String(mime || '').toLowerCase().split(';')[0].trim();
  const map = {
    'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif',
    'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav', 'audio/webm': 'webm',
    'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3',
    'application/json': 'json', 'text/markdown': 'md', 'text/plain': 'txt', 'application/zip': 'zip',
  };
  if (map[m]) return map[m];
  const sub = m.split('/')[1] || '';
  return (sub.replace(/[^a-z0-9]+/g, '') || fallback).slice(0, 8);
}

function shortId(id) {
  const s = String(id || '').replace(/[^A-Za-z0-9]/g, '');
  return s.slice(-6) || 'note';
}

function yamlStr(value) {
  return JSON.stringify(String(value ?? ''));
}

function cleanBase(s, fallback) {
  return sanitizeObsidianFilename(s, fallback, 64);
}

/** 一条笔记在 Obsidian 里的 Markdown 文本。 */
export function buildObsidianMarkdown(note, { exportedAt = Date.now(), annotatedFile = '', originalFile = '', audio = [], baseName = '' } = {}) {
  const n = note || {};
  const title = String(n.title || '未命名笔记').trim() || '未命名笔记';
  const category = sanitizeCategory(n.category);
  const tier = noteGrowth(n).tierDef?.label || '普通';
  const tags = [];
  const addTag = (t) => { const s = sanitizeObsidianTag(t); if (s && !tags.includes(s)) tags.push(s); };
  addTag('FrameLingo');
  if (category) addTag(category);
  for (const t of Array.isArray(n.tags) ? n.tags : []) addTag(t);
  const iso = (v) => { const ts = Number(v); return Number.isFinite(ts) && ts > 0 ? new Date(ts).toISOString() : new Date(exportedAt).toISOString(); };
  const fm = [
    '---',
    `title: ${yamlStr(title)}`,
    `tags: [${tags.map(yamlStr).join(', ')}]`,
    `category: ${yamlStr(category)}`,
    `video: ${yamlStr(n.videoName || '本地视频')}`,
    `time: ${yamlStr(formatClock(n.time || 0))}`,
    `timeSeconds: ${Math.round((Number(n.time) || 0) * 1000) / 1000}`,
    `tier: ${yamlStr(tier)}`,
    `views: ${Math.max(0, Number(n.viewCount) || 0)}`,
    `listens: ${Math.max(0, Number(n.listenCount) || 0)}`,
    `noteId: ${yamlStr(n.id || '')}`,
    `source: ${yamlStr(OBSIDIAN_FRONTMATTER_SOURCE)}`,
    `created: ${yamlStr(iso(n.createdAt))}`,
    `updated: ${yamlStr(iso(n.updatedAt))}`,
    '---',
    '',
  ];
  const lines = [...fm, `# ${title}`, ''];
  if (annotatedFile) lines.push(`![[${annotatedFile}]]`, '');
  lines.push('> [!info] 来源');
  lines.push(`> 视频：${n.videoName || '本地视频'}`);
  lines.push(`> 归类：${category || OBSIDIAN_UNCATEGORIZED} · 时间：${formatClock(n.time || 0)}`);
  if (originalFile) lines.push(`> 原图：[[${originalFile}]]`);
  lines.push('');
  const body = String(n.content || '').replace(/\r\n?/g, '\n').trimEnd();
  if (body) lines.push(body, ''); else lines.push('_（没有正文）_', '');
  if (audio.length) {
    lines.push('## 原声', '');
    audio.forEach((a, i) => {
      lines.push(`### 原声 ${i + 1}（${formatAudioClock(a.duration || 0)}）`, '');
      lines.push(`![[${a.name}]]`, '');
      if (a.text) lines.push(String(a.text), '');
    });
  }
  const comments = (Array.isArray(n.comments) ? n.comments : []).map((c) => String(c?.text ?? c ?? '').trim()).filter(Boolean);
  if (comments.length) {
    lines.push('## 我的批注', '');
    comments.forEach((text, i) => lines.push(`${i + 1}. ${text}`));
    lines.push('');
  }
  return `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
}

function sidecarFor(note, { exportedAt, mdPath, annotatedFile, originalFile, audio }) {
  const n = note || {};
  const { baseImage, annotatedImage, audioClips, ...rest } = n;
  return {
    app: 'FrameLingo', kind: 'obsidian-sidecar', version: OBSIDIAN_EXPORT_VERSION,
    exportedAt: new Date(exportedAt).toISOString(),
    note: {
      ...rest,
      audioClips: (Array.isArray(audioClips) ? audioClips : []).map((c) => {
        const { dataUrl, ...meta } = c || {};
        return { ...meta, hasData: typeof dataUrl === 'string' && dataUrl.length > 0 };
      }),
    },
    files: { markdown: mdPath, annotatedImage: annotatedFile || '', originalImage: originalFile || '', audio },
  };
}

/**
 * 生成完整的 Obsidian 导出计划（全部在内存里）：
 * files: [{ path, kind, mime, data: string | Uint8Array }]
 *   kind: markdown | image | audio | sidecar | manifest
 */
export function buildObsidianPlan(notes, { exportedAt = Date.now() } = {}) {
  const list = (Array.isArray(notes) ? notes : []).filter((n) => n && typeof n === 'object');
  const baseByNote = new Map();
  const usedByFolder = new Map();
  list.forEach((n, idx) => {
    const folder = obsidianFolderForNote(n);
    const used = usedByFolder.get(folder) || new Set();
    let base = cleanBase(n.title, '未命名笔记');
    if (used.has(base)) {
      const sid = shortId(n.id) || String(idx + 1);
      let candidate = `${base} (${sid})`;
      let k = 2;
      while (used.has(candidate)) candidate = `${base} (${sid} ${k++})`;
      base = candidate;
    }
    used.add(base);
    usedByFolder.set(folder, used);
    baseByNote.set(n, { folder, base });
  });

  const files = [];
  const folders = new Set();
  let assetCount = 0;
  let totalBytes = 0;
  const pushFile = (path, kind, mime, data) => {
    const bytesLen = typeof data === 'string' ? enc.encode(data).length : (data?.byteLength || data?.length || 0);
    totalBytes += bytesLen;
    files.push({ path, kind, mime, data });
  };

  for (const n of list) {
    const { folder, base } = baseByNote.get(n);
    if (!folder) continue;
    folders.add(folder);
    const assetDir = `${base}.assets`;
    folders.add(`${folder}/${assetDir}`);
    const mdPath = `${folder}/${base}.md`;
    const assetPath = (name) => `${folder}/${assetDir}/${name}`;

    // 批注图（优先）与原图：都以独立附件写入，Markdown 内嵌批注图并链接原图
    let annotatedFile = '';
    const ann = parseDataUrl(n.annotatedImage || n.baseImage || '');
    if (ann && ann.mime.startsWith('image/')) {
      annotatedFile = `${base} - 批注.${mimeExt(ann.mime, 'jpg')}`;
      pushFile(assetPath(annotatedFile), 'image', ann.mime, ann.bytes);
      assetCount += 1;
    }
    let originalFile = '';
    const orig = parseDataUrl(n.baseImage || '');
    if (orig && orig.mime.startsWith('image/')) {
      originalFile = `${base} - 原图.${mimeExt(orig.mime, 'jpg')}`;
      pushFile(assetPath(originalFile), 'image', orig.mime, orig.bytes);
      assetCount += 1;
    }

    // 原声 WAV（以及旧笔记里可能的 webm/mp4 原声）
    const audio = [];
    const clips = sanitizeAudioClips(n.audioClips || []);
    clips.forEach((clip, i) => {
      const parsed = parseDataUrl(clip.dataUrl || '');
      if (!parsed || !parsed.mime.startsWith('audio/')) return;
      const ext = mimeExt(parsed.mime, 'wav');
      const name = `${base} - 原声${i + 1}.${ext}`;
      const path = assetPath(name);
      pushFile(path, 'audio', parsed.mime, parsed.bytes);
      assetCount += 1;
      audio.push({
        index: i + 1, name, path, mime: parsed.mime, bytes: parsed.bytes.length,
        duration: Number(clip.duration) || Math.max(0, (Number(clip.end) || 0) - (Number(clip.start) || 0)),
        start: Number(clip.start) || 0, end: Number(clip.end) || 0,
        text: clip.text || '', source: clip.source || 'manual',
      });
    });

    const markdown = buildObsidianMarkdown(n, { exportedAt, annotatedFile, originalFile, audio, baseName: base });
    pushFile(mdPath, 'markdown', 'text/markdown', markdown);

    // 完整结构化侧车（原始 strokes / analysis / comments / 计数等，二进制字段只保留文件名）
    const sidecar = sidecarFor(n, {
      exportedAt, mdPath, annotatedFile: annotatedFile ? assetPath(annotatedFile) : '', originalFile: originalFile ? assetPath(originalFile) : '', audio,
    });
    pushFile(`${folder}/${assetDir}/结构化数据.json`, 'sidecar', 'application/json', JSON.stringify(sidecar, null, 2));
  }

  const manifest = {
    app: 'FrameLingo', kind: 'obsidian-export', version: OBSIDIAN_EXPORT_VERSION,
    exportedAt: new Date(exportedAt).toISOString(), noteCount: list.length, assetCount,
    folders: [...folders].sort((a, b) => a.localeCompare(b, 'zh-CN')),
  };
  pushFile(OBSIDIAN_MANIFEST_NAME, 'manifest', 'application/json', JSON.stringify(manifest, null, 2));
  return {
    exportedAt, noteCount: list.length, assetCount, totalBytes, folders: [...folders].sort((a, b) => a.localeCompare(b, 'zh-CN')), files,
  };
}

export function obsidianZipName(now = Date.now()) {
  const d = new Date(now);
  return `FrameLingo-Obsidian-${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}.zip`;
}

// ---------------- 纯 JS store ZIP（不压缩、无第三方依赖） ----------------
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  let c = 0xffffffff;
  for (let i = 0; i < u8.length; i += 1) c = CRC_TABLE[(c ^ u8[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function dosDateTime(d) {
  const year = Math.max(1980, d.getFullYear());
  return {
    time: ((d.getHours() & 0x1f) << 11) | ((d.getMinutes() & 0x3f) << 5) | ((Math.floor(d.getSeconds() / 2)) & 0x1f),
    date: (((year - 1980) & 0x7f) << 9) | (((d.getMonth() + 1) & 0x0f) << 5) | (d.getDate() & 0x1f),
  };
}

/** entries: [{ path, data: string | Uint8Array }] → ZIP 字节（store）。 */
export function buildZipStore(entries, when = Date.now()) {
  const dt = dosDateTime(new Date(when));
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const e of Array.isArray(entries) ? entries : []) {
    const path = String(e?.path || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!path) continue;
    const bytes = typeof e.data === 'string' ? enc.encode(e.data) : (e.data instanceof Uint8Array ? e.data : new Uint8Array(e.data || []));
    const name = enc.encode(path);
    const isDir = path.endsWith('/');
    const crc = isDir ? 0 : crc32(bytes);
    const size = isDir ? 0 : bytes.length;
    const local = new Uint8Array(30 + name.length + size);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true); // UTF-8 文件名
    lv.setUint16(8, 0, true);      // store
    lv.setUint16(10, dt.time, true);
    lv.setUint16(12, dt.date, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, name.length, true);
    lv.setUint16(28, 0, true);
    local.set(name, 30);
    if (size) local.set(bytes, 30 + name.length);
    locals.push(local);

    const central = new Uint8Array(46 + name.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, dt.time, true);
    cv.setUint16(14, dt.date, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, name.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, isDir ? 0x10 : 0, true);
    cv.setUint32(42, offset, true);
    central.set(name, 46);
    centrals.push(central);
    offset += local.length;
  }
  const centralSize = centrals.reduce((s, c) => s + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, centrals.length, true);
  ev.setUint16(10, centrals.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  const out = new Uint8Array(offset + centralSize + 22);
  let pos = 0;
  for (const part of [...locals, ...centrals, eocd]) { out.set(part, pos); pos += part.length; }
  return out;
}

/** 把导出计划变成 ZIP 条目（含显式目录项）。 */
export function planToZipEntries(plan, when = Date.now()) {
  const dirs = new Set();
  const list = [];
  for (const f of plan.files || []) {
    const parts = f.path.split('/');
    for (let i = 1; i < parts.length; i += 1) dirs.add(`${parts.slice(0, i).join('/')}/`);
  }
  for (const d of [...dirs].sort()) list.push({ path: d, data: new Uint8Array(0) });
  for (const f of plan.files || []) {
    const data = typeof f.data === 'string' ? f.data : f.data;
    list.push({ path: f.path, data });
  }
  list.sort((a, b) => (a.path.endsWith('/') === b.path.endsWith('/') ? 0 : (a.path.endsWith('/') ? -1 : 1)));
  return buildZipStore(list, when);
}

export function buildObsidianZip(plan, when = plan?.exportedAt || Date.now()) {
  return planToZipEntries(plan, when);
}
