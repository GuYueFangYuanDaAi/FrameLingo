// Obsidian 一键导入的纯数据逻辑（无 DOM 依赖，可在 Node 中直接测试）：
// - 把帧语笔记整理成 Obsidian 原生结构：按视频归类文件夹平行放置
// - 默认「仅笔记」：只生成轻量 Markdown（frontmatter + 正文 + 原声台词 + 批注），不写图片 / 音频附件
// - 可选「含附件」：额外生成同名 .assets 目录（批注图、原图、原声 WAV、结构化数据 JSON）
// - 生成 store ZIP 导入包（不依赖第三方库）
import { sanitizeAudioClips, formatAudioClock } from './audio-clip.js';
import { categoryFolderName, sanitizeCategory } from './note-category.js';
import { noteGrowth } from './note-growth.js';

export const OBSIDIAN_EXPORT_VERSION = 4;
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

/** 归类对应的独立资产文件夹（与笔记文件夹同级，不放进笔记文件夹内部）：老友记影视资产.assets / 未归类资产.assets。 */
export function obsidianAssetFolderFor(notesFolder) {
  return `${String(notesFolder || OBSIDIAN_UNCATEGORIZED)}资产.assets`;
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

/**
 * 把原声（语音）段落插到正文的「## 台词原文」小节正下方（即下一个 ## 小节 / 分隔线之前）。
 * 没有「## 台词原文」小节时退回追加到正文末尾。纯字符串处理，供导出笔记与其它 Markdown 输出复用。
 */
export function placeAudioUnderDialogue(body, audioLines = []) {
  const base = String(body || '').replace(/\r\n?/g, '\n').trimEnd();
  const block = (Array.isArray(audioLines) ? audioLines : []).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!block) return base;
  if (!base) return block;
  const lines = base.split('\n');
  const start = lines.findIndex((line) => /^##\s+台词原文\s*$/.test(line.trim()));
  if (start < 0) return `${base}\n\n${block}`;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    const t = lines[i].trim();
    if (/^##\s+/.test(t) || /^-{3,}$/.test(t)) { end = i; break; }
  }
  const before = lines.slice(0, end).join('\n').replace(/\n+$/, '');
  const after = lines.slice(end).join('\n').replace(/^\n+/, '');
  return after ? `${before}\n\n${block}\n\n${after}` : `${before}\n\n${block}`;
}

/** 一条笔记在 Obsidian 里的 Markdown 文本。 */
export function buildObsidianMarkdown(note, { exportedAt = Date.now(), annotatedFile = '', originalFile = '', audio = [], baseName = '', includeAssets = false } = {}) {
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
    `attachments: ${includeAssets ? 'true' : 'false'}`,
    `created: ${yamlStr(iso(n.createdAt))}`,
    `updated: ${yamlStr(iso(n.updatedAt))}`,
    '---',
    '',
  ];
  const lines = [...fm, `# ${title}`, ''];
  if (includeAssets && annotatedFile) lines.push(`![[${annotatedFile}]]`, '');
  lines.push('> [!info] 来源');
  lines.push(`> 视频：${n.videoName || '本地视频'}`);
  lines.push(`> 归类：${category || OBSIDIAN_UNCATEGORIZED} · 时间：${formatClock(n.time || 0)}`);
  if (includeAssets && originalFile) lines.push(`> 原图：[[${originalFile}]]`);
  lines.push('');
  const body = String(n.content || '').replace(/\r\n?/g, '\n').trimEnd();
  const audioLines = [];
  if (audio.length) {
    audioLines.push('## 原声', '');
    audio.forEach((a, i) => {
      audioLines.push(`### 原声 ${i + 1}（${formatAudioClock(a.duration || 0)}）`, '');
      if (includeAssets && a.name) audioLines.push(`![[${a.name}]]`, '');
      if (a.text) audioLines.push(String(a.text), '');
    });
  }
  const bodyWithAudio = audioLines.length ? placeAudioUnderDialogue(body, audioLines) : body;
  if (bodyWithAudio) lines.push(bodyWithAudio, ''); else lines.push('_（没有正文）_', '');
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

function resolveNoteEntries(list) {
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
  return list.map((n, idx) => ({ note: n, ...baseByNote.get(n), idx }));
}

// 快速稳定哈希（cyrb53 变体，~53-bit）：用于笔记内容指纹，不用于加密。
function hashText(str) {
  let h1 = 0xdeadbeef ^ 0;
  let h2 = 0x41c6ce57 ^ 0;
  for (let i = 0; i < str.length; i += 1) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36).padStart(11, '0');
}

