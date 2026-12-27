// 原声截取（「让影视角色当发音老师」）：从正在播放的视频里截取真实音频区间，
// 按音量能量自动收紧首尾静音（修正不精确的字幕时间）后存进笔记。
// - 标准音质：16kHz 单声道 16-bit WAV（约 32KB/秒），以 3× 倍速抓取 PCM 再还原，速度约快 3 倍
// - 高音质：保留原采样率（通常 44.1/48kHz）与立体声，PCM 无损直录 16-bit WAV（约 176–192KB/秒）
// 纯函数（包络 / 静音检测 / 选区纠错 / 重采样 / WAV 编码 / 规整）可在 Node 里直接测试；captureVideoAudio 需要浏览器环境。

export const AUDIO_DEFAULT_PAD = 3.3;      // 无字幕时间轴时：默认选区 = 当前时间前后各 3.3 秒
export const AUDIO_WINDOW_SEC = 30;        // 调整窗口：当前时间前后各 30 秒
export const AUDIO_MAX_CLIP_SEC = 30;      // 单条原声最长 30 秒
export const AUDIO_MIN_CLIP_SEC = 0.3;
export const AUDIO_TARGET_RATE = 16000;    // 标准音质 WAV：16kHz 单声道（语音足够清晰，体积小）
export const AUDIO_STANDARD_SPEED = 3;     // 标准音质的快速抓取倍率（播放器静音、音高补偿后还原时间轴）
// Web Audio / MediaElementSource 存在约 0.1s 的输出管线延迟：多录一点尾巴，并在时间轴换算时补偿，
// 避免自动纠错取不到真实尾音、或片段起止时间整体后移。
export const AUDIO_CAPTURE_LATENCY = 0.16;
export const AUDIO_CLIP_MIME = 'audio/wav';
export const AUDIO_CLIP_MAX_CHARS = 12 * 1024 * 1024; // 单个 data URL 上限（16k 单声道约 2 分钟；48k 立体声约 32 秒内）
export const AUDIO_CLIP_LIMIT = 6;         // 一条笔记最多保留几段原声
export const AUDIO_QUALITIES = ['standard', 'high'];

export function normalizeAudioQuality(value) {
  return value === 'high' ? 'high' : 'standard';
}

/** 原声相关偏好：autoSaveToNotes = 生成笔记时自动截取并保存本帧原声；autoTrim = 截取时自动收紧静音（纠错）；quality = standard / high。 */
export function normalizeAudioPrefs(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  return {
    autoSaveToNotes: r.autoSaveToNotes !== false,
    autoTrim: r.autoTrim !== false,
    quality: normalizeAudioQuality(r.quality),
  };
}

/** m:ss.t（用于选区标签） */
export function formatAudioClock(value) {
  const v = Math.max(0, Number(value) || 0);
  const m = Math.floor(v / 60);
  const s = Math.floor(v % 60);
  const t = Math.floor((v - Math.floor(v)) * 10);
  return `${m}:${String(s).padStart(2, '0')}.${t}`;
}

/** 把选区收进 [0, duration]，并保证长度在 [最小, 最大] 秒之间。 */
export function clampAudioRange(start, end, duration = 0, { maxLen = AUDIO_MAX_CLIP_SEC, minLen = AUDIO_MIN_CLIP_SEC } = {}) {
  const dur = Number.isFinite(duration) && duration > 0 ? duration : 0;
  let s = Number(start); let e = Number(end);
  if (!Number.isFinite(s)) s = 0;
  if (!Number.isFinite(e)) e = 0;
  s = Math.max(0, s); e = Math.max(0, e);
  if (dur > 0) { s = Math.min(s, dur); e = Math.min(e, dur); }
  if (e < s) { const t = s; s = e; e = t; }
  if (e - s > maxLen) e = s + maxLen;
  if (e - s < minLen) {
    e = s + minLen;
    if (dur > 0 && e > dur) { e = dur; s = Math.max(0, e - minLen); }
  }
  return { start: Math.round(s * 100) / 100, end: Math.round(e * 100) / 100 };
}

