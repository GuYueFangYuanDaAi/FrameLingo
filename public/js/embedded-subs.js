// 内封字幕解封器：解析 MKV / WebM（EBML）与 MP4 / MOV（ISO BMFF）里的字幕轨。
//  - 文本轨统一转换成 SRT 文本，复用现有的 parseSubtitles / 字幕叠加 / 台词列表 / AI 字幕参考链路；
//  - MKV 的 PGS 图形轨按显示集合（pts + 原始段数据）抽取，交给 pgs.js / pgs-overlay.js 按需解码渲染；
//  - 单遍扫描同时抽取出全部可处理轨道（extractAllSubtitles），支持 zlib / header-stripping 压缩轨。
// 纯 JS、零依赖；既能在浏览器 / Android WebView 里运行，也能在 Node 测试里直接运行。
//
// 支持：
//  - MKV / WebM：S_TEXT/UTF8 (SRT)、S_TEXT/ASS、S_TEXT/SSA、S_TEXT/WEBVTT、D_WEBVTT/*（文本）；S_HDMV/PGS（位图，v1.1）
//  - MP4 / MOV：tx3g (mov_text)、text (QuickTime)、wvtt (WebVTT)
//  - 识别但标注不支持的图形字幕：VobSub、DVB 等（无法转成文字，也无法用 PGS 解码器渲染）

const ID = {
  EBML: 0x1a45dfa3,
  Segment: 0x18538067,
  SeekHead: 0x114d9b74,
  Info: 0x1549a966,
  Tracks: 0x1654ae6b,
  Cluster: 0x1f43b675,
  TrackEntry: 0xae,
  TrackNumber: 0xd7,
  TrackType: 0x83,
  FlagDefault: 0x88,
  FlagForced: 0x55aa,
  Name: 0x536e,
  Language: 0x22b59c,
  LanguageIetf: 0x22b59d,
  CodecID: 0x86,
  CodecPrivate: 0x63a2,
  ContentEncodings: 0x6d80,
  ContentEncoding: 0x6240,
  ContentEncodingOrder: 0x5031,
  ContentEncodingScope: 0x5032,
  ContentEncodingType: 0x5033,
  ContentCompression: 0x5034,
  ContentCompAlgo: 0x4254,
  ContentCompSettings: 0x4255,
  TimestampScale: 0x2ad7b1,
  Timecode: 0xe7,
  SimpleBlock: 0xa3,
  BlockGroup: 0xa0,
  Block: 0xa1,
  BlockDuration: 0x9b,
};
const CLUSTER_CHILD_IDS = new Set([0xe7, 0xa3, 0xa0, 0xa7, 0xab, 0x5854, 0xbf, 0xec]);

const utf8Decoder = new TextDecoder('utf-8');
function utf8(bytes) {
  if (!bytes || !bytes.length) return '';
  return utf8Decoder.decode(bytes);
}

// ============================================================
// 字节来源：本地 File/Blob 或 HTTP(S) URL（Android 的 /saf-video 支持 Range）
// ============================================================

class BlobSource {
  constructor(blob) {
    this.kind = 'file';
    this.blob = blob;
    this.size = Number(blob.size) || 0;
  }
  async read(offset, length) {
    if (length <= 0) return new Uint8Array(0);
    const end = Math.min(this.size, offset + length);
    if (offset >= this.size) return new Uint8Array(0);
    return new Uint8Array(await this.blob.slice(offset, end).arrayBuffer());
  }
  async *stream() {
    const CH = 1024 * 1024;
    for (let p = 0; p < this.size; p += CH) {
      const ab = await this.blob.slice(p, Math.min(this.size, p + CH)).arrayBuffer();
      if (ab.byteLength) yield new Uint8Array(ab);
    }
  }
}

class HttpSource {
  constructor(url, { size = 0, signal = null } = {}) {
    this.kind = 'url';
    this.url = url;
    this._size = Number(size) > 0 ? Number(size) : 0;
    this.signal = signal;
  }
  get size() { return this._size; }
  async read(offset, length) {
    if (length <= 0) return new Uint8Array(0);
    if (this._size > 0 && offset >= this._size) return new Uint8Array(0);
    const end = this._size > 0 ? Math.min(this._size - 1, offset + length - 1) : offset + length - 1;
    const res = await fetch(this.url, {
      headers: { Range: `bytes=${offset}-${end}` },
      signal: this.signal || undefined,
      cache: 'no-store',
    });
    if (res.status !== 206 && res.status !== 200) throw new Error(`读取视频失败（HTTP ${res.status}）`);
    if (!this._size) {
      const cr = res.headers.get('content-range');
      const m = cr ? /\/(\d+)\s*$/.exec(cr) : null;
      if (m) this._size = Number(m[1]);
      else if (res.status === 200) {
        const len = Number(res.headers.get('content-length') || 0);
        if (len) this._size = len;
      }
    }
    const buf = new Uint8Array(await res.arrayBuffer());
    if (res.status === 200 && offset > 0) return buf.subarray(offset, offset + length);
    return buf;
  }
  async *stream() {
    const res = await fetch(this.url, { signal: this.signal || undefined, cache: 'no-store' });
    if (!res.ok) throw new Error(`读取视频失败（HTTP ${res.status}）`);
    if (!this._size) {
      const cr = res.headers.get('content-range');
      const m = cr ? /\/(\d+)\s*$/.exec(cr) : null;
      if (m) this._size = Number(m[1]);
      else {
        const len = Number(res.headers.get('content-length') || 0);
        if (len) this._size = len;
      }
    }
    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value && value.length) yield value;
        }
      } finally {
        try { await reader.cancel(); } catch { /* noop */ }
      }
    } else {
      const buf = new Uint8Array(await res.arrayBuffer());
      const CH = 1 << 20;
      for (let p = 0; p < buf.length; p += CH) yield buf.subarray(p, p + CH);
    }
  }
}

export function createFileSource(fileOrBlob) {
  return new BlobSource(fileOrBlob);
}

export function createUrlSource(url, { size = 0, signal = null } = {}) {
  return new HttpSource(url, { size, signal });
}

// ============================================================
// 流式读取器（MKV 顺序解析用）
// ============================================================

function vintLength(firstByte) {
  if (firstByte === 0) return 0;
  let mask = 0x80;
  let len = 1;
  while (!(firstByte & mask)) { mask >>= 1; len += 1; }
  return len;
}

class StreamReader {
  constructor(asyncIterable) {
    this.iter = asyncIterable[Symbol.asyncIterator]();
    this.queue = [];
    this.qoff = 0;
    this.done = false;
    this.bytesRead = 0;
  }
  get buffered() {
    let n = 0;
    for (let i = 0; i < this.queue.length; i++) n += this.queue[i].length - (i === 0 ? this.qoff : 0);
    return n;
  }
  async _pull() {
    if (this.done) return false;
    const r = await this.iter.next();
    if (r.done) { this.done = true; return false; }
    const c = r.value instanceof Uint8Array ? r.value : new Uint8Array(r.value);
    if (c.length) this.queue.push(c);
    return true;
  }
  async ensure(n) {
    while (this.buffered < n && !this.done) await this._pull();
    return this.buffered >= n;
  }
  async readBytes(n) {
    if (n <= 0) return new Uint8Array(0);
    await this.ensure(n);
    const take = Math.min(n, this.buffered);
    if (take <= 0) return null;
    const out = new Uint8Array(take);
    let w = 0;
    while (w < take) {
      const first = this.queue[0];
      const avail = first.length - this.qoff;
      const k = Math.min(avail, take - w);
      out.set(first.subarray(this.qoff, this.qoff + k), w);
      w += k;
      this.qoff += k;
      this.bytesRead += k;
      if (this.qoff >= first.length) { this.queue.shift(); this.qoff = 0; }
    }
    return out;
  }
  async readByte() {
    const b = await this.readBytes(1);
    return b && b.length ? b[0] : -1;
  }
  async peekBytes(n) {
    await this.ensure(n);
    const take = Math.min(n, this.buffered);
    const out = new Uint8Array(take);
    let w = 0;
    for (let i = 0; i < this.queue.length && w < take; i++) {
      const c = this.queue[i];
      const start = i === 0 ? this.qoff : 0;
      const k = Math.min(c.length - start, take - w);
      out.set(c.subarray(start, start + k), w);
      w += k;
    }
    return out.subarray(0, w);
  }
  async skip(n) {
    let remaining = n;
    while (remaining > 0) {
      if (this.buffered === 0) {
        if (!(await this._pull())) return false;
        continue;
      }
      const first = this.queue[0];
      const avail = first.length - this.qoff;
      const k = Math.min(avail, remaining);
      this.qoff += k;
      remaining -= k;
      this.bytesRead += k;
      if (this.qoff >= first.length) { this.queue.shift(); this.qoff = 0; }
    }
    return true;
  }
  async readVint() {
    const first = await this.readByte();
    if (first < 0) return null;
    const len = vintLength(first);
    if (!len || len > 8) return null;
    const mask = 0xff >> len;
    let value = first & mask;
    let allOnes = (first & mask) === mask;
    for (let i = 1; i < len; i++) {
      const b = await this.readByte();
      if (b < 0) return null;
      value = value * 256 + b;
      if (b !== 0xff) allOnes = false;
    }
    return { value, unknown: allOnes, length: len };
  }
  async cancel() {
    try { await this.iter.return?.(); } catch { /* noop */ }
  }
}

