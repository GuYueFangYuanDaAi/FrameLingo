// 生成「原声截取」测试用的带音轨样本：tests/fixtures/audio/voice-sample.webm（320×180，12 秒，VP8 + Opus）
// 音轨：0–12 秒静音，仅在 1.0–2.5s（440Hz）/ 4.0–6.0s（660Hz）/ 8.0–9.5s（550Hz）三段有声音，用来验证静音收紧 / 字幕纠错。
// 运行：node scripts/make-audio-fixture.mjs
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { importPlaywright, findChromium, findFfmpeg } from './browser-env.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'tests', 'fixtures', 'audio');
const OUT_FILE = path.join(OUT_DIR, 'voice-sample.webm');

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const pw = await importPlaywright();
  const browser = await pw.chromium.launch({
    executablePath: findChromium(), headless: true,
    args: ['--autoplay-policy=no-user-gesture-required', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'],
  });
  const page = await browser.newPage();
  const b64 = await page.evaluate(async () => {
    const DURATION = 12;
    const canvas = document.createElement('canvas');
    canvas.width = 320; canvas.height = 180;
    const ctx = canvas.getContext('2d');
    const draw = (t) => {
      ctx.fillStyle = '#1a2740';
      ctx.fillRect(0, 0, 320, 180);
      ctx.fillStyle = '#2b3d62';
      ctx.fillRect(0, 130, 320, 50);
      ctx.fillStyle = '#f5a95f';
      ctx.beginPath();
      ctx.arc(40 + (t / DURATION) * 240, 90, 12, 0, Math.PI * 2);
      ctx.fill();
    };
    draw(0);
    const videoStream = canvas.captureStream(10);
    const ac = new AudioContext({ sampleRate: 48000 });
    await ac.resume();
    const dest = ac.createMediaStreamDestination();
    const master = ac.createGain();
    master.gain.value = 1;
    master.connect(dest);
    const bursts = [[1.0, 2.5, 440], [4.0, 6.0, 660], [8.0, 9.5, 550]];
    for (const [start, end, freq] of bursts) {
      const osc = ac.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const g = ac.createGain();
      g.gain.value = 0;
      g.gain.setValueAtTime(0, ac.currentTime);
      g.gain.setValueAtTime(0.22, ac.currentTime + start);
      g.gain.setValueAtTime(0.22, ac.currentTime + end);
      g.gain.setValueAtTime(0, ac.currentTime + end + 0.02);
      osc.connect(g); g.connect(master);
      osc.start();
      osc.stop(ac.currentTime + DURATION + 0.2);
    }
    const tracks = [...videoStream.getVideoTracks(), ...dest.stream.getAudioTracks()];
    const stream = new MediaStream(tracks);
    const mime = ['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/webm'].find((m) => MediaRecorder.isTypeSupported(m)) || '';
    const rec = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: 160000, audioBitsPerSecond: 48000 } : undefined);
    const chunks = [];
    rec.ondataavailable = (ev) => { if (ev.data && ev.data.size) chunks.push(ev.data); };
    const done = new Promise((resolve) => { rec.onstop = resolve; });
    rec.start(200);
    const t0 = performance.now();
    await new Promise((resolve) => {
      const tick = () => {
        const t = (performance.now() - t0) / 1000;
        draw(Math.min(t, DURATION));
        if (t >= DURATION) resolve(); else setTimeout(tick, 80);
      };
      tick();
    });
    rec.stop();
    await done;
    const blob = new Blob(chunks, { type: mime || 'video/webm' });
    const buf = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    const CH = 0x8000;
    for (let i = 0; i < buf.length; i += CH) bin += String.fromCharCode.apply(null, buf.subarray(i, i + CH));
    return btoa(bin);
  });
  const out = Buffer.from(b64, 'base64');
  // MediaRecorder 录出来的 webm duration 为 Infinity，用 ffmpeg -c copy 重封装写入真实时长（与 make-demo 相同做法）
  const rawFile = path.join(OUT_DIR, 'voice-sample.raw.webm');
  fs.writeFileSync(rawFile, out);
  let saved = out.length;
  const ffmpeg = findFfmpeg();
  if (ffmpeg) {
    try {
      execFileSync(ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-i', rawFile, '-c', 'copy', OUT_FILE], { stdio: 'inherit' });
      saved = fs.statSync(OUT_FILE).size;
      console.log(`[audio-fixture] 已用 ffmpeg 重封装（写入时长信息）：${ffmpeg}`);
      fs.rmSync(rawFile, { force: true });
    } catch (err) {
      console.warn('[audio-fixture] ffmpeg 重封装失败，将直接使用原始录制文件：', err.message);
      fs.renameSync(rawFile, OUT_FILE);
    }
  } else {
    console.warn('[audio-fixture] 未找到 ffmpeg，将直接使用原始录制文件（duration 可能为 Infinity）');
    fs.renameSync(rawFile, OUT_FILE);
  }
  console.log(`已生成 ${path.relative(ROOT, OUT_FILE)}（${saved} 字节）`);
  await browser.close();
}

main().catch((err) => { console.error(err); process.exit(1); });
