// v2.0 笔记模式（快速浏览）测试：段位规则、浏览 / 读音计数（生成后回看才开始）、密度、段位范围筛选、成就、平板/手机适配。
// 运行：node tests/notes-mode.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { importPlaywright, findChromium } from '../scripts/browser-env.mjs';
import * as NG from '../public/js/note-growth.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SHOT_DIR = path.join(ROOT, 'tests', 'screenshots');
const TMP_DIR = path.join(os.tmpdir(), 'framelingo-notes-mode');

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

const results = [];
const startedAt = Date.now();
const errorBuckets = [];

async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  fs.mkdirSync(TMP_DIR, { recursive: true });
  const port = await freePort();
  const app = await startAppServer(port);
  const pw = await importPlaywright();
  const browser = await pw.chromium.launch({
    executablePath: findChromium(), headless: true,
    args: ['--autoplay-policy=no-user-gesture-required', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--hide-scrollbars'],
  });

  let currentPage = null;
  const newPage = async ({ viewport = { width: 1440, height: 900 }, mobile = false } = {}) => {
    const context = await browser.newContext({
      viewport, deviceScaleFactor: mobile ? 2 : 1, isMobile: mobile, hasTouch: mobile, locale: 'zh-CN', acceptDownloads: true,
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
      try { if (currentPage) await currentPage.screenshot({ path: path.join(SHOT_DIR, '_notes_mode_failure.png') }); } catch { /* noop */ }
      try {
        if (currentPage) console.log('  state:', JSON.stringify(await currentPage.evaluate(() => ({
          mode: window.__frameLingo?.state?.appMode,
          notes: window.__frameLingo?.notes?.notes?.length,
          summary: window.__frameLingo?.notesView?.getSummary?.(),
          modal: !document.querySelector('#modal-achievements')?.classList.contains('hidden'),
        }))));
      } catch { /* noop */ }
      throw err;
    }
  };

  const waitFn = (page, fn, timeout = 10000, label = 'state', arg = null) => page.waitForFunction(fn, arg, { timeout }).catch((err) => {
    throw new Error(`等待条件超时（${label}）：${String(err.message).split('\n')[0]}`);
  });
  const enterNotesMode = async (page) => {
    await page.click('#task-bar .task-btn[data-app-mode="notes"]');
    await page.locator('#notes-screen:not([hidden])').waitFor({ state: 'visible' });
    await waitFn(page, () => window.__frameLingo.state.appMode === 'notes', 5000, 'appMode notes');
  };
  const shot = (page, name) => page.screenshot({ path: path.join(SHOT_DIR, name) });
  const seedNotes = async (page, specs) => page.evaluate(async (list) => {
    const db = await import('/js/db.js');
    const c = document.createElement('canvas');
    c.width = 320; c.height = 180;
    const ctx = c.getContext('2d');
    const now = Date.now();
    const ids = [];
    for (let i = 0; i < list.length; i += 1) {
      const s = list[i];
      const hue = (i * 47 + 18) % 360;
      ctx.fillStyle = `hsl(${hue}, 42%, 26%)`;
      ctx.fillRect(0, 0, 320, 180);
      ctx.fillStyle = `hsl(${(hue + 40) % 360}, 68%, 60%)`;
      ctx.beginPath(); ctx.arc(90 + (i % 4) * 45, 90, 30, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.85)';
      ctx.fillRect(0, 140, 320, 40);
      const baseImage = c.toDataURL('image/jpeg', 0.86);
      const id = s.id || `seed_note_${i}`;
      await db.dbPutNote({
        id, title: s.title, content: s.content || `## ${s.title}\n\n用于测试笔记模式快速浏览、段位方框与成就系统的正文内容。`,
        tags: s.tags || ['复习', '测试'], baseImage, annotatedImage: baseImage, strokes: [], comments: [],
        time: s.time || 1.5, videoKey: 'demo:notes-mode', videoName: '笔记模式测试视频', analysis: s.analysis || null,
        audioClips: s.audioClips || [], viewCount: s.views ?? 0, listenCount: s.listens ?? 0,
        createdAt: now - i * 1000, updatedAt: now - i * 1000,
      });
      ids.push(id);
    }
    return ids;
  }, specs);

  try {
    // ============================================================
    await step('N1 模块：段位阈值（5 / 10 / 30 含边界）、段位范围筛选、密度偏好规整、成就计算与进度', async () => {
      assert.deepEqual(NG.NOTE_TIER_DEFS.map((t) => [t.id, t.label, t.rank, t.minViews]), [
        ['none', '普通', 0, 0], ['bronze', '青铜', 1, 5], ['gold', '黄金', 2, 10], ['legendary', '非凡', 3, 30],
      ]);
      const cases = [[0, 'none'], [4, 'none'], [5, 'bronze'], [9, 'bronze'], [10, 'gold'], [29, 'gold'], [30, 'legendary'], [999, 'legendary'], [-3, 'none'], ['5', 'bronze'], ['abc', 'none']];
      for (const [v, tier] of cases) assert.equal(NG.noteTier(v), tier, `viewCount=${v} → ${tier}`);
      assert.equal(NG.viewsToNextTier(0), 5);
      assert.equal(NG.viewsToNextTier(4), 1);
      assert.equal(NG.viewsToNextTier(5), 5);
      assert.equal(NG.viewsToNextTier(10), 20);
      assert.equal(NG.viewsToNextTier(29), 1);
      assert.equal(NG.viewsToNextTier(30), 0);
      assert.equal(NG.tierRank('legendary'), 3);
      assert.equal(NG.sanitizeNoteCount('12.9'), 12);
      assert.equal(NG.sanitizeNoteCount(-1), 0);
      assert.equal(NG.sanitizeNoteCount('x'), 0);

      assert.deepEqual(NG.normalizeNotesViewPrefs(null, 4), { cols: 4, tierMin: 0, tierMax: 3 });
      assert.deepEqual(NG.normalizeNotesViewPrefs({ cols: 9, tierMin: 3, tierMax: 1 }, 4), { cols: 6, tierMin: 1, tierMax: 3 });
      assert.deepEqual(NG.normalizeNotesViewPrefs({ cols: 0, tierMin: 'x' }, 2), { cols: 1, tierMin: 0, tierMax: 3 });
      assert.deepEqual(NG.normalizeNotesViewPrefs({ cols: '3' }, 2), { cols: 3, tierMin: 0, tierMax: 3 });
      assert.deepEqual(NG.normalizeNotesViewPrefs({ cols: 2, tierMin: -2, tierMax: 9 }, 4), { cols: 2, tierMin: 0, tierMax: 3 });

      const sample = [
        { id: 'a', viewCount: 0 }, { id: 'b', viewCount: 4 }, { id: 'c', viewCount: 5 },
        { id: 'd', viewCount: 9 }, { id: 'e', viewCount: 10 }, { id: 'f', viewCount: 29 },
        { id: 'g', viewCount: 30 }, { id: 'h', viewCount: 35 },
      ];
      assert.deepEqual(NG.tierCounts(sample), { none: 2, bronze: 2, gold: 2, legendary: 2, total: 8 });
      assert.deepEqual(NG.filterNotesByTierRange(sample, 1, 2).map((n) => n.id), ['c', 'd', 'e', 'f']);
      assert.deepEqual(NG.filterNotesByTierRange(sample, 2, 2).map((n) => n.id), ['e', 'f']);
      assert.deepEqual(NG.filterNotesByTierRange(sample, 3, 1).map((n) => n.id), ['c', 'd', 'e', 'f', 'g', 'h'], '上下限倒置自动交换（青铜–非凡）');
      assert.deepEqual(NG.filterNotesByTierRange(sample, 3, 3).map((n) => n.id), ['g', 'h']);
      assert.deepEqual(NG.filterNotesByTierRange(sample, 0, 0).map((n) => n.id), ['a', 'b']);
      assert.deepEqual(NG.filterNotesByTierRange([], 0, 3), []);

      const five = [
        { viewCount: 0 }, { viewCount: 4 }, { viewCount: 5 }, { viewCount: 10 }, { viewCount: 30 },
      ];
      const sum = NG.achievementSummary(five);
      assert.equal(sum.total, 13);
      assert.equal(sum.unlocked, 5);
      assert.deepEqual(sum.unlockedIds, ['notes_1', 'notes_5', 'bronze_1', 'gold_1', 'legendary_1']);
      assert.equal(sum.points, 110);
      assert.equal(sum.totalPoints, 620);
      assert.deepEqual(sum.counts, { none: 2, bronze: 1, gold: 1, legendary: 1, total: 5 });
      const bronze3 = NG.achievementSummary([{ viewCount: 5 }, { viewCount: 5 }, { viewCount: 5 }]);
      assert.deepEqual(bronze3.unlockedIds, ['notes_1', 'bronze_1', 'bronze_3']);
      assert.equal(bronze3.points, 50);
      assert.ok(bronze3.list.find((a) => a.id === 'bronze_3').unlocked);
      assert.equal(bronze3.list.find((a) => a.id === 'notes_5').current, 3);
      const fifty = NG.achievementSummary(Array.from({ length: 50 }, () => ({ viewCount: 0 })));
      assert.deepEqual(fifty.unlockedIds, ['notes_1', 'notes_5', 'notes_20', 'notes_50']);
      assert.equal(fifty.points, 150);

      const ex = NG.noteExcerpt('## 标题一\n\n**加粗** 文字 [链接](https://example.com) ![图](x.png)\n- 列表项', 40);
      assert.ok(ex.includes('标题一') && ex.includes('加粗') && ex.includes('链接'));
      assert.ok(!/[#*`>\[\]]/.test(ex), `Markdown 符号应被去掉：${ex}`);
      assert.ok(NG.noteExcerpt('x'.repeat(200), 30).endsWith('…'));
      assert.equal(NG.noteGrowth({ viewCount: '12', listenCount: '7' }).tier, 'gold');
      assert.equal(NG.noteGrowth({ viewCount: 12, listenCount: 7 }).listens, 7);
    });

    // ============================================================
    await step('N2 笔记模式入口：任务栏三模式、空状态、密度 1–6 列与段位范围控件、偏好持久化、返回键退出', async () => {
      const { context, page } = await newPage();
      currentPage = page;
      await page.goto(app.baseURL + '/', { waitUntil: 'networkidle' });
      await waitFn(page, () => window.__frameLingo?.state?.view === 'landing', 10000, 'landing');
      const bar = await page.locator('#task-bar .task-btn').evaluateAll((els) => els.map((e) => [e.dataset.appMode, e.getAttribute('aria-label'), e.querySelectorAll('svg').length, (e.textContent || '').trim()]));
      assert.deepEqual(bar, [
        ['video', '视频模式', 1, ''], ['lexicon', '词表模式', 1, ''], ['notes', '笔记模式', 1, ''],
      ], '底部任务栏新增第三个「笔记模式」纯图标入口');

      await enterNotesMode(page);
      assert.equal(await page.locator('#topbar').isVisible(), false);
      assert.equal(await page.locator('#landing').isVisible(), false);
      assert.equal(await page.locator('#notes-screen').isVisible(), true);
      assert.equal(await page.locator('#task-bar .task-btn.is-active').getAttribute('data-app-mode'), 'notes');
      assert.equal(await page.locator('#task-bar .task-btn[data-app-mode="notes"]').getAttribute('aria-selected'), 'true');
      assert.equal(await page.locator('#nv-empty').isVisible(), true);
      assert.match(await page.locator('#nv-empty').innerText(), /还没有笔记/);
      assert.match(await page.locator('#nv-empty-btn').innerText(), /去视频模式/);
      assert.equal(await page.locator('#nv-grid').isVisible(), false, '没有笔记时隐藏网格');
      assert.match(await page.locator('#nv-summary').innerText(), /共 0 篇 · 普通 0 · 青铜 0 · 黄金 0 · 非凡 0/);
      assert.equal(await page.locator('#nv-ach-count').innerText(), '0/13');
      assert.equal(await page.locator('#nv-ach-score').innerText(), '0 分');

      const controls = await page.evaluate(() => ({
        density: Array.from(document.querySelectorAll('#nv-density option')).map((o) => [o.value, o.textContent]),
        densityValue: document.querySelector('#nv-density').value,
        tierMin: Array.from(document.querySelectorAll('#nv-tier-min option')).map((o) => [o.value, o.textContent.trim()]),
        tierMax: Array.from(document.querySelectorAll('#nv-tier-max option')).map((o) => [o.value, o.textContent.trim()]),
        minValue: document.querySelector('#nv-tier-min').value, maxValue: document.querySelector('#nv-tier-max').value,
        colsVar: getComputedStyle(document.querySelector('#nv-grid')).getPropertyValue('--nv-cols').trim(),
        y: document.querySelector('#notes-screen').getBoundingClientRect().top,
        bar: document.querySelector('#task-bar').getBoundingClientRect(),
        vh: window.innerHeight,
      }));
      assert.deepEqual(controls.density, [['1', '1 列'], ['2', '2 列'], ['3', '3 列'], ['4', '4 列'], ['5', '5 列'], ['6', '6 列']]);
      assert.equal(controls.densityValue, '4', '桌面默认每行 4 篇');
      assert.deepEqual(controls.tierMin, [['0', '普通'], ['1', '青铜'], ['2', '黄金'], ['3', '非凡']]);
      assert.deepEqual(controls.tierMax, [['0', '普通'], ['1', '青铜'], ['2', '黄金'], ['3', '非凡']]);
      assert.equal(controls.minValue, '0');
      assert.equal(controls.maxValue, '3');
      assert.equal(controls.colsVar, '4');
      assert.ok(controls.bar.bottom <= controls.vh + 1, '任务栏仍贴底');

      // 密度设置：改变并写入 localStorage；刷新后仍保留
      await page.selectOption('#nv-density', '2');
      await waitFn(page, () => document.querySelector('#nv-density').value === '2' && JSON.parse(localStorage.getItem('fl.notesView.v1') || '{}').cols === 2, 3000, 'density 2');
      await page.reload({ waitUntil: 'networkidle' });
      await waitFn(page, () => window.__frameLingo?.state?.view === 'landing' && window.__frameLingo.notesView, 10000, 'reloaded');
      await enterNotesMode(page);
      assert.equal(await page.locator('#nv-density').inputValue(), '2', '密度偏好刷新后保留');
      assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('#nv-grid')).getPropertyValue('--nv-cols').trim()), '2');
      assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('fl.notesView.v1') || '{}').cols), 2);

      // 返回键退出笔记模式回到视频模式（首页保留）
      const handled = await page.evaluate(() => window.__frameLingo.handleBack());
      assert.equal(handled, true);
      await waitFn(page, () => window.__frameLingo.state.appMode === 'video', 3000, 'back to video');
      assert.equal(await page.locator('#notes-screen').isVisible(), false);
      assert.equal(await page.locator('#landing').isVisible(), true);
      assert.equal(await page.locator('#task-bar .task-btn.is-active').getAttribute('data-app-mode'), 'video');
      // 再次进入笔记模式仍可操作
      await enterNotesMode(page);
      await page.click('#nv-empty-btn');
      await waitFn(page, () => window.__frameLingo.state.appMode === 'video', 3000, 'empty btn back to video');
      assert.deepEqual(await page.evaluate(() => window.__frameLingo.notes.notes.length), 0);
      await context.close();
      currentPage = null;
    });

    // ============================================================
    await step('N3 计数规则：生成后首次编辑会话不计数；回看 +1 浏览；读音播放 / 循环洗脑每次开始与每轮回卷 +1；卡片显示；筛选空态', async () => {
      const { context, page, errors } = await newPage();
      currentPage = page;
      await page.goto(app.baseURL + '/', { waitUntil: 'networkidle' });
      await waitFn(page, () => window.__frameLingo?.state?.view === 'landing', 10000, 'landing');
      const created = await page.evaluate(async () => {
        const fl = window.__frameLingo;
        const ac = await import('/js/audio-clip.js');
        const c = document.createElement('canvas'); c.width = 320; c.height = 180;
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#1b2944'; ctx.fillRect(0, 0, 320, 180);
        ctx.fillStyle = '#f5a95f'; ctx.beginPath(); ctx.arc(160, 88, 42, 0, Math.PI * 2); ctx.fill();
        const img = c.toDataURL('image/jpeg', 0.86);
        const sr = 16000; const samples = new Float32Array(Math.round(sr * 0.45));
        for (let i = 0; i < samples.length; i += 1) samples[i] = Math.sin((2 * Math.PI * 440 * i) / sr) * 0.5;
        const wav = ac.encodeWavPcm16(samples, sr);
        const b64 = ac.bytesToBase64(new Uint8Array(wav));
        const clip = { id: 'clip_count_1', text: '计数测试原声', start: 1, end: 1.45, duration: 0.45, mime: 'audio/wav', dataUrl: `data:audio/wav;base64,${b64}`, source: 'cue', createdAt: Date.now() };
        const note = await fl.notes.createFromAnalysis({
          title: '计数测试笔记', content: '## 计数\n\n用于验证浏览与读音计数。', tags: ['计数'], baseImage: img, time: 1.2,
          videoKey: 'demo:notes-count', videoName: '计数测试视频', analysis: { language: '日语', vocabulary: [{ word: '夕日' }] }, audioClips: [clip],
        });
        return { id: note.id, viewCount: note.viewCount, listenCount: note.listenCount };
      });
      assert.deepEqual({ viewCount: created.viewCount, listenCount: created.listenCount }, { viewCount: 0, listenCount: 0 });
      await waitFn(page, () => window.__frameLingo.notes.isEditorOpen(), 5000, 'editor opened after create');
      assert.equal(await page.evaluate(() => window.__frameLingo.notes.ed.fresh), true, '生成后首次编辑会话标记 fresh');
      assert.equal(await page.locator('#ne-audio .ne-audio-item').count(), 1);
      // 首次编辑会话内播放原声：不计入读音听取次数
      await page.click('#ne-audio .ne-audio-play');
      await waitFn(page, () => window.__frameLingo.notes.getAudioState().playing === true, 2500, 'fresh play');
      await page.waitForTimeout(180);
      let st = await page.evaluate(() => { const n = window.__frameLingo.notes.notes[0]; return { v: n.viewCount, l: n.listenCount || 0 }; });
      assert.deepEqual(st, { v: 0, l: 0 }, '生成后的首次编辑会话内播放原声不计数');
      await page.click('#ne-audio .ne-audio-play');
      await waitFn(page, () => window.__frameLingo.notes.getAudioState().playing === false, 2500, 'fresh stop');
      await page.click('#ne-close');
      await waitFn(page, () => !window.__frameLingo.notes.isEditorOpen(), 4000, 'editor closed');
      st = await page.evaluate(() => { const n = window.__frameLingo.notes.notes[0]; return { v: n.viewCount, l: n.listenCount || 0 }; });
      assert.deepEqual(st, { v: 0, l: 0 }, '关闭首次编辑后仍为 0');

      // 进入笔记模式：卡片显示 0 / 0，普通框
      await enterNotesMode(page);
      await waitFn(page, () => document.querySelectorAll('#nv-grid .nv-card').length === 1, 5000, 'note card');
      let card = await page.evaluate(() => {
        const el = document.querySelector('#nv-grid .nv-card');
        return { tier: el.dataset.tier, views: el.dataset.views, listens: el.dataset.listens, cls: el.className, text: el.innerText.replace(/\n+/g, ' | '), badge: el.querySelector('.nv-tier-badge')?.innerText.trim() };
      });
      assert.equal(card.tier, 'none');
      assert.equal(card.views, '0');
      assert.equal(card.listens, '0');
      assert.match(card.cls, /tier-none/);
      assert.equal(card.badge, '普通');
      assert.match(card.text, /计数测试笔记/);
      assert.match(card.text, /浏览 0/);
      assert.match(card.text, /读音 0/);
      assert.equal(await page.locator('#nv-ach-count').innerText(), '1/13', '生成 1 篇笔记解锁「初笔留痕」');
      assert.equal(await page.locator('#nv-ach-score').innerText(), '10 分');
      await shot(page, 'v20-notes-01-single-card.png');

      // 点击卡片回看：浏览次数 +1（fresh=false）
      await page.click('#nv-grid .nv-card .nv-open');
      await waitFn(page, () => window.__frameLingo.notes.isEditorOpen(), 5000, 'reopen editor');
      await waitFn(page, () => window.__frameLingo.notes.notes[0].viewCount === 1, 3000, 'viewCount 1');
      assert.equal(await page.evaluate(() => window.__frameLingo.notes.ed.fresh), false);
      assert.equal(await page.evaluate(() => window.__frameLingo.notes.notes[0].listenCount || 0), 0);

      // 回看后播放读音：+1；循环洗脑开始：再 +1；每回卷一轮再 +1
      await page.click('#ne-audio .ne-audio-play');
      await waitFn(page, () => window.__frameLingo.notes.notes[0].listenCount === 1, 3000, 'listenCount 1');
      assert.equal(await page.evaluate(() => window.__frameLingo.notes.notes[0].viewCount), 1, '播放读音不会增加浏览次数');
      await page.click('#ne-audio .ne-audio-loop');
      await waitFn(page, () => { const s = window.__frameLingo.notes.getAudioState(); return s.loop === true && window.__frameLingo.notes.notes[0].listenCount === 2; }, 3000, 'loop start listen 2');
      await waitFn(page, () => window.__frameLingo.notes.notes[0].listenCount >= 3, 4500, 'loop wrap listen 3');
      await page.click('#ne-audio .ne-audio-loop');
      await waitFn(page, () => window.__frameLingo.notes.getAudioState().loop === false, 2500, 'loop stopped');
      const listens = await page.evaluate(() => window.__frameLingo.notes.notes[0].listenCount);
      assert.ok(listens >= 3, `读音循环计数应 ≥3，实际 ${listens}`);
      await page.click('#ne-close');
      await waitFn(page, () => !window.__frameLingo.notes.isEditorOpen(), 4000, 'editor closed again');
      await waitFn(page, (n) => {
        const el = document.querySelector('#nv-grid .nv-card');
        return el && el.dataset.views === '1' && el.dataset.listens === String(n);
      }, 3000, 'card stats updated', listens);
      card = await page.evaluate(() => {
        const el = document.querySelector('#nv-grid .nv-card');
        return { text: el.innerText.replace(/\n+/g, ' | '), views: el.dataset.views, listens: el.dataset.listens };
      });
      assert.match(card.text, /浏览 1/);
      assert.match(card.text, new RegExp(`读音 ${listens}`));
      assert.equal(card.views, '1');
      assert.equal(card.listens, String(listens));
      // 原有计数在刷新后保留（写入了 IndexedDB）
      await page.reload({ waitUntil: 'networkidle' });
      await waitFn(page, () => window.__frameLingo?.notes?.notes?.length === 1, 10000, 'reloaded note');
      const persisted = await page.evaluate(() => { const n = window.__frameLingo.notes.notes[0]; return { v: n.viewCount, l: n.listenCount }; });
      assert.deepEqual(persisted, { v: 1, l: listens }, '浏览次数与读音次数持久化到 IndexedDB');

      // 段位范围空状态：普通笔记不在青铜–非凡范围
      await enterNotesMode(page);
      await waitFn(page, () => document.querySelectorAll('#nv-grid .nv-card').length === 1, 5000, 'reloaded card');
      await page.selectOption('#nv-tier-min', '1');
      await waitFn(page, () => !document.querySelector('#nv-empty')?.classList.contains('hidden') && document.querySelectorAll('#nv-grid .nv-card').length === 0, 3000, 'filtered empty');
      const emptyText = await page.locator('#nv-empty').innerText();
      assert.match(emptyText, /这个段位范围内还没有笔记/);
      assert.match(emptyText, /当前只看「青铜 – 非凡」段位/);
      assert.match(await page.locator('#nv-summary').innerText(), /当前显示 0 篇/);
      await shot(page, 'v20-notes-02-filter-empty.png');
      await page.click('#nv-empty-btn');
      await waitFn(page, () => document.querySelectorAll('#nv-grid .nv-card').length === 1 && document.querySelector('#nv-tier-min').value === '0', 3000, 'empty btn reset range');
      assert.equal(await page.evaluate(() => document.querySelector('#nv-empty').classList.contains('hidden')), true);
      assert.deepEqual(errors, [], 'N3 无脚本错误');
      await context.close();
      currentPage = null;
    });

    // ============================================================
    let seedPage = null;
    await step('N4 段位方框与密度 / 段位范围筛选：8 篇种子笔记（普通 / 青铜 / 黄金 / 非凡各 2）；四档方框样式逐级丰富；密度 6 / 2 列；偏好刷新保留；范围筛选联动', async () => {
      const { context, page, errors } = await newPage();
      seedPage = { context, page, errors };
      currentPage = page;
      await page.goto(app.baseURL + '/', { waitUntil: 'networkidle' });
      await waitFn(page, () => window.__frameLingo?.state?.view === 'landing', 10000, 'landing');
      const specs = [
        { id: 'seed_note_0', title: '普通笔记 A', views: 0, listens: 0 },
        { id: 'seed_note_1', title: '普通笔记 B', views: 4, listens: 1 },
        { id: 'seed_note_2', title: '青铜笔记 A', views: 5, listens: 2 },
        { id: 'seed_note_3', title: '青铜笔记 B', views: 9, listens: 3 },
        { id: 'seed_note_4', title: '黄金笔记 A', views: 10, listens: 5 },
        { id: 'seed_note_5', title: '黄金笔记 B', views: 29, listens: 8 },
        { id: 'seed_note_6', title: '非凡笔记 A', views: 30, listens: 12 },
        { id: 'seed_note_7', title: '非凡笔记 B', views: 35, listens: 20 },
      ];
      await seedNotes(page, specs);
      await page.reload({ waitUntil: 'networkidle' });
      await waitFn(page, () => window.__frameLingo?.notes?.notes?.length === 8 && window.__frameLingo.notesView?.getSummary().tierCounts.total === 8, 10000, 'seeded notes loaded');
      await enterNotesMode(page);
      await waitFn(page, () => document.querySelectorAll('#nv-grid .nv-card').length === 8, 5000, '8 cards');
      await page.waitForTimeout(200);

      const gridInfo = await page.evaluate(() => {
        const cards = Array.from(document.querySelectorAll('#nv-grid .nv-card'));
        const firstRowTop = cards[0].getBoundingClientRect().top;
        const firstRowCount = cards.filter((c) => Math.abs(c.getBoundingClientRect().top - firstRowTop) <= 1).length;
        return {
          colsVar: getComputedStyle(document.querySelector('#nv-grid')).getPropertyValue('--nv-cols').trim(),
          dataCols: document.querySelector('#nv-grid').dataset.cols,
          firstRowCount,
          summary: document.querySelector('#nv-summary').innerText,
          achCount: document.querySelector('#nv-ach-count').innerText,
          achScore: document.querySelector('#nv-ach-score').innerText,
          cards: cards.map((c) => ({
            id: c.dataset.noteId, tier: c.dataset.tier, views: c.dataset.views, listens: c.dataset.listens,
            cls: c.className, badge: c.querySelector('.nv-tier-badge')?.innerText.trim() || '',
            text: c.innerText.replace(/\n+/g, ' | '),
            title: c.querySelector('.nv-title')?.textContent || '',
          })),
        };
      });
      assert.equal(gridInfo.colsVar, '4', '桌面默认一行 4 篇');
      assert.equal(gridInfo.dataCols, '4');
      assert.equal(gridInfo.firstRowCount, 4, '8 篇按 4 列排成两行');
      assert.equal(gridInfo.summary, '共 8 篇 · 普通 2 · 青铜 2 · 黄金 2 · 非凡 2');
      assert.equal(gridInfo.achCount, '5/13');
      assert.equal(gridInfo.achScore, '110 分');
      assert.equal(gridInfo.cards.length, 8);
      for (const s of specs) {
        const c = gridInfo.cards.find((x) => x.id === s.id);
        assert.ok(c, `缺少卡片 ${s.id}`);
        const tier = NG.noteTier(s.views);
        assert.equal(c.tier, tier, `${s.title} 段位`);
        assert.equal(c.views, String(s.views));
        assert.equal(c.listens, String(s.listens));
        assert.match(c.cls, new RegExp(`tier-${tier}`));
        assert.equal(c.badge, NG.tierDef(tier).label);
        assert.match(c.text, new RegExp(`浏览 ${s.views}`));
        assert.match(c.text, new RegExp(`读音 ${s.listens}`));
        assert.equal(c.title, s.title);
      }
      await shot(page, 'v20-notes-03-grid-tiers.png');

      // 四档方框视觉样式逐级不同：普通无装饰；青铜内层细线 + 铜色；黄金星饰 + 金边；非凡双线 + 极光底 + 扫光
      const styles = await page.evaluate(() => {
        const pick = (tier) => {
          const el = document.querySelector(`.nv-card[data-tier="${tier}"]`);
          const cs = getComputedStyle(el);
          const ps = getComputedStyle(el, '::before');
          const as = getComputedStyle(el, '::after');
          const tb = getComputedStyle(el.querySelector('.nv-thumb'), '::before');
          const badge = getComputedStyle(el.querySelector('.nv-tier-badge'));
          return {
            borderColor: cs.borderTopColor, borderWidth: cs.borderTopWidth, bg: cs.backgroundImage, shadow: cs.boxShadow,
            beforeContent: ps.content, beforeBorder: ps.borderTopWidth, beforeDisplay: ps.display,
            afterContent: as.content, afterBorder: as.borderTopWidth, afterShadow: as.boxShadow,
            shimmer: tb.animationName, badgeBg: badge.backgroundImage, badgeColor: badge.color,
          };
        };
        return { none: pick('none'), bronze: pick('bronze'), gold: pick('gold'), legendary: pick('legendary') };
      });
      assert.equal(styles.none.beforeContent, 'none', '普通框没有装饰');
      assert.equal(styles.none.afterContent, 'none');
      assert.equal(styles.none.afterBorder, '0px');
      assert.equal(styles.none.shimmer, 'none');
      assert.equal(styles.bronze.beforeContent, '""', '青铜框新增内层细线');
      assert.equal(styles.bronze.beforeBorder, '1px');
      assert.notEqual(styles.bronze.bg, styles.none.bg);
      assert.notEqual(styles.bronze.borderColor, styles.none.borderColor);
      assert.ok(styles.gold.beforeContent.includes('✦'), '黄金框有星饰');
      assert.equal(styles.gold.afterBorder, '1px', '黄金框有内层金环');
      assert.ok(styles.gold.bg.includes('linear-gradient'), '黄金框为金色渐变描边');
      assert.equal(styles.gold.shimmer, 'none');
      assert.ok(styles.legendary.beforeContent.includes('✦'));
      assert.equal(styles.legendary.afterBorder, '1px');
      assert.ok(styles.legendary.bg.includes('conic-gradient'), '非凡框为多彩流光描边');
      assert.notEqual(styles.legendary.afterShadow, 'none', '非凡框有内层光晕');
      assert.equal(styles.legendary.shimmer, 'nvShimmer', '非凡框有扫光动画');
      const signatures = new Set([styles.none, styles.bronze, styles.gold, styles.legendary].map((s) => `${s.borderWidth}|${s.borderColor}|${s.bg}|${s.shadow}|${s.afterBorder}|${s.badgeBg}`));
      assert.equal(signatures.size, 4, '四档方框样式互不相同');

      // 密度：6 列（紧凑隐藏摘要）/ 2 列（显示摘要），并写入偏好
      await page.selectOption('#nv-density', '6');
      await waitFn(page, () => document.querySelector('#nv-grid').dataset.cols === '6', 3000, 'density 6');
      const dense = await page.evaluate(() => {
        const cards = Array.from(document.querySelectorAll('#nv-grid .nv-card'));
        const top = cards[0].getBoundingClientRect().top;
        return {
          cols: getComputedStyle(document.querySelector('#nv-grid')).getPropertyValue('--nv-cols').trim(),
          firstRow: cards.filter((c) => Math.abs(c.getBoundingClientRect().top - top) <= 1).length,
          excerptDisplay: getComputedStyle(cards[0].querySelector('.nv-excerpt')).display,
          prefs: JSON.parse(localStorage.getItem('fl.notesView.v1') || '{}'),
        };
      });
      assert.equal(dense.cols, '6');
      assert.equal(dense.firstRow, 6, '6 列时第一行并排 6 篇');
      assert.equal(dense.excerptDisplay, 'none', '高密度 6 列收起摘要');
      assert.equal(dense.prefs.cols, 6);
      await page.selectOption('#nv-density', '2');
      await waitFn(page, () => document.querySelector('#nv-grid').dataset.cols === '2', 3000, 'density 2');
      const loose = await page.evaluate(() => {
        const cards = Array.from(document.querySelectorAll('#nv-grid .nv-card'));
        const top = cards[0].getBoundingClientRect().top;
        return {
          cols: getComputedStyle(document.querySelector('#nv-grid')).getPropertyValue('--nv-cols').trim(),
          firstRow: cards.filter((c) => Math.abs(c.getBoundingClientRect().top - top) <= 1).length,
          excerptDisplay: getComputedStyle(cards[0].querySelector('.nv-excerpt')).display,
        };
      });
      assert.equal(loose.cols, '2');
      assert.equal(loose.firstRow, 2, '2 列时第一行并排 2 篇');
      assert.notEqual(loose.excerptDisplay, 'none');

      // 设置密度 5 与段位 1–2 后刷新：偏好与筛选都保留
      await page.selectOption('#nv-density', '5');
      await page.selectOption('#nv-tier-min', '1');
      await page.selectOption('#nv-tier-max', '2');
      await waitFn(page, () => {
        const s = window.__frameLingo.notesView.getSummary();
        return s.prefs.cols === 5 && s.prefs.tierMin === 1 && s.prefs.tierMax === 2 && s.visible === 4;
      }, 3000, 'prefs 5 + range 1-2');
      assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('fl.notesView.v1') || '{}')), { cols: 5, tierMin: 1, tierMax: 2 });
      await page.reload({ waitUntil: 'networkidle' });
      await waitFn(page, () => window.__frameLingo?.notes?.notes?.length === 8 && window.__frameLingo.notesView, 10000, 'reloaded seeds');
      await enterNotesMode(page);
      await waitFn(page, () => document.querySelectorAll('#nv-grid .nv-card').length === 4, 5000, 'restored filter cards');
      const restored = await page.evaluate(() => ({
        density: document.querySelector('#nv-density').value, min: document.querySelector('#nv-tier-min').value, max: document.querySelector('#nv-tier-max').value,
        cols: getComputedStyle(document.querySelector('#nv-grid')).getPropertyValue('--nv-cols').trim(),
        tiers: Array.from(document.querySelectorAll('#nv-grid .nv-card')).map((c) => c.dataset.tier),
        summary: document.querySelector('#nv-summary').innerText,
      }));
      assert.deepEqual({ density: restored.density, min: restored.min, max: restored.max, cols: restored.cols }, { density: '5', min: '1', max: '2', cols: '5' });
      assert.deepEqual([...new Set(restored.tiers)].sort(), ['bronze', 'gold']);
      assert.equal(restored.tiers.length, 4);
      assert.match(restored.summary, /当前显示 4 篇/);

      // 段位范围联动：扩大 / 收窄 / 上下限互约
      await page.selectOption('#nv-tier-max', '3');
      await waitFn(page, () => window.__frameLingo.notesView.getSummary().visible === 6, 3000, 'bronze..legendary 6');
      await page.selectOption('#nv-tier-min', '0');
      await page.selectOption('#nv-tier-max', '0');
      await waitFn(page, () => window.__frameLingo.notesView.getSummary().visible === 2 && Array.from(document.querySelectorAll('#nv-grid .nv-card')).every((c) => c.dataset.tier === 'none'), 3000, 'normal only 2');
      await page.selectOption('#nv-tier-min', '3');
      await page.selectOption('#nv-tier-max', '3');
      await waitFn(page, () => window.__frameLingo.notesView.getSummary().visible === 2 && Array.from(document.querySelectorAll('#nv-grid .nv-card')).every((c) => c.dataset.tier === 'legendary'), 3000, 'legendary only 2');
      assert.match(await page.locator('#nv-summary').innerText(), /当前显示 2 篇/);
      // 上限调到低于下限：自动把下限拉到同段位
      await page.selectOption('#nv-tier-max', '1');
      await waitFn(page, () => window.__frameLingo.notesView.getSummary().prefs.tierMin === 1 && window.__frameLingo.notesView.getSummary().prefs.tierMax === 1, 3000, 'range clamp to 1-1');
      assert.equal(await page.locator('#nv-tier-min').inputValue(), '1');
      assert.equal(await page.locator('#nv-grid .nv-card').count(), 2);
      // 下限调到高于上限：自动把上限拉到同段位
      await page.selectOption('#nv-tier-max', '3');
      await page.selectOption('#nv-tier-min', '3');
      await waitFn(page, () => window.__frameLingo.notesView.getSummary().prefs.tierMin === 3 && window.__frameLingo.notesView.getSummary().prefs.tierMax === 3, 3000, 'range clamp to 3-3');
      await page.selectOption('#nv-tier-max', '1');
      await waitFn(page, () => window.__frameLingo.notesView.getSummary().prefs.tierMin === 1 && window.__frameLingo.notesView.getSummary().prefs.tierMax === 1, 3000, 'range clamp max below min');
      assert.equal(await page.locator('#nv-tier-min').inputValue(), '1');
      // 恢复全部范围 + 桌面 4 列（供后续步骤 / 截图）
      await page.selectOption('#nv-tier-min', '0');
      await page.selectOption('#nv-tier-max', '3');
      await page.selectOption('#nv-density', '4');
      await waitFn(page, () => {
        const s = window.__frameLingo.notesView.getSummary();
        return s.prefs.cols === 4 && s.prefs.tierMin === 0 && s.prefs.tierMax === 3 && s.visible === 8;
      }, 3000, 'restored all');
      assert.deepEqual(errors, [], 'N4 无脚本错误');
      currentPage = null;
    });

    // ============================================================
    await step('N5 成就面板：8 篇 5 项 110/620；解锁状态与进度；返回键 / Esc 关闭；打开 4 次浏览的笔记晋升青铜并解锁「青铜收藏家」', async () => {
      const { page, errors } = seedPage;
      currentPage = page;
      await page.click('#nv-achievements-btn');
      await waitFn(page, () => !document.querySelector('#modal-achievements')?.classList.contains('hidden'), 3000, 'achievements modal open');
      const modal = await page.evaluate(() => {
        const items = Array.from(document.querySelectorAll('#ach-list .ach-item'));
        return {
          summary: document.querySelector('#ach-summary').innerText.replace(/\n+/g, ' | '),
          total: items.length,
          unlocked: items.filter((i) => i.dataset.unlocked === 'true').map((i) => i.dataset.achId),
          lockedStatus: items.filter((i) => i.dataset.unlocked === 'false').map((i) => [i.dataset.achId, i.querySelector('.ach-state')?.textContent]),
          unlockedText: items.filter((i) => i.dataset.unlocked === 'true').map((i) => i.querySelector('.ach-state')?.textContent),
          categories: items.map((i) => i.dataset.category),
          names: items.map((i) => i.querySelector('.ach-name')?.textContent),
          bars: items.filter((i) => i.dataset.unlocked === 'false').map((i) => i.querySelector('.ach-bar i')?.style.width),
        };
      });
      assert.equal(modal.total, 13);
      assert.deepEqual(modal.unlocked, ['notes_1', 'notes_5', 'bronze_1', 'gold_1', 'legendary_1']);
      assert.match(modal.summary, /成就点/);
      assert.match(modal.summary, /110/);
      assert.match(modal.summary, /620/);
      assert.match(modal.summary, /已解锁 5 \/ 13 项/);
      assert.match(modal.summary, /笔记 8 篇/);
      assert.match(modal.summary, /青铜 2/);
      assert.match(modal.summary, /黄金 2/);
      assert.match(modal.summary, /非凡 2/);
      assert.ok(modal.unlockedText.every((t) => t === '已解锁'));
      assert.deepEqual(modal.lockedStatus.find(([id]) => id === 'bronze_3'), ['bronze_3', '2/3']);
      assert.deepEqual(modal.lockedStatus.find(([id]) => id === 'notes_20'), ['notes_20', '8/20']);
      assert.equal(modal.names.find((t) => t.includes('初笔留痕')) !== undefined, true);
      await shot(page, 'v20-notes-04-achievements.png');
      // Esc 关闭（仍在笔记模式）
      await page.keyboard.press('Escape');
      await page.locator('#modal-achievements').waitFor({ state: 'hidden' });
      assert.equal(await page.evaluate(() => window.__frameLingo.state.appMode), 'notes', '关闭成就面板不退出笔记模式');
      // 再打开，用关闭按钮 / 返回键关闭
      await page.click('#nv-achievements-btn');
      await page.locator('#modal-achievements:not(.hidden)').waitFor({ state: 'visible' });
      const backHandled = await page.evaluate(() => window.__frameLingo.handleBack());
      assert.equal(backHandled, true);
      await page.locator('#modal-achievements').waitFor({ state: 'hidden' });
      assert.equal(await page.evaluate(() => window.__frameLingo.state.appMode), 'notes');
      // 点击关闭按钮
      await page.click('#nv-achievements-btn');
      await page.locator('#modal-achievements:not(.hidden)').waitFor({ state: 'visible' });
      await page.click('#modal-achievements [data-close="achievements"]');
      await page.locator('#modal-achievements').waitFor({ state: 'hidden' });

      // 打开「普通笔记 B」（已浏览 4 次）：再回看 1 次 → 第 5 次晋升青铜；青铜笔记变成 3 篇 → 解锁「青铜收藏家」
      await page.evaluate(() => { document.querySelector('#toasts')?.replaceChildren(); });
      await page.click('#nv-grid [data-note-id="seed_note_1"] .nv-open');
      await waitFn(page, () => window.__frameLingo.notes.isEditorOpen(), 5000, 'seed note reopened');
      await waitFn(page, () => window.__frameLingo.notes.notes.find((n) => n.id === 'seed_note_1')?.viewCount === 5, 3000, 'viewCount 5');
      await waitFn(page, () => /解锁成就：青铜收藏家/.test(document.querySelector('#toasts')?.innerText || ''), 4000, 'achievement toast');
      const toastText = await page.locator('#toasts').innerText();
      assert.match(toastText, /解锁成就：青铜收藏家/);
      assert.match(toastText, /晋升青铜段位/);
      await page.click('#ne-close');
      await waitFn(page, () => !window.__frameLingo.notes.isEditorOpen(), 4000, 'note closed');
      await waitFn(page, () => document.querySelector('#nv-grid [data-note-id="seed_note_1"]')?.dataset.tier === 'bronze', 3000, 'card promoted bronze');
      const after = await page.evaluate(() => {
        const fl = window.__frameLingo;
        const card = document.querySelector('#nv-grid .nv-card[data-note-id="seed_note_1"]');
        const sum = fl.achievements;
        return {
          views: card.dataset.views, tier: card.dataset.tier, badge: card.querySelector('.nv-tier-badge')?.innerText.trim(),
          cls: card.className, title: card.querySelector('.nv-title')?.textContent,
          summary: document.querySelector('#nv-summary').innerText,
          achCount: document.querySelector('#nv-ach-count').innerText,
          achScore: document.querySelector('#nv-ach-score').innerText,
          unlockedIds: sum.unlockedIds, points: sum.points, unlocked: sum.unlocked,
          noteViews: fl.notes.notes.find((n) => n.id === 'seed_note_1').viewCount,
        };
      });
      assert.equal(after.noteViews, 5);
      assert.equal(after.views, '5');
      assert.equal(after.tier, 'bronze');
      assert.equal(after.badge, '青铜');
      assert.match(after.cls, /tier-bronze/);
      assert.equal(after.title, '普通笔记 B');
      assert.equal(after.summary, '共 8 篇 · 普通 1 · 青铜 3 · 黄金 2 · 非凡 2');
      assert.equal(after.achCount, '6/13');
      assert.equal(after.achScore, '135 分');
      assert.deepEqual(after.unlockedIds, ['notes_1', 'notes_5', 'bronze_1', 'bronze_3', 'gold_1', 'legendary_1']);
      assert.equal(after.points, 135);
      // 刷新后段位 / 计数 / 成就 / 密度偏好都保留
      await page.reload({ waitUntil: 'networkidle' });
      await waitFn(page, () => window.__frameLingo?.notes?.notes?.length === 8, 10000, 'reloaded after promotion');
      const persisted = await page.evaluate(() => {
        const fl = window.__frameLingo; const n = fl.notes.notes.find((x) => x.id === 'seed_note_1');
        return { viewCount: n.viewCount, tier: fl.achievements.unlocked, points: fl.achievements.points, prefs: fl.notesView.getSummary().prefs };
      });
      assert.deepEqual(persisted, { viewCount: 5, tier: 6, points: 135, prefs: { cols: 4, tierMin: 0, tierMax: 3 } });
      await enterNotesMode(page);
      await waitFn(page, () => document.querySelectorAll('#nv-grid .nv-card').length === 8, 5000, 'cards after reload');
      assert.equal(await page.locator('#nv-ach-count').innerText(), '6/13');
      assert.equal(await page.locator('#nv-grid [data-note-id="seed_note_1"]').getAttribute('data-tier'), 'bronze');
      assert.deepEqual(errors, [], 'N5 无脚本错误');
      await seedPage.context.close();
      currentPage = null;
      seedPage = null;
    });

    // ============================================================
    await step('N6 手机竖屏（390×844）：笔记模式默认 2 列、当前列数可调、网格与三按钮任务栏不溢出', async () => {
      const { context, page, errors } = await newPage({ viewport: { width: 390, height: 844 }, mobile: true });
      currentPage = page;
      await page.goto(app.baseURL + '/', { waitUntil: 'networkidle' });
      await waitFn(page, () => window.__frameLingo?.state?.view === 'landing', 10000, 'mobile landing');
      await seedNotes(page, [
        { id: 'm_note_0', title: '米色黄昏的语法笔记', views: 0, listens: 0 },
        { id: 'm_note_1', title: '青铜复习卡片', views: 5, listens: 3 },
        { id: 'm_note_2', title: '黄金精读卡片', views: 10, listens: 6 },
      ]);
      await page.reload({ waitUntil: 'networkidle' });
      await waitFn(page, () => window.__frameLingo?.notes?.notes?.length === 3 && window.__frameLingo.notesView, 10000, 'mobile notes loaded');
      await enterNotesMode(page);
      await waitFn(page, () => document.querySelectorAll('#nv-grid .nv-card').length === 3, 5000, 'mobile cards');
      await page.waitForTimeout(250);
      const info = await page.evaluate(() => {
        const cards = Array.from(document.querySelectorAll('#nv-grid .nv-card'));
        const top = cards[0].getBoundingClientRect().top;
        const taskBtns = Array.from(document.querySelectorAll('#task-bar .task-btn')).map((b) => { const r = b.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; });
        const head = document.querySelector('.nv-head').getBoundingClientRect();
        const controls = document.querySelector('.nv-controls').getBoundingClientRect();
        return {
          density: document.querySelector('#nv-density').value,
          colsVar: getComputedStyle(document.querySelector('#nv-grid')).getPropertyValue('--nv-cols').trim(),
          firstRow: cards.filter((c) => Math.abs(c.getBoundingClientRect().top - top) <= 1).length,
          tiers: cards.map((c) => c.dataset.tier),
          summary: document.querySelector('#nv-summary').innerText,
          taskCount: taskBtns.length, taskBtns,
          docOverflow: document.documentElement.scrollWidth - window.innerWidth,
          head: { left: head.left, right: head.right, top: head.top },
          controls: { left: controls.left, right: controls.right, width: controls.width },
          screenBg: getComputedStyle(document.querySelector('#notes-screen')).backgroundColor,
          barBottom: document.querySelector('#task-bar').getBoundingClientRect().bottom, vh: window.innerHeight,
          cardWidth: cards[0].getBoundingClientRect().width,
        };
      });
      assert.equal(info.density, '2', '手机默认每行 2 篇');
      assert.equal(info.colsVar, '2');
      assert.equal(info.firstRow, 2, '手机第一行并排 2 篇');
      assert.deepEqual(info.tiers, ['none', 'bronze', 'gold']);
      assert.equal(info.taskCount, 3);
      assert.ok(info.taskBtns.every((b) => b.left >= -1 && b.right <= 391 && b.bottom <= info.vh + 1), '三个任务栏图标都在屏内');
      assert.ok(info.docOverflow <= 1, `手机笔记模式不能横向溢出（${info.docOverflow}）`);
      assert.ok(info.head.left >= -1 && info.head.right <= 391, '标题栏在屏内');
      assert.ok(info.controls.left >= -1 && info.controls.right <= 391, '控制栏（可横向滑动）在屏内');
      assert.ok(info.cardWidth > 120, `卡片宽度应方便浏览（实际 ${info.cardWidth}）`);
      assert.ok(info.barBottom <= info.vh + 1);
      await shot(page, 'v20-notes-05-mobile.png');
      // 手机自定义密度 1 列（大卡片）与 3 列（紧凑）
      await page.selectOption('#nv-density', '1');
      await waitFn(page, () => document.querySelector('#nv-grid').dataset.cols === '1', 3000, 'mobile 1 col');
      const oneCol = await page.evaluate(() => {
        const cards = Array.from(document.querySelectorAll('#nv-grid .nv-card'));
        const top = cards[0].getBoundingClientRect().top;
        return { firstRow: cards.filter((c) => Math.abs(c.getBoundingClientRect().top - top) <= 1).length, overflow: document.documentElement.scrollWidth - window.innerWidth, w: cards[0].getBoundingClientRect().width };
      });
      assert.equal(oneCol.firstRow, 1);
      assert.ok(oneCol.w > 300 && oneCol.overflow <= 1);
      await page.selectOption('#nv-density', '3');
      await waitFn(page, () => document.querySelector('#nv-grid').dataset.cols === '3', 3000, 'mobile 3 cols');
      const threeCol = await page.evaluate(() => {
        const cards = Array.from(document.querySelectorAll('#nv-grid .nv-card'));
        const top = cards[0].getBoundingClientRect().top;
        return { firstRow: cards.filter((c) => Math.abs(c.getBoundingClientRect().top - top) <= 1).length, overflow: document.documentElement.scrollWidth - window.innerWidth };
      });
      assert.equal(threeCol.firstRow, 3);
      assert.ok(threeCol.overflow <= 1);
      await shot(page, 'v20-notes-06-mobile-dense.png');
      // 返回键退出到首页
      const backHandled = await page.evaluate(() => window.__frameLingo.handleBack());
      assert.equal(backHandled, true);
      await waitFn(page, () => window.__frameLingo.state.appMode === 'video', 3000, 'mobile back to video');
      assert.equal(await page.locator('#landing').isVisible(), true);
      assert.deepEqual(errors, [], 'N6 无脚本错误');
      await context.close();
      currentPage = null;
    });

    // ============================================================
    await step('N7 运行期无脚本错误', async () => {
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
  console.error(String(err?.stack || err).split('\n').slice(0, 10).join('\n'));
}
const passed = results.filter((r) => r.ok).length;
const failed = results.filter((r) => !r.ok).length;
console.log(`\n  笔记模式测试完成：${passed} 通过，${failed} 失败，总耗时 ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
process.exit(exitCode);
