// 学习模式（通用 / 日语 N2 / 英语四六级）：提示词、内置高频词表命中、语言不匹配回退、输出上限
// 浏览器版（server.mjs）与 APK 原生版（public/js/ai.js）共用这一份，避免两端提示词跑偏。
import { N2_WORDS, CET4_WORDS, CET6_WORDS } from './exam-wordlists.js';
import { matchLexiconEntries, sanitizeCustomHits, MAX_CUSTOM_HITS } from './word-match.js';

export const GENERAL_MAX_TOKENS = 2600;
export const EXAM_MAX_TOKENS = 3600;

export const STUDY_MODES = {
  general: { id: 'general', label: '通用' },
  n2: { id: 'n2', label: '日语 N2' },
  cet: { id: 'cet', label: '英语四六级' },
};
export const STUDY_MODE_LIST = [STUDY_MODES.general, STUDY_MODES.n2, STUDY_MODES.cet];

export function normalizeStudyMode(value) {
  return value === 'n2' || value === 'cet' ? value : 'general';
}

export function studyModeLabel(value) {
  return STUDY_MODES[normalizeStudyMode(value)].label;
}

// ============================================================
// 内置高频词表：命中候选（只作提示词里的候选与级别参考）
// ============================================================
const N2_ENTRIES = N2_WORDS.map(([w, r]) => ({ w, r, kana: /^[\u3040-\u30ffー]+$/.test(w), len: w.length }));

const CET_LEVEL = new Map();
for (const w of CET4_WORDS) CET_LEVEL.set(w, 'cet4');
for (const w of CET6_WORDS) if (!CET_LEVEL.has(w)) CET_LEVEL.set(w, 'cet6');
const CET_LABEL = { cet4: '四级核心', cet6: '六级核心' };

// 常见不规则变形 → 原形候选
const CET_IRREGULAR = {
  was: 'be', were: 'be', been: 'be', is: 'be', are: 'be', am: 'be', had: 'have', has: 'have',
  did: 'do', does: 'do', done: 'do', made: 'make', took: 'take', taken: 'take', saw: 'see', seen: 'see',
  came: 'come', got: 'get', gotten: 'get', gave: 'give', given: 'give', knew: 'know', known: 'know',
  thought: 'think', found: 'find', told: 'tell', became: 'become', left: 'leave', felt: 'feel',
  brought: 'bring', began: 'begin', begun: 'begin', kept: 'keep', held: 'hold', wrote: 'write',
  written: 'write', stood: 'stand', heard: 'hear', meant: 'mean', met: 'meet', ran: 'run', paid: 'pay',
  sat: 'sit', spoke: 'speak', spoken: 'speak', led: 'lead', grew: 'grow', grown: 'grow', lost: 'lose',
  fell: 'fall', fallen: 'fall', sent: 'send', built: 'build', understood: 'understand', drew: 'draw',
  drawn: 'draw', broke: 'break', broken: 'break', spent: 'spend', rose: 'rise', risen: 'rise',
  drove: 'drive', driven: 'drive', bought: 'buy', wore: 'wear', worn: 'wear', chose: 'choose',
  chosen: 'choose', sought: 'seek', threw: 'throw', thrown: 'throw', caught: 'catch', dealt: 'deal',
  won: 'win', forgot: 'forget', forgotten: 'forget', sold: 'sell', fought: 'fight', taught: 'teach',
  ate: 'eat', eaten: 'eat', sang: 'sing', sung: 'sing', swam: 'swim', swum: 'swim', flew: 'fly',
  flown: 'fly', lay: 'lie', lain: 'lie', bore: 'bear', borne: 'bear', beat: 'beat', beaten: 'beat',
  bent: 'bend', bound: 'bind', bit: 'bite', bitten: 'bite', blew: 'blow', blown: 'blow', burnt: 'burn',
  dug: 'dig', fed: 'feed', fled: 'flee', froze: 'freeze', frozen: 'freeze', hid: 'hide', hidden: 'hide',
  knelt: 'kneel', leant: 'lean', lent: 'lend', lit: 'light', rode: 'ride', ridden: 'ride', rang: 'ring',
  rung: 'ring', shook: 'shake', shaken: 'shake', shone: 'shine', shot: 'shoot', shown: 'show',
  sank: 'sink', sunk: 'sink', slid: 'slide', smelt: 'smell', stole: 'steal', stolen: 'steal',
  stuck: 'stick', struck: 'strike', swept: 'sweep', swung: 'swing', tore: 'tear', torn: 'tear',
  woke: 'wake', woken: 'wake', wove: 'weave', wept: 'weep', withdrew: 'withdraw', withheld: 'withhold',
  withstood: 'withstand', children: 'child', men: 'man', women: 'woman', feet: 'foot', teeth: 'tooth',
  mice: 'mouse', geese: 'goose', criteria: 'criterion', phenomena: 'phenomenon', analyses: 'analysis',
  crises: 'crisis', theses: 'thesis', hypotheses: 'hypothesis', bacteria: 'bacterium', curricula: 'curriculum',
};

