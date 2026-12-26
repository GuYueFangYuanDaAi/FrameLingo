// 剧集编码识别与外部字幕匹配（纯函数，可在 Node 中直接测试）。
// 例：视频「Show.S01E03.1080p.mp4」或「Sousou no Frieren S2 08.mkv」只保留文件名里同样带
// S02E08 / S2 08 / 1x03 / 第 8 集等编码的外部字幕；不匹配的自导入字幕会被剔除。
// 内封字幕轨不经过这里（由 embedded-subs 单独探测）。
// v2.2.1：补充「季标记 + 分隔符 + 集号（省略 E）」写法，如 S2 08 / S2 - 08 / S02.08 / Season 2 08。

const pad2 = (n) => String(n).padStart(2, '0');

/** 从文件名提取规范化的剧集编码：S01E03 / E03（无季信息）；识别不到返回 null。 */
export function extractEpisodeCode(name) {
  const raw = String(name || '');
  if (!raw.trim()) return null;
  // 去掉扩展名（.mp4 / .srt / .vtt / .ass 等），保留名称主体
  const base = raw.replace(/\.[a-z0-9]{1,6}$/i, '');
  // S01E03 / S1E3 / S01.E03 / S01 E03 / Season 1 Episode 3
  let m = base.match(/(?:^|[^a-z0-9])s(?:eason)?[\s._-]*(\d{1,2})[\s._-]*(?:e|ep|episode)[\s._-]*(\d{1,3})(?![0-9])/i);
  if (m) return `S${pad2(Number(m[1]))}E${pad2(Number(m[2]))}`;
  // 1x03 / 01x03
  m = base.match(/(?:^|[^a-z0-9])(\d{1,2})\s*[x×]\s*(\d{1,3})(?![0-9])/i);
  if (m) return `S${pad2(Number(m[1]))}E${pad2(Number(m[2]))}`;
  // S2 08 / S02.08 / S2 - 08 / Season 2 08（有季标记，集号前省略 E；如「Sousou no Frieren S2 08」）
  m = base.match(/(?:^|[^a-z0-9])s(?:eason)?[\s._-]*(\d{1,2})[\s._-]+(?:ep?[\s._-]*)?(\d{1,3})(?![0-9])/i);
  if (m) return `S${pad2(Number(m[1]))}E${pad2(Number(m[2]))}`;
  // 第 1 季 第 3 集 / 第 1 季 第 3 话 / 第 3 集
  const sm = base.match(/第\s*(\d{1,2})\s*季/);
  const em = base.match(/第\s*(\d{1,3})\s*[集话話]/);
  if (em) {
    const ep = Number(em[1]);
    return sm ? `S${pad2(Number(sm[1]))}E${pad2(ep)}` : `E${pad2(ep)}`;
  }
  // EP03 / EP.3
  m = base.match(/(?:^|[^a-z0-9])ep[\s._-]?(\d{1,3})(?![0-9])/i);
  if (m) return `E${pad2(Number(m[1]))}`;
  // 单独的 E03（前后必须是边界）
  m = base.match(/(?:^|[^a-z0-9])e[\s._-]?(\d{1,3})(?![0-9])/i);
  if (m) return `E${pad2(Number(m[1]))}`;
  return null;
}

/** 是否匹配：完全一致，或一方只有集号 E##、另一方带季号 S??E##（同一集可匹配）。 */
export function episodeCodesMatch(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  const epOnly = (c) => /^E\d+$/.test(c);
  if (epOnly(a) && /^S\d+E\d+$/.test(b)) return a === b.slice(b.indexOf('E'));
  if (epOnly(b) && /^S\d+E\d+$/.test(a)) return b === a.slice(a.indexOf('E'));
  return false;
}

/**
 * 按视频剧集编码筛选外部字幕：
 * - 视频识别不到剧集编码：保持原样全部保留（不误伤普通视频）；
 * - 视频识别到编码：仅保留编码匹配的字幕，其余（含无编码字幕）全部剔除。
 * 返回 { code, kept, dropped }，kept / dropped 保持输入顺序与原始对象。
 */
export function matchEpisodeSubtitles(videoName, subtitles = []) {
  const list = (Array.isArray(subtitles) ? subtitles : []).filter((s) => s && typeof s.name === 'string');
  const code = extractEpisodeCode(videoName);
  if (!code) return { code: null, kept: list, dropped: [] };
  const kept = [];
  const dropped = [];
  for (const s of list) {
    const sc = extractEpisodeCode(s.name);
    if (sc && episodeCodesMatch(code, sc)) kept.push(s);
    else dropped.push(s);
  }
  return { code, kept, dropped };
}
