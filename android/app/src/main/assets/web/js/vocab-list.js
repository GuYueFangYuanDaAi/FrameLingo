// 词表（单词清单）与知识库命中的纯数据逻辑（无 DOM 依赖，可在 Node 里直接测试）。
// 词表 = 内置考级词表（未屏蔽时） + 所有自定义词库；按「自定义优先」合并同名词条。
// 知识库命中 = AI 笔记里记录过的词汇（note.analysis.vocabulary），在词表里以主题橙色标出。
import { N2_WORDS, CET4_WORDS, CET6_WORDS } from './exam-wordlists.js';
import { LEXICON_LANGS } from './word-match.js';

/** 词形归一化：NFKC（全角/半角统一）、去首尾空白、小写。 */
export function normVocabKey(value) {
  return String(value ?? '').normalize('NFKC').trim().toLowerCase();
}

/** 片假名转平假名（读音搜索时统一，方便用片假名找到平假名读音的词）。 */
export function kataToHira(value) {
  return String(value ?? '').replace(/[\u30a1-\u30f6]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0x60));
}

/** 读音搜索键：NFKC + 去空白 + 片假名转平假名。 */
export function normReadingKey(value) {
  return kataToHira(String(value ?? '').normalize('NFKC').replace(/\s+/g, '')).toLowerCase();
}

export const BUILTIN_VOCAB_SECTIONS = [
  { id: 'n2', title: '日语 N2', sub: '内置词表', lang: 'ja', badge: 'N2' },
  { id: 'cet4', title: '英语四级', sub: '内置词表', lang: 'en', badge: 'CET4' },
  { id: 'cet6', title: '英语六级', sub: '内置词表', lang: 'en', badge: 'CET6' },
];

const DEFAULT_BUILTIN_LISTS = { n2: N2_WORDS, cet4: CET4_WORDS, cet6: CET6_WORDS };

/** 某个内置词表的选择栏 / 过滤 id。 */
export function builtinListId(id) {
  return `builtin:${id}`;
}

/** 某个自定义词库的选择栏 / 过滤 id（与词表分组 id 一致）。 */
export function lexListId(lex) {
  const key = lex && lex.id ? String(lex.id) : (String(lex?.name || '').trim() || '自定义词库');
  return `lex:${key}`;
}

/** 词库自身去重后的有效词条（用于选择栏计数与「只看这个词库」模式）。 */
function uniqueLexEntries(lex) {
  const seen = new Set();
  const out = [];
  const list = Array.isArray(lex?.entries) ? lex.entries : [];
  for (const e of list) {
    if (!e) continue;
    const word = String(e.w ?? e.word ?? '').trim();
    const key = normVocabKey(word);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({
      key, word,
      reading: String(e.r ?? e.reading ?? '').trim(),
      meaning: String(e.m ?? e.meaning ?? '').trim(),
      pos: String(e.pos ?? '').trim(),
      level: String(e.level ?? '').trim(),
    });
  }
  return out;
}

function builtinUniqueCount(list) {
  const seen = new Set();
  for (const raw of Array.isArray(list) ? list : []) {
    const key = normVocabKey(Array.isArray(raw) ? raw[0] : raw);
    if (key) seen.add(key);
  }
  return seen.size;
}

/**
 * 生成词表条目（扁平数组，按展示顺序）与分段信息（用于分组标题与定位）。
 * - 内置词表被屏蔽（builtinEnabled=false）时，只输出自定义词库条目；
 * - 同一个词（归一化后）只出现一次：自定义词库优先（词形 / 读音 / 释义 / 词性 / 级别取自定义），
 *   若它同时在内置词表里，则保留在内置分组的位置上，否则按自定义词库顺序排在后面。
 * - listFilter：'all'（默认，全部词表）/ `builtin:<n2|cet4|cet6>`（只看某个内置词表）/
 *   `lex:<词库 id>`（只看某个自定义词库；该词库的全部词条都会展示，包括同时在内置词表里的词）。
 *   过滤目标不存在或内置词表已屏蔽时自动回退到 'all'。
 * @param {{ builtinEnabled?: boolean, lexicons?: Array, builtinLists?: { n2?: Array, cet4?: Array, cet6?: Array }, listFilter?: string }} opts
 */
