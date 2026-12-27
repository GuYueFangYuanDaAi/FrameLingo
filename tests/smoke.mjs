// 端到端冒烟测试：真实 Chromium + 本机 server.mjs + Mock 模型上游（不联网）。
// 覆盖：首次引导、设置与测试连接、示例片段播放/字幕、AI 解析、图影笔记生成/编辑/批注/保存/
// 刷新持久化、导出导入、最近观看与续播、本地文件选择、错误重试与原文回退。
// 运行：npm test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { importPlaywright, findChromium } from '../scripts/browser-env.mjs';
import { startMockAI, MOCK_ANALYSIS } from './mock-ai.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SHOT_DIR = path.join(ROOT, 'tests', 'screenshots');
const DEMO_VIDEO = path.join(ROOT, 'public', 'demo', 'demo.webm');
const DEMO_SRT = path.join(ROOT, 'public', 'demo', 'demo.srt');
const TMP_DIR = path.join(os.tmpdir(), 'framelingo-smoke');
const VERBOSE = process.env.SMOKE_VERBOSE === '1';

function log(...args) { if (VERBOSE) console.log('[smoke]', ...args); }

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

async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  fs.mkdirSync(TMP_DIR, { recursive: true });
  assert.ok(fs.existsSync(DEMO_VIDEO), '缺少 public/demo/demo.webm，请先执行 npm run demo:build');
  assert.ok(fs.existsSync(DEMO_SRT), '缺少 public/demo/demo.srt');

  const mock = await startMockAI();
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
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
    if (VERBOSE && (msg.type() === 'error' || msg.type() === 'warning')) log(`console.${msg.type()}:`, msg.text());
  });

  let currentStep = '';
  const step = async (name, fn) => {
    currentStep = name;
    const t0 = Date.now();
    log(`START ${name}`);
    try {
      await fn();
      results.push({ name, ok: true, ms: Date.now() - t0 });
      console.log(`  \x1b[32m✓\x1b[0m ${name} \x1b[90m(${Date.now() - t0}ms)\x1b[0m`);
    } catch (err) {
      results.push({ name, ok: false, ms: Date.now() - t0, err });
      console.log(`  \x1b[31m✗\x1b[0m ${name}`);
      try { await page.screenshot({ path: path.join(SHOT_DIR, '_failure.png') }); } catch { /* noop */ }
      try { log('state at failure:', JSON.stringify(await evaluateState(), null, 2).slice(0, 2500)); } catch { /* noop */ }
      throw err;
    }
  };

  const shot = async (name, opts = {}) => {
    await page.screenshot({ path: path.join(SHOT_DIR, name), ...opts });
  };
  const state = () => page.evaluate(() => {
    const fl = window.__frameLingo;
    if (!fl) return null;
    const { state: s, player: p, notes } = fl;
    return {
      view: s.view, video: s.video, duration: s.duration, time: p.getTime(), paused: p.video.paused, readyState: p.video.readyState,
      cues: s.cues.length, activeCue: s.activeCueIndex, subOffset: s.subOffset, subsEnabled: s.subsEnabled, subName: s.subName,
      tab: s.tab, settings: s.settings, aiStatus: s.ai.status,
      aiError: s.ai.error, aiModel: s.ai.model, aiTime: s.ai.time, aiSubtitle: s.ai.subtitle,
      recent: s.recent.map((r) => ({ key: r.key, name: r.name, isDemo: r.isDemo, time: r.time })),
      progress: s.progress,
      editorOpen: notes.isEditorOpen(),
      notes: notes.notes.map((n) => ({
        id: n.id, title: n.title, content: n.content, tags: n.tags, time: n.time, videoKey: n.videoKey, videoName: n.videoName,
        comments: (n.comments || []).map((c) => c.text), strokes: (n.strokes || []).map((st) => ({ tool: st.tool, color: st.color, n: st.points?.length || 0 })),
        hasBase: typeof n.baseImage === 'string' && n.baseImage.startsWith('data:image/'),
        hasAnnotated: typeof n.annotatedImage === 'string' && n.annotatedImage.startsWith('data:image/'),
        annotatedDiffers: n.annotatedImage !== n.baseImage,
        updatedAt: n.updatedAt,
      })),
    };
  });
  const evaluateState = state;
  const waitState = (fn, timeout = 10000, label = 'state condition', arg) => page.waitForFunction(fn, arg, { timeout }).catch((err) => {
    throw new Error(`等待条件超时（${label}）：${err.message.split('\n')[0]}`);
  });
  const dragOnCanvas = async (points) => {
    const box = await page.locator('#anno-canvas').boundingBox();
    assert.ok(box && box.width > 120 && box.height > 80, '批注画布应当可见且有尺寸');
    const xy = (p) => [box.x + box.width * p[0], box.y + box.height * p[1]];
    await page.mouse.move(...xy(points[0]));
    await page.mouse.down();
    for (const p of points.slice(1)) await page.mouse.move(...xy(p), { steps: 4 });
    await page.mouse.up();
  };
  const openSettings = async () => {
    await visible('#modal-settings');
    await page.locator('#modal-settings:not(.hidden)').waitFor();
  };
  const visible = async (sel, timeout = 10000) => {
    await page.locator(sel).first().waitFor({ state: 'visible', timeout });
  };
  const hidden = async (sel, timeout = 10000) => {
    await page.locator(sel).first().waitFor({ state: 'hidden', timeout });
  };

  try {
    // ============================================================
    await step('01 首次打开：首页与未配置引导', async () => {
      await page.goto(app.baseURL + '/', { waitUntil: 'networkidle' });
      await waitState(() => window.__frameLingo?.state?.view === 'landing', 10000, 'app init');
      assert.match(await page.title(), /帧语/);
      await visible('#landing');
      assert.equal(await page.locator('#workspace').isVisible(), false);
      assert.equal(await page.locator('#landing-recent').isVisible(), false, '首次没有最近观看');
      assert.equal(await page.locator('#ai-status-dot').evaluate((el) => el.classList.contains('is-ok')), false);
      const idle = await page.locator('#ai-panel').innerText();
      assert.match(idle, /配置模型与 API Key/);
      assert.equal(await page.locator('#ai-panel button[data-action="open-settings"]').count(), 1, '未配置时直接给出配置按钮');
      assert.equal(await page.locator('#ai-panel .ai-idle p, #ai-panel .ai-idle small').count(), 0, '空闲态不再保留说明段落');
      // 精简后的引导：空闲态不再放大段说明文字
      assert.doesNotMatch(idle, /先连上你的 AI 老师/);
      assert.equal((await page.locator('.hero-sub, .hero-points, .steps, .landing-foot, .btn-note').count()), 0, '首页冗余引导文案已移除');
      assert.match(await page.locator('#btn-open-video').innerText(), /打开本地视频/);
      assert.match(await page.locator('#btn-open-folder').innerText(), /打开视频文件夹/);
      await shot('01-landing.png');
    });

    // ============================================================
    await step('02 打开示例片段：自动播放、字幕叠加、逐句时间轴', async () => {
      await page.click('#btn-demo');
      await visible('#workspace');
      await waitState(() => {
        const fl = window.__frameLingo;
        return fl?.state?.duration > 5 && fl.player.video.readyState >= 2 && !fl.player.video.paused;
      }, 15000, 'demo loaded & playing');
      // 等第一条（或当前）字幕出现在画面上后立刻暂停，避免慢机器上播放进度漂移造成断言不稳定
      await waitState(() => window.__frameLingo.state.activeCueIndex >= 0, 8000, 'active cue while playing');
      await page.keyboard.press('Space');
      await waitState(() => window.__frameLingo.player.video.paused === true, 3000, 'space pauses');
      const s = await state();
      assert.equal(s.view, 'workspace');
      assert.equal(s.video.isDemo, true);
      assert.equal(s.video.key, 'demo:rooftop-v1');
      assert.ok(s.duration > 11.5 && s.duration < 12.6, `duration≈12s，实际 ${s.duration}`);
      assert.equal(s.cues, 4, '示例应自动载入 4 条字幕');
      assert.equal(s.subName, 'demo.srt');
      assert.ok(s.activeCue >= 0, '播放时应有当前字幕');
      const DEMO_LINES = [/夕日がこんなに近いよ/, /帰りたくないな/, /ここで会える/, /放課後なら/];
      const overlay = await page.locator('#subtitle-overlay').innerText();
      assert.match(overlay, DEMO_LINES[s.activeCue], '画面字幕应与当前 cue 同步');
      assert.match(overlay, /[。？]$/m, '画面字幕应包含中文译文行');
      assert.equal(await page.locator('#top-video-name').innerText(), '示例片段 · 放学后的天台');
      assert.equal(await page.locator('#tab-subs-count').innerText(), '4');
      const markers = await page.locator('#tl-markers .tl-marker').count();
      assert.equal(markers, 4, '时间轴应有 4 个字幕标记');

      // 全屏按钮存在即可（无头环境不真正进入全屏）
      await visible('#btn-fullscreen');

      // 键盘：暂停中时间不走 → 空格继续 → 再暂停
      const pausedAt = s.time;
      await page.waitForTimeout(300);
      assert.ok(Math.abs((await state()).time - pausedAt) < 0.03, '暂停后时间不应继续走');
      await page.keyboard.press('Space');
      await waitState(() => window.__frameLingo.player.video.paused === false, 3000, 'space resumes');
      await page.waitForFunction((t) => window.__frameLingo.player.getTime() > t, pausedAt + 0.25, { timeout: 5000, polling: 50 }).catch(() => {
        throw new Error('继续播放后时间应前进（5 秒内未超过暂停点 0.25s）');
      });
      await page.keyboard.press('Space');
      await waitState(() => window.__frameLingo.player.video.paused === true, 3000, 'space pauses again');
      assert.ok((await state()).time > pausedAt + 0.2, '继续播放后时间应前进');
    });

    // ============================================================
    await step('03 未配置时按 A：弹出模型设置', async () => {
      await page.locator('#toasts').evaluate((el) => { el.replaceChildren(); });
      await page.keyboard.press('a');
      await openSettings();
      assert.ok(await page.locator('#modal-settings').isVisible());
      const toastText = await page.locator('#toasts').innerText();
      assert.match(toastText, /先完成模型设置/);
      assert.equal((await state()).aiStatus, 'idle', '未配置时不应发请求');
    });

    // ============================================================
    await step('04 模型设置：厂商预填、密钥显隐、测试连接、保存', async () => {
      // 先看预设自动填充
      await page.selectOption('#set-provider', 'anthropic');
      assert.equal(await page.inputValue('#set-protocol'), 'anthropic');
      assert.match(await page.inputValue('#set-baseurl'), /api\.anthropic\.com/);
      assert.equal(await page.inputValue('#set-model'), 'claude-sonnet-4-5');
      await page.selectOption('#set-protocol', 'openai');
      assert.match(await page.locator('#set-protocol-label').innerText(), /OpenAI 兼容/);
      // 切到自定义（OpenAI 兼容）指向 Mock
      await page.selectOption('#set-provider', 'custom');
      assert.equal(await page.inputValue('#set-protocol'), 'openai');
      await page.fill('#set-baseurl', mock.baseUrl);
      await page.fill('#set-apikey', 'sk-smoke-test-key');
      await page.fill('#set-model', 'mock-vision');
      await page.selectOption('#set-lang', 'zh-CN');
      await page.fill('#set-extra', '重点讲讲语气。');

      // 密钥显示/隐藏
      assert.equal(await page.getAttribute('#set-apikey', 'type'), 'password');
      await page.click('#btn-toggle-key');
      assert.equal(await page.getAttribute('#set-apikey', 'type'), 'text');
      assert.equal(await page.getAttribute('#btn-toggle-key', 'aria-pressed'), 'true');
      await page.click('#btn-toggle-key');
      assert.equal(await page.getAttribute('#set-apikey', 'type'), 'password');

      // 测试连接
      const before = mock.state.requests.length;
      await page.click('#btn-test-ai');
      await visible('#settings-test-result.is-ok');
      const okText = await page.locator('#settings-test-result').innerText();
      assert.match(okText, /连接成功/);
      assert.match(okText, /mock-vision/);
      assert.match(okText, /OK/);
      assert.equal(mock.state.requests.length, before + 1);
      const testReq = mock.state.requests.at(-1);
      assert.equal(testReq.kind, 'test');
      assert.equal(testReq.auth, 'Bearer sk-smoke-test-key');
      assert.equal(testReq.model, 'mock-vision');

      // 保存
      await page.click('#btn-save-settings');
      await hidden('#modal-settings');
      assert.equal(await page.locator('#ai-status-dot').evaluate((el) => el.classList.contains('is-ok')), true);
      const s = await state();
      assert.equal(s.settings.baseUrl, mock.baseUrl);
      assert.equal(s.settings.model, 'mock-vision');
      assert.equal(s.settings.apiKey, 'sk-smoke-test-key');
      assert.equal(s.settings.extraPrompt, '重点讲讲语气。');
      const idle = await page.locator('#ai-panel').innerText();
      assert.match(idle, /AI 解析当前画面/);
      assert.match(idle, /mock-vision/);
      assert.doesNotMatch(idle, /停在这一帧/);
      // 学习模式只在设置弹窗里选择，工作区不出现模式切换入口
      assert.equal(await page.locator('#set-mode').count(), 1);
      assert.equal(await page.locator('#workspace #set-mode, #landing #set-mode').count(), 0);
      // 设置保存在 localStorage
      const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('fl.settings.v1') || '{}'));
      assert.equal(stored.model, 'mock-vision');
      assert.equal(stored.apiKey, 'sk-smoke-test-key');
    });

    // ============================================================
    await step('04b DeepSeek 官方协议：预设、API Key 校验、关闭思考与解析请求', async () => {
      // 模块层校验：协议白名单、Key 必填、默认模型
      const aiMod = await page.evaluate(async () => {
        const ai = await import('/js/ai.js');
        const p = ai.PROVIDERS.deepseek;
        return {
          provider: { protocol: p.protocol, baseUrl: p.baseUrl, defaultModel: p.defaultModel, models: p.models },
          noKey: ai.isSettingsReady({ provider: 'deepseek', protocol: 'deepseek', baseUrl: 'https://api.deepseek.com', apiKey: '', model: 'deepseek-flash' }),
          withKey: ai.isSettingsReady({ provider: 'deepseek', protocol: 'deepseek', baseUrl: 'https://api.deepseek.com', apiKey: 'sk-test', model: 'deepseek-flash' }),
          normalized: ai.normalizeSettings({ provider: 'deepseek', protocol: 'deepseek', baseUrl: 'https://api.deepseek.com', apiKey: 'sk-x', model: 'deepseek-flash' }),
        };
      });
      assert.equal(aiMod.provider.protocol, 'deepseek');
      assert.equal(aiMod.provider.baseUrl, 'https://api.deepseek.com');
      assert.equal(aiMod.provider.defaultModel, 'deepseek-flash');
      assert.ok(aiMod.provider.models.includes('deepseek-flash'));
      assert.equal(aiMod.noKey, false, 'DeepSeek 未填 API Key 时不应视为可用');
      assert.equal(aiMod.withKey, true);
      assert.equal(aiMod.normalized.protocol, 'deepseek');

      // UI：打开设置 → 选择 DeepSeek 预设
      await page.click('#btn-settings-top');
      await openSettings();
      assert.equal(await page.locator('#set-protocol option[value="deepseek"]').count(), 1, '接口协议应包含 DeepSeek 选项');
      await page.selectOption('#set-provider', 'deepseek');
      assert.equal(await page.inputValue('#set-protocol'), 'deepseek');
      assert.equal(await page.inputValue('#set-baseurl'), 'https://api.deepseek.com');
      assert.equal(await page.inputValue('#set-model'), 'deepseek-flash');
      assert.equal(await page.inputValue('#set-apikey'), '', '切换厂商预设应清空上一个厂商的 Key');
      assert.match(await page.locator('#set-protocol-label').innerText(), /DeepSeek 官方/);
      assert.match(await page.locator('#provider-note').innerText(), /deepseek-flash/);
      const suggestions = await page.locator('#model-suggestions option').evaluateAll((els) => els.map((e) => e.value));
      assert.ok(suggestions.includes('deepseek-flash'));

      // 未填 Key 时测试连接应被拦截
      const reqBefore = mock.state.requests.length;
      await page.click('#btn-test-ai');
      assert.match(await page.locator('#toasts').innerText(), /请先填写 API Key/);
      assert.equal(mock.state.requests.length, reqBefore, '未填 Key 不应发请求');

      // 指向 Mock 测试连接：Bearer + 关闭思考
      await page.fill('#set-baseurl', mock.baseUrl);
      await page.fill('#set-apikey', 'sk-deepseek-test-key');
      await page.click('#btn-test-ai');
      await visible('#settings-test-result.is-ok');
      const dsReq = mock.state.requests.at(-1);
      assert.equal(dsReq.kind, 'test');
      assert.equal(dsReq.url, '/v1/chat/completions');
      assert.equal(dsReq.auth, 'Bearer sk-deepseek-test-key');
      assert.equal(dsReq.model, 'deepseek-flash');
      assert.deepEqual(dsReq.thinking, { type: 'disabled' }, 'DeepSeek 协议请求应关闭深度思考');
      await page.click('#btn-save-settings');
      await hidden('#modal-settings');
      const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('fl.settings.v1') || '{}'));
      assert.equal(saved.provider, 'deepseek');
      assert.equal(saved.protocol, 'deepseek');
      assert.equal(saved.apiKey, 'sk-deepseek-test-key');
      assert.equal(saved.model, 'deepseek-flash');
      assert.equal((await state()).settings.protocol, 'deepseek');

      // 用 DeepSeek 协议真实走一次画面解析
      await page.keyboard.press('a');
      await visible('#ai-panel .ai-result', 15000);
      const dsAnalyze = mock.state.requests.at(-1);
      assert.equal(dsAnalyze.kind, 'analyze');
      assert.equal(dsAnalyze.auth, 'Bearer sk-deepseek-test-key');
      assert.equal(dsAnalyze.hasImage, true);
      assert.deepEqual(dsAnalyze.thinking, { type: 'disabled' });
      assert.equal((await state()).aiStatus, 'done');

      // 恢复为通用自定义 Mock 设置，后续步骤沿用
      await page.click('#btn-settings-top');
      await openSettings();
      await page.selectOption('#set-provider', 'custom');
      await page.fill('#set-baseurl', mock.baseUrl);
      await page.fill('#set-apikey', 'sk-smoke-test-key');
      await page.fill('#set-model', 'mock-vision');
      await page.fill('#set-extra', '重点讲讲语气。');
      await page.click('#btn-save-settings');
      await hidden('#modal-settings');
      assert.equal((await state()).settings.protocol, 'openai');
    });

    // ============================================================
    await step('05 台词面板：cue 跳转、搜索、偏移校准、画面字幕开关', async () => {
      await page.click('#tab-btn-subs');
      await visible('#subs-content');
      assert.equal(await page.locator('#subs-list .cue-row').count(), 4);
      // 点击第 1 句跳转
      await page.click('#subs-list .cue-row[data-cue-index="0"]');
      await waitState(() => {
        const fl = window.__frameLingo;
        return fl.player.getTime() > 0.5 && fl.player.getTime() < 0.95 && fl.state.activeCueIndex === 0;
      }, 4000, 'cue 0 seek');
      await page.waitForTimeout(150);
      let s = await state();
      assert.equal(s.paused, true, '点台词跳转后保持暂停，方便截图解析');
      assert.match(await page.locator('#subtitle-overlay').innerText(), /夕日がこんなに近いよ/);
      assert.equal(await page.locator('#subs-list .cue-row.is-active').count(), 1);
      assert.match(await page.locator('#vt-sub-state').innerText(), /字幕 1 \/ 4/);
      assert.match(await page.locator('#subs-offset').innerText(), /0\.0s/);

      // 偏移 +0.5s → 再 −0.5s → 点击归零
      await page.click('#subs-offset-plus');
      assert.equal((await state()).subOffset, 0.5);
      assert.match(await page.locator('#subs-offset').innerText(), /\+0\.5s/);
      await page.click('#subs-offset-minus');
      assert.equal((await state()).subOffset, 0);
      assert.match(await page.locator('#subs-offset').innerText(), /0\.0s/);
      await page.click('#subs-offset-plus');
      await page.click('#subs-offset'); // 点击数值归零
      assert.equal((await state()).subOffset, 0, '点击偏移数值应归零');

      // 搜索过滤
      await page.fill('#subs-search', '帰りたく');
      assert.equal(await page.locator('#subs-list .cue-row').count(), 1);
      assert.match(await page.locator('#subs-list .cue-row').innerText(), /今日だけは/);
      assert.equal(await page.locator('#subs-list mark').first().innerText(), '帰りたく');
      await page.fill('#subs-search', '不存在的台词xyz');
      assert.equal(await page.locator('#subs-list .cue-row').count(), 0);
      assert.match(await page.locator('#subs-list').innerText(), /没有在台词里找到/);
      await page.fill('#subs-search', '');
      assert.equal(await page.locator('#subs-list .cue-row').count(), 4);

      // 画面字幕开关（面板 chip 与控制栏按钮同步）
      await page.click('#btn-subs-enabled');
      assert.equal((await state()).subsEnabled, false);
      assert.equal(await page.locator('#subtitle-overlay').innerText(), '', '关闭字幕后叠加层应为空');
      assert.equal(await page.locator('#btn-toggle-subs').evaluate((el) => el.classList.contains('is-on')), false);
      assert.equal(await page.locator('#btn-subs-enabled').getAttribute('aria-pressed'), 'false');
      assert.match(await page.locator('#vt-sub-state').innerText(), /字幕已关/);
      await page.keyboard.press('t'); // 快捷键再打开
      assert.equal((await state()).subsEnabled, true);
      assert.match(await page.locator('#subtitle-overlay').innerText(), /夕日/);
    });

    // ============================================================
    await step('06 AI 解析当前帧（A）：加载中 → 结构化精读结果', async () => {
      await page.keyboard.press('a');
      await waitState(() => window.__frameLingo.state.ai.status === 'loading', 4000, 'ai loading');
      assert.equal(await page.locator('#tab-btn-ai').getAttribute('aria-selected'), 'true');
      assert.equal(await page.locator('#btn-analyze').isDisabled(), true);
      assert.match(await page.locator('#btn-analyze-label').innerText(), /解析中/);
      assert.ok(await page.locator('#ai-panel .ai-thinking').count() === 1);
      await visible('#ai-panel .ai-result', 15000);
      const s = await state();
      assert.equal(s.aiStatus, 'done');
      assert.equal(s.aiModel, 'mock-vision');
      assert.ok(s.aiTime > 0.5 && s.aiTime < 1.0, `解析时间应约为跳转后的 0.64s，实际 ${s.aiTime}`);
      assert.match(s.aiSubtitle, /夕日がこんなに近いよ/, '请求应附带当前字幕文本作为参考');

      // 请求内容
      const req = mock.state.requests.at(-1);
      assert.equal(req.kind, 'analyze');
      assert.equal(req.hasImage, true);
      assert.match(req.imagePrefix, /^data:image\/jpeg;base64,/);
      assert.ok(req.imageLength > 5000, '截图应是真实画面');
      assert.match(req.userText, /当前字幕文本/);
      assert.match(req.userText, /夕日がこんなに近いよ/);
      assert.match(req.system, /重点讲讲语气。/);
      assert.match(req.system, /简体中文/);

      // 面板结构
      assert.equal(await page.locator('#ai-panel .ai-thinking').count(), 0);
      assert.equal(await page.locator('#ai-panel .line-card').count(), 2);
      assert.equal(await page.locator('#ai-panel .vocab-item').count(), 4);
      assert.equal(await page.locator('#ai-panel .grammar-item').count(), 3);
      assert.match(await page.locator('#ai-panel .takeaway').innerText(), /こんなに/);
      assert.match(await page.locator('#ai-panel .culture-card').innerText(), /放学后的天台/);
      const imgOk = await page.locator('#ai-panel .frame-card img').evaluate((img) => img.complete && img.naturalWidth > 100);
      assert.equal(imgOk, true);
      assert.equal(await page.locator('#btn-analyze').isDisabled(), false);
      assert.equal(await page.locator('#btn-analyze-label').innerText(), 'AI 解析本帧');
      assert.equal(await page.locator('#tab-ai-dot').isVisible(), false);
      await shot('02-ai-result.png');

      // 结果标签圆点：切到别的标签显示，切回隐藏
      await page.click('#tab-btn-notes');
      assert.equal(await page.locator('#tab-ai-dot').isVisible(), true);
      assert.match(await page.locator('#notes-list').innerText(), /还没有笔记/);
      await page.click('#tab-btn-ai');
      assert.equal(await page.locator('#tab-ai-dot').isVisible(), false);
      await visible('#ai-panel .ai-result');
    });

    // ============================================================
    await step('07 生成图影笔记：立即入库并打开编辑器', async () => {
      await page.click('#ai-panel [data-action="generate-note"]');
      await visible('#modal-note');
      await waitState(() => window.__frameLingo.notes.isEditorOpen() && window.__frameLingo.notes.notes.length === 1, 8000, 'note created');
      assert.equal(await page.locator('#tab-btn-notes').getAttribute('aria-selected'), 'true');
      assert.equal(await page.locator('#tab-notes-count').innerText(), '1');
      if (await page.locator('#notes-list .note-card').count() !== 1) await waitState(() => document.querySelectorAll('#notes-list .note-card').length === 1, 5000, 'note card');
      // 打开编辑器默认先显示 Markdown 预览，方便直接读讲解；点「编辑」才进入正文编辑
      assert.equal(await page.locator('#ne-content-mode button[data-mode="preview"]').evaluate((el) => el.classList.contains('active')), true, '生成后打开默认预览模式');
      await visible('#ne-content-preview');
      assert.equal(await page.locator('#ne-content').isVisible(), false, '默认预览时正文编辑框隐藏');
      assert.match(await page.locator('#ne-content-preview').innerText(), /台词原文/);
      const s = await state();
      const n = s.notes[0];
      assert.equal(n.title, 'ねえ、見て。夕日がこんなに近いよ。');
      assert.deepEqual(n.tags, ['日语', '台词', '生词']);
      assert.match(n.content, /## 台词原文/);
      assert.match(n.content, /^> 放学后的黄昏天台/m);
      assert.match(n.content, /## 生词与表达/);
      assert.match(n.content, /## 语法与语感/);
      assert.match(n.content, /## 语境与文化/);
      assert.match(n.content, /记住这一句/);
      assert.equal(n.videoKey, 'demo:rooftop-v1');
      assert.equal(n.videoName, '示例片段 · 放学后的天台');
      assert.ok(n.hasBase && n.hasAnnotated);
      assert.equal(n.annotations, undefined);
      assert.ok(Math.abs(n.time - s.aiTime) < 0.01);
      // 表单回填
      assert.equal(await page.inputValue('#ne-title'), n.title);
      assert.equal(await page.inputValue('#ne-tags'), '日语, 台词, 生词');
      assert.match(await page.inputValue('#ne-content'), /台词原文/);
      assert.match(await page.locator('#ne-source-meta').innerText(), /示例片段 · 放学后的天台/);
      assert.equal(await page.locator('#ne-save-state').innerText(), '');
      assert.equal(await page.locator('#anno-count').innerText(), '还没有涂画');
      assert.equal(await page.locator('#ne-comments-list .comment-input').count(), 0);
      // Canvas 已画出底图
      const canvasInk = await page.evaluate(() => {
        const c = document.querySelector('#anno-canvas');
        const d = c.getContext('2d').getImageData(c.width >> 1, c.height >> 1, 1, 1).data;
        return { w: c.width, h: c.height, alpha: d[3], sum: d[0] + d[1] + d[2] };
      });
      assert.equal(canvasInk.w, 1280);
      assert.equal(canvasInk.h, 720);
      assert.ok(canvasInk.alpha === 255 && canvasInk.sum > 20, '批注画布应已绘制视频截图');
      await shot('03-note-editor-new.png');
    });

    // ============================================================
    await step('08 编辑笔记：标题/标签/正文、Markdown 预览、文字批注增删', async () => {
      await page.click('#ne-content-mode button[data-mode="edit"]');
      await visible('#ne-content');
      await page.fill('#ne-title', '天台上的夕阳（精读）');
      await page.fill('#ne-tags', '日语，夕阳; 第1集、#天台');
      assert.equal(await page.locator('#ne-save-state').innerText(), '有未保存的修改');

      const original = await page.inputValue('#ne-content');
      const appended = original + '\n\n### 我的补充\n- **语气**：整句带着忍不住的感叹。';
      await page.fill('#ne-content', appended);
      assert.equal(await page.locator('#ne-save-state').innerText(), '有未保存的修改');
      // Markdown 预览
      await page.click('#ne-content-mode button[data-mode="preview"]');
      await visible('#ne-content-preview');
      assert.equal(await page.locator('#ne-content').isVisible(), false);
      const preview = page.locator('#ne-content-preview');
      // 预览里一级标题让位给笔记标题，因此 `###` 渲染为 h4、`##` 渲染为 h3
      assert.equal(await preview.locator('h4').last().innerText(), '我的补充');
      assert.match(await preview.locator('h3').first().innerText(), /台词原文/);
      assert.match(await preview.locator('strong').last().innerText(), /语气/);
      assert.ok(await preview.locator('blockquote').count() >= 1);
      await page.click('#ne-content-mode button[data-mode="edit"]');
      await visible('#ne-content');
      assert.equal(await page.inputValue('#ne-content'), appended);

      // 文字批注：添加 → 填写 → 再添加 → 删除第二条 → 重新添加
      await page.click('#ne-add-comment');
      await page.locator('#ne-comments-list .comment-input').nth(0).fill('「こんなに」要重读，才有感叹的感觉。');
      assert.match(await page.locator('#ne-comment-count').innerText(), /^1 条$/);
      await page.click('#ne-add-comment');
      await page.locator('#ne-comments-list .comment-input').nth(1).fill('下次去天台看一次日落。');
      assert.equal(await page.locator('#ne-comments-list .comment-row').count(), 2);
      assert.match(await page.locator('#ne-comment-count').innerText(), /^2 条$/);
      await page.locator('#ne-comments-list .comment-row').nth(1).locator('.comment-del').click();
      assert.equal(await page.locator('#ne-comments-list .comment-row').count(), 1);
      assert.match(await page.locator('#ne-comment-count').innerText(), /^1 条$/);
      await page.click('#ne-add-comment');
      await page.locator('#ne-comments-list .comment-input').nth(1).fill('下次去天台看一次日落。');
      assert.match(await page.locator('#ne-comment-count').innerText(), /^2 条$/);
    });

    // ============================================================
    await step('09 画面批注：画笔圈画、荧光笔、撤销、橡皮擦、最终保存两笔', async () => {
      const circle = [[0.655, 0.48], [0.675, 0.37], [0.735, 0.31], [0.805, 0.37], [0.812, 0.5], [0.755, 0.575], [0.685, 0.53], [0.655, 0.48]];
      // 1) 画笔（默认朱红）圈出落日
      await page.click('.anno-tool[data-tool="pen"]');
      await dragOnCanvas(circle);
      assert.equal(await page.locator('#anno-count').innerText(), '1 笔涂画');
      assert.equal(await page.locator('#anno-hint').isVisible(), false);
      assert.equal(await page.locator('#anno-undo').isDisabled(), false);
      assert.equal(await page.locator('#anno-clear').isDisabled(), false);
      // 2) 荧光笔在画面下方划一道
      await page.click('.anno-tool[data-tool="marker"]');
      await page.click('.swatch[data-color="#ffd23f"]');
      await dragOnCanvas([[0.28, 0.72], [0.44, 0.7], [0.58, 0.71], [0.7, 0.69]]);
      assert.equal(await page.locator('#anno-count').innerText(), '2 笔涂画');
      // 3) 撤销应只移除荧光笔
      await page.click('#anno-undo');
      assert.equal(await page.locator('#anno-count').innerText(), '1 笔涂画');
      // 4) 橡皮擦沿画笔轨迹擦掉整笔
      await page.click('.anno-tool[data-tool="eraser"]');
      await dragOnCanvas([[0.655, 0.48], [0.672, 0.39], [0.72, 0.325], [0.77, 0.33]]);
      assert.equal(await page.locator('#anno-count').innerText(), '还没有涂画');
      assert.equal(await page.locator('#anno-clear').isDisabled(), true);
      // 撤销可恢复被擦掉的画笔
      await page.click('#anno-undo');
      assert.equal(await page.locator('#anno-count').innerText(), '1 笔涂画');
      // 5) 最终保留：朱红画笔圈出落日 + 琥珀荧光笔划出强调
      await page.click('.anno-tool[data-tool="pen"]');
      await page.click('.swatch[data-color="#ff5a3c"]');
      // 上面撤销后已经恢复了画笔；再画一条天空的线并换成青绿荧光笔
      await page.click('.anno-tool[data-tool="marker"]');
      await page.click('.swatch[data-color="#45d6c2"]');
      await dragOnCanvas([[0.28, 0.72], [0.46, 0.705], [0.68, 0.7]]);
      assert.equal(await page.locator('#anno-count').innerText(), '2 笔涂画');
      // 清空 → 撤销恢复，验证清空/撤销
      await page.click('#anno-clear');
      assert.equal(await page.locator('#anno-count').innerText(), '还没有涂画');
      await page.click('#anno-undo');
      assert.equal(await page.locator('#anno-count').innerText(), '2 笔涂画');
      await shot('04-note-editor-annotated.png');
    });

    // ============================================================
    await step('10 Ctrl+S 保存笔记：关闭编辑器、切到笔记页、写入 IndexedDB', async () => {
      await page.keyboard.press('Control+s');
      await hidden('#modal-note');
      await waitState(() => window.__frameLingo.notes.isEditorOpen() === false && window.__frameLingo.notes.notes[0]?.title === '天台上的夕阳（精读）', 8000, 'note saved');
      assert.equal(await page.locator('#tab-btn-notes').getAttribute('aria-selected'), 'true');
      const s = await state();
      const n = s.notes[0];
      assert.equal(n.title, '天台上的夕阳（精读）');
      assert.deepEqual(n.tags, ['日语', '夕阳', '第1集', '天台']);
      assert.match(n.content, /### 我的补充/);
      assert.deepEqual(n.comments, ['「こんなに」要重读，才有感叹的感觉。', '下次去天台看一次日落。']);
      assert.equal(n.strokes.length, 2);
      assert.deepEqual(n.strokes.map((x) => x.tool).sort(), ['marker', 'pen']);
      assert.equal(n.hasAnnotated, true);
      assert.equal(n.annotatedDiffers, true, '保存后应渲染带涂画的 annotatedImage');
      assert.ok(n.strokes.every((x) => x.n > 2), '笔画应包含多个采样点');
      // IndexedDB 实际持久化
      const persisted = await page.evaluate(() => new Promise((resolve, reject) => {
        const req = indexedDB.open('framelingo-db');
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction('notes', 'readonly');
          const all = tx.objectStore('notes').getAll();
          all.onsuccess = () => resolve(all.result.map((x) => ({ title: x.title, strokes: x.strokes.length, comments: x.comments.length, annotated: x.annotatedImage !== x.baseImage })));
          all.onerror = () => reject(all.error);
        };
      }));
      assert.equal(persisted.length, 1);
      assert.deepEqual(persisted[0], { title: '天台上的夕阳（精读）', strokes: 2, comments: 2, annotated: true });
      // 列表卡片
      assert.equal(await page.locator('#notes-list .note-card').count(), 1);
      const cardText = await page.locator('#notes-list .note-card').innerText();
      assert.match(cardText, /天台上的夕阳（精读）/);
      assert.match(cardText, /#日语/);
      assert.match(cardText, /#夕阳/);
      const marks = await page.locator('#notes-list .note-marks').innerText();
      assert.match(marks, /2/);
      assert.match(cardText, /示例片段/);
      const thumbOk = await page.locator('#notes-list .note-thumb img').evaluate((img) => img.complete && img.naturalWidth > 100);
      assert.equal(thumbOk, true, '笔记缩略图应能显示');
      assert.equal(await page.locator('#tab-notes-count').innerText(), '1');
      assert.match(await page.locator('#toasts').innerText(), /笔记已保存/);
      await shot('05-notes-list.png');
    });

    // ============================================================
    await step('11 最近观看与续播进度：回到首页 → 继续播放 → 从头播放', async () => {
      // 跳到第 3 句（6.62s），回首页保存进度
      await page.click('#tab-btn-subs');
      await page.click('#subs-list .cue-row[data-cue-index="2"]');
      await waitState(() => {
        const t = window.__frameLingo.player.getTime();
        return t > 6.4 && t < 6.9;
      }, 4000, 'seek to cue 2');
      await page.click('#brand-home');
      await visible('#landing');
      await waitState(() => window.__frameLingo.state.view === 'landing', 3000, 'home');
      await visible('#landing-recent');
      assert.equal(await page.locator('#recent-list .recent-card').count(), 1);
      const recentText = await page.locator('#recent-list .recent-card').innerText();
      assert.match(recentText, /示例片段 · 放学后的天台/);
      assert.match(recentText, /00:06/);
      assert.match(recentText, /WEBM/);
      const progress = await page.evaluate(() => JSON.parse(localStorage.getItem('fl.progress.v1') || '{}'));
      assert.ok(progress['demo:rooftop-v1'].time > 6.4 && progress['demo:rooftop-v1'].time < 7.0);
      await shot('06-landing-recent.png');

      // 点击最近观看 → 自动续播到 6.62s
      await page.click('#recent-list [data-action="open-recent"]');
      await visible('#workspace');
      await waitState(() => {
        const fl = window.__frameLingo;
        return fl.state.view === 'workspace' && fl.state.duration > 5 && fl.player.getTime() >= 6.3;
      }, 15000, 'resume from recent');
      const s = await state();
      assert.equal(s.video.key, 'demo:rooftop-v1');
      assert.equal(s.cues, 4, '示例重新打开时应再次载入字幕');
      await waitState(() => /明日も、ここで会える/.test(document.querySelector('#subtitle-overlay')?.innerText || ''), 3000, 'overlay after resume');
      const toastText = await page.locator('#toasts').innerText();
      assert.match(toastText, /已从 00:06 继续播放/);
      const restartBtn = page.locator('.toast-action', { hasText: '从头播放' });
      await restartBtn.waitFor({ state: 'visible' });
      await restartBtn.click();
      await waitState(() => window.__frameLingo.player.getTime() < 2, 3000, 'restart from 0');
      await page.keyboard.press('Space');
      await waitState(() => window.__frameLingo.player.video.paused === true, 3000, 'pause after restart');
      const prog2 = await page.evaluate(() => JSON.parse(localStorage.getItem('fl.progress.v1') || '{}'));
      assert.ok(prog2['demo:rooftop-v1'].time < 2, '从头播放后进度应已重置');
    });

    // ============================================================
    await step('12 刷新页面：笔记、设置、最近观看仍在；打开笔记恢复全部内容', async () => {
      await page.reload({ waitUntil: 'networkidle' });
      await waitState(() => window.__frameLingo && window.__frameLingo.notes.notes.length === 1, 10000, 'after reload init');
      assert.equal(await page.locator('#ai-status-dot').evaluate((el) => el.classList.contains('is-ok')), true, '设置应在刷新后保留');
      assert.equal((await state()).settings.model, 'mock-vision');
      await visible('#landing-recent');
      assert.equal(await page.locator('#recent-list .recent-card').count(), 1);
      assert.equal(await page.locator('#tab-notes-count').innerText(), '1');
      // 从最近观看打开示例
      await page.click('#recent-list [data-action="open-recent"]');
      await waitState(() => {
        const fl = window.__frameLingo;
        return fl.state.duration > 5 && fl.state.view === 'workspace';
      }, 15000, 'reopen demo after reload');
      await page.keyboard.press('Space'); // 暂停自动播放
      await waitState(() => window.__frameLingo.player.video.paused === true, 3000, 'pause demo');
      // 笔记页：搜索、仅本片
      await page.click('#tab-btn-notes');
      await visible('#notes-list .note-card');
      await page.fill('#notes-search', '不存在的关键词');
      assert.equal(await page.locator('#notes-list .note-card').count(), 0);
      assert.match(await page.locator('#notes-list').innerText(), /没有找到包含/);
      await page.fill('#notes-search', '天台');
      assert.equal(await page.locator('#notes-list .note-card').count(), 1);
      await page.fill('#notes-search', '');
      await page.click('#notes-filter-current');
      assert.equal(await page.locator('#notes-filter-current').getAttribute('aria-pressed'), 'true');
      assert.equal(await page.locator('#notes-list .note-card').count(), 1, '仅本片：demo 笔记应匹配当前示例视频');
      await page.click('#notes-filter-current');
      assert.equal(await page.locator('#notes-filter-current').getAttribute('aria-pressed'), 'false');

      // 打开编辑器核对持久化内容
      await page.click('#notes-list [data-action="open-note"]');
      await visible('#modal-note');
      assert.equal(await page.locator('#ne-content-mode button[data-mode="preview"]').evaluate((el) => el.classList.contains('active')), true, '重新打开已保存笔记默认预览');
      await visible('#ne-content-preview');
      assert.equal(await page.locator('#ne-content').isVisible(), false, '重新打开已保存笔记时正文编辑框隐藏');
      assert.equal(await page.inputValue('#ne-title'), '天台上的夕阳（精读）');
      assert.equal(await page.inputValue('#ne-tags'), '日语, 夕阳, 第1集, 天台');
      assert.match(await page.inputValue('#ne-content'), /### 我的补充/);
      assert.match(await page.inputValue('#ne-content'), /整句带着忍不住的感叹/);
      assert.equal(await page.locator('#ne-comments-list .comment-row').count(), 2);
      assert.equal(await page.locator('#ne-comments-list .comment-input').nth(0).inputValue(), '「こんなに」要重读，才有感叹的感觉。');
      assert.equal(await page.locator('#ne-comments-list .comment-input').nth(1).inputValue(), '下次去天台看一次日落。');
      assert.equal(await page.locator('#anno-count').innerText(), '2 笔涂画');
      assert.equal(await page.locator('#ne-save-state').innerText(), '', '重新打开不应为未保存状态');
      // 画布上确实恢复了笔画（非底图的透明/纯色区域有暖色像素）
      const strokePixels = await page.evaluate(() => {
        const c = document.querySelector('#anno-canvas');
        const data = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
        let warm = 0, cyan = 0;
        for (let i = 0; i < data.length; i += 4 * 37) {
          if (data[i] > 180 && data[i + 1] < 160 && data[i + 2] < 130) warm++;
          if (data[i] < 130 && data[i + 1] > 150 && data[i + 2] > 140) cyan++;
        }
        return { warm, cyan };
      });
      // 深色截图原本也有暖色（夕阳），所以只要求数量可观；检查 strokes 数据更直接
      const s = await state();
      assert.equal(s.notes[0].strokes.length, 2);
      assert.ok(strokePixels.warm > 50);
      await page.waitForTimeout(360); // 等编辑器打开动画结束再截图
      await shot('07-note-editor-restored.png');
    });

    // ============================================================
    await step('13 回到视频时间点 / 导出 Markdown 与 JSON / 删除与导入恢复', async () => {
      // 回到视频对应画面
      assert.equal(await page.locator('#ne-seek').isDisabled(), false);
      const noteTime = (await state()).notes[0].time;
      await page.click('#ne-seek');
      await hidden('#modal-note');
      await waitState(() => {
        const fl = window.__frameLingo;
        const t = fl.player.getTime();
        return Math.abs(t - fl.notes.notes[0].time) < 0.15 && fl.player.video.paused;
      }, 5000, 'seek back to note time');
      assert.ok(Math.abs((await state()).time - noteTime) < 0.15);
      assert.equal(await page.locator('#tab-btn-ai').getAttribute('aria-selected'), 'true');
      // 打开笔记 → 导出 Markdown
      await page.click('#tab-btn-notes');
      await page.click('#notes-list [data-action="open-note"]');
      await visible('#modal-note');
      const [mdDl] = await Promise.all([page.waitForEvent('download'), page.click('#ne-export')]);
      assert.match(mdDl.suggestedFilename(), /^天台上的夕阳（精读）.*\.md$|\.md$/);
      const mdPath = path.join(TMP_DIR, 'note.md');
      await mdDl.saveAs(mdPath);
      const md = fs.readFileSync(mdPath, 'utf8');
      assert.match(md, /^# 天台上的夕阳（精读）/);
      assert.match(md, /来自视频《示例片段 · 放学后的天台》/);
      assert.match(md, /!\[视频截图\]\(data:image\/jpeg;base64,/);
      assert.match(md, /#日语 #夕阳 #第1集 #天台/);
      assert.match(md, /### 我的补充/);
      assert.match(md, /## 我的批注/);
      assert.match(md, /1\. 「こんなに」要重读/);
      assert.match(md, /2\. 下次去天台看一次日落。/);
      assert.match(await page.locator('#toasts').innerText(), /已导出为 Markdown/);

      // 关闭编辑器（无改动）
      await page.click('#ne-close');
      await hidden('#modal-note');

      // 导出全部笔记 JSON
      const [jsonDl] = await Promise.all([page.waitForEvent('download'), page.click('#btn-notes-export')]);
      assert.match(jsonDl.suggestedFilename(), /^framelingo-notes-\d{8}\.json$/);
      const jsonPath = path.join(TMP_DIR, 'notes-backup.json');
      await jsonDl.saveAs(jsonPath);
      const backup = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
      assert.equal(backup.app, 'FrameLingo');
      assert.equal(backup.version, 1);
      assert.equal(backup.notes.length, 1);
      assert.equal(backup.notes[0].title, '天台上的夕阳（精读）');
      assert.ok(backup.notes[0].baseImage.startsWith('data:image/jpeg;base64,'));
      assert.ok(backup.notes[0].annotatedImage.startsWith('data:image/jpeg;base64,'));
      assert.equal(backup.notes[0].strokes.length, 2);
      assert.equal(backup.notes[0].comments.length, 2);

      // 删除：先取消确认，再确认删除
      await page.click('#notes-list [data-action="open-note"]');
      await visible('#modal-note');
      await page.click('#ne-delete');
      await visible('#modal-confirm');
      assert.match(await page.locator('#confirm-title').innerText(), /删除这条笔记/);
      await page.click('#confirm-cancel');
      await hidden('#modal-confirm');
      assert.ok(await page.locator('#modal-note').isVisible(), '取消后编辑器应保留');
      await page.click('#ne-delete');
      await visible('#modal-confirm');
      await page.click('#confirm-ok');
      await hidden('#modal-note');
      await waitState(() => window.__frameLingo.notes.notes.length === 0, 5000, 'note deleted');
      assert.equal(await page.locator('#tab-notes-count').innerText(), '0');
      assert.equal(await page.locator('#notes-list .note-card').count(), 0);
      assert.match(await page.locator('#notes-list').innerText(), /还没有笔记/);

      // 导入备份恢复
      await page.setInputFiles('#input-notes-import', jsonPath);
      await visible('#modal-confirm');
      assert.match(await page.locator('#confirm-title').innerText(), /导入笔记备份/);
      assert.match(await page.locator('#confirm-message').innerText(), /找到 1 条笔记/);
      await page.click('#confirm-ok');
      await waitState(() => window.__frameLingo.notes.notes.length === 1, 5000, 'note imported');
      await visible('#notes-list .note-card');
      assert.equal(await page.locator('#tab-notes-count').innerText(), '1');
      const s = await state();
      assert.equal(s.notes[0].title, '天台上的夕阳（精读）');
      assert.equal(s.notes[0].strokes.length, 2);
      assert.equal(s.notes[0].comments.length, 2);
      assert.match(await page.locator('#toasts').innerText(), /已导入 1 条笔记/);
    });

    // ============================================================
    await step('14 选择本地视频 + 字幕：作为新视频载入；仅本片筛选生效', async () => {
      await page.click('#tab-btn-ai');
      const [chooser] = await Promise.all([
        page.waitForEvent('filechooser', { timeout: 5000 }),
        page.click('#btn-open-video-top'),
      ]);
      assert.equal(chooser.isMultiple(), true, '视频选择应允许同时选中视频与字幕');
      await chooser.setFiles([DEMO_VIDEO, DEMO_SRT]);
      await waitState(() => {
        const fl = window.__frameLingo;
        return fl.state.view === 'workspace' && fl.state.video && fl.state.video.key.startsWith('file:') && fl.state.duration > 5;
      }, 15000, 'local video loaded');
      const s = await state();
      // 浏览器 File.lastModified 可能是整数毫秒，时间戳只比较前缀
      assert.ok(s.video.key.startsWith(`file:demo.webm:${fs.statSync(DEMO_VIDEO).size}:`), `本地视频 key 应含文件名与大小，实际 ${s.video.key}`);
      assert.equal(s.video.name, 'demo.webm');
      assert.equal(s.video.isDemo, false);
      assert.equal(s.cues, 4, '同名字幕 demo.srt 应自动匹配并载入');
      assert.equal(s.subName, 'demo.srt');
      assert.equal(s.paused, true, '本地文件打开后默认暂停，方便找到画面');
      assert.equal(await page.locator('#top-video-name').innerText(), 'demo.webm');
      assert.equal(s.recent.length, 2);
      assert.equal(s.recent[0].name, 'demo.webm');
      // 仅本片筛选：demo 笔记属于示例视频，不属于本地 demo.webm
      await page.click('#tab-btn-notes');
      await page.click('#notes-filter-current');
      assert.equal(await page.locator('#notes-list .note-card').count(), 0);
      assert.match(await page.locator('#notes-list').innerText(), /当前视频还没有笔记/);
      await page.click('#notes-filter-current');
      assert.equal(await page.locator('#notes-list .note-card').count(), 1);

      // 打开视频文件夹：自动读取文件夹里的全部 SRT / VTT 字幕并加入「字幕来源」选项（同名 demo.srt 仍为默认）
      assert.equal(await page.locator('#input-video-folder').getAttribute('webkitdirectory'), '');
      const folderDir = path.join(TMP_DIR, 'video-folder-with-subs');
      fs.rmSync(folderDir, { recursive: true, force: true });
      fs.mkdirSync(folderDir, { recursive: true });
      fs.copyFileSync(DEMO_VIDEO, path.join(folderDir, 'demo.webm'));
      fs.copyFileSync(DEMO_SRT, path.join(folderDir, 'demo.srt'));
      fs.writeFileSync(path.join(folderDir, 'demo.en.srt'), '1\n00:00:00,500 --> 00:00:02,000\nHey, look. The sunset is so close.\n\n2\n00:00:02,100 --> 00:00:04,600\nCan we meet here again tomorrow?\n', 'utf8');
      fs.writeFileSync(path.join(folderDir, 'other-notes.vtt'), 'WEBVTT\n\n00:00:00.500 --> 00:00:02.000\nAnother folder subtitle\n', 'utf8');
      await page.setInputFiles('#input-video-folder', folderDir);
      await waitState(() => {
        const fl = window.__frameLingo;
        return fl.state.video?.name === 'demo.webm' && fl.state.view === 'workspace'
          && fl.state.externalSubs?.length === 3 && fl.state.cues.length === 4 && fl.state.subName === 'demo.srt';
      }, 15000, 'folder video + all folder subtitles loaded');
      const folderSubs = await page.evaluate(() => {
        const fl = window.__frameLingo;
        return {
          names: fl.state.externalSubs.map((s) => s.name),
          subName: fl.state.subName,
          subKey: fl.state.video.key,
          options: Array.from(document.querySelectorAll('#subs-source-select option')).map((o) => [o.value, o.textContent]),
          selectValue: document.querySelector('#subs-source-select').value,
        };
      });
      assert.deepEqual(folderSubs.names, ['demo.srt', 'demo.en.srt', 'other-notes.vtt'], '文件夹里的字幕按同名优先排序后全部读入');
      assert.match(folderSubs.subKey, /^file:demo\.webm:/);
      assert.equal(folderSubs.subName, 'demo.srt');
      assert.deepEqual(folderSubs.options.map((o) => o[0]), ['external', 'external:1', 'external:2']);
      assert.match(folderSubs.options[0][1], /外挂字幕：demo\.srt/);
      assert.match(folderSubs.options[1][1], /外挂字幕：demo\.en\.srt/);
      assert.match(folderSubs.options[2][1], /外挂字幕：other-notes\.vtt/);
      assert.equal(folderSubs.selectValue, 'external');
      await page.click('#tab-btn-subs');
      await page.selectOption('#subs-source-select', 'external:1');
      await waitState(() => { const fl = window.__frameLingo; return fl.state.externalSub?.name === 'demo.en.srt' && fl.state.cues.length === 2; }, 5000, 'folder en subtitle selected');
      await page.evaluate(async () => { await window.__frameLingo.player.seekTo(0.7); });
      await waitState(() => /Hey, look\. The sunset is so close\./.test(document.querySelector('#subtitle-overlay')?.innerText || ''), 3000, 'folder en subtitle overlay');
      assert.match(await page.locator('#toasts').innerText(), /已切换到外挂字幕：demo\.en\.srt/);
      await shot('14-folder-subtitles.png');
      await page.selectOption('#subs-source-select', 'external');
      await waitState(() => { const fl = window.__frameLingo; return fl.state.externalSub?.name === 'demo.srt' && fl.state.cues.length === 4; }, 5000, 'folder primary subtitle back');
      assert.equal(await page.evaluate(() => document.querySelector('#subs-source-select').value), 'external');
    });

    // ============================================================
    await step('15 错误处理：401 → 错误卡片 → 改设置重试成功；原文回退仍可生成笔记', async () => {
      await page.click('#tab-btn-subs');
      await page.click('#subs-list .cue-row[data-cue-index="0"]');
      await waitState(() => window.__frameLingo.player.getTime() > 0.5 && window.__frameLingo.state.activeCueIndex === 0, 4000, 'seek cue 0 on local file');
      // 改成会 401 的模型
      await page.click('#btn-settings-top');
      await openSettings();
      await page.fill('#set-model', 'mock-401');
      await page.click('#btn-save-settings');
      await hidden('#modal-settings');
      await page.keyboard.press('a');
      await visible('#ai-panel .error-card', 12000);
      const errText = await page.locator('#ai-panel .error-card').innerText();
      assert.match(errText, /HTTP 401/);
      assert.match(errText, /API Key 无效/);
      assert.ok(await page.locator('#ai-panel .frame-card img').count() === 1, '错误状态应保留这一帧的截图');
      assert.equal(await page.locator('#ai-panel [data-action="retry"]').count(), 1);
      assert.equal(await page.locator('#ai-panel [data-action="open-settings"]').count(), 1);
      assert.equal(await page.locator('#btn-analyze').isDisabled(), false);
      await shot('08-ai-error.png');

      // 从错误卡片打开设置，改回好模型后重试
      await page.click('#ai-panel [data-action="open-settings"]');
      await openSettings();
      await page.fill('#set-model', 'mock-vision');
      await page.click('#btn-save-settings');
      await hidden('#modal-settings');
      await page.click('#ai-panel [data-action="retry"]');
      await visible('#ai-panel .ai-result', 12000);
      const okReq = mock.state.requests.at(-1);
      assert.equal(okReq.kind, 'analyze');
      assert.match(okReq.userText, /夕日がこんなに近いよ/);
      assert.equal(await page.locator('#ai-panel .line-card').count(), 2);

      // 非 JSON 回复回退
      await page.click('#btn-settings-top');
      await openSettings();
      await page.fill('#set-model', 'mock-loose');
      await page.click('#btn-save-settings');
      await hidden('#modal-settings');
      await page.keyboard.press('a');
      await visible('#ai-panel .raw-result', 12000);
      const rawText = await page.locator('#ai-panel .raw-result').innerText();
      assert.match(rawText, /这是一段没有按 JSON 输出的讲解/);
      assert.match(await page.locator('#ai-panel').innerText(), /模型没有按结构化格式回复/);
      await shot('09-ai-fallback.png');
      await page.click('#ai-panel [data-action="generate-note"]');
      await visible('#modal-note');
      await waitState(() => window.__frameLingo.notes.notes.length === 2, 8000, 'fallback note created');
      assert.match(await page.inputValue('#ne-title'), /这是一段没有按 JSON 输出的讲解/);
      assert.match(await page.inputValue('#ne-content'), /第二行：模型偶尔也会忘记格式/);
      assert.equal(await page.inputValue('#ne-tags'), '');
      await page.click('#ne-close');
      await hidden('#modal-note');
      await page.click('#tab-btn-notes');
      assert.equal(await page.locator('#notes-list .note-card').count(), 2);
      assert.equal(await page.locator('#tab-notes-count').innerText(), '2');

      // 把设置恢复为可用模型，方便后续手工使用
      await page.click('#btn-settings-top');
      await openSettings();
      await page.fill('#set-model', 'mock-vision');
      await page.click('#btn-save-settings');
      await hidden('#modal-settings');
    });

    // ============================================================
    await step('16 取消解析（慢响应被忽略）、逐帧/快退快捷键、帮助弹窗与 Esc', async () => {
      // 让 Mock 变慢，制造可取消的加载状态
      mock.state.delayMs = 2500;
      await page.keyboard.press('a');
      await waitState(() => window.__frameLingo.state.ai.status === 'loading', 4000, 'slow ai loading');
      const cancelBtn = page.locator('#ai-panel [data-action="cancel-analysis"]');
      await cancelBtn.waitFor({ state: 'visible' });
      assert.match(await page.locator('#ai-panel .ai-thinking').innerText(), /AI 正在读这一帧/);
      await cancelBtn.click();
      await waitState(() => window.__frameLingo.state.ai.status === 'idle', 3000, 'analysis cancelled');
      assert.match(await page.locator('#toasts').innerText(), /已取消解析/);
      await visible('#ai-panel .ai-idle');
      assert.equal(await page.locator('#btn-analyze').isDisabled(), false);
      assert.equal(await page.locator('#btn-analyze-label').innerText(), 'AI 解析本帧');
      // 等上游的慢响应返回，取消后的晚到结果不应覆盖 idle 状态
      await page.waitForTimeout(2900);
      assert.equal((await state()).aiStatus, 'idle', '取消后晚到的响应应被忽略');
      assert.equal(await page.locator('#ai-panel .ai-result').count(), 0);
      mock.state.delayMs = 450;
      await shot('10-ai-idle-ready.png');

      // 逐帧与 ±5s 快捷键（当前处于暂停状态）
      assert.equal((await state()).paused, true);
      const t0 = (await state()).time;
      await page.keyboard.press('.');
      await waitState((t) => window.__frameLingo.player.getTime() > t + 0.005, 3000, 'frame step forward', t0);
      const t1 = (await state()).time;
      assert.ok(t1 > t0 && t1 - t0 < 0.2, `逐帧前进应只走一帧左右，实际 ${t0} → ${t1}`);
      await page.keyboard.press(',');
      await page.waitForFunction((t) => window.__frameLingo.player.getTime() < t - 0.005, t1, { timeout: 3000, polling: 50 }).catch(() => {
        throw new Error('逐帧后退应让时间回退');
      });
      const t2 = (await state()).time;
      assert.ok(t2 < t1 && t1 - t2 < 0.2, `逐帧后退应只退一帧左右，实际 ${t1} → ${t2}`);
      await page.keyboard.press('ArrowRight');
      await page.waitForFunction((t) => window.__frameLingo.player.getTime() > t + 4.5, t2, { timeout: 3000, polling: 50 }).catch(() => {
        throw new Error('→ 应快进约 5 秒');
      });
      const t3 = (await state()).time;
      assert.ok(t3 - t2 > 4.5 && t3 - t2 < 5.6, `→ 应快进约 5 秒，实际 ${t2} → ${t3}`);
      await page.keyboard.press('ArrowLeft');
      await page.waitForFunction((t) => window.__frameLingo.player.getTime() < t - 4.5, t3, { timeout: 3000, polling: 50 }).catch(() => {
        throw new Error('← 应快退约 5 秒');
      });

      // 帮助弹窗：? 打开、Esc 关闭
      await page.keyboard.press('?');
      await visible('#modal-help');
      assert.match(await page.locator('#modal-help').innerText(), /快捷键/);
      await shot('11-help.png');
      await page.keyboard.press('Escape');
      await hidden('#modal-help');
    });

    // ============================================================
    await step('17 运行期无脚本错误', async () => {
      const realErrors = pageErrors.map((e) => String(e?.stack || e));
      assert.deepEqual(realErrors, [], '页面不应出现未捕获的脚本错误');
      const badConsole = consoleErrors.filter((t) => !/Failed to load resource: the server responded with a status of 401/.test(t));
      assert.deepEqual(badConsole, [], '控制台不应有意外错误');
    });
  } finally {
    if (failedCount() > 0) {
      console.log('\n--- 本机服务输出（最后 2000 字）---');
      console.log(app.getOutput().slice(-2000));
    }
    await context.close().catch(() => {});
    await browser.close().catch(() => {});
    await app.stop();
    await mock.close();
    try { fs.rmSync(TMP_DIR, { recursive: true, force: true }); } catch { /* noop */ }
  }

  function failedCount() { return results.filter((r) => !r.ok).length; }
}

let exitCode = 0;
try {
  await main();
  exitCode = results.some((r) => !r.ok) ? 1 : 0;
} catch (err) {
  exitCode = 1;
  console.error(`\n  \x1b[31m✗ 测试中断：${currentStepLabel()}\x1b[0m`);
  console.error(String(err?.stack || err).split('\n').slice(0, 6).join('\n'));
}
function currentStepLabel() { return results.at(-1)?.name || '(未知步骤)'; }

const passed = results.filter((r) => r.ok).length;
const failed = results.filter((r) => !r.ok).length;
console.log(`\n  冒烟测试完成：${passed} 通过，${failed} 失败，总耗时 ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
console.log(`  截图目录：${SHOT_DIR}`);
process.exit(exitCode);