function cetCandidates(token) {
  const out = [token];
  const add = (s) => { if (s && s.length >= 3 && !out.includes(s)) out.push(s); };
  if (CET_IRREGULAR[token]) add(CET_IRREGULAR[token]);
  const t = token;
  if (t.endsWith("'s")) add(t.slice(0, -2));
  if (t.endsWith('ies') && t.length > 4) add(`${t.slice(0, -3)}y`);
  if (t.endsWith('ied') && t.length > 4) add(`${t.slice(0, -3)}y`);
  if (t.endsWith('es') && t.length > 3) { add(t.slice(0, -2)); add(t.slice(0, -1)); }
  if (t.endsWith('s') && !t.endsWith('ss') && t.length > 3) add(t.slice(0, -1));
  if (t.endsWith('ing') && t.length > 5) {
    const s = t.slice(0, -3);
    add(s); add(`${s}e`);
    if (/([b-df-hj-np-tv-z])\1$/.test(s)) add(s.slice(0, -1));
  }
  if (t.endsWith('ed') && t.length > 4) {
    const s = t.slice(0, -2);
    add(s); add(`${s}e`); add(t.slice(0, -1));
    if (/([b-df-hj-np-tv-z])\1$/.test(s)) add(s.slice(0, -1));
  }
  if (t.endsWith('er') && t.length > 4) {
    const s = t.slice(0, -2);
    add(s); add(`${s}e`);
    if (/([b-df-hj-np-tv-z])\1$/.test(s)) add(s.slice(0, -1));
  }
  if (t.endsWith('est') && t.length > 5) {
    const s = t.slice(0, -3);
    add(s); add(`${s}e`);
    if (/([b-df-hj-np-tv-z])\1$/.test(s)) add(s.slice(0, -1));
  }
  if (t.endsWith('ily') && t.length > 5) add(`${t.slice(0, -3)}y`);
  if (t.endsWith('ly') && t.length > 4) add(t.slice(0, -2));
  return out;
}

