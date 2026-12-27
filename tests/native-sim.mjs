// 移动端与 Android 原生桥回归测试（不依赖模拟器）：
// 用 headless Chromium 注入一个与原生契约一致的 window.FrameLingoNative 假实现，
// 走完「选择视频文件夹 → 自动扫描 → 从库播放 → DeepSeek 协议（原生网络桥）→ 生成笔记 →
// 选笔记文件夹同步 Markdown → 改名/删除同步 → 沉浸/返回键/暂停」全流程，
// 并检查 390×844 竖屏、844×390 横屏、320×640 小屏下无横向溢出、控制条触控布局正确。
// 运行：npm run test:mobile
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { importPlaywright, findChromium } from '../scripts/browser-env.mjs';
import { MOCK_ANALYSIS, MOCK_N2, MOCK_CET } from './mock-ai.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SHOT_DIR = path.join(ROOT, 'tests', 'screenshots');
const DEMO_SRT = path.join(ROOT, 'public', 'demo', 'demo.srt');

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

// 注入页面的假原生壳：方法名/返回值与 android/.../NativeBridge.java 保持一致
function fakeNativeInit({ srtText, analysis, examMocks }) {
  const state = {
    library: {
      native: true, hasVideoFolder: false, hasNotesFolder: false, videoFolderName: '', notesFolderName: '',
      videoPermissionLost: false, notesPermissionLost: false, scanning: false, scannedAt: 0, error: '', videos: [],
    },
    calls: [], notes: {}, noteAudio: {}, savedFiles: [], http: [],
  };
  window.__fakeNativeState = state;
  const emitLib = () => window.__frameLingoNativeLibrary && window.__frameLingoNativeLibrary(JSON.stringify(state.library));
  const enSub = '1\n00:00:00,500 --> 00:00:02,000\nHey, look. The sunset is so close.\n\n2\n00:00:02,100 --> 00:00:04,600\nCan we meet here again tomorrow?\n';
  const extraSub = 'WEBVTT\n\n00:00:00.500 --> 00:00:02.000\nAnother folder subtitle\n';
  const folderSubs = [{ name: 'demo.srt', text: srtText }, { name: 'demo.en.srt', text: enSub }, { name: 'other.vtt', text: extraSub }];
  const videos = () => [{ id: 'v1', name: 'demo.webm', folderName: '测试剧集', size: 5823105, mime: 'video/webm', lastModified: 1700000000000, url: '/demo/demo.webm', subName: 'demo.srt', subText: srtText, subs: folderSubs.map((s) => s.name) }];
  const finishScan = () => {
    setTimeout(() => {
      state.library = { ...state.library, scanning: false, scannedAt: Date.now(), videos: videos() };
      emitLib();
    }, 160);
  };
  window.FrameLingoNative = {
    getLibrary: () => JSON.stringify(state.library),
    chooseVideoFolder: () => {
      state.calls.push('chooseVideoFolder');
      setTimeout(() => {
        state.library = { ...state.library, hasVideoFolder: true, videoFolderName: '手机视频', scanning: true, videos: [], error: '' };
        window.__frameLingoOnLibraryScanning && window.__frameLingoOnLibraryScanning();
        window.__frameLingoOnVideoFolderPicked && window.__frameLingoOnVideoFolderPicked(JSON.stringify(state.library));
        finishScan();
      }, 50);
    },
    chooseNotesFolder: () => {
      state.calls.push('chooseNotesFolder');
      setTimeout(() => {
        state.library = { ...state.library, hasNotesFolder: true, notesFolderName: 'FrameLingoNotes' };
        emitLib();
        window.__frameLingoOnNotesFolderPicked && window.__frameLingoOnNotesFolderPicked(JSON.stringify(state.library));
      }, 50);
    },
    rescanFolder: () => {
      state.calls.push('rescanFolder');
      state.library = { ...state.library, scanning: true };
      window.__frameLingoOnLibraryScanning && window.__frameLingoOnLibraryScanning();
      finishScan();
    },
    finishApp: () => state.calls.push('finishApp'),
    setImmersive: (on) => state.calls.push(`immersive:${Boolean(on)}`),
    setLightBars: (on) => state.calls.push(`light:${Boolean(on)}`),
    saveTextFile: (filename, mime, text) => {
      if (!state.library.hasNotesFolder) return JSON.stringify({ ok: false, code: 'no-folder', error: '还没有指定笔记文件夹' });
      state.savedFiles.push({ filename, mime, text });
      return JSON.stringify({ ok: true, name: filename });
    },
    syncNoteFile: (id, filename, markdown, subfolder) => {
      if (!state.library.hasNotesFolder) return JSON.stringify({ ok: false, code: 'no-folder', error: '还没有指定笔记文件夹' });
      const folder = String(subfolder || '');
      const old = state.notes[id];
      state.notes[id] = { filename, markdown, folder, movedFrom: old && old.folder !== folder ? old.folder : '' };
      return JSON.stringify({ ok: true, name: filename, folder });
    },
    getVideoSubtitles: (id) => {
      if (id !== 'v1') return JSON.stringify({ ok: false, error: '视频不存在' });
      return JSON.stringify({ ok: true, subs: folderSubs });
    },
    // 原声旁路文件：base64 → 字节，按 <noteId>#aN 记录（与 LibraryStore.syncNoteAudio 对齐）
    syncNoteAudio: (key, filename, mime, base64, subfolder) => {
      if (!state.library.hasNotesFolder) return JSON.stringify({ ok: false, code: 'no-folder', error: '还没有指定笔记文件夹' });
      let bytes;
      try {
        const bin = atob(String(base64 || ''));
        bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
      } catch { return JSON.stringify({ ok: false, code: 'bad-data', error: '原声数据无法解码' }); }
      if (!bytes || !bytes.length) return JSON.stringify({ ok: false, code: 'bad-data', error: '原声数据为空' });
      const folder = String(subfolder || '');
      const old = state.noteAudio[key];
      state.noteAudio[key] = { filename, mime, folder, movedFrom: old && old.folder !== folder ? old.folder : '', size: bytes.length, magic: String.fromCharCode(...bytes.subarray(0, 4)), replaced: Boolean(old), oldFilename: old?.filename || '' };
      return JSON.stringify({ ok: true, name: filename, folder, bytes: bytes.length });
    },
    removeNoteFile: (id) => {
      if (!state.library.hasNotesFolder) return;
      delete state.notes[id];
      for (const k of Object.keys(state.noteAudio)) if (k === id || k.startsWith(`${id}#`)) delete state.noteAudio[k];
    },
    httpRequest: (id, url, method, headersJson, body, timeoutMs) => {
      const parsed = JSON.parse(body || '{}');
      state.http.push({ id, url, method, headers: JSON.parse(headersJson || '{}'), body: parsed, timeoutMs });
      const hasImage = Array.isArray(parsed.messages?.[1]?.content);
      const system = parsed.messages?.[0]?.content || '';
      // 测试连接没有图片且 system 是连通性测试角色；纯文字解析（无图）也返回结构化 JSON
      const isTest = !hasImage && /connectivity tester/i.test(system);
      const promptMode = /【考级模式：日语 N2】/.test(system) ? 'n2' : (/【考级模式：英语四六级】/.test(system) ? 'cet' : 'general');
      const exam = examMocks || {};
      const picked = parsed.model === 'mock-general'
        ? (exam.general || analysis)
        : (promptMode === 'n2' ? (exam.n2 || analysis) : promptMode === 'cet' ? (exam.cet || analysis) : analysis);
      const content = isTest ? 'OK' : JSON.stringify(picked);
      setTimeout(() => {
        const payload = JSON.stringify({
          ok: true, status: 200, headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ model: parsed.model || 'deepseek-flash', choices: [{ message: { role: 'assistant', content } }] }),
        });
        window.__frameLingoNativeResolve && window.__frameLingoNativeResolve(id, payload);
      }, 40);
    },
    cancelHttp: (id) => state.calls.push(`cancelHttp:${id}`),
  };
}

const results = [];
const startedAt = Date.now();

