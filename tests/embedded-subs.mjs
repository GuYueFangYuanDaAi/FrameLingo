// 内封字幕解封器测试：
//  1) 纯 Node 单元测试：用真实 ffmpeg 生成的 MKV（ASS + SRT 多轨）与 MP4（mov_text 多轨）样本，
//     加上合成的未知长度 EBML 边界样本，校验探测、轨道命名、ASS/SRT/mov_text 抽取与语言偏好；
//  2) HTTP 源测试：用带 Range 的本机小服务模拟 Android 的 /saf-video/<id>；
//  3) Chromium 端到端：打开内封 mov_text 的 MP4 → 自动探测并载入内封字幕 → 切换轨道 →
//     AI 解析引用当前内封字幕 → 与外挂字幕共存 / 切换。
// 运行：npm run test:embedded
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { importPlaywright, findChromium } from '../scripts/browser-env.mjs';
import { startMockAI } from './mock-ai.mjs';
import {
  createFileSource, createUrlSource, detectContainer, probeSubtitleTracks, extractSubtitleTrack,
  extractAllSubtitles, pickPreferredTrack, rankPreferredTracks, cuesToSrt, assToPlain, languageLabel,
} from '../public/js/embedded-subs.js';
import { parseSubtitles } from '../public/js/subtitles.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const FIX = path.join(ROOT, 'tests', 'fixtures', 'embedded');
const MKV_PATH = path.join(FIX, 'sample-mkv.mkv');
const MP4_PATH = path.join(FIX, 'sample-mp4.mp4');
const SHOT_DIR = path.join(ROOT, 'tests', 'screenshots');
const TMP_DIR = path.join(os.tmpdir(), 'framelingo-embedded-test');

const results = [];
async function test(name, fn) {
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
}

// ---------------- 合成 EBML 工具（边界：未知长度 Segment / Cluster、PGS 图形轨、缺省时长） ----------------
function concatBytes(parts) {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
function ebmlId(hex) {
  const bytes = [];
  for (let i = 0; i < hex.length; i += 2) bytes.push(parseInt(hex.slice(i, i + 2), 16));
  return new Uint8Array(bytes);
}
function ebmlSize(n, forceLen = 0) {
  let len = forceLen;
  if (!len) { len = 1; while (n >= Math.pow(2, 7 * len) - 1) len += 1; }
  const out = new Uint8Array(len);
  let v = n;
  for (let i = len - 1; i >= 0; i--) { out[i] = v & 0xff; v = Math.floor(v / 256); }
  out[0] |= (0x80 >> (len - 1));
  return out;
}
function el(idHex, payload) {
  const p = payload instanceof Uint8Array ? payload : concatBytes(payload);
  return concatBytes([ebmlId(idHex), ebmlSize(p.length), p]);
}
function elUnknown(idHex, payload) {
  const p = payload instanceof Uint8Array ? payload : concatBytes(payload);
  return concatBytes([ebmlId(idHex), new Uint8Array([0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]), p]);
}
function uintBytes(n) {
  if (n === 0) return new Uint8Array([0]);
  const bytes = [];
  let v = n;
  while (v > 0) { bytes.unshift(v & 0xff); v = Math.floor(v / 256); }
  return new Uint8Array(bytes);
}
function utf8Bytes(s) { return new TextEncoder().encode(s); }
function simpleBlock(track, relMs, text) {
  return simpleBlockBytes(track, relMs, utf8Bytes(text));
}
function simpleBlockBytes(track, relMs, bytes) {
  const rel = relMs & 0xffff;
  return concatBytes([
    new Uint8Array([0x80 | track]),
    new Uint8Array([(rel >> 8) & 0xff, rel & 0xff]),
    new Uint8Array([0x00]),
    bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes),
  ]);
}
function buildSyntheticMkv() {
  const ebmlHeader = el('1a45dfa3', []);
  const info = el('1549a966', [el('2ad7b1', uintBytes(1000000))]);
  const pgsTrack = el('ae', [
    el('d7', uintBytes(1)), el('83', uintBytes(0x11)), el('86', utf8Bytes('S_HDMV/PGS')),
    el('536e', utf8Bytes('PGS 图形')), el('22b59c', utf8Bytes('eng')), el('88', uintBytes(0)),
  ]);
  const srtTrack = el('ae', [
    el('d7', uintBytes(2)), el('83', uintBytes(0x11)), el('86', utf8Bytes('S_TEXT/UTF8')),
    el('536e', utf8Bytes('中文')), el('22b59c', utf8Bytes('chi')),
    // 不写 FlagDefault：按 Matroska 规范默认值应为 1
  ]);
  const tracks = el('1654ae6b', [pgsTrack, srtTrack]);
  const cluster = elUnknown('1f43b675', [
    el('e7', uintBytes(1000)),
    el('a3', simpleBlock(2, 0, '第一句\nFirst line')),
    el('a3', simpleBlock(2, 3000, '第二句\nSecond line')),
  ]);
  const cues = el('1c53bb6b', []);
  return concatBytes([ebmlHeader, elUnknown('18538067', [info, tracks, cluster, cues])]);
}

