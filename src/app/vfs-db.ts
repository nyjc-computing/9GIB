import type { StoredFile } from '../interpreter/files';

const DB_NAME = 'ngib-vfs';
const STORE = 'files';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'name' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function tx<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(STORE, mode);
        const req = fn(t.objectStore(STORE));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
        t.oncomplete = () => db.close();
      }),
  );
}

export interface StoredEntry {
  name: string;
  lines: string[];
}

export async function loadAllFiles(): Promise<Map<string, StoredFile>> {
  const entries = await tx<StoredEntry[]>('readonly', (s) => s.getAll() as IDBRequest<StoredEntry[]>);
  const map = new Map<string, StoredFile>();
  for (const e of entries) map.set(e.name, { lines: e.lines });
  return map;
}

export async function saveFile(name: string, lines: string[]): Promise<void> {
  await tx('readwrite', (s) => s.put({ name, lines }));
}

export async function deleteFile(name: string): Promise<void> {
  await tx('readwrite', (s) => s.delete(name));
}
