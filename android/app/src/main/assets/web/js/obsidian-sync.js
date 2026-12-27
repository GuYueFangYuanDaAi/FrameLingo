// Obsidian 导入的目录句柄 / 写入适配：
// - 桌面 Chromium：File System Access API 选择并持久化目录句柄（存 IndexedDB kv）
// - Android：原生 SAF 写入相对路径文件（writeObsidianFile）
// - ZIP：纯 JS store ZIP，桌面下载 / 安卓写入已选 Obsidian 文件夹
import { dbKvGet, dbKvSet, dbKvDelete } from './db.js';
import { writeObsidianFile } from './bridge.js';
import { buildObsidianZip, obsidianZipName, bytesToBase64 } from './obsidian-export.js';

export const OBSIDIAN_HANDLE_KEY = 'obsidian.dir.v1';
const enc = new TextEncoder();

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

export async function writePlanToFs(handle, plan, { onProgress = null } = {}) {
  if (!handle) throw new Error('尚未选择 Obsidian 文件夹');
  const files = plan?.files || [];
  let done = 0;
  for (const f of files) {
    const data = typeof f.data === 'string' ? enc.encode(f.data) : f.data;
    await writeFsFile(handle, f.path, data);
    done += 1;
    if (onProgress) { try { onProgress(done, files.length, f.path); } catch { /* noop */ } }
  }
  return { ok: true, files: done };
}

function fileBase64(f) {
  if (typeof f.data === 'string') return bytesToBase64(enc.encode(f.data));
  return bytesToBase64(f.data);
}

export function writePlanToNative(plan, { onProgress = null } = {}) {
  const files = plan?.files || [];
  let done = 0;
  let failed = 0;
  let firstError = null;
  for (const f of files) {
    let res;
    try { res = writeObsidianFile(f.path, f.mime || 'application/octet-stream', fileBase64(f)); }
    catch (err) { res = { ok: false, error: String(err?.message || err) }; }
    if (!res?.ok) {
      failed += 1;
      if (!firstError) firstError = { path: f.path, code: res?.code || '', error: res?.error || '写入失败' };
      if (res?.code === 'no-folder' || res?.code === 'permission') break;
    }
    done += 1;
    if (onProgress) { try { onProgress(done, files.length, f.path); } catch { /* noop */ } }
  }
  return { ok: failed === 0, files: done, failed, firstError };
}

export function writeZipToNative(plan) {
  const bytes = buildObsidianZip(plan);
  const filename = obsidianZipName(plan?.exportedAt || Date.now());
  const res = writeObsidianFile(filename, 'application/zip', bytesToBase64(bytes));
  return { ...res, filename, bytes: bytes.length };
}

export function makeObsidianZip(plan) {
  const bytes = buildObsidianZip(plan);
  return { filename: obsidianZipName(plan?.exportedAt || Date.now()), bytes };
}
