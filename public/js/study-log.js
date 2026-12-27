// 学习日志与日历的纯数据逻辑（无 DOM 依赖，可在 Node 里直接测试）：
// - 每日行为记录（新建笔记 created / 回看 reviewed / 听读音 listens，持久化在 fl.studyLog.v1）
// - 日历月视图网格（周一为一周起点）、周范围、月范围
// - 日 / 周 / 月学习评价与等级；按日期筛选当天记录 / 复习的笔记

export const STUDY_LOG_KEY = 'fl.studyLog.v1';
export const STUDY_LOG_VERSION = 1;

const pad2 = (n) => String(n).padStart(2, '0');
const isKey = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
const MAX_COUNT = 1_000_000_000;
const MAX_IDS_PER_DAY = 200;

function toCount(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(MAX_COUNT, Math.floor(n));
}

/** 本地日期 → YYYY-MM-DD（传 Date 或毫秒时间戳，默认当前时间）。 */
export function dateKeyOf(value = Date.now()) {
  const d = value instanceof Date ? value : new Date(Number(value) || Date.now());
  if (Number.isNaN(d.getTime())) return dateKeyOf(Date.now());
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function todayKey(now = Date.now()) {
  return dateKeyOf(now);
}

/** YYYY-MM-DD → 本地零点 Date；非法返回 null。 */
export function parseDateKey(key) {
  if (!isKey(key)) return null;
  const [y, m, d] = key.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null;
  return dt;
}

export function addDays(key, n) {
  const d = parseDateKey(key);
  if (!d) return key;
  d.setDate(d.getDate() + Number(n || 0));
  return dateKeyOf(d);
}

export function daysInMonth(year, monthIndex) {
  return new Date(year, monthIndex + 1, 0).getDate();
}

/** 月视图网格：固定 6 行 × 7 列（周一起始），返回 42 个日期格。 */
export function buildMonthGrid(year, monthIndex) {
  const y = Number(year);
  const m = Number(monthIndex);
  const first = new Date(y, m, 1);
  const offset = (first.getDay() + 6) % 7; // 周一=0
  const cells = [];
  for (let i = 0; i < 42; i += 1) {
    const d = new Date(y, m, 1 - offset + i);
    cells.push({
      key: dateKeyOf(d),
      day: d.getDate(),
      weekday: (d.getDay() + 6) % 7,
      inMonth: d.getMonth() === m && d.getFullYear() === y,
    });
  }
  return cells;
}

/** 所在周范围（周一 → 周日）。 */
export function weekRangeOf(key) {
  const d = parseDateKey(key) || parseDateKey(todayKey());
  const offset = (d.getDay() + 6) % 7;
  const start = new Date(d.getFullYear(), d.getMonth(), d.getDate() - offset);
  const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6);
  return { start: dateKeyOf(start), end: dateKeyOf(end) };
}

/** 所在月范围（1 号 → 月末）。 */
export function monthRangeOf(key) {
  const d = parseDateKey(key) || parseDateKey(todayKey());
  const start = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-01`;
  const end = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(daysInMonth(d.getFullYear(), d.getMonth()))}`;
  return { start, end, year: d.getFullYear(), month: d.getMonth(), days: daysInMonth(d.getFullYear(), d.getMonth()) };
}

function normalizeIds(arr) {
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(arr) ? arr : []) {
    const id = typeof raw === 'string' ? raw.trim().slice(0, 80) : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= MAX_IDS_PER_DAY) break;
  }
  return out;
}

function normalizeDay(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const createdIds = normalizeIds(r.createdIds);
  const reviewedIds = normalizeIds(r.reviewedIds);
  return {
    created: Math.max(toCount(r.created), createdIds.length),
    reviewed: toCount(r.reviewed),
    listens: toCount(r.listens),
    createdIds,
    reviewedIds,
  };
}

/** 规整日志：只保留合法日期键与计数 / ID 列表。 */
export function normalizeStudyLog(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const src = r.days && typeof r.days === 'object' && !Array.isArray(r.days) ? r.days : {};
  const days = {};
  for (const key of Object.keys(src).sort()) {
    if (!isKey(key)) continue;
    const day = normalizeDay(src[key]);
    if (day.created || day.reviewed || day.listens) days[key] = day;
  }
  return { version: STUDY_LOG_VERSION, days };
}