// ---------------- 服务器工具 ----------------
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
// 模拟 Android /saf-video：支持 GET（整文件流）与 Range（206）
function startFixtureServer(files) {
  const server = http.createServer((req, res) => {
    try {
      const name = decodeURIComponent((req.url || '/').split('?')[0].replace(/^\//, ''));
      const hit = files[name];
      if (!hit) { res.writeHead(404); res.end('not found'); return; }
      const buf = fs.readFileSync(hit);
      const mime = name.endsWith('.mp4') ? 'video/mp4' : 'video/x-matroska';
      const range = req.headers.range;
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Content-Type', mime);
      if (range) {
        const m = /^bytes=(\d+)-(\d*)$/.exec(range);
        if (!m) { res.writeHead(416, { 'Content-Range': `bytes */${buf.length}` }); res.end(); return; }
        const start = Number(m[1]);
        const end = m[2] === '' ? buf.length - 1 : Math.min(Number(m[2]), buf.length - 1);
        if (start >= buf.length || end < start) { res.writeHead(416, { 'Content-Range': `bytes */${buf.length}` }); res.end(); return; }
        const part = buf.subarray(start, end + 1);
        res.writeHead(206, { 'Content-Range': `bytes ${start}-${end}/${buf.length}`, 'Content-Length': part.length });
        res.end(part);
        return;
      }
      res.writeHead(200, { 'Content-Length': buf.length });
      res.end(buf);
    } catch (err) {
      res.writeHead(500); res.end(String(err));
    }
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({ server, base: `http://127.0.0.1:${port}`, close: () => new Promise((r) => server.close(() => r())) });
    });
  });
}

const startedAt = Date.now();
let app = null;
let mock = null;
let browser = null;
let page = null;

