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
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        db.onclose = () => { dbPromise = null; };
        resolve(db);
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
  const opening = dbPromise;
  void opening.catch(() => {
    if (dbPromise === opening) dbPromise = null;
  });
  return opening;
}

/** Read only pending keys. Never clone historical PDF blobs during sync. */
export async function idbKeysWithPrefix(prefix: string): Promise<string[]> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const store = db.transaction(STORE, 'readonly').objectStore(STORE);
    const request = store.getAllKeys(IDBKeyRange.bound(prefix, prefix + '\uffff'));
    request.onsuccess = () => resolve(request.result.map(String));
    request.onerror = () => reject(request.error);
  });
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
            req.transaction?.abort();
          };
          req.onsuccess = () => {
            const ldb = req.result;
            try {
              if (!ldb.objectStoreNames.contains(STORE)) {
                ldb.close();
                resolve(null);
                return;
              }
              const tx = ldb.transaction(STORE, 'readonly');
              const getReq = tx.objectStore(STORE).get(key);
              getReq.onsuccess = () => {
                const res = (getReq.result ?? null) as T | null;
                ldb.close();
                resolve(res);
              };
              getReq.onerror = () => {
                ldb.close();
                resolve(null);
              };
              tx.onabort = () => {
                ldb.close();
                resolve(null);
              };
            } catch {
              ldb.close();
              resolve(null);
            }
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

export async function idbSetMany(
  entries: Array<[string, unknown]>, strict = false, stillCurrent?: () => boolean,
): Promise<void> {
  if (entries.length === 0) return;
  try {
    const db = await openDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      const store = tx.objectStore(STORE);
      try {
        // Check again inside the transaction, before IndexedDB auto-commits.
        // A new session/edit can arrive while large recovery copies are cloned.
        for (const [key, value] of entries) {
          const request = store.put(value, key);
          if (stillCurrent) request.onsuccess = () => {
            if (!stillCurrent()) tx.abort();
          };
        }
      } catch (error) {
        tx.abort();
        reject(error);
        return;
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

async function deleteLegacyKeys(keys: string[]): Promise<void> {
  if (keys.length === 0 || typeof indexedDB === 'undefined') return;
  try {
    if (typeof indexedDB.databases === 'function') {
      const dbs = await indexedDB.databases();
      if (!dbs.some((entry) => entry.name === LEGACY_DB_NAME)) return;
    }
    await new Promise<void>((resolve) => {
      try {
        const req = indexedDB.open(LEGACY_DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          req.transaction?.abort();
        };
        req.onsuccess = () => {
          const ldb = req.result;
          try {
            if (!ldb.objectStoreNames.contains(STORE)) {
              ldb.close();
              resolve();
              return;
            }
            const tx = ldb.transaction(STORE, 'readwrite');
            const store = tx.objectStore(STORE);
            for (const key of keys) {
              store.delete(key);
            }
            tx.oncomplete = () => {
              ldb.close();
              resolve();
            };
            tx.onerror = () => {
              ldb.close();
              resolve();
            };
            tx.onabort = () => {
              ldb.close();
              resolve();
            };
          } catch {
            ldb.close();
            resolve();
          }
        };
        req.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  } catch {
    /* ignore legacy cleanup failures */
  }
}

async function clearLegacyDB(): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  try {
    if (typeof indexedDB.databases === 'function') {
      const dbs = await indexedDB.databases();
      if (!dbs.some((entry) => entry.name === LEGACY_DB_NAME)) return;
    }
    await new Promise<void>((resolve) => {
      try {
        const req = indexedDB.open(LEGACY_DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          req.transaction?.abort();
        };
        req.onsuccess = () => {
          const ldb = req.result;
          try {
            if (!ldb.objectStoreNames.contains(STORE)) {
              ldb.close();
              resolve();
              return;
            }
            const tx = ldb.transaction(STORE, 'readwrite');
            tx.objectStore(STORE).clear();
            tx.oncomplete = () => {
              ldb.close();
              resolve();
            };
            tx.onerror = () => {
              ldb.close();
              resolve();
            };
            tx.onabort = () => {
              ldb.close();
              resolve();
            };
          } catch {
            ldb.close();
            resolve();
          }
        };
        req.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  } catch {
    /* ignore legacy cleanup failures */
  }
}

export async function idbDeleteMany(keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  try {
    const db = await openDB();
    await new Promise<void>((resolve, reject) => {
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
  await deleteLegacyKeys(keys);
}

export async function idbClear(): Promise<void> {
  try {
    const db = await openDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.warn('idbClear fallback:', err);
  }
  await clearLegacyDB();
}