function mediaMeta(v) {
  const s = typeof v === 'string' ? v : '';
  return s ? { len: s.length, head: s.slice(0, 48), tail: s.slice(-48) } : null;
}

/**
 * 笔记内容指纹：覆盖所有影响导出 Markdown / 附件 / 侧车的字段，并包含导出格式版本与「仅笔记 / 含附件」模式。
 * 只取 data URL 的长度与头尾片段，不扫描整段 base64，保持不变时可用于增量导入快速跳过。
 */
export function obsidianNoteFingerprint(note, { includeAssets = false } = {}) {
  const n = note && typeof note === 'object' ? note : {};
  const clips = (Array.isArray(n.audioClips) ? n.audioClips : []).map((c) => {
    if (!c || typeof c !== 'object') return null;
    const dataUrl = typeof c.dataUrl === 'string' ? c.dataUrl : '';
    return {
      id: String(c.id || ''), text: String(c.text || ''), start: Number(c.start) || 0, end: Number(c.end) || 0,
      duration: Number(c.duration) || 0, mime: String(c.mime || ''), source: String(c.source || ''),
      quality: String(c.quality || ''), sampleRate: Number(c.sampleRate) || 0, channels: Number(c.channels) || 0,
      data: mediaMeta(dataUrl),
    };
  });
  const comments = (Array.isArray(n.comments) ? n.comments : []).map((c) => String(c?.text ?? c ?? ''));
  const source = JSON.stringify({
    v: OBSIDIAN_EXPORT_VERSION,
    mode: includeAssets ? 'full' : 'notes',
    id: String(n.id || ''),
    title: String(n.title || ''),
    category: sanitizeCategory(n.category),
    tags: (Array.isArray(n.tags) ? n.tags : []).map(String),
    content: String(n.content || ''),
    videoName: String(n.videoName || ''),
    time: Number(n.time) || 0,
    viewCount: Math.max(0, Number(n.viewCount) || 0),
    listenCount: Math.max(0, Number(n.listenCount) || 0),
    createdAt: Number(n.createdAt) || 0,
    updatedAt: Number(n.updatedAt) || 0,
    comments,
    strokes: Array.isArray(n.strokes) ? n.strokes : [],
    analysis: n.analysis ?? null,
    baseImage: mediaMeta(n.baseImage),
    annotatedImage: mediaMeta(n.annotatedImage),
    audioClips: clips,
  });
  return hashText(source);
}

function noteManifestKey(note, mdPath) {
  return String(note?.id || '') || mdPath;
}

/**
 * 单条笔记要写入的文件（generator：每遇到重活 yield 一次，同步 / 异步导出共用同一套命名与内容）。
 * 默认仅笔记：只生成 Markdown；includeAssets=true 时额外解析 base64 附件并写入同级独立资产文件夹。
 * 目录结构：<归类>影视/<标题>.md 与 <归类>影视资产.assets/<标题> - 批注.png 等分开存放。
 */
