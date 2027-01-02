// Obsidian 导入的目录句柄 / 写入适配：
// - 桌面 Chromium：File System Access API 选择并持久化目录句柄（存 IndexedDB kv）
// - Android：原生 SAF 写入相对路径文件（writeObsidianFile）/ 删除附件（deleteObsidianPath）
// - ZIP：纯 JS store ZIP，桌面下载 / 安卓写入已选 Obsidian 文件夹
// - 所有写 / 清理循环都分片让出主线程（yieldToMain），避免长时间卡住界面
import { dbKvGet, dbKvSet, dbKvDelete } from './db.js';
import { writeObsidianFile, readObsidianFile, deleteObsidianPath } from './bridge.js';
import { OBSIDIAN_MANIFEST_NAME, buildObsidianZipAsync, obsidianZipName, bytesToBase64 } from './obsidian-export.js';

export const OBSIDIAN_HANDLE_KEY = 'obsidian.dir.v1';
const enc = new TextEncoder();

/** 让浏览器处理输入 / 渲染一帧，避免批量写盘时界面冻结。 */
export function yieldToMain() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export function isFsAccessSupported() {
  return typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';
}

export async function loadObsidianHandle() {
  try {
    const handle = await dbKvGet(OBSIDIAN_HANDLE_KEY);
    return handle && typeof handle === 'object' && typeof handle.getDirectoryHandle === 'function' ? handle : null;
  } catch { return null; }
}

export async function storeObsidianHandle(handle) {
  try {
    if (handle) await dbKvSet(OBSIDIAN_HANDLE_KEY, handle);
    else await dbKvDelete(OBSIDIAN_HANDLE_KEY);
    return true;
  } catch { return false; }
}

/** 读取上一次导入留下的清单（桌面 FSA）；没有 / 损坏 / 旧版无指纹字段时返回 null（按首次全量处理）。 */
export async function readObsidianManifestFs(handle) {
  if (!handle) return null;
  try {
    const fh = await handle.getFileHandle(OBSIDIAN_MANIFEST_NAME, { create: false });
    const file = await fh.getFile();
    if (!file || Number(file.size) > 2 * 1024 * 1024) return null;
    const parsed = JSON.parse(await file.text());
    return parsed && parsed.kind === 'obsidian-export' && parsed.notes && typeof parsed.notes === 'object' ? parsed : null;
  } catch { return null; }
}

/** 读取上一次导入留下的清单（Android 原生 readObsidianFile）；没有 / 损坏 / 旧版无指纹字段时返回 null。 */
export function readObsidianManifestNative() {
  try {
    const res = readObsidianFile(OBSIDIAN_MANIFEST_NAME, 2 * 1024 * 1024);
    if (!res?.ok || typeof res.text !== 'string') return null;
    const parsed = JSON.parse(res.text);
    return parsed && parsed.kind === 'obsidian-export' && parsed.notes && typeof parsed.notes === 'object' ? parsed : null;
  } catch { return null; }
}

export async function pickObsidianFsHandle() {
  if (!isFsAccessSupported()) return null;
  try {
    return await window.showDirectoryPicker({ id: 'framelingo-obsidian', mode: 'readwrite', startIn: 'documents' });
  } catch (err) {
    if (err?.name === 'AbortError') return null;
    throw err;
  }
}

export async function queryFsPermission(handle) {
  if (!handle) return 'denied';
  try {
    if (typeof handle.queryPermission !== 'function') return 'granted';
    return await handle.queryPermission({ mode: 'readwrite' });
  } catch { return 'prompt'; }
}

export async function ensureFsPermission(handle, { request = false } = {}) {
  if (!handle) return false;
  let state = await queryFsPermission(handle);
  if (state === 'granted') return true;
  if (!request) return false;
  try {
    if (typeof handle.requestPermission !== 'function') return true;
    state = await handle.requestPermission({ mode: 'readwrite' });
    return state === 'granted';
  } catch { return false; }
}

export async function writeFsFile(rootHandle, relativePath, data) {
  const parts = String(relativePath || '').replace(/\\/g, '/').split('/').filter(Boolean);
  if (!parts.length) throw new Error('文件路径为空');
  const fileName = parts.pop();
  let dir = rootHandle;
  for (const seg of parts) dir = await dir.getDirectoryHandle(seg, { create: true });
  const fh = await dir.getFileHandle(fileName, { create: true });
  const writable = await fh.createWritable();
  try {
    await writable.write(data);
    await writable.close();
  } catch (err) {
    try { await writable.abort?.(); } catch { /* noop */ }
    throw err;
  }
}

export async function writePlanToFs(handle, plan, { onProgress = null, yieldFn = yieldToMain } = {}) {
  if (!handle) throw new Error('尚未选择 Obsidian 文件夹');
  const files = plan?.files || [];
  const total = files.length;
  let done = 0;
  for (let i = 0; i < total; i += 1) {
    const f = files[i];
    if (i > 0 && yieldFn) await yieldFn();
    const data = typeof f.data === 'string' ? enc.encode(f.data) : f.data;
    await writeFsFile(handle, f.path, data);
    done += 1;
    if (onProgress) { try { onProgress(done, total, f.path); } catch { /* noop */ } }
    if (yieldFn) await yieldFn();
  }
  return { ok: true, files: done };
}

