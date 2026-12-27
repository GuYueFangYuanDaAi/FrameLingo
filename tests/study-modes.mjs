// 学习模式测试：通用 / 日语 N2 / 英语四六级（设置内切换、共享提示词、内置高频词表命中、
// 考级词汇卡与考级笔记、语言不匹配回退通用、模型未按考级格式输出时的回退）。
// 运行：npm run test:modes（也包含在 npm test 里）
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
  normalizeStudyMode, studyModeLabel, collectWordHits, effectiveModeForKey,
  buildAnalysisPrompts, GENERAL_MAX_TOKENS, EXAM_MAX_TOKENS, STUDY_MODE_LIST,
} from '../public/js/study-modes.js';
import { N2_WORDS, CET4_WORDS, CET6_WORDS } from '../public/js/exam-wordlists.js';
import {
  DEFAULT_SETTINGS, PROVIDERS, normalizeSettings, normalizeAnalysis, analysisToMarkdown, buildInitialTags,
  isOpenCodeGo, friendlyAIError, TOKEN_MODES, TOKEN_MODE_LIST, normalizeTokenMode, computeShotSize, FRAME_MAX_EDGE,
} from '../public/js/ai.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SHOT_DIR = path.join(ROOT, 'tests', 'screenshots');
const DEMO_VIDEO = path.join(ROOT, 'public', 'demo', 'demo.webm');
const DEMO_SRT = path.join(ROOT, 'public', 'demo', 'demo.srt');
const TMP_DIR = path.join(os.tmpdir(), 'framelingo-modes');
const EN_SRT = path.join(TMP_DIR, 'exam-en.srt');
const EN_SRT_TEXT = `1
00:00:00,000 --> 00:00:02,500
We should cherish every opportunity and implement the plan.

2
00:00:02,600 --> 00:00:05,000
I never thought I'd appreciate this place so much.
`;

const JA_PROMPT_MARK = '【考级模式：日语 N2】';
const CET_PROMPT_MARK = '【考级模式：英语四六级】';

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

