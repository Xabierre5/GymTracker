const DB_NAME = 'gymtracker-db';
export const DB_VERSION = 1;
export const STORE_NAMES = ['exercises', 'plans', 'workouts', 'measurements', 'settings'];

let dbPromise;

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Error de IndexedDB'));
  });
}

function transactionDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error || new Error('Transacción cancelada'));
    tx.onerror = () => reject(tx.error || new Error('Error en transacción'));
  });
}

export function openDB() {
  if (!('indexedDB' in window)) return Promise.reject(new Error('Este navegador no permite IndexedDB.'));
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = (event) => {
      const database = request.result;
      if (!database.objectStoreNames.contains('exercises')) {
        const store = database.createObjectStore('exercises', { keyPath: 'id' });
        store.createIndex('name', 'name', { unique: false });
      }
      if (!database.objectStoreNames.contains('plans')) {
        const store = database.createObjectStore('plans', { keyPath: 'id' });
        store.createIndex('status', 'status', { unique: false });
      }
      if (!database.objectStoreNames.contains('workouts')) {
        const store = database.createObjectStore('workouts', { keyPath: 'id' });
        store.createIndex('planId', 'planId', { unique: false });
        store.createIndex('startedAt', 'startedAt', { unique: false });
        store.createIndex('status', 'status', { unique: false });
      }
      if (!database.objectStoreNames.contains('measurements')) {
        const store = database.createObjectStore('measurements', { keyPath: 'id' });
        store.createIndex('date', 'date', { unique: false });
      }
      if (!database.objectStoreNames.contains('settings')) {
        database.createObjectStore('settings', { keyPath: 'key' });
      }
    };
    request.onsuccess = () => {
      const database = request.result;
      database.onversionchange = () => database.close();
      resolve(database);
    };
    request.onerror = () => reject(request.error || new Error('No se pudo abrir la base de datos.'));
    request.onblocked = () => reject(new Error('La base de datos está bloqueada por otra pestaña abierta.'));
  });
  return dbPromise;
}

export async function getAll(storeName) {
  const db = await openDB();
  const tx = db.transaction(storeName, 'readonly');
  const done = transactionDone(tx);
  const result = await requestResult(tx.objectStore(storeName).getAll());
  await done;
  return result;
}

export async function getById(storeName, id) {
  const db = await openDB();
  const tx = db.transaction(storeName, 'readonly');
  const done = transactionDone(tx);
  const result = await requestResult(tx.objectStore(storeName).get(id));
  await done;
  return result;
}

export async function put(storeName, value) {
  const db = await openDB();
  const tx = db.transaction(storeName, 'readwrite');
  const done = transactionDone(tx);
  const result = await requestResult(tx.objectStore(storeName).put(value));
  await done;
  return result;
}

export async function remove(storeName, id) {
  const db = await openDB();
  const tx = db.transaction(storeName, 'readwrite');
  const done = transactionDone(tx);
  await requestResult(tx.objectStore(storeName).delete(id));
  await done;
}

export async function clearStore(storeName) {
  const db = await openDB();
  const tx = db.transaction(storeName, 'readwrite');
  const done = transactionDone(tx);
  tx.objectStore(storeName).clear();
  await done;
}

export async function update(storeName, id, updater) {
  const db = await openDB();
  const tx = db.transaction(storeName, 'readwrite');
  const done = transactionDone(tx);
  const store = tx.objectStore(storeName);
  const current = await requestResult(store.get(id));
  if (!current) {
    tx.abort();
    try { await done; } catch { /* abort esperado cuando no existe */ }
    throw new Error(`No existe el registro ${id}.`);
  }
  const next = updater(current);
  await requestResult(store.put(next));
  await done;
  return next;
}

export async function replaceAllStores(dataByStore) {
  const db = await openDB();
  const tx = db.transaction(STORE_NAMES, 'readwrite');
  const done = transactionDone(tx);
  for (const storeName of STORE_NAMES) {
    const store = tx.objectStore(storeName);
    store.clear();
    for (const item of (dataByStore[storeName] || [])) store.put(item);
  }
  await done;
}

export async function readAllStores() {
  const db = await openDB();
  const tx = db.transaction(STORE_NAMES, 'readonly');
  const done = transactionDone(tx);
  const entries = await Promise.all(STORE_NAMES.map(async storeName => [storeName, await requestResult(tx.objectStore(storeName).getAll())]));
  await done;
  return Object.fromEntries(entries);
}

export async function getSetting(key, fallback = null) {
  const record = await getById('settings', key);
  return record ? record.value : fallback;
}

export async function setSetting(key, value) {
  return put('settings', { key, value, updatedAt: new Date().toISOString() });
}
