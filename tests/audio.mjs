// v1.5 原声听取测试：真实 Chromium + 本机 server.mjs + Mock 模型上游 + 带音轨的本地样本视频。
// 覆盖：原声纯函数（包络 / 有声段 / 纠错 / 重采样 / WAV）、有字幕时间轴原声循环（绝不调用机器音）、
// 选区面板（±30s 窗口 / 滑条 / 试听 / 实时截取 + 自动纠错修正过早结束的字幕）、生成笔记自动保存原声、
// 编辑器播放 / 循环洗脑 / 列表快捷播放 / 刷新持久化、设置开关与手动「存入笔记」、
// 无字幕默认前后 3.3 秒与静音报错、JSON / Markdown 导出与导入。
// 运行：node tests/audio.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { importPlaywright, findChromium } from '../scripts/browser-env.mjs';
import { startMockAI } from './mock-ai.mjs';
import * as AC from '../public/js/audio-clip.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SHOT_DIR = path.join(ROOT, 'tests', 'screenshots');
const FIX_DIR = path.join(ROOT, 'tests', 'fixtures', 'audio');
const SAMPLE_VIDEO = path.join(FIX_DIR, 'voice-sample.webm');
const SAMPLE_SRT = path.join(FIX_DIR, 'voice-sample.srt');
const TMP_DIR = path.join(os.tmpdir(), 'framelingo-audio');
const VERBOSE = process.env.AUDIO_VERBOSE === '1';
const log = (...args) => { if (VERBOSE) console.log('[audio]', ...args); };

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function waitForHttp(url, timeoutMs = 15000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const attempt = async () => {
      try {
        const res = await fetch(url);
        if (res.ok) { resolve(); return; }
      } catch { /* retry */ }
      if (Date.now() - started > timeoutMs) { reject(new Error(`等待服务超时：${url}`)); return; }
      setTimeout(attempt, 150);
    };
    attempt();
  });
}

async function startAppServer(port) {
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: ROOT, env: { ...process.env, PORT: String(port) }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (d) => { output += d.toString(); });
  child.stderr.on('data', (d) => { output += d.toString(); });
  const baseURL = `http://localhost:${port}`;
  try {
    await waitForHttp(`${baseURL}/`);
  } catch (err) {
    child.kill();
    throw new Error(`${err.message}\n${output}`);
  }
  return {
    child, baseURL, getOutput: () => output,
    stop: () => new Promise((resolve) => {
      if (child.exitCode !== null) { resolve(); return; }
      child.once('exit', () => resolve());
      child.kill();
      setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* noop */ } resolve(); }, 2500);
    }),
  };
}

function makeTone(samples, rate, startSec, endSec, freq = 440, amp = 0.5) {
  const a = Math.floor(startSec * rate);
  const b = Math.floor(endSec * rate);
  for (let i = a; i < b && i < samples.length; i += 1) {
    samples[i] = Math.sin((2 * Math.PI * freq * (i - a)) / rate) * amp;
  }
}

const results = [];
const startedAt = Date.now();

