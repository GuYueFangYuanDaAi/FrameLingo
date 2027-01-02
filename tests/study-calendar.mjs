// v2.3 学习日历 / 日志测试（纯模块 + 桌面 / 手机端到端）。
// 运行：node tests/study-calendar.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { importPlaywright, findChromium } from '../scripts/browser-env.mjs';
import * as SL from '../public/js/study-log.js';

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

function tsAt(key, hour = 9, minute = 15) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d, hour, minute, 0, 0).getTime();
}

const CANVAS = `
  const c = document.createElement('canvas'); c.width = 160; c.height = 90;
  const x = c.getContext('2d'); x.fillStyle = '#28425a'; x.fillRect(0, 0, 160, 90);
  x.fillStyle = '#f2b36b'; x.beginPath(); x.arc(80, 45, 22, 0, Math.PI * 2); x.fill();
  const img = c.toDataURL('image/jpeg', 0.82);
`;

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
  const newPage = async ({ viewport = { width: 1440, height: 900 }, mobile = false } = {}) => {
    const context = await browser.newContext({ viewport, deviceScaleFactor: mobile ? 2 : 1, isMobile: mobile, hasTouch: mobile, locale: 'zh-CN' });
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
      try { if (currentPage) await currentPage.screenshot({ path: path.join(SHOT_DIR, '_study_calendar_failure.png') }); } catch { /* noop */ }
      throw err;
    }
  };
  const waitFn = (page, fn, timeout = 10000, label = 'state', arg = null) => page.waitForFunction(fn, arg, { timeout }).catch((err) => {
    throw new Error(`等待条件超时（${label}）：${String(err.message).split('\n')[0]}`);
  });

  try {
    // ============================================================
    await step('K1 模块：日期键 / 周月范围 / 月历网格 / 日志记录与补登 / 日周月评价与等级', async () => {
      assert.equal(SL.dateKeyOf(new Date(2026, 11, 27, 10, 30)), '2026-12-27');
      assert.equal(SL.addDays('2026-12-27', -3), '2026-12-24');
      assert.equal(SL.addDays('2026-01-01', -1), '2025-12-31');
      assert.equal(SL.parseDateKey('2026-02-30'), null, '非法日期');
      assert.deepEqual(SL.weekRangeOf('2026-12-27'), { start: '2026-12-21', end: '2026-12-27' }, '周日所在周：周一 → 周日');
      assert.deepEqual(SL.weekRangeOf('2026-12-21'), { start: '2026-12-21', end: '2026-12-27' });
      const mr = SL.monthRangeOf('2026-12-27');
      assert.deepEqual({ start: mr.start, end: mr.end, days: mr.days }, { start: '2026-12-01', end: '2026-12-31', days: 31 });
      assert.equal(SL.monthRangeOf('2024-02-10').days, 29, '闰年 2 月');
      const grid = SL.buildMonthGrid(2026, 11);
      assert.equal(grid.length, 42, '固定 6 行 × 7 列');
      assert.equal(grid[0].key, '2026-11-30');
      assert.equal(grid[0].weekday, 0, '周一起始');
      assert.equal(grid[0].inMonth, false);
      assert.equal(grid[1].key, '2026-12-01');
      assert.equal(grid[1].inMonth, true);
      assert.equal(grid.filter((c) => c.inMonth).length, 31);
      assert.equal(SL.shortRangeLabel({ start: '2026-12-21', end: '2026-12-27' }), '12.21 – 12.27');

      const raw = { days: {
        '2026-12-27': { created: 1, reviewed: 2, listens: 5, reviewedIds: ['n1', 'n1', 'n2'], createdIds: ['n0'] },
        'bad-key': { created: 99 }, '2026-12-26': { created: -2, reviewed: 'x', listens: 3 },
      } };
      const norm = SL.normalizeStudyLog(raw);
      assert.deepEqual(Object.keys(norm.days), ['2026-12-26', '2026-12-27']);
      assert.equal(norm.days['2026-12-27'].created, 1);
      assert.deepEqual(norm.days['2026-12-27'].reviewedIds, ['n1', 'n2']);
      assert.equal(norm.days['2026-12-26'].created, 0);
      assert.equal(norm.days['2026-12-26'].listens, 3);

      let log = SL.normalizeStudyLog(null);
      log = SL.recordStudyEvent(log, '2026-12-27', 'created', { noteId: 'nA' });
      log = SL.recordStudyEvent(log, '2026-12-27', 'reviewed', { noteId: 'nA' });
      log = SL.recordStudyEvent(log, '2026-12-27', 'reviewed', { noteId: 'nA' }); // 同一天再次回看：reviewed 次数 +1，ID 去重
      log = SL.recordStudyEvent(log, '2026-12-27', 'listens', { noteId: 'nA', amount: 3 });
      log = SL.recordStudyEvent(log, '2026-12-27', 'listens', { noteId: 'nA' });
      assert.deepEqual(
        { created: log.days['2026-12-27'].created, reviewed: log.days['2026-12-27'].reviewed, listens: log.days['2026-12-27'].listens },
        { created: 1, reviewed: 2, listens: 4 },
      );
      assert.deepEqual(log.days['2026-12-27'].reviewedIds, ['nA']);
      const unchanged = SL.recordStudyEvent(log, '2026-12-27', 'unknown', {});
      assert.equal(SL.dayScore(SL.dayOf(unchanged, '2026-12-27')), 10 + 6 + 4);

      // 旧笔记按 createdAt 补登到当天新建（保留日志既有 reviewed / listens）
      const seedNotes = [
        { id: 'legacy1', createdAt: tsAt('2026-12-24', 10) }, { id: 'legacy2', createdAt: tsAt('2026-12-24', 20) },
        { id: 'legacy3', createdAt: tsAt('2026-12-27', 8) },
      ];
      const seeded = SL.seedStudyLogFromNotes(raw, seedNotes);
      assert.equal(seeded.days['2026-12-24'].created, 2);
      assert.deepEqual(seeded.days['2026-12-24'].createdIds, ['legacy1', 'legacy2']);
      assert.equal(seeded.days['2026-12-27'].created, 2, '补登不覆盖已计数：取 max(created, createdIds.length)');
      assert.equal(seeded.days['2026-12-27'].reviewed, 2, '日志原有回看保留');
      assert.equal(seeded.days['2026-12-27'].listens, 5);

      // 评价等级：none / light / steady / high / immersive
      const empty = SL.buildActivity(SL.normalizeStudyLog(null), []);
      assert.equal(SL.evaluateDay(empty, '2026-12-27').label, '未开始');
      const act = SL.buildActivity({
        version: 1, days: {
          '2026-12-21': { created: 1 },
          '2026-12-22': { reviewed: 1, listens: 2 }, // 5 分 → 轻量
          '2026-12-23': { created: 1 }, // 10 分 → 稳定
          '2026-12-24': { created: 3 }, // 30 分 → 高效
          '2026-12-25': { created: 5, reviewed: 2, listens: 4 }, // 60 分 → 沉浸
        },
      }, []);
      const d22 = SL.evaluateDay(act, '2026-12-22');
      assert.equal(d22.grade, 'light'); assert.equal(d22.label, '轻量'); assert.equal(d22.score, 5);
      assert.equal(SL.evaluateDay(act, '2026-12-23').grade, 'steady');
      assert.equal(SL.evaluateDay(act, '2026-12-24').grade, 'high');
      const d25 = SL.evaluateDay(act, '2026-12-25');
      assert.equal(d25.grade, 'immersive'); assert.equal(d25.score, 60);
      assert.equal(SL.evaluateWeek(act, '2026-12-24').metrics.activeDays, 5);
      const wk = SL.evaluateWeek(act, '2026-12-24');
      assert.equal(wk.score, 10 + 5 + 10 + 30 + 60);
      assert.equal(wk.grade, 'high', '一周 115 分 → 高效');
      const mo = SL.evaluateMonth(act, '2026-12-24');
      assert.equal(mo.score, 115);
      assert.equal(mo.grade, 'light', '月 120 以下 → 轻量');
      // 高活跃月：20 天各 1 篇 → 200 分 → 稳定；40 篇左右 → 高效 / 沉浸
      const heavy = SL.buildActivity({ version: 1, days: Object.fromEntries(Array.from({ length: 20 }, (_, i) => [SL.addDays('2026-12-01', i), { created: 1 }])) }, []);
      assert.equal(SL.evaluateMonth(heavy, '2026-12-15').grade, 'steady');
      assert.equal(SL.evaluateMonth(heavy, '2026-12-15').metrics.activeDays, 20);
      const huge = SL.buildActivity({ version: 1, days: { '2026-12-05': { created: 101 } } }, []);
      assert.equal(SL.evaluateMonth(huge, '2026-12-05').grade, 'immersive');

      const notes = [
        { id: 'a', title: 'A', createdAt: tsAt('2026-12-27', 9), category: '老友记' },
        { id: 'b', title: 'B', createdAt: tsAt('2026-12-27', 21) },
        { id: 'c', title: 'C', createdAt: tsAt('2026-12-26', 10) },
      ];
      assert.deepEqual(SL.notesRecordedOnDay(notes, seeded, '2026-12-27').map((n) => n.title), ['A', 'B']);
      const reviewNotes = [{ id: 'n1', title: 'N1' }, { id: 'n2', title: 'N2' }];
      assert.deepEqual(SL.notesReviewedOnDay(reviewNotes, seeded, '2026-12-27').map((n) => n.id), ['n2', 'n1'], '回看列表按最近回看在前去重');
    });

    // ============================================================
    await step('K2 桌面入口与空日历：笔记栏右上角按钮、42 格月历、上/下月与今天、三张评价卡（未开始）、空状态、Esc / 返回键 / 关闭按钮', async () => {
      const { context, page, errors } = await newPage();
      currentPage = page;
      await page.goto(app.baseURL + '/', { waitUntil: 'networkidle' });
      await waitFn(page, () => window.__frameLingo?.state?.view === 'landing', 10000, 'landing');
      await page.click('#btn-demo');
      await waitFn(page, () => window.__frameLingo.state.view === 'workspace', 10000, 'workspace');
      await page.click('#tab-btn-notes');
      await waitFn(page, () => !document.querySelector('#tab-notes').classList.contains('hidden') && Boolean(document.querySelector('#btn-notes-calendar')), 3000, 'notes tab');
      const btn = page.locator('#btn-notes-calendar');
      assert.equal(await btn.isVisible(), true, '笔记栏右上角有学习日历按钮');
      assert.equal(await btn.getAttribute('aria-label'), '打开学习日历');
      await btn.click();
      await page.locator('#modal-calendar:not(.hidden)').waitFor({ state: 'visible' });
      const now = await page.evaluate(() => { const d = new Date(); return { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate() }; });
      const todayKey = SL.todayKey();
      const info = await page.evaluate(() => {
        const sel = document.querySelector('#cal-grid .cal-cell.is-selected');
        return {
          title: document.querySelector('#cal-title')?.textContent,
          month: document.querySelector('#cal-month')?.textContent,
          cells: document.querySelectorAll('#cal-grid .cal-cell').length,
          todaySelected: Boolean(document.querySelector('#cal-grid .cal-cell.is-today.is-selected')),
          selectedDate: sel?.dataset.date || '',
          evals: Array.from(document.querySelectorAll('.cal-eval')).map((e) => ({ id: e.id, level: e.dataset.level, grade: e.dataset.grade, label: e.querySelector('header b')?.textContent, text: e.querySelector('p')?.textContent, metrics: e.querySelector('.cal-metrics')?.textContent.replace(/\s+/g, ' ').trim() })),
          notesCount: document.querySelector('#cal-notes-count')?.textContent,
          empty: document.querySelector('#cal-notes-list .cal-empty')?.innerText || '',
          reviewedHidden: document.querySelector('#cal-reviewed-wrap')?.hidden,
        };
      });
      assert.equal(info.title, '学习日历');
      assert.match(info.month, new RegExp(`^${now.y}年${now.m}月$`));
      assert.equal(info.cells, 42);
      assert.equal(info.todaySelected, true);
      assert.equal(info.selectedDate, todayKey);
      assert.equal(info.evals.length, 3);
      assert.deepEqual(info.evals.map((e) => e.id), ['cal-eval-day', 'cal-eval-week', 'cal-eval-month']);
      assert.ok(info.evals.every((e) => e.grade === 'none' && e.level === '0' && e.label === '未开始'));
      assert.match(info.evals[0].text, /这一天没有学习记录/);
      assert.match(info.evals[1].text, /本周还没有学习记录/);
      assert.match(info.evals[2].text, /本月还没有学习记录/);
      assert.equal(info.notesCount, '0 篇');
      assert.match(info.empty, /这一天没有新建笔记/);
      assert.equal(info.reviewedHidden, true);
      await page.screenshot({ path: path.join(SHOT_DIR, 'v23-calendar-empty.png'), animations: 'disabled' });

      // 上个月 / 下个月 / 今天
      const prevExpected = await page.evaluate(() => { const d = new Date(); const p = new Date(d.getFullYear(), d.getMonth() - 1, 1); return `${p.getFullYear()}年${p.getMonth() + 1}月`; });
      await page.click('#cal-prev');
      await waitFn(page, (m) => document.querySelector('#cal-month')?.textContent === m, 3000, 'prev month', prevExpected);
      const prevSel = await page.evaluate(() => document.querySelector('#cal-grid .cal-cell.is-selected')?.dataset.date || '');
      assert.match(prevSel, /-01$/, '切换月份自动选中该月 1 日');
      await page.click('#cal-today');
      await waitFn(page, (k) => document.querySelector('#cal-grid .cal-cell.is-selected')?.dataset.date === k, 3000, 'today', todayKey);
      assert.match(await page.locator('#cal-month').innerText(), new RegExp(`^${now.y}年${now.m}月$`));

      // Esc 关闭
      await page.keyboard.press('Escape');
      await page.locator('#modal-calendar').waitFor({ state: 'hidden' });
      assert.equal(await page.evaluate(() => window.__frameLingo.state.view), 'workspace');
      // 返回键关闭但不离开工作区
      await btn.click();
      await page.locator('#modal-calendar:not(.hidden)').waitFor({ state: 'visible' });
      const back = await page.evaluate(() => window.__frameLingo.handleBack());
      assert.equal(back, true);
      await page.locator('#modal-calendar').waitFor({ state: 'hidden' });
      assert.equal(await page.evaluate(() => window.__frameLingo.state.view), 'workspace');
      // 关闭按钮
      await btn.click();
      await page.locator('#modal-calendar:not(.hidden)').waitFor({ state: 'visible' });
      await page.click('#modal-calendar [data-close="calendar"]');
      await page.locator('#modal-calendar').waitFor({ state: 'hidden' });
      assert.deepEqual(errors, [], 'K2 无脚本错误');
      await context.close();
      currentPage = null;
    });

    // ============================================================
    await step('K3 学习记录与评价：补登旧笔记、按天查看当天记录 / 回看笔记、点击笔记打开、真实行为记录（新建 / 回看 / 读音）、刷新持久化', async () => {
      const { context, page, errors } = await newPage();
      currentPage = page;
      const today = SL.todayKey();
      // 选择一个一定在当前月历 42 格内的较早日期：月初时「-8 天」可能落到上月补格之外（测试曾因此随日期偶发失败）
      const todayMonth = SL.buildMonthGrid(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1);
      const gridKeys = new Set(todayMonth.map((c) => c.key));
      const usedKeys = new Set([today]);
      const pickEarlier = (preferred) => {
        const candidates = [];
        for (let d = preferred; d >= 1; d -= 1) candidates.push(-d);
        for (let d = preferred + 1; d <= 40; d += 1) candidates.push(-d);
        for (const off of candidates) {
          const k = SL.addDays(today, off);
          if (gridKeys.has(k) && !usedKeys.has(k)) { usedKeys.add(k); return k; }
        }
        const k = SL.addDays(today, -preferred);
        usedKeys.add(k);
        return k;
      };
      const day2 = pickEarlier(2);
      const day3 = pickEarlier(3);
      const day8 = pickEarlier(8);
      const specs = [
        { id: 'cal_note_today', title: '今天记录的笔记', key: today, hour: 9, cat: '老友记' },
        { id: 'cal_note_recent', title: '两天前的笔记', key: day2, hour: 11, cat: '老友记' },
        { id: 'cal_note_week', title: '本周早先的笔记', key: day3, hour: 10, cat: '另一部剧' },
        { id: 'cal_note_old', title: '更早的笔记', key: day8, hour: 8, cat: '' },
      ];
      const seedLog = { version: 1, days: { [today]: { created: 0, reviewed: 2, listens: 5, reviewedIds: ['cal_note_recent'], createdIds: [] } } };

      await page.goto(app.baseURL + '/', { waitUntil: 'networkidle' });
      await waitFn(page, () => window.__frameLingo?.state?.view === 'landing', 10000, 'landing');
      await page.evaluate(async ({ specs, seedLog, canvasCode }) => {
        const db = await import('/js/db.js');
        const c = document.createElement('canvas'); c.width = 160; c.height = 90;
        const x = c.getContext('2d'); x.fillStyle = '#28425a'; x.fillRect(0, 0, 160, 90);
        x.fillStyle = '#f2b36b'; x.beginPath(); x.arc(80, 45, 22, 0, Math.PI * 2); x.fill();
        const img = c.toDataURL('image/jpeg', 0.82);
        for (const s of specs) {
          const [y, m, d] = s.key.split('-').map(Number);
          const ts = new Date(y, m - 1, d, s.hour, 15, 0).getTime();
          await db.dbPutNote({
            id: s.id, title: s.title, content: `## ${s.title}\n\n用于学习日历测试的笔记。`, tags: ['日历'], category: s.cat,
            baseImage: img, annotatedImage: img, strokes: [], comments: [], time: 1.2, videoKey: 'file:cal.mp4:1:1', videoName: '日历测试视频',
            analysis: null, audioClips: [], viewCount: 0, listenCount: 0, createdAt: ts, updatedAt: ts,
          });
        }
        localStorage.setItem('fl.studyLog.v1', JSON.stringify(seedLog));
      }, { specs, seedLog, canvasCode: CANVAS });

      await page.reload({ waitUntil: 'networkidle' });
      await waitFn(page, () => window.__frameLingo?.notes?.notes?.length === 4, 10000, 'seeded notes');
      const seededLog = await page.evaluate(() => window.__frameLingo.studyLog);
      assert.equal(seededLog.days[today].created, 1, '今天新建 1 篇');
      assert.equal(seededLog.days[today].reviewed, 2, '既有回看保留');
      assert.equal(seededLog.days[today].listens, 5, '既有读音保留');
      assert.ok(seededLog.days[today].createdIds.includes('cal_note_today'));
      assert.equal(seededLog.days[day2].created, 1);
      assert.equal(seededLog.days[day3].created, 1);
      assert.equal(seededLog.days[day8].created, 1);

      // 用与页面相同的纯逻辑计算期望评价
      const expectedActivity = SL.buildActivity(seedLog, specs.map((s) => ({ id: s.id, createdAt: tsAt(s.key, s.hour, 15) })));
      const expDay = SL.evaluateDay(expectedActivity, today);
      const expWeek = SL.evaluateWeek(expectedActivity, today);
      const expMonth = SL.evaluateMonth(expectedActivity, today);

      await page.click('#btn-demo');
      await waitFn(page, () => window.__frameLingo.state.view === 'workspace', 10000, 'workspace');
      await page.click('#tab-btn-notes');
      await waitFn(page, () => document.querySelectorAll('#notes-list .note-card').length === 4, 5000, '4 notes in list');
      await page.click('#btn-notes-calendar');
      await page.locator('#modal-calendar:not(.hidden)').waitFor({ state: 'visible' });
      await waitFn(page, () => document.querySelectorAll('#cal-grid .cal-cell').length === 42, 3000, 'calendar grid');

      const gridInfo = await page.evaluate(({ today, day2, day3, day8 }) => {
        const pick = (k) => { const el = document.querySelector(`#cal-grid .cal-cell[data-date="${k}"]`); return el ? { level: el.dataset.level, created: el.dataset.created, reviewed: el.dataset.reviewed, listens: el.dataset.listens, n: el.querySelector('.cal-n')?.textContent || '', cls: el.className } : null; };
        return {
          today: pick(today), day2: pick(day2), day3: pick(day3), day8: pick(day8),
          evalDay: { level: document.querySelector('#cal-eval-day').dataset.level, grade: document.querySelector('#cal-eval-day').dataset.grade, score: document.querySelector('#cal-eval-day').dataset.score, metric: document.querySelector('#cal-day-metrics').textContent.replace(/\s+/g, ' ').trim(), text: document.querySelector('#cal-day-text').textContent },
          evalWeek: { level: document.querySelector('#cal-eval-week').dataset.level, grade: document.querySelector('#cal-eval-week').dataset.grade, score: document.querySelector('#cal-eval-week').dataset.score, metric: document.querySelector('#cal-week-metrics').textContent.replace(/\s+/g, ' ').trim(), range: document.querySelector('#cal-week-range').textContent, text: document.querySelector('#cal-week-text').textContent },
          evalMonth: { level: document.querySelector('#cal-eval-month').dataset.level, grade: document.querySelector('#cal-eval-month').dataset.grade, score: document.querySelector('#cal-eval-month').dataset.score, metric: document.querySelector('#cal-month-metrics').textContent.replace(/\s+/g, ' ').trim(), text: document.querySelector('#cal-month-text').textContent },
          createdTitles: Array.from(document.querySelectorAll('#cal-notes-list .cal-created-item b')).map((b) => b.textContent),
          reviewedTitles: document.querySelectorAll('#cal-reviewed-wrap:not([hidden])') .length ? Array.from(document.querySelectorAll('#cal-reviewed-list .cal-reviewed-item b')).map((b) => b.textContent) : [],
        };
      }, { today, day2, day3, day8 });
      assert.equal(gridInfo.today.created, '1');
      assert.equal(gridInfo.today.reviewed, '2');
      assert.equal(gridInfo.today.listens, '5');
      assert.equal(gridInfo.today.level, String(expDay.level));
      assert.equal(gridInfo.today.n, '1');
      assert.equal(gridInfo.day2.created, '1');
      assert.equal(gridInfo.day3.created, '1');
      assert.equal(gridInfo.day8.created, '1');
      assert.equal(gridInfo.evalDay.level, String(expDay.level));
      assert.equal(gridInfo.evalDay.grade, expDay.grade);
      assert.equal(gridInfo.evalDay.score, String(expDay.score));
      assert.equal(gridInfo.evalDay.text, expDay.text);
      assert.match(gridInfo.evalDay.metric, /1 新建/);
      assert.match(gridInfo.evalDay.metric, /2 回看/);
      assert.match(gridInfo.evalDay.metric, /5 读音/);
      assert.equal(gridInfo.evalWeek.level, String(expWeek.level));
      assert.equal(gridInfo.evalWeek.score, String(expWeek.score));
      assert.equal(gridInfo.evalWeek.text, expWeek.text);
      assert.match(gridInfo.evalWeek.metric, new RegExp(`活跃 ${expWeek.metrics.activeDays}/7 天`));
      assert.equal(gridInfo.evalMonth.level, String(expMonth.level));
      assert.equal(gridInfo.evalMonth.score, String(expMonth.score));
      assert.equal(gridInfo.evalMonth.text, expMonth.text);
      assert.match(gridInfo.evalMonth.metric, new RegExp(`活跃 ${expMonth.metrics.activeDays}/${expMonth.metrics.days} 天`));
      assert.deepEqual(gridInfo.createdTitles, ['今天记录的笔记']);
      assert.deepEqual(gridInfo.reviewedTitles, ['两天前的笔记']);

      // 点击两天前：显示当天记录的笔记、没有回看列表
      await page.click(`#cal-grid .cal-cell[data-date="${day2}"]`);
      await waitFn(page, (k) => document.querySelector('#cal-grid .cal-cell.is-selected')?.dataset.date === k && document.querySelector('#cal-notes-list .cal-created-item b')?.textContent === '两天前的笔记', 3000, 'select day2', day2);
      assert.equal(await page.evaluate(() => document.querySelector('#cal-reviewed-wrap').hidden), true);
      // 点击今天
      await page.click(`#cal-grid .cal-cell[data-date="${today}"]`);
      await waitFn(page, (k) => document.querySelector('#cal-grid .cal-cell.is-selected')?.dataset.date === k, 3000, 'select today', today);
      assert.equal(await page.evaluate(() => document.querySelector('#cal-reviewed-wrap').hidden), false);
      await page.screenshot({ path: path.join(SHOT_DIR, 'v23-calendar-activity.png'), animations: 'disabled' });

      // 点击当天记录中的笔记：日历关闭并打开编辑器，回看 +1 → 日志 reviewed 2 → 3
      await page.click('#cal-notes-list .cal-created-item');
      await waitFn(page, () => window.__frameLingo.notes.isEditorOpen(), 5000, 'editor opened from calendar');
      assert.equal(await page.locator('#modal-calendar').evaluate((el) => el.classList.contains('hidden')), true);
      assert.equal(await page.locator('#ne-title').inputValue(), '今天记录的笔记');
      assert.equal(await page.locator('#ne-content-mode button[data-mode="preview"]').evaluate((el) => el.classList.contains('active')), true, '打开笔记默认预览模式');
      await page.locator('#ne-content-preview').waitFor({ state: 'visible' });
      assert.equal(await page.locator('#ne-content').isVisible(), false, '默认预览时正文编辑框隐藏');
      await waitFn(page, (k) => window.__frameLingo.studyLog.days[k]?.reviewed === 3, 3000, 'reviewed 3', today);
      assert.equal(await page.evaluate((k) => window.__frameLingo.notes.notes.find((n) => n.id === 'cal_note_today').viewCount, today), 1);
      await page.click('#ne-close');
      await waitFn(page, () => !window.__frameLingo.notes.isEditorOpen(), 5000, 'editor closed');

      // 直接调用真实控制器方法：读音 +2 → 日志 listens 7
      await page.evaluate(() => window.__frameLingo.notes.countListen('cal_note_today', 2));
      await waitFn(page, (k) => window.__frameLingo.studyLog.days[k]?.listens === 7, 3000, 'listens 7', today);
      // 新建笔记：created +1，编辑器首次会话（fresh）内 countListen 不记入日志
      const created = await page.evaluate(async () => {
        const fl = window.__frameLingo;
        const c = document.createElement('canvas'); c.width = 160; c.height = 90;
        const x = c.getContext('2d'); x.fillStyle = '#4a335a'; x.fillRect(0, 0, 160, 90);
        const n = await fl.notes.createFromAnalysis({ title: '日历里新生成', content: '新笔记', tags: ['日历'], baseImage: c.toDataURL('image/jpeg', 0.82), time: 1, videoKey: 'file:cal.mp4:1:1', videoName: '日历测试视频', category: '老友记' });
        return { id: n.id, created: fl.studyLog.days[Object.keys(fl.studyLog.days).sort().slice(-1)[0]].created };
      });
      await waitFn(page, () => window.__frameLingo.notes.isEditorOpen(), 5000, 'fresh editor');
      await page.evaluate((id) => window.__frameLingo.notes.countListen(id, 1), created.id);
      // fresh 会话内：读音次数 / 日志均不变
      assert.equal(await page.evaluate(() => window.__frameLingo.notes.notes.find((n) => n.title === '日历里新生成').listenCount), 0, 'fresh 不增加读音次数');
      const beforeCloseListens = await page.evaluate((k) => window.__frameLingo.studyLog.days[k]?.listens, today);
      assert.equal(beforeCloseListens, 7, 'fresh 内 countListen 不写入日志');
      await page.click('#ne-close');
      await waitFn(page, () => !window.__frameLingo.notes.isEditorOpen(), 5000, 'fresh editor closed');
      // 再回看新笔记：reviewed +1；非 fresh 会话内读音 +1 → listens 8
      await page.evaluate((id) => window.__frameLingo.notes.openEditor(id), created.id);
      await waitFn(page, () => window.__frameLingo.notes.isEditorOpen(), 5000, 'reopen');
      await page.evaluate((id) => window.__frameLingo.notes.countListen(id, 1), created.id);
      await page.click('#ne-close');
      await waitFn(page, () => !window.__frameLingo.notes.isEditorOpen(), 5000, 'reopen closed');
      const todayLog = await page.evaluate((k) => window.__frameLingo.studyLog.days[k], today);
      assert.equal(todayLog.created, 2, '新建第二篇：created=2');
      assert.equal(todayLog.reviewed, 4, '两次手动回看 + 首次点击笔记 = 2+3');
      assert.equal(todayLog.listens, 8, '读音 5 + 2 + 1 = 8');
      assert.ok(todayLog.createdIds.includes(created.id));

      // 重新打开日历：当天数字实时更新，评价升级（score = 20 + 12 + 8 = 40 → 高效）
      await page.click('#btn-notes-calendar');
      await page.locator('#modal-calendar:not(.hidden)').waitFor({ state: 'visible' });
      const updated = await page.evaluate((k) => {
        const el = document.querySelector(`#cal-grid .cal-cell[data-date="${k}"]`);
        return {
          created: el.dataset.created, reviewed: el.dataset.reviewed, listens: el.dataset.listens, level: el.dataset.level,
          dayScore: document.querySelector('#cal-eval-day').dataset.score, dayGrade: document.querySelector('#cal-eval-day').dataset.grade,
          dayLabel: document.querySelector('#cal-day-grade').textContent,
          titles: Array.from(document.querySelectorAll('#cal-notes-list .cal-created-item b')).map((b) => b.textContent),
          stored: JSON.parse(localStorage.getItem('fl.studyLog.v1') || '{}').days?.[k] || null,
        };
      }, today);
      assert.deepEqual({ created: updated.created, reviewed: updated.reviewed, listens: updated.listens }, { created: '2', reviewed: '4', listens: '8' });
      assert.equal(updated.dayScore, '40');
      assert.equal(updated.dayGrade, 'high');
      assert.equal(updated.dayLabel, '高效');
      assert.deepEqual(updated.titles.sort(), ['今天记录的笔记', '日历里新生成'].sort());
      assert.equal(updated.stored.created, 2);
      assert.equal(updated.stored.listens, 8);
      // 返回键关闭日历（仍在工作区）
      const back = await page.evaluate(() => window.__frameLingo.handleBack());
      assert.equal(back, true);
      await page.locator('#modal-calendar').waitFor({ state: 'hidden' });

      // 刷新后日志与日历保留
      await page.reload({ waitUntil: 'networkidle' });
      await waitFn(page, () => window.__frameLingo?.notes?.notes?.length === 5 && window.__frameLingo.studyLog, 10000, 'reloaded');
      const persisted = await page.evaluate((k) => ({ day: window.__frameLingo.studyLog.days[k], stored: JSON.parse(localStorage.getItem('fl.studyLog.v1') || '{}').days?.[k] }), today);
      assert.equal(persisted.day.created, 2);
      assert.equal(persisted.day.reviewed, 4);
      assert.equal(persisted.day.listens, 8);
      assert.equal(persisted.stored.listens, 8);
      await page.evaluate(() => window.__frameLingo.openCalendar());
      await page.locator('#modal-calendar:not(.hidden)').waitFor({ state: 'visible' });
      assert.equal(await page.evaluate((k) => document.querySelector(`#cal-grid .cal-cell[data-date="${k}"]`)?.dataset.created, today), '2');
      assert.equal(await page.evaluate((k) => document.querySelector(`#cal-grid .cal-cell[data-date="${k}"]`)?.dataset.listens, today), '8');
      await page.evaluate(() => window.__frameLingo.closeCalendar());
      await page.locator('#modal-calendar').waitFor({ state: 'hidden' });
      assert.deepEqual(errors, [], 'K3 无脚本错误');
      await context.close();
      currentPage = null;
    });

    // ============================================================
    await step('K4 手机竖屏（390×844）：笔记栏日历按钮在屏内；日历上下布局、不横向溢出、点击日期与返回键关闭', async () => {
      const { context, page, errors } = await newPage({ viewport: { width: 390, height: 844 }, mobile: true });
      currentPage = page;
      await page.goto(app.baseURL + '/', { waitUntil: 'networkidle' });
      await waitFn(page, () => window.__frameLingo?.state?.view === 'landing', 10000, 'landing');
      await page.click('#btn-demo');
      await waitFn(page, () => window.__frameLingo.state.view === 'workspace', 10000, 'workspace');
      await page.click('#dock-notes');
      await waitFn(page, () => !document.querySelector('#tab-notes').classList.contains('hidden'), 4000, 'mobile notes tab');
      const btnBox = await page.locator('#btn-notes-calendar').boundingBox();
      assert.ok(btnBox && btnBox.x >= 0 && btnBox.x + btnBox.width <= 391, `日历按钮应在 390px 屏内：${JSON.stringify(btnBox)}`);
      await page.click('#btn-notes-calendar');
      await page.locator('#modal-calendar:not(.hidden)').waitFor({ state: 'visible' });
      await page.waitForTimeout(150);
      const info = await page.evaluate(() => {
        const sheet = document.querySelector('#modal-calendar .cal-sheet').getBoundingClientRect();
        const left = document.querySelector('.cal-left').getBoundingClientRect();
        const right = document.querySelector('.cal-right').getBoundingClientRect();
        const cells = Array.from(document.querySelectorAll('#cal-grid .cal-cell')).map((c) => c.getBoundingClientRect());
        return {
          sheet: { left: sheet.left, right: sheet.right, top: sheet.top, bottom: sheet.bottom, width: sheet.width },
          stacked: right.top >= left.bottom - 1,
          cellMinW: Math.min(...cells.map((c) => c.width)), cellMinH: Math.min(...cells.map((c) => c.height)),
          overflow: document.documentElement.scrollWidth - window.innerWidth,
          vh: window.innerHeight, cells: cells.length,
          evals: Array.from(document.querySelectorAll('.cal-eval')).map((e) => { const r = e.getBoundingClientRect(); return { left: r.left, right: r.right }; }),
        };
      });
      assert.equal(info.cells, 42);
      assert.ok(info.sheet.left >= -1 && info.sheet.right <= 391, '日历弹层在 390px 屏内');
      assert.ok(info.sheet.bottom <= info.vh + 1 && info.sheet.top >= -1, '日历弹层在视口内');
      assert.equal(info.stacked, true, '手机端月历在上、评价与笔记在下');
      assert.ok(info.cellMinW > 32 && info.cellMinH >= 36, `日期格可点击（${info.cellMinW}x${info.cellMinH}）`);
      assert.ok(info.overflow <= 1, `手机日历不横向溢出（${info.overflow}）`);
      assert.ok(info.evals.every((e) => e.left >= -1 && e.right <= 391));
      await page.screenshot({ path: path.join(SHOT_DIR, 'v23-calendar-mobile.png'), animations: 'disabled' });
      // 点击两天前
      const day2 = SL.addDays(SL.todayKey(), -2);
      await page.click(`#cal-grid .cal-cell[data-date="${day2}"]`);
      await waitFn(page, (k) => document.querySelector('#cal-grid .cal-cell.is-selected')?.dataset.date === k, 3000, 'mobile select day', day2);
      const back = await page.evaluate(() => window.__frameLingo.handleBack());
      assert.equal(back, true);
      await page.locator('#modal-calendar').waitFor({ state: 'hidden' });
      assert.equal(await page.evaluate(() => window.__frameLingo.state.view), 'workspace');
      assert.deepEqual(errors, [], 'K4 无脚本错误');
      await context.close();
      currentPage = null;
    });

    // ============================================================
    await step('K5 笔记模式顶部日历入口：右上控制条左侧的「学习日历」按钮打开日历；Esc / 返回键关闭仍留在笔记模式；点当天笔记进编辑器；手机端图标按钮在屏内', async () => {
      const { context, page, errors } = await newPage({ viewport: { width: 1440, height: 900 } });
      currentPage = page;
      const today = SL.todayKey();
      await page.goto(app.baseURL + '/', { waitUntil: 'networkidle' });
      await waitFn(page, () => window.__frameLingo?.state?.view === 'landing', 10000, 'landing');
      await page.click('#btn-demo');
      await waitFn(page, () => window.__frameLingo.state.view === 'workspace', 10000, 'workspace');
      // 生成一篇今天的笔记，随后切到笔记模式（日历里能看到当天记录）
      await page.evaluate(async () => {
        const c = document.createElement('canvas'); c.width = 160; c.height = 90;
        const x = c.getContext('2d'); x.fillStyle = '#2e4a5a'; x.fillRect(0, 0, 160, 90);
        x.fillStyle = '#f2b36b'; x.beginPath(); x.arc(80, 45, 20, 0, Math.PI * 2); x.fill();
        await window.__frameLingo.notes.createFromAnalysis({
          title: '笔记模式日历测试', content: '## 台词原文\n\n- **要点**：在笔记模式里也能打开学习日历。', tags: ['日历'], baseImage: c.toDataURL('image/jpeg', 0.82),
          time: 1.2, videoKey: 'file:demo.webm:1:1', videoName: '示例片段 · 放学后的天台', category: '',
        });
      });
      await waitFn(page, () => window.__frameLingo.notes.isEditorOpen(), 5000, 'generated note editor open');
      await page.click('#ne-close');
      await waitFn(page, () => !window.__frameLingo.notes.isEditorOpen(), 5000, 'generated note editor closed');
      await page.click('#task-bar [data-app-mode="notes"]');
      await waitFn(page, () => window.__frameLingo.state.appMode === 'notes' && !document.querySelector('#notes-screen').hidden, 5000, 'notes mode');
      await waitFn(page, () => document.querySelectorAll('#nv-grid .nv-card').length === 1, 5000, 'notes card');
      const layout = await page.evaluate(() => {
        const box = (sel) => { const el = document.querySelector(sel); if (!el) return null; const b = el.getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height }; };
        const btn = document.querySelector('#nv-calendar-btn');
        return {
          visible: Boolean(btn && btn.getClientRects().length && getComputedStyle(btn).display !== 'none'),
          text: btn?.innerText.trim() || '', label: btn?.getAttribute('aria-label') || '', title: btn?.getAttribute('title') || '', icons: btn?.querySelectorAll('svg').length || 0,
          btn: box('#nv-calendar-btn'), titleBox: box('.nv-title'), controls: box('.nv-controls'), head: box('.nv-head'),
          viewport: { w: window.innerWidth, h: window.innerHeight }, overflow: document.documentElement.scrollWidth - window.innerWidth,
          sameAsToolbarEntry: btn === document.querySelector('#btn-notes-calendar'),
        };
      });
      assert.equal(layout.visible, true, '笔记模式顶部应显示日历入口');
      assert.match(layout.text, /学习日历/);
      assert.equal(layout.label, '打开学习日历');
      assert.equal(layout.title, '学习日历');
      assert.ok(layout.icons >= 1, '日历按钮应含日历图标');
      assert.equal(layout.sameAsToolbarEntry, false, '笔记模式入口与笔记栏工具条入口是两个独立按钮');
      assert.ok(layout.btn.left >= layout.titleBox.right - 1, `日历按钮不应压到左侧标题区：${JSON.stringify({ btn: layout.btn, title: layout.titleBox })}`);
      assert.ok(layout.btn.right <= layout.controls.left - 1, `日历按钮不应压到右侧控制条：${JSON.stringify({ btn: layout.btn, controls: layout.controls })}`);
      assert.ok(layout.btn.left >= 0 && layout.btn.right <= layout.viewport.w && layout.btn.top >= 0 && layout.btn.bottom <= layout.head.bottom, '日历按钮应在视口与头部内');
      const center = (layout.btn.left + layout.btn.right) / 2;
      assert.ok(Math.abs(center - layout.viewport.w / 2) <= 60, `日历按钮应在顶部中央附近（中心 ${center.toFixed(1)} / 视口 ${layout.viewport.w}）`);
      assert.ok(Math.abs((layout.btn.top + layout.btn.bottom) / 2 - (layout.controls.top + layout.controls.bottom) / 2) <= 3, '日历按钮应与右侧控制条同排垂直居中');
      assert.ok(layout.overflow <= 1, `笔记模式头部不应横向溢出：${layout.overflow}`);
      await page.screenshot({ path: path.join(SHOT_DIR, 'v232-notes-mode-calendar-entry.png'), animations: 'disabled' });

      // 顶部按钮打开日历：仍在笔记模式，今天有 1 篇笔记记录
      await page.click('#nv-calendar-btn');
      await page.locator('#modal-calendar:not(.hidden)').waitFor({ state: 'visible' });
      const inNotes = await page.evaluate((k) => {
        const cell = document.querySelector(`#cal-grid .cal-cell[data-date="${k}"]`);
        return {
          appMode: window.__frameLingo.state.appMode, notesVisible: !document.querySelector('#notes-screen').hidden,
          selected: document.querySelector('#cal-grid .cal-cell.is-selected')?.dataset.date || '',
          created: cell?.dataset.created || '', titles: Array.from(document.querySelectorAll('#cal-notes-list .cal-created-item b')).map((b) => b.textContent),
          dayGrade: document.querySelector('#cal-day-grade')?.textContent || '',
        };
      }, today);
      assert.equal(inNotes.appMode, 'notes');
      assert.equal(inNotes.notesVisible, true, '日历打开时笔记模式仍在底层');
      assert.equal(inNotes.selected, today, '默认选中今天');
      assert.equal(inNotes.created, '1', '今天应记录 1 篇新建笔记');
      assert.deepEqual(inNotes.titles, ['笔记模式日历测试']);
      assert.equal(inNotes.dayGrade, '稳定');
      await page.screenshot({ path: path.join(SHOT_DIR, 'v232-notes-mode-calendar-open.png'), animations: 'disabled' });

      // Esc 只关日历，仍在笔记模式
      await page.keyboard.press('Escape');
      await page.locator('#modal-calendar').waitFor({ state: 'hidden' });
      const afterEsc = await page.evaluate(() => ({ appMode: window.__frameLingo.state.appMode, notesVisible: !document.querySelector('#notes-screen').hidden }));
      assert.equal(afterEsc.appMode, 'notes', 'Esc 关闭日历后应留在笔记模式');
      assert.equal(afterEsc.notesVisible, true);

      // 返回键只关日历，仍在笔记模式
      await page.click('#nv-calendar-btn');
      await page.locator('#modal-calendar:not(.hidden)').waitFor({ state: 'visible' });
      assert.equal(await page.evaluate(() => window.__frameLingo.handleBack()), true);
      await page.locator('#modal-calendar').waitFor({ state: 'hidden' });
      assert.equal(await page.evaluate(() => window.__frameLingo.state.appMode), 'notes', '返回键关闭日历后应留在笔记模式');

      // 日历里点击当天记录打开编辑器；关闭后回到笔记模式
      await page.click('#nv-calendar-btn');
      await page.locator('#modal-calendar:not(.hidden)').waitFor({ state: 'visible' });
      await page.click('#cal-notes-list .cal-created-item');
      await waitFn(page, () => window.__frameLingo.notes.isEditorOpen(), 5000, 'calendar note editor open');
      assert.equal(await page.evaluate(() => document.querySelector('#modal-calendar').classList.contains('hidden')), true);
      assert.equal(await page.locator('#ne-title').inputValue(), '笔记模式日历测试');
      await page.click('#ne-close');
      await waitFn(page, () => !window.__frameLingo.notes.isEditorOpen(), 5000, 'calendar note editor closed');
      const afterNote = await page.evaluate(() => ({ appMode: window.__frameLingo.state.appMode, notesVisible: !document.querySelector('#notes-screen').hidden, cardViews: document.querySelector('#nv-grid .nv-card')?.dataset.views }));
      assert.equal(afterNote.appMode, 'notes', '从日历打开再关闭笔记后应回到笔记模式');
      assert.equal(afterNote.notesVisible, true);
      assert.equal(afterNote.cardViews, '1', '回看计数应刷新到笔记模式卡片');
      assert.deepEqual(errors, [], 'K5 桌面无脚本错误');
      await context.close();
      currentPage = null;

      // 手机竖屏：笔记模式顶部只显示日历图标按钮（隐藏文字），在屏内且可打开日历
      const m = await newPage({ viewport: { width: 390, height: 844 }, mobile: true });
      currentPage = m.page;
      await m.page.goto(app.baseURL + '/', { waitUntil: 'networkidle' });
      await waitFn(m.page, () => window.__frameLingo?.state?.view === 'landing', 10000, 'mobile landing');
      await m.page.click('#btn-demo');
      await waitFn(m.page, () => window.__frameLingo.state.view === 'workspace', 10000, 'mobile workspace');
      await m.page.click('#task-bar [data-app-mode="notes"]');
      await waitFn(m.page, () => window.__frameLingo.state.appMode === 'notes' && !document.querySelector('#notes-screen').hidden, 5000, 'mobile notes mode');
      await m.page.waitForTimeout(150);
      const mob = await m.page.evaluate(() => {
        const btn = document.querySelector('#nv-calendar-btn');
        const b = btn.getBoundingClientRect();
        const controls = document.querySelector('.nv-controls').getBoundingClientRect();
        const label = btn.querySelector('.nv-cal-label');
        return {
          visible: btn.getClientRects().length > 0 && getComputedStyle(btn).display !== 'none',
          left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height,
          labelDisplay: getComputedStyle(label).display,
          controlsTop: controls.top, overflow: document.documentElement.scrollWidth - window.innerWidth,
          viewportW: window.innerWidth,
        };
      });
      assert.equal(mob.visible, true);
      assert.ok(mob.left >= 0 && mob.right <= mob.viewportW, `手机笔记模式日历按钮应在屏内：${JSON.stringify(mob)}`);
      assert.ok(mob.right <= mob.viewportW - 8, '日历按钮应留出右侧安全边距');
      assert.ok(mob.width >= 34 && mob.height >= 34, `手机日历按钮触控面积应足够：${mob.width}×${mob.height}`);
      assert.equal(mob.labelDisplay, 'none', '手机窄屏隐藏文字，只留日历图标');
      assert.ok(mob.bottom <= mob.controlsTop + 1, '日历按钮应在第一行标题区、位于控制条上方');
      assert.ok(mob.overflow <= 1, `手机笔记模式头部不应横向溢出：${mob.overflow}`);
      await m.page.screenshot({ path: path.join(SHOT_DIR, 'v232-notes-mode-calendar-mobile.png'), animations: 'disabled' });
      await m.page.click('#nv-calendar-btn');
      await m.page.locator('#modal-calendar:not(.hidden)').waitFor({ state: 'visible' });
      assert.equal(await m.page.evaluate(() => window.__frameLingo.state.appMode), 'notes');
      assert.equal(await m.page.evaluate(() => window.__frameLingo.handleBack()), true);
      await m.page.locator('#modal-calendar').waitFor({ state: 'hidden' });
      assert.equal(await m.page.evaluate(() => window.__frameLingo.state.appMode), 'notes', '手机返回键只关日历');
      assert.deepEqual(m.errors, [], 'K5 手机无脚本错误');
      await m.context.close();
      currentPage = null;
    });

    // ============================================================
    await step('K6 运行期无脚本错误', async () => {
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
  console.error(String(err?.stack || err).split('\n').slice(0, 12).join('\n'));
}
const passed = results.filter((r) => r.ok).length;
const failed = results.filter((r) => !r.ok).length;
console.log(`\n  学习日历测试完成：${passed} 通过，${failed} 失败，总耗时 ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
process.exit(exitCode);
