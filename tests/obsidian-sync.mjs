// v2.4 Obsidian 导入测试（纯模块 + 桌面直写 OPFS 模拟目录 + ZIP 导入包 + Android 假原生桥）
// 运行：node tests/obsidian-sync.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { importPlaywright, findChromium } from '../scripts/browser-env.mjs';
import * as OE from '../public/js/obsidian-export.js';
import * as AC from '../public/js/audio-clip.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SHOT_DIR = path.join(ROOT, 'tests', 'screenshots');
const TMP_DIR = path.join(os.tmpdir(), 'framelingo-obsidian-test');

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

function unzipStore(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Map();
  let off = 0;
  while (off + 4 <= bytes.length && dv.getUint32(off, true) === 0x04034b50) {
    const flags = dv.getUint16(off + 6, true);
    const method = dv.getUint16(off + 8, true);
    const crc = dv.getUint32(off + 14, true);
    const csize = dv.getUint32(off + 18, true);
    const nlen = dv.getUint16(off + 26, true);
    const elen = dv.getUint16(off + 28, true);
    const name = new TextDecoder().decode(bytes.subarray(off + 30, off + 30 + nlen));
    const data = bytes.slice(off + 30 + nlen + elen, off + 30 + nlen + elen + csize);
    assert.equal(flags & 0x0800, 0x0800, `ZIP 文件名应带 UTF-8 标志：${name}`);
    assert.equal(method, 0, 'store ZIP 不压缩');
    assert.equal(OE.crc32(data), crc, `CRC32 应正确：${name}`);
    out.set(name, data);
    off += 30 + nlen + elen + csize;
  }
  assert.ok(off + 22 <= bytes.length, 'ZIP 应含中央目录与 EOCD');
  return out;
}

const IMG_ORIG = Buffer.from('fake-original-jpeg-bytes').toString('base64');
const IMG_ANN = Buffer.from('fake-annotated-png-bytes').toString('base64');
const WAV_SAMPLES = new Float32Array([0, 0.25, -0.25, 0.5, -0.5, 0.1, -0.1, 0]);
const WAV_BYTES = new Uint8Array(AC.encodeWavPcm16(WAV_SAMPLES, 16000));
const WAV_B64 = Buffer.from(WAV_BYTES).toString('base64');
const WAV_URL = `data:audio/wav;base64,${WAV_B64}`;
const NOW = 1790000000000;

function notesFixture() {
  return [
    {
      id: 'fs_note_1', title: '老友记 S01E03 · 今晚的月色真美', category: '老友记', tags: ['日语', '台词'],
      content: '## 台词原文\n\n> 今晚的月色真美。\n\n**重点**：月が綺麗 是含蓄告白。', videoName: '老友记.S01E03.webm', time: 12.5,
      viewCount: 18, listenCount: 5,
      baseImage: `data:image/jpeg;base64,${IMG_ORIG}`, annotatedImage: `data:image/png;base64,${IMG_ANN}`,
      audioClips: [{ id: 'clip1', text: '今夜は月が綺麗ですね', start: 10, end: 13, duration: 3, mime: 'audio/wav', dataUrl: WAV_URL, source: 'cue', createdAt: NOW, quality: 'standard', sampleRate: 16000, channels: 1 }],
      comments: [{ id: 'c1', text: '月が綺麗 = 含蓄的告白' }],
      strokes: [{ color: '#ff5a3c', tool: 'pen', points: [[0.1, 0.2], [0.3, 0.4]] }],
      analysis: { dialogue: [{ original: '今夜は月が綺麗ですね' }], vocabulary: [{ word: '月' }] },
      createdAt: NOW - 200000, updatedAt: NOW - 2000,
    },
    {
      id: 'fs_note_2', title: '另一部剧 第一集', category: '另一部剧', tags: ['英语'],
      content: '## Notes\n\nhello world', videoName: 'other.S01E01.mp4', time: 5,
      viewCount: 0, listenCount: 0,
      baseImage: `data:image/jpeg;base64,${IMG_ORIG}`, annotatedImage: `data:image/jpeg;base64,${IMG_ORIG}`,
      audioClips: [], comments: [], strokes: [], createdAt: NOW - 300000, updatedAt: NOW - 3000,
    },
    {
      id: 'fs_note_3', title: '未归类笔记', category: '', tags: ['测试'],
      content: '## 未归类\n\n内容', videoName: 'local.mp4', time: 0,
      viewCount: 0, listenCount: 0,
      baseImage: `data:image/jpeg;base64,${IMG_ORIG}`, annotatedImage: `data:image/jpeg;base64,${IMG_ORIG}`,
      audioClips: [], comments: [], strokes: [], createdAt: NOW - 400000, updatedAt: NOW - 4000,
    },
  ];
}

