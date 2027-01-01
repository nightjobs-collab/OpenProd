// Browser adapter for a chosen backup folder. The folder handle is kept in IndexedDB so the schedule
// can run after a reload. The folder name rules live in backup-schedule.ts.
import { backupFileName, isScheduledBackupName, pruneScheduledNames } from "./backup-schedule.ts";
import { throwIfCancelled, type TaskOptions } from "./task.ts";

export type BackupDir = FileSystemDirectoryHandle;

const DB_NAME = "openprod-backup-folder";
const STORE = "handles";
const KEY = "folder";

let memoryHandle: BackupDir | null = null;

export const canPickBackupFolder = () =>
  typeof (globalThis as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker === "function";

function openDb(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    if (typeof indexedDB === "undefined") { rej(new Error("Device storage is not available in this browser.")); return; }
    let request: IDBOpenDBRequest;
    try { request = indexedDB.open(DB_NAME, 1); } catch (e) { rej(e); return; }
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE);
    };
    request.onsuccess = () => res(request.result);
    request.onerror = () => rej(request.error ?? new Error("Device storage did not open."));
    request.onblocked = () => rej(new Error("Device storage is busy. Close other OpenProd tabs and try again."));
  });
}

export async function loadBackupFolder(): Promise<BackupDir | null> {
  try {
    const db = await openDb();
    try {
      const handle = await new Promise<unknown>((res, rej) => {
        const request = db.transaction(STORE, "readonly").objectStore(STORE).get(KEY);
        request.onsuccess = () => res(request.result);
        request.onerror = () => rej(request.error ?? new Error("Device storage could not be read."));
      });
      if (handle && typeof handle === "object" && "kind" in handle && (handle as { kind: string }).kind === "directory") {
        memoryHandle = handle as BackupDir;
        return memoryHandle;
      }
    } finally { db.close(); }
  } catch { /* keep the session handle when IndexedDB is blocked */ }
  return memoryHandle;
}

export async function saveBackupFolder(dir: BackupDir): Promise<void> {
  memoryHandle = dir;
  try {
    const db = await openDb();
    try {
      await new Promise<void>((res, rej) => {
        const transaction = db.transaction(STORE, "readwrite");
        transaction.oncomplete = () => res();
        transaction.onabort = transaction.onerror = () => rej(transaction.error ?? new Error("Device storage could not be written."));
        transaction.objectStore(STORE).put(dir, KEY);
      });
    } finally { db.close(); }
  } catch { /* the handle still works for this session */ }
}

export async function pickBackupFolder(): Promise<BackupDir | null> {
  if (!canPickBackupFolder()) return null;
  try {
    const dir = await (globalThis as unknown as {
      showDirectoryPicker: (options: object) => Promise<BackupDir>;
    }).showDirectoryPicker({ mode: "readwrite", id: "openprod-backup-folder" });
    await saveBackupFolder(dir);
    return dir;
  } catch (e) {
    if (e && typeof e === "object" && (e as { name?: string }).name === "AbortError") return null;
    throw e;
  }
}

export type FolderPermission = "granted" | "prompt" | "denied";

export async function folderPermission(dir: BackupDir): Promise<FolderPermission> {
  try {
    const query = (dir as unknown as { queryPermission?: (o: object) => Promise<FolderPermission> }).queryPermission;
    if (typeof query !== "function") return "granted";
    return await query.call(dir, { mode: "readwrite" });
  } catch {
    return "granted";
  }
}

export async function requestFolderPermission(dir: BackupDir): Promise<FolderPermission> {
  try {
    const request = (dir as unknown as { requestPermission?: (o: object) => Promise<FolderPermission> }).requestPermission;
    if (typeof request !== "function") return "granted";
    return await request.call(dir, { mode: "readwrite" });
  } catch {
    return "denied";
  }
}

export async function listScheduledBackups(dir: BackupDir): Promise<string[]> {
  const names: string[] = [];
  const entries = (dir as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }).entries();
  for await (const [name] of entries) if (isScheduledBackupName(name)) names.push(name);
  return names.sort();
}

export type ScheduledWriteResult = { name: string; size: number; removed: string[] };

// Writes one scheduled backup and removes older scheduled copies beyond the keep count.
export async function writeScheduledBackup(
  dir: BackupDir,
  blob: Blob,
  at: number,
  keep: number,
  options: TaskOptions = {},
): Promise<ScheduledWriteResult> {
  throwIfCancelled(options.signal);
  const name = backupFileName(at);
  const file = await dir.getFileHandle(name, { create: true });
  const writable = await file.createWritable();
  try {
    await writable.write(blob as Blob);
    await writable.close();
  } catch (e) {
    try { await writable.abort(); } catch { /* the stream already ended */ }
    throw e;
  }
  const names = await listScheduledBackups(dir);
  const removed: string[] = [];
  for (const old of pruneScheduledNames(names, keep)) {
    try {
      await dir.removeEntry(old);
      removed.push(old);
    } catch { /* a locked or missing old copy stays; the new backup is still saved */ }
  }
  return { name, size: blob.size, removed };
}