/** 25ms 一帧的 RMS 包络。 */
export function computeEnvelope(samples, sampleRate, frameMs = 25) {
  const data = samples || [];
  const rate = Number(sampleRate) || 0;
  const frame = Math.max(1, Math.round(rate * (frameMs / 1000)));
  if (!data.length || rate <= 0) return new Float32Array(0);
  // 静音可以直接按功率求和，不需要逐帧开方
  const sumSq = new Float32Array(data.length);
  let acc = 0;
  for (let i = 0; i < data.length; i += 1) { acc += data[i] * data[i]; sumSq[i] = acc; }
  const n = Math.ceil(data.length / frame);
  const env = new Float32Array(n);
  for (let f = 0; f < n; f += 1) {
    const a = f * frame; const b = Math.min(data.length, a + frame);
    let power = sumSq[b - 1] - (a > 0 ? sumSq[a - 1] : 0);
    if (!(power >= 0)) power = 0;
    env[f] = Math.sqrt(power / Math.max(1, b - a));
  }
  return env;
}

/**
 * 从 RMS 包络里找「有人声」的连续段（静音阈值 = max(峰值 × ratio, floor)；间隔小于 mergeGapMs 的短停顿合并，太短的段丢弃）。
 * @returns {{start:number,end:number}[]} 单位：秒（相对传入包络的起点）
 */
export function detectVoiceRuns(envelope, frameMs = 25, { ratio = 0.12, floor = 0.005, minMs = 90, mergeGapMs = 420 } = {}) {
  const env = envelope || [];
  let peak = 0;
  for (let i = 0; i < env.length; i += 1) if (env[i] > peak) peak = env[i];
  if (peak <= 0 || peak < floor) return [];
  const thr = Math.max(peak * ratio, floor);
  const ms = frameMs;
  const raw = [];
  let start = -1;
  for (let i = 0; i < env.length; i += 1) {
    const on = env[i] >= thr;
    if (on && start < 0) start = i;
    if (!on && start >= 0) { raw.push([start, i]); start = -1; }
  }
  if (start >= 0) raw.push([start, env.length]);
  const merged = [];
  for (const [a, b] of raw) {
    const last = merged[merged.length - 1];
    if (last && (a - last[1]) * ms < mergeGapMs) last[1] = b;
    else merged.push([a, b]);
  }
  return merged
    .filter(([a, b]) => (b - a) * ms >= minMs)
    .map(([a, b]) => ({ start: (a * ms) / 1000, end: (b * ms) / 1000 }));
}

/**
 * 纠错：在检测到的有声段里，取与「请求区间」相交（或相距不超过 tolerance 秒）的那些段的整体范围，前后各留一点气口。
 * 字幕起点偏晚 / 终点偏早（截掉了尾音）时，会自动向真实发声位置扩展；完全没人声时返回 null。
 * @returns {{start:number,end:number}|null} 单位：秒（与 runs 同一坐标系）
 */
export function chooseVoiceSpan(runs, reqStart, reqEnd, { tolerance = 0.4, padStart = 0.08, padEnd = 0.1 } = {}) {
  if (!Array.isArray(runs) || !runs.length) return null;
  const a = Number(reqStart); const b = Number(reqEnd);
  const hit = runs.filter((r) => r && r.end > a - tolerance && r.start < b + tolerance);
  if (!hit.length) return null;
  const start = Math.min(...hit.map((r) => r.start));
  const end = Math.max(...hit.map((r) => r.end));
  return { start: Math.max(0, start - padStart), end: end + padEnd };
}

/** 多声道 → 单声道（等权平均）。 */
export function mixToMono(audioBuffer) {
  const n = audioBuffer.length;
  const out = new Float32Array(n);
  const chs = audioBuffer.numberOfChannels || 1;
  for (let c = 0; c < chs; c += 1) {
    const ch = audioBuffer.getChannelData(c);
    for (let i = 0; i < n; i += 1) out[i] += ch[i];
  }
  if (chs > 1) for (let i = 0; i < n; i += 1) out[i] /= chs;
  return out;
}

