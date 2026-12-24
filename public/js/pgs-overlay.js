// PGS 图形字幕叠加层：把解码出的 RGBA 帧按视频实际显示区域（含黑边、比例适配、全屏/沉浸）
// 贴到播放器画面上；只在「字幕显示集合切换」时解码与重绘，不额外起定时器，暂停/隐藏时不做任何解码。
import { PgsDecoder, getPgsDisplayInfo } from './pgs.js';

export class PgsOverlay {
  constructor({ canvas, video, stage }) {
    this.canvas = canvas;
    this.ctx = canvas ? canvas.getContext('2d') : null;
    this.video = video;
    this.stage = stage;
    this.sets = [];
    this.pts = [];
    this.meta = [];
    this.trackKey = '';
    this.label = '';
    this.loaded = false;
    this.visible = true;
    this.decoder = null;
    this.currentIndex = -1;
    this.frame = null;
    this.fc = null; // 离屏帧画布：既用于显示也用于 AI 截帧合成
    this.frameCount = 0;
    this._decodeErrors = 0;
    if (this.canvas) this.canvas.hidden = true;
    this._onResize = () => this._position();
    if (typeof ResizeObserver !== 'undefined' && stage) {
      this._ro = new ResizeObserver(this._onResize);
      this._ro.observe(stage);
    }
    window.addEventListener('resize', this._onResize);
    video?.addEventListener('loadedmetadata', this._onResize);
    video?.addEventListener('resize', this._onResize);
  }

  /** 载入一条 PGS 轨道的显示集合 [{ pts(ms), data }]；不会预先解码整部字幕。 */
  load({ displaySets, trackKey = '', label = '' }) {
    this.unload();
    const list = (displaySets || []).filter((d) => d && d.data && d.data.length).slice();
    list.sort((a, b) => a.pts - b.pts);
    this.sets = list;
    this.pts = list.map((d) => d.pts);
    this.trackKey = trackKey;
    this.label = label;
    this.meta = list.map((d) => {
      const info = getPgsDisplayInfo(d.data);
      return { reset: Boolean(info && (info.state === 0x80 || info.state === 0x40)) };
    });
    this.decoder = new PgsDecoder();
    this.currentIndex = -1;
    this.frame = null;
    this.frameCount = list.length;
    this.loaded = true;
    this._decodeErrors = 0;
  }

  /** 卸载并释放所有帧与解码状态（切换视频 / 切换到文本字幕时调用）。 */
  unload() {
    this.loaded = false;
    this.sets = [];
    this.pts = [];
    this.meta = [];
    this.trackKey = '';
    this.label = '';
    this.decoder = null;
    this.currentIndex = -1;
    this.frame = null;
    this._decodeErrors = 0;
    if (this.canvas) {
      this.canvas.hidden = true;
      try { this.ctx?.clearRect(0, 0, this.canvas.width, this.canvas.height); } catch { /* noop */ }
    }
    if (this.fc) {
      // 释放离屏画布占用的显存/位图内存
      this.fc.width = 0;
      this.fc.height = 0;
      this.fc = null;
    }
  }

  setVisible(visible) {
    const next = Boolean(visible);
    if (this.visible === next) return;
    this.visible = next;
    if (!next) {
      if (this.canvas) this.canvas.hidden = true;
      // 隐藏时丢掉解码状态：既不显示也不继续解码；再次显示时从最近的 Epoch / Acquisition 重放
      this.decoder?.reset();
      this.currentIndex = -1;
      this.frame = null;
      return;
    }
    if (this.loaded) this.update(this.video?.currentTime || 0, { force: true });
  }

