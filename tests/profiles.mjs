// 多模型档案测试（v1.2 要求 1）：存储层 / 旧设置迁移 / 设置胶囊条（新建·复制·重命名·删除·切换·测试连接）/
// 取消不落盘 / 至少保留 1 个 / 快速切换浮层 / 加载中切模型不打断 / 缓存签名 / 笔记导出不含 API Key。
// 运行：npm run test:profiles（也包含在 npm test 里）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { importPlaywright, findChromium } from '../scripts/browser-env.mjs';
import { startMockAI } from './mock-ai.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SHOT_DIR = path.join(ROOT, 'tests', 'screenshots');
const DEMO_VIDEO = path.join(ROOT, 'public', 'demo', 'demo.webm');
const DEMO_SRT = path.join(ROOT, 'public', 'demo', 'demo.srt');
const TMP_DIR = path.join(os.tmpdir(), 'framelingo-profiles');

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

// 模块层用：内存版 localStorage（ai.js 的档案存取都经由 localStorage）
function installMemoryStorage() {
  const mem = new Map();
  const fake = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => { mem.set(String(k), String(v)); },
    removeItem: (k) => { mem.delete(k); },
    clear: () => mem.clear(),
    key: (i) => Array.from(mem.keys())[i] ?? null,
    get length() { return mem.size; },
  };
  Object.defineProperty(globalThis, 'localStorage', { value: fake, configurable: true, writable: true });
  return mem;
}

const results = [];
const startedAt = Date.now();
const failedCount = () => results.filter((r) => !r.ok).length;

