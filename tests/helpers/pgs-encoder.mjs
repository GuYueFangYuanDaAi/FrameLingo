// PGS 测试编码器：生成合法的 PGS 显示集合（PCS / WDS / PDS / ODS(RLE) / END），
// 仅用于自动化测试与 sample-pgs.mkv 样本生成（不进入应用运行时）。

export const SEG = { PDS: 0x14, ODS: 0x15, PCS: 0x16, WDS: 0x17, END: 0x80 };

export function cat(parts) {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
export function u16b(n) { return new Uint8Array([(n >> 8) & 0xff, n & 0xff]); }
export function u24b(n) { return new Uint8Array([(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff]); }
export function u32b(n) { return new Uint8Array([(n >>> 24) & 0xff, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff]); }

/** 把调色板索引数组编码成 PGS RLE 字节流（含行结束符）。 */
export function rleEncode(indices, width, height) {
  const out = [];
  for (let y = 0; y < height; y++) {
    let x = 0;
    while (x < width) {
      const c = indices[y * width + x] & 0xff;
      let run = 1;
      while (x + run < width && (indices[y * width + x + run] & 0xff) === c) run += 1;
      if (c === 0) {
        let left = run;
        while (left > 0) {
          const n = Math.min(left, 16383);
          if (n <= 63) out.push(0x00, n);
          else out.push(0x00, 0x40 | ((n >> 8) & 0x3f), n & 0xff);
          left -= n;
        }
      } else if (run >= 3) {
        let left = run;
        while (left > 0) {
          const n = Math.min(left, 16383);
          if (n >= 3) {
            if (n <= 63) out.push(0x00, 0x80 | n, c);
            else out.push(0x00, 0xc0 | ((n >> 8) & 0x3f), n & 0xff, c);
          } else {
            for (let k = 0; k < n; k++) out.push(c);
          }
          left -= n;
        }
      } else {
        for (let k = 0; k < run; k++) out.push(c);
      }
      x += run;
    }
    out.push(0x00, 0x00); // end of line
  }
  return new Uint8Array(out);
}

/** Matroska 内封用的裸段：[type(1)][size(2)][payload]。 */
export function pgsSegment(type, payload) {
  const p = payload instanceof Uint8Array ? payload : new Uint8Array(payload || []);
  return cat([new Uint8Array([type & 0xff]), u16b(p.length), p]);
}

/** 带 13 字节 SUP 头（"PG" + PTS + DTS + type + size）的段，用于测试 .sup 风格输入。 */
export function pgsSegmentSup(type, payload, pts = 0) {
  const p = payload instanceof Uint8Array ? payload : new Uint8Array(payload || []);
  return cat([
    new Uint8Array([0x50, 0x47]),
    u32b(pts),
    u32b(0),
    new Uint8Array([type & 0xff]),
    u16b(p.length),
    p,
  ]);
}

/** 把裸段显示集合转成 .sup 风格的 13 字节头段序列（用于解码器兼容性测试）。 */
export function bareToSup(bare, pts = 0) {
  const out = [];
  let p = 0;
  while (p + 3 <= bare.length) {
    const type = bare[p];
    const size = (bare[p + 1] << 8) | bare[p + 2];
    const payload = bare.subarray(p + 3, p + 3 + size);
    out.push(pgsSegmentSup(type, payload, pts));
    p += 3 + size;
  }
  return cat(out);
}

export function buildPcs({ width = 1920, height = 1080, state = 0x80, paletteUpdate = false, paletteId = 0, compositionNumber = 1, objects = [] } = {}) {
  const parts = [
    u16b(width), u16b(height), new Uint8Array([0x10]),
    u16b(compositionNumber), new Uint8Array([state, paletteUpdate ? 0x80 : 0x00, paletteId & 0xff, objects.length & 0xff]),
  ];
  for (const o of objects) {
    const cropped = Boolean(o.crop);
    const flags = (cropped ? 0x80 : 0) | (o.forced ? 0x40 : 0);
    parts.push(u16b(o.objectId || 0), new Uint8Array([o.windowId || 0, flags]), u16b(o.x || 0), u16b(o.y || 0));
    if (cropped) {
      const c = o.crop;
      parts.push(u16b(c.x || 0), u16b(c.y || 0), u16b(c.width), u16b(c.height));
    }
  }
  return pgsSegment(SEG.PCS, cat(parts));
}

export function buildWds(windows) {
  const parts = [new Uint8Array([windows.length & 0xff])];
  for (const w of windows) parts.push(new Uint8Array([w.id & 0xff]), u16b(w.x || 0), u16b(w.y || 0), u16b(w.width), u16b(w.height));
  return pgsSegment(SEG.WDS, cat(parts));
}

export function buildPds(paletteId, version, entries) {
  const parts = [new Uint8Array([paletteId & 0xff, version & 0xff])];
  for (const e of entries) parts.push(new Uint8Array([e.id & 0xff, e.y & 0xff, e.cr & 0xff, e.cb & 0xff, e.alpha & 0xff]));
  return pgsSegment(SEG.PDS, cat(parts));
}

export function buildOds({ objectId = 0, version = 0, width, height, indices, flags = 0xc0 }) {
  const rle = rleEncode(indices, width, height);
  const dataLen = rle.length + 4;
  const parts = [u16b(objectId), new Uint8Array([version & 0xff, flags & 0xff]), u24b(dataLen), u16b(width), u16b(height), rle];
  return pgsSegment(SEG.ODS, cat(parts));
}

export function buildEnd() { return pgsSegment(SEG.END, new Uint8Array(0)); }

/** 生成一个完整显示集合（Epoch Start / Acquisition 默认包含 WDS + PDS + ODS）。 */
export function buildDisplaySet({
  width = 1920, height = 1080, state = 0x80, paletteUpdate = false, paletteId = 0,
  compositionNumber = 1, palette = null, paletteVersion = 0, windows = null, objects = [], includeWds = true,
} = {}) {
  const segs = [];
  if (objects.length === 0 && !paletteUpdate) {
    segs.push(buildPcs({ width, height, state, paletteId, compositionNumber, objects: [] }));
    if (palette) segs.push(buildPds(paletteId, paletteVersion, palette));
    segs.push(buildEnd());
    return cat(segs);
  }
  const placeObjects = objects.map((o) => ({ objectId: o.objectId || 0, windowId: o.windowId || 0, x: o.x || 0, y: o.y || 0, crop: o.crop || null, forced: o.forced || false }));
  segs.push(buildPcs({ width, height, state, paletteUpdate, paletteId, compositionNumber, objects: paletteUpdate ? [] : placeObjects }));
  if (includeWds && windows && !paletteUpdate) segs.push(buildWds(windows));
  if (palette) segs.push(buildPds(paletteId, paletteVersion, palette));
  if (!paletteUpdate) {
    for (const o of objects) {
      if (o.bitmap) segs.push(buildOds({ objectId: o.objectId || 0, version: o.version || 0, width: o.bitmap.width, height: o.bitmap.height, indices: o.bitmap.indices, flags: o.flags || 0xc0 }));
    }
  }
  segs.push(buildEnd());
  return cat(segs);
}

/** 生成一张矩形色块位图（调色板索引），用于测试与样本。 */
export function makeBars(width, height, bars) {
  const indices = new Uint8Array(width * height);
  for (const b of bars) {
    const color = b.color & 0xff;
    for (let y = Math.max(0, b.y); y < Math.min(height, b.y + b.h); y++) {
      for (let x = Math.max(0, b.x); x < Math.min(width, b.x + b.w); x++) indices[y * width + x] = color;
    }
  }
  return { width, height, indices };
}

// 常用调色板（YCrCb 8bit + alpha）
export const PALETTE_BASIC = [
  { id: 0, y: 16, cr: 128, cb: 128, alpha: 0 },     // 透明
  { id: 1, y: 235, cr: 128, cb: 128, alpha: 255 },  // 白
  { id: 2, y: 207, cr: 162, cb: 47, alpha: 255 },   // 黄
  { id: 3, y: 16, cr: 128, cb: 128, alpha: 255 },   // 黑
  { id: 4, y: 180, cr: 60, cb: 150, alpha: 255 },   // 青绿
];
