import type { UploadedModelMeta } from '../types/workbench';

const DB_NAME = 'holo-workbench-db';
const DB_VERSION = 1;
const STORE_NAME = 'models';

interface StoredModelRecord {
  id: string;
  name: string;
  fileName: string;
  size: number;
  createdAt: number;
  buffer: ArrayBuffer;
}

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB'));
  });
}

function cleanDisplayName(fileName: string): string {
  const withoutExt = fileName.replace(/\.[^.]+$/, '');
  return withoutExt
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 48) || 'Uploaded Model';
}

export async function saveUploadedModel(file: File): Promise<UploadedModelMeta> {
  const buffer = await file.arrayBuffer();
  const id = `mdl-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const record: StoredModelRecord = {
    id,
    name: cleanDisplayName(file.name),
    fileName: file.name,
    size: file.size,
    createdAt: Date.now(),
    buffer,
  };

  const db = await openDB();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Failed to save model'));
  });
  db.close();

  return {
    id: record.id,
    name: record.name,
    fileName: record.fileName,
    size: record.size,
    createdAt: record.createdAt,
  };
}

export async function getUploadedModel(
  id: string
): Promise<{ meta: UploadedModelMeta; buffer: ArrayBuffer } | null> {
  const db = await openDB();
  const record = await new Promise<StoredModelRecord | undefined>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(id);
    req.onsuccess = () => resolve(req.result as StoredModelRecord | undefined);
    req.onerror = () => reject(req.error ?? new Error('Failed to read model'));
  });
  db.close();

  if (!record) return null;
  return {
    meta: {
      id: record.id,
      name: record.name,
      fileName: record.fileName,
      size: record.size,
      createdAt: record.createdAt,
    },
    buffer: record.buffer,
  };
}

export async function listUploadedModels(): Promise<UploadedModelMeta[]> {
  if (typeof indexedDB === 'undefined') return [];
  const db = await openDB();
  const records = await new Promise<StoredModelRecord[]>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).getAll();
    req.onsuccess = () => resolve((req.result as StoredModelRecord[]) ?? []);
    req.onerror = () => reject(req.error ?? new Error('Failed to list models'));
  });
  db.close();

  return records
    .map((r) => ({
      id: r.id,
      name: r.name,
      fileName: r.fileName,
      size: r.size,
      createdAt: r.createdAt,
    }))
    .sort((a, b) => b.createdAt - a.createdAt);
}

export async function deleteUploadedModel(id: string): Promise<void> {
  const db = await openDB();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Failed to delete model'));
  });
  db.close();
}
