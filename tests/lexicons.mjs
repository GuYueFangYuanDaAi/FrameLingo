// 自定义词库测试（v1.2 要求 2）：解析 / 规整 / 匹配 / 模板 / 上限与去重 / IndexedDB v1→v2 升级保留笔记 /
// 词库管理弹窗（导入·重命名·删除·模式绑定最多 3 个）/ 设置内入口与摘要 / 解析时自定义命中优先且内置补足（浏览器 + 原生桥）。
// 运行：npm run test:lexicons（也包含在 npm test 里）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { importPlaywright, findChromium } from '../scripts/browser-env.mjs';
import { startMockAI } from './mock-ai.mjs';
import * as wm from '../public/js/word-match.js';
import { collectCustomHits, mergeCustomHits, buildAnalysisPrompts, collectWordHits } from '../public/js/study-modes.js';
import { PROMPT_CASES, hashPrompts, loadBaseline, runPromptCase } from './helpers/prompt-baseline.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SHOT_DIR = path.join(ROOT, 'tests', 'screenshots');
const DEMO_VIDEO = path.join(ROOT, 'public', 'demo', 'demo.webm');
const DEMO_SRT = path.join(ROOT, 'public', 'demo', 'demo.srt');
const TMP_DIR = path.join(os.tmpdir(), 'framelingo-lexicons');
const EN_SRT = path.join(TMP_DIR, 'exam-en.srt');
const EN_SRT_TEXT = `1
00:00:00,000 --> 00:00:02,500
We should cherish every opportunity and implement the plan.

2
00:00:02,600 --> 00:00:05,000
I never thought I'd appreciate this place so much.
`;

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
const failedCount = () => results.filter((r) => !r.ok).length;

