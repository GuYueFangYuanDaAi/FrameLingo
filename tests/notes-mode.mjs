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
    await step('N1 模块：段位阈值（5 / 15 / 30 / 50 含边界）、段位范围筛选、密度偏好规整、成就计算与进度', async () => {
      assert.deepEqual(NG.NOTE_TIER_DEFS.map((t) => [t.id, t.label, t.rank, t.minViews]), [
        ['none', '普通', 0, 0], ['bronze', '青铜', 1, 5], ['silver', '白银', 2, 15], ['gold', '黄金', 3, 30], ['legendary', '非凡', 4, 50],
      ]);
      const cases = [[0, 'none'], [4, 'none'], [5, 'bronze'], [14, 'bronze'], [15, 'silver'], [29, 'silver'], [30, 'gold'], [49, 'gold'], [50, 'legendary'], [999, 'legendary'], [-3, 'none'], ['5', 'bronze'], ['abc', 'none']];
      for (const [v, tier] of cases) assert.equal(NG.noteTier(v), tier, `viewCount=${v} → ${tier}`);
      assert.equal(NG.viewsToNextTier(0), 5);
      assert.equal(NG.viewsToNextTier(4), 1);
      assert.equal(NG.viewsToNextTier(5), 10);
      assert.equal(NG.viewsToNextTier(14), 1);
      assert.equal(NG.viewsToNextTier(15), 15);
      assert.equal(NG.viewsToNextTier(29), 1);
      assert.equal(NG.viewsToNextTier(30), 20);
      assert.equal(NG.viewsToNextTier(49), 1);
      assert.equal(NG.viewsToNextTier(50), 0);
      assert.equal(NG.tierRank('silver'), 2);
      assert.equal(NG.tierRank('legendary'), 4);
      assert.equal(NG.sanitizeNoteCount('12.9'), 12);
      assert.equal(NG.sanitizeNoteCount(-1), 0);
      assert.equal(NG.sanitizeNoteCount('x'), 0);

      assert.deepEqual(NG.normalizeNotesViewPrefs(null, 4), { cols: 4, tierMin: 0, tierMax: 4, category: '' });
      assert.deepEqual(NG.normalizeNotesViewPrefs({ cols: 9, tierMin: 3, tierMax: 1 }, 4), { cols: 6, tierMin: 1, tierMax: 3, category: '' });
      assert.deepEqual(NG.normalizeNotesViewPrefs({ cols: 0, tierMin: 'x' }, 2), { cols: 1, tierMin: 0, tierMax: 4, category: '' });
      assert.deepEqual(NG.normalizeNotesViewPrefs({ cols: '3' }, 2), { cols: 3, tierMin: 0, tierMax: 4, category: '' });
      assert.deepEqual(NG.normalizeNotesViewPrefs({ cols: 2, tierMin: -2, tierMax: 9 }, 4), { cols: 2, tierMin: 0, tierMax: 4, category: '' });
      assert.deepEqual(NG.normalizeNotesViewPrefs({ cols: 2, tierMin: 9, tierMax: 9 }, 4), { cols: 2, tierMin: 4, tierMax: 4, category: '' });
      assert.equal(NG.normalizeNotesViewPrefs({ category: '  老友记  ' }, 4).category, '老友记', '归类偏好规整');
      assert.equal(NG.normalizeNotesViewPrefs({ category: '../a\\b:c*?  ' }, 4).category, 'a b c', '归类非法字符清理');
      assert.equal(NG.normalizeNotesViewPrefs({ category: '__none__' }, 4).category, '__none__', '未归类筛选保留');
      assert.equal(NG.normalizeNotesViewPrefs({ category: 'x'.repeat(80) }, 4).category.length, 40, '归类标签最长 40 字');

      const sample = [
        { id: 'a', viewCount: 0 }, { id: 'b', viewCount: 4 }, { id: 'c', viewCount: 5 }, { id: 'd', viewCount: 14 },
        { id: 'e', viewCount: 15 }, { id: 'f', viewCount: 29 }, { id: 'g', viewCount: 30 }, { id: 'h', viewCount: 49 },
        { id: 'i', viewCount: 50 }, { id: 'j', viewCount: 65 },
      ];
      assert.deepEqual(NG.tierCounts(sample), { none: 2, bronze: 2, silver: 2, gold: 2, legendary: 2, total: 10 });
      assert.deepEqual(NG.filterNotesByTierRange(sample, 1, 2).map((n) => n.id), ['c', 'd', 'e', 'f'], '青铜 + 白银');
      assert.deepEqual(NG.filterNotesByTierRange(sample, 2, 2).map((n) => n.id), ['e', 'f'], '只看白银');
      assert.deepEqual(NG.filterNotesByTierRange(sample, 1, 3).map((n) => n.id), ['c', 'd', 'e', 'f', 'g', 'h'], '青铜–黄金');
      assert.deepEqual(NG.filterNotesByTierRange(sample, 4, 1).map((n) => n.id), ['c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'], '上下限倒置自动交换（青铜–非凡）');
      assert.deepEqual(NG.filterNotesByTierRange(sample, 4, 4).map((n) => n.id), ['i', 'j']);
      assert.deepEqual(NG.filterNotesByTierRange(sample, 0, 0).map((n) => n.id), ['a', 'b']);
      assert.deepEqual(NG.filterNotesByTierRange([], 0, 4), []);

      const six = [
        { viewCount: 0 }, { viewCount: 4 }, { viewCount: 5 }, { viewCount: 15 }, { viewCount: 30 }, { viewCount: 50 },
      ];
      const sum = NG.achievementSummary(six);
      assert.equal(sum.total, 20);
      assert.equal(sum.unlocked, 6);
      assert.deepEqual(sum.unlockedIds, ['notes_1', 'notes_5', 'bronze_1', 'silver_1', 'gold_1', 'legendary_1']);
      assert.equal(sum.definitionPoints, 130);
      assert.equal(sum.notePoints, 6, '每篇笔记 +1 成就点');
      assert.equal(sum.points, 136, '成就分 + 笔记分');
      assert.equal(sum.totalPoints, 1735);
      assert.deepEqual(sum.counts, { none: 2, bronze: 1, silver: 1, gold: 1, legendary: 1, total: 6 });
      // 100 / 200 / 500 / 1000 篇新档位与不设上限的笔记分
      const h = (n) => Array.from({ length: n }, () => ({ viewCount: 0 }));
      const n100 = NG.achievementSummary(h(100));
      assert.deepEqual(n100.unlockedIds, ['notes_1', 'notes_5', 'notes_20', 'notes_50', 'notes_100']);
      assert.equal(n100.definitionPoints, 250);
      assert.equal(n100.points, 350);
      assert.equal(n100.list.find((a) => a.id === 'notes_100').title, '笔记达人');
      const n200 = NG.achievementSummary(h(200));
      assert.deepEqual(n200.unlockedIds, ['notes_1', 'notes_5', 'notes_20', 'notes_50', 'notes_100', 'notes_200']);
      assert.equal(n200.points, 600);
      const n500 = NG.achievementSummary(h(500));
      assert.deepEqual(n500.unlockedIds, ['notes_1', 'notes_5', 'notes_20', 'notes_50', 'notes_100', 'notes_200', 'notes_500']);
      assert.equal(n500.points, 1150);
      const n1000 = NG.achievementSummary(h(1000));
      assert.deepEqual(n1000.unlockedIds, ['notes_1', 'notes_5', 'notes_20', 'notes_50', 'notes_100', 'notes_200', 'notes_500', 'notes_1000']);
      assert.equal(n1000.definitionPoints, 1150);
      assert.equal(n1000.points, 2150);
      const n1234 = NG.achievementSummary(h(1234));
      assert.equal(n1234.unlocked, 8);
      assert.equal(n1234.notePoints, 1234, '笔记分随笔记数量无限增长');
      assert.equal(n1234.points, 2384, '1234 篇 = 1150 成就分 + 1234 笔记分');
      assert.equal(NG.ACHIEVEMENT_DEFS.reduce((s, a) => s + a.points, 0), 1735);
      const bronze3 = NG.achievementSummary([{ viewCount: 5 }, { viewCount: 5 }, { viewCount: 5 }]);
      assert.deepEqual(bronze3.unlockedIds, ['notes_1', 'bronze_1', 'bronze_3']);
      assert.equal(bronze3.definitionPoints, 50);
      assert.equal(bronze3.points, 53);
      assert.ok(bronze3.list.find((a) => a.id === 'bronze_3').unlocked);
      assert.equal(bronze3.list.find((a) => a.id === 'notes_5').current, 3);
      const silver3 = NG.achievementSummary([{ viewCount: 15 }, { viewCount: 20 }, { viewCount: 29 }]);
      assert.deepEqual(silver3.unlockedIds, ['notes_1', 'silver_1', 'silver_3']);
      assert.equal(silver3.definitionPoints, 65);
      assert.equal(silver3.points, 68);
      assert.ok(silver3.list.find((a) => a.id === 'silver_3').unlocked);
      assert.equal(silver3.list.find((a) => a.id === 'silver_1').description.includes('15 次'), true);
      const fifty = NG.achievementSummary(Array.from({ length: 50 }, () => ({ viewCount: 0 })));
      assert.deepEqual(fifty.unlockedIds, ['notes_1', 'notes_5', 'notes_20', 'notes_50']);
      assert.equal(fifty.points, 200);

      const ex = NG.noteExcerpt('## 标题一\n\n**加粗** 文字 [链接](https://example.com) ![图](x.png)\n- 列表项', 40);
      assert.ok(ex.includes('标题一') && ex.includes('加粗') && ex.includes('链接'));
      assert.ok(!/[#*`>\[\]]/.test(ex), `Markdown 符号应被去掉：${ex}`);
      assert.ok(NG.noteExcerpt('x'.repeat(200), 30).endsWith('…'));
      assert.equal(NG.noteGrowth({ viewCount: '20', listenCount: '7' }).tier, 'silver');
      assert.equal(NG.noteGrowth({ viewCount: 20, listenCount: 7 }).listens, 7);
      assert.equal(NG.noteGrowth({ viewCount: 30 }).tier, 'gold');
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
      assert.match(await page.locator('#nv-summary').innerText(), /共 0 篇 · 普通 0 · 青铜 0 · 白银 0 · 黄金 0 · 非凡 0/);
      assert.equal(await page.locator('#nv-ach-count').innerText(), '0/20');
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
      assert.deepEqual(controls.tierMin, [['0', '普通'], ['1', '青铜'], ['2', '白银'], ['3', '黄金'], ['4', '非凡']]);
      assert.deepEqual(controls.tierMax, [['0', '普通'], ['1', '青铜'], ['2', '白银'], ['3', '黄金'], ['4', '非凡']]);
      assert.equal(controls.minValue, '0');
      assert.equal(controls.maxValue, '4');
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
      assert.equal(await page.locator('#nv-ach-count').innerText(), '1/20', '生成 1 篇笔记解锁「初笔留痕」');
      assert.equal(await page.locator('#nv-ach-score').innerText(), '11 分', '成就 10 + 笔记分 1');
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
    await step('N4 段位方框与密度 / 段位范围筛选：10 篇种子笔记（普通 / 青铜 / 白银 / 黄金 / 非凡各 2）；五档方框样式逐级丰富；密度 6 / 2 列；偏好刷新保留；范围筛选联动', async () => {
      const { context, page, errors } = await newPage();
      seedPage = { context, page, errors };
      currentPage = page;
      await page.goto(app.baseURL + '/', { waitUntil: 'networkidle' });
      await waitFn(page, () => window.__frameLingo?.state?.view === 'landing', 10000, 'landing');
      const specs = [
        { id: 'seed_note_0', title: '普通笔记 A', views: 0, listens: 0 },
        { id: 'seed_note_1', title: '普通笔记 B', views: 4, listens: 1 },
        { id: 'seed_note_2', title: '青铜笔记 A', views: 5, listens: 2 },
        { id: 'seed_note_3', title: '青铜笔记 B', views: 14, listens: 3 },
        { id: 'seed_note_4', title: '白银笔记 A', views: 15, listens: 4 },
        { id: 'seed_note_5', title: '白银笔记 B', views: 29, listens: 8 },
        { id: 'seed_note_6', title: '黄金笔记 A', views: 30, listens: 6 },
        { id: 'seed_note_7', title: '黄金笔记 B', views: 49, listens: 9 },
        { id: 'seed_note_8', title: '非凡笔记 A', views: 50, listens: 12 },
        { id: 'seed_note_9', title: '非凡笔记 B', views: 65, listens: 20 },
      ];
      await seedNotes(page, specs);
      await page.reload({ waitUntil: 'networkidle' });
      await waitFn(page, () => window.__frameLingo?.notes?.notes?.length === 10 && window.__frameLingo.notesView?.getSummary().tierCounts.total === 10, 10000, 'seeded notes loaded');
      await enterNotesMode(page);
      await waitFn(page, () => document.querySelectorAll('#nv-grid .nv-card').length === 10, 5000, '10 cards');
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
      assert.equal(gridInfo.firstRowCount, 4, '10 篇按 4 列排成三行');
      assert.equal(gridInfo.summary, '共 10 篇 · 普通 2 · 青铜 2 · 白银 2 · 黄金 2 · 非凡 2');
      assert.equal(gridInfo.achCount, '6/20');
      assert.equal(gridInfo.achScore, '140 分');
      assert.equal(gridInfo.cards.length, 10);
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

      // 五档方框视觉样式逐级不同（熔金余烬 F 版）：普通无装饰；青铜内层炽热线 + 底部熔光 + 火焰徽记；白银淬火冷银熔边 + 银焰；黄金金橙渐变熔边 + 密集火星 + 火焰扫光；非凡多彩等离子熔边 + 极光内辉 + 多彩火星 / 火焰呼吸
      const styles = await page.evaluate(() => {
        const pick = (tier) => {
          const el = document.querySelector(`.nv-card[data-tier="${tier}"]`);
          const cs = getComputedStyle(el);
          const ps = getComputedStyle(el, '::before');
          const as = getComputedStyle(el, '::after');
          const tb = getComputedStyle(el.querySelector('.nv-thumb'), '::before');
          const badge = getComputedStyle(el.querySelector('.nv-tier-badge'));
          const frame = el.querySelector('.nv-frame');
          const g1 = frame?.querySelector('.g1');
          const g2 = frame?.querySelector('.g2');
          const g1s = g1 ? getComputedStyle(g1) : null;
          const g2s = g2 ? getComputedStyle(g2) : null;
          return {
            borderColor: cs.borderTopColor, borderWidth: cs.borderTopWidth, bg: cs.backgroundImage, shadow: cs.boxShadow, anim: cs.animationName,
            beforeContent: ps.content, beforeBorder: ps.borderTopWidth, beforeDisplay: ps.display, beforeShadow: ps.boxShadow,
            afterContent: as.content, afterBorder: as.borderTopWidth, afterShadow: as.boxShadow, afterAnim: as.animationName,
            shimmer: tb.animationName, badgeBg: badge.backgroundImage, badgeColor: badge.color,
            hasFrame: !!frame, g1W: g1s?.width || '', g1H: g1s?.height || '', g1Bg: g1s?.backgroundImage || '', g1Anim: g1s?.animationName || '',
            g2W: g2s?.width || '', g2H: g2s?.height || '', g2Bg: g2s?.backgroundImage || '', g2Anim: g2s?.animationName || '', g2Radius: g2s?.borderRadius || '',
          };
        };
        return { none: pick('none'), bronze: pick('bronze'), silver: pick('silver'), gold: pick('gold'), legendary: pick('legendary') };
      });
      assert.equal(styles.none.beforeContent, 'none', '普通框没有装饰');
      assert.equal(styles.none.afterContent, 'none');
      assert.equal(styles.none.afterBorder, '0px');
      assert.equal(styles.none.shimmer, 'none');
      assert.equal(styles.none.hasFrame, false, '普通框不出余烬装饰层');
      assert.equal(styles.bronze.beforeContent, '""', '青铜框新增内层炽热线');
      assert.equal(styles.bronze.beforeBorder, '1px');
      assert.equal(styles.bronze.afterContent, '""', '青铜框有火星层');
      assert.equal(styles.bronze.afterAnim, 'nvEmbers', '青铜火星上升动画');
      assert.notEqual(styles.bronze.bg, styles.none.bg);
      assert.notEqual(styles.bronze.borderColor, styles.none.borderColor);
      assert.equal(styles.bronze.shimmer, 'none', '青铜无扫光');
      assert.equal(styles.bronze.hasFrame, true, '青铜出现余烬装饰层');
      assert.equal(styles.bronze.g1H, '2px');
      assert.equal(styles.bronze.g2W, '11px');
      assert.equal(styles.bronze.g2Anim, 'nvFlame', '青铜火焰徽记呼吸');
      assert.equal(styles.bronze.g2Radius, '0px 50% 50%', '火焰徽记水滴形');
      assert.equal(styles.silver.beforeContent, '""', '白银框有内层炽热线');
      assert.equal(styles.silver.beforeBorder, '1px');
      assert.equal(styles.silver.afterContent, '""', '白银框有银蓝火星层');
      assert.equal(styles.silver.afterAnim, 'nvEmbers', '白银火星上升动画');
      assert.ok(styles.silver.bg.includes('linear-gradient'), '白银框为冷银渐变熔边');
      assert.notEqual(styles.silver.bg, styles.bronze.bg);
      assert.notEqual(styles.silver.bg, styles.gold.bg);
      assert.equal(styles.silver.shimmer, 'nvFlicker', '白银缩略图有冷银熔光');
      assert.equal(styles.silver.hasFrame, true, '白银出现余烬装饰层');
      assert.equal(styles.silver.g1H, '2.5px', '白银底部熔光条介于青铜与黄金之间');
      assert.ok(styles.silver.g1Bg.includes('linear-gradient') && styles.silver.g1Bg !== styles.bronze.g1Bg, '白银底部熔光条为冷银渐变');
      assert.equal(styles.silver.g2W, '12.5px', '白银火焰徽记尺寸居中');
      assert.equal(styles.silver.g2Anim, 'nvFlame', '白银火焰徽记呼吸');
      assert.ok(styles.silver.g2Bg.includes('linear-gradient'));
      assert.ok(styles.silver.badgeBg.includes('linear-gradient'));
      assert.ok(styles.silver.badgeBg !== styles.bronze.badgeBg && styles.silver.badgeBg !== styles.gold.badgeBg, '白银徽章配色独立');
      assert.ok(styles.gold.beforeContent === '""' && styles.gold.beforeBorder === '1px', '黄金框有内层炽热线');
      assert.equal(styles.gold.afterContent, '""');
      assert.equal(styles.gold.afterAnim, 'nvEmbers', '黄金火星层动画');
      assert.ok(styles.gold.bg.includes('linear-gradient'), '黄金框为金橙渐变熔边');
      assert.equal(styles.gold.shimmer, 'nvFlicker', '黄金缩略图有熔光闪烁');
      assert.equal(styles.gold.g1H, '3px', '黄金底部熔光条加粗');
      assert.ok(styles.gold.g1Bg.includes('linear-gradient'));
      assert.equal(styles.gold.g2W, '14px', '黄金火焰徽记更大');
      assert.equal(styles.gold.g2Anim, 'nvFlame');
      assert.ok(styles.gold.badgeBg.includes('linear-gradient'));
      assert.equal(styles.legendary.beforeContent, '""', '非凡框有内层炽热线');
      assert.equal(styles.legendary.beforeBorder, '1px');
      assert.equal(styles.legendary.afterContent, '""');
      assert.equal(styles.legendary.afterAnim, 'nvEmbers', '非凡火星层动画');
      assert.ok(styles.legendary.bg.includes('conic-gradient'), '非凡框为多彩等离子熔边');
      assert.notEqual(styles.legendary.beforeShadow, 'none', '非凡框内层有极光内辉');
      assert.notEqual(styles.legendary.shadow, 'none', '非凡框有多层外发光');
      assert.equal(styles.legendary.anim, 'nvAuraPulse', '非凡框熔光脉冲');
      assert.equal(styles.legendary.shimmer, 'nvFlameHaze', '非凡缩略图火焰热浪');
      assert.equal(styles.legendary.g1H, '3px');
      assert.ok(styles.legendary.g1Bg.includes('linear-gradient') && styles.legendary.g1Bg !== styles.gold.g1Bg, '非凡底部熔光条为多彩渐变');
      assert.equal(styles.legendary.g2W, '17px', '非凡火焰徽记最大');
      assert.ok(styles.legendary.g2Bg.includes('conic-gradient'), '非凡火焰徽记多彩');
      assert.ok(styles.legendary.badgeBg.includes('linear-gradient'));
      const signatures = new Set([styles.none, styles.bronze, styles.silver, styles.gold, styles.legendary].map((s) => `${s.borderWidth}|${s.borderColor}|${s.bg}|${s.shadow}|${s.afterBorder}|${s.afterAnim}|${s.badgeBg}|${s.g1W}|${s.g2W}`));
      assert.equal(signatures.size, 5, '五档方框样式互不相同');
      const badgeColors = [styles.bronze.badgeColor, styles.silver.badgeColor, styles.gold.badgeColor, styles.legendary.badgeColor];
      assert.equal(new Set(badgeColors).size, 4, '青铜 / 白银 / 黄金 / 非凡徽章文字色各不相同');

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
      assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('fl.notesView.v1') || '{}')), { cols: 5, tierMin: 1, tierMax: 2, category: '' });
      await page.reload({ waitUntil: 'networkidle' });
      await waitFn(page, () => window.__frameLingo?.notes?.notes?.length === 10 && window.__frameLingo.notesView, 10000, 'reloaded seeds');
      await enterNotesMode(page);
      await waitFn(page, () => document.querySelectorAll('#nv-grid .nv-card').length === 4, 5000, 'restored filter cards');
      const restored = await page.evaluate(() => ({
        density: document.querySelector('#nv-density').value, min: document.querySelector('#nv-tier-min').value, max: document.querySelector('#nv-tier-max').value,
        cols: getComputedStyle(document.querySelector('#nv-grid')).getPropertyValue('--nv-cols').trim(),
        tiers: Array.from(document.querySelectorAll('#nv-grid .nv-card')).map((c) => c.dataset.tier),
        summary: document.querySelector('#nv-summary').innerText,
      }));
      assert.deepEqual({ density: restored.density, min: restored.min, max: restored.max, cols: restored.cols }, { density: '5', min: '1', max: '2', cols: '5' });
      assert.deepEqual([...new Set(restored.tiers)].sort(), ['bronze', 'silver']);
      assert.equal(restored.tiers.length, 4);
      assert.match(restored.summary, /当前显示 4 篇/);

      // 段位范围联动：扩大 / 收窄 / 上下限互约（普通 0 / 青铜 1 / 白银 2 / 黄金 3 / 非凡 4）
      await page.selectOption('#nv-tier-max', '4');
      await waitFn(page, () => window.__frameLingo.notesView.getSummary().visible === 8, 3000, 'bronze..legendary 8');
      await page.selectOption('#nv-tier-min', '0');
      await page.selectOption('#nv-tier-max', '0');
      await waitFn(page, () => window.__frameLingo.notesView.getSummary().visible === 2 && Array.from(document.querySelectorAll('#nv-grid .nv-card')).every((c) => c.dataset.tier === 'none'), 3000, 'normal only 2');
      await page.selectOption('#nv-tier-min', '4');
      await page.selectOption('#nv-tier-max', '4');
      await waitFn(page, () => window.__frameLingo.notesView.getSummary().visible === 2 && Array.from(document.querySelectorAll('#nv-grid .nv-card')).every((c) => c.dataset.tier === 'legendary'), 3000, 'legendary only 2');
      assert.match(await page.locator('#nv-summary').innerText(), /当前显示 2 篇/);
      // 上限调到低于下限：自动把下限拉到同段位
      await page.selectOption('#nv-tier-max', '1');
      await waitFn(page, () => window.__frameLingo.notesView.getSummary().prefs.tierMin === 1 && window.__frameLingo.notesView.getSummary().prefs.tierMax === 1, 3000, 'range clamp to 1-1');
      assert.equal(await page.locator('#nv-tier-min').inputValue(), '1');
      assert.equal(await page.locator('#nv-grid .nv-card').count(), 2);
      // 下限调到高于上限：自动把上限拉到同段位
      await page.selectOption('#nv-tier-max', '4');
      await page.selectOption('#nv-tier-min', '4');
      await waitFn(page, () => window.__frameLingo.notesView.getSummary().prefs.tierMin === 4 && window.__frameLingo.notesView.getSummary().prefs.tierMax === 4, 3000, 'range clamp to 4-4');
      await page.selectOption('#nv-tier-max', '1');
      await waitFn(page, () => window.__frameLingo.notesView.getSummary().prefs.tierMin === 1 && window.__frameLingo.notesView.getSummary().prefs.tierMax === 1, 3000, 'range clamp max below min');
      assert.equal(await page.locator('#nv-tier-min').inputValue(), '1');
      // 恢复全部范围 + 桌面 4 列（供后续步骤 / 截图）
      await page.selectOption('#nv-tier-min', '0');
      await page.selectOption('#nv-tier-max', '4');
      await page.selectOption('#nv-density', '4');
      await waitFn(page, () => {
        const s = window.__frameLingo.notesView.getSummary();
        return s.prefs.cols === 4 && s.prefs.tierMin === 0 && s.prefs.tierMax === 4 && s.visible === 10;
      }, 3000, 'restored all');
      assert.deepEqual(errors, [], 'N4 无脚本错误');
      currentPage = null;
    });

    // ============================================================
    await step('N5 成就面板：10 篇 6 项 130/735；解锁状态与进度（含白银成就）；返回键 / Esc 关闭；打开 4 次浏览的笔记晋升青铜并解锁「青铜收藏家」', async () => {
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
      assert.equal(modal.total, 20);
      assert.deepEqual(modal.unlocked, ['notes_1', 'notes_5', 'bronze_1', 'silver_1', 'gold_1', 'legendary_1']);
      assert.match(modal.summary, /成就点/);
      assert.match(modal.summary, /140/);
      assert.match(modal.summary, /1735/);
      assert.match(modal.summary, /不设上限/);
      assert.match(modal.summary, /笔记分 10/);
      assert.match(modal.summary, /已解锁 6 \/ 20 项/);
      assert.match(modal.summary, /笔记 10 篇/);
      assert.match(modal.summary, /青铜 2/);
      assert.match(modal.summary, /白银 2/);
      assert.match(modal.summary, /黄金 2/);
      assert.match(modal.summary, /非凡 2/);
      assert.ok(modal.unlockedText.every((t) => t === '已解锁'));
      assert.deepEqual(modal.lockedStatus.find(([id]) => id === 'bronze_3'), ['bronze_3', '2/3']);
      assert.deepEqual(modal.lockedStatus.find(([id]) => id === 'silver_3'), ['silver_3', '2/3']);
      assert.deepEqual(modal.lockedStatus.find(([id]) => id === 'notes_20'), ['notes_20', '10/20']);
      assert.equal(modal.names.find((t) => t.includes('初笔留痕')) !== undefined, true);
      assert.equal(modal.names.find((t) => t.includes('白银启程')) !== undefined, true);
      assert.equal(modal.categories.filter((c) => c === 'silver').length, 3, '白银段位有 3 项成就');
      // 白银成就图标与青铜 / 黄金不同（spark 图标）
      const silverIcon = await page.evaluate(() => {
        const el = document.querySelector('#ach-list .ach-item[data-ach-id="silver_1"]');
        return { color: getComputedStyle(el.querySelector('.ach-ic')).color, html: el.querySelector('.ach-ic').innerHTML.length };
      });
      assert.ok(silverIcon.html > 20 && silverIcon.color !== 'rgb(241, 192, 154)', '白银成就图标独立着色');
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
      assert.equal(after.summary, '共 10 篇 · 普通 1 · 青铜 3 · 白银 2 · 黄金 2 · 非凡 2');
      assert.equal(after.achCount, '7/20');
      assert.equal(after.achScore, '165 分');
      assert.deepEqual(after.unlockedIds, ['notes_1', 'notes_5', 'bronze_1', 'bronze_3', 'silver_1', 'gold_1', 'legendary_1']);
      assert.equal(after.points, 165);
      // 刷新后段位 / 计数 / 成就 / 密度偏好都保留
      await page.reload({ waitUntil: 'networkidle' });
      await waitFn(page, () => window.__frameLingo?.notes?.notes?.length === 10, 10000, 'reloaded after promotion');
      const persisted = await page.evaluate(() => {
        const fl = window.__frameLingo; const n = fl.notes.notes.find((x) => x.id === 'seed_note_1');
        return { viewCount: n.viewCount, tier: fl.achievements.unlocked, points: fl.achievements.points, prefs: fl.notesView.getSummary().prefs };
      });
      assert.deepEqual(persisted, { viewCount: 5, tier: 7, points: 165, prefs: { cols: 4, tierMin: 0, tierMax: 4, category: '' } });
      await enterNotesMode(page);
      await waitFn(page, () => document.querySelectorAll('#nv-grid .nv-card').length === 10, 5000, 'cards after reload');
      assert.equal(await page.locator('#nv-ach-count').innerText(), '7/20');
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
        { id: 'm_note_2', title: '白银听读卡片', views: 15, listens: 4 },
        { id: 'm_note_3', title: '黄金精读卡片', views: 30, listens: 6 },
      ]);
      await page.reload({ waitUntil: 'networkidle' });
      await waitFn(page, () => window.__frameLingo?.notes?.notes?.length === 4 && window.__frameLingo.notesView, 10000, 'mobile notes loaded');
      await enterNotesMode(page);
      await waitFn(page, () => document.querySelectorAll('#nv-grid .nv-card').length === 4, 5000, 'mobile cards');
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
      assert.deepEqual(info.tiers, ['none', 'bronze', 'silver', 'gold']);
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