function* buildNoteFileSteps(n, folder, base, { exportedAt, includeAssets }) {
  const files = [];
  const assetFolder = obsidianAssetFolderFor(folder);
  const mdPath = `${folder}/${base}.md`;
  const assetPath = (name) => `${assetFolder}/${name}`;
  let assetCount = 0;
  let annotatedFile = '';
  let originalFile = '';
  const audio = [];

  if (includeAssets) {
    // 批注图（优先）与原图：都以独立附件写入，Markdown 内嵌批注图并链接原图
    const ann = parseDataUrl(n.annotatedImage || n.baseImage || '');
    if (ann && ann.mime.startsWith('image/')) {
      annotatedFile = `${base} - 批注.${mimeExt(ann.mime, 'jpg')}`;
      files.push({ path: assetPath(annotatedFile), kind: 'image', mime: ann.mime, data: ann.bytes });
      assetCount += 1;
    }
    yield;
    const orig = parseDataUrl(n.baseImage || '');
    if (orig && orig.mime.startsWith('image/')) {
      originalFile = `${base} - 原图.${mimeExt(orig.mime, 'jpg')}`;
      files.push({ path: assetPath(originalFile), kind: 'image', mime: orig.mime, data: orig.bytes });
      assetCount += 1;
    }
    yield;

    // 原声 WAV（以及旧笔记里可能的 webm/mp4 原声）
    const clips = sanitizeAudioClips(n.audioClips || []);
    for (let i = 0; i < clips.length; i += 1) {
      const clip = clips[i];
      const parsed = parseDataUrl(clip.dataUrl || '');
      if (parsed && parsed.mime.startsWith('audio/')) {
        const ext = mimeExt(parsed.mime, 'wav');
        const name = `${base} - 原声${i + 1}.${ext}`;
        const path = assetPath(name);
        files.push({ path, kind: 'audio', mime: parsed.mime, data: parsed.bytes });
        assetCount += 1;
        audio.push({
          index: i + 1, name, path, mime: parsed.mime, bytes: parsed.bytes.length,
          duration: Number(clip.duration) || Math.max(0, (Number(clip.end) || 0) - (Number(clip.start) || 0)),
          start: Number(clip.start) || 0, end: Number(clip.end) || 0,
          text: clip.text || '', source: clip.source || 'manual',
        });
      }
      yield;
    }
  } else {
    // 仅笔记：不解析 base64、不读图片 / 音频二进制，只提取原声时长与台词文本
    const rawClips = Array.isArray(n.audioClips) ? n.audioClips.slice(0, 6) : [];
    rawClips.forEach((clip, i) => {
      if (!clip || typeof clip !== 'object') return;
      const dataUrl = typeof clip.dataUrl === 'string' ? clip.dataUrl : '';
      if (!dataUrl.startsWith('data:audio/')) return;
      const start = Math.max(0, Number(clip.start) || 0);
      const end = Math.max(start, Number(clip.end) || start);
      const duration = Math.max(0, Math.min(600, Number(clip.duration) || (end - start)));
      if (duration <= 0 && dataUrl.length < 200) return;
      audio.push({
        index: i + 1, name: '', path: '', mime: '', bytes: 0,
        duration, start, end,
        text: String(clip.text || '').replace(/\s+/g, ' ').trim().slice(0, 600),
        source: clip.source === 'cue' ? 'cue' : 'manual',
      });
    });
  }

  const markdown = buildObsidianMarkdown(n, { exportedAt, annotatedFile, originalFile, audio, baseName: base, includeAssets });
  files.push({ path: mdPath, kind: 'markdown', mime: 'text/markdown', data: markdown });

  if (includeAssets) {
    // 完整结构化侧车（原始 strokes / analysis / comments / 计数等，二进制字段只保留文件名）
    const sidecar = sidecarFor(n, {
      exportedAt, mdPath, annotatedFile: annotatedFile ? assetPath(annotatedFile) : '', originalFile: originalFile ? assetPath(originalFile) : '', audio,
    });
    files.push({ path: assetPath(`${base} - 结构化数据.json`), kind: 'sidecar', mime: 'application/json', data: JSON.stringify(sidecar, null, 2) });
  }

  return {
    files,
    folders: includeAssets ? [folder, assetFolder] : [folder],
    assetCount,
  };
}

function createPlanCtx(notes, { exportedAt, includeAssets, previousManifest = null, force = false }) {
  const list = (Array.isArray(notes) ? notes : []).filter((n) => n && typeof n === 'object');
  const prevNotes = previousManifest && typeof previousManifest === 'object' && previousManifest.notes && typeof previousManifest.notes === 'object'
    ? previousManifest.notes
    : {};
  return {
    list,
    entries: resolveNoteEntries(list),
    files: [],
    folders: new Set(),
    assetCount: 0,
    writtenAssetCount: 0,
    writtenNoteCount: 0,
    skippedNoteCount: 0,
    skippedNotePaths: [],
    totalBytes: 0,
    exportedAt,
    includeAssets: Boolean(includeAssets),
    force: Boolean(force),
    previousNotes: prevNotes,
    manifestNotes: { ...prevNotes },
  };
}

function pushPlanFile(ctx, f) {
  const bytesLen = typeof f.data === 'string' ? enc.encode(f.data).length : (f.data?.byteLength || f.data?.length || 0);
  ctx.totalBytes += bytesLen;
  ctx.files.push(f);
}

function applyNoteResult(ctx, result) {
  for (const folder of result.folders) ctx.folders.add(folder);
  for (const f of result.files) pushPlanFile(ctx, f);
  ctx.assetCount += result.assetCount;
}

function notePlanDecision(ctx, entry) {
  const mdPath = `${entry.folder}/${entry.base}.md`;
  const key = noteManifestKey(entry.note, mdPath);
  const mode = ctx.includeAssets ? 'full' : 'notes';
  const fingerprint = obsidianNoteFingerprint(entry.note, { includeAssets: ctx.includeAssets });
  const prev = ctx.previousNotes[key];
  const canSkip = !ctx.force && Boolean(prev) && prev.fingerprint === fingerprint && prev.mode === mode && prev.path === mdPath;
  return { key, mdPath, mode, fingerprint, prev, canSkip };
}