const results = [];
const startedAt = Date.now();
const errorBuckets = [];

async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
  fs.mkdirSync(TMP_DIR, { recursive: true });
  const port = await freePort();
  const app = await startAppServer(port);
  const pw = await importPlaywright();
  const browser = await pw.chromium.launch({
    executablePath: findChromium(), headless: true,
    args: ['--autoplay-policy=no-user-gesture-required', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--hide-scrollbars'],
  });
  let currentPage = null;
  const newPage = async ({ viewport = { width: 1440, height: 900 }, mobile = false, initScript = '' } = {}) => {
    const context = await browser.newContext({ viewport, deviceScaleFactor: mobile ? 2 : 1, isMobile: mobile, hasTouch: mobile, locale: 'zh-CN', acceptDownloads: true });
    const page = await context.newPage();
    page.setDefaultTimeout(14000);
    if (initScript) await page.addInitScript(initScript);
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
      try { if (currentPage) await currentPage.screenshot({ path: path.join(SHOT_DIR, '_obsidian_failure.png') }); } catch { /* noop */ }
      throw err;
    }
  };
  const waitFn = (page, fn, timeout = 10000, label = 'state', arg = null) => page.waitForFunction(fn, arg, { timeout }).catch((err) => {
    throw new Error(`等待条件超时（${label}）：${String(err.message).split('\n')[0]}`);
  });
  const seedNotes = async (page, notes) => {
    await page.evaluate(async (list) => {
      const db = await import('/js/db.js');
      for (const n of list) await db.dbPutNote(n);
    }, notes);
  };
  const readOpfsTree = (page, folder) => page.evaluate(async (name) => {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle(name);
    const b64 = (u8) => { let bin = ''; for (let i = 0; i < u8.length; i += 1) bin += String.fromCharCode(u8[i]); return btoa(bin); };
    async function walk(d, prefix, out) {
      for await (const [entryName, handle] of d.entries()) {
        const rel = prefix ? `${prefix}/${entryName}` : entryName;
        if (handle.kind === 'directory') await walk(handle, rel, out);
        else {
          const file = await handle.getFile();
          const bytes = new Uint8Array(await file.arrayBuffer());
          out[rel] = { size: file.size, b64: b64(bytes), text: /\.(md|json)$/i.test(rel) ? new TextDecoder().decode(bytes) : '' };
        }
      }
      return out;
    }
    return walk(dir, '', {});
  }, folder);

  try {
    // ============================================================
    await step('O1 纯模块：按视频归类平行建文件夹、同名笔记去重、Markdown frontmatter + Wikilink、批注图/原图/原声/结构化数据齐全、store ZIP 含 UTF-8 路径与正确 CRC', async () => {
      const notes = [
        ...notesFixture(),
        { ...notesFixture()[0], id: 'fs_note_dup', title: '老友记 S01E03 · 今晚的月色真美', updatedAt: NOW - 1000 },
      ];
      const plan = OE.buildObsidianPlan(notes, { exportedAt: NOW });
      assert.equal(plan.noteCount, 4);
      assert.ok(plan.folders.includes('老友记影视'));
      assert.ok(plan.folders.includes('另一部剧影视'));
      assert.ok(plan.folders.includes('未归类'));
      const paths = plan.files.map((f) => f.path);
      const md1 = '老友记影视/老友记 S01E03 · 今晚的月色真美.md';
      assert.ok(paths.includes(md1));
      assert.ok(paths.some((p) => p.startsWith('老友记影视/老友记 S01E03 · 今晚的月色真美.assets/') && p.endsWith(' - 批注.png')));
      assert.ok(paths.some((p) => p.endsWith(' - 原图.jpg')));
      assert.ok(paths.some((p) => p.endsWith(' - 原声1.wav')));
      assert.ok(paths.some((p) => p.endsWith('.assets/结构化数据.json')));
      // 同名不同视频笔记：生成带短 id 的独立文件，不互相覆盖
      const dupPaths = paths.filter((p) => p.startsWith('老友记影视/') && p.endsWith('.md'));
      assert.equal(dupPaths.length, 2, `同名笔记应各有一个 md：${JSON.stringify(dupPaths)}`);
      assert.notEqual(dupPaths[0], dupPaths[1]);
      assert.ok(dupPaths.some((p) => /今晚的月色真美 \(.+\)\.md$/.test(p)), `重名应追加短 id：${JSON.stringify(dupPaths)}`);
      assert.ok(paths.includes('未归类/未归类笔记.md'));
      assert.ok(paths.includes(OE.OBSIDIAN_MANIFEST_NAME));
      assert.equal(plan.assetCount, 3 + 2 + 2 + 3, '4 篇：每篇 2 图；第 1 / 第 4 篇各 +1 原声');

      const mdFile = plan.files.find((f) => f.path === md1);
      assert.equal(mdFile.kind, 'markdown');
      assert.equal(mdFile.mime, 'text/markdown');
      const md = mdFile.data;
      assert.match(md, /^---\n/);
      assert.match(md, /title: "老友记 S01E03 · 今晚的月色真美"/);
      assert.match(md, /tags: \["FrameLingo", "老友记", "日语", "台词"\]/);
      assert.match(md, /category: "老友记"/);
      assert.match(md, /video: "老友记\.S01E03\.webm"/);
      assert.match(md, /time: "00:12"/);
      assert.match(md, /tier: "白银"/);
      assert.match(md, /views: 18/);
      assert.match(md, /listens: 5/);
      assert.match(md, /noteId: "fs_note_1"/);
      assert.match(md, /source: "framelingo"/);
      assert.match(md, /!\[\[老友记 S01E03 · 今晚的月色真美 - 批注\.png\]\]/);
      assert.match(md, /> 原图：\[\[老友记 S01E03 · 今晚的月色真美 - 原图\.jpg\]\]/);
      assert.match(md, /## 台词原文/);
      assert.match(md, /月が綺麗 是含蓄告白/);
      assert.match(md, /### 原声 1（0:03\.0）/);
      assert.match(md, /!\[\[老友记 S01E03 · 今晚的月色真美 - 原声1\.wav\]\]/);
      assert.match(md, /今夜は月が綺麗ですね/);
      assert.match(md, /## 我的批注\n\n1\. 月が綺麗 = 含蓄的告白/);
      assert.ok(!md.includes('data:image'), 'Markdown 不应再内嵌 base64 图片');
      assert.ok(!md.includes('data:audio'), 'Markdown 不应再内嵌 base64 音频');

      // 附件字节与原始 data URL 完全一致
      const annFile = plan.files.find((f) => f.path.endsWith(' - 批注.png'));
      const origFile = plan.files.find((f) => f.path.endsWith(' - 原图.jpg'));
      const wavFile = plan.files.find((f) => f.path.endsWith(' - 原声1.wav'));
      assert.deepEqual(Buffer.from(annFile.data).toString('base64'), IMG_ANN);
      assert.deepEqual(Buffer.from(origFile.data).toString('base64'), IMG_ORIG);
      assert.deepEqual(Buffer.from(wavFile.data), Buffer.from(WAV_BYTES));
      const sidecar = JSON.parse(plan.files.find((f) => f.path.endsWith('结构化数据.json')).data);
      assert.equal(sidecar.note.id, 'fs_note_1');
      assert.deepEqual(sidecar.note.strokes, [{ color: '#ff5a3c', tool: 'pen', points: [[0.1, 0.2], [0.3, 0.4]] }]);
      assert.deepEqual(sidecar.note.analysis, { dialogue: [{ original: '今夜は月が綺麗ですね' }], vocabulary: [{ word: '月' }] });
      assert.equal(sidecar.note.comments[0].text, '月が綺麗 = 含蓄的告白');
      assert.equal(sidecar.note.baseImage, undefined);
      assert.equal(sidecar.note.annotatedImage, undefined);
      assert.equal(sidecar.note.audioClips[0].dataUrl, undefined);
      assert.equal(sidecar.files.audio[0].name, wavFile.path.split('/').pop());
      assert.equal(sidecar.files.annotatedImage, annFile.path);
      assert.equal(sidecar.files.originalImage, origFile.path);

      // store ZIP：包含目录项、UTF-8 路径、内容与计划一致、CRC 正确
      const zip = OE.buildObsidianZip(plan);
      assert.equal(zip[0], 0x50); assert.equal(zip[1], 0x4b);
      const entries = unzipStore(zip);
      assert.ok(entries.has('老友记影视/'));
      assert.ok(entries.has('老友记影视/老友记 S01E03 · 今晚的月色真美.assets/'));
      assert.ok(entries.has('未归类/'));
      assert.equal(new TextDecoder().decode(entries.get(md1)), md);
      assert.deepEqual(Buffer.from(entries.get(annFile.path)).toString('base64'), IMG_ANN);
      assert.deepEqual(Buffer.from(entries.get(wavFile.path)), Buffer.from(WAV_BYTES));
      assert.match(OE.obsidianZipName(NOW), /^FrameLingo-Obsidian-\d{8}-\d{4}\.zip$/);
      assert.equal(OE.parseDataUrl('not-a-data-url'), null);
      assert.equal(OE.sanitizeObsidianFilename('a/b\\c:d*e?f"g<h>i|j#k^l[m]  . ', 'fallback'), 'a b c d e f g h i j k l m');
      assert.equal(OE.mimeExt('audio/wav'), 'wav');
      assert.equal(OE.mimeExt('image/jpeg'), 'jpg');
      assert.equal(OE.obsidianFolderForNote({ category: '' }), '未归类');
      assert.equal(OE.obsidianFolderForNote({ category: '老友记' }), '老友记影视');
      assert.equal(OE.obsidianFolderForNote({ category: '老友记影视' }), '老友记影视');
    });

    // ============================================================
    await step('O2 桌面一键直写：选择文件夹一次后直接写入《归类》影视平行文件夹；含批注图/原图/原声/侧车；已选目录后重复导入直接复用授权', async () => {
      const initScript = `(() => {
        window.__pickCalls = 0;
        window.showDirectoryPicker = async () => {
          window.__pickCalls += 1;
          const root = await navigator.storage.getDirectory();
          return await root.getDirectoryHandle('vault-test', { create: true });
        };
      })();`;
      const { context, page, errors } = await newPage({ initScript });
      currentPage = page;
      const notes = notesFixture();
      await page.goto(app.baseURL + '/', { waitUntil: 'networkidle' });
      await waitFn(page, () => window.__frameLingo?.state?.view === 'landing', 10000, 'landing');
      await seedNotes(page, notes);
      await page.reload({ waitUntil: 'networkidle' });
      await waitFn(page, () => window.__frameLingo?.notes?.notes?.length === 3, 10000, 'notes seeded');
      await page.click('#btn-demo');
      await waitFn(page, () => window.__frameLingo.state.view === 'workspace', 10000, 'workspace');
      await page.click('#tab-btn-notes');
      await waitFn(page, () => document.querySelectorAll('#notes-list .note-card').length === 3, 5000, 'note cards');

      // 从笔记列表工具条打开 Obsidian 模态框；Esc 只关闭模态框
      await page.click('#btn-notes-obsidian');
      await page.locator('#modal-obsidian:not(.hidden)').waitFor({ state: 'visible' });
      assert.equal(await page.locator('#obs-target-name').innerText(), '尚未选择');
      await page.screenshot({ path: path.join(SHOT_DIR, 'v240-obsidian-modal.png'), animations: 'disabled' });
      await page.keyboard.press('Escape');
      await page.locator('#modal-obsidian').waitFor({ state: 'hidden' });
      assert.equal(await page.evaluate(() => window.__frameLingo.state.view), 'workspace');

      // 再次打开并一键导入：首次点击自动弹文件夹选择器（OPFS 模拟真实 FSA 目录句柄）
      await page.click('#btn-notes-obsidian');
      await page.locator('#modal-obsidian:not(.hidden)').waitFor({ state: 'visible' });
      await page.click('#obs-import-btn');
      await page.locator('#obs-result.is-success').waitFor({ state: 'visible', timeout: 15000 });
      const resText = await page.locator('#obs-result').innerText();
      assert.match(resText, /已导入 3 篇笔记/);
      assert.match(resText, /7 个附件/);
      assert.match(await page.locator('#obs-target-name').innerText(), /vault-test/);
      assert.equal(await page.evaluate(() => window.__pickCalls), 1, '首次导入应只弹一次文件夹选择器');
      const status = await page.evaluate(() => window.__frameLingo.obsidian.status());
      assert.equal(status.lastResult.ok, true);
      assert.equal(status.lastResult.kind, 'direct');
      assert.equal(status.lastResult.noteCount, 3);
      assert.equal(status.lastResult.assetCount, 7);
      assert.equal(status.targetName, 'vault-test');

      const tree = await readOpfsTree(page, 'vault-test');
      const expected = OE.buildObsidianPlan(notes, { exportedAt: status.lastResult.exportedAt });
      const expKeys = expected.files.map((f) => f.path).sort();
      const actualKeys = Object.keys(tree).sort();
      assert.deepEqual(actualKeys, expKeys, '应写入计划中的全部文件');
      // 视频归类文件夹是目标目录下的平行文件夹（没有额外 FrameLingo 套层）
      assert.ok(tree['老友记影视/老友记 S01E03 · 今晚的月色真美.md']);
      assert.ok(tree['另一部剧影视/另一部剧 第一集.md']);
      assert.ok(tree['未归类/未归类笔记.md']);
      const md = tree['老友记影视/老友记 S01E03 · 今晚的月色真美.md'].text;
      assert.match(md, /!\[\[老友记 S01E03 · 今晚的月色真美 - 批注\.png\]\]/);
      assert.match(md, /!\[\[老友记 S01E03 · 今晚的月色真美 - 原声1\.wav\]\]/);
      assert.ok(!md.includes('data:image'));
      // 写入磁盘的附件字节与源一致
      assert.equal(tree['老友记影视/老友记 S01E03 · 今晚的月色真美.assets/老友记 S01E03 · 今晚的月色真美 - 批注.png'].b64, IMG_ANN);
      assert.equal(tree['老友记影视/老友记 S01E03 · 今晚的月色真美.assets/老友记 S01E03 · 今晚的月色真美 - 原图.jpg'].b64, IMG_ORIG);
      assert.equal(tree['老友记影视/老友记 S01E03 · 今晚的月色真美.assets/老友记 S01E03 · 今晚的月色真美 - 原声1.wav'].b64, WAV_B64);
      const sidecar = JSON.parse(tree['老友记影视/老友记 S01E03 · 今晚的月色真美.assets/结构化数据.json'].text);
      assert.equal(sidecar.note.id, 'fs_note_1');
      assert.equal(sidecar.note.strokes.length, 1);
      assert.equal(sidecar.note.comments[0].text, '月が綺麗 = 含蓄的告白');
      await page.screenshot({ path: path.join(SHOT_DIR, 'v240-obsidian-imported.png'), animations: 'disabled' });

      // 再次导入：不再弹选择器，直接覆盖更新
      await page.click('#obs-import-btn');
      await waitFn(page, () => window.__frameLingo.obsidian.status().lastResult?.ok === true && !window.__frameLingo.obsidian.status().busy, 15000, 'second import');
      assert.equal(await page.evaluate(() => window.__pickCalls), 1, '已选目录后再次导入应直接复用，不再弹选择器');
      // 关闭模态框：关闭按钮只关模态框
      await page.click('#modal-obsidian [data-close="obsidian"]');
      await page.locator('#modal-obsidian').waitFor({ state: 'hidden' });
      assert.equal(await page.evaluate(() => window.__frameLingo.state.view), 'workspace');
      // 模态框已记住目标文件夹名称
      await page.click('#btn-notes-obsidian');
      await page.locator('#modal-obsidian:not(.hidden)').waitFor({ state: 'visible' });
      assert.equal(await page.locator('#obs-target-name').innerText(), 'vault-test');
      await page.locator('#modal-obsidian [data-close="obsidian"]').click();
      await page.locator('#modal-obsidian').waitFor({ state: 'hidden' });
      assert.deepEqual(errors, [], 'O2 无脚本错误');
      await context.close();
      currentPage = null;
    });

    // ============================================================
    await step('O3 桌面 ZIP 导入包：一键下载 FrameLingo-Obsidian-YYYYMMDD-HHmm.zip，解压结构与方法 1 完全一致', async () => {
      const { context, page, errors } = await newPage();
      currentPage = page;
      const notes = notesFixture();
      await page.goto(app.baseURL + '/', { waitUntil: 'networkidle' });
      await waitFn(page, () => window.__frameLingo?.state?.view === 'landing', 10000, 'landing');
      await seedNotes(page, notes);
      await page.reload({ waitUntil: 'networkidle' });
      await waitFn(page, () => window.__frameLingo?.notes?.notes?.length === 3, 10000, 'seeded');
      await page.evaluate(() => window.__frameLingo.obsidian.open());
      await page.locator('#modal-obsidian:not(.hidden)').waitFor({ state: 'visible' });
      const [download] = await Promise.all([
        page.waitForEvent('download', { timeout: 10000 }),
        page.click('#obs-zip-btn'),
      ]);
      const fname = download.suggestedFilename();
      assert.match(fname, /^FrameLingo-Obsidian-\d{8}-\d{4}\.zip$/);
      const zipPath = path.join(TMP_DIR, fname);
      await download.saveAs(zipPath);
      const bytes = new Uint8Array(fs.readFileSync(zipPath));
      const entries = unzipStore(bytes);
      assert.ok(entries.has('老友记影视/'));
      assert.ok(entries.has('另一部剧影视/'));
      assert.ok(entries.has('未归类/'));
      assert.ok(entries.has('老友记影视/老友记 S01E03 · 今晚的月色真美.md'));
      assert.ok(entries.has('老友记影视/老友记 S01E03 · 今晚的月色真美.assets/老友记 S01E03 · 今晚的月色真美 - 批注.png'));
      assert.ok(entries.has('老友记影视/老友记 S01E03 · 今晚的月色真美.assets/老友记 S01E03 · 今晚的月色真美 - 原图.jpg'));
      assert.ok(entries.has('老友记影视/老友记 S01E03 · 今晚的月色真美.assets/老友记 S01E03 · 今晚的月色真美 - 原声1.wav'));
      assert.ok(entries.has('老友记影视/老友记 S01E03 · 今晚的月色真美.assets/结构化数据.json'));
      assert.ok(entries.has(OE.OBSIDIAN_MANIFEST_NAME));
      const md = new TextDecoder().decode(entries.get('老友记影视/老友记 S01E03 · 今晚的月色真美.md'));
      assert.match(md, /!\[\[老友记 S01E03 · 今晚的月色真美 - 原声1\.wav\]\]/);
      assert.deepEqual(Buffer.from(entries.get('老友记影视/老友记 S01E03 · 今晚的月色真美.assets/老友记 S01E03 · 今晚的月色真美 - 原声1.wav')), Buffer.from(WAV_BYTES));
      const resultText = await page.locator('#obs-result').innerText();
      assert.match(resultText, /已生成 ZIP 导入包/);
      assert.match(resultText, /3 篇笔记/);
      assert.match(resultText, /7 个附件/);
      const status = await page.evaluate(() => window.__frameLingo.obsidian.status());
      assert.equal(status.lastResult.ok, true);
      assert.equal(status.lastResult.kind, 'zip');
      assert.equal(status.lastResult.noteCount, 3);
      assert.equal(status.lastResult.assetCount, 7);
      assert.ok(status.lastResult.bytes > 1000);
      // Esc 关闭模态框
      await page.keyboard.press('Escape');
      await page.locator('#modal-obsidian').waitFor({ state: 'hidden' });
      assert.deepEqual(errors, [], 'O3 无脚本错误');
      await context.close();
      currentPage = null;
    });

    // ============================================================
    await step('O4 Android 假原生桥：通过系统目录选择器授权 Obsidian 文件夹 → writeObsidianFile 按相对路径写入平行归类文件夹与附件；ZIP 保存到该文件夹', async () => {
      const initScript = `(() => {
        const state = window.__fakeObs = { files: {}, calls: [], library: {
          native: true, hasVideoFolder: false, hasNotesFolder: false, hasObsidianFolder: false,
          videoFolderName: '', notesFolderName: '', obsidianFolderName: '',
          videoPermissionLost: false, notesPermissionLost: false, obsidianPermissionLost: false,
          scanning: false, scannedAt: 0, error: '', videos: [],
        } };
        const emit = () => {
          window.__frameLingoNativeLibrary && window.__frameLingoNativeLibrary(JSON.stringify(state.library));
        };
        window.FrameLingoNative = {
          getLibrary: () => JSON.stringify(state.library),
          chooseVideoFolder: () => {}, chooseNotesFolder: () => {}, rescanFolder: () => {}, finishApp: () => {},
          setImmersive: () => {}, setLightBars: () => {},
          saveTextFile: () => JSON.stringify({ ok: false, code: 'no-folder', error: '还没有指定笔记文件夹' }),
          syncNoteFile: () => JSON.stringify({ ok: false, code: 'no-folder', error: '还没有指定笔记文件夹' }),
          syncNoteAudio: () => JSON.stringify({ ok: false, code: 'no-folder', error: '还没有指定笔记文件夹' }),
          removeNoteFile: () => {},
          getVideoSubtitles: () => JSON.stringify({ ok: false, error: 'none' }),
          httpRequest: () => {}, cancelHttp: () => {},
          chooseObsidianFolder: () => {
            state.calls.push('chooseObsidianFolder');
            setTimeout(() => {
              state.library = { ...state.library, hasObsidianFolder: true, obsidianFolderName: 'ObsidianVault' };
              emit();
              window.__frameLingoOnObsidianFolderPicked && window.__frameLingoOnObsidianFolderPicked(JSON.stringify(state.library));
            }, 40);
          },
          writeObsidianFile: (rel, mime, b64) => {
            state.calls.push(['write', rel, mime]);
            if (!state.library.hasObsidianFolder) return JSON.stringify({ ok: false, code: 'no-folder', error: '还没有指定 Obsidian 文件夹' });
            let bytes; try { const bin = atob(String(b64 || '')); bytes = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i); } catch { return JSON.stringify({ ok: false, code: 'bad-data', error: 'bad base64' }); }
            state.files[rel] = { mime, size: bytes.length, head: Array.from(bytes.slice(0, 4)), base64: String(b64 || '') };
            return JSON.stringify({ ok: true, path: rel, bytes: bytes.length });
          },
        };
      })();`;
      const { context, page, errors } = await newPage({ viewport: { width: 1200, height: 850 }, initScript });
      currentPage = page;
      const notes = notesFixture();
      await page.goto(app.baseURL + '/', { waitUntil: 'networkidle' });
      await waitFn(page, () => window.__frameLingo?.state?.view === 'landing', 10000, 'landing native');
      await seedNotes(page, notes);
      await page.reload({ waitUntil: 'networkidle' });
      await waitFn(page, () => window.__frameLingo?.notes?.notes?.length === 3, 10000, 'seeded native');
      // 进入笔记模式，从顶部「Obsidian」入口打开
      await page.evaluate(() => window.__frameLingo.setAppMode('notes'));
      await waitFn(page, () => !document.querySelector('#notes-screen').hidden && document.querySelector('#nv-obsidian-btn'), 5000, 'notes mode');
      await page.click('#nv-obsidian-btn');
      await page.locator('#modal-obsidian:not(.hidden)').waitFor({ state: 'visible' });
      assert.equal(await page.locator('#obs-target-name').innerText(), '尚未选择');
      await page.click('#obs-import-btn');
      await page.locator('#obs-result.is-success').waitFor({ state: 'visible', timeout: 12000 });
      assert.match(await page.locator('#obs-target-name').innerText(), /ObsidianVault/);
      const res = await page.evaluate(() => window.__fakeObs);
      assert.ok(res.calls.includes('chooseObsidianFolder'), '首次导入应请求 Android 系统目录选择器');
      assert.equal(res.library.hasObsidianFolder, true);
      assert.equal(res.library.obsidianFolderName, 'ObsidianVault');
      const keys = Object.keys(res.files).sort();
      assert.ok(keys.includes('老友记影视/老友记 S01E03 · 今晚的月色真美.md'));
      assert.ok(keys.includes('老友记影视/老友记 S01E03 · 今晚的月色真美.assets/老友记 S01E03 · 今晚的月色真美 - 批注.png'));
      assert.ok(keys.includes('老友记影视/老友记 S01E03 · 今晚的月色真美.assets/老友记 S01E03 · 今晚的月色真美 - 原声1.wav'));
      assert.ok(keys.includes('另一部剧影视/另一部剧 第一集.md'));
      assert.ok(keys.includes('未归类/未归类笔记.md'));
      for (const k of keys.filter((x) => x.endsWith('.md'))) {
        const md = Buffer.from(res.files[k].base64, 'base64').toString('utf8');
        assert.match(md, /^---\n/);
        assert.ok(!md.includes('data:image'));
      }
      assert.equal(res.files['老友记影视/老友记 S01E03 · 今晚的月色真美.assets/老友记 S01E03 · 今晚的月色真美 - 原声1.wav'].base64, WAV_B64);
      assert.match(await page.locator('#obs-result').innerText(), /已导入 3 篇笔记/);

      // ZIP 返回：保存到同一个 Obsidian 文件夹，写入 application/zip 与 PK 头
      await page.click('#obs-zip-btn');
      await page.locator('#obs-result.is-success').waitFor({ state: 'visible', timeout: 12000 });
      const res2 = await page.evaluate(() => window.__fakeObs);
      const zipKey = Object.keys(res2.files).find((k) => /^FrameLingo-Obsidian-\d{8}-\d{4}\.zip$/.test(k));
      assert.ok(zipKey, `应把 ZIP 保存到 Obsidian 文件夹根目录：${Object.keys(res2.files)}`);
      assert.equal(res2.files[zipKey].mime, 'application/zip');
      assert.deepEqual(res2.files[zipKey].head.slice(0, 2), [0x50, 0x4b]);
      assert.match(await page.locator('#obs-result').innerText(), /已生成 ZIP 导入包/);
      assert.match(await page.locator('#obs-result').innerText(), /ObsidianVault/);
      // 返回键关闭模态框且仍留在笔记模式
      assert.equal(await page.evaluate(() => window.__frameLingo.handleBack()), true);
      await page.locator('#modal-obsidian').waitFor({ state: 'hidden' });
      assert.equal(await page.evaluate(() => window.__frameLingo.state.appMode), 'notes');
      await page.screenshot({ path: path.join(SHOT_DIR, 'v240-obsidian-native-notes-mode.png'), animations: 'disabled' });
      assert.deepEqual(errors, [], 'O4 无脚本错误');
      await context.close();
      currentPage = null;
    });

    // ============================================================
    await step('O5 运行期无脚本错误', async () => {
      const all = errorBuckets.flat();
      assert.deepEqual(all, [], `页面不应出现脚本 / 控制台错误：${all.slice(0, 3).join('\n')}`);
    });
  } finally {
    if (results.some((r) => !r.ok)) {
      console.log('\n--- 本机服务输出（最后 1200 字）---');
      console.log(app.getOutput().slice(-1200));
    }
    await browser.close().catch(() => {});
    await app.stop();
    try { fs.rmSync(TMP_DIR, { recursive: true, force: true }); } catch { /* noop */ }
  }
}

let exitCode = 0;
try {
  await main();
  exitCode = results.some((r) => !r.ok) ? 1 : 0;
} catch (err) {
  exitCode = 1;
  console.error(`\n  \x1b[31m✗ 测试中断：${results.at(-1)?.name || '(未知步骤)'}\x1b[0m`);
  console.error(String(err?.stack || err).split('\n').slice(0, 16).join('\n'));
}
const passed = results.filter((r) => r.ok).length;
const failed = results.filter((r) => !r.ok).length;
console.log(`\n  Obsidian 导入测试完成：${passed} 通过，${failed} 失败，总耗时 ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
process.exit(exitCode);
