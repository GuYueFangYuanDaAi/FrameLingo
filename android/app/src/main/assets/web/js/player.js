// 本地视频播放核心：自定义控制条、时间轴、逐帧、截图
import { $, clamp, formatTime, icon, toast } from './util.js';
import { setNativeImmersive } from './bridge.js';

export const FRAME_STEP = 1 / 30;
const RATES = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

function mediaErrorMessage(video) {
  const code = video?.error?.code;
  if (code === 3) return '浏览器无法解码这个视频（格式或编码不受支持）';
  if (code === 4) return '浏览器不支持这个视频格式或编码';
  if (code === 2) return '读取视频时发生网络错误';
  return '视频加载失败';
}

export class Player {
  constructor({ onTime, onPlayState, onEnded, onError, getCueAt, onExpandSheet } = {}) {
    this.video = $('#video');
    this.shell = $('#video-shell');
    this.stage = $('#video-stage') || this.shell;
    this.workspace = $('#workspace');
    this.timeline = $('#timeline');
    this.el = {
      buffer: $('#tl-buffer'), played: $('#tl-played'), thumb: $('#tl-thumb'), markers: $('#tl-markers'),
      tooltip: $('#tl-tooltip'), tipTime: $('#tl-tip-time'), tipText: $('#tl-tip-text'),
      cur: $('#time-cur'), dur: $('#time-dur'), play: $('#btn-play'), stepBack: $('#btn-step-back'),
      stepFwd: $('#btn-step-fwd'), jumpBack: $('#btn-jump-back'), jumpFwd: $('#btn-jump-fwd'),
      mute: $('#btn-mute'), volume: $('#volume'), speed: $('#speed-select'),
      volControl: $('#vol-control'), volPop: $('#vol-pop'), volVal: $('#vol-pop-val'), mutePop: $('#btn-mute-pop'),
      fullscreen: $('#btn-fullscreen'), stagePlay: $('#stage-play'),
    };
    this.cb = { onTime, onPlayState, onEnded, onError, getCueAt, onExpandSheet };
    this.duration = 0;
    this.dragging = false;
    this.dragTime = 0;
    this.wasPlayingBeforeDrag = false;
    this.rafId = 0;
    this.idleTimer = 0;
    this.markerCues = [];
    this.markerOffset = 0;
    this.loadToken = 0;
    this.immersive = false;
    this.aspectRatio = 16 / 9;

    this.bindVideo();
    this.bindControls();
    this.bindTimeline();
    this.bindStageGestures();
    this.bindFullscreen();
    this.initPreferences();
    this.applyAspect(16, 9);
    this.updateBuffered();
    this.updateGeometry();

    if ('ResizeObserver' in window) {
      this.ro = new ResizeObserver(() => this.updateGeometry());
      this.ro.observe(this.stage);
      this.ro.observe(this.shell);
    }
    window.addEventListener('resize', () => this.updateGeometry());
  }