async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  fs.mkdirSync(TMP_DIR, { recursive: true });
  fs.writeFileSync(EN_SRT, EN_SRT_TEXT, 'utf8');
  assert.ok(fs.existsSync(DEMO_VIDEO), '缺少 public/demo/demo.webm，请先执行 npm run demo:build');
  assert.ok(fs.existsSync(DEMO_SRT), '缺少 public/demo/demo.srt');

  const mock = await startMockAI({ delayMs: 160 });
  const port = await freePort();
  const app = await startAppServer(port);
  const pw = await importPlaywright();
  const browser = await pw.chromium.launch({
    executablePath: findChromium(), headless: true,
    args: ['--autoplay-policy=no-user-gesture-required', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--hide-scrollbars'],
  });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, locale: 'zh-CN',
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const pageErrors = [];
  const consoleErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err));
  page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });

  let currentStep = '';
  const step = async (name, fn) => {
    currentStep = name;
    const t0 = Date.now();
    try {
      await fn();
      results.push({ name, ok: true, ms: Date.now() - t0 });
      console.log(`  \x1b[32m✓\x1b[0m ${name} \x1b[90m(${Date.now() - t0}ms)\x1b[0m`);
    } catch (err) {
      results.push({ name, ok: false, ms: Date.now() - t0, err });
      console.log(`  \x1b[31m✗\x1b[0m ${name}`);
      try { await page.screenshot({ path: path.join(SHOT_DIR, '_modes_failure.png') }); } catch { /* noop */ }
      throw err;
    }
  };
  const shot = (name) => page.screenshot({ path: path.join(SHOT_DIR, name) });
  const state = () => page.evaluate(() => {
    const fl = window.__frameLingo;
    const s = fl.state;
    return {
      view: s.view, subName: s.subName, cues: s.cues.length, activeCue: s.activeCueIndex, tab: s.tab,
      settings: s.settings, aiStatus: s.ai.status, aiMode: s.ai.mode, aiTime: s.ai.time,
      analysis: s.ai.analysis ? {
        study: s.ai.analysis.study,
        vocab: s.ai.analysis.vocabulary.map((v) => ({
          word: v.word, level: v.level, collocations: v.collocations, confusables: v.confusables, examTip: v.examTip,
        })),
      } : null,
      notes: fl.notes.notes.map((n) => ({ title: n.title, content: n.content, tags: n.tags })),
    };
  });
  const waitState = (fn, timeout = 10000, label = 'state') => page.waitForFunction(fn, null, { timeout }).catch((err) => {
    throw new Error(`等待条件超时（${label}）：${err.message.split('\n')[0]}`);
  });
  const until = async (fn, label = 'condition', timeout = 10000) => {
    const t0 = Date.now();
    for (;;) {
      let v = false;
      try { v = await fn(); } catch { v = false; }
      if (v) return v;
      if (Date.now() - t0 > timeout) throw new Error(`等待条件超时（${label}）`);
      await new Promise((r) => setTimeout(r, 80));
    }
  };
  const analyzeReqs = () => mock.state.requests.filter((r) => r.kind === 'analyze');
  const openSettings = async () => {
    await page.click('#btn-settings-top');
    await page.locator('#modal-settings:not(.hidden)').waitFor({ state: 'visible' });
  };
  const saveSettings = async () => {
    await page.click('#btn-save-settings');
    await page.locator('#modal-settings').waitFor({ state: 'hidden' });
  };
  const ensureDemoPaused = async () => {
    await page.click('#btn-demo');
    await waitState(() => { const fl = window.__frameLingo; return fl.state.view === 'workspace' && fl.state.duration > 5 && fl.state.cues.length === 4 && fl.player.video.readyState >= 2; }, 15000, 'demo loaded');
    await page.evaluate(async () => { await window.__frameLingo.player.pause(); await window.__frameLingo.player.seekTo(0.95); });
    await waitState(() => window.__frameLingo.state.activeCueIndex === 0, 4000, 'cue 0 active');
  };
  const scrollAiToExam = async () => {
    await page.evaluate(() => {
      document.querySelector('#toasts')?.replaceChildren();
      const sc = document.querySelector('#ai-panel .ai-scroll');
      const sec = document.querySelector('#ai-panel .exam-section');
      if (sc && sec) sc.scrollTop += sec.getBoundingClientRect().top - sc.getBoundingClientRect().top - 64;
    });
    await page.waitForTimeout(260);
  };
  const runAnalyzeAndWait = async () => {
    const before = analyzeReqs().length;
    await page.keyboard.press('a');
    await until(() => analyzeReqs().length > before, 'new analyze request');
    await waitState(() => window.__frameLingo.state.ai.status === 'done', 12000, 'analysis done');
    return analyzeReqs().at(-1);
  };

  let s = null;

  try {
    // ============================================================
    await step('S1 模块：三模式、内置词表、词表命中、语言不匹配回退、提示词与输出上限', async () => {
      assert.equal(DEFAULT_SETTINGS.mode, 'general');
      assert.equal(normalizeSettings({}).mode, 'general');
      assert.equal(normalizeSettings({ mode: 'cet' }).mode, 'cet');
      assert.equal(normalizeSettings({ mode: 'n2' }).mode, 'n2');
      assert.equal(normalizeSettings({ mode: 'weird' }).mode, 'general');
      assert.equal(normalizeStudyMode(undefined), 'general');
      assert.equal(normalizeStudyMode('N2'), 'general');
      assert.equal(studyModeLabel('n2'), '日语 N2');
      assert.equal(studyModeLabel('cet'), '英语四六级');
      assert.equal(studyModeLabel('general'), '通用');
      assert.deepEqual(STUDY_MODE_LIST.map((m) => [m.id, m.label]), [['general', '通用'], ['n2', '日语 N2'], ['cet', '英语四六级']]);
      assert.equal(GENERAL_MAX_TOKENS, 2600);
      assert.equal(EXAM_MAX_TOKENS, 3600);

      // OpenCode Go 预设与识别规则
      const goPreset = PROVIDERS['opencode-go'];
      assert.ok(goPreset, '新增 OpenCode Go 厂商预设');
      assert.equal(goPreset.protocol, 'openai');
      assert.equal(goPreset.baseUrl, 'https://opencode.ai/inference/go/openai/v1');
      assert.equal(goPreset.defaultModel, 'hy4-flash');
      assert.ok(goPreset.models.includes('hy4-flash'), '默认模型是最便宜的识图模型 hy4-flash');
      assert.equal(isOpenCodeGo({ provider: 'opencode-go' }), true);
      assert.equal(isOpenCodeGo({ provider: 'custom', baseUrl: 'https://opencode.ai/inference/go/openai/v1' }), true, '手填 OpenCode Go 地址也能识别');
      assert.equal(isOpenCodeGo({ provider: 'custom', baseUrl: 'https://opencode.ai/zen/go/v1' }), true, '兼容旧 zen/go 地址');
      assert.equal(isOpenCodeGo({ provider: 'deepseek', baseUrl: 'https://api.deepseek.com' }), false);
      assert.equal(isOpenCodeGo(null), false);
      const goNorm = normalizeSettings({ provider: 'opencode-go', protocol: 'anthropic', apiKey: 'oc_sk_x', baseUrl: goPreset.baseUrl, model: 'hy4-flash' });
      assert.equal(goNorm.provider, 'opencode-go');
      assert.equal(goNorm.protocol, 'openai', 'OpenCode Go 预设固定为 Chat Completions');
      assert.match(friendlyAIError({ message: 'HTTP 403', status: 403, detail: 'EntitlementError' }, { provider: 'opencode-go' }), /Go \/ Go Plus \/ Go Teams 订阅/);
      assert.match(friendlyAIError({ message: 'HTTP 429', status: 429 }, { provider: 'opencode-go' }), /额度/);
      assert.match(friendlyAIError({ message: 'HTTP 400 model_coming_soon', status: 400 }, { provider: 'opencode-go' }), /暂时不可用/);

      // 省 Token：发送模式与缩图尺寸（按短边缩小、不裁边、不放大；不提供 1080p 档）
      assert.equal(DEFAULT_SETTINGS.tokenMode, 'standard');
      assert.equal(normalizeTokenMode(undefined), 'standard');
      assert.equal(normalizeTokenMode('720p'), '720p');
      assert.equal(normalizeTokenMode('480p'), '480p');
      assert.equal(normalizeTokenMode('text'), 'text');
      assert.equal(normalizeTokenMode('1080p'), 'standard', '不提供 1080p 档');
      assert.deepEqual(TOKEN_MODE_LIST.map((m) => m.id), ['standard', '720p', '480p', 'text']);
      assert.equal(TOKEN_MODES['720p'].shortEdge, 720);
      assert.equal(TOKEN_MODES['480p'].shortEdge, 480);
      assert.equal(TOKEN_MODES.text.textOnly, true);
      assert.equal(normalizeSettings({ tokenMode: '480p' }).tokenMode, '480p');
      assert.equal(normalizeSettings({ tokenMode: 'bad' }).tokenMode, 'standard');
      assert.equal(FRAME_MAX_EDGE, 1600);
      assert.deepEqual(computeShotSize(1920, 1080, 'standard'), { width: 1600, height: 900, scaled: true });
      assert.deepEqual(computeShotSize(1280, 720, 'standard'), { width: 1280, height: 720, scaled: false }, '标准档不放大');
      assert.deepEqual(computeShotSize(1920, 1080, '720p'), { width: 1280, height: 720, scaled: true });
      assert.deepEqual(computeShotSize(1920, 1080, '480p'), { width: 854, height: 480, scaled: true });
      assert.deepEqual(computeShotSize(1080, 1920, '720p'), { width: 720, height: 1280, scaled: true }, '竖屏按短边缩');
      assert.deepEqual(computeShotSize(1080, 1920, '480p'), { width: 480, height: 854, scaled: true });
      assert.deepEqual(computeShotSize(1440, 1080, '720p'), { width: 960, height: 720, scaled: true }, '4:3 按短边缩');
      assert.deepEqual(computeShotSize(640, 480, '480p'), { width: 640, height: 480, scaled: false }, '源图更小不放大');
      assert.deepEqual(computeShotSize(3840, 2160, '720p'), { width: 1280, height: 720, scaled: true });
      assert.deepEqual(computeShotSize(1280, 720, '480p'), { width: 854, height: 480, scaled: true });

      // 内置精简高频词表
      assert.equal(N2_WORDS.length, 1565);
      assert.equal(CET4_WORDS.length, 1200);
      assert.equal(CET6_WORDS.length, 800);
      assert.ok(N2_WORDS.every((e) => Array.isArray(e) && e.length === 2 && e[0] && e[1]), 'N2 词表为 [word, reading]');
      const n2Hits = collectWordHits('n2', '周辺の状況を詳しく説明してください。');
      assert.ok(n2Hits.some((h) => h.word === '周辺' && h.reading === 'しゅうへん'), 'N2 词表命中 周辺（しゅうへん）');
      const cetHits = collectWordHits('cet', 'We should cherish every opportunity and implement the plan.');
      assert.ok(cetHits.some((h) => h.word === 'cherish' && h.level === 'cet4'), 'CET 词表命中 cherish〔四级核心〕');
      assert.ok(cetHits.some((h) => h.word === 'implement' && h.level === 'cet4'), 'CET 词表命中 implement〔四级核心〕');
      assert.deepEqual(collectWordHits('general', '周辺の状況 cherish'), []);

      // 语言不匹配 → 通用
      assert.equal(effectiveModeForKey('general', 'Any text'), 'general');
      assert.equal(effectiveModeForKey('n2', 'ねえ、見て。夕日がこんなに近いよ。'), 'n2');
      assert.equal(effectiveModeForKey('n2', 'We should cherish every opportunity.'), 'general');
      assert.equal(effectiveModeForKey('n2', '今天天气很好'), 'n2', '汉字文本可能是日语，交给模型看画面判断并回退');
      assert.equal(effectiveModeForKey('n2', ''), 'n2', '没有字幕时保留考级提示词，由模型按画面回退');
      assert.equal(effectiveModeForKey('cet', 'We should cherish every opportunity.'), 'cet');
      assert.equal(effectiveModeForKey('cet', 'ねえ、見て。夕日がこんなに近いよ。'), 'general');
      assert.equal(effectiveModeForKey('cet', '今天天气很好。'), 'general');
      assert.equal(effectiveModeForKey('cet', ''), 'cet');

      // 通用提示词：保持原结构（不含 study），输出上限 2600
      const general = buildAnalysisPrompts({ langName: '简体中文', extraPrompt: '', subtitle: 'ねえ、見て。', mode: 'general' });
      assert.equal(general.mode, 'general');
      assert.equal(general.input, 'image');
      assert.equal(general.maxTokens, 2600);
      assert.ok(!general.system.includes('考级模式'));
      assert.ok(!general.system.includes('纯文字'), '带图提示词保持原样');
      assert.ok(!general.user.includes('考级模式'));
      assert.ok(!general.user.includes('"study"'), '通用模式的 JSON 结构里没有 study 字段');
      assert.ok(!general.user.includes('内置高频词表'));

      // 纯文字（不上传截图）：通用 / 考级两种模式，附带前后句上下文参考
      const generalText = buildAnalysisPrompts({
        langName: '简体中文', extraPrompt: '', subtitle: 'ねえ、見て。夕日がこんなに近いよ。', mode: 'general',
        hasImage: false, context: '下一句：今日だけは、帰りたくないな。',
      });
      assert.equal(generalText.input, 'text');
      assert.equal(generalText.hasImage, false);
      assert.equal(generalText.mode, 'general');
      assert.equal(generalText.maxTokens, 2600);
      assert.ok(generalText.system.includes('【输入方式：纯文字，未上传截图】'));
      assert.ok(!generalText.system.includes('用户会发来一帧视频画面截图'), '纯文字 system 不再说会发截图');
      assert.ok(generalText.user.includes('【当前台词文本（纯文字模式，本轮要讲解的台词）】'));
      assert.ok(generalText.user.includes('夕日がこんなに近いよ'));
      assert.ok(generalText.user.includes('【上下文参考'));
      assert.ok(generalText.user.includes('下一句：今日だけは、帰りたくないな。'));
      assert.ok(generalText.user.includes('不要描述画面'));
      assert.ok(!generalText.user.includes('画面中清晰可读的台词'), '纯文字 user 不再要求读画面');
      assert.ok(generalText.user.includes('"vocabulary"') && !generalText.user.includes('"study"'));

      const n2Text = buildAnalysisPrompts({
        langName: '简体中文', extraPrompt: '', subtitle: '周辺の状況を詳しく説明してください。', mode: 'n2',
        hasImage: false, context: '上一句：テスト',
      });
      assert.equal(n2Text.input, 'text');
      assert.equal(n2Text.mode, 'n2');
      assert.equal(n2Text.maxTokens, 3600);
      assert.ok(n2Text.system.includes(JA_PROMPT_MARK));
      assert.ok(n2Text.system.includes('【输入方式：纯文字，未上传截图】'));
      assert.ok(n2Text.system.includes('纯文字模式下：所有词都必须来自所给台词文本'));
      assert.ok(n2Text.user.includes('周辺（しゅうへん）'));
      assert.ok(n2Text.user.includes('当前为「日语 N2」考级模式（纯文字输入：没有截图，只有台词文本）'));
      assert.ok(n2Text.user.includes('【当前台词文本（纯文字模式，本轮要讲解的台词）】'));
      assert.ok(n2Text.user.includes('【上下文参考'));
      assert.ok(n2Text.user.includes('上一句：テスト'));
      assert.ok(n2Text.user.includes('"detail"') && n2Text.user.includes('"exam_tip"') && n2Text.user.includes('"study"'));
      assert.ok(!n2Text.user.includes('画面中清晰可读的台词'), '纯文字考级 user 不再要求读画面');

      const cetText = buildAnalysisPrompts({
        langName: '简体中文', extraPrompt: '', subtitle: 'We should cherish every opportunity.', mode: 'cet', hasImage: false,
      });
      assert.equal(cetText.mode, 'cet');
      assert.equal(cetText.input, 'text');
      assert.ok(cetText.system.includes(CET_PROMPT_MARK));
      assert.ok(cetText.user.includes('cherish〔四级核心〕'));
      assert.ok(cetText.user.includes('纯文字输入'));

      // 日语 N2：提示词带模式标记、词表命中与考级字段；字幕为英语时服务端直接回退通用
      const n2 = buildAnalysisPrompts({ langName: '简体中文', extraPrompt: '重点讲语气', subtitle: '周辺の状況を詳しく説明してください。', mode: 'n2' });
      assert.equal(n2.requested, 'n2');
      assert.equal(n2.mode, 'n2');
      assert.equal(n2.maxTokens, 3600);
      assert.ok(n2.system.includes(JA_PROMPT_MARK));
      assert.ok(n2.system.includes('用户的额外要求：重点讲语气'));
      assert.ok(n2.user.includes('【内置高频词表命中（日语 N2）'));
      assert.ok(n2.user.includes('周辺（しゅうへん）'));
      assert.ok(n2.user.includes('"detail"') && n2.user.includes('"exam_tip"') && n2.user.includes('"study"'));
      assert.ok(n2.user.includes('语言不匹配') || n2.system.includes('不是日语'));
      const n2Mismatch = buildAnalysisPrompts({ langName: '简体中文', extraPrompt: '', subtitle: 'We should cherish every opportunity.', mode: 'n2' });
      assert.equal(n2Mismatch.requested, 'n2');
      assert.equal(n2Mismatch.mode, 'general');
      assert.equal(n2Mismatch.maxTokens, 2600);
      assert.ok(!n2Mismatch.system.includes('考级模式') && !n2Mismatch.user.includes('考级模式'));

      // 英语四六级：提示词带 CET 标记与四级/六级命中
      const cet = buildAnalysisPrompts({ langName: '简体中文', extraPrompt: '', subtitle: 'We should cherish every opportunity and implement the plan.', mode: 'cet' });
      assert.equal(cet.mode, 'cet');
      assert.equal(cet.maxTokens, 3600);
      assert.ok(cet.system.includes(CET_PROMPT_MARK));
      assert.ok(cet.user.includes('【内置高频词表命中（英语四六级）'));
      assert.ok(cet.user.includes('cherish〔四级核心〕'));
      assert.ok(cet.user.includes('implement〔四级核心〕'));
      const cetMismatch = buildAnalysisPrompts({ langName: '简体中文', extraPrompt: '', subtitle: 'ねえ、見て。夕日がこんなに近いよ。', mode: 'cet' });
      assert.equal(cetMismatch.mode, 'general');
      assert.equal(cetMismatch.maxTokens, 2600);

      // 结果规整：study 缺失 / 空 → 通用；模型给出考级字段 → 考级；只有字段无 study.mode 时按级别推断
      const n2Payload = {
        language: '日语', language_code: 'ja', dialogue: [{ original: 'ねえ、見て。', translation: '喂，你看。' }],
        vocabulary: [{ word: '夕日', reading: 'ゆうひ', pos: '名词', level: 'N2 核心', meaning: '夕阳', detail: '详解', collocations: ['夕日が沈む'], confusables: ['夕焼け'], exam_tip: '考点', example: '例句', example_translation: '译文' }],
        study: { mode: 'n2', summary: '本句 N2 考级词 1 个' },
      };
      const normN2 = normalizeAnalysis({ raw: JSON.stringify(n2Payload), parsed: n2Payload, model: 'm' }, {});
      assert.equal(normN2.study.mode, 'n2');
      assert.deepEqual(normN2.vocabulary[0].collocations, ['夕日が沈む']);
      assert.equal(normN2.vocabulary[0].examTip, '考点');
      const inferred = { ...n2Payload, study: { mode: '' } };
      assert.equal(normalizeAnalysis({ raw: JSON.stringify(inferred), parsed: inferred, model: 'm' }, {}).study.mode, 'n2', 'study 缺失时按级别推断');
      const generalPayload = { language: '日语', dialogue: [{ original: 'ねえ', translation: '喂' }], vocabulary: [{ word: '夕日', reading: 'ゆうひ', pos: '名词', meaning: '夕阳', note: '备注' }], study: { mode: '', summary: '', note: '' } };
      const normGeneral = normalizeAnalysis({ raw: JSON.stringify(generalPayload), parsed: generalPayload, model: 'm' }, {});
      assert.equal(normGeneral.study.mode, '', '没有考级字段时 study.mode 为空');
      // 考级结果的 Markdown 与初始标签
      const md = analysisToMarkdown(normN2, {});
      assert.ok(md.includes('## 考级词汇（日语 N2）'));
      assert.ok(md.includes('### 夕日（ゆうひ） · N2 核心 · 名词'));
      assert.ok(md.includes('- **考级详解**：详解'));
      assert.ok(!md.includes('## 生词与表达'));
      assert.ok(analysisToMarkdown(normGeneral, {}).includes('## 生词与表达'));
      assert.deepEqual(buildInitialTags(normN2), ['日语', '考级词汇', 'N2']);
      const cetNorm = normalizeAnalysis({ raw: JSON.stringify({ ...n2Payload, study: { mode: 'cet', summary: 'x' }, vocabulary: [{ ...n2Payload.vocabulary[0], level: '六级核心' }] }), parsed: { ...n2Payload, study: { mode: 'cet', summary: 'x' }, vocabulary: [{ ...n2Payload.vocabulary[0], level: '六级核心' }] }, model: 'm' }, {});
      assert.deepEqual(buildInitialTags(cetNorm), ['日语', '考级词汇', '四六级']);
      assert.ok(analysisToMarkdown(cetNorm, {}).includes('## 考级词汇（英语四六级）'));
      assert.deepEqual(buildInitialTags(normGeneral), ['日语', '台词', '生词']);
    });

    // ============================================================
    await step('S2 学习模式只在模型设置弹窗里切换（三个选项），保存后写入设置与 localStorage', async () => {
      await page.goto(app.baseURL + '/', { waitUntil: 'networkidle' });
      await waitState(() => window.__frameLingo?.state?.view === 'landing', 10000, 'app init');
      // 模式选择器全页只有设置弹窗里一个，首页与工作区都没有切换入口
      assert.equal(await page.locator('#set-mode').count(), 1, '全页只有一个学习模式选择器');
      assert.equal(await page.locator('#landing #set-mode, #workspace #set-mode, #dock #set-mode').count(), 0);
      assert.equal(await page.locator('[data-study-mode], .mode-bar, .mode-switch, .mode-pill').count(), 0);
      await ensureDemoPaused();
      assert.equal(await page.locator('#workspace #set-mode').count(), 0);
      const wsText = await page.locator('#workspace').innerText();
      assert.ok(!/学习模式|日语 N2|英语四六级/.test(wsText), '工作区不应出现学习模式文字或模式栏');
      // 首页文案精简：干净的入口页
      await page.goto(app.baseURL + '/', { waitUntil: 'networkidle' });
      await waitState(() => window.__frameLingo?.state?.view === 'landing', 10000, 'landing fresh');
      assert.match(await page.locator('.hero-copy').innerText(), /把不懂的那一帧/);
      assert.equal(await page.locator('.hero-sub, .hero-points, .steps, .landing-foot, .btn-note, .eyebrow').count(), 0, '首页冗余引导文案已移除');
      await shot('mode-00-landing-clean.png');
      await ensureDemoPaused();

      // 打开模型设置：学习模式与讲解语言并排，当前协议单独一行；配置 Mock 并选「日语 N2」
      await openSettings();
      const opts = await page.locator('#set-mode option').evaluateAll((els) => els.map((o) => [o.value, o.textContent.trim()]));
      assert.deepEqual(opts, [['general', '通用'], ['n2', '日语 N2'], ['cet', '英语四六级']]);
      assert.equal(await page.inputValue('#set-mode'), 'general', '默认通用模式');
      // 用 DeepSeek 官方协议指向本机 Mock：请求里会显式带 max_tokens（2600 / 3600），便于验证输出上限
      await page.selectOption('#set-provider', 'deepseek');
      assert.equal(await page.inputValue('#set-protocol'), 'deepseek');
      await page.fill('#set-baseurl', mock.baseUrl);
      await page.fill('#set-apikey', 'sk-modes-test');
      await page.fill('#set-model', 'mock-vision');
      await page.selectOption('#set-lang', 'zh-CN');
      await page.fill('#set-extra', '');
      await page.selectOption('#set-mode', 'n2');
      assert.equal(await page.inputValue('#set-mode'), 'n2');
      // 精简后的设置弹窗：不再有每项下面的 helper 小字
      assert.equal(await page.locator('#modal-settings .form-field small').count(), 0, '设置表单不再有冗余小字说明');
      // 选中项与弹窗截图（学习模式位于「讲解语言」右侧）
      await page.locator('#set-mode').scrollIntoViewIfNeeded();
      await page.waitForTimeout(120);
      const langBox = await page.locator('#set-lang').boundingBox();
      const modeBox = await page.locator('#set-mode').boundingBox();
      assert.ok(Math.abs(langBox.y - modeBox.y) < 2 && modeBox.x > langBox.x, '学习模式与讲解语言并排');
      await shot('mode-04-settings.png');
      await saveSettings();
      s = await state();
      assert.equal(s.settings.mode, 'n2');
      let stored = await page.evaluate(() => JSON.parse(localStorage.getItem('fl.settings.v1') || '{}'));
      assert.equal(stored.mode, 'n2', '学习模式随设置写入 localStorage');
      assert.equal(stored.model, 'mock-vision');
      // 刷新后设置仍在，工作区仍没有模式切换入口
      await page.reload({ waitUntil: 'networkidle' });
      await waitState(() => window.__frameLingo?.state?.view === 'landing', 10000, 'reload init');
      assert.equal(await page.evaluate(() => window.__frameLingo.state.settings.mode), 'n2');
      await ensureDemoPaused();
      assert.equal(await page.locator('#workspace #set-mode').count(), 0);
      const idle = await page.locator('#ai-panel').innerText();
      assert.match(idle, /AI 解析当前画面/);
      assert.ok(!/学习模式|日语 N2|英语四六级/.test(idle), '空闲态不显示当前学习模式');
      await shot('mode-00b-workspace-idle.png');
    });

    // ============================================================
    await step('S3 日语 N2：请求带 N2 考级提示词、词表命中与 3600 上限；结果渲染考级词汇卡', async () => {
      const req = await runAnalyzeAndWait();
      assert.equal(req.model, 'mock-vision');
      assert.equal(req.promptMode, 'n2', 'system 应带 【考级模式：日语 N2】');
      assert.ok(req.system.includes(JA_PROMPT_MARK));
      assert.equal(req.maxTokens, 3600, '考级模式输出上限 3600');
      assert.ok(req.userText.includes('【内置高频词表命中（日语 N2）'), '提示词应包含内置高频词表命中');
      assert.ok(req.userText.includes('夕日（ゆうひ）'), '示例第 1 句应命中 夕日（ゆうひ）');
      assert.ok(req.userText.includes('当前字幕文本') && req.userText.includes('夕日がこんなに近いよ'));
      assert.ok(req.userText.includes('考级详解'));

      await page.locator('#ai-panel .ai-result .exam-card').first().waitFor({ state: 'visible' });
      assert.equal(await page.locator('#ai-panel .exam-section').count(), 1);
      assert.equal(await page.locator('#ai-panel .exam-card').count(), 3);
      assert.equal(await page.locator('#ai-panel .vocab-list, #ai-panel .vocab-item').count(), 0, '考级模式不再渲染普通生词列表');
      const headText = await page.locator('#ai-panel .exam-section .res-head').innerText();
      assert.match(headText, /考级词汇/);
      assert.match(headText, /JLPT N2/);
      assert.match(headText, /3 个/);
      assert.equal(await page.locator('#ai-panel .exam-summary').innerText(), '本句 N2 考级词 3 个：N2 核心 1 · N2 常见 1 · N3 基础复习 1');
      const cardTexts = await page.locator('#ai-panel .exam-card').allInnerTexts();
      const first = page.locator('#ai-panel .exam-card').first();
      assert.equal(await first.locator('.exam-word').innerText(), '夕日');
      assert.equal(await first.locator('.exam-word').getAttribute('lang'), 'ja');
      assert.equal(await first.locator('.exam-reading').innerText(), 'ゆうひ');
      assert.equal(await first.locator('.exam-level').innerText(), 'N2 核心');
      assert.ok(await first.locator('.exam-level').evaluate((el) => el.classList.contains('is-a')));
      assert.equal(await first.locator('.exam-pos').innerText(), '名词');
      assert.equal(await first.locator('.exam-meaning').innerText(), '夕阳');
      assert.match(await first.locator('.exam-detail').innerText(), /考级详解/);
      assert.match(await first.locator('.exam-detail').innerText(), /「夕日（ゆうひ）」指傍晚西沉的太阳/);
      const dts = await first.locator('.exam-meta dt').allInnerTexts();
      assert.deepEqual(dts, ['常用搭配', '近义 / 易混', '例句']);
      const metaText = await first.locator('.exam-meta').innerText();
      assert.match(metaText, /夕日が沈む；夕日に染まる/);
      assert.match(metaText, /夕焼け：侧重天空的晚霞；朝日：早晨的太阳/);
      assert.match(metaText, /山の向こうに夕日が沈んでいく。/);
      assert.match(metaText, /夕阳正沉向山的那一边。/);
      assert.match(await first.locator('.exam-tip').innerText(), /考点/);
      assert.match(await first.locator('.exam-tip').innerText(), /読解|读解|搭配对象/);
      assert.equal(await page.locator('#ai-panel .exam-card .say-btn').count(), 3, '考级词卡保留朗读按钮');
      const secondLevel = page.locator('#ai-panel .exam-card').nth(1).locator('.exam-level');
      assert.equal(await secondLevel.innerText(), 'N2 常见');
      assert.ok(await secondLevel.evaluate((el) => el.classList.contains('is-a')));
      const thirdLevel = page.locator('#ai-panel .exam-card').nth(2).locator('.exam-level');
      assert.equal(await thirdLevel.innerText(), 'N3 基础复习');
      assert.ok(await thirdLevel.evaluate((el) => el.classList.contains('is-c')), '基础复习用中性色徽标');
      assert.match(cardTexts[2], /帰りたくない/);
      assert.match(await page.locator('#ai-panel .frame-card .fm-label').innerText(), /已解析/);
      s = await state();
      assert.equal(s.aiMode, 'n2');
      assert.equal(s.analysis.study.mode, 'n2');
      assert.equal(s.analysis.vocab[0].word, '夕日');
      assert.deepEqual(s.analysis.vocab[0].collocations, ['夕日が沈む', '夕日に染まる']);
      assert.equal(s.analysis.vocab[0].examTip, '「夕日」与「夕焼け」的搭配对象不同，读解题常考。');
      // 结果区同样不出现模式切换入口
      assert.equal(await page.locator('#workspace #set-mode').count(), 0);
      assert.ok(!/学习模式/.test(await page.locator('#workspace').innerText()));
      // 滚动到考级词汇卡并清掉浮层提示，截取干净的考级结果图
      await scrollAiToExam();
      await shot('mode-01-n2-result.png');
    });

    // ============================================================
    await step('S4 日语 N2 解析生成笔记：Markdown 含考级结构，标签带 N2，预览可读', async () => {
      await page.click('#ai-panel [data-action="generate-note"]');
      await page.locator('#modal-note:not(.hidden)').waitFor({ state: 'visible' });
      await waitState(() => window.__frameLingo.notes.isEditorOpen(), 5000, 'editor open');
      await page.waitForTimeout(320);
      assert.equal(await page.locator('#ne-content-mode button[data-mode="preview"]').evaluate((el) => el.classList.contains('active')), true, '生成后打开默认预览模式');
      assert.equal(await page.locator('#ne-content').isVisible(), false, '默认预览时正文编辑框隐藏');
      assert.equal(await page.inputValue('#ne-title'), 'ねえ、見て。夕日がこんなに近いよ。');
      assert.equal(await page.inputValue('#ne-tags'), '日语, 考级词汇, N2');
      const content = await page.inputValue('#ne-content');
      assert.match(content, /## 考级词汇（日语 N2）/);
      assert.match(content, /> 本句 N2 考级词 3 个：N2 核心 1 · N2 常见 1 · N3 基础复习 1/);
      assert.match(content, /### 夕日（ゆうひ） · N2 核心 · 名词/);
      assert.match(content, /- \*\*本句含义\*\*：夕阳/);
      assert.match(content, /- \*\*考级详解\*\*：「夕日（ゆうひ）」指傍晚西沉的太阳/);
      assert.match(content, /- \*\*常用搭配\*\*：夕日が沈む；夕日に染まる/);
      assert.match(content, /- \*\*近义 \/ 易混\*\*：夕焼け：侧重天空的晚霞；朝日：早晨的太阳/);
      assert.match(content, /- \*\*考点\*\*：「夕日」与「夕焼け」的搭配对象不同/);
      assert.match(content, /- \*\*例句\*\*：山の向こうに夕日が沈んでいく。（夕阳正沉向山的那一边。）/);
      assert.ok(!content.includes('## 生词与表达'), '考级笔记不写通用生词标题');
      assert.ok(!content.includes('### 生词'), '考级笔记不写通用生词标题');
      // 预览模式能正常渲染标题与结构
      await page.click('#ne-content-mode button[data-mode="preview"]');
      await page.locator('#ne-content-preview').waitFor({ state: 'visible' });
      const preview = await page.locator('#ne-content-preview').innerText();
      assert.match(preview, /考级词汇（日语 N2）/);
      assert.match(preview, /考级详解/);
      assert.match(preview, /夕日が沈む/);
      assert.equal(await page.locator('#ne-content-preview h4').count() >= 3, true, '考级词条在 Markdown 预览里渲染为小标题');
      await page.evaluate(() => {
        document.querySelector('#toasts')?.replaceChildren();
        const pv = document.querySelector('#ne-content-preview');
        const h = [...pv.querySelectorAll('h3, h4')].find((el) => /考级词汇/.test(el.textContent));
        if (h) pv.scrollTop += h.getBoundingClientRect().top - pv.getBoundingClientRect().top - 10;
      });
      await page.waitForTimeout(200);
      await shot('mode-02-n2-note.png');
      await page.click('#ne-content-mode button[data-mode="edit"]');
      await page.locator('#ne-save').scrollIntoViewIfNeeded();
      await page.click('#ne-save');
      await waitState(() => !window.__frameLingo.notes.isEditorOpen(), 6000, 'editor closed');
      s = await state();
      assert.equal(s.notes.length, 1);
      assert.deepEqual(s.notes[0].tags, ['日语', '考级词汇', 'N2']);
      assert.match(s.notes[0].content, /## 考级词汇（日语 N2）/);
      assert.match(await page.locator('#toasts').innerText(), /笔记已保存/);
    });

    // ============================================================
    await step('S5 英语四六级 + 英语字幕：CET 提示词与命中，考级词汇卡（含音标 / 四级 / 六级徽标）', async () => {
      await page.click('#tab-btn-ai');
      await openSettings();
      await page.selectOption('#set-mode', 'cet');
      await saveSettings();
      assert.equal((await state()).settings.mode, 'cet');
      // 给当前视频换一份英语外挂字幕
      await page.setInputFiles('#input-subs', EN_SRT);
      await waitState(() => window.__frameLingo.state.subName === 'exam-en.srt' && window.__frameLingo.state.cues.length === 2, 5000, 'EN subtitle loaded');
      await page.evaluate(async () => { await window.__frameLingo.player.seekTo(0.95); });
      await waitState(() => /cherish every opportunity/.test(document.querySelector('#subtitle-overlay')?.innerText || ''), 4000, 'EN cue overlay');
      const req = await runAnalyzeAndWait();
      assert.equal(req.promptMode, 'cet', 'system 应带 【考级模式：英语四六级】');
      assert.ok(req.system.includes(CET_PROMPT_MARK));
      assert.equal(req.maxTokens, 3600);
      assert.ok(req.userText.includes('【内置高频词表命中（英语四六级）'));
      assert.ok(req.userText.includes('cherish〔四级核心〕'));
      assert.ok(req.userText.includes('implement〔四级核心〕'));
      assert.ok(req.userText.includes('We should cherish every opportunity and implement the plan.'));
      assert.ok(req.userText.includes('音标'));

      await page.locator('#ai-panel .ai-result .exam-card').first().waitFor({ state: 'visible' });
      assert.equal(await page.locator('#ai-panel .exam-card').count(), 3);
      assert.equal(await page.locator('#ai-panel .vocab-list, #ai-panel .vocab-item').count(), 0);
      const headText = await page.locator('#ai-panel .exam-section .res-head').innerText();
      assert.match(headText, /考级词汇/);
      assert.match(headText, /CET 4 · 6/);
      assert.match(headText, /3 个/);
      assert.equal(await page.locator('#ai-panel .exam-summary').innerText(), '本句四六级考级词 3 个：四级核心 2 · 六级核心 1');
      const first = page.locator('#ai-panel .exam-card').first();
      assert.equal(await first.locator('.exam-word').innerText(), 'appreciate');
      assert.equal(await first.locator('.exam-word').getAttribute('lang'), 'en');
      assert.equal(await first.locator('.exam-reading').innerText(), '/əˈpriːʃieɪt/');
      assert.equal(await first.locator('.exam-level').innerText(), '四级核心');
      assert.ok(await first.locator('.exam-level').evaluate((el) => el.classList.contains('is-a')));
      assert.equal(await first.locator('.exam-pos').innerText(), 'v.');
      assert.equal(await first.locator('.exam-meaning').innerText(), '珍惜；感激；欣赏');
      assert.match(await first.locator('.exam-detail').innerText(), /词根 preci/);
      const dts = await first.locator('.exam-meta dt').allInnerTexts();
      assert.deepEqual(dts, ['常用搭配', '近义 / 易混', '例句']);
      assert.match(await first.locator('.exam-meta').innerText(), /appreciate your help/);
      assert.match(await first.locator('.exam-meta').innerText(), /I really appreciate your taking the time to help me\./);
      assert.match(await first.locator('.exam-tip').innerText(), /I would appreciate it if/);
      const second = page.locator('#ai-panel .exam-card').nth(1);
      assert.equal(await second.locator('.exam-word').innerText(), 'cherish');
      assert.equal(await second.locator('.exam-reading').innerText(), '/ˈtʃerɪʃ/');
      assert.equal(await second.locator('.exam-level').innerText(), '六级核心');
      assert.ok(await second.locator('.exam-level').evaluate((el) => el.classList.contains('is-b')));
      const third = page.locator('#ai-panel .exam-card').nth(2);
      assert.equal(await third.locator('.exam-word').innerText(), 'opportunity');
      assert.equal(await third.locator('.exam-level').innerText(), '四级核心');
      s = await state();
      assert.equal(s.aiMode, 'cet');
      assert.equal(s.analysis.study.mode, 'cet');
      await scrollAiToExam();
      await shot('mode-03-cet-result.png');
    });

    // ============================================================
    await step('S6 语言不匹配（四六级 + 日语字幕）：不强制改模式，直接按通用模式输出与 2600 上限', async () => {
      const beforeMode = (await state()).settings.mode;
      assert.equal(beforeMode, 'cet');
      await page.setInputFiles('#input-subs', DEMO_SRT);
      await waitState(() => window.__frameLingo.state.subName === 'demo.srt' && window.__frameLingo.state.cues.length === 4, 5000, 'JP subtitle back');
      await page.evaluate(async () => { await window.__frameLingo.player.seekTo(0.95); });
      await waitState(() => /夕日がこんなに近いよ/.test(document.querySelector('#subtitle-overlay')?.innerText || ''), 4000, 'JP cue overlay');
      const req = await runAnalyzeAndWait();
      assert.equal(req.promptMode, 'general', '语言不匹配：服务端按通用提示词请求（没有考级标记）');
      assert.ok(!req.system.includes('考级模式'));
      assert.equal(req.maxTokens, 2600, '通用输出上限 2600');
      assert.ok(!req.userText.includes('考级模式') && !req.userText.includes('内置高频词表'));
      await page.locator('#ai-panel .ai-result .vocab-list').waitFor({ state: 'visible' });
      assert.equal(await page.locator('#ai-panel .exam-card, #ai-panel .exam-section').count(), 0, '不渲染考级词汇卡');
      assert.equal(await page.locator('#ai-panel .vocab-item').count(), 4, '按通用精读卡片渲染生词');
      assert.match(await page.locator('#ai-panel .ai-result').innerText(), /生词与表达/);
      s = await state();
      assert.equal(s.analysis.study.mode, '', '通用输出时 study.mode 为空');
      assert.equal(s.settings.mode, 'cet', '不强制修改用户的学习模式');
      const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('fl.settings.v1') || '{}'));
      assert.equal(stored.mode, 'cet');
    });

    // ============================================================
    await step('S7 切到日语 N2 后重新解析当前帧：按新模式输出考级卡片（不沿用旧结果）', async () => {
      await openSettings();
      await page.selectOption('#set-mode', 'n2');
      await saveSettings();
      const req = await runAnalyzeAndWait();
      assert.equal(req.promptMode, 'n2');
      assert.equal(req.maxTokens, 3600);
      assert.ok(req.system.includes(JA_PROMPT_MARK));
      await page.locator('#ai-panel .ai-result .exam-card').first().waitFor({ state: 'visible' });
      assert.equal(await page.locator('#ai-panel .exam-card').count(), 3);
      assert.equal(await page.locator('#ai-panel .vocab-item').count(), 0);
      assert.equal((await state()).analysis.study.mode, 'n2');
      assert.match(await page.locator('#ai-panel .exam-section .res-head').innerText(), /JLPT N2/);
    });

    // ============================================================
    await step('S8 日语 N2 + 英语字幕回退通用；模型未按考级格式输出时也回退通用（不显示考级空壳）', async () => {
      // (a) 模式仍是 n2，字幕换成英语 → 提示词直接回退通用
      await page.setInputFiles('#input-subs', EN_SRT);
      await waitState(() => window.__frameLingo.state.subName === 'exam-en.srt' && window.__frameLingo.state.cues.length === 2, 5000, 'EN subtitle again');
      await page.evaluate(async () => { await window.__frameLingo.player.seekTo(0.95); });
      await waitState(() => /cherish every opportunity/.test(document.querySelector('#subtitle-overlay')?.innerText || ''), 4000, 'EN cue overlay again');
      let before = analyzeReqs().length;
      await page.evaluate(() => document.querySelector('#ai-panel [data-action="analyze"]').click());
      await until(() => analyzeReqs().length > before, 'reanalyze request (n2+EN)');
      await waitState(() => window.__frameLingo.state.ai.status === 'done', 12000, 'done (n2+EN)');
      let req = analyzeReqs().at(-1);
      assert.equal(req.promptMode, 'general', 'N2 + 英语字幕 → 通用提示词');
      assert.equal(req.maxTokens, 2600);
      assert.ok(!req.system.includes('考级模式'));
      await page.locator('#ai-panel .ai-result .vocab-list').waitFor({ state: 'visible' });
      assert.equal(await page.locator('#ai-panel .exam-card, #ai-panel .exam-section').count(), 0);
      assert.equal(await page.locator('#ai-panel .vocab-item').count(), 4);
      assert.equal((await state()).analysis.study.mode, '');
      assert.equal((await state()).settings.mode, 'n2', '模式仍保持用户选择的日语 N2');

      // (b) 模式 n2 + 日语字幕 → 提示词带 N2 标记（上限 3600），但 Mock 模型忘了考级格式、只回通用结构
      await page.setInputFiles('#input-subs', DEMO_SRT);
      await waitState(() => window.__frameLingo.state.subName === 'demo.srt' && window.__frameLingo.state.cues.length === 4, 5000, 'JP subtitle again');
      await page.evaluate(async () => { await window.__frameLingo.player.seekTo(0.95); });
      await waitState(() => /夕日がこんなに近いよ/.test(document.querySelector('#subtitle-overlay')?.innerText || ''), 4000, 'JP cue overlay again');
      await openSettings();
      await page.fill('#set-model', 'mock-general');
      await saveSettings();
      before = analyzeReqs().length;
      await page.evaluate(() => document.querySelector('#ai-panel [data-action="analyze"]').click());
      await until(() => analyzeReqs().length > before, 'reanalyze request (model fallback)');
      await waitState(() => window.__frameLingo.state.ai.status === 'done', 12000, 'done (model fallback)');
      req = analyzeReqs().at(-1);
      assert.equal(req.model, 'mock-general');
      assert.equal(req.promptMode, 'n2', '字幕是日语：提示词仍按 N2 考级模式请求');
      assert.equal(req.maxTokens, 3600);
      await page.locator('#ai-panel .ai-result .vocab-list').waitFor({ state: 'visible' });
      assert.equal(await page.locator('#ai-panel .exam-card, #ai-panel .exam-section').count(), 0, '模型没给考级字段时不渲染考级空壳');
      assert.equal(await page.locator('#ai-panel .vocab-item').count(), 4, '按通用生词列表展示');
      s = await state();
      assert.equal(s.analysis.study.mode, '', 'study.mode 为空 → 通用展示');
      assert.match(await page.locator('#ai-panel .ai-result').innerText(), /生词与表达/);
    });

    // ============================================================
    await step('S9 浏览器流程无脚本错误，且首页 / 工作区无残留引导文案节点', async () => {
      assert.deepEqual(pageErrors, [], `页面脚本错误：${pageErrors.join('\n')}`);
      assert.deepEqual(consoleErrors, [], `控制台错误：${consoleErrors.join('\n')}`);
      const leftovers = await page.evaluate(() => ({
        heroSub: document.querySelectorAll('.hero-sub').length,
        heroPoints: document.querySelectorAll('.hero-points').length,
        steps: document.querySelectorAll('.steps').length,
        landingFoot: document.querySelectorAll('.landing-foot').length,
        btnNote: document.querySelectorAll('.btn-note').length,
        libSummary: document.querySelector('#lib-summary') ? 1 : 0,
        libHints: document.querySelectorAll('#lib-video-hint, #lib-notes-hint').length,
        annoHint: document.querySelector('#anno-hint') ? 1 : 0,
        neTip: document.querySelectorAll('.ne-tip, .ne-kicker, .sheet-kicker').length,
        modeOutsideSettings: [...document.querySelectorAll('#set-mode')].filter((el) => !el.closest('#modal-settings')).length,
        setModeCount: document.querySelectorAll('#set-mode').length,
      }));
      assert.deepEqual(leftovers, {
        heroSub: 0, heroPoints: 0, steps: 0, landingFoot: 0, btnNote: 0, libSummary: 0, libHints: 0,
        annoHint: 0, neTip: 0, modeOutsideSettings: 0, setModeCount: 1,
      });
    });

    // ============================================================
    await step('S10 OpenCode Go：设置里新增预设（锁 Chat Completions / 默认 hy4-flash / Key 占位 oc_sk_…），测试连接与解析带会话头、自有 UA、reasoning_effort none 与 2600 / 3600 上限；会话 ID 刷新后保留', async () => {
      await openSettings();
      await page.selectOption('#set-provider', 'opencode-go');
      assert.equal(await page.inputValue('#set-protocol'), 'openai');
      assert.equal(await page.locator('#set-protocol').isDisabled(), true, 'OpenCode Go 固定走 Chat Completions');
      assert.equal(await page.inputValue('#set-baseurl'), 'https://opencode.ai/inference/go/openai/v1');
      assert.equal(await page.inputValue('#set-model'), 'hy4-flash');
      assert.equal(await page.getAttribute('#set-apikey', 'placeholder'), 'oc_sk_…');
      assert.match(await page.locator('#provider-note').innerText(), /OpenCode Go 订阅计划/);
      const goModels = await page.locator('#model-suggestions option').evaluateAll((els) => els.map((e) => e.value));
      assert.ok(goModels.includes('hy4-flash') && goModels.includes('deepseek-v4.1-flash'), '预设模型建议列表');
      await page.evaluate(() => document.querySelector('#toasts')?.replaceChildren());
      await page.waitForTimeout(200);
      await shot('mode-05-opencode-go-settings.png');

      // 指向本机 Mock 做离线验证；模型名保留 hy4-flash，模式切到日语 N2
      await page.fill('#set-baseurl', mock.baseUrl);
      await page.fill('#set-apikey', 'oc_sk_test_go');
      await page.selectOption('#set-mode', 'n2');
      await saveSettings();
      s = await state();
      assert.equal(s.settings.provider, 'opencode-go');
      assert.equal(s.settings.protocol, 'openai');
      assert.equal(s.settings.model, 'hy4-flash');

      // 测试连接：带会话头、自有 UA、Bearer 与关闭思考
      await openSettings();
      assert.equal(await page.locator('#set-protocol').isDisabled(), true);
      await page.click('#btn-test-ai');
      await page.locator('#settings-test-result.is-ok').waitFor({ state: 'visible', timeout: 10000 });
      const testReq = mock.state.requests.at(-1);
      assert.equal(testReq.kind, 'test');
      const sid = await page.evaluate(() => localStorage.getItem('fl.go.session.v1'));
      assert.match(sid, /^ses_[a-f0-9]{32}$/, '本机会话 ID 形如 ses_<32 位十六进制>');
      assert.equal(testReq.auth, 'Bearer oc_sk_test_go');
      assert.equal(testReq.session, sid);
      assert.equal(testReq.userAgent, 'framelingo/2.3');
      assert.equal(testReq.reasoningEffort, 'none');
      assert.equal(testReq.maxTokens, 32);
      await page.click('#modal-settings .icon-close');
      await page.locator('#modal-settings').waitFor({ state: 'hidden' });

      // 解析当前帧（字幕为日语，模式 n2）：考级提示词 + 3600 上限 + 会话头 + 关思考，不发送 DeepSeek 专用的 thinking
      const req = await runAnalyzeAndWait();
      assert.equal(req.kind, 'analyze');
      assert.equal(req.model, 'hy4-flash');
      assert.equal(req.promptMode, 'n2');
      assert.equal(req.maxTokens, 3600, '考级模式 3600 上限经浏览器代理传给 OpenCode Go');
      assert.equal(req.reasoningEffort, 'none', 'hy4-flash 关闭思考');
      assert.equal(req.thinking, null, '不向 OpenCode Go 发送 DeepSeek 专用的 thinking 字段');
      assert.equal(req.session, sid, '同一设备会话 ID 稳定');
      assert.equal(req.userAgent, 'framelingo/2.3');
      assert.equal(req.auth, 'Bearer oc_sk_test_go');
      await page.locator('#ai-panel .ai-result .exam-card').first().waitFor({ state: 'visible' });
      assert.equal(await page.locator('#ai-panel .exam-card').count(), 3, 'OpenCode Go 结果照常渲染考级词汇卡');

      // 切回通用模式：2600 上限，头部保持一致
      await openSettings();
      await page.selectOption('#set-mode', 'general');
      await saveSettings();
      const req2 = await runAnalyzeAndWait();
      assert.equal(req2.promptMode, 'general');
      assert.equal(req2.maxTokens, 2600);
      assert.equal(req2.reasoningEffort, 'none');
      assert.equal(req2.session, sid);
      assert.equal(req2.userAgent, 'framelingo/2.3');

      // 刷新后：OpenCode Go 设置与会话 ID 仍保留
      await page.reload({ waitUntil: 'networkidle' });
      await waitState(() => window.__frameLingo?.state?.view === 'landing', 10000, 'reload after OpenCode Go');
      const after = await page.evaluate(() => ({
        sid: localStorage.getItem('fl.go.session.v1'),
        s: JSON.parse(localStorage.getItem('fl.settings.v1') || '{}'),
      }));
      assert.equal(after.sid, sid);
      assert.equal(after.s.provider, 'opencode-go');
      assert.equal(after.s.protocol, 'openai');
      assert.equal(after.s.model, 'hy4-flash');
      assert.deepEqual(pageErrors, [], 'OpenCode Go 流程无脚本错误');
    });

    // ============================================================
    await step('S11 省 Token · 480p 截图：发送给 AI 的截图缩到 854×480，界面与笔记仍保留标准 1280×720；帧卡显示「480p 截图」', async () => {
      await ensureDemoPaused();
      await openSettings();
      await page.selectOption('#set-token-mode', '480p');
      await saveSettings();
      assert.equal((await state()).settings.tokenMode, '480p');
      const req = await runAnalyzeAndWait();
      assert.equal(req.hasImage, true);
      assert.equal(req.textOnly, false);
      assert.deepEqual([req.imageWidth, req.imageHeight], [854, 480], '480p：发送给 AI 的截图短边 480');
      await page.locator('#ai-panel .ai-result .vocab-list').waitFor({ state: 'visible' });
      assert.equal(await page.locator('#ai-panel .fm-send').innerText(), '480p 截图');
      // 本地截图仍为标准 1280×720（演示视频本身是 720p）
      const localDims = await page.evaluate(async () => {
        const img = new Image();
        await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = window.__frameLingo.state.ai.image; });
        return { w: img.naturalWidth, h: img.naturalHeight };
      });
      assert.deepEqual([localDims.w, localDims.h], [1280, 720], '本地 / 界面截图保持标准尺寸');
      // 生成笔记：笔记里的截图仍是标准 1280×720
      await page.click('#ai-panel [data-action="generate-note"]');
      await page.locator('#modal-note:not(.hidden)').waitFor({ state: 'visible' });
      await waitState(() => window.__frameLingo.notes.isEditorOpen(), 5000, 'editor open (480p)');
      await page.click('#ne-save');
      await waitState(() => !window.__frameLingo.notes.isEditorOpen(), 6000, 'editor closed (480p)');
      const noteImg = await page.evaluate(async () => {
        const n = window.__frameLingo.notes.notes.at(-1);
        const img = new Image();
        await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = n.annotatedImage || n.baseImage; });
        return { w: img.naturalWidth, h: img.naturalHeight };
      });
      assert.deepEqual([noteImg.w, noteImg.h], [1280, 720], '480p 模式下笔记附图仍是标准 1280×720');
    });

    // ============================================================
    await step('S12 省 Token · 纯文字：不上传截图、附带前后句，帧卡显示「仅文字 · 未上传截图」，笔记仍嵌标准截图；无文本字幕时自动回退标准截图并提示「不符合规则」', async () => {
      await openSettings();
      await page.selectOption('#set-token-mode', 'text');
      await saveSettings();
      assert.equal((await state()).settings.tokenMode, 'text');
      // 当前位于第 1 句（0.95s，demo.srt 4 句）：当前句 + 下一句作为上下文
      const req = await runAnalyzeAndWait();
      assert.equal(req.hasImage, false, '纯文字模式不发送图片');
      assert.equal(req.imageLength, 0);
      assert.equal(req.textOnly, true);
      assert.equal(req.promptMode, 'general');
      assert.ok(req.system.includes('【输入方式：纯文字，未上传截图】'));
      assert.ok(req.userText.includes('【当前台词文本（纯文字模式，本轮要讲解的台词）】'));
      assert.ok(req.userText.includes('夕日がこんなに近いよ'));
      assert.ok(req.userText.includes('【上下文参考'));
      assert.ok(req.userText.includes('下一句：今日だけは、帰りたくないな。'));
      assert.equal(req.maxTokens, 2600);
      const aiState = await page.evaluate(() => ({ inputMode: window.__frameLingo.state.ai.inputMode, fellBack: window.__frameLingo.state.ai.fellBack }));
      assert.deepEqual(aiState, { inputMode: 'text', fellBack: false });
      await page.locator('#ai-panel .ai-result .vocab-list').waitFor({ state: 'visible' });
      assert.equal(await page.locator('#ai-panel .fm-send').innerText(), '仅文字 · 未上传截图');
      // 本地截图仍在（图在笔记里，但没上传）
      const localDims = await page.evaluate(async () => {
        const img = new Image();
        await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = window.__frameLingo.state.ai.image; });
        return { w: img.naturalWidth, h: img.naturalHeight };
      });
      assert.deepEqual([localDims.w, localDims.h], [1280, 720]);
      // 生成笔记：附图仍是标准 1280×720（不上传但保存在笔记里）
      await page.click('#ai-panel [data-action="generate-note"]');
      await page.locator('#modal-note:not(.hidden)').waitFor({ state: 'visible' });
      await waitState(() => window.__frameLingo.notes.isEditorOpen(), 5000, 'editor open (text)');
      await page.click('#ne-save');
      await waitState(() => !window.__frameLingo.notes.isEditorOpen(), 6000, 'editor closed (text)');
      const noteImg = await page.evaluate(async () => {
        const n = window.__frameLingo.notes.notes.at(-1);
        const img = new Image();
        await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = n.annotatedImage || n.baseImage; });
        return { w: img.naturalWidth, h: img.naturalHeight };
      });
      assert.deepEqual([noteImg.w, noteImg.h], [1280, 720], '纯文字解析的笔记仍嵌标准截图');

      // 切到两句字幕之间的空隙（3.5s，没有当前 cue）：自动回退标准截图并提示「不符合规则」
      await page.evaluate(async () => { await window.__frameLingo.player.pause(); await window.__frameLingo.player.seekTo(3.5); });
      await waitState(() => window.__frameLingo.state.activeCueIndex === -1, 4000, 'cue gap');
      const fb = await runAnalyzeAndWait();
      assert.equal(fb.hasImage, true, '无文本字幕自动回退标准截图');
      assert.deepEqual([fb.imageWidth, fb.imageHeight], [1280, 720]);
      assert.equal(fb.textOnly, false);
      assert.ok(fb.system.includes('用户会发来一帧视频画面截图'), '回退后使用标准截图提示词');
      assert.equal(fb.maxTokens, 2600);
      const fbState = await page.evaluate(() => ({ inputMode: window.__frameLingo.state.ai.inputMode, fellBack: window.__frameLingo.state.ai.fellBack }));
      assert.deepEqual(fbState, { inputMode: 'standard', fellBack: true });
      assert.match(await page.locator('#toasts').innerText(), /不符合规则/);
      await page.locator('#ai-panel .ai-result .vocab-list').waitFor({ state: 'visible' });
      assert.equal(await page.locator('#ai-panel .fm-send').count(), 0, '回退标准截图时不显示省流标签');
      assert.equal((await state()).settings.tokenMode, 'text', '不强制修改用户的省 Token 设置');
      // 恢复标准档，后续状态干净
      await openSettings();
      await page.selectOption('#set-token-mode', 'standard');
      await saveSettings();
      assert.equal((await state()).settings.tokenMode, 'standard');
      assert.deepEqual(pageErrors, [], '省 Token 流程无脚本错误');
    });
  } finally {
    if (results.some((r) => !r.ok)) {
      console.log('\n--- 本机服务输出（最后 1500 字）---');
      console.log(app.getOutput().slice(-1500));
    }
    await browser.close().catch(() => {});
    await app.stop();
    await mock.close().catch(() => {});
  }
}

let exitCode = 0;
try {
  await main();
  exitCode = results.some((r) => !r.ok) ? 1 : 0;
} catch (err) {
  exitCode = 1;
  console.error(`\n  \x1b[31m✗ 测试中断：${results.at(-1)?.name || '(未知步骤)'}\x1b[0m`);
  console.error(String(err?.stack || err).split('\n').slice(0, 8).join('\n'));
}
const passed = results.filter((r) => r.ok).length;
const failed = results.filter((r) => !r.ok).length;
console.log(`\n  学习模式测试完成：${passed} 通过，${failed} 失败，总耗时 ${((Date.now() - startedAt) / 1000).toFixed(0)}s`);
console.log(`  截图目录：${SHOT_DIR}`);
process.exit(exitCode);