export function buildVocabEntries({ builtinEnabled = true, lexicons = [], builtinLists = null, listFilter = 'all' } = {}) {
  const useBuiltin = builtinEnabled !== false;
  const lists = { ...DEFAULT_BUILTIN_LISTS, ...(builtinLists || {}) };
  const lexs = (Array.isArray(lexicons) ? lexicons : []).filter((l) => l && typeof l === 'object');
  const wanted = String(listFilter || 'all');

  // 1) 自定义词库索引：同名词形只保留先出现的词库（与解析时的优先顺序一致）
  const customByKey = new Map();
  for (const lex of lexs) {
    const name = String(lex.name || '').trim() || '自定义词库';
    const entries = Array.isArray(lex.entries) ? lex.entries : [];
    for (const e of entries) {
      if (!e) continue;
      const word = String(e.w ?? e.word ?? '').trim();
      const key = normVocabKey(word);
      if (!key || customByKey.has(key)) continue;
      customByKey.set(key, {
        lex, lexName: name, word,
        reading: String(e.r ?? e.reading ?? '').trim(),
        meaning: String(e.m ?? e.meaning ?? '').trim(),
        pos: String(e.pos ?? '').trim(),
        level: String(e.level ?? '').trim(),
      });
    }
  }

  // 2) 选择栏选项（全部 / 各内置词表 / 各自定义词库，带条数；空词库不占选项）
  const listOptions = [];
  const allKeys = new Set();
  const addAllKeys = (key) => { if (key) allKeys.add(key); };
  if (useBuiltin) {
    for (const sec of BUILTIN_VOCAB_SECTIONS) {
      const rawList = Array.isArray(lists[sec.id]) ? lists[sec.id] : [];
      for (const raw of rawList) addAllKeys(normVocabKey(Array.isArray(raw) ? raw[0] : raw));
    }
  }
  for (const lex of lexs) for (const e of uniqueLexEntries(lex)) addAllKeys(e.key);
  listOptions.push({ id: 'all', kind: 'all', label: '全部', count: allKeys.size });
  if (useBuiltin) {
    for (const sec of BUILTIN_VOCAB_SECTIONS) {
      const count = builtinUniqueCount(lists[sec.id]);
      if (count > 0) listOptions.push({ id: builtinListId(sec.id), kind: 'builtin', label: sec.title, count, lang: sec.lang });
    }
  }
  for (const lex of lexs) {
    const count = uniqueLexEntries(lex).length;
    if (count > 0 && !listOptions.some((l) => l.id === lexListId(lex))) {
      listOptions.push({
        id: lexListId(lex), kind: 'custom', label: String(lex.name || '').trim() || '自定义词库', count,
        lang: String(lex.language || 'other'), lexiconId: lex.id || '',
      });
    }
  }

  // 3) 解析过滤目标
  let mode = 'all';
  let targetBuiltinId = '';
  let targetLex = null;
  if (wanted.startsWith('builtin:')) {
    const id = wanted.slice('builtin:'.length);
    if (useBuiltin && BUILTIN_VOCAB_SECTIONS.some((s) => s.id === id)) { mode = 'builtin'; targetBuiltinId = id; }
  } else if (wanted.startsWith('lex:')) {
    const found = lexs.find((lex) => lexListId(lex) === wanted);
    if (found) { mode = 'custom'; targetLex = found; }
  }

  const entries = [];
  const sections = [];
  const seen = new Set();
  const push = (entry) => {
    entries.push({
      idx: entries.length,
      key: entry.key,
      word: entry.word,
      reading: entry.reading || '',
      readingKey: normReadingKey(entry.reading || ''),
      meaning: entry.meaning || '',
      pos: entry.pos || '',
      level: entry.level || '',
      source: entry.source,
      sectionId: entry.sectionId,
      lang: entry.lang || '',
      lexiconName: entry.lexiconName || '',
      builtinBadge: entry.builtinBadge || '',
    });
  };

  if (mode === 'custom' && targetLex) {
    // 只看某个自定义词库：展示它自己的全部词条（同时在内置词表里的词也回到这个列表里）
    const name = String(targetLex.name || '').trim() || '自定义词库';
    const lang = String(targetLex.language || 'other');
    const sid = lexListId(targetLex);
    for (const e of uniqueLexEntries(targetLex)) {
      seen.add(e.key);
      push({
        key: e.key, word: e.word, reading: e.reading, meaning: e.meaning, pos: e.pos, level: e.level,
        source: 'custom', sectionId: sid, lang, lexiconName: name,
      });
    }
    if (entries.length > 0) {
      const langLabel = LEXICON_LANGS[lang] || '其他';
      sections.push({ id: sid, kind: 'custom', title: name, sub: `自定义词库 · ${langLabel}`, lang, lexiconId: targetLex.id || '', start: 0, count: entries.length });
    }
  } else {
    // 4) 内置分组（未屏蔽时）：同名自定义词条覆盖显示字段，但保留在内置分组的位置
    if (useBuiltin) {
      for (const sec of BUILTIN_VOCAB_SECTIONS) {
        if (mode === 'builtin' && sec.id !== targetBuiltinId) continue;
        const rawList = Array.isArray(lists[sec.id]) ? lists[sec.id] : [];
        const start = entries.length;
        for (const raw of rawList) {
          const isPair = Array.isArray(raw);
          const word = String(isPair ? raw[0] : raw ?? '').trim();
          const key = normVocabKey(word);
          if (!key || seen.has(key)) continue;
          seen.add(key);
          const builtinReading = isPair && sec.id === 'n2' ? String(raw[1] ?? '').trim() : '';
          const c = customByKey.get(key);
          if (c) {
            push({
              key, word: c.word || word, reading: c.reading || builtinReading, meaning: c.meaning, pos: c.pos, level: c.level,
              source: 'custom', sectionId: sec.id, lang: c.lex.language || sec.lang, lexiconName: c.lexName, builtinBadge: sec.badge,
            });
          } else {
            push({
              key, word, reading: builtinReading, meaning: '', pos: '', level: '',
              source: 'builtin', sectionId: sec.id, lang: sec.lang, builtinBadge: sec.badge,
            });
          }
        }
        const count = entries.length - start;
        if (count > 0) sections.push({ id: sec.id, kind: 'builtin', title: sec.title, sub: sec.sub, lang: sec.lang, start, count });
      }
    }

    // 5) 自定义词库分组（全部词表时）：只输出尚未出现过的词（内置分组里已有的不重复）
    if (mode !== 'builtin') {
      for (const lex of lexs) {
        const name = String(lex.name || '').trim() || '自定义词库';
        const lang = String(lex.language || 'other');
        const start = entries.length;
        const seenInLex = new Set();
        const list = Array.isArray(lex.entries) ? lex.entries : [];
        for (const e of list) {
          if (!e) continue;
          const word = String(e.w ?? e.word ?? '').trim();
          const key = normVocabKey(word);
          if (!key || seen.has(key) || seenInLex.has(key)) continue;
          seenInLex.add(key);
          seen.add(key);
          push({
            key, word, reading: String(e.r ?? e.reading ?? '').trim(), meaning: String(e.m ?? e.meaning ?? '').trim(),
            pos: String(e.pos ?? '').trim(), level: String(e.level ?? '').trim(),
            source: 'custom', sectionId: lexListId(lex), lang, lexiconName: name,
          });
        }
        const count = entries.length - start;
        if (count > 0) {
          const langLabel = LEXICON_LANGS[lang] || '其他';
          sections.push({
            id: lexListId(lex), kind: 'custom', title: name, sub: `自定义词库 · ${langLabel}`, lang, lexiconId: lex.id || '', start, count,
          });
        }
      }
    }
  }

  // 条目到分段起止（便于视图快速判断所在分组标题）
  const sectionOf = new Map();
  for (const sec of sections) for (let i = sec.start; i < sec.start + sec.count; i += 1) sectionOf.set(i, sec.id);
  for (const e of entries) e.sectionId = sectionOf.get(e.idx) || e.sectionId;

  const activeList = mode === 'builtin' ? builtinListId(targetBuiltinId) : (mode === 'custom' && targetLex ? lexListId(targetLex) : 'all');
  return { entries, sections, total: entries.length, builtinEnabled: useBuiltin, customCount: customByKey.size, lists: listOptions, activeList };
}

