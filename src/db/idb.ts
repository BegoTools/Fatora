// ============================================================
// Fatora ERP - طبقة قاعدة البيانات المحلية (IndexedDB)
// ------------------------------------------------------------
// غلاف بسيط بدون مكتبات خارجية حول IndexedDB يوفّر تخزينًا
// محليًا احترافيًا (key/value) داخل المتصفح.
// ============================================================

const DB_NAME = 'fatora_erp';
const LEGACY_DB_NAME = 'easy_store_erp';
const DB_VERSION = 1;
const STORE = 'kv';

let dbPromise: Promise<IDBDatabase> | null = null;

function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      reject(new Error('IndexedDB open timeout'));
    }, 3000);

    if (typeof indexedDB === 'undefined') {
      clearTimeout(timeout);
      reject(new Error('IndexedDB is not available in this environment'));
      return;
    }
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) {
          db.createObjectStore(STORE);
        }
      };
      req.onsuccess = () => {
        clearTimeout(timeout);
        resolve(req.result);
      };
      req.onerror = () => {
        clearTimeout(timeout);
        reject(req.error);
      };
      req.onblocked = () => {
        clearTimeout(timeout);
        reject(new Error('IndexedDB blocked'));
      };
    } catch (err) {
      clearTimeout(timeout);
      reject(err);
    }
  });
  return dbPromise;
}

export async function idbGet<T>(key: string, strict = false): Promise<T | null> {
  try {
    const db = await openDB();
    const val = await new Promise<T | null>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly');
      const req = tx.objectStore(STORE).get(key);
      req.onsuccess = () => resolve((req.result ?? null) as T | null);
      req.onerror = () => reject(req.error);
    });
    if (val !== null) return val;
    if (typeof indexedDB !== 'undefined') {
      const legacyVal = await new Promise<T | null>(resolve => {
        try {
          const req = indexedDB.open(LEGACY_DB_NAME, DB_VERSION);
          req.onupgradeneeded = () => {
            if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
          };
          req.onsuccess = () => {
            try {
              const ldb = req.result;
              if (!ldb.objectStoreNames.contains(STORE)) { resolve(null); return; }
              const tx = ldb.transaction(STORE, 'readonly');
              const getReq = tx.objectStore(STORE).get(key);
              getReq.onsuccess = () => resolve((getReq.result ?? null) as T | null);
              getReq.onerror = () => resolve(null);
            } catch { resolve(null); }
          };
          req.onerror = () => resolve(null);
        } catch { resolve(null); }
      });
      if (legacyVal !== null) return legacyVal;
    }
    return null;
  } catch (err) {
    if (strict) throw new Error('Durable storage could not be read', { cause: err });
    console.warn('idbGet fallback:', err);
    return null;
  }
}

export async function idbSet(key: string, value: unknown, strict = false): Promise<void> {
  return idbSetMany([[key, value]], strict);
}

export async function idbSetMany(entries: Array<[string, unknown]>, strict = false): Promise<void> {
  if (entries.length === 0) return;
  try {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      const store = tx.objectStore(STORE);
      for (const [key, value] of entries) {
        store.put(value, key);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Storage transaction aborted'));
    });
  } catch (err) {
    if (strict) throw new Error('Durable storage could not be written', { cause: err });
    console.warn('idbSetMany fallback:', err);
  }
}

export async function idbDelete(key: string): Promise<void> {
  return idbDeleteMany([key]);
}

export async function idbDeleteMany(keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  try {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      const store = tx.objectStore(STORE);
      for (const key of keys) {
        store.delete(key);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.warn('idbDeleteMany fallback:', err);
  }
}

export async function idbClear(): Promise<void> {
  try {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.warn('idbClear fallback:', err);
  }
}