async function readStreamHeader(reader) {
  const first = await reader.readByte();
  if (first < 0) return null;
  const idLen = vintLength(first);
  if (!idLen || idLen > 4) return null;
  const restId = idLen > 1 ? await reader.readBytes(idLen - 1) : new Uint8Array(0);
  if (!restId || restId.length < idLen - 1) return null;
  let id = first;
  for (let i = 0; i < restId.length; i++) id = id * 256 + restId[i];
  const sv = await reader.readVint();
  if (!sv) return null;
  return { id, size: sv.value, unknown: sv.unknown };
}

// ============================================================
// 内存读取器（解析小体量 EBML 元素 / MP4 box 用）
// ============================================================

class MemReader {
  constructor(buf, start = 0, end = buf.length) {
    this.buf = buf;
    this.pos = start;
    this.end = end;
  }
  get left() { return this.end - this.pos; }
  u8() { return this.pos < this.end ? this.buf[this.pos++] : -1; }
  u16() {
    if (this.pos + 2 > this.end) { this.pos = this.end; return 0; }
    const v = (this.buf[this.pos] << 8) | this.buf[this.pos + 1];
    this.pos += 2;
    return v;
  }
  u32() {
    if (this.pos + 4 > this.end) { this.pos = this.end; return 0; }
    const b = this.buf;
    const p = this.pos;
    this.pos += 4;
    return ((b[p] << 24) >>> 0) + (b[p + 1] << 16) + (b[p + 2] << 8) + b[p + 3];
  }
  fourcc() {
    if (this.pos + 4 > this.end) { this.pos = this.end; return ''; }
    const b = this.buf;
    const p = this.pos;
    this.pos += 4;
    return String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3]);
  }
  bytes(n) {
    const to = Math.min(this.end, this.pos + Math.max(0, n));
    const out = this.buf.subarray(this.pos, to);
    this.pos = to;
    return out;
  }
  skip(n) { this.pos = Math.min(this.end, this.pos + Math.max(0, n)); }
  sub(n) {
    const to = Math.min(this.end, this.pos + Math.max(0, n));
    const r = new MemReader(this.buf, this.pos, to);
    this.pos = to;
    return r;
  }
  header() {
    if (this.pos >= this.end) return null;
    const start = this.pos;
    const first = this.buf[this.pos];
    const idLen = vintLength(first);
    if (!idLen || idLen > 4 || this.pos + idLen > this.end) return null;
    let id = 0;
    for (let i = 0; i < idLen; i++) id = id * 256 + this.buf[this.pos + i];
    this.pos += idLen;
    const sv = this.vint();
    if (!sv) { this.pos = start; return null; }
    return { id, size: sv.value, unknown: sv.unknown, headerLen: this.pos - start };
  }
  vint() {
    if (this.pos >= this.end) return null;
    const first = this.buf[this.pos];
    const len = vintLength(first);
    if (!len || len > 8 || this.pos + len > this.end) return null;
    const mask = 0xff >> len;
    let value = first & mask;
    let allOnes = (first & mask) === mask;
    for (let i = 1; i < len; i++) {
      const b = this.buf[this.pos + i];
      value = value * 256 + b;
      if (b !== 0xff) allOnes = false;
    }
    this.pos += len;
    return { value, unknown: allOnes, length: len };
  }
}

function readUInt(bytes) {
  let v = 0;
  for (let i = 0; i < bytes.length; i++) v = v * 256 + bytes[i];
  return v;
}

function u32(b, o) {
  if (o + 4 > b.length) return 0;
  return ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];
}
function u16(b, o) {
  if (o + 2 > b.length) return 0;
  return (b[o] << 8) | b[o + 1];
}
function u64(b, o) {
  return u32(b, o) * 4294967296 + u32(b, o + 4);
}

// ============================================================
// 轨道命名、语言、编解码器分类
// ============================================================

const LANG_LABELS = {
  zh: '中文', zho: '中文', chi: '中文', cmn: '中文', yue: '粤语',
  'zh-cn': '简体中文', 'zh-sg': '简体中文', 'zh-hans': '简体中文', 'zh-hans-cn': '简体中文',
  'zh-tw': '繁體中文', 'zh-hk': '繁體中文', 'zh-mo': '繁體中文', 'zh-hant': '繁體中文', 'zh-hant-tw': '繁體中文',
  en: 'English', eng: 'English',
  ja: '日本語', jpn: '日本語',
  ko: '한국어', kor: '한국어',
  fr: 'Français', fra: 'Français', fre: 'Français',
  de: 'Deutsch', deu: 'Deutsch', ger: 'Deutsch',
  es: 'Español', spa: 'Español',
  ru: 'Русский', rus: 'Русский',
  pt: 'Português', por: 'Português',
  it: 'Italiano', ita: 'Italiano',
  th: 'ไทย', tha: 'ไทย',
  vi: 'Tiếng Việt', vie: 'Tiếng Việt',
  ar: 'العربية', ara: 'العربية',
  und: '', mis: '', zxx: '', mul: '',
};

export function languageLabel(code) {
  const k = String(code || '').trim().toLowerCase();
  if (!k) return '';
  if (Object.prototype.hasOwnProperty.call(LANG_LABELS, k)) return LANG_LABELS[k];
  const base = k.split(/[-_]/)[0];
  if (Object.prototype.hasOwnProperty.call(LANG_LABELS, base)) return LANG_LABELS[base];
  return k.toUpperCase();
}

function languageBucket(code) {
  const k = String(code || '').trim().toLowerCase();
  if (!k) return '';
  const base = k.split(/[-_]/)[0];
  if (base === 'zh' || base === 'chi' || base === 'zho' || base === 'cmn' || base === 'yue') return 'zh';
  if (base === 'en' || base === 'eng') return 'en';
  if (base === 'ja' || base === 'jpn') return 'ja';
  if (base === 'ko' || base === 'kor') return 'ko';
  return 'other';
}

function classifyMkvCodec(codec) {
  const raw = String(codec || '').trim();
  const c = raw.toUpperCase();
  if (c === 'S_TEXT/UTF8' || c === 'S_TEXT/ASCII') return { kind: 'text', format: 'srt', supported: true, codecLabel: 'SRT' };
  if (c === 'S_TEXT/ASS') return { kind: 'text', format: 'ass', supported: true, codecLabel: 'ASS' };
  if (c === 'S_TEXT/SSA') return { kind: 'text', format: 'ssa', supported: true, codecLabel: 'SSA' };
  if (c === 'S_TEXT/WEBVTT' || c === 'D_WEBVTT/SUBTITLES' || c === 'D_WEBVTT/CAPTIONS' || c === 'D_WEBVTT/DESCRIPTIONS') {
    return { kind: 'text', format: 'webvtt', supported: true, codecLabel: 'WebVTT' };
  }
  if (c === 'D_WEBVTT/METADATA' || c === 'D_WEBVTT/URL') return { kind: 'other', format: null, supported: false, codecLabel: 'WebVTT' };
  // PGS 位图字幕：解码后直接叠加渲染在画面上（format: 'pgs'）
  if (c === 'S_HDMV/PGS') return { kind: 'bitmap', format: 'pgs', supported: true, codecLabel: 'PGS' };
  if (c === 'S_VOBSUB') return { kind: 'bitmap', format: null, supported: false, codecLabel: 'VobSub' };
  if (c === 'S_DVBSUB') return { kind: 'bitmap', format: null, supported: false, codecLabel: 'DVB' };
  if (c === 'S_HDMV/TEXTST') return { kind: 'text', format: null, supported: false, codecLabel: 'TEXTST' };
  if (c === 'S_IMAGE/BMP') return { kind: 'bitmap', format: null, supported: false, codecLabel: 'BMP' };
  return { kind: 'other', format: null, supported: false, codecLabel: raw.split('/').pop() || '字幕' };
}

