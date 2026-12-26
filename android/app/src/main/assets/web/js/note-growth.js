// 笔记成长与复习激励的纯数据逻辑（无 DOM 依赖，可在 Node 里直接测试）：
// - 浏览 / 读音计数与段位（普通 → 青铜 5+ → 白银 15+ → 黄金 30+ → 非凡 50+）
// - 笔记模式（快速浏览）的密度 / 归类 / 段位范围筛选偏好
// - 成就系统（笔记数量、青铜 / 白银 / 黄金 / 非凡段位笔记数量；每篇笔记额外 +1 成就点，不设上限）

import { sanitizeCategory } from './note-category.js';

export const NOTE_TIER_THRESHOLDS = { bronze: 5, silver: 15, gold: 30, legendary: 50 };
export const NOTE_POINTS_PER_NOTE = 1; // 每生成一篇笔记 +1 成就点，不设上限

export const NOTE_TIER_DEFS = [
  { id: 'none', label: '普通', rank: 0, minViews: 0, icon: 'note', blurb: '普通笔记框；继续回看与听读音，点亮段位' },
  { id: 'bronze', label: '青铜', rank: 1, minViews: 5, icon: 'medal', blurb: '打开浏览满 5 次：熔铜边框、底部熔光与火焰徽记' },
  { id: 'silver', label: '白银', rank: 2, minViews: 15, icon: 'spark', blurb: '打开浏览满 15 次：淬火银边、冷银熔光与银焰徽记' },
  { id: 'gold', label: '黄金', rank: 3, minViews: 30, icon: 'trophy', blurb: '打开浏览满 30 次：炽金熔边、熔光闪烁与金焰徽记' },
  { id: 'legendary', label: '非凡', rank: 4, minViews: 50, icon: 'crown', blurb: '打开浏览满 50 次：多彩等离子熔边、凤凰彩焰与熔光脉冲' },
];

/** 最高段位序号（普通 0 … 非凡 4），用于偏好 / 筛选上限。 */
export const NOTE_TIER_MAX_RANK = NOTE_TIER_DEFS.length - 1;

export const NOTE_DENSITY_MIN = 1;
export const NOTE_DENSITY_MAX = 6;
export const NOTES_VIEW_PREFS_KEY = 'fl.notesView.v1';

export const ACHIEVEMENT_DEFS = [
  // 笔记数量
  { id: 'notes_1', category: 'notes', title: '初笔留痕', description: '生成 1 篇图影笔记', metric: 'notes', target: 1, points: 10 },
  { id: 'notes_5', category: 'notes', title: '笔记新秀', description: '累计生成 5 篇笔记', metric: 'notes', target: 5, points: 20 },
  { id: 'notes_20', category: 'notes', title: '知识收藏家', description: '累计生成 20 篇笔记', metric: 'notes', target: 20, points: 40 },
  { id: 'notes_50', category: 'notes', title: '复习档案馆', description: '累计生成 50 篇笔记', metric: 'notes', target: 50, points: 80 },
  { id: 'notes_100', category: 'notes', title: '笔记达人', description: '累计生成 100 篇笔记', metric: 'notes', target: 100, points: 100 },
  { id: 'notes_200', category: 'notes', title: '笔记学者', description: '累计生成 200 篇笔记', metric: 'notes', target: 200, points: 150 },
  { id: 'notes_500', category: 'notes', title: '笔记大师', description: '累计生成 500 篇笔记', metric: 'notes', target: 500, points: 250 },
  { id: 'notes_1000', category: 'notes', title: '千篇宗师', description: '累计生成 1000 篇笔记', metric: 'notes', target: 1000, points: 500 },
  // 青铜段位数量
  { id: 'bronze_1', category: 'bronze', title: '青铜启程', description: '获得 1 篇青铜段位笔记（浏览 5 次以上）', metric: 'bronze', target: 1, points: 15 },
  { id: 'bronze_3', category: 'bronze', title: '青铜收藏家', description: '获得 3 篇青铜段位笔记', metric: 'bronze', target: 3, points: 25 },
  { id: 'bronze_10', category: 'bronze', title: '青铜方阵', description: '获得 10 篇青铜段位笔记', metric: 'bronze', target: 10, points: 50 },
  // 白银段位数量
  { id: 'silver_1', category: 'silver', title: '白银启程', description: '获得 1 篇白银段位笔记（浏览 15 次以上）', metric: 'silver', target: 1, points: 20 },
  { id: 'silver_3', category: 'silver', title: '白银收藏家', description: '获得 3 篇白银段位笔记', metric: 'silver', target: 3, points: 35 },
  { id: 'silver_10', category: 'silver', title: '白银方阵', description: '获得 10 篇白银段位笔记', metric: 'silver', target: 10, points: 60 },
  // 黄金段位数量
  { id: 'gold_1', category: 'gold', title: '黄金徽章', description: '获得 1 篇黄金段位笔记（浏览 30 次以上）', metric: 'gold', target: 1, points: 25 },
  { id: 'gold_3', category: 'gold', title: '黄金讲师', description: '获得 3 篇黄金段位笔记', metric: 'gold', target: 3, points: 45 },
  { id: 'gold_10', category: 'gold', title: '黄金殿堂', description: '获得 10 篇黄金段位笔记', metric: 'gold', target: 10, points: 80 },
  // 非凡段位数量
  { id: 'legendary_1', category: 'legendary', title: '非凡一刻', description: '获得 1 篇非凡段位笔记（浏览 50 次以上）', metric: 'legendary', target: 1, points: 40 },
  { id: 'legendary_3', category: 'legendary', title: '非凡导师', description: '获得 3 篇非凡段位笔记', metric: 'legendary', target: 3, points: 70 },
  { id: 'legendary_10', category: 'legendary', title: '非凡传奇', description: '获得 10 篇非凡段位笔记', metric: 'legendary', target: 10, points: 120 },
];

