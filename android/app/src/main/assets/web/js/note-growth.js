// 笔记成长与复习激励的纯数据逻辑（无 DOM 依赖，可在 Node 里直接测试）：
// - 浏览 / 读音计数与段位（普通 → 青铜 5+ → 黄金 10+ → 非凡 30+）
// - 笔记模式（快速浏览）的密度与段位范围筛选偏好
// - 成就系统（笔记数量、青铜 / 黄金 / 非凡段位笔记数量）

export const NOTE_TIER_THRESHOLDS = { bronze: 5, gold: 10, legendary: 30 };

export const NOTE_TIER_DEFS = [
  { id: 'none', label: '普通', rank: 0, minViews: 0, icon: 'note', blurb: '普通笔记框；继续回看与听读音，点亮段位' },
  { id: 'bronze', label: '青铜', rank: 1, minViews: 5, icon: 'medal', blurb: '打开浏览满 5 次：铜色边框与徽章' },
  { id: 'gold', label: '黄金', rank: 2, minViews: 10, icon: 'trophy', blurb: '打开浏览满 10 次：金色渐变框、星饰与光晕' },
  { id: 'legendary', label: '非凡', rank: 3, minViews: 30, icon: 'crown', blurb: '打开浏览满 30 次：多彩流光边框与最丰富层次' },
];

export const NOTE_DENSITY_MIN = 1;
export const NOTE_DENSITY_MAX = 6;
export const NOTES_VIEW_PREFS_KEY = 'fl.notesView.v1';

export const ACHIEVEMENT_DEFS = [
  // 笔记数量
  { id: 'notes_1', category: 'notes', title: '初笔留痕', description: '生成 1 篇图影笔记', metric: 'notes', target: 1, points: 10 },
  { id: 'notes_5', category: 'notes', title: '笔记新秀', description: '累计生成 5 篇笔记', metric: 'notes', target: 5, points: 20 },
  { id: 'notes_20', category: 'notes', title: '知识收藏家', description: '累计生成 20 篇笔记', metric: 'notes', target: 20, points: 40 },
  { id: 'notes_50', category: 'notes', title: '复习档案馆', description: '累计生成 50 篇笔记', metric: 'notes', target: 50, points: 80 },
  // 青铜段位数量
  { id: 'bronze_1', category: 'bronze', title: '青铜启程', description: '获得 1 篇青铜段位笔记（浏览 5 次以上）', metric: 'bronze', target: 1, points: 15 },
  { id: 'bronze_3', category: 'bronze', title: '青铜收藏家', description: '获得 3 篇青铜段位笔记', metric: 'bronze', target: 3, points: 25 },
  { id: 'bronze_10', category: 'bronze', title: '青铜方阵', description: '获得 10 篇青铜段位笔记', metric: 'bronze', target: 10, points: 50 },
  // 黄金段位数量
  { id: 'gold_1', category: 'gold', title: '黄金徽章', description: '获得 1 篇黄金段位笔记（浏览 10 次以上）', metric: 'gold', target: 1, points: 25 },
  { id: 'gold_3', category: 'gold', title: '黄金讲师', description: '获得 3 篇黄金段位笔记', metric: 'gold', target: 3, points: 45 },
  { id: 'gold_10', category: 'gold', title: '黄金殿堂', description: '获得 10 篇黄金段位笔记', metric: 'gold', target: 10, points: 80 },
  // 非凡段位数量
  { id: 'legendary_1', category: 'legendary', title: '非凡一刻', description: '获得 1 篇非凡段位笔记（浏览 30 次以上）', metric: 'legendary', target: 1, points: 40 },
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

/** 浏览次数 → 段位 id（5 / 10 / 30 均含边界）。 */
export function noteTier(viewCount) {
  const n = sanitizeNoteCount(viewCount);
  if (n >= NOTE_TIER_THRESHOLDS.legendary) return 'legendary';
  if (n >= NOTE_TIER_THRESHOLDS.gold) return 'gold';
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

/** 规整快速浏览偏好：每行 1–6 篇；段位范围 0（普通）–3（非凡），下限 ≤ 上限。 */
export function normalizeNotesViewPrefs(raw, defaultCols = 4) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const fallback = Math.min(NOTE_DENSITY_MAX, Math.max(NOTE_DENSITY_MIN, Math.round(Number(defaultCols) || 4)));
  let cols = Number(r.cols);
  cols = Number.isFinite(cols) ? Math.round(cols) : fallback;
  cols = Math.min(NOTE_DENSITY_MAX, Math.max(NOTE_DENSITY_MIN, cols));
  let tierMin = Number(r.tierMin);
  let tierMax = Number(r.tierMax);
  tierMin = Number.isFinite(tierMin) ? Math.round(tierMin) : 0;
  tierMax = Number.isFinite(tierMax) ? Math.round(tierMax) : 3;
  tierMin = Math.min(3, Math.max(0, tierMin));
  tierMax = Math.min(3, Math.max(0, tierMax));
  if (tierMin > tierMax) { const t = tierMin; tierMin = tierMax; tierMax = t; }
  return { cols, tierMin, tierMax };
}

export function tierCounts(notes = []) {
  const out = { none: 0, bronze: 0, gold: 0, legendary: 0, total: 0 };
  for (const note of Array.isArray(notes) ? notes : []) {
    if (!note || typeof note !== 'object') continue;
    const tier = noteTier(note.viewCount);
    out[tier] += 1;
    out.total += 1;
  }
  return out;
}

/** 段位范围筛选（含两端；上下限倒置时自动交换；非法值按普通–非凡处理）。 */
export function filterNotesByTierRange(notes = [], tierMin = 0, tierMax = 3) {
  let lo = Number.isFinite(Number(tierMin)) ? Math.round(Number(tierMin)) : 0;
  let hi = Number.isFinite(Number(tierMax)) ? Math.round(Number(tierMax)) : 3;
  lo = Math.min(3, Math.max(0, lo));
  hi = Math.min(3, Math.max(0, hi));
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
  const unlocked = list.filter((a) => a.unlocked);
  const points = unlocked.reduce((sum, a) => sum + a.points, 0);
  const totalPoints = list.reduce((sum, a) => sum + a.points, 0);
  return {
    list,
    total: list.length,
    unlocked: unlocked.length,
    unlockedIds: unlocked.map((a) => a.id),
    points,
    totalPoints,
    counts: tierCounts(notes),
  };
}