  // ---------- 加载 / 播放 ----------
  load(url) {
    const video = this.video;
    const token = ++this.loadToken;
    this.duration = 0;
    this.dragging = false;
    clearTimeout(this.tapTimer);
    this.tapState = null;
    this.gesture = null;
    this.seekBubble?.classList.remove('is-visible');
    this.stopLoop();
    this.shell.classList.remove('is-playing', 'is-paused', 'is-buffering', 'is-ended', 'is-idle');
    this.workspace.classList.remove('is-idle');
    this.shell.classList.add('is-loading', 'is-paused');
    this.el.played.style.width = '0%';
    this.el.buffer.style.width = '0%';
    this.el.thumb.style.left = '0%';
    this.el.cur.textContent = '00:00';
    this.el.dur.textContent = '00:00';
    this.updatePlayIcon(false);
    this.setTimeUI(0);
    this.el.markers.replaceChildren();

    return new Promise((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        clearTimeout(timer);
        video.removeEventListener('loadeddata', onLoaded);
        video.removeEventListener('error', onError);
      };
      const onLoaded = () => {
        if (settled || token !== this.loadToken) return;
        settled = true;
        cleanup();
        this.shell.classList.remove('is-loading');
        this.duration = Number.isFinite(video.duration) ? video.duration : 0;
        this.applyAspect(video.videoWidth, video.videoHeight);
        this.el.dur.textContent = formatTime(this.duration);
        this.updateRangeAria();
        this.updateGeometry();
        this.rebuildMarkers();
        this.updateBuffered();
        this.setTimeUI(video.currentTime || 0);
        this.emitTime();
        resolve({ duration: this.duration, width: video.videoWidth, height: video.videoHeight });
      };
      const onError = () => {
        if (settled || token !== this.loadToken) return;
        settled = true;
        cleanup();
        this.shell.classList.remove('is-loading');
        reject(new Error(mediaErrorMessage(video)));
      };
      const timer = setTimeout(() => {
        if (settled || token !== this.loadToken) return;
        settled = true;
        cleanup();
        this.shell.classList.remove('is-loading');
        reject(new Error('视频加载超时，文件可能损坏或编码不受支持'));
      }, 22000);
      video.addEventListener('loadeddata', onLoaded, { once: true });
      video.addEventListener('error', onError, { once: true });
      try {
        video.src = url;
        video.load();
      } catch (err) {
        if (!settled) {
          settled = true;
          cleanup();
          this.shell.classList.remove('is-loading');
          reject(new Error(mediaErrorMessage(video)));
        }
      }
    });
  }

  unload() {
    this.loadToken++;
    this.stopLoop();
    clearTimeout(this.idleTimer);
    try {
      this.video.pause();
      this.video.removeAttribute('src');
      this.video.load();
    } catch { /* noop */ }
    this.duration = 0;
    this.applyAspect(16, 9);
    this.shell.classList.remove('is-playing', 'is-buffering', 'is-ended', 'is-idle', 'is-loading');
    this.shell.classList.add('is-paused');
    this.workspace.classList.remove('is-idle');
    this.updatePlayIcon(false);
  }

  // 按视频真实宽高比调整播放器外框；竖屏视频用 is-tall 收窄居中，其它比例自适应铺满可用宽度。
  applyAspect(width, height) {
    let ar = 16 / 9;
    if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
      ar = clamp(width / height, 0.42, 3.1);
    }
    this.aspectRatio = ar;
    this.shell.style.setProperty('--ar', String(ar));
    this.shell.classList.toggle('is-tall', ar < 0.82);
    this.shell.classList.toggle('is-wide', ar > 1.95);
    if (this.workspace) requestAnimationFrame(() => this.updateGeometry());
  }

  play() {
    const v = this.video;
    if (!v.src) return Promise.resolve();
    if (v.ended || (this.duration && v.currentTime >= this.duration - 0.03)) {
      try { v.currentTime = 0; } catch { /* noop */ }
    }
    const p = v.play();
    if (p && typeof p.catch === 'function') {
      return p.catch((err) => {
        if (err?.name !== 'AbortError') this.cb.onError?.(new Error('无法开始播放，请再点一次播放按钮'));
      });
    }
    return Promise.resolve();
  }

  pause() {
    if (!this.video.paused) this.video.pause();
  }

  toggle() {
    if (this.video.paused) this.play(); else this.pause();
  }

  async seekTo(time, { play = false } = {}) {
    if (!this.video.src) return;
    const max = this.duration > 0 ? Math.max(0, this.duration - 0.02) : 0;
    const target = clamp(Number(time) || 0, 0, max);
    this.setTimeUI(target);
    await this.seekAndWait(target);
    if (play) this.play();
  }

  seekBy(delta) {
    this.seekTo(this.video.currentTime + delta);
  }

  async stepFrame(dir) {
    if (!this.video.src || !this.duration) return;
    this.pause();
    const base = this.video.currentTime;
    let target = base + dir * FRAME_STEP;
    if (dir < 0) target -= 0.001;
    target = clamp(target, 0, Math.max(0, this.duration - 0.02));
    await this.seekAndWait(target);
    await this.nextFrame();
    this.setTimeUI(this.video.currentTime);
    this.emitTime();
  }

  async seekAndWait(target) {
    const v = this.video;
    if (Math.abs(v.currentTime - target) < 0.001 && !v.seeking) return;
    await new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        v.removeEventListener('seeked', finish);
        resolve();
      };
      const timer = setTimeout(finish, 900);
      v.addEventListener('seeked', finish, { once: true });
      try { v.currentTime = target; } catch { finish(); }
    });
  }

  nextFrame() {
    return new Promise((resolve) => {
      if (typeof requestAnimationFrame !== 'function') { setTimeout(resolve, 16); return; }
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });
  }

  async captureFrame({ maxWidth = 1600, overlay = null } = {}) {
    const v = this.video;
    if (!v.src || !v.videoWidth || !v.videoHeight || v.readyState < 2) {
      throw new Error('画面尚未就绪，请稍等片刻再试');
    }
    await this.nextFrame();
    const longest = Math.max(v.videoWidth, v.videoHeight);
    const scale = Math.min(1, maxWidth / longest);
    const w = Math.max(2, Math.round(v.videoWidth * scale));
    const h = Math.max(2, Math.round(v.videoHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(v, 0, 0, w, h);
    // 位图字幕（PGS）等叠加层：按视频帧坐标系合成进截图，AI 就能直接读到画面上的字幕
    if (typeof overlay === 'function') {
      try { overlay(ctx, w, h); } catch (err) { console.warn('[FrameLingo] overlay composite failed', err); }
    }
    const dataUrl = canvas.toDataURL('image/jpeg', 0.9);
    return {
      dataUrl,
      width: w,
      height: h,
      naturalWidth: v.videoWidth,
      naturalHeight: v.videoHeight,
      time: v.currentTime,
    };
  }

  getTime() { return this.video.currentTime || 0; }
  isPlaying() { return !this.video.paused && !this.video.ended; }

  // ---------- 事件绑定 ----------
  bindVideo() {
    const v = this.video;
    const onPlay = () => {
      this.shell.classList.remove('is-paused', 'is-ended');
      this.shell.classList.add('is-playing');
      this.updatePlayIcon(true);
      this.startLoop();
      this.resetIdle();
      this.cb.onPlayState?.(true);
    };
    const onPause = () => {
      this.shell.classList.remove('is-playing');
      this.shell.classList.add('is-paused');
      this.updatePlayIcon(false);
      this.stopLoop();
      this.workspace.classList.remove('is-idle');
      clearTimeout(this.idleTimer);
      this.setTimeUI(v.currentTime || 0);
      this.emitTime();
      this.cb.onPlayState?.(false);
    };
    v.addEventListener('play', onPlay);
    v.addEventListener('pause', onPause);
    v.addEventListener('ended', () => {
      this.shell.classList.add('is-ended', 'is-paused');
      this.shell.classList.remove('is-playing');
      this.workspace.classList.remove('is-idle');
      this.updatePlayIcon(false);
      this.stopLoop();
      this.cb.onEnded?.();
    });
    v.addEventListener('waiting', () => { if (!v.paused) this.shell.classList.add('is-buffering'); });
    v.addEventListener('playing', () => {
      this.shell.classList.remove('is-buffering', 'is-loading');
      if (!this.shell.classList.contains('is-playing')) {
        this.shell.classList.remove('is-paused', 'is-ended');
        this.shell.classList.add('is-playing');
        this.updatePlayIcon(true);
        this.startLoop();
      }
    });
    v.addEventListener('canplay', () => this.shell.classList.remove('is-buffering'));
    v.addEventListener('seeked', () => {
      if (!this.dragging) {
        this.setTimeUI(v.currentTime || 0);
        this.emitTime();
      }
    });
    v.addEventListener('timeupdate', () => { if (!this.dragging && v.paused) { this.setTimeUI(v.currentTime || 0); this.emitTime(); } });
    v.addEventListener('durationchange', () => {
      if (Number.isFinite(v.duration)) {
        this.duration = v.duration;
        this.el.dur.textContent = formatTime(this.duration);
        this.rebuildMarkers();
        this.updateBuffered();
      }
    });
    v.addEventListener('progress', () => this.updateBuffered());
    v.addEventListener('seekable', () => this.updateBuffered());
    v.addEventListener('volumechange', () => this.onVolumeChange());
    v.addEventListener('ratechange', () => { this.el.speed.value = String(RATES.includes(v.playbackRate) ? v.playbackRate : 1); });
    v.addEventListener('click', () => {
      // 竖屏（Sheet 模式）由手势接管：单击显隐控件、双击左右半区 ±5 秒；横屏 / 桌面仍是点击播放暂停
      if (this.dragging || this.isSheetMode()) return;
      this.toggle();
    });
    v.addEventListener('error', () => {
      if (this.loadToken && !this.shell.classList.contains('is-loading') && v.error) {
        this.cb.onError?.(new Error(mediaErrorMessage(v)));
      }
    });
  }

  bindControls() {
    const e = this.el;
    e.play.addEventListener('click', () => this.toggle());
    e.stagePlay.addEventListener('click', () => this.play());
    e.stepBack.addEventListener('click', () => this.stepFrame(-1));
    e.stepFwd.addEventListener('click', () => this.stepFrame(1));
    e.jumpBack?.addEventListener('click', () => this.seekBy(-5));
    e.jumpFwd?.addEventListener('click', () => this.seekBy(5));
    e.mute.addEventListener('click', () => {
      // 窄播放器（紧凑单行）：喇叭按钮先展开竖直音量栏；宽屏保持直接静音
      if (this.isCompactVolume()) this.setVolumePop(!this.el.volControl.classList.contains('is-vol-open'));
      else this.toggleMute();
    });
    e.mutePop?.addEventListener('click', () => this.toggleMute());
    e.volume.addEventListener('input', () => {
      const val = clamp(Number(e.volume.value) || 0, 0, 1);
      this.video.volume = val;
      this.video.muted = val === 0;
      try { localStorage.setItem('fl.volume.v1', String(val)); } catch { /* noop */ }
    });
    document.addEventListener('pointerdown', (ev) => {
      if (!this.el.volControl?.classList.contains('is-vol-open')) return;
      if (this.el.volControl.contains(ev.target)) return;
      this.closeVolumePop();
    });
    if (typeof ResizeObserver === 'function' && this.el.volControl) {
      this.volObserver = new ResizeObserver(() => this.syncVolumeMode());
      this.volObserver.observe(this.el.volControl);
    }
    e.speed.addEventListener('change', () => {
      const r = Number(e.speed.value) || 1;
      this.video.playbackRate = r;
      try { localStorage.setItem('fl.rate.v1', String(r)); } catch { /* noop */ }
    });
    e.fullscreen.addEventListener('click', () => this.toggleFullscreen());
    this.shell.addEventListener('dblclick', (ev) => {
      if (ev.target === this.video && !this.isSheetMode()) this.toggleFullscreen();
    });
  }

  initPreferences() {
    try {
      const vol = Number(localStorage.getItem('fl.volume.v1'));
      if (Number.isFinite(vol) && localStorage.getItem('fl.volume.v1') !== null) {
        const v = clamp(vol, 0, 1);
        this.video.volume = v;
        this.video.muted = v === 0;
      }
      const rate = Number(localStorage.getItem('fl.rate.v1'));
      if (RATES.includes(rate)) this.video.playbackRate = rate;
    } catch { /* noop */ }
    this.el.volume.value = String(this.video.muted ? 0 : this.video.volume);
    this.el.speed.value = String(RATES.includes(this.video.playbackRate) ? this.video.playbackRate : 1);
    this.syncVolumeMode();
    this.onVolumeChange();
  }

  /** 紧凑音量模式：播放器容器变窄时（CSS 容器查询）显示单喇叭 + 竖直音量浮层。 */
  isCompactVolume() {
    return Boolean(this.el.volPop && getComputedStyle(this.el.volPop).position === 'absolute');
  }

  isVolumePopOpen() {
    return Boolean(this.el.volControl?.classList.contains('is-vol-open'));
  }

  setVolumePop(open) {
    const on = Boolean(open) && this.isCompactVolume();
    this.el.volControl?.classList.toggle('is-vol-open', on);
    this.el.mute?.setAttribute('aria-expanded', String(on));
    if (on) this.syncVolumeMode();
  }

  closeVolumePop() {
    this.setVolumePop(false);
  }

  syncVolumeMode() {
    const compact = this.isCompactVolume();
    if (!compact) this.el.volControl?.classList.remove('is-vol-open');
    this.el.mute?.setAttribute('aria-haspopup', String(compact));
    if (!compact) this.el.mute?.setAttribute('aria-expanded', 'false');
    this.onVolumeChange();
  }

  toggleMute() {
    this.video.muted = !this.video.muted;
    if (!this.video.muted && this.video.volume === 0) this.video.volume = 0.6;
  }

  onVolumeChange() {
    const v = this.video;
    const muted = v.muted || v.volume === 0;
    const compact = this.isCompactVolume();
    const pct = `${Math.round((v.muted ? 0 : v.volume) * 100)}%`;
    this.el.mute.innerHTML = icon(muted ? 'mute' : 'volume');
    this.el.mute.setAttribute('aria-label', compact ? '音量' : (muted ? '取消静音' : '静音'));
    this.el.mute.title = compact ? '音量' : (muted ? '取消静音 (M)' : '静音 (M)');
    this.el.volume.value = String(v.muted ? 0 : v.volume);
    this.el.volume.style.setProperty('--vol', pct);
    if (this.el.volVal) this.el.volVal.textContent = pct;
    if (this.el.mutePop) {
      const label = muted ? '取消静音' : '静音';
      this.el.mutePop.textContent = label;
      this.el.mutePop.setAttribute('aria-label', label);
      this.el.mutePop.title = label;
    }
  }

  updatePlayIcon(playing) {
    this.el.play.innerHTML = icon(playing ? 'pause' : 'play');
    this.el.play.setAttribute('aria-label', playing ? '暂停' : '播放');
    this.el.stagePlay.innerHTML = icon(playing ? 'pause' : (this.shell.classList.contains('is-ended') ? 'replay' : 'play'));
  }

  // ---------- 时间轴 ----------
  bindTimeline() {
    const tl = this.timeline;
    const fromEvent = (ev) => {
      const rect = tl.getBoundingClientRect();
      const ratio = clamp((ev.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
      return { ratio, time: ratio * this.duration };
    };
    tl.addEventListener('pointerdown', (ev) => {
      if (!this.duration || (ev.pointerType === 'mouse' && ev.button !== 0)) return;
      this.dragging = true;
      this.wasPlayingBeforeDrag = !this.video.paused;
      if (this.wasPlayingBeforeDrag) this.video.pause();
      tl.classList.add('is-dragging');
      try { tl.setPointerCapture(ev.pointerId); } catch { /* noop */ }
      const { ratio, time } = fromEvent(ev);
      this.dragTime = time;
      this.setTimeUI(time);
      this.showTooltip(ratio, time);
      this.resetIdle();
      ev.preventDefault();
    });
    tl.addEventListener('pointermove', (ev) => {
      if (!this.duration) return;
      const { ratio, time } = fromEvent(ev);
      if (this.dragging) {
        this.dragTime = time;
        this.setTimeUI(time);
        this.showTooltip(ratio, time);
      } else {
        this.showTooltip(ratio, time);
      }
    });
    const finish = (ev) => {
      if (!this.dragging) return;
      this.dragging = false;
      tl.classList.remove('is-dragging');
      try { tl.releasePointerCapture(ev.pointerId); } catch { /* noop */ }
      const target = clamp(this.dragTime, 0, Math.max(0, this.duration - 0.02));
      this.seekTo(target, { play: this.wasPlayingBeforeDrag && target < (this.duration || 0) - 0.05 });
      if (!this.wasPlayingBeforeDrag) this.resetIdle();
    };
    tl.addEventListener('pointerup', finish);
    tl.addEventListener('pointercancel', finish);
    tl.addEventListener('pointerleave', () => {
      if (!this.dragging) this.el.tooltip.classList.remove('is-visible');
    });
    tl.addEventListener('pointerenter', () => { if (this.duration) this.resetIdle(); });
    tl.addEventListener('keydown', (ev) => {
      if (!this.duration) return;
      if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') {
        ev.preventDefault();
        ev.stopPropagation();
        const step = ev.shiftKey ? 1 : 5;
        this.seekBy(ev.key === 'ArrowRight' ? step : -step);
      } else if (ev.key === 'Home') { ev.preventDefault(); this.seekTo(0); }
      else if (ev.key === 'End') { ev.preventDefault(); this.seekTo(Math.max(0, this.duration - 0.1)); }
    });
  }

  showTooltip(ratio, time) {
    const tip = this.el.tooltip;
    const tl = this.timeline;
    const rect = tl.getBoundingClientRect();
    this.el.tipTime.textContent = `${formatTime(time)} / ${formatTime(this.duration)}`;
    const cue = this.cb.getCueAt?.(time);
    if (cue) {
      this.el.tipText.textContent = cue.text.length > 34 ? `${cue.text.slice(0, 33)}…` : cue.text;
      this.el.tipText.hidden = false;
    } else {
      this.el.tipText.hidden = true;
    }
    tip.classList.add('is-visible');
    const rawX = ratio * rect.width;
    const half = tip.offsetWidth / 2;
    const x = clamp(rawX, half, Math.max(half, rect.width - half));
    tip.style.left = `${x}px`;
  }

  setTimeUI(time) {
    const t = clamp(Number(time) || 0, 0, this.duration || 0);
    const ratio = this.duration > 0 ? clamp(t / this.duration, 0, 1) : 0;
    const pct = `${(ratio * 100).toFixed(3)}%`;
    this.el.played.style.width = pct;
    this.el.thumb.style.left = pct;
    this.el.cur.textContent = formatTime(t);
    this.timeline.setAttribute('aria-valuenow', String(Math.round(t)));
    this.timeline.setAttribute('aria-valuetext', `${formatTime(t)}，共 ${formatTime(this.duration)}`);
  }

  updateBuffered() {
    const v = this.video;
    let end = 0;
    try {
      for (let i = 0; i < v.buffered.length; i++) {
        if (v.buffered.start(i) <= (v.currentTime || 0) + 0.5) end = Math.max(end, v.buffered.end(i));
      }
    } catch { /* noop */ }
    const pct = this.duration > 0 ? clamp(end / this.duration, 0, 1) * 100 : 0;
    this.el.buffer.style.width = `${pct.toFixed(2)}%`;
  }

  updateRangeAria() {
    this.timeline.setAttribute('aria-valuemin', '0');
    this.timeline.setAttribute('aria-valuemax', String(Math.round(this.duration)));
  }

  // ---------- 字幕标记 ----------
  setMarkerCues(cues = [], offset = 0) {
    this.markerCues = Array.isArray(cues) ? cues : [];
    this.markerOffset = offset || 0;
    this.rebuildMarkers();
  }

  rebuildMarkers() {
    const host = this.el.markers;
    host.replaceChildren();
    if (!this.duration || !this.markerCues.length) return;
    const frag = document.createDocumentFragment();
    const list = this.markerCues.length > 500 ? this.markerCues.filter((_, i) => i % 2 === 0) : this.markerCues;
    for (const cue of list) {
      const s = cue.start + (this.markerOffset || 0);
      if (s < 0 || s > this.duration) continue;
      const i = document.createElement('i');
      i.className = 'tl-marker';
      i.style.left = `${((s / this.duration) * 100).toFixed(3)}%`;
      frag.appendChild(i);
    }
    host.appendChild(frag);
  }

  // ---------- 逐帧显示循环 ----------
  startLoop() {
    this.stopLoop();
    const tick = () => {
      if (this.video.paused) return;
      if (!this.dragging) this.setTimeUI(this.video.currentTime);
      this.emitTime();
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  stopLoop() {
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.rafId = 0;
  }

  emitTime() {
    this.cb.onTime?.(this.video.currentTime || 0);
  }

  // ---------- 全屏（浏览器）与沉浸播放（Android 原生壳） ----------
  isFullscreenLike() {
    return document.fullscreenElement === this.workspace || this.immersive;
  }

  setImmersive(on) {
    const next = Boolean(on);
    if (this.immersive === next) return;
    this.immersive = next;
    this.workspace.classList.toggle('is-immersive', next);
    this.workspace.classList.toggle('is-fullscreen', next);
    this.workspace.classList.remove('is-ui-hidden');
    this.el.fullscreen.innerHTML = icon(next ? 'exitFullscreen' : 'fullscreen');
    this.el.fullscreen.setAttribute('aria-label', next ? '退出全屏' : '全屏');
    this.el.fullscreen.title = next ? '退出全屏 (F / 返回)' : '全屏 (F)';
    if (!next) this.workspace.classList.remove('is-idle');
    this.resetIdle();
    setTimeout(() => this.updateGeometry(), 60);
  }

  exitImmersive() {
    if (!this.immersive) return;
    setNativeImmersive(false);
    this.setImmersive(false);
  }

  bindFullscreen() {
    document.addEventListener('fullscreenchange', () => {
      const isFs = document.fullscreenElement === this.workspace;
      this.workspace.classList.toggle('is-fullscreen', isFs);
      this.workspace.classList.remove('is-ui-hidden');
      if (!isFs) {
        this.workspace.classList.remove('is-idle');
        clearTimeout(this.idleTimer);
      }
      this.el.fullscreen.innerHTML = icon(isFs ? 'exitFullscreen' : 'fullscreen');
      this.el.fullscreen.setAttribute('aria-label', isFs ? '退出全屏' : '全屏');
      this.resetIdle();
      setTimeout(() => this.updateGeometry(), 60);
    });
    const wake = () => this.resetIdle();
    this.workspace.addEventListener('pointermove', wake, { passive: true });
    this.workspace.addEventListener('pointerdown', wake, { passive: true });
    this.workspace.addEventListener('touchstart', wake, { passive: true });
  }

  resetIdle() {
    clearTimeout(this.idleTimer);
    this.workspace.classList.remove('is-idle');
    const immersive = this.isFullscreenLike();
    if (immersive && !this.video.paused && !this.dragging) {
      this.idleTimer = setTimeout(() => {
        if (this.isFullscreenLike() && !this.video.paused && !this.dragging) {
          this.workspace.classList.add('is-idle');
        }
      }, 2800);
    }
  }

  async toggleFullscreen() {
    if (this.immersive) {
      setNativeImmersive(false);
      this.setImmersive(false);
      return;
    }
    // Android WebView 不支持标准 Fullscreen API 时走原生沉浸模式
    if (typeof window.FrameLingoNative !== 'undefined' && window.FrameLingoNative) {
      if (setNativeImmersive(true)) this.setImmersive(true);
      return;
    }
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        if (!this.workspace.requestFullscreen) { toast('当前浏览器不支持全屏', { type: 'warn' }); return; }
        await this.workspace.requestFullscreen();
      }
    } catch (err) {
      if (err?.name !== 'AbortError') toast('无法进入全屏模式', { type: 'error' });
    }
  }

  // 根据视频内容在播放器画面（stage）里的实际显示区域，计算字幕/顶栏位置
  updateGeometry() {
    const shell = this.shell;
    const stage = this.stage;
    const v = this.video;
    const sw = stage.clientWidth;
    const sh = stage.clientHeight;
    if (!sw || !sh) return;
    let lbTop = 0, lbBottom = 0, dw = sw, dh = sh;
    if (v.videoWidth && v.videoHeight) {
      const scale = Math.min(sw / v.videoWidth, sh / v.videoHeight);
      dw = v.videoWidth * scale;
      dh = v.videoHeight * scale;
      lbTop = Math.max(0, (sh - dh) / 2);
      lbBottom = lbTop;
    }
    shell.style.setProperty('--lb-top', `${Math.round(lbTop)}px`);
    shell.style.setProperty('--lb-bottom', `${Math.round(lbBottom)}px`);
    shell.style.setProperty('--video-w', `${Math.round(dw)}px`);
    // 普通横屏：控制条在画面下方，字幕贴近画面底边；全屏/沉浸与竖屏 Sheet：控件叠在画面上，字幕让出控件高度
    const fullscreenLike = this.isFullscreenLike();
    const sheet = this.isSheetMode();
    const controlsPad = fullscreenLike ? (sw < 640 ? 146 : 92) : (sheet ? (sw >= 900 ? 112 : 92) : 16);
    shell.style.setProperty('--sub-bottom', `${Math.round(lbBottom + controlsPad)}px`);
    shell.style.setProperty('--sub-bottom-idle', `${Math.round(lbBottom + Math.max(22, dh * 0.045))}px`);
  }

  // ---------- 竖屏（Sheet）手势：单击显隐控件 / 双击左右半区 ±5 秒 / 水平拖动调进度 ----------
  isSheetMode() {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(orientation: portrait)').matches;
  }

  bindStageGestures() {
    const stage = this.stage;
    this.seekBubble = $('#seek-bubble');
    this.seekBubbleTime = $('#seek-bubble-time');
    this.seekBubbleCue = $('#seek-bubble-cue');
    this.gesture = null;
    this.tapState = null;
    this.tapTimer = 0;

    stage.addEventListener('pointerdown', (ev) => {
      if (!this.isSheetMode() || !this.video.src || this.duration <= 0) return;
      if (ev.pointerType === 'mouse' && ev.button !== 0) return;
      if (ev.target instanceof Element && ev.target.closest('button, .controls, #stage-play, #btn-mini-expand')) return;
      this.gesture = {
        id: ev.pointerId, x0: ev.clientX, y0: ev.clientY, t0: performance.now(),
        mode: 'pending', wasPlaying: !this.video.paused, startTime: this.getTime(), target: this.getTime(),
        rect: stage.getBoundingClientRect(),
      };
      this.resetIdle();
    });
    stage.addEventListener('pointermove', (ev) => {
      const g = this.gesture;
      if (!g || ev.pointerId !== g.id) return;
      const dx = ev.clientX - g.x0;
      const dy = ev.clientY - g.y0;
      if (g.mode === 'pending') {
        if (Math.abs(dx) > 22 && Math.abs(dx) > Math.abs(dy) * 1.25) {
          g.mode = 'seek';
          try { stage.setPointerCapture(ev.pointerId); } catch { /* noop */ }
          if (g.wasPlaying) this.video.pause();
          this.updateSeekDrag(g, dx);
        } else if (Math.abs(dy) > 18 && Math.abs(dy) > Math.abs(dx)) {
          g.mode = 'ignore'; // 垂直滑动不响应
        }
      } else if (g.mode === 'seek') {
        this.updateSeekDrag(g, dx);
      }
    });
    const finish = (ev, cancelled) => {
      const g = this.gesture;
      if (!g || ev.pointerId !== g.id) return;
      this.gesture = null;
      if (g.mode === 'seek') {
        try { stage.releasePointerCapture(ev.pointerId); } catch { /* noop */ }
        this.hideSeekBubble();
        if (!cancelled) {
          const target = clamp(g.target, 0, Math.max(0, this.duration - 0.02));
          this.seekTo(target, { play: g.wasPlaying && target < this.duration - 0.05 });
        } else {
          this.setTimeUI(this.getTime());
        }
        return;
      }
      if (cancelled || g.mode !== 'pending') return;
      if (performance.now() - g.t0 > 420) return;
      this.handleStageTap(ev, g);
    };
    stage.addEventListener('pointerup', (ev) => finish(ev, false));
    stage.addEventListener('pointercancel', (ev) => finish(ev, true));
  }

  updateSeekDrag(g, dx) {
    const width = Math.max(1, g.rect.width);
    const target = clamp(g.startTime + (dx / width) * this.duration, 0, Math.max(0, this.duration - 0.02));
    g.target = target;
    this.setTimeUI(target);
    if (this.seekBubble) {
      if (this.seekBubbleTime) this.seekBubbleTime.textContent = `${formatTime(target)} / ${formatTime(this.duration)}`;
      const cue = this.cb.getCueAt?.(target);
      if (this.seekBubbleCue) {
        if (cue) { this.seekBubbleCue.textContent = cue.text.length > 24 ? `${cue.text.slice(0, 23)}…` : cue.text; this.seekBubbleCue.hidden = false; }
        else this.seekBubbleCue.hidden = true;
      }
      this.seekBubble.classList.add('is-visible');
    }
  }

  hideSeekBubble() {
    this.seekBubble?.classList.remove('is-visible');
  }

  handleStageTap(ev, g) {
    const now = performance.now();
    const last = this.tapState;
    if (last && now - last.t < 300 && Math.abs(ev.clientX - last.x) < 72 && Math.abs(ev.clientY - last.y) < 72) {
      clearTimeout(this.tapTimer);
      this.tapState = null;
      this.doubleTapSeek(ev, g.rect);
      return;
    }
    this.tapState = { t: now, x: ev.clientX, y: ev.clientY };
    clearTimeout(this.tapTimer);
    this.tapTimer = setTimeout(() => { this.tapState = null; this.singleStageTap(); }, 290);
  }

  singleStageTap() {
    if (!this.isSheetMode()) return;
    if (this.isFullscreenLike()) { this.resetIdle(); return; } // 全屏 / 沉浸继续由 2.8 秒自动隐藏管理
    if (this.workspace.classList.contains('sheet-1')) { this.cb.onExpandSheet?.(); return; } // 迷你条：单击放大画面
    this.workspace.classList.toggle('is-ui-hidden');
  }

  doubleTapSeek(ev, rect) {
    const r = rect || this.stage.getBoundingClientRect();
    const side = ev.clientX - r.left < r.width / 2 ? -1 : 1;
    const delta = side * 5;
    this.seekBy(delta);
    // 涟漪反馈：落点处一枚扩散的圆形 + 「−5s / +5s」
    const el = document.createElement('span');
    el.className = 'tap-ripple';
    el.innerHTML = `<b>${delta < 0 ? '−5s' : '+5s'}</b>`;
    el.style.left = `${clamp(ev.clientX - r.left, 36, Math.max(36, r.width - 36))}px`;
    el.style.top = `${clamp(ev.clientY - r.top, 36, Math.max(36, r.height - 36))}px`;
    this.stage.appendChild(el);
    setTimeout(() => el.remove(), 720);
  }
}