/** 重采样（下采样用区间平均抑制混叠；上采样用线性插值）。 */
export function resample(samples, fromRate, toRate) {
  const src = samples || [];
  const fr = Number(fromRate) || 0; const tr = Number(toRate) || 0;
  if (!src.length || fr <= 0 || tr <= 0) return new Float32Array(0);
  if (fr === tr) return Float32Array.from(src);
  const ratio = fr / tr;
  const outLen = Math.max(1, Math.floor(src.length / ratio));
  const out = new Float32Array(outLen);
  if (ratio >= 1) {
    for (let i = 0; i < outLen; i += 1) {
      const a = Math.floor(i * ratio);
      const b = Math.min(src.length, Math.max(a + 1, Math.floor((i + 1) * ratio)));
      let sum = 0;
      for (let j = a; j < b; j += 1) sum += src[j];
      out[i] = sum / (b - a);
    }
  } else {
    for (let i = 0; i < outLen; i += 1) {
      const x = i * ratio;
      const a = Math.floor(x);
      const b = Math.min(src.length - 1, a + 1);
      const f = x - a;
      out[i] = src[a] * (1 - f) + (src[b] || 0) * f;
    }
  }
  return out;
}

/** 首尾淡入淡出（毫秒级），避免截取边缘出现「啪」声。 */
export function applyFade(samples, sampleRate, fadeSec = 0.008) {
  const n = samples.length;
  const k = Math.min(Math.floor(n / 2), Math.max(1, Math.round(sampleRate * fadeSec)));
  for (let i = 0; i < k; i += 1) {
    const g = i / k;
    samples[i] *= g;
    samples[n - 1 - i] *= g;
  }
  return samples;
}

/** 多声道（1–2 声道）16-bit PCM WAV 编码（44 字节头 + 交错数据）。 */
export function encodeWavPcm16Multi(channels, sampleRate) {
  const chs = (Array.isArray(channels) && channels.length ? channels : [new Float32Array(0)]).slice(0, 2);
  const count = chs.length;
  const n = chs[0]?.length || 0;
  const dataSize = n * count * 2;
  const buf = new ArrayBuffer(44 + dataSize);
  const dv = new DataView(buf);
  const writeStr = (off, s) => { for (let i = 0; i < s.length; i += 1) dv.setUint8(off + i, s.charCodeAt(i)); };
  writeStr(0, 'RIFF');
  dv.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true); // PCM
  dv.setUint16(22, count, true);
  dv.setUint32(24, sampleRate, true);
  dv.setUint32(28, sampleRate * count * 2, true);
  dv.setUint16(32, count * 2, true);
  dv.setUint16(34, 16, true);
  writeStr(36, 'data');
  dv.setUint32(40, dataSize, true);
  let off = 44;
  const clampS = (v) => Math.max(-1, Math.min(1, v || 0));
  for (let i = 0; i < n; i += 1) {
    for (let c = 0; c < count; c += 1) {
      const s = clampS(chs[c]?.[i]);
      dv.setInt16(off, s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff), true);
      off += 2;
    }
  }
  return buf;
}

/** 单声道 16-bit PCM WAV 编码（44 字节头 + 数据）。 */
export function encodeWavPcm16(samples, sampleRate) {
  return encodeWavPcm16Multi([samples], sampleRate);
}

/** 读取 WAV（16-bit PCM）信息：用于测试与校验 ｜ 返回 null 表示不是合法 WAV。 */
export function readWavInfo(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  if (u8.length < 44) return null;
  const tag = (o) => String.fromCharCode(u8[o], u8[o + 1], u8[o + 2], u8[o + 3]);
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE' || tag(12) !== 'fmt ' || tag(36) !== 'data') return null;
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const channels = dv.getUint16(22, true);
  const sampleRate = dv.getUint32(24, true);
  const bits = dv.getUint16(34, true);
  const dataSize = dv.getUint32(40, true);
  const frames = dataSize / (channels * (bits / 8));
  return { channels, sampleRate, bits, dataSize, frames, duration: frames / sampleRate };
}

export function bytesToBase64(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  let bin = '';
  const CH = 0x8000;
  for (let i = 0; i < u8.length; i += CH) bin += String.fromCharCode.apply(null, u8.subarray(i, i + CH));
  return typeof btoa === 'function' ? btoa(bin) : Buffer.from(u8).toString('base64');
}