function classifyMp4Codec(codec) {
  const c = String(codec || '').trim();
  if (c === 'tx3g') return { kind: 'text', format: 'tx3g', supported: true, codecLabel: 'mov_text' };
  if (c === 'text') return { kind: 'text', format: 'text', supported: true, codecLabel: 'QuickTime 文本' };
  if (c === 'wvtt') return { kind: 'text', format: 'wvtt', supported: true, codecLabel: 'WebVTT' };
  if (c === 'stpp') return { kind: 'text', format: null, supported: false, codecLabel: 'TTML' };
  if (c === 'c608' || c === 'c708') return { kind: 'text', format: null, supported: false, codecLabel: 'CEA-608/708' };
  if (c === 'mp4s' || c === 'subp') return { kind: 'bitmap', format: null, supported: false, codecLabel: c === 'subp' ? 'VobSub' : '私有字幕' };
  return { kind: 'other', format: null, supported: false, codecLabel: c || '字幕' };
}

function makeTrack({ key, container, order, id, rawName, language, codec, codecInfo, isDefault, forced }) {
  const lang = languageLabel(language);
  const name = String(rawName || '').trim();
  const base = name || lang || '内封字幕';
  const parts = [base];
  if (codecInfo.codecLabel && codecInfo.codecLabel !== base) parts.push(codecInfo.codecLabel);
  if (isDefault) parts.push('默认');
  if (forced) parts.push('强制');
  if (codecInfo.kind === 'bitmap' && !codecInfo.supported) parts.push('图形');
  let reason = '';
  if (!codecInfo.supported) {
    if (codecInfo.kind === 'bitmap') reason = '图形字幕（如 VobSub / DVB）无法转成文字，可继续用 AI 解析画面字幕';
    else reason = `暂不支持这种内嵌字幕格式${codecInfo.codecLabel ? `（${codecInfo.codecLabel}）` : ''}`;
  }
  return {
    key,
    container,
    order,
    id,
    label: parts.join(' · '),
    name,
    language: String(language || ''),
    languageLabel: lang,
    codec: codecInfo.codecLabel || codec,
    kind: codecInfo.kind,
    bitmap: codecInfo.kind === 'bitmap',
    format: codecInfo.format,
    supported: codecInfo.supported,
    reason,
    isDefault: Boolean(isDefault),
    forced: Boolean(forced),
  };
}

/**
 * 按偏好排序所有可处理的字幕轨：有文本轨（ASS / SRT / WebVTT / mov_text）时优先文本轨，
 * 只有图形字幕（PGS）时才选 PGS；同类型内按讲解语言 → 默认轨 → 强制轨降权 → 轨道顺序。
 */
export function rankPreferredTracks(tracks, { lang = 'zh-CN' } = {}) {
  const supported = Array.isArray(tracks) ? tracks.filter((t) => t && t.supported && t.format) : [];
  if (!supported.length) return [];
  const text = supported.filter((t) => t.kind === 'text');
  const pool = text.length ? text : supported;
  const pref = languageBucket(lang);
  const score = (t) => {
    const b = languageBucket(t.language);
    let s = 0;
    if (pref && b === pref) s += 4;
    if (b === 'zh' && pref !== 'zh') s += 0.5;
    if (t.isDefault) s += 2;
    if (t.forced) s -= 0.6;
    return s;
  };
  return pool.slice().sort((a, b) => score(b) - score(a) || a.order - b.order);
}

/** 从探测到的轨道中选一条最合适的字幕轨。 */
export function pickPreferredTrack(tracks, { lang = 'zh-CN' } = {}) {
  return rankPreferredTracks(tracks, { lang })[0] || null;
}

// ============================================================
// 时间与文本工具
// ============================================================

function parseClock(str) {
  if (!str) return NaN;
  const m = /^(?:(\d{1,3}):)?(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?$/.exec(String(str).trim());
  if (!m) return NaN;
  const h = Number(m[1] || 0);
  const min = Number(m[2]);
  const sec = Number(m[3]);
  const ms = Number((m[4] || '0').padEnd(3, '0').slice(0, 3));
  return h * 3600 + min * 60 + sec + ms / 1000;
}

function pad2(n) { return String(n).padStart(2, '0'); }
function pad3(n) { return String(n).padStart(3, '0'); }

function formatSrtTime(sec) {
  const total = Math.max(0, Math.round(Number(sec) * 1000) || 0);
  const h = Math.floor(total / 3600000);
  const m = Math.floor((total % 3600000) / 60000);
  const s = Math.floor((total % 60000) / 1000);
  const ms = total % 1000;
  return `${pad2(h)}:${pad2(m)}:${pad2(s)},${pad3(ms)}`;
}

/** 把收集到的 cue 规整并输出为 SRT 文本。 */
export function cuesToSrt(rawCues) {
  const list = (rawCues || [])
    .filter((c) => c && Number.isFinite(c.start) && c.start >= 0 && c.text && String(c.text).trim())
    .map((c) => ({ start: c.start, end: Number.isFinite(c.end) ? c.end : NaN, text: String(c.text).replace(/\r/g, '').trim() }));
  list.sort((a, b) => a.start - b.start || ((Number.isFinite(a.end) ? a.end : Infinity) - (Number.isFinite(b.end) ? b.end : Infinity)));
  // 先去掉完全重复的 cue（同起点、同终点或同为缺省、同文本），再推算缺省结束时间
  const deduped = [];
  let prevKey = '';
  for (const c of list) {
    const key = `${c.start.toFixed(3)}|${Number.isFinite(c.end) ? c.end.toFixed(3) : ''}|${c.text}`;
    if (key === prevKey) continue;
    prevKey = key;
    deduped.push(c);
  }
  for (let i = 0; i < deduped.length; i++) {
    const c = deduped[i];
    if (!Number.isFinite(c.end) || c.end <= c.start) {
      c.end = c.start + 2.5;
      const next = deduped[i + 1];
      if (next && next.start > c.start && next.start < c.end) c.end = Math.max(c.start + 0.2, next.start - 0.01);
    }
  }
  const out = deduped;
  if (!out.length) return { text: '', cueCount: 0 };
  const text = out.map((c, i) => `${i + 1}\n${formatSrtTime(c.start)} --> ${formatSrtTime(c.end)}\n${c.text}\n`).join('\n');
  return { text, cueCount: out.length };
}

/** ASS/SSA 文本转纯文本：保留换行与台词，去掉覆盖标签、绘图指令。 */
export function assToPlain(input) {
  let s = String(input || '');
  // 绘图指令 {\p1}...{\p0} / 到结尾 整段丢弃
  s = s.replace(/\{[^}]*\\p\s*[1-9][^}]*\}[\s\S]*?(?=\{[^}]*\\p\s*0[^}]*\}|$)/g, '');
  s = s.replace(/\{\\p\s*0[^}]*\}/g, '');
  // 样式 / 定位标签
  s = s.replace(/\{[^}]*\}/g, '');
  // 硬换行、硬空格
  s = s.replace(/\\N/g, '\n').replace(/\\n/g, '\n').replace(/\\h/g, ' ');
  s = s.replace(/\r/g, '');
  return s
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

function parseAssHeader(codecPrivate, format) {
  const text = utf8(codecPrivate);
  let fields = null;
  let section = '';
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (/^\[.*\]$/.test(t)) { section = t.toLowerCase(); continue; }
    if (section.includes('events') && /^format\s*:/i.test(t)) {
      fields = t.replace(/^format\s*:/i, '').split(',').map((x) => x.trim().toLowerCase());
    }
  }
  let map = null;
  if (fields && fields.includes('text') && fields.includes('start') && fields.includes('end')) {
    map = fields;
  } else if (format === 'ssa') {
    map = ['marked', 'start', 'end', 'style', 'name', 'marginl', 'marginr', 'marginv', 'effect', 'text'];
  } else {
    map = ['layer', 'start', 'end', 'style', 'name', 'marginl', 'marginr', 'marginv', 'effect', 'text'];
  }
  return { fields: map, blockFields: map.filter((f) => f !== 'start' && f !== 'end'), startIdx: map.indexOf('start'), endIdx: map.indexOf('end'), textIdx: map.indexOf('text') };
}

function splitLimited(str, sep, limit) {
  const out = [];
  let start = 0;
  for (let i = 0; i < limit - 1; i++) {
    const idx = str.indexOf(sep, start);
    if (idx < 0) break;
    out.push(str.slice(start, idx));
    start = idx + 1;
  }
  out.push(str.slice(start));
  return out;
}

