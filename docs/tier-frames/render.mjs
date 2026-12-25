// 渲染「笔记段位边框风格候选」截图：node design-proposals/tier-frames/render.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { importPlaywright, findChromium } from '../../scripts/browser-env.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(__dirname, 'out');
const VARIANTS = [
  ['a', 'a-metalwork'], ['b', 'b-astrolabe'], ['c', 'c-prism-glass'],
  ['d', 'd-ink-seal'], ['e', 'e-neon-hud'], ['f', 'f-ember-forge'],
];

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const pw = await importPlaywright();
  const browser = await pw.chromium.launch({ executablePath: findChromium(), headless: true, args: ['--hide-scrollbars', '--force-color-profile=srgb'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 860 }, deviceScaleFactor: 1.5, locale: 'zh-CN' });
  const page = await context.newPage();
  page.on('pageerror', (e) => console.error('pageerror', e.message));
  page.on('console', (m) => { if (m.type() === 'error') console.error('console', m.text()); });
  for (const [id, file] of VARIANTS) {
    const url = `${pathToFileURL(path.join(__dirname, 'preview.html')).href}?v=${id}`;
    await page.goto(url, { waitUntil: 'load' });
    await page.waitForFunction(() => document.querySelectorAll('.tf-block .nv-card img').length === 4 && Array.from(document.querySelectorAll('.tf-block .nv-card img')).every((i) => i.complete && i.naturalWidth > 0));
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(120);
    const block = page.locator('.tf-block');
    await block.screenshot({ path: path.join(OUT, `${file}.png`), animations: 'disabled' });
    console.log('shot', `${file}.png`);
  }
  // 总览页（全部六版同页，供浏览器直接浏览可滚动长图）
  await page.goto(pathToFileURL(path.join(__dirname, 'preview.html')).href, { waitUntil: 'load' });
  await page.waitForFunction(() => document.querySelectorAll('.tf-block .nv-card img').length === 24 && Array.from(document.querySelectorAll('.tf-block .nv-card img')).every((i) => i.complete && i.naturalWidth > 0));
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(120);
  await page.screenshot({ path: path.join(OUT, 'all-variants.png'), fullPage: true, animations: 'disabled' });
  console.log('shot all-variants.png');
  await browser.close();
}

main().catch((e) => { console.error(e); process.exit(1); });
