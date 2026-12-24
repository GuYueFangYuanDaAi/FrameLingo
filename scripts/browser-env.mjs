// 开发/测试脚本的浏览器环境解析：优先本地依赖，其次本机已安装的全局 playwright-core 与 Playwright 浏览器。
// 应用运行时（server.mjs + public/）不依赖这里。
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';

async function tryDirs(dirs) {
  const seen = new Set();
  for (const dir of dirs) {
    if (!dir || seen.has(dir)) continue;
    seen.add(dir);
    const pkg = path.join(dir, 'package.json');
    if (!fs.existsSync(pkg) || !fs.existsSync(path.join(dir, 'index.js'))) continue;
    const mod = await import(pathToFileURL(path.join(dir, 'index.js')).href);
    return mod.default ?? mod;
  }
  return null;
}

export async function importPlaywright() {
  const candidates = [];
  if (process.env.PLAYWRIGHT_CORE) candidates.push(process.env.PLAYWRIGHT_CORE);
  candidates.push(path.resolve('node_modules/playwright-core'));
  if (process.env.APPDATA) {
    candidates.push(path.join(process.env.APPDATA, 'npm/node_modules/openclaw/node_modules/playwright-core'));
    candidates.push(path.join(process.env.APPDATA, 'npm/node_modules/playwright-core'));
  }
  if (process.env.HOME) candidates.push(path.join(process.env.HOME, '.npm-global/lib/node_modules/playwright-core'));
  // Windows 官方安装包的全局 npm 目录（不启动子进程，避免弃用警告与额外耗时）
  candidates.push(path.join(path.dirname(process.execPath), 'node_modules', 'playwright-core'));

  let mod = await tryDirs(candidates);
  if (mod) return mod;

  // 最后再尝试 `npm root -g`
  let groot = '';
  try {
    groot = execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['root', '-g'], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, shell: process.platform === 'win32',
    }).trim();
  } catch { /* npm 不可用也没关系 */ }
  if (groot) {
    mod = await tryDirs([path.join(groot, 'playwright-core')]);
    if (mod) return mod;
  }
  try {
    const m = await import('playwright-core');
    return m.default ?? m;
  } catch { /* ignore */ }
  throw new Error('找不到 playwright-core：请先执行 npm install，或设置环境变量 PLAYWRIGHT_CORE 指向 playwright-core 所在目录');
}

function browserRoots() {
  const roots = [];
  if (process.env.PLAYWRIGHT_BROWSERS_PATH) roots.push(process.env.PLAYWRIGHT_BROWSERS_PATH);
  else {
    if (process.env.LOCALAPPDATA) roots.push(path.join(process.env.LOCALAPPDATA, 'ms-playwright'));
    if (process.env.HOME) roots.push(path.join(process.env.HOME, '.cache/ms-playwright'));
    if (process.env.USERPROFILE) roots.push(path.join(process.env.USERPROFILE, 'AppData/Local/ms-playwright'));
  }
  return roots;
}

function findInBrowserDirs(pattern, relPaths) {
  for (const root of browserRoots()) {
    if (!fs.existsSync(root)) continue;
    let dirs = [];
    try { dirs = fs.readdirSync(root).filter((d) => pattern.test(d)).sort().reverse(); } catch { continue; }
    for (const d of dirs) {
      for (const rel of relPaths) {
        const p = path.join(root, d, rel);
        if (fs.existsSync(p)) return p;
      }
    }
  }
  return null;
}

export function findChromium() {
  if (process.env.CHROMIUM_PATH && fs.existsSync(process.env.CHROMIUM_PATH)) return process.env.CHROMIUM_PATH;
  return findInBrowserDirs(/^chromium-\d+$/, [
    'chrome-win64/chrome.exe', 'chrome-win/chrome.exe', 'chrome-linux/chrome', 'chrome-linux64/chrome',
    'chrome-mac/Chromium.app/Contents/MacOS/Chromium', 'chrome-mac-arm64/Chromium.app/Contents/MacOS/Chromium',
  ]) || undefined;
}

export function findFfmpeg() {
  if (process.env.FFMPEG_PATH && fs.existsSync(process.env.FFMPEG_PATH)) return process.env.FFMPEG_PATH;
  const bundled = findInBrowserDirs(/^ffmpeg-\d+$/, ['ffmpeg-win64.exe', 'ffmpeg-win32.exe', 'ffmpeg-linux', 'ffmpeg-mac']);
  if (bundled) return bundled;
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return 'ffmpeg';
  } catch { return null; }
}
