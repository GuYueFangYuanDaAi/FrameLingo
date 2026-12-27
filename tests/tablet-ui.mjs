// v2.3.1 平板 / 窄播放器控制条与笔记预览默认模式测试
// 运行：node tests/tablet-ui.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { importPlaywright, findChromium } from '../scripts/browser-env.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SHOT_DIR = path.join(ROOT, 'tests', 'screenshots');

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

const results = [];
const startedAt = Date.now();
const errorBuckets = [];

async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const port = await freePort();
  const app = await startAppServer(port);
  const pw = await importPlaywright();
  const browser = await pw.chromium.launch({
    executablePath: findChromium(), headless: true,
    args: ['--autoplay-policy=no-user-gesture-required', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--hide-scrollbars'],
  });
  let currentPage = null;
  const newPage = async ({ viewport, mobile = false, scale = 1 } = {}) => {
    const context = await browser.newContext({
      viewport, deviceScaleFactor: mobile ? (scale || 1.5) : 1, isMobile: mobile, hasTouch: mobile, locale: 'zh-CN',
    });
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror', (err) => errors.push(String(err?.stack || err)));
    page.on('console', (msg) => { if (msg.type() === 'error') errors.push(`console: ${msg.text()}`); });
    errorBuckets.push(errors);
    return { context, page, errors };
  };
  const step = async (name, fn) => {
    const t0 = Date.now();
    try {
      await fn();
      results.push({ name, ok: true, ms: Date.now() - t0 });
      console.log(`  \x1b[32m✓\x1b[0m ${name} \x1b[90m(${Date.now() - t0}ms)\x1b[0m`);
    } catch (err) {
      results.push({ name, ok: false, ms: Date.now() - t0, err });
      console.log(`  \x1b[31m✗\x1b[0m ${name}`);
      try { if (currentPage) await currentPage.screenshot({ path: path.join(SHOT_DIR, '_tablet_ui_failure.png') }); } catch { /* noop */ }
      throw err;
    }
  };
  const waitFn = (page, fn, timeout = 10000, label = 'state', arg = null) => page.waitForFunction(fn, arg, { timeout }).catch((err) => {
    throw new Error(`等待条件超时（${label}）：${String(err.message).split('\n')[0]}`);
  });

  const openDemo = async (page) => {
    await page.goto(app.baseURL + '/', { waitUntil: 'networkidle' });
    await waitFn(page, () => window.__frameLingo?.state?.view === 'landing', 10000, 'landing');
    await page.click('#btn-demo');
    await waitFn(page, () => {
      const fl = window.__frameLingo;
      return fl?.state?.view === 'workspace' && fl.state.duration > 5 && fl.player.video.readyState >= 2;
    }, 12000, 'demo workspace');
    await page.evaluate(async () => { await window.__frameLingo.player.pause(); await window.__frameLingo.player.seekTo(0.95); });
    await page.waitForTimeout(280);
  };

  const layoutOf = (page) => page.evaluate(() => {
    const vis = (el) => {
      if (!el || !el.getClientRects().length) return false;
      const cs = getComputedStyle(el);
      return cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) > 0;
    };
    const box = (r) => ({ left: Math.round(r.left * 10) / 10, right: Math.round(r.right * 10) / 10, top: Math.round(r.top * 10) / 10, bottom: Math.round(r.bottom * 10) / 10, width: Math.round(r.width * 10) / 10, height: Math.round(r.height * 10) / 10 });
    const ctrl = box(document.querySelector('#controls').getBoundingClientRect());
    const row = document.querySelector('.controls-row').getBoundingClientRect();
    const items = Array.from(document.querySelectorAll('.controls-row .ctrl-left > *, .controls-row #btn-mute, .controls-row .ctrl-right > *'))
      .filter(vis)
      .map((el) => { const r = box(el.getBoundingClientRect()); return { id: el.id || el.className || el.tagName, ...r }; });
    const sorted = items.slice().sort((a, b) => a.left - b.left || a.top - b.top);
    const overlaps = [];
    for (let i = 0; i < sorted.length; i += 1) {
      for (let j = i + 1; j < sorted.length; j += 1) {
        const a = sorted[i]; const b = sorted[j];
        if (a.left < b.right - 1.5 && b.left < a.right - 1.5 && a.top < b.bottom - 1.5 && b.top < a.bottom - 1.5) overlaps.push([a.id, b.id]);
      }
    }
    const outOfControls = items.filter((i) => i.left < ctrl.left - 1 || i.right > ctrl.right + 1 || i.top < ctrl.top - 1 || i.bottom > ctrl.bottom + 1);
    const left = document.querySelector('.ctrl-left');
    const right = document.querySelector('.ctrl-right');
    const center = document.querySelector('.ctrl-center');
    return {
      theaterW: document.querySelector('.theater').getBoundingClientRect().width,
      ctrl, row: box(row), items, overlaps, outOfControls,
      left: { box: box(left.getBoundingClientRect()), scrollW: left.scrollWidth, clientW: left.clientWidth },
      right: { box: box(right.getBoundingClientRect()), scrollW: right.scrollWidth, clientW: right.clientWidth },
      centerVisible: vis(center),
      center: { width: center.getBoundingClientRect().width, display: getComputedStyle(center).display },
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      viewport: { w: window.innerWidth, h: window.innerHeight },
    };
  });

  try {
    // ============================================================
    await step('T1 平板横屏缩小（1400×1000 触控）：控制条不溢出；音量折叠为喇叭按钮，点按展开竖直音量栏并可调节 / 静音 / 点外与 Esc 收起', async () => {
      const { context, page, errors } = await newPage({ viewport: { width: 1400, height: 1000 }, mobile: true, scale: 1.5 });
      currentPage = page;
      await openDemo(page);
      // 该视口下播放器约 774px 宽，正好落在紧凑音量区间（771–900px）
      const layout = await layoutOf(page);
      assert.ok(layout.theaterW > 760 && layout.theaterW < 790, `播放器宽度应在平板缩小后的紧凑区间：${layout.theaterW}`);
      assert.equal(layout.centerVisible, true, '单行控制条仍需保留音量入口');
      assert.ok(layout.center.width <= 46, `音量入口应只剩一个喇叭按钮（实际 ${layout.center.width}px）`);
      const init = await page.evaluate(() => {
        const pop = document.querySelector('#vol-pop');
        const slider = document.querySelector('#volume');
        const mute = document.querySelector('#btn-mute');
        return {
          popPosition: getComputedStyle(pop).position,
          popDisplay: getComputedStyle(pop).display,
          sliderVisible: slider.getClientRects().length > 0 && getComputedStyle(slider).display !== 'none',
          muteVisible: mute.getClientRects().length > 0 && getComputedStyle(mute).display !== 'none',
          expanded: mute.getAttribute('aria-expanded'),
          haspopup: mute.getAttribute('aria-haspopup'),
          open: document.querySelector('#vol-control').classList.contains('is-vol-open'),
          docOverflow: document.documentElement.scrollWidth - window.innerWidth,
        };
      });
      assert.equal(init.popPosition, 'absolute', '紧凑模式下音量栏应浮在按钮上方');
      assert.equal(init.popDisplay, 'none', '默认不显示竖直音量栏');
      assert.equal(init.sliderVisible, false, '默认只显示喇叭按钮，隐藏横向音量条');
      assert.equal(init.muteVisible, true);
      assert.equal(init.expanded, 'false');
      assert.equal(init.haspopup, 'true');
      assert.equal(init.open, false);
      assert.ok(init.docOverflow <= 1, `页面不应横向溢出：${init.docOverflow}`);
      assert.deepEqual(layout.overlaps, [], `控制条控件不应互相重叠：${JSON.stringify(layout.overlaps)}`);
      assert.deepEqual(layout.outOfControls, [], `控制条控件不应溢出容器：${JSON.stringify(layout.outOfControls)}`);
      assert.ok(layout.left.scrollW <= layout.left.clientW + 1, `左侧控件不应被挤压溢出：${layout.left.scrollW} > ${layout.left.clientW}`);
      assert.ok(layout.right.scrollW <= layout.right.clientW + 1, `右侧控件不应溢出：${layout.right.scrollW} > ${layout.right.clientW}`);
      assert.ok(layout.ctrl.left >= 0 && layout.ctrl.right <= layout.viewport.w, '控制条应在视口内');
      await page.screenshot({ path: path.join(SHOT_DIR, 'v231-tablet-compact-volume.png'), animations: 'disabled' });

      // 点喇叭按钮：出现竖直音量栏
      await page.click('#btn-mute');
      await waitFn(page, () => document.querySelector('#vol-control').classList.contains('is-vol-open'), 3000, 'volume pop open');
      await page.waitForTimeout(220);
      const pop = await page.evaluate(() => {
        const popEl = document.querySelector('#vol-pop');
        const slider = document.querySelector('#volume');
        const btn = document.querySelector('#btn-mute').getBoundingClientRect();
        const pr = popEl.getBoundingClientRect();
        const sr = slider.getBoundingClientRect();
        const ctrl = document.querySelector('#controls').getBoundingClientRect();
        const cs = getComputedStyle(slider);
        return {
          display: getComputedStyle(popEl).display,
          visible: pr.width > 0 && pr.height > 0,
          pop: { left: pr.left, right: pr.right, top: pr.top, bottom: pr.bottom, width: pr.width, height: pr.height },
          slider: { width: sr.width, height: sr.height },
          sliderWritingMode: cs.writingMode,
          sliderDirection: cs.direction,
          aboveButton: pr.bottom <= btn.top - 2,
          insideControlsWidth: pr.left >= ctrl.left - 1 && pr.right <= ctrl.right + 1,
          inViewport: pr.left >= 0 && pr.right <= innerWidth && pr.top >= 0 && pr.bottom <= innerHeight,
          label: document.querySelector('#vol-pop-val')?.textContent,
          expanded: document.querySelector('#btn-mute').getAttribute('aria-expanded'),
          value: slider.value,
          muteText: document.querySelector('#btn-mute-pop')?.textContent,
        };
      });
      assert.equal(pop.display, 'flex', '点按后音量浮层应展开');
      assert.equal(pop.visible, true);
      assert.equal(pop.expanded, 'true');
      assert.equal(pop.aboveButton, true, `竖直音量栏应在喇叭按钮上方：${JSON.stringify(pop)}`);
      assert.equal(pop.insideControlsWidth, true, '音量浮层不应超出控制条左右边界');
      assert.equal(pop.inViewport, true, `音量浮层应在视口内：${JSON.stringify(pop)}`);
      assert.ok(pop.slider.height > pop.slider.width * 2.5, `音量条应为竖直方向（高 ${pop.slider.height} / 宽 ${pop.slider.width}）`);
      assert.match(pop.sliderWritingMode, /vertical/, `音量条应使用竖直书写方向：${pop.sliderWritingMode}`);
      assert.equal(pop.sliderDirection, 'rtl', '竖直音量条上端应为大值');
      assert.equal(pop.label, '100%');
      assert.equal(pop.value, '1');
      await page.screenshot({ path: path.join(SHOT_DIR, 'v231-tablet-volume-popover.png'), animations: 'disabled' });

      // 调节音量：0.4 → 视频音量 / 本地偏好 / 百分比标签同步
      await page.evaluate(() => {
        const s = document.querySelector('#volume');
        s.value = '0.4';
        s.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await waitFn(page, () => Math.abs(window.__frameLingo.player.video.volume - 0.4) < 0.011, 2500, 'volume 0.4');
      const at40 = await page.evaluate(() => ({
        volume: window.__frameLingo.player.video.volume,
        muted: window.__frameLingo.player.video.muted,
        stored: localStorage.getItem('fl.volume.v1'),
        label: document.querySelector('#vol-pop-val').textContent,
        slider: document.querySelector('#volume').value,
      }));
      assert.equal(at40.muted, false);
      assert.equal(at40.stored, '0.4');
      assert.equal(at40.label, '40%');
      assert.equal(at40.slider, '0.4');

      // 浮层内静音按钮：静音 → 取消静音恢复 40%
      await page.click('#btn-mute-pop');
      await waitFn(page, () => window.__frameLingo.player.video.muted === true, 2500, 'mute via pop');
      const muted = await page.evaluate(() => ({
        label: document.querySelector('#vol-pop-val').textContent,
        popMute: document.querySelector('#btn-mute-pop').textContent,
        popAria: document.querySelector('#btn-mute-pop').getAttribute('aria-label'),
        slider: document.querySelector('#volume').value,
      }));
      assert.equal(muted.label, '0%');
      assert.equal(muted.popMute, '取消静音');
      assert.equal(muted.popAria, '取消静音');
      assert.equal(muted.slider, '0');
      await page.click('#btn-mute-pop');
      await waitFn(page, () => window.__frameLingo.player.video.muted === false, 2500, 'unmute via pop');
      const unmuted = await page.evaluate(() => ({
        volume: window.__frameLingo.player.video.volume,
        label: document.querySelector('#vol-pop-val').textContent,
        popMute: document.querySelector('#btn-mute-pop').textContent,
      }));
      assert.ok(Math.abs(unmuted.volume - 0.4) < 0.011);
      assert.equal(unmuted.label, '40%');
      assert.equal(unmuted.popMute, '静音');

      // 点外面收起浮层
      await page.click('#time-cur');
      await waitFn(page, () => !document.querySelector('#vol-control').classList.contains('is-vol-open'), 2500, 'outside closes volume pop');
      const closed = await page.evaluate(() => ({
        expanded: document.querySelector('#btn-mute').getAttribute('aria-expanded'),
        sliderVisible: document.querySelector('#volume').getClientRects().length > 0,
        view: window.__frameLingo.state.view,
      }));
      assert.equal(closed.expanded, 'false');
      assert.equal(closed.sliderVisible, false);
      assert.equal(closed.view, 'workspace');

      // Esc 只收起浮层，不离开工作区
      await page.click('#btn-mute');
      await waitFn(page, () => document.querySelector('#vol-control').classList.contains('is-vol-open'), 2500, 'reopen pop');
      await page.keyboard.press('Escape');
      await waitFn(page, () => !document.querySelector('#vol-control').classList.contains('is-vol-open'), 2500, 'esc closes volume pop');
      assert.equal(await page.evaluate(() => window.__frameLingo.state.view), 'workspace');
      assert.equal(await page.evaluate(() => window.__frameLingo.state.fullscreen), undefined); // 仅确认未触发退出页面级状态

      // M 快捷键仍可静音 / 取消静音
      await page.keyboard.press('m');
      await waitFn(page, () => window.__frameLingo.player.video.muted === true, 2500, 'M mute');
      await page.keyboard.press('m');
      await waitFn(page, () => window.__frameLingo.player.video.muted === false, 2500, 'M unmute');
      assert.ok(Math.abs((await page.evaluate(() => window.__frameLingo.player.video.volume)) - 0.4) < 0.011);
      assert.deepEqual(errors, [], 'T1 无脚本错误');
      await context.close();
      currentPage = null;
    });

    // ============================================================
    await step('T2 更窄的平板（1300×900 触控）：控制条折成两行、隐藏音量、无横向溢出与控件裁切', async () => {
      const { context, page, errors } = await newPage({ viewport: { width: 1300, height: 900 }, mobile: true, scale: 1.5 });
      currentPage = page;
      await openDemo(page);
      const layout = await layoutOf(page);
      assert.ok(layout.theaterW > 660 && layout.theaterW < 690, `播放器宽度应在两行区间（实际 ${layout.theaterW}）`);
      assert.equal(layout.centerVisible, false, '两行布局下隐藏音量（与手机竖屏一致）');
      assert.ok(layout.right.box.top >= layout.left.box.bottom - 1, `控制条应折成两行：${JSON.stringify({ left: layout.left.box, right: layout.right.box })}`);
      assert.deepEqual(layout.overlaps, [], `控件不应互相重叠：${JSON.stringify(layout.overlaps)}`);
      assert.deepEqual(layout.outOfControls, [], `控件不应溢出控制条：${JSON.stringify(layout.outOfControls)}`);
      assert.ok(layout.left.scrollW <= layout.left.clientW + 1, `第一行不应被挤压：${layout.left.scrollW} > ${layout.left.clientW}`);
      assert.ok(layout.right.scrollW <= layout.right.clientW + 1, `第二行不应溢出：${layout.right.scrollW} > ${layout.right.clientW}`);
      assert.ok(layout.docOverflow <= 1, `页面不应横向溢出：${layout.docOverflow}`);
      await page.screenshot({ path: path.join(SHOT_DIR, 'v231-tablet-two-row.png'), animations: 'disabled' });
      assert.deepEqual(errors, [], 'T2 无脚本错误');
      await context.close();
      currentPage = null;
    });

    // ============================================================
    await step('T3 平板全宽（1696×1200 触控）：保持横向音量条与直接静音按钮，不误触紧凑模式', async () => {
      const { context, page, errors } = await newPage({ viewport: { width: 1696, height: 1200 }, mobile: true, scale: 1.5 });
      currentPage = page;
      await openDemo(page);
      const layout = await layoutOf(page);
      assert.ok(layout.theaterW > 1000, `全宽平板播放器应足够宽（实际 ${layout.theaterW}）`);
      const init = await page.evaluate(() => {
        const pop = document.querySelector('#vol-pop');
        const slider = document.querySelector('#volume');
        const sr = slider.getBoundingClientRect();
        const mute = document.querySelector('#btn-mute');
        return {
          popPosition: getComputedStyle(pop).position,
          sliderVisible: slider.getClientRects().length > 0 && getComputedStyle(slider).display !== 'none',
          sliderW: sr.width, sliderH: sr.height,
          writingMode: getComputedStyle(slider).writingMode,
          haspopup: mute.getAttribute('aria-haspopup'),
          expanded: mute.getAttribute('aria-expanded'),
        };
      });
      assert.equal(init.popPosition, 'static', '全宽模式音量条不浮层');
      assert.equal(init.sliderVisible, true);
      assert.ok(init.sliderW > init.sliderH * 2.5, `全宽音量条保持横向：${init.sliderW}×${init.sliderH}`);
      assert.doesNotMatch(init.writingMode, /vertical/);
      assert.equal(init.haspopup, 'false');
      assert.equal(init.expanded, 'false');
      assert.deepEqual(layout.overlaps, [], `全宽控制条不应重叠：${JSON.stringify(layout.overlaps)}`);
      assert.deepEqual(layout.outOfControls, [], `全宽控制条不应溢出：${JSON.stringify(layout.outOfControls)}`);
      // 按钮直接静音，不展开浮层
      await page.click('#btn-mute');
      await waitFn(page, () => window.__frameLingo.player.video.muted === true, 2500, 'direct mute');
      assert.equal(await page.evaluate(() => document.querySelector('#vol-control').classList.contains('is-vol-open')), false, '全宽模式点喇叭直接静音，不展开浮层');
      await page.click('#btn-mute');
      await waitFn(page, () => window.__frameLingo.player.video.muted === false, 2500, 'direct unmute');
      // 横向滑条仍可用
      await page.evaluate(() => {
        const s = document.querySelector('#volume');
        s.value = '0.64';
        s.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await waitFn(page, () => Math.abs(window.__frameLingo.player.video.volume - 0.64) < 0.011, 2500, 'volume 0.64');
      assert.equal(await page.evaluate(() => localStorage.getItem('fl.volume.v1')), '0.64');
      await page.screenshot({ path: path.join(SHOT_DIR, 'v231-tablet-full-volume.png'), animations: 'disabled' });
      assert.deepEqual(errors, [], 'T3 无脚本错误');
      await context.close();
      currentPage = null;
    });

    // ============================================================
    await step('T4 打开笔记默认预览模式：已有笔记 / 新生成笔记都先显示渲染后的讲解，切到编辑可改并实时预览', async () => {
      const { context, page, errors } = await newPage({ viewport: { width: 1400, height: 900 } });
      currentPage = page;
      await page.goto(app.baseURL + '/', { waitUntil: 'networkidle' });
      await waitFn(page, () => window.__frameLingo?.state?.view === 'landing', 10000, 'landing');
      await page.evaluate(async () => {
        const db = await import('/js/db.js');
        const c = document.createElement('canvas'); c.width = 160; c.height = 90;
        const x = c.getContext('2d'); x.fillStyle = '#28425a'; x.fillRect(0, 0, 160, 90);
        x.fillStyle = '#f2b36b'; x.beginPath(); x.arc(80, 45, 22, 0, Math.PI * 2); x.fill();
        const img = c.toDataURL('image/jpeg', 0.82);
        const ts = Date.now();
        await db.dbPutNote({
          id: 'preview_note', title: '预习笔记', content: '## 台词原文\n\n> 放学后的黄昏，天台的风很轻。\n\n**重点**：注意「こんなに」的语气。', tags: ['日语', '台词'], category: '',
          baseImage: img, annotatedImage: img, strokes: [], comments: [], time: 1.2, videoKey: 'file:demo.webm:1:1', videoName: '示例片段 · 放学后的天台',
          analysis: null, audioClips: [], viewCount: 0, listenCount: 0, createdAt: ts, updatedAt: ts,
        });
      });
      await page.reload({ waitUntil: 'networkidle' });
      await waitFn(page, () => window.__frameLingo?.state?.view === 'landing' && window.__frameLingo.notes?.notes?.length === 1, 10000, 'seeded note loaded');
      await page.click('#btn-demo');
      await waitFn(page, () => window.__frameLingo.state.view === 'workspace', 10000, 'workspace');
      await page.click('#tab-btn-notes');
      await waitFn(page, () => document.querySelectorAll('#notes-list .note-card').length === 1, 5000, 'note card');
      await page.click('#notes-list [data-action="open-note"]');
      await waitFn(page, () => window.__frameLingo.notes.isEditorOpen(), 5000, 'editor open');
      await page.locator('#modal-note:not(.hidden)').waitFor({ state: 'visible' });
      const opened = await page.evaluate(() => {
        const editBtn = document.querySelector('#ne-content-mode button[data-mode="edit"]');
        const prevBtn = document.querySelector('#ne-content-mode button[data-mode="preview"]');
        const content = document.querySelector('#ne-content');
        const preview = document.querySelector('#ne-content-preview');
        return {
          mode: window.__frameLingo.notes.ed.mode,
          editActive: editBtn.classList.contains('active'),
          prevActive: prevBtn.classList.contains('active'),
          contentVisible: content.getClientRects().length > 0 && !content.classList.contains('hidden'),
          previewVisible: preview.getClientRects().length > 0 && !preview.classList.contains('hidden'),
          h3: preview.querySelector('h3')?.textContent || '',
          quote: preview.querySelector('blockquote')?.textContent || '',
          strong: preview.querySelector('strong')?.textContent || '',
          raw: content.value,
        };
      });
      assert.equal(opened.mode, 'preview', '打开已有笔记默认进入预览模式');
      assert.equal(opened.prevActive, true, '预览页签应为选中态');
      assert.equal(opened.editActive, false, '编辑页签不应是选中态');
      assert.equal(opened.previewVisible, true, 'Markdown 预览应可见');
      assert.equal(opened.contentVisible, false, '正文编辑框默认隐藏');
      assert.match(opened.h3, /台词原文/);
      assert.match(opened.quote, /放学后的黄昏/);
      assert.match(opened.strong, /重点是|重点/);
      assert.match(opened.raw, /^## 台词原文/);
      assert.equal(await page.inputValue('#ne-title'), '预习笔记');
      assert.equal(await page.inputValue('#ne-tags'), '日语, 台词');
      await page.screenshot({ path: path.join(SHOT_DIR, 'v231-note-preview-default.png'), animations: 'disabled' });

      // 切到编辑：可修改正文；切回预览：实时渲染新内容
      await page.click('#ne-content-mode button[data-mode="edit"]');
      await waitFn(page, () => !document.querySelector('#ne-content').classList.contains('hidden') && document.querySelector('#ne-content-preview').classList.contains('hidden'), 2500, 'edit mode');
      const raw = await page.inputValue('#ne-content');
      await page.fill('#ne-content', `${raw}\n\n### 我的补充\n- **新批注**：读一遍再听原声。`);
      assert.equal(await page.locator('#ne-save-state').innerText(), '有未保存的修改');
      await page.click('#ne-content-mode button[data-mode="preview"]');
      await waitFn(page, () => !document.querySelector('#ne-content-preview').classList.contains('hidden') && document.querySelector('#ne-content').classList.contains('hidden'), 2500, 'preview mode again');
      const editedPreview = await page.evaluate(() => {
        const p = document.querySelector('#ne-content-preview');
        return { h4: p.querySelector('h4')?.textContent || '', strongs: Array.from(p.querySelectorAll('strong')).map((s) => s.textContent) };
      });
      assert.equal(editedPreview.h4, '我的补充');
      assert.ok(editedPreview.strongs.some((t) => /新批注/.test(t)), `预览应实时渲染新增内容：${JSON.stringify(editedPreview)}`);
      // 放弃修改关闭，原笔记内容不应被改动
      await page.click('#ne-close');
      await page.locator('#modal-confirm:not(.hidden)').waitFor({ state: 'visible' });
      await page.click('#confirm-ok');
      await waitFn(page, () => !window.__frameLingo.notes.isEditorOpen(), 5000, 'discard closes editor');
      assert.ok(!(await page.evaluate(() => window.__frameLingo.notes.notes.find((n) => n.id === 'preview_note').content)).includes('新批注'), '放弃修改后原笔记保持原样');

      // 新生成的笔记打开时也默认预览（生成后首次会话仍为 fresh，不计回看）
      const created = await page.evaluate(async () => {
        const c = document.createElement('canvas'); c.width = 160; c.height = 90;
        const x = c.getContext('2d'); x.fillStyle = '#354a2b'; x.fillRect(0, 0, 160, 90);
        const n = await window.__frameLingo.notes.createFromAnalysis({
          title: '新生成笔记', content: '## 新讲解\n\n- **要点**：先预览再编辑。', tags: ['日语'], baseImage: c.toDataURL('image/jpeg', 0.82), time: 1.2,
          videoKey: 'file:demo.webm:1:1', videoName: '示例片段 · 放学后的天台', category: '',
        });
        return { id: n.id };
      });
      await waitFn(page, () => window.__frameLingo.notes.isEditorOpen(), 6000, 'fresh editor open');
      const fresh = await page.evaluate(() => {
        const p = document.querySelector('#ne-content-preview');
        const c = document.querySelector('#ne-content');
        return {
          mode: window.__frameLingo.notes.ed.mode,
          fresh: window.__frameLingo.notes.ed.fresh,
          prevActive: document.querySelector('#ne-content-mode button[data-mode="preview"]').classList.contains('active'),
          previewVisible: !p.classList.contains('hidden') && p.getClientRects().length > 0,
          contentVisible: !c.classList.contains('hidden') && c.getClientRects().length > 0,
          text: p.innerText,
        };
      });
      assert.equal(fresh.mode, 'preview', '新生成笔记打开时同样默认预览');
      assert.equal(fresh.fresh, true, '生成后首次会话仍为 fresh（不计回看 / 读音）');
      assert.equal(fresh.prevActive, true);
      assert.equal(fresh.previewVisible, true);
      assert.equal(fresh.contentVisible, false);
      assert.match(fresh.text, /新讲解/);
      assert.match(fresh.text, /先预览再编辑/);
      // 未修改：直接关闭不弹确认
      await page.click('#ne-close');
      await waitFn(page, () => !window.__frameLingo.notes.isEditorOpen(), 5000, 'fresh editor closed');
      assert.equal(await page.locator('#modal-confirm').isVisible(), false, '未修改时关闭不弹确认框');
      assert.deepEqual(errors, [], 'T4 无脚本错误');
      await context.close();
      currentPage = null;
    });

    // ============================================================
    await step('T5 运行期无脚本错误', async () => {
      const all = errorBuckets.flat();
      assert.deepEqual(all, [], `页面不应出现脚本 / 控制台错误：${all.slice(0, 3).join('\n')}`);
    });
  } finally {
    if (results.some((r) => !r.ok)) {
      console.log('\n--- 本机服务输出（最后 1500 字）---');
      console.log(app.getOutput().slice(-1500));
    }
    await browser.close().catch(() => {});
    await app.stop();
  }
}

let exitCode = 0;
try {
  await main();
  exitCode = results.some((r) => !r.ok) ? 1 : 0;
} catch (err) {
  exitCode = 1;
  console.error(`\n  \x1b[31m✗ 测试中断：${results.at(-1)?.name || '(未知步骤)'}\x1b[0m`);
  console.error(String(err?.stack || err).split('\n').slice(0, 14).join('\n'));
}
const passed = results.filter((r) => r.ok).length;
const failed = results.filter((r) => !r.ok).length;
console.log(`\n  平板控制条 / 笔记预览测试完成：${passed} 通过，${failed} 失败，总耗时 ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
process.exit(exitCode);