export function sanitizeNoteCount(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(1_000_000_000, Math.floor(n));
}

export function tierRank(tierId) {
  const def = NOTE_TIER_DEFS.find((t) => t.id === tierId);
  return def ? def.rank : 0;
}

export function tierDef(tierId) {
  return NOTE_TIER_DEFS.find((t) => t.id === tierId) || NOTE_TIER_DEFS[0];
}

/** 浏览次数 → 段位 id（5 / 15 / 30 / 50 均含边界）。 */
export function noteTier(viewCount) {
  const n = sanitizeNoteCount(viewCount);
  if (n >= NOTE_TIER_THRESHOLDS.legendary) return 'legendary';
  if (n >= NOTE_TIER_THRESHOLDS.gold) return 'gold';
  if (n >= NOTE_TIER_THRESHOLDS.silver) return 'silver';
  if (n >= NOTE_TIER_THRESHOLDS.bronze) return 'bronze';
  return 'none';
}

/** 距离下一段位还差几次浏览（已是最高段位返回 0）。 */
export function viewsToNextTier(viewCount) {
  const n = sanitizeNoteCount(viewCount);
  for (const def of NOTE_TIER_DEFS) {
    if (def.rank > 0 && n < def.minViews) return def.minViews - n;
  }
  return 0;
}

export function noteGrowth(note) {
  const views = sanitizeNoteCount(note?.viewCount);
  const listens = sanitizeNoteCount(note?.listenCount);
  const tier = noteTier(views);
  const def = tierDef(tier);
  return { views, listens, tier, rank: def.rank, tierDef: def, toNext: viewsToNextTier(views) };
}

