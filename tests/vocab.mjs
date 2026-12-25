// 词表模式（知识库命中 + 跳转）测试（v1.3）：
// 底部任务栏（视频 / 词表，纯图标）→ 黑纸白字的长单词清单（虚拟滚动，内置 + 自定义词库）→ 右上角搜索定位 / 不存在报错 →
// AI 笔记记录过的词汇橙色命中 → 点词汇进入相关笔记列表 → 打开任意笔记浏览；含屏蔽内置词表后的词表、返回键链路、
// 笔记删除后的实时同步、桌面 / 平板 / 手机三档行密度适配。
// 运行：npm run test:vocab（也包含在 npm test 里）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { importPlaywright, findChromium } from '../scripts/browser-env.mjs';
import { startMockAI } from './mock-ai.mjs';
import {
  buildVocabEntries, findVocabIndex, buildNoteHitIndex, collectNoteVocabKeys, noteHitCount,
  lexiconSignature, builtinHasWord, normVocabKey, normReadingKey,
} from '../public/js/vocab-list.js';
import * as wm from '../public/js/word-match.js';
import { N2_WORDS, CET4_WORDS, CET6_WORDS } from '../public/js/exam-wordlists.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SHOT_DIR = path.join(ROOT, 'tests', 'screenshots');
const DEMO_VIDEO = path.join(ROOT, 'public', 'demo', 'demo.webm');
const DEMO_SRT = path.join(ROOT, 'public', 'demo', 'demo.srt');
const TMP_DIR = path.join(os.tmpdir(), 'framelingo-vocab');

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
const ORANGE = 'rgb(245, 169, 95)';
const WHITE = 'rgb(244, 242, 236)';
const BLACK = 'rgb(5, 5, 6)';