function recordSkipped(ctx, decision) {
  ctx.skippedNoteCount += 1;
  ctx.skippedNotePaths.push(decision.mdPath);
  ctx.assetCount += Math.max(0, Number(decision.prev.assetCount) || 0);
  ctx.manifestNotes[decision.key] = { ...decision.prev };
}

function recordWritten(ctx, decision, result) {
  applyNoteResult(ctx, result);
  ctx.writtenNoteCount += 1;
  ctx.writtenAssetCount += result.assetCount;
  ctx.manifestNotes[decision.key] = {
    path: decision.mdPath,
    mode: decision.mode,
    fingerprint: decision.fingerprint,
    assetCount: result.assetCount,
    exportedAt: new Date(ctx.exportedAt).toISOString(),
  };
}

function finalizePlan(ctx) {
  const folders = [...new Set(ctx.entries.flatMap((e) => (ctx.includeAssets ? [e.folder, obsidianAssetFolderFor(e.folder)] : [e.folder])))].sort((a, b) => a.localeCompare(b, 'zh-CN'));
  const assetFolders = ctx.includeAssets
    ? [...new Set(ctx.entries.map((e) => obsidianAssetFolderFor(e.folder)))].sort((a, b) => a.localeCompare(b, 'zh-CN'))
    : [];
  const mode = ctx.includeAssets ? 'full' : 'notes';
  const notes = {};
  for (const key of Object.keys(ctx.manifestNotes).sort()) notes[key] = ctx.manifestNotes[key];
  const manifest = {
    app: 'FrameLingo', kind: 'obsidian-export', version: OBSIDIAN_EXPORT_VERSION,
    mode, includeAssets: ctx.includeAssets,
    exportedAt: new Date(ctx.exportedAt).toISOString(), noteCount: ctx.list.length, assetCount: ctx.assetCount,
    assetFolders, folders, notes,
  };
  pushPlanFile(ctx, { path: OBSIDIAN_MANIFEST_NAME, kind: 'manifest', mime: 'application/json', data: JSON.stringify(manifest, null, 2) });
  return {
    exportedAt: ctx.exportedAt, mode, includeAssets: ctx.includeAssets,
    noteCount: ctx.list.length, writtenNoteCount: ctx.writtenNoteCount, skippedNoteCount: ctx.skippedNoteCount,
    assetCount: ctx.assetCount, writtenAssetCount: ctx.writtenAssetCount, skippedNotePaths: ctx.skippedNotePaths,
    totalBytes: ctx.totalBytes, folders, assetFolders, files: ctx.files,
  };
}

/**
 * 生成完整的 Obsidian 导出计划（全部在内存里）：
 * files: [{ path, kind, mime, data: string | Uint8Array }]
 *   kind: markdown | image | audio | sidecar | manifest
 * 默认 includeAssets=false（仅笔记）；设 true 才解析并附带图片 / 原声 / 结构化数据。
 * 增量：传入 previousManifest（上次 .framelingo-export.json 解析结果）后，指纹 / 模式 / 路径都未变化的笔记会被跳过；
 * force=true 时忽略标记全量生成（仍会在清单里保留其它历史笔记记录）。
 */
export function buildObsidianPlan(notes, { exportedAt = Date.now(), includeAssets = false, previousManifest = null, force = false } = {}) {
  const ctx = createPlanCtx(notes, { exportedAt, includeAssets, previousManifest, force });
  for (const entry of ctx.entries) {
    const decision = notePlanDecision(ctx, entry);
    if (decision.canSkip) { recordSkipped(ctx, decision); continue; }
    const gen = buildNoteFileSteps(entry.note, entry.folder, entry.base, { exportedAt, includeAssets: ctx.includeAssets });
    let r = gen.next();
    while (!r.done) r = gen.next();
    recordWritten(ctx, decision, r.value);
  }
  return finalizePlan(ctx);
}

/**
 * 异步分片版导出计划：每条笔记之间（以及每个附件之间）让出主线程，并回调 onProgress(done, total, title)。
 * 结果与 buildObsidianPlan(notes, { exportedAt, includeAssets, previousManifest, force }) 完全一致。
 */