try {
  assert.ok(fs.existsSync(MKV_PATH), '缺少 tests/fixtures/embedded/sample-mkv.mkv');
  assert.ok(fs.existsSync(MP4_PATH), '缺少 tests/fixtures/embedded/sample-mp4.mp4');
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const mkvBuf = fs.readFileSync(MKV_PATH);
  const mp4Buf = fs.readFileSync(MP4_PATH);
  const srcMkv = () => createFileSource(new Blob([mkvBuf]));
  const srcMp4 = () => createFileSource(new Blob([mp4Buf]));

  // ============================================================
  // 一、纯 Node 单元测试
  // ============================================================
  let mkvTracks = [];
  let mp4Tracks = [];

  await test('E1 容器识别与 MKV 多轨探测：ASS 默认轨 / SRT 日文 / SRT 英文的标签、语言与默认标记', async () => {
    assert.equal(await detectContainer(srcMkv()), 'mkv');
    const probed = await probeSubtitleTracks(srcMkv());
    mkvTracks = probed.tracks;
    assert.equal(probed.container, 'mkv');
    assert.deepEqual(mkvTracks.map((t) => t.label), ['简体中文 · ASS · 默认', '日本語 · SRT', 'English · SRT']);
    assert.deepEqual(mkvTracks.map((t) => t.format), ['ass', 'srt', 'srt']);
    assert.deepEqual(mkvTracks.map((t) => t.supported), [true, true, true]);
    assert.deepEqual(mkvTracks.map((t) => t.isDefault), [true, false, false]);
    assert.equal(mkvTracks[0].kind, 'text');
  });

  await test('E2 MKV 内封 ASS 抽取：去掉样式/定位/绘图/注释行，保留双语两行与正确时间', async () => {
    const ex = await extractSubtitleTrack(srcMkv(), mkvTracks[0]);
    assert.equal(ex.cueCount, 3);
    for (const bad of ['{\\an8}', '{\\i1}', '{\\pos', '这是注释行', 'm 0 0 l 20', 'Dialogue:']) {
      assert.ok(!ex.text.includes(bad), `ASS 转换结果不应包含 ${bad}`);
    }
    const cues = parseSubtitles(ex.text);
    assert.equal(cues.length, 3);
    assert.deepEqual(cues[0].lines, ['ねえ、見て。夕日がこんなに近いよ。', '喂，你看。夕阳离我们这么近。']);
    assert.deepEqual(cues[1].lines, ['今日だけは、帰りたくないな。', '就只有今天，真不想回家啊。']);
    assert.deepEqual(cues[2].lines, ['明日も、ここで会える？', '明天也能在这里见面吗？']);
    // ffmpeg matroska 封装会给字幕块加约 23ms 的毫秒对齐偏移，这里留 60ms 容差
    assert.ok(Math.abs(cues[0].start - 0.4) < 0.06 && Math.abs(cues[0].end - 1.8) < 0.06, `cue0 时间 ${cues[0].start}-${cues[0].end}`);
    assert.ok(Math.abs(cues[2].start - 3.6) < 0.06 && Math.abs(cues[2].end - 4.9) < 0.06, `cue2 时间 ${cues[2].start}-${cues[2].end}`);
  });

  await test('E3 MKV 内封 SRT（UTF8）轨抽取：日文轨与英文轨内容正确、时间正确', async () => {
    const ja = await extractSubtitleTrack(srcMkv(), mkvTracks[1]);
    assert.equal(ja.cueCount, 3);
    const jaCues = parseSubtitles(ja.text);
    assert.deepEqual(jaCues.map((c) => c.text), ['ねえ、見て。夕日がこんなに近いよ。', '今日だけは、帰りたくないな。', '明日も、ここで会える？']);
    assert.ok(Math.abs(jaCues[0].start - 0.4) < 0.06 && Math.abs(jaCues[0].end - 1.8) < 0.06);
    const en = await extractSubtitleTrack(srcMkv(), mkvTracks[2]);
    assert.equal(en.cueCount, 3);
    const enCues = parseSubtitles(en.text);
    assert.equal(enCues[0].text, 'Hey, look. The sunset is so close.');
    assert.equal(enCues[2].text, 'Can we meet here again tomorrow?');
  });

  await test('E4 自动选轨偏好：跟随讲解语言，其次默认轨，强制轨降权', async () => {
    assert.equal(pickPreferredTrack(mkvTracks, { lang: 'zh-CN' }).key, mkvTracks[0].key);
    assert.equal(pickPreferredTrack(mkvTracks, { lang: 'en' }).key, mkvTracks[2].key);
    assert.equal(pickPreferredTrack(mkvTracks, { lang: 'ja' }).key, mkvTracks[1].key);
    assert.equal(pickPreferredTrack([], { lang: 'zh-CN' }), null);
    const made = [
      { key: 'a', kind: 'text', format: 'srt', supported: true, language: 'chi', isDefault: false, forced: true, order: 0 },
      { key: 'b', kind: 'text', format: 'srt', supported: true, language: 'chi', isDefault: true, forced: false, order: 1 },
      { key: 'c', kind: 'text', format: 'srt', supported: true, language: 'eng', isDefault: false, forced: false, order: 2 },
    ];
    assert.equal(pickPreferredTrack(made, { lang: 'zh-CN' }).key, 'b', '简中默认全量轨优先于强制轨');
    assert.equal(pickPreferredTrack(made, { lang: 'fr' }).key, 'b', '语言都不匹配时回到默认轨');
    assert.equal(pickPreferredTrack(made.map((t) => ({ ...t, supported: false })), { lang: 'zh-CN' }), null, '只有不支持轨时返回 null');
    // 文本轨优先于 PGS 图形轨；只有 PGS 时选 PGS
    const mixed = [
      { key: 'pgs', kind: 'bitmap', format: 'pgs', supported: true, language: 'chi', isDefault: true, forced: false, order: 0 },
      { key: 'srt', kind: 'text', format: 'srt', supported: true, language: 'jpn', isDefault: false, forced: false, order: 1 },
    ];
    assert.deepEqual(rankPreferredTracks(mixed, { lang: 'zh-CN' }).map((t) => t.key), ['srt'], '有文本轨时优先文本轨');
    assert.deepEqual(rankPreferredTracks([mixed[0]], { lang: 'zh-CN' }).map((t) => t.key), ['pgs'], '只有 PGS 时选 PGS');
    assert.equal(pickPreferredTrack([{ ...mixed[0], supported: false }], { lang: 'zh-CN' }), null);
  });

  await test('E5 MP4 内封 mov_text 探测与抽取：语言/默认标记正确，双语两行保留', async () => {
    assert.equal(await detectContainer(srcMp4()), 'mp4');
    const probed = await probeSubtitleTracks(srcMp4());
    mp4Tracks = probed.tracks;
    assert.equal(probed.container, 'mp4');
    assert.deepEqual(mp4Tracks.map((t) => t.label), ['简体中文 · mov_text · 默认', 'English · mov_text']);
    assert.deepEqual(mp4Tracks.map((t) => t.format), ['tx3g', 'tx3g']);
    const zh = await extractSubtitleTrack(srcMp4(), mp4Tracks[0]);
    assert.equal(zh.cueCount, 3);
    const zhCues = parseSubtitles(zh.text);
    assert.deepEqual(zhCues[0].lines, ['ねえ、見て。夕日がこんなに近いよ。', '喂，你看。夕阳离我们这么近。']);
    assert.ok(Math.abs(zhCues[0].start - 0.4) < 0.03 && Math.abs(zhCues[0].end - 1.8) < 0.03, `mov_text 时间 ${zhCues[0].start}-${zhCues[0].end}`);
    assert.equal(zhCues[2].text, '明日も、ここで会える？ 明天也能在这里见面吗？');
    const en = await extractSubtitleTrack(srcMp4(), mp4Tracks[1]);
    assert.equal(en.cueCount, 3);
    const enCues = parseSubtitles(en.text);
    assert.deepEqual(enCues.map((c) => c.text), ['Hey, look. The sunset is so close.', 'Just for today, I do not want to go home.', 'Can we meet here again tomorrow?']);
  });

  await test('E6 HTTP 字节源（模拟 /saf-video 的 Range 与整文件流）：MKV / MP4 探测与抽取结果一致', async () => {
    const fx = await startFixtureServer({ 'sample-mkv.mkv': MKV_PATH, 'sample-mp4.mp4': MP4_PATH });
    try {
      // 不传 size：由首个 Range 响应的 Content-Range 推断文件大小
      const mk = createUrlSource(`${fx.base}/sample-mkv.mkv`);
      const p1 = await probeSubtitleTracks(mk);
      assert.deepEqual(p1.tracks.map((t) => t.label), ['简体中文 · ASS · 默认', '日本語 · SRT', 'English · SRT']);
      assert.equal(mk.size, mkvBuf.length, '应能从 Content-Range 推断大小');
      const ex1 = await extractSubtitleTrack(createUrlSource(`${fx.base}/sample-mkv.mkv`), p1.tracks[0]);
      assert.equal(ex1.cueCount, 3);
      assert.equal(parseSubtitles(ex1.text)[0].lines[0], 'ねえ、見て。夕日がこんなに近いよ。');
      const mp = createUrlSource(`${fx.base}/sample-mp4.mp4`);
      const p2 = await probeSubtitleTracks(mp);
      assert.deepEqual(p2.tracks.map((t) => t.label), ['简体中文 · mov_text · 默认', 'English · mov_text']);
      const ex2 = await extractSubtitleTrack(createUrlSource(`${fx.base}/sample-mp4.mp4`, { size: mp4Buf.length }), p2.tracks[1]);
      assert.deepEqual(parseSubtitles(ex2.text).map((c) => c.text)[1], 'Just for today, I do not want to go home.');
    } finally {
      await fx.close();
    }
  });

  await test('E7 合成 EBML 边界样本：未知长度 Segment/Cluster、PGS 可处理、缺省时长推算', async () => {
    const synth = buildSyntheticMkv();
    const src = () => createFileSource(new Blob([synth]));
    const probed = await probeSubtitleTracks(src());
    assert.equal(probed.tracks.length, 2);
    const [pgs, srt] = probed.tracks;
    assert.equal(pgs.kind, 'bitmap');
    assert.equal(pgs.format, 'pgs');
    assert.equal(pgs.supported, true, 'v1.1 起 PGS 图形字幕可解码渲染');
    assert.equal(pgs.bitmap, true);
    assert.equal(pgs.codec, 'PGS');
    assert.match(pgs.label, /PGS 图形/);
    assert.equal(srt.supported, true);
    assert.equal(srt.isDefault, true, '未写 FlagDefault 时应按规范视为默认轨');
    assert.equal(srt.label, '中文 · SRT · 默认');
    // 同时存在文本轨与 PGS 时优先文本轨
    assert.equal(pickPreferredTrack(probed.tracks, { lang: 'zh-CN' }).key, srt.key);
    // 合成样本里没有 PGS 块：抽取返回空的显示集合而不是报错
    const pgsRes = await extractSubtitleTrack(src(), pgs);
    assert.equal(pgsRes.kind, 'pgs');
    assert.equal(pgsRes.count, 0);
    assert.ok(Array.isArray(pgsRes.displaySets));
    // 一次扫描拿到全部轨（文本 + PGS）
    const all = await extractAllSubtitles(src());
    assert.equal(all.results.length, 2);
    assert.deepEqual(all.results.map((r) => r.kind).sort(), ['pgs', 'text']);
    const textRes = all.results.find((r) => r.kind === 'text');
    assert.equal(textRes.cueCount, 2);
    const ex = await extractSubtitleTrack(src(), srt);
    assert.equal(ex.cueCount, 2);
    const cues = parseSubtitles(ex.text);
    assert.equal(cues[0].text, '第一句 First line');
    assert.equal(cues[1].text, '第二句 Second line');
    assert.ok(Math.abs(cues[0].start - 1.0) < 0.02, `start=${cues[0].start}`);
    assert.ok(Math.abs(cues[0].end - 3.5) < 0.02, `缺省时长应估算为 2.5s：end=${cues[0].end}`);
    assert.ok(Math.abs(cues[1].start - 4.0) < 0.02 && Math.abs(cues[1].end - 6.5) < 0.02, `cue1=${cues[1].start}-${cues[1].end}`);
    // 未知容器不报错
    const junk = createFileSource(new Blob([new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16])]));
    assert.equal(await detectContainer(junk), 'unknown');
    assert.deepEqual(await probeSubtitleTracks(junk), { container: 'unknown', tracks: [] });
  });

  await test('E7b Matroska zlib 压缩字幕轨（ContentEncodings）：SRT / ASS 解压后文字干净可读', async () => {
    // 构造带 ContentEncodings → ContentCompression(zlib) 的 SRT 轨
    const zTrack = (codec, name, codecPrivate, extra = []) => el('ae', [
      el('d7', uintBytes(2)), el('83', uintBytes(0x11)), el('86', utf8Bytes(codec)),
      el('536e', utf8Bytes(name)), el('22b59c', utf8Bytes('chi')),
      ...(codecPrivate ? [el('63a2', codecPrivate)] : []),
      ...extra,
    ]);
    const zlibEnc = (settings = null) => el('6d80', [el('6240', [
      el('5031', uintBytes(0)), el('5032', uintBytes(1)), el('5033', uintBytes(0)),
      el('5034', [/* ContentCompAlgo 缺省=0 即 zlib，同时测试缺省值处理 */ ...(settings ? [el('4254', uintBytes(9)), el('4255', settings)] : [])]),
    ])]);
    // 1) SRT zlib（ContentCompAlgo 缺省 = 0）
    const srtRaw = '第一句：这是一条被 zlib 压缩的字幕。\nFirst compressed cue.';
    const srtRaw2 = '第二句：同样被压缩。\nSecond compressed cue.';
    const z1 = new Uint8Array(zlib.deflateSync(Buffer.from(srtRaw, 'utf8')));
    const z2 = new Uint8Array(zlib.deflateSync(Buffer.from(srtRaw2, 'utf8')));
    const mkSrt = concatBytes([
      el('1a45dfa3', []),
      el('18538067', [
        el('1549a966', [el('2ad7b1', uintBytes(1000000))]),
        el('1654ae6b', [zTrack('S_TEXT/UTF8', '中文 (zlib)', null, [zlibEnc()])]),
        el('1f43b675', [el('e7', uintBytes(1000)), el('a3', simpleBlockBytes(2, 0, z1)), el('a3', simpleBlockBytes(2, 3000, z2))]),
        el('1c53bb6b', []),
      ]),
    ]);
    const s1 = createFileSource(new Blob([mkSrt]));
    const p1 = await probeSubtitleTracks(s1);
    assert.equal(p1.tracks[0].supported, true);
    assert.equal(p1.tracks[0].label, '中文 (zlib) · SRT · 默认');
    const ex1 = await extractSubtitleTrack(s1, p1.tracks[0]);
    assert.equal(ex1.cueCount, 2);
    const c1 = parseSubtitles(ex1.text);
    assert.deepEqual(c1[0].lines, ['第一句：这是一条被 zlib 压缩的字幕。', 'First compressed cue.']);
    assert.deepEqual(c1[1].lines, ['第二句：同样被压缩。', 'Second compressed cue.']);
    assert.ok(!ex1.text.includes('\uFFFD') && !ex1.text.includes('x\u0001'), '解压后不应残留 zlib 二进制头');

    // 2) ASS zlib：模拟 mkvmerge 的单块多行 Dialogue 压缩
    const assHeader = utf8Bytes('[Script Info]\nScriptType: v4.00+\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n');
    const assLines = [];
    for (let i = 0; i < 6; i++) assLines.push(`0,${i},Default,,0,0,0,,{\\an8}第${i + 1}句台词：这是足够长的中文对白，用来模拟真实字幕轨被 zlib 压缩后的样子。\\NLine ${i + 1} compressed dialogue.`);
    const zAss = new Uint8Array(zlib.deflateSync(Buffer.from(assLines.join('\n'), 'utf8')));
    const mkAss = concatBytes([
      el('1a45dfa3', []),
      el('18538067', [
        el('1549a966', [el('2ad7b1', uintBytes(1000000))]),
        el('1654ae6b', [zTrack('S_TEXT/ASS', '中文 ASS (zlib)', assHeader, [zlibEnc()])]),
        el('1f43b675', [el('e7', uintBytes(1000)), el('a3', simpleBlockBytes(2, 0, zAss))]),
        el('1c53bb6b', []),
      ]),
    ]);
    const s2 = createFileSource(new Blob([mkAss]));
    const ex2 = await extractSubtitleTrack(s2, (await probeSubtitleTracks(s2)).tracks[0]);
    assert.equal(ex2.kind, 'text');
    assert.equal(ex2.cueCount, 6);
    const c2 = parseSubtitles(ex2.text);
    assert.deepEqual(c2[0].lines, ['第1句台词：这是足够长的中文对白，用来模拟真实字幕轨被 zlib 压缩后的样子。', 'Line 1 compressed dialogue.']);
    assert.deepEqual(c2[5].lines, ['第6句台词：这是足够长的中文对白，用来模拟真实字幕轨被 zlib 压缩后的样子。', 'Line 6 compressed dialogue.']);
    assert.ok(!ex2.text.includes('\uFFFD'), 'ASS 解压后不应出现替换字符乱码');
  });

  await test('E7c PGS 图形字幕样本（真实 ffmpeg 可识别的 MKV）：探测、排序与一次性抽取显示集合', async () => {
    const buf = fs.readFileSync(path.join(FIX, 'sample-pgs.mkv'));
    const src = () => createFileSource(new Blob([buf]));
    const probed = await probeSubtitleTracks(src());
    assert.equal(probed.container, 'mkv');
    assert.equal(probed.tracks.length, 1);
    const t = probed.tracks[0];
    assert.equal(t.key, 'mkv:3');
    assert.equal(t.label, '中文 · PGS · 默认');
    assert.equal(t.kind, 'bitmap');
    assert.equal(t.format, 'pgs');
    assert.equal(t.supported, true);
    assert.equal(t.isDefault, true);
    assert.equal(pickPreferredTrack(probed.tracks, { lang: 'zh-CN' }).key, t.key);
    const all = await extractAllSubtitles(src());
    assert.equal(all.results.length, 1);
    const r = all.results[0];
    assert.equal(r.kind, 'pgs');
    assert.equal(r.count, 3);
    assert.deepEqual(r.displaySets.map((d) => d.pts), [500, 2000, 3500]);
    // 显示集合为 Matroska 裸段格式（PCS 0x16 开头），不是 .sup 的 "PG" 头
    assert.equal(r.displaySets[0].data[0], 0x16);
    const one = await extractSubtitleTrack(src(), t);
    assert.equal(one.kind, 'pgs');
    assert.equal(one.displaySets.length, 3);
    // 文本样本一次扫描拿到全部 3 条文本轨
    const allText = await extractAllSubtitles(srcMkv());
    assert.equal(allText.results.length, 3);
    assert.ok(allText.results.every((x) => x.kind === 'text' && x.cueCount === 3));
  });

  await test('E8 文本工具：ASS 转纯文本（含绘图丢弃）、语言名、缺省结束时间与去重', async () => {
    assert.equal(assToPlain('{\\an8}A{\\i1}B{\\i0}\\NC\\hD'), 'AB\nC D');
    assert.equal(assToPlain('前{\\p1}m 0 0 l 20 20{\\p0}后'), '前后');
    assert.equal(assToPlain('{\\p1}m 0 0 l 20 20{\\p0}'), '');
    assert.equal(languageLabel('chi'), '中文');
    assert.equal(languageLabel('zh-Hans'), '简体中文');
    assert.equal(languageLabel('jpn'), '日本語');
    assert.equal(languageLabel('und'), '');
    const raw = [
      { start: 1, end: null, text: ' one ' },
      { start: 1.5, end: 2, text: 'two' },
      { start: 1, end: null, text: ' one ' },
      { start: 5, end: 4, text: 'three' },
    ];
    const built = cuesToSrt(raw);
    assert.equal(built.cueCount, 3);
    const cues = parseSubtitles(built.text);
    assert.ok(Math.abs(cues[0].end - 1.49) < 0.02, '缺省结束时间应被下一句起点截断');
    assert.ok(Math.abs(cues[2].end - 7.5) < 0.02, '结束时间早于开始时间时回退为 +2.5s');
  });

  // ============================================================
  // 二、Chromium 端到端（MP4 内封 mov_text）
  // ============================================================
  fs.mkdirSync(TMP_DIR, { recursive: true });
  fs.writeFileSync(path.join(TMP_DIR, 'external.srt'), '1\n00:00:00,500 --> 00:00:02,000\n外挂字幕第一句\nExternal first line\n\n2\n00:00:02,100 --> 00:00:04,500\n外挂字幕第二句\nExternal second line\n', 'utf8');
  const EXT_SRT = path.join(TMP_DIR, 'external.srt');

  mock = await startMockAI();
  const port = await freePort();
  app = await startAppServer(port);
  const pw = await importPlaywright();
  browser = await pw.chromium.launch({
    executablePath: findChromium(), headless: true,
    args: ['--autoplay-policy=no-user-gesture-required', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--hide-scrollbars'],
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, locale: 'zh-CN', acceptDownloads: true });
  page = await context.newPage();
  page.setDefaultTimeout(10000);
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(String(err?.stack || err)));
  const waitState = (fn, timeout = 10000, label = 'state', arg) => page.waitForFunction(fn, arg, { timeout }).catch((err) => {
    throw new Error(`等待条件超时（${label}）：${err.message.split('\n')[0]}`);
  });
  const embState = () => page.evaluate(() => {
    const s = window.__frameLingo.state;
    const sel = document.querySelector('#subs-source-select');
    return {
      view: s.view, cues: s.cues.length, subName: s.subName, origin: s.subOrigin,
      status: s.embedded.status, container: s.embedded.container, trackKey: s.embedded.trackKey,
      tracks: s.embedded.tracks.map((t) => ({ key: t.key, label: t.label, supported: t.supported })),
      cacheSize: s.embedded.cache.size,
      selectVisible: !document.querySelector('#subs-source-row').hidden,
      selectValue: sel && !document.querySelector('#subs-source-row').hidden ? sel.value : '',
      options: sel ? Array.from(sel.options).map((o) => ({ value: o.value, text: o.textContent, disabled: o.disabled })) : [],
      toasts: document.querySelector('#toasts').innerText,
    };
  });

  await test('E9 浏览器打开内封 mov_text 的 MP4：自动探测并载入首选中文轨，字幕叠加 / 台词列表 / 来源选择器就绪', async () => {
    await page.goto(app.baseURL + '/', { waitUntil: 'networkidle' });
    await waitState(() => window.__frameLingo?.state?.view === 'landing', 10000, 'app init');
    await page.setInputFiles('#input-video', MP4_PATH);
    await waitState(() => {
      const fl = window.__frameLingo;
      return fl.state.view === 'workspace' && fl.state.duration > 4 && fl.state.embedded.status === 'ready' && fl.state.cues.length === 3;
    }, 15000, 'embedded mp4 auto load');
    const st = await embState();
    assert.equal(st.origin.kind, 'embedded');
    assert.equal(st.origin.trackKey, 'mp4:3');
    assert.equal(st.subName, '简体中文 · mov_text · 默认');
    assert.equal(st.container, 'mp4');
    assert.deepEqual(st.tracks.map((t) => t.label), ['简体中文 · mov_text · 默认', 'English · mov_text']);
    assert.match(st.toasts, /已载入内封字幕：简体中文 · mov_text · 默认（3 条）/);
    assert.equal(await page.locator('#tab-subs-count').innerText(), '3');
    // 切到台词面板：来源选择器 + 列表
    await page.click('#tab-btn-subs');
    await page.locator('#subs-content').waitFor({ state: 'visible' });
    const st2 = await embState();
    assert.equal(st2.selectVisible, true);
    assert.equal(st2.selectValue, 'embedded:mp4:3');
    assert.deepEqual(st2.options.map((o) => o.value), ['embedded:mp4:3', 'embedded:mp4:4']);
    assert.match(st2.options[0].text, /内封：简体中文 · mov_text · 默认/);
    assert.equal(await page.locator('#subs-list .cue-row').count(), 3);
    const row0 = await page.locator('#subs-list .cue-row').first().innerText();
    assert.match(row0, /ねえ、見て。夕日がこんなに近いよ。/);
    assert.match(row0, /喂，你看。夕阳离我们这么近。/);
    assert.equal(await page.locator('#subs-filename').innerText(), '简体中文 · mov_text · 默认');
    // 画面叠加：主行日文 + 次行中文
    await page.evaluate(async () => { await window.__frameLingo.player.seekTo(0.9); });
    await waitState(() => window.__frameLingo.state.activeCueIndex === 0, 3000, 'cue 0 active');
    const sub = await page.evaluate(() => ({
      primary: document.querySelector('#subtitle-overlay .sub-primary')?.textContent || '',
      secondary: document.querySelector('#subtitle-overlay .sub-secondary')?.textContent || '',
      state: document.querySelector('#vt-sub-state').innerText,
      markers: document.querySelectorAll('#tl-markers .tl-marker').length,
    }));
    assert.equal(sub.primary, 'ねえ、見て。夕日がこんなに近いよ。');
    assert.equal(sub.secondary, '喂，你看。夕阳离我们这么近。');
    assert.equal(sub.state, '字幕 1 / 3');
    assert.equal(sub.markers, 3);
    await page.screenshot({ path: path.join(SHOT_DIR, 'e-01-embedded-mp4.png') });
  });

  await test('E10 切换内封字幕轨（English ↔ 简体中文，缓存命中）并同步台词列表、文件名与画面字幕', async () => {
    await page.selectOption('#subs-source-select', 'embedded:mp4:4');
    await waitState(() => window.__frameLingo.state.subOrigin?.trackKey === 'mp4:4' && window.__frameLingo.state.cues.length === 3, 6000, 'switch to english');
    let st = await embState();
    assert.equal(st.subName, 'English · mov_text');
    assert.equal(st.selectValue, 'embedded:mp4:4');
    assert.match(st.toasts, /已切换到内封字幕：English · mov_text（3 条）/);
    assert.equal(await page.locator('#subs-filename').innerText(), 'English · mov_text');
    await page.evaluate(async () => { await window.__frameLingo.player.seekTo(0.9); });
    await waitState(() => /Hey, look/.test(document.querySelector('#subtitle-overlay')?.innerText || ''), 3000, 'english overlay');
    const enRow = await page.locator('#subs-list .cue-row').first().innerText();
    assert.match(enRow, /Hey, look\. The sunset is so close\./);
    assert.ok(!/夕日/.test(enRow), '切换轨道后列表应显示新轨道台词');
    // 切回中文（缓存命中）
    await page.selectOption('#subs-source-select', 'embedded:mp4:3');
    await waitState(() => window.__frameLingo.state.subOrigin?.trackKey === 'mp4:3', 3000, 'switch back zh');
    st = await embState();
    assert.equal(st.cacheSize, 2, '两条轨道的抽取结果都应已缓存');
    assert.match(st.toasts, /已切换到内封字幕：简体中文 · mov_text · 默认（3 条）/);
    await page.evaluate(async () => { await window.__frameLingo.player.seekTo(0.9); });
    await waitState(() => /夕日がこんなに近いよ/.test(document.querySelector('#subtitle-overlay')?.innerText || ''), 3000, 'zh overlay back');
  });

  await test('E11 AI 解析引用当前内封字幕：请求体包含选中的内封字幕文本', async () => {
    await page.click('#btn-settings-top');
    await page.locator('#modal-settings:not(.hidden)').waitFor({ state: 'visible' });
    await page.selectOption('#set-provider', 'custom');
    await page.fill('#set-baseurl', mock.baseUrl);
    await page.fill('#set-apikey', 'sk-embedded-test');
    await page.fill('#set-model', 'mock-vision');
    await page.click('#btn-save-settings');
    await waitState(() => document.querySelector('#modal-settings').classList.contains('hidden'), 4000, 'settings closed');
    // 第 3 句时间（3.6–4.9）——刚才已切回中文双语轨
    await page.evaluate(async () => { await window.__frameLingo.player.seekTo(3.75); });
    await waitState(() => window.__frameLingo.state.activeCueIndex === 2, 3000, 'cue 2 active');
    const before = mock.state.requests.length;
    await page.keyboard.press('a');
    await page.locator('#ai-panel .ai-result').waitFor({ state: 'visible', timeout: 12000 });
    const req = mock.state.requests.at(-1);
    assert.equal(mock.state.requests.length, before + 1);
    assert.equal(req.kind, 'analyze');
    assert.match(req.userText, /当前字幕文本/);
    assert.match(req.userText, /明日も、ここで会える？ 明天也能在这里见面吗？/, 'AI 请求应携带当前内封字幕文本');
    await page.waitForFunction(() => /AI 解析完成/.test(document.querySelector('#toasts')?.innerText || ''), null, { timeout: 4000 });
    // 切到英文轨后再解析：请求里应变成英文台词
    await page.click('#tab-btn-subs');
    await page.selectOption('#subs-source-select', 'embedded:mp4:4');
    await waitState(() => window.__frameLingo.state.subOrigin?.trackKey === 'mp4:4', 4000, 'english again');
    await page.click('#btn-analyze');
    await waitState(() => window.__frameLingo.state.ai.status === 'loading' || window.__frameLingo.state.ai.status === 'done', 4000, 'ai started');
    await page.locator('#ai-panel .ai-result').waitFor({ state: 'visible', timeout: 12000 });
    const req2 = mock.state.requests.at(-1);
    assert.match(req2.userText, /Can we meet here again tomorrow\?/);
    assert.ok(!/明日も、ここで会える/.test(req2.userText), '切换轨道后 AI 参考字幕应同步更新');
  });

  await test('E12 与外挂字幕共存：外挂载入后来源选择器出现三项并可自由切换；同时选外挂+视频打开时不覆盖外挂', async () => {
    // 先切回台词面板，给当前视频手动载入外挂 SRT
    await page.click('#tab-btn-subs');
    await page.setInputFiles('#input-subs', EXT_SRT);
    await waitState(() => window.__frameLingo.state.subOrigin?.kind === 'external' && window.__frameLingo.state.cues.length === 2, 5000, 'external applied');
    let st = await embState();
    assert.equal(st.subName, 'external.srt');
    assert.equal(st.selectVisible, true);
    assert.equal(st.selectValue, 'external');
    assert.deepEqual(st.options.map((o) => o.value), ['external', 'embedded:mp4:3', 'embedded:mp4:4']);
    assert.match(st.options[0].text, /外挂字幕：external\.srt/);
    assert.equal(await page.locator('#subs-list .cue-row').count(), 2);
    await page.evaluate(async () => { await window.__frameLingo.player.seekTo(0.7); });
    await waitState(() => /外挂字幕第一句/.test(document.querySelector('#subtitle-overlay')?.innerText || ''), 3000, 'external overlay');
    await page.screenshot({ path: path.join(SHOT_DIR, 'e-02-embedded-source-select.png') });
    // 外挂 → 内封英文（缓存）→ 外挂
    await page.selectOption('#subs-source-select', 'embedded:mp4:4');
    await waitState(() => window.__frameLingo.state.subOrigin?.kind === 'embedded' && window.__frameLingo.state.cues.length === 3, 5000, 'embedded from external');
    st = await embState();
    assert.equal(st.selectValue, 'embedded:mp4:4');
    assert.match(st.toasts, /已切换到内封字幕：English · mov_text/);
    await page.selectOption('#subs-source-select', 'external');
    await waitState(() => window.__frameLingo.state.subOrigin?.kind === 'external' && window.__frameLingo.state.cues.length === 2, 5000, 'external again');
    st = await embState();
    assert.equal(st.selectValue, 'external');
    assert.match(st.toasts, /已切换到外挂字幕：external\.srt/);
    // 同时选中视频 + 外挂字幕打开：不自动覆盖外挂，但内封轨仍出现在选择器里
    await page.setInputFiles('#input-video', [MP4_PATH, EXT_SRT]);
    await waitState(() => {
      const fl = window.__frameLingo;
      return fl.state.embedded.status === 'ready' && fl.state.embedded.tracks.length === 2 && fl.state.duration > 4;
    }, 15000, 'mp4 with external sidecar loaded');
    st = await embState();
    assert.equal(st.cues, 2, '已有外挂字幕时不应被内封轨自动覆盖');
    assert.equal(st.origin.kind, 'external');
    assert.equal(st.tracks.length, 2);
    assert.equal(st.selectVisible, true);
    assert.equal(st.selectValue, 'external');
    assert.equal(st.options.length, 3);
    // 此时仍可主动切到内封轨
    await page.selectOption('#subs-source-select', 'embedded:mp4:3');
    await waitState(() => window.__frameLingo.state.subOrigin?.kind === 'embedded' && window.__frameLingo.state.cues.length === 3, 6000, 'choose embedded manually');
    st = await embState();
    assert.equal(st.subName, '简体中文 · mov_text · 默认');
    assert.equal(st.selectValue, 'embedded:mp4:3');
  });

  await test('E13 内封字幕流程运行期无脚本错误', async () => {
    assert.deepEqual(pageErrors, []);
  });
} finally {
  if (results.some((r) => !r.ok) && page) {
    try { await page.screenshot({ path: path.join(SHOT_DIR, '_embedded_failure.png') }); } catch { /* noop */ }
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
console.log(`\n  内封字幕解封器测试完成：${passed} 通过，${failed} 失败，总耗时 ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
process.exit(failed ? 1 : 0);