async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const srtText = fs.readFileSync(DEMO_SRT, 'utf8');
  const port = await freePort();
  const app = await startAppServer(port);
  const pw = await importPlaywright();
  const browser = await pw.chromium.launch({
    executablePath: findChromium(), headless: true,
    args: ['--autoplay-policy=no-user-gesture-required', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--hide-scrollbars'],
  });

  let currentStep = '';
  let currentPage = null;
  const step = async (name, fn) => {
    currentStep = name;
    const t0 = Date.now();
    try {
      await fn();
      results.push({ name, ok: true });
      console.log(`  \x1b[32m✓\x1b[0m ${name} \x1b[90m(${Date.now() - t0}ms)\x1b[0m`);
    } catch (err) {
      results.push({ name, ok: false, err });
      console.log(`  \x1b[31m✗\x1b[0m ${name}`);
      try { await currentPage?.screenshot({ path: path.join(SHOT_DIR, '_mobile_failure.png') }); } catch { /* noop */ }
      throw err;
    }
  };

  const newMobileContext = async ({ viewport, touch = true, native = false }) => {
    const context = await browser.newContext({
      viewport, deviceScaleFactor: 2, isMobile: touch, hasTouch: touch, locale: 'zh-CN',
    });
    if (native) await context.addInitScript(fakeNativeInit, { srtText, analysis: MOCK_ANALYSIS, examMocks: { n2: MOCK_N2, cet: MOCK_CET, general: MOCK_ANALYSIS } });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', (err) => errors.push(String(err?.stack || err)));
    page.on('console', (msg) => { if (msg.type() === 'error') errors.push(`console: ${msg.text()}`); });
    return { context, page, errors };
  };
  const noOverflow = async (page) => {
    const m = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth, bodySw: document.body.scrollWidth }));
    assert.ok(m.sw <= m.iw + 1 && m.bodySw <= m.iw + 1, `不应出现横向溢出：scrollWidth=${m.sw}/${m.bodySw} innerWidth=${m.iw}`);
  };
  const withinViewport = async (page, sel) => {
    const r = await page.locator(sel).first().evaluate((el) => { const b = el.getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, w: b.width, h: b.height }; });
    const vp = page.viewportSize();
    assert.ok(r.left >= -1 && r.right <= vp.width + 1 && r.w > 0 && r.h > 0, `${sel} 应完整落在横向视口内：${JSON.stringify(r)}`);
    return r;
  };

  try {
    const native = await newMobileContext({ viewport: { width: 390, height: 844 }, native: true });
    const page = native.page;
    currentPage = page;
    const fake = () => page.evaluate(() => window.__fakeNativeState);
    const waitState = (fn, timeout = 8000, label = 'state') => page.waitForFunction(fn, null, { timeout }).catch((err) => {
      throw new Error(`等待条件超时（${label}）：${err.message.split('\n')[0]}`);
    });

    // ============================================================
    await step('M1 Android 首启：视频库优先、选择文件夹按钮、隐藏拖拽区、注入安全区', async () => {
      await page.goto(app.baseURL + '/', { waitUntil: 'networkidle' });
      await waitState(() => window.__frameLingo?.state?.view === 'landing', 10000, 'app init');
      // 模拟原生 onPageFinished 注入 ready 回调
      await page.evaluate(() => window.__frameLingoNativeReady && window.__frameLingoNativeReady(JSON.stringify(window.__fakeNativeState.library)));
      assert.equal(await page.locator('html').evaluate((el) => el.classList.contains('is-native')), true);
      await page.locator('#native-library').waitFor({ state: 'visible' });
      assert.equal(await page.locator('#dropzone').isVisible(), false, '原生端隐藏网页拖拽区');
      assert.match(await page.locator('#btn-open-video').innerText(), /选择视频文件夹/);
      assert.equal(await page.locator('#btn-open-video-top-label').innerText(), '选择文件夹');
      assert.equal(await page.locator('#lib-video-name').innerText(), '尚未选择');
      assert.equal(await page.locator('#lib-notes-name').innerText(), '尚未指定');
      // 安全区（原生注入 CSS 变量）
      await page.evaluate(() => window.__frameLingoSetInsets({ top: 28, right: 0, bottom: 20, left: 0, ime: 0 }));
      const insets = await page.evaluate(() => ({
        top: getComputedStyle(document.documentElement).getPropertyValue('--inset-top').trim(),
        bottom: getComputedStyle(document.documentElement).getPropertyValue('--inset-bottom').trim(),
        topbarPad: getComputedStyle(document.querySelector('#topbar')).paddingTop,
      }));
      assert.equal(insets.top, '28px');
      assert.equal(insets.bottom, '20px');
      assert.equal(insets.topbarPad, '28px', '顶栏应避让状态栏安全区');
      await noOverflow(page);
      await page.screenshot({ path: path.join(SHOT_DIR, 'm-01-native-landing.png') });
    });

    // ============================================================
    await step('M2 选择视频文件夹 → 自动扫描视频与同名 SRT 字幕 → 列出视频库', async () => {
      await page.click('#btn-choose-video-folder');
      await waitState(() => window.__fakeNativeState?.calls?.includes('chooseVideoFolder'), 4000, 'chooseVideoFolder call');
      await page.locator('[data-lib-video]').waitFor({ state: 'visible', timeout: 6000 });
      assert.equal(await page.locator('#lib-video-name').innerText(), '手机视频');
      assert.equal(await page.locator('#lib-count').innerText(), '1 个视频');
      const rowText = await page.locator('[data-lib-video]').innerText();
      assert.match(rowText, /demo\.webm/);
      assert.match(rowText, /字幕 demo\.srt/);
      assert.match(await page.locator('#toasts').innerText(), /扫描完成：找到 1 个视频，1 个匹配了字幕/);
      assert.equal(await page.locator('#lib-status').innerText(), '已匹配 1 条字幕');
      await noOverflow(page);
      await page.screenshot({ path: path.join(SHOT_DIR, 'm-02-native-library.png') });
    });

    // ============================================================
    await step('M3 从视频库打开 SAF 视频：自动载入字幕、竖屏视频优先 + 液态玻璃 Dock + 抽屉面板', async () => {
      await page.click('[data-lib-video]');
      await waitState(() => { const fl = window.__frameLingo; return fl.state.view === 'workspace' && fl.state.duration > 5 && fl.player.video.readyState >= 2; }, 12000, 'saf video loaded');
      await page.evaluate(async () => { await window.__frameLingo.player.seekTo(0.95); });
      await waitState(() => /夕日がこんなに近いよ/.test(document.querySelector('#subtitle-overlay')?.innerText || ''), 3000, 'subtitle overlay');
      const s = await page.evaluate(() => {
        const fl = window.__frameLingo;
        return { key: fl.state.video.key, cues: fl.state.cues.length, subName: fl.state.subName, paused: fl.player.video.paused, recent: fl.state.recent.map((r) => r.key) };
      });
      assert.equal(s.key, 'saf:v1');
      assert.equal(s.cues, 4);
      assert.equal(s.subName, 'demo.srt');
      assert.equal(s.paused, true, '从库打开视频默认暂停，便于选帧');
      assert.ok(s.recent.includes('saf:v1'));
      // 自动读取视频所在文件夹里的全部字幕 → 加入「字幕来源」选项（同名 demo.srt 优先，其余依次列出）
      const ext = await page.evaluate(() => {
        const fl = window.__frameLingo;
        const sel = document.querySelector('#subs-source-select');
        return {
          names: fl.state.externalSubs.map((x) => x.name),
          options: Array.from(sel.options).map((o) => [o.value, o.textContent, o.disabled]),
          selected: sel.value,
          origin: fl.state.subOrigin,
        };
      });
      assert.deepEqual(ext.names, ['demo.srt', 'demo.en.srt', 'other.vtt'], '文件夹里的字幕全部读入并按同名优先排序');
      assert.deepEqual(ext.options.map((o) => o[0]), ['external', 'external:1', 'external:2']);
      assert.match(ext.options[0][1], /外挂字幕：demo\.srt/);
      assert.match(ext.options[1][1], /外挂字幕：demo\.en\.srt/);
      assert.match(ext.options[2][1], /外挂字幕：other\.vtt/);
      assert.equal(ext.selected, 'external');
      assert.equal(ext.origin.kind, 'external');
      // 切换到文件夹里的英文字幕，再切回默认字幕
      await page.evaluate(() => { const s = document.querySelector('#subs-source-select'); s.value = 'external:1'; s.dispatchEvent(new Event('change', { bubbles: true })); });
      await waitState(() => { const fl = window.__frameLingo; return fl.state.externalSub?.name === 'demo.en.srt' && fl.state.cues.length === 2 && fl.state.subOrigin?.kind === 'external'; }, 3000, 'switch folder en subtitle');
      await page.evaluate(() => { const s = document.querySelector('#subs-source-select'); s.value = 'external'; s.dispatchEvent(new Event('change', { bubbles: true })); });
      await waitState(() => { const fl = window.__frameLingo; return fl.state.externalSub?.name === 'demo.srt' && fl.state.cues.length === 4; }, 3000, 'switch back primary subtitle');
      // 竖屏布局（方案 A）：视频占满宽度在上；面板从下方可拖拽（把手）；液态玻璃 Dock 悬浮在底部，解析球居中
      assert.equal(await page.locator('.ctrl-center').isVisible(), false, '窄屏隐藏音量条（使用设备音量键）');
      assert.equal(await page.locator('.study-tabs').isVisible(), false, '竖屏不再使用顶部三段页签，改由 Dock 承担');
      assert.equal(await page.locator('#dock').isVisible(), true, '底部 Dock 应可见');
      assert.equal(await page.locator('#sheet-handle').isVisible(), true, '面板应有拖拽把手');
      assert.equal(await page.locator('#btn-jump-back').isVisible(), false, '竖屏由双击左右半区 ±5 秒取代 −5s 按钮');
      for (const sel of ['#dock-subs', '#dock-notes', '#btn-analyze', '#dock-library', '#dock-settings']) {
        const r = await withinViewport(page, sel);
        assert.ok(r.w >= 44 && r.h >= 44, `${sel} 触控目标应 ≥ 44px（实际 ${Math.round(r.w)}×${Math.round(r.h)}）`);
      }
      const play = await withinViewport(page, '#btn-play');
      const analyze = await withinViewport(page, '#btn-analyze');
      assert.equal(await page.evaluate(() => document.querySelector('#dock').contains(document.querySelector('#btn-analyze'))), true, '解析球应位于 Dock 中');
      assert.ok(analyze.top > play.bottom - 2, '解析球位于画面下方的 Dock 中');
      const glass = await page.evaluate(() => { const cs = getComputedStyle(document.querySelector('#dock')); return { bf: cs.backdropFilter || cs.webkitBackdropFilter || '', radius: cs.borderRadius }; });
      assert.match(glass.bf, /blur\(18px\)/, `Dock 应为液态玻璃（blur 18px），实际：${glass.bf}`);
      assert.equal(glass.radius, '26px', '手机 Dock 圆角 26px');
      // 画面内只保留一排深色玻璃控件：播放 / 时间 / 字幕 / 全屏，且整条控制区叠在画面内部
      for (const sel of ['#btn-toggle-subs', '#btn-fullscreen']) {
        const r = await withinViewport(page, sel);
        assert.ok(r.h >= 34, `${sel} 触控高度应足够（实际 ${r.h}）`);
      }
      const ctrlBox = await page.locator('#controls').boundingBox();
      const stageBox = await page.locator('#video-stage').boundingBox();
      assert.ok(ctrlBox.y + ctrlBox.height <= stageBox.y + stageBox.height + 1, '竖屏控制条叠在画面内部');
      const tb = await page.locator('.theater').boundingBox();
      const sb = await page.locator('.study').boundingBox();
      assert.ok(sb.y >= tb.y + tb.height - 2, '竖屏学习面板应在播放器下方');
      assert.ok(tb.width >= 389, `竖屏视频应占满宽度（实际 ${tb.width}）`);
      await noOverflow(page);
      await page.screenshot({ path: path.join(SHOT_DIR, 'm-03-native-workspace.png') });
    });

    // ============================================================
    await step('M4 DeepSeek 官方协议（原生网络桥）：预设、API Key、测试连接与关闭思考', async () => {
      // 手机顶栏只留 返回 / 标题 / 更多：模型设置收在「更多」里
      await page.click('#btn-more');
      await page.locator('#more-menu.is-open').waitFor({ state: 'visible' });
      await page.click('#btn-settings-top');
      await page.locator('#modal-settings:not(.hidden)').waitFor({ state: 'visible' });
      await page.selectOption('#set-provider', 'deepseek');
      assert.equal(await page.inputValue('#set-protocol'), 'deepseek');
      assert.equal(await page.inputValue('#set-baseurl'), 'https://api.deepseek.com');
      assert.equal(await page.inputValue('#set-model'), 'deepseek-flash');
      assert.match(await page.locator('#set-protocol-label').innerText(), /DeepSeek 官方/);
      await page.fill('#set-apikey', 'sk-deepseek-sim');
      await page.click('#btn-test-ai');
      await page.locator('#settings-test-result.is-ok').waitFor({ state: 'visible', timeout: 8000 });
      const f = await fake();
      const req = f.http.at(-1);
      assert.equal(req.url, 'https://api.deepseek.com/chat/completions', 'DeepSeek 官方协议应请求 /chat/completions');
      assert.equal(req.method, 'POST');
      assert.equal(req.headers.authorization, 'Bearer sk-deepseek-sim', '应使用 DeepSeek API Key 作为 Bearer');
      assert.equal(req.body.model, 'deepseek-flash');
      assert.deepEqual(req.body.thinking, { type: 'disabled' }, 'DeepSeek 协议应关闭深度思考');
      assert.equal(req.body.max_tokens, 32);
      await noOverflow(page);
      await page.screenshot({ path: path.join(SHOT_DIR, 'm-04-native-settings.png') });
      await page.click('#btn-save-settings');
      await page.locator('#modal-settings.hidden').waitFor({ state: 'attached' });
      await waitState(() => document.querySelector('#modal-settings').classList.contains('hidden'), 4000, 'settings closed');
      assert.equal(await page.locator('#ai-status-dot').evaluate((el) => el.classList.contains('is-ok')), true);
    });

    // ============================================================
    await step('M5 通过原生 HTTP 桥解析当前帧：请求体带截图与 DeepSeek 关闭思考，结果结构化渲染', async () => {
      await page.evaluate(async () => { await window.__frameLingo.player.seekTo(0.95); });
      await page.click('#btn-analyze');
      await page.locator('#ai-panel .ai-result').waitFor({ state: 'visible', timeout: 10000 });
      assert.equal(await page.locator('#ai-panel .line-card').count(), 2);
      assert.equal(await page.locator('#ai-panel .vocab-item').count(), 4);
      const f = await fake();
      const req = f.http.at(-1);
      assert.equal(req.url, 'https://api.deepseek.com/chat/completions');
      assert.equal(req.headers.authorization, 'Bearer sk-deepseek-sim');
      assert.deepEqual(req.body.thinking, { type: 'disabled' });
      assert.equal(req.body.max_tokens, 2600);
      const parts = req.body.messages?.[1]?.content;
      assert.ok(Array.isArray(parts), '解析请求应包含图文内容数组');
      const img = parts.find((p) => p.type === 'image_url');
      assert.match(img.image_url.url, /^data:image\/jpeg;base64,/, '应附带当前帧截图（JPEG data URL）');
      assert.ok(img.image_url.url.length > 5000, '截图应是真实画面');
      const txt = parts.filter((p) => p.type === 'text').map((p) => p.text).join('\n');
      assert.match(txt, /当前字幕文本/);
      assert.match(txt, /夕日がこんなに近いよ/);
      await noOverflow(page);
      await page.screenshot({ path: path.join(SHOT_DIR, 'm-05-native-ai-result.png') });
    });

    // ============================================================
    await step('M6 生成图影笔记（未指定笔记文件夹）：仍保存在本机并提示去指定；编辑器请求深色状态栏', async () => {
      await page.click('#ai-panel [data-action="generate-note"]');
      await page.locator('#modal-note:not(.hidden)').waitFor({ state: 'visible' });
      await waitState(() => window.__frameLingo.notes.isEditorOpen(), 5000, 'editor open');
      let f = await fake();
      assert.ok(f.calls.includes('light:true'), '纸张编辑器打开时应切换浅色系统栏图标');
      // 等弹入动画结束再量尺寸
      await page.waitForTimeout(360);
      // 移动端编辑器：单栏全屏，底部保存栏在视口内
      const ed = await page.locator('.note-editor').boundingBox();
      const vp = page.viewportSize();
      assert.ok(ed.width >= vp.width - 2 && ed.height >= vp.height - 4, `编辑器应全屏单栏：${JSON.stringify(ed)}`);
      const fieldsTop = (await page.locator('.ne-fields').boundingBox()).y;
      const visualBottom = (await page.locator('.ne-visual').boundingBox());
      assert.ok(fieldsTop >= visualBottom.y + visualBottom.height - 2, '窄屏时笔记内容在截图批注下方');
      await noOverflow(page);
      await page.screenshot({ path: path.join(SHOT_DIR, 'm-06-native-editor.png') });
      await page.locator('#ne-save').scrollIntoViewIfNeeded();
      await page.click('#ne-save');
      await waitState(() => !window.__frameLingo.notes.isEditorOpen(), 6000, 'editor closed after save');
      await waitState(() => /还没有指定笔记文件夹/.test(document.querySelector('#toasts')?.innerText || ''), 4000, 'no-folder toast');
      f = await fake();
      assert.equal(Object.keys(f.notes).length, 0, '未指定笔记文件夹时不应写盘');
      assert.ok(f.calls.includes('light:false'), '关闭编辑器后应恢复深色系统栏图标');
      assert.equal(await page.evaluate(() => window.__frameLingo.notes.notes.length), 1);
    });

    // ============================================================
    await step('M7 选择笔记文件夹：已有笔记自动以 Markdown 写入，编辑器改名 / 删除同步到文件夹', async () => {
      await page.click('#dock-library');
      await waitState(() => window.__frameLingo.state.view === 'landing', 3000, 'home');
      await page.click('#btn-choose-notes-folder');
      await waitState(() => Object.keys(window.__fakeNativeState.notes).length === 1, 6000, 'note synced to new folder');
      assert.equal(await page.locator('#lib-notes-name').innerText(), 'FrameLingoNotes');
      let f = await fake();
      const firstId = Object.keys(f.notes)[0];
      const entry = f.notes[firstId];
      assert.match(entry.filename, /\.md$/);
      assert.match(entry.markdown, /^# /);
      assert.match(entry.markdown, /来自视频《demo\.webm》/);
      assert.match(entry.markdown, /!\[视频截图\]\(data:image\/jpeg;base64,/);
      assert.match(await page.locator('#toasts').innerText(), /已写入 1 条笔记/);

      // 重新打开视频 → 笔记页 → 打开编辑器改标题保存
      await page.click('[data-lib-video]');
      await waitState(() => window.__frameLingo.state.view === 'workspace' && window.__frameLingo.state.duration > 5, 10000, 'reopen lib video');
      await page.click('#dock-notes');
      await page.locator('#notes-folder-bar').waitFor({ state: 'visible' });
      assert.match(await page.locator('#notes-folder-bar').innerText(), /FrameLingoNotes/);
      await page.click('#notes-list [data-action="open-note"]');
      await page.locator('#modal-note:not(.hidden)').waitFor({ state: 'visible' });
      await page.fill('#ne-title', '新标题');
      await page.locator('#ne-save').scrollIntoViewIfNeeded();
      await page.click('#ne-save');
      await waitState(() => !window.__frameLingo.notes.isEditorOpen(), 6000, 'editor closed after rename');
      await waitState(() => Object.values(window.__fakeNativeState.notes).some((n) => n.filename === '新标题.md'), 5000, 'note renamed on folder');
      f = await fake();
      assert.equal(Object.keys(f.notes).length, 1, '改名同步应复用同一个文件而不是新增');
      assert.match(Object.values(f.notes)[0].markdown, /^# 新标题/);

      // 删除笔记 → 文件夹里同步删除
      await page.click('#notes-list [data-action="open-note"]');
      await page.locator('#modal-note:not(.hidden)').waitFor({ state: 'visible' });
      await page.locator('#ne-delete').scrollIntoViewIfNeeded();
      await page.click('#ne-delete');
      await page.locator('#modal-confirm:not(.hidden)').waitFor({ state: 'visible' });
      await page.click('#confirm-ok');
      await waitState(() => !window.__frameLingo.notes.isEditorOpen(), 6000, 'editor closed after delete');
      await waitState(() => Object.keys(window.__fakeNativeState.notes).length === 0, 5000, 'note removed from folder');
      assert.equal(await page.evaluate(() => window.__frameLingo.notes.notes.length), 0);
    });

    // ============================================================
    await step('M8 沉浸播放（原生 setImmersive）、返回键逐级关闭、切后台暂停并保存进度', async () => {
      await page.click('#btn-fullscreen');
      await waitState(() => window.__fakeNativeState.calls.includes('immersive:true'), 3000, 'immersive on');
      assert.equal(await page.locator('#workspace').evaluate((el) => el.classList.contains('is-immersive')), true);
      // 返回键：先退出沉浸（仍留在工作区）
      let handled = await page.evaluate(() => window.__frameLingo.handleBack());
      assert.equal(handled, true);
      await waitState(() => window.__fakeNativeState.calls.includes('immersive:false') && !window.__frameLingo.player.immersive, 3000, 'immersive off');
      assert.equal(await page.evaluate(() => window.__frameLingo.state.view), 'workspace');
      // 再按返回：回到首页
      handled = await page.evaluate(() => window.__frameLingo.handleBack());
      assert.equal(handled, true);
      await waitState(() => window.__frameLingo.state.view === 'landing', 3000, 'back to landing');
      assert.equal(await page.evaluate(() => window.__frameLingo.handleBack()), false, '首页不拦截返回键（交给原生双击退出）');
      // 设置弹窗打开时返回键关闭弹窗
      await page.click('#btn-settings-top');
      await page.locator('#modal-settings:not(.hidden)').waitFor({ state: 'visible' });
      assert.equal(await page.evaluate(() => window.__frameLingo.handleBack()), true);
      await waitState(() => document.querySelector('#modal-settings').classList.contains('hidden'), 3000, 'settings closed by back');

      // 切后台：暂停视频并保存进度
      await page.click('[data-lib-video]');
      await waitState(() => window.__frameLingo.state.view === 'workspace' && window.__frameLingo.state.duration > 5, 10000, 'reopen for pause');
      await page.evaluate(async () => { await window.__frameLingo.player.seekTo(6.8); await window.__frameLingo.player.play(); });
      await waitState(() => !window.__frameLingo.player.video.paused, 3000, 'playing');
      await page.waitForTimeout(350);
      await page.evaluate(() => window.__frameLingoOnPause());
      assert.equal(await page.evaluate(() => window.__frameLingo.player.video.paused), true, 'onPause 应暂停视频');
      const prog = await page.evaluate(() => JSON.parse(localStorage.getItem('fl.progress.v1') || '{}')['saf:v1']);
      assert.ok(prog && prog.time >= 6.7, `切后台应保存进度（实际 ${prog?.time}）`);
    });

    await step('M9 Android 模拟流程无脚本错误', async () => {
      assert.deepEqual(native.errors, []);
      await native.context.close();
    });

    // ============================================================
    const plain = await newMobileContext({ viewport: { width: 390, height: 844 } });
    const p2 = plain.page;
    currentPage = p2;
    const wait2 = (fn, timeout = 8000, label = 'state') => p2.waitForFunction(fn, null, { timeout }).catch((err) => {
      throw new Error(`等待条件超时（${label}）：${err.message.split('\n')[0]}`);
    });

    await step('M10 手机浏览器（非原生）：首页、示例播放、竖屏两行控制条、DeepSeek 设置单列排布', async () => {
      await p2.goto(app.baseURL + '/', { waitUntil: 'networkidle' });
      await wait2(() => window.__frameLingo?.state?.view === 'landing', 10000, 'init');
      assert.equal(await p2.locator('#native-library').isVisible(), false);
      assert.equal(await p2.locator('#dropzone').isVisible(), true);
      assert.match(await p2.locator('#btn-open-video').innerText(), /打开本地视频/);
      await noOverflow(p2);
      await p2.screenshot({ path: path.join(SHOT_DIR, 'm-07-mobile-landing.png') });

      await p2.click('#btn-demo');
      await wait2(() => { const fl = window.__frameLingo; return fl.state.view === 'workspace' && fl.state.duration > 5 && fl.player.video.readyState >= 2; }, 12000, 'demo loaded');
      await p2.evaluate(async () => { await window.__frameLingo.player.pause(); await window.__frameLingo.player.seekTo(0.95); });
      await p2.waitForTimeout(300);
      assert.equal(await p2.locator('.ctrl-center').isVisible(), false);
      // 竖屏：顶栏只留 返回 / 标题 / 更多；视频里是深色玻璃控件；底部液态玻璃 Dock 五项，解析球居中
      assert.equal(await p2.locator('#btn-ws-back').isVisible(), true);
      assert.equal(await p2.locator('#brand-home').isVisible(), false, '顶栏品牌位让给返回按钮');
      assert.equal(await p2.locator('#btn-more').isVisible(), true);
      assert.equal(await p2.locator('#dock').isVisible(), true);
      assert.equal(await p2.locator('.study-tabs').isVisible(), false, '竖屏用 Dock 替代顶部页签');
      for (const sel of ['#dock-subs', '#dock-notes', '#btn-analyze', '#dock-library', '#dock-settings']) {
        const r = await withinViewport(p2, sel);
        assert.ok(r.w >= 44 && r.h >= 44, `${sel} 触控目标应 ≥ 44px（实际 ${Math.round(r.w)}×${Math.round(r.h)}）`);
      }
      const play = await withinViewport(p2, '#btn-play');
      const analyze = await withinViewport(p2, '#btn-analyze');
      assert.ok(analyze.top > play.bottom - 2, '解析球位于画面下方的 Dock 中');
      assert.equal(await p2.evaluate(() => document.querySelector('#dock').contains(document.querySelector('#btn-analyze'))), true);
      await noOverflow(p2);
      await p2.screenshot({ path: path.join(SHOT_DIR, 'm-08-mobile-workspace.png') });

      // 设置弹窗在手机上为底部弹层且表单单列：入口收在「更多」菜单
      await p2.click('#btn-more');
      await p2.locator('#more-menu.is-open').waitFor({ state: 'visible' });
      await p2.click('#btn-settings-top');
      await p2.locator('#modal-settings:not(.hidden)').waitFor({ state: 'visible' });
      const prov = await p2.locator('#set-provider').boundingBox();
      const proto = await p2.locator('#set-protocol').boundingBox();
      assert.ok(proto.y >= prov.y + prov.height - 2, '窄屏设置表单单列排布');
      await noOverflow(p2);
      await p2.screenshot({ path: path.join(SHOT_DIR, 'm-09-mobile-settings.png') });
      await p2.click('#modal-settings .icon-close');
      await wait2(() => document.querySelector('#modal-settings').classList.contains('hidden'), 3000, 'settings closed');
      assert.deepEqual(plain.errors, []);
      await plain.context.close();
    });

    // ============================================================
    const land = await newMobileContext({ viewport: { width: 844, height: 390 } });
    const p3 = land.page;
    currentPage = p3;
    await step('M11 手机横屏：播放器在左、学习面板在右，控制条不溢出且整屏无横向滚动', async () => {
      await p3.goto(app.baseURL + '/', { waitUntil: 'networkidle' });
      await p3.waitForFunction(() => window.__frameLingo?.state?.view === 'landing', null, { timeout: 10000 });
      await p3.click('#btn-demo');
      await p3.waitForFunction(() => { const fl = window.__frameLingo; return fl.state.view === 'workspace' && fl.state.duration > 5 && fl.player.video.readyState >= 2; }, null, { timeout: 12000 });
      await p3.evaluate(async () => { await window.__frameLingo.player.pause(); await window.__frameLingo.player.seekTo(0.95); });
      await p3.waitForTimeout(350);
      const tb = await p3.locator('.theater').boundingBox();
      const sb = await p3.locator('.study').boundingBox();
      assert.ok(sb.x >= tb.x + tb.width - 2, `横屏应为左右分栏：theater=${JSON.stringify(tb)} study=${JSON.stringify(sb)}`);
      assert.ok(tb.height > 200 && sb.height > 200, '左右两栏都应占满高度');
      const stage = await p3.locator('#video-stage').boundingBox();
      assert.ok(stage.height > 110, `横屏画面区域高度应足够（实际 ${stage.height}）`);
      for (const sel of ['#btn-play', '#btn-analyze', '#btn-fullscreen', '#speed-select']) await withinViewport(p3, sel);
      const shell = await p3.locator('#video-shell').boundingBox();
      assert.ok(shell.y + shell.height <= 390, `播放器外壳不应超出 390 高度：bottom=${shell.y + shell.height}`);
      await noOverflow(p3);
      await p3.screenshot({ path: path.join(SHOT_DIR, 'm-10-landscape.png') });
      assert.deepEqual(land.errors, []);
      await land.context.close();
    });

    // ============================================================
    const small = await newMobileContext({ viewport: { width: 320, height: 640 } });
    const p4 = small.page;
    currentPage = p4;
    await step('M12 320px 小屏：首页与播放工作区无横向溢出，Dock 与画面控件不挤出屏幕', async () => {
      await p4.goto(app.baseURL + '/', { waitUntil: 'networkidle' });
      await p4.waitForFunction(() => window.__frameLingo?.state?.view === 'landing', null, { timeout: 10000 });
      await noOverflow(p4);
      await p4.screenshot({ path: path.join(SHOT_DIR, 'm-11-small-landing.png') });
      await p4.click('#btn-demo');
      await p4.waitForFunction(() => { const fl = window.__frameLingo; return fl.state.view === 'workspace' && fl.state.duration > 5 && fl.player.video.readyState >= 2; }, null, { timeout: 12000 });
      await p4.evaluate(async () => { await window.__frameLingo.player.pause(); });
      await p4.waitForTimeout(250);
      // 液态玻璃 Dock 五项在 320 宽下仍各自 ≥ 44px 并落在视口内
      for (const sel of ['#dock-subs', '#dock-notes', '#btn-analyze', '#dock-library', '#dock-settings']) {
        const r = await withinViewport(p4, sel);
        assert.ok(r.w >= 44 && r.h >= 44, `320px 下 ${sel} 触控目标应 ≥ 44px：${Math.round(r.w)}×${Math.round(r.h)}`);
      }
      for (const sel of ['#btn-play', '#btn-toggle-subs', '#btn-fullscreen']) await withinViewport(p4, sel);
      const fit = await p4.evaluate(() => {
        const label = document.querySelector('#btn-analyze-label');
        const lr = label.getBoundingClientRect();
        const br = document.querySelector('#btn-analyze').getBoundingClientRect();
        const ctrl = document.querySelector('.controls').getBoundingClientRect();
        const time = document.querySelector('.time-display').getBoundingClientRect();
        const fast = document.querySelector('#btn-fullscreen').getBoundingClientRect();
        return { labelOver: lr.left < br.left - 2 || lr.right > br.right + 2, timeRight: time.right, fastLeft: fast.left, ctrlLeft: ctrl.left, ctrlRight: ctrl.right };
      });
      assert.ok(!fit.labelOver, `解析球文字不应被裁切：${JSON.stringify(fit)}`);
      assert.ok(fit.timeRight <= fit.fastLeft + 1, `时间显示不应挤到字幕 / 全屏按钮：${JSON.stringify(fit)}`);
      await noOverflow(p4);
      // 更多菜单里的逐帧 / 倍速也要完整落在视口内
      await p4.click('#btn-more');
      await p4.locator('#more-menu.is-open').waitFor({ state: 'visible' });
      for (const sel of ['#btn-step-back', '#btn-step-fwd', '#speed-select']) await withinViewport(p4, sel);
      await noOverflow(p4);
      await p4.screenshot({ path: path.join(SHOT_DIR, 'm-12b-small-more.png') });
      await p4.click('#btn-more');
      await p4.waitForTimeout(150);
      await p4.screenshot({ path: path.join(SHOT_DIR, 'm-12-small-workspace.png') });
      assert.deepEqual(small.errors, []);
      await small.context.close();
    });

    // ============================================================
    const dockCtx = await newMobileContext({ viewport: { width: 390, height: 844 } });
    const p5 = dockCtx.page;
    currentPage = p5;
    const wait5 = (fn, timeout = 8000, label = 'state') => p5.waitForFunction(fn, null, { timeout }).catch((err) => {
      throw new Error(`等待条件超时（${label}）：${err.message.split('\n')[0]}`);
    });
    await step('M13 液态玻璃 Dock 与抽屉面板：三档吸附、返回键链路、双击 ±5 秒、单击显隐控件、拖动进度、更多菜单', async () => {
      await p5.goto(app.baseURL + '/', { waitUntil: 'networkidle' });
      await wait5(() => window.__frameLingo?.state?.view === 'landing', 10000, 'init');
      await p5.click('#btn-demo');
      await wait5(() => { const fl = window.__frameLingo; return fl.state.view === 'workspace' && fl.state.duration > 5 && fl.player.video.readyState >= 2; }, 12000, 'demo loaded');
      await p5.evaluate(async () => { await window.__frameLingo.player.pause(); await window.__frameLingo.player.seekTo(2.0); });
      await p5.waitForTimeout(300);
      const st = () => p5.evaluate(() => ({ tab: window.__frameLingo.state.tab, sheet: window.__frameLingo.state.sheet, t: window.__frameLingo.player.getTime() }));

      // Dock 项切换面板：台词 / 笔记
      await p5.click('#dock-subs');
      assert.equal((await st()).tab, 'subs');
      assert.equal(await p5.locator('#tab-subs').isVisible(), true, 'Dock 台词应显示台词面板');
      assert.equal(await p5.locator('#dock-subs').evaluate((el) => el.classList.contains('is-active')), true);
      await p5.click('#dock-notes');
      assert.equal((await st()).tab, 'notes');
      assert.equal(await p5.locator('#tab-notes').isVisible(), true, 'Dock 笔记应显示笔记面板');
      await p5.click('#dock-subs');
      await p5.waitForTimeout(150);

      // 轻点把手 → 内容优先：视频缩为 88px 迷你条，出现「放大画面」
      await p5.click('#sheet-handle');
      await p5.waitForTimeout(600);
      assert.equal((await st()).sheet, 1, '轻点把手应切到内容优先');
      const th1 = await p5.locator('.theater').boundingBox();
      assert.ok(Math.abs(th1.height - 88) <= 2, `内容优先时视频应缩为 88px 迷你条（实际 ${th1.height}）`);
      assert.equal(await p5.locator('#btn-mini-expand').isVisible(), true);
      await p5.click('#btn-mini-expand');
      await p5.waitForTimeout(600);
      assert.equal((await st()).sheet, 0, '迷你条上点「放大画面」应回到视频优先');

      // 把把手向下拖 → 收起：只留一行当前句
      const hb = await p5.locator('#sheet-handle').boundingBox();
      await p5.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
      await p5.mouse.down();
      await p5.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2 + 120, { steps: 8 });
      await p5.mouse.up();
      await p5.waitForTimeout(400);
      assert.equal((await st()).sheet, 2, '向下拖动把手应收起面板');
      assert.equal(await p5.locator('#sheet-peek').isVisible(), true, '收起后只留一行当前句');
      assert.equal(await p5.locator('.study-body').isVisible(), false, '收起后面板内容隐藏');
      assert.match(await p5.locator('#sheet-peek-text').innerText(), /夕日|見て/, '一行当前句应显示当前台词');

      // 返回键链路：面板不在默认档时先把面板回到视频优先，仍留在工作区
      assert.equal(await p5.evaluate(() => window.__frameLingo.handleBack()), true);
      await p5.waitForTimeout(200);
      assert.equal((await st()).sheet, 0, '返回键先把面板恢复到视频优先');
      assert.equal(await p5.evaluate(() => window.__frameLingo.state.view), 'workspace');

      // 收起状态轻点「一行当前句」→ 展开回视频优先
      await p5.evaluate(() => window.__frameLingo.setSheet(2));
      await p5.waitForTimeout(150);
      await p5.click('#sheet-peek');
      await p5.waitForTimeout(250);
      assert.equal((await st()).sheet, 0, '轻点一行当前句应展开面板');

      // 双击画面右半区 +5 秒（带涟漪反馈），左半区 −5 秒
      const dblTap = (ratio) => p5.evaluate((fx) => {
        const stage = document.querySelector('#video-stage');
        const r = stage.getBoundingClientRect();
        const x = r.left + r.width * fx, y = r.top + r.height * 0.45;
        const fire = (type) => stage.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 9, pointerType: 'touch', isPrimary: true, button: 0, clientX: x, clientY: y }));
        fire('pointerdown'); fire('pointerup'); fire('pointerdown'); fire('pointerup');
      }, ratio);
      await p5.evaluate(() => window.__frameLingo.player.seekTo(2.0));
      await dblTap(0.78);
      await wait5(() => Math.abs(window.__frameLingo.player.getTime() - 7.0) < 0.7, 3000, 'double-tap +5s');
      assert.ok(await p5.locator('#video-stage .tap-ripple').count() >= 1, '双击应有涟漪反馈');
      await p5.evaluate(() => window.__frameLingo.player.seekTo(7.0));
      await p5.waitForTimeout(150);
      await dblTap(0.22);
      await wait5(() => Math.abs(window.__frameLingo.player.getTime() - 2.0) < 0.7, 3000, 'double-tap -5s');

      // 单击画面：显隐控件（字幕保持）；再单击恢复
      const tapOnce = () => p5.evaluate(() => {
        const stage = document.querySelector('#video-stage');
        const r = stage.getBoundingClientRect();
        const x = r.left + r.width * 0.5, y = r.top + r.height * 0.3;
        const fire = (type) => stage.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 11, pointerType: 'touch', isPrimary: true, button: 0, clientX: x, clientY: y }));
        fire('pointerdown'); fire('pointerup');
      });
      await p5.waitForTimeout(320);
      await tapOnce();
      await p5.waitForTimeout(430);
      assert.equal(await p5.evaluate(() => document.querySelector('#workspace').classList.contains('is-ui-hidden')), true, '单击画面应隐藏控件');
      await tapOnce();
      await p5.waitForTimeout(430);
      assert.equal(await p5.evaluate(() => document.querySelector('#workspace').classList.contains('is-ui-hidden')), false, '再单击应显示控件');

      // 水平拖动画面：实时显示时间气泡，松手后跳到目标时间
      await p5.evaluate(() => { window.__frameLingo.player.seekTo(2.0); });
      await p5.waitForTimeout(200);
      const dragRes = await p5.evaluate(() => {
        const stage = document.querySelector('#video-stage');
        const r = stage.getBoundingClientRect();
        const y = r.top + r.height * 0.5;
        const x0 = r.left + r.width * 0.3;
        const fire = (type, x) => stage.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 13, pointerType: 'touch', isPrimary: true, button: 0, clientX: x, clientY: y }));
        fire('pointerdown', x0); fire('pointermove', x0 + r.width * 0.25);
        const bubble = document.querySelector('#seek-bubble').classList.contains('is-visible');
        const text = document.querySelector('#seek-bubble-time').textContent;
        fire('pointerup', x0 + r.width * 0.25);
        return { bubble, text };
      });
      assert.equal(dragRes.bubble, true, '水平拖动应显示时间气泡');
      assert.match(dragRes.text, /00:0[45] /);
      await wait5(() => window.__frameLingo.player.getTime() > 4.2, 3000, 'horizontal drag seek');
      assert.equal(await p5.evaluate(() => document.querySelector('#seek-bubble').classList.contains('is-visible')), false, '松手后气泡收起');

      // 更多菜单：播放微调（逐帧 / 倍速）+ 指南 / 模型设置 / 更换视频；返回键先收起菜单
      await p5.click('#btn-more');
      await p5.locator('#more-menu.is-open').waitFor({ state: 'visible' });
      for (const sel of ['#speed-select', '#btn-step-back', '#btn-step-fwd', '#btn-help', '#btn-settings-top', '#btn-open-video-top']) {
        await withinViewport(p5, sel);
      }
      assert.equal(await p5.locator('#btn-more').getAttribute('aria-expanded'), 'true');
      assert.equal(await p5.evaluate(() => window.__frameLingo.handleBack()), true, '返回键先收起更多菜单');
      assert.equal(await p5.locator('#more-menu').evaluate((el) => el.classList.contains('is-open')), false);
      assert.equal(await p5.locator('#btn-more').getAttribute('aria-expanded'), 'false');

      // 再按返回：回到视频库（首页），Dock 随之隐藏
      assert.equal(await p5.evaluate(() => window.__frameLingo.handleBack()), true);
      await wait5(() => window.__frameLingo.state.view === 'landing', 3000, 'back to landing');
      assert.equal(await p5.locator('#dock').isVisible(), false);
      assert.deepEqual(dockCtx.errors, []);
      await dockCtx.context.close();
    });

    // ============================================================
    const examCtx = await newMobileContext({ viewport: { width: 390, height: 844 }, native: true });
    const p6 = examCtx.page;
    currentPage = p6;
    const wait6 = (fn, timeout = 8000, label = 'state') => p6.waitForFunction(fn, null, { timeout }).catch((err) => {
      throw new Error(`等待条件超时（${label}）：${err.message.split('\n')[0]}`);
    });
    await examCtx.context.addInitScript(() => {
      try {
        localStorage.setItem('fl.settings.v1', JSON.stringify({
          provider: 'deepseek', protocol: 'deepseek', baseUrl: 'https://api.deepseek.com',
          apiKey: 'sk-deepseek-exam', model: 'deepseek-flash', lang: 'zh-CN', extraPrompt: '', mode: 'n2',
        }));
      } catch { /* noop */ }
    });
    await step('M14 学习模式（原生网络桥）：设置内切到日语 N2 → 请求带考级提示词 / 词表命中 / 3600 上限与考级词汇卡；同帧同模式解析球不重复请求，切模式后重新解析；语言不匹配与模型回退按通用输出', async () => {
      const fake6 = () => p6.evaluate(() => window.__fakeNativeState);
      const analyzeHttp = () => p6.evaluate(() => window.__fakeNativeState.http.filter((h) => Array.isArray(h.body?.messages?.[1]?.content)));
      const sysOf = (h) => String(h.body?.messages?.[0]?.content || '');
      const userOf = (h) => (h.body?.messages?.[1]?.content || []).filter((p) => p.type === 'text').map((p) => p.text || '').join('\n');

      await p6.goto(app.baseURL + '/', { waitUntil: 'networkidle' });
      await wait6(() => window.__frameLingo?.state?.view === 'landing', 10000, 'init');
      await p6.evaluate(() => window.__frameLingoNativeReady && window.__frameLingoNativeReady(JSON.stringify(window.__fakeNativeState.library)));
      // 原生视频库也精简完毕：不再有 eyebrow / 说明段落 / 两行提示
      assert.equal(await p6.locator('#lib-summary, #lib-video-hint, #lib-notes-hint, .lib-head .eyebrow, #native-library .eyebrow').count(), 0, '视频库冗余提示已移除');
      assert.equal(await p6.evaluate(() => window.__frameLingo.state.settings.mode), 'n2', '学习模式从设置恢复');
      await p6.click('#btn-choose-video-folder');
      await p6.locator('[data-lib-video]').waitFor({ state: 'visible', timeout: 6000 });
      await p6.click('[data-lib-video]');
      await wait6(() => { const fl = window.__frameLingo; return fl.state.view === 'workspace' && fl.state.duration > 5 && fl.player.video.readyState >= 2; }, 12000, 'video loaded');
      await p6.evaluate(async () => { await window.__frameLingo.player.pause(); await window.__frameLingo.player.seekTo(0.95); });
      await wait6(() => /夕日がこんなに近いよ/.test(document.querySelector('#subtitle-overlay')?.innerText || ''), 4000, 'subtitle overlay');
      // 模式入口只在设置弹窗里：工作区没有任何模式切换控件或文字
      assert.equal(await p6.locator('#workspace #set-mode, #workspace [data-study-mode]').count(), 0);
      assert.ok(!/学习模式|日语 N2|英语四六级/.test(await p6.locator('#workspace').innerText()), '工作区不显示当前学习模式');

      // 1) 日语 N2：原生桥请求带考级提示词与 3600 上限
      await p6.click('#btn-analyze');
      await p6.locator('#ai-panel .exam-card').first().waitFor({ state: 'visible', timeout: 10000 });
      let reqs = await analyzeHttp();
      assert.equal(reqs.length, 1);
      let req = reqs.at(-1);
      assert.equal(req.url, 'https://api.deepseek.com/chat/completions');
      assert.equal(req.body.max_tokens, 3600, '考级模式输出上限 3600');
      assert.deepEqual(req.body.thinking, { type: 'disabled' });
      assert.ok(sysOf(req).includes('【考级模式：日语 N2】'));
      assert.ok(userOf(req).includes('【内置高频词表命中（日语 N2）'));
      assert.ok(userOf(req).includes('夕日（ゆうひ）'));
      assert.ok(userOf(req).includes('夕日がこんなに近いよ'));
      assert.equal(await p6.locator('#ai-panel .exam-card').count(), 3);
      assert.equal(await p6.locator('#ai-panel .vocab-item').count(), 0);
      assert.match(await p6.locator('#ai-panel .exam-summary').innerText(), /本句 N2 考级词 3 个/);
      assert.equal(await p6.locator('#ai-panel .exam-card').first().locator('.exam-word').innerText(), '夕日');
      assert.equal(await p6.locator('#ai-panel .exam-card').first().locator('.exam-level').innerText(), 'N2 核心');
      assert.match(await p6.locator('#ai-panel .exam-card').first().locator('.exam-detail').innerText(), /考级详解/);
      await p6.evaluate(() => window.__frameLingo.setSheet(1));
      await p6.waitForTimeout(550);
      await noOverflow(p6, '390px 考级词汇卡不应横向溢出');
      await p6.evaluate(() => {
        document.querySelector('#toasts')?.replaceChildren();
        const sc = document.querySelector('#ai-panel .ai-scroll');
        const sec = document.querySelector('#ai-panel .exam-section');
        if (sc && sec) sc.scrollTop += sec.getBoundingClientRect().top - sc.getBoundingClientRect().top - 24;
      });
      await p6.waitForTimeout(260);
      await p6.screenshot({ path: path.join(SHOT_DIR, 'm-13-native-exam-n2.png') });

      // 2) 解析球：同一帧 + 同一模式且已有结果 → 只提示不重复发请求
      await p6.click('#btn-analyze');
      await p6.waitForTimeout(450);
      assert.equal((await analyzeHttp()).length, 1, '同帧同模式不应重复解析');
      assert.match(await p6.locator('#toasts').innerText(), /这一帧已经解析好了/);

      // 3) 在设置里切到「英语四六级」→ 解析球按新模式重新解析；字幕是日语 → 回退通用提示词（2600 上限）且不强制改模式
      await p6.click('#btn-more');
      await p6.locator('#more-menu.is-open').waitFor({ state: 'visible' });
      await p6.click('#btn-settings-top');
      await p6.locator('#modal-settings:not(.hidden)').waitFor({ state: 'visible' });
      await p6.selectOption('#set-mode', 'cet');
      await p6.click('#btn-save-settings');
      await p6.locator('#modal-settings').waitFor({ state: 'hidden' });
      assert.equal(await p6.evaluate(() => window.__frameLingo.state.settings.mode), 'cet');
      await p6.click('#btn-analyze');
      await p6.locator('#ai-panel .ai-result .vocab-list').waitFor({ state: 'visible', timeout: 10000 });
      reqs = await analyzeHttp();
      assert.equal(reqs.length, 2, '切换模式后解析球应重新解析当前帧');
      req = reqs.at(-1);
      assert.equal(req.body.max_tokens, 2600, '四六级 + 日语字幕 → 通用 2600');
      assert.ok(!sysOf(req).includes('考级模式') && !userOf(req).includes('内置高频词表'));
      assert.equal(await p6.locator('#ai-panel .exam-card, #ai-panel .exam-section').count(), 0, '语言不匹配不显示考级词汇卡');
      assert.equal(await p6.locator('#ai-panel .vocab-item').count(), 4);
      assert.equal(await p6.evaluate(() => window.__frameLingo.state.ai.analysis.study.mode), '', '通用输出 study.mode 为空');
      const stored = await p6.evaluate(() => JSON.parse(localStorage.getItem('fl.settings.v1') || '{}'));
      assert.equal(stored.mode, 'cet', '不强制修改学习模式');

      // 4) 模型回退：切回日语 N2 + 换成只回通用结构的模型（mock-general）→ 提示词仍按 N2（3600），界面按通用渲染不生造考级空壳
      await p6.click('#btn-more');
      await p6.locator('#more-menu.is-open').waitFor({ state: 'visible' });
      await p6.click('#btn-settings-top');
      await p6.locator('#modal-settings:not(.hidden)').waitFor({ state: 'visible' });
      await p6.selectOption('#set-mode', 'n2');
      await p6.fill('#set-model', 'mock-general');
      // 窄屏弹窗也确认没有残留的 helper 小字
      assert.equal(await p6.locator('#modal-settings .form-field small').count(), 0);
      await p6.click('#btn-save-settings');
      await p6.locator('#modal-settings').waitFor({ state: 'hidden' });
      await p6.click('#btn-analyze');
      await wait6(() => window.__frameLingo.state.ai.status === 'done' && window.__frameLingo.state.ai.model === 'mock-general', 10000, 'fallback done');
      await p6.locator('#ai-panel .ai-result .vocab-list').waitFor({ state: 'visible' });
      reqs = await analyzeHttp();
      assert.equal(reqs.length, 3);
      req = reqs.at(-1);
      assert.equal(req.body.model, 'mock-general');
      assert.ok(sysOf(req).includes('【考级模式：日语 N2】'), '字幕是日语：提示词仍按 N2 考级模式请求');
      assert.equal(req.body.max_tokens, 3600);
      assert.equal(await p6.locator('#ai-panel .exam-card, #ai-panel .exam-section').count(), 0, '模型未给考级字段时不渲染考级空壳');
      assert.equal(await p6.locator('#ai-panel .vocab-item').count(), 4);
      assert.equal(await p6.evaluate(() => window.__frameLingo.state.ai.analysis.study.mode), '');
      assert.deepEqual((await fake6()).calls.filter((c) => c === 'chooseVideoFolder').length, 1);

      assert.deepEqual(examCtx.errors, []);
      await examCtx.context.close();
    });

    // ============================================================
    const goCtx = await newMobileContext({ viewport: { width: 390, height: 844 }, native: true });
    const p7 = goCtx.page;
    currentPage = p7;
    const wait7 = (fn, timeout = 8000, label = 'state') => p7.waitForFunction(fn, null, { timeout }).catch((err) => {
      throw new Error(`等待条件超时（${label}）：${err.message.split('\n')[0]}`);
    });
    await goCtx.context.addInitScript(() => {
      try {
        localStorage.setItem('fl.settings.v1', JSON.stringify({
          provider: 'opencode-go', protocol: 'openai', baseUrl: 'https://opencode.ai/inference/go/openai/v1',
          apiKey: 'oc_sk_native_go', model: 'hy4-flash', lang: 'zh-CN', extraPrompt: '', mode: 'n2',
        }));
      } catch { /* noop */ }
    });
    await step('M15 OpenCode Go（原生网络桥）：预设在设置里锁定 Chat Completions；测试连接与考级解析带 x-opencode-session、framelingo-android UA、Bearer、reasoning_effort none 与 3600 上限，考级词汇卡 390px 不溢出', async () => {
      const httpAll = () => p7.evaluate(() => window.__fakeNativeState.http);
      await p7.goto(app.baseURL + '/', { waitUntil: 'networkidle' });
      await wait7(() => window.__frameLingo?.state?.view === 'landing', 10000, 'init');
      await p7.evaluate(() => window.__frameLingoNativeReady && window.__frameLingoNativeReady(JSON.stringify(window.__fakeNativeState.library)));

      // 先打开示例视频进入工作区（手机竖屏的「更多 → 模型设置」入口在工作区里）
      await p7.click('#btn-choose-video-folder');
      await p7.locator('[data-lib-video]').waitFor({ state: 'visible', timeout: 6000 });
      await p7.click('[data-lib-video]');
      await wait7(() => { const fl = window.__frameLingo; return fl.state.view === 'workspace' && fl.state.duration > 5 && fl.player.video.readyState >= 2; }, 12000, 'video loaded');
      await p7.evaluate(async () => { await window.__frameLingo.player.pause(); await window.__frameLingo.player.seekTo(0.95); });
      await wait7(() => /夕日がこんなに近いよ/.test(document.querySelector('#subtitle-overlay')?.innerText || ''), 4000, 'subtitle overlay');

      // 设置弹窗：预设字段由 opencode-go 自动带出并锁定协议
      await p7.click('#btn-more');
      await p7.locator('#more-menu.is-open').waitFor({ state: 'visible' });
      await p7.click('#btn-settings-top');
      await p7.locator('#modal-settings:not(.hidden)').waitFor({ state: 'visible' });
      assert.equal(await p7.inputValue('#set-provider'), 'opencode-go');
      assert.equal(await p7.inputValue('#set-protocol'), 'openai');
      assert.equal(await p7.locator('#set-protocol').isDisabled(), true);
      assert.equal(await p7.inputValue('#set-baseurl'), 'https://opencode.ai/inference/go/openai/v1');
      assert.equal(await p7.inputValue('#set-model'), 'hy4-flash');
      assert.equal(await p7.getAttribute('#set-apikey', 'placeholder'), 'oc_sk_…');

      // 测试连接：经原生桥发到 Go 的 Chat Completions，带会话头 / UA / 关思考 / 32 上限
      await p7.click('#btn-test-ai');
      await p7.locator('#settings-test-result.is-ok').waitFor({ state: 'visible', timeout: 10000 });
      let all = await httpAll();
      const testReq = all.at(-1);
      assert.equal(testReq.url, 'https://opencode.ai/inference/go/openai/v1/chat/completions');
      assert.equal(testReq.method, 'POST');
      assert.equal(testReq.headers.authorization, 'Bearer oc_sk_native_go');
      assert.match(testReq.headers['x-opencode-session'], /^ses_[a-f0-9]{32}$/, '原生路径带设备会话 ID');
      assert.equal(testReq.headers['user-agent'], 'framelingo-android/2.3', '原生路径使用自有 UA');
      assert.equal(testReq.body.max_tokens, 32);
      assert.equal(testReq.body.reasoning_effort, 'none');
      assert.equal('thinking' in testReq.body, false, '不向 OpenCode Go 发送 DeepSeek 专用的 thinking');
      const sid = testReq.headers['x-opencode-session'];
      await p7.click('#modal-settings .icon-close');
      await p7.locator('#modal-settings').waitFor({ state: 'hidden' });

      // 解析当前帧：模式 n2 + 日语字幕 → 3600 上限 + 同一会话 ID
      await p7.click('#btn-analyze');
      await p7.locator('#ai-panel .exam-card').first().waitFor({ state: 'visible', timeout: 10000 });
      all = await httpAll();
      const req = all.at(-1);
      assert.equal(req.url, 'https://opencode.ai/inference/go/openai/v1/chat/completions');
      assert.equal(req.headers.authorization, 'Bearer oc_sk_native_go');
      assert.equal(req.headers['x-opencode-session'], sid, '同一设备会话 ID 稳定');
      assert.equal(req.headers['user-agent'], 'framelingo-android/2.3');
      assert.equal(req.body.model, 'hy4-flash');
      assert.equal(req.body.max_tokens, 3600, '考级模式 3600 上限经原生桥传给 OpenCode Go');
      assert.equal(req.body.reasoning_effort, 'none');
      assert.equal('thinking' in req.body, false);
      assert.ok(String(req.body.messages?.[0]?.content || '').includes('【考级模式：日语 N2】'));
      assert.equal(await p7.locator('#ai-panel .exam-card').count(), 3);
      assert.equal(await p7.locator('#ai-panel .vocab-item').count(), 0);
      await p7.evaluate(() => window.__frameLingo.setSheet(1));
      await p7.waitForTimeout(550);
      await noOverflow(p7, '390px OpenCode Go 考级词汇卡不应横向溢出');
      await p7.evaluate(() => {
        document.querySelector('#toasts')?.replaceChildren();
        const sc = document.querySelector('#ai-panel .ai-scroll');
        const sec = document.querySelector('#ai-panel .exam-section');
        if (sc && sec) sc.scrollTop += sec.getBoundingClientRect().top - sc.getBoundingClientRect().top - 24;
      });
      await p7.waitForTimeout(260);
      await p7.screenshot({ path: path.join(SHOT_DIR, 'm-14-native-opencode-go.png') });
      assert.deepEqual(goCtx.errors, []);
      await goCtx.context.close();
    });

    // ============================================================
    const saveCtx = await newMobileContext({ viewport: { width: 390, height: 844 }, native: true });
    const p8 = saveCtx.page;
    currentPage = p8;
    const wait8 = (fn, timeout = 8000, label = 'state') => p8.waitForFunction(fn, null, { timeout }).catch((err) => {
      throw new Error(`等待条件超时（${label}）：${err.message.split('\n')[0]}`);
    });
    await saveCtx.context.addInitScript(() => {
      try {
        localStorage.setItem('fl.settings.v1', JSON.stringify({
          provider: 'opencode-go', protocol: 'openai', baseUrl: 'https://opencode.ai/inference/go/openai/v1',
          apiKey: 'oc_sk_native_go', model: 'hy4-flash', lang: 'zh-CN', extraPrompt: '', mode: 'general', tokenMode: 'text',
        }));
      } catch { /* noop */ }
    });
    await step('M16 省 Token（原生桥）：纯文字模式不上传截图、只发当前台词 + 下一句，帧卡标签「仅文字 · 未上传截图」，本地 / 笔记仍保留标准截图；无文本字幕时自动回退标准截图并提示「不符合规则」', async () => {
      const dataUrlSize = (u) => {
        const b = Buffer.from(String(u).split(',')[1] || '', 'base64');
        let i = 2;
        while (i + 9 < b.length) {
          if (b[i] !== 0xFF) { i += 1; continue; }
          const m = b[i + 1];
          if (m === 0xD8 || m === 0x01 || (m >= 0xD0 && m <= 0xD7)) { i += 2; continue; }
          const len = b.readUInt16BE(i + 2);
          if (m >= 0xC0 && m <= 0xCF && ![0xC4, 0xC8, 0xCC].includes(m)) return { width: b.readUInt16BE(i + 7), height: b.readUInt16BE(i + 5) };
          i += 2 + len;
        }
        return null;
      };
      const httpAll = () => p8.evaluate(() => window.__fakeNativeState.http);
      const localDims = () => p8.evaluate(async () => {
        const img = new Image();
        await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = window.__frameLingo.state.ai.image; });
        return { w: img.naturalWidth, h: img.naturalHeight };
      });
      await p8.goto(app.baseURL + '/', { waitUntil: 'networkidle' });
      await wait8(() => window.__frameLingo?.state?.view === 'landing', 10000, 'init');
      await p8.evaluate(() => window.__frameLingoNativeReady && window.__frameLingoNativeReady(JSON.stringify(window.__fakeNativeState.library)));
      await p8.click('#btn-choose-video-folder');
      await p8.locator('[data-lib-video]').waitFor({ state: 'visible', timeout: 6000 });
      await p8.click('[data-lib-video]');
      await wait8(() => { const fl = window.__frameLingo; return fl.state.view === 'workspace' && fl.state.duration > 5 && fl.player.video.readyState >= 2; }, 12000, 'video loaded');
      await p8.evaluate(async () => { await window.__frameLingo.player.pause(); await window.__frameLingo.player.seekTo(0.95); });
      await wait8(() => /夕日がこんなに近いよ/.test(document.querySelector('#subtitle-overlay')?.innerText || ''), 4000, 'subtitle overlay');
      assert.equal(await p8.evaluate(() => window.__frameLingo.state.settings.tokenMode), 'text');

      // 1) 纯文字解析：请求没有 image，user 内容是纯文本（含当前句 + 下一句）
      await p8.click('#btn-analyze');
      await p8.locator('#ai-panel .vocab-list').waitFor({ state: 'visible', timeout: 10000 });
      let all = await httpAll();
      const req = all.at(-1);
      const sys = String(req.body.messages?.[0]?.content || '');
      const userContent = req.body.messages?.[1]?.content;
      assert.equal(Array.isArray(userContent), false, '纯文字请求不带 image_url 内容数组');
      assert.ok(typeof userContent === 'string' && userContent.includes('【当前台词文本（纯文字模式，本轮要讲解的台词）】'));
      assert.ok(userContent.includes('夕日がこんなに近いよ'));
      assert.ok(userContent.includes('【上下文参考'));
      assert.ok(userContent.includes('下一句：今日だけは、帰りたくないな。'));
      assert.ok(sys.includes('【输入方式：纯文字，未上传截图】'));
      assert.ok(!JSON.stringify(req.body).includes('image_url'), '请求体里完全没有图片');
      assert.equal(req.body.max_tokens, 2600);
      assert.equal(req.headers['user-agent'], 'framelingo-android/2.3');
      assert.equal(await p8.evaluate(() => window.__frameLingo.state.ai.inputMode), 'text');
      assert.equal(await p8.locator('#ai-panel .fm-send').innerText(), '仅文字 · 未上传截图');
      assert.deepEqual(await localDims(), { w: 1280, h: 720 }, '本地截图仍为标准 1280×720');
      await p8.evaluate(() => window.__frameLingo.setSheet(1));
      await p8.waitForTimeout(500);
      await noOverflow(p8, '390px 纯文字解析结果不应横向溢出');
      await p8.screenshot({ path: path.join(SHOT_DIR, 'm-15-native-token-text.png') });

      // 2) 两句字幕之间（3.5s，无当前 cue）：自动回退标准截图并提示「不符合规则」
      const beforeReqs = all.length;
      await p8.evaluate(async () => { await window.__frameLingo.player.pause(); await window.__frameLingo.player.seekTo(3.5); });
      await wait8(() => window.__frameLingo.state.activeCueIndex === -1, 4000, 'cue gap');
      await p8.click('#btn-analyze');
      const t0 = Date.now();
      let stAfter = { n: beforeReqs, status: '' };
      while (Date.now() - t0 < 10000) {
        stAfter = await p8.evaluate(() => ({ n: window.__fakeNativeState.http.length, status: window.__frameLingo.state.ai.status }));
        if (stAfter.n > beforeReqs && stAfter.status === 'done') break;
        await p8.waitForTimeout(100);
      }
      assert.ok(stAfter.n > beforeReqs && stAfter.status === 'done', '回退解析应完成');
      all = await httpAll();
      const fb = all.at(-1);
      const fbUser = fb.body.messages?.[1]?.content;
      assert.equal(Array.isArray(fbUser), true, '回退后重新带截图');
      assert.equal(/【输入方式：纯文字/.test(String(fb.body.messages?.[0]?.content || '')), false, '回退后使用标准截图提示词');
      const imgPart = fbUser.find((p) => p?.type === 'image_url');
      assert.ok(imgPart, '回退请求带 image_url');
      assert.deepEqual(dataUrlSize(imgPart.image_url.url), { width: 1280, height: 720 }, '回退使用标准 1280×720 截图');
      assert.equal(await p8.evaluate(() => window.__frameLingo.state.ai.inputMode), 'standard');
      assert.equal(await p8.evaluate(() => window.__frameLingo.state.ai.fellBack), true);
      assert.match(await p8.locator('#toasts').innerText(), /不符合规则/);
      assert.equal(await p8.locator('#ai-panel .fm-send').count(), 0, '标准截图不显示省流标签');
      assert.equal(await p8.evaluate(() => window.__frameLingo.state.settings.tokenMode), 'text', '不强制修改省 Token 设置');
      assert.deepEqual(saveCtx.errors, []);
      await saveCtx.context.close();
    });

    // ============================================================
    await step('M17 自定义词库（原生网络桥）：绑定到日语 N2 的词库命中进入原生请求提示词（自定义优先、内置补足），未命中时不带自定义块', async () => {
      const lexCtx = await newMobileContext({ viewport: { width: 390, height: 844 }, native: true });
      const p9 = lexCtx.page;
      const wait9 = (fn, timeout = 8000, label = 'state') => p9.waitForFunction(fn, null, { timeout }).catch((err) => {
        throw new Error(`等待条件超时（${label}）：${err.message.split('\n')[0]}`);
      });
      await p9.goto(app.baseURL + '/', { waitUntil: 'networkidle' });
      await wait9(() => window.__frameLingo?.state?.view === 'landing', 10000, 'init');
      await p9.evaluate(() => window.__frameLingoNativeReady && window.__frameLingoNativeReady(JSON.stringify(window.__fakeNativeState.library)));

      // 在页面里写入两个词库：一个绑定「日语 N2」（含 夕日 与一个不在内置词表里的词），一个只绑定「通用」
      const seeded = await p9.evaluate(async () => {
        const db = await import('/js/db.js');
        const wm = await import('/js/word-match.js');
        const a = wm.createLexiconRecord({
          name: '原生桥N2词库', language: 'ja', modes: ['n2'],
          entries: [
            { w: '夕日', r: 'ゆうひ', m: '夕阳（原生桥词库）', pos: '名词', level: 'N2 核心' },
            { w: '放課後', r: 'ほうかご', m: '放学后（原生桥词库）', pos: '名词', level: 'N2 常见' },
            { w: 'こんなに', r: 'こんなに', m: '这么；如此', pos: '副词', level: 'N2 常见' },
          ],
        });
        const b = wm.createLexiconRecord({
          name: '只绑定通用', language: 'ja', modes: ['general'],
          entries: [{ w: '夕日', r: 'ゆうひ', m: '通用模式的夕阳', pos: '名词', level: '' }],
        });
        await db.dbPutLexicon(a);
        await db.dbPutLexicon(b);
        return { aId: a.id, bId: b.id, count: a.count };
      });
      assert.equal(seeded.count, 3);

      // 配置模型并选「日语 N2」：DSL 走原生网络桥（fake bridge 返回 MOCK_N2）
      await p9.click('#btn-settings-top');
      await p9.locator('#modal-settings:not(.hidden)').waitFor({ state: 'visible' });
      await p9.selectOption('#set-provider', 'deepseek');
      await p9.fill('#set-baseurl', 'https://native.mock.local/v1');
      await p9.fill('#set-apikey', 'sk-native-lex');
      await p9.fill('#set-model', 'mock-vision');
      await p9.selectOption('#set-mode', 'n2');
      await wait9(() => /2 个自定义词库/.test(document.querySelector('#settings-lexicon-meta')?.innerText || ''), 5000, 'lexicon meta refreshed');
      assert.match(await p9.locator('#settings-lexicon-meta').innerText(), /2 个自定义词库/);
      assert.match(await p9.locator('#settings-lexicon-meta').innerText(), /当前「日语 N2」已绑定 1\/3 个/);
      await p9.click('#btn-save-settings');
      await p9.locator('#modal-settings').waitFor({ state: 'hidden' });

      // 打开视频库里的示例片段，停在第一句：ねえ、見て。夕日がこんなに近いよ。
      await p9.click('#btn-choose-video-folder');
      await p9.locator('[data-lib-video]').waitFor({ state: 'visible', timeout: 6000 });
      await p9.click('[data-lib-video]');
      await wait9(() => { const fl = window.__frameLingo; return fl.state.view === 'workspace' && fl.state.duration > 5 && fl.player.video.readyState >= 2; }, 12000, 'video loaded');
      await p9.evaluate(async () => { await window.__frameLingo.player.pause(); await window.__frameLingo.player.seekTo(0.95); });
      await wait9(() => window.__frameLingo.state.activeCueIndex === 0, 4000, 'cue 0');
      assert.equal(await p9.evaluate(() => window.__frameLingo.state.settings.mode), 'n2');

      // 点 Dock 解析球走原生桥
      await p9.click('#btn-analyze');
      await p9.locator('#ai-panel .exam-card').first().waitFor({ state: 'visible', timeout: 10000 });
      const http = await p9.evaluate(() => window.__fakeNativeState.http);
      const req = http.filter((r) => String(r.body?.messages?.[0]?.content || '').includes('【考级模式：日语 N2】')).at(-1);
      assert.ok(req, '应发出考级解析请求');
      const sysText = String(req.body.messages?.[0]?.content || '');
      const userContent = req.body.messages?.[1]?.content;
      const userText = Array.isArray(userContent) ? userContent.filter((p) => p?.type === 'text').map((p) => p.text || '').join('\n') : String(userContent || '');
      const customMark = '【自定义词库命中（优先讲解）';
      const builtinMark = '【内置高频词表命中（日语 N2）';
      assert.ok(userText.includes(customMark), '原生请求 userText 应包含自定义词库命中块');
      assert.ok(userText.indexOf(customMark) < userText.indexOf(builtinMark), '自定义命中块排在内置词表之前');
      // 命中的两个词按台词中的出现顺序排列：夕日（idx 6）在前，こんなに（idx 9）在后
      assert.ok(userText.includes('夕日（ゆうひ）〔原生桥N2词库 · N2 核心 · 名词〕：夕阳（原生桥词库）'), '自定义释义与词库名进入原生提示词');
      assert.ok(userText.includes('こんなに（こんなに）〔原生桥N2词库 · N2 常见 · 副词〕：这么；如此'), '非内置词的命中同样进入自定义块');
      assert.ok(userText.indexOf('夕日（ゆうひ）〔原生桥N2词库') < userText.indexOf('こんなに（こんなに）〔原生桥N2词库'), '自定义命中按台词中的出现顺序排列');
      const builtinPart = userText.slice(userText.indexOf(builtinMark)).split('"""')[1] || '';
      assert.ok(!builtinPart.includes('夕日'), '自定义已命中的 夕日 不再出现在内置补足里');
      assert.ok(!builtinPart.includes('こんなに'), '非内置词不会出现在内置补足里');
      assert.ok(!userText.includes('通用模式的夕阳'), '只绑定「通用」的词库不参与 N2 解析');
      assert.ok(!userText.includes('放課後'), '没有出现在当前台词里的词条不进提示词');
      assert.equal(req.body.max_tokens, 3600);
      assert.equal(req.method, 'POST');
      assert.match(req.url, /chat\/completions$/);
      assert.equal(req.headers.authorization, 'Bearer sk-native-lex');
      assert.equal(await p9.locator('#ai-panel .exam-card').count(), 3, '考级词汇卡正常渲染');
      await noOverflow(p9, '390px 原生自定义词库结果不应横向溢出');
      await p9.evaluate(() => window.__frameLingo.setSheet(1));
      await p9.waitForTimeout(450);
      await p9.screenshot({ path: path.join(SHOT_DIR, 'm-16-native-custom-lexicon.png') });

      // 第三句（明日も、ここで会える？）没有命中：请求回到无自定义块、纯内置词表的提示词
      await p9.evaluate(async () => { await window.__frameLingo.player.pause(); await window.__frameLingo.player.seekTo(6.9); });
      await wait9(() => window.__frameLingo.state.activeCueIndex === 2, 4000, 'cue 2');
      await p9.click('#btn-analyze');
      await wait9(() => { const fl = window.__frameLingo; return fl.state.ai.status === 'done' && fl.state.ai.time > 6 && fl.state.ai.time < 9.5; }, 10000, 'cue 2 done');
      const http2 = await p9.evaluate(() => window.__fakeNativeState.http);
      const req2 = http2.at(-1);
      const user2 = Array.isArray(req2.body.messages?.[1]?.content)
        ? req2.body.messages[1].content.filter((p) => p?.type === 'text').map((p) => p.text || '').join('\n')
        : String(req2.body.messages?.[1]?.content || '');
      assert.ok(!user2.includes(customMark), '无命中时原生提示词不带自定义块');
      assert.ok(user2.includes(builtinMark), '无命中时仍带内置词表块');
      assert.match(user2, /明日も、ここで会える？/);

      // 屏蔽内置词表（原生桥）：设置 → 自定义词库 → 关闭「内置词表」开关
      await p9.click('#btn-more');
      await p9.locator('#more-menu.is-open').waitFor({ state: 'visible' });
      await p9.click('#btn-settings-top');
      await p9.locator('#modal-settings:not(.hidden)').waitFor({ state: 'visible' });
      await p9.click('#btn-open-lexicon');
      await p9.locator('#modal-lexicon:not(.hidden)').waitFor({ state: 'visible' });
      assert.equal(await p9.locator('#builtin-lexicon-toggle').getAttribute('aria-checked'), 'true');
      await p9.click('#builtin-lexicon-toggle');
      await wait9(() => document.querySelector('#builtin-lexicon-toggle')?.getAttribute('aria-checked') === 'false', 4000, 'builtin off');
      await p9.keyboard.press('Escape');
      await p9.locator('#modal-lexicon').waitFor({ state: 'hidden' });
      await p9.keyboard.press('Escape');
      await p9.locator('#modal-settings').waitFor({ state: 'hidden' });
      assert.equal(await p9.evaluate(() => JSON.parse(localStorage.getItem('fl.lexiconPrefs.v1') || '{}').builtinEnabled), false);

      // 回到第一句（有自定义命中 夕日 / こんなに）：原生请求只剩自定义块，没有任何内置词表内容
      await p9.evaluate(async () => { await window.__frameLingo.player.pause(); await window.__frameLingo.player.seekTo(0.95); });
      await wait9(() => window.__frameLingo.state.activeCueIndex === 0, 4000, 'cue 0 again');
      const beforeOff = await p9.evaluate(() => window.__fakeNativeState.http.length);
      await p9.click('#btn-analyze');
      await wait9(() => { const fl = window.__frameLingo; return fl.state.ai.status === 'done' && fl.state.ai.time < 3.5 && fl.state.ai.builtinEnabled === false; }, 10000, 'builtin off done');
      const http3 = await p9.evaluate(() => window.__fakeNativeState.http);
      assert.ok(http3.length > beforeOff, '屏蔽内置词表后应重新发起原生解析');
      const req3 = http3.at(-1);
      const sys3 = String(req3.body.messages?.[0]?.content || '');
      const c3 = req3.body.messages?.[1]?.content;
      const user3 = Array.isArray(c3) ? c3.filter((p) => p?.type === 'text').map((p) => p.text || '').join('\n') : String(c3 || '');
      assert.ok(sys3.includes('【考级模式：日语 N2】'), 'system 仍是考级模式');
      assert.ok(user3.includes(customMark), '屏蔽内置词表后仍带自定义命中块');
      assert.ok(user3.includes('夕日（ゆうひ）〔原生桥N2词库 · N2 核心 · 名词〕：夕阳（原生桥词库）'));
      assert.ok(user3.includes('こんなに（こんなに）〔原生桥N2词库 · N2 常见 · 副词〕：这么；如此'));
      assert.ok(!user3.includes(builtinMark), '屏蔽内置词表后原生提示词没有内置词表块');
      assert.ok(!user3.includes('本句未命中内置词表'), '也没有内置词表的占位说明');
      assert.ok(!user3.includes('内置高频词表命中」'), '不再要求模型参考内置词表');
      assert.ok(user3.includes('已屏蔽内置词表'));
      assert.equal(req3.body.max_tokens, 3600);
      assert.deepEqual(lexCtx.errors, []);
      await lexCtx.context.close();
    });

    // ============================================================
    await step('M18 原生笔记文件夹原声旁路：原声写入 .原声N.wav、Markdown「## 原声」链接、改名同步重命名、删除清理', async () => {
      const audCtx = await newMobileContext({ viewport: { width: 390, height: 844 }, native: true });
      await audCtx.context.addInitScript(() => {
        try { localStorage.setItem('fl.audioPrefs.v1', JSON.stringify({ autoSaveToNotes: false, autoTrim: true })); } catch { /* ignore */ }
      });
      const p10 = audCtx.page;
      const wait10 = (fn, timeout = 10000, label = 'state', arg = null) => p10.waitForFunction(fn, arg, { timeout }).catch((err) => {
        throw new Error(`等待条件超时（${label}）：${err.message.split('\n')[0]}`);
      });
      await p10.goto(app.baseURL + '/', { waitUntil: 'networkidle' });
      await wait10(() => window.__frameLingo?.state?.view === 'landing', 10000, 'init');
      await p10.evaluate(() => window.__frameLingoNativeReady && window.__frameLingoNativeReady(JSON.stringify(window.__fakeNativeState.library)));

      // 配置模型（原生网络桥）
      await p10.click('#btn-settings-top');
      await p10.locator('#modal-settings:not(.hidden)').waitFor({ state: 'visible' });
      await p10.selectOption('#set-provider', 'deepseek');
      await p10.fill('#set-baseurl', 'https://native.mock.local/v1');
      await p10.fill('#set-apikey', 'sk-native-audio');
      await p10.fill('#set-model', 'mock-vision');
      await p10.click('#btn-save-settings');
      await p10.locator('#modal-settings').waitFor({ state: 'hidden' });

      // 先指定笔记文件夹，再选择视频文件夹 → 打开示例视频 → 解析当前帧 → 生成图影笔记（自动保存原声关闭，不触发实时录制）
      await p10.click('#btn-choose-notes-folder');
      await wait10(() => window.__fakeNativeState.library.hasNotesFolder === true && window.__frameLingo.state.native.library.hasNotesFolder === true, 5000, 'notes folder chosen');
      await p10.click('#btn-choose-video-folder');
      await p10.locator('[data-lib-video]').waitFor({ state: 'visible', timeout: 6000 });
      await p10.click('[data-lib-video]');
      await wait10(() => { const fl = window.__frameLingo; return fl.state.view === 'workspace' && fl.state.duration > 5 && fl.player.video.readyState >= 2; }, 12000, 'video loaded');
      await p10.evaluate(async () => { await window.__frameLingo.player.pause(); await window.__frameLingo.player.seekTo(0.95); });
      await p10.click('#btn-analyze');
      await wait10(() => window.__frameLingo.state.ai.status === 'done', 10000, 'analysis done');
      await p10.click('#ai-panel [data-action="generate-note"]');
      await wait10(() => window.__frameLingo.notes.isEditorOpen(), 8000, 'note editor');
      assert.equal(await p10.evaluate(() => window.__frameLingo.notes.notes[0]?.audioClips?.length || 0), 0, '自动保存关闭时生成笔记不带原声');

      // 用真实模块编码一段 1 秒 16k WAV 原声，attachAudioClip 追加进笔记 → 同步到原生笔记文件夹
      const noteId = await p10.evaluate(async () => {
        const fl = window.__frameLingo; const ac = await import('/js/audio-clip.js');
        const sr = 16000; const samples = new Float32Array(sr);
        for (let i = 0; i < samples.length; i += 1) samples[i] = Math.sin((2 * Math.PI * 440 * i) / sr) * 0.5;
        const wav = ac.encodeWavPcm16(samples, sr);
        const dataUrl = `data:audio/wav;base64,${ac.bytesToBase64(new Uint8Array(wav))}`;
        const id = fl.notes.notes[0].id;
        const updated = await fl.notes.attachAudioClip(id, {
          id: 'clip_native_1', text: 'ねえ、見て。夕日がこんなに近いよ。', start: 0.9, end: 1.9, duration: 1,
          mime: 'audio/wav', dataUrl, source: 'cue', createdAt: Date.now(),
        });
        return updated ? id : '';
      });
      assert.ok(noteId, 'attachAudioClip 应返回更新后的笔记');
      const audioKey = `${noteId}#a1`;
      await wait10((k) => Boolean(window.__fakeNativeState.noteAudio[k]), 6000, 'audio sidecar written', audioKey);
      const entry1 = await p10.evaluate((k) => window.__fakeNativeState.noteAudio[k], audioKey);
      const audioKeys1 = await p10.evaluate(() => Object.keys(window.__fakeNativeState.noteAudio));
      assert.deepEqual(audioKeys1, [audioKey], '原声旁路文件 key 为 <noteId>#a1');
      assert.match(entry1.filename, /\.原声1\.wav$/);
      assert.equal(entry1.magic, 'RIFF', '旁路文件应写入 WAV 字节（RIFF 头）');
      assert.equal(entry1.mime, 'audio/wav');
      assert.ok(entry1.size > 32000, `1 秒 16k WAV 应约 32KB：${entry1.size}`);
      assert.equal(entry1.replaced, false);
      const md1 = await p10.evaluate((id) => window.__fakeNativeState.notes[id].markdown, noteId);
      assert.ok(md1.includes('## 原声'), '同步的 Markdown 带「## 原声」段落');
      assert.ok(md1.includes('[原声 1（0:01.0）'), '原声段带时长标签');
      assert.ok(md1.includes(`](${encodeURI(entry1.filename)})`), `Markdown 链接到旁路原声文件：${md1.slice(-240)}`);
      assert.equal(await p10.locator('#ne-audio .ne-audio-item').count(), 1, '编辑器列出原声片段');
      assert.match(await p10.locator('#ne-audio').innerText(), /原声 · 角色发音/);
      assert.match(await p10.locator('#ne-audio').innerText(), /循环洗脑/);

      // 改名保存 → Markdown 与旁路 WAV 同步重命名（同 key 复用，不新增映射）
      await p10.fill('#ne-title', '原生原声笔记');
      await p10.locator('#ne-save').scrollIntoViewIfNeeded();
      await p10.click('#ne-save');
      await wait10(() => !window.__frameLingo.notes.isEditorOpen(), 6000, 'editor closed after rename');
      await wait10((k) => { const a = window.__fakeNativeState.noteAudio[k]; return Boolean(a && a.filename === '原生原声笔记.原声1.wav'); }, 6000, 'audio renamed', audioKey);
      const f2 = await p10.evaluate(() => {
        const s = window.__fakeNativeState;
        return { keys: Object.keys(s.noteAudio), audio: s.noteAudio[Object.keys(s.noteAudio)[0]], notes: s.notes, filenames: Object.values(s.notes).map((n) => n.filename) };
      });
      assert.equal(f2.keys.length, 1, '改名不新增音频映射');
      assert.equal(f2.audio.replaced, true);
      assert.match(f2.audio.oldFilename, /\.原声1\.wav$/);
      assert.ok(f2.filenames.includes('原生原声笔记.md'), 'Markdown 文件同步改名');
      const md2 = Object.values(f2.notes)[0].markdown;
      assert.ok(md2.includes(`](${encodeURI('原生原声笔记.原声1.wav')})`), `改名后的 Markdown 链接指向新文件名：${md2.slice(-240)}`);

      // 保存后应用已切到笔记页；笔记列表快捷播放按钮可见；删除笔记 → Markdown 与旁路原声文件一并清理
      await p10.locator('#notes-list .note-audio-btn').waitFor({ state: 'visible', timeout: 6000 });
      await p10.screenshot({ path: path.join(SHOT_DIR, 'm-17-native-note-audio.png') });
      await p10.click('#notes-list [data-action="open-note"]');
      await p10.locator('#modal-note:not(.hidden)').waitFor({ state: 'visible' });
      await p10.locator('#ne-delete').scrollIntoViewIfNeeded();
      await p10.click('#ne-delete');
      await p10.locator('#modal-confirm:not(.hidden)').waitFor({ state: 'visible' });
      await p10.click('#confirm-ok');
      await wait10((k) => { const s = window.__fakeNativeState; return !s.noteAudio[k] && Object.keys(s.notes).length === 0; }, 6000, 'note and audio sidecar cleaned', audioKey);
      assert.equal(await p10.evaluate((id) => Object.keys(window.__fakeNativeState.noteAudio).filter((k) => k.startsWith(`${id}#`)).length, noteId), 0, '删除笔记时清理它的全部原声旁路文件');
      assert.deepEqual(audCtx.errors, []);
      await audCtx.context.close();
    });

    // ============================================================
    await step('M19 自归类同步：视频文件夹名作为归类标签；开启自归类后笔记与原声写入「测试剧集影视」子文件夹、关闭后移回根目录', async () => {
      const clsCtx = await newMobileContext({ viewport: { width: 390, height: 844 }, native: true });
      const p11 = clsCtx.page;
      const wait11 = (fn, timeout = 10000, label = 'state', arg = null) => p11.waitForFunction(fn, arg, { timeout }).catch((err) => {
        throw new Error(`等待条件超时（${label}）：${err.message.split('\n')[0]}`);
      });
      await p11.goto(app.baseURL + '/', { waitUntil: 'networkidle' });
      await wait11(() => window.__frameLingo?.state?.view === 'landing', 10000, 'init');
      await p11.evaluate(() => window.__frameLingoNativeReady && window.__frameLingoNativeReady(JSON.stringify(window.__fakeNativeState.library)));
      await p11.click('#btn-choose-notes-folder');
      await wait11(() => window.__frameLingo.state.native.library.hasNotesFolder === true, 5000, 'notes folder');
      await p11.click('#btn-choose-video-folder');
      await p11.locator('[data-lib-video]').waitFor({ state: 'visible', timeout: 6000 });
      await p11.click('[data-lib-video]');
      await wait11(() => { const fl = window.__frameLingo; return fl.state.view === 'workspace' && fl.state.duration > 5; }, 12000, 'video loaded');
      assert.equal(await p11.evaluate(() => window.__frameLingo.state.video.folderName), '测试剧集', 'Android 视频条目带视频所在文件夹名');
      assert.equal(await p11.evaluate(() => window.__frameLingo.classifyPrefs.autoFolder), false, '自归类默认关闭');
      const makeNote = async (title) => p11.evaluate(async (t) => {
        const fl = window.__frameLingo; const ac = await import('/js/audio-clip.js');
        const c = document.createElement('canvas'); c.width = 200; c.height = 112; const x = c.getContext('2d'); x.fillStyle = '#25405a'; x.fillRect(0, 0, 200, 112);
        const sr = 16000; const samples = new Float32Array(Math.round(sr * 0.25));
        for (let i = 0; i < samples.length; i += 1) samples[i] = Math.sin((2 * Math.PI * 330 * i) / sr) * 0.4;
        const wav = ac.encodeWavPcm16(samples, sr);
        const clip = { id: 'clip_cls_1', text: '归类原声', start: 0, end: 0.25, duration: 0.25, mime: 'audio/wav', dataUrl: `data:audio/wav;base64,${ac.bytesToBase64(new Uint8Array(wav))}`, source: 'cue', createdAt: Date.now() };
        const n = await fl.notes.createFromAnalysis({ title: t, content: '归类正文', tags: ['归类'], baseImage: c.toDataURL('image/jpeg', 0.85), time: 1.0, videoKey: fl.state.video.key, videoName: fl.state.video.name, category: fl.state.video.folderName, audioClips: [clip] });
        return { id: n.id, category: n.category };
      }, title);
      const created = await makeNote('归类同步笔记');
      assert.equal(created.category, '测试剧集', '生成笔记自动带归类 = 视频所在文件夹名');
      await p11.click('#ne-close');
      await wait11((id) => { const s = window.__fakeNativeState; return Boolean(s.notes[id]) && s.notes[id].folder === '' && Boolean(s.noteAudio[`${id}#a1`]); }, 6000, 'default folder root', created.id);
      let seq = await p11.evaluate((id) => { const s = window.__fakeNativeState; return { note: s.notes[id], audio: s.noteAudio[`${id}#a1`] }; }, created.id);
      assert.equal(seq.note.folder, '', '默认关闭自归类：写入笔记文件夹根目录');
      assert.ok(seq.note.markdown.includes('归类：测试剧集'), 'Markdown 元信息带归类');
      assert.equal(seq.audio.folder, '', '原声默认在根目录');
      assert.equal(seq.audio.mime, 'audio/wav');

      // 开启「自归类笔记到文件夹」（与设置开关同一处理函数）→ 现有笔记与原声移动到「测试剧集影视」子文件夹
      await p11.evaluate(() => window.__frameLingo.toggleClassifyAutoFolder());
      await wait11(() => document.querySelector('#classify-pref-autofolder')?.getAttribute('aria-checked') === 'true', 3000, 'switch state on');
      assert.deepEqual(await p11.evaluate(() => JSON.parse(localStorage.getItem('fl.classifyPrefs.v1') || '{}')), { autoFolder: true });
      await wait11((id) => { const s = window.__fakeNativeState; return s.notes[id]?.folder === '测试剧集影视' && s.noteAudio[`${id}#a1`]?.folder === '测试剧集影视'; }, 6000, 'moved to category folder', created.id);
      seq = await p11.evaluate((id) => { const s = window.__fakeNativeState; return { note: s.notes[id], audio: s.noteAudio[`${id}#a1`] }; }, created.id);
      assert.equal(seq.note.movedFrom, '', 'Markdown 从根目录移动到归类子文件夹');
      assert.equal(seq.audio.movedFrom, '', '原声从根目录移动到归类子文件夹');
      assert.match(await p11.locator('#notes-folder-bar').innerText(), /自归类/);

      // 刷新后自归类设置保留；重新选文件夹后新建的同类笔记直接进入「测试剧集影视」
      await p11.reload({ waitUntil: 'networkidle' });
      await wait11(() => window.__frameLingo?.state?.view === 'landing', 10000, 'reloaded');
      await p11.evaluate(() => window.__frameLingoNativeReady && window.__frameLingoNativeReady(JSON.stringify(window.__fakeNativeState.library)));
      assert.equal(await p11.evaluate(() => window.__frameLingo.classifyPrefs.autoFolder), true, '自归类设置刷新保留');
      await p11.click('#btn-choose-notes-folder');
      await wait11(() => window.__frameLingo.state.native.library.hasNotesFolder === true, 5000, 'notes folder again');
      await p11.click('#btn-choose-video-folder');
      await p11.locator('[data-lib-video]').waitFor({ state: 'visible', timeout: 6000 });
      await p11.click('[data-lib-video]');
      await wait11(() => { const fl = window.__frameLingo; return fl.state.view === 'workspace' && fl.state.duration > 5; }, 12000, 'video loaded again');
      const second = await makeNote('归类同步笔记二');
      await p11.click('#ne-close');
      await wait11((id) => { const s = window.__fakeNativeState; return s.notes[id]?.folder === '测试剧集影视' && s.noteAudio[`${id}#a1`]?.folder === '测试剧集影视'; }, 6000, 'new note directly in category folder', second.id);
      assert.equal(await p11.evaluate((id) => window.__fakeNativeState.notes[id].movedFrom, second.id), '', '新建时直接写入子文件夹');
      // 关闭自归类 → 已有笔记 / 原声移回根目录
      await p11.evaluate(() => window.__frameLingo.toggleClassifyAutoFolder());
      await wait11((id) => { const s = window.__fakeNativeState; return s.notes[id]?.folder === '' && s.noteAudio[`${id}#a1`]?.folder === ''; }, 6000, 'moved back to root', second.id);
      assert.deepEqual(await p11.evaluate(() => JSON.parse(localStorage.getItem('fl.classifyPrefs.v1') || '{}')), { autoFolder: false });
      assert.equal(await p11.evaluate((id) => window.__fakeNativeState.notes[id].movedFrom, second.id), '测试剧集影视', '关闭后从归类子文件夹移回根目录');
      assert.deepEqual(clsCtx.errors, []);
      await clsCtx.context.close();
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
  console.error(String(err?.stack || err).split('\n').slice(0, 8).join('\n'));
}
const passed = results.filter((r) => r.ok).length;
const failed = results.filter((r) => !r.ok).length;
console.log(`\n  移动端 / 原生桥测试完成：${passed} 通过，${failed} 失败，总耗时 ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
process.exit(exitCode);