  /** 根据当前播放时间更新图形字幕。只在显示集合变化时解码与重绘。 */
  update(timeSec, { force = false } = {}) {
    if (!this.loaded || !this.sets.length) return;
    if (!this.visible) {
      if (this.currentIndex !== -1 || this.frame) {
        this.currentIndex = -1;
        this.frame = null;
        this.decoder?.reset();
        if (this.canvas) this.canvas.hidden = true;
      }
      return;
    }
    const tMs = Math.max(0, Number(timeSec) || 0) * 1000 + 1; // 1ms 容差
    const pts = this.pts;
    let lo = 0, hi = pts.length - 1, idx = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (pts[mid] <= tMs) { idx = mid; lo = mid + 1; } else hi = mid - 1;
    }
    if (idx < 0) {
      if (this.currentIndex !== -1 || this.frame) {
        this.currentIndex = -1;
        this.frame = null;
        this.decoder?.reset();
        if (this.canvas) this.canvas.hidden = true;
      }
      return;
    }
    if (!force && idx === this.currentIndex) return;
    let frame = null;
    try {
      frame = this._decodeAt(idx, force);
    } catch (err) {
      if (this._decodeErrors < 3) console.warn('[FrameLingo] PGS 解码失败', err);
      this._decodeErrors += 1;
      frame = null;
    }
    this.currentIndex = idx;
    this.frame = frame || null;
    if (!this.frame) {
      if (this.canvas) this.canvas.hidden = true;
      return;
    }
    this._paint();
  }

  _decodeAt(idx, force) {
    let start;
    if (!force && this.decoder && this.currentIndex >= 0 && idx > this.currentIndex) {
      start = this.currentIndex + 1;
    } else {
      this.decoder = new PgsDecoder();
      let r = idx;
      while (r > 0 && !this.meta[r].reset) r -= 1;
      start = r;
    }
    for (let k = start; k <= idx; k++) {
      this.decoder.applyDisplaySet(this.sets[k].data);
    }
    return this.decoder.compose();
  }

  _paint() {
    const f = this.frame;
    if (!f || !this.visible || !this.ctx) {
      if (this.canvas) this.canvas.hidden = true;
      return;
    }
    const image = new ImageData(f.rgba, f.width, f.height);
    if (!this.fc) this.fc = document.createElement('canvas');
    if (this.fc.width !== f.width || this.fc.height !== f.height) {
      this.fc.width = f.width;
      this.fc.height = f.height;
    }
    this.fc.getContext('2d').putImageData(image, 0, 0);
    const c = this.canvas;
    if (c.width !== f.width || c.height !== f.height) {
      c.width = f.width;
      c.height = f.height;
    }
    this.ctx.clearRect(0, 0, f.width, f.height);
    this.ctx.drawImage(this.fc, 0, 0);
    c.hidden = false;
    this._position();
  }

  /** 把字幕画布对齐到视频实际显示区域（object-fit: contain 后的内容矩形）。 */
  _position() {
    const f = this.frame;
    const c = this.canvas;
    if (!f || !c || !this.visible || !this.stage) return;
    const sw = this.stage.clientWidth;
    const sh = this.stage.clientHeight;
    const vw = this.video?.videoWidth || 0;
    const vh = this.video?.videoHeight || 0;
    if (!sw || !sh || !vw || !vh) return;
    const scale = Math.min(sw / vw, sh / vh);
    const dw = vw * scale;
    const dh = vh * scale;
    const ox = (sw - dw) / 2;
    const oy = (sh - dh) / 2;
    const left = ox + (f.x / f.videoWidth) * dw;
    const top = oy + (f.y / f.videoHeight) * dh;
    const width = (f.width / f.videoWidth) * dw;
    const height = (f.height / f.videoHeight) * dh;
    c.style.left = `${left.toFixed(2)}px`;
    c.style.top = `${top.toFixed(2)}px`;
    c.style.width = `${width.toFixed(2)}px`;
    c.style.height = `${height.toFixed(2)}px`;
  }

  /**
   * 把当前图形字幕按比例合成到任意 2D 上下文（目标是完整视频帧，例如 AI 截帧画布）。
   * 返回是否实际绘制了内容。
   */
  drawInto(ctx, targetW, targetH) {
    const f = this.frame;
    if (!f || !this.visible || !this.fc) return false;
    const dx = (f.x / f.videoWidth) * targetW;
    const dy = (f.y / f.videoHeight) * targetH;
    const dw = (f.width / f.videoWidth) * targetW;
    const dh = (f.height / f.videoHeight) * targetH;
    ctx.drawImage(this.fc, dx, dy, dw, dh);
    return true;
  }

  dispose() {
    this.unload();
    try { this._ro?.disconnect(); } catch { /* noop */ }
    window.removeEventListener('resize', this._onResize);
    this.video?.removeEventListener('loadedmetadata', this._onResize);
    this.video?.removeEventListener('resize', this._onResize);
  }
}
