// PGS（Presentation Graphic Stream，蓝光位图字幕 / MKV S_HDMV/PGS）解码器。
// 纯 JS、无 DOM 依赖，可在浏览器 / Android WebView 与 Node 测试中运行。
// 输入：分段后的「显示集合（Display Set）」字节（PCS + WDS + PDS + ODS… + END）；
// 输出：当前画面上的裁剪后 RGBA 帧 { x, y, width, height, videoWidth, videoHeight, rgba }。
//
// 参考：Blu-ray PGS 规范（PCS 0x16 / WDS 0x17 / PDS 0x14 / ODS 0x15 / END 0x80）。

export const PGS_SEGMENT = { PDS: 0x14, ODS: 0x15, PCS: 0x16, WDS: 0x17, END: 0x80 };
const COMPOSITION_NORMAL = 0x00;
const COMPOSITION_ACQUISITION = 0x40;
const COMPOSITION_EPOCH = 0x80;

function u16(b, o) { return (b[o] << 8) | b[o + 1]; }
function u24(b, o) { return ((b[o] << 16) | (b[o + 1] << 8) | b[o + 2]) >>> 0; }
function u32(b, o) { return (((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3]) >>> 0; }
function clamp255(v) { return v < 0 ? 0 : v > 255 ? 255 : v; }

const KNOWN_SEGMENT_TYPES = new Set([0x14, 0x15, 0x16, 0x17, 0x80]);

/**
 * 解析一段 PGS 字节流里的所有段，兼容两种封装：
 *  - Matroska 内封（S_HDMV/PGS 块）：裸段序列 [type(1)][size(2)][payload]（时间在 MKV 块头里）；
 *  - .sup 文件 / 带 SUP 头的流：每段前有 13 字节头 "PG" + PTS(4) + DTS(4) + type(1) + size(2)。
 */
export function parsePgsSegments(bytes) {
  const out = [];
  if (!bytes || !bytes.length) return out;
  const len = bytes.length;
  let p = 0;
  const isSup = len >= 11 && bytes[0] === 0x50 && bytes[1] === 0x47 && KNOWN_SEGMENT_TYPES.has(bytes[10]);
  if (isSup) {
    while (p + 13 <= len) {
      if (bytes[p] !== 0x50 || bytes[p + 1] !== 0x47) break;
      const pts = u32(bytes, p + 2);
      const dts = u32(bytes, p + 6);
      const type = bytes[p + 10];
      const size = u16(bytes, p + 11);
      const start = p + 13;
      if (start + size > len) break;
      out.push({ type, pts, dts, payload: bytes.subarray(start, start + size) });
      p = start + size;
    }
    return out;
  }
  // Matroska：裸段头（无 PG / PTS / DTS）
  while (p + 3 <= len) {
    const type = bytes[p];
    if (!KNOWN_SEGMENT_TYPES.has(type)) break;
    const size = u16(bytes, p + 1);
    const start = p + 3;
    if (start + size > len) break;
    out.push({ type, pts: 0, dts: 0, payload: bytes.subarray(start, start + size) });
    p = start + size;
  }
  return out;
}

/** PGS 的 RLE 解码：得到 width×height 的调色板索引数组（每个像素 1 字节）。 */
export function decodeRle(data, width, height) {
  const total = Math.max(0, width * height);
  const out = new Uint8Array(total);
  const n = data.length;
  let ip = 0;
  let pos = 0;
  while (ip < n && pos < total) {
    const first = data[ip];
    if (first !== 0) {
      // 单像素：直接是颜色索引
      out[pos++] = first;
      ip += 1;
      continue;
    }
    if (ip + 1 >= n) break;
    const b1 = data[ip + 1];
    if (b1 === 0) {
      // 行结束：若当前行还没填满，跳到下一行行首；正好填满则保持在下一行行首
      const rem = pos % width;
      if (rem !== 0) pos = Math.min(total, pos + (width - rem));
      ip += 2;
      continue;
    }
    let color = 0;
    let run = 0;
    if (b1 < 0x40) {
      // 00LLLLLL：L 个透明像素（颜色 0）
      run = b1;
      ip += 2;
    } else if (b1 < 0x80) {
      // 01LLLLLL LLLLLLLL：长透明段
      if (ip + 2 >= n) break;
      run = ((b1 - 0x40) << 8) | data[ip + 2];
      ip += 3;
    } else if (b1 < 0xc0) {
      // 10LLLLLL CCCCCCCC：L 个颜色 C
      if (ip + 2 >= n) break;
      run = b1 - 0x80;
      color = data[ip + 2];
      ip += 3;
    } else {
      // 11LLLLLL LLLLLLLL CCCCCCCC：长颜色段
      if (ip + 3 >= n) break;
      run = ((b1 - 0xc0) << 8) | data[ip + 2];
      color = data[ip + 3];
      ip += 4;
    }
    if (run > 0) {
      const end = Math.min(total, pos + run);
      if (color !== 0) out.fill(color, pos, end); // 输出缓冲初始就是 0，无需填充透明段
      pos = end;
    }
  }
  return out;
}

/** PGS 的 YCrCb（8bit）→ RGB。 */
export function ycrcbToRgb(y, cr, cb) {
  return [
    clamp255(Math.floor(y + 1.4075 * (cr - 128))),
    clamp255(Math.floor(y - 0.3455 * (cb - 128) - 0.7169 * (cr - 128))),
    clamp255(Math.floor(y + 1.779 * (cb - 128))),
  ];
}

/** 读取显示集合开头的 PCS 元信息（不进行解码，用于判断是否 Epoch Start / 仅调色板更新等）。 */
export function getPgsDisplayInfo(bytes) {
  const segs = parsePgsSegments(bytes);
  for (const seg of segs) {
    if (seg.type !== PGS_SEGMENT.PCS) continue;
    const p = seg.payload;
    if (p.length < 11) return null;
    return {
      width: u16(p, 0),
      height: u16(p, 2),
      frameRate: p[4],
      compositionNumber: u16(p, 5),
      state: p[7],
      paletteUpdate: (p[8] & 0x80) !== 0,
      paletteId: p[9],
      objectCount: p[10],
    };
  }
  return null;
}

function parsePcs(p) {
  if (p.length < 11) return null;
  const width = u16(p, 0);
  const height = u16(p, 2);
  const compositionNumber = u16(p, 5);
  const state = p[7];
  const paletteUpdate = (p[8] & 0x80) !== 0;
  const paletteId = p[9];
  const count = p[10];
  const objects = [];
  let off = 11;
  for (let i = 0; i < count; i++) {
    if (off + 8 > p.length) break;
    const objectId = u16(p, off);
    const windowId = p[off + 2];
    const flags = p[off + 3];
    const x = u16(p, off + 4);
    const y = u16(p, off + 6);
    off += 8;
    const forced = (flags & 0x40) !== 0;
    const cropped = (flags & 0x80) !== 0;
    let crop = null;
    if (cropped) {
      if (off + 8 > p.length) break;
      crop = { x: u16(p, off), y: u16(p, off + 2), width: u16(p, off + 4), height: u16(p, off + 6) };
      off += 8;
    }
    objects.push({ objectId, windowId, x, y, forced, crop });
  }
  return { width, height, compositionNumber, state, paletteUpdate, paletteId, objects };
}

function parseWds(p, windows) {
  if (!p.length) return;
  const count = p[0];
  let off = 1;
  for (let i = 0; i < count; i++) {
    if (off + 9 > p.length) break;
    const id = p[off];
    windows.set(id, { x: u16(p, off + 1), y: u16(p, off + 3), width: u16(p, off + 5), height: u16(p, off + 7) });
    off += 9;
  }
}

function parsePds(p, palettes) {
  if (p.length < 2) return;
  const paletteId = p[0];
  // palette version = p[1]
  const rgba = new Uint8Array(256 * 4); // 未定义项保持完全透明
  let off = 2;
  while (off + 5 <= p.length) {
    const id = p[off];
    const y = p[off + 1];
    const cr = p[off + 2];
    const cb = p[off + 3];
    const alpha = p[off + 4];
    const [r, g, b] = ycrcbToRgb(y, cr, cb);
    const o = id * 4;
    rgba[o] = r; rgba[o + 1] = g; rgba[o + 2] = b; rgba[o + 3] = alpha;
    off += 5;
  }
  palettes.set(paletteId, rgba);
}

/**
 * 有状态的 PGS 解码器：按显示集合顺序喂入；内部维护调色板 / 对象 / 窗口 / 合成信息。
 *  - Epoch Start(0x80) 与 Acquisition Point(0x40) 会重置状态；
 *  - Normal(0x00) 只做增量更新；palette update 只替换调色板并沿用上一次的合成对象。
 */
export class PgsDecoder {
  constructor() {
    this.reset();
  }

  reset() {
    this.videoWidth = 1920;
    this.videoHeight = 1080;
    this.palettes = new Map();
    this.objects = new Map();
    this.windows = new Map();
    this.composition = { objects: [], paletteId: 0 };
    this._started = false;
  }

  /** 应用一个显示集合（字节或 parsePgsSegments 的结果）。 */
  applyDisplaySet(input) {
    const segments = Array.isArray(input) ? input : parsePgsSegments(input);
    const pending = new Map();
    let hadPcs = false;
    for (const seg of segments) {
      const p = seg.payload;
      if (seg.type === PGS_SEGMENT.PCS) {
        const pcs = parsePcs(p);
        if (!pcs) continue;
        hadPcs = true;
        if (pcs.width > 0) this.videoWidth = pcs.width;
        if (pcs.height > 0) this.videoHeight = pcs.height;
        if (pcs.state === COMPOSITION_EPOCH || pcs.state === COMPOSITION_ACQUISITION) {
          this.palettes.clear();
          this.objects.clear();
          this.windows.clear();
          this.composition = { objects: [], paletteId: pcs.paletteId };
        }
        if (pcs.paletteUpdate && this._started) {
          // 仅更新调色板（淡入淡出 / 变色）：保留上一次合成对象
          this.composition.paletteId = pcs.paletteId;
        } else {
          this.composition = { objects: pcs.objects, paletteId: pcs.paletteId };
        }
        this._started = true;
      } else if (seg.type === PGS_SEGMENT.WDS) {
        parseWds(p, this.windows);
      } else if (seg.type === PGS_SEGMENT.PDS) {
        parsePds(p, this.palettes);
      } else if (seg.type === PGS_SEGMENT.ODS) {
        this._applyOds(p, pending);
      }
    }
    return hadPcs;
  }

  _applyOds(p, pending) {
    if (p.length < 11) return;
    const objectId = u16(p, 0);
    // version = p[2]
    const flags = p[3];
    const dataLen = u24(p, 4);
    const first = (flags & 0x80) !== 0;
    const last = (flags & 0x40) !== 0;
    let off = 11;
    let width = 0;
    let height = 0;
    let data;
    if (first) {
      if (p.length < 11) return;
      width = u16(p, 7);
      height = u16(p, 9);
      off = 11;
      const len = Math.max(0, dataLen - 4); // Object Data Length 包含 Width/Height 4 字节
      data = p.subarray(off, Math.min(p.length, off + len));
    } else {
      data = p.subarray(off, Math.min(p.length, off + dataLen));
    }
    let pend = pending.get(objectId);
    if (first || !pend) {
      pend = { width, height, chunks: [], total: 0 };
      pending.set(objectId, pend);
    }
    if (data.length) {
      pend.chunks.push(data);
      pend.total += data.length;
    }
    if (!last) return;
    pending.delete(objectId);
    if (!pend.width || !pend.height || pend.total <= 0) return;
    if (pend.width * pend.height > 16 * 1024 * 1024) return; // 防御异常大对象
    let rle;
    if (pend.chunks.length === 1) rle = pend.chunks[0];
    else {
      rle = new Uint8Array(pend.total);
      let o = 0;
      for (const c of pend.chunks) { rle.set(c, o); o += c.length; }
    }
    const indices = decodeRle(rle, pend.width, pend.height);
    this.objects.set(objectId, { width: pend.width, height: pend.height, indices });
  }

  /** 合成当前显示集合，返回裁剪到字幕包围盒的 RGBA 帧；没有可见字幕时返回 null。 */
  compose() {
    const comp = this.composition;
    if (!comp || !comp.objects || !comp.objects.length) return null;
    const palette = this.palettes.get(comp.paletteId);
    if (!palette) return null;
    const VW = this.videoWidth;
    const VH = this.videoHeight;
    const rects = [];
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const co of comp.objects) {
      const obj = this.objects.get(co.objectId);
      if (!obj) continue;
      let sx = 0, sy = 0, sw = obj.width, sh = obj.height;
      let dx = co.x, dy = co.y;
      if (co.crop) {
        const cr = co.crop;
        sx = Math.max(0, cr.x);
        sy = Math.max(0, cr.y);
        sw = Math.min(cr.width, obj.width - sx);
        sh = Math.min(cr.height, obj.height - sy);
        dx = co.x + sx;
        dy = co.y + sy;
      }
      // 裁剪到视频画面范围
      if (dx < 0) { const cut = -dx; sx += cut; sw -= cut; dx = 0; }
      if (dy < 0) { const cut = -dy; sy += cut; sh -= cut; dy = 0; }
      if (dx + sw > VW) sw = VW - dx;
      if (dy + sh > VH) sh = VH - dy;
      if (sw <= 0 || sh <= 0) continue;
      rects.push({ obj, sx, sy, sw, sh, dx, dy });
      if (dx < minX) minX = dx;
      if (dy < minY) minY = dy;
      if (dx + sw > maxX) maxX = dx + sw;
      if (dy + sh > maxY) maxY = dy + sh;
    }
    if (!rects.length) return null;
    minX = Math.floor(minX); minY = Math.floor(minY);
    const bw = Math.ceil(maxX) - minX;
    const bh = Math.ceil(maxY) - minY;
    if (bw <= 0 || bh <= 0 || bw * bh > 40 * 1024 * 1024) return null;
    const rgba = new Uint8ClampedArray(bw * bh * 4);
    for (const r of rects) {
      const { obj, sx, sy, sw, sh, dx, dy } = r;
      const ow = obj.width;
      const idx = obj.indices;
      for (let yy = 0; yy < sh; yy++) {
        const srcBase = (sy + yy) * ow + sx;
        const dstBase = ((dy - minY + yy) * bw + (dx - minX)) * 4;
        for (let xx = 0; xx < sw; xx++) {
          const ci = idx[srcBase + xx];
          const po = ci * 4;
          const a = palette[po + 3];
          if (a === 0) continue;
          const di = dstBase + xx * 4;
          const sr = palette[po], sg = palette[po + 1], sb = palette[po + 2];
          if (a === 255) {
            rgba[di] = sr; rgba[di + 1] = sg; rgba[di + 2] = sb; rgba[di + 3] = 255;
          } else {
            const da = rgba[di + 3] / 255;
            const sa = a / 255;
            const oa = sa + da * (1 - sa);
            if (oa <= 0) continue;
            rgba[di] = Math.round((sr * sa + rgba[di] * da * (1 - sa)) / oa);
            rgba[di + 1] = Math.round((sg * sa + rgba[di + 1] * da * (1 - sa)) / oa);
            rgba[di + 2] = Math.round((sb * sa + rgba[di + 2] * da * (1 - sa)) / oa);
            rgba[di + 3] = Math.round(oa * 255);
          }
        }
      }
    }
    return { x: minX, y: minY, width: bw, height: bh, videoWidth: VW, videoHeight: VH, rgba };
  }
}

export { COMPOSITION_NORMAL, COMPOSITION_ACQUISITION, COMPOSITION_EPOCH };