/** 把已有笔记按 createdAt 补登到日志的「当天新建」里（旧笔记 / 导入备份 / 首次升级都能在日历里看到）。 */
export function seedStudyLogFromNotes(rawLog, notes = []) {
  const base = normalizeStudyLog(rawLog);
  const clone = { version: STUDY_LOG_VERSION, days: {} };
  for (const [k, d] of Object.entries(base.days)) clone.days[k] = { ...d, createdIds: d.createdIds.slice(), reviewedIds: d.reviewedIds.slice() };
  let changed = false;
  for (const n of Array.isArray(notes) ? notes : []) {    if (!n || typeof n !== 'object' || typeof n.id !== 'string' || !n.id) continue;
    const ts = Number(n.createdAt);
    if (!Number.isFinite(ts) || ts <= 0) continue;
    const key = dateKeyOf(ts);
    let day = clone.days[key];
    if (!day) { day = { created: 0, reviewed: 0, listens: 0, createdIds: [], reviewedIds: [] }; clone.days[key] = day; }
    if (!day.createdIds.includes(n.id)) {
      day.createdIds.push(n.id);
      if (day.createdIds.length > MAX_IDS_PER_DAY) day.createdIds = day.createdIds.slice(-MAX_IDS_PER_DAY);
      day.created = Math.max(day.created, day.createdIds.length);
      changed = true;
    }
  }
  return normalizeStudyLog(clone);
}

/**
 * 记录一次学习行为并返回新日志（不修改入参）。
 * type：'created'（新建笔记，detail.noteId）/ 'reviewed'（回看笔记，detail.noteId）/ 'listens'（听读音 / 循环，detail.amount）。
 */
export function recordStudyEvent(rawLog, dateKey, type, detail = {}) {
  const key = isKey(dateKey) ? dateKey : todayKey();
  const base = normalizeStudyLog(rawLog);
  const clone = normalizeStudyLog(base);
  const d = detail && typeof detail === 'object' ? detail : {};
  const day = clone.days[key] || { created: 0, reviewed: 0, listens: 0, createdIds: [], reviewedIds: [] };
  const noteId = typeof d.noteId === 'string' ? d.noteId.slice(0, 80) : '';
  if (type === 'created') {
    day.created = toCount(day.created + 1);
    if (noteId && !day.createdIds.includes(noteId)) day.createdIds.push(noteId);
  } else if (type === 'reviewed') {
    day.reviewed = toCount(day.reviewed + 1);
    if (noteId && !day.reviewedIds.includes(noteId)) day.reviewedIds.push(noteId);
  } else if (type === 'listens') {
    const amount = Math.max(1, Math.floor(Number(d.amount) || 1));
    day.listens = toCount(day.listens + amount);
  } else {
    return base;
  }
  clone.days[key] = normalizeDay(day);
  return normalizeStudyLog(clone);
}

/** 合并日志与当前笔记（补登旧笔记的 createdAt），返回可查询的活动表。 */
export function buildActivity(rawLog, notes = []) {
  return seedStudyLogFromNotes(rawLog, notes);
}

/** 某天统计（缺失返回 0）。 */
export function dayOf(activity, key) {
  const d = activity?.days?.[key];
  return {
    key,
    created: d?.created || 0,
    reviewed: d?.reviewed || 0,
    listens: d?.listens || 0,
    createdIds: d?.createdIds ? d.createdIds.slice() : [],
    reviewedIds: d?.reviewedIds ? d.reviewedIds.slice() : [],
  };
}

/** 每天学习分：新建 10 分 + 回看 3 分 + 读音 1 分（不封顶）。 */
export function dayScore(day) {
  const d = day && typeof day === 'object' ? day : {};
  return (Number(d.created) || 0) * 10 + (Number(d.reviewed) || 0) * 3 + (Number(d.listens) || 0);
}

function sumRange(activity, start, end) {
  const out = { created: 0, reviewed: 0, listens: 0, activeDays: 0, days: 0 };
  if (!parseDateKey(start) || !parseDateKey(end) || start > end) return out;
  let key = start;
  let guard = 0;
  while (key <= end && guard < 4000) {
    out.days += 1;
    const d = dayOf(activity, key);
    if (d.created || d.reviewed || d.listens) out.activeDays += 1;
    out.created += d.created;
    out.reviewed += d.reviewed;
    out.listens += d.listens;
    key = addDays(key, 1);
    guard += 1;
  }
  return out;
}