async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  fs.mkdirSync(TMP_DIR, { recursive: true });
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
  // V1：纯数据模块（Node，不启动浏览器）
  // ============================================================
  await record('V1 模块：词表合并（内置 + 自定义，自定义优先）、搜索定位、知识库橙色命中索引、词库签名', async () => {
    assert.equal(normVocabKey('  Cherish '), 'cherish');
    assert.equal(normVocabKey('ＣＨＥＲＩＳＨ'), 'cherish', 'NFKC 统一全角');
    assert.equal(normReadingKey('ユウヒ'), 'ゆうひ', '片假名转平假名');
    assert.equal(normReadingKey(' ゆ う ひ '), 'ゆうひ');
    assert.equal(N2_WORDS.length, 1565);
    assert.equal(CET4_WORDS.length, 1200);
    assert.equal(CET6_WORDS.length, 800);

    // 纯内置：3565 条，三段
    const base = buildVocabEntries({ builtinEnabled: true, lexicons: [] });
    assert.equal(base.total, 3565);
    assert.equal(base.entries.length, 3565);
    assert.deepEqual(base.sections.map((s) => [s.id, s.kind, s.title, s.count]), [
      ['n2', 'builtin', '日语 N2', 1565], ['cet4', 'builtin', '英语四级', 1200], ['cet6', 'builtin', '英语六级', 800],
    ]);
    assert.equal(base.entries[0].word, '就任');
    assert.equal(base.entries[0].reading, 'しゅうにん');
    assert.equal(base.entries[0].source, 'builtin');
    assert.equal(base.entries[0].sectionId, 'n2');
    assert.equal(base.entries[0].idx, 0);
    assert.equal(base.entries[0].readingKey, 'しゅうにん');
    assert.equal(base.entries[1565].word, 'accord', 'CET4 段落从第 1565 条开始');
    assert.equal(base.entries[1565].reading, '');
    assert.equal(base.entries[1565].sectionId, 'cet4');
    assert.equal(base.entries.at(-1).word, 'prerequisite');
    assert.equal(base.entries.at(-1).sectionId, 'cet6');
    assert.ok(base.entries.every((e, i) => e.idx === i && e.key === normVocabKey(e.word)));
    assert.equal(base.builtinEnabled, true);

    // 自定义词库：同名内置词被自定义覆盖（保留内置分组位置），其余按词库顺序排在后面
    const A = wm.createLexiconRecord({ name: '词库A', language: 'ja', modes: ['general', 'n2'], entries: [
      { w: '夕日', r: 'ゆうひ', m: '夕阳（词库A）', pos: '名词', level: 'N2 核心' },
      { w: '放課後', r: 'ほうかご', m: '放学后（词库A）', pos: '名词', level: 'N2 常见' },
      { w: '文化祭', r: 'ぶんかさい', m: '校园文化节', pos: '名词', level: 'N2 词汇' },
      { w: 'cherish', r: '/ˈtʃerɪʃ/', m: '珍惜（词库A）', pos: 'v.', level: '六级核心' },
      { w: 'テレビ', r: 'てれび', m: '电视', pos: '名词', level: 'N2 常见' },
    ] });
    const B = wm.createLexiconRecord({ name: '词库B', language: 'ja', modes: ['cet'], entries: [
      { w: '夕日', r: 'ゆうひ', m: '重复（词库B）', pos: '', level: '' },
      { w: '文化祭', r: 'ぶんかさい', m: '重复（词库B）', pos: '', level: '' },
      { w: 'アルバイト', r: 'あるばいと', m: '打工', pos: '名词', level: 'N2 词汇' },
      { w: 'Cherish', r: '/ˈtʃerɪʃ/', m: '重复（词库B）', pos: '', level: '' },
    ] });
    const withLex = buildVocabEntries({ builtinEnabled: true, lexicons: [A, B] });
    assert.equal(withLex.total, 3565 + 4, '新增 放課後 / 文化祭 / テレビ / アルバイト 4 条；重复的不再追加');
    assert.deepEqual(withLex.sections.map((s) => [s.title, s.kind, s.count]), [
      ['日语 N2', 'builtin', 1565], ['英语四级', 'builtin', 1200], ['英语六级', 'builtin', 800], ['词库A', 'custom', 3], ['词库B', 'custom', 1],
    ]);
    const sun = withLex.entries.filter((e) => e.key === '夕日');
    assert.equal(sun.length, 1, '同一个词只出现一次');
    assert.equal(sun[0].word, '夕日');
    assert.equal(sun[0].meaning, '夕阳（词库A）', '自定义词库优先（词库 A 先于词库 B）');
    assert.equal(sun[0].level, 'N2 核心');
    assert.equal(sun[0].source, 'custom');
    assert.equal(sun[0].sectionId, 'n2', '覆盖内置词条时保留在「日语 N2」分组的位置');
    assert.equal(sun[0].lexiconName, '词库A');
    assert.ok(sun[0].idx < 1565);
    const cherish = withLex.entries.filter((e) => e.key === 'cherish');
    assert.equal(cherish.length, 1);
    assert.equal(cherish[0].meaning, '珍惜（词库A）');
    assert.equal(cherish[0].source, 'custom');
    assert.equal(cherish[0].sectionId, 'cet4', 'cherish 是 CET4 内置词：覆盖后仍在英语四级分组');
    assert.ok(cherish[0].idx >= 1565 && cherish[0].idx < 2765);
    const after = withLex.entries.slice(3565);
    assert.deepEqual(after.map((e) => [e.word, e.sectionId, e.source]), [
      ['放課後', `lex:${A.id}`, 'custom'], ['文化祭', `lex:${A.id}`, 'custom'], ['テレビ', `lex:${A.id}`, 'custom'],
      ['アルバイト', `lex:${B.id}`, 'custom'],
    ]);
    assert.equal(after[1].meaning, '校园文化节', '词库 B 的重复 文化祭 不覆盖词库 A');

    // 屏蔽内置词表：只剩自定义词库，不再有内置分组
    const off = buildVocabEntries({ builtinEnabled: false, lexicons: [A, B] });
    assert.equal(off.total, 6, '放課後 / 夕日 / 文化祭 / cherish / テレビ / アルバイト');
    assert.ok(off.entries.every((e) => e.source === 'custom'));
    assert.deepEqual(off.sections.map((s) => [s.title, s.kind, s.count]), [['词库A', 'custom', 5], ['词库B', 'custom', 1]]);
    assert.equal(off.entries[0].word, '夕日', '屏蔽内置后 夕日 回到自定义分组，词库顺序优先');
    assert.equal(off.entries[0].sectionId, `lex:${A.id}`);
    assert.equal(off.entries[0].meaning, '夕阳（词库A）');
    assert.equal(buildVocabEntries({ builtinEnabled: false, lexicons: [] }).total, 0, '屏蔽内置且没有自定义词库时词表为空');
    assert.equal(buildVocabEntries({ builtinEnabled: true, lexicons: [null, {}, { entries: null }] }).total, 3565, '损坏 / 空词库被忽略');
    // 同名词只保留先出现的词库；空词形的词条跳过
    const dupLex = [{ id: 'x', name: 'X', entries: [{ w: '  ', m: 'x' }, { w: 'A', m: '1' }, { w: 'a', m: '2' }, { w: 'B', m: '3' }] }, { id: 'y', name: 'Y', entries: [{ w: 'B', m: '4' }, { w: 'C', m: '5' }] }];
    const dup = buildVocabEntries({ builtinEnabled: false, lexicons: dupLex });
    assert.deepEqual(dup.entries.map((e) => [e.word, e.meaning]), [['A', '1'], ['B', '3'], ['C', '5']]);

    // 选择栏 / 单词表过滤：lists 含全部 + 各内置词表 + 各自定义词库（带条数）；切换后只输出该词表的词汇
    assert.deepEqual(withLex.lists.map((l) => [l.id, l.kind, l.label, l.count]), [
      ['all', 'all', '全部', 3569],
      ['builtin:n2', 'builtin', '日语 N2', 1565],
      ['builtin:cet4', 'builtin', '英语四级', 1200],
      ['builtin:cet6', 'builtin', '英语六级', 800],
      [`lex:${A.id}`, 'custom', '词库A', 5],
      [`lex:${B.id}`, 'custom', '词库B', 4],
    ]);
    assert.equal(withLex.activeList, 'all');
    assert.deepEqual(base.lists.map((l) => [l.id, l.count]), [['all', 3565], ['builtin:n2', 1565], ['builtin:cet4', 1200], ['builtin:cet6', 800]]);
    const onlyCet6 = buildVocabEntries({ builtinEnabled: true, lexicons: [A, B], listFilter: 'builtin:cet6' });
    assert.equal(onlyCet6.activeList, 'builtin:cet6');
    assert.equal(onlyCet6.total, 800);
    assert.deepEqual(onlyCet6.sections.map((s) => [s.id, s.title, s.count]), [['cet6', '英语六级', 800]]);
    assert.ok(onlyCet6.entries.every((e) => e.sectionId === 'cet6' && e.source === 'builtin'));
    assert.equal(onlyCet6.entries[0].word, 'cognitive');
    assert.equal(onlyCet6.entries.at(-1).word, 'prerequisite');
    const onlyN2 = buildVocabEntries({ builtinEnabled: true, lexicons: [A, B], listFilter: 'builtin:n2' });
    assert.equal(onlyN2.activeList, 'builtin:n2');
    assert.equal(onlyN2.total, 1565);
    assert.equal(onlyN2.entries[0].word, '就任');
    assert.equal(onlyN2.entries.at(-1).word, '電柱');
    const n2Sun = onlyN2.entries.find((e) => e.key === '夕日');
    assert.equal(n2Sun.meaning, '夕阳（词库A）', '只看内置 N2 时同名词仍用自定义释义覆盖');
    assert.equal(n2Sun.source, 'custom');
    const onlyCet4 = buildVocabEntries({ builtinEnabled: true, lexicons: [A, B], listFilter: 'builtin:cet4' });
    assert.equal(onlyCet4.total, 1200);
    assert.equal(onlyCet4.entries[0].word, 'accord');
    assert.equal(onlyCet4.entries.at(-1).word, 'naked');
    assert.equal(onlyCet4.entries.find((e) => e.key === 'cherish').meaning, '珍惜（词库A）');
    const onlyA = buildVocabEntries({ builtinEnabled: true, lexicons: [A, B], listFilter: `lex:${A.id}` });
    assert.equal(onlyA.activeList, `lex:${A.id}`);
    assert.deepEqual(onlyA.entries.map((e) => [e.word, e.meaning]), [
      ['夕日', '夕阳（词库A）'], ['放課後', '放学后（词库A）'], ['文化祭', '校园文化节'], ['cherish', '珍惜（词库A）'], ['テレビ', '电视'],
    ], '只看自定义词库：显示该词库全部词条（与内置同名的词也回到这份列表）');
    assert.deepEqual(onlyA.sections.map((s) => [s.id, s.title, s.sub, s.count]), [[`lex:${A.id}`, '词库A', '自定义词库 · 日语', 5]]);
    assert.ok(onlyA.entries.every((e) => e.source === 'custom' && e.sectionId === `lex:${A.id}`));
    const onlyB = buildVocabEntries({ builtinEnabled: true, lexicons: [A, B], listFilter: `lex:${B.id}` });
    assert.deepEqual(onlyB.entries.map((e) => e.word), ['夕日', '文化祭', 'アルバイト', 'Cherish']);
    assert.equal(onlyB.entries[0].meaning, '重复（词库B）', '单独看词库 B 时用它自己的释义');
    const fallback = buildVocabEntries({ builtinEnabled: false, lexicons: [A, B], listFilter: 'builtin:n2' });
    assert.equal(fallback.activeList, 'all', '屏蔽内置后选择内置词表回退到全部');
    assert.equal(fallback.total, 6);
    assert.deepEqual(fallback.lists.map((l) => [l.id, l.label, l.count]), [['all', '全部', 6], [`lex:${A.id}`, '词库A', 5], [`lex:${B.id}`, '词库B', 4]]);
    assert.equal(buildVocabEntries({ builtinEnabled: true, lexicons: [A], listFilter: 'missing' }).activeList, 'all');
    assert.equal(buildVocabEntries({ builtinEnabled: true, lexicons: [A, { id: 'empty', name: '空词库', entries: [{ w: ' ' }] }] }).lists.some((l) => l.label === '空词库'), false, '空词库不占选择栏选项');

    // 搜索定位：精确 → 前缀 → 子串 → 读音（精确 / 前缀 / 子串）
    const searchLex = [{ id: 's', name: '搜索词库', language: 'ja', entries: [
      { w: 'cherish', r: '/ˈtʃerɪʃ/', m: '珍惜' }, { w: 'テレビ', r: 'てれび', m: '电视' },
      { w: '夕日', r: 'ゆうひ', m: '夕阳' }, { w: '放課後', r: 'ほうかご', m: '放学后' },
      { w: 'plan', r: '', m: '计划' }, { w: 'planet', r: '', m: '行星' }, { w: 'pl', r: '', m: '前缀测试' },
    ] }];
    const list = buildVocabEntries({ builtinEnabled: false, lexicons: searchLex }).entries;
    const idxOf = (w) => list.findIndex((e) => e.word === w);
    assert.deepEqual(findVocabIndex(list, 'Cherish'), { index: idxOf('cherish'), type: 'exact' });
    assert.deepEqual(findVocabIndex(list, '  ＣＨＥＲＩＳＨ '), { index: idxOf('cherish'), type: 'exact' }, '大小写与全角不敏感');
    assert.deepEqual(findVocabIndex(list, 'cher'), { index: idxOf('cherish'), type: 'prefix' });
    assert.deepEqual(findVocabIndex(list, 'rish'), { index: idxOf('cherish'), type: 'substring' });
    assert.deepEqual(findVocabIndex(list, 'plan'), { index: idxOf('plan'), type: 'exact' });
    assert.deepEqual(findVocabIndex(list, 'plane'), { index: idxOf('planet'), type: 'prefix' });
    assert.deepEqual(findVocabIndex(list, 'lanet'), { index: idxOf('planet'), type: 'substring' });
    assert.deepEqual(findVocabIndex(list, 'ユウヒ'), { index: idxOf('夕日'), type: 'reading' }, '片假名读音也能找到平假名读音的词');
    assert.deepEqual(findVocabIndex(list, 'ゆう'), { index: idxOf('夕日'), type: 'reading' });
    assert.deepEqual(findVocabIndex(list, 'うひ'), { index: idxOf('夕日'), type: 'reading' });
    assert.deepEqual(findVocabIndex(list, 'てれび'), { index: idxOf('テレビ'), type: 'reading' });
    assert.deepEqual(findVocabIndex(list, 'zzzz-not-found'), { index: -1, type: '' });
    assert.deepEqual(findVocabIndex(list, ''), { index: -1, type: '' });
    assert.deepEqual(findVocabIndex(list, '   '), { index: -1, type: '' });
    assert.deepEqual(findVocabIndex([], '夕日'), { index: -1, type: '' });

    // 知识库命中：AI 笔记 analysis.vocabulary 里记录过的词（归一化、去重、按更新时间倒序）
    const now = Date.now();
    const notes = [
      { id: 'n1', title: '第一篇', updatedAt: now - 300, analysis: { vocabulary: [{ word: '夕日' }, { word: '放課後' }, { word: '夕日' }, { word: '   ' }, null] } },
      { id: 'n2', title: '第二篇', updatedAt: now - 100, analysis: { vocabulary: [{ word: '夕日' }, { word: '帰りたくない' }] } },
      { id: 'n3', title: '无解析', updatedAt: now - 200, analysis: null },
      { id: 'n4', title: '大小写', updatedAt: now - 400, analysis: { vocabulary: ['Celá', { word: 'ＣＨＥＲＩＳＨ' }] } },
    ];
    assert.deepEqual(collectNoteVocabKeys(notes[0]), ['夕日', '放課後']);
    assert.deepEqual(collectNoteVocabKeys(notes[2]), []);
    assert.deepEqual(collectNoteVocabKeys(null), []);
    const hit = buildNoteHitIndex(notes);
    assert.equal(hit.size, 5, '夕日 / 放課後 / 帰りたくない / celá / cherish');
    assert.deepEqual(hit.get('夕日').map((n) => n.id), ['n2', 'n1'], '同一词汇的笔记按更新时间倒序');
    assert.deepEqual(hit.get('放課後').map((n) => n.id), ['n1']);
    assert.deepEqual(hit.get('帰りたくない').map((n) => n.id), ['n2']);
    assert.deepEqual(hit.get('celá').map((n) => n.id), ['n4'], '重音字母保留，只做大小写 / NFKC 归一');
    assert.deepEqual(hit.get('cherish').map((n) => n.id), ['n4']);
    assert.equal(hit.has('无解析'), false);
    assert.equal(buildNoteHitIndex([]).size, 0);
    assert.equal(buildNoteHitIndex(null).size, 0);
    assert.equal(noteHitCount(hit, { key: '夕日' }), 2);
    assert.equal(noteHitCount(hit, { key: '放課後' }), 1);
    assert.equal(noteHitCount(hit, { key: '不明' }), 0);
    assert.equal(noteHitCount(null, { key: '夕日' }), 0);
    assert.equal(noteHitCount(hit, null), 0);

    // 词库 / 内置开关签名（同帧缓存失效判定）
    const sigOf = (lexicons, on) => lexiconSignature(lexicons, on);
    const l1 = { id: 'a', updatedAt: 10, modes: ['n2'], count: 3 };
    const l2 = { id: 'b', updatedAt: 20, modes: ['cet'], count: 2 };
    assert.equal(sigOf([l1, l2], true), sigOf([l2, l1], true), '与词库顺序无关');
    assert.match(sigOf([], true), /^b1$/);
    assert.match(sigOf([], false), /^b0$/);
    assert.notEqual(sigOf([l1, l2], true), sigOf([l1, l2], false), '屏蔽内置词表开关变化');
    assert.notEqual(sigOf([l1, l2], true), sigOf([{ ...l1, modes: ['n2', 'cet'] }, l2], true), '绑定模式变化');
    assert.notEqual(sigOf([l1, l2], true), sigOf([{ ...l1, updatedAt: 11 }, l2], true), '词库内容更新');
    assert.notEqual(sigOf([l1, l2], true), sigOf([{ ...l1, count: 4 }, l2], true), '词条数量变化');
    assert.notEqual(sigOf([l1, l2], true), sigOf([l1, l2, { id: 'c', updatedAt: 1, modes: [], count: 1 }], true), '新增 / 删除词库');

    // 内置词表成员判断（用于「内置词表已屏蔽」的搜索提示）
    assert.equal(builtinHasWord('夕日'), true);
    assert.equal(builtinHasWord('Cherish'), true);
    assert.equal(builtinHasWord('就任'), true);
    assert.equal(builtinHasWord('文化祭'), false);
    assert.equal(builtinHasWord('zzzz'), false);
    assert.equal(builtinHasWord(''), false);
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
  page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });

  const step = async (name, fn) => {
    const t0 = Date.now();
    try {
      await fn();
      results.push({ name, ok: true, ms: Date.now() - t0 });
      console.log(`  \x1b[32m✓\x1b[0m ${name} \x1b[90m(${Date.now() - t0}ms)\x1b[0m`);
    } catch (err) {
      results.push({ name, ok: false, ms: Date.now() - t0, err });
      console.log(`  \x1b[31m✗\x1b[0m ${name}`);
      try { await page.screenshot({ path: path.join(SHOT_DIR, '_vocab_failure.png') }); } catch { /* noop */ }
      throw err;
    }
  };
  const shot = (name, target = page) => target.screenshot({ path: path.join(SHOT_DIR, name) });
  const visible = (sel) => page.locator(sel).first().waitFor({ state: 'visible' });
  const hidden = (sel) => page.locator(sel).first().waitFor({ state: 'hidden' });
  const waitState = (fn, timeout = 10000, label = 'state', arg = null) => page.waitForFunction(fn, arg, { timeout }).catch((err) => {
    throw new Error(`等待条件超时（${label}）：${err.message.split('\n')[0]}`);
  });
  const clearToasts = () => page.evaluate(() => { document.querySelector('#toasts')?.replaceChildren(); });
  const toastText = () => page.locator('#toasts').innerText();
  const openSettings = async () => {
    await page.click('#btn-settings-top');
    await page.locator('#modal-settings:not(.hidden)').waitFor({ state: 'visible' });
  };
  const saveSettings = async () => {
    await page.click('#btn-save-settings');
    await hidden('#modal-settings');
  };
  const enterLexicon = async () => {
    await page.click('#task-bar .task-btn[data-app-mode="lexicon"]');
    await page.locator('#lexicon-screen:not([hidden])').waitFor({ state: 'visible' });
    await waitState(() => window.__frameLingo.state.appMode === 'lexicon', 5000, 'appMode lexicon');
  };
  const backToVideo = async () => {
    await page.click('#task-bar .task-btn[data-app-mode="video"]');
    await page.locator('#lexicon-screen').waitFor({ state: 'hidden' });
    await waitState(() => window.__frameLingo.state.appMode === 'video', 5000, 'appMode video');
  };
  const openSearch = async () => {
    await page.click('#lx-search-btn');
    await page.locator('#lx-search-bar:not(.hidden)').waitFor({ state: 'visible' });
    await page.waitForTimeout(60);
  };
  const searchFor = async (q) => {
    await page.fill('#lx-search-input', q);
    await page.keyboard.press('Enter');
  };
  const closeSearchEsc = async () => {
    await page.keyboard.press('Escape');
    await page.locator('#lx-search-bar').waitFor({ state: 'hidden' });
  };
  const foundRow = () => page.locator('#lx-spacer .lx-row.is-found');
  const rowOf = (word) => page.locator('#lx-spacer .lx-row', { hasText: word }).first();
  const msgText = () => page.locator('#lx-search-msg').innerText();
  const msgClass = () => page.locator('#lx-search-msg').getAttribute('class');
  const noteMeta = () => page.evaluate(() => window.__frameLingo.notes.notes.map((n) => ({
    id: n.id, title: n.title, updatedAt: n.updatedAt, vocab: (n.analysis?.vocabulary || []).map((v) => (typeof v === 'string' ? v : v?.word)).filter(Boolean),
  })));

  try {
    // ============================================================
    await step('V2 底部任务栏（纯图标）与词表模式：整屏黑纸白字，桌面一行 5 个词、虚拟列表只渲染可视窗口', async () => {
      await page.goto(app.baseURL + '/', { waitUntil: 'domcontentloaded' });
      await waitState(() => Boolean(window.__frameLingo), 15000, 'app init');
      await waitState(() => window.__frameLingo.state.view === 'landing', 12000, 'landing');

      // 底部任务栏：三个纯图标选项（视频 / 词表 / 笔记），没有任何可见文字
      assert.equal(await page.locator('#task-bar').isVisible(), true);
      assert.equal(await page.locator('#task-bar .task-btn').count(), 3);
      assert.equal((await page.locator('#task-bar').innerText()).trim(), '', '任务栏不显示任何文字');
      assert.deepEqual(await page.locator('#task-bar .task-btn').evaluateAll((els) => els.map((e) => [e.dataset.appMode, e.getAttribute('aria-label'), e.getAttribute('aria-selected'), e.querySelectorAll('svg').length, (e.textContent || '').trim()])), [
        ['video', '视频模式', 'true', 1, ''], ['lexicon', '词表模式', 'false', 1, ''], ['notes', '笔记模式', 'false', 1, ''],
      ]);
      const bar = await page.locator('#task-bar').boundingBox();
      assert.ok(bar && Math.abs(bar.y + bar.height - 900) <= 1, '任务栏贴在视口底部');
      assert.ok(bar.x <= 1 && bar.width >= 1438, '任务栏横贯底部');
      const activeStyle = await page.locator('#task-bar .task-btn.is-active').evaluate((el) => ({ bg: getComputedStyle(el).backgroundColor, color: getComputedStyle(el).color }));
      assert.equal(activeStyle.bg, 'rgb(243, 240, 233)', '激活项为浅色胶囊');
      assert.equal(await page.evaluate(() => window.__frameLingo.state.appMode), 'video');
      await page.waitForTimeout(350);
      await shot('v13-vocab-01-landing-taskbar.png');

      // 点词表图标 → 整个屏幕只剩黑纸白字的长单词清单（顶栏 / 首页隐藏）
      await enterLexicon();
      await waitState(() => window.__frameLingo.vocab && window.__frameLingo.vocab.entries.length === 3565, 8000, 'builtin vocab 3565');
      assert.equal(await page.evaluate(() => document.body.classList.contains('in-lexicon')), true);
      assert.equal(await page.locator('#topbar').isVisible(), false, '词表模式隐藏顶栏');
      assert.equal(await page.locator('#landing').isVisible(), false);
      assert.equal(await page.locator('#lexicon-screen').isVisible(), true);
      assert.equal(await page.locator('#task-bar .task-btn.is-active').getAttribute('data-app-mode'), 'lexicon');
      assert.equal(await page.locator('#lexicon-screen').evaluate((el) => getComputedStyle(el).backgroundColor), BLACK, '整屏是黑纸');
      await page.waitForSelector('#lx-spacer .lx-row', { timeout: 6000 });
      await page.waitForTimeout(450);
      const info = await page.evaluate(() => {
        const v = window.__frameLingo.vocab;
        const first = document.querySelector('#lx-spacer .lx-row');
        const firstLine = document.querySelector('#lx-spacer .lx-line');
        const sec = document.querySelector('#lx-spacer .lx-sec');
        const lines = Array.from(document.querySelectorAll('#lx-spacer .lx-line'));
        const cs = getComputedStyle(document.querySelector('#lexicon-screen'));
        return {
          total: v.entries.length,
          sections: v.sections.map((s) => [s.id, s.title, s.sub, s.count]),
          cols: cs.getPropertyValue('--lx-cols').trim(),
          renderedLines: lines.length,
          renderedRows: document.querySelectorAll('#lx-spacer .lx-row').length,
          maxCellsPerLine: Math.max(...lines.map((l) => l.querySelectorAll('.lx-row').length)),
          firstLineWordCount: firstLine ? firstLine.querySelectorAll('.lx-row').length : 0,
          firstLineWords: firstLine ? Array.from(firstLine.querySelectorAll('.lx-row .lx-word-t')).map((w) => w.textContent) : [],
          renderedSecs: document.querySelectorAll('#lx-spacer .lx-sec').length,
          firstRow: first?.innerText.replace(/\n+/g, ' | ') || '',
          firstWordColor: first ? getComputedStyle(first.querySelector('.lx-word')).color : '',
          secText: sec?.innerText.replace(/\n+/g, ' | ') || '',
          meaningDisplay: first ? getComputedStyle(first.querySelector('.lx-meaning')).display : '',
          metaDisplay: first ? getComputedStyle(first.querySelector('.lx-meta')).display : '',
          scrollHeight: document.querySelector('#lx-scroll').scrollHeight,
          rowH: cs.getPropertyValue('--lx-row-h').trim(),
        };
      });
      assert.equal(info.total, 3565);
      assert.deepEqual(info.sections, [['n2', '日语 N2', '内置词表', 1565], ['cet4', '英语四级', '内置词表', 1200], ['cet6', '英语六级', '内置词表', 800]]);
      assert.equal(info.cols, '5', '桌面一行横向排 5 个词');
      assert.equal(info.rowH, '76px');
      assert.equal(info.firstLineWordCount, 5, '第一行 5 个词格');
      assert.deepEqual(info.firstLineWords, ['就任', '周辺', '重役', '終了', '重量'], '第一行从左到右依次是前 5 个词');
      assert.equal(info.maxCellsPerLine, 5, '每行最多 5 个词格');
      assert.ok(info.renderedLines >= 6 && info.renderedLines <= 30, `只渲染可视窗口（实际 ${info.renderedLines} 条网格行）`);
      assert.ok(info.renderedRows >= 25 && info.renderedRows <= 130, `只渲染可视窗口（实际 ${info.renderedRows} 个词格）`);
      assert.ok(info.renderedSecs >= 1 && info.renderedSecs <= 3);
      assert.match(info.firstRow, /就任/);
      assert.match(info.firstRow, /しゅうにん/);
      assert.equal(info.firstWordColor, WHITE, '普通词为白字');
      assert.match(info.secText, /日语 N2/);
      assert.match(info.secText, /内置词表 · 1565/);
      assert.notEqual(info.meaningDisplay, 'none', '桌面 / 平板词格展示释义');
      assert.notEqual(info.metaDisplay, 'none', '桌面 / 平板词格展示级别 / 笔记数');
      assert.ok(info.scrollHeight > 40000 && info.scrollHeight < 80000, `5 列网格后长清单高度大幅缩短（${info.scrollHeight}px）`);
      assert.ok(await page.locator('#lx-search-btn').isVisible(), '右上角有搜索按钮');
      const searchBtn = await page.locator('#lx-search-btn').boundingBox();
      const barBox = await page.locator('#task-bar').boundingBox();
      assert.ok(searchBtn.x > 1440 - 90 && searchBtn.y < 40, '搜索按钮在右上角');
      // 词表上方选择栏：全部 / 三个内置词表（此时还没有自定义词库），默认选中「全部」
      const filterInfo = await page.evaluate(() => {
        const bar = document.querySelector('#lx-filter');
        const b = bar.getBoundingClientRect();
        const row = document.querySelector('#lx-spacer .lx-row').getBoundingClientRect();
        const top = document.querySelector('#lx-top').getBoundingClientRect();
        return {
          visible: !bar.classList.contains('hidden') && b.width > 0 && b.height > 0,
          items: Array.from(bar.querySelectorAll('.lx-filter-btn')).map((x) => ({
            id: x.dataset.lxList, label: x.querySelector('.lx-filter-label')?.textContent || '', count: x.querySelector('.lx-filter-count')?.textContent || '',
            selected: x.getAttribute('aria-selected'), active: x.classList.contains('is-active'),
          })),
          bar: { top: b.top, bottom: b.bottom, left: b.left, right: b.right },
          searchLeft: top.left, rowTop: row.top,
        };
      });
      assert.equal(filterInfo.visible, true, '词表上方有单词表选择栏');
      assert.deepEqual(filterInfo.items.map((i) => [i.id, i.label, i.count]), [
        ['all', '全部', '3565'], ['builtin:n2', '日语 N2', '1565'], ['builtin:cet4', '英语四级', '1200'], ['builtin:cet6', '英语六级', '800'],
      ]);
      assert.equal(filterInfo.items.filter((i) => i.selected === 'true').length, 1);
      assert.equal(filterInfo.items.find((i) => i.active).id, 'all', '默认选中「全部」');
      assert.ok(filterInfo.bar.bottom <= filterInfo.rowTop + 1, '选择栏位于单词列表上方，不遮挡第一行');
      assert.ok(filterInfo.bar.right <= filterInfo.searchLeft + 1, '选择栏不与右上角搜索按钮重叠');
      assert.ok(filterInfo.bar.left >= 0 && filterInfo.bar.right <= 1440, '选择栏在屏内');
      await shot('v13-vocab-18-filter-bar.png');
      assert.ok(barBox.y >= 840, '底部任务栏仍在');
      await shot('v13-vocab-02-desktop-list.png');

      // 跳到「英语六级」分段标题处：长清单里分组标题随窗口出现（内置词表 · 800）
      await page.evaluate(() => {
        const v = window.__frameLingo.vocab; const sc = document.querySelector('#lx-scroll');
        const item = v.items.find((it) => it.type === 'section' && it.title === '英语六级');
        sc.scrollTop = v.padTop() + item.top - 16;
      });
      await waitState(() => {
        const secs = Array.from(document.querySelectorAll('#lx-spacer .lx-sec'));
        const rows = Array.from(document.querySelectorAll('#lx-spacer .lx-row'));
        return secs.some((s) => s.innerText.includes('英语六级') && s.innerText.includes('内置词表 · 800')) && rows.some((r) => r.innerText.includes('cognitive'));
      }, 5000, 'CET6 section rendered');
      // 滚到底：最后一条词条 prerequisite 可读，仍然只渲染少量行
      await page.evaluate(() => { const el = document.querySelector('#lx-scroll'); el.scrollTop = el.scrollHeight; });
      await waitState(() => Array.from(document.querySelectorAll('#lx-spacer .lx-row')).some((r) => r.innerText.includes('prerequisite')), 5000, 'bottom rendered');
      const bottom = await page.evaluate(() => ({
        rows: document.querySelectorAll('#lx-spacer .lx-row').length,
        lastRow: Array.from(document.querySelectorAll('#lx-spacer .lx-row')).at(-1)?.innerText.replace(/\n+/g, ' | ') || '',
      }));
      assert.ok(bottom.rows <= 130, '滚到底仍只渲染窗口内的词格');
      assert.match(bottom.lastRow, /prerequisite/, '最后一个词格是词表最后一条（CET6 800 条刚好排满 5 列的整行）');
      await page.evaluate(() => { document.querySelector('#lx-scroll').scrollTop = 0; });
      await page.waitForTimeout(200);
    });

    // ============================================================
    await step('V3 搜索：展开 / 空输入提醒 / 找不到时报错（弹窗内 + toast）/ 前缀·子串·读音定位 / 动画后清除高亮 / Esc 关闭', async () => {
      await openSearch();
      assert.equal(await page.locator('#lx-search-bar').isVisible(), true);
      assert.equal(await page.locator('#lx-top').isVisible(), false, '搜索展开时隐藏右上角搜索按钮');
      assert.equal(await page.evaluate(() => document.activeElement?.id), 'lx-search-input', '搜索框自动聚焦');
      // 空输入
      await page.keyboard.press('Enter');
      await waitState(() => /请输入要查找的词汇/.test(document.querySelector('#lx-search-msg')?.innerText || ''), 3000, 'empty query msg');
      assert.match(await msgClass(), /is-warn/);
      // 不存在（未导入词库前的「文化祭」不在内置词表里）
      await clearToasts();
      await searchFor('文化祭');
      await waitState(() => /词表里没有找到「文化祭」/.test(document.querySelector('#lx-search-msg')?.innerText || ''), 3000, 'missing word msg');
      assert.match(await msgClass(), /is-error/);
      assert.equal(await page.locator('#lx-search-msg').isVisible(), true);
      assert.match(await toastText(), /词表里没有找到「文化祭」/, '同时给出 toast 提醒');
      assert.equal(await foundRow().count(), 0, '找不到时不残留高亮');
      await shot('v13-vocab-03-search-missing.png');
      // 再试一个完全无关的词
      await clearToasts();
      await searchFor('zzzz-not-exist');
      await waitState(() => /词表里没有找到「zzzz-not-exist」/.test(document.querySelector('#lx-search-msg')?.innerText || ''), 3000, 'missing zzzz');
      assert.match(await toastText(), /词表里没有找到「zzzz-not-exist」/);
      assert.equal(await page.evaluate(() => document.querySelector('#lx-scroll').scrollTop), 0, '搜索失败不滚动');
      // 前缀：cher → cherish（CET4），提示是相近的词
      await searchFor('cher');
      await waitState(() => { const r = document.querySelector('#lx-spacer .lx-row.is-found'); return r && r.innerText.includes('cherish'); }, 6000, 'prefix cher → cherish');
      const foundCher = await foundRow().evaluate((el) => ({
        word: el.querySelector('.lx-word').innerText.replace(/\s+/g, ' ').trim(),
        cls: el.className,
        scrollTop: document.querySelector('#lx-scroll').scrollTop,
        msg: document.querySelector('#lx-search-msg')?.innerText || '',
      }));
      assert.equal(foundCher.word, 'cherish');
      assert.match(foundCher.cls, /is-found/);
      assert.ok(foundCher.scrollTop > 20000, '已滚动到 cherish 附近');
      assert.match(foundCher.msg, /已定位到相近的词「cherish」/);
      assert.match(await msgClass(), /is-info/);
      assert.equal(await page.locator('#lx-spacer .lx-row.is-found').count(), 1, '只高亮一条');
      // 精确：夕日 → 不显示「相近」提示
      await searchFor('夕日');
      await waitState(() => { const r = document.querySelector('#lx-spacer .lx-row.is-found'); return r && r.innerText.includes('夕日'); }, 6000, 'exact 夕日');
      assert.equal(await page.locator('#lx-spacer .lx-row.is-found').count(), 1);
      assert.equal(await foundRow().locator('.lx-word').innerText().then((t) => t.replace(/\s+/g, ' ').trim()), '夕日');
      assert.match(await foundRow().innerText(), /ゆうひ/);
      assert.equal((await msgText()).trim(), '', '精确命中不显示多余提示');
      assert.equal(await page.locator('#lx-search-msg').isVisible(), false);
      await shot('v13-vocab-04-search-found.png');
      // 定位高亮约 3.2 秒后自动清除（同一词再次搜索仍能再次闪烁）
      await waitState(() => document.querySelectorAll('#lx-spacer .lx-row.is-found').length === 0, 6000, 'found highlight cleared');
      assert.ok((await foundRow().count()) === 0);
      assert.match(await rowOf('夕日').innerText(), /夕日/);
      // 读音搜索：片假名「ユウヒ」也能定位到 夕日
      await searchFor('ユウヒ');
      await waitState(() => { const r = document.querySelector('#lx-spacer .lx-row.is-found'); return r && r.innerText.includes('夕日'); }, 6000, 'reading ユウヒ');
      assert.match(await msgText(), /已定位到相近的词「夕日」/);
      // 子串：heris → cherish（前缀不匹配，走子串匹配）
      await searchFor('heris');
      await waitState(() => { const r = document.querySelector('#lx-spacer .lx-row.is-found'); return r && r.innerText.includes('cherish'); }, 6000, 'substring heris');
      assert.match(await msgText(), /已定位到相近的词「cherish」/);
      // Esc：关闭搜索，回到词表；再按 Esc 不会退出词表模式（没有可关闭的层时不做动作）
      await page.keyboard.press('Escape');
      await page.locator('#lx-search-bar').waitFor({ state: 'hidden' });
      assert.equal(await page.locator('#lx-top').isVisible(), true, '关闭搜索后恢复右上角搜索按钮');
      assert.equal(await page.inputValue('#lx-search-input'), '');
      assert.equal(await page.locator('#lx-spacer .lx-row.is-found').count(), 0);
      await page.keyboard.press('Escape');
      await page.waitForTimeout(250);
      assert.equal(await page.evaluate(() => window.__frameLingo.state.appMode), 'lexicon', '词表模式下单独的 Esc 不退出词表');
      assert.equal(await page.locator('#lx-search-bar').isVisible(), false);
      await page.evaluate(() => { document.querySelector('#lx-scroll').scrollTop = 0; });
      await page.waitForTimeout(150);
    });

    // ============================================================
    await step('V4 回到视频模式：任务栏保留在工作区；生成两篇 AI 笔记（通用 + 日语 N2）并导入一个自定义词库', async () => {
      await backToVideo();
      assert.equal(await page.evaluate(() => document.body.classList.contains('in-lexicon')), false);
      assert.equal(await page.locator('#landing').isVisible(), true);
      assert.equal(await page.locator('#task-bar .task-btn.is-active').getAttribute('data-app-mode'), 'video');

      await page.click('#btn-demo');
      await waitState(() => { const fl = window.__frameLingo; return fl.state.view === 'workspace' && fl.state.duration > 5 && fl.state.cues.length === 4 && fl.player.video.readyState >= 2; }, 15000, 'demo loaded');
      await page.evaluate(async () => { await window.__frameLingo.player.pause(); await window.__frameLingo.player.seekTo(0.95); });
      await waitState(() => window.__frameLingo.state.activeCueIndex === 0, 4000, 'cue 0 active');
      // 任务栏占据底部独立一条，不遮挡工作区（播放器控制条 / 学习面板落在任务栏上方）
      const geo = await page.evaluate(() => {
        const r = (sel) => { const el = document.querySelector(sel); const b = el.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, left: b.left, right: b.right, h: b.height }; };
        return { ws: r('#workspace'), bar: r('#task-bar'), controls: r('#workspace .controls'), panel: r('#study-panel'), analyze: r('#btn-analyze'), vh: window.innerHeight };
      });
      assert.ok(geo.ws.bottom <= geo.bar.top + 1, '工作区底边不越过任务栏');
      assert.ok(geo.bar.bottom <= geo.vh + 1 && geo.bar.bottom >= geo.vh - 1, '任务栏在视口最底部');
      assert.ok(geo.controls.bottom <= geo.bar.top + 1, '播放器控制条不被任务栏遮挡');
      assert.ok(geo.analyze.bottom <= geo.bar.top + 1, '解析按钮不被任务栏遮挡');
      assert.ok(geo.panel.bottom <= geo.bar.top + 1, '学习面板底边在任务栏上方');
      await page.waitForTimeout(350);
      await shot('v13-vocab-05-workspace-taskbar.png');

      // 配置 DeepSeek 官方协议 → 本机 Mock（通用模式）
      await openSettings();
      await page.selectOption('#set-provider', 'deepseek');
      await page.fill('#set-baseurl', mock.baseUrl);
      await page.fill('#set-apikey', 'sk-vocab-test');
      await page.fill('#set-model', 'mock-vision');
      await page.selectOption('#set-mode', 'general');
      await saveSettings();

      // 第 1 篇：通用模式，第一句（Mock 通用解析：夕日 / こんなに / 帰りたくない / 放課後）
      await clearToasts();
      await page.keyboard.press('a');
      await waitState(() => window.__frameLingo.state.ai.status === 'done', 12000, 'note1 analysis done');
      await page.click('#ai-panel [data-action="generate-note"]');
      await waitState(() => window.__frameLingo.notes.isEditorOpen() && window.__frameLingo.notes.notes.length === 1, 8000, 'note1 editor open');
      await page.click('#ne-save');
      await waitState(() => !window.__frameLingo.notes.isEditorOpen() && window.__frameLingo.notes.notes.length === 1, 8000, 'note1 saved');
      let meta = await noteMeta();
      assert.deepEqual(meta[0].vocab, ['夕日', 'こんなに', '帰りたくない', '放課後']);
      const note1Id = meta[0].id;

      // 第 2 篇：日语 N2 模式，第二句（Mock N2：夕日 / 近い / 帰りたくない）
      await openSettings();
      await page.selectOption('#set-mode', 'n2');
      await saveSettings();
      await page.evaluate(async () => { await window.__frameLingo.player.seekTo(4.4); });
      await waitState(() => window.__frameLingo.state.activeCueIndex === 1, 4000, 'cue 1 active');
      await clearToasts();
      const nReq = mock.state.requests.filter((r) => r.kind === 'analyze').length;
      await page.keyboard.press('a');
      await waitState((n) => window.__frameLingo.state.ai.status === 'done' && window.__frameLingo.state.ai.mode === 'n2' && window.__frameLingo.state.ai.time > 3.5 && window.__frameLingo.state.ai.time < 6.5, 12000, 'note2 analysis done');
      assert.equal(mock.state.requests.filter((r) => r.kind === 'analyze').length, nReq + 1);
      await page.click('#ai-panel [data-action="generate-note"]');
      await waitState(() => window.__frameLingo.notes.isEditorOpen() && window.__frameLingo.notes.notes.length === 2, 8000, 'note2 editor open');
      // 给第二篇笔记改个标题，方便后面在「相关笔记」里区分并任意打开其中一篇
      await page.fill('#ne-title', 'N2 笔记 · 第二篇');
      await page.click('#ne-save');
      await waitState(() => !window.__frameLingo.notes.isEditorOpen() && window.__frameLingo.notes.notes.length === 2, 8000, 'note2 saved');
      meta = await noteMeta();
      assert.equal(meta.length, 2);
      assert.deepEqual(meta[0].vocab, ['夕日', '近い', '帰りたくない'], 'N2 笔记（最新）词汇');
      assert.deepEqual(meta[1].vocab, ['夕日', 'こんなに', '帰りたくない', '放課後'], '通用笔记词汇');
      assert.equal(meta[0].title, 'N2 笔记 · 第二篇');
      assert.notEqual(meta[0].title, meta[1].title, '两篇笔记标题不同');
      assert.match(meta[1].title, /夕日がこんなに近いよ/);
      assert.notEqual(meta[0].id, note1Id);
      // 让笔记更新时间拉开：note2 更新更晚
      assert.ok(meta[0].updatedAt >= meta[1].updatedAt);

      // 导入自定义词库「我的N2生词.csv」并绑定 通用 + 日语 N2
      await openSettings();
      await page.click('#btn-open-lexicon');
      await page.locator('#modal-lexicon:not(.hidden)').waitFor({ state: 'visible' });
      const csv = 'word,reading,meaning,pos,level\n放課後,ほうかご,放学后（我的笔记）,名词,N2 常见\n夕日,ゆうひ,夕阳（我的词库）,名词,N2 核心\n文化祭,ぶんかさい,校园文化节,名词,N2 词汇\ncherish,/ˈtʃerɪʃ/,珍惜,v.,六级核心\nテレビ,てれび,电视,名词,N2 常见\n';
      await page.locator('#input-lexicon-file').setInputFiles({ name: '我的N2生词.csv', mimeType: 'text/csv', buffer: Buffer.from(csv, 'utf8') });
      await waitState(() => /导入成功：我的N2生词/.test(document.querySelector('#lexicon-import-preview')?.innerText || ''), 8000, 'lexicon imported');
      const lc = page.locator('#lexicon-list .lexicon-card', { hasText: '我的N2生词' });
      await lc.locator('input[data-lexicon-mode="general"]').click();
      await waitState(() => Array.from(document.querySelectorAll('#lexicon-list .lexicon-card')).some((c) => c.innerText.includes('我的N2生词') && c.querySelector('input[data-lexicon-mode="general"]')?.checked), 5000, 'bound general');
      await lc.locator('input[data-lexicon-mode="n2"]').click();
      await waitState(() => Array.from(document.querySelectorAll('#lexicon-list .lexicon-card')).some((c) => c.innerText.includes('我的N2生词') && c.querySelector('input[data-lexicon-mode="n2"]')?.checked), 5000, 'bound n2');
      await page.keyboard.press('Escape');
      await hidden('#modal-lexicon');
      await visible('#modal-settings');
      await page.keyboard.press('Escape');
      await hidden('#modal-settings');
      assert.equal(await page.evaluate(() => window.__frameLingo.state.settings.mode), 'n2');
    });

    // ============================================================
    await step('V5 词表里的自定义词库与知识库橙色命中：同名覆盖内置、笔记记录过的词显示主题橙色与「笔记 · N 篇」', async () => {
      await enterLexicon();
      await waitState(() => window.__frameLingo.vocab && window.__frameLingo.vocab.entries.length === 3568, 8000, 'vocab with custom lexicon');
      const v = await page.evaluate(() => {
        const vv = window.__frameLingo.vocab;
        const e = (key) => vv.entries.filter((x) => x.key === key).map((x) => ({ n: vv.entries.filter((y) => y.key === key).length, word: x.word, meaning: x.meaning, level: x.level, source: x.source, sectionId: x.sectionId, lexiconName: x.lexiconName, reading: x.reading, idx: x.idx }));
        const hits = {};
        for (const [k, list] of vv.hitIndex.entries()) hits[k] = list.length;
        return {
          total: vv.entries.length,
          sections: vv.sections.map((s) => [s.title, s.kind, s.sub, s.count]),
          sun: e('夕日'), after: e('放課後'), fest: e('文化祭'), cherish: e('cherish'), tv: e('テレビ'), job: e('就任'),
          hits,
        };
      });
      assert.equal(v.total, 3568, '内置 3565 + 自定义新增 3 条（放課後 / 文化祭 / テレビ）；夕日 / cherish 覆盖同名内置词不重复');
      assert.deepEqual(v.sections, [['日语 N2', 'builtin', '内置词表', 1565], ['英语四级', 'builtin', '内置词表', 1200], ['英语六级', 'builtin', '内置词表', 800], ['我的N2生词', 'custom', '自定义词库 · 日语', 3]]);
      assert.equal(v.sun[0].n, 1, '夕日 只出现一次');
      assert.equal(v.sun[0].source, 'custom');
      assert.equal(v.sun[0].meaning, '夕阳（我的词库）', '自定义词库覆盖内置词条');
      assert.equal(v.sun[0].level, 'N2 核心');
      assert.equal(v.sun[0].sectionId, 'n2', '仍排在「日语 N2」分组里');
      assert.equal(v.sun[0].lexiconName, '我的N2生词');
      assert.ok(v.sun[0].idx < 1565);
      assert.equal(v.cherish[0].n, 1);
      assert.equal(v.cherish[0].source, 'custom');
      assert.equal(v.cherish[0].meaning, '珍惜');
      assert.equal(v.cherish[0].sectionId, 'cet4', 'cherish 覆盖四级内置词，保留在「英语四级」分组');
      assert.equal(v.after[0].sectionId, 'lex:' + v.fest[0].sectionId.slice(4));
      assert.equal(v.after[0].meaning, '放学后（我的笔记）');
      assert.equal(v.fest[0].meaning, '校园文化节');
      assert.equal(v.tv[0].meaning, '电视');
      assert.equal(v.job[0].source, 'builtin');
      // 知识库命中：夕日 2 篇（通用 + N2 两篇笔记都记录了）、帰りたくない 2 篇、こんなに 1、放課後 1、近い 1
      assert.deepEqual(v.hits, { 夕日: 2, こんなに: 1, 帰りたくない: 2, 放課後: 1, 近い: 1 });
      assert.equal(v.fest[0] && Object.prototype.hasOwnProperty.call(v.hits, '文化祭'), false, '没被笔记记录过的词不亮橙色');
      assert.equal(Object.prototype.hasOwnProperty.call(v.hits, '就任'), false);

      // 搜索定位到橙色词 夕日
      await openSearch();
      await searchFor('夕日');
      await waitState(() => document.querySelector('#lx-spacer .lx-row.is-found')?.innerText.includes('夕日'), 6000, 'found 夕日');
      await page.waitForTimeout(180);
      const hitRow = await foundRow().evaluate((el) => ({
        cls: el.className,
        word: el.querySelector('.lx-word').innerText.replace(/\s+/g, ' ').trim(),
        wordColor: getComputedStyle(el.querySelector('.lx-word')).color,
        meaningColor: getComputedStyle(el.querySelector('.lx-meaning')).color,
        metaColor: getComputedStyle(el.querySelector('.lx-meta')).color,
        reading: el.querySelector('.lx-reading').innerText,
        meaning: el.querySelector('.lx-meaning').innerText,
        meta: el.querySelector('.lx-meta').innerText,
        dots: el.querySelectorAll('.lx-hit-dot').length,
      }));
      assert.match(hitRow.cls, /is-hit/);
      assert.match(hitRow.cls, /is-found/);
      assert.match(hitRow.cls, /is-found-hit/);
      assert.equal(hitRow.word, '夕日');
      assert.equal(hitRow.wordColor, ORANGE, '笔记记录过的词汇显示主题橙色');
      assert.equal(hitRow.metaColor, ORANGE);
      assert.equal(hitRow.reading, 'ゆうひ');
      assert.equal(hitRow.meaning, '夕阳（我的词库）', '橙色词条同样使用自定义词库的释义');
      assert.equal(hitRow.meta, '笔记 · 2', '一行显示相关笔记数量');
      assert.equal(hitRow.dots, 1, '橙色词带一个橙色小圆点（不只靠颜色区分）');
      assert.notEqual(hitRow.meaningColor, ORANGE);
      await shot('v13-vocab-06-hit-row.png');

      // 非命中词（就任）：白字、无圆点、无笔记数
      await searchFor('就任');
      await waitState(() => document.querySelector('#lx-spacer .lx-row.is-found')?.innerText.includes('就任'), 6000, 'found 就任');
      await page.waitForTimeout(180);
      const plain = await foundRow().evaluate((el) => ({
        cls: el.className,
        wordColor: getComputedStyle(el.querySelector('.lx-word')).color,
        meta: el.querySelector('.lx-meta').innerText,
        dots: el.querySelectorAll('.lx-hit-dot').length,
        reading: el.querySelector('.lx-reading').innerText,
      }));
      assert.ok(!/is-hit/.test(plain.cls));
      assert.equal(plain.wordColor, WHITE, '普通词汇保持白字');
      assert.equal(plain.dots, 0);
      assert.equal(plain.meta, '');
      assert.equal(plain.reading, 'しゅうにん');

      // 自定义词库分组：文化祭（新词）在「我的N2生词」分组下，展示完整的一行（词形 · 读音 · 释义 · 级别）
      await searchFor('文化祭');
      await waitState(() => document.querySelector('#lx-spacer .lx-row.is-found')?.innerText.includes('文化祭'), 6000, 'found 文化祭');
      await page.waitForTimeout(180);
      const fest = await foundRow().evaluate((el) => ({
        cls: el.className,
        text: el.innerText.replace(/\n+/g, ' | '),
        wordColor: getComputedStyle(el.querySelector('.lx-word')).color,
        meta: el.querySelector('.lx-meta').innerText,
        secs: Array.from(document.querySelectorAll('#lx-spacer .lx-sec')).map((s) => s.innerText.replace(/\n+/g, ' | ')),
      }));
      assert.ok(!/is-hit/.test(fest.cls), '文化祭 没被笔记记录过，不是橙色');
      assert.equal(fest.wordColor, WHITE);
      assert.match(fest.text, /文化祭/);
      assert.match(fest.text, /ぶんかさい/);
      assert.match(fest.text, /校园文化节/);
      assert.equal(fest.meta, 'N2 词汇');
      assert.ok(fest.secs.some((s) => /我的N2生词/.test(s) && /自定义词库 · 日语 · 3/.test(s)), `分组标题：${fest.secs.join(' / ')}`);
      await shot('v13-vocab-07-custom-section.png');
      await closeSearchEsc();
      // 关闭搜索后停在 文化祭 附近，可以直接点到它（未高亮也仍是普通白字）
      assert.match(await rowOf('文化祭').innerText(), /文化祭/);
      assert.equal(await rowOf('文化祭').evaluate((el) => el.classList.contains('is-hit')), false, '文化祭 不是橙色命中行');
      assert.equal(await rowOf('文化祭').locator('.lx-hit-dot').count(), 0);

      // 选择栏：全部 3568 / 日语 N2 / 英语四级 / 英语六级 / 我的N2生词；选中某个词表后列表只展示该词表的词汇
      const filterOpts = await page.evaluate(() => Array.from(document.querySelectorAll('#lx-filter .lx-filter-btn')).map((x) => ({
        id: x.dataset.lxList, kind: x.dataset.lxKind, label: x.querySelector('.lx-filter-label')?.textContent || '',
        count: Number(x.querySelector('.lx-filter-count')?.textContent || 0), active: x.classList.contains('is-active'),
      })));
      assert.equal(filterOpts.length, 5);
      assert.deepEqual(filterOpts.map((o) => [o.kind, o.label, o.count]), [
        ['all', '全部', 3568], ['builtin', '日语 N2', 1565], ['builtin', '英语四级', 1200], ['builtin', '英语六级', 800], ['custom', '我的N2生词', 5],
      ]);
      assert.equal(filterOpts.find((o) => o.active).id, 'all', '默认仍选中「全部」');

      // 切到内置「英语六级」：只剩 800 个 CET6 词，按 5 列排布
      await page.click('#lx-filter .lx-filter-btn[data-lx-list="builtin:cet6"]');
      await waitState(() => { const vv = window.__frameLingo.vocab; return vv.activeList === 'builtin:cet6' && vv.entries.length === 800; }, 5000, 'filter builtin:cet6');
      const cet6View = await page.evaluate(() => {
        const vv = window.__frameLingo.vocab;
        const active = document.querySelector('#lx-filter .lx-filter-btn.is-active');
        return {
          activeId: active?.dataset.lxList, selected: active?.getAttribute('aria-selected'),
          total: vv.entries.length, sections: vv.sections.map((s) => [s.title, s.kind, s.count]),
          allCet6: vv.entries.every((e) => e.sectionId === 'cet6' && e.source === 'builtin'),
          first: vv.entries[0].word, last: vv.entries.at(-1).word, hasSun: vv.entries.some((e) => e.key === '夕日'),
          scrollTop: document.querySelector('#lx-scroll').scrollTop,
          renderedFirst: document.querySelector('#lx-spacer .lx-row')?.innerText.replace(/\s+/g, ' ') || '',
          secText: document.querySelector('#lx-spacer .lx-sec')?.innerText.replace(/\s+/g, ' ') || '',
        };
      });
      assert.equal(cet6View.activeId, 'builtin:cet6');
      assert.equal(cet6View.selected, 'true');
      assert.equal(cet6View.total, 800);
      assert.deepEqual(cet6View.sections, [['英语六级', 'builtin', 800]]);
      assert.equal(cet6View.allCet6, true);
      assert.equal(cet6View.first, 'cognitive');
      assert.equal(cet6View.last, 'prerequisite');
      assert.equal(cet6View.hasSun, false, '列表只展示所选英语六级词表的词汇');
      assert.equal(cet6View.scrollTop, 0, '切换单词表后回到列表顶部');
      assert.match(cet6View.renderedFirst, /cognitive/);
      assert.match(cet6View.secText, /英语六级.*内置词表 · 800/);
      await shot('v13-vocab-19-filter-cet6.png');

      // 切到自定义「我的N2生词」：展示该词库全部 5 个词（与内置同名的 夕日 / cherish 也回到这份列表），橙色命中仍生效
      const customListId = await page.evaluate(() => window.__frameLingo.vocab.lists.find((l) => l.kind === 'custom').id);
      await page.click(`#lx-filter .lx-filter-btn[data-lx-list="${customListId}"]`);
      await waitState((id) => { const vv = window.__frameLingo.vocab; return vv.activeList === id && vv.entries.length === 5; }, 5000, 'filter custom list', customListId);
      const customView = await page.evaluate(() => {
        const vv = window.__frameLingo.vocab;
        const row = Array.from(document.querySelectorAll('#lx-spacer .lx-row')).find((r) => r.innerText.includes('夕日'));
        return {
          words: vv.entries.map((e) => e.word), allCustom: vv.entries.every((e) => e.source === 'custom'),
          sections: vv.sections.map((s) => [s.title, s.kind, s.sub, s.count]),
          sunMeaning: vv.entries.find((e) => e.key === '夕日')?.meaning,
          hasBuiltinOnly: vv.entries.some((e) => e.key === '就任'),
          rendered: Array.from(document.querySelectorAll('#lx-spacer .lx-sec, #lx-spacer .lx-row')).map((el) => el.innerText.replace(/\s+/g, ' ')),
          hitCls: row?.className || '', hitMeta: row?.querySelector('.lx-meta')?.textContent || '',
          hitColor: row ? getComputedStyle(row.querySelector('.lx-word')).color : '',
          activeId: document.querySelector('#lx-filter .lx-filter-btn.is-active')?.dataset.lxList,
        };
      });
      assert.deepEqual(customView.words, ['放課後', '夕日', '文化祭', 'cherish', 'テレビ'], '只展示所选自定义词库的 5 个词（按词库内顺序）');
      assert.equal(customView.allCustom, true);
      assert.deepEqual(customView.sections, [['我的N2生词', 'custom', '自定义词库 · 日语', 5]], '与内置同名 / 已覆盖的词也在该词库列表里');
      assert.equal(customView.sunMeaning, '夕阳（我的词库）');
      assert.equal(customView.hasBuiltinOnly, false);
      assert.equal(customView.activeId, customListId);
      assert.ok(customView.rendered.some((t) => /我的N2生词/.test(t) && /自定义词库 · 日语 · 5/.test(t)));
      assert.match(customView.hitCls, /is-hit/, '只看自定义词库时知识库橙色命中仍生效');
      assert.equal(customView.hitMeta, '笔记 · 2');
      assert.equal(customView.hitColor, ORANGE);
      await shot('v13-vocab-20-filter-custom.png');

      // 搜索只在当前所选词表里找：找不到 就任 时提示可切回「全部」；搜索展开时隐藏选择栏，Esc 后恢复
      await openSearch();
      await clearToasts();
      await searchFor('就任');
      await waitState(() => /词表里没有找到「就任」/.test(document.querySelector('#lx-search-msg')?.innerText || ''), 4000, 'filtered search miss');
      assert.match(await msgText(), /当前只搜索所选单词表，可切回「全部」/);
      assert.equal(await page.locator('#lx-filter').isVisible(), false, '搜索展开时暂时隐藏选择栏');
      await closeSearchEsc();
      await page.locator('#lx-filter').waitFor({ state: 'visible' });
      // 切回「全部」：恢复 3568 个词
      await page.click('#lx-filter .lx-filter-btn[data-lx-list="all"]');
      await waitState(() => { const vv = window.__frameLingo.vocab; return vv.activeList === 'all' && vv.entries.length === 3568; }, 5000, 'filter back to all');
      assert.match(await rowOf('就任').innerText(), /就任/);
      assert.equal(await page.locator('#lx-filter .lx-filter-btn.is-active').getAttribute('data-lx-list'), 'all');
    });

    // ============================================================
    await step('V6 点词汇进入「相关笔记」列表：橙色词显示笔记数；可打开任意一篇笔记浏览；无笔记的词给出空状态', async () => {
      // 定位并点击橙色词 夕日
      await openSearch();
      await searchFor('夕日');
      await waitState(() => document.querySelector('#lx-spacer .lx-row.is-found')?.innerText.includes('夕日'), 6000, 'found 夕日 again');
      await foundRow().click();
      await page.locator('#lx-notes:not(.hidden)').waitFor({ state: 'visible' });
      await page.waitForTimeout(380);
      assert.equal(await page.evaluate(() => window.__frameLingo.state.appMode), 'lexicon');
      assert.equal(await page.locator('#lexicon-screen').isVisible(), true);
      const head = await page.evaluate(() => {
        const w = document.querySelector('#lx-notes-word');
        return { word: w.textContent, cls: w.className, color: getComputedStyle(w).color, sub: document.querySelector('#lx-notes-sub').innerText };
      });
      assert.equal(head.word, '夕日');
      assert.match(head.cls, /is-hit/);
      assert.equal(head.color, ORANGE, '相关的词汇在笔记列表里同样是主题橙色');
      assert.equal(head.sub, '2 篇相关笔记 · 来自 AI 笔记');
      // 列表：2 篇笔记，按更新时间倒序（第 2 篇 N2 笔记在前），缩略图 / 标题 / 来源 / 标签齐全
      const meta = await noteMeta();
      const order = await page.locator('#lx-notes-list .lx-note').evaluateAll((els) => els.map((el) => ({
        id: el.dataset.noteId,
        title: el.querySelector('.lx-note-title')?.textContent || '',
        meta: el.querySelector('.lx-note-meta')?.textContent || '',
        tags: Array.from(el.querySelectorAll('.lx-note-tags em')).map((t) => t.textContent),
        img: el.querySelector('.lx-note-thumb img')?.getAttribute('src')?.slice(0, 32) || '',
        go: Boolean(el.querySelector('.lx-note-go svg')),
      })));
      assert.equal(order.length, 2);
      assert.deepEqual(order.map((n) => n.id), [meta[0].id, meta[1].id], '相关笔记按更新时间倒序');
      assert.deepEqual(order.map((n) => n.title), [meta[0].title, meta[1].title]);
      assert.match(order[0].meta, /示例片段/);
      assert.ok(order.every((n) => n.img.startsWith('data:image/')), '每条笔记带截图缩略图');
      assert.ok(order.every((n) => n.go), '每条笔记可进入浏览');
      assert.ok(order[0].tags.length >= 1, '保留笔记标签');
      await shot('v13-vocab-08-related-notes.png');

      // 打开第一篇（最新的 N2 笔记）浏览：笔记编辑器在词表之上打开
      await page.locator('#lx-notes-list .lx-note').nth(0).click();
      await waitState(() => window.__frameLingo.notes.isEditorOpen(), 8000, 'note editor open (1)');
      assert.equal(await page.locator('#modal-note').isVisible(), true);
      assert.equal(await page.inputValue('#ne-title'), meta[0].title, '打开的是第 1 篇相关笔记');
      const content1 = await page.inputValue('#ne-content');
      assert.ok(content1.length > 30, '笔记正文已载入，可浏览');
      assert.match(content1, /夕日/);
      await page.waitForTimeout(420);
      await shot('v13-vocab-09-note-opened.png');
      // 关闭编辑器（不保存）：回到「相关笔记」列表，仍然在词表模式
      await page.click('#ne-close');
      await waitState(() => !window.__frameLingo.notes.isEditorOpen(), 5000, 'note editor closed (1)');
      assert.equal(await page.locator('#lx-notes').isVisible(), true, '关闭笔记后回到相关笔记列表');
      assert.equal(await page.locator('#lx-notes-list .lx-note').count(), 2);
      assert.equal(await page.evaluate(() => window.__frameLingo.state.appMode), 'lexicon');

      // 打开第二篇（较早的通用笔记）
      await page.locator('#lx-notes-list .lx-note').nth(1).click();
      await waitState(() => window.__frameLingo.notes.isEditorOpen(), 8000, 'note editor open (2)');
      assert.equal(await page.inputValue('#ne-title'), meta[1].title, '打开的是第 2 篇相关笔记');
      assert.match(await page.inputValue('#ne-content'), /放課後|生词|讲解/);
      // Android 返回键：先关笔记编辑器，再回到相关笔记列表
      const back1 = await page.evaluate(() => window.__frameLingo.handleBack());
      assert.equal(back1, true);
      await waitState(() => !window.__frameLingo.notes.isEditorOpen(), 5000, 'back closes editor');
      assert.equal(await page.locator('#lx-notes').isVisible(), true);
      assert.equal(await page.locator('#modal-note').isVisible(), false);
      assert.equal(await page.evaluate(() => window.__frameLingo.state.appMode), 'lexicon');

      // 返回词表
      await page.click('#lx-notes-back');
      await page.locator('#lx-notes').waitFor({ state: 'hidden' });
      assert.equal(await page.locator('#lx-notes').isVisible(), false, '返回后相关笔记面板收起');
      assert.equal(await page.locator('#lx-search-bar').isVisible(), true, '返回后搜索框保持打开');
      assert.equal(await page.inputValue('#lx-search-input'), '夕日');
      await closeSearchEsc();
      assert.equal(await page.locator('#lx-spacer .lx-row').count() > 0, true, '回到词表列表');

      // 没有相关笔记的词：テレビ（自定义词库里的新词）
      await openSearch();
      await searchFor('テレビ');
      await waitState(() => document.querySelector('#lx-spacer .lx-row.is-found')?.innerText.includes('テレビ'), 6000, 'found テレビ');
      await page.waitForTimeout(150);
      await foundRow().click();
      await page.locator('#lx-notes:not(.hidden)').waitFor({ state: 'visible' });
      await page.waitForTimeout(350);
      const empty = await page.evaluate(() => ({
        word: document.querySelector('#lx-notes-word').textContent,
        hit: document.querySelector('#lx-notes-word').classList.contains('is-hit'),
        color: getComputedStyle(document.querySelector('#lx-notes-word')).color,
        sub: document.querySelector('#lx-notes-sub').innerText,
        notes: document.querySelectorAll('#lx-notes-list .lx-note').length,
        emptyText: document.querySelector('#lx-notes-list .lx-notes-empty')?.innerText.replace(/\n+/g, ' | ') || '',
        goVideo: Boolean(document.querySelector('#lx-notes-list [data-lx-action="go-video"]')),
      }));
      assert.equal(empty.word, 'テレビ');
      assert.equal(empty.hit, false);
      assert.equal(empty.color, WHITE, '没有笔记记录的词在笔记列表里保持白字');
      assert.equal(empty.sub, '还没有相关笔记');
      assert.equal(empty.notes, 0);
      assert.match(empty.emptyText, /还没有和「テレビ」相关的笔记/);
      assert.match(empty.emptyText, /AI 解析/);
      assert.equal(empty.goVideo, true, '空状态提供「去视频模式看看」按钮');
      await shot('v13-vocab-10-notes-empty.png');
      // 空状态按钮 → 回到视频模式
      await page.click('#lx-notes-list [data-lx-action="go-video"]');
      await page.locator('#lexicon-screen').waitFor({ state: 'hidden' });
      await waitState(() => window.__frameLingo.state.appMode === 'video', 5000, 'go video from empty state');
      assert.equal(await page.locator('#lx-notes').isVisible(), false);
      assert.equal(await page.locator('#workspace').isVisible(), true, '回到之前的工作区');
    });

    // ============================================================
    await step('V7 返回键 / Esc 链路：Esc 先关搜索再关相关笔记；返回键逐级退出到视频模式', async () => {
      await enterLexicon();
      await waitState(() => window.__frameLingo.vocab.entries.length === 3568, 8000, 'vocab ready');
      // 搜索打开 → Esc 只关搜索
      await openSearch();
      await searchFor('夕日');
      await waitState(() => document.querySelector('#lx-spacer .lx-row.is-found')?.innerText.includes('夕日'), 6000, 'found 夕日 (back chain)');
      await page.waitForTimeout(150);
      assert.match(await foundRow().evaluate((el) => el.className), /is-hit/, '夕日 被两篇笔记记录 → 橙色');
      assert.equal((await foundRow().locator('.lx-meta').innerText()), '笔记 · 2');
      await page.keyboard.press('Escape');
      await page.locator('#lx-search-bar').waitFor({ state: 'hidden' });
      assert.equal(await page.locator('#lx-notes').isVisible(), false);
      assert.equal(await page.evaluate(() => window.__frameLingo.state.appMode), 'lexicon');
      // 点开 夕日 → 相关笔记（2 篇）
      await rowOf('夕日').click();
      await page.locator('#lx-notes:not(.hidden)').waitFor({ state: 'visible' });
      assert.equal(await page.locator('#lx-notes-list .lx-note').count(), 2);
      // Esc 关闭相关笔记（仍留在词表）
      await page.keyboard.press('Escape');
      await page.locator('#lx-notes').waitFor({ state: 'hidden' });
      assert.equal(await page.evaluate(() => window.__frameLingo.state.appMode), 'lexicon');
      // 再点开 → 返回键 1：关闭相关笔记
      await rowOf('夕日').click();
      await page.locator('#lx-notes:not(.hidden)').waitFor({ state: 'visible' });
      assert.equal(await page.evaluate(() => window.__frameLingo.handleBack()), true, '返回键 1：关闭相关笔记');
      await page.locator('#lx-notes').waitFor({ state: 'hidden' });
      assert.equal(await page.evaluate(() => window.__frameLingo.state.appMode), 'lexicon');
      // 返回键 2（词表根界面）：回到视频模式，并保留在原来的工作区
      assert.equal(await page.evaluate(() => window.__frameLingo.handleBack()), true, '返回键 2：退出词表模式');
      await page.locator('#lexicon-screen').waitFor({ state: 'hidden' });
      await waitState(() => window.__frameLingo.state.appMode === 'video', 5000, 'back to video mode');
      assert.equal(await page.locator('#workspace').isVisible(), true);
      assert.equal(await page.locator('#task-bar .task-btn.is-active').getAttribute('data-app-mode'), 'video');
      // 再按返回键：工作区 → 首页（原链路不变）
      assert.equal(await page.evaluate(() => window.__frameLingo.handleBack()), true, '返回键 3：工作区回到首页');
      await waitState(() => window.__frameLingo.state.view === 'landing', 4000, 'back to landing');
    });

    // ============================================================
    await step('V8 屏蔽内置词表后的词表：只剩自定义词库；搜索内置词给出「已屏蔽」报错；平板 3 列 / 手机 2 列并排适配', async () => {
      // 设置 → 自定义词库 → 关闭「内置词表」
      await openSettings();
      await page.click('#btn-open-lexicon');
      await page.locator('#modal-lexicon:not(.hidden)').waitFor({ state: 'visible' });
      await page.click('#builtin-lexicon-toggle');
      await waitState(() => document.querySelector('#builtin-lexicon-toggle')?.getAttribute('aria-checked') === 'false', 4000, 'builtin off');
      await clearToasts();
      // 屏蔽内置词表不影响已导入的自定义词库
      assert.equal(await page.locator('#lexicon-list .lexicon-card').count(), 1);
      await page.keyboard.press('Escape');
      await hidden('#modal-lexicon');
      await visible('#modal-settings');
      assert.match(await page.locator('#settings-lexicon-meta').innerText(), /内置词表已屏蔽 · 1 个自定义词库 · 当前「日语 N2」已绑定 1\/3 个/);
      await page.keyboard.press('Escape');
      await hidden('#modal-settings');

      await enterLexicon();
      await waitState(() => window.__frameLingo.vocab && window.__frameLingo.vocab.entries.length === 5, 8000, 'custom-only vocab (5)');
      const off = await page.evaluate(() => {
        const vv = window.__frameLingo.vocab;
        return {
          total: vv.entries.length,
          allCustom: vv.entries.every((e) => e.source === 'custom'),
          words: vv.entries.map((e) => e.word),
          sections: vv.sections.map((s) => [s.title, s.kind, s.sub, s.count]),
          builtinEnabled: vv.builtinEnabled,
          hits: Object.fromEntries(Array.from(vv.hitIndex.entries()).map(([k, l]) => [k, l.length])),
        };
      });
      assert.equal(off.total, 5, '内置词表被完全屏蔽：只剩自定义词库的 5 条');
      assert.equal(off.allCustom, true);
      assert.deepEqual(off.words, ['放課後', '夕日', '文化祭', 'cherish', 'テレビ']);
      assert.deepEqual(off.sections, [['我的N2生词', 'custom', '自定义词库 · 日语', 5]]);
      assert.equal(off.builtinEnabled, false);
      assert.deepEqual(off.hits, { 夕日: 2, こんなに: 1, 帰りたくない: 2, 放課後: 1, 近い: 1 }, '橙色命中索引不受内置开关影响');
      await page.waitForTimeout(450);
      const firstSec = await page.locator('#lx-spacer .lx-sec').first().innerText();
      assert.match(firstSec, /我的N2生词/);
      assert.match(firstSec, /自定义词库 · 日语 · 5/);
      assert.match(await page.locator('#lx-spacer .lx-row').first().innerText(), /放課後/);

      // 选择栏随内置开关变化：屏蔽内置后只剩「全部」与自定义词库
      const offFilter = await page.evaluate(() => Array.from(document.querySelectorAll('#lx-filter .lx-filter-btn')).map((x) => [
        x.dataset.lxList, x.dataset.lxKind, x.querySelector('.lx-filter-label')?.textContent || '',
        Number(x.querySelector('.lx-filter-count')?.textContent || 0), x.classList.contains('is-active'), x.getAttribute('aria-selected'),
      ]));
      assert.equal(offFilter.length, 2, '屏蔽内置词表后选择栏只剩「全部」与自定义词库');
      assert.deepEqual(offFilter.map(([id, kind, label, count, on, sel]) => [id.startsWith('lex:') ? 'lex' : id, kind, label, count, on, sel]), [
        ['all', 'all', '全部', 5, true, 'true'], ['lex', 'custom', '我的N2生词', 5, false, 'false'],
      ]);
      const offCustomId = await page.evaluate(() => window.__frameLingo.vocab.lists.find((l) => l.kind === 'custom').id);
      await page.click(`#lx-filter .lx-filter-btn[data-lx-list="${offCustomId}"]`);
      await waitState((id) => { const vv = window.__frameLingo.vocab; return vv.activeList === id && vv.entries.length === 5; }, 5000, 'filter custom (builtin off)', offCustomId);
      assert.equal(await page.locator('#lx-filter .lx-filter-btn.is-active').getAttribute('data-lx-list'), offCustomId);
      assert.deepEqual(await page.evaluate(() => window.__frameLingo.vocab.entries.map((e) => e.word)), ['放課後', '夕日', '文化祭', 'cherish', 'テレビ']);
      await page.click('#lx-filter .lx-filter-btn[data-lx-list="all"]');
      await waitState(() => window.__frameLingo.vocab.activeList === 'all' && window.__frameLingo.vocab.entries.length === 5, 5000, 'filter all (builtin off)');

      // 搜索内置词「就任」：找不到，并明确提示「内置词表已屏蔽」
      await openSearch();
      await clearToasts();
      await searchFor('就任');
      await waitState(() => /词表里没有找到「就任」/.test(document.querySelector('#lx-search-msg')?.innerText || ''), 4000, 'builtin-only missing msg');
      const offMsg = await msgText();
      assert.match(offMsg, /内置词表已屏蔽，可在「设置 › 自定义词库」中重新启用/);
      assert.match(await msgClass(), /is-error/);
      assert.match(await toastText(), /内置词表已屏蔽/);
      assert.equal(await page.locator('#lx-spacer .lx-row.is-found').count(), 0);
      await shot('v13-vocab-11-builtin-off-missing.png');
      // 自定义词库里的词照常可搜、照常橙色
      await searchFor('夕日');
      await waitState(() => document.querySelector('#lx-spacer .lx-row.is-found')?.innerText.includes('夕日'), 6000, 'found 夕日 (builtin off)');
      await page.waitForTimeout(200);
      const offHit = await foundRow().evaluate((el) => ({
        cls: el.className,
        meaning: el.querySelector('.lx-meaning').innerText,
        meta: el.querySelector('.lx-meta').innerText,
        wordColor: getComputedStyle(el.querySelector('.lx-word')).color,
      }));
      assert.match(offHit.cls, /is-hit/);
      assert.equal(offHit.wordColor, ORANGE);
      assert.equal(offHit.meaning, '夕阳（我的词库）');
      assert.equal(offHit.meta, '笔记 · 2');
      await shot('v13-vocab-12-builtin-off.png');

      // 平板（820×1180 竖屏）：一行横向排 3 个词，每个词格内容更丰富（词形 + 读音 + 释义 + 级别 / 笔记数），行高 68px
      await page.setViewportSize({ width: 820, height: 1180 });
      await page.waitForTimeout(650);
      await page.locator('#lx-search-input').focus();
      await page.keyboard.press('Enter');
      await waitState(() => document.querySelector('#lx-spacer .lx-row.is-found')?.innerText.includes('夕日'), 5000, 'found 夕日 (tablet)');
      await page.waitForTimeout(200);
      const tablet = await page.evaluate(() => {
        const row = document.querySelector('#lx-spacer .lx-row.is-found');
        const cs = getComputedStyle(document.querySelector('#lexicon-screen'));
        const r = (sel) => { const b = document.querySelector(sel).getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom }; };
        const lines = Array.from(document.querySelectorAll('#lx-spacer .lx-line'));
        const ownLine = row.closest('.lx-line');
        return {
          cols: cs.getPropertyValue('--lx-cols').trim(),
          rowH: cs.getPropertyValue('--lx-row-h').trim(), secH: cs.getPropertyValue('--lx-sec-h').trim(),
          maxCellsPerLine: Math.max(...lines.map((l) => l.querySelectorAll('.lx-row').length)),
          lineCells: ownLine ? Array.from(ownLine.querySelectorAll('.lx-row')).map((c) => c.querySelector('.lx-word-t')?.textContent || '') : [],
          meaning: getComputedStyle(row.querySelector('.lx-meaning')).display,
          meta: getComputedStyle(row.querySelector('.lx-meta')).display,
          reading: getComputedStyle(row.querySelector('.lx-reading')).display,
          text: row.innerText.replace(/\n+/g, ' | '),
          docOverflow: document.documentElement.scrollWidth - window.innerWidth,
          bar: r('#task-bar'), vh: window.innerHeight,
          filter: (() => { const f = document.querySelector('#lx-filter'); const b = f.getBoundingClientRect(); return { visible: !f.classList.contains('hidden') && b.width > 0, left: b.left, right: b.right, top: b.top, bottom: b.bottom, items: f.querySelectorAll('.lx-filter-btn').length }; })(),
          searchTop: (() => { const b = document.querySelector('#lx-top').getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom }; })(),
          found: row.classList.contains('is-found'),
        };
      });
      assert.equal(tablet.cols, '3', '平板一行横向排 3 个词');
      assert.equal(tablet.rowH, '68px', '平板行高维持宽松档');
      assert.equal(tablet.maxCellsPerLine, 3, '平板每行最多 3 个词格');
      assert.deepEqual(tablet.lineCells, ['放課後', '夕日', '文化祭'], '自定义词库的 5 个词按 3 个一行排列（第二行 2 个）');
      assert.notEqual(tablet.meaning, 'none', '平板词格显示释义');
      assert.notEqual(tablet.meta, 'none', '平板词格显示级别 / 笔记数');
      assert.notEqual(tablet.reading, 'none');
      assert.match(tablet.text, /夕日/);
      assert.match(tablet.text, /ゆうひ/);
      assert.match(tablet.text, /夕阳（我的词库）/);
      assert.match(tablet.text, /笔记 · 2/);
      assert.ok(tablet.docOverflow <= 1, '平板词表不横向溢出');
      assert.ok(tablet.bar.right <= 821 && Math.abs(tablet.bar.bottom - tablet.vh) <= 1);
      assert.equal(tablet.filter.visible, false, '搜索展开时暂时隐藏选择栏（平板）');
      assert.equal(tablet.filter.items, 2, '屏蔽内置时选择栏为 全部 / 我的N2生词');
      await shot('v13-vocab-13-tablet.png');
      // 关掉搜索 → 选择栏在平板上重新显示：在屏内、不与搜索按钮重叠
      await closeSearchEsc();
      await page.locator('#lx-filter:not(.hidden)').waitFor({ state: 'visible' });
      const tabletFilter = await page.evaluate(() => {
        const f = document.querySelector('#lx-filter').getBoundingClientRect();
        const s = document.querySelector('#lx-top').getBoundingClientRect();
        return { left: f.left, right: f.right, top: f.top, bottom: f.bottom, searchLeft: s.left, searchBottom: s.bottom, items: document.querySelectorAll('#lx-filter .lx-filter-btn').length };
      });
      assert.equal(tabletFilter.items, 2);
      assert.ok(tabletFilter.left >= 0 && tabletFilter.right <= 821, '平板选择栏在屏内');
      assert.ok(tabletFilter.right <= tabletFilter.searchLeft + 1, '平板选择栏不与搜索按钮重叠');
      assert.ok(tabletFilter.bottom <= tabletFilter.searchBottom + 1, '选择栏与搜索按钮同一顶栏高度');
      // 重新展开搜索定位 夕日，供手机视口继续验证
      await openSearch();
      await searchFor('夕日');
      await waitState(() => document.querySelector('#lx-spacer .lx-row.is-found')?.innerText.includes('夕日'), 5000, 'found 夕日 (tablet, reopened)');

      // 手机（390×844 竖屏）：一行横向排 2 个词，每个词格只保留词形 + 读音，行高 58px；橙色与圆点仍然保留
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForTimeout(650);
      await page.locator('#lx-search-input').focus();
      await page.keyboard.press('Enter');
      await waitState(() => document.querySelector('#lx-spacer .lx-row.is-found')?.innerText.includes('夕日'), 5000, 'found 夕日 (phone)');
      await page.waitForTimeout(200);
      const phone = await page.evaluate(() => {
        const row = document.querySelector('#lx-spacer .lx-row.is-found');
        const cs = getComputedStyle(document.querySelector('#lexicon-screen'));
        const b = document.querySelector('#task-bar').getBoundingClientRect();
        const lines = Array.from(document.querySelectorAll('#lx-spacer .lx-line'));
        const ownLine = row.closest('.lx-line');
        return {
          cols: cs.getPropertyValue('--lx-cols').trim(),
          rowH: cs.getPropertyValue('--lx-row-h').trim(), secH: cs.getPropertyValue('--lx-sec-h').trim(),
          maxCellsPerLine: Math.max(...lines.map((l) => l.querySelectorAll('.lx-row').length)),
          lineCells: ownLine ? Array.from(ownLine.querySelectorAll('.lx-row')).map((c) => c.querySelector('.lx-word-t')?.textContent || '') : [],
          meaning: getComputedStyle(row.querySelector('.lx-meaning')).display,
          meta: getComputedStyle(row.querySelector('.lx-meta')).display,
          reading: getComputedStyle(row.querySelector('.lx-reading')).display,
          text: row.innerText.replace(/\n+/g, ' | '),
          wordColor: getComputedStyle(row.querySelector('.lx-word')).color,
          dots: row.querySelectorAll('.lx-hit-dot').length,
          docOverflow: document.documentElement.scrollWidth - window.innerWidth,
          bar: { left: b.left, right: b.right, top: b.top, bottom: b.bottom }, vh: window.innerHeight,
          btnH: document.querySelector('#task-bar .task-btn').getBoundingClientRect().height,
          filter: (() => { const f = document.querySelector('#lx-filter'); const b = f.getBoundingClientRect(); return { visible: !f.classList.contains('hidden') && b.width > 0, left: b.left, right: b.right, top: b.top, bottom: b.bottom, items: f.querySelectorAll('.lx-filter-btn').length, innerOverflow: f.scrollWidth - f.clientWidth }; })(),
          searchTop: (() => { const b = document.querySelector('#lx-top').getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, w: b.width }; })(),
          found: row.classList.contains('is-found'),
        };
      });
      assert.equal(phone.cols, '2', '手机一行横向排 2 个词');
      assert.equal(phone.rowH, '58px', '手机行高更紧凑');
      assert.equal(phone.secH, '40px');
      assert.equal(phone.maxCellsPerLine, 2, '手机每行最多 2 个词格');
      assert.deepEqual(phone.lineCells, ['放課後', '夕日'], '手机每行 2 个词：放課後 与 夕日 并排');
      assert.equal(phone.meaning, 'none', '手机一行不显示释义');
      assert.equal(phone.meta, 'none', '手机一行不显示级别 / 笔记数');
      assert.notEqual(phone.reading, 'none', '手机保留读音');
      assert.match(phone.text, /夕日/);
      assert.match(phone.text, /ゆうひ/);
      assert.ok(!/夕阳（我的词库）/.test(phone.text), '手机上不显示释义文本');
      assert.equal(phone.wordColor, ORANGE, '手机上橙色命中仍然醒目');
      assert.equal(phone.dots, 1);
      assert.ok(phone.docOverflow <= 1, '手机词表不横向溢出');
      assert.ok(phone.bar.left >= -1 && phone.bar.right <= 391 && Math.abs(phone.bar.bottom - phone.vh) <= 1, '手机任务栏在屏内');
      assert.ok(Math.abs(phone.btnH - 38) <= 1, '手机任务栏按钮更紧凑');
      assert.equal(phone.filter.visible, false, '搜索展开时暂时隐藏选择栏（手机）');
      assert.equal(phone.filter.items, 2, '屏蔽内置时手机选择栏为 全部 / 我的N2生词');
      await shot('v13-vocab-14-phone.png');
      // 关掉搜索 → 选择栏在手机上重新显示：不超出屏幕、不与右上角搜索按钮重叠
      await closeSearchEsc();
      await page.locator('#lx-filter:not(.hidden)').waitFor({ state: 'visible' });
      const phoneFilter = await page.evaluate(() => {
        const f = document.querySelector('#lx-filter').getBoundingClientRect();
        const s = document.querySelector('#lx-top').getBoundingClientRect();
        const bar = document.querySelector('#lx-filter');
        return { left: f.left, right: f.right, top: f.top, bottom: f.bottom, searchLeft: s.left, searchBottom: s.bottom, items: bar.querySelectorAll('.lx-filter-btn').length, overflow: document.documentElement.scrollWidth - window.innerWidth };
      });
      assert.equal(phoneFilter.items, 2);
      assert.ok(phoneFilter.left >= 0 && phoneFilter.right <= 391, '手机选择栏不超出屏幕');
      assert.ok(phoneFilter.right <= phoneFilter.searchLeft + 1, '手机选择栏不与右上角搜索按钮重叠');
      assert.ok(phoneFilter.bottom <= phoneFilter.searchBottom + 1, '手机选择栏与搜索按钮同高');
      assert.ok(phoneFilter.overflow <= 1, '手机页面不因选择栏横向溢出');
      await shot('v13-vocab-21-phone-filter.png');

      // 手机上的相关笔记列表：两篇笔记卡片可读、不溢出；返回后回词表
      await rowOf('夕日').click();
      await page.locator('#lx-notes:not(.hidden)').waitFor({ state: 'visible' });
      await page.waitForTimeout(420);
      const phoneNotes = await page.evaluate(() => {
        const list = document.querySelector('#lx-notes-list');
        return {
          count: document.querySelectorAll('#lx-notes-list .lx-note').length,
          overflow: list.scrollWidth - list.clientWidth,
          docOverflow: document.documentElement.scrollWidth - window.innerWidth,
          sub: document.querySelector('#lx-notes-sub').innerText,
          thumbW: document.querySelector('#lx-notes-list .lx-note-thumb')?.getBoundingClientRect().width || 0,
        };
      });
      assert.equal(phoneNotes.count, 2);
      assert.ok(phoneNotes.overflow <= 1 && phoneNotes.docOverflow <= 1, '手机关联笔记列表不横向溢出');
      assert.equal(phoneNotes.sub, '2 篇相关笔记 · 来自 AI 笔记');
      assert.ok(phoneNotes.thumbW > 60 && phoneNotes.thumbW < 110, '手机缩略图更紧凑');
      await shot('v13-vocab-15-phone-notes.png');
      await page.click('#lx-notes-back');
      await page.locator('#lx-notes').waitFor({ state: 'hidden' });

      // 手机竖屏下的视频模式：回首页打开示例片段进入工作区；原有底部 Dock 位于任务栏上方（两条底栏不重叠）
      await backToVideo();
      await page.waitForTimeout(350);
      assert.equal(await page.evaluate(() => window.__frameLingo.state.view), 'landing', '词表模式回到首页');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth) <= 1, true, '手机首页不横向溢出');
      await page.click('#btn-demo');
      await waitState(() => { const fl = window.__frameLingo; return fl.state.view === 'workspace' && fl.state.duration > 5 && fl.player.video.readyState >= 2; }, 15000, 'demo loaded (phone)');
      await page.evaluate(async () => { await window.__frameLingo.player.pause(); });
      await page.waitForTimeout(550);
      const phoneWs = await page.evaluate(() => {
        const r = (sel) => { const el = document.querySelector(sel); if (!el) return null; const b = el.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, left: b.left, right: b.right }; };
        return {
          view: window.__frameLingo.state.view, mode: window.__frameLingo.state.appMode,
          dock: r('#dock'), bar: r('#task-bar'), ws: r('#workspace'), vh: window.innerHeight,
          dockVisible: Boolean(document.querySelector('#dock') && getComputedStyle(document.querySelector('#dock')).display !== 'none'),
          analyzeInDock: Boolean(document.querySelector('#dock')?.contains(document.querySelector('#btn-analyze'))),
          docOverflow: document.documentElement.scrollWidth - window.innerWidth,
          barVisible: Boolean(document.querySelector('#task-bar') && getComputedStyle(document.querySelector('#task-bar')).display !== 'none'),
        };
      });
      assert.equal(phoneWs.view, 'workspace');
      assert.equal(phoneWs.mode, 'video');
      assert.equal(phoneWs.barVisible, true);
      assert.equal(phoneWs.dockVisible, true, '竖屏工作区的 Dock 仍在');
      assert.equal(phoneWs.analyzeInDock, true, '解析球仍移入 Dock');
      assert.ok(phoneWs.dock.top >= 0 && phoneWs.dock.bottom <= phoneWs.bar.top + 1, `Dock 在任务栏上方（dock.bottom=${phoneWs.dock.bottom.toFixed(1)}, bar.top=${phoneWs.bar.top.toFixed(1)}）`);
      assert.ok(phoneWs.ws.bottom <= phoneWs.bar.top + 1, '工作区不压到任务栏');
      assert.ok(phoneWs.bar.bottom <= phoneWs.vh + 1, '任务栏在屏内');
      assert.ok(phoneWs.docOverflow <= 1, '手机工作区不横向溢出');
      await shot('v13-vocab-16-phone-workspace.png');

      // 回到桌面，重新启用内置词表，词表恢复完整
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.waitForTimeout(450);
      await openSettings();
      await page.click('#btn-open-lexicon');
      await page.locator('#modal-lexicon:not(.hidden)').waitFor({ state: 'visible' });
      await page.click('#builtin-lexicon-toggle');
      await waitState(() => document.querySelector('#builtin-lexicon-toggle')?.getAttribute('aria-checked') === 'true', 4000, 'builtin on');
      await page.keyboard.press('Escape');
      await hidden('#modal-lexicon');
      await page.keyboard.press('Escape');
      await hidden('#modal-settings');
      await enterLexicon();
      await waitState(() => window.__frameLingo.vocab.entries.length === 3568, 8000, 'builtin vocab restored');
      await waitState(() => document.querySelectorAll('#lx-filter .lx-filter-btn').length === 5, 5000, 'filter options restored');
      assert.equal(await page.locator('#lx-filter .lx-filter-btn.is-active').getAttribute('data-lx-list'), 'all', '重新进入词表默认展示全部');
      await page.waitForTimeout(300);
    });

    // ============================================================
    await step('V9 笔记增删与词表实时同步：删除一篇含「夕日」的笔记后，相关笔记与橙色命中立即更新', async () => {
      // 定位 夕日 → 两篇相关笔记
      await openSearch();
      await searchFor('夕日');
      await waitState(() => document.querySelector('#lx-spacer .lx-row.is-found')?.innerText.includes('夕日'), 6000, 'found 夕日 (sync)');
      await foundRow().click();
      await page.locator('#lx-notes:not(.hidden)').waitFor({ state: 'visible' });
      await page.waitForTimeout(300);
      assert.equal(await page.locator('#lx-notes-list .lx-note').count(), 2);
      // 打开第 1 篇（N2 笔记，记录 夕日 / 近い / 帰りたくない），直接删除
      const before = await noteMeta();
      const n2Title = before.find((n) => n.vocab.includes('近い'))?.title;
      const target = page.locator('#lx-notes-list .lx-note', { hasText: n2Title }).first();
      await target.click();
      await waitState(() => window.__frameLingo.notes.isEditorOpen(), 8000, 'editor open for delete');
      assert.equal(await page.inputValue('#ne-title'), n2Title);
      await page.click('#ne-delete');
      await visible('#modal-confirm');
      await page.click('#confirm-ok');
      await waitState(() => !window.__frameLingo.notes.isEditorOpen() && window.__frameLingo.notes.notes.length === 1, 8000, 'note deleted');
      await hidden('#modal-confirm');
      // 相关笔记面板立即更新：1 篇；仍停留在词表模式的相关笔记列表
      await waitState(() => document.querySelectorAll('#lx-notes-list .lx-note').length === 1, 5000, 'notes list refreshed');
      assert.equal(await page.locator('#lx-notes-sub').innerText(), '1 篇相关笔记 · 来自 AI 笔记');
      const remainTitle = await page.locator('#lx-notes-list .lx-note-title').innerText();
      assert.notEqual(remainTitle, n2Title);
      assert.match(await page.locator('#lx-notes-list .lx-note').innerText(), /示例片段/);
      assert.equal(await page.evaluate(() => window.__frameLingo.state.appMode), 'lexicon');
      // 命中索引同步：夕日 只剩 1 篇；只出现在被删笔记里的「近い」不再命中
      const hits = await page.evaluate(() => {
        const vv = window.__frameLingo.vocab;
        return { sun: vv.hitIndex.get('夕日')?.length || 0, near: vv.hitIndex.has('近い'), rest: Object.fromEntries(Array.from(vv.hitIndex.entries()).map(([k, l]) => [k, l.length])) };
      });
      assert.equal(hits.sun, 1);
      assert.equal(hits.near, false, '只出现在已删笔记里的词汇不再命中');
      assert.equal(hits.rest['帰りたくない'], 1);
      // 返回词表：夕日 行显示 笔记 · 1
      await page.click('#lx-notes-back');
      await page.locator('#lx-notes').waitFor({ state: 'hidden' });
      await page.waitForTimeout(200);
      const sunRow = await rowOf('夕日').evaluate((el) => ({ cls: el.className, meta: el.querySelector('.lx-meta').innerText, color: getComputedStyle(el.querySelector('.lx-word')).color }));
      assert.match(sunRow.cls, /is-hit/);
      assert.equal(sunRow.meta, '笔记 · 1', '橙色词的相关笔记数实时变为 1');
      assert.equal(sunRow.color, ORANGE);
      await shot('v13-vocab-17-after-delete-sync.png');
      // 搜索「近い」：已不在词表（内置词表里本来就没有它，之前只作为自定义命中橙色显示）
      // 返回相关笔记时搜索框仍保持打开，这里直接复用；若已关闭则重新展开
      if (!(await page.locator('#lx-search-bar').isVisible())) await openSearch();
      await clearToasts();
      await searchFor('近い');
      await waitState(() => /词表里没有找到「近い」/.test(document.querySelector('#lx-search-msg')?.innerText || ''), 3000, '近い missing');
      await closeSearchEsc();
      await backToVideo();
    });

    // ============================================================
    await step('V10 运行期无脚本错误', async () => {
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
  console.log(`\n  词表模式 / 知识库命中测试完成：${passed} 通过，${failed} 失败，总耗时 ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
  console.log('  截图目录：' + SHOT_DIR);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('\n词表模式 / 知识库命中测试失败：', err);
  process.exit(1);
});
