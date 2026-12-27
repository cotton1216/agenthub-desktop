/**
 * H5 本地会话缓存：内存 Map（同步秒读）+ IndexedDB 持久化（重进页面/离线可读）。
 * IndexedDB 不可用时自动退化为纯内存缓存，绝不因缓存异常阻断主流程。
 */
const DB_NAME = 'agenthub-mobile-cache-v1';
const STORE = 'kv';
const MEM_LIMIT = 120;
const mem = new Map();
const writeTimers = new Map();
let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  if (typeof indexedDB === 'undefined') {
    dbPromise = Promise.resolve(null);
    return dbPromise;
  }
  dbPromise = new Promise(resolve => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        try { if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE); } catch {}
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

function touchMem(key, value) {
  if (mem.has(key)) mem.delete(key);
  mem.set(key, value);
  while (mem.size > MEM_LIMIT) {
    const oldest = mem.keys().next().value;
    mem.delete(oldest);
  }
}

export async function cacheGet(key) {
  if (mem.has(key)) {
    const v = mem.get(key);
    touchMem(key, v);
    return v;
  }
  const db = await openDb();
  if (!db) return null;
  return new Promise(resolve => {
    try {
      const tx = db.transaction(STORE, 'readonly');
      const req = tx.objectStore(STORE).get(key);
      req.onsuccess = () => {
        const val = req.result?.value ?? null;
        if (val != null) touchMem(key, val);
        resolve(val);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export function cacheSet(key, value, { debounceMs = 260 } = {}) {
  touchMem(key, value);
  const prev = writeTimers.get(key);
  if (prev) clearTimeout(prev);
  const t = setTimeout(async () => {
    writeTimers.delete(key);
    const db = await openDb();
    if (!db) return;
    try {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put({ value, ts: Date.now() }, key);
    } catch {}
  }, debounceMs);
  if (typeof t === 'object' && t && typeof t.unref === 'function') t.unref();
  writeTimers.set(key, t);
}

export async function cacheDelete(key) {
  mem.delete(key);
  const db = await openDb();
  if (!db) return;
  try {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete(key);
  } catch {}
}