function collectAssCues(payloadText, assFormat, push, timing = null) {
  const lines = String(payloadText || '').split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return;
  const hasDialoguePrefix = lines.some((l) => /^\s*(dialogue|comment)\s*:/i.test(l));
  if (hasDialoguePrefix) {
    for (const line of lines) {
      const m = /^\s*(dialogue|comment)\s*:\s*(.*)$/i.exec(line);
      if (!m || m[1].toLowerCase() === 'comment') continue;
      const parts = splitLimited(m[2], ',', assFormat.fields.length);
      const start = parseClock(parts[assFormat.startIdx]);
      const end = parseClock(parts[assFormat.endIdx]);
      const text = assToPlain(parts[assFormat.textIdx] ?? '');
      if (!Number.isFinite(start) || !text) continue;
      push({ start, end: Number.isFinite(end) && end > start ? end : start + 2.5, text });
    }
    return;
  }
  // Matroska 内封 ASS / SSA：块里存的是 "ReadOrder,Layer,Style,Name,MarginL,MarginR,MarginV,Effect,Text"
  // （时间在块头，不在文本里）；Text 永远是最后一个字段，可能包含逗号。
  if (!timing) return;
  const blockFields = assFormat.blockFields || assFormat.fields.filter((f) => f !== 'start' && f !== 'end');
  const start = timing.startMs / 1000;
  const end = timing.durationMs != null && timing.durationMs > 0 ? (timing.startMs + timing.durationMs) / 1000 : start + 2.5;
  for (const line of lines) {
    const parts = splitLimited(line, ',', blockFields.length + 1);
    const raw = parts[parts.length - 1] ?? '';
    const text = assToPlain(raw);
    if (text) push({ start, end, text });
  }
}

function parseTimedTextBlocks(text) {
  const out = [];
  const blocks = String(text || '').replace(/\r\n?/g, '\n').replace(/^\uFEFF/, '').split(/\n{2,}/);
  for (const block of blocks) {
    const lines = block.split('\n').map((l) => l.replace(/\s+$/, ''));
    const ti = lines.findIndex((l) => l.includes('-->'));
    if (ti < 0) continue;
    const m = /(\d{1,3}:\d{2}:\d{2}[.,]\d{1,3}|\d{2}:\d{2}[.,]\d{1,3})\s*-->\s*(\d{1,3}:\d{2}:\d{2}[.,]\d{1,3}|\d{2}:\d{2}[.,]\d{1,3})/.exec(lines[ti]);
    if (!m) continue;
    const start = parseClock(m[1]);
    const end = parseClock(m[2]);
    const body = lines.slice(ti + 1).join('\n').replace(/<[^>]+>/g, '').trim();
    if (Number.isFinite(start) && body) out.push({ start, end: Number.isFinite(end) && end > start ? end : null, text: body });
  }
  return out;
}

// ============================================================
// MKV / WebM（EBML）解析
// ============================================================

function parseMkvTracks(payload) {
  const r = new MemReader(payload);
  const rawTracks = [];
  while (r.left > 0) {
    const el = r.header();
    if (!el) break;
    const sub = r.sub(el.unknown ? r.left : el.size);
    if (el.id === ID.TrackEntry) {
      const t = { number: 0, type: 0, codec: '', name: '', language: '', languageIetf: '', isDefault: true, forced: false, codecPrivate: null, encodings: [] };
      while (sub.left > 0) {
        const f = sub.header();
        if (!f) break;
        const data = sub.bytes(f.unknown ? sub.left : f.size);
        if (f.id === ID.TrackNumber) t.number = readUInt(data);
        else if (f.id === ID.TrackType) t.type = readUInt(data);
        else if (f.id === ID.CodecID) t.codec = utf8(data).replace(/\0+$/, '').trim();
        else if (f.id === ID.Name) t.name = utf8(data).replace(/\0+$/, '').trim();
        else if (f.id === ID.Language) t.language = utf8(data).replace(/\0+$/, '').trim();
        else if (f.id === ID.LanguageIetf) t.languageIetf = utf8(data).replace(/\0+$/, '').trim();
        else if (f.id === ID.FlagDefault) t.isDefault = readUInt(data) !== 0;
        else if (f.id === ID.FlagForced) t.forced = readUInt(data) !== 0;
        else if (f.id === ID.CodecPrivate) t.codecPrivate = data.slice();
        else if (f.id === ID.ContentEncodings) t.encodings = parseMkvEncodings(data);
      }
      rawTracks.push(t);
    }
  }
  return rawTracks;
}

/** 解析 Matroska TrackEntry → ContentEncodings（zlib 压缩 / header stripping 等）。 */
function parseMkvEncodings(payload) {
  const encs = [];
  const r = new MemReader(payload);
  while (r.left > 0) {
    const el = r.header();
    if (!el) break;
    const sub = r.sub(el.unknown ? r.left : el.size);
    if (el.id !== ID.ContentEncoding) continue;
    const enc = { order: 0, scope: 1, type: 0, algo: 0, settings: null };
    let hasCompression = false;
    while (sub.left > 0) {
      const f = sub.header();
      if (!f) break;
      const data = sub.bytes(f.unknown ? sub.left : f.size);
      if (f.id === ID.ContentEncodingOrder) enc.order = readUInt(data);
      else if (f.id === ID.ContentEncodingScope) enc.scope = readUInt(data);
      else if (f.id === ID.ContentEncodingType) enc.type = readUInt(data);
      else if (f.id === ID.ContentCompression) {
        hasCompression = true;
        const cr = new MemReader(data);
        while (cr.left > 0) {
          const g = cr.header();
          if (!g) break;
          const cdata = cr.bytes(g.unknown ? cr.left : g.size);
          if (g.id === ID.ContentCompAlgo) enc.algo = readUInt(cdata);
          else if (g.id === ID.ContentCompSettings) enc.settings = cdata.slice();
        }
      }
    }
    // ContentCompAlgo 默认值为 0（zlib）：只要出现 ContentCompression 就按压缩处理
    if (hasCompression || enc.type !== 0) encs.push(enc);
  }
  encs.sort((a, b) => a.order - b.order);
  return encs;
}

function buildMkvTrackList(rawTracks) {
  const tracks = [];
  for (const t of rawTracks) {
    if (t.type !== 0x11 || !t.number) continue; // 0x11 = subtitle
    const encodings = Array.isArray(t.encodings) ? t.encodings : [];
    let info = classifyMkvCodec(t.codec);
    let encProblem = '';
    for (const enc of encodings) {
      if (enc.type !== 0) { encProblem = '加密'; break; }
      if (enc.algo !== 0 && enc.algo !== 3) {
        encProblem = enc.algo === 1 ? 'bzlib' : enc.algo === 2 ? 'lzo1x' : `算法 ${enc.algo}`;
        break;
      }
    }
    if (info.supported && encProblem) info = { ...info, supported: false, format: null };
    const track = makeTrack({
      key: `mkv:${t.number}`,
      container: 'mkv',
      order: tracks.length,
      id: t.number,
      rawName: t.name,
      language: t.languageIetf || t.language,
      codec: t.codec,
      codecInfo: info,
      isDefault: t.isDefault,
      forced: t.forced,
    });
    if (encProblem) track.reason = `字幕轨使用了暂不支持的压缩/编码（${encProblem}）`;
    Object.defineProperty(track, '_raw', {
      value: { number: t.number, codec: t.codec, format: info.format, codecPrivate: t.codecPrivate || null, encodings },
      enumerable: false,
    });
    tracks.push(track);
  }
  return tracks;
}

function parseMkvInfo(payload) {
  const r = new MemReader(payload);
  let scale = 1000000;
  while (r.left > 0) {
    const el = r.header();
    if (!el) break;
    const data = r.bytes(el.unknown ? r.left : el.size);
    if (el.id === ID.TimestampScale) {
      const v = readUInt(data);
      if (v > 0) scale = v;
    }
  }
  return scale;
}

async function peekStreamHeader(reader) {
  const bytes = await reader.peekBytes(12);
  if (!bytes || bytes.length < 2) return null;
  const mr = new MemReader(bytes);
  const h = mr.header();
  if (!h) return null;
  return { id: h.id, size: h.size, unknown: h.unknown, headerLen: mr.pos };
}

function parseBlockPayload(payload) {
  // 返回 [{ track, relTime, frames: Uint8Array[] }]（无 lacing 时只有一帧）
  const mr = new MemReader(payload);
  const tn = mr.vint();
  if (!tn) return null;
  const trackNumber = tn.value;
  if (mr.left < 3) return null;
  let rel = (mr.buf[mr.pos] << 8) | mr.buf[mr.pos + 1];
  if (rel >= 0x8000) rel -= 0x10000;
  mr.pos += 2;
  const flags = mr.u8();
  const lace = (flags & 0x06) >> 1;
  const rest = mr.bytes(mr.left);
  if (lace === 0) return { trackNumber, relTime: rel, frames: [rest] };
  const lr = new MemReader(rest);
  const count = lr.u8() + 1;
  if (count <= 0) return null;
  const sizes = [];
  if (lace === 1) { // Xiph lacing
    for (let i = 0; i < count - 1; i++) {
      let sum = 0;
      while (lr.left > 0) {
        const b = lr.u8();
        sum += b;
        if (b !== 255) break;
      }
      sizes.push(sum);
    }
  } else if (lace === 2) { // fixed-size lacing
    const total = lr.left;
    const each = Math.floor(total / count);
    for (let i = 0; i < count - 1; i++) sizes.push(each);
  } else { // EBML lacing
    const first = lr.vint();
    if (!first) return null;
    let prev = first.value;
    sizes.push(prev);
    for (let i = 1; i < count - 1; i++) {
      const v = lr.vint();
      if (!v) return null;
      const bias = Math.pow(2, 7 * v.length - 1) - 1;
      const delta = v.value - bias;
      prev += delta;
      sizes.push(prev);
    }
  }
  const frames = [];
  const dataRest = lr.bytes(lr.left);
  let pos = 0;
  for (let i = 0; i < count; i++) {
    let len = i === count - 1 ? dataRest.length - pos : sizes[i];
    if (!(len >= 0)) len = 0;
    frames.push(dataRest.subarray(pos, pos + len));
    pos += len;
  }
  return { trackNumber, relTime: rel, frames };
}

