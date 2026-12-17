// Thin promise wrapper around IndexedDB. One database, versioned schema.
// Schema changes go in UPGRADES (structural) and in model.migrate() (data).

const DB_NAME = 'golf-tracker';
export const DB_VERSION = 1;

export const STORES = ['settings', 'courses', 'holes', 'images', 'players',
  'rounds', 'roundHoles', 'shots', 'scores'];

const UPGRADES = {
  1(db) {
    db.createObjectStore('settings', { keyPath: 'key' });
    db.createObjectStore('courses', { keyPath: 'id' });
    const holes = db.createObjectStore('holes', { keyPath: 'id' });
    holes.createIndex('courseId', 'courseId');
    const images = db.createObjectStore('images', { keyPath: 'id' });
    images.createIndex('courseId', 'courseId');
    db.createObjectStore('players', { keyPath: 'id' });
    const rounds = db.createObjectStore('rounds', { keyPath: 'id' });
    rounds.createIndex('courseId', 'courseId');
    const rh = db.createObjectStore('roundHoles', { keyPath: 'id' });
    rh.createIndex('roundId', 'roundId');
    const shots = db.createObjectStore('shots', { keyPath: 'id' });
    shots.createIndex('holeId', 'holeId');
    shots.createIndex('roundId', 'roundId');
    shots.createIndex('courseId', 'courseId');
    const scores = db.createObjectStore('scores', { keyPath: 'id' });
    scores.createIndex('roundId', 'roundId');
  },
};

let dbPromise = null;

export function openDB(name = DB_NAME) {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(name, DB_VERSION);
    req.onupgradeneeded = (ev) => {
      const db = req.result;
      for (let v = ev.oldVersion + 1; v <= DB_VERSION; v++) UPGRADES[v](db, req.transaction);
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => { db.close(); location.reload(); };
      resolve(db);
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('Database is open in another tab. Close other tabs of this app and retry.'));
  });
  return dbPromise;
}

function reqP(req) {
  return new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });
}

function txDone(tx) {
  return new Promise((res, rej) => {
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
    tx.onabort = () => rej(tx.error || new Error('Transaction aborted'));
  });
}

export async function get(store, key) {
  const db = await openDB();
  return reqP(db.transaction(store).objectStore(store).get(key));
}

export async function getAll(store) {
  const db = await openDB();
  return reqP(db.transaction(store).objectStore(store).getAll());
}

export async function getByIndex(store, index, value) {
  const db = await openDB();
  return reqP(db.transaction(store).objectStore(store).index(index).getAll(value));
}

export async function put(store, value) {
  const db = await openDB();
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).put(value);
  await txDone(tx);
  return value;
}

export async function del(store, key) {
  const db = await openDB();
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).delete(key);
  await txDone(tx);
}

/** Atomic multi-store write. ops: [{store, put: obj} | {store, del: key} | {store, clear: true}] */
export async function batch(ops) {
  const db = await openDB();
  const names = [...new Set(ops.map(o => o.store))];
  if (!names.length) return;
  const tx = db.transaction(names, 'readwrite');
  for (const o of ops) {
    const s = tx.objectStore(o.store);
    if (o.clear) s.clear();
    else if (o.del !== undefined) s.delete(o.del);
    else s.put(o.put);
  }
  await txDone(tx);
}
