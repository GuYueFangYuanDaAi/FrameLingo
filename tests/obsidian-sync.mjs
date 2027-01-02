// v2.4.1 Obsidian 导入测试（默认仅笔记 + 可选附件 + 异步进度 + 一键清理附件）
// 覆盖：纯模块 / 异步分片计划与 ZIP / 桌面 OPFS 直写 + 清理 / 桌面 ZIP / Android 假原生桥 + 清理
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
const MD1 = '老友记影视/老友记 S01E03 · 今晚的月色真美.md';
const ASSET1 = '老友记影视资产.assets';
const LEGACY_ASSET1 = '老友记影视/老友记 S01E03 · 今晚的月色真美.assets';
const ANN_PATH = `${ASSET1}/老友记 S01E03 · 今晚的月色真美 - 批注.png`;
const ORIG_PATH = `${ASSET1}/老友记 S01E03 · 今晚的月色真美 - 原图.jpg`;
const WAV_PATH = `${ASSET1}/老友记 S01E03 · 今晚的月色真美 - 原声1.wav`;
const SIDECAR_PATH = `${ASSET1}/老友记 S01E03 · 今晚的月色真美 - 结构化数据.json`;

function notesFixture() {
  return [
    {
      id: 'fs_note_1', title: '老友记 S01E03 · 今晚的月色真美', category: '老友记', tags: ['日语', '台词'],
      content: '## 台词原文\n\n> 今晚的月色真美。\n\n**译文**：月色真美。\n\n**重点**：月が綺麗 是含蓄告白。\n\n## 生词与表达\n\n- **月**：月亮\n\n## 语法与语感\n\n- **が**：主语标记。', videoName: '老友记.S01E03.webm', time: 12.5,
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
  const startProgressLog = (page) => page.evaluate(() => {
    window.__obsProgressLog = [];
    const el = document.querySelector('#obs-progress-pct');
    window.__obsProgressRec = () => {
      const v = (el?.textContent || '').trim();
      if (v && window.__obsProgressLog.at(-1) !== v) window.__obsProgressLog.push(v);
    };
    window.__obsProgressRec();
    window.__obsProgressObs = new MutationObserver(window.__obsProgressRec);
    if (el) window.__obsProgressObs.observe(el, { childList: true, characterData: true, subtree: true });
  });
  const readProgressLog = (page) => page.evaluate(() => window.__obsProgressLog || []);
  const clearToasts = (page) => page.evaluate(() => { const host = document.querySelector('#toasts'); if (host) host.innerHTML = ''; });

  try {
    // ============================================================
    await step('O1 纯模块：默认仅笔记（无附件、无 base64）、可选含附件、清理计划、异步分片计划与 ZIP', async () => {
      const notes = [
        ...notesFixture(),
        { ...notesFixture()[0], id: 'fs_note_dup', title: '老友记 S01E03 · 今晚的月色真美', updatedAt: NOW - 1000 },
      ];

      // ---- 默认：仅笔记 ----
      const plan = OE.buildObsidianPlan(notes, { exportedAt: NOW });
      assert.equal(plan.noteCount, 4);
      assert.equal(plan.mode, 'notes');
      assert.equal(plan.includeAssets, false);
      assert.equal(plan.assetCount, 0);
      const paths = plan.files.map((f) => f.path);
      assert.equal(paths.length, 5, '仅笔记：4 篇 .md + 1 份清单，不应有附件');
      assert.deepEqual([...paths].sort(), [OE.OBSIDIAN_MANIFEST_NAME, MD1, '另一部剧影视/另一部剧 第一集.md', '未归类/未归类笔记.md', paths.find((p) => /老友记影视\/今晚的月色真美 \(.+\)\.md$/.test(p) || /老友记影视\/老友记 S01E03 · 今晚的月色真美 \(.+\)\.md$/.test(p))].sort());
      assert.ok(!paths.some((p) => p.includes('.assets')), '默认不应生成 .assets');
      assert.ok(plan.folders.includes('老友记影视'));
      assert.ok(plan.folders.includes('另一部剧影视'));
      assert.ok(plan.folders.includes('未归类'));
      assert.ok(!plan.folders.some((f) => f.includes('.assets')));
      const dupPaths = paths.filter((p) => p.startsWith('老友记影视/') && p.endsWith('.md'));
      assert.equal(dupPaths.length, 2, `同名笔记应各有一个 md：${JSON.stringify(dupPaths)}`);
      assert.ok(dupPaths.some((p) => /今晚的月色真美 \(.+\)\.md$/.test(p)), `重名应追加短 id：${JSON.stringify(dupPaths)}`);

      const md = plan.files.find((f) => f.path === MD1).data;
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
      assert.match(md, /attachments: false/);
      assert.match(md, /> \[!info\] 来源/);
      assert.match(md, /> 归类：老友记 · 时间：00:12/);
      assert.match(md, /## 台词原文/);
      assert.match(md, /月が綺麗 是含蓄告白/);
      assert.match(md, /## 原声/);
      assert.match(md, /### 原声 1（0:03\.0）/);
      assert.match(md, /今夜は月が綺麗ですね/);
      assert.match(md, /## 我的批注\n\n1\. 月が綺麗 = 含蓄的告白/);
      // 原声（语音）位于「## 台词原文」小节正下方、后续讲解小节之前
      const iDialogue = md.indexOf('## 台词原文');
      const iAudio = md.indexOf('## 原声');
      const iVocab = md.indexOf('## 生词与表达');
      const iGrammar = md.indexOf('## 语法与语感');
      assert.ok(iDialogue >= 0 && iAudio > iDialogue, '原声应位于台词原文下方');
      assert.ok(iVocab > iAudio && iGrammar > iAudio, '原声应位于台词原文之后、生词与语法之前');
      assert.match(md.slice(iDialogue, iAudio), /今晚的月色真美[\s\S]*月が綺麗 是含蓄告白/, '台词原文内容应完整留在原声上方');
      assert.match(md.slice(iAudio, iVocab), /### 原声 1（0:03\.0）[\s\S]*今夜は月が綺麗ですね/, '原声段应紧接在台词原文之后');
      assert.ok(!md.includes('![['), '仅笔记 Markdown 不应嵌入任何附件');
      assert.ok(!md.includes('[[老友记'), '仅笔记 Markdown 不应有原图 Wikilink');
      assert.ok(!md.includes('data:image'), 'Markdown 不应内嵌 base64 图片');
      assert.ok(!md.includes('data:audio'), 'Markdown 不应内嵌 base64 音频');

      const manifest = JSON.parse(plan.files.find((f) => f.path === OE.OBSIDIAN_MANIFEST_NAME).data);
      assert.equal(manifest.mode, 'notes');
      assert.equal(manifest.includeAssets, false);
      assert.equal(manifest.assetCount, 0);
      assert.deepEqual(manifest.assetFolders, []);
      assert.equal(manifest.noteCount, 4);
      assert.equal(manifest.version, 4);
      assert.deepEqual(plan.assetFolders, []);
      assert.equal(Object.keys(manifest.notes).length, 4);
      assert.equal(manifest.notes.fs_note_1.path, MD1);
      assert.equal(manifest.notes.fs_note_1.mode, 'notes');
      assert.equal(manifest.notes.fs_note_1.assetCount, 0);
      assert.match(manifest.notes.fs_note_1.fingerprint, /^[a-z0-9]{8,}$/);
      assert.equal(plan.writtenNoteCount, 4);
      assert.equal(plan.skippedNoteCount, 0);
      assert.equal(plan.writtenAssetCount, 0);
      assert.equal(OE.obsidianNoteFingerprint(notes[0], { includeAssets: false }), manifest.notes.fs_note_1.fingerprint);
      assert.notEqual(OE.obsidianNoteFingerprint(notes[0], { includeAssets: true }), manifest.notes.fs_note_1.fingerprint, '仅笔记 / 含附件模式指纹应不同');

      // ---- 清理计划：新结构独立资产文件夹（按归类去重）+ 旧版每篇笔记内的 .assets 目录 ----
      const cleanup = OE.buildObsidianCleanupPlan(notes);
      assert.equal(cleanup.noteCount, 4);
      assert.equal(cleanup.assetFolders.length, 3, '资产文件夹按归类合并：老友记影视 / 另一部剧影视 / 未归类');
      assert.deepEqual(cleanup.assetFolders, ['老友记影视资产.assets', '另一部剧影视资产.assets', '未归类资产.assets']);
      assert.equal(cleanup.legacyAssetDirs.length, 4);
      assert.ok(cleanup.legacyAssetDirs.includes(LEGACY_ASSET1));
      assert.ok(cleanup.legacyAssetDirs.includes('未归类/未归类笔记.assets'));
      assert.ok(cleanup.legacyAssetDirs.some((d) => /今晚的月色真美 \(.+\)\.assets$/.test(d)), `重名旧目录应带短 id：${JSON.stringify(cleanup.legacyAssetDirs)}`);
      assert.deepEqual(cleanup.targets, [...cleanup.assetFolders, ...cleanup.legacyAssetDirs]);

      // ---- 可选：含附件 ----
      const full = OE.buildObsidianPlan(notes, { exportedAt: NOW, includeAssets: true });
      assert.equal(full.mode, 'full');
      assert.equal(full.includeAssets, true);
      assert.equal(full.assetCount, 3 + 2 + 2 + 3, '4 篇：每篇 2 图；第 1 / 第 4 篇各 +1 原声');
      const fpaths = full.files.map((f) => f.path);
      assert.ok(fpaths.includes(MD1));
      assert.ok(fpaths.includes(ANN_PATH));
      assert.ok(fpaths.includes(ORIG_PATH));
      assert.ok(fpaths.includes(WAV_PATH));
      assert.ok(fpaths.includes(SIDECAR_PATH));
      assert.ok(fpaths.includes(OE.OBSIDIAN_MANIFEST_NAME));
      assert.equal(full.files.length, 4 + 10 + 4 + 1, '4 篇笔记 + 10 个图片/原声附件 + 4 份侧车 + 清单');
      const fullMd = full.files.find((f) => f.path === MD1).data;
      assert.match(fullMd, /attachments: true/);
      assert.match(fullMd, /!\[\[老友记 S01E03 · 今晚的月色真美 - 批注\.png\]\]/);
      assert.match(fullMd, /> 原图：\[\[老友记 S01E03 · 今晚的月色真美 - 原图\.jpg\]\]/);
      assert.match(fullMd, /!\[\[老友记 S01E03 · 今晚的月色真美 - 原声1\.wav\]\]/);
      const fiDialogue = fullMd.indexOf('## 台词原文');
      const fiAudio = fullMd.indexOf('## 原声');
      const fiVocab = fullMd.indexOf('## 生词与表达');
      assert.ok(fiDialogue >= 0 && fiAudio > fiDialogue && fiAudio < fiVocab, '含附件模式原声也应位于台词原文下方、生词之前');
      assert.match(fullMd.slice(fiAudio, fiVocab), /!\[\[老友记 S01E03 · 今晚的月色真美 - 原声1\.wav\]\]/);
      assert.ok(!fullMd.includes('data:image'));
      assert.ok(!fullMd.includes('data:audio'));
      const fullManifest = JSON.parse(full.files.find((f) => f.path === OE.OBSIDIAN_MANIFEST_NAME).data);
      assert.equal(fullManifest.mode, 'full');
      assert.equal(fullManifest.assetCount, 10);
      assert.equal(fullManifest.version, 4);
      assert.equal(fullManifest.notes.fs_note_1.mode, 'full');
      assert.equal(fullManifest.notes.fs_note_1.assetCount, 3);
      assert.equal(fullManifest.notes.fs_note_2.assetCount, 2);
      assert.equal(fullManifest.notes.fs_note_dup.assetCount, 3, '重名笔记也有独立清单条目');
      assert.equal(full.writtenNoteCount, 4);
      assert.equal(full.skippedNoteCount, 0);
      assert.equal(full.writtenAssetCount, 10);
      assert.deepEqual(fullManifest.assetFolders, ['老友记影视资产.assets', '另一部剧影视资产.assets', '未归类资产.assets']);
      assert.deepEqual(full.assetFolders, fullManifest.assetFolders);
      assert.ok(full.folders.includes(ASSET1), '资产文件夹与归类笔记文件夹平行（同级）');
      assert.ok(!full.files.some((f) => f.path.startsWith('老友记影视/老友记 S01E03 · 今晚的月色真美.assets/')), '资产不应再写进笔记文件夹内部');
      assert.ok(!full.folders.some((f) => f.startsWith('老友记影视/')), '笔记文件夹内不应再有子资产目录');

      // 附件字节与原始 data URL 完全一致
      const annFile = full.files.find((f) => f.path === ANN_PATH);
      const origFile = full.files.find((f) => f.path === ORIG_PATH);
      const wavFile = full.files.find((f) => f.path === WAV_PATH);
      assert.deepEqual(Buffer.from(annFile.data).toString('base64'), IMG_ANN);
      assert.deepEqual(Buffer.from(origFile.data).toString('base64'), IMG_ORIG);
      assert.deepEqual(Buffer.from(wavFile.data), Buffer.from(WAV_BYTES));
      const sidecar = JSON.parse(full.files.find((f) => f.path === SIDECAR_PATH).data);
      assert.equal(sidecar.note.id, 'fs_note_1');
      assert.deepEqual(sidecar.note.strokes, [{ color: '#ff5a3c', tool: 'pen', points: [[0.1, 0.2], [0.3, 0.4]] }]);
      assert.deepEqual(sidecar.note.analysis, { dialogue: [{ original: '今夜は月が綺麗ですね' }], vocabulary: [{ word: '月' }] });
      assert.equal(sidecar.note.comments[0].text, '月が綺麗 = 含蓄的告白');
      assert.equal(sidecar.note.baseImage, undefined);
      assert.equal(sidecar.note.annotatedImage, undefined);
      assert.equal(sidecar.note.audioClips[0].dataUrl, undefined);
      assert.equal(sidecar.files.audio[0].name, WAV_PATH.split('/').pop());
      assert.equal(sidecar.files.annotatedImage, ANN_PATH);
      assert.equal(sidecar.files.originalImage, ORIG_PATH);

      // ---- 增量导入：指纹相同直接跳过；仅变化笔记生成文件；force 忽略标记 ----
      const incPlan = OE.buildObsidianPlan(notes, { exportedAt: NOW + 1000, previousManifest: manifest });
      assert.equal(incPlan.writtenNoteCount, 0);
      assert.equal(incPlan.skippedNoteCount, 4);
      assert.equal(incPlan.assetCount, 0);
      assert.equal(incPlan.files.length, 1, '全部跳过时只重写清单');
      assert.equal(incPlan.files[0].path, OE.OBSIDIAN_MANIFEST_NAME);
      assert.deepEqual(incPlan.skippedNotePaths.sort(), [MD1, '另一部剧影视/另一部剧 第一集.md', '未归类/未归类笔记.md', incPlan.skippedNotePaths.find((p) => /老友记影视\/老友记 S01E03 · 今晚的月色真美 \(.+\)\.md$/.test(p))].sort());
      const incManifest = JSON.parse(incPlan.files[0].data);
      assert.equal(incManifest.notes.fs_note_1.fingerprint, manifest.notes.fs_note_1.fingerprint);
      assert.equal(incManifest.notes.fs_note_1.path, MD1);
      assert.equal(incManifest.exportedAt, new Date(NOW + 1000).toISOString());
      const asyncInc = await OE.buildObsidianPlanAsync(notes, { exportedAt: NOW + 1000, previousManifest: manifest, yieldFn: async () => {} });
      assert.deepEqual(asyncInc.files.map((f) => f.path), incPlan.files.map((f) => f.path));
      assert.deepEqual(asyncInc.files.map((f) => f.data), incPlan.files.map((f) => f.data));

      const changedNotes = notes.map((n) => ({ ...n }));
      changedNotes[0].content = `${changedNotes[0].content}\n\n**补充**：新增一行。`;
      changedNotes[0].updatedAt = NOW + 5000;
      const incChanged = OE.buildObsidianPlan(changedNotes, { exportedAt: NOW + 2000, previousManifest: manifest });
      assert.equal(incChanged.writtenNoteCount, 1);
      assert.equal(incChanged.skippedNoteCount, 3);
      assert.deepEqual(incChanged.files.map((f) => f.path).sort(), [MD1, OE.OBSIDIAN_MANIFEST_NAME].sort(), '仅变化笔记的 .md + 清单');
      assert.ok(incChanged.files.some((f) => f.path === MD1 && f.data.includes('新增一行')));
      const incChangedManifest = JSON.parse(incChanged.files.find((f) => f.path === OE.OBSIDIAN_MANIFEST_NAME).data);
      assert.notEqual(incChangedManifest.notes.fs_note_1.fingerprint, manifest.notes.fs_note_1.fingerprint);
      assert.equal(incChangedManifest.notes.fs_note_2.fingerprint, manifest.notes.fs_note_2.fingerprint, '未变化条目保留并保持指纹');

      // 含附件增量：全部未变 → 仅清单；改一篇 → 只重写该篇 md + 资产 + 侧车
      const fullInc = OE.buildObsidianPlan(notes, { exportedAt: NOW + 3000, includeAssets: true, previousManifest: fullManifest });
      assert.equal(fullInc.writtenNoteCount, 0);
      assert.equal(fullInc.skippedNoteCount, 4);
      assert.equal(fullInc.assetCount, 10);
      assert.equal(fullInc.files.length, 1);
      assert.deepEqual(fullInc.assetFolders, fullManifest.assetFolders);
      const fullChangedNotes = notes.map((n) => ({ ...n }));
      fullChangedNotes[0] = { ...fullChangedNotes[0], content: `${fullChangedNotes[0].content}\n\n改动`, updatedAt: NOW + 6000 };
      const fullIncChanged = OE.buildObsidianPlan(fullChangedNotes, { exportedAt: NOW + 4000, includeAssets: true, previousManifest: fullManifest });
      assert.equal(fullIncChanged.writtenNoteCount, 1);
      assert.equal(fullIncChanged.skippedNoteCount, 3);
      assert.deepEqual(fullIncChanged.files.map((f) => f.path).sort(), [MD1, ANN_PATH, ORIG_PATH, WAV_PATH, SIDECAR_PATH, OE.OBSIDIAN_MANIFEST_NAME].sort());
      assert.equal(fullIncChanged.assetCount, 10);
      assert.equal(fullIncChanged.writtenAssetCount, 3);

      // force 忽略标记全量生成；旧版无 notes 清单也全部重写
      const forced = OE.buildObsidianPlan(notes, { exportedAt: NOW + 5000, previousManifest: manifest, force: true });
      assert.equal(forced.writtenNoteCount, 4);
      assert.equal(forced.skippedNoteCount, 0);
      assert.equal(forced.files.length, 5);
      const legacyManifest = { ...manifest };
      delete legacyManifest.notes;
      const afterLegacy = OE.buildObsidianPlan(notes, { exportedAt: NOW + 6000, previousManifest: legacyManifest });
      assert.equal(afterLegacy.writtenNoteCount, 4);
      assert.equal(afterLegacy.skippedNoteCount, 0);

      // 指纹灵敏度：正文 / 标签 / 原声 / 图片 / 批注 / 模式变化都会变化
      const baseFp = OE.obsidianNoteFingerprint(notes[0], { includeAssets: false });
      assert.notEqual(baseFp, OE.obsidianNoteFingerprint({ ...notes[0], content: 'changed' }, { includeAssets: false }));
      assert.notEqual(baseFp, OE.obsidianNoteFingerprint({ ...notes[0], tags: ['新标签'] }, { includeAssets: false }));
      assert.notEqual(baseFp, OE.obsidianNoteFingerprint({ ...notes[0], annotatedImage: `data:image/png;base64,${IMG_ORIG}` }, { includeAssets: false }));
      assert.notEqual(baseFp, OE.obsidianNoteFingerprint({ ...notes[0], comments: [{ id: 'c1', text: '改过的批注' }] }, { includeAssets: false }));
      assert.notEqual(baseFp, OE.obsidianNoteFingerprint({ ...notes[0], audioClips: [{ ...notes[0].audioClips[0], text: '改过的台词' }] }, { includeAssets: false }));
      assert.equal(baseFp, OE.obsidianNoteFingerprint(notes[0], { includeAssets: false }), '相同输入指纹稳定');

      // ---- 异步分片计划：与同步计划逐文件一致，并回调进度 / 让出主线程 ----
      let yields = 0;
      const progress = [];
      const asyncPlan = await OE.buildObsidianPlanAsync(notes, {
        exportedAt: NOW, includeAssets: false,
        onProgress: (done, total) => progress.push([done, total]),
        yieldFn: async () => { yields += 1; await new Promise((r) => setTimeout(r, 0)); },
      });
      assert.ok(yields >= 5, `异步仅笔记计划应多次让出主线程：${yields}`);
      assert.deepEqual(progress.at(-1), [4, 4]);
      assert.deepEqual(asyncPlan.files.map((f) => f.path), plan.files.map((f) => f.path));
      assert.deepEqual(asyncPlan.files.map((f) => f.data), plan.files.map((f) => f.data));
      let yieldsFull = 0;
      const asyncFull = await OE.buildObsidianPlanAsync(notes, {
        exportedAt: NOW, includeAssets: true,
        yieldFn: async () => { yieldsFull += 1; await new Promise((r) => setTimeout(r, 0)); },
      });
      assert.ok(yieldsFull > yields, `含附件时应在附件解析之间额外让出主线程：${yieldsFull} vs ${yields}`);
      assert.deepEqual(asyncFull.files.map((f) => f.path), full.files.map((f) => f.path));
      for (let i = 0; i < full.files.length; i += 1) {
        const a = asyncFull.files[i].data; const b = full.files[i].data;
        if (typeof a === 'string') assert.equal(a, b);
        else assert.deepEqual(Buffer.from(a), Buffer.from(b));
      }

      // ---- 同步 / 异步 ZIP 字节一致 ----
      const zip = OE.buildObsidianZip(plan);
      assert.equal(zip[0], 0x50); assert.equal(zip[1], 0x4b);
      const entries = unzipStore(zip);
      assert.ok(entries.has('老友记影视/'));
      assert.ok(entries.has('未归类/'));
      assert.ok(entries.has(MD1));
      assert.ok(entries.has(OE.OBSIDIAN_MANIFEST_NAME));
      assert.ok(![...entries.keys()].some((k) => k.includes('.assets')), '仅笔记 ZIP 不含 .assets');
      assert.equal(new TextDecoder().decode(entries.get(MD1)), md);
      const zipProgress = [];
      const zipAsync = await OE.buildObsidianZipAsync(plan, {
        when: plan.exportedAt,
        onProgress: (done, total, p) => zipProgress.push([done, total, p]),
        yieldFn: async () => { await new Promise((r) => setTimeout(r, 0)); },
      });
      assert.deepEqual(Buffer.from(zipAsync), Buffer.from(zip), '异步 ZIP 应与同步 ZIP 字节完全一致');
      assert.equal(zipProgress.at(-1)[0], zipProgress.at(-1)[1]);
      assert.ok(zipProgress.at(-1)[0] > 5);

      const fullZip = OE.buildObsidianZip(full);
      const fe = unzipStore(fullZip);
      assert.ok(fe.has(`${ASSET1}/`));
      assert.equal(new TextDecoder().decode(fe.get(MD1)), fullMd);
      assert.deepEqual(Buffer.from(fe.get(ANN_PATH)).toString('base64'), IMG_ANN);
      assert.deepEqual(Buffer.from(fe.get(WAV_PATH)), Buffer.from(WAV_BYTES));

      assert.match(OE.obsidianZipName(NOW), /^FrameLingo-Obsidian-\d{8}-\d{4}\.zip$/);
      assert.equal(OE.parseDataUrl('not-a-data-url'), null);
      assert.equal(OE.sanitizeObsidianFilename('a/b\\c:d*e?f"g<h>i|j#k^l[m]  . ', 'fallback'), 'a b c d e f g h i j k l m');
      assert.equal(OE.mimeExt('audio/wav'), 'wav');
      assert.equal(OE.mimeExt('image/jpeg'), 'jpg');
      assert.equal(OE.obsidianFolderForNote({ category: '' }), '未归类');
      assert.equal(OE.obsidianFolderForNote({ category: '老友记' }), '老友记影视');
      assert.equal(OE.obsidianFolderForNote({ category: '老友记影视' }), '老友记影视');

      // 原声插入规则：没有「## 台词原文」时退回正文末尾；遇到 --- 分隔线也视为小节结束
      const fallback = OE.placeAudioUnderDialogue('## 画面说明\n\n没有台词。\n\n## 生词与表达\n\n- x', ['## 原声', '', '### 原声 1（0:02.0）', '', '只在这里']);
      assert.ok(fallback.indexOf('## 画面说明') < fallback.indexOf('## 原声'), '无台词原文小节时应追加在正文末尾');
      assert.ok(fallback.endsWith('## 原声\n\n### 原声 1（0:02.0）\n\n只在这里'));
      const beforeRule = OE.placeAudioUnderDialogue('## 台词原文\n\n> hello\n\n---\n\n**记住这一句**：hi', ['## 原声', '', '### 原声 1（0:02.0）', '', 'hello']);
      assert.ok(beforeRule.indexOf('> hello') < beforeRule.indexOf('## 原声') && beforeRule.indexOf('## 原声') < beforeRule.indexOf('---'), '原声应插在台词原文小节结束（---）之前');
      assert.ok(OE.placeAudioUnderDialogue('', ['## 原声', '', 'only']) === '## 原声\n\nonly', '正文为空时直接返回原声段');
    });

    // ============================================================
    await step('O2 桌面直写：默认仅笔记 + 进度百分比；勾选后资产进入同级独立资产文件夹；一键清理后笔记保留；重复导入复用授权', async () => {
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

      // 打开模态框：默认仅笔记（复选框未勾选）+ 进度条结构；Esc 只关闭模态框
      await page.click('#btn-notes-obsidian');
      await page.locator('#modal-obsidian:not(.hidden)').waitFor({ state: 'visible' });
      assert.equal(await page.locator('#obs-target-name').innerText(), '尚未选择');
      assert.equal(await page.locator('#obs-include-assets').isChecked(), false, '默认不应勾选附件');
      assert.match(await page.locator('#obs-format-hint').innerText(), /只生成轻量 \.md 笔记/);
      assert.equal(await page.locator('#obs-progress-track').getAttribute('role'), 'progressbar');
      await page.screenshot({ path: path.join(SHOT_DIR, 'v244-obsidian-modal.png'), animations: 'disabled' });
      await page.keyboard.press('Escape');
      await page.locator('#modal-obsidian').waitFor({ state: 'hidden' });
      assert.equal(await page.evaluate(() => window.__frameLingo.state.view), 'workspace');

      // 再次打开并一键导入：默认仅笔记
      await page.click('#btn-notes-obsidian');
      await page.locator('#modal-obsidian:not(.hidden)').waitFor({ state: 'visible' });
      await startProgressLog(page);
      await page.click('#obs-import-btn');
      await page.locator('#obs-result.is-success').waitFor({ state: 'visible', timeout: 15000 });
      const resText = await page.locator('#obs-result').innerText();
      assert.match(resText, /已导入 3 篇笔记/);
      assert.match(resText, /仅笔记/);
      assert.match(await page.locator('#obs-target-name').innerText(), /vault-test/);
      assert.equal(await page.evaluate(() => window.__pickCalls), 1, '首次导入应只弹一次文件夹选择器');
      // 进度条走过多步中间值并停在 100%
      const pctLog = await readProgressLog(page);
      assert.ok(pctLog.includes('100%'), `进度最终应为 100%：${pctLog}`);
      assert.ok(pctLog.some((x) => x !== '0%' && x !== '100%'), `进度应显示中间百分比：${pctLog}`);
      assert.equal(await page.locator('#obs-progress-track').getAttribute('aria-valuenow'), '100');
      assert.equal(await page.locator('#obs-progress-pct').innerText(), '100%');
      let status = await page.evaluate(() => window.__frameLingo.obsidian.status());
      assert.equal(status.lastResult.ok, true);
      assert.equal(status.lastResult.kind, 'direct');
      assert.equal(status.lastResult.mode, 'notes');
      assert.equal(status.lastResult.includeAssets, false);
      assert.equal(status.lastResult.noteCount, 3);
      assert.equal(status.lastResult.assetCount, 0);
      assert.equal(status.targetName, 'vault-test');
      let tree = await readOpfsTree(page, 'vault-test');
      const notesOnlyExpected = OE.buildObsidianPlan(notes, { exportedAt: status.lastResult.exportedAt });
      assert.deepEqual(Object.keys(tree).sort(), notesOnlyExpected.files.map((f) => f.path).sort(), '默认只应写入 .md 与清单');
      assert.ok(!Object.keys(tree).some((k) => k.includes('.assets')), '默认导入不应生成 .assets');
      assert.equal(Object.keys(tree).filter((k) => k.endsWith('.md')).length, 3);
      assert.ok(tree['老友记影视/老友记 S01E03 · 今晚的月色真美.md']);
      assert.ok(tree['另一部剧影视/另一部剧 第一集.md']);
      assert.ok(tree['未归类/未归类笔记.md']);
      const mdOnly = tree['老友记影视/老友记 S01E03 · 今晚的月色真美.md'].text;
      assert.match(mdOnly, /attachments: false/);
      assert.match(mdOnly, /今夜は月が綺麗ですね/);
      assert.ok(!mdOnly.includes('![['));
      assert.ok(!mdOnly.includes('data:image'));
      await clearToasts(page);
      await page.screenshot({ path: path.join(SHOT_DIR, 'v244-obsidian-imported.png'), animations: 'disabled' });

      // 增量导入：内容未变化时再次导入直接跳过全部笔记，不重写 Markdown，仅更新清单
      await page.click('#obs-import-btn');
      await waitFn(page, () => {
        const st = window.__frameLingo.obsidian.status();
        return st.lastResult?.kind === 'direct' && st.lastResult?.writtenNoteCount === 0 && st.lastResult?.skippedNoteCount === 3 && !st.busy;
      }, 15000, 'incremental skip notes-only');
      assert.match(await page.locator('#obs-result').innerText(), /没有需要更新的笔记/);
      assert.match(await page.locator('#obs-result').innerText(), /3 篇笔记都没有变化/);
      status = await page.evaluate(() => window.__frameLingo.obsidian.status());
      assert.equal(status.lastResult.files, 1, '全部跳过时只更新清单');
      assert.equal(status.lastResult.writtenNoteCount, 0);
      assert.equal(status.lastResult.skippedNoteCount, 3);
      assert.equal(await page.evaluate(() => window.__pickCalls), 1);
      const skippedTree = await readOpfsTree(page, 'vault-test');
      assert.deepEqual(Object.keys(skippedTree).sort(), notesOnlyExpected.files.map((f) => f.path).sort());
      assert.equal(skippedTree['老友记影视/老友记 S01E03 · 今晚的月色真美.md'].text, mdOnly);

      // 勾选附件 → 含附件导入（字节完整，资产单独放在与笔记文件夹同级的独立资产文件夹）
      await page.check('#obs-include-assets');
      assert.match(await page.locator('#obs-format-hint').innerText(), /影视资产\.assets\//);
      assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('fl.obsidianPrefs.v1') || '{}').includeAssets), true);
      await page.click('#obs-import-btn');
      await waitFn(page, () => {
        const st = window.__frameLingo.obsidian.status();
        return st.lastResult?.ok === true && st.lastResult?.includeAssets === true && !st.busy;
      }, 15000, 'full import');
      assert.match(await page.locator('#obs-result').innerText(), /7 个附件/);
      status = await page.evaluate(() => window.__frameLingo.obsidian.status());
      assert.equal(status.lastResult.mode, 'full');
      assert.equal(status.lastResult.assetCount, 7);
      tree = await readOpfsTree(page, 'vault-test');
      const fullExpected = OE.buildObsidianPlan(notes, { exportedAt: status.lastResult.exportedAt, includeAssets: true });
      assert.deepEqual(Object.keys(tree).sort(), fullExpected.files.map((f) => f.path).sort(), '含附件应写入计划中的全部文件');
      assert.ok(Object.keys(tree).some((k) => k.startsWith(`${ASSET1}/`)), '资产应写入独立资产文件夹');
      assert.ok(Object.keys(tree).some((k) => k.startsWith('未归类资产.assets/')));
      assert.equal(Object.keys(tree).filter((k) => k.endsWith('.md')).length, 3, '只有 3 篇 .md 笔记');
      assert.ok(!Object.keys(tree).some((k) => k.startsWith('老友记影视/老友记 S01E03 · 今晚的月色真美.assets/')), '资产不应再写入笔记文件夹内部');
      assert.ok(!Object.keys(tree).some((k) => k.startsWith('另一部剧影视/') && !k.endsWith('.md')), '另一部剧影视 文件夹应只含 Markdown');
      const mdFull = tree['老友记影视/老友记 S01E03 · 今晚的月色真美.md'].text;
      assert.match(mdFull, /!\[\[老友记 S01E03 · 今晚的月色真美 - 批注\.png\]\]/);
      assert.match(mdFull, /!\[\[老友记 S01E03 · 今晚的月色真美 - 原声1\.wav\]\]/);
      assert.equal(tree[ANN_PATH].b64, IMG_ANN);
      assert.equal(tree[ORIG_PATH].b64, IMG_ORIG);
      assert.equal(tree[WAV_PATH].b64, WAV_B64);
      const sidecar = JSON.parse(tree[SIDECAR_PATH].text);
      assert.equal(sidecar.note.id, 'fs_note_1');
      assert.equal(sidecar.note.strokes.length, 1);
      assert.equal(sidecar.note.comments[0].text, '月が綺麗 = 含蓄的告白');

      // 一键清理附件：确认后删除全部 .assets，保留 Markdown 与清单
      await page.click('#obs-clean-btn');
      await page.locator('#modal-confirm:not(.hidden)').waitFor({ state: 'visible' });
      assert.match(await page.locator('#confirm-message').innerText(), /3 个资产文件夹/);
      await page.click('#confirm-ok');
      await waitFn(page, () => {
        const st = window.__frameLingo.obsidian.status();
        return st.lastResult?.kind === 'cleanup' && !st.busy;
      }, 15000, 'cleanup');
      assert.match(await page.locator('#obs-result').innerText(), /已清理 3 个资产文件夹/);
      assert.match(await page.locator('#obs-result').innerText(), /已刷新 3 篇轻量笔记/);
      status = await page.evaluate(() => window.__frameLingo.obsidian.status());
      assert.equal(status.lastResult.ok, true);
      assert.equal(status.lastResult.removed, 3);
      assert.equal(status.lastResult.assetFolders, 3);
      assert.equal(status.lastResult.legacyAssetDirs, 3);
      assert.equal(status.lastResult.targetCount, 6);
      assert.equal(status.lastResult.refreshed, 3);
      assert.equal(status.includeAssets, false, '清理后应自动回到仅笔记模式');
      assert.equal(await page.locator('#obs-include-assets').isChecked(), false, '清理后复选框应自动取消勾选');
      tree = await readOpfsTree(page, 'vault-test');
      assert.ok(!Object.keys(tree).some((k) => k.includes('.assets')), `清理后不应再有 .assets：${Object.keys(tree)}`);
      assert.deepEqual(Object.keys(tree).sort(), notesOnlyExpected.files.map((f) => f.path).sort(), '清理后应保留全部 Markdown 与清单');
      assert.equal(tree['老友记影视/老友记 S01E03 · 今晚的月色真美.md'].text, mdOnly, '清理后 Markdown 应刷新为无附件嵌入的轻量版本');
      await clearToasts(page);
      await page.screenshot({ path: path.join(SHOT_DIR, 'v244-obsidian-cleaned.png'), animations: 'disabled' });

      // 清理后清单已是仅笔记指纹：再次导入全部跳过，不弹选择器
      await page.click('#obs-import-btn');
      await waitFn(page, () => {
        const st = window.__frameLingo.obsidian.status();
        return st.lastResult?.ok === true && st.lastResult?.kind === 'direct' && st.lastResult?.mode === 'notes' && st.lastResult?.writtenNoteCount === 0 && st.lastResult?.skippedNoteCount === 3 && !st.busy;
      }, 15000, 'second notes import skipped');
      assert.match(await page.locator('#obs-result').innerText(), /没有需要更新的笔记/);
      assert.equal(await page.evaluate(() => window.__pickCalls), 1, '已选目录后再次导入应直接复用，不再弹选择器');

      // 新增一篇笔记后再导入：只写新增笔记的 .md + 清单，其它 3 篇直接跳过
      await page.evaluate(() => {
        window.__frameLingo.notes.notes.push({
          id: 'fs_note_new', title: '新增增量笔记', category: '老友记', tags: ['测试'], content: '## 台词原文\n\n> 新增内容\n\n## 生词与表达\n\n- **新**：new', videoName: 'new.mp4', time: 1,
          viewCount: 0, listenCount: 0, baseImage: '', annotatedImage: '', audioClips: [], comments: [], strokes: [], createdAt: Date.now() - 1000, updatedAt: Date.now(),
        });
      });
      await page.click('#obs-import-btn');
      await waitFn(page, () => {
        const st = window.__frameLingo.obsidian.status();
        return st.lastResult?.kind === 'direct' && st.lastResult?.writtenNoteCount === 1 && st.lastResult?.skippedNoteCount === 3 && !st.busy;
      }, 15000, 'incremental new note');
      assert.match(await page.locator('#obs-result').innerText(), /已导入 1 篇笔记/);
      assert.match(await page.locator('#obs-result').innerText(), /跳过 3 篇未变化/);
      status = await page.evaluate(() => window.__frameLingo.obsidian.status());
      assert.equal(status.lastResult.files, 2, '只写新增笔记 .md + 清单');
      tree = await readOpfsTree(page, 'vault-test');
      assert.ok(tree['老友记影视/新增增量笔记.md']);
      assert.match(tree['老友记影视/新增增量笔记.md'].text, /新增内容/);
      assert.equal(tree['老友记影视/老友记 S01E03 · 今晚的月色真美.md'].text, mdOnly, '未变化笔记不被重写');
      assert.equal(Object.keys(tree).filter((k) => k.endsWith('.md')).length, 4);
      const incrementalManifest = JSON.parse(tree[OE.OBSIDIAN_MANIFEST_NAME].text);
      assert.equal(incrementalManifest.notes.fs_note_new.mode, 'notes');
      assert.equal(incrementalManifest.notes.fs_note_new.path, '老友记影视/新增增量笔记.md');
      assert.equal(incrementalManifest.noteCount, 4);

      // 本次全量重导：忽略标记重新写入全部 4 篇；成功后一次性开关自动恢复未勾选
      await page.check('#obs-force-full');
      assert.equal(await page.evaluate(() => window.__frameLingo.obsidian.status().forceFull), true);
      await page.click('#obs-import-btn');
      await waitFn(page, () => {
        const st = window.__frameLingo.obsidian.status();
        return st.lastResult?.kind === 'direct' && st.lastResult?.writtenNoteCount === 4 && st.lastResult?.skippedNoteCount === 0 && !st.busy;
      }, 15000, 'force full reimport');
      assert.match(await page.locator('#obs-result').innerText(), /已导入 4 篇笔记/);
      status = await page.evaluate(() => window.__frameLingo.obsidian.status());
      assert.equal(status.lastResult.forceFull, true);
      assert.equal(status.forceFull, false, '全量重导完成后自动恢复增量模式');
      assert.equal(await page.locator('#obs-force-full').isChecked(), false, '全量重导复选框自动取消');
      assert.equal(status.lastResult.files, 5, '4 篇 .md + 清单');
      tree = await readOpfsTree(page, 'vault-test');
      assert.equal(Object.keys(tree).filter((k) => k.endsWith('.md')).length, 4);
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
    await step('O3 桌面 ZIP 导入包：默认仅笔记 ZIP（无 .assets），勾选附件后 ZIP 含 WAV 原字节；结果文案与进度正确', async () => {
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
      await startProgressLog(page);

      // 默认：仅笔记 ZIP
      const [download] = await Promise.all([
        page.waitForEvent('download', { timeout: 10000 }),
        page.click('#obs-zip-btn'),
      ]);
      const fname = download.suggestedFilename();
      assert.match(fname, /^FrameLingo-Obsidian-\d{8}-\d{4}\.zip$/);
      const zipPath = path.join(TMP_DIR, fname);
      await download.saveAs(zipPath);
      let entries = unzipStore(new Uint8Array(fs.readFileSync(zipPath)));
      assert.ok(entries.has('老友记影视/'));
      assert.ok(entries.has('另一部剧影视/'));
      assert.ok(entries.has('未归类/'));
      assert.ok(entries.has('老友记影视/老友记 S01E03 · 今晚的月色真美.md'));
      assert.ok(entries.has(OE.OBSIDIAN_MANIFEST_NAME));
      assert.ok(![...entries.keys()].some((k) => k.includes('.assets')), '默认 ZIP 不应包含附件');
      let resultText = await page.locator('#obs-result').innerText();
      assert.match(resultText, /已生成 ZIP 导入包/);
      assert.match(resultText, /3 篇笔记/);
      assert.match(resultText, /仅笔记/);
      let status = await page.evaluate(() => window.__frameLingo.obsidian.status());
      assert.equal(status.lastResult.ok, true);
      assert.equal(status.lastResult.kind, 'zip');
      assert.equal(status.lastResult.mode, 'notes');
      assert.equal(status.lastResult.noteCount, 3);
      assert.equal(status.lastResult.assetCount, 0);
      assert.ok(status.lastResult.bytes > 500);
      const pctLog = await readProgressLog(page);
      assert.ok(pctLog.includes('100%') && pctLog.some((x) => x !== '0%' && x !== '100%'), `ZIP 进度应显示中间值：${pctLog}`);

      // 勾选附件：含附件 ZIP
      await page.check('#obs-include-assets');
      const [download2] = await Promise.all([
        page.waitForEvent('download', { timeout: 10000 }),
        page.click('#obs-zip-btn'),
      ]);
      const zipPath2 = path.join(TMP_DIR, 'full-' + download2.suggestedFilename());
      await download2.saveAs(zipPath2);
      entries = unzipStore(new Uint8Array(fs.readFileSync(zipPath2)));
      assert.ok(entries.has(ANN_PATH));
      assert.ok(entries.has(ORIG_PATH));
      assert.ok(entries.has(WAV_PATH));
      assert.ok(entries.has(SIDECAR_PATH));
      assert.ok(entries.has(OE.OBSIDIAN_MANIFEST_NAME));
      const md = new TextDecoder().decode(entries.get('老友记影视/老友记 S01E03 · 今晚的月色真美.md'));
      assert.match(md, /!\[\[老友记 S01E03 · 今晚的月色真美 - 原声1\.wav\]\]/);
      assert.deepEqual(Buffer.from(entries.get(WAV_PATH)), Buffer.from(WAV_BYTES));
      resultText = await page.locator('#obs-result').innerText();
      assert.match(resultText, /7 个附件/);
      status = await page.evaluate(() => window.__frameLingo.obsidian.status());
      assert.equal(status.lastResult.ok, true);
      assert.equal(status.lastResult.kind, 'zip');
      assert.equal(status.lastResult.mode, 'full');
      assert.equal(status.lastResult.noteCount, 3);
      assert.equal(status.lastResult.assetCount, 7);
      // Esc 关闭模态框
      await page.keyboard.press('Escape');
      await page.locator('#modal-obsidian').waitFor({ state: 'hidden' });
      assert.deepEqual(errors, [], 'O3 无脚本错误');
      await context.close();
      currentPage = null;
    });

    // ============================================================
    await step('O4 Android 假原生桥：默认仅笔记导入 + 进度；勾选附件后 writeObsidianFile 写入独立资产文件夹；deleteObsidianPath 一键清理；ZIP 保存', async () => {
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
          readObsidianFile: (rel, maxBytes) => {
            state.calls.push(['read', rel]);
            if (!state.library.hasObsidianFolder) return JSON.stringify({ ok: false, code: 'no-folder', error: '还没有指定 Obsidian 文件夹' });
            const f = state.files[rel];
            if (!f) return JSON.stringify({ ok: false, code: 'not-found', path: rel, error: '未找到' });
            try {
              const bin = atob(f.base64 || '');
              const bytes = new Uint8Array(bin.length);
              for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
              if (maxBytes && bytes.length > maxBytes) return JSON.stringify({ ok: false, code: 'too-large', error: '文件超过读取上限' });
              return JSON.stringify({ ok: true, path: rel, bytes: bytes.length, text: new TextDecoder().decode(bytes) });
            } catch { return JSON.stringify({ ok: false, code: 'read-failed', error: 'read failed' }); }
          },
          deleteObsidianPath: (rel, recursive) => {
            state.calls.push(['delete', rel, !!recursive]);
            if (!state.library.hasObsidianFolder) return JSON.stringify({ ok: false, code: 'no-folder', error: '还没有指定 Obsidian 文件夹' });
            const prefix = rel.endsWith('/') ? rel : rel + '/';
            const targets = Object.keys(state.files).filter((k) => k === rel || k.startsWith(prefix));
            if (!targets.length) return JSON.stringify({ ok: false, code: 'not-found', path: rel, error: '未找到' });
            for (const k of targets) delete state.files[k];
            return JSON.stringify({ ok: true, path: rel, removed: targets.length });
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
      assert.equal(await page.locator('#obs-include-assets').isChecked(), false);
      await startProgressLog(page);

      // 默认仅笔记导入
      await page.click('#obs-import-btn');
      await page.locator('#obs-result.is-success').waitFor({ state: 'visible', timeout: 12000 });
      assert.match(await page.locator('#obs-target-name').innerText(), /ObsidianVault/);
      let res = await page.evaluate(() => window.__fakeObs);
      assert.ok(res.calls.includes('chooseObsidianFolder'), '首次导入应请求 Android 系统目录选择器');
      assert.equal(res.library.hasObsidianFolder, true);
      assert.equal(res.library.obsidianFolderName, 'ObsidianVault');
      let keys = Object.keys(res.files).sort();
      assert.ok(!keys.some((k) => k.includes('.assets')), '默认仅笔记不应写入附件');
      assert.ok(keys.includes('老友记影视/老友记 S01E03 · 今晚的月色真美.md'));
      assert.ok(keys.includes('另一部剧影视/另一部剧 第一集.md'));
      assert.ok(keys.includes('未归类/未归类笔记.md'));
      assert.ok(keys.includes(OE.OBSIDIAN_MANIFEST_NAME));
      assert.equal(keys.length, 4, '仅笔记：3 篇 .md + 1 份清单');
      const mdOnly = Buffer.from(res.files['老友记影视/老友记 S01E03 · 今晚的月色真美.md'].base64, 'base64').toString('utf8');
      assert.match(mdOnly, /^---\n/);
      assert.match(mdOnly, /attachments: false/);
      assert.ok(!mdOnly.includes('data:image'));
      assert.ok(!mdOnly.includes('![[['));
      assert.match(await page.locator('#obs-result').innerText(), /已导入 3 篇笔记/);
      assert.match(await page.locator('#obs-result').innerText(), /仅笔记/);
      let pctLog = await readProgressLog(page);
      assert.ok(pctLog.includes('100%') && pctLog.some((x) => x !== '0%' && x !== '100%'), `Android 进度应显示中间值：${pctLog}`);

      // 增量：Android 原生 readObsidianFile 读取清单，未变化时再次导入全部跳过
      await page.click('#obs-import-btn');
      await waitFn(page, () => {
        const st = window.__frameLingo.obsidian.status();
        return st.lastResult?.kind === 'direct' && st.lastResult?.writtenNoteCount === 0 && st.lastResult?.skippedNoteCount === 3 && !st.busy;
      }, 12000, 'android incremental skip');
      assert.match(await page.locator('#obs-result').innerText(), /没有需要更新的笔记/);
      res = await page.evaluate(() => window.__fakeObs);
      assert.ok(res.calls.some((c) => Array.isArray(c) && c[0] === 'read' && c[1] === OE.OBSIDIAN_MANIFEST_NAME), 'Android 增量应通过 readObsidianFile 读取清单');
      assert.deepEqual(Object.keys(res.files).sort(), keys, '全部跳过时目标文件集合保持不变');

      // 勾选附件 → 含附件导入
      await page.check('#obs-include-assets');
      await page.click('#obs-import-btn');
      await waitFn(page, () => {
        const st = window.__frameLingo.obsidian.status();
        return st.lastResult?.ok === true && st.lastResult?.includeAssets === true && !st.busy;
      }, 12000, 'android full import');
      res = await page.evaluate(() => window.__fakeObs);
      keys = Object.keys(res.files).sort();
      assert.ok(keys.some((k) => k.startsWith(`${ASSET1}/`)), 'Android 资产应写入独立资产文件夹');
      assert.ok(!keys.some((k) => k.startsWith('老友记影视/老友记 S01E03 · 今晚的月色真美.assets/')), 'Android 资产不应再写进笔记文件夹内部');
      assert.ok(keys.includes(ANN_PATH));
      assert.ok(keys.includes(ORIG_PATH));
      assert.ok(keys.includes(WAV_PATH));
      assert.ok(keys.includes(SIDECAR_PATH));
      assert.equal(res.files[WAV_PATH].base64, WAV_B64);
      assert.match(await page.locator('#obs-result').innerText(), /7 个附件/);

      // 清理附件：deleteObsidianPath 递归删除独立资产文件夹（及旧版 .assets 目录，如有），Markdown 保留
      await page.click('#obs-clean-btn');
      await page.locator('#modal-confirm:not(.hidden)').waitFor({ state: 'visible' });
      await page.click('#confirm-ok');
      await waitFn(page, () => {
        const st = window.__frameLingo.obsidian.status();
        return st.lastResult?.kind === 'cleanup' && !st.busy;
      }, 12000, 'android cleanup');
      assert.match(await page.locator('#obs-result').innerText(), /已清理 3 个资产文件夹/);
      assert.match(await page.locator('#obs-result').innerText(), /已刷新 3 篇轻量笔记/);
      assert.equal(await page.locator('#obs-include-assets').isChecked(), false, '清理后自动回到仅笔记模式');
      res = await page.evaluate(() => window.__fakeObs);
      keys = Object.keys(res.files).sort();
      assert.ok(!keys.some((k) => k.includes('.assets')), `清理后不应再有 .assets：${keys}`);
      assert.ok(keys.includes('老友记影视/老友记 S01E03 · 今晚的月色真美.md'));
      assert.ok(keys.includes('另一部剧影视/另一部剧 第一集.md'));
      assert.ok(keys.includes('未归类/未归类笔记.md'));
      assert.ok(keys.includes(OE.OBSIDIAN_MANIFEST_NAME));
      const mdAfterClean = Buffer.from(res.files['老友记影视/老友记 S01E03 · 今晚的月色真美.md'].base64, 'base64').toString('utf8');
      assert.match(mdAfterClean, /attachments: false/);
      assert.ok(!mdAfterClean.includes('![['));
      const delCalls = res.calls.filter((c) => Array.isArray(c) && c[0] === 'delete');
      assert.equal(delCalls.length, 6, '应调用 6 次 deleteObsidianPath：3 个独立资产文件夹 + 3 个旧版 .assets 目录');
      assert.deepEqual(delCalls.slice(0, 3).map((c) => c[1]), ['老友记影视资产.assets', '另一部剧影视资产.assets', '未归类资产.assets']);
      assert.deepEqual(delCalls.slice(3).map((c) => c[1]), ['老友记影视/老友记 S01E03 · 今晚的月色真美.assets', '另一部剧影视/另一部剧 第一集.assets', '未归类/未归类笔记.assets']);
      assert.ok(delCalls.every((c) => c[2] === true && /\.assets$/.test(c[1])), `deleteObsidianPath 参数应递归且指向资产文件夹 / 旧 .assets：${JSON.stringify(delCalls)}`);

      // ZIP 返回：仅笔记保存到同一个 Obsidian 文件夹，写入 application/zip 与 PK 头
      await page.click('#obs-zip-btn');
      await waitFn(page, () => {
        const st = window.__frameLingo.obsidian.status();
        return st.lastResult?.kind === 'zip' && !st.busy;
      }, 12000, 'android zip');
      const res2 = await page.evaluate(() => window.__fakeObs);
      const zipKey = Object.keys(res2.files).find((k) => /^FrameLingo-Obsidian-\d{8}-\d{4}\.zip$/.test(k));
      assert.ok(zipKey, `应把 ZIP 保存到 Obsidian 文件夹根目录：${Object.keys(res2.files)}`);
      assert.equal(res2.files[zipKey].mime, 'application/zip');
      assert.deepEqual(res2.files[zipKey].head.slice(0, 2), [0x50, 0x4b]);
      assert.match(await page.locator('#obs-result').innerText(), /已生成 ZIP 导入包/);
      assert.match(await page.locator('#obs-result').innerText(), /ObsidianVault/);
      assert.match(await page.locator('#obs-result').innerText(), /仅笔记/);
      const zipEntries = unzipStore(new Uint8Array(Buffer.from(res2.files[zipKey].base64, 'base64')));
      assert.ok(![...zipEntries.keys()].some((k) => k.includes('.assets')), '仅笔记 ZIP 不含附件');
      assert.ok(zipEntries.has('老友记影视/老友记 S01E03 · 今晚的月色真美.md'));
      // 返回键关闭模态框且仍留在笔记模式
      assert.equal(await page.evaluate(() => window.__frameLingo.handleBack()), true);
      await page.locator('#modal-obsidian').waitFor({ state: 'hidden' });
      assert.equal(await page.evaluate(() => window.__frameLingo.state.appMode), 'notes');
      await page.screenshot({ path: path.join(SHOT_DIR, 'v244-obsidian-native-notes-mode.png'), animations: 'disabled' });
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