async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  fs.mkdirSync(TMP_DIR, { recursive: true });
  fs.writeFileSync(EN_SRT, EN_SRT_TEXT, 'utf8');
  assert.ok(fs.existsSync(DEMO_VIDEO), '缺少 public/demo/demo.webm，请先执行 npm run demo:build');
  assert.ok(fs.existsSync(DEMO_SRT), '缺少 public/demo/demo.srt');

  const record = async (name, fn) => {
    const t0 = Date.now();
    try {
      await fn();
      results.push({ name, ok: true, ms: Date.now() - t0 });
      console.log(`  \x1b[32m✓\x1b[0m ${name} \x1b[90m(${Date.now() - t0}ms)\x1b[0m`);
    } catch (err) {
      results.push({ name, ok: false, ms: Date.now() - t0, err });
      console.log(`  \x1b[31m✗\x1b[0m ${name}`);
      throw err;
    }
  };

  // ============================================================
  // L1：模块层（Node，不启动浏览器）
  // ============================================================
  await record('L1 模块：CSV/TSV/TXT/JSON 解析、别名表头、去重与上限、模板、匹配、sanitize、自定义优先+内置兜底、提示词基线', async () => {
    // 常量与标签
    assert.deepEqual(wm.LEXICON_MODES.map((m) => [m.id, m.label]), [['general', '通用'], ['n2', '日语 N2'], ['cet', '英语四六级']]);
    assert.deepEqual(Object.keys(wm.LEXICON_LANGS), ['ja', 'en', 'zh', 'ko', 'other']);
    assert.equal(wm.MAX_LEXICON_BYTES, 5 * 1024 * 1024);
    assert.equal(wm.MAX_LEXICON_ENTRIES, 30000);
    assert.equal(wm.MAX_LEXICONS_PER_MODE, 3);
    assert.equal(wm.MAX_LEXICON_NAME, 40);
    assert.equal(wm.MAX_CUSTOM_HITS, 8);
    assert.equal(wm.lexiconModeLabel('n2'), '日语 N2');
    assert.equal(wm.lexiconModeLabel('cet'), '英语四六级');
    assert.equal(wm.lexiconModeLabel('other'), 'other');
    assert.deepEqual(wm.normalizeLexiconModes(['n2', 'n2', 'bad', 'general', { id: 'cet' }]), ['n2', 'general', 'cet']);
    assert.deepEqual(wm.normalizeLexiconModes('n2'), []);
    assert.equal(wm.headerFieldFor('单词'), 'w');
    assert.equal(wm.headerFieldFor('音标'), 'r');
    assert.equal(wm.headerFieldFor('中文'), 'm');
    assert.equal(wm.headerFieldFor('词性'), 'pos');
    assert.equal(wm.headerFieldFor('级别'), 'level');
    assert.equal(wm.headerFieldFor('未知列'), '');
    assert.equal(wm.formatBytes(0), '0 B');
    assert.equal(wm.formatBytes(1536), '1.5 KB');
    assert.equal(wm.formatBytes(5 * 1024 * 1024), '5.00 MB');

    // CSV：BOM、CRLF、引号转义、重复行、无效行跳过
    const csv = '\uFEFFword,reading,meaning,pos,level\r\n放課後,ほうかご,"放学后, 课后",名词,N2 常见\r\n夕日,ゆうひ,"夕阳 ""晚霞""",名词,N2 核心\r\n\r\n夕日,ゆうひ,重复,名词,N2 核心\r\n放課後,ほうかご,重复2,,\r\n, ,没有词形,,,\r\ncherish,/ˈtʃerɪʃ/,珍惜,动词,四级核心\r\n';
    const p1 = wm.parseLexiconText(csv, { filename: 'mix.csv' });
    assert.equal(p1.ok, true);
    assert.equal(p1.format, 'csv');
    assert.deepEqual(p1.entries.map((e) => e.w), ['放課後', '夕日', 'cherish']);
    assert.equal(p1.entries[0].r, 'ほうかご');
    assert.equal(p1.entries[0].m, '放学后, 课后');
    assert.equal(p1.entries[0].pos, '名词');
    assert.equal(p1.entries[0].level, 'N2 常见');
    assert.equal(p1.entries[1].m, '夕阳 "晚霞"');
    assert.equal(p1.entries[2].r, '/ˈtʃerɪʃ/');
    assert.equal(p1.count, 3);
    assert.equal(p1.duplicates, 2, '重复词形按不区分大小写去重');
    assert.equal(p1.skipped, 1, '没有词形的行被跳过');
    assert.equal(p1.language, 'ja', '按脚本投票识别为日语');
    assert.equal(p1.detectedLanguage, 'ja');
    assert.equal(p1.bytes, wm.byteLength(csv.replace(/^\uFEFF/, '')), '字节数按去掉 BOM 后的文本计');
    assert.equal(p1.metaName, '');

    // 别名表头 + 自定义格式探测（无扩展名时按内容）
    const aliasCsv = '单词,音标,含义,词性,级别\ncherish,/ˈtʃerɪʃ/,珍惜,动词,四级核心\nimplement,/ˈɪmplɪment/,实施,动词,四级核心\n';
    const p2 = wm.parseLexiconText(aliasCsv, { filename: 'alias.dat' });
    assert.equal(p2.ok, true);
    assert.equal(p2.format, 'csv');
    assert.equal(p2.count, 2);
    assert.equal(p2.entries[0].w, 'cherish');
    assert.equal(p2.entries[0].r, '/ˈtʃerɪʃ/');
    assert.equal(p2.entries[0].m, '珍惜');
    assert.equal(p2.entries[1].pos, '动词');
    assert.equal(p2.entries[1].level, '四级核心');
    assert.equal(p2.language, 'en');

    // TSV
    const tsv = 'word\treading\tmeaning\tpos\tlevel\ncherish\t/ˈtʃerɪʃ/\t珍惜\tv.\t六级核心\nimplement\t/ˈɪmplɪment/\t实施；执行\tv.\t四级核心\n';
    const p3 = wm.parseLexiconText(tsv, { filename: 'words.tsv' });
    assert.equal(p3.ok, true);
    assert.equal(p3.format, 'tsv');
    assert.equal(p3.count, 2);
    assert.deepEqual(p3.entries.map((e) => e.w), ['cherish', 'implement']);
    assert.equal(p3.entries[1].m, '实施；执行');
    assert.equal(p3.language, 'en');
    // 无扩展名且含 Tab → 自动识别为 TSV
    const p3b = wm.parseLexiconText(tsv, { filename: 'upload.bin' });
    assert.equal(p3b.ok, true);
    assert.equal(p3b.format, 'tsv');

    // TXT：管道符分隔 + 注释行
    const txt = '# 我的补充词库\n# 每行一条\n放課後 | ほうかご | 放学后（TXT） | 名词 | N2 常见\n夕焼け | ゆうやけ | 晚霞 | 名词 | N2 常见\n';
    const p4 = wm.parseLexiconText(txt, { filename: 'jlpt-extra.txt' });
    assert.equal(p4.ok, true);
    assert.equal(p4.format, 'txt');
    assert.equal(p4.count, 2);
    assert.deepEqual(p4.entries[0], { w: '放課後', r: 'ほうかご', m: '放学后（TXT）', pos: '名词', level: 'N2 常见' });
    assert.equal(p4.language, 'ja');
    // 纯空白分隔的两列 TXT：词形 + 释义
    const p4b = wm.parseLexiconText('cherish 珍惜\nimplement 实施\n', { filename: 'two-col.txt' });
    assert.equal(p4b.ok, true);
    assert.equal(p4b.count, 2);
    assert.equal(p4b.entries[0].w, 'cherish');
    assert.equal(p4b.entries[0].m, '珍惜');
    assert.equal(p4b.entries[0].r, '');
    assert.equal(p4b.language, 'en');

    // JSON：数组 / 对象（name + language + entries）/ 中文键
    const p5 = wm.parseLexiconText(JSON.stringify([
      { word: '夕日', reading: 'ゆうひ', meaning: '夕阳', pos: '名词', level: 'N2 核心' },
      { 单词: 'テレビ', 音标: 'てれび', 中文: '电视', 词性: '名词', 级别: 'N2 常见' },
      { word: 'テレビ', reading: 'てれび', meaning: '重复', pos: '', level: '' },
      { meaning: '没有词形' },
    ]), { filename: 'array.json' });
    assert.equal(p5.ok, true);
    assert.equal(p5.format, 'json');
    assert.equal(p5.count, 2);
    assert.equal(p5.entries[1].w, 'テレビ');
    assert.equal(p5.entries[1].m, '电视');
    assert.equal(p5.duplicates, 1);
    assert.equal(p5.skipped, 1);
    assert.equal(p5.language, 'ja');
    const p6 = wm.parseLexiconText(JSON.stringify({
      name: '片假名词库', language: 'ja',
      entries: [{ word: 'アルバイト', reading: 'あるばいと', meaning: '打工', pos: '名词', level: 'N2 词汇' }],
    }), { filename: 'obj.json' });
    assert.equal(p6.ok, true);
    assert.equal(p6.metaName, '片假名词库');
    assert.equal(p6.language, 'ja');
    assert.equal(p6.count, 1);
    const p6b = wm.parseLexiconText('{"foo": 1}', { filename: 'bad-shape.json' });
    assert.equal(p6b.ok, false);
    assert.match(p6b.error, /没有找到词条数组/);

    // 错误：空文件 / 坏 JSON / 只有表头 / 超 5MB / 超 30000 条
    assert.match(wm.parseLexiconText('', { filename: 'a.csv' }).error, /文件是空的/);
    assert.match(wm.parseLexiconText('   \n\t\n', { filename: 'a.txt' }).error, /文件是空的/);
    const badJson = wm.parseLexiconText('{ "entries": [ ', { filename: 'broken.json' });
    assert.equal(badJson.ok, false);
    assert.match(badJson.error, /JSON/);
    const onlyHead = wm.parseLexiconText('word,reading,meaning\n', { filename: 'head.csv' });
    assert.equal(onlyHead.ok, false);
    assert.match(onlyHead.error, /没有解析到有效的词条/);
    const huge = wm.parseLexiconText('a'.repeat(wm.MAX_LEXICON_BYTES + 16), { filename: 'huge.txt' });
    assert.equal(huge.ok, false);
    assert.match(huge.error, /超过 5MB 上限/);
    // 30000 条整可以导入，30001 条整包拒绝
    const rows30000 = Array.from({ length: 30000 }, (_, i) => `word${String(i + 1).padStart(5, '0')}`).join('\n');
    const ok30k = wm.parseLexiconText(rows30000, { filename: 'max30k.txt' });
    assert.equal(ok30k.ok, true, ok30k.error || '');
    assert.equal(ok30k.count, 30000);
    assert.equal(ok30k.entries.length, 30000);
    assert.equal(ok30k.entries[0].w, 'word00001');
    const rows30001 = `${rows30000}\nword30001\n`;
    const over = wm.parseLexiconText(rows30001, { filename: 'over30k.txt' });
    assert.equal(over.ok, false);
    assert.match(over.error, /30,000/);
    assert.match(over.error, /超过上限/);

    // 模板：四种格式均可回读，含三条示例
    for (const fmt of ['csv', 'tsv', 'txt', 'json']) {
      const tpl = wm.lexiconTemplate(fmt);
      const parsed = wm.parseLexiconText(tpl, { filename: `framelingo-lexicon-template.${fmt}` });
      assert.equal(parsed.ok, true, `${fmt} 模板应可回读：${parsed.error || ''}`);
      assert.equal(parsed.format, fmt);
      assert.equal(parsed.count, 3, `${fmt} 模板应含 3 条示例`);
      assert.deepEqual(parsed.entries.map((e) => e.w), ['夕日', '放課後', 'cherish']);
      if (fmt === 'txt') assert.ok(tpl.split(/\r?\n/)[0].startsWith('#'), 'TXT 模板首行是注释说明');
      else assert.ok(!tpl.split(/\r?\n/)[0].startsWith('#'), `${fmt} 模板首行是表头/数据`);
    }
    const jsonTpl = JSON.parse(wm.lexiconTemplate('json'));
    assert.equal(jsonTpl.length, 3);
    assert.deepEqual(Object.keys(jsonTpl[0]), ['word', 'reading', 'meaning', 'pos', 'level']);

    // 词条匹配：出现顺序、同位置长词优先、英语词边界与屈折变化、limit
    const entries = [
      { w: '放課後', r: 'ほうかご', m: '放学后', pos: '名词', level: 'N2 常见' },
      { w: '夕日', r: 'ゆうひ', m: '夕阳', pos: '名词', level: 'N2 核心' },
      { w: '夕焼け', r: 'ゆうやけ', m: '晚霞', pos: '名词', level: 'N2 常见' },
      { w: '夕', r: 'ゆう', m: '傍晚', pos: '名词', level: '' },
    ];
    const hits = wm.matchLexiconEntries(entries, '放課後の夕日と夕焼けがきれい。夕日が近い。', { limit: 8 });
    assert.deepEqual(hits.map((h) => h.word), ['放課後', '夕日', '夕', '夕焼け'], '每条词条只取首次出现，按出现顺序、同位置长词优先');
    assert.equal(hits[0].idx, 0);
    assert.equal(hits[0].len, 3);
    assert.equal(hits[0].source, 'custom');
    assert.equal(hits[1].idx, 4);
    assert.equal(hits[2].idx, 4, '同一位置先出长词 夕日，再出单字 夕');
    assert.equal(hits[1].len, 2);
    assert.equal(hits[2].len, 1);
    assert.equal(hits[3].idx, 7, '夕焼け 在 夕日 之后');
    assert.deepEqual(wm.matchLexiconEntries(entries, '放課後の夕日と夕焼け', { limit: 2 }).map((h) => h.word), ['放課後', '夕日']);
    assert.deepEqual(wm.matchLexiconEntries(entries, '今日はいい天気'), [], '词条未出现在文本里时无命中');
    const enEntries = [
      { w: 'cherish', r: '', m: '珍惜', pos: 'v.', level: '六级核心' },
      { w: 'plan', r: '', m: '计划', pos: 'n.', level: '四级核心' },
      { w: 'implement', r: '', m: '实施', pos: 'v.', level: '四级核心' },
    ];
    const enHits = wm.matchLexiconEntries(enEntries, "She cherished the plan and implemented it. A planet is not a plan.", { limit: 8 });
    assert.deepEqual(enHits.map((h) => h.word), ['cherish', 'plan', 'implement'], 'cherish 命中 cherished，implement 命中 implemented；planet 不算 plan，每条词条只记首次有效命中');
    assert.deepEqual(wm.matchLexiconEntries(enEntries, 'A planet only.'), []);
    // 词条规整：截断与去重
    const longEntry = wm.normalizeLexiconEntry({ w: 'x'.repeat(200), r: 'r'.repeat(200), m: 'm'.repeat(600), pos: 'p'.repeat(100), level: 'l'.repeat(100) });
    assert.equal(longEntry.w.length, 120);
    assert.equal(longEntry.m.length, 400);
    assert.equal(longEntry.pos.length, 40);
    assert.equal(wm.normalizeLexiconEntry({ w: '   ' }), null);
    assert.deepEqual(wm.sanitizeLexiconEntries([{ w: 'A', m: '1' }, { w: 'a', m: '2' }, { w: 'B' }]).map((e) => e.w), ['A', 'B']);

    // 记录规整与模式
    const rec = wm.createLexiconRecord({ name: '  N2 生词  ', language: 'ja', entries: [{ w: '夕日', m: '夕阳' }], modes: ['n2', 'bad', 'n2'], bytes: 12 });
    assert.match(rec.id, /^lex_/);
    assert.equal(rec.name, 'N2 生词');
    assert.equal(rec.count, 1);
    assert.equal(rec.bytes, 12);
    assert.deepEqual(rec.modes, ['n2']);
    assert.ok(rec.createdAt > 0 && rec.updatedAt > 0);
    const rec2 = wm.normalizeLexiconRecord({ ...rec, id: '', name: '' });
    assert.equal(rec2, null, '没有 id 的记录不合法');
    const rec3 = wm.normalizeLexiconRecord({ ...rec, name: 'y'.repeat(80), language: 'xx', modes: ['cet'] });
    assert.equal(rec3.name.length, 40);
    assert.equal(rec3.language, 'other');
    assert.deepEqual(rec3.modes, ['cet']);

    // sanitizeCustomHits（客户端 / 服务端 / 原生桥共用）
    const cleaned = wm.sanitizeCustomHits([
      { word: '  夕日 ', reading: ' ゆうひ ', meaning: ' 夕阳 ', pos: '名词', level: 'N2', lexiconName: ' 词库 ', idx: 3, len: 2, order: 0, source: 'custom' },
      { word: '夕日', meaning: '重复' },
      { word: '  ' },
      null,
      { w: '放課後', r: 'ほうかご', m: '放学后' },
      'bad',
    ]);
    assert.equal(cleaned.length, 2);
    assert.deepEqual(cleaned[0], { word: '夕日', reading: 'ゆうひ', meaning: '夕阳', pos: '名词', level: 'N2', lexiconName: '词库', source: 'custom' });
    assert.equal(cleaned[1].word, '放課後');
    assert.equal(cleaned[1].meaning, '放学后');
    const many = Array.from({ length: 20 }, (_, i) => ({ word: `w${i}`, meaning: 'm' }));
    assert.equal(wm.sanitizeCustomHits(many).length, 12, '默认最多 12 条');
    assert.equal(wm.sanitizeCustomHits(many, 8).length, 8);
    assert.equal(wm.sanitizeCustomHits(many, 8).at(-1).word, 'w7');
    assert.deepEqual(wm.sanitizeCustomHits(null), []);

    // 词库集合：A 绑定通用+N2，B 绑定英语四六级+N2，C 只绑定 N2，D 与 A 词形重复
    const A = { id: 'A', name: '词库A', language: 'ja', modes: ['general', 'n2'], entries: [
      { w: '放課後', r: 'ほうかご', m: '放学后', pos: '名词', level: 'N2 常见' },
      { w: '夕日', r: 'ゆうひ', m: '夕阳（词库A）', pos: '名词', level: 'N2 核心' },
      { w: '文化祭', r: 'ぶんかさい', m: '校园文化节', pos: '名词', level: 'N2 词汇' },
    ] };
    const B = { id: 'B', name: '词库B', language: 'en', modes: ['cet', 'n2'], entries: [
      { w: 'cherish', r: '/ˈtʃerɪʃ/', m: '珍惜（词库B）', pos: 'v.', level: '六级核心' },
      { w: 'implement', r: '/ˈɪmplɪment/', m: '实施（词库B）', pos: 'v.', level: '四级核心' },
    ] };
    const C = { id: 'C', name: '词库C', language: 'ja', modes: ['n2'], entries: [
      { w: '放課後', r: 'ほうかご', m: '放学后（词库C）', pos: '名词', level: 'N2 常见' },
      { w: '夕焼け', r: 'ゆうやけ', m: '晚霞', pos: '名词', level: 'N2 常见' },
    ] };
    const jaCue = 'ねえ、見て。夕日がこんなに近いよ。';
    const enCue = 'We should cherish every opportunity and implement the plan.';
    // 只收集绑定到当前模式的词库
    let ch = collectCustomHits([A, B, C], 'general', jaCue);
    assert.deepEqual(ch.map((h) => h.word), ['夕日']);
    assert.equal(ch[0].lexiconName, '词库A');
    assert.equal(ch[0].meaning, '夕阳（词库A）');
    assert.deepEqual(collectCustomHits([A, B, C], 'cet', jaCue), [], '英语词库不会在日语台词里误命中；未绑定 cet 的词库不参与');
    ch = collectCustomHits([A, B, C], 'cet', enCue);
    assert.deepEqual(ch.map((h) => h.word), ['cherish', 'implement']);
    assert.ok(ch.every((h) => h.lexiconName === '词库B'));
    // 同一词形只保留先出现的词库
    ch = collectCustomHits([A, C], 'n2', 'うん。放課後なら、いつでも。');
    assert.deepEqual(ch.map((h) => [h.word, h.lexiconName]), [['放課後', '词库A']]);
    ch = collectCustomHits([C, A], 'n2', 'うん。放課後なら、いつでも。');
    assert.deepEqual(ch.map((h) => [h.word, h.lexiconName]), [['放課後', '词库C']]);
    // 非法模式按通用处理；空文本 / 空词库返回 []
    assert.deepEqual(collectCustomHits([A], 'weird', jaCue).map((h) => h.word), ['夕日']);
    assert.deepEqual(collectCustomHits([A], 'n2', '   '), []);
    assert.deepEqual(collectCustomHits(null, 'n2', jaCue), []);
    // 最多 8 个自定义命中，按文本出现顺序
    const manyLex = { id: 'M', name: '大词库', modes: ['n2'], entries: Array.from({ length: 12 }, (_, i) => ({ w: `語${i}`, m: `m${i}` })) };
    const manyText = Array.from({ length: 12 }, (_, i) => `語${i}`).join('と');
    const capped = collectCustomHits([manyLex], 'n2', manyText);
    assert.equal(capped.length, 8);
    assert.deepEqual(capped.map((h) => h.word), Array.from({ length: 8 }, (_, i) => `語${i}`));

    // 自定义优先 + 内置补足，合计最多 8 个
    const builtinCue = '受験の終了後に主人と就任の話をした。';
    const builtinN2 = collectWordHits('n2', builtinCue);
    assert.deepEqual(builtinN2.map((h) => h.word), ['受験', '終了', '主人', '就任'], '内置 N2 词表应能命中示例台词');
    const customForCue = collectCustomHits([A, C], 'n2', jaCue);
    assert.deepEqual(customForCue.map((h) => h.word), ['夕日']);
    const customExam = [{ word: '受験', reading: 'じゅけん', meaning: '应试（自定义）', pos: '名词', level: 'N2 核心', lexiconName: '考试词库', source: 'custom' }];
    const merged = mergeCustomHits(customExam, builtinN2, 8);
    assert.equal(merged.length, 4, '1 个自定义 + 3 个内置补足（与自定义重叠的「受験」不重复计入）');
    assert.equal(merged[0].source, 'custom', '自定义命中排在第一位');
    assert.equal(merged[0].word, '受験');
    assert.equal(merged[0].meaning, '应试（自定义）');
    assert.equal(merged.filter((h) => h.word === '受験').length, 1, '与内置重叠时只保留自定义一条');
    assert.deepEqual(merged.slice(1).map((h) => h.word), ['終了', '主人', '就任'], '内置词表继续补足其余候选');
    assert.equal(merged.filter((h) => h.source !== 'custom').length, 3);
    const fakeBuiltin = Array.from({ length: 10 }, (_, i) => ({ word: `builtin${i}`, level: 'n2', idx: i }));
    const eightCustom = Array.from({ length: 8 }, (_, i) => ({ word: `c${i}`, meaning: 'x', source: 'custom' }));
    const mergedFull = mergeCustomHits(eightCustom, fakeBuiltin, 8);
    assert.equal(mergedFull.length, 8, '8 个自定义命中已占满候选，不再追加内置');
    assert.ok(mergedFull.every((h) => h.source === 'custom'));
    const mergedFew = mergeCustomHits(eightCustom.slice(0, 2), fakeBuiltin, 8);
    assert.equal(mergedFew.length, 8, '2 个自定义 + 6 个内置 = 8（合计最多 8 个候选）');
    assert.equal(mergedFew.filter((h) => h.source !== 'custom').length, 6);
    assert.equal(mergedFew[7].word, 'builtin5');
    assert.equal(mergeCustomHits(customForCue, collectWordHits('n2', jaCue), 8).length, 1, '示例台词里唯一的内置命中 夕日 被自定义命中覆盖后只剩 1 条候选');

    // 提示词基线：无自定义命中时 26 组与 v1.1 逐字一致（hash 覆盖 system/user/maxTokens/mode/input/hits）
    const baseline = loadBaseline();
    assert.equal(Object.keys(PROMPT_CASES).length, 26);
    let mismatch = 0;
    for (const [name, opts] of Object.entries(PROMPT_CASES)) {
      const withEmpty = buildAnalysisPrompts({ ...opts, customHits: [] });
      const without = runPromptCase(opts);
      const recHash = baseline.records[name]?.hash;
      if (!recHash || hashPrompts(withEmpty) !== recHash || hashPrompts(without) !== recHash) {
        mismatch += 1;
        console.error(`  基线不一致：${name}`);
      }
    }
    assert.equal(mismatch, 0, '无自定义命中 / 未传 customHits 时提示词与 v1.1 基线逐字一致');
    assert.equal(baseline.digest, 'sha256(system+user+maxTokens+mode+input+hits)');

    // 有自定义命中：考级模式（N2）提示词带自定义块且排在内置词表之前，合并候选 ≤ 8
    const runN2 = buildAnalysisPrompts({ langName: '简体中文', subtitle: jaCue, mode: 'n2', customHits: customForCue });
    assert.equal(runN2.mode, 'n2');
    assert.equal(runN2.maxTokens, 3600);
    assert.ok(runN2.system.includes('【考级模式：日语 N2】'));
    assert.ok(!runN2.system.includes('自定义词库'), 'system 不因自定义命中改变');
    const customMark = '【自定义词库命中（优先讲解）';
    const builtinMark = '【内置高频词表命中（日语 N2）';
    assert.ok(runN2.user.includes(customMark));
    assert.ok(runN2.user.includes('夕阳（词库A）'));
    assert.ok(runN2.user.includes('词库A'), '自定义命中块带词库名称');
    assert.ok(runN2.user.includes('夕日（ゆうひ〕') || runN2.user.includes('夕日（ゆうひ）'), '自定义命中保留读音');
    assert.ok(runN2.user.indexOf(customMark) >= 0 && runN2.user.indexOf(customMark) < runN2.user.indexOf(builtinMark), '自定义命中块在内置词表之前');
    assert.ok(runN2.user.includes(builtinMark), '内置词表块仍然保留');
    const builtinSection = runN2.user.slice(runN2.user.indexOf(builtinMark));
    assert.ok(!builtinSection.split('"""')[1].includes('夕日'), '与自定义重叠的夕日不再出现在内置候选里');
    assert.match(builtinSection.split('"""')[1], /本句未命中内置词表/, '本句唯一的内置命中被自定义覆盖后，内置补足给出占位说明');
    assert.equal(runN2.hits.length, 1, '自定义 夕日 覆盖了同名的内置命中，不重复计入候选');
    assert.equal(runN2.hits.length, mergeCustomHits(customForCue, collectWordHits('n2', jaCue), 8).length);
    assert.equal(runN2.hits[0].source, 'custom');
    assert.equal(runN2.hits[0].word, '夕日');
    assert.equal(runN2.hits.filter((h) => h.word === '夕日').length, 1);
    assert.equal(runN2.customHits.length, 1);
    // 自定义优先 + 内置补足（合成台词）：自定义「受験」覆盖内置，内置继续补足「終了 / 主人 / 就任」
    const runFill = buildAnalysisPrompts({
      langName: '简体中文', subtitle: builtinCue, mode: 'n2',
      customHits: [{ word: '受験', reading: 'じゅけん', meaning: '应试（自定义）', pos: '名词', level: 'N2 核心', lexiconName: '考试词库' }],
    });
    assert.equal(runFill.hits.length, 4);
    assert.equal(runFill.hits[0].source, 'custom');
    assert.equal(runFill.hits[0].meaning, '应试（自定义）');
    assert.deepEqual(runFill.hits.slice(1).map((h) => h.word), ['終了', '主人', '就任']);
    assert.ok(runFill.user.indexOf(customMark) < runFill.user.indexOf(builtinMark));
    assert.ok(runFill.user.includes('应试（自定义）'));
    const fillBuiltin = runFill.user.slice(runFill.user.indexOf(builtinMark)).split('"""')[1] || '';
    assert.ok(!fillBuiltin.includes('受験'), '与自定义重叠的 受験 不重复出现在内置补足里');
    assert.ok(fillBuiltin.includes('終了') && fillBuiltin.includes('主人') && fillBuiltin.includes('就任'), '未命中的内置 N2 词继续补足');
    assert.ok(fillBuiltin.includes('終了（しゅうりょう）'), '内置补足保留内置读音格式');
    // 自定义字段优先：同名内置词 夕日 的自定义读音/级别/释义覆盖内置参考
    const override = buildAnalysisPrompts({
      langName: '简体中文', subtitle: jaCue, mode: 'n2',
      customHits: [{ word: '夕日', reading: 'ゆうひ・カスタム', meaning: '自定义夕阳', pos: '名词', level: '我的级别', lexiconName: '覆盖词库' }],
    });
    assert.ok(override.user.includes('ゆうひ・カスタム'));
    assert.ok(override.user.includes('我的级别'));
    assert.ok(override.user.includes('自定义夕阳'));
    assert.ok(override.user.includes('覆盖词库'));
    const overrideBuiltin = override.user.slice(override.user.indexOf(builtinMark));
    assert.ok(!overrideBuiltin.includes('夕日'), '内置参考里不再重复夕日');
    assert.equal(override.hits[0].lexiconName, '覆盖词库');
    assert.equal(override.hits[0].meaning, '自定义夕阳');

    // 自定义命中占满 8 个候选时，提示词里不再追加内置命中
    const manyHits = Array.from({ length: 8 }, (_, i) => ({ word: `候補${i}`, reading: '', meaning: `释义${i}`, pos: '名词', level: 'N2', lexiconName: '满额词库' }));
    const runFull = buildAnalysisPrompts({ langName: '简体中文', subtitle: jaCue, mode: 'n2', customHits: manyHits });
    assert.equal(runFull.hits.length, 8);
    assert.ok(runFull.hits.every((h) => h.source === 'custom'));
    const fullBuiltin = runFull.user.slice(runFull.user.indexOf(builtinMark));
    const builtinLines = fullBuiltin.split('"""')[1]?.trim() || '';
    assert.equal(builtinLines, '（本句未命中内置词表，请按考纲自行挑选）', '自定义占满 8 个候选后不再追加内置命中');
    assert.ok(!fullBuiltin.includes('候補'));
    // 超过 8 个自定义命中只取前 8 个
    const runNine = buildAnalysisPrompts({ langName: '简体中文', subtitle: jaCue, mode: 'n2', customHits: manyHits.concat([{ word: '第九个', meaning: '不该出现', lexiconName: '超额词库' }]) });
    assert.equal(runNine.customHits.length, 8);
    assert.ok(!runNine.user.includes('第九个'));

    // 通用模式：有绑定的自定义命中同样进入提示词；无命中时与基线一致
    const generalHits = collectCustomHits([A, C], 'general', jaCue);
    assert.deepEqual(generalHits.map((h) => h.word), ['夕日']);
    const runGen = buildAnalysisPrompts({ langName: '简体中文', subtitle: jaCue, mode: 'general', customHits: generalHits });
    assert.equal(runGen.mode, 'general');
    assert.equal(runGen.maxTokens, 2600);
    assert.ok(runGen.user.includes(customMark));
    assert.ok(runGen.user.includes('夕阳（词库A）'));
    assert.ok(!runGen.user.includes(builtinMark), '通用模式没有内置考级词表');
    assert.equal(hashPrompts(buildAnalysisPrompts({ ...PROMPT_CASES.g_img_sub, customHits: [] })), baseline.records.g_img_sub.hash);
    // 纯文字（无图）模式：自定义命中块同样进入
    const runText = buildAnalysisPrompts({ langName: '简体中文', subtitle: jaCue, mode: 'n2', hasImage: false, customHits: customForCue });
    assert.equal(runText.input, 'text');
    assert.equal(runText.hits[0].source, 'custom');
    assert.ok(runText.user.includes(customMark));
    assert.ok(runText.user.includes('夕阳（词库A）'));
    assert.ok(runText.system.includes('【输入方式：纯文字，未上传截图】'));
    // 语言不匹配 + 未绑定词库：无自定义块，提示词与基线一致
    const noHits = collectCustomHits([A, B, C], 'cet', jaCue);
    assert.deepEqual(noHits, []);
    const runMismatch = buildAnalysisPrompts({ langName: '简体中文', subtitle: jaCue, mode: 'cet', customHits: noHits });
    assert.equal(runMismatch.mode, 'general');
    assert.ok(!runMismatch.user.includes(customMark));
    assert.equal(hashPrompts(buildAnalysisPrompts({ ...PROMPT_CASES.cet_mis_ja, customHits: [] })), baseline.records.cet_mis_ja.hash);
    // 英语四六级 + 英语台词：自定义 cherish / implement 进自定义块
    const cetHits = collectCustomHits([A, B, C], 'cet', enCue);
    const runCet = buildAnalysisPrompts({ langName: '简体中文', subtitle: enCue, mode: 'cet', customHits: cetHits });
    assert.equal(runCet.mode, 'cet');
    assert.equal(runCet.maxTokens, 3600);
    assert.ok(runCet.system.includes('【考级模式：英语四六级】'));
    assert.ok(runCet.user.includes('「英语四六级」考级模式'));
    assert.ok(runCet.user.includes(customMark));
    assert.ok(runCet.user.includes('珍惜（词库B）'));
    assert.ok(runCet.user.includes('实施（词库B）'));
    assert.ok(runCet.user.includes('词库B'));
    assert.ok(runCet.user.indexOf(customMark) < runCet.user.indexOf('【内置高频词表命中（英语四六级）'));
    assert.ok(runCet.hits.slice(0, 2).every((h) => h.source === 'custom'));
    assert.ok(!runCet.user.includes('夕阳（词库A）'), '未绑定 cet 的词库 A 不进入提示词');

    // 屏蔽内置词表（builtinEnabled=false）：完全不收集内置命中、不输出内置词表块，提示词措辞改为按考纲自行挑选
    const runNoBuiltin = buildAnalysisPrompts({ langName: '简体中文', subtitle: builtinCue, mode: 'n2', customHits: [], builtinEnabled: false });
    assert.equal(runNoBuiltin.builtinEnabled, false);
    assert.equal(runNoBuiltin.mode, 'n2');
    assert.equal(runNoBuiltin.maxTokens, 3600, '考级上限不变');
    assert.equal(runNoBuiltin.hits.length, 0, '屏蔽内置词表后不再有任何内置候选');
    assert.ok(!runNoBuiltin.user.includes('【内置高频词表命中'), '提示词里没有内置词表块');
    assert.ok(!runNoBuiltin.user.includes('本句未命中内置词表'), '也不输出内置词表的占位说明');
    assert.ok(!runNoBuiltin.user.includes('内置高频词表命中」'), '不再提示模型参考内置词表');
    assert.ok(runNoBuiltin.user.includes('已屏蔽内置词表'), '措辞说明用户已屏蔽内置词表');
    assert.ok(runNoBuiltin.user.includes('按考纲自行挑选'));
    for (const formatted of ['受験（じゅけん）', '終了（しゅうりょう）', '主人（しゅじん）', '就任（しゅうにん）']) {
      assert.ok(!runNoBuiltin.user.includes(formatted), `内置命中 ${formatted} 不应出现在提示词里（台词文本本身除外）`);
    }
    assert.ok(runNoBuiltin.system.includes('【考级模式：日语 N2】'), 'system 里的考级模式仍在');
    // 屏蔽内置 + 有自定义命中：只剩自定义块，没有内置块
    const runNoBuiltinCustom = buildAnalysisPrompts({
      langName: '简体中文', subtitle: builtinCue, mode: 'n2', builtinEnabled: false,
      customHits: [{ word: '受験', reading: 'じゅけん', meaning: '应试（自定义）', pos: '名词', level: 'N2 核心', lexiconName: '考试词库' }],
    });
    assert.equal(runNoBuiltinCustom.hits.length, 1, '屏蔽内置后候选只来自自定义词库');
    assert.equal(runNoBuiltinCustom.hits[0].source, 'custom');
    assert.equal(runNoBuiltinCustom.hits[0].word, '受験');
    assert.ok(runNoBuiltinCustom.user.includes(customMark));
    assert.ok(runNoBuiltinCustom.user.includes('应试（自定义）'));
    assert.ok(!runNoBuiltinCustom.user.includes('【内置高频词表命中'), '不再附加内置词表块');
    assert.ok(!runNoBuiltinCustom.user.includes('已屏蔽内置词表，没有词表候选'));
    assert.ok(runNoBuiltinCustom.user.includes('用户已屏蔽内置词表'), '有自定义命中时的措辞说明其余考纲词自行挑选');
    for (const formatted of ['終了（しゅうりょう）', '主人（しゅじん）', '就任（しゅうにん）']) {
      assert.ok(!runNoBuiltinCustom.user.includes(formatted), `未在自定义词库里的内置词 ${formatted} 不出现在提示词里`);
    }
    assert.equal((runNoBuiltinCustom.user.match(/受験（じゅけん）/g) || []).length, 1, '受験 只以自定义命中出现一次，内置候选不重复');
    // 英语四六级同样生效
    const runNoBuiltinCet = buildAnalysisPrompts({ langName: '简体中文', subtitle: enCue, mode: 'cet', customHits: [], builtinEnabled: false });
    assert.equal(runNoBuiltinCet.hits.length, 0);
    assert.ok(!runNoBuiltinCet.user.includes('【内置高频词表命中'));
    assert.equal(runNoBuiltinCet.mode, 'cet');
    assert.ok(runNoBuiltinCet.system.includes('【考级模式：英语四六级】'));
    for (const w of ['cherish', 'implement', 'appreciate']) assert.ok(!runNoBuiltinCet.user.includes(w + '〔'), `内置词 ${w} 不再作为候选出现（台词文本本身除外）`);
    assert.ok(!runNoBuiltinCet.user.includes('cherish（/'), '没有自定义命中时不出现自定义块');
    assert.ok(runNoBuiltinCet.user.includes('已屏蔽内置词表'));
    // 通用模式不受开关影响；屏蔽开关不改变默认（builtinEnabled 未传）时的基线
    const runGenOff = buildAnalysisPrompts({ langName: '简体中文', subtitle: jaCue, mode: 'general', customHits: [], builtinEnabled: false });
    const runGenOn = buildAnalysisPrompts({ langName: '简体中文', subtitle: jaCue, mode: 'general', customHits: [] });
    assert.equal(hashPrompts(runGenOff), hashPrompts(runGenOn), '通用模式提示词与内置开关无关');
    assert.equal(runGenOff.builtinEnabled, false);
    let offMismatch = 0;
    for (const [name, opts] of Object.entries(PROMPT_CASES)) {
      const run = buildAnalysisPrompts({ ...opts, builtinEnabled: true });
      if (hashPrompts(run) !== baseline.records[name].hash) offMismatch += 1;
    }
    assert.equal(offMismatch, 0, 'builtinEnabled=true 时 26 组基线与 v1.1 逐字一致（默认行为未变）');
  });

  // ============================================================
  // 浏览器端
  // ============================================================
  const mock = await startMockAI({ delayMs: 0 });
  const port = await freePort();
  const app = await startAppServer(port);
  const pw = await importPlaywright();
  const browser = await pw.chromium.launch({
    executablePath: findChromium(), headless: true,
    args: ['--autoplay-policy=no-user-gesture-required', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--hide-scrollbars'],
  });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, locale: 'zh-CN', acceptDownloads: true,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const pageErrors = [];
  const consoleErrors = [];
  page.on('pageerror', (err) => { pageErrors.push(err); });
  page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource: the server responded with a status of 404/.test(msg.text())) consoleErrors.push(msg.text()); });

  const step = async (name, fn) => {
    const t0 = Date.now();
    try {
      await fn();
      results.push({ name, ok: true, ms: Date.now() - t0 });
      console.log(`  \x1b[32m✓\x1b[0m ${name} \x1b[90m(${Date.now() - t0}ms)\x1b[0m`);
    } catch (err) {
      results.push({ name, ok: false, ms: Date.now() - t0, err });
      console.log(`  \x1b[31m✗\x1b[0m ${name}`);
      try { await page.screenshot({ path: path.join(SHOT_DIR, '_lexicons_failure.png') }); } catch { /* noop */ }
      throw err;
    }
  };
  const shot = (name) => page.screenshot({ path: path.join(SHOT_DIR, name) });
  const visible = (sel) => page.locator(sel).first().waitFor({ state: 'visible' });
  const hidden = (sel) => page.locator(sel).first().waitFor({ state: 'hidden' });
  const waitState = (fn, timeout = 10000, label = 'state', arg = null) => page.waitForFunction(fn, arg, { timeout }).catch((err) => {
    throw new Error(`等待条件超时（${label}）：${err.message.split('\n')[0]}`);
  });
  const clearToasts = () => page.evaluate(() => { document.querySelector('#toasts')?.replaceChildren(); });
  const toastText = () => page.locator('#toasts').innerText();
  const waitLanding = () => waitState(() => window.__frameLingo?.state?.view === 'landing', 12000, 'landing');
  const openSettings = async () => {
    await page.click('#btn-settings-top');
    await page.locator('#modal-settings:not(.hidden)').waitFor({ state: 'visible' });
  };
  const saveSettings = async () => {
    await page.click('#btn-save-settings');
    await hidden('#modal-settings');
  };
  const openLexicon = async () => {
    await page.click('#btn-open-lexicon');
    await page.locator('#modal-lexicon:not(.hidden)').waitFor({ state: 'visible' });
  };
  const analyzeReqs = () => mock.state.requests.filter((r) => r.kind === 'analyze');
  const card = (name) => page.locator('#lexicon-list .lexicon-card', { hasText: name }).first();
  const cardsCount = () => page.locator('#lexicon-list .lexicon-card').count();
  const cardNames = () => page.locator('#lexicon-list .lexicon-name').evaluateAll((els) => els.map((e) => e.textContent.trim()));
  const waitChecked = (name, mode, checked) => waitState(([n, m, c]) => {
    const el = Array.from(document.querySelectorAll('#lexicon-list .lexicon-card'))
      .find((x) => (x.querySelector('.lexicon-name')?.textContent || '').trim() === n);
    const cb = el?.querySelector(`input[data-lexicon-mode="${m}"]`);
    return Boolean(cb) && cb.checked === c;
  }, 5000, `${name} ${mode}=${checked}`, [name, mode, checked]);
  const upload = async (name, content, mimeType = 'text/plain') => {
    const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
    await page.locator('#input-lexicon-file').setInputFiles({ name, mimeType, buffer: buf });
  };
  const waitToast = (re, label = 'toast') => page.waitForFunction((source) => new RegExp(source).test(document.querySelector('#toasts')?.innerText || ''), re.source, { timeout: 5000 }).catch((err) => {
    throw new Error(`等待提示条超时（${label} / ${re}）：${err.message.split('\n')[0]}`);
  });
  const waitPreview = (kind, text) => waitState(([k, t]) => {
    const el = document.querySelector('#lexicon-import-preview');
    return Boolean(el) && !el.classList.contains('hidden') && el.classList.contains(`is-${k}`) && el.innerText.includes(t);
  }, 8000, `preview ${kind}: ${text}`, [kind, text]);
  const dbLexicons = () => page.evaluate(async () => {
    const db = await import('/js/db.js');
    const list = await db.dbGetAllLexicons();
    return list.map((l) => ({ id: l.id, name: l.name, language: l.language, modes: l.modes, count: l.count, bytes: l.bytes }));
  });
  const waitDone = (extraCheck, label) => waitState(([needle]) => {
    const fl = window.__frameLingo;
    if (fl.state.ai.status !== 'done') return false;
    if (!needle) return true;
    const a = fl.state.ai.analysis || {};
    return JSON.stringify(a).includes(needle) || String(fl.state.ai.model || '').includes(needle);
  }, 12000, label, [extraCheck || '']);

  try {
    // ============================================================
    await step('L2 IndexedDB v1 → v2 升级：保留 notes / kv 旧数据，新增 lexicons 存储', async () => {
      // 先拦住 app.js，让页面保持同源但不初始化数据库，手工建一个 v1 库
      await page.route('**/js/app.js', (route) => route.fulfill({ status: 200, contentType: 'text/javascript; charset=utf-8', body: '/* blocked for v1 seeding */' }));
      await page.goto(app.baseURL + '/', { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(200);
      const seeded = await page.evaluate(() => new Promise((resolve, reject) => {
        const del = indexedDB.deleteDatabase('framelingo-db');
        const create = () => {
          const req = indexedDB.open('framelingo-db', 1);
          req.onupgradeneeded = () => {
            const db = req.result;
            const notes = db.createObjectStore('notes', { keyPath: 'id' });
            notes.createIndex('updatedAt', 'updatedAt');
            db.createObjectStore('kv', { keyPath: 'key' });
          };
          req.onerror = () => reject(req.error);
          req.onsuccess = () => {
            const db = req.result;
            const tx = db.transaction(['notes', 'kv'], 'readwrite');
            tx.objectStore('notes').put({
              id: 'legacy-note-v1', title: '升级前的旧笔记', content: 'v1 数据库里的笔记', tags: ['旧版'], time: 0.95,
              videoKey: 'demo:rooftop-v1', videoName: '示例片段 · 放学后的天台',
              baseImage: 'data:image/jpeg;base64,AAAA', annotatedImage: 'data:image/jpeg;base64,AAAA',
              comments: [], strokes: [], createdAt: 1700000000000, updatedAt: 1700000000000,
            });
            tx.objectStore('kv').put({ key: 'legacy-kv', value: { keep: true } });
            tx.oncomplete = () => { const v = db.version; db.close(); resolve({ version: v }); };
            tx.onerror = () => reject(tx.error);
          };
        };
        del.onsuccess = del.onerror = del.onblocked = () => setTimeout(create, 30);
      }));
      assert.equal(seeded.version, 1);
      await page.unroute('**/js/app.js');
      await page.reload({ waitUntil: 'domcontentloaded' });
      await waitState(() => Boolean(window.__frameLingo), 15000, 'app init');
      await waitLanding();
      const info = await page.evaluate(async () => {
        const db = await import('/js/db.js');
        const notes = await db.dbGetAllNotes();
        const lexicons = await db.dbGetAllLexicons();
        const kv = await db.dbKvGet('legacy-kv');
        const raw = await new Promise((resolve, reject) => {
          const req = indexedDB.open('framelingo-db');
          req.onsuccess = () => { const d = req.result; resolve({ version: d.version, stores: Array.from(d.objectStoreNames) }); d.close(); };
          req.onerror = () => reject(req.error);
        });
        return { notes, lexicons, kv, raw, isolated: await db.dbGetLexicon('nope') };
      });
      assert.equal(info.raw.version, 2, '升级后数据库版本为 2');
      assert.deepEqual(info.raw.stores.slice().sort(), ['kv', 'lexicons', 'notes'], '保留 notes / kv 并新增 lexicons');
      assert.equal(info.notes.length, 1, 'v1 的旧笔记在升级后仍可读');
      assert.equal(info.notes[0].title, '升级前的旧笔记');
      assert.equal(info.notes[0].content, 'v1 数据库里的笔记');
      assert.equal(info.notes[0].id, 'legacy-note-v1');
      assert.equal(info.kv.keep, true, 'kv 数据保留');
      assert.deepEqual(info.lexicons, [], '新存储初始为空');
      assert.equal(info.isolated, undefined);
      // 笔记控制器已加载旧笔记
      await waitState(() => window.__frameLingo.notes.notes.length === 1 && window.__frameLingo.notes.notes[0].title === '升级前的旧笔记', 6000, 'legacy note loaded');
      // 新写入的词库在刷新后仍在
      const putId = await page.evaluate(async () => {
        const db = await import('/js/db.js');
        const w = await import('/js/word-match.js');
        const rec = w.createLexiconRecord({ name: '升级后写入', language: 'ja', entries: [{ w: '夕日', m: '夕阳' }], modes: ['general'] });
        await db.dbPutLexicon(rec);
        return rec.id;
      });
      await page.reload({ waitUntil: 'domcontentloaded' });
      await waitState(() => Boolean(window.__frameLingo), 15000, 'app init 2');
      await waitLanding();
      const after = await dbLexicons();
      assert.equal(after.length, 1);
      assert.equal(after[0].name, '升级后写入');
      assert.deepEqual(after[0].modes, ['general']);
      // 清掉这条测试词库，后面从空列表开始
      await page.evaluate(async (id) => { const db = await import('/js/db.js'); await db.dbDeleteLexicon(id); }, putId);
      assert.deepEqual(await dbLexicons(), []);
    });

    // ============================================================
    await step('L3 词库入口与空状态；CSV/TSV/TXT/JSON 模板下载与导入；超限/坏文件报错', async () => {
      await openSettings();
      assert.match(await page.locator('#settings-lexicon-meta').innerText(), /内置词表始终启用/);
      assert.equal(await page.locator('.lexicon-entry #btn-open-lexicon[data-action="open-lexicon"]').count(), 1);
      await openLexicon();
      assert.equal(await page.locator('#modal-settings').isVisible(), true, '词库弹窗打开时设置弹窗留在下层');
      await page.waitForTimeout(320);
      assert.equal(await page.locator('#lexicon-builtin .lexicon-badge.is-builtin').count(), 2, '两个内置词表始终启用');
      const builtinText = await page.locator('#lexicon-builtin').innerText();
      assert.equal((builtinText.match(/内置 · 始终启用/g) || []).length, 2);
      assert.match(builtinText, /日语 N2 内置高频词表/);
      assert.match(builtinText, /英语四六级内置高频词表/);
      assert.match(builtinText, /最多绑定 3 个自定义词库/);
      assert.match(builtinText, /最多 8 个候选/);
      assert.match(await page.locator('#lexicon-list .lexicon-empty').innerText(), /还没有自定义词库/);
      assert.equal(await page.locator('#lexicon-count').innerText(), '');
      assert.equal(await page.locator('#lexicon-import-preview').isVisible(), false);
      const fmtHint = await page.locator('.lexicon-format-hint').innerText();
      assert.match(fmtHint, /CSV 标准格式/, '导入区显示 CSV 标准格式提示');
      assert.match(fmtHint, /word,reading,meaning,pos,level/);
      assert.match(fmtHint, /夕日,ゆうひ,夕阳,名词,N2 核心/);
      assert.match(fmtHint, /最少只需 word（词形）一列/);
      await shot('v12-lexicons-01-empty.png');

      // 四种模板下载：文件名、MIME 内容均可回读
      for (const fmt of ['csv', 'tsv', 'txt', 'json']) {
        const [dl] = await Promise.all([page.waitForEvent('download'), page.click(`#modal-lexicon [data-lexicon-template="${fmt}"]`)]);
        assert.equal(dl.suggestedFilename(), `framelingo-lexicon-template.${fmt}`);
        const p = path.join(TMP_DIR, `template.${fmt}`);
        await dl.saveAs(p);
        const text = fs.readFileSync(p, 'utf8');
        const parsed = wm.parseLexiconText(text, { filename: `framelingo-lexicon-template.${fmt}` });
        assert.equal(parsed.ok, true, `${fmt} 模板下载后可回读：${parsed.error || ''}`);
        assert.equal(parsed.count, 3);
        assert.deepEqual(parsed.entries.map((e) => e.w), ['夕日', '放課後', 'cherish']);
      }

      // A：CSV（文件名作词库名、去重、自动识别日语）
      const csvA = 'word,reading,meaning,pos,level\n放課後,ほうかご,放学后,名词,N2 常见\n夕日,ゆうひ,夕阳（词库A）,名词,N2 核心\n夕日,ゆうひ,重复行,名词,N2 核心\n文化祭,ぶんかさい,校园文化节,名词,N2 词汇\n';
      await clearToasts();
      await upload('我的N2生词.csv', csvA, 'text/csv');
      await waitPreview('ok', '导入成功：我的N2生词');
      const prevA = await page.locator('#lexicon-import-preview').innerText();
      assert.match(prevA, /CSV/);
      assert.match(prevA, /日语/);
      assert.match(prevA, /3 条/);
      assert.match(prevA, /去重 1 条/);
      assert.match(prevA, /放課後（ほうかご）：放学后/);
      assert.match(await toastText(), /已导入词库「我的N2生词」：3 条词条/);
      assert.equal(await cardsCount(), 1);
      assert.match(await card('我的N2生词').innerText(), /日语/);
      assert.match(await card('我的N2生词').innerText(), /3 条词条/);
      assert.match(await card('我的N2生词').innerText(), /更新于/);
      assert.equal(await page.locator('#lexicon-count').innerText(), '1 个词库 · 3 条词条');
      await page.waitForTimeout(250);

      // B：TSV + 自定义名称输入框
      const tsvB = 'word\treading\tmeaning\tpos\tlevel\ncherish\t/ˈtʃerɪʃ/\t珍惜（词库B）\tv.\t六级核心\nimplement\t/ˈɪmplɪment/\t实施（词库B）\tv.\t四级核心\n';
      await page.fill('#lexicon-import-name', '我的英语词库');
      await clearToasts();
      await upload('words.tsv', tsvB, 'text/tab-separated-values');
      await waitPreview('ok', '导入成功：我的英语词库');
      assert.match(await page.locator('#lexicon-import-preview').innerText(), /TSV · 英语 · 2 条/);
      assert.match(await page.locator('#lexicon-import-preview').innerText(), /cherish（\/ˈtʃerɪʃ\/）：珍惜（词库B）/);
      assert.equal(await page.inputValue('#lexicon-import-name'), '', '导入成功后清空名称输入框');
      assert.equal(await cardsCount(), 2);
      assert.match(await card('我的英语词库').innerText(), /英语/);

      // C：TXT（管道分隔 + 注释）
      const txtC = '# 我的补充词库\n# 每行一条\n放課後 | ほうかご | 放学后（TXT） | 名词 | N2 常见\n夕焼け | ゆうやけ | 晚霞（TXT） | 名词 | N2 常见\n';
      await upload('jlpt-extra.txt', txtC, 'text/plain');
      await waitPreview('ok', '导入成功：jlpt-extra');
      assert.match(await page.locator('#lexicon-import-preview').innerText(), /TXT · 日语 · 2 条/);
      assert.equal(await cardsCount(), 3);

      // D：JSON（对象里带 name / language）
      const jsonD = JSON.stringify({
        name: '片假名词库', language: 'ja',
        entries: [
          { word: 'テレビ', reading: 'てれび', meaning: '电视', pos: '名词', level: 'N2 常见' },
          { word: 'アルバイト', reading: 'あるばいと', meaning: '打工', pos: '名词', level: 'N2 词汇' },
          { word: 'テレビ', reading: 'てれび', meaning: '重复', pos: '名词', level: '' },
        ],
      }, null, 2);
      await upload('whatever.json', jsonD, 'application/json');
      await waitPreview('ok', '导入成功：片假名词库');
      assert.match(await page.locator('#lexicon-import-preview').innerText(), /JSON · 日语 · 2 条 · .*去重 1 条/);
      assert.equal(await cardsCount(), 4);
      assert.equal(await page.locator('#lexicon-count').innerText(), '4 个词库 · 9 条词条');
      assert.deepEqual((await dbLexicons()).map((l) => l.name).sort(), ['jlpt-extra', '我的N2生词', '我的英语词库', '片假名词库'].sort());
      await shot('v12-lexicons-02-imported.png');

      // 报错：空文件
      await clearToasts();
      await upload('empty.csv', '', 'text/csv');
      await waitPreview('error', '文件是空的');
      assert.match(await toastText(), /文件是空的/);
      assert.equal(await cardsCount(), 4);
      await shot('v12-lexicons-03-import-error.png');
      // 报错：坏 JSON
      await upload('broken.json', '{ "entries": [ ', 'application/json');
      await waitPreview('error', 'JSON 格式无法解析');
      assert.equal(await cardsCount(), 4);
      // 报错：只有表头
      await upload('only-header.csv', 'word,reading,meaning\n', 'text/csv');
      await waitPreview('error', '没有解析到有效的词条');
      assert.equal(await cardsCount(), 4);
      // 报错：超过 5MB
      const bigBuf = Buffer.alloc(wm.MAX_LEXICON_BYTES + 256, 0x61);
      await upload('too-big.csv', bigBuf, 'text/csv');
      await waitPreview('error', '超过 5MB 上限');
      assert.match(await toastText(), /超过 5MB 上限/);
      assert.equal(await cardsCount(), 4);
      // 报错：超过 30000 条
      const manyLines = Array.from({ length: 30001 }, (_, i) => `item${i + 1}`).join('\n');
      await upload('too-many.txt', manyLines, 'text/plain');
      await waitPreview('error', '30,000');
      assert.equal(await cardsCount(), 4);
      // 数据库里仍然是 4 个词库
      assert.equal((await dbLexicons()).length, 4);
    });

    // ============================================================
    await step('L4 词库管理：重命名（空名/重名拒绝、Esc 取消）、模式绑定每模式最多 3 个、删除确认与释放名额、刷新保留', async () => {
      // 重命名 C：空名、重名被拒且保留输入；成功后列表与数据库更新
      const cCard = card('jlpt-extra');
      await cCard.locator('[data-lexicon-action="rename"]').click();
      await cCard.locator('.lexicon-rename-input').waitFor({ state: 'visible' });
      assert.equal(await cCard.locator('.lexicon-rename-input').inputValue(), 'jlpt-extra');
      await clearToasts();
      await cCard.locator('.lexicon-rename-input').fill('   ');
      await cCard.locator('[data-lexicon-rename-form] button[type="submit"]').click();
      assert.match(await toastText(), /词库名称不能为空/);
      assert.equal(await cCard.locator('.lexicon-rename-input').isVisible(), true);
      await clearToasts();
      await cCard.locator('.lexicon-rename-input').fill('我的N2生词');
      await cCard.locator('[data-lexicon-rename-form] button[type="submit"]').click();
      assert.match(await toastText(), /已有同名词库/);
      assert.equal(await cCard.locator('.lexicon-rename-input').isVisible(), true, '重名时保留重命名输入');
      assert.equal(await cCard.locator('.lexicon-rename-input').inputValue(), '我的N2生词');
      await clearToasts();
      await cCard.locator('.lexicon-rename-input').fill('JLPT 补充词');
      await cCard.locator('[data-lexicon-rename-form] button[type="submit"]').click();
      await waitState(() => Array.from(document.querySelectorAll('#lexicon-list .lexicon-name')).some((el) => el.textContent.trim() === 'JLPT 补充词'), 5000, 'renamed card');
      assert.match(await toastText(), /词库已重命名为「JLPT 补充词」/);
      assert.equal(await card('JLPT 补充词').locator('.lexicon-name').innerText(), 'JLPT 补充词');
      assert.equal(await page.locator('#lexicon-list .lexicon-rename-input').count(), 0);

      // 重命名输入框里按 Esc：只取消重命名，不关闭词库弹窗
      const dCard = card('片假名词库');
      await dCard.locator('[data-lexicon-action="rename"]').click();
      await dCard.locator('.lexicon-rename-input').waitFor({ state: 'visible' });
      await dCard.locator('.lexicon-rename-input').fill('不该保存的名字');
      await page.keyboard.press('Escape');
      await waitState(() => !document.querySelector('#lexicon-list .lexicon-rename-input'), 4000, 'rename cancelled');
      assert.equal(await page.locator('#modal-lexicon').isVisible(), true, 'Esc 只取消重命名');
      assert.equal(await card('片假名词库').locator('.lexicon-name').innerText(), '片假名词库');

      // 绑定：A → 通用 + 日语 N2
      await clearToasts();
      await card('我的N2生词').locator('input[data-lexicon-mode="general"]').click();
      await waitChecked('我的N2生词', 'general', true);
      await waitToast(/已绑定到「通用」：我的N2生词/);
      await card('我的N2生词').locator('input[data-lexicon-mode="n2"]').click();
      await waitChecked('我的N2生词', 'n2', true);
      await waitToast(/已绑定到「日语 N2」：我的N2生词/);
      // C → 日语 N2；D → 日语 N2（此时 n2 已满 3 个：A / C / D）
      await card('JLPT 补充词').locator('input[data-lexicon-mode="n2"]').click();
      await waitChecked('JLPT 补充词', 'n2', true);
      await waitToast(/已绑定到「日语 N2」：JLPT 补充词/);
      await card('片假名词库').locator('input[data-lexicon-mode="n2"]').click();
      await waitChecked('片假名词库', 'n2', true);
      await waitToast(/已绑定到「日语 N2」：片假名词库/);
      // B → 英语四六级 可以；再绑日语 N2 被拦截
      await card('我的英语词库').locator('input[data-lexicon-mode="cet"]').click();
      await waitChecked('我的英语词库', 'cet', true);
      await waitToast(/已绑定到「英语四六级」：我的英语词库/);
      await clearToasts();
      await card('我的英语词库').locator('input[data-lexicon-mode="n2"]').click();
      await waitState(() => /最多绑定 3 个自定义词库/.test(document.querySelector('#toasts')?.innerText || ''), 4000, 'limit toast');
      await waitChecked('我的英语词库', 'n2', false);
      let lex = await dbLexicons();
      const modesOf = (name) => (lex.find((l) => l.name === name)?.modes || []).slice().sort();
      assert.deepEqual(modesOf('我的N2生词'), ['general', 'n2']);
      assert.deepEqual(modesOf('JLPT 补充词'), ['n2']);
      assert.deepEqual(modesOf('片假名词库'), ['n2']);
      assert.deepEqual(modesOf('我的英语词库'), ['cet']);
      await shot('v12-lexicons-04-bound.png');

      // 删除 D（已绑定 n2）：先取消再确认；删除后释放 n2 名额
      await clearToasts();
      await card('片假名词库').locator('[data-lexicon-action="delete"]').click();
      await visible('#modal-confirm');
      assert.match(await page.locator('#confirm-title').innerText(), /片假名词库/);
      await page.click('#confirm-cancel');
      await hidden('#modal-confirm');
      assert.equal(await cardsCount(), 4, '取消删除不改动词库');
      await card('片假名词库').locator('[data-lexicon-action="delete"]').click();
      await visible('#modal-confirm');
      await page.click('#confirm-ok');
      await hidden('#modal-confirm');
      await waitState(() => document.querySelectorAll('#lexicon-list .lexicon-card').length === 3, 5000, 'lexicon deleted');
      assert.match(await toastText(), /已删除自定义词库「片假名词库」/);
      assert.deepEqual((await cardNames()).slice().sort(), ['JLPT 补充词', '我的N2生词', '我的英语词库'].sort());
      assert.match(await page.locator('#lexicon-count').innerText(), /3 个词库 · 7 条词条/);
      assert.equal((await dbLexicons()).length, 3);
      // 名额释放后 B → 日语 N2 可以绑定
      await clearToasts();
      await card('我的英语词库').locator('input[data-lexicon-mode="n2"]').click();
      await waitChecked('我的英语词库', 'n2', true);
      await waitToast(/已绑定到「日语 N2」：我的英语词库/);
      lex = await dbLexicons();
      assert.deepEqual(modesOf('我的英语词库'), ['cet', 'n2']);
      // 取消绑定
      await clearToasts();
      await card('我的英语词库').locator('input[data-lexicon-mode="cet"]').click();
      await waitChecked('我的英语词库', 'cet', false);
      await waitToast(/已取消「英语四六级」绑定：我的英语词库/);
      lex = await dbLexicons();
      assert.deepEqual(modesOf('我的英语词库'), ['n2']);
      // 恢复 B 的英语四六级绑定，供后面解析断言使用
      await card('我的英语词库').locator('input[data-lexicon-mode="cet"]').click();
      await waitChecked('我的英语词库', 'cet', true);
      await waitToast(/已绑定到「英语四六级」：我的英语词库/);

      // 内置词表开关：默认启用（两行「内置 · 始终启用」）；点开关可完全屏蔽内置词表、只启用自定义词库，并持久化
      const builtinToggle = page.locator('#builtin-lexicon-toggle');
      assert.equal(await builtinToggle.getAttribute('role'), 'switch');
      assert.equal(await builtinToggle.getAttribute('aria-checked'), 'true');
      assert.equal(await page.locator('#lexicon-builtin [data-builtin-badge].is-builtin').count(), 2);
      assert.match(await page.locator('#lexicon-builtin').innerText(), /内置 · 始终启用/);
      await clearToasts();
      await builtinToggle.click();
      await waitToast(/已屏蔽内置词表，只启用自定义词库/);
      assert.equal(await builtinToggle.getAttribute('aria-checked'), 'false');
      assert.equal(await page.locator('#lexicon-builtin').evaluate((el) => el.classList.contains('is-off')), true);
      assert.equal(await page.locator('#lexicon-builtin .lexicon-badge.is-builtin').count(), 0, '屏蔽后不再显示「内置 · 始终启用」');
      assert.equal(await page.locator('#lexicon-builtin [data-builtin-badge].is-off').count(), 2);
      const offText = await page.locator('#lexicon-builtin').innerText();
      assert.ok(!offText.includes('内置 · 始终启用'));
      assert.equal((offText.match(/已屏蔽/g) || []).length >= 2, true);
      assert.match(await page.locator('#lexicon-builtin-hint').innerText(), /已屏蔽内置词表：解析与词表只使用自定义词库/);
      assert.deepEqual(JSON.parse(await page.evaluate(() => localStorage.getItem('fl.lexiconPrefs.v1'))), { builtinEnabled: false }, '屏蔽状态写入 fl.lexiconPrefs.v1');
      assert.equal(await cardsCount(), 3, '屏蔽内置词表不影响自定义词库');
      // 关掉词库弹窗：设置里的词库摘要显示「内置词表已屏蔽」
      await page.keyboard.press('Escape');
      await hidden('#modal-lexicon');
      assert.match(await page.locator('#settings-lexicon-meta').innerText(), /内置词表已屏蔽 · 3 个自定义词库 · 当前「通用」已绑定 1\/3 个/);
      await shot('v13-lexicons-builtin-off.png');
      // 重新打开词库弹窗：开关状态保留；再点一次重新启用内置词表
      await openLexicon();
      assert.equal(await page.locator('#builtin-lexicon-toggle').getAttribute('aria-checked'), 'false');
      await clearToasts();
      await page.locator('#builtin-lexicon-toggle').click();
      await waitToast(/已重新启用内置词表/);
      assert.equal(await page.locator('#builtin-lexicon-toggle').getAttribute('aria-checked'), 'true');
      assert.equal(await page.locator('#lexicon-builtin .lexicon-badge.is-builtin').count(), 2);
      assert.equal(await page.locator('#lexicon-builtin [data-builtin-badge].is-off').count(), 0);
      assert.deepEqual(JSON.parse(await page.evaluate(() => localStorage.getItem('fl.lexiconPrefs.v1'))), { builtinEnabled: true });

      // 关闭词库弹窗（Esc）→ 回到设置弹窗，摘要反映当前模式绑定数
      await page.keyboard.press('Escape');
      await hidden('#modal-lexicon');
      await visible('#modal-settings');
      const meta = await page.locator('#settings-lexicon-meta').innerText();
      assert.match(meta, /内置词表始终启用/);
      assert.match(meta, /3 个自定义词库/);
      assert.match(meta, /当前「通用」已绑定 1\/3 个/);
      await page.selectOption('#set-mode', 'n2');
      assert.match(await page.locator('#settings-lexicon-meta').innerText(), /当前「日语 N2」已绑定 3\/3 个/);
      await page.selectOption('#set-mode', 'cet');
      assert.match(await page.locator('#settings-lexicon-meta').innerText(), /当前「英语四六级」已绑定 1\/3 个/);
      await page.selectOption('#set-mode', 'general');
      assert.match(await page.locator('#settings-lexicon-meta').innerText(), /当前「通用」已绑定 1\/3 个/);
      await shot('v12-lexicons-05-settings-entry.png');

      // 刷新后词库、名称与绑定关系仍在
      await page.reload({ waitUntil: 'domcontentloaded' });
      await waitState(() => Boolean(window.__frameLingo), 15000, 'app init after reload');
      await waitLanding();
      await openSettings();
      assert.match(await page.locator('#settings-lexicon-meta').innerText(), /3 个自定义词库/);
      assert.match(await page.locator('#settings-lexicon-meta').innerText(), /当前「通用」已绑定 1\/3 个/);
      await openLexicon();
      await page.waitForTimeout(350);
      assert.equal(await cardsCount(), 3);
      await waitChecked('我的N2生词', 'n2', true);
      assert.equal(await card('我的N2生词').locator('input[data-lexicon-mode="general"]').isChecked(), true);
      assert.equal(await card('我的N2生词').locator('input[data-lexicon-mode="cet"]').isChecked(), false);
      assert.equal(await card('JLPT 补充词').locator('input[data-lexicon-mode="n2"]').isChecked(), true);
      assert.equal(await card('JLPT 补充词').locator('input[data-lexicon-mode="general"]').isChecked(), false);
      assert.equal(await card('我的英语词库').locator('input[data-lexicon-mode="n2"]').isChecked(), true);
      assert.equal(await card('我的英语词库').locator('input[data-lexicon-mode="cet"]').isChecked(), true);
      assert.equal(await page.locator('#modal-settings').isVisible(), true);
      await shot('v12-lexicons-06-modal.png');
      // 底部「关闭」按钮：只关词库弹窗，设置弹窗仍在
      await page.click('#modal-lexicon .lexicon-foot [data-close="lexicon"]');
      await hidden('#modal-lexicon');
      await visible('#modal-settings');
      await page.keyboard.press('Escape');
      await hidden('#modal-settings');
      // 词库弹窗单独打开时的返回键 / 遮罩
      await openSettings();
      await openLexicon();
      const handled = await page.evaluate(() => window.__frameLingo.handleBack());
      assert.equal(handled, true);
      await hidden('#modal-lexicon');
      await visible('#modal-settings');
      await page.click('#btn-open-lexicon');
      await visible('#modal-lexicon');
      await page.mouse.click(8, 8);
      await hidden('#modal-lexicon');
      await visible('#modal-settings');
      await page.keyboard.press('Escape');
      await hidden('#modal-settings');
    });

    // ============================================================
    await step('L5 解析：N2 命中自定义词库优先、内置补足；四六级命中英语词库；通用模式绑定生效；未绑定模式不泄漏', async () => {
      // 配置可用的 Mock 模型（DeepSeek 官方协议指向本机 Mock，走 server.mjs 代理，便于校验 max_tokens 上限）
      await openSettings();
      await page.selectOption('#set-provider', 'deepseek');
      assert.equal(await page.inputValue('#set-protocol'), 'deepseek');
      await page.fill('#set-baseurl', mock.baseUrl);
      await page.fill('#set-apikey', 'sk-lex-test');
      await page.fill('#set-model', 'mock-vision');
      await page.selectOption('#set-mode', 'n2');
      await saveSettings();

      // 打开示例片段，停在第一句：ねえ、見て。夕日がこんなに近いよ。→ 命中「我的N2生词」的 夕日
      await page.click('#btn-demo');
      await waitState(() => { const fl = window.__frameLingo; return fl.state.view === 'workspace' && fl.state.duration > 5 && fl.state.cues.length === 4 && fl.player.video.readyState >= 2; }, 15000, 'demo loaded');
      await page.evaluate(async () => { await window.__frameLingo.player.pause(); await window.__frameLingo.player.seekTo(0.95); });
      await waitState(() => window.__frameLingo.state.activeCueIndex === 0, 4000, 'cue 0 active');
      await clearToasts();
      const n0 = analyzeReqs().length;
      await page.keyboard.press('a');
      await waitState(() => window.__frameLingo.state.ai.status === 'done', 12000, 'n2 analysis done');
      assert.equal(analyzeReqs().length, n0 + 1);
      const r1 = analyzeReqs().at(-1);
      assert.equal(r1.promptMode, 'n2');
      assert.equal(r1.maxTokens, 3600);
      assert.equal(r1.model, 'mock-vision');
      assert.ok(r1.system.includes('【考级模式：日语 N2】'));
      const customMark = '【自定义词库命中（优先讲解）';
      const builtinMark = '【内置高频词表命中（日语 N2）';
      assert.ok(r1.userText.includes(customMark), 'N2 解析请求应带自定义词库命中块');
      assert.ok(r1.userText.includes('夕日（ゆうひ') && r1.userText.includes('我的N2生词'), '自定义命中块带词形/读音/词库名');
      assert.ok(r1.userText.includes('夕阳（词库A）'), '自定义释义优先');
      assert.ok(r1.userText.indexOf(customMark) < r1.userText.indexOf(builtinMark), '自定义命中块在内置词表之前');
      assert.ok(r1.userText.includes(builtinMark), '内置 N2 词表仍补足候选');
      assert.ok(r1.userText.includes('夕日（ゆうひ）〔我的N2生词 · N2 核心 · 名词〕：夕阳（词库A）'), '自定义命中块带读音、词库名、词性级别与自定义释义');
      const builtinPart1 = r1.userText.slice(r1.userText.indexOf(builtinMark));
      assert.ok(!builtinPart1.split('"""')[1].includes('夕日'), '内置补足里不再重复自定义已命中的 夕日');
      assert.match(builtinPart1.split('"""')[1], /本句未命中内置词表/, '本句唯一的内置 N2 命中 夕日 已被自定义命中优先覆盖，不重复计入候选');
      assert.ok(!r1.userText.includes('文化祭'), '没有出现在当前台词里的词条不进提示词');
      assert.ok(!r1.userText.includes('词库B'), '只绑定 N2 的英语词库未在日语台词里命中');
      assert.equal(await page.locator('#ai-panel .exam-card').count(), 3, '考级词汇卡正常渲染');
      await shot('v12-lexicons-07-n2-result.png');

      // 切换到英语字幕 + 四六级模式：命中「我的英语词库」的 cherish / implement
      await page.setInputFiles('#input-subs', EN_SRT);
      await waitState(() => window.__frameLingo.state.subName === 'exam-en.srt' && window.__frameLingo.state.cues.length === 2, 6000, 'EN subtitle loaded');
      await page.evaluate(async () => { await window.__frameLingo.player.seekTo(0.95); });
      await waitState(() => /cherish every opportunity/.test(document.querySelector('#subtitle-overlay')?.innerText || ''), 4000, 'EN cue overlay');
      await openSettings();
      await page.selectOption('#set-mode', 'cet');
      await saveSettings();
      const n1 = analyzeReqs().length;
      await page.keyboard.press('a');
      await waitState(() => { const fl = window.__frameLingo; return fl.state.ai.status === 'done' && fl.state.ai.mode === 'cet'; }, 12000, 'cet analysis done');
      assert.equal(analyzeReqs().length, n1 + 1);
      const r2 = analyzeReqs().at(-1);
      assert.equal(r2.promptMode, 'cet');
      assert.equal(r2.maxTokens, 3600);
      assert.ok(r2.system.includes('【考级模式：英语四六级】'));
      assert.ok(r2.userText.includes(customMark), '四六级解析请求带自定义词库命中块');
      assert.ok(r2.userText.includes('我的英语词库'));
      assert.ok(r2.userText.includes('cherish') && r2.userText.includes('珍惜（词库B）'));
      assert.ok(r2.userText.includes('implement') && r2.userText.includes('实施（词库B）'));
      assert.ok(r2.userText.indexOf(customMark) < r2.userText.indexOf('【内置高频词表命中（英语四六级）'));
      assert.ok(r2.userText.includes('cherish（/ˈtʃerɪʃ/）〔我的英语词库 · 六级核心 · v.〕：珍惜（词库B）'), '四六级自定义命中块带词库名与自定义释义');
      const builtinPart2 = r2.userText.slice(r2.userText.indexOf('【内置高频词表命中（英语四六级）')).split('"""')[1] || '';
      assert.ok(!builtinPart2.includes('cherish') && !builtinPart2.includes('implement'), '本句内置命中的 cherish / implement 由自定义词库优先覆盖，不在内置候选里重复');
      assert.ok(!r2.userText.includes('夕阳（词库A）'), '未绑定 cet 的「我的N2生词」不参与四六级解析');
      assert.ok(!r2.userText.includes('文化祭'));
      await shot('v12-lexicons-08-cet-result.png');

      // 通用模式 + 日语字幕：绑定了「通用」的词库同样生效
      await page.setInputFiles('#input-subs', DEMO_SRT);
      await waitState(() => window.__frameLingo.state.subName === 'demo.srt' && window.__frameLingo.state.cues.length === 4, 6000, 'JP subtitle back');
      await page.evaluate(async () => { await window.__frameLingo.player.seekTo(0.95); });
      await waitState(() => /夕日がこんなに近いよ/.test(document.querySelector('#subtitle-overlay')?.innerText || ''), 4000, 'JP cue overlay');
      await openSettings();
      await page.selectOption('#set-mode', 'general');
      await saveSettings();
      const n2 = analyzeReqs().length;
      await page.keyboard.press('a');
      await waitState(() => { const fl = window.__frameLingo; return fl.state.ai.status === 'done' && fl.state.ai.mode === 'general'; }, 12000, 'general analysis done');
      assert.equal(analyzeReqs().length, n2 + 1);
      const r3 = analyzeReqs().at(-1);
      assert.equal(r3.promptMode, 'general');
      assert.equal(r3.maxTokens, 2600);
      assert.ok(!r3.system.includes('考级模式'));
      assert.ok(r3.userText.includes(customMark), '通用模式同样带自定义词库命中块');
      assert.ok(r3.userText.includes('夕阳（词库A）'));
      assert.ok(r3.userText.includes('我的N2生词'));
      assert.ok(!r3.userText.includes('【内置高频词表命中'), '通用模式没有考级内置词表');
      assert.ok(!r3.userText.includes('词库B'), '未绑定「通用」的英语词库不参与通用解析');

      // 未绑定 + 语言不匹配：四六级模式 + 日语字幕（无自定义命中 → 不带自定义块，按通用提示词输出）
      await openSettings();
      await page.selectOption('#set-mode', 'cet');
      await saveSettings();
      const n3 = analyzeReqs().length;
      await page.keyboard.press('a');
      await waitState(() => { const fl = window.__frameLingo; return fl.state.ai.status === 'done' && fl.state.ai.mode === 'cet' && fl.state.ai.time < 3.5; }, 12000, 'cet+ja analysis done');
      assert.equal(analyzeReqs().length, n3 + 1);
      const r4 = analyzeReqs().at(-1);
      assert.equal(r4.promptMode, 'general', '四六级 + 日语字幕：提示词回退通用');
      assert.equal(r4.maxTokens, 2600);
      assert.ok(!r4.userText.includes(customMark), '未绑定到 cet 的词库不产生自定义命中，也不输出自定义块');
      assert.ok(!r4.userText.includes('夕阳（词库A）'));

      // 日语 N2 + 第三句（明日も、ここで会える？）：绑定词库无命中 → 不带自定义块
      await openSettings();
      await page.selectOption('#set-mode', 'n2');
      await saveSettings();
      await page.evaluate(async () => { await window.__frameLingo.player.seekTo(6.9); });
      await waitState(() => window.__frameLingo.state.activeCueIndex === 2, 4000, 'cue 2 active');
      const n4 = analyzeReqs().length;
      await page.keyboard.press('a');
      await waitState(() => { const fl = window.__frameLingo; return fl.state.ai.status === 'done' && fl.state.ai.mode === 'n2' && fl.state.ai.time > 6 && fl.state.ai.time < 9.5; }, 12000, 'n2 no-hit analysis done');
      assert.equal(analyzeReqs().length, n4 + 1);
      const r5 = analyzeReqs().at(-1);
      assert.equal(r5.promptMode, 'n2');
      assert.equal(r5.maxTokens, 3600);
      assert.ok(r5.system.includes('【考级模式：日语 N2】'));
      assert.ok(!r5.userText.includes(customMark), '没有命中时不输出自定义词库块');
      assert.ok(!r5.userText.includes('夕阳（词库A）'));
      assert.ok(r5.userText.includes(builtinMark), '无自定义命中时仍输出内置词表候选');
      assert.match(r5.userText, /明日も、ここで会える？/);

      // ===== 屏蔽内置词表（设置 → 自定义词库 → 关闭「内置词表」开关）=====
      await openSettings();
      await openLexicon();
      await clearToasts();
      await page.click('#builtin-lexicon-toggle');
      await waitToast(/已屏蔽内置词表，只启用自定义词库/);
      await page.keyboard.press('Escape');
      await hidden('#modal-lexicon');
      await page.keyboard.press('Escape');
      await hidden('#modal-settings');
      assert.equal(await page.evaluate(() => window.__frameLingo.lexiconPrefs.builtinEnabled), false);
      // 第 1 句（有自定义命中 夕日）：只带自定义块，没有任何内置词表块 / 占位说明
      await page.evaluate(async () => { await window.__frameLingo.player.seekTo(0.95); });
      await waitState(() => window.__frameLingo.state.activeCueIndex === 0, 4000, 'cue 0 again');
      const n5 = analyzeReqs().length;
      await page.keyboard.press('a');
      await waitState(() => { const fl = window.__frameLingo; return fl.state.ai.status === 'done' && fl.state.ai.time < 3.5 && fl.state.ai.builtinEnabled === false; }, 12000, 'builtin-off analysis done');
      assert.equal(analyzeReqs().length, n5 + 1);
      const r6 = analyzeReqs().at(-1);
      assert.equal(r6.promptMode, 'n2');
      assert.equal(r6.maxTokens, 3600);
      assert.ok(r6.system.includes('【考级模式：日语 N2】'));
      assert.ok(r6.userText.includes(customMark), '屏蔽内置词表后仍带自定义命中块');
      assert.ok(r6.userText.includes('夕日（ゆうひ）〔我的N2生词 · N2 核心 · 名词〕：夕阳（词库A）'));
      assert.ok(!r6.userText.includes('【内置高频词表命中'), '屏蔽内置词表后提示词里没有内置词表块');
      assert.ok(!r6.userText.includes('本句未命中内置词表'), '也没有内置词表的占位说明');
      assert.ok(r6.userText.includes('用户已屏蔽内置词表'));
      await shot('v13-lexicons-analysis-builtin-off.png');

      // 第 3 句（无自定义命中）：既没有自定义块，也没有内置块，措辞说明已屏蔽内置词表
      await page.evaluate(async () => { await window.__frameLingo.player.seekTo(6.9); });
      await waitState(() => window.__frameLingo.state.activeCueIndex === 2, 4000, 'cue 2 again');
      const n6 = analyzeReqs().length;
      await page.keyboard.press('a');
      await waitState(() => { const fl = window.__frameLingo; return fl.state.ai.status === 'done' && fl.state.ai.time > 6 && fl.state.ai.time < 9.5 && fl.state.ai.builtinEnabled === false; }, 12000, 'builtin-off no-hit analysis done');
      assert.equal(analyzeReqs().length, n6 + 1);
      const r7 = analyzeReqs().at(-1);
      assert.equal(r7.promptMode, 'n2');
      assert.equal(r7.maxTokens, 3600);
      assert.ok(!r7.userText.includes(customMark));
      assert.ok(!r7.userText.includes('【内置高频词表命中'));
      assert.ok(!r7.userText.includes('本句未命中内置词表'));
      assert.ok(r7.userText.includes('已屏蔽内置词表'));
      assert.match(r7.userText, /明日も、ここで会える？/);

      // 同帧 Dock 解析球：词库 + 屏蔽状态与结果一致 → 命中缓存
      await page.setViewportSize({ width: 820, height: 1180 });
      await page.waitForTimeout(400);
      assert.equal(await page.evaluate(() => document.querySelector('#dock').contains(document.querySelector('#btn-analyze'))), true);
      await clearToasts();
      await page.click('#btn-analyze');
      await page.waitForTimeout(450);
      assert.equal(analyzeReqs().length, n6 + 1, '同词库 / 同屏蔽状态下命中缓存');
      assert.match(await toastText(), /这一帧已经解析好了/);

      // 重新启用内置词表：词库签名变化 → 同帧 Dock 解析球不再命中缓存，用带内置词表块的提示词重新解析
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.waitForTimeout(350);
      await openSettings();
      await openLexicon();
      await clearToasts();
      await page.click('#builtin-lexicon-toggle');
      await waitToast(/已重新启用内置词表/);
      await page.keyboard.press('Escape');
      await hidden('#modal-lexicon');
      await page.keyboard.press('Escape');
      await hidden('#modal-settings');
      await page.setViewportSize({ width: 820, height: 1180 });
      await page.waitForTimeout(400);
      const n7 = analyzeReqs().length;
      await page.click('#btn-analyze');
      await waitState(() => { const fl = window.__frameLingo; return fl.state.ai.status === 'done' && fl.state.ai.time > 6 && fl.state.ai.time < 9.5 && fl.state.ai.builtinEnabled === true; }, 12000, 'builtin-on re-analysis done');
      assert.equal(analyzeReqs().length, n7 + 1, '重新启用内置词表后缓存失效');
      const r8 = analyzeReqs().at(-1);
      assert.equal(r8.promptMode, 'n2');
      assert.ok(r8.userText.includes(builtinMark), '重新启用后恢复内置词表块');
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.waitForTimeout(350);
    });

    // ============================================================
    await step('L6 手机竖屏（390×844）：词库弹窗不溢出，内置词表与自定义词库卡片完整可读', async () => {
      const mp = await context.newPage();
      mp.setDefaultTimeout(10000);
      const mErrors = [];
      mp.on('pageerror', (e) => mErrors.push(String(e)));
      await mp.setViewportSize({ width: 390, height: 844 });
      await mp.goto(app.baseURL + '/', { waitUntil: 'domcontentloaded' });
      await mp.waitForFunction(() => window.__frameLingo?.state?.view === 'landing', null, { timeout: 15000 });
      await mp.click('#btn-settings-top');
      await mp.locator('#modal-settings:not(.hidden)').waitFor({ state: 'visible' });
      assert.match(await mp.locator('#settings-lexicon-meta').innerText(), /3 个自定义词库/);
      await mp.click('#btn-open-lexicon');
      await mp.locator('#modal-lexicon:not(.hidden)').waitFor({ state: 'visible' });
      await mp.waitForTimeout(450);
      const m = await mp.evaluate(() => {
        const sheet = document.querySelector('#modal-lexicon .sheet');
        const r = sheet.getBoundingClientRect();
        const importRow = document.querySelector('.lexicon-import-row');
        return {
          docOverflow: document.documentElement.scrollWidth - window.innerWidth,
          sheetLeft: r.left, sheetRight: r.right, sheetHeight: r.height,
          viewportH: window.innerHeight,
          importOverflow: importRow.scrollWidth - importRow.clientWidth,
          cardCount: document.querySelectorAll('#lexicon-list .lexicon-card').length,
          builtinBadges: document.querySelectorAll('#lexicon-builtin .lexicon-badge.is-builtin').length,
        };
      });
      assert.ok(m.docOverflow <= 1, `词库弹窗不应出现横向滚动（溢出 ${m.docOverflow}px）`);
      assert.ok(m.sheetLeft >= -1 && m.sheetRight <= 391, '词库弹层在屏内');
      assert.ok(m.sheetHeight <= m.viewportH, '弹层不超过视口高度');
      assert.ok(m.importOverflow <= 1, '导入行不溢出');
      assert.equal(m.cardCount, 3);
      assert.equal(m.builtinBadges, 2);
      await mp.screenshot({ path: path.join(SHOT_DIR, 'v12-lexicons-09-mobile.png') });
      assert.deepEqual(mErrors, []);
      await mp.close();
    });

    // ============================================================
    await step('L7 运行期无脚本错误', async () => {
      assert.deepEqual(pageErrors.map((e) => String(e?.stack || e)), [], '页面不应出现未捕获的脚本错误');
      assert.deepEqual(consoleErrors, [], '控制台不应有意外错误');
    });
  } finally {
    if (failedCount() > 0) {
      console.log('\n--- 本机服务输出（最后 2000 字）---');
      console.log(app.getOutput().slice(-2000));
    }
    await browser.close().catch(() => {});
    await app.stop();
    await mock.close();
  }

  const passed = results.filter((r) => r.ok).length;
  const failed = failedCount();
  console.log(`\n  自定义词库测试完成：${passed} 通过，${failed} 失败，总耗时 ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
  console.log('  截图目录：' + SHOT_DIR);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('\n自定义词库测试失败：', err);
  process.exit(1);
});
