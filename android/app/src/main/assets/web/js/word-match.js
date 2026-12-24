// 词库共用模块：词条解析（CSV / TSV / TXT / JSON）、语言识别、模板、命中匹配。
// 页面、server.mjs 与 Android 原生路径共用同一套规则，后续知识库等功能也复用这里的匹配内核。

export const LEXICON_LANGS = {
  ja: '日语',
  en: '英语',
  zh: '中文',
  ko: '韩语',
  other: '其他',
};

export const LEXICON_MODES = [
  { id: 'general', label: '通用' },
  { id: 'n2', label: '日语 N2' },
  { id: 'cet', label: '英语四六级' },
];

export const MAX_LEXICON_BYTES = 5 * 1024 * 1024;
export const MAX_LEXICON_ENTRIES = 30000;
export const MAX_LEXICONS_PER_MODE = 3;
export const MAX_LEXICON_NAME = 40;
export const MAX_CUSTOM_HITS = 8;

const ENTRY_FIELDS = ['w', 'r', 'm', 'pos', 'level'];
const ENTRY_LIMITS = { w: 120, r: 120, m: 400, pos: 40, level: 40 };

function cleanText(value) {
  if (value == null) return '';
  if (Array.isArray(value)) return value.map(cleanText).filter(Boolean).join('；');
  if (typeof value === 'object') return '';
  return String(value).replace(/\s+/g, ' ').trim();
}

function normKey(value) {
  return String(value ?? '').replace(/^\uFEFF/, '').trim().toLowerCase().replace(/[\s_-]+/g, '');
}

const HEADER_ALIASES = {
  w: ['word', 'w', 'term', 'terms', 'expression', 'vocab', 'vocabulary', 'item', 'entry', 'original', 'text', '词汇', '单词', '词条', '词语', '生词', '原文', '词', '短语', '表达'],
  r: ['reading', 'r', 'pronunciation', 'phonetic', 'kana', 'phonetics', '读音', '发音', '假名', '音标', '注音', '读法'],
  m: ['meaning', 'm', 'definition', 'translation', 'mean', 'gloss', '释义', '含义', '意思', '解释', '中文', '翻译', '词义', '意义'],
  pos: ['pos', 'partofspeech', 'speech', 'type', 'category', '词性', '类别', '分类', '词类'],
  level: ['level', 'lv', 'grade', 'tag', 'tags', 'rank', '级别', '等级', '考纲', '标签', '难度', '分级'],
};

const HEADER_LOOKUP = new Map();
for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
  for (const alias of aliases) HEADER_LOOKUP.set(normKey(alias), field);
}

export function headerFieldFor(name) {
  return HEADER_LOOKUP.get(normKey(name)) || '';
}

export function byteLength(text) {
  const s = String(text ?? '');
  try { return new TextEncoder().encode(s).length; } catch { return unescape(encodeURIComponent(s)).length; }
}

