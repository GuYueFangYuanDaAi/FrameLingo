// SRT / WebVTT 字幕解析与时间轴查找
function parseTimestamp(str) {
  if (!str) return NaN;
  const s = str.trim().replace(',', '.');
  // 00:00:01.000 / 00:01.000 / 01:02.500
  const m = /^(?:(\d{1,3}):)?(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?$/.exec(s);
  if (!m) return NaN;
  const first = Number(m[1] ?? 0);
  let h = 0, min, sec;
  if (m[1] !== undefined) { h = first; min = Number(m[2]); sec = Number(m[3]); }
  else { min = first; sec = Number(m[2]); }
  const ms = Number((m[4] || '0').padEnd(3, '0').slice(0, 3));
  return h * 3600 + min * 60 + sec + ms / 1000;
}

function decodeEntities(s = '') {
  return s
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}

function cleanCueLine(line = '') {
  let s = String(line).replace(/\{\\[^}]*\}/g, ''); // ASS 风格覆盖标签
  s = s.replace(/<\/?[^>]+>/g, ''); // <i> <font> 等
  s = decodeEntities(s).replace(/\s+/g, ' ').trim();
  return s;
}

export function parseSubtitles(raw = '') {
  let text = String(raw || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (!text.trim()) return [];
  // 去掉 WEBVTT 头部块（保留后面 cue）；块解析会天然跳过无 --> 的块
  const blocks = text.split(/\n{2,}/);
  const cues = [];
  for (const block of blocks) {
    const lines = block.split('\n').map((l) => l.replace(/\s+$/, ''));
    const timeIdx = lines.findIndex((l) => l.includes('-->'));
    if (timeIdx < 0) continue;
    const timeLine = lines[timeIdx].trim();
    const m = /^(\S+)\s*-->\s*(\S+)(?:\s+.*)?$/.exec(timeLine);
    if (!m) continue;
    const start = parseTimestamp(m[1]);
    let end = parseTimestamp(m[2]);
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    if (end <= start) end = start + 0.5;
    const cueLines = lines.slice(timeIdx + 1).map(cleanCueLine).filter((l) => l.length > 0);
    if (!cueLines.length) continue;
    cues.push({
      start,
      end,
      lines: cueLines,
      text: cueLines.join(' '),
    });
  }
  cues.sort((a, b) => a.start - b.start || a.end - b.end);
  return cues;
}

// 返回 time + offset 对应的字幕下标（-1 表示没有）
export function findActiveCueIndex(cues, time, offset = 0) {
  if (!Array.isArray(cues) || !cues.length) return -1;
  const t = time - (offset || 0);
  let lo = 0, hi = cues.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cues[mid].start <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  if (ans >= 0 && t < cues[ans].end) return ans;
  // 容错：向前检查少量重叠字幕
  for (let i = ans - 1; i >= Math.max(0, ans - 4); i--) {
    if (t >= cues[i].start && t < cues[i].end) return i;
  }
  return -1;
}

// 用于字幕列表显示的 mm:ss
export function cueTimeLabel(sec) {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  return `${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}
