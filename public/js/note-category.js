// 笔记自动归类（纯函数，可在 Node 中直接测试）：
// - 归类标签 = 视频所在文件夹的名字（note.category）
// - 自归类设置：开启后，Android 笔记文件夹同步时为每个归类自动创建「<归类>影视」子文件夹
// - 归类列表 / 筛选（归类筛选特殊值 __none__ 表示未归类）

export const CLASSIFY_PREFS_KEY = 'fl.classifyPrefs.v1';
export const CATEGORY_UNCATEGORIZED = '__none__';
export const CATEGORY_MAX_LEN = 40;

/** 自归类设置：autoFolder = 同步笔记文件夹时自动按归类建「<归类>影视」子文件夹（默认关闭）。 */
export function normalizeClassifyPrefs(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  return { autoFolder: r.autoFolder === true };
}

/** 规整归类标签（视频所在文件夹名）：去控制字符 / 路径非法字符，压缩空白，去前导点，最长 40 字。 */
export function sanitizeCategory(raw) {
  let s = String(raw ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/[\\/:*?"<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  while (s.startsWith('.')) s = s.slice(1).trim();
  return s.slice(0, CATEGORY_MAX_LEN);
}

export function categoryLabel(category) {
  return sanitizeCategory(category) || '未归类';
}

/** 自归类文件夹名：<归类>影视；没有归类时返回空串（表示留在笔记根目录、不建子文件夹）。 */
export function categoryFolderName(category) {
  const c = sanitizeCategory(category);
  if (!c) return '';
  return /影视$/.test(c) ? c : `${c}影视`;
}

/** 从 webkitRelativePath（如「老友记/S01E01.mp4」）取视频所在文件夹名（直接父目录）。 */
export function folderNameFromRelativePath(relPath) {
  const rel = String(relPath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  const parts = rel.split('/').filter(Boolean);
  if (parts.length < 2) return '';
  return sanitizeCategory(parts[parts.length - 2]);
}

/** 全部归类（按名称排序）+ 是否存在未归类笔记。 */
export function categoriesFromNotes(notes = []) {
  const set = new Set();
  let uncategorized = 0;
  for (const n of Array.isArray(notes) ? notes : []) {
    if (!n || typeof n !== 'object') continue;
    const c = sanitizeCategory(n.category);
    if (c) set.add(c);
    else uncategorized += 1;
  }
  const list = [...set].sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true, sensitivity: 'base' }));
  return { list, hasUncategorized: uncategorized > 0 };
}

/** 归类筛选：category 为空 = 全部；CATEGORY_UNCATEGORIZED = 只看未归类；否则精确匹配归类标签。 */
export function filterNotesByCategory(notes = [], category = '') {
  const arr = Array.isArray(notes) ? notes : [];
  const c = String(category || '');
  if (!c) return arr.slice();
  if (c === CATEGORY_UNCATEGORIZED) return arr.filter((n) => n && typeof n === 'object' && !sanitizeCategory(n.category));
  return arr.filter((n) => n && typeof n === 'object' && sanitizeCategory(n.category) === c);
}