const PGS_SEG_TYPES = new Set([0x14, 0x15, 0x16, 0x17, 0x80]);

function parseSegHeaderAt(buf, p) {
  const len = buf.length;
  if (p + 3 > len) return null;
  // .sup 风格：13 字节头 "PG" + PTS + DTS + type + size
  if (buf[p] === 0x50 && buf[p + 1] === 0x47 && p + 13 <= len && PGS_SEG_TYPES.has(buf[p + 10])) {
    return { type: buf[p + 10], total: 13 + ((buf[p + 11] << 8) | buf[p + 12]), sup: true };
  }
  // Matroska 内封：裸段 [type(1)][size(2)][payload]
  const type = buf[p];
  if (PGS_SEG_TYPES.has(type)) {
    return { type, total: 3 + ((buf[p + 1] << 8) | buf[p + 2]), sup: false };
  }
  return null;
}

/**
 * 把一条 PGS 轨道的块重组成显示集合 [{ pts, data }]。
 * Matroska 里每个块通常是完整的一个显示集合（裸段序列，无 "PG" 头，时间在块头）；
 * 这里也兼容分段跨块、单块多个显示集合，以及误带 SUP 13 字节头的块。
 */
function assemblePgsFrames(frames) {
  const sets = [];
  let pending = new Uint8Array(0);
  let parts = [];
  let partsLen = 0;
  let currentPts = null;
  for (const fr of frames) {
    const data = fr.data;
    if (!data || !data.length) continue;
    let buf;
    if (pending.length) {
      buf = new Uint8Array(pending.length + data.length);
      buf.set(pending, 0);
      buf.set(data, pending.length);
      pending = new Uint8Array(0);
    } else {
      buf = data;
    }
    let p = 0;
    while (p < buf.length) {
      const hdr = parseSegHeaderAt(buf, p);
      if (!hdr) {
        if (parts.length === 0) {
          // 未在组装显示集合：丢弃无法识别的字节，向后重新同步
          if (buf.length - p < 13) break; // 可能是被截断的段头，留待下一块
          p += 1;
          continue;
        }
        // 组装中途遇到脏字节：丢弃当前半截显示集合，重新同步
        parts = [];
        partsLen = 0;
        currentPts = null;
        p += 1;
        continue;
      }
      if (p + hdr.total > buf.length) break; // 分段不完整：留到下一块
      if (parts.length === 0) currentPts = fr.pts;
      parts.push(buf.subarray(p, p + hdr.total));
      partsLen += hdr.total;
      p += hdr.total;
      if (hdr.type === 0x80) {
        const merged = new Uint8Array(partsLen);
        let o = 0;
        for (const s of parts) { merged.set(s, o); o += s.length; }
        sets.push({ pts: currentPts == null ? 0 : currentPts, data: merged });
        parts = [];
        partsLen = 0;
        currentPts = null;
      }
    }
    if (p < buf.length) pending = buf.slice(p);
  }
  return sets;
}

async function inflateZlib(bytes) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('当前系统 WebView 版本过旧，无法解压 zlib 压缩的内封字幕轨（需要 Chromium 80+）');
  }
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
  const out = await new Response(stream).arrayBuffer();
  return new Uint8Array(out);
}

/** 按 Matroska ContentEncodings 还原单帧（zlib：ContentCompAlgo=0；header stripping：3）。 */
async function applyMkvEncodings(bytes, encodings) {
  if (!encodings || !encodings.length) return bytes;
  let cur = bytes;
  for (const enc of encodings) {
    if (enc.type !== 0) continue; // 加密：不支持
    if (enc.algo === 0) {
      if (!cur.length) continue;
      cur = await inflateZlib(cur);
    } else if (enc.algo === 3) {
      const settings = enc.settings || new Uint8Array(0);
      if (settings.length) {
        const out = new Uint8Array(settings.length + cur.length);
        out.set(settings, 0);
        out.set(cur, settings.length);
        cur = out;
      }
    }
  }
  return cur;
}

/**
 * 顺序扫描一遍 MKV：探测时只看 Tracks；收集时一次性拿到所有可处理字幕轨
 * （全部文本轨 + 全部 PGS 图形轨），之后切换轨道无需重新扫描整个文件。
 */