const GRADES = [
  { key: 'none', label: '未开始' },
  { key: 'light', label: '轻量' },
  { key: 'steady', label: '稳定' },
  { key: 'high', label: '高效' },
  { key: 'immersive', label: '沉浸' },
];

function levelFromScore(score, cuts) {
  if (score <= 0) return 0;
  if (score < cuts[0]) return 1;
  if (score < cuts[1]) return 2;
  if (score < cuts[2]) return 3;
  return 4;
}

function gradeResult(kind, level, score, text, metrics, range) {
  return {
    kind,
    level,
    grade: GRADES[level].key,
    label: GRADES[level].label,
    text,
    score,
    metrics,
    range: range || null,
  };
}

const DAY_CUTS = [10, 30, 60];
const WEEK_CUTS = [30, 100, 240];
const MONTH_CUTS = [120, 400, 1000];
const DAY_TEXTS = ['这一天没有学习记录', '留下一笔轻量学习', '完成了稳定的学习', '投入高效，节奏很好', '高度沉浸的一天'];
const WEEK_TEXTS = ['本周还没有学习记录', '本周开始积累，保持连续', '本周节奏稳定', '本周学习高效', '本周高度沉浸，记得适当休息'];
const MONTH_TEXTS = ['本月还没有学习记录', '本月有轻量学习，继续积累', '本月学习稳定', '本月投入高效', '本月高度沉浸，注意平衡休息'];

/** 单日评价。 */
export function evaluateDay(activity, key) {
  const day = dayOf(activity, key);
  const score = dayScore(day);
  const level = levelFromScore(score, DAY_CUTS);
  return gradeResult('day', level, score, DAY_TEXTS[level], {
    created: day.created, reviewed: day.reviewed, listens: day.listens, activeDays: score > 0 ? 1 : 0, days: 1,
  }, { start: key, end: key });
}

/** 所在周评价（周一 → 周日）。 */
export function evaluateWeek(activity, key) {
  const range = weekRangeOf(key);
  const sum = sumRange(activity, range.start, range.end);
  const score = sum.created * 10 + sum.reviewed * 3 + sum.listens;
  const level = levelFromScore(score, WEEK_CUTS);
  return gradeResult('week', level, score, WEEK_TEXTS[level], sum, range);
}

/** 所在月评价（1 号 → 月末）。 */
export function evaluateMonth(activity, key) {
  const mr = monthRangeOf(key);
  const sum = sumRange(activity, mr.start, mr.end);
  const score = sum.created * 10 + sum.reviewed * 3 + sum.listens;
  const level = levelFromScore(score, MONTH_CUTS);
  return gradeResult('month', level, score, MONTH_TEXTS[level], sum, { start: mr.start, end: mr.end });
}

/** 某天按 createdAt（或日志 createdIds）记录 / 新建的笔记。 */
export function notesRecordedOnDay(notes, activity, key) {
  const day = dayOf(activity, key);
  const ids = new Set(day.createdIds);
  return (Array.isArray(notes) ? notes : [])
    .filter((n) => n && typeof n === 'object' && (dateKeyOf(n.createdAt) === key || ids.has(n.id)))
    .sort((a, b) => (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0));
}

/** 某天回看过的笔记（按日志 reviewedIds 逆序 = 最近回看在前）。 */
export function notesReviewedOnDay(notes, activity, key) {
  const day = dayOf(activity, key);
  const map = new Map((Array.isArray(notes) ? notes : []).filter((n) => n && n.id).map((n) => [n.id, n]));
  const out = [];
  for (const id of day.reviewedIds.slice().reverse()) {
    const n = map.get(id);
    if (n) out.push(n);
  }
  return out;
}

/** 评价用的中文日期范围「12.21 – 12.27」。 */
export function shortRangeLabel(range) {
  if (!range || !isKey(range.start) || !isKey(range.end)) return '';
  const a = range.start.slice(5).replace('-', '.');
  const b = range.end.slice(5).replace('-', '.');
  return a === b ? a : `${a} – ${b}`;
}