async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  fs.mkdirSync(TMP_DIR, { recursive: true });
  assert.ok(fs.existsSync(SAMPLE_VIDEO), '缺少 tests/fixtures/audio/voice-sample.webm');
  assert.ok(fs.existsSync(SAMPLE_SRT), '缺少 tests/fixtures/audio/voice-sample.srt');

  const mock = await startMockAI({ delayMs: 120 });
  const port = await freePort();
  const app = await startAppServer(port);
  const pw = await importPlaywright();
  const browser = await pw.chromium.launch({
    executablePath: findChromium(), headless: true,
    args: ['--autoplay-policy=no-user-gesture-required', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--hide-scrollbars'],
  });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, locale: 'zh-CN', acceptDownloads: true,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  const pageErrors = [];
  page.on('pageerror', (err) => { pageErrors.push(String(err?.stack || err)); log('pageerror', err); });
  page.on('console', (msg) => { if (msg.type() === 'error') log('console.error', msg.text()); });

  let currentStep = '';
  const step = async (name, fn) => {
    currentStep = name;
    const t0 = Date.now();
    log('START', name);
    try {
      await fn();
      results.push({ name, ok: true, ms: Date.now() - t0 });
      console.log(`  \x1b[32m✓\x1b[0m ${name} \x1b[90m(${Date.now() - t0}ms)\x1b[0m`);
    } catch (err) {
      results.push({ name, ok: false, ms: Date.now() - t0, err });
      console.log(`  \x1b[31m✗\x1b[0m ${name}`);
      try { await page.screenshot({ path: path.join(SHOT_DIR, '_audio_failure.png') }); } catch { /* noop */ }
      try { log('audio state:', JSON.stringify(await page.evaluate(() => ({ aud: window.__frameLingo?.getAudioState?.(), note: window.__frameLingo?.notes?.getAudioState?.() })), null, 2)); } catch { /* noop */ }
      throw err;
    }
  };

  const waitFn = (fn, timeout = 10000, label = 'state', arg) => page.waitForFunction(fn, arg, { timeout }).catch((err) => {
    throw new Error(`等待条件超时（${label}）：${String(err.message).split('\n')[0]}`);
  });
  const audioState = () => page.evaluate(() => window.__frameLingo.getAudioState());
  const noteAudio = () => page.evaluate(() => window.__frameLingo.notes.getAudioState());

  const openLocal = async (files) => {
    const topBtn = page.locator('#btn-open-video-top');
    const sel = await topBtn.isVisible() ? '#btn-open-video-top' : '#btn-open-video';
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser', { timeout: 6000 }),
      page.click(sel),
    ]);
    await chooser.setFiles(files);
  };
  const setRange = (sel, value) => page.evaluate(([s, v]) => {
    const el = document.querySelector(s);
    el.value = String(v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }, [sel, value]);
  // 拦截机器音：给 speechSynthesis / SpeechSynthesisUtterance 打桩计数
  const installTtsGuard = () => page.evaluate(() => {
    window.__ttsCalled = 0;
    if (window.speechSynthesis) {
      const orig = window.speechSynthesis.speak?.bind(window.speechSynthesis);
      window.speechSynthesis.speak = (...args) => { window.__ttsCalled += 1; return orig ? orig(...args) : undefined; };
    }
    if (window.SpeechSynthesisUtterance) {
      const OrigU = window.SpeechSynthesisUtterance;
      window.SpeechSynthesisUtterance = function PatchedU(...args) { window.__ttsCalled += 1; return new OrigU(...args); };
    }
  });

  try {
    // ============================================================
    await step('A1 原声模块纯函数：偏好 / 选区 / 包络与有声段 / 自动纠错 / 重采样 / WAV / 波形 / 片段规整', async () => {
      assert.deepEqual(AC.normalizeAudioPrefs(null), { autoSaveToNotes: true, autoTrim: true, quality: 'standard' });
      assert.deepEqual(AC.normalizeAudioPrefs({ autoSaveToNotes: false, autoTrim: false, quality: 'high' }), { autoSaveToNotes: false, autoTrim: false, quality: 'high' });
      assert.deepEqual(AC.normalizeAudioPrefs({ autoSaveToNotes: 0, autoTrim: 'x', quality: 'weird' }), { autoSaveToNotes: true, autoTrim: true, quality: 'standard' });
      assert.equal(AC.normalizeAudioQuality('high'), 'high');
      assert.equal(AC.normalizeAudioQuality('lossless'), 'standard');

      assert.equal(AC.AUDIO_DEFAULT_PAD, 3.3);
      assert.equal(AC.AUDIO_WINDOW_SEC, 30);
      assert.equal(AC.AUDIO_MAX_CLIP_SEC, 30);
      assert.equal(AC.formatAudioClock(0), '0:00.0');
      assert.equal(AC.formatAudioClock(9.58), '0:09.5');
      assert.equal(AC.formatAudioClock(83.28), '1:23.2');
      assert.equal(AC.formatAudioClock(600), '10:00.0');

      assert.deepEqual(AC.clampAudioRange(0, 100, 120), { start: 0, end: 30 }, '单条最长 30 秒');
      assert.deepEqual(AC.clampAudioRange(110, 100, 120), { start: 100, end: 110 }, '起止倒置自动交换');
      assert.deepEqual(AC.clampAudioRange(-5, 2, 12), { start: 0, end: 2 }, '收进视频范围');
      assert.deepEqual(AC.clampAudioRange(11.9, 11.95, 12, { minLen: 0.3 }), { start: 11.7, end: 12 }, '贴近结尾仍保证最短长度');
      assert.deepEqual(AC.clampAudioRange(30, 60, 12), { start: 11.7, end: 12 }, '起点超出时长时贴回结尾并保留最短长度');

      // 合成 3 秒音轨：0.5–1.3s 有声（440Hz）、1.9–2.5s 有声（660Hz），其余静音
      const rate = 16000;
      const pcm = new Float32Array(rate * 3);
      makeTone(pcm, rate, 0.5, 1.3, 440, 0.5);
      makeTone(pcm, rate, 1.9, 2.5, 660, 0.5);
      const env = AC.computeEnvelope(pcm, rate, 25);
      assert.equal(env.length, Math.ceil(pcm.length / 400));
      assert.ok(env[0] < 0.001 && env[Math.floor(0.9 * 40)] > 0.2, '包络应区分静音与有声');
      assert.deepEqual([...AC.computeEnvelope([], 16000)], [], '空音频没有包络');
      const runs = AC.detectVoiceRuns(env, 25);
      assert.equal(runs.length, 2, `应检测到两段人声：${JSON.stringify(runs)}`);
      assert.ok(Math.abs(runs[0].start - 0.5) <= 0.06 && Math.abs(runs[0].end - 1.3) <= 0.06, `第一段 ${JSON.stringify(runs[0])}`);
      assert.ok(Math.abs(runs[1].start - 1.9) <= 0.06 && Math.abs(runs[1].end - 2.5) <= 0.06, `第二段 ${JSON.stringify(runs[1])}`);
      assert.deepEqual(AC.detectVoiceRuns(AC.computeEnvelope(new Float32Array(rate * 2), rate), 25), [], '全静音没有人声段');

      // 自动纠错：字幕终点偏早 → 选区扩展到真实发声结束 + 气口；完全没命中 → null
      const early = AC.chooseVoiceSpan([{ start: 1.0, end: 3.0 }], 1.2, 1.8);
      assert.ok(early && Math.abs(early.start - 0.92) < 0.001 && Math.abs(early.end - 3.1) < 0.001, `纠错应覆盖真实发声：${JSON.stringify(early)}`);
      assert.equal(AC.chooseVoiceSpan([{ start: 1.0, end: 3.0 }], 4.5, 5.0), null, '相距超过容差不算命中');
      assert.equal(AC.chooseVoiceSpan([], 0, 1), null);
      const wide = AC.chooseVoiceSpan([{ start: 1.0, end: 3.0 }], 3.4, 4.0, { tolerance: 0.5 });
      assert.ok(wide && Math.abs(wide.start - 0.92) < 1e-6 && Math.abs(wide.end - 3.1) < 1e-6, `容差放宽后仍可命中：${JSON.stringify(wide)}`);
      assert.equal(AC.chooseVoiceSpan([{ start: 1.0, end: 3.0 }], 4.8, 5.5, { tolerance: 1.2 }), null, '容差内/外可配置');

      // 重采样：下采样取区间平均，上采样线性插值
      assert.deepEqual([...AC.resample([1, 2, 3, 4, 5, 6], 6, 2)], [2, 5]);
      assert.deepEqual([...AC.resample([0, 1], 2, 4)].map((v) => Math.round(v * 100) / 100), [0, 0.5, 1, 1]);
      assert.equal(AC.resample([], 48000, 16000).length, 0);

      // 淡入淡出
      const f = AC.applyFade(new Float32Array([1, 1, 1, 1, 1]), 10, 0.2);
      assert.deepEqual([...f].map((v) => Math.round(v * 100) / 100), [0, 0.5, 1, 0.5, 0]);

      // 16-bit PCM WAV 编码 / 读取 / 封成 data URL 并被 sanitize 接受
      const wav = AC.encodeWavPcm16(new Float32Array([0, 0.5, -0.5, 1, -1]), 16000);
      assert.equal(wav.byteLength, 44 + 5 * 2);
      const info = AC.readWavInfo(new Uint8Array(wav));
      assert.deepEqual(
        { channels: info.channels, sampleRate: info.sampleRate, bits: info.bits, dataSize: info.dataSize, frames: info.frames },
        { channels: 1, sampleRate: 16000, bits: 16, dataSize: 10, frames: 5 },
      );
      // 高音质：立体声 48kHz 16-bit PCM WAV（交错双声道）
      const wavStereo = AC.encodeWavPcm16Multi([new Float32Array([0, 0.5, -0.5, 1]), new Float32Array([0.25, -0.25, 0.75, -1])], 48000);
      assert.equal(wavStereo.byteLength, 44 + 4 * 2 * 2);
      const stereoInfo = AC.readWavInfo(new Uint8Array(wavStereo));
      assert.deepEqual(
        { channels: stereoInfo.channels, sampleRate: stereoInfo.sampleRate, bits: stereoInfo.bits, dataSize: stereoInfo.dataSize, frames: stereoInfo.frames },
        { channels: 2, sampleRate: 48000, bits: 16, dataSize: 16, frames: 4 },
      );
      const b64 = AC.bytesToBase64(new Uint8Array(wav));
      const dataUrl = `data:audio/wav;base64,${b64}`;
      const clip = AC.sanitizeAudioClip({
        id: 'clip_unit', text: '  hello   world  ', start: 1.23456, end: 3.45678, duration: 2.22224,
        dataUrl, source: 'cue', extra: 'ignored', createdAt: 123,
      });
      assert.ok(clip, '合法 WAV 片段应被接受');
      assert.deepEqual(
        { id: clip.id, text: clip.text, start: clip.start, end: clip.end, duration: clip.duration, mime: clip.mime, source: clip.source, createdAt: clip.createdAt, hasExtra: 'extra' in clip, quality: clip.quality, sampleRate: clip.sampleRate, channels: clip.channels },
        { id: 'clip_unit', text: 'hello world', start: 1.235, end: 3.457, duration: 2.222, mime: 'audio/wav', source: 'cue', createdAt: 123, hasExtra: false, quality: 'standard', sampleRate: 16000, channels: 1 },
      );
      assert.equal(clip.dataUrl, dataUrl);
      const highClip = AC.sanitizeAudioClip({ id: 'clip_hi', dataUrl, duration: 2, quality: 'high', sampleRate: 48000, channels: 2 });
      assert.deepEqual({ quality: highClip.quality, sampleRate: highClip.sampleRate, channels: highClip.channels }, { quality: 'high', sampleRate: 48000, channels: 2 });
      const badMeta = AC.sanitizeAudioClip({ id: 'clip_bad_meta', dataUrl, duration: 1, quality: 'high', sampleRate: 1, channels: 9 });
      assert.deepEqual({ sampleRate: badMeta.sampleRate, channels: badMeta.channels }, { sampleRate: 48000, channels: 2 });
      assert.equal(AC.sanitizeAudioClip({ dataUrl: 'javascript:alert(1)', duration: 1 }), null);
      assert.equal(AC.sanitizeAudioClip({ dataUrl: 'data:audio/wav;base64,AAAA' }), null, '没有有效时长 / 长度过短的小片段不接受');
      assert.equal(AC.sanitizeAudioClip({ dataUrl: `data:audio/wav;base64,${'A'.repeat(100)}`, duration: 1 }).mime, 'audio/wav');
      const d1 = AC.sanitizeAudioClip({ id: 'same', dataUrl: `data:audio/wav;base64,${b64}`, duration: 1.2 });
      const d2 = AC.sanitizeAudioClip({ id: 'same', dataUrl: dataUrl, duration: 1.2 });
      const d3 = AC.sanitizeAudioClip({ id: 'other', dataUrl: dataUrl, duration: 1.2 });
      assert.equal(AC.sanitizeAudioClips([d1, d2, d3]).length, 2, '相同 id 去重');
      assert.equal(AC.sanitizeAudioClips([d1, d3], 1).length, 1, '遵守数量上限');
      assert.deepEqual(AC.sanitizeAudioClips(null), []);

      // 波形条
      assert.equal(AC.waveformBars(pcm, 44).length, 44);
      const bars = AC.waveformBars(pcm, 44);
      assert.ok(Math.max(...bars) === 1 && bars.filter((v) => v > 0.5).length >= 8, '有声区波形条应明显起伏');
      assert.ok(AC.waveformBars(new Float32Array(1000), 44).every((v) => v === 0), '静音波形全 0');
      assert.equal(AC.isAudioCaptureSupported(), false, 'Node 环境没有 Web Audio');
    });

    // ============================================================
    await step('A2 打开本地带音轨样本视频 + 字幕：12 秒时长、3 条台词、暂停在指定句', async () => {
      await page.goto(app.baseURL + '/', { waitUntil: 'networkidle' });
      await waitFn(() => window.__frameLingo?.state?.view === 'landing', 10000, 'app init');
      // 直接写入模型设置（Custom 兼容指向 Mock 上游）后刷新，免去首页无设置入口的问题
      await page.evaluate((baseUrl) => {
        localStorage.setItem('fl.settings.v1', JSON.stringify({
          provider: 'custom', protocol: 'openai', baseUrl, apiKey: 'sk-audio-test', model: 'mock-vision',
          lang: 'zh-CN', mode: 'general', tokenMode: 'standard', extraPrompt: '',
        }));
      }, mock.baseUrl);
      await page.reload({ waitUntil: 'networkidle' });
      await waitFn((baseUrl) => window.__frameLingo?.state?.view === 'landing' && window.__frameLingo.state.settings.baseUrl === baseUrl, 10000, 'configured landing', mock.baseUrl);

      await openLocal([SAMPLE_VIDEO, SAMPLE_SRT]);
      await waitFn(() => {
        const fl = window.__frameLingo;
        return fl.state.view === 'workspace' && fl.state.video && fl.state.video.key.startsWith('file:') && fl.state.duration > 11.5 && fl.player.video.readyState >= 2;
      }, 15000, 'sample video loaded');
      const s = await page.evaluate(() => {
        const fl = window.__frameLingo;
        return {
          duration: fl.state.duration, video: fl.state.video, cues: fl.state.cues.length, subName: fl.state.subName,
          paused: fl.player.video.paused, audioBar: document.querySelectorAll('#ai-panel .frame-audio').length,
          aiStatus: fl.state.ai.status, hasTracks: fl.player.video.audioTracks ? fl.player.video.audioTracks.length : 'unknown',
        };
      });
      assert.equal(s.video.name, 'voice-sample.webm');
      assert.equal(s.duration, 12.035, '样本视频应带有限时长（经 ffmpeg 重封装）');
      assert.equal(s.cues, 3, '同名 SRT 应自动载入 3 条字幕');
      assert.equal(s.subName, 'voice-sample.srt');
      assert.equal(s.paused, true, '本地视频打开后默认暂停');
      assert.equal(s.audioBar, 0, '还没解析时结果区没有原声条');
      assert.equal(s.aiStatus, 'idle');
      // 拦截机器音：后续全流程不得调用 speak
      await installTtsGuard();
      // 停在第二句（字幕终点 5.0s 早于真实发声结束 6.0s）
      await page.evaluate(async () => { const fl = window.__frameLingo; await fl.player.seekTo(4.15); });
      await waitFn(() => window.__frameLingo.state.activeCueIndex === 1, 4000, 'cue 1 active');
    });

    // ============================================================
    await step('A3 有字幕时间轴：默认按 cue 选区、原声循环（只用视频真实原声，不调用机器音）与再次点击停止', async () => {
      await page.click('#btn-analyze');
      await waitFn(() => { const fl = window.__frameLingo; return fl.state.ai.status === 'done' && fl.state.ai.time > 4 && fl.state.ai.time < 5.2; }, 10000, 'analysis done');
      await page.locator('#ai-panel .frame-audio').waitFor({ state: 'visible' });
      const bar = await page.locator('#ai-panel .frame-audio').innerText();
      assert.match(bar, /按字幕时间轴/);
      assert.match(bar, /原声循环/);
      assert.match(bar, /选区 0:03\.9–0:05\.2/);
      assert.match(bar, /原声来自视频里的角色本人/);
      assert.equal(await page.locator('#ai-panel [data-action="audio-save"]').count(), 0, '默认自动保存开启时不显示手动「存入笔记」');
      assert.equal(await page.locator('#ai-panel [data-action="audio-loop"]').count(), 1);
      assert.equal(await page.locator('#ai-panel [data-action="audio-range"]').count(), 1);

      let a = await audioState();
      assert.equal(a.source, 'cue');
      assert.ok(Math.abs(a.range.start - 3.9) < 0.011 && Math.abs(a.range.end - 5.2) < 0.011, `默认 cue 选区应留 0.1/0.2 秒气口：${JSON.stringify(a.range)}`);
      assert.equal(a.loop, null);
      assert.equal(a.clip, null);

      // 原声循环
      await page.click('#ai-panel [data-action="audio-loop"]');
      await waitFn(() => window.__frameLingo.getAudioState().loop?.owner === 'bar', 3000, 'loop started');
      a = await audioState();
      assert.ok(Math.abs(a.loop.start - 3.9) < 0.011 && Math.abs(a.loop.end - 5.2) < 0.011);
      assert.equal(await page.locator('#ai-panel [data-action="audio-loop"]').innerText().then((t) => /停止循环/.test(t)), true);
      assert.equal(await page.locator('#ai-panel [data-action="audio-loop"]').getAttribute('aria-pressed'), 'true');
      const media = await page.evaluate(() => { const v = window.__frameLingo.player.video; return { muted: v.muted, volume: v.volume, paused: v.paused }; });
      assert.equal(media.muted, false, '原声循环必须播放视频真实声音');
      assert.ok(media.volume > 0);
      assert.equal(media.paused, false);
      // 播放推进到选区尾部后自动回到起点继续
      await waitFn(() => window.__frameLingo.player.getTime() >= 4.8, 4000, 'loop reaches near end');
      await waitFn(() => { const fl = window.__frameLingo; return fl.getAudioState().loop?.owner === 'bar' && fl.player.getTime() < 4.4; }, 4000, 'loop wraps to start');
      assert.equal(await page.evaluate(() => window.__ttsCalled), 0, '原声循环不得调用 speechSynthesis');
      // 再次点击停止
      await page.click('#ai-panel [data-action="audio-loop"]');
      await waitFn(() => window.__frameLingo.getAudioState().loop === null, 3000, 'loop stopped');
      assert.equal(await page.locator('#ai-panel [data-action="audio-loop"]').innerText().then((t) => /原声循环/.test(t)), true);
      assert.equal(await page.evaluate(() => window.__frameLingo.player.video.paused), true, '停止循环后暂停视频');
    });

    // ============================================================
    await step('A4 选区面板：±30s 窗口、试听、实时截取进度、自动纠错修正过早结束字幕、16k WAV 校验、试听片段与关闭复位', async () => {
      await page.evaluate(async () => { await window.__frameLingo.player.seekTo(4.15); });
      await waitFn(() => window.__frameLingo.state.activeCueIndex === 1, 4000, 'back to cue 1 anchor');
      await page.click('#ai-panel [data-action="audio-range"]');
      await page.locator('#modal-audio:not(.hidden)').waitFor({ state: 'visible' });
      let a = await audioState();
      assert.equal(a.panel.open, true);
      assert.ok(Math.abs(a.panel.anchor - 4.15) < 0.2, `锚点应为打开面板时视频位置：${a.panel.anchor}`);
      assert.equal(a.panel.winMin, 0, '窗口下限 = max(0, anchor-30)');
      assert.ok(Math.abs(a.panel.winMax - 12.035) < 0.01, '窗口上限 = min(duration, anchor+30)');
      assert.ok(Math.abs(a.panel.sel.start - 3.9) < 0.011 && Math.abs(a.panel.sel.end - 5.2) < 0.011, '初始选区应为字幕默认选区');
      assert.deepEqual(a.panel.defaultSel, a.panel.sel, '窗口包含默认选区时「恢复默认」同字幕选区');
      const modalText = await page.locator('#modal-audio').innerText();
      assert.match(modalText, /ねえ、見て。夕日がこんなに近いよ。/);
      assert.match(modalText, /前后 30 秒/);
      assert.match(modalText, /单条最长 30 秒/);
      assert.match(modalText, /已截取原声|截取原声/);
      const sliders = await page.evaluate(() => {
        const s = document.querySelector('#audio-start'); const e = document.querySelector('#audio-end');
        return { smin: s.min, smax: s.max, sval: s.value, emin: e.min, emax: e.max, eval: e.value };
      });
      assert.equal(sliders.smin, '0');
      assert.ok(Math.abs(Number(sliders.smax) - 12.035) < 0.01);
      assert.equal(sliders.sval, '3.9');
      assert.equal(sliders.eval, '5.2');

      // 手动收窄 → 恢复默认
      await setRange('#audio-start', 3.95);
      await setRange('#audio-end', 5.05);
      a = await audioState();
      assert.ok(Math.abs(a.panel.sel.start - 3.95) < 0.011 && Math.abs(a.panel.sel.end - 5.05) < 0.011);
      assert.equal(a.panel.sel.end - a.panel.sel.start <= 30, true, '滑条互约：起点不会越过终点');
      await page.click('#audio-reset-range');
      a = await audioState();
      assert.ok(Math.abs(a.panel.sel.start - 3.9) < 0.011 && Math.abs(a.panel.sel.end - 5.2) < 0.011, '恢复默认选区');

      // 试听选区（循环视频选区，可停）
      await page.click('#audio-preview');
      await waitFn(() => { const s = window.__frameLingo.getAudioState(); return s.panel.previewing && s.loop?.owner === 'panel'; }, 3000, 'panel preview loop');
      assert.equal(await page.locator('#audio-preview').innerText().then((t) => /停止试听/.test(t)), true);
      await waitFn(() => window.__frameLingo.player.getTime() >= 4.9, 3500, 'preview advances');
      await waitFn(() => { const fl = window.__frameLingo; return fl.getAudioState().panel.previewing && fl.player.getTime() < 4.4; }, 3500, 'preview loops');
      await page.click('#audio-preview');
      await waitFn(() => { const s = window.__frameLingo.getAudioState(); return !s.panel.previewing && s.loop === null; }, 3000, 'preview stopped');
      assert.equal(await page.locator('#audio-preview').innerText().then((t) => /试听选区/.test(t)), true);

      // 截取原声：3× 倍速抓取 PCM（显著快于原速），自动收紧并修正过早结束的字幕
      const capT0 = Date.now();
      await page.click('#audio-capture');
      await waitFn(() => window.__frameLingo.getAudioState().panel.capturing === true, 3000, 'capturing started');
      assert.equal(await page.locator('#audio-capture').isDisabled(), true, '截取中按钮应禁用');
      await page.locator('#audio-progress:not(.hidden)').waitFor({ state: 'visible', timeout: 3000 }).catch(() => {});
      const prog = await page.locator('#audio-progress').innerText().catch(() => '');
      assert.match(prog, /正在截取原声/);
      assert.match(prog, /加速抓取中/);
      await waitFn(() => { const s = window.__frameLingo.getAudioState(); return !s.panel.capturing && s.panel.clip; }, 15000, 'capture finished');
      const capWall = Date.now() - capT0;
      assert.ok(capWall < 3000, `标准音质 3× 加速后应明显快于原速（选区前后含余量约 3.1 秒），实际 ${capWall}ms`);
      a = await audioState();
      const clip = a.clip;
      assert.ok(clip, '截取后应保存当前帧原声');
      assert.equal(clip.mime, 'audio/wav');
      assert.equal(clip.quality, 'standard');
      assert.equal(clip.sampleRate, 16000);
      assert.equal(clip.channels, 1);
      assert.equal(clip.captureSpeed, 3, '标准音质应使用 3× 倍速抓取');
      assert.equal(clip.autoTrimmed, true, '开启自动纠错时应标记已收紧');
      assert.equal(clip.trimmed, true);
      assert.equal(clip.bytes > 30000, true, `16k WAV 体积应合理：${clip.bytes}`);
      assert.deepEqual(clip.requested, { start: 3.9, end: 5.2 });
      assert.ok(clip.start <= 4.08 && clip.start >= 3.5, `纠错后起点应贴近 4.0s 真实发声：${clip.start}`);
      assert.ok(clip.end >= 5.97 && clip.end <= 6.25, `纠错后终点应扩展到真实发声 6.0s（原选区终点 5.2）：${clip.end}`);
      assert.ok(Math.abs(clip.duration - (clip.end - clip.start)) < 0.08, `时长应与范围一致：${clip.duration} vs ${clip.end}-${clip.start}`);
      assert.ok(Math.abs(clip.duration - 2.0) < 0.25, `纠错后片段约 2 秒：${clip.duration}`);
      assert.match(clip.text, /夕日がこんなに近いよ/);
      assert.equal(await page.locator('#audio-progress').isVisible(), false, '截取完成后隐藏进度条');
      const resText = await page.locator('#audio-result').innerText();
      assert.match(resText, /已截取原声 · 0:02\./);
      assert.match(resText, /原选区 0:03\.9–0:05\.2/);
      assert.match(resText, /已自动纠错：按声音能量对齐真实发声/);
      assert.equal(await page.locator('#audio-result .audio-wave i').count(), 44, '结果区应展示 44 根波形条');
      assert.match(await page.locator('#audio-progress').evaluate((el) => el.className), /hidden/);
      const clipDataUrl = await page.evaluate(() => window.__frameLingo.getAudioClipData());
      assert.equal(clipDataUrl.startsWith('data:audio/wav;base64,'), true);
      // 校验 clip 数据确实是 16kHz 单声道 16-bit PCM WAV
      const wavInfo = await page.evaluate(async (url) => {
        const mod = await import('/js/audio-clip.js');
        const bin = atob(url.split(',')[1] || '');
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
        return mod.readWavInfo(bytes);
      }, clipDataUrl);
      assert.equal(wavInfo.channels, 1);
      assert.equal(wavInfo.sampleRate, 16000);
      assert.equal(wavInfo.bits, 16);
      assert.ok(Math.abs(wavInfo.duration - clip.duration) < 0.06, `WAV 时长与片段一致：${wavInfo.duration}`);
      await page.screenshot({ path: path.join(SHOT_DIR, 'audio-01-panel-result.png') });

      // 试听片段（播完自动复位）
      await page.click('[data-audio-action="clip-preview"]');
      await page.locator('[data-audio-action="clip-preview"]').waitFor({ state: 'visible' });
      await waitFn(() => /停止片段/.test(document.querySelector('[data-audio-action="clip-preview"]')?.innerText || ''), 3000, 'clip preview button shows stop');
      await waitFn(() => /试听片段/.test(document.querySelector('[data-audio-action="clip-preview"]')?.innerText || ''), 6000, 'clip preview ended');
      assert.equal(await page.evaluate(() => window.__ttsCalled), 0, '试听片段也不得调用机器音');

      // 关闭面板：视频回到打开面板时的位置（并保持暂停状态）
      await page.click('#audio-done');
      await page.locator('#modal-audio').waitFor({ state: 'hidden' });
      await waitFn(() => { const fl = window.__frameLingo; return fl.state.view === 'workspace' && Math.abs(fl.player.getTime() - 4.15) < 0.25; }, 3000, 'video restored to anchor');
      assert.equal(await page.evaluate(() => window.__frameLingo.player.video.paused), true, '打开前是暂停的，关闭后仍暂停');
      assert.equal((await audioState()).loop, null);
      // 结果区原声条更新为已截取
      const barText = await page.locator('#ai-panel .frame-audio').innerText();
      assert.match(barText, /已截取原声 0:02\./);
      assert.match(barText, /已自动纠错收紧首尾静音/);
      assert.ok(barText.includes(`选区 ${AC.formatAudioClock(clip.start)}–${AC.formatAudioClock(clip.end)}`), `原声条选区应显示纠错后的范围：${barText}`);
      // 原声循环此时按纠错后的真实片段范围循环
      await page.click('#ai-panel [data-action="audio-loop"]');
      await waitFn(() => window.__frameLingo.getAudioState().loop?.owner === 'bar', 3000, 'loop clip');
      const loop = (await audioState()).loop;
      assert.ok(Math.abs(loop.start - clip.start) < 0.011 && Math.abs(loop.end - clip.end) < 0.011, '有已截取片段时循环听纠错后的范围');
      await page.click('#ai-panel [data-action="audio-loop"]');
      await waitFn(() => window.__frameLingo.getAudioState().loop === null, 3000, 'loop clip stopped');
      assert.equal(await page.evaluate(() => window.__ttsCalled), 0);
    });

    // ============================================================
    let note1Id = '';
    await step('A5 生成笔记自动保存本帧原声；编辑器播放 / 循环洗脑 / 再点停止；列表快捷播放；刷新后仍可播放', async () => {
      await page.click('#ai-panel [data-action="generate-note"]');
      await waitFn(() => window.__frameLingo.notes.isEditorOpen(), 10000, 'note editor opened');
      const noteInfo = await page.evaluate(() => {
        const fl = window.__frameLingo; const n = fl.notes.notes[0];
        return { count: fl.notes.notes.length, id: n.id, title: n.title, clips: (n.audioClips || []).map((c) => ({ id: c.id, text: c.text, start: c.start, end: c.end, duration: c.duration, mime: c.mime, prefix: String(c.dataUrl).slice(0, 22), len: c.dataUrl.length, source: c.source })) };
      });
      assert.equal(noteInfo.count, 1);
      assert.equal(noteInfo.clips.length, 1, '自动保存开启时生成笔记应带上本帧原声');
      const nc = noteInfo.clips[0];
      assert.match(nc.text, /夕日がこんなに近いよ/);
      assert.equal(nc.mime, 'audio/wav');
      assert.equal(nc.prefix, 'data:audio/wav;base64,');
      assert.equal(nc.source, 'cue');
      assert.equal(nc.len > 40000, true);
      const expected = (await audioState()).clip;
      assert.ok(Math.abs(expected.start - 4.0) < 0.3 && Math.abs(expected.end - 6.1) < 0.35, `自动保存应复用截取好的纠错片段：${JSON.stringify(expected)}`);
      assert.ok(Math.abs(nc.start - expected.start) < 0.001 && Math.abs(nc.end - expected.end) < 0.001, '笔记片段范围应与当前帧一致');
      note1Id = noteInfo.id;

      // 编辑器「原声 · 角色发音」块
      await page.locator('#ne-audio:not(.hidden)').waitFor({ state: 'visible' });
      const block = await page.locator('#ne-audio').innerText();
      assert.match(block, /原声 · 角色发音/);
      assert.match(block, /1 段 · 随时可听/);
      assert.match(block, /夕日がこんなに近いよ/);
      assert.match(block, /循环洗脑/);
      assert.match(block, /0:02\./);
      assert.equal(await page.locator('#ne-audio .ne-audio-item').count(), 1);
      assert.equal(await page.locator('#ne-audio .ne-audio-loop').getAttribute('aria-pressed'), 'false');

      // 播放一次（播完自动复位）
      await page.click('#ne-audio .ne-audio-play');
      await waitFn(() => window.__frameLingo.notes.getAudioState().playing === true, 2500, 'note clip playing');
      let na = await noteAudio();
      assert.equal(na.noteId, note1Id);
      assert.equal(na.loop, false);
      assert.equal(await page.locator('#ne-audio .ne-audio-play').evaluate((el) => el.classList.contains('is-playing')), true);
      await waitFn(() => window.__frameLingo.notes.getAudioState().playing === false, 5000, 'note clip ended');
      assert.equal(await page.locator('#ne-audio .ne-audio-play').evaluate((el) => el.classList.contains('is-playing')), false);

      // 循环洗脑：点一下一直循环，直到再次点击
      await page.click('#ne-audio .ne-audio-loop');
      await waitFn(() => { const s = window.__frameLingo.notes.getAudioState(); return s.playing && s.loop; }, 2500, 'brainwash loop on');
      assert.equal(await page.locator('#ne-audio .ne-audio-loop').getAttribute('aria-pressed'), 'true');
      assert.equal(await page.locator('#ne-audio .ne-audio-loop').evaluate((el) => el.classList.contains('is-looping')), true);
      await waitFn(() => window.__frameLingo.notes.getAudioState().currentTime > 1.5, 4000, 'loop first pass');
      await waitFn(() => { const s = window.__frameLingo.notes.getAudioState(); return s.loop && s.playing && s.currentTime < 0.9; }, 4000, 'loop restarts after end');
      assert.equal(await page.locator('#ne-audio .ne-audio-loop').getAttribute('aria-pressed'), 'true');
      await page.screenshot({ path: path.join(SHOT_DIR, 'audio-02-note-loop.png') });
      await page.click('#ne-audio .ne-audio-loop');
      await waitFn(() => { const s = window.__frameLingo.notes.getAudioState(); return !s.playing && !s.loop; }, 2500, 'brainwash loop off');
      assert.equal(await page.locator('#ne-audio .ne-audio-loop').getAttribute('aria-pressed'), 'false');
      assert.equal(await page.locator('#ne-audio .ne-audio-loop').evaluate((el) => el.classList.contains('is-looping')), false);
      assert.equal(await page.evaluate(() => window.__ttsCalled), 0, '笔记原声播放与循环洗脑全程不得调用机器音');

      // 关闭编辑器 → 列表卡片上的原声快捷播放（不打开编辑器）
      await page.click('#ne-cancel');
      await waitFn(() => !window.__frameLingo.notes.isEditorOpen(), 4000, 'editor closed');
      assert.equal(await page.locator('#notes-list .note-card .note-audio-btn').count(), 1);
      await page.click('#notes-list .note-card .note-audio-btn');
      await waitFn(() => window.__frameLingo.notes.getAudioState().playing === true, 2500, 'card quick audio playing');
      assert.equal(await page.evaluate(() => window.__frameLingo.notes.isEditorOpen()), false, '点卡片原声不应打开编辑器');
      assert.equal(await page.locator('#notes-list .note-audio-btn').evaluate((el) => el.classList.contains('is-playing')), true);
      await page.click('#notes-list .note-card .note-audio-btn');
      await waitFn(() => window.__frameLingo.notes.getAudioState().playing === false, 2500, 'card quick audio stopped');

      // 刷新后仍可播放（IndexedDB 保留 dataUrl）
      await page.reload({ waitUntil: 'networkidle' });
      await waitFn(() => window.__frameLingo?.state?.view === 'landing', 10000, 'reloaded landing');
      await installTtsGuard();
      await waitFn(() => window.__frameLingo.notes.notes.length === 1, 8000, 'notes loaded after reload');
      const persisted = await page.evaluate(async (id) => {
        const fl = window.__frameLingo; const n = fl.notes.notes.find((x) => x.id === id);
        await fl.notes.openEditor(id);
        return { clips: (n.audioClips || []).length, prefix: String(n.audioClips?.[0]?.dataUrl || '').slice(0, 22), items: document.querySelectorAll('#ne-audio .ne-audio-item').length };
      }, note1Id);
      assert.equal(persisted.clips, 1);
      assert.equal(persisted.prefix, 'data:audio/wav;base64,');
      assert.equal(persisted.items, 1, '刷新后编辑器仍列出原声片段');
      await page.locator('#modal-note:not(.hidden)').waitFor({ state: 'visible' });
      await page.click('#ne-audio .ne-audio-play');
      await waitFn(() => window.__frameLingo.notes.getAudioState().playing === true, 2500, 'persisted clip plays');
      await page.click('#ne-close');
      await waitFn(() => !window.__frameLingo.notes.isEditorOpen(), 4000, 'editor closed after reload');
      await waitFn(() => window.__frameLingo.notes.getAudioState().playing === false, 2500, 'audio stops on close');
    });

    // ============================================================
    await step('A6 设置开关持久化；关闭自动保存后手动「存入笔记」（已有笔记追加 / 无笔记时随下次生成附带）；关闭自动纠错按选区原样截取', async () => {
      // 重新打开带字幕样本视频，停在第二句再解析
      await openLocal([SAMPLE_VIDEO, SAMPLE_SRT]);
      await waitFn(() => { const fl = window.__frameLingo; return fl.state.view === 'workspace' && fl.state.cues.length === 3 && fl.state.duration > 11.5 && fl.state.video.key.startsWith('file:'); }, 15000, 'sample reopened');
      await page.evaluate(async () => { const fl = window.__frameLingo; await fl.player.seekTo(4.15); });
      await waitFn(() => window.__frameLingo.state.activeCueIndex === 1, 4000, 'cue 1 again');
      await page.click('#btn-analyze');
      await waitFn(() => { const fl = window.__frameLingo; return fl.state.ai.status === 'done' && fl.state.ai.time > 4 && fl.state.ai.time < 5.2; }, 10000, 'analysis done again');
      await page.locator('#ai-panel .frame-audio').waitFor({ state: 'visible' });

      // 设置里的两个开关
      await page.click('#btn-settings-top');
      await page.locator('#modal-settings:not(.hidden)').waitFor({ state: 'visible' });
      await page.locator('#audio-prefs').scrollIntoViewIfNeeded();
      assert.match(await page.locator('#audio-prefs').innerText(), /生成笔记时自动保存本帧原声/);
      assert.match(await page.locator('#audio-prefs').innerText(), /原声自动纠错（自动收紧静音）/);
      assert.equal(await page.locator('#audio-pref-autosave').getAttribute('aria-checked'), 'true');
      assert.equal(await page.locator('#audio-pref-autotrim').getAttribute('aria-checked'), 'true');
      await page.click('#audio-pref-autosave');
      await waitFn(() => document.querySelector('#audio-pref-autosave')?.getAttribute('aria-checked') === 'false', 3000, 'autosave off');
      assert.match(await page.locator('#toasts').innerText(), /不再自动保存原声/);
      await page.click('#audio-pref-autotrim');
      await waitFn(() => document.querySelector('#audio-pref-autotrim')?.getAttribute('aria-checked') === 'false', 3000, 'autotrim off');
      assert.match(await page.locator('#toasts').innerText(), /已关闭原声自动纠错/);
      const storedPrefs = await page.evaluate(() => JSON.parse(localStorage.getItem('fl.audioPrefs.v1') || '{}'));
      assert.deepEqual(storedPrefs, { autoSaveToNotes: false, autoTrim: false, quality: 'standard' });

      // 关闭设置弹窗（点 X 不保存模型草稿；原声偏好是即时持久化的）
      await page.click('[data-close="settings"]');
      await page.locator('#modal-settings').waitFor({ state: 'hidden' });
      assert.equal(await page.locator('#ai-panel [data-action="audio-save"]').count(), 1, '关闭自动保存后结果下方出现「存入笔记」');
      assert.match(await page.locator('#ai-panel .frame-audio').innerText(), /存入笔记/);

      // 手动存入：还没截取过 → 按默认选区 [3.9, 5.2] 原样截取（纠错关闭），找到同帧已有笔记 → 追加
      assert.equal(await page.locator('#ai-panel [data-action="audio-save"]').evaluate((el) => el.disabled), false);
      await page.click('#ai-panel [data-action="audio-save"]');
      await waitFn(() => document.querySelector('#ai-panel [data-action="audio-save"]')?.disabled === true, 3000, 'manual save working').catch(() => {});
      await waitFn(() => window.__frameLingo.notes.notes.find((n) => n.id === window.__frameLingo.notes.notes[0].id)?.audioClips?.length === 2, 15000, 'audio appended to existing note');
      assert.match(await page.locator('#toasts').innerText(), /已把原声存入笔记/);
      const appended = await page.evaluate(() => {
        const n = window.__frameLingo.notes.notes.find((x) => x.id === window.__frameLingo.notes.notes[0].id);
        const c = n.audioClips[1];
        return { len: n.audioClips.length, start: c.start, end: c.end, duration: c.duration, source: c.source, text: c.text.slice(0, 40), prefix: c.dataUrl.slice(0, 22) };
      });
      assert.equal(appended.len, 2);
      assert.equal(appended.source, 'cue');
      assert.equal(appended.prefix, 'data:audio/wav;base64,');
      assert.match(appended.text, /夕日がこんなに近いよ/);
      assert.ok(Math.abs(appended.start - 3.9) <= 0.05 && Math.abs(appended.end - 5.2) <= 0.05, `自动纠错关闭时应按选区原样截取：${JSON.stringify(appended)}`);
      assert.ok(appended.duration >= 1.22 && appended.duration <= 1.38, `原样截取约 1.3 秒：${appended.duration}`);
      const barAfterSave = await page.locator('#ai-panel .frame-audio').innerText();
      assert.match(barAfterSave, /已截取原声 0:01\.\d/);
      assert.match(barAfterSave, /存入笔记/);

      // 换到第三句：本帧还没有笔记 → 存入笔记记下待附带，生成笔记时一并保存
      await page.evaluate(async () => { const fl = window.__frameLingo; await fl.player.seekTo(8.2); });
      await waitFn(() => window.__frameLingo.state.activeCueIndex === 2, 4000, 'cue 2 active');
      await page.click('#btn-analyze');
      await waitFn(() => { const fl = window.__frameLingo; return fl.state.ai.status === 'done' && fl.state.ai.time > 8 && fl.state.ai.time < 9.5; }, 10000, 'cue 2 analysis done');
      let a = await audioState();
      assert.equal(a.source, 'cue');
      assert.ok(Math.abs(a.range.start - 7.9) < 0.011 && Math.abs(a.range.end - 9.7) < 0.011, `第三句默认选区：${JSON.stringify(a.range)}`);
      assert.equal(await page.locator('#ai-panel [data-action="audio-save"]').count(), 1);
      await page.click('#ai-panel [data-action="audio-save"]');
      await waitFn(() => window.__frameLingo.getAudioState().attachNext === true, 15000, 'attachNext set');
      assert.match(await page.locator('#toasts').innerText(), /下次生成本帧笔记时会一起保存/);
      assert.equal(await page.evaluate(() => window.__frameLingo.notes.notes.length), 1, '还没有生成新笔记');
      a = await audioState();
      assert.ok(a.clip && a.clip.autoTrimmed === false, '自动纠错关闭时手动存入不应标记已纠错');
      assert.ok(Math.abs(a.clip.start - 7.9) <= 0.05 && Math.abs(a.clip.end - 9.7) <= 0.05, `第三句原样截取：${JSON.stringify(a.clip)}`);
      const beforeIds = await page.evaluate(() => window.__frameLingo.notes.notes.map((n) => n.id));
      await page.click('#ai-panel [data-action="generate-note"]');
      await waitFn(() => { const fl = window.__frameLingo; return fl.notes.notes.length === 2 && fl.notes.isEditorOpen(); }, 10000, 'second note generated with pending audio');
      const second = await page.evaluate((oldIds) => {
        const fl = window.__frameLingo; const n = fl.notes.notes.find((x) => !oldIds.includes(x.id));
        return n ? { clips: n.audioClips.length, text: n.audioClips[0].text, source: n.audioClips[0].source, duration: n.audioClips[0].duration, start: n.audioClips[0].start, end: n.audioClips[0].end } : null;
      }, beforeIds);
      assert.ok(second, '待附带原声应随新笔记保存');
      assert.equal(second.clips, 1);
      assert.equal(second.source, 'cue');
      assert.match(second.text, /夕日がこんなに近いよ/);
      assert.ok(second.duration >= 1.72 && second.duration <= 1.88, `第三句原样截取约 1.8 秒：${second.duration}`);
      assert.ok(Math.abs(second.start - 7.9) <= 0.05 && Math.abs(second.end - 9.7) <= 0.05);
      assert.equal((await audioState()).attachNext, false, '生成笔记后清掉待附带标记');
      await page.locator('#ne-audio:not(.hidden)').waitFor({ state: 'visible' });
      assert.match(await page.locator('#ne-audio').innerText(), /夕日がこんなに近いよ/);
      await page.click('#ne-cancel');
      await waitFn(() => !window.__frameLingo.notes.isEditorOpen(), 4000, 'editor closed');
    });

    // ============================================================
    await step('A7 无字幕时间轴：默认当前时间前后 3.3 秒、±30 秒窗口、滑条互约与恢复默认、试听、静音选区报错；重新开启自动纠错', async () => {
      await openLocal([SAMPLE_VIDEO]);
      await waitFn(() => { const fl = window.__frameLingo; return fl.state.view === 'workspace' && fl.state.cues.length === 0 && fl.state.video?.name === 'voice-sample.webm' && fl.state.duration > 11.5; }, 15000, 'video only loaded');
      await page.evaluate(async () => { const fl = window.__frameLingo; await fl.player.pause(); await fl.player.seekTo(6.0); });
      await page.click('#btn-analyze');
      await waitFn(() => { const fl = window.__frameLingo; return fl.state.ai.status === 'done' && fl.state.ai.time > 5.8 && fl.state.ai.time < 6.2 && fl.state.ai.cueIndex === -1; }, 10000, 'no-cue analysis done');
      const bar = await page.locator('#ai-panel .frame-audio').innerText();
      assert.match(bar, /无字幕时间轴 · 默认前后 3\.3 秒/);
      assert.match(bar, /选区 0:02\.7–0:09\.3/);
      let a = await audioState();
      assert.equal(a.source, 'manual');
      assert.ok(Math.abs(a.range.start - 2.7) < 0.011 && Math.abs(a.range.end - 9.3) < 0.011, `无字幕默认当前时间前后各 3.3 秒：${JSON.stringify(a.range)}`);

      // 设置：重新开启自动纠错与自动保存
      await page.click('#btn-settings-top');
      await page.locator('#modal-settings:not(.hidden)').waitFor({ state: 'visible' });
      await page.locator('#audio-prefs').scrollIntoViewIfNeeded();
      await page.click('#audio-pref-autotrim');
      await waitFn(() => document.querySelector('#audio-pref-autotrim')?.getAttribute('aria-checked') === 'true', 3000, 'autotrim re-enabled');
      await page.click('#audio-pref-autosave');
      await waitFn(() => document.querySelector('#audio-pref-autosave')?.getAttribute('aria-checked') === 'true', 3000, 'autosave re-enabled');
      assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('fl.audioPrefs.v1') || '{}')), { autoSaveToNotes: true, autoTrim: true, quality: 'standard' });
      await page.click('[data-close="settings"]');
      await page.locator('#modal-settings').waitFor({ state: 'hidden' });
      assert.equal(await page.locator('#ai-panel [data-action="audio-save"]').count(), 0, '重新开启自动保存后隐藏「存入笔记」');

      await page.click('#ai-panel [data-action="audio-range"]');
      await page.locator('#modal-audio:not(.hidden)').waitFor({ state: 'visible' });
      a = await audioState();
      assert.equal(a.panel.open, true);
      assert.ok(Math.abs(a.panel.anchor - 6.0) < 0.01);
      assert.equal(a.panel.winMin, 0, '窗口下限 = max(0, 6-30)');
      assert.ok(Math.abs(a.panel.winMax - 12.035) < 0.01, '窗口上限 = min(时长 12.035, 6+30)');
      assert.ok(Math.abs(a.panel.sel.start - 2.7) < 0.011 && Math.abs(a.panel.sel.end - 9.3) < 0.011, '面板初始选区延续当前帧默认');
      assert.match(await page.locator('#audio-anchor-label').innerText(), /当前 0:06\.0 · 可调范围 0:00\.0–0:12\.0（前后 30 秒）/);
      assert.match(await page.locator('#audio-span-label').innerText(), /已选 6\.6 秒/);
      await page.screenshot({ path: path.join(SHOT_DIR, 'audio-03-no-cue-panel.png') });

      // 滑条互约：终点不能越过起点、起点不能越过终点、恢复默认
      await setRange('#audio-end', 1.0);
      a = await audioState();
      assert.ok(Math.abs(a.panel.sel.start - 2.7) < 0.011 && Math.abs(a.panel.sel.end - 3.0) < 0.011, `终点靠近起点时至少保留 0.3 秒：${JSON.stringify(a.panel.sel)}`);
      await page.click('#audio-reset-range');
      await setRange('#audio-start', 11.9);
      a = await audioState();
      assert.ok(Math.abs(a.panel.sel.start - 9.0) < 0.011 && Math.abs(a.panel.sel.end - 9.3) < 0.011, `起点靠近结尾时停在终点前 0.3 秒：${JSON.stringify(a.panel.sel)}`);
      await page.click('#audio-reset-range');
      await setRange('#audio-start', 0);
      await setRange('#audio-end', 12.035);
      a = await audioState();
      assert.ok(Math.abs(a.panel.sel.start - 0) < 0.011 && Math.abs(a.panel.sel.end - 12.035) < 0.06 && a.panel.sel.end - a.panel.sel.start <= 30 + 1e-6, `选满全片且不超过 30 秒上限：${JSON.stringify(a.panel.sel)}`);
      assert.match(await page.locator('#audio-span-label').innerText(), /已选 12\.0 秒/);
      await page.click('#audio-reset-range');
      a = await audioState();
      assert.ok(Math.abs(a.panel.sel.start - 2.7) < 0.011 && Math.abs(a.panel.sel.end - 9.3) < 0.011, '恢复默认选区回到前后 3.3 秒');

      // 试听选区
      await setRange('#audio-start', 1.0);
      await setRange('#audio-end', 2.0);
      await page.click('#audio-preview');
      await waitFn(() => { const s = window.__frameLingo.getAudioState(); return s.panel.previewing && s.loop?.owner === 'panel' && Math.abs(s.loop.start - 1) < 0.011 && Math.abs(s.loop.end - 2) < 0.011; }, 3000, 'manual range preview');
      await page.waitForTimeout(1300);
      let preview = await page.evaluate(() => { const fl = window.__frameLingo; return { t: fl.player.getTime(), loop: fl.getAudioState().loop, paused: fl.player.video.paused }; });
      assert.ok(preview.loop && preview.t >= 0.95 && preview.t <= 2.06 && !preview.paused, `试听应在选区内循环：${JSON.stringify(preview)}`);
      await page.click('#audio-preview');
      await waitFn(() => window.__frameLingo.getAudioState().loop === null, 3000, 'manual preview stopped');

      // 静音选区（只有 0–0.5s 静音）：自动纠错开启时报「没有检测到人声」
      await setRange('#audio-start', 0.05);
      await setRange('#audio-end', 0.45);
      await page.click('#audio-capture');
      await waitFn(() => { const s = window.__frameLingo.getAudioState(); return !s.panel.capturing && s.panel.error; }, 10000, 'silence capture error');
      a = await audioState();
      assert.match(a.panel.error, /没有检测到人声/);
      assert.equal(a.clip, null, '失败时不应留下原声片段');
      await page.locator('#audio-result .audio-error').waitFor({ state: 'visible' });
      assert.match(await page.locator('#audio-result').innerText(), /没有检测到人声，请调整选区再截取/);
      await page.click('#audio-done');
      await page.locator('#modal-audio').waitFor({ state: 'hidden' });
      assert.equal(await page.evaluate(() => window.__frameLingo.player.video.paused), true);
      assert.equal((await audioState()).clip, null);
      assert.match(await page.locator('#ai-panel .frame-audio').innerText(), /无字幕时间轴/);
    });

    // ============================================================
    await step('A8 高音质模式：设置里切换高音质并持久化；原速采集原采样率立体声 WAV，音质与体积同步提升', async () => {
      await page.click('#btn-settings-top');
      await page.locator('#modal-settings:not(.hidden)').waitFor({ state: 'visible' });
      await page.locator('#audio-prefs').scrollIntoViewIfNeeded();
      const prefText = await page.locator('#audio-prefs').innerText();
      assert.match(prefText, /原声音质/);
      assert.match(prefText, /高音质/);
      assert.equal(await page.locator('#audio-pref-quality').inputValue(), 'standard');
      await page.selectOption('#audio-pref-quality', 'high');
      await waitFn(() => document.querySelector('#audio-pref-quality')?.value === 'high' && JSON.parse(localStorage.getItem('fl.audioPrefs.v1') || '{}').quality === 'high', 3000, 'quality high saved');
      assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('fl.audioPrefs.v1') || '{}')), { autoSaveToNotes: true, autoTrim: true, quality: 'high' });
      await page.evaluate(() => { document.querySelector('#toasts')?.replaceChildren(); });
      await page.locator('#audio-prefs').screenshot({ path: path.join(SHOT_DIR, 'audio-04-quality-pref.png') });
      await page.click('#modal-settings .icon-close');
      await page.locator('#modal-settings').waitFor({ state: 'hidden' });

      // 回放音质为高：重新打开原声面板并截取同一段
      await page.click('#ai-panel [data-action="audio-range"]');
      await page.locator('#modal-audio:not(.hidden)').waitFor({ state: 'visible' });
      const hint = await page.locator('#audio-hint').innerText();
      assert.match(hint, /当前音质：高音质/);
      await setRange('#audio-start', 3.95);
      await setRange('#audio-end', 5.05);
      const t0 = Date.now();
      await page.click('#audio-capture');
      await waitFn(() => window.__frameLingo.getAudioState().panel.capturing === true, 3000, 'high capture started');
      await waitFn(() => { const s = window.__frameLingo.getAudioState(); return !s.panel.capturing && s.panel.clip; }, 15000, 'high capture finished');
      const elapsed = Date.now() - t0;
      const hiState = await audioState();
      const hi = hiState.clip;
      assert.ok(hi, '高音质截取应成功');
      assert.equal(hi.quality, 'high');
      assert.equal(hi.captureSpeed, 1, '高音质使用原速采集以保留完整频宽');
      assert.ok(hi.sampleRate >= 44100, `高音质应保留原采样率：${hi.sampleRate}`);
      assert.equal(hi.channels, 2, '高音质保留立体声双声道');
      assert.ok(hi.bytes > 120000, `高音质 WAV 体积应明显大于标准音质：${hi.bytes}`);
      assert.ok(elapsed >= 1200, `高音质按原速采集（约 3 秒）而非倍速：${elapsed}ms`);
      const hiInfo = await page.evaluate(async (url) => {
        const mod = await import('/js/audio-clip.js');
        const bin = atob(url.split(',')[1] || '');
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
        return mod.readWavInfo(bytes);
      }, await page.evaluate(() => window.__frameLingo.getAudioClipData()));
      assert.equal(hiInfo.channels, 2);
      assert.equal(hiInfo.sampleRate, hi.sampleRate);
      assert.equal(hiInfo.bits, 16);
      assert.ok(hiInfo.sampleRate >= 44100 && hiInfo.dataSize > 120000);
      assert.ok(Math.abs(hiInfo.duration - hi.duration) < 0.06, `高音质 WAV 时长一致：${hiInfo.duration} vs ${hi.duration}`);
      const hiResult = await page.locator('#audio-result').innerText();
      assert.match(hiResult, /高音质/);
      assert.match(hiResult, /立体声/);
      await page.screenshot({ path: path.join(SHOT_DIR, 'audio-05-high-quality-result.png') });
      await page.click('#audio-done');
      await page.locator('#modal-audio').waitFor({ state: 'hidden' });
      assert.equal(await page.evaluate(() => window.__frameLingo.player.video.paused), true);
      // 切回标准音质，避免影响后续用例 / 默认偏好
      await page.click('#btn-settings-top');
      await page.locator('#modal-settings:not(.hidden)').waitFor({ state: 'visible' });
      await page.locator('#audio-prefs').scrollIntoViewIfNeeded();
      await page.selectOption('#audio-pref-quality', 'standard');
      await waitFn(() => JSON.parse(localStorage.getItem('fl.audioPrefs.v1') || '{}').quality === 'standard', 3000, 'quality standard restored');
      await page.click('#modal-settings .icon-close');
      await page.locator('#modal-settings').waitFor({ state: 'hidden' });
    });

    // ============================================================
    await step('A9 导出 / 导入：JSON 备份含 audioClips；Markdown 带「## 原声」段落（本机导出 / 文件夹链接）；清空后导入还原并可播放', async () => {
      await page.click('#tab-btn-notes');
      await page.locator('#notes-list .note-card').first().waitFor({ state: 'visible' });
      assert.equal(await page.locator('#notes-list .note-card').count(), 2);
      assert.equal(await page.locator('#notes-list .note-audio-btn').count(), 2, '两条笔记都已保存原声');

      // Markdown 构建（本机导出 / 文件夹同步带链接）
      const md = await page.evaluate(async () => {
        const fl = window.__frameLingo;
        const n = fl.notes.notes.find((x) => (x.audioClips || []).length === 1);
        const mod = await import('/js/notes.js');
        return {
          title: n.title, clipText: n.audioClips[0].text,
          plain: mod.buildNoteMarkdown(n),
          linked: mod.buildNoteMarkdown(n, '', { audioFiles: ['原声1.wav'] }),
        };
      });
      assert.ok(md.plain.includes('\n## 原声\n'), 'Markdown 应有「## 原声」段落');
      assert.ok(md.plain.includes(`- 原声 1（0:01.`) && md.plain.includes(md.clipText.slice(0, 20)), `本机导出不带文件链接：${md.plain.slice(-260)}`);
      assert.ok(!md.plain.includes('](原声1.wav)'));
      assert.ok(md.linked.includes('[原声 1（0:01.') && md.linked.includes(`](${encodeURI('原声1.wav')})`), '文件夹同步时 Markdown 链接到旁路 WAV');
      const iDialogue = md.linked.indexOf('## 台词原文');
      const iAudio = md.linked.indexOf('## 原声');
      assert.ok(iDialogue >= 0, '导出的 Markdown 应包含「## 台词原文」');
      assert.ok(iAudio > iDialogue, '原声（语音）段应位于台词原文下方');

      // JSON 导出
      const [download] = await Promise.all([
        page.waitForEvent('download', { timeout: 8000 }),
        page.click('#btn-notes-export'),
      ]);
      const jsonPath = path.join(TMP_DIR, 'audio-notes.json');
      await download.saveAs(jsonPath);
      const payload = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
      assert.equal(payload.notes.length, 2);
      assert.equal(payload.notes.every((n) => Array.isArray(n.audioClips) && n.audioClips.length >= 1), true, 'JSON 备份应包含原声片段');
      assert.equal(payload.notes.find((n) => n.audioClips.length === 2).audioClips[1].duration > 1.2, true);
      assert.equal(payload.notes.every((n) => n.audioClips.every((c) => c.dataUrl.startsWith('data:audio/wav;base64,'))), true);
      assert.ok(fs.statSync(jsonPath).size > 120000, '备份文件应包含 WAV 数据');

      // 清空 IndexedDB（并让内存状态同步）→ 导入刚才的 JSON
      await page.evaluate(async () => {
        const fl = window.__frameLingo;
        const db = await import('/js/db.js');
        for (const n of fl.notes.notes) await db.dbDeleteNote(n.id);
        fl.notes.notes = [];
        fl.notes.renderList();
      });
      await page.reload({ waitUntil: 'networkidle' });
      await waitFn(() => window.__frameLingo?.state?.view === 'landing', 10000, 'reloaded before import');
      await installTtsGuard();
      await waitFn(() => window.__frameLingo.notes.notes.length === 0, 8000, 'notes cleared');
      await page.setInputFiles('#input-notes-import', jsonPath);
      await page.locator('#modal-confirm:not(.hidden)').waitFor({ state: 'visible', timeout: 8000 });
      assert.match(await page.locator('#modal-confirm').innerText(), /找到 2 条笔记/);
      await page.click('#confirm-ok');
      await waitFn(() => window.__frameLingo.notes.notes.length === 2, 12000, 'imported 2 notes');
      assert.match(await page.locator('#toasts').innerText(), /已导入 2 条笔记/);
      const imported = await page.evaluate(() => window.__frameLingo.notes.notes.map((n) => ({
        id: n.id, clips: (n.audioClips || []).length, durations: (n.audioClips || []).map((c) => c.duration),
        prefix: n.audioClips?.[0]?.dataUrl?.slice(0, 22) || '', text: n.audioClips?.[0]?.text || '', source: n.audioClips?.[0]?.source || '',
      })));
      const two = imported.find((n) => n.clips === 2);
      const one = imported.find((n) => n.clips === 1);
      assert.ok(two && one, `导入后原声片段数量应保留：${JSON.stringify(imported)}`);
      assert.equal(two.prefix, 'data:audio/wav;base64,');
      assert.equal(one.prefix, 'data:audio/wav;base64,');
      assert.equal(two.source, 'cue');
      assert.equal(one.source, 'cue');
      assert.ok(two.durations[1] > 1.2, '导入后追加的原声时长保留');
      // 打开导入后的笔记，编辑器列出两段原声并可正常播放
      await page.evaluate((id) => window.__frameLingo.notes.openEditor(id), two.id);
      await page.locator('#modal-note:not(.hidden)').waitFor({ state: 'visible' });
      await page.locator('#ne-audio:not(.hidden)').waitFor({ state: 'visible' });
      assert.equal(await page.locator('#ne-audio .ne-audio-item').count(), 2, '编辑器列出两段原声');
      assert.match(await page.locator('#ne-audio').innerText(), /2 段 · 随时可听/);
      await page.click('#ne-audio .ne-audio-item:nth-child(2) .ne-audio-play');
      await waitFn(() => { const s = window.__frameLingo.notes.getAudioState(); return s.playing && s.loop === false; }, 2500, 'imported clip plays');
      await page.click('#ne-audio .ne-audio-item:nth-child(2) .ne-audio-play');
      await waitFn(() => !window.__frameLingo.notes.getAudioState().playing, 2500, 'imported clip stopped');
      await page.click('#ne-close');
      await waitFn(() => !window.__frameLingo.notes.isEditorOpen(), 4000, 'editor closed after import check');
      assert.equal(await page.evaluate(() => window.__ttsCalled), 0, '整个流程从未调用机器音');
      assert.deepEqual(pageErrors, [], `页面不应有脚本错误：${pageErrors.join('\n')}`);
    });
  } finally {
    if (results.some((r) => !r.ok)) {
      console.log('\n--- 本机服务输出（最后 1500 字）---');
      console.log(app.getOutput().slice(-1500));
    }
    await browser.close().catch(() => {});
    await app.stop();
    await mock.close?.().catch?.(() => {});
  }
}

let exitCode = 0;
try {
  await main();
  exitCode = results.some((r) => !r.ok) ? 1 : 0;
} catch (err) {
  exitCode = 1;
  console.error(`\n  \x1b[31m✗ 测试中断：${results.at(-1)?.name || '(未知步骤)'}\x1b[0m`);
  console.error(String(err?.stack || err).split('\n').slice(0, 10).join('\n'));
}
const passed = results.filter((r) => r.ok).length;
const failed = results.filter((r) => !r.ok).length;
console.log(`\n  原声测试完成：${passed} 通过，${failed} 失败，总耗时 ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
process.exit(exitCode);