async function scanMkv(source, { collect = false, signal = null, onProgress = null } = {}) {
  const reader = new StreamReader(source.stream());
  const tracks = [];
  let rawTracks = [];
  let builtTracks = null;
  let timestampScale = 1000000;
  let done = false;
  const targets = new Map(); // trackNumber -> { format, encodings, assFormat, cues, frames, error }
  const texts = new Map(); // trackNumber -> cues[]
  const pgsFrames = new Map(); // trackNumber -> [{ pts, data }]
  const throwIfAborted = () => {
    if (signal?.aborted) {
      const err = new Error('已取消');
      err.name = 'AbortError';
      throw err;
    }
  };

  const ensureBuilt = () => {
    if (builtTracks) return builtTracks;
    builtTracks = buildMkvTrackList(rawTracks);
    for (const t of builtTracks) tracks.push(t);
    if (collect) {
      for (const t of builtTracks) {
        const raw = t._raw;
        if (!t.supported || !raw || !raw.format) continue;
        const target = { number: raw.number, format: raw.format, encodings: raw.encodings || [], assFormat: null, error: null };
        if (raw.format === 'ass' || raw.format === 'ssa') {
          const rawTrack = rawTracks.find((x) => x.number === raw.number);
          target.assFormat = parseAssHeader(rawTrack?.codecPrivate || null, raw.format === 'ssa' ? 'ssa' : 'ass');
        }
        if (raw.format === 'pgs') { target.frames = []; pgsFrames.set(raw.number, target.frames); }
        else { target.cues = []; texts.set(raw.number, target.cues); }
        targets.set(raw.number, target);
      }
    }
    return builtTracks;
  };

  const handleFrame = async (trackNumber, startMs, durationMs, bytes) => {
    const target = targets.get(trackNumber);
    if (!target) return;
    let data = bytes;
    if (target.encodings.length) {
      try { data = await applyMkvEncodings(bytes, target.encodings); }
      catch (err) { target.error = String(err?.message || err || '解压失败'); return; }
    }
    if (target.format === 'pgs') {
      if (data.length) target.frames.push({ pts: startMs, data });
      return;
    }
    const text = utf8(data).replace(/^\uFEFF/, '').replace(/\0+$/g, '');
    if (!text.trim()) return;
    const cues = target.cues;
    if (target.format === 'ass' || target.format === 'ssa') {
      collectAssCues(text, target.assFormat, (c) => cues.push(c), { startMs, durationMs });
      return;
    }
    if (target.format === 'webvtt') {
      const body = text.replace(/^\s*WEBVTT[^\n]*\n+/, '').trim();
      if (!body) return;
      if (body.includes('-->')) {
        for (const c of parseTimedTextBlocks(body)) cues.push(c);
      } else {
        const start = startMs / 1000;
        const end = durationMs != null && durationMs > 0 ? (startMs + durationMs) / 1000 : null;
        cues.push({ start, end, text: body.replace(/<[^>]+>/g, '').trim() });
      }
      return;
    }
    // SRT / 纯文本：文本在 block 里，时间在 block 头
    const start = startMs / 1000;
    const end = durationMs != null && durationMs > 0 ? (startMs + durationMs) / 1000 : null;
    cues.push({ start, end, text: text.trim() });
  };

  let clusterTimecode = 0;

  const handleBlock = async (payload, durationTicks) => {
    const parsed = parseBlockPayload(payload);
    if (!parsed || !targets.has(parsed.trackNumber)) return;
    const tickMs = timestampScale / 1e6;
    const startMs = (clusterTimecode + parsed.relTime) * tickMs;
    const durationMs = durationTicks != null ? durationTicks * tickMs : null;
    for (const frame of parsed.frames) await handleFrame(parsed.trackNumber, startMs, durationMs, frame);
  };

  const parseCluster = async (clusterSize, unknown) => {
    if (!collect) {
      if (unknown) return;
      await reader.skip(clusterSize);
      return;
    }
    const end = unknown ? Infinity : reader.bytesRead + clusterSize;
    let guard = 0;
    while (reader.bytesRead < end && guard++ < 5_000_000) {
      throwIfAborted();
      let h;
      if (unknown) {
        const peek = await peekStreamHeader(reader);
        if (!peek) break;
        if (!CLUSTER_CHILD_IDS.has(peek.id)) break;
        await reader.skip(peek.headerLen);
        h = { id: peek.id, size: peek.size, unknown: peek.unknown };
      } else {
        const head = await readStreamHeader(reader);
        if (!head) break;
        h = head;
      }
      const size = h.unknown ? end - reader.bytesRead : h.size;
      if (!Number.isFinite(size) && !h.unknown) break;
      if (h.id === ID.Timecode) {
        const data = await reader.readBytes(Math.min(size, 8));
        clusterTimecode = readUInt(data || new Uint8Array(0));
      } else if (h.id === ID.SimpleBlock) {
        const payloadSize = h.unknown ? end - reader.bytesRead : h.size;
        if (!(payloadSize >= 0) || payloadSize > 64 * 1024 * 1024) {
          await reader.skip(payloadSize);
          continue;
        }
        // 先只读块头判断轨道号：非字幕轨（视频/音频大片数据）直接跳过，不复制进内存
        const peek = await reader.peekBytes(Math.min(payloadSize, 8));
        const pr = new MemReader(peek);
        const trackVint = pr.vint();
        if (!trackVint || !targets.has(trackVint.value)) {
          await reader.skip(payloadSize);
          continue;
        }
        const payload = await reader.readBytes(payloadSize);
        if (payload) await handleBlock(payload, null);
      } else if (h.id === ID.BlockGroup) {
        if (h.unknown || h.size > 64 * 1024 * 1024) {
          await reader.skip(h.unknown ? Math.max(0, end - reader.bytesRead) : h.size);
          continue;
        }
        // 先窥探 BlockGroup 开头，找到 Block 的轨道号；不是字幕轨就整体跳过
        const peek = await reader.peekBytes(Math.min(h.size, 64));
        let wanted = null;
        {
          const br = new MemReader(peek);
          while (br.left > 2) {
            const g = br.header();
            if (!g || g.unknown) break;
            if (g.id === ID.Block) {
              const tn = br.vint();
              if (tn) wanted = targets.has(tn.value);
              break;
            }
            if (br.pos + g.size > peek.length) break;
            br.skip(g.size);
          }
        }
        if (wanted === false) { await reader.skip(h.size); continue; }
        const payload = await reader.readBytes(h.size);
        if (payload) {
          const gr = new MemReader(payload);
          let blockPayload = null;
          let duration = null;
          while (gr.left > 0) {
            const g = gr.header();
            if (!g) break;
            const data = gr.bytes(g.unknown ? gr.left : g.size);
            if (g.id === ID.Block) blockPayload = data;
            else if (g.id === ID.BlockDuration) duration = readUInt(data);
          }
          if (blockPayload) await handleBlock(blockPayload, duration);
        }
      } else if (h.unknown) {
        await reader.skip(Math.max(0, end - reader.bytesRead));
        break;
      } else {
        await reader.skip(h.size);
      }
    }
    if (!unknown && reader.bytesRead < end) await reader.skip(end - reader.bytesRead);
  };

  const scanSegment = async (segSize, segUnknown) => {
    const segEnd = segUnknown ? Infinity : reader.bytesRead + segSize;
    let guard = 0;
    while (reader.bytesRead < segEnd && guard++ < 1_000_000) {
      throwIfAborted();
      const head = await readStreamHeader(reader);
      if (!head) break;
      throwIfAborted();
      const size = head.unknown ? (Number.isFinite(segEnd) ? segEnd - reader.bytesRead : Infinity) : head.size;
      if (head.id === ID.Info) {
        if (!Number.isFinite(size)) break;
        const data = await reader.readBytes(size);
        if (data) timestampScale = parseMkvInfo(data);
      } else if (head.id === ID.Tracks) {
        if (!Number.isFinite(size)) throw new Error('MKV 字幕轨信息不完整');
        const data = await reader.readBytes(size);
        if (!data) throw new Error('MKV 字幕轨信息不完整');
        rawTracks = parseMkvTracks(data);
        ensureBuilt();
        if (!collect) return;
        if (targets.size === 0) return; // 没有可处理的字幕轨：不用再扫 Cluster
      } else if (head.id === ID.Cluster) {
        await parseCluster(size, head.unknown || !Number.isFinite(size));
      } else if (!Number.isFinite(size)) {
        break;
      } else {
        await reader.skip(size);
      }
      if (onProgress && head.id === ID.Cluster && source.size) {
        try { onProgress(Math.min(1, reader.bytesRead / source.size)); } catch { /* noop */ }
      }
    }
  };

  try {
    let guard = 0;
    while (!done && guard++ < 1000) {
      throwIfAborted();
      const head = await readStreamHeader(reader);
      if (!head) break;
      if (head.id === ID.EBML) {
        if (!(await reader.skip(head.unknown ? 0 : head.size))) break;
      } else if (head.id === ID.Segment) {
        await scanSegment(head.size, head.unknown);
        done = true;
      } else if (!head.unknown) {
        if (!(await reader.skip(head.size))) break;
      } else {
        break;
      }
    }
  } finally {
    await reader.cancel();
  }
  ensureBuilt();
  if (!collect) return { container: 'mkv', tracks };
  const out = { container: 'mkv', tracks, texts: new Map(), pgs: new Map(), errors: new Map() };
  for (const t of builtTracks) {
    const raw = t._raw;
    if (!raw) continue;
    const target = targets.get(raw.number);
    if (!target) continue;
    if (target.error) out.errors.set(raw.number, target.error);
    if (target.format === 'pgs') out.pgs.set(raw.number, assemblePgsFrames(target.frames));
    else out.texts.set(raw.number, target.cues);
  }
  return out;
}

// ============================================================
// MP4 / MOV（ISO BMFF）解析
// ============================================================

class RandomReader {
  constructor(source, chunk = 256 * 1024) {
    this.source = source;
    this.chunkSize = chunk;
    this.pos = 0;
    this.buf = new Uint8Array(0);
    this.bufStart = 0;
  }
  _has(n) {
    return this.pos >= this.bufStart && this.pos + n <= this.bufStart + this.buf.length;
  }
  async ensure(n) {
    if (this._has(n)) return true;
    const total = this.source.size || 0;
    const size = Math.max(n, this.chunkSize);
    const clamped = total > 0 ? Math.min(size, total - this.pos) : size;
    if (clamped <= 0) { this.buf = new Uint8Array(0); this.bufStart = this.pos; return false; }
    const data = await this.source.read(this.pos, clamped);
    this.buf = data instanceof Uint8Array ? data : new Uint8Array(data);
    this.bufStart = this.pos;
    return this.pos + n <= this.bufStart + this.buf.length;
  }
  async readBytes(n) {
    n = Math.max(0, n);
    if (n === 0) return new Uint8Array(0);
    if (!(await this.ensure(n))) {
      const avail = Math.max(0, Math.min(n, this.bufStart + this.buf.length - this.pos));
      const part = this.buf.slice(this.pos - this.bufStart, this.pos - this.bufStart + avail);
      this.pos += avail;
      return part;
    }
    const out = this.buf.slice(this.pos - this.bufStart, this.pos - this.bufStart + n);
    this.pos += n;
    return out;
  }
  async skip(n) {
    if (n <= 0) return;
    if (this._has(n)) { this.pos += n; return; }
    this.pos += n;
    this.buf = new Uint8Array(0);
    this.bufStart = this.pos;
  }
}

function* memBoxes(reader) {
  while (reader.left >= 8) {
    const start = reader.pos;
    let size = reader.u32();
    const type = reader.fourcc();
    let headerLen = 8;
    if (size === 1) {
      if (reader.left < 8) break;
      const hi = reader.u32();
      const lo = reader.u32();
      size = hi * 4294967296 + lo;
      headerLen = 16;
    } else if (size === 0) {
      size = reader.end - start;
    }
    if (size < headerLen || start + size > reader.end) break;
    const payloadStart = reader.pos;
    const payloadEnd = start + size;
    reader.pos = payloadEnd;
    yield { type, start: payloadStart, end: payloadEnd, payload: new MemReader(reader.buf, payloadStart, payloadEnd) };
  }
}