/** 规整快速浏览偏好：每行 1–6 篇；段位范围 0（普通）–4（非凡），下限 ≤ 上限；归类筛选（空串 = 全部）。 */
export function normalizeNotesViewPrefs(raw, defaultCols = 4) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const fallback = Math.min(NOTE_DENSITY_MAX, Math.max(NOTE_DENSITY_MIN, Math.round(Number(defaultCols) || 4)));
  let cols = Number(r.cols);
  cols = Number.isFinite(cols) ? Math.round(cols) : fallback;
  cols = Math.min(NOTE_DENSITY_MAX, Math.max(NOTE_DENSITY_MIN, cols));
  let tierMin = Number(r.tierMin);
  let tierMax = Number(r.tierMax);
  tierMin = Number.isFinite(tierMin) ? Math.round(tierMin) : 0;
  tierMax = Number.isFinite(tierMax) ? Math.round(tierMax) : NOTE_TIER_MAX_RANK;
  tierMin = Math.min(NOTE_TIER_MAX_RANK, Math.max(0, tierMin));
  tierMax = Math.min(NOTE_TIER_MAX_RANK, Math.max(0, tierMax));
  if (tierMin > tierMax) { const t = tierMin; tierMin = tierMax; tierMax = t; }
  const rawCategory = typeof r.category === 'string' ? r.category : '';
  const category = rawCategory === '__none__' ? '__none__' : sanitizeCategory(rawCategory);
  return { cols, tierMin, tierMax, category };
}

export function tierCounts(notes = []) {
  const out = { none: 0, bronze: 0, silver: 0, gold: 0, legendary: 0, total: 0 };
  for (const note of Array.isArray(notes) ? notes : []) {
    if (!note || typeof note !== 'object') continue;
    const tier = noteTier(note.viewCount);
    out[tier] += 1;
    out.total += 1;
  }
  return out;
}

/** 段位范围筛选（含两端；上下限倒置时自动交换；非法值按普通–非凡处理）。 */
export function filterNotesByTierRange(notes = [], tierMin = 0, tierMax = NOTE_TIER_MAX_RANK) {
  let lo = Number.isFinite(Number(tierMin)) ? Math.round(Number(tierMin)) : 0;
  let hi = Number.isFinite(Number(tierMax)) ? Math.round(Number(tierMax)) : NOTE_TIER_MAX_RANK;
  lo = Math.min(NOTE_TIER_MAX_RANK, Math.max(0, lo));
  hi = Math.min(NOTE_TIER_MAX_RANK, Math.max(0, hi));
  if (lo > hi) { const t = lo; lo = hi; hi = t; }
  return (Array.isArray(notes) ? notes : []).filter((note) => {
    if (!note || typeof note !== 'object') return false;
    const rank = tierRank(noteTier(note.viewCount));
    return rank >= lo && rank <= hi;
  });
}

export function noteExcerpt(content, max = 84) {
  const s = String(content || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s*#{1,6}\s*/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/[*_`~]+/g, '')
    .replace(/\|/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const limit = Math.max(8, Math.round(Number(max) || 84));
  return s.length > limit ? `${s.slice(0, limit - 1)}…` : s;
}

function metricValue(metric, counts) {
  if (metric === 'notes') return counts.total;
  if (metric === 'bronze') return counts.bronze;
  if (metric === 'silver') return counts.silver;
  if (metric === 'gold') return counts.gold;
  if (metric === 'legendary') return counts.legendary;
  return 0;
}

/** 依据笔记数量与各段位数量计算成就列表（带进度 / 是否解锁）。 */
export function buildAchievements(notes = []) {
  const counts = tierCounts(notes);
  return ACHIEVEMENT_DEFS.map((def) => {
    const current = Math.min(def.target, metricValue(def.metric, counts));
    const unlocked = metricValue(def.metric, counts) >= def.target;
    return {
      ...def,
      current,
      unlocked,
      progress: Math.min(1, current / def.target),
    };
  });
}

export function achievementSummary(notes = []) {
  const list = buildAchievements(notes);
  const counts = tierCounts(notes);
  const unlocked = list.filter((a) => a.unlocked);
  const definitionPoints = unlocked.reduce((sum, a) => sum + a.points, 0);
  const notePoints = counts.total * NOTE_POINTS_PER_NOTE; // 每篇笔记 +1，不设上限
  const points = definitionPoints + notePoints;
  const totalPoints = list.reduce((sum, a) => sum + a.points, 0);
  return {
    list,
    total: list.length,
    unlocked: unlocked.length,
    unlockedIds: unlocked.map((a) => a.id),
    points,
    definitionPoints,
    notePoints,
    notePointsPerNote: NOTE_POINTS_PER_NOTE,
    totalPoints,
    counts,
  };
}