export function formatBytes(bytes) {
  const n = Math.max(0, Number(bytes) || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

export function normalizeLexiconLanguage(value, fallback = 'other') {
  if (value == null) return fallback;
  const raw = String(value).trim().toLowerCase();
  if (!raw) return fallback;
  if (Object.prototype.hasOwnProperty.call(LEXICON_LANGS, raw)) return raw;
  if (/^(ja|jp|jpn|japanese|日语|日文|日本語)$/.test(raw)) return 'ja';
  if (/^(en|eng|english|英语|英文)$/.test(raw)) return 'en';
  if (/^(zh|cn|chs|zh-cn|zh-tw|chinese|中文|汉语|简体中文|繁體中文)$/.test(raw)) return 'zh';
  if (/^(ko|kor|korean|韩语|韓語|한국어)$/.test(raw)) return 'ko';
  if (/^(other|mix|mixed|multi|其他|多语言)$/.test(raw)) return 'other';
  return fallback;
}

export function normalizeLexiconModes(list) {
  const valid = new Set(LEXICON_MODES.map((m) => m.id));
  const out = [];
  if (!Array.isArray(list)) return out;
  for (const item of list) {
    const id = typeof item === 'string' ? item : item?.id;
    if (valid.has(id) && !out.includes(id)) out.push(id);
  }
  return out;
}

export function lexiconModeLabel(id) {
  return LEXICON_MODES.find((m) => m.id === id)?.label || id;
}

/** 规整单条词条：内部统一为 { w: 词形, r: 读音, m: 释义, pos: 词性, level: 级别 }。 */
export function normalizeLexiconEntry(raw) {
  if (raw == null) return null;
  let src = raw;
  if (Array.isArray(raw)) {
    src = { w: raw[0], r: raw[1], m: raw[2], pos: raw[3], level: raw[4] };
  }
  if (!src || typeof src !== 'object') return null;
  const picked = {};
  for (const field of ENTRY_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(src, field)) { picked[field] = src[field]; continue; }
    for (const [k, v] of Object.entries(src)) {
      if (headerFieldFor(k) === field && picked[field] === undefined) { picked[field] = v; break; }
    }
  }
  const out = {};
  for (const field of ENTRY_FIELDS) {
    const v = cleanText(picked[field]).slice(0, ENTRY_LIMITS[field]);
    out[field] = v;
  }
  if (!out.w) return null;
  return out;
}

/** 规整从客户端 / 请求体收到的自定义命中（「词库命中（优先讲解）」），最多 12 条、按词形去重。 */
export function sanitizeCustomHits(list, limit = 12) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const word = cleanText(item.word ?? item.w).slice(0, 120);
    if (!word) continue;
    const key = word.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      word,
      reading: cleanText(item.reading ?? item.r).slice(0, 120),
      meaning: cleanText(item.meaning ?? item.m).slice(0, 400),
      pos: cleanText(item.pos).slice(0, 40),
      level: cleanText(item.level).slice(0, 40),
      lexiconName: cleanText(item.lexiconName ?? item.lexicon).slice(0, 60),
      source: 'custom',
    });
    if (out.length >= limit) break;
  }
  return out;
}

/** 校验并去重（服务端 / 原生请求体用），最多保留 limit 条。 */
export function sanitizeLexiconEntries(list, limit = MAX_LEXICON_ENTRIES) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (const raw of list) {
    const e = normalizeLexiconEntry(raw);
    if (!e) continue;
    const key = e.w.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(e);
    if (out.length >= limit) break;
  }
  return out;
}

export function parseDelimitedRows(input, delimiter) {
  const src = String(input ?? '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') { cell += '"'; i += 1; }
        else inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"' && cell === '') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i += 1;
      row.push(cell);
      cell = '';
      rows.push(row);
      row = [];
    } else {
      cell += ch;
    }
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

function extOf(filename = '') {
  const m = /\.([A-Za-z0-9]+)$/.exec(String(filename || '').trim());
  return m ? m[1].toLowerCase() : '';
}

export function detectLexiconFormat({ filename = '', text = '' } = {}) {
  const ext = extOf(filename);
  if (ext === 'json' || ext === 'csv' || ext === 'tsv' || ext === 'txt') return ext;
  const head = String(text || '').replace(/^\uFEFF/, '').trimStart();
  if (head.startsWith('[') || head.startsWith('{')) {
    try { JSON.parse(head); return 'json'; } catch { /* not json */ }
  }
  const lines = String(text || '').split(/\r?\n/).filter((l) => l.trim()).slice(0, 10);
  if (lines.some((l) => l.includes('\t'))) return 'tsv';
  if (lines.some((l) => l.includes(','))) return 'csv';
  return 'txt';
}

function detectDelimiter(text, format, filename) {
  if (format === 'tsv') return '\t';
  if (format === 'csv') return ',';
  const lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim()).slice(0, 12);
  const count = (d) => lines.reduce((n, l) => n + (l.split(d).length - 1), 0);
  const tabs = count('\t');
  const commas = count(',');
  const pipes = count('|');
  if (tabs > 0 && tabs >= commas && tabs >= pipes) return '\t';
  if (pipes > 0 && pipes >= commas) return '|';
  if (commas > 0) return ',';
  if (extOf(filename) === 'csv') return ',';
  return '';
}