/**
 * 在词表里搜索定位：精确词形 → 词形前缀 → 词形子串 → 读音（精确 / 前缀 / 子串）。
 * @returns {{ index: number, type: 'exact' | 'prefix' | 'substring' | 'reading' | '' }}
 */
export function findVocabIndex(entries = [], query = '') {
  const list = Array.isArray(entries) ? entries : [];
  const q = normVocabKey(query);
  if (!q) return { index: -1, type: '' };
  for (let i = 0; i < list.length; i += 1) if (list[i].key === q) return { index: i, type: 'exact' };
  for (let i = 0; i < list.length; i += 1) if (list[i].key.startsWith(q)) return { index: i, type: 'prefix' };
  for (let i = 0; i < list.length; i += 1) if (list[i].key.includes(q)) return { index: i, type: 'substring' };
  const rq = normReadingKey(query);
  if (rq) {
    for (let i = 0; i < list.length; i += 1) if (list[i].readingKey && list[i].readingKey === rq) return { index: i, type: 'reading' };
    for (let i = 0; i < list.length; i += 1) if (list[i].readingKey && list[i].readingKey.startsWith(rq)) return { index: i, type: 'reading' };
    for (let i = 0; i < list.length; i += 1) if (list[i].readingKey && list[i].readingKey.includes(rq)) return { index: i, type: 'reading' };
  }
  return { index: -1, type: '' };
}