async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  fs.mkdirSync(TMP_DIR, { recursive: true });
  assert.ok(fs.existsSync(DEMO_VIDEO), '缺少 public/demo/demo.webm，请先执行 npm run demo:build');
  assert.ok(fs.existsSync(DEMO_SRT), '缺少 public/demo/demo.srt');

  // ============================================================
  // P1：模块层（Node，不启动浏览器）
  // ============================================================
  let moduleStep = null;
  const mem = installMemoryStorage();
  const ai = await import('../public/js/ai.js');

  const runModule = async (name, fn) => {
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

  await runModule('P1 模块：多档案存储、旧设置迁移、全局偏好、切换、签名与命名规整', async () => {
    assert.equal(ai.PROFILE_NAME_MAX, 24);
    assert.equal(ai.PROFILES_KEY, 'fl.profiles.v1');
    assert.equal(ai.ACTIVE_PROFILE_KEY, 'fl.activeProfile.v1');
    assert.equal(ai.PREFS_KEY, 'fl.prefs.v1');
    assert.equal(ai.loadProfilesStore(), null);
    assert.equal(ai.activeProfileId(), '');

    // 旧设置（只有 fl.settings.v1）自动迁移为首个档案 + 全局偏好
    const legacy = {
      provider: 'custom', protocol: 'openai', baseUrl: 'https://legacy.test/v1', apiKey: 'sk-legacy',
      model: 'legacy-vision', lang: 'ja', mode: 'cet', tokenMode: '720p', extraPrompt: '旧偏好',
    };
    mem.set('fl.settings.v1', JSON.stringify(legacy));
    assert.equal(ai.loadProfilesStore(), null, '迁移前没有档案库');
    const migrated = ai.loadSettings();
    assert.equal(migrated.model, 'legacy-vision');
    assert.equal(migrated.apiKey, 'sk-legacy');
    assert.equal(migrated.baseUrl, 'https://legacy.test/v1');
    assert.equal(migrated.lang, 'ja');
    assert.equal(migrated.mode, 'cet');
    assert.equal(migrated.tokenMode, '720p');
    assert.equal(migrated.extraPrompt, '旧偏好');

    const store0 = ai.loadProfilesStore();
    assert.ok(store0, '迁移后应有 fl.profiles.v1');
    assert.equal(store0.profiles.length, 1);
    assert.equal(store0.profiles[0].model, 'legacy-vision');
    assert.equal(store0.profiles[0].apiKey, 'sk-legacy');
    assert.equal(store0.profiles[0].name, ai.defaultProfileName(legacy));
    assert.equal(store0.activeId, store0.profiles[0].id);
    assert.equal(mem.get('fl.activeProfile.v1'), store0.activeId, 'fl.activeProfile.v1 记录当前档案 id');
    assert.deepEqual(ai.loadPrefs(), { lang: 'ja', mode: 'cet', tokenMode: '720p', extraPrompt: '旧偏好' });
    assert.equal(JSON.parse(mem.get('fl.settings.v1')).model, 'legacy-vision', '兼容键 fl.settings.v1 继续保留');
    assert.equal(JSON.parse(mem.get('fl.settings.v1')).apiKey, 'sk-legacy');

    // 命名规整：去空白、截断 24 字、空名回退默认名
    const long = ai.normalizeProfile({ ...legacy, name: '  一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十  ' });
    assert.equal(long.name.length, 24);
    assert.equal(ai.normalizeProfile({ ...legacy, name: '   ' }).name, ai.defaultProfileName(legacy));
    assert.equal(ai.normalizeProfile({ ...legacy, name: 'A   B' }).name, 'A B');
    const fresh = ai.newProfileDraft({ name: '新档案' });
    assert.equal(fresh.name, '新档案');
    assert.match(fresh.id, /^p_/);
    assert.equal(fresh.apiKey, '');
    assert.equal(fresh.lastTest, null);

    // 两个档案 + 全局偏好：各自保存厂商/模型/Key，偏好全局共用
    const now = Date.now();
    const p1 = ai.normalizeProfile({ ...legacy, name: '旧档', createdAt: now, updatedAt: now, lastTest: { ok: true, at: now, message: 'OK' } });
    const p2 = ai.normalizeProfile({
      provider: 'openai', protocol: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-two', model: 'gpt-vision',
      name: '第二档', createdAt: now, updatedAt: now,
    });
    assert.notEqual(p1.id, p2.id);
    const saved = ai.persistSettingsState({ activeId: p2.id, profiles: [p1, p2] }, { lang: 'zh-CN', mode: 'n2', tokenMode: '480p', extraPrompt: '全局偏好' });
    assert.ok(saved);
    assert.equal(saved.store.profiles.length, 2);
    assert.equal(saved.settings.model, 'gpt-vision');
    assert.equal(saved.settings.apiKey, 'sk-two');
    assert.equal(saved.settings.mode, 'n2');
    assert.equal(saved.settings.tokenMode, '480p');
    assert.equal(saved.settings.extraPrompt, '全局偏好');
    assert.equal(JSON.parse(mem.get('fl.profiles.v1')).profiles.length, 2);
    assert.equal(mem.get('fl.activeProfile.v1'), p2.id);
    assert.equal(JSON.parse(mem.get('fl.settings.v1')).model, 'gpt-vision', '兼容键写入当前档案 + 偏好的合并结果');
    assert.equal(JSON.parse(mem.get('fl.settings.v1')).mode, 'n2');
    assert.deepEqual(JSON.parse(mem.get('fl.prefs.v1')), { lang: 'zh-CN', mode: 'n2', tokenMode: '480p', extraPrompt: '全局偏好' });

    // 快速切换：激活 p1 → 设置回到 p1 的厂商/模型/Key，但偏好仍全局共用
    const switched = ai.setActiveProfile(p1.id);
    assert.equal(switched.model, 'legacy-vision');
    assert.equal(switched.apiKey, 'sk-legacy');
    assert.equal(switched.baseUrl, 'https://legacy.test/v1');
    assert.equal(switched.mode, 'n2', '偏好全局共用');
    assert.equal(switched.tokenMode, '480p');
    assert.equal(switched.extraPrompt, '全局偏好');
    assert.equal(ai.activeProfileId(), p1.id);
    assert.equal(mem.get('fl.activeProfile.v1'), p1.id);
    assert.equal(JSON.parse(mem.get('fl.settings.v1')).model, 'legacy-vision');
    const afterSwitch = ai.loadProfilesStore();
    assert.equal(afterSwitch.profiles.find((p) => p.id === p2.id).apiKey, 'sk-two', '切换不改写其他档案');
    assert.equal(afterSwitch.profiles.find((p) => p.id === p1.id).lastTest.ok, true);
    assert.equal(ai.setActiveProfile('p_missing'), null, '不存在的档案不切换');
    assert.equal(ai.activeProfileId(), p1.id);
    assert.equal(ai.setActiveProfile(''), null);

    // 损坏/重复数据的规整
    const dedup = ai.normalizeProfilesStore({ activeId: 'nope', profiles: [p1, { ...p1 }, { ...p2 }] });
    assert.equal(dedup.profiles.length, 3);
    assert.equal(new Set(dedup.profiles.map((p) => p.id)).size, 3, '重复 id 重新生成');
    assert.equal(dedup.activeId, dedup.profiles[0].id, '无效 activeId 回退到第一个');
    assert.equal(ai.normalizeProfilesStore({ profiles: [] }), null);
    assert.equal(ai.normalizeProfilesStore(null), null);
    assert.equal(ai.persistSettingsState({ profiles: [] }, {}), null);
    // 没有档案库时 loadSettings 返回默认设置（不改写存储）
    mem.clear();
    const dflt = ai.loadSettings();
    assert.equal(dflt.model, ai.DEFAULT_SETTINGS.model);
    assert.equal(mem.get('fl.profiles.v1'), undefined, '默认设置不会凭空写档案库');

    // 模型签名：影响解析的字段变化才变，API Key 不影响
    const base = { provider: 'custom', protocol: 'openai', baseUrl: 'https://legacy.test/v1', apiKey: 'sk-a', model: 'm-a', lang: 'zh-CN', mode: 'n2', tokenMode: 'standard', extraPrompt: 'x' };
    assert.equal(ai.profileSignature(base), ai.profileSignature({ ...base, apiKey: 'sk-completely-different' }), 'API Key 不进签名');
    assert.equal(ai.profileSignature(base), ai.profileSignature({ ...base, baseUrl: 'https://legacy.test/v1/' }), '末尾斜杠不算变化');
    assert.notEqual(ai.profileSignature(base), ai.profileSignature({ ...base, model: 'm-b' }));
    assert.notEqual(ai.profileSignature(base), ai.profileSignature({ ...base, baseUrl: 'https://other.test/v1' }));
    assert.notEqual(ai.profileSignature(base), ai.profileSignature({ ...base, mode: 'general' }));
    assert.notEqual(ai.profileSignature(base), ai.profileSignature({ ...base, tokenMode: 'text' }));
    assert.notEqual(ai.profileSignature(base), ai.profileSignature({ ...base, extraPrompt: 'y' }));
    assert.notEqual(ai.profileSignature(base), ai.profileSignature({ ...base, lang: 'en' }));
    assert.notEqual(ai.profileSignature(base), ai.profileSignature({ ...base, protocol: 'anthropic' }));
  });
  moduleStep = true;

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
      try { await page.screenshot({ path: path.join(SHOT_DIR, '_profiles_failure.png') }); } catch { /* noop */ }
      throw err;
    }
  };
  const shot = (name) => page.screenshot({ path: path.join(SHOT_DIR, name) });
  const visible = (sel) => page.locator(sel).first().waitFor({ state: 'visible' });
  const hidden = (sel) => page.locator(sel).first().waitFor({ state: 'hidden' });
  const waitState = (fn, timeout = 10000, label = 'state') => page.waitForFunction(fn, null, { timeout }).catch((err) => {
    throw new Error(`等待条件超时（${label}）：${err.message.split('\n')[0]}`);
  });
  const ls = (key) => page.evaluate((k) => { const v = localStorage.getItem(k); return v ? JSON.parse(v) : null; }, key);
  const rawLs = (key) => page.evaluate((k) => localStorage.getItem(k), key);
  const clearToasts = () => page.evaluate(() => { document.querySelector('#toasts')?.replaceChildren(); });
  const toastText = () => page.locator('#toasts').innerText();
  const pillNames = () => page.locator('#profile-pills .profile-pill').evaluateAll((els) => els.map((e) => e.querySelector('span')?.textContent || ''));
  const activePillName = () => page.locator('#profile-pills .profile-pill.is-active span').innerText();
  const pill = (name) => page.locator('#profile-pills .profile-pill', { hasText: name }).first();
  const openSettings = async () => {
    await page.click('#btn-settings-top');
    await page.locator('#modal-settings:not(.hidden)').waitFor({ state: 'visible' });
  };
  const cancelSettings = async () => {
    await page.click('#modal-settings .sheet-foot [data-close="settings"]');
    await hidden('#modal-settings');
  };
  const saveSettings = async () => {
    await page.click('#btn-save-settings');
    await hidden('#modal-settings');
  };
  const waitLanding = () => waitState(() => window.__frameLingo?.state?.view === 'landing', 12000, 'landing');
  const reloadApp = async () => {
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitState(() => Boolean(window.__frameLingo), 15000, 'app init after reload');
    await waitLanding();
  };
  const analyzeReqs = () => mock.state.requests.filter((r) => r.kind === 'analyze');
  const fillProfileFields = async ({ baseUrl, apiKey, model, extra, mode }) => {
    await page.selectOption('#set-provider', 'custom');
    await page.fill('#set-baseurl', baseUrl);
    await page.fill('#set-apikey', apiKey);
    await page.fill('#set-model', model);
    if (extra != null) await page.fill('#set-extra', extra);
    if (mode != null) await page.selectOption('#set-mode', mode);
  };
  let defaults = null;

  try {
    // ============================================================
    await step('P2 首次打开：设置里只有 1 个档案草稿，改字段后取消不会写入任何本地存储', async () => {
      await page.goto(app.baseURL + '/', { waitUntil: 'domcontentloaded' });
      await waitState(() => Boolean(window.__frameLingo), 15000, 'app init');
      await waitLanding();
      assert.equal(await ls('fl.profiles.v1'), null);
      assert.equal(await ls('fl.settings.v1'), null);
      assert.equal(await ls('fl.prefs.v1'), null);
      defaults = await page.evaluate(async () => {
        const mod = await import('/js/ai.js');
        const s = mod.loadSettings();
        return { name: mod.defaultProfileName(s), model: s.model, provider: s.provider };
      });
      await openSettings();
      assert.equal(await page.locator('#profile-strip').isVisible(), true);
      assert.deepEqual(await pillNames(), [defaults.name]);
      assert.equal(await page.locator('#profile-pills .profile-pill.is-active').count(), 1);
      assert.equal(await activePillName(), defaults.name);
      assert.equal(await page.locator('#profile-pills .profile-pill-dot.is-ok').count(), 0, '未配置 Key 时不亮就绪点');
      const meta = await page.locator('#profile-active-meta').innerText();
      assert.match(meta, /尚未测试连接/);
      assert.equal(await page.locator('#profile-rename-form').isVisible(), false);
      assert.match(await page.locator('#settings-lexicon-meta').innerText(), /内置词表始终启用/);
      await shot('v12-profiles-01-first-open.png');

      // 改字段但不保存：直接取消
      await page.fill('#set-model', '草稿不该保存');
      await page.fill('#set-apikey', 'sk-draft-unsaved');
      await cancelSettings();
      assert.equal(await ls('fl.profiles.v1'), null, '取消后不写 fl.profiles.v1');
      assert.equal(await ls('fl.settings.v1'), null, '取消后不写 fl.settings.v1');
      assert.equal(await ls('fl.prefs.v1'), null, '取消后不写 fl.prefs.v1');
      const memModel = await page.evaluate(() => window.__frameLingo.state.settings.model);
      assert.notEqual(memModel, '草稿不该保存');
      assert.equal(await page.locator('#modal-settings').isVisible(), false);

      // 再次打开：表单回到已保存状态，草稿没有泄漏
      await openSettings();
      assert.equal(await page.inputValue('#set-model'), defaults.model);
      assert.equal(await page.inputValue('#set-apikey'), '');
      assert.equal(await page.locator('#profile-pills .profile-pill').count(), 1);
      assert.equal(await page.locator('#profile-pills .profile-pill-dot.is-ok').count(), 0);
      // 这次用右上角关闭按钮关闭，同样不写入
      await page.click('#modal-settings .icon-close[data-close="settings"]');
      await hidden('#modal-settings');
      assert.equal(await ls('fl.profiles.v1'), null);
    });

    // ============================================================
    await step('P3 设置胶囊条：测试连接只写草稿；重命名 / 新建 / 切换 / 复制 / 删除，保存后持久化并在刷新后保留', async () => {
      await openSettings();
      await fillProfileFields({ baseUrl: mock.baseUrl, apiKey: 'sk-prof-a', model: 'mock-vision', extra: '全局语气要求' });
      await clearToasts();
      await page.click('#btn-test-ai');
      await visible('#settings-test-result.is-ok');
      assert.match(await page.locator('#settings-test-result').innerText(), /连接成功/);
      assert.equal(await page.locator('#profile-pills .profile-pill-dot.is-ok').count(), 1, '测试成功的档案亮就绪点');
      assert.match(await page.locator('#profile-active-meta').innerText(), /上次测试成功/);
      assert.equal(await ls('fl.profiles.v1'), null, '测试结果只是草稿，不落盘');
      assert.equal(analyzeReqs().length, 0);

      // 重命名：空名被拒绝且保留输入框
      await clearToasts();
      await page.click('#profile-strip [data-profile-action="rename"]');
      await visible('#profile-rename-form');
      assert.equal(await page.inputValue('#profile-rename-input'), defaults.name);
      await page.fill('#profile-rename-input', '   ');
      await page.click('#profile-rename-ok');
      assert.match(await toastText(), /档案名称不能为空/);
      assert.equal(await page.locator('#profile-rename-form').isVisible(), true);
      assert.equal(await page.inputValue('#profile-rename-input'), '   ', '校验失败保留用户输入');
      // 重命名成功：胶囊更新，提示保存后生效
      await clearToasts();
      await page.fill('#profile-rename-input', '主模型');
      await page.click('#profile-rename-ok');
      await hidden('#profile-rename-form');
      assert.deepEqual(await pillNames(), ['主模型']);
      assert.match(await toastText(), /保存设置后生效/);
      assert.equal(await ls('fl.profiles.v1'), null);

      // 新建：新档案用默认预设，不带上一个档案的 Key / 模型
      await clearToasts();
      await page.click('#profile-strip [data-profile-action="new"]');
      assert.deepEqual(await pillNames(), ['主模型', '新模型档案']);
      assert.equal(await activePillName(), '新模型档案');
      assert.equal(await page.inputValue('#set-model'), defaults.model);
      assert.equal(await page.inputValue('#set-provider'), defaults.provider);
      assert.equal(await page.inputValue('#set-apikey'), '');
      assert.equal(await page.inputValue('#set-extra'), '全局语气要求', '附加要求是全局偏好');
      assert.equal(await page.locator('#profile-pills .profile-pill-dot.is-ok').count(), 1, '新档案未配置，只有主模型就绪');
      assert.equal(await page.locator('#profile-pills .profile-pill.is-active .profile-pill-dot.is-ok').count(), 0);
      assert.match(await page.locator('#profile-active-meta').innerText(), /尚未测试连接/);
      // 配置第二个档案 + 切到「日语 N2」（全局偏好）
      await fillProfileFields({ baseUrl: mock.baseUrl, apiKey: 'sk-prof-b', model: 'mock-vision-b', mode: 'n2' });

      // 切回主模型：字段回到主模型，全局偏好（学习模式）保持不变
      await pill('主模型').click();
      assert.equal(await activePillName(), '主模型');
      assert.equal(await page.inputValue('#set-provider'), 'custom');
      assert.equal(await page.inputValue('#set-baseurl'), mock.baseUrl);
      assert.equal(await page.inputValue('#set-apikey'), 'sk-prof-a');
      assert.equal(await page.inputValue('#set-model'), 'mock-vision');
      assert.equal(await page.inputValue('#set-extra'), '全局语气要求', '附加要求全局共用');
      assert.equal(await page.inputValue('#set-mode'), 'n2', '学习偏好全局共用');
      assert.match(await page.locator('#profile-active-meta').innerText(), /上次测试成功/);
      assert.equal(await page.locator('#profile-pills .profile-pill-dot.is-ok').count(), 2, '两个配置完整的档案都亮就绪点');
      assert.equal(await page.locator('#profile-pills .profile-pill.is-active .profile-pill-dot.is-ok').count(), 1);

      // 复制：同名自动去重、lastTest 不复制
      await clearToasts();
      await page.click('#profile-strip [data-profile-action="duplicate"]');
      assert.deepEqual(await pillNames(), ['主模型', '新模型档案', '主模型 副本']);
      assert.equal(await activePillName(), '主模型 副本');
      assert.equal(await page.inputValue('#set-model'), 'mock-vision');
      assert.equal(await page.inputValue('#set-apikey'), 'sk-prof-a');
      assert.match(await toastText(), /已复制为模型档案「主模型 副本」/);
      assert.match(await page.locator('#profile-active-meta').innerText(), /尚未测试连接/);
      assert.equal(await page.locator('#profile-pills .profile-pill-dot.is-ok').count(), 3, '三个配置完整的档案都亮就绪点，但副本没有测试记录');
      assert.equal(await page.locator('#profile-pills .profile-pill.is-active .profile-pill-dot.is-ok').count(), 1);
      // 再次复制：副本的副本自动编号为「主模型 副本 2」
      await page.click('#profile-strip [data-profile-action="duplicate"]');
      assert.deepEqual(await pillNames(), ['主模型', '新模型档案', '主模型 副本', '主模型 副本 2']);
      assert.equal(await activePillName(), '主模型 副本 2');
      // 给它改名，后面用于删除
      await page.click('#profile-strip [data-profile-action="rename"]');
      await visible('#profile-rename-form');
      assert.equal(await page.inputValue('#profile-rename-input'), '主模型 副本 2');
      await page.fill('#profile-rename-input', '备用模型');
      await page.click('#profile-rename-ok');
      await hidden('#profile-rename-form');
      assert.deepEqual(await pillNames(), ['主模型', '新模型档案', '主模型 副本', '备用模型']);
      await shot('v12-profiles-02-strip-draft.png');

      // 删除：先取消，再确认；删除后激活相邻档案
      await clearToasts();
      await page.click('#profile-strip [data-profile-action="delete"]');
      await visible('#modal-confirm');
      assert.match(await page.locator('#confirm-title').innerText(), /备用模型/);
      await shot('v12-profiles-03-delete-confirm.png');
      await page.click('#confirm-cancel');
      await hidden('#modal-confirm');
      assert.deepEqual(await pillNames(), ['主模型', '新模型档案', '主模型 副本', '备用模型'], '取消删除不改动草稿');
      await page.click('#profile-strip [data-profile-action="delete"]');
      await visible('#modal-confirm');
      await page.click('#confirm-ok');
      await hidden('#modal-confirm');
      await waitState(() => document.querySelectorAll('#profile-pills .profile-pill').length === 3, 3000, 'pill removed');
      assert.deepEqual(await pillNames(), ['主模型', '新模型档案', '主模型 副本']);
      assert.equal(await activePillName(), '主模型 副本', '删除后激活相邻档案');
      assert.equal(await page.inputValue('#set-model'), 'mock-vision');
      assert.equal(await page.inputValue('#set-apikey'), 'sk-prof-a');
      assert.match(await page.locator('#profile-active-meta').innerText(), /尚未测试连接/);
      assert.equal(await ls('fl.profiles.v1'), null, '删除也只是草稿，保存前不落盘');

      // 选中主模型并保存
      await pill('主模型').click();
      await clearToasts();
      await saveSettings();
      assert.match(await toastText(), /模型设置已保存：主模型 · mock-vision/);

      const store = await ls('fl.profiles.v1');
      assert.equal(store.profiles.length, 3);
      assert.deepEqual(store.profiles.map((p) => p.name), ['主模型', '新模型档案', '主模型 副本']);
      const a = store.profiles[0];
      const b = store.profiles[1];
      const copy = store.profiles[2];
      assert.equal(a.model, 'mock-vision');
      assert.equal(a.apiKey, 'sk-prof-a');
      assert.equal(a.lastTest?.ok, true, '测试连接结果随保存持久化');
      assert.equal(b.model, 'mock-vision-b');
      assert.equal(b.apiKey, 'sk-prof-b');
      assert.equal(b.lastTest, null);
      assert.equal(copy.model, 'mock-vision');
      assert.equal(copy.apiKey, 'sk-prof-a');
      assert.equal(copy.lastTest, null);
      assert.notEqual(copy.id, a.id);
      assert.notEqual(b.id, a.id);
      assert.equal(store.activeId, a.id);
      assert.equal(await rawLs('fl.activeProfile.v1'), a.id);
      assert.deepEqual(await ls('fl.prefs.v1'), { lang: 'zh-CN', mode: 'n2', tokenMode: 'standard', extraPrompt: '全局语气要求' }, '全局偏好：语言 / 学习模式 / 省 Token / 附加要求');
      const legacy = await ls('fl.settings.v1');
      assert.equal(legacy.model, 'mock-vision');
      assert.equal(legacy.apiKey, 'sk-prof-a');
      assert.equal(legacy.mode, 'n2', '兼容键写入当前档案 + 全局偏好');
      assert.equal(legacy.extraPrompt, '全局语气要求');
      assert.equal(legacy.tokenMode, 'standard');
      assert.equal(legacy.lang, 'zh-CN');
      assert.equal(await page.locator('#ai-status-dot').evaluate((el) => el.classList.contains('is-ok')), true);

      // 刷新：当前档案、全部档案与测试结果都保留
      await reloadApp();
      assert.equal(await page.evaluate(() => window.__frameLingo.state.settings.model), 'mock-vision');
      assert.equal(await page.evaluate(() => window.__frameLingo.state.settings.mode), 'n2');
      await openSettings();
      assert.deepEqual(await pillNames(), ['主模型', '新模型档案', '主模型 副本']);
      assert.equal(await activePillName(), '主模型');
      assert.match(await page.locator('#profile-active-meta').innerText(), /上次测试成功/);
      assert.equal(await page.inputValue('#set-model'), 'mock-vision');
      assert.equal(await page.inputValue('#set-apikey'), 'sk-prof-a');
      await pill('新模型档案').click();
      assert.equal(await page.inputValue('#set-model'), 'mock-vision-b');
      assert.equal(await page.inputValue('#set-apikey'), 'sk-prof-b');
      assert.equal(await page.inputValue('#set-extra'), '全局语气要求');
      assert.equal(await page.inputValue('#set-mode'), 'n2');
      assert.match(await page.locator('#profile-active-meta').innerText(), /尚未测试连接/);
      // 未保存的切换不影响已保存的当前档案
      await cancelSettings();
      assert.equal(await page.evaluate(() => window.__frameLingo.state.settings.model), 'mock-vision');
      assert.equal((await ls('fl.profiles.v1')).activeId, a.id);
    });

    // ============================================================
    await step('P4 至少保留 1 个档案；重名拒绝；Esc 只关重命名；删除与新建草稿丢弃后恢复已保存状态', async () => {
      await openSettings();
      // 删除当前档案「主模型」：确认后激活相邻的「新模型档案」，保存后剩 2 个
      await page.click('#profile-strip [data-profile-action="delete"]');
      await visible('#modal-confirm');
      await page.click('#confirm-ok');
      await hidden('#modal-confirm');
      await waitState(() => document.querySelectorAll('#profile-pills .profile-pill').length === 2, 3000, 'two pills');
      assert.deepEqual(await pillNames(), ['新模型档案', '主模型 副本']);
      assert.equal(await activePillName(), '新模型档案');
      assert.equal(await page.inputValue('#set-model'), 'mock-vision-b');
      assert.equal(await page.inputValue('#set-apikey'), 'sk-prof-b');
      await clearToasts();
      await saveSettings();
      assert.match(await toastText(), /模型设置已保存：新模型档案 · mock-vision-b/);
      let store = await ls('fl.profiles.v1');
      assert.deepEqual(store.profiles.map((p) => p.name), ['新模型档案', '主模型 副本']);
      assert.equal(store.profiles[0].model, 'mock-vision-b');
      assert.equal(store.profiles[1].model, 'mock-vision');
      assert.equal(store.activeId, store.profiles[0].id);

      // 再删掉一个 → 只剩 1 个
      await reloadApp();
      await openSettings();
      await page.click('#profile-strip [data-profile-action="delete"]');
      await visible('#modal-confirm');
      await page.click('#confirm-ok');
      await hidden('#modal-confirm');
      await waitState(() => document.querySelectorAll('#profile-pills .profile-pill').length === 1, 3000, 'one pill');
      assert.deepEqual(await pillNames(), ['主模型 副本']);
      await saveSettings();
      store = await ls('fl.profiles.v1');
      assert.equal(store.profiles.length, 1);
      assert.equal(store.profiles[0].name, '主模型 副本');
      assert.equal(store.activeId, store.profiles[0].id);

      // 只剩 1 个时点删除：按钮不禁用，拦截并提示
      await reloadApp();
      await openSettings();
      assert.deepEqual(await pillNames(), ['主模型 副本']);
      const delBtn = page.locator('#profile-strip [data-profile-action="delete"]');
      assert.equal(await delBtn.isDisabled(), false, '删除按钮不应禁用');
      await clearToasts();
      await delBtn.click();
      assert.match(await toastText(), /至少保留 1 个模型档案/);
      assert.equal(await page.locator('#modal-confirm').isVisible(), false, '只剩 1 个时不弹确认框');
      assert.deepEqual(await pillNames(), ['主模型 副本']);
      assert.equal(await ls('fl.profiles.v1').then((s) => s.profiles.length), 1);

      // 新建 → 重命名成已存在的名称：拒绝并保留表单
      await clearToasts();
      await page.click('#profile-strip [data-profile-action="new"]');
      assert.deepEqual(await pillNames(), ['主模型 副本', '新模型档案']);
      assert.equal(await activePillName(), '新模型档案');
      await page.click('#profile-strip [data-profile-action="rename"]');
      await visible('#profile-rename-form');
      await page.fill('#profile-rename-input', '主模型 副本');
      await page.click('#profile-rename-ok');
      assert.match(await toastText(), /已有同名档案/);
      assert.equal(await page.locator('#profile-rename-form').isVisible(), true, '重名时保留重命名表单');
      assert.equal(await page.inputValue('#profile-rename-input'), '主模型 副本');
      assert.deepEqual(await pillNames(), ['主模型 副本', '新模型档案']);
      // 输入框里按 Esc：只关重命名，不关设置
      await page.locator('#profile-rename-input').focus();
      await page.keyboard.press('Escape');
      await hidden('#profile-rename-form');
      assert.equal(await page.locator('#modal-settings').isVisible(), true, 'Esc 只关闭重命名');
      assert.equal(await activePillName(), '新模型档案');
      // 再按 Esc：关闭设置，新建与重命名草稿都不落盘
      await page.keyboard.press('Escape');
      await hidden('#modal-settings');
      store = await ls('fl.profiles.v1');
      assert.deepEqual(store.profiles.map((p) => p.name), ['主模型 副本']);
      await openSettings();
      assert.deepEqual(await pillNames(), ['主模型 副本']);
      assert.equal(await page.inputValue('#set-model'), 'mock-vision');
      assert.equal(await page.inputValue('#set-apikey'), 'sk-prof-a');

      // 新建第三个可解析的档案并保存：供快速切换用
      await page.click('#profile-strip [data-profile-action="new"]');
      await fillProfileFields({ baseUrl: mock.baseUrl, apiKey: 'sk-prof-c', model: 'mock-vision-c' });
      await clearToasts();
      await saveSettings();
      assert.match(await toastText(), /模型设置已保存：新模型档案 · mock-vision-c/);
      store = await ls('fl.profiles.v1');
      assert.deepEqual(store.profiles.map((p) => p.name), ['主模型 副本', '新模型档案']);
      assert.equal(store.profiles[1].model, 'mock-vision-c');
      assert.equal(store.profiles[1].apiKey, 'sk-prof-c');
      assert.equal(store.activeId, store.profiles[1].id);
      assert.equal(await ls('fl.settings.v1').then((s) => s.model), 'mock-vision-c');
      assert.equal(await ls('fl.settings.v1').then((s) => s.mode), 'n2', '全局偏好照旧');
    });

    // ============================================================
    await step('P5 快速切换：空闲胶囊与结果帧卡打开浮层；切换立即持久化且不改写其他档案', async () => {
      await page.click('#btn-demo');
      await waitState(() => { const fl = window.__frameLingo; return fl.state.view === 'workspace' && fl.state.duration > 5 && fl.state.cues.length === 4 && fl.player.video.readyState >= 2; }, 15000, 'demo loaded');
      await page.evaluate(async () => { await window.__frameLingo.player.pause(); await window.__frameLingo.player.seekTo(0.95); });
      await waitState(() => window.__frameLingo.state.activeCueIndex === 0, 4000, 'cue 0 active');
      await page.click('#tab-btn-ai');

      // 空闲态：模型胶囊是快速切换入口（不再直接弹设置）
      await visible('#ai-panel .ai-idle');
      const chip = page.locator('#ai-panel .ai-model-chip');
      assert.equal(await chip.count(), 1);
      assert.equal(await chip.getAttribute('data-action'), 'open-profile-pop');
      assert.match(await chip.innerText(), /mock-vision-c/);
      assert.equal(await page.locator('#ai-panel .ai-idle [data-action="open-settings"]').count(), 0);
      await shot('v12-profiles-04-idle-chip.png');

      await clearToasts();
      await chip.click();
      await visible('#profile-pop');
      assert.equal(await page.locator('#profile-pop .profile-pop-item').count(), 2);
      assert.equal(await page.locator('#profile-pop .profile-pop-item.is-active').count(), 1);
      const activeItem = page.locator('#profile-pop .profile-pop-item.is-active');
      assert.match(await activeItem.innerText(), /新模型档案/);
      assert.match(await activeItem.innerText(), /mock-vision-c/);
      assert.match(await activeItem.innerText(), /可用/);
      assert.match(await activeItem.innerText(), /尚未测试连接/);
      assert.equal(await activeItem.locator('.profile-pop-check svg').count(), 1, '当前档案带对勾');
      const otherItem = page.locator('#profile-pop .profile-pop-item:not(.is-active)');
      assert.match(await otherItem.innerText(), /主模型 副本/);
      assert.match(await otherItem.innerText(), /mock-vision/);
      assert.equal(await otherItem.locator('.profile-pop-check svg').count(), 0);
      assert.equal(await page.locator('#btn-profile-manage').isVisible(), true);
      assert.match(await page.locator('#btn-profile-manage').innerText(), /管理模型档案/);
      await shot('v12-profiles-05-quick-switch.png');

      // 点另一个档案：立即生效并持久化（不需求先保存设置）
      const before = await ls('fl.profiles.v1');
      await clearToasts();
      await otherItem.click();
      await hidden('#profile-pop');
      assert.match(await toastText(), /已切换到模型档案：主模型 副本 · mock-vision/);
      const s = await page.evaluate(() => window.__frameLingo.state.settings);
      assert.equal(s.model, 'mock-vision');
      assert.equal(s.apiKey, 'sk-prof-a');
      assert.equal(s.baseUrl, mock.baseUrl);
      assert.equal(s.mode, 'n2', '切换档案不改变全局偏好');
      const after = await ls('fl.profiles.v1');
      const aId = after.profiles.find((p) => p.name === '主模型 副本').id;
      assert.equal(after.activeId, aId);
      assert.equal(await rawLs('fl.activeProfile.v1'), aId);
      assert.equal(await ls('fl.settings.v1').then((x) => x.model), 'mock-vision');
      assert.equal(await ls('fl.settings.v1').then((x) => x.apiKey), 'sk-prof-a');
      const cBefore = before.profiles.find((p) => p.name === '新模型档案');
      const cAfter = after.profiles.find((p) => p.name === '新模型档案');
      assert.deepEqual(cAfter, cBefore, '快速切换不改写其他档案');
      assert.match(await chip.innerText(), /mock-vision/);
      assert.doesNotMatch(await chip.innerText(), /mock-vision-c/);
      assert.equal(await page.locator('#ai-status-dot').evaluate((el) => el.classList.contains('is-ok')), true, '状态栏就绪点同步');
    });

    // ============================================================
    await step('P6 解析缓存带档案签名（竖屏 Dock 解析球）；加载中切换模型不打断旧请求，下一次解析使用新模型', async () => {
      // 1) 用当前档案「主模型 副本」解析：请求带该档案的 Key 与提示词
      await clearToasts();
      const n0 = analyzeReqs().length;
      await page.keyboard.press('a');
      await waitState(() => window.__frameLingo.state.ai.status === 'done', 12000, 'first analysis done');
      assert.equal(analyzeReqs().length, n0 + 1);
      const r1 = analyzeReqs().at(-1);
      assert.equal(r1.model, 'mock-vision');
      assert.equal(r1.auth, 'Bearer sk-prof-a');
      assert.equal(r1.promptMode, 'n2');
      assert.match(r1.system, /全局语气要求/);
      const aProfileId = await page.evaluate(() => window.__frameLingo.state.ai.profileId);
      assert.equal(aProfileId, (await ls('fl.profiles.v1')).activeId);
      assert.equal(await page.locator('#ai-panel .frame-model').innerText(), 'mock-vision');
      assert.equal(await page.locator('#ai-panel .frame-model[data-action="open-profile-pop"]').count(), 1);
      await shot('v12-profiles-06-result-frame-model.png');

      // 2) 竖屏（Dock 解析球 → handleDockAnalyze）：同档案同帧命中缓存，不发新请求
      await page.setViewportSize({ width: 820, height: 1180 });
      await page.waitForTimeout(400);
      assert.equal(await page.evaluate(() => document.querySelector('#dock').contains(document.querySelector('#btn-analyze'))), true, '竖屏下解析按钮移入 Dock');
      await clearToasts();
      await page.click('#btn-analyze');
      await page.waitForTimeout(450);
      assert.equal(analyzeReqs().length, n0 + 1, '同档案同帧命中缓存');
      assert.match(await toastText(), /这一帧已经解析好了/);

      // 3) 从结果帧卡的模型名打开浮层 → 切到另一个档案：已出结果不被清空，也不发新请求
      await page.click('#ai-panel .frame-model');
      await visible('#profile-pop');
      await clearToasts();
      await page.locator('#profile-pop .profile-pop-item', { hasText: '新模型档案' }).click();
      await hidden('#profile-pop');
      assert.match(await toastText(), /已切换到模型档案：新模型档案 · mock-vision-c/);
      assert.equal(await page.evaluate(() => window.__frameLingo.state.ai.status), 'done');
      assert.equal(await page.evaluate(() => window.__frameLingo.state.ai.model), 'mock-vision');
      assert.equal(await page.evaluate(() => window.__frameLingo.state.ai.profileId), aProfileId);
      assert.equal(analyzeReqs().length, n0 + 1, '切换模型不自动重发请求');
      await page.screenshot({ path: path.join(SHOT_DIR, 'v12-profiles-06b-portrait-result.png') });
      // 再点 Dock 解析球：档案签名不同 → 缓存失效，用新档案重新解析
      await clearToasts();
      await page.click('#btn-analyze');
      await waitState(() => { const fl = window.__frameLingo; return fl.state.ai.status === 'done' && fl.state.ai.model === 'mock-vision-c'; }, 12000, 'analysis with new profile');
      assert.equal(analyzeReqs().length, n0 + 2);
      const r2 = analyzeReqs().at(-1);
      assert.equal(r2.model, 'mock-vision-c');
      assert.equal(r2.auth, 'Bearer sk-prof-c');
      assert.match(r2.system, /全局语气要求/);
      const cProfileId = await page.evaluate(() => window.__frameLingo.state.ai.profileId);
      assert.notEqual(cProfileId, aProfileId);
      assert.equal(await page.locator('#ai-panel .frame-model').innerText(), 'mock-vision-c');
      // 新档案下同一帧再点解析球：签名一致，重新命中缓存
      await clearToasts();
      await page.click('#btn-analyze');
      await page.waitForTimeout(400);
      assert.equal(analyzeReqs().length, n0 + 2, '切档案重新解析后的结果再次命中缓存');
      assert.match(await toastText(), /这一帧已经解析好了/);

      // 4) 回到桌面横屏；加载中切换模型：不 abort 旧请求，旧结果按发起时的档案落库，下一次解析用新档案
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.waitForTimeout(400);
      assert.equal(await page.evaluate(() => document.querySelector('.controls').contains(document.querySelector('#btn-analyze'))), true, '横屏下解析按钮回到控制条');
      await page.evaluate(async () => { await window.__frameLingo.player.seekTo(4.4); });
      await waitState(() => window.__frameLingo.state.activeCueIndex === 1, 4000, 'cue 1 active');
      mock.state.delayMs = 1500;
      const nBefore = analyzeReqs().length;
      await page.keyboard.press('a');
      await waitState(() => window.__frameLingo.state.ai.status === 'loading', 5000, 'loading started');
      await visible('#ai-panel .frame-card .frame-model');
      await page.click('#ai-panel .frame-card .frame-model');
      await visible('#profile-pop');
      await clearToasts();
      await page.locator('#profile-pop .profile-pop-item', { hasText: '主模型 副本' }).click();
      await hidden('#profile-pop');
      mock.state.delayMs = 0;
      assert.match(await toastText(), /已切换到模型档案：主模型 副本 · mock-vision/);
      // 切换后：设置立刻是新档案，旧的加载状态继续跑完
      assert.equal(await page.evaluate(() => window.__frameLingo.state.settings.model), 'mock-vision');
      assert.equal(await page.evaluate(() => window.__frameLingo.state.ai.status), 'loading', '加载中的解析没有被切换打断');
      await waitState(() => window.__frameLingo.state.ai.status === 'done', 12000, 'old loading finished');
      assert.equal(analyzeReqs().length, nBefore + 1, '加载中切换未重复发请求');
      assert.equal(analyzeReqs().at(-1).model, 'mock-vision-c', '旧请求仍按发起时的档案完成');
      assert.equal(await page.evaluate(() => window.__frameLingo.state.ai.model), 'mock-vision-c');
      assert.equal(await page.evaluate(() => window.__frameLingo.state.ai.profileId), cProfileId);
      assert.equal(await page.evaluate(() => window.__frameLingo.state.settings.model), 'mock-vision');

      // 同一帧再按 A：当前档案（主模型 副本）与结果所属档案不同 → 不命中缓存，用新档案解析
      await clearToasts();
      await page.keyboard.press('a');
      await waitState(() => { const fl = window.__frameLingo; return fl.state.ai.status === 'done' && fl.state.ai.model === 'mock-vision' && fl.state.ai.time > 3.5 && fl.state.ai.time < 6.5; }, 12000, 'analysis with switched profile');
      assert.equal(analyzeReqs().length, nBefore + 2);
      const r3 = analyzeReqs().at(-1);
      assert.equal(r3.model, 'mock-vision');
      assert.equal(r3.auth, 'Bearer sk-prof-a');
      assert.equal(await page.evaluate(() => window.__frameLingo.state.ai.profileId), aProfileId);
      await shot('v12-profiles-07-result-after-switch.png');
    });

    // ============================================================
    await step('P7 生成笔记并导出：导出 JSON 不含 API Key / 档案存储；浮层管理入口、Esc、遮罩与返回键', async () => {
      // 生成一条笔记后导出备份，确认 Key 与档案不进入笔记导出
      await page.click('#ai-panel [data-action="generate-note"]');
      await waitState(() => window.__frameLingo.notes.isEditorOpen() && window.__frameLingo.notes.notes.length === 1, 8000, 'note created');
      await page.keyboard.press('Control+s');
      await waitState(() => window.__frameLingo.notes.isEditorOpen() === false, 8000, 'note saved');
      await visible('#tab-notes');
      const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#btn-notes-export')]);
      const exportPath = path.join(TMP_DIR, 'profiles-notes.json');
      await dl.saveAs(exportPath);
      const exportText = fs.readFileSync(exportPath, 'utf8');
      const backup = JSON.parse(exportText);
      assert.equal(backup.app, 'FrameLingo');
      assert.equal(backup.notes.length, 1);
      for (const secret of ['sk-prof-a', 'sk-prof-b', 'sk-prof-c', 'fl.profiles.v1', 'apiKey', 'sk-legacy']) {
        assert.equal(exportText.includes(secret), false, `笔记导出不应包含 ${secret}`);
      }
      // IndexedDB 里的笔记同样不带 Key
      const notesInDb = await page.evaluate(async () => {
        const db = await import('/js/db.js');
        const list = await db.dbGetAllNotes();
        return JSON.stringify(list);
      });
      assert.equal(notesInDb.includes('sk-prof-'), false, '本地笔记不含 API Key');
      assert.equal(notesInDb.includes('"apiKey"'), false);

      // 管理模型档案…：关闭浮层 → 打开设置
      await page.click('#tab-btn-ai');
      await visible('#ai-panel .frame-model');
      await page.click('#ai-panel .frame-model');
      await visible('#profile-pop');
      await page.click('#btn-profile-manage');
      await hidden('#profile-pop');
      await page.locator('#modal-settings:not(.hidden)').waitFor({ state: 'visible' });
      assert.deepEqual(await pillNames(), ['主模型 副本', '新模型档案']);
      assert.equal(await activePillName(), '主模型 副本');
      assert.match(await page.locator('#profile-active-meta').innerText(), /mock-vision · 档案 2 个 · 尚未测试连接/);
      // 关闭设置（Esc 一次）后回到结果页
      await page.keyboard.press('Escape');
      await hidden('#modal-settings');
      assert.equal(await page.locator('#ai-panel .frame-card').isVisible(), true);

      // 浮层 Esc
      await page.click('#ai-panel .frame-model');
      await visible('#profile-pop');
      await page.keyboard.press('Escape');
      await hidden('#profile-pop');
      assert.equal(await page.locator('#modal-settings').isVisible(), false);
      // 浮层点遮罩关闭
      await page.click('#ai-panel .frame-model');
      await visible('#profile-pop');
      await page.mouse.click(8, 8);
      await hidden('#profile-pop');
      // 浮动层打开时 Android 返回键只关浮层
      await page.click('#ai-panel .frame-model');
      await visible('#profile-pop');
      const handled = await page.evaluate(() => window.__frameLingo.handleBack());
      assert.equal(handled, true);
      await hidden('#profile-pop');
      assert.equal(await page.locator('#ai-panel .frame-card').isVisible(), true);
      // 关闭按钮
      await page.click('#ai-panel .frame-model');
      await visible('#profile-pop');
      await page.click('#profile-pop [data-close="profile-pop"]');
      await hidden('#profile-pop');
      // 浮层打开时点工作区快捷键不应触发解析（无新请求）
      const nReq = analyzeReqs().length;
      await page.click('#ai-panel .frame-model');
      await visible('#profile-pop');
      await page.keyboard.press('a');
      await page.waitForTimeout(250);
      assert.equal(analyzeReqs().length, nReq, '浮层打开时快捷键不穿透');
      await page.keyboard.press('Escape');
      await hidden('#profile-pop');
    });

    // ============================================================
    await step('P8 手机竖屏（390×844）：档案胶囊条不溢出，保存的档案在新页面可读', async () => {
      const mp = await context.newPage();
      mp.setDefaultTimeout(10000);
      const mErrors = [];
      mp.on('pageerror', (e) => mErrors.push(String(e)));
      await mp.setViewportSize({ width: 390, height: 844 });
      await mp.goto(app.baseURL + '/', { waitUntil: 'domcontentloaded' });
      await mp.waitForFunction(() => window.__frameLingo?.state?.view === 'landing', null, { timeout: 15000 });
      await mp.click('#btn-settings-top');
      await mp.locator('#modal-settings:not(.hidden)').waitFor({ state: 'visible' });
      await mp.waitForTimeout(450); // 等弹层入场动画结束再截图
      assert.equal(await mp.locator('#profile-pills .profile-pill').count(), 2);
      const m = await mp.evaluate(() => {
        const strip = document.querySelector('#profile-strip');
        const sheet = document.querySelector('#modal-settings .sheet');
        const pills = document.querySelector('#profile-pills');
        return {
          docOverflow: document.documentElement.scrollWidth - window.innerWidth,
          stripOverflow: strip.scrollWidth - strip.clientWidth,
          pillsClient: pills.clientWidth,
          pillsScroll: pills.scrollWidth,
          sheetRight: sheet.getBoundingClientRect().right,
          sheetLeft: sheet.getBoundingClientRect().left,
          activeName: document.querySelector('#profile-pills .profile-pill.is-active span')?.textContent || '',
        };
      });
      assert.ok(m.docOverflow <= 1, `设置页不应横向滚动（溢出 ${m.docOverflow}px）`);
      assert.ok(m.stripOverflow <= 1, `档案胶囊条不应溢出（${m.stripOverflow}px）`);
      assert.ok(m.sheetLeft >= -1 && m.sheetRight <= 391, '设置弹层在屏内');
      assert.equal(m.activeName, '主模型 副本');
      await mp.screenshot({ path: path.join(SHOT_DIR, 'v12-profiles-08-mobile-settings.png') });
      assert.deepEqual(mErrors, []);
      await mp.close();
    });

    // ============================================================
    await step('P9 运行期无脚本错误', async () => {
      assert.deepEqual(pageErrors.map((e) => String(e?.stack || e)), [], '页面不应出现未捕获的脚本错误');
      const badConsole = consoleErrors.filter((t) => !/Failed to load resource: the server responded with a status of 40[13]/.test(t));
      assert.deepEqual(badConsole, [], '控制台不应有意外错误');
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
  console.log(`\n  模型档案测试完成：${passed} 通过，${failed} 失败，总耗时 ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
  if (moduleStep) console.log('  截图目录：' + SHOT_DIR);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('\n模型档案测试失败：', err);
  process.exit(1);
});