function mapHeaderRow(cells) {
  const map = {};
  let mapped = 0;
  cells.forEach((cell, idx) => {
    const field = headerFieldFor(cell);
    if (field && map[field] === undefined) { map[field] = idx; mapped += 1; }
  });
  if (mapped >= 2 || (cells.length === 1 && map.w !== undefined)) return map;
  return null;
}

/** 根据词条脚本投票识别词库语言。 */
export function detectLexiconLanguage(entries) {
  const votes = {};
  for (const raw of entries || []) {
    const e = normalizeLexiconEntry(raw);
    if (!e) continue;
    const s = `${e.w} ${e.r}`;
    let lang = '';
    if (/[\u3040-\u30ff\u31f0-\u31ff]/.test(s)) lang = 'ja';
    else if (/[\uac00-\ud7af\u1100-\u11ff]/.test(s)) lang = 'ko';
    else if (/[\u4e00-\u9fff]/.test(s)) lang = 'zh';
    else if (/[A-Za-z]/.test(s)) lang = 'en';
    if (lang) votes[lang] = (votes[lang] || 0) + 1;
  }
  let best = 'other';
  let bestN = 0;
  for (const lang of ['ja', 'en', 'zh', 'ko']) {
    if ((votes[lang] || 0) > bestN) { best = lang; bestN = votes[lang]; }
  }
  return best;
}

function fail(error) {
  return { ok: false, error, entries: [], count: 0, skipped: 0, duplicates: 0 };
}

/**
 * 解析导入文本。限制：≤5MB、≤30,000 条有效词条（去重后），支持 BOM、引号、表头别名、
 * 无表头列序 [词形, 读音, 释义, 词性, 级别]、空行与重复行。
 */
