// 生成 PGS 内封字幕测试样本 sample-pgs.mkv：
//   1) 用 ffmpeg 生成一个不含字幕的 5 秒 H.264/AAC 视频 base-video.mkv：
//      ffmpeg -f lavfi -i testsrc2=s=480x270:r=24:d=5 -f lavfi -i sine=f=440:d=5 \
//        -c:v libx264 -profile:v baseline -level 3.0 -pix_fmt yuv420p -crf 34 -preset veryfast -g 24 \
//        -c:a aac -b:a 64k -ac 1 -t 5 base-video.mkv
//   2) 运行本脚本，把合成的 PGS 图形字幕轨（S_HDMV/PGS，中文默认轨，3 个显示集合：0.5s 显示、2.0s 切换、3.5s 清屏）
//      注入 MKV 的 Tracks 与 Clusters，输出 tests/fixtures/embedded/sample-pgs.mkv。
// 用法：node scripts/make-pgs-fixture.mjs <base-video.mkv> <output.mkv>
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const { buildDisplaySet, makeBars, PALETTE_BASIC } = await import(pathToFileURL(path.join(ROOT, 'tests/helpers/pgs-encoder.mjs')).href);

const basePath = process.argv[2];
const outPath = process.argv[3] || path.join(ROOT, 'tests/fixtures/embedded/sample-pgs.mkv');
if (!basePath) { console.error('用法：node scripts/make-pgs-fixture.mjs <base-video.mkv> [output.mkv]'); process.exit(1); }