async function readMp4Moov(source) {
  const rr = new RandomReader(source);
  let guard = 0;
  while (guard++ < 100000) {
    const head = await rr.readBytes(8);
    if (head.length < 8) break;
    let size = u32(head, 0);
    const type = String.fromCharCode(head[4], head[5], head[6], head[7]);
    let headerLen = 8;
    if (size === 1) {
      const ext = await rr.readBytes(8);
      if (ext.length < 8) break;
      size = u64(ext, 0);
      headerLen = 16;
    } else if (size === 0) {
      const total = source.size || 0;
      if (!total) break;
      size = total - (rr.pos - headerLen);
    }
    if (!Number.isFinite(size) || size < headerLen) break;
    if (type === 'uuid') {
      await rr.skip(16);
      headerLen += 16;
    }
    if (type === 'moov') {
      const payloadLen = size - headerLen;
      if (payloadLen > 96 * 1024 * 1024) throw new Error('MP4 索引体积过大');
      const buf = await rr.readBytes(payloadLen);
      if (buf.length < payloadLen) throw new Error('MP4 文件不完整');
      return buf;
    }
    await rr.skip(size - headerLen);
  }
  return null;
}

function decodeMp4Language(lang16) {
  if (!lang16 || lang16 < 0x400) return '';
  const c1 = ((lang16 >> 10) & 0x1f) + 0x60;
  const c2 = ((lang16 >> 5) & 0x1f) + 0x60;
  const c3 = (lang16 & 0x1f) + 0x60;
  const s = String.fromCharCode(c1, c2, c3);
  return /^[a-z]{3}$/.test(s) ? s : '';
}

function parseStbl(stbl) {
  const out = { stts: [], stsc: [], stsz: null, chunkOffsets: [], codec: '' };
  for (const box of memBoxes(stbl)) {
    const p = box.payload;
    if (box.type === 'stsd') {
      p.u32(); // version + flags
      const count = p.u32();
      if (count > 0 && p.left >= 8) {
        p.u32(); // entry size
        out.codec = p.fourcc();
      }
    } else if (box.type === 'stts') {
      p.u32();
      const n = p.u32();
      for (let i = 0; i < n && p.left >= 8; i++) out.stts.push([p.u32(), p.u32()]);
    } else if (box.type === 'stsc') {
      p.u32();
      const n = p.u32();
      for (let i = 0; i < n && p.left >= 12; i++) out.stsc.push({ firstChunk: p.u32(), samplesPerChunk: p.u32(), desc: p.u32() });
    } else if (box.type === 'stsz') {
      p.u32();
      const fixed = p.u32();
      const count = p.u32();
      if (count > 300000) { out.stsz = { fixed, sizes: [], count }; continue; }
      if (fixed) out.stsz = { fixed, count };
      else {
        const sizes = new Uint32Array(count);
        for (let i = 0; i < count && p.left >= 4; i++) sizes[i] = p.u32();
        out.stsz = { fixed: 0, sizes, count };
      }
    } else if (box.type === 'stco') {
      p.u32();
      const n = p.u32();
      for (let i = 0; i < n && p.left >= 4; i++) out.chunkOffsets.push(p.u32());
    } else if (box.type === 'co64') {
      p.u32();
      const n = p.u32();
      for (let i = 0; i < n && p.left >= 8; i++) {
        const v = u64(p.buf, p.pos);
        p.pos += 8;
        out.chunkOffsets.push(v);
      }
    }
  }
  return out;
}

function buildMp4Samples(stbl, timescale) {
  const { stts, stsc, stsz, chunkOffsets } = stbl;
  const count = stsz?.count || 0;
  if (!count || !chunkOffsets.length || !stsc.length || !(timescale > 0)) return [];
  const durations = new Uint32Array(count);
  let di = 0;
  outer: for (const [n, delta] of stts) {
    for (let k = 0; k < n; k++) {
      if (di >= count) break outer;
      durations[di++] = delta;
    }
  }
  const samples = new Array(count);
  let sIdx = 0;
  let scIdx = 0;
  for (let chunk = 1; chunk <= chunkOffsets.length && sIdx < count; chunk++) {
    while (scIdx + 1 < stsc.length && stsc[scIdx + 1].firstChunk <= chunk) scIdx++;
    const entry = stsc[scIdx];
    let offset = chunkOffsets[chunk - 1];
    const per = Math.min(entry.samplesPerChunk, count - sIdx);
    for (let k = 0; k < per; k++, sIdx++) {
      const size = stsz.fixed ? stsz.fixed : stsz.sizes[sIdx];
      samples[sIdx] = { offset, size, tick: durations[sIdx] || 0 };
      offset += size;
    }
  }
  let t = 0;
  const out = [];
  for (let i = 0; i < count; i++) {
    const s = samples[i];
    if (!s) continue;
    out.push({ offset: s.offset, size: s.size, start: t / timescale, dur: s.tick / timescale });
    t += s.tick;
  }
  return out;
}

async function parseMp4Tracks(moovPayload) {
  const tracks = [];
  const root = new MemReader(moovPayload);
  for (const box of memBoxes(root)) {
    if (box.type !== 'trak') continue;
    const trak = box.payload;
    let trackId = 0;
    let handler = '';
    let timescale = 0;
    let lang16 = 0;
    let name = '';
    let handlerName = '';
    let codec = '';
    let stbl = null;
    for (const tb of memBoxes(trak)) {
      if (tb.type === 'tkhd') {
        const p = tb.payload;
        const v = p.u8();
        p.skip(3);
        if (v === 1) { p.skip(16); trackId = p.u32(); } else { p.skip(8); trackId = p.u32(); }
      } else if (tb.type === 'mdia') {
        for (const mb of memBoxes(tb.payload)) {
          if (mb.type === 'mdhd') {
            const p = mb.payload;
            const v = p.u8();
            if (v === 1) { p.skip(19); timescale = p.u32(); p.skip(8); lang16 = p.u16(); }
            else { p.skip(11); timescale = p.u32(); p.skip(4); lang16 = p.u16(); }
          } else if (mb.type === 'hdlr') {
            const p = mb.payload;
            p.skip(8);
            handler = p.fourcc();
            p.skip(12);
            const rawName = p.bytes(p.left);
            if (rawName.length) {
              const isPascal = rawName[0] > 0 && rawName[0] === rawName.length - 1;
              const nm = utf8(isPascal ? rawName.subarray(1) : rawName).replace(/\0+$/g, '').trim();
              const generic = /^(subtitle\s*handler|subtitlehandler|subtitle|subtitle media handler|text\s*handler|texthandler|text|core media text|closed caption handler|closedcaptionhandler|sound\s*handler|video\s*handler|videohandler|data\s*handler|datahandler)$/i;
              if (nm && nm.length <= 40 && !generic.test(nm) && /[\u0020-\u007e\u00a0-\uffff]/.test(nm)) handlerName = nm;
            }
          } else if (mb.type === 'minf') {
            for (const nb of memBoxes(mb.payload)) {
              if (nb.type === 'stbl') stbl = parseStbl(nb.payload);
            }
          }
        }
      } else if (tb.type === 'udta') {
        for (const ub of memBoxes(tb.payload)) {
          if (ub.type === 'name' || ub.type === '\u00A9nam') {
            const data = ub.payload.bytes(ub.payload.left);
            let text = '';
            if (data.length >= 2) {
              const len = (data[0] << 8) | data[1];
              text = len > 0 && len <= data.length - 4 ? utf8(data.subarray(4, 4 + len)) : utf8(data);
            } else text = utf8(data);
            text = text.replace(/\0+$/g, '').trim();
            if (text && /[\u0020-\u007e\u00a0-\uffff]/.test(text) && !/^\s*\d+\s*$/.test(text)) name = text;
          }
        }
      }
    }
    if (!stbl) continue;
    codec = stbl.codec || codec;
    const sampleList = buildMp4Samples(stbl, timescale);
    const language = decodeMp4Language(lang16);
    const isSubtitle = ['sbtl', 'subt', 'text', 'clcp'].includes(handler);
    const codecInfo = classifyMp4Codec(codec);
    if (!isSubtitle && !(codecInfo.supported && (codec === 'tx3g' || codec === 'wvtt'))) continue;
    if (!isSubtitle) continue;
    if (!sampleList.length) continue;
    const order = tracks.length;
    const id = trackId || order + 1;
    const track = makeTrack({
      key: `mp4:${id}`,
      container: 'mp4',
      order,
      id,
      rawName: name || handlerName,
      language,
      codec,
      codecInfo,
      isDefault: order === 0,
      forced: false,
    });
    Object.defineProperty(track, '_samples', { value: sampleList, enumerable: false });
    tracks.push(track);
  }
  return tracks;
}

