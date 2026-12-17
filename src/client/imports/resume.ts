import type { ImportKind } from "~/api/imports";

/**
 * Where an interrupted import is remembered.
 *
 * A file import only survives a closed tab if the last acknowledged batch is
 * known, and the file itself is never stored: the person uploads it again and
 * the parser replays from the start, skipping batches the server already has.
 * IndexedDB is the only browser store large and durable enough for a small
 * record per file; a private-mode browser that refuses it falls back to
 * memory, which still covers a reload on the same page.
 */

export interface ImportResumeRecord {
  readonly jobId: string;
  /** The last batch index the server acknowledged; -1 before the first. */
  readonly lastBatch: number;
  readonly kind: ImportKind;
  readonly fileName: string;
  readonly size: number;
  readonly lastModified: number;
  readonly updatedAt: number;
}

export interface ImportResumeStore {
  get(key: string): Promise<ImportResumeRecord | null>;
  put(key: string, record: ImportResumeRecord): Promise<void>;
  delete(key: string): Promise<void>;
}

/** Identifies the same uploaded file across a reload. */
export const importKey = (
  file: Pick<File, "name" | "size" | "lastModified">,
): string => `${file.name}:${file.size}:${file.lastModified}`;

/** The fallback when IndexedDB is unavailable, and the tests' store. */
export class MemoryResumeStore implements ImportResumeStore {
  private readonly records = new Map<string, ImportResumeRecord>();

  async get(key: string): Promise<ImportResumeRecord | null> {
    return this.records.get(key) ?? null;
  }

  async put(key: string, record: ImportResumeRecord): Promise<void> {
    this.records.set(key, record);
  }

  async delete(key: string): Promise<void> {
    this.records.delete(key);
  }
}

// Keep the original IndexedDB name so an import interrupted before the rename
// can still resume after it.
const databaseName = "spotistats-imports";
const storeName = "resume";
const memory = new MemoryResumeStore();

let database: Promise<IDBDatabase | null> | null = null;

const open = (): Promise<IDBDatabase | null> => {
  if (database !== null) return database;

  database = new Promise((resolve) => {
    if (typeof indexedDB === "undefined") {
      resolve(null);
      return;
    }

    try {
      const request = indexedDB.open(databaseName, 1);

      request.onupgradeneeded = () => {
        const db = request.result;

        if (!db.objectStoreNames.contains(storeName)) {
          db.createObjectStore(storeName);
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch {
      // A browser that refuses IndexedDB must not break an import.
      resolve(null);
    }
  });

  return database;
};

const readRecord = async (key: string): Promise<ImportResumeRecord | null> => {
  const db = await open();

  if (db === null) return null;

  return new Promise((resolve) => {
    try {
      const request = db
        .transaction(storeName, "readonly")
        .objectStore(storeName)
        .get(key);

      request.onsuccess = () => {
        if (request.result === undefined) {
          resolve(null);
          return;
        }

        // SAFETY: this module is the only writer of the store, and every write
        // is an ImportResumeRecord.
        resolve(request.result as ImportResumeRecord);
      };
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
};

/** Writes or deletes one entry; the key the write returns is not needed. */
const write = async <T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<void> => {
  const db = await open();

  if (db === null) return;

  await new Promise<void>((resolve) => {
    try {
      const request = run(db.transaction(storeName, mode).objectStore(storeName));

      request.onsuccess = () => resolve();
      request.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
};

/**
 * The browser's resume store, over IndexedDB with a memory fallback.
 *
 * Every operation resolves: losing a resume pointer degrades to uploading the
 * file again, which is exactly what an unsupported store would mean, so a
 * storage failure never fails the import itself.
 */
export const browserResumeStore = (): ImportResumeStore => ({
  async get(key) {
    const [record, fallback] = await Promise.all([
      readRecord(key),
      memory.get(key),
    ]);

    return record ?? fallback;
  },
  async put(key, record) {
    await memory.put(key, record);
    await write("readwrite", (store) => store.put(record, key));
  },
  async delete(key) {
    await memory.delete(key);
    await write("readwrite", (store) => store.delete(key));
  },
});