function cat(parts) {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
function idBytes(hex) {
  const a = [];
  for (let i = 0; i < hex.length; i += 2) a.push(parseInt(hex.slice(i, i + 2), 16));
  return new Uint8Array(a);
}
function sizeBytes(n) {
  let len = 1;
  while (n >= Math.pow(2, 7 * len) - 1) len += 1;
  const out = new Uint8Array(len);
  let v = n;
  for (let i = len - 1; i >= 0; i--) { out[i] = v % 256; v = Math.floor(v / 256); }
  out[0] |= (0x80 >> (len - 1));
  return out;
}
function el(hex, payload) {
  const p = payload instanceof Uint8Array ? payload : cat(payload);
  return cat([idBytes(hex), sizeBytes(p.length), p]);
}
function uint(n) { const a = []; let v = n; do { a.unshift(v & 0xff); v = Math.floor(v / 256); } while (v > 0); return new Uint8Array(a); }
function u16(n) { return new Uint8Array([(n >> 8) & 0xff, n & 0xff]); }
function str(s) { return new TextEncoder().encode(s); }

function readVint(buf, pos) {
  const first = buf[pos];
  if (!first) throw new Error('invalid vint at ' + pos);
  let mask = 0x80, len = 1;
  while (!(first & mask)) { mask >>= 1; len += 1; }
  let value = first & (0xff >> len);
  let allOnes = (first & (0xff >> len)) === (0xff >> len);
  for (let i = 1; i < len; i++) { value = value * 256 + buf[pos + i]; if (buf[pos + i] !== 0xff) allOnes = false; }
  return { value, length: len, unknown: allOnes };
}
function readId(buf, pos) {
  const first = buf[pos];
  let mask = 0x80, len = 1;
  while (!(first & mask)) { mask >>= 1; len += 1; }
  let id = 0;
  for (let i = 0; i < len; i++) id = id * 256 + buf[pos + i];
  return { id, length: len };
}
function parseChildren(buf, start, end) {
  const out = [];
  let p = start;
  while (p < end) {
    const id = readId(buf, p);
    const sz = readVint(buf, p + id.length);
    const dataStart = p + id.length + sz.length;
    const dataEnd = sz.unknown ? end : dataStart + sz.value;
    if (dataEnd > end) throw new Error('element exceeds bounds');
    out.push({ id: id.id, start: p, headerLen: id.length + sz.length, dataStart, dataEnd, value: buf.subarray(dataStart, dataEnd) });
    if (sz.unknown) break;
    p = dataEnd;
  }
  return out;
}
function blockFor(trackNumber, relTime, data) {
  const tn = new Uint8Array([0x80 | trackNumber]);
  const rel = relTime & 0xffff;
  const payload = cat([tn, new Uint8Array([(rel >> 8) & 0xff, rel & 0xff, 0x00]), data]);
  return el('a3', payload);
}

const base = fs.readFileSync(basePath);
const top = parseChildren(base, 0, base.length);
const ebmlHeader = base.subarray(top[0].start, top[0].dataEnd);
const seg = top.find((e) => e.id === 0x18538067);
if (!seg) throw new Error('no Segment');
const children = parseChildren(base, seg.dataStart, seg.dataEnd);

// ---- 合成 PGS 图形字幕轨 ----
const W = 480, H = 270;
const dsShow1 = buildDisplaySet({
  width: W, height: H, state: 0x80, palette: PALETTE_BASIC, paletteVersion: 1,
  windows: [{ id: 0, x: 0, y: 0, width: W, height: H }],
  objects: [{ objectId: 1, windowId: 0, x: 60, y: 186, bitmap: makeBars(360, 64, [{ x: 0, y: 0, w: 360, h: 38, color: 2 }, { x: 60, y: 46, w: 240, h: 12, color: 1 }]) }],
  compositionNumber: 1,
});
const dsShow2 = buildDisplaySet({
  width: W, height: H, state: 0x00, palette: PALETTE_BASIC, paletteVersion: 2, compositionNumber: 2,
  objects: [{ objectId: 2, windowId: 0, x: 110, y: 192, bitmap: makeBars(260, 44, [{ x: 0, y: 0, w: 260, h: 28, color: 1 }, { x: 50, y: 32, w: 160, h: 10, color: 4 }]) }],
});
const dsClear = buildDisplaySet({ width: W, height: H, state: 0x00, compositionNumber: 3, objects: [] });
const pgsEvents = [
  { ptsMs: 500, data: dsShow1 },
  { ptsMs: 2000, data: dsShow2 },
  { ptsMs: 3500, data: dsClear },
];

// ---- 追加 PGS TrackEntry（TrackNumber 3）----
const pgsTrackEntry = el('ae', [
  el('d7', uint(3)),           // TrackNumber
  el('73c5', uint(3)),         // TrackUID
  el('83', uint(0x11)),        // TrackType: subtitle
  el('9c', uint(0)),           // FlagLacing
  el('86', str('S_HDMV/PGS')), // CodecID
  el('22b59c', str('chi')),    // Language
  el('536e', str('中文')),     // Name
  el('88', uint(1)),           // FlagDefault
  el('55aa', uint(0)),         // FlagForced
]);

const newChildren = [];
let clusters = [];
let infoChunk = null;
let tracksChunk = null;
for (const c of children) {
  const raw = base.subarray(c.start, c.dataEnd);
  if (c.id === 0x1549a966) { infoChunk = raw; continue; }
  if (c.id === 0x1654ae6b) { tracksChunk = el('1654ae6b', cat([c.value, pgsTrackEntry])); continue; }
  if (c.id === 0x1f43b675) { clusters.push(c); continue; }
  // 丢弃 SeekHead / Cues / Tags / Void 等，避免旧偏移失效
}
if (!infoChunk || !tracksChunk || !clusters.length) throw new Error('base MKV 缺少 Info / Tracks / Cluster');

// 解析每个 Cluster 的时间码，把 PGS 块放进对应的 Cluster（pts 落在该 cluster 时间范围内的最后一个）
const clusterInfos = clusters.map((c) => {
  const kids = parseChildren(base, c.dataStart, c.dataEnd);
  const tcEl = kids.find((k) => k.id === 0xe7);
  const timecode = tcEl ? tcEl.value.reduce((n, b) => n * 256 + b, 0) : 0;
  return { raw: base.subarray(c.start, c.dataEnd), timecode, kids };
});
for (const ev of pgsEvents) {
  let target = clusterInfos[0];
  for (const ci of clusterInfos) if (ci.timecode <= ev.ptsMs) target = ci;
  const rel = ev.ptsMs - target.timecode;
  if (rel < 0 || rel > 32767) throw new Error(`PGS pts ${ev.ptsMs} 超出 Cluster 时间范围（tc=${target.timecode}）`);
  target.extra = target.extra || [];
  target.extra.push(blockFor(3, rel, ev.data));
}
for (const ci of clusterInfos) {
  if (!ci.extra || !ci.extra.length) { newChildren.push(ci.raw); continue; }
  // 重建 Cluster：保留原有子元素 + 追加 PGS SimpleBlock
  const body = cat([...ci.kids.map((k) => base.subarray(k.start, k.dataEnd)), ...ci.extra]);
  newChildren.push(el('1f43b675', body));
}
const segBody = cat([infoChunk, tracksChunk, ...newChildren]);
const outBuf = cat([ebmlHeader, el('18538067', segBody)]);
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, outBuf);
console.log(`wrote ${outPath} (${outBuf.length} bytes), clusters=${clusters.length}, pgsEvents=${pgsEvents.length}, timecodes=${clusterInfos.map((c) => c.timecode).join(',')}`);