function fileBase64(f) {
  if (typeof f.data === 'string') return bytesToBase64(enc.encode(f.data));
  return bytesToBase64(f.data);
}

export async function writePlanToNative(plan, { onProgress = null, yieldFn = yieldToMain } = {}) {
  const files = plan?.files || [];
  const total = files.length;
  let done = 0;
  let failed = 0;
  let firstError = null;
  for (let i = 0; i < total; i += 1) {
    const f = files[i];
    if (yieldFn) await yieldFn();
    let res;
    try { res = writeObsidianFile(f.path, f.mime || 'application/octet-stream', fileBase64(f)); }
    catch (err) { res = { ok: false, error: String(err?.message || err) }; }
    if (!res?.ok) {
      failed += 1;
      if (!firstError) firstError = { path: f.path, code: res?.code || '', error: res?.error || '写入失败' };
      if (res?.code === 'no-folder' || res?.code === 'permission') break;
    }
    done += 1;
    if (onProgress) { try { onProgress(done, total, f.path); } catch { /* noop */ } }
    if (yieldFn) await yieldFn();
  }
  return { ok: failed === 0, files: done, failed, firstError };
}

export async function makeObsidianZip(plan, { when = plan?.exportedAt || Date.now(), onProgress = null, yieldFn = yieldToMain } = {}) {
  const bytes = await buildObsidianZipAsync(plan, { when, onProgress, yieldFn });
  return { filename: obsidianZipName(plan?.exportedAt || Date.now()), bytes };
}

export async function writeZipToNative(plan, { onProgress = null, yieldFn = yieldToMain } = {}) {
  const when = plan?.exportedAt || Date.now();
  const bytes = await buildObsidianZipAsync(plan, { when, onProgress, yieldFn });
  const filename = obsidianZipName(when);
  if (yieldFn) await yieldFn();
  const res = writeObsidianFile(filename, 'application/zip', bytesToBase64(bytes));
  return { ...res, filename, bytes: bytes.length };
}

/** 清理目标：优先新结构的独立资产文件夹 + 旧版笔记内 .assets 目录（targets），兼容旧 assetDirs。 */
function cleanupTargets(cleanupPlan) {
  if (Array.isArray(cleanupPlan?.targets)) return cleanupPlan.targets;
  if (Array.isArray(cleanupPlan?.assetDirs)) return cleanupPlan.assetDirs;
  return [];
}

/** 桌面清理：递归删除计划中的 <归类>影视资产.assets 独立资产文件夹与旧版 <归类>影视/<标题>.assets 目录（不存在时静默跳过）。 */
export async function cleanupObsidianAssetsFs(handle, cleanupPlan, { onProgress = null, yieldFn = yieldToMain } = {}) {
  if (!handle) throw new Error('尚未选择 Obsidian 文件夹');
  const dirs = cleanupTargets(cleanupPlan);
  const total = dirs.length;
  let done = 0;
  let removed = 0;
  let failed = 0;
  let firstError = null;
  for (let i = 0; i < total; i += 1) {
    const rel = dirs[i];
    if (i > 0 && yieldFn) await yieldFn();
    try {
      const parts = String(rel || '').split('/').filter(Boolean);
      const leaf = parts.pop();
      if (!leaf) throw new Error('附件路径为空');
      let dir = handle;
      let missing = false;
      for (const seg of parts) {
        try { dir = await dir.getDirectoryHandle(seg, { create: false }); }
        catch (err) { if (err?.name === 'NotFoundError') { missing = true; break; } throw err; }
      }
      if (!missing) {
        try { await dir.removeEntry(leaf, { recursive: true }); removed += 1; }
        catch (err) { if (err?.name !== 'NotFoundError') throw err; }
      }
    } catch (err) {
      failed += 1;
      if (!firstError) firstError = { path: rel, error: String(err?.message || err) };
    }
    done += 1;
    if (onProgress) { try { onProgress(done, total, rel); } catch { /* noop */ } }
    if (yieldFn) await yieldFn();
  }
  return { ok: failed === 0, total, removed, failed, firstError };
}

/** Android 清理：通过原生 deleteObsidianPath(relativePath, true) 递归删除附件目录。 */
export async function cleanupObsidianAssetsNative(cleanupPlan, { onProgress = null, yieldFn = yieldToMain } = {}) {
  const dirs = cleanupTargets(cleanupPlan);
  const total = dirs.length;
  let done = 0;
  let removed = 0;
  let failed = 0;
  let firstError = null;
  for (let i = 0; i < total; i += 1) {
    const rel = dirs[i];
    if (yieldFn) await yieldFn();
    let res;
    try { res = deleteObsidianPath(rel, true); }
    catch (err) { res = { ok: false, error: String(err?.message || err) }; }
    if (res?.ok) removed += 1;
    else if (res?.code !== 'not-found') {
      failed += 1;
      if (!firstError) firstError = { path: rel, code: res?.code || '', error: res?.error || '删除失败' };
    }
    done += 1;
    if (onProgress) { try { onProgress(done, total, rel); } catch { /* noop */ } }
    if (yieldFn) await yieldFn();
    if (res?.code === 'no-folder' || res?.code === 'permission') break;
  }
  return { ok: failed === 0, total, removed, failed, firstError };
}
