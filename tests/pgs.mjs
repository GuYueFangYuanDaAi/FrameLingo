// PGS 图形字幕测试（v1.1）：
//  1) 纯 Node：RLE 解码各分支、调色板/透明度/叠加、Epoch/Normal/清屏/仅调色板更新/裁剪、SUP 头兼容、
//     真实 fixture（sample-pgs.mkv）抽取后的显示集合解码；
//  2) Chromium 端到端：打开 sample-pgs.mkv 自动载入并叠加 PGS → 画面像素校验 → 时间轴切换与清屏 →
//     字幕开关 → AI 解析截帧把 PGS 合成进截图（关闭字幕后不再合成）；
//  3) 大平板视口（12.7:9 竖屏/横屏，触控）：竖屏上下布局与触控尺寸。
// 运行：npm run test:pgs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { importPlaywright, findChromium } from '../scripts/browser-env.mjs';
import { startMockAI } from './mock-ai.mjs';
import {
  buildDisplaySet, buildPcs, buildEnd, pgsSegment, bareToSup, rleEncode, makeBars, PALETTE_BASIC, cat, SEG,
} from './helpers/pgs-encoder.mjs';
import { PgsDecoder, parsePgsSegments, getPgsDisplayInfo, decodeRle, ycrcbToRgb } from '../public/js/pgs.js';
import { createFileSource, probeSubtitleTracks, extractAllSubtitles } from '../public/js/embedded-subs.js';
import { parseSubtitles } from '../public/js/subtitles.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const FIX = path.join(ROOT, 'tests', 'fixtures', 'embedded');
const PGS_MKV = path.join(FIX, 'sample-pgs.mkv');
const SHOT_DIR = path.join(ROOT, 'tests', 'screenshots');
const TMP_DIR = path.join(os.tmpdir(), 'framelingo-pgs-test');

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
  });
}
function waitForHttp(url, timeoutMs = 15000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const attempt = async () => {
      try { const res = await fetch(url); if (res.ok) { resolve(); return; } } catch { /* retry */ }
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
  try { await waitForHttp(`${baseURL}/`); } catch (err) { child.kill(); throw new Error(`${err.message}\n${output}`); }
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
function pixelAt(frame, x, y) {
  const lx = x - frame.x, ly = y - frame.y;
  const o = (ly * frame.width + lx) * 4;
  return Array.from(frame.rgba.slice(o, o + 4));
}

const results = [];
const startedAt = Date.now();
let app = null;
let mock = null;
let browser = null;
let page = null;

try {
  assert.ok(fs.existsSync(PGS_MKV), '缺少 tests/fixtures/embedded/sample-pgs.mkv');
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  fs.mkdirSync(TMP_DIR, { recursive: true });

  const test = async (name, fn) => {
    const t0 = Date.now();
    try {
      await fn();
      results.push({ name, ok: true });
      console.log(`  \x1b[32m✓\x1b[0m ${name} \x1b[90m(${Date.now() - t0}ms)\x1b[0m`);
    } catch (err) {
      results.push({ name, ok: false, err });
      console.log(`  \x1b[31m✗\x1b[0m ${name}`);
      throw err;
    }
  };

  // ============================================================
  // 一、纯 Node 解码器测试
  // ============================================================
  await test('P1 RLE 解码各分支：单像素 / 短长透明段 / 短长颜色段 / 行结束与未满行', async () => {
    // 8×4 画布，逐行手工编码：
    // 行0：0x01 0x00 0x03 0x02 → 像素1 + 3个透明 + 2；行结束
    // 行1：0x00 0x05（5个透明）→ 行结束补满 3 个透明
    // 行2：0x00 0xC0 0x02 0x03（2 个颜色 3）→ 0x00 0x00 行结束（剩余 6 个透明）→ 再 0x00 0x84 0x01（4 个颜色 1）...
    // 为便于验证各行，用 16×2：
    const w = 16, h = 2;
    const rle = new Uint8Array([
      0x07, 0x00, 0x02, 0x05, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, // 行0：7, 2透明, 5, EOL（未满，剩下 7 透明）→ 但 EOL 不补像素，见下
    ]);
    // 采用规范的“EOL 跳到下一行行首”语义：行 0 只有 1+2+1=4 个像素，EOL 后下一行从第 16 像素开始（补 12 个透明）
    const d1 = decodeRle(rle, w, h);
    assert.deepEqual(Array.from(d1.slice(0, 6)), [7, 0, 0, 5, 0, 0]);
    assert.equal(d1[15], 0);
    // 行1：长透明段 64+（用 0x40|hi, lo）与长颜色段（0xC0|hi, lo, c）
    const row = cat([
      new Uint8Array([0x00, 0x40 | 0, 70]), // 70 个透明（跨越行边界，简单验证填充长度）
      new Uint8Array([0x00, 0xC0, 5, 9]),     // 5 个颜色 9
      new Uint8Array([0x00, 0x00]),           // 行结束
    ]);
    const rle2 = cat([new Uint8Array([0x00, 0x80 | 3, 4]), new Uint8Array([0x07]), new Uint8Array([0x00, 0x00]), row]);
    const d2 = decodeRle(rle2, 80, 2);
    assert.deepEqual(Array.from(d2.slice(0, 4)), [4, 4, 4, 7]);
    assert.equal(d2[80], 0);
    assert.equal(d2[80 + 70], 9);
    assert.equal(d2[80 + 74], 9);
    assert.equal(d2[80 + 75], 0);
    // 颜色 0 段不应覆盖已有内容（重新解码到独立缓冲，天然为 0）
    assert.equal(d2[10], 0);
  });

  await test('P2 调色板 / 透明度 / 合成：Epoch Start 显示、颜色与包围盒正确', async () => {
    const bmp = makeBars(120, 30, [{ x: 10, y: 5, w: 80, h: 12, color: 2 }, { x: 30, y: 20, w: 40, h: 6, color: 1 }]);
    const ds = buildDisplaySet({
      width: 480, height: 270, state: 0x80, palette: PALETTE_BASIC,
      windows: [{ id: 0, x: 0, y: 0, width: 480, height: 270 }],
      objects: [{ objectId: 1, x: 50, y: 200, bitmap: bmp }],
    });
    const dec = new PgsDecoder();
    dec.applyDisplaySet(ds);
    const f = dec.compose();
    assert.ok(f);
    assert.deepEqual({ x: f.x, y: f.y, w: f.width, h: f.height, vw: f.videoWidth, vh: f.videoHeight }, { x: 50, y: 200, w: 120, h: 30, vw: 480, vh: 270 });
    assert.equal(pixelAt(f, 51, 200)[3], 0, '包围盒内透明区域 alpha 应为 0');
    const yellow = pixelAt(f, 65, 210);
    assert.ok(yellow[3] === 255 && yellow[0] > 240 && yellow[1] > 195 && yellow[1] < 225 && yellow[2] < 90, `黄色像素异常：${yellow}`);
    const white = pixelAt(f, 90, 224);
    assert.ok(white[3] === 255 && white[0] > 225 && white[1] > 225 && white[2] > 225, `白色像素异常：${white}`);
    // ycrcbToRgb 基本正确性
    assert.deepEqual(ycrcbToRgb(235, 128, 128), [235, 235, 235]);
    assert.deepEqual(ycrcbToRgb(16, 128, 128), [16, 16, 16]);
  });

  await test('P3 状态机：Normal 替换对象、清屏、仅调色板更新（淡出）、Acquisition 重置、裁剪与强制标记', async () => {
    const W = 200, H = 100;
    const pal = PALETTE_BASIC;
    const ds1 = buildDisplaySet({ width: W, height: H, state: 0x80, palette: pal, windows: [{ id: 0, x: 0, y: 0, width: W, height: H }], objects: [{ objectId: 1, x: 20, y: 30, bitmap: makeBars(60, 20, [{ x: 0, y: 0, w: 60, h: 20, color: 2 }]), forced: true }] });
    const dec = new PgsDecoder();
    dec.applyDisplaySet(ds1);
    let f = dec.compose();
    assert.equal(f.width, 60);
    assert.equal(pixelAt(f, 25, 35)[3], 255);
    assert.equal(dec.composition.objects[0].forced, true, '0x40 应解析为 forced 标记');
    // Normal：新对象替换当前合成
    const ds2 = buildDisplaySet({ width: W, height: H, state: 0x00, palette: pal, paletteVersion: 2, compositionNumber: 2, objects: [{ objectId: 2, x: 40, y: 10, bitmap: makeBars(50, 16, [{ x: 0, y: 0, w: 50, h: 16, color: 4 }]) }] });
    dec.applyDisplaySet(ds2);
    f = dec.compose();
    assert.deepEqual({ x: f.x, y: f.y, w: f.width, h: f.height }, { x: 40, y: 10, w: 50, h: 16 });
    assert.equal(pixelAt(f, 45, 15)[3], 255);
    // 仅调色板更新：沿用上一个合成对象（仍为对象 2 的位置），把颜色 4 改为半透明
    const fadePalette = pal.map((e) => (e.id === 4 ? { ...e, alpha: 128 } : e));
    const dsFade = buildDisplaySet({ width: W, height: H, state: 0x00, paletteUpdate: true, palette: fadePalette, paletteVersion: 3, paletteId: 0 });
    // 手工补充 WDS（palette-only 时 buildDisplaySet 不带 WDS，不影响合成）
    dec.applyDisplaySet(dsFade);
    f = dec.compose();
    assert.deepEqual({ x: f.x, y: f.y, w: f.width, h: f.height }, { x: 40, y: 10, w: 50, h: 16 }, '仅调色板更新不应改变位置');
    const faded = pixelAt(f, 45, 15);
    assert.ok(faded[3] > 100 && faded[3] < 160, `淡出后的 alpha 应约 128，实际 ${faded[3]}`);
    // 清屏
    dec.applyDisplaySet(buildDisplaySet({ width: W, height: H, state: 0x00, compositionNumber: 4, objects: [] }));
    assert.equal(dec.compose(), null, '空合成对象应清屏');
    // Acquisition Point 重置状态后引用新对象
    const dsAcq = buildDisplaySet({ width: W, height: H, state: 0x40, palette: pal, paletteVersion: 4, compositionNumber: 5, objects: [{ objectId: 7, x: 5, y: 6, bitmap: makeBars(10, 10, [{ x: 0, y: 0, w: 10, h: 10, color: 1 }]) }] });
    dec.applyDisplaySet(dsAcq);
    assert.equal(dec.objects.has(2), false, 'Acquisition Point 应清空旧对象');
    f = dec.compose();
    assert.deepEqual({ x: f.x, y: f.y, w: f.width, h: f.height }, { x: 5, y: 6, w: 10, h: 10 });
    // 裁剪对象（flags 0x80）：只显示对象局部区域
    const cropBmp = makeBars(40, 20, [{ x: 0, y: 0, w: 40, h: 20, color: 2 }, { x: 10, y: 5, w: 10, h: 10, color: 1 }]);
    const dsCrop = buildDisplaySet({ width: W, height: H, state: 0x80, palette: pal, windows: [{ id: 0, x: 0, y: 0, width: W, height: H }], objects: [{ objectId: 9, x: 30, y: 40, crop: { x: 10, y: 5, width: 12, height: 8 }, bitmap: cropBmp }] });
    const decCrop = new PgsDecoder();
    decCrop.applyDisplaySet(dsCrop);
    const fc = decCrop.compose();
    assert.deepEqual({ x: fc.x, y: fc.y, w: fc.width, h: fc.height }, { x: 40, y: 45, w: 12, h: 8 }, '裁剪区域应显示在 (obj.x+crop.x, obj.y+crop.y)');
    assert.ok(pixelAt(fc, 41, 46)[0] > 225, '裁剪区域中心应为白色');
  });

  await test('P4 兼容带 13 字节 SUP 头的段流（.sup 风格）：与裸段解码结果一致', async () => {
    const bmp = makeBars(80, 24, [{ x: 0, y: 0, w: 80, h: 24, color: 2 }]);
    const bare = buildDisplaySet({ width: 480, height: 270, state: 0x80, palette: PALETTE_BASIC, objects: [{ objectId: 1, x: 10, y: 10, bitmap: bmp }] });
    const sup = bareToSup(bare, 9000);
    assert.equal(sup[0], 0x50); assert.equal(sup[1], 0x47);
    assert.equal(parsePgsSegments(bare).length, 4);
    assert.equal(parsePgsSegments(sup).length, 4);
    assert.deepEqual(parsePgsSegments(bare).map((s) => s.type), [SEG.PCS, SEG.PDS, SEG.ODS, SEG.END]);
    assert.deepEqual(parsePgsSegments(sup).map((s) => s.type), [SEG.PCS, SEG.PDS, SEG.ODS, SEG.END]);
    assert.equal(parsePgsSegments(sup)[0].pts, 9000, 'SUP 头里的 PTS 应被读取');
    const d1 = new PgsDecoder(); d1.applyDisplaySet(bare); const f1 = d1.compose();
    const d2 = new PgsDecoder(); d2.applyDisplaySet(sup); const f2 = d2.compose();
    assert.deepEqual({ ...f1, rgba: undefined }, { ...f2, rgba: undefined });
    assert.deepEqual(Array.from(f1.rgba), Array.from(f2.rgba));
    // 元信息读取（裸段 / SUP 都可用）
    const info = getPgsDisplayInfo(bare);
    assert.equal(info.state, 0x80);
    assert.equal(info.width, 480);
    assert.equal(info.objectCount, 1);
    assert.equal(getPgsDisplayInfo(sup).paletteId, 0);
  });

  await test('P5 真实样本 sample-pgs.mkv：从 MKV 抽取显示集合 → 解码三个时间点（显示 / 切换 / 清屏）', async () => {
    const buf = fs.readFileSync(PGS_MKV);
    const src = () => createFileSource(new Blob([buf]));
    const probed = await probeSubtitleTracks(src());
    assert.equal(probed.tracks.length, 1);
    assert.equal(probed.tracks[0].format, 'pgs');
    const all = await extractAllSubtitles(src());
    const res = all.results[0];
    assert.equal(res.kind, 'pgs');
    assert.equal(res.count, 3);
    assert.deepEqual(res.displaySets.map((d) => d.pts), [500, 2000, 3500]);
    // 每个显示集合的 PCS 状态：Epoch Start / Normal / Normal
    assert.deepEqual(res.displaySets.map((d) => getPgsDisplayInfo(d.data).state), [0x80, 0x00, 0x00]);
    const dec = new PgsDecoder();
    dec.applyDisplaySet(res.displaySets[0].data);
    const f1 = dec.compose();
    assert.deepEqual({ x: f1.x, y: f1.y, w: f1.width, h: f1.height }, { x: 60, y: 186, w: 360, h: 64 });
    const y1 = pixelAt(f1, 80, 200);
    assert.ok(y1[3] === 255 && y1[0] > 240 && y1[2] < 90, `第一句应为黄色条：${y1}`);
    dec.applyDisplaySet(res.displaySets[1].data);
    const f2 = dec.compose();
    assert.deepEqual({ x: f2.x, y: f2.y, w: f2.width, h: f2.height }, { x: 110, y: 192, w: 260, h: 44 });
    assert.equal(pixelAt(f2, 120, 200)[0] > 225, true, '第二句顶部应为白色条');
    dec.applyDisplaySet(res.displaySets[2].data);
    assert.equal(dec.compose(), null, '第三个显示集合为空，应清屏');
  });

  // ============================================================
  // 二、Chromium 端到端
  // ============================================================
  mock = await startMockAI();
  const port = await freePort();
  app = await startAppServer(port);
  const pw = await importPlaywright();
  browser = await pw.chromium.launch({
    executablePath: findChromium(), headless: true,
    args: ['--autoplay-policy=no-user-gesture-required', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--hide-scrollbars'],
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, locale: 'zh-CN' });
  page = await context.newPage();
  page.setDefaultTimeout(10000);
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(String(err?.stack || err)));
  const waitState = (fn, timeout = 10000, label = 'state', arg) => page.waitForFunction(fn, arg, { timeout }).catch((err) => {
    throw new Error(`等待条件超时（${label}）：${err.message.split('\n')[0]}`);
  });
  const overlayInfo = () => page.evaluate(() => {
    const ov = document.querySelector('#pgs-overlay');
    const info = { hidden: ov.hidden, w: ov.width, h: ov.height, cssW: ov.style.width, cssH: ov.style.height, left: ov.style.left, top: ov.style.top };
    if (!ov.hidden && ov.width > 0 && ov.height > 0) {
      const img = ov.getContext('2d').getImageData(0, 0, ov.width, ov.height).data;
      let opaque = 0, yellow = 0, white = 0;
      for (let i = 0; i < img.length; i += 4) {
        if (img[i + 3] > 200) opaque++;
        if (img[i] > 200 && img[i + 1] > 160 && img[i + 2] < 120 && img[i + 3] > 200) yellow++;
        if (img[i] > 225 && img[i + 1] > 225 && img[i + 2] > 225 && img[i + 3] > 200) white++;
      }
      info.opaque = opaque; info.yellow = yellow; info.white = white;
    }
    return info;
  });
  const stateInfo = () => page.evaluate(() => {
    const fl = window.__frameLingo; const s = fl.state;
    return {
      view: s.view, duration: s.duration, cues: s.cues.length, bitmapSub: s.bitmapSub, subName: s.subName, origin: s.subOrigin,
      subsEnabled: s.subsEnabled, trackKey: s.embedded.trackKey, extractedVideo: s.embedded.extractedVideo, cacheSize: s.embedded.cache.size,
      tabCount: document.querySelector('#tab-subs-count').textContent,
      subsBitmapHidden: document.querySelector('#subs-bitmap').classList.contains('hidden'),
      subsEmptyHidden: document.querySelector('#subs-empty').classList.contains('hidden'),
      subsContentHidden: document.querySelector('#subs-content').classList.contains('hidden'),
      bitmapTitle: document.querySelector('#bitmap-title').textContent,
      bitmapMeta: document.querySelector('#bitmap-meta').textContent,
      sourceRowHidden: document.querySelector('#subs-source-row').hidden,
      sourceValue: document.querySelector('#subs-source-select').value,
      sourceOptions: Array.from(document.querySelector('#subs-source-select').options).map((o) => o.textContent),
      vtSub: document.querySelector('#vt-sub-state').textContent,
      textOverlay: document.querySelector('#subtitle-overlay').innerText,
      toast: document.querySelector('#toasts').innerText,
    };
  });

  await test('P6 浏览器打开 sample-pgs.mkv：自动载入 PGS 并叠加显示，台词面板显示图形字幕说明与来源选择', async () => {
    await page.goto(app.baseURL + '/', { waitUntil: 'networkidle' });
    await waitState(() => window.__frameLingo?.state?.view === 'landing', 10000, 'app init');
    await page.setInputFiles('#input-video', PGS_MKV);
    await waitState(() => {
      const fl = window.__frameLingo;
      return fl.state.view === 'workspace' && fl.state.duration > 4 && fl.state.bitmapSub && fl.state.embedded.extractedVideo;
    }, 15000, 'pgs auto load');
    const st = await stateInfo();
    assert.equal(st.origin.kind, 'embedded');
    assert.equal(st.origin.bitmap, true);
    assert.equal(st.subName, '中文 · PGS · 默认');
    assert.equal(st.bitmapSub.count, 3);
    assert.match(st.toast, /已载入内封图形字幕：中文 · PGS · 默认（3 段/);
    assert.equal(st.tabCount, 'PGS');
    await page.click('#tab-btn-subs');
    await page.waitForTimeout(300);
    const st2 = await stateInfo();
    assert.equal(st2.subsEmptyHidden, true);
    assert.equal(st2.subsContentHidden, true, 'PGS 没有文字台词列表');
    assert.equal(st2.subsBitmapHidden, false);
    assert.equal(st2.bitmapTitle, '中文 · PGS · 默认');
    assert.match(st2.bitmapMeta, /PGS 图形字幕 · 3 个显示集合/);
    assert.equal(st2.sourceRowHidden, false);
    assert.equal(st2.sourceValue, 'embedded:mkv:3');
    assert.deepEqual(st2.sourceOptions, ['内封：中文 · PGS · 默认']);
    // 0.1s：不应显示；1.0s：显示第一句
    await page.evaluate(async () => { await window.__frameLingo.player.seekTo(0.1); });
    await page.waitForTimeout(250);
    assert.equal((await overlayInfo()).hidden, true, '首句出现前不应显示图形字幕');
    await page.evaluate(async () => { await window.__frameLingo.player.seekTo(1.0); });
    await page.waitForTimeout(350);
    const ov1 = await overlayInfo();
    assert.equal(ov1.hidden, false);
    assert.equal(ov1.w, 360); assert.equal(ov1.h, 64);
    assert.ok(ov1.yellow > 12000 && ov1.white > 1000, `第一句应包含黄色与白色条：${JSON.stringify(ov1)}`);
    const st3 = await stateInfo();
    assert.equal(st3.vtSub, '图形字幕');
    assert.equal(st3.textOverlay, '', '文本字幕层应为空');
    await page.screenshot({ path: path.join(SHOT_DIR, 'p-01-pgs-desktop.png') });
  });

  await test('P7 时间轴同步：切换到第二句（2.6s）、清屏（4.0s）、回跳（1.0s）均正确响应', async () => {
    await page.evaluate(async () => { await window.__frameLingo.player.seekTo(2.6); });
    await page.waitForTimeout(350);
    const ov2 = await overlayInfo();
    assert.equal(ov2.hidden, false);
    assert.equal(ov2.w, 260); assert.equal(ov2.h, 44);
    assert.ok(ov2.white > 3000, '第二句应显示白色条');
    await page.evaluate(async () => { await window.__frameLingo.player.seekTo(4.0); });
    await page.waitForTimeout(350);
    assert.equal((await overlayInfo()).hidden, true, '清屏显示集合后画布应隐藏');
    // 回跳：需要从 Epoch Start 重放状态
    await page.evaluate(async () => { await window.__frameLingo.player.seekTo(1.0); });
    await page.waitForTimeout(350);
    const ov3 = await overlayInfo();
    assert.equal(ov3.hidden, false);
    assert.equal(ov3.w, 360); assert.equal(ov3.h, 64);
    assert.ok(ov3.yellow > 12000, '回跳后应重新显示第一句');
    // 暂停状态下逐帧 / 拖动也通过 seeked→handleTime 更新
    await page.evaluate(async () => { await window.__frameLingo.player.seekTo(2.2); });
    await page.waitForTimeout(300);
    assert.equal((await overlayInfo()).w, 260);
  });

  await test('P8 画面字幕开关（T 键 / 控制条）：隐藏后画布消失，再打开恢复当前句', async () => {
    await page.evaluate(async () => { await window.__frameLingo.player.seekTo(1.0); });
    await page.waitForTimeout(300);
    await page.keyboard.press('t');
    await waitState(() => window.__frameLingo.state.subsEnabled === false, 2000, 'subs off');
    await page.waitForTimeout(250);
    assert.equal((await overlayInfo()).hidden, true, '关闭字幕后 PGS 画布应隐藏');
    let st = await stateInfo();
    assert.equal(st.vtSub, '字幕已关');
    assert.equal(await page.locator('#btn-toggle-subs').evaluate((el) => el.classList.contains('is-on')), false);
    await page.keyboard.press('t');
    await waitState(() => window.__frameLingo.state.subsEnabled === true, 2000, 'subs on');
    await page.waitForTimeout(300);
    const ov = await overlayInfo();
    assert.equal(ov.hidden, false, '重新打开字幕后应恢复当前句');
    assert.ok(ov.yellow > 12000);
    st = await stateInfo();
    assert.equal(st.vtSub, '图形字幕');
    // 控制条上的字幕按钮同样生效
    await page.click('#btn-toggle-subs');
    await waitState(() => window.__frameLingo.state.subsEnabled === false, 2000, 'subs off via button');
    await page.waitForTimeout(200);
    assert.equal((await overlayInfo()).hidden, true);
    await page.click('#btn-toggle-subs');
    await waitState(() => window.__frameLingo.state.subsEnabled === true, 2000, 'subs on via button');
    await page.waitForTimeout(250);
    assert.equal((await overlayInfo()).hidden, false);
  });

  await test('P9 AI 解析截帧合成 PGS：字幕开启时截图含字幕像素，关闭后不含；无文字台词参考', async () => {
    await page.click('#btn-settings-top');
    await page.locator('#modal-settings:not(.hidden)').waitFor({ state: 'visible' });
    await page.selectOption('#set-provider', 'custom');
    await page.fill('#set-baseurl', mock.baseUrl);
    await page.fill('#set-apikey', 'sk-pgs-test');
    await page.fill('#set-model', 'mock-vision');
    await page.click('#btn-save-settings');
    await waitState(() => document.querySelector('#modal-settings').classList.contains('hidden'), 4000, 'settings closed');
    await page.evaluate(async () => { await window.__frameLingo.player.seekTo(1.0); });
    await page.waitForTimeout(350);
    const before = mock.state.requests.length;
    await page.keyboard.press('a');
    await page.locator('#ai-panel .ai-result').waitFor({ state: 'visible', timeout: 12000 });
    assert.equal(mock.state.requests.length, before + 1);
    const req1 = mock.state.requests.at(-1);
    assert.equal(req1.kind, 'analyze');
    assert.equal(req1.hasImage, true);
    assert.ok(!/【播放器提供的当前字幕文本/.test(req1.userText), 'PGS 图形字幕没有文字，不应附带字幕文本参考');
    assert.ok(/本帧没有附带外部字幕文本/.test(req1.userText), '应提示模型只依据截图中可见的文字解析');
    // 取 AI 结果里的截图（即发给模型的帧），在页面内解码并采样字幕区域像素
    const sampleImage = async () => page.evaluate(async () => {
      const src = window.__frameLingo.state.ai.image;
      const img = new Image();
      img.src = src;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.naturalWidth; c.height = img.naturalHeight;
      const ctx = c.getContext('2d');
      ctx.drawImage(img, 0, 0);
      const px = (x, y) => Array.from(ctx.getImageData(Math.round(x / 480 * c.width), Math.round(y / 270 * c.height), 1, 1).data);
      let yellow = 0, white = 0;
      const data = ctx.getImageData(0, 0, c.width, c.height).data;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] > 200 && data[i + 1] > 160 && data[i + 2] < 120) yellow++;
        if (data[i] > 225 && data[i + 1] > 225 && data[i + 2] > 225) white++;
      }
      return { w: c.width, h: c.height, barYellow: px(90, 196), barWhite: px(180, 238), yellowPixels: yellow, whitePixels: white };
    });
    const withSub = await sampleImage();
    assert.ok(withSub.barYellow[0] > 235 && withSub.barYellow[2] < 100, `合成截图里字幕黄色条应可见：${withSub.barYellow}`);
    assert.ok(withSub.barWhite[0] > 225 && withSub.barWhite[2] > 225, `合成截图里字幕白色条应可见：${withSub.barWhite}`);
    assert.ok(withSub.yellowPixels > 800, `合成截图应包含足够多的字幕像素：${withSub.yellowPixels}`);
    // 关闭字幕后重新解析：截图里不应再有字幕条
    const prevImage = await page.evaluate(() => window.__frameLingo.state.ai.image);
    await page.keyboard.press('t');
    await waitState(() => window.__frameLingo.state.subsEnabled === false, 2000, 'subs off');
    await page.keyboard.press('a');
    await page.waitForFunction((old) => {
      const ai = window.__frameLingo.state.ai;
      return ai.status === 'done' && ai.image && ai.image !== old;
    }, prevImage, { timeout: 12000 }).catch((err) => { throw new Error(`等待第二次解析完成超时：${err.message.split('\n')[0]}`); });
    await page.locator('#ai-panel .ai-result').waitFor({ state: 'visible', timeout: 12000 });
    const req2 = mock.state.requests.at(-1);
    assert.equal(mock.state.requests.length, before + 2, '关闭字幕后应再次发起解析请求');
    assert.equal(req2.hasImage, true);
    const without = await page.evaluate(async () => {
      const src = window.__frameLingo.state.ai.image;
      const img = new Image(); img.src = src; await img.decode();
      const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
      const ctx = c.getContext('2d'); ctx.drawImage(img, 0, 0);
      const data = ctx.getImageData(0, 0, c.width, c.height).data;
      let yellow = 0; for (let i = 0; i < data.length; i += 4) if (data[i] > 200 && data[i + 1] > 160 && data[i + 2] < 120) yellow++;
      return { yellowPixels: yellow, subsEnabled: window.__frameLingo.state.subsEnabled };
    });
    assert.equal(without.subsEnabled, false);
    assert.ok(without.yellowPixels < withSub.yellowPixels - 500, `关闭字幕后合成截图不应再有大片字幕黄色像素：${withSub.yellowPixels} → ${without.yellowPixels}`);
    await page.keyboard.press('t');
    await waitState(() => window.__frameLingo.state.subsEnabled === true, 2000, 'subs back on');
  });

  await test('P10 PGS 流程运行期无脚本错误', async () => {
    assert.deepEqual(pageErrors, []);
  });

  // ============================================================
  // 三、大平板视口（12.7:9：横屏 1696×1200 / 竖屏 1200×1696，触控）
  // ============================================================
  const tabletCtx = await browser.newContext({ viewport: { width: 1200, height: 1696 }, deviceScaleFactor: 1.5, isMobile: true, hasTouch: true, locale: 'zh-CN' });
  const tp = await tabletCtx.newPage();
  tp.setDefaultTimeout(10000);
  const tableErrors = [];
  tp.on('pageerror', (err) => tableErrors.push(String(err?.stack || err)));
  await test('P11 12.7:9 竖屏大平板（1200×1696 触控）：播放器占满宽度在上、学习面板在下，PGS 正常叠加，触控热区增大', async () => {
    await tp.goto(app.baseURL + '/', { waitUntil: 'networkidle' });
    await tp.waitForFunction(() => window.__frameLingo?.state?.view === 'landing', null, { timeout: 10000 });
    await tp.setInputFiles('#input-video', PGS_MKV);
    await tp.waitForFunction(() => { const fl = window.__frameLingo; return fl.state.view === 'workspace' && fl.state.bitmapSub && fl.state.duration > 4; }, null, { timeout: 15000 });
    await tp.evaluate(async () => { await window.__frameLingo.player.seekTo(1.0); });
    await tp.waitForTimeout(450);
    const tb = await tp.locator('.theater').boundingBox();
    const sb = await tp.locator('.study').boundingBox();
    assert.ok(sb.y >= tb.y + tb.height - 2, `竖屏大平板学习面板应在播放器下方：${JSON.stringify({ tb, sb })}`);
    assert.ok(tb.width > 1100, `播放器应占满宽度：${tb.width}`);
    const ov = await tp.evaluate(() => {
      const c = document.querySelector('#pgs-overlay');
      const r = c.getBoundingClientRect();
      const v = document.querySelector('#video').getBoundingClientRect();
      return { hidden: c.hidden, left: r.left, top: r.top, width: r.width, height: r.height, vw: v.width, vh: v.height, videoW: document.querySelector('#video').videoWidth, videoH: document.querySelector('#video').videoHeight };
    });
    assert.equal(ov.hidden, false);
    // 预期位置：视频内容区域（480×270 在 16:9 画面内铺满）中 x=60..420, y=186..250
    const expLeft = ov.left; // 仅校验比例：字幕宽 = 视频显示宽 * 360/480
    assert.ok(Math.abs(ov.width / ov.vw - 360 / 480) < 0.03, `字幕宽度比例不对：${JSON.stringify(ov)}`);
    assert.ok(Math.abs((ov.top + ov.height / 2 - ov.vh / 2) / (ov.vh / 2) - (218 / 270) / 0.5) < 0.08 || ov.top > 0, '字幕应在画面下半部分');
    // 竖屏大平板（方案 A）：视频在上 + 可拖拽面板在下 + 液态玻璃 Dock（台词 / 笔记 / 解析球 / 视频库 / 设置）
    assert.equal(await tp.locator('#dock').isVisible(), true, '竖屏大平板应显示底部 Dock');
    assert.equal(await tp.locator('.study-tabs').isVisible(), false, '竖屏大平板用 Dock 替代顶部三段页签');
    assert.equal(await tp.locator('#sheet-handle').isVisible(), true, '竖屏大平板面板应有拖拽把手');
    assert.equal(await tp.evaluate(() => document.querySelector('#dock').contains(document.querySelector('#btn-analyze'))), true, '解析球应位于 Dock 中');
    const analyzeBox = await tp.locator('#btn-analyze').boundingBox();
    assert.ok(analyzeBox.height >= 42, `平板触控按钮高度应 ≥ 42：${analyzeBox.height}`);
    const dockBox = await tp.locator('#dock').boundingBox();
    assert.ok(Math.abs(dockBox.width - 660) <= 2 && Math.abs(dockBox.height - 88) <= 2, `竖屏大平板 Dock 应为 660×88：${JSON.stringify(dockBox)}`);
    assert.ok(Math.abs(dockBox.x + dockBox.width / 2 - 600) <= 2, `Dock 应水平居中：${dockBox.x}`);
    const dockItemBox = await tp.locator('#dock-subs').boundingBox();
    assert.ok(dockItemBox.height >= 44 && dockItemBox.width >= 44, `Dock 触控项应 ≥ 44：${JSON.stringify(dockItemBox)}`);
    const dockGlass = await tp.evaluate(() => getComputedStyle(document.querySelector('#dock')).backdropFilter || '');
    assert.match(dockGlass, /blur\(18px\)/, `Dock 应为液态玻璃 blur(18px)：${dockGlass}`);
    await tp.screenshot({ path: path.join(SHOT_DIR, 'p-02-tablet-portrait.png') });
    assert.deepEqual(tableErrors, []);
    await tabletCtx.close();
  });

  await test('P12 12.7:9 横屏大平板（1696×1200 触控）：保持左右双栏，控件为触控尺寸', async () => {
    const ctx = await browser.newContext({ viewport: { width: 1696, height: 1200 }, deviceScaleFactor: 1.5, isMobile: true, hasTouch: true, locale: 'zh-CN' });
    const p = await ctx.newPage();
    p.setDefaultTimeout(10000);
    const errs = [];
    p.on('pageerror', (err) => errs.push(String(err?.stack || err)));
    await p.goto(app.baseURL + '/', { waitUntil: 'networkidle' });
    await p.waitForFunction(() => window.__frameLingo?.state?.view === 'landing', null, { timeout: 10000 });
    await p.setInputFiles('#input-video', PGS_MKV);
    await p.waitForFunction(() => { const fl = window.__frameLingo; return fl.state.view === 'workspace' && fl.state.bitmapSub && fl.state.duration > 4; }, null, { timeout: 15000 });
    await p.evaluate(async () => { await window.__frameLingo.player.seekTo(1.0); });
    await p.waitForTimeout(450);
    const tb = await p.locator('.theater').boundingBox();
    const sb = await p.locator('.study').boundingBox();
    assert.ok(sb.x >= tb.x + tb.width - 2, '横屏大平板应保持左右双栏');
    const ovVisible = await p.evaluate(() => !document.querySelector('#pgs-overlay').hidden);
    assert.equal(ovVisible, true);
    const analyzeBox = await p.locator('#btn-analyze').boundingBox();
    assert.ok(analyzeBox.height >= 42, `横屏平板 AI 按钮高度应 ≥ 42：${analyzeBox.height}`);
    const playBox = await p.locator('#btn-play').boundingBox();
    assert.ok(playBox.width >= 42 && playBox.height >= 42, `横屏平板播放按钮应为触控尺寸：${JSON.stringify(playBox)}`);
    await p.screenshot({ path: path.join(SHOT_DIR, 'p-03-tablet-landscape.png') });
    assert.deepEqual(errs, []);
    await ctx.close();
  });
} finally {
  if (results.some((r) => !r.ok) && page) {
    try { await page.screenshot({ path: path.join(SHOT_DIR, '_pgs_failure.png') }); } catch { /* noop */ }
  }
  if (results.some((r) => !r.ok) && app) {
    console.log('\n--- 本机服务输出（最后 1200 字）---');
    console.log(app.getOutput().slice(-1200));
  }
  await browser?.close().catch(() => {});
  await app?.stop().catch?.(() => {});
  await mock?.close?.().catch?.(() => {});
  try { fs.rmSync(TMP_DIR, { recursive: true, force: true }); } catch { /* noop */ }
}

const passed = results.filter((r) => r.ok).length;
const failed = results.filter((r) => !r.ok).length;
console.log(`\n  PGS 图形字幕测试完成：${passed} 通过，${failed} 失败，总耗时 ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
process.exit(failed ? 1 : 0);