let builtinWordSet = null;

/** 某个词是否在内置考级词表里（用于「内置词表已屏蔽」时的搜索报错提示）。 */
export function builtinHasWord(query) {
  const q = normVocabKey(query);
  if (!q) return false;
  if (!builtinWordSet) {
    builtinWordSet = new Set();
    for (const list of Object.values(DEFAULT_BUILTIN_LISTS)) {
      for (const raw of list) {
        const key = normVocabKey(Array.isArray(raw) ? raw[0] : raw);
        if (key) builtinWordSet.add(key);
      }
    }
  }
  return builtinWordSet.has(q);
}

/** 一条笔记「记录过的词汇」：来自 AI 解析结果的 vocabulary[].word（去重）。 */
export function collectNoteVocabKeys(note) {
  const keys = [];
  const seen = new Set();
  const vocab = Array.isArray(note?.analysis?.vocabulary) ? note.analysis.vocabulary : [];
  for (const item of vocab) {
    const raw = typeof item === 'string' ? item : item?.word;
    const key = normVocabKey(raw);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    keys.push(key);
  }
  return keys;
}

/**
 * 知识库命中索引：词形归一化 key → 相关笔记数组（按笔记更新时间倒序）。
 * 同一篇笔记里重复出现的词汇只算一次；只有 AI 解析并生成（或导入）的、带 vocabulary 的笔记才会计入。
 * @returns {Map<string, Array>}
 */
export function buildNoteHitIndex(notes = []) {
  const map = new Map();
  const list = (Array.isArray(notes) ? notes : [])
    .filter((n) => n && typeof n === 'object')
    .slice()
    .sort((a, b) => (Number(b.updatedAt || b.createdAt) || 0) - (Number(a.updatedAt || a.createdAt) || 0));
  for (const note of list) {
    for (const key of collectNoteVocabKeys(note)) {
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(note);
    }
  }
  return map;
}

/** 某条词表条目在知识库里命中了几篇笔记。 */
export function noteHitCount(hitIndex, entry) {
  if (!hitIndex || !entry) return 0;
  const list = hitIndex.get ? hitIndex.get(entry.key) : null;
  return Array.isArray(list) ? list.length : 0;
}

/**
 * 词库 + 内置开关的签名：用于同帧解析缓存判定（切换「内置词表」开关或改动词库绑定时应失效）。
 */
export function lexiconSignature(lexicons = [], builtinEnabled = true) {
  const parts = [builtinEnabled !== false ? 'b1' : 'b0'];
  const list = (Array.isArray(lexicons) ? lexicons : [])
    .filter((l) => l && l.id)
    .slice()
    .sort((a, b) => String(a.id).localeCompare(String(b.id)));
  for (const l of list) {
    const modes = (Array.isArray(l.modes) ? l.modes : []).slice().sort().join('.');
    const count = Number(l.count) || (Array.isArray(l.entries) ? l.entries.length : 0);
    parts.push(`${l.id}:${Number(l.updatedAt) || 0}:${modes}:${count}`);
  }
  return parts.join('|');
}
