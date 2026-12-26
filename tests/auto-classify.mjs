// v2.2 自动归类 / 剧集字幕匹配 / 归类筛选测试（纯模块 + 桌面端 Chromium 端到端）。
// 运行：node tests/auto-classify.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { importPlaywright, findChromium } from '../scripts/browser-env.mjs';
import * as EP from '../public/js/episode-match.js';
import * as NC from '../public/js/note-category.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SHOT_DIR = path.join(ROOT, 'tests', 'screenshots');
const TMP_DIR = path.join(os.tmpdir(), 'framelingo-auto-classify');
const DEMO_VIDEO = path.join(ROOT, 'public', 'demo', 'demo.webm');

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

function srt(lines) {
  return lines.map((text, i) => `${i + 1}\n00:00:0${i * 2},500 --> 00:00:0${i * 2 + 1},900\n${text}\n`).join('\n');
}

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
  const newPage = async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' });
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
      try { if (currentPage) await currentPage.screenshot({ path: path.join(SHOT_DIR, '_auto_classify_failure.png') }); } catch { /* noop */ }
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

  try {
    // ============================================================
    await step('C1 剧集编码模块：S01E03 / s1e3 / 1x03 / 第1季第3集 / EP03 识别与字幕匹配（不符合剔除）', async () => {
      assert.equal(EP.extractEpisodeCode('Show.S01E03.1080p.mp4'), 'S01E03');
      assert.equal(EP.extractEpisodeCode('show.s1e3.mkv'), 'S01E03');
      assert.equal(EP.extractEpisodeCode('剧名.S01.E03.zh.srt'), 'S01E03');
      assert.equal(EP.extractEpisodeCode('Show.Season 1 Episode 12.mp4'), 'S01E12');
      assert.equal(EP.extractEpisodeCode('Show.1x03.mp4'), 'S01E03');
      assert.equal(EP.extractEpisodeCode('Show.01X3.webm'), 'S01E03');
      assert.equal(EP.extractEpisodeCode('剧名.第1季.第3集.mp4'), 'S01E03');
      assert.equal(EP.extractEpisodeCode('剧名.第3集.mp4'), 'E03');
      assert.equal(EP.extractEpisodeCode('Show.EP03.srt'), 'E03');
      assert.equal(EP.extractEpisodeCode('Show.E3.srt'), 'E03');
      // 季标记 + 集号但省略 E：Sousou no Frieren S2 08.mkv → S02E08
      assert.equal(EP.extractEpisodeCode('Sousou no Frieren S2 08.mkv'), 'S02E08');
      assert.equal(EP.extractEpisodeCode('Sousou no Frieren S2 - 08.mkv'), 'S02E08');
      assert.equal(EP.extractEpisodeCode('Show.S02.08.1080p.mp4'), 'S02E08');
      assert.equal(EP.extractEpisodeCode('Show Season 2 08.mkv'), 'S02E08');
      assert.equal(EP.extractEpisodeCode('Show_S1_3.mkv'), 'S01E03');
      assert.equal(EP.extractEpisodeCode('Show S2 1080p.mkv'), null, '分辨率数字不误判为集号');
      assert.equal(EP.extractEpisodeCode('Show S2 2024.mkv'), null, '年份不误判为集号');
      assert.equal(EP.extractEpisodeCode('Sousou no Frieren S2.mkv'), null, '只有季号没有集号时不识别');
      assert.equal(EP.extractEpisodeCode('random.movie.2024.mp4'), null);
      assert.equal(EP.extractEpisodeCode(''), null);
      assert.equal(EP.episodeCodesMatch('S01E03', 'S01E03'), true);
      assert.equal(EP.episodeCodesMatch('S01E03', 'E03'), true, '无季字幕可匹配同集');
      assert.equal(EP.episodeCodesMatch('S01E03', 'S01E04'), false);
      assert.equal(EP.episodeCodesMatch('S02E03', 'E03'), true);

      const video = '老友记.S01E03.1080p.webm';
      const subs = [
        { name: '老友记.S01E01.srt', text: 'a' }, { name: '老友记.s01e03.zh.srt', text: 'b' },
        { name: '老友记.S01.E03.en.vtt', text: 'c' }, { name: 'random.srt', text: 'd' },
        { name: '老友记.1x03.ass', text: 'e' }, { name: '老友记.第3集.srt', text: 'f' },
      ];
      const m = EP.matchEpisodeSubtitles(video, subs);
      assert.equal(m.code, 'S01E03');
      assert.deepEqual(m.kept.map((s) => s.name), ['老友记.s01e03.zh.srt', '老友记.S01.E03.en.vtt', '老友记.1x03.ass', '老友记.第3集.srt']);
      assert.deepEqual(m.dropped.map((s) => s.name), ['老友记.S01E01.srt', 'random.srt']);
      // 视频没有剧集编码：原样保留全部字幕
      const plain = EP.matchEpisodeSubtitles('demo.webm', [{ name: 'demo.srt' }, { name: 'other.vtt' }]);
      assert.equal(plain.code, null);
      assert.equal(plain.kept.length, 2);
      assert.equal(plain.dropped.length, 0);
      // 有编码但没有一份匹配：全部剔除
      const none = EP.matchEpisodeSubtitles('Show.S02E09.mp4', [{ name: 'Show.S01E03.srt' }, { name: 'notes.srt' }]);
      assert.equal(none.kept.length, 0);
      assert.equal(none.dropped.length, 2);
      // 真实命名回归：视频「Sousou no Frieren S2 08.mkv」+ S02E01…S02E10 字幕 → 只留 S02E08
      const frierenSubs = Array.from({ length: 10 }, (_, i) => ({ name: `Sousou_no_Frieren_S02E${String(i + 1).padStart(2, '0')}_JP.srt`, text: 'x' }));
      const fr = EP.matchEpisodeSubtitles('Sousou no Frieren S2 08.mkv', frierenSubs);
      assert.equal(fr.code, 'S02E08');
      assert.deepEqual(fr.kept.map((s) => s.name), ['Sousou_no_Frieren_S02E08_JP.srt']);
      assert.equal(fr.dropped.length, 9);
    });

    // ============================================================
    await step('C2 归类模块：归类标签规整 / 自归类偏好 / 文件夹名「<归类>影视」/ 相对路径取父文件夹 / 归类筛选', async () => {
      assert.deepEqual(NC.normalizeClassifyPrefs(null), { autoFolder: false });
      assert.deepEqual(NC.normalizeClassifyPrefs({ autoFolder: true }), { autoFolder: true });
      assert.deepEqual(NC.normalizeClassifyPrefs({ autoFolder: 'yes' }), { autoFolder: false });
      assert.equal(NC.CLASSIFY_PREFS_KEY, 'fl.classifyPrefs.v1');
      assert.equal(NC.sanitizeCategory('  老友记  '), '老友记');
      assert.equal(NC.sanitizeCategory('../a\\b:c*?  '), 'a b c');
      assert.equal(NC.sanitizeCategory('x'.repeat(60)).length, 40);
      assert.equal(NC.sanitizeCategory(''), '');
      assert.equal(NC.categoryLabel(''), '未归类');
      assert.equal(NC.categoryLabel('老友记'), '老友记');
      assert.equal(NC.categoryFolderName('老友记'), '老友记影视');
      assert.equal(NC.categoryFolderName('老友记影视'), '老友记影视', '已带「影视」不重复叠加');
      assert.equal(NC.categoryFolderName(''), '', '未归类不建子文件夹');
      assert.equal(NC.categoryFolderName('  ../  '), '', '只有非法字符视为未归类');
      assert.equal(NC.folderNameFromRelativePath('老友记/老友记.S01E03.webm'), '老友记');
      assert.equal(NC.folderNameFromRelativePath('合集/老友记/S01E03.webm'), '老友记');
      assert.equal(NC.folderNameFromRelativePath('S01E03.webm'), '');
      assert.equal(NC.folderNameFromRelativePath(''), '');
      const notes = [
        { id: '1', category: '老友记' }, { id: '2', category: '另一部剧' }, { id: '3', category: '' },
        { id: '4', category: '老友记' }, { id: '5' },
      ];
      const cats = NC.categoriesFromNotes(notes);
      assert.equal(cats.list.length, 2);
      assert.ok(cats.list.includes('老友记') && cats.list.includes('另一部剧'));
      assert.equal(cats.hasUncategorized, true);
      assert.equal(NC.filterNotesByCategory(notes, '').length, 5);
      assert.deepEqual(NC.filterNotesByCategory(notes, '老友记').map((n) => n.id), ['1', '4']);
      assert.deepEqual(NC.filterNotesByCategory(notes, NC.CATEGORY_UNCATEGORIZED).map((n) => n.id), ['3', '5']);
      assert.equal(NC.filterNotesByCategory(notes, '不存在的归类').length, 0);
      assert.equal(NC.categoriesFromNotes(notes.filter((n) => n.category)).hasUncategorized, false);
    });

    // ============================================================
    await step('C3 桌面端：打开含 S01E03 视频的文件夹 → 只保留同集外挂字幕并剔除不匹配；归类标签=文件夹名「老友记」；笔记与归类筛选；后续追加字幕同样过滤', async () => {
      const { context, page, errors } = await newPage();
      currentPage = page;
      const workDir = path.join(TMP_DIR, '老友记');
      fs.rmSync(workDir, { recursive: true, force: true });
      fs.mkdirSync(workDir, { recursive: true });
      fs.copyFileSync(DEMO_VIDEO, path.join(workDir, '老友记.S01E03.webm'));
      fs.writeFileSync(path.join(workDir, '老友记.S01E01.srt'), srt(['第一集 不该出现']), 'utf8');
      fs.writeFileSync(path.join(workDir, '老友记.s01e03.zh.srt'), srt(['第三集 中文字幕']), 'utf8');
      fs.writeFileSync(path.join(workDir, '老友记.S01.E03.en.srt'), srt(['Episode 3 english line']), 'utf8');
      fs.writeFileSync(path.join(workDir, '老友记.S01E03.vtt'), 'WEBVTT\n\n00:00:00.500 --> 00:00:01.900\n第三集 VTT 字幕\n', 'utf8');
      fs.writeFileSync(path.join(workDir, 'random.srt'), srt(['随机字幕 不该出现']), 'utf8');
      fs.writeFileSync(path.join(workDir, 'readme.txt'), 'not a subtitle', 'utf8');
      const laterBad = path.join(TMP_DIR, 'later.S01E05.srt');
      const laterGood = path.join(TMP_DIR, 'later.S01E03.srt');
      fs.writeFileSync(laterBad, srt(['第五集 后来添加 应被剔除']), 'utf8');
      fs.writeFileSync(laterGood, srt(['第三集 后来添加 应保留']), 'utf8');

      await page.goto(app.baseURL + '/', { waitUntil: 'networkidle' });
      await waitFn(page, () => window.__frameLingo?.state?.view === 'landing', 10000, 'landing');
      await page.setInputFiles('#input-video-folder', workDir);
      await waitFn(page, () => {
        const fl = window.__frameLingo;
        return fl.state.view === 'workspace' && fl.state.video?.name === '老友记.S01E03.webm'
          && fl.state.externalSubs?.length === 3 && fl.state.cues.length >= 1;
      }, 15000, 'folder video with matched S01E03 subs');
      const info = await page.evaluate(() => {
        const fl = window.__frameLingo;
        return {
          videoName: fl.state.video.name, folderName: fl.state.video.folderName,
          recentFolder: fl.state.recent[0]?.folderName || '',
          subs: fl.state.externalSubs.map((s) => s.name),
          subName: fl.state.subName,
          options: Array.from(document.querySelectorAll('#subs-source-select option')).map((o) => o.textContent),
          toast: document.querySelector('#toasts')?.innerText || '',
          embeddedOptionCount: Array.from(document.querySelectorAll('#subs-source-select option')).filter((o) => /内封/.test(o.textContent)).length,
        };
      });
      assert.equal(info.videoName, '老友记.S01E03.webm');
      assert.equal(info.folderName, '老友记', '归类标签 = 视频所在文件夹名字');
      assert.equal(info.recentFolder, '老友记', '最近观看记录也保留归类');
      assert.equal(info.subs.length, 3, '只有 3 份 S01E03 字幕留下');
      assert.ok(info.subs.every((n) => /s01\.?e03/i.test(n)), `留下的字幕都带 S01E03：${info.subs.join(', ')}`);
      assert.ok(!info.subs.includes('老友记.S01E01.srt') && !info.subs.includes('random.srt'), '不匹配的字幕被剔除');
      assert.ok(info.subs.includes(info.subName), '默认字幕来自匹配集合');
      assert.equal(info.options.length, 3);
      assert.ok(info.options.every((t) => t.startsWith('外挂字幕：')));
      assert.equal(info.embeddedOptionCount, 0, '没有内封字幕轨（内封不参与此过滤）');
      assert.match(info.toast, /已按 S01E03 匹配 3 份字幕，剔除 2 份不匹配字幕/);

      // 载入后再追加外挂字幕：不匹配的 S01E05 被剔除，不进入来源列表；匹配的 S01E03 追加成功
      await page.setInputFiles('#input-subs', laterBad);
      await waitFn(page, () => /均不匹配/.test(document.querySelector('#toasts')?.innerText || ''), 5000, 'later bad subtitle toast');
      assert.equal(await page.evaluate(() => window.__frameLingo.state.externalSubs.length), 3, '不匹配字幕不加入来源');
      await page.setInputFiles('#input-subs', laterGood);
      await waitFn(page, () => window.__frameLingo.state.externalSubs.length === 4, 5000, 'later good subtitle added');
      const laterInfo = await page.evaluate(() => window.__frameLingo.state.externalSubs.map((s) => s.name));
      assert.ok(laterInfo.includes('later.S01E03.srt'), '匹配的同集字幕允许追加');
      assert.ok(!laterInfo.some((n) => /S01E05/.test(n)));

      // 生成一条归到「老友记」的笔记（模拟生成笔记调用：分类来自 state.video.folderName）
      const created = await page.evaluate(async () => {
        const fl = window.__frameLingo;
        const c = document.createElement('canvas'); c.width = 320; c.height = 180;
        const x = c.getContext('2d'); x.fillStyle = '#274060'; x.fillRect(0, 0, 320, 180); x.fillStyle = '#f5b56b'; x.beginPath(); x.arc(160, 90, 40, 0, Math.PI * 2); x.fill();
        const img = c.toDataURL('image/jpeg', 0.85);
        const n = await fl.notes.createFromAnalysis({
          title: '老友记第三集笔记', content: '## 第三集\n\n第三集台词精读。', tags: ['台词'], baseImage: img, time: 1.0,
          videoKey: fl.state.video.key, videoName: fl.state.video.name, category: fl.state.video.folderName, audioClips: [],
        });
        return { id: n.id, category: n.category };
      });
      assert.equal(created.category, '老友记', '生成的笔记带归类标签 = 视频文件夹名');
      await waitFn(page, () => window.__frameLingo.notes.isEditorOpen(), 5000, 'editor open');
      const editorCat = await page.evaluate(() => {
        const row = document.querySelector('#ne-category-row');
        return { hidden: row.hidden, text: document.querySelector('#ne-category')?.textContent || '' };
      });
      assert.equal(editorCat.hidden, false, '编辑器显示归类');
      assert.match(editorCat.text, /归类：老友记/);
      await page.click('#ne-close');
      await waitFn(page, () => !window.__frameLingo.notes.isEditorOpen(), 4000, 'editor closed');

      // 再写入两条笔记：另一部剧、未归类（直接写入 IndexedDB 后刷新）
      await page.evaluate(async () => {
        const db = await import('/js/db.js');
        const c = document.createElement('canvas'); c.width = 160; c.height = 90;
        const x = c.getContext('2d'); x.fillStyle = '#3a2d55'; x.fillRect(0, 0, 160, 90);
        const img = c.toDataURL('image/jpeg', 0.82);
        const now = Date.now();
        await db.dbPutNote({ id: 'cat_other', title: '另一部剧笔记', content: '另一部剧的内容', tags: ['测试'], category: '另一部剧', baseImage: img, annotatedImage: img, strokes: [], comments: [], time: 0.5, videoKey: 'file:other.mp4:1:1', videoName: 'other.mp4', analysis: null, audioClips: [], viewCount: 0, listenCount: 0, createdAt: now - 5, updatedAt: now - 5 });
        await db.dbPutNote({ id: 'cat_none', title: '未归类笔记', content: '没有归类的内容', tags: ['测试'], baseImage: img, annotatedImage: img, strokes: [], comments: [], time: 0.2, videoKey: 'file:none.mp4:1:1', videoName: 'none.mp4', analysis: null, audioClips: [], viewCount: 0, listenCount: 0, createdAt: now - 9, updatedAt: now - 9 });
      });
      await page.reload({ waitUntil: 'networkidle' });
      await waitFn(page, () => window.__frameLingo?.notes?.notes?.length === 3, 10000, 'reloaded 3 notes');
      assert.equal(await page.evaluate(() => window.__frameLingo.notes.notes.find((n) => n.id === 'cat_none').category), '', '旧 / 无归类笔记 category 为空');

      // 工作区「笔记」标签：归类筛选栏与归类胶囊
      await page.click('#btn-demo');
      await waitFn(page, () => window.__frameLingo.state.view === 'workspace', 10000, 'demo workspace');
      await page.click('#tab-btn-notes');
      await waitFn(page, () => document.querySelectorAll('#notes-list .note-card').length === 3, 5000, 'notes list 3 cards');
      assert.equal(await page.locator('#notes-category-bar').isVisible(), true, '有归类时显示归类筛选栏');
      const listOpts = await page.evaluate(() => Array.from(document.querySelectorAll('#notes-category-filter option')).map((o) => [o.value, o.textContent.trim()]));
      assert.ok(listOpts.some(([v, t]) => v === '老友记' && t === '老友记'));
      assert.ok(listOpts.some(([v, t]) => v === '__none__' && t === '未归类'));
      assert.match(await page.locator('#notes-list [data-note-id]').filter({ hasText: '老友记第三集笔记' }).innerText(), /老友记/);
      await page.selectOption('#notes-category-filter', '老友记');
      await waitFn(page, () => document.querySelectorAll('#notes-list .note-card').length === 1, 3000, 'list filtered by category');
      assert.match(await page.locator('#notes-list .note-tag.is-cat').innerText(), /老友记/);
      await page.selectOption('#notes-category-filter', '__none__');
      await waitFn(page, () => document.querySelectorAll('#notes-list .note-card').length === 1, 3000, 'list filtered uncategorized');
      assert.match(await page.locator('#notes-list').innerText(), /未归类笔记/);
      await page.selectOption('#notes-category-filter', '');
      await waitFn(page, () => document.querySelectorAll('#notes-list .note-card').length === 3, 3000, 'list all');
      // 搜索包含归类标签
      await page.fill('#notes-search', '老友记');
      await waitFn(page, () => document.querySelectorAll('#notes-list .note-card').length === 1, 3000, 'search category');
      await page.fill('#notes-search', '');
      await waitFn(page, () => document.querySelectorAll('#notes-list .note-card').length === 3, 3000, 'search cleared');

      // 设置里的「自归类」开关：默认关；点击开启写入 fl.classifyPrefs.v1 并显示为选中
      await page.click('#btn-settings-top');
      await page.locator('#modal-settings:not(.hidden)').waitFor({ state: 'visible' });
      const autoBtn = page.locator('#classify-pref-autofolder');
      assert.equal(await autoBtn.getAttribute('aria-checked'), 'false', '自归类默认关闭');
      await autoBtn.click();
      assert.equal(await autoBtn.getAttribute('aria-checked'), 'true');
      assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('fl.classifyPrefs.v1') || '{}')), { autoFolder: true });
      assert.match(await page.locator('#classify-prefs').innerText(), /自归类笔记到文件夹/);
      await page.click('#modal-settings [data-close="settings"]');
      await page.locator('#modal-settings').waitFor({ state: 'hidden' });

      // 笔记模式：归类标签胶囊与归类筛选（含刷新持久化、空状态、查看全部归类）
      await enterNotesMode(page);
      await waitFn(page, () => document.querySelectorAll('#nv-grid .nv-card').length === 3, 5000, '3 note cards');
      const mode = await page.evaluate(() => ({
        cats: Array.from(document.querySelectorAll('#nv-category option')).map((o) => [o.value, o.textContent.trim()]),
        catChip: document.querySelector('.nv-card[data-category="老友记"] .nv-cat')?.innerText.trim() || '',
        chips: Array.from(document.querySelectorAll('#nv-grid .nv-cat')).map((e) => e.innerText.trim()),
      }));
      assert.ok(mode.cats.some(([v, t]) => v === '老友记' && t === '老友记'));
      assert.ok(mode.cats.some(([v, t]) => v === '另一部剧' && t === '另一部剧'));
      assert.ok(mode.cats.some(([v, t]) => v === '__none__' && t === '未归类'));
      assert.equal(mode.catChip, '老友记', '卡片显示归类胶囊');
      assert.ok(mode.chips.includes('老友记') && mode.chips.includes('另一部剧'));
      await page.screenshot({ path: path.join(SHOT_DIR, 'v22-notes-category.png') });
      await page.selectOption('#nv-category', '老友记');
      await waitFn(page, () => document.querySelectorAll('#nv-grid .nv-card').length === 1 && document.querySelector('#nv-grid .nv-card')?.dataset.category === '老友记', 3000, 'mode category 老友记');
      assert.match(await page.locator('#nv-summary').innerText(), /当前显示 1 篇/);
      assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('fl.notesView.v1') || '{}').category), '老友记');
      await page.reload({ waitUntil: 'networkidle' });
      await waitFn(page, () => window.__frameLingo?.notes?.notes?.length === 3, 10000, 'reloaded after category filter');
      await enterNotesMode(page);
      await waitFn(page, () => document.querySelectorAll('#nv-grid .nv-card').length === 1, 5000, 'restored category filter');
      assert.equal(await page.locator('#nv-category').inputValue(), '老友记', '归类筛选刷新后保留');
      await page.selectOption('#nv-category', '另一部剧');
      await waitFn(page, () => document.querySelectorAll('#nv-grid .nv-card').length === 1 && document.querySelector('#nv-grid .nv-card')?.dataset.category === '另一部剧', 3000, 'mode category 另一部剧');
      await page.selectOption('#nv-category', '__none__');
      await waitFn(page, () => document.querySelectorAll('#nv-grid .nv-card').length === 1 && document.querySelector('#nv-grid .nv-card')?.dataset.category === '', 3000, 'mode category 未归类');
      // 归类 + 段位范围组合无结果 → 归类空态，一键查看全部归类（同时重置段位范围）
      await page.selectOption('#nv-category', '老友记');
      await page.selectOption('#nv-tier-min', '1');
      await waitFn(page, () => !document.querySelector('#nv-grid .nv-card') || document.querySelectorAll('#nv-grid .nv-card').length === 0, 3000, 'empty combined filter');
      assert.equal(await page.locator('#nv-empty').isVisible(), true);
      assert.match(await page.locator('#nv-empty').innerText(), /这个归类下还没有笔记/);
      assert.match(await page.locator('#nv-empty-btn').innerText(), /查看全部归类/);
      await page.click('#nv-empty-btn');
      await waitFn(page, () => document.querySelectorAll('#nv-grid .nv-card').length === 3 && document.querySelector('#nv-category').value === '', 3000, 'reset all from category empty');
      assert.equal(await page.locator('#nv-tier-min').inputValue(), '0');
      assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('fl.notesView.v1') || '{}')), { cols: 4, tierMin: 0, tierMax: 4, category: '' });
      assert.deepEqual(errors, [], 'C3 无脚本错误');
      await context.close();
      currentPage = null;
    });

    // ============================================================
    await step('C4 回归「Sousou no Frieren S2 08」命名：S02E01–S02E10 十份字幕只留 S02E08，字幕来源仅 1 项外挂', async () => {
      const { context, page, errors } = await newPage();
      currentPage = page;
      const dir = path.join(TMP_DIR, 'Sousou no Frieren S2 08');
      fs.rmSync(dir, { recursive: true, force: true });
      fs.mkdirSync(dir, { recursive: true });
      fs.copyFileSync(DEMO_VIDEO, path.join(dir, 'Sousou no Frieren S2 08.webm'));
      for (let i = 1; i <= 10; i += 1) {
        const no = String(i).padStart(2, '0');
        fs.writeFileSync(path.join(dir, `Sousou_no_Frieren_S02E${no}_JP.srt`), srt([`第 ${i} 集 JP 字幕`]), 'utf8');
      }
      await page.goto(app.baseURL + '/', { waitUntil: 'networkidle' });
      await waitFn(page, () => window.__frameLingo?.state?.view === 'landing', 10000, 'landing');
      await page.setInputFiles('#input-video-folder', dir);
      await waitFn(page, () => {
        const fl = window.__frameLingo;
        return fl.state.view === 'workspace' && fl.state.video?.name === 'Sousou no Frieren S2 08.webm' && fl.state.externalSubs?.length === 1 && fl.state.cues.length === 1;
      }, 15000, 'only S02E08 kept');
      const info = await page.evaluate(() => {
        const fl = window.__frameLingo;
        return {
          folderName: fl.state.video.folderName,
          subs: fl.state.externalSubs.map((s) => s.name), subName: fl.state.subName,
          options: Array.from(document.querySelectorAll('#subs-source-select option')).map((o) => o.textContent),
          toast: document.querySelector('#toasts')?.innerText || '',
          cue: fl.state.cues[0]?.text || '',
        };
      });
      assert.equal(info.folderName, 'Sousou no Frieren S2 08');
      assert.deepEqual(info.subs, ['Sousou_no_Frieren_S02E08_JP.srt']);
      assert.equal(info.subName, 'Sousou_no_Frieren_S02E08_JP.srt');
      assert.equal(info.options.length, 1, '字幕来源不再列出其它 9 集');
      assert.match(info.options[0], /外挂字幕：Sousou_no_Frieren_S02E08_JP\.srt/);
      assert.match(info.toast, /已按 S02E08 匹配 1 份字幕，剔除 9 份不匹配字幕/);
      assert.match(info.cue, /第 8 集 JP 字幕/);
      // 追加其它集字幕仍被剔除
      const otherEp = path.join(TMP_DIR, 'Sousou_no_Frieren_S02E05_JP.srt');
      fs.writeFileSync(otherEp, srt(['第 5 集 后来添加 应被剔除']), 'utf8');
      await page.setInputFiles('#input-subs', otherEp);
      await waitFn(page, () => /均不匹配/.test(document.querySelector('#toasts')?.innerText || ''), 5000, 'other episode rejected');
      assert.equal(await page.evaluate(() => window.__frameLingo.state.externalSubs.length), 1);
      await page.screenshot({ path: path.join(SHOT_DIR, 'v221-frieren-s2-08-subtitle-match.png') });
      assert.deepEqual(errors, [], 'C4 无脚本错误');
      await context.close();
      currentPage = null;
    });

    // ============================================================
    await step('C5 运行期无脚本错误', async () => {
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
console.log(`\n  自动归类测试完成：${passed} 通过，${failed} 失败，总耗时 ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
process.exit(exitCode);