export function parseLexiconText(input, { filename = '', format: formatOpt = '' } = {}) {
  const text = String(input ?? '').replace(/^\uFEFF/, '');
  if (!text.trim()) return fail('文件是空的，没有可导入的词条');
  const bytes = byteLength(text);
  if (bytes > MAX_LEXICON_BYTES) return fail(`文件大小 ${formatBytes(bytes)} 超过 5MB 上限`);
  const format = ['csv', 'tsv', 'txt', 'json'].includes(formatOpt)
    ? formatOpt
    : detectLexiconFormat({ filename, text });
  const state = { skipped: 0, duplicates: 0, overflow: false };
  const entries = [];
  const seen = new Set();
  const meta = { name: '', language: '' };

  const addEntry = (raw) => {
    if (state.overflow) return;
    const e = normalizeLexiconEntry(raw);
    if (!e) { state.skipped += 1; return; }
    const key = e.w.toLowerCase();
    if (seen.has(key)) { state.duplicates += 1; return; }
    seen.add(key);
    entries.push(e);
    if (entries.length > MAX_LEXICON_ENTRIES) state.overflow = true;
  };

  if (format === 'json') {
    let data;
    try { data = JSON.parse(text); } catch { return fail('JSON 格式无法解析，请检查是否缺少引号或逗号'); }
    let items = null;
    if (Array.isArray(data)) {
      items = data;
    } else if (data && typeof data === 'object') {
      if (typeof data.name === 'string') meta.name = data.name;
      if (typeof data.language === 'string') meta.language = data.language;
      if (Array.isArray(data.entries)) items = data.entries;
      else if (Array.isArray(data.words)) items = data.words;
      else if (Array.isArray(data.vocabulary)) items = data.vocabulary;
      else if (Array.isArray(data.items)) items = data.items;
      else if (Array.isArray(data.list)) items = data.list;
      else if (Array.isArray(data.data)) items = data.data;
      else if (data.lexicon && typeof data.lexicon === 'object') {
        if (typeof data.lexicon.name === 'string' && !meta.name) meta.name = data.lexicon.name;
        if (typeof data.lexicon.language === 'string' && !meta.language) meta.language = data.lexicon.language;
        if (Array.isArray(data.lexicon.entries)) items = data.lexicon.entries;
      }
    }
    if (!items) return fail('JSON 里没有找到词条数组（支持数组，或含 entries / words 字段的对象）');
    for (const item of items) {
      if (state.overflow) break;
      addEntry(item);
    }
  } else {
    const delimiter = detectDelimiter(text, format, filename);
    if (delimiter) {
      const rows = parseDelimitedRows(text, delimiter);
      let headerMap = null;
      let headerChecked = false;
      for (const rawRow of rows) {
        if (state.overflow) break;
        const cells = rawRow.map((c) => String(c ?? '').trim());
        if (cells.every((c) => !c)) continue;
        if (cells[0].startsWith('#')) continue;
        if (!headerChecked) {
          headerChecked = true;
          const map = mapHeaderRow(cells);
          if (map) { headerMap = map; continue; }
        }
        if (headerMap) {
          const obj = {};
          for (const field of ENTRY_FIELDS) {
            if (headerMap[field] !== undefined) obj[field] = cells[headerMap[field]];
          }
          addEntry(obj);
        } else {
          addEntry({ w: cells[0], r: cells[1], m: cells[2], pos: cells[3], level: cells[4] });
        }
      }
    } else {
      // 纯空白分隔的 TXT：1 列=词形；2 列=词形+释义；≥3 列按 词形/读音/释义/词性/级别
      const lines = text.split(/\r?\n/);
      let headerChecked = false;
      for (const lineRaw of lines) {
        if (state.overflow) break;
        const line = lineRaw.trim();
        if (!line || line.startsWith('#')) continue;
        let cells;
        const twoSpace = line.split(/\s{2,}/).map((c) => c.trim()).filter(Boolean);
        if (twoSpace.length >= 2) cells = twoSpace;
        else {
          const tokens = line.split(/\s+/).filter(Boolean);
          cells = tokens.length <= 2 ? tokens : tokens;
        }
        if (cells.length >= 2 && mapHeaderRow(cells)) {
          // 表头仅在第一行有意义；这里直接跳过表头行
          if (!headerChecked) { headerChecked = true; continue; }
        }
        headerChecked = true;
        if (cells.length <= 1) addEntry({ w: cells[0] });
        else if (cells.length === 2) addEntry({ w: cells[0], m: cells[1] });
        else addEntry({ w: cells[0], r: cells[1], m: cells.slice(2).join(' '), pos: '', level: '' });
      }
    }
  }

  if (state.overflow) return fail(`词条数量超过上限（最多 ${MAX_LEXICON_ENTRIES.toLocaleString('en-US')} 条），请拆分文件后再导入`);
  if (!entries.length) return fail('没有解析到有效的词条，请检查文件内容与表头（至少要有词形列）');

  const detectedLanguage = detectLexiconLanguage(entries);
  const language = normalizeLexiconLanguage(meta.language, detectedLanguage);
  return {
    ok: true,
    format,
    bytes,
    entries,
    count: entries.length,
    skipped: state.skipped,
    duplicates: state.duplicates,
    language,
    detectedLanguage,
    metaName: String(meta.name || '').trim().slice(0, MAX_LEXICON_NAME),
  };
}