/** 在当前字幕 / 文本里找内置词表命中项（返回按长度或出现顺序排序，最多 limit 个）。 */
export function collectWordHits(mode, text, limit = 8) {
  const m = normalizeStudyMode(mode);
  const src = String(text || '');
  if (!src.trim() || m === 'general') return [];
  const hits = [];
  const seen = new Set();
  if (m === 'n2') {
    for (const e of N2_ENTRIES) {
      if (seen.has(e.w)) continue;
      // 含汉字的词条按词形子串匹配；纯假名词条（多为拟态词/动词/片假名）要求 ≥3 字，降低误命中
      if (e.kana && e.len < 3) continue;
      const idx = src.indexOf(e.w);
      if (idx >= 0) {
        seen.add(e.w);
        hits.push({ word: e.w, reading: e.r, level: 'n2', idx, len: e.len });
      }
    }
    hits.sort((a, b) => (b.len - a.len) || (a.idx - b.idx));
  } else {
    const re = /[A-Za-z][A-Za-z'’-]*/g;
    let mt;
    while ((mt = re.exec(src)) && hits.length < limit * 4) {
      const tok = mt[0].replace(/’/g, "'").toLowerCase();
      if (tok.length < 2) continue;
      for (const cand of cetCandidates(tok)) {
        const lv = CET_LEVEL.get(cand);
        if (!lv) continue;
        if (seen.has(cand)) break;
        seen.add(cand);
        hits.push({ word: cand, level: lv, idx: mt.index });
        break;
      }
    }
    hits.sort((a, b) => a.idx - b.idx);
  }
  return hits.slice(0, limit);
}

// ============================================================
// 自定义词库命中：绑定到该学习模式的词库按库顺序匹配，自定义优先、内置兜底，合计最多 8 个候选
// ============================================================
export function collectCustomHits(lexicons, mode, text, limit = MAX_CUSTOM_HITS) {
  const m = normalizeStudyMode(mode);
  const src = String(text || '');
  if (!src.trim() || !Array.isArray(lexicons) || !lexicons.length) return [];
  const max = Math.max(1, Number(limit) || MAX_CUSTOM_HITS);
  const raw = [];
  const seen = new Set();
  let order = 0;
  for (const lex of lexicons) {
    if (!lex || !Array.isArray(lex.entries)) continue;
    const modes = Array.isArray(lex.modes) ? lex.modes : [];
    if (!modes.includes(m)) continue;
    const name = String(lex.name || '').trim() || '自定义词库';
    for (const h of matchLexiconEntries(lex.entries, src, { limit: max })) {
      const key = String(h.word || '').toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      raw.push({
        word: h.word,
        reading: h.reading || '',
        meaning: h.meaning || '',
        pos: h.pos || '',
        level: h.level || '',
        lexiconName: name,
        idx: h.idx,
        len: h.len,
        order: order++,
        source: 'custom',
      });
    }
  }
  raw.sort((a, b) => (a.idx - b.idx) || (b.len - a.len) || (a.order - b.order));
  return raw.slice(0, max);
}

/** 自定义命中在前、内置命中补满；按小写词形去重，合计最多 limit 个候选。 */
export function mergeCustomHits(customHits = [], builtinHits = [], limit = MAX_CUSTOM_HITS) {
  const max = Math.max(1, Number(limit) || MAX_CUSTOM_HITS);
  const out = [];
  const seen = new Set();
  const push = (h) => {
    if (!h || !h.word || out.length >= max) return;
    const key = String(h.word).toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(h);
  };
  for (const h of Array.isArray(customHits) ? customHits : []) push(h);
  for (const h of Array.isArray(builtinHits) ? builtinHits : []) push(h);
  return out;
}

function formatCustomHit(h) {
  const tags = [h.lexiconName, h.level, h.pos].filter(Boolean).join(' · ');
  const read = h.reading ? `（${h.reading}）` : '';
  const meaning = h.meaning ? `：${h.meaning}` : '';
  return `${h.word}${read}${tags ? `〔${tags}〕` : ''}${meaning}`;
}

function formatHits(mode, hits) {
  return hits.map((h) => {
    if (h.source === 'custom') return formatCustomHit(h);
    if (mode === 'n2') return `${h.word}（${h.reading}）`;
    return `${h.word}〔${CET_LABEL[h.level] || h.level}〕`;
  }).join('、');
}

function customHitsBlock(customHits) {
  return `\n【自定义词库命中（优先讲解）——来自用户词库，本轮回答必须优先逐个讲解这些词/表达；与内置词表重叠时以自定义词库的读音、词性、级别与释义为准】\n"""\n${formatHits('general', customHits)}\n"""`;
}

// ============================================================
// 语言不匹配 → 按通用模式输出（不强制用户改模式）
// 有字幕文本时先判断脚本；没有字幕时交给模型看画面，提示词里带同样的回退规则。
// ============================================================
export function effectiveModeForKey(mode, subtitle) {
  const m = normalizeStudyMode(mode);
  if (m === 'general') return 'general';
  const t = String(subtitle || '');
  if (!t.trim()) return m;
  const kana = /[\u3040-\u30ff]/.test(t);
  const hangul = /[\uac00-\ud7af]/.test(t);
  const han = /[\u4e00-\u9fff]/.test(t);
  const latinWords = (t.match(/[A-Za-z][A-Za-z'’-]{1,}/g) || []).length;
  if (hangul) return 'general';
  if (m === 'n2') {
    if (!kana && latinWords >= 2 && !han) return 'general'; // 纯英文等拉丁文字
    return 'n2';
  }
  // 英语四六级
  if (kana) return 'general'; // 出现假名 → 日语
  if (han && latinWords === 0) return 'general'; // 中文
  if (!han && latinWords === 0) return 'general';
  return 'cet';
}

// ============================================================
// 提示词
// ============================================================
const N2_SYSTEM = [
  '【考级模式：日语 N2】用户开启了「日语 N2」考级模式：要重点讲解本句里的 N2 考级词汇，并给出可用于备考的详细讲解。',
  '- 只从画面中真实可读的台词/文字与所附当前字幕里挑词，不要编造没有出现的词；词汇级别（N2 核心 / N1 超纲 / N3 基础复习 / N2 常见）只是你的判断，拿不准就写「N2 常见」，不要硬标。',
  '- 如果画面台词不是日语（例如英语、中文等），不要套用考级格式：直接按通用模式（普通精读卡片）输出，不写任何考级字段，study 里的 mode、summary、note 都留空字符串。',
].join('\n');

const CET_SYSTEM = [
  '【考级模式：英语四六级】用户开启了「英语四六级」考级模式：要重点讲解本句里的四六级考级词汇，并给出可用于备考的详细讲解。',
  '- 只从画面中真实可读的台词/文字与所附当前字幕里挑词，不要编造没有出现的词；词汇级别（四级核心 / 六级核心 / 进阶）只是你的判断，拿不准就写「进阶」，不要硬标。',
  '- 如果画面台词不是英语（例如日语、中文等），不要套用考级格式：直接按通用模式（普通精读卡片）输出，不写任何考级字段，study 里的 mode、summary、note 都留空字符串。',
].join('\n');

function examTitle(mode) {
  return mode === 'n2' ? '日语 N2' : '英语四六级';
}

function buildSystemPrompt(langName, extraPrompt, effectiveMode, hasImage = true) {
  const examBlock = effectiveMode === 'n2' ? N2_SYSTEM : effectiveMode === 'cet' ? CET_SYSTEM : '';
  const intro = hasImage
    ? [
      '用户会发来一帧视频画面截图。画面里可能有硬字幕、屏幕文字、招牌、信件、聊天记录，也可能没有清晰文字；播放器还可能附上「当前字幕文本」作为参考。',
      '你的任务：认真读图，做出一张准确、精炼、有语感的精读卡片。不要编造画面中看不清的台词；如果画面文字模糊，要明确标注。',
    ]
    : [
      '【输入方式：纯文字，未上传截图】本轮请求没有附带任何图片，只有台词文本（可能附带前后句作为上下文）。',
      '你的任务：只依据台词文本做出一张准确、精炼、有语感的精读卡片。不要描述画面、人物表情、动作、镜头或画面里的额外文字，也不要假装看过画面；不要编造文本里没有的台词。scene 与 culture 只在有文本依据时写，没有依据就留空字符串。',
    ];
  return [
    '你是「帧语 FrameLingo」——一位精通日语、英语与中文的影视精读老师，擅长带学习者看懂日剧、美剧里真实鲜活的台词。',
    ...intro,
    `讲解语言：${langName}。译文、释义与所有讲解都使用${langName}；台词原文保持原语言与原始写法（包括标点、省略、缩略、口语形式）。`,
    examBlock,
    hasImage ? '' : '纯文字模式下：所有词都必须来自所给台词文本，不要提及画面或截图。',
    extraPrompt ? `用户的额外要求：${extraPrompt}` : '',
    '只输出一个合法 JSON 对象，不要 Markdown 代码块，不要任何额外说明文字。',
  ].filter(Boolean).join('\n');
}

function subtitleBlock(subtitle, hasImage = true) {
  if (!hasImage) {
    return subtitle
      ? `\n【当前台词文本（纯文字模式，本轮要讲解的台词）】\n"""\n${subtitle}\n"""`
      : '\n（纯文字模式但没有提供台词文本：请在 no_dialogue_reason 说明「没有可解析的台词文本」，dialogue 留空。）';
  }
  return subtitle
    ? `\n【播放器提供的当前字幕文本（仅作参考）】\n"""\n${subtitle}\n"""`
    : '\n（本帧没有附带外部字幕文本，请只依据画面中可读的内容解析；若确实没有台词，在 no_dialogue_reason 说明。）';
}

function contextBlock(context) {
  const c = String(context || '').trim();
  return c ? `\n【上下文参考（前后台词，仅供理解语境，不必逐句讲解，也不要当作本帧台词）】\n"""\n${c}\n"""` : '';
}

// 通用模式的提示词与旧版逐字一致（无自定义词库命中时）
function buildGeneralUserPrompt(langName, subtitle, customHits = []) {
  const hasCustom = customHits.length > 0;
  const schema = {
    language: '识别出的台词语言（用讲解语言书写，如 日语 / Japanese）',
    language_code: 'ISO 639-1 代码：ja / en / ko / zh / fr / de / es 等',
    scene: '一句话概括这帧画面的情境、人物关系或气氛（没有可留空字符串）',
    dialogue: [{
      speaker: '说话人（可辨则写角色/身份，如 少女、店员；不确定写「说话人」）',
      original: '画面中清晰可读的台词/句子原文（保持原写法）',
      reading: '日语假名注音或英语音标（可留空字符串）',
      translation: `自然、贴合剧情语境的${langName}译文`,
      note: '语气、省略、口语特点（简短，可留空字符串）',
    }],
    no_dialogue_reason: '若画面没有可读台词且没有提供当前字幕，简要说明画面内容或为何无法解析；否则空字符串',
    vocabulary: [{
      word: '值得学的生词 / 固定搭配 / 口语表达',
      reading: '读音（假名、音标或留空）',
      pos: '词性 / 类别（如 动词、副词、句型）',
      meaning: `在本句中的含义（${langName}）`,
      note: '语感、搭配、容易误解之处或记忆点',
    }],
    grammar: [{
      point: '关键语法 / 句型 / 语音或口语现象',
      explanation: '结合本句讲清楚，避免干巴巴的教科书定义',
    }],
    culture: '文化背景、剧情语境、礼貌程度或表达习惯（没有可留空字符串）',
    takeaway: '一句最值得记住的要点',
  };
  return [
    `请解析这帧画面，并用${langName}讲解。`,
    '步骤与要求：',
    '1. 先读画面：找出所有清晰可读的台词、字幕或屏幕文字，摘录 1–3 句最值得学的。看不清就标注「（画面较模糊）」，不要凭空补写。',
    '2. 如果画面里没有清晰台词，但下方提供了「当前字幕文本」，就直接以当前字幕文本作为要讲解的台词，正常解析，不要回答“画面没有台词”。两者都有时，以画面里的文字为主，可用字幕文本辅助校正。',
    '3. 翻译要自然、有剧中人的语气，不写生硬直译。',
    '4. 挑 3–6 个真正值得学的生词、固定搭配或口语表达；日语给出假名读音，解释在此句中的含义与语感。',
    '5. 挑 1–4 个关键语法、句型或口语/语音现象，结合本句讲明白。',
    '6. 如有文化背景或剧情潜台词，写进 culture；否则留空字符串。takeaway 写一句最值得记住的要点。',
    hasCustom ? '7. 下方「自定义词库命中」来自用户自己的词库：如果其中词/表达确实出现在画面台词或当前字幕文本里，必须优先逐个讲解，并参考词库给出的读音、词性与释义；没有出现就忽略。' : '',
    subtitleBlock(subtitle),
    hasCustom ? customHitsBlock(customHits) : '',
    `\n严格按以下 JSON 结构输出（字段名必须一致，不要加注释）：\n${JSON.stringify(schema, null, 2)}`,
  ].filter(Boolean).join('\n');
}

// 纯文字模式下的通用模式提示词：只依据台词文本，不描述画面
function buildGeneralTextUserPrompt(langName, subtitle, context, customHits = []) {
  const hasCustom = customHits.length > 0;
  const schema = {
    language: '识别出的台词语言（用讲解语言书写，如 日语 / Japanese）',
    language_code: 'ISO 639-1 代码：ja / en / ko / zh / fr / de / es 等',
    scene: '基于台词文本的一句话情境概括（没有依据可留空字符串）',
    dialogue: [{
      speaker: '说话人（文本没有标明时写「说话人」）',
      original: '给定的台词/句子原文（保持原写法）',
      reading: '日语假名注音或英语音标（可留空字符串）',
      translation: `自然、贴合语境的${langName}译文`,
      note: '语气、省略、口语特点（简短，可留空字符串）',
    }],
    no_dialogue_reason: '纯文字模式下若没有提供台词文本，简要说明；否则空字符串',
    vocabulary: [{
      word: '值得学的生词 / 固定搭配 / 口语表达',
      reading: '读音（假名、音标或留空）',
      pos: '词性 / 类别（如 动词、副词、句型）',
      meaning: `在本句中的含义（${langName}）`,
      note: '语感、搭配、容易误解之处或记忆点',
    }],
    grammar: [{
      point: '关键语法 / 句型 / 语音或口语现象',
      explanation: '结合本句讲清楚，避免干巴巴的教科书定义',
    }],
    culture: '只依据台词文本能看出的文化背景、礼貌程度或表达习惯（没有就留空字符串）',
    takeaway: '一句最值得记住的要点',
  };
  return [
    `请解析下面的台词文本，并用${langName}讲解。`,
    '本轮是纯文字模式（没有截图，只有文本）。步骤与要求：',
    '1. 以「当前台词文本」作为要讲解的台词，摘录 1–3 句最值得学的；不要编造文本里没有的台词，也不要描述画面、人物表情或画面里的文字。',
    '2. 如果附有前后句「上下文参考」，只用来理解语境，不要当作本帧台词逐句讲解。',
    '3. 翻译要自然、有剧中人的语气，不写生硬直译。',
    '4. 挑 3–6 个真正值得学的生词、固定搭配或口语表达；日语给出假名读音，解释在此句中的含义与语感。',
    '5. 挑 1–4 个关键语法、句型或口语/语音现象，结合本句讲明白。',
    '6. scene 与 culture 只在有文本依据时写，否则留空字符串；takeaway 写一句最值得记住的要点。',
    hasCustom ? '7. 下方「自定义词库命中」来自用户自己的词库：如果其中词/表达确实出现在「当前台词文本」里，必须优先逐个讲解，并参考词库给出的读音、词性与释义；没有出现就忽略。' : '',
    subtitleBlock(subtitle, false),
    contextBlock(context),
    hasCustom ? customHitsBlock(customHits) : '',
    `\n严格按以下 JSON 结构输出（字段名必须一致，不要加注释）：\n${JSON.stringify(schema, null, 2)}`,
  ].filter(Boolean).join('\n');
}

function buildExamUserPrompt(langName, subtitle, mode, hits, { textOnly = false, context = '', customHits = [], builtinEnabled = true } = {}) {
  const hasCustom = customHits.length > 0;
  const useBuiltin = builtinEnabled !== false;
  const priorityHint = hasCustom
    ? (useBuiltin
      ? '先优先下面「自定义词库命中」里确实出现在台词中的词/表达（必须逐个讲解），再参考「内置高频词表命中」'
      : '先优先下面「自定义词库命中」里确实出现在台词中的词/表达（必须逐个讲解）；用户已屏蔽内置词表，其余考纲词汇请按考纲自行挑选')
    : (useBuiltin
      ? '先优先下面「内置高频词表命中」里确实出现在台词中的词'
      : '用户已屏蔽内置词表，没有词表候选，请按考纲自行挑选真正值得考的词汇');
  const isN2 = mode === 'n2';
  const title = examTitle(mode);
  const targetLang = isN2 ? '日语' : '英语';
  const levelHint = isN2
    ? '词汇级别：N2 核心 / N1 超纲 / N3 基础复习 / N2 常见 之一'
    : '词汇级别：四级核心 / 六级核心 / 进阶 之一';
  const readHint = isN2 ? '假名读音（平假名）' : '音标（IPA，带斜杠，如 /ˈækɔːd/）';
  const schema = {
    language: '识别出的台词语言（用讲解语言书写，如 日语 / Japanese）',
    language_code: 'ISO 639-1 代码：ja / en / ko / zh / fr / de / es 等',
    scene: textOnly
      ? '基于台词文本的一句话情境概括（没有依据可留空字符串）'
      : `一句话概括这帧画面的情境、人物关系或气氛（没有可留空字符串）`,
    dialogue: [{
      speaker: textOnly
        ? '说话人（文本没有标明时写「说话人」）'
        : '说话人（可辨则写角色/身份，如 少女、店员；不确定写「说话人」）',
      original: textOnly ? '给定的台词/句子原文（保持原写法）' : '画面中清晰可读的台词/句子原文（保持原写法）',
      reading: '日语假名注音或英语音标（可留空字符串）',
      translation: `自然、贴合剧情语境的${langName}译文`,
      note: '语气、省略、口语特点（简短，可留空字符串）',
    }],
    no_dialogue_reason: textOnly
      ? '纯文字模式下若没有提供台词文本，简要说明；否则空字符串'
      : '若画面没有可读台词且没有提供当前字幕，简要说明画面内容或为何无法解析；否则空字符串',
    vocabulary: [{
      word: isN2 ? '本句中的考级词条（保持原文写法）' : '本句中的考级单词（词典原形，小写）',
      reading: readHint,
      pos: '词性 / 类别（如 动词・自他、形容词、名词；v. / n. / adj. / phr. 等）',
      level: levelHint,
      meaning: `在本句中的含义（${langName}，简洁）`,
      detail: `考级详解（80–140 字）：${isN2 ? '活用/变形、本句语境义与语感、常考搭配、近义或易混辨析、易错点' : '构词/词根词缀、本句语境义、常考搭配、近义或形近辨析、写作或翻译可用点'}，结合本句讲，不要只抄词典释义`,
      collocations: ['常用搭配 2–3 条（原语言短语）'],
      confusables: ['近义 / 易混 / 反义辨析 1–2 条（写清区别）'],
      exam_tip: '考点或易错点（一句话）',
      example: isN2 ? '一个 N2 风格例句（日语）' : '一个四六级风格例句（英语）',
      example_translation: `例句的${langName}译文`,
      note: '可选补充，可留空字符串',
    }],
    grammar: [{
      point: '关键语法 / 句型（考级模式优先考级语法点、长难句结构或固定句型）',
      explanation: '结合本句讲清楚：接续 / 结构、意思、语感或近义辨析，避免干巴巴的教科书定义',
    }],
    culture: '文化背景、剧情语境、礼貌程度或表达习惯（没有可留空字符串）',
    takeaway: '一句最值得记住的要点（考级模式写成考点速记）',
    study: {
      mode: `语言匹配时写 ${mode}；语言不匹配时留空字符串`,
      summary: '一句统计（如 本句 N2 考级词 4 个：N2 核心 2）；语言不匹配时留空字符串',
      note: '可选补充说明，可留空字符串',
    },
  };
  const hitsLine = hits.length ? formatHits(mode, hits) : '（本句未命中内置词表，请按考纲自行挑选）';
  const intro = textOnly
    ? [
      `请解析下面的台词文本，并用${langName}讲解。`,
      `当前为「${title}」考级模式（纯文字输入：没有截图，只有台词文本）。步骤与要求：`,
      '1. 以「当前台词文本」作为要讲解的台词，摘录 1–3 句最值得学的；不要编造文本里没有的台词，也不要描述画面、人物表情或画面里的文字。',
      '2. 如果附有前后句「上下文参考」，只用来理解语境，不要当作本帧台词逐句讲解。',
      '3. 翻译要自然、有剧中人的语气，不写生硬直译。',
      `4. 语言匹配时：挑 3–5 个${title}考级词汇——${priorityHint}，再从本句补足真正值得考的${isN2 ? 'N2 ' : '四六级 '}词汇；按「核心优先，其次进阶/基础复习」排序。每个词一项，写全 word、reading、pos、level、meaning、detail（80–140 字）、collocations、confusables、exam_tip、example、example_translation。`,
      `   如果台词的语言不是${targetLang}：忽略考级格式，按通用模式只挑 3–6 个值得学的生词/表达，只填 word、reading、pos、meaning、note（其余考级字段留空字符串或空数组），study 的 mode、summary、note 都留空字符串。`,
      `5. 语法：挑 1–4 个关键语法/句型，${isN2 ? '优先本句涉及的 N2 语法点（接续、意思、语感、近义辨析）' : '优先本句涉及的语法、长难句结构或固定句型（结构、意思、例句或近义辨析）'}，写进 explanation；语言不匹配时按通用方式即可。`,
      '6. scene 与 culture 只在有文本依据时写，否则留空字符串；takeaway 写一句最值得记住的要点（考级模式写成考点速记）。',
    ]
    : [
      `请解析这帧画面，并用${langName}讲解。`,
      `当前为「${title}」考级模式。步骤与要求：`,
      '1. 先读画面：找出所有清晰可读的台词、字幕或屏幕文字，摘录 1–3 句最值得学的。看不清就标注「（画面较模糊）」，不要凭空补写。',
      '2. 如果画面里没有清晰台词，但下方提供了「当前字幕文本」，就直接以当前字幕文本作为要讲解的台词，正常解析；两者都有时，以画面里的文字为主，可用字幕文本辅助校正。',
      '3. 翻译要自然、有剧中人的语气，不写生硬直译。',
      `4. 语言匹配时：挑 3–5 个${title}考级词汇——${priorityHint}，再从本句补足真正值得考的${isN2 ? 'N2 ' : '四六级 '}词汇；按「核心优先，其次进阶/基础复习」排序。每个词一项，写全 word、reading、pos、level、meaning、detail（80–140 字）、collocations、confusables、exam_tip、example、example_translation。`,
      `   如果画面台词的语言不是${targetLang}：忽略考级格式，按通用模式只挑 3–6 个值得学的生词/表达，只填 word、reading、pos、meaning、note（其余考级字段留空字符串或空数组），study 的 mode、summary、note 都留空字符串。`,
      `5. 语法：挑 1–4 个关键语法/句型，${isN2 ? '优先本句涉及的 N2 语法点（接续、意思、语感、近义辨析）' : '优先本句涉及的语法、长难句结构或固定句型（结构、意思、例句或近义辨析）'}，写进 explanation；语言不匹配时按通用方式即可。`,
      '6. culture 写文化背景或剧情潜台词，没有就留空字符串；takeaway 写一句最值得记住的要点（考级模式写成考点速记）。',
    ];
  return [
    ...intro,
    subtitleBlock(subtitle, !textOnly),
    textOnly ? contextBlock(context) : '',
    hasCustom ? `\n【自定义词库命中（优先讲解）——来自用户词库，本轮回答必须优先逐个讲解这些词/表达；与内置词表重叠时以自定义词库的读音、词性、级别与释义为准】\n"""\n${formatHits(mode, customHits)}\n"""` : '',
    useBuiltin ? `\n【内置高频词表命中（${title}）——仅作候选与级别参考，未真正出现在台词里的请忽略】\n"""\n${hitsLine}\n"""` : '',
    `\n严格按以下 JSON 结构输出（字段名必须一致，不要加注释）：\n${JSON.stringify(schema, null, 2)}`,
  ].filter(Boolean).join('\n');
}

/**
 * 生成一次解析要用的 system / user 提示词与 max_tokens。
 * hasImage=false 时使用“纯文字、未上传截图”的提示词变体（只依据台词文本，附带前后句 context）。
 * customHits 为按当前学习模式绑定词库算出的自定义命中；为空时输出与 v1.1 逐字一致。
 * builtinEnabled=false 表示用户完全屏蔽了内置词表：不再收集内置命中、不输出内置词表块，
 * 提示词里「先参考内置词表」的措辞也改成按考纲自行挑选（只启用自定义词库的命中）。
 * @param {{ langName?: string, extraPrompt?: string, subtitle?: string, mode?: string, hasImage?: boolean, context?: string, customHits?: Array, builtinEnabled?: boolean }} opts
 */
export function buildAnalysisPrompts({
  langName = '简体中文', extraPrompt = '', subtitle = '', mode = 'general', hasImage = true, context = '', customHits = [], builtinEnabled = true,
} = {}) {
  const requested = normalizeStudyMode(mode);
  const sub = String(subtitle || '').trim().slice(0, 1200);
  const ctx = String(context || '').trim().slice(0, 600);
  const withImage = hasImage !== false;
  const useBuiltin = builtinEnabled !== false;
  const effective = effectiveModeForKey(requested, sub);
  const baseHits = (useBuiltin && effective !== 'general') ? collectWordHits(effective, sub) : [];
  const custom = sanitizeCustomHits(customHits).slice(0, MAX_CUSTOM_HITS);
  const merged = mergeCustomHits(custom, baseHits, MAX_CUSTOM_HITS);
  const builtinHits = useBuiltin ? merged.filter((h) => h.source !== 'custom') : [];
  const system = buildSystemPrompt(langName, extraPrompt, effective, withImage);
  const user = effective === 'general'
    ? (withImage
      ? buildGeneralUserPrompt(langName, sub, custom)
      : buildGeneralTextUserPrompt(langName, sub, ctx, custom))
    : buildExamUserPrompt(langName, sub, effective, builtinHits, { textOnly: !withImage, context: ctx, customHits: custom, builtinEnabled: useBuiltin });
  return {
    requested,
    mode: effective,
    input: withImage ? 'image' : 'text',
    hasImage: withImage,
    builtinEnabled: useBuiltin,
    system,
    user,
    hits: merged,
    customHits: custom,
    maxTokens: effective === 'general' ? GENERAL_MAX_TOKENS : EXAM_MAX_TOKENS,
  };
}