/** 波形预览条（0–1）：每段 RMS，按峰值归一。 */
export function waveformBars(samples, count = 44) {
  const n = Math.max(4, Number(count) || 44);
  const src = samples || [];
  if (!src.length) return new Array(n).fill(0);
  const out = new Array(n);
  let peak = 0;
  for (let i = 0; i < n; i += 1) {
    const a = Math.floor((i * src.length) / n);
    const b = Math.max(a + 1, Math.floor(((i + 1) * src.length) / n));
    let sum = 0;
    for (let j = a; j < b && j < src.length; j += 1) sum += src[j] * src[j];
    const rms = Math.sqrt(sum / Math.max(1, b - a));
    out[i] = rms;
    if (rms > peak) peak = rms;
  }
  return out.map((v) => Math.round(Math.min(1, peak > 0 ? v / peak : 0) * 1000) / 1000);
}

/** 规整一条笔记原声片段；不合法返回 null。 */
export function sanitizeAudioClip(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const dataUrl = typeof raw.dataUrl === 'string' ? raw.dataUrl.trim() : '';
  if (!/^data:audio\/(wav|webm|ogg|mp4|mpeg|mp3);base64,[A-Za-z0-9+/=]+$/.test(dataUrl)) return null;
  if (dataUrl.length > AUDIO_CLIP_MAX_CHARS) return null;
  const duration = Math.max(0, Math.min(600, Number(raw.duration) || 0));
  if (duration <= 0 && dataUrl.length < 200) return null;
  const start = Math.max(0, Number(raw.start) || 0);
  const end = Math.max(start, Number(raw.end) || start);
  const quality = normalizeAudioQuality(raw.quality);
  const rawRate = Math.round(Number(raw.sampleRate) || 0);
  const rawCh = Math.round(Number(raw.channels) || 0);
  return {
    id: String(raw.id || '').trim().slice(0, 64) || `clip_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    text: String(raw.text || '').replace(/\s+/g, ' ').trim().slice(0, 600),
    start: Math.round(start * 1000) / 1000,
    end: Math.round(end * 1000) / 1000,
    duration: Math.round(duration * 1000) / 1000,
    mime: /^data:(audio\/[a-z0-9.+-]+);/i.exec(dataUrl)?.[1]?.toLowerCase() || AUDIO_CLIP_MIME,
    dataUrl,
    source: raw.source === 'cue' ? 'cue' : (raw.source === 'manual' ? 'manual' : 'manual'),
    createdAt: Number(raw.createdAt) || Date.now(),
    quality,
    sampleRate: rawRate >= 8000 && rawRate <= 192000 ? rawRate : (quality === 'high' ? 48000 : AUDIO_TARGET_RATE),
    channels: rawCh >= 1 && rawCh <= 2 ? rawCh : (quality === 'high' ? 2 : 1),
  };
}

export function sanitizeAudioClips(list, limit = AUDIO_CLIP_LIMIT) {
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(list) ? list : []) {
    const clip = sanitizeAudioClip(raw);
    if (!clip || seen.has(clip.id)) continue;
    seen.add(clip.id);
    out.push(clip);
    if (out.length >= Math.max(1, Number(limit) || AUDIO_CLIP_LIMIT)) break;
  }
  return out;
}

export function isAudioCaptureSupported() {
  if (typeof window === 'undefined') return false;
  const Ctx = window.AudioContext || window.webkitAudioContext;
  return Boolean(Ctx);
}

// ============================================================
// 浏览器端：从视频元素截取真实音频
// ============================================================
let audioGraph = null;

function ensureAudioGraph(video) {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) throw new Error('当前环境不支持 Web Audio，无法截取原声');
  if (audioGraph && audioGraph.video === video) return audioGraph;
  const ctx = new Ctx();
  const source = ctx.createMediaElementSource(video);
  const monitor = ctx.createGain();
  monitor.gain.value = 1;
  source.connect(monitor);
  monitor.connect(ctx.destination);
  // 视频走了一次 Web Audio 图之后：元素的 volume / muted 仍然作用在源头（实测），监听增益只负责「截取时静音」
  audioGraph = { ctx, source, monitor, video, capturing: 0 };
  return audioGraph;
}

/** 主动让音频图恢复直连（页面卸载 / 视频元素更换时调用）。 */
export function resetAudioGraph() {
  if (!audioGraph) return;
  try { audioGraph.source.disconnect(); audioGraph.monitor.disconnect(); } catch { /* ignore */ }
  try { audioGraph.ctx.close(); } catch { /* ignore */ }
  audioGraph = null;
}

function seekAndWait(video, time) {
  return new Promise((resolve) => {
    const target = Math.max(0, Number(time) || 0);
    if (Math.abs((video.currentTime || 0) - target) < 0.02 && video.readyState >= 2) { resolve(); return; }
    let done = false;
    const finish = () => { if (done) return; done = true; video.removeEventListener('seeked', finish); clearTimeout(timer); resolve(); };
    const timer = setTimeout(finish, 2500);
    video.addEventListener('seeked', finish);
    try { video.currentTime = target; } catch { finish(); }
  });
}

function mixChannelArrays(channels) {
  const n = channels[0]?.length || 0;
  const out = new Float32Array(n);
  if (!channels.length) return out;
  for (const ch of channels) for (let i = 0; i < n; i += 1) out[i] += ch[i] || 0;
  if (channels.length > 1) for (let i = 0; i < n; i += 1) out[i] /= channels.length;
  return out;
}

/**
 * 截取 [start, end] 的原声：
 * 1) 用 Web Audio 脚本处理器直接抓 PCM（不再经过 MediaRecorder 压缩 + decodeAudioData 解码）；
 *    标准音质以 3× 倍速静音播放（关闭音高保持）后按有效采样率还原到 16kHz 单声道，速度约快 3 倍；
 *    高音质以原速抓取原始采样率与立体声（44.1/48kHz，无损 PCM）。
 * 2) 按能量包络自动收紧首尾静音（autoTrim）——字幕起点偏晚 / 终点偏早时向真实发声位置扩展；
 * 3) 编码为 16-bit PCM WAV data URL 返回（标准约 32KB/秒；高音质约 176–192KB/秒）。
 * 结束后把视频位置、播放状态与倍速还原。
 */
export async function captureVideoAudio(video, { start = 0, end = 0, autoTrim = true, margin = 0.9, quality = 'standard', speed = null, onProgress = null, debug = false } = {}) {
  if (!video) throw new Error('没有可用的视频');
  const q = normalizeAudioQuality(quality);
  const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
  let s = Math.max(0, Number(start) || 0);
  let e = Number(end) || 0;
  if (duration > 0) e = Math.min(duration, e);
  if (e - s < AUDIO_MIN_CLIP_SEC) throw new Error('选区太短，请至少选择 0.3 秒');
  if (e - s > AUDIO_MAX_CLIP_SEC) { e = s + AUDIO_MAX_CLIP_SEC; if (duration > 0) e = Math.min(duration, e); }
  const g = ensureAudioGraph(video);
  if (g.capturing > 0) throw new Error('正在截取原声，请稍候');
  const ctx = g.ctx;
  if (typeof ctx.createScriptProcessor !== 'function') throw new Error('当前环境不支持快速原声截取');
  if (ctx.state === 'suspended') { try { await ctx.resume(); } catch { /* ignore */ } }
  const recStart = Math.max(0, s - margin);
  const recEnd = duration > 0 ? Math.min(duration, e + margin + AUDIO_CAPTURE_LATENCY) : e + margin + AUDIO_CAPTURE_LATENCY;
  const wasPaused = video.paused;
  const prevTime = video.currentTime || 0;
  const prevVolume = video.volume; const prevMuted = video.muted;
  const prevMonitor = g.monitor.gain.value;
  const prevRate = video.playbackRate || 1;
  const pitchProp = 'preservesPitch' in video ? 'preservesPitch' : ('webkitPreservesPitch' in video ? 'webkitPreservesPitch' : '');
  const prevPitch = pitchProp ? video[pitchProp] : undefined;
  // 高音质必须原速（保留完整频宽与立体声）；标准音质用 3× 倍速（没有音高开关的旧环境退回原速）
  let useSpeed = q === 'high' ? 1 : (Number.isFinite(Number(speed)) && Number(speed) >= 1 ? Math.min(4, Number(speed)) : AUDIO_STANDARD_SPEED);
  if (useSpeed > 1 && !pitchProp) useSpeed = 1;

  let processor;
  try { processor = ctx.createScriptProcessor(2048, 2, 2); }
  catch { try { processor = ctx.createScriptProcessor(2048, 1, 1); } catch { throw new Error('当前环境不支持原声截取'); } }
  const sink = ctx.createGain();
  sink.gain.value = 0;
  const chunks = [];
  let capturedChannels = 1;
  let stopTime = recEnd;
  g.capturing += 1;
  let aborted = false;
  let connected = false;
  try {
    g.monitor.gain.value = 0; // 截取期间静音监听（元素 volume 会作用到抓到的声音上，所以临时拉满）
    video.volume = 1; video.muted = false;
    if (useSpeed !== 1) {
      if (pitchProp) video[pitchProp] = false; // 允许倍速时改变音高，随后按有效采样率还原
      video.playbackRate = useSpeed;
    }
    await seekAndWait(video, recStart);
    processor.onaudioprocess = (ev) => {
      const input = ev.inputBuffer;
      const chs = Math.min(2, Math.max(1, input.numberOfChannels || 1));
      if (chs > capturedChannels) capturedChannels = chs;
      const copy = [];
      for (let c = 0; c < chs; c += 1) copy.push(new Float32Array(input.getChannelData(c)));
      chunks.push(copy);
    };
    g.source.connect(processor);
    processor.connect(sink);
    sink.connect(ctx.destination);
    connected = true;
    await video.play().catch(() => { throw new Error('无法播放视频，截取原声失败'); });
    await new Promise((resolve, reject) => {
      let done = false;
      const finish = () => {
        if (done) return; done = true;
        stopTime = Math.max(recStart, Number(video.currentTime) || recEnd);
        if (duration > 0) stopTime = Math.min(duration, stopTime);
        video.removeEventListener('ended', finish); video.removeEventListener('error', onErr); clearInterval(watch); resolve();
      };
      const onErr = () => {
        if (done) return; done = true;
        stopTime = Math.max(recStart, Number(video.currentTime) || recStart);
        video.removeEventListener('ended', finish); video.removeEventListener('error', onErr); clearInterval(watch);
        reject(new Error('视频播放出错，无法截取原声'));
      };
      video.addEventListener('ended', finish);
      video.addEventListener('error', onErr);
      const t0 = performance.now();
      const limitMs = ((recEnd - recStart) / useSpeed + 6) * 1000;
      const watch = setInterval(() => {
        const t = Number(video.currentTime) || 0;
        const actualEnd = Math.min(recEnd, t);
        if (onProgress) { try { onProgress(Math.max(0, Math.min(actualEnd - recStart, recEnd - recStart)), recEnd - recStart, { speed: useSpeed, quality: q }); } catch { /* ignore */ } }
        if (video.ended || t >= recEnd - 0.012 || performance.now() - t0 > limitMs) finish();
      }, 28);
    });
    try { video.pause(); } catch { /* ignore */ }
  } catch (err) {
    aborted = true;
    throw err;
  } finally {
    try { processor.onaudioprocess = null; } catch { /* ignore */ }
    if (connected) {
      try { g.source.disconnect(processor); } catch { /* ignore */ }
      try { processor.disconnect(); } catch { /* ignore */ }
      try { sink.disconnect(); } catch { /* ignore */ }
    }
    g.capturing = Math.max(0, g.capturing - 1);
    g.monitor.gain.value = prevMonitor;
    if (pitchProp) { try { video[pitchProp] = prevPitch; } catch { /* ignore */ } }
    try { video.playbackRate = prevRate; } catch { /* ignore */ }
    video.volume = prevVolume; video.muted = prevMuted;
    try { video.pause(); } catch { /* ignore */ }
    await seekAndWait(video, Math.min(prevTime, duration > 0 ? duration : prevTime));
    if (!wasPaused && !aborted) { try { await video.play(); } catch { /* ignore */ } }
  }

  // 合并抓到的 PCM 块，并按「倍速播放 → 有效采样率」还原原始时间轴
  const frames = chunks.reduce((sum, c) => sum + (c[0]?.length || 0), 0);
  if (!frames) throw new Error('没有录到声音，请检查视频是否有音轨');
  const chCount = Math.max(1, Math.min(2, capturedChannels));
  const channels = Array.from({ length: chCount }, () => new Float32Array(frames));
  let pos = 0;
  for (const chunk of chunks) {
    const n = chunk[0]?.length || 0;
    for (let c = 0; c < chCount; c += 1) channels[c].set(chunk[c] || chunk[0], pos);
    pos += n;
  }
  const ctxRate = ctx.sampleRate;
  const effectiveRate = ctxRate / useSpeed;
  const bufferDuration = frames / effectiveRate;
  const actualStop = Math.max(recStart, Math.min(duration > 0 ? duration : stopTime, stopTime || recEnd));
  const timelineStart = Math.max(0, actualStop - bufferDuration - AUDIO_CAPTURE_LATENCY);
  const relStart = Math.max(0, Math.min(bufferDuration, s - timelineStart));
  const relEnd = Math.max(relStart, Math.min(bufferDuration, e - timelineStart));
  const monoFull = chCount > 1 ? mixChannelArrays(channels) : channels[0];

  let cutStart = relStart; let cutEnd = relEnd; let trimmed = false;
  if (autoTrim) {
    const env = computeEnvelope(monoFull, effectiveRate, 25);
    const runs = detectVoiceRuns(env, 25);
    const span = chooseVoiceSpan(runs, relStart, relEnd);
    if (!span) throw new Error('这段范围里没有检测到人声，请调整选区再截取');
    cutStart = Math.max(0, span.start);
    cutEnd = Math.min(bufferDuration, span.end);
    if (cutEnd - cutStart > AUDIO_MAX_CLIP_SEC) cutEnd = cutStart + AUDIO_MAX_CLIP_SEC;
    trimmed = Math.abs(cutStart - relStart) > 0.02 || Math.abs(cutEnd - relEnd) > 0.02;
  }
  if (cutEnd - cutStart < 0.05) throw new Error('截取到的原声太短');
  const i0 = Math.max(0, Math.floor(cutStart * effectiveRate));
  const i1 = Math.min(frames, Math.max(i0 + 1, Math.floor(cutEnd * effectiveRate)));
  const waveform = monoFull.subarray(i0, i1);
  let dataUrl; let outFrames; let targetRate; let outChannels; let wavBytes;
  if (q === 'high') {
    targetRate = ctxRate;
    outChannels = channels.map((ch) => {
      const copy = Float32Array.from(ch.subarray(i0, i1));
      applyFade(copy, effectiveRate, 0.008);
      return copy;
    });
    outFrames = outChannels[0]?.length || 0;
    const wav = encodeWavPcm16Multi(outChannels, targetRate);
    wavBytes = wav.byteLength;
    dataUrl = `data:${AUDIO_CLIP_MIME};base64,${bytesToBase64(new Uint8Array(wav))}`;
  } else {
    targetRate = AUDIO_TARGET_RATE;
    const mono = resample(waveform, effectiveRate, AUDIO_TARGET_RATE);
    applyFade(mono, AUDIO_TARGET_RATE, 0.008);
    outChannels = [mono];
    outFrames = mono.length;
    const wav = encodeWavPcm16(mono, AUDIO_TARGET_RATE);
    wavBytes = wav.byteLength;
    dataUrl = `data:${AUDIO_CLIP_MIME};base64,${bytesToBase64(new Uint8Array(wav))}`;
  }
  return {
    dataUrl, mime: AUDIO_CLIP_MIME,
    duration: Math.round((outFrames / targetRate) * 1000) / 1000,
    start: Math.round(Math.min(duration || Infinity, timelineStart + cutStart) * 1000) / 1000,
    end: Math.round(Math.min(duration || Infinity, timelineStart + cutEnd) * 1000) / 1000,
    requested: { start: s, end: e },
    trimmed: Boolean(trimmed),
    autoTrimmed: Boolean(autoTrim && trimmed),
    quality: q,
    sampleRate: targetRate,
    channels: outChannels.length,
    captureSpeed: useSpeed,
    bars: waveformBars(waveform, 44),
    bytes: wavBytes,
    ...(debug ? { debug: { ctxRate, effectiveRate, bufferDuration, timelineStart, actualStop, stopTime, recStart, recEnd, relStart, relEnd, cutStart, cutEnd, frames, outputDuration: (cutEnd - cutStart) } } : {}),
  };
}