function decodeTx3gSample(sample) {
  if (!sample || sample.length < 2) return '';
  const len = (sample[0] << 8) | sample[1];
  const body = len > 0 && 2 + len <= sample.length ? sample.subarray(2, 2 + len) : sample.subarray(2);
  return utf8(body).replace(/^\uFEFF/, '').replace(/\0+$/g, '').trim();
}

function decodeWvttSample(sample) {
  const r = new MemReader(sample);
  const texts = [];
  let sawBox = false;
  while (r.left >= 8) {
    const size = r.u32();
    const type = r.fourcc();
    if (size < 8 || size > r.left + 8) break;
    const payload = r.bytes(size - 8);
    if (type === 'vttc') {
      sawBox = true;
      const vr = new MemReader(payload);
      while (vr.left >= 8) {
        const s2 = vr.u32();
        const t2 = vr.fourcc();
        if (s2 < 8 || s2 > vr.left + 8) break;
        const data = vr.bytes(s2 - 8);
        if (t2 === 'payl') texts.push(utf8(data).replace(/\0+$/g, '').trim());
      }
    } else if (type === 'payl') {
      sawBox = true;
      texts.push(utf8(payload).replace(/\0+$/g, '').trim());
    } else if (type === 'vtte') {
      sawBox = true;
    }
  }
  if (sawBox) return texts.filter(Boolean).join('\n').trim();
  return utf8(sample).replace(/\0+$/g, '').trim();
}

async function extractMp4Cues(source, track, { signal = null } = {}) {
  let samples = track._samples;
  if (!samples) {
    const p = await probeMp4(source, { signal });
    const again = p.tracks.find((t) => t.key === track.key);
    samples = again?._samples;
  }
  if (!samples || !samples.length) return [];
  const format = track.format || '';
  // 按文件偏移合并连续样本，减少 Range 请求次数
  const byOffset = samples.slice().sort((a, b) => a.offset - b.offset);
  const runs = [];
  for (const s of byOffset) {
    const last = runs[runs.length - 1];
    if (last && s.offset === last.end && last.end - last.start + s.size <= 1024 * 1024) {
      last.samples.push(s);
      last.end += s.size;
    } else {
      runs.push({ start: s.offset, end: s.offset + s.size, samples: [s] });
    }
  }
  const decoded = new Map();
  for (const run of runs) {
    if (signal?.aborted) { const e = new Error('已取消'); e.name = 'AbortError'; throw e; }
    const buf = await source.read(run.start, run.end - run.start);
    for (const s of run.samples) {
      const rel = s.offset - run.start;
      const slice = buf.subarray(rel, rel + s.size);
      let text = '';
      if (format === 'tx3g' || format === 'text') text = decodeTx3gSample(slice);
      else if (format === 'wvtt') text = decodeWvttSample(slice);
      if (!text) continue;
      const start = s.start;
      const end = s.dur > 0.001 ? s.start + s.dur : null;
      decoded.set(s, { start, end, text: text.replace(/<[^>]+>/g, '').trim() || text });
    }
  }
  return samples.filter((s) => decoded.has(s)).map((s) => decoded.get(s));
}

async function probeMp4(source, { signal = null } = {}) {
  if (signal?.aborted) { const e = new Error('已取消'); e.name = 'AbortError'; throw e; }
  const moov = await readMp4Moov(source);
  if (!moov) return { container: 'mp4', tracks: [] };
  const tracks = await parseMp4Tracks(moov);
  return { container: 'mp4', tracks };
}

// ============================================================
// 对外 API
// ============================================================

/** 根据文件头判断容器类型：'mkv' | 'mp4' | 'unknown' */
export async function detectContainer(source) {
  const head = await source.read(0, 16);
  if (head && head.length >= 4 && head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) return 'mkv';
  if (head && head.length >= 12) {
    const t = String.fromCharCode(head[4], head[5], head[6], head[7]);
    if (['ftyp', 'styp', 'moov', 'mdat', 'free', 'wide', 'skip'].includes(t)) return 'mp4';
    if (t === 'moof') return 'mp4';
  }
  if (head && head.length >= 8) {
    const t = String.fromCharCode(head[4], head[5], head[6], head[7]);
    if (['ftyp', 'styp', 'moov', 'mdat', 'free', 'wide', 'skip', 'moof'].includes(t)) return 'mp4';
  }
  return 'unknown';
}

/**
 * 探测内封字幕轨（只读取文件头 / Tracks / moov，不读视频画面数据）。
 * 返回 { container, tracks }；无法识别容器时 tracks 为空数组，不抛错。
 */
export async function probeSubtitleTracks(source, { signal = null } = {}) {
  const container = await detectContainer(source);
  if (container === 'mkv') {
    const r = await scanMkv(source, { collect: false, signal });
    return { container: 'mkv', tracks: r.tracks };
  }
  if (container === 'mp4') return probeMp4(source, { signal });
  return { container: 'unknown', tracks: [] };
}

function buildMkvResults(r) {
  const results = [];
  for (const t of r.tracks || []) {
    if (!t.supported) continue;
    const raw = t._raw || {};
    const num = raw.number ?? t.id;
    const error = r.errors?.get?.(num) || '';
    if (raw.format === 'pgs') {
      const displaySets = r.pgs.get(num) || [];
      results.push({ trackKey: t.key, kind: 'pgs', format: 'pgs', label: t.label, displaySets, count: displaySets.length, error });
    } else if (raw.format) {
      const cues = r.texts.get(num) || [];
      const { text, cueCount } = cuesToSrt(cues);
      results.push({ trackKey: t.key, kind: 'text', format: raw.format, label: t.label, text, cueCount, error });
    }
  }
  return results;
}

/**
 * 一次顺序扫描提取全部可处理的内封字幕轨：
 *  - 文本轨（SRT / ASS / SSA / WebVTT）→ SRT 文本；
 *  - PGS 图形轨 → 显示集合 [{ pts(ms), data }]（由 pgs.js 按需解码渲染，不预先整片解码）。
 * 返回 { container, tracks, results: [...] }；切换轨道时可直接复用结果，无需再次读文件。
 */
export async function extractAllSubtitles(source, { signal = null, onProgress = null } = {}) {
  if (signal?.aborted) { const e = new Error('已取消'); e.name = 'AbortError'; throw e; }
  const container = await detectContainer(source);
  if (container === 'mkv') {
    const r = await scanMkv(source, { collect: true, signal, onProgress });
    return { container: 'mkv', tracks: r.tracks || [], results: buildMkvResults(r) };
  }
  if (container === 'mp4') {
    const probed = await probeMp4(source, { signal });
    const results = [];
    for (const t of probed.tracks || []) {
      if (!t.supported) continue;
      let cues = [];
      try {
        cues = await extractMp4Cues(source, t, { signal });
      } catch (err) {
        if (err?.name === 'AbortError') throw err;
        results.push({ trackKey: t.key, kind: 'text', format: t.format, label: t.label, text: '', cueCount: 0, error: String(err?.message || err) });
        continue;
      }
      const { text, cueCount } = cuesToSrt(cues);
      results.push({ trackKey: t.key, kind: 'text', format: t.format, label: t.label, text, cueCount });
    }
    return { container: 'mp4', tracks: probed.tracks || [], results };
  }
  return { container, tracks: [], results: [] };
}

/**
 * 抽取指定字幕轨。
 *  - 文本轨：返回 { kind:'text', text(SRT), cueCount, trackKey, label }
 *  - PGS 图形轨：返回 { kind:'pgs', displaySets:[{pts,data}], count, trackKey, label }
 */
export async function extractSubtitleTrack(source, track, { signal = null, onProgress = null } = {}) {
  if (!track) throw new Error('缺少字幕轨信息');
  if (!track.supported) throw new Error(track.reason || '这条字幕轨暂不支持处理');
  if (signal?.aborted) { const e = new Error('已取消'); e.name = 'AbortError'; throw e; }
  let container = track.container;
  if (!container) container = await detectContainer(source);
  if (container === 'mkv') {
    const r = await scanMkv(source, { collect: true, signal, onProgress });
    const results = buildMkvResults(r);
    const hit = results.find((x) => x.trackKey === track.key);
    if (!hit) throw new Error(track.reason || '这条字幕轨暂不支持处理');
    if (hit.error) throw new Error(hit.error);
    if (hit.kind === 'pgs') return { kind: 'pgs', displaySets: hit.displaySets, count: hit.count, trackKey: track.key, label: track.label };
    return { kind: 'text', text: hit.text, cueCount: hit.cueCount, trackKey: track.key, label: track.label };
  }
  if (container === 'mp4') {
    const cues = await extractMp4Cues(source, track, { signal });
    const { text, cueCount } = cuesToSrt(cues);
    return { kind: 'text', text, cueCount, trackKey: track.key, label: track.label };
  }
  throw new Error('不支持的字幕容器');
}