export async function buildObsidianPlanAsync(notes, { exportedAt = Date.now(), includeAssets = false, previousManifest = null, force = false, onProgress = null, yieldFn = null } = {}) {
  const ctx = createPlanCtx(notes, { exportedAt, includeAssets, previousManifest, force });
  const total = ctx.entries.length;
  for (let i = 0; i < total; i += 1) {
    const entry = ctx.entries[i];
    if (i > 0 && yieldFn) await yieldFn();
    const decision = notePlanDecision(ctx, entry);
    if (decision.canSkip) {
      recordSkipped(ctx, decision);
    } else {
      const gen = buildNoteFileSteps(entry.note, entry.folder, entry.base, { exportedAt, includeAssets: ctx.includeAssets });
      let r = gen.next();
      while (!r.done) {
        if (yieldFn) await yieldFn();
        r = gen.next();
      }
      recordWritten(ctx, decision, r.value);
    }
    if (onProgress) { try { onProgress(i + 1, total, String(entry.note.title || entry.base)); } catch { /* noop */ } }
    if (yieldFn) await yieldFn();
  }
  return finalizePlan(ctx);
}

/**
 * 清理计划：
 * - assetFolders：当前结构的同级独立资产文件夹 <归类>影视资产.assets；
 * - legacyAssetDirs：v2.4.1 及更早版本写在笔记文件夹内的 <归类>影视/<标题>.assets 目录（如有，顺手清理）；
 * - targets：实际交给桌面 / Android 递归删除的完整列表。
 */
export function buildObsidianCleanupPlan(notes) {
  const list = (Array.isArray(notes) ? notes : []).filter((n) => n && typeof n === 'object');
  const entries = resolveNoteEntries(list);
  const assetFolders = [...new Set(entries.map((e) => obsidianAssetFolderFor(e.folder)))];
  const legacyAssetDirs = [...new Set(entries.map((e) => `${e.folder}/${e.base}.assets`))];
  return { noteCount: list.length, assetFolders, legacyAssetDirs, targets: [...assetFolders, ...legacyAssetDirs] };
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

/** 异步分片版 store ZIP：与 buildZipStore 字节一致，每个条目后让出主线程并回调 onProgress。 */
export async function buildZipStoreAsync(entries, when = Date.now(), { onProgress = null, yieldFn = null } = {}) {
  const dt = dosDateTime(new Date(when));
  const list = (Array.isArray(entries) ? entries : []).filter((e) => String(e?.path || '').replace(/\\/g, '/').replace(/^\/+/, ''));
  const locals = [];
  const centrals = [];
  let offset = 0;
  const total = list.length;
  for (let idx = 0; idx < total; idx += 1) {
    const e = list[idx];
    const path = String(e?.path || '').replace(/\\/g, '/').replace(/^\/+/, '');
    const bytes = typeof e.data === 'string' ? enc.encode(e.data) : (e.data instanceof Uint8Array ? e.data : new Uint8Array(e.data || []));
    const name = enc.encode(path);
    const isDir = path.endsWith('/');
    const crc = isDir ? 0 : crc32(bytes);
    const size = isDir ? 0 : bytes.length;
    const local = new Uint8Array(30 + name.length + size);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, 0, true);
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

    if (onProgress) { try { onProgress(idx + 1, total, path); } catch { /* noop */ } }
    if (yieldFn) await yieldFn();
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

/** 把导出计划展开成 ZIP 条目（含显式目录项，目录在前）。 */
export function planToZipList(plan) {
  const dirs = new Set();
  const list = [];
  for (const f of plan.files || []) {
    const parts = f.path.split('/');
    for (let i = 1; i < parts.length; i += 1) dirs.add(`${parts.slice(0, i).join('/')}/`);
  }
  for (const d of [...dirs].sort()) list.push({ path: d, data: new Uint8Array(0) });
  for (const f of plan.files || []) list.push({ path: f.path, data: f.data });
  list.sort((a, b) => (a.path.endsWith('/') === b.path.endsWith('/') ? 0 : (a.path.endsWith('/') ? -1 : 1)));
  return list;
}

/** 把导出计划变成 ZIP 字节（store，同步）。 */
export function planToZipEntries(plan, when = Date.now()) {
  return buildZipStore(planToZipList(plan), when);
}

export function buildObsidianZip(plan, when = plan?.exportedAt || Date.now()) {
  return planToZipEntries(plan, when);
}

export async function buildObsidianZipAsync(plan, { when = plan?.exportedAt || Date.now(), onProgress = null, yieldFn = null } = {}) {
  return buildZipStoreAsync(planToZipList(plan), when, { onProgress, yieldFn });
}
