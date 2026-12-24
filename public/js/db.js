// IndexedDB：笔记与文件句柄。所有内容只保存在这台设备的浏览器里。
const DB_NAME = 'framelingo-db';
const DB_VERSION = 2;
let dbPromise = null;

function openDB() {
  if (!('indexedDB' in window)) return Promise.reject(new Error('当前浏览器不支持 IndexedDB'));
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('notes')) {
        const store = db.createObjectStore('notes', { keyPath: 'id' });
        store.createIndex('updatedAt', 'updatedAt');
      }
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv', { keyPath: 'key' });
      // v2：自定义词库（v1 的 notes / kv 原样保留）
      if (!db.objectStoreNames.contains('lexicons')) {
        const store = db.createObjectStore('lexicons', { keyPath: 'id' });
        store.createIndex('updatedAt', 'updatedAt');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('无法打开本地数据库'));
    req.onblocked = () => reject(new Error('数据库被其他页面占用，请关闭其它帧语页面后重试'));
  });
  return dbPromise;
}

function requestToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('数据库操作失败'));
  });
}

export async function dbGetAllNotes() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('notes', 'readonly');
    const req = tx.objectStore('notes').getAll();
    req.onsuccess = () => {
      const list = Array.isArray(req.result) ? req.result : [];
      list.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      resolve(list);
    };
    req.onerror = () => reject(req.error || new Error('读取笔记失败'));
  });
}

export async function dbPutNote(note) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('notes', 'readwrite');
    tx.objectStore('notes').put(note);
    tx.oncomplete = () => resolve(note);
    tx.onerror = () => reject(tx.error || new Error('保存笔记失败'));
    tx.onabort = () => reject(tx.error || new Error('保存笔记被中断（存储空间可能不足）'));
  });
}

export async function dbDeleteNote(id) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('notes', 'readwrite');
    tx.objectStore('notes').delete(id);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error || new Error('删除笔记失败'));
  });
}

export async function dbGetAllLexicons() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('lexicons', 'readonly');
    const req = tx.objectStore('lexicons').getAll();
    req.onsuccess = () => {
      const list = Array.isArray(req.result) ? req.result : [];
      list.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      resolve(list);
    };
    req.onerror = () => reject(req.error || new Error('读取词库失败'));
  });
}

export async function dbGetLexicon(id) {
  const db = await openDB();
  return requestToPromise(db.transaction('lexicons', 'readonly').objectStore('lexicons').get(id));
}

export async function dbPutLexicon(record) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('lexicons', 'readwrite');
    tx.objectStore('lexicons').put(record);
    tx.oncomplete = () => resolve(record);
    tx.onerror = () => reject(tx.error || new Error('保存词库失败'));
    tx.onabort = () => reject(tx.error || new Error('保存词库被中断（存储空间可能不足）'));
  });
}

export async function dbDeleteLexicon(id) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('lexicons', 'readwrite');
    tx.objectStore('lexicons').delete(id);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error || new Error('删除词库失败'));
  });
}

export async function dbKvGet(key) {
  try {
    const db = await openDB();
    const rec = await requestToPromise(db.transaction('kv', 'readonly').objectStore('kv').get(key));
    return rec ? rec.value : undefined;
  } catch { return undefined; }
}

export async function dbKvSet(key, value) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('kv', 'readwrite');
    tx.objectStore('kv').put({ key, value });
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error || new Error('写入本地存储失败'));
  });
}

export async function dbKvDelete(key) {
  try {
    const db = await openDB();
    await requestToPromise(db.transaction('kv', 'readwrite').objectStore('kv').delete(key));
  } catch { /* noop */ }
}