export function lexiconTemplate(format = 'csv') {
  const rows = [
    ['夕日', 'ゆうひ', '夕阳', '名词', 'N2 核心'],
    ['放課後', 'ほうかご', '放学后', '名词', 'N2 常见'],
    ['cherish', '/ˈtʃerɪʃ/', '珍惜；珍爱', '动词', '四级核心'],
  ];
  if (format === 'json') {
    return `${JSON.stringify(rows.map(([word, reading, meaning, pos, level]) => ({ word, reading, meaning, pos, level })), null, 2)}\n`;
  }
  if (format === 'tsv') {
    return `${['word', 'reading', 'meaning', 'pos', 'level'].join('\t')}\n${rows.map((r) => r.join('\t')).join('\n')}\n`;
  }
  if (format === 'txt') {
    return `# 每行一条：词形 | 读音 | 释义 | 词性 | 级别（后四项可留空）\n${rows.map((r) => r.join(' | ')).join('\n')}\n`;
  }
  const esc = (v) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return `${['word', 'reading', 'meaning', 'pos', 'level'].join(',')}\n${rows.map((r) => r.map(esc).join(',')).join('\n')}\n`;
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function englishForms(word) {
  const w = word.toLowerCase();
  const forms = new Set([w]);
  const add = (s) => { if (s && s.length >= 1) forms.add(s); };
  add(`${w}s`); add(`${w}es`); add(`${w}ed`); add(`${w}ing`); add(`${w}'s`);
  if (w.endsWith('e')) { add(`${w}d`); add(`${w.slice(0, -1)}ing`); }
  if (w.endsWith('y') && w.length > 1 && !/[aeiou]y$/.test(w)) {
    const b = w.slice(0, -1);
    add(`${b}ies`); add(`${b}ied`); add(`${b}ier`); add(`${b}iest`); add(`${b}ily`);
  }
  if (w.length >= 3 && /[^aeiou][aeiou][bcdfghjklmnpqrstvwxyz]$/.test(w)) {
    const d = `${w}${w.slice(-1)}`;
    add(`${d}ing`); add(`${d}ed`);
  }
  return [...forms];
}

/**
 * 在文本里匹配词库词条，返回按出现顺序（同位置长词优先）排序的命中，最多 limit 条。
 * 英语词条支持大小写、词边界与常见屈折变化（复数 / 过去式 / 进行时等）；其他语言按子串匹配。
 */
export function matchLexiconEntries(entries, text, { limit = MAX_CUSTOM_HITS } = {}) {
  const src = String(text || '');
  if (!src.trim() || !Array.isArray(entries) || !entries.length) return [];
  const max = Math.max(1, Number(limit) || MAX_CUSTOM_HITS);
  const lowerSrc = src.replace(/’/g, "'").toLowerCase();
  const hits = [];
  const seen = new Set();
  for (const raw of entries) {
    const e = normalizeLexiconEntry(raw);
    if (!e) continue;
    const key = e.w.toLowerCase();
    if (seen.has(key)) continue;
    const w = e.w.replace(/’/g, "'");
    let idx = -1;
    if (/^[A-Za-z][A-Za-z'\- ]*$/.test(w)) {
      const forms = /\s/.test(w) ? [w.toLowerCase()] : englishForms(w.toLowerCase());
      for (const form of forms) {
        const re = new RegExp(`(?<![a-z])${escapeRegExp(form)}(?![a-z])`, 'i');
        const m = re.exec(lowerSrc);
        if (m) { idx = m.index; break; }
      }
      if (idx < 0 && /\s/.test(w)) {
        // 兜底：多词短语受单引号/空格差异影响时按子串再找一次；单词不做子串兜底，避免 plan 命中 planet
        idx = lowerSrc.indexOf(w.toLowerCase());
      }
    } else {
      idx = src.indexOf(e.w);
      if (idx < 0) idx = lowerSrc.indexOf(w.toLowerCase());
    }
    if (idx < 0) continue;
    seen.add(key);
    hits.push({
      word: e.w,
      reading: e.r,
      meaning: e.m,
      pos: e.pos,
      level: e.level,
      idx,
      len: e.w.length,
      source: 'custom',
    });
  }
  hits.sort((a, b) => (a.idx - b.idx) || (b.len - a.len));
  return hits.slice(0, max);
}

export function newLexiconId() {
  const rand = Math.random().toString(36).slice(2, 8);
  return `lex_${Date.now().toString(36)}_${rand}`;
}

export function createLexiconRecord({
  id = '', name = '', language = 'other', entries = [], bytes = 0, modes = [], createdAt = 0, updatedAt = 0,
} = {}) {
  const now = Date.now();
  const list = sanitizeLexiconEntries(entries, MAX_LEXICON_ENTRIES);
  return {
    id: String(id || '').trim().slice(0, 64) || newLexiconId(),
    name: cleanText(name).slice(0, MAX_LEXICON_NAME) || '未命名词库',
    language: normalizeLexiconLanguage(language, 'other'),
    entries: list,
    count: list.length,
    bytes: Math.max(0, Number(bytes) || 0),
    modes: normalizeLexiconModes(modes),
    createdAt: Number(createdAt) > 0 ? Number(createdAt) : now,
    updatedAt: Number(updatedAt) > 0 ? Number(updatedAt) : (Number(createdAt) > 0 ? Number(createdAt) : now),
  };
}

export function normalizeLexiconRecord(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id || '').trim().slice(0, 64);
  if (!id) return null;
  return createLexiconRecord({ ...raw, id });
}
