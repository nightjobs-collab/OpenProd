import type { DjTrack, Playlist } from "../dj/library.ts";
import {
  BACKUP_FORMAT, BACKUP_VERSION, audioFilePlanner, fingerprintBlob, isBackupSettingKey, restorePreview, validateBackup,
  type BackupDeletedSong, type BackupGenerated, type BackupManifest, type BackupSong, type BackupVersion,
  type ExistingDevice, type RestoreChoice, type RestorePreview,
} from "./backup.ts";
import { ERROR_GUIDES, UserError } from "./error-guidance.ts";
import { readSettingTimes, writeSettingTimes } from "./local-times.ts";
import { pruneDeleted } from "./recently-deleted.ts";
import { freeSpace, type SpaceReport } from "./save-health.ts";
import { isCancelled, throwIfCancelled, yieldToPage, type TaskOptions } from "./task.ts";

// Browser storage adapter for device backups. The pure format and preview rules live in backup.ts.

function openDb(name: string, version: number, upgrade: (db: IDBDatabase) => void): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    if (typeof indexedDB === "undefined") { rej(new Error("Device storage is not available in this browser.")); return; }
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(name, version);
    } catch (e) {
      rej(e);
      return;
    }
    request.onupgradeneeded = () => upgrade(request.result);
    request.onsuccess = () => res(request.result);
    request.onerror = () => rej(request.error ?? new Error("Device storage did not open."));
    request.onblocked = () => rej(new Error("Device storage is busy. Close other OpenProd tabs and try again."));
  });
}

function done<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((res, rej) => {
    request.onsuccess = () => res(request.result);
    request.onerror = () => rej(request.error ?? new Error("Device storage could not be read."));
  });
}

function completed(transaction: IDBTransaction): Promise<void> {
  return new Promise((res, rej) => {
    transaction.oncomplete = () => res();
    transaction.onabort = transaction.onerror = () => rej(transaction.error ?? new Error("Device storage could not be written."));
  });
}

// Starts a write transaction and aborts it if queuing a request throws.
async function writeTx(db: IDBDatabase, stores: string[], fn: (transaction: IDBTransaction) => void): Promise<void> {
  const transaction = db.transaction(stores, "readwrite");
  try {
    fn(transaction);
  } catch (e) {
    try { transaction.abort(); } catch { /* the transaction already ended */ }
    throw e;
  }
  await new Promise<void>((res, rej) => {
    transaction.oncomplete = () => res();
    transaction.onabort = transaction.onerror = () => rej(transaction.error ?? new Error("Device storage could not be written."));
  });
}

function upgradeSongs(db: IDBDatabase) {
  if (!db.objectStoreNames.contains("songs")) db.createObjectStore("songs", { keyPath: "id" });
  if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta");
  if (!db.objectStoreNames.contains("bin")) db.createObjectStore("bin", { keyPath: "id" });
}

function upgradeHistory(db: IDBDatabase) {
  if (!db.objectStoreNames.contains("versions")) {
    db.createObjectStore("versions", { keyPath: "id", autoIncrement: true }).createIndex("song", "song");
  }
}

function upgradeLibrary(db: IDBDatabase) {
  if (!db.objectStoreNames.contains("tracks")) db.createObjectStore("tracks", { keyPath: "id" });
  if (!db.objectStoreNames.contains("audio")) db.createObjectStore("audio");
  if (!db.objectStoreNames.contains("playlists")) db.createObjectStore("playlists", { keyPath: "id" });
}

function upgradeRestore(db: IDBDatabase) {
  if (!db.objectStoreNames.contains("points")) db.createObjectStore("points");
}

async function readSongs(): Promise<{ songs: BackupSong[]; active: string; deleted: BackupDeletedSong[] }> {
  const db = await openDb("openprod-songs", 2, upgradeSongs);
  try {
    const transaction = db.transaction(["songs", "meta", "bin"], "readonly");
    const finished = completed(transaction);
    const songs = await done(transaction.objectStore("songs").getAll() as IDBRequest<BackupSong[]>);
    const active = await done(transaction.objectStore("meta").get("active"));
    const deleted = await done(transaction.objectStore("bin").getAll() as IDBRequest<BackupDeletedSong[]>);
    await finished;
    return { songs, active: typeof active === "string" ? active : "", deleted };
  } finally { db.close(); }
}

async function readVersions(): Promise<BackupVersion[]> {
  const db = await openDb("openprod-history", 1, upgradeHistory);
  try {
    const rows = await done(db.transaction("versions", "readonly").objectStore("versions").getAll() as IDBRequest<Array<BackupVersion & { id?: number }>>);
    return rows.map(({ song, at, name, manual, json }) => ({ song, at, name, manual, json }));
  } finally { db.close(); }
}

type GeneratedValue = { key: string; value: unknown };

type LibraryContents = {
  tracks: DjTrack[];
  playlists: Playlist[];
  generated: BackupGenerated[];
  generatedValues: GeneratedValue[];
  blobs: Map<string, Blob>;
};

async function readLibrary(): Promise<LibraryContents> {
  const db = await openDb("openprod-library", 2, upgradeLibrary);
  try {
    const transaction = db.transaction(["tracks", "playlists", "audio"], "readonly");
    const finished = completed(transaction);
    const tracksRequest = transaction.objectStore("tracks").getAll() as IDBRequest<DjTrack[]>;
    const playlistsRequest = transaction.objectStore("playlists").getAll() as IDBRequest<Playlist[]>;
    const audioRequest = transaction.objectStore("audio").openCursor();
    const generated: BackupGenerated[] = [];
    const generatedValues: GeneratedValue[] = [];
    const blobs = new Map<string, Blob>();
    const walked = new Promise<void>((res, rej) => {
      audioRequest.onerror = () => rej(audioRequest.error ?? new Error("Audio storage could not be read."));
      audioRequest.onsuccess = () => {
        const cursor = audioRequest.result;
        if (!cursor) { res(); return; }
        const key = String(cursor.key);
        const value: unknown = cursor.value;
        if (key.startsWith("wave:")) {
          // Waveform caches are derived and rebuild when a track loads again.
        } else if (value instanceof Blob) {
          blobs.set(key, value);
        } else if (key.startsWith("generated:") && value && typeof value === "object") {
          const item = value as { id?: unknown; name?: unknown; updated?: unknown };
          if (typeof item.id === "string" && typeof item.name === "string") {
            const sample: BackupGenerated = { id: item.id, name: item.name };
            if (typeof item.updated === "number" && Number.isFinite(item.updated) && item.updated >= 0) sample.updated = item.updated;
            generated.push(sample);
            generatedValues.push({ key, value });
          }
        }
        cursor.continue();
      };
    });
    const [tracks, playlists] = await Promise.all([done(tracksRequest), done(playlistsRequest), walked]);
    await finished;
    return { tracks, playlists, generated, generatedValues, blobs };
  } finally { db.close(); }
}

function readSettings(): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    if (typeof localStorage === "undefined") return out;
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || !isBackupSettingKey(key)) continue;
      const value = localStorage.getItem(key);
      if (value !== null) out[key] = value;
    }
  } catch { /* settings stay as they are when storage is blocked */ }
  return out;
}

function applySettings(plan: RestorePlan) {
  const deletes = plan.settingsDelete;
  const puts = Object.entries(plan.settingsPut);
  const timePuts = Object.entries(plan.settingTimesPut ?? {});
  const timeDeletes = plan.settingTimesDelete ?? [];
  if (!deletes.length && !puts.length && !timePuts.length && !timeDeletes.length) return;
  try {
    for (const key of deletes) if (isBackupSettingKey(key)) localStorage.removeItem(key);
    for (const [key, value] of puts) if (isBackupSettingKey(key)) localStorage.setItem(key, value);
    if (timePuts.length || timeDeletes.length) {
      const times = readSettingTimes();
      for (const key of timeDeletes) delete times[key];
      for (const [key, time] of timePuts) if (isBackupSettingKey(key)) times[key] = time;
      writeSettingTimes(times);
    }
  } catch {
    throw new Error("Not enough room to restore settings. Free some space and try again.");
  }
}

export async function audioStats(): Promise<{ count: number; bytes: number }> {
  const library = await readLibrary();
  let bytes = 0;
  for (const blob of library.blobs.values()) bytes += blob.size;
  return { count: library.blobs.size, bytes };
}

export async function deviceFreeSpace(): Promise<SpaceReport> {
  try {
    const est = await navigator.storage?.estimate?.();
    return freeSpace(est?.usage ?? NaN, est?.quota ?? NaN);
  } catch {
    return freeSpace(NaN, NaN);
  }
}

export async function existingDevice(keys?: Iterable<string>): Promise<ExistingDevice> {
  const [songs, versions, library] = await Promise.all([readSongs(), readVersions(), readLibrary()]);
  const settings = readSettings();
  const audioFingerprints: Record<string, string> = {};
  if (keys) {
    const wanted = new Set(keys);
    for (const [key, blob] of library.blobs) {
      if (wanted.has(key)) audioFingerprints[key] = await fingerprintBlob(blob);
    }
  }
  return {
    songs: songs.songs,
    active: songs.active,
    versions: versions.map((v) => ({ song: v.song, at: v.at, json: v.json })),
    deleted: songs.deleted,
    tracks: library.tracks,
    playlists: library.playlists,
    generated: library.generated,
    audioKeys: [...library.blobs.keys()],
    audioFingerprints,
    settings,
    settingTimes: readSettingTimes(),
  };
}

export async function captureBackup(options: { includeAudio: boolean }, now = Date.now(), task: TaskOptions = {}): Promise<{ manifest: BackupManifest; files: Map<string, Blob> }> {
  throwIfCancelled(task.signal);
  task.onProgress?.({ done: 0, total: 1, label: "Collecting songs, library and settings..." });
  const [songs, allVersions, library] = await Promise.all([readSongs(), readVersions(), readLibrary()]);
  throwIfCancelled(task.signal);
  const settings = readSettings();
  const times = readSettingTimes();
  const settingTimes: Record<string, number> = {};
  for (const key of Object.keys(settings)) {
    const time = times[key];
    if (typeof time === "number" && Number.isFinite(time) && time > 0) settingTimes[key] = time;
  }
  const songIds = new Set(songs.songs.map((s) => s.id));
  const deleted = pruneDeleted(songs.deleted, now);
  const manifest: BackupManifest = {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    app: "OpenProd",
    createdAt: now,
    includesAudio: options.includeAudio,
    songs: songs.songs,
    active: songs.active,
    versions: allVersions.filter((v) => songIds.has(v.song)),
    deleted,
    tracks: library.tracks,
    playlists: library.playlists,
    generated: options.includeAudio ? library.generated : [],
    audio: [],
    settings,
    ...(Object.keys(settingTimes).length ? { settingTimes } : {}),
  };
  const files = new Map<string, Blob>();
  const ordered = options.includeAudio
    ? [...library.blobs.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    : [];
  const steps = Math.max(1, ordered.length);
  const nameFor = audioFilePlanner({ tracks: manifest.tracks, generated: manifest.generated, settings: manifest.settings });
  let index = 0;
  for (const [key, blob] of ordered) {
    throwIfCancelled(task.signal);
    const type = blob.type || "application/octet-stream";
    const file = nameFor(key, type);
    manifest.audio.push({ key, type, size: blob.size, file });
    files.set(key, blob);
    task.onProgress?.({ done: index + 1, total: steps, label: `Collecting audio file ${index + 1} of ${steps}...` });
    index++;
    if (index % 16 === 0) await yieldToPage();
  }
  throwIfCancelled(task.signal);
  task.onProgress?.({ done: steps, total: steps, label: "Backup details ready." });
  return { manifest: validateBackup(manifest), files };
}

// ---------- restore point and all-or-nothing restore ----------

export type RestorePointInfo = {
  createdAt: number;
  songCount: number;
  audioCount: number;
  audioBytes: number;
};

type SnapshotAudio = { key: string; type: string; size: number; blob: Blob };

type DeviceSnapshot = {
  createdAt: number;
  songs: BackupSong[];
  active: string;
  versions: BackupVersion[];
  deleted: BackupDeletedSong[];
  tracks: DjTrack[];
  playlists: Playlist[];
  generated: GeneratedValue[];
  audio: SnapshotAudio[];
  settings: Record<string, string>;
  settingTimes: Record<string, number>;
};

type RestorePlan = {
  songsPut: BackupSong[];
  songsDelete: string[];
  versionsPut: BackupVersion[];
  versionsDelete: string[];
  deletedPut: BackupDeletedSong[];
  deletedDelete: string[];
  tracksPut: DjTrack[];
  tracksDelete: string[];
  playlistsPut: Playlist[];
  playlistsDelete: string[];
  generatedPut: GeneratedValue[];
  generatedDelete: string[];
  audioPut: SnapshotAudio[];
  audioDelete: string[];
  settingsPut: Record<string, string>;
  settingsDelete: string[];
  settingTimesPut: Record<string, number>;
  settingTimesDelete: string[];
  active: string | null;
};

type PendingRecord = { createdAt: number; snapshot: DeviceSnapshot; plan: RestorePlan };
type UndoRecord = { createdAt: number; snapshot: DeviceSnapshot; plan: RestorePlan; info: RestorePointInfo };

const RESTORE_DB = "openprod-restore-points";

async function readPoint<T>(key: string): Promise<T | undefined> {
  const db = await openDb(RESTORE_DB, 1, upgradeRestore);
  try {
    return await done(db.transaction("points", "readonly").objectStore("points").get(key)) as T | undefined;
  } finally { db.close(); }
}

async function writePoint(key: string, value: unknown): Promise<void> {
  const db = await openDb(RESTORE_DB, 1, upgradeRestore);
  try {
    await writeTx(db, ["points"], (transaction) => {
      transaction.objectStore("points").put(value, key);
    });
  } finally { db.close(); }
}

async function deletePoint(key: string): Promise<void> {
  const db = await openDb(RESTORE_DB, 1, upgradeRestore);
  try {
    await writeTx(db, ["points"], (transaction) => {
      transaction.objectStore("points").delete(key);
    });
  } finally { db.close(); }
}

async function promotePending(now = Date.now()): Promise<void> {
  const db = await openDb(RESTORE_DB, 1, upgradeRestore);
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction("points", "readwrite");
      const store = transaction.objectStore("points");
      let failed = false;
      const request = store.get("pending");
      request.onerror = () => { /* the transaction aborts */ };
      request.onsuccess = () => {
        try {
          const pending = request.result as PendingRecord | undefined;
          if (!pending) return;
          const info: RestorePointInfo = { ...snapshotInfo(pending.snapshot), createdAt: now };
          const point: UndoRecord = { createdAt: now, snapshot: pending.snapshot, plan: pending.plan, info };
          store.put(point, "undo");
          store.put(info, "info");
          store.delete("pending");
        } catch (e) {
          failed = true;
          try { transaction.abort(); } catch { /* already ended */ }
          reject(e);
        }
      };
      transaction.oncomplete = () => { if (!failed) resolve(); };
      transaction.onabort = transaction.onerror = () => {
        if (!failed) reject(transaction.error ?? new Error("The restore point could not be saved."));
      };
    });
  } finally { db.close(); }
}

async function clearRestorePoints(): Promise<void> {
  const db = await openDb(RESTORE_DB, 1, upgradeRestore);
  try {
    await writeTx(db, ["points"], (transaction) => {
      const store = transaction.objectStore("points");
      store.delete("undo");
      store.delete("info");
      store.delete("pending");
    });
  } finally { db.close(); }
}

function snapshotInfo(snapshot: DeviceSnapshot): RestorePointInfo {
  let audioBytes = 0;
  for (const item of snapshot.audio) audioBytes += item.size;
  return { createdAt: Date.now(), songCount: snapshot.songs.length, audioCount: snapshot.audio.length, audioBytes };
}

function emptyPlan(): RestorePlan {
  return {
    songsPut: [], songsDelete: [], versionsPut: [], versionsDelete: [],
    deletedPut: [], deletedDelete: [], tracksPut: [], tracksDelete: [],
    playlistsPut: [], playlistsDelete: [], generatedPut: [], generatedDelete: [],
    audioPut: [], audioDelete: [], settingsPut: {}, settingsDelete: [], settingTimesPut: {}, settingTimesDelete: [], active: null,
  };
}

function planHasChanges(plan: RestorePlan): boolean {
  return plan.songsPut.length > 0 || plan.songsDelete.length > 0 ||
    plan.versionsPut.length > 0 || plan.versionsDelete.length > 0 ||
    plan.deletedPut.length > 0 || plan.deletedDelete.length > 0 ||
    plan.tracksPut.length > 0 || plan.tracksDelete.length > 0 ||
    plan.playlistsPut.length > 0 || plan.playlistsDelete.length > 0 ||
    plan.generatedPut.length > 0 || plan.generatedDelete.length > 0 ||
    plan.audioPut.length > 0 || plan.audioDelete.length > 0 ||
    Object.keys(plan.settingsPut).length > 0 || plan.settingsDelete.length > 0 ||
    Object.keys(plan.settingTimesPut ?? {}).length > 0 || (plan.settingTimesDelete ?? []).length > 0 ||
    plan.active !== null;
}

const versionKey = (version: { song: string; at: number; json: string }) =>
  `${version.song}\u0000${version.at}\u0000${version.json}`;

async function captureSnapshot(now = Date.now()): Promise<DeviceSnapshot> {
  const [songs, versions, library] = await Promise.all([readSongs(), readVersions(), readLibrary()]);
  const audio: SnapshotAudio[] = [...library.blobs.entries()].map(([key, blob]) => ({
    key,
    type: blob.type || "application/octet-stream",
    size: blob.size,
    blob,
  }));
  return {
    createdAt: now,
    songs: songs.songs,
    active: songs.active,
    versions,
    deleted: songs.deleted,
    tracks: library.tracks,
    playlists: library.playlists,
    generated: library.generatedValues,
    audio,
    settings: readSettings(),
    settingTimes: readSettingTimes(),
  };
}

function snapshotExisting(snapshot: DeviceSnapshot, audioFingerprints: Record<string, string> = {}): ExistingDevice {
  const generated: BackupGenerated[] = [];
  for (const item of snapshot.generated) {
    const value = item.value as { id?: unknown; name?: unknown; updated?: unknown } | null;
    if (value && typeof value === "object" && typeof value.id === "string" && typeof value.name === "string") {
      const sample: BackupGenerated = { id: value.id, name: value.name };
      if (typeof value.updated === "number" && Number.isFinite(value.updated) && value.updated >= 0) sample.updated = value.updated;
      generated.push(sample);
    }
  }
  return {
    songs: snapshot.songs,
    active: snapshot.active,
    versions: snapshot.versions.map((v) => ({ song: v.song, at: v.at, json: v.json })),
    deleted: snapshot.deleted,
    tracks: snapshot.tracks,
    playlists: snapshot.playlists,
    generated,
    audioKeys: snapshot.audio.map((item) => item.key),
    audioFingerprints,
    settings: snapshot.settings,
    settingTimes: snapshot.settingTimes ?? {},
  };
}

function backupPlan(manifest: BackupManifest, files: Map<string, Uint8Array | Blob>, preview: RestorePreview): RestorePlan {
  const plan = emptyPlan();
  const songs = new Map(manifest.songs.map((song) => [song.id, song]));
  for (const change of [...preview.songs.add, ...preview.songs.replace]) {
    const song = songs.get(change.id);
    if (song) plan.songsPut.push(song);
  }
  plan.versionsPut.push(...preview.versionsToAdd);
  plan.deletedPut.push(...preview.deleted.add, ...preview.deleted.replace);
  plan.tracksPut.push(...preview.tracks.add, ...preview.tracks.replace);
  plan.playlistsPut.push(...preview.playlists.add, ...preview.playlists.replace);
  for (const item of [...preview.generated.add, ...preview.generated.replace]) {
    const value: { id: string; name: string; updated?: number } = { id: item.id, name: item.name };
    if (item.updated !== undefined) value.updated = item.updated;
    plan.generatedPut.push({ key: "generated:" + item.id, value });
  }
  for (const item of [...preview.audio.add, ...preview.audio.replace]) {
    const data = files.get(item.key);
    const size = data instanceof Blob ? data.size : data?.length ?? -1;
    if (!data || size !== item.size) throw new UserError(ERROR_GUIDES.backupIncomplete);
    const blob = data instanceof Blob ? data.slice(0, data.size, item.type) : new Blob([new Uint8Array(data)], { type: item.type });
    plan.audioPut.push({ key: item.key, type: item.type, size: item.size, blob });
  }
  for (const item of [...preview.settings.add, ...preview.settings.replace]) {
    plan.settingsPut[item.key] = manifest.settings[item.key];
    plan.settingTimesPut[item.key] = manifest.settingTimes?.[item.key] ?? manifest.createdAt;
  }
  plan.active = preview.activeChanged ? preview.nextActive : null;
  return plan;
}

// Lists the changes that undo one plan, using the state saved before that plan ran.
// Only items the plan touched are reverted, so other work stays as it is.
function inversePlan(snapshot: DeviceSnapshot, plan: RestorePlan): RestorePlan {
  const inverse = emptyPlan();
  inverse.active = plan.active === null ? null : snapshot.active;

  const snapshotSongs = new Map(snapshot.songs.map((item) => [item.id, item]));
  for (const id of new Set([...plan.songsPut.map((item) => item.id), ...plan.songsDelete])) {
    const old = snapshotSongs.get(id);
    if (old) inverse.songsPut.push(old); else inverse.songsDelete.push(id);
  }

  const snapshotDeleted = new Map(snapshot.deleted.map((item) => [item.id, item]));
  for (const id of new Set([...plan.deletedPut.map((item) => item.id), ...plan.deletedDelete])) {
    const old = snapshotDeleted.get(id);
    if (old) inverse.deletedPut.push(old); else inverse.deletedDelete.push(id);
  }

  const snapshotVersions = new Map(snapshot.versions.map((item) => [versionKey(item), item]));
  for (const key of new Set([...plan.versionsPut.map(versionKey), ...plan.versionsDelete])) {
    const old = snapshotVersions.get(key);
    if (old) inverse.versionsPut.push(old); else inverse.versionsDelete.push(key);
  }

  const snapshotTracks = new Map(snapshot.tracks.map((item) => [item.id, item]));
  for (const id of new Set([...plan.tracksPut.map((item) => item.id), ...plan.tracksDelete])) {
    const old = snapshotTracks.get(id);
    if (old) inverse.tracksPut.push(old); else inverse.tracksDelete.push(id);
  }

  const snapshotPlaylists = new Map(snapshot.playlists.map((item) => [item.id, item]));
  for (const id of new Set([...plan.playlistsPut.map((item) => item.id), ...plan.playlistsDelete])) {
    const old = snapshotPlaylists.get(id);
    if (old) inverse.playlistsPut.push(old); else inverse.playlistsDelete.push(id);
  }

  const snapshotGenerated = new Map(snapshot.generated.map((item) => [item.key, item.value]));
  for (const key of new Set([...plan.generatedPut.map((item) => item.key), ...plan.generatedDelete])) {
    if (snapshotGenerated.has(key)) inverse.generatedPut.push({ key, value: snapshotGenerated.get(key) });
    else inverse.generatedDelete.push(key);
  }

  const snapshotAudio = new Map(snapshot.audio.map((item) => [item.key, item]));
  for (const key of new Set([...plan.audioPut.map((item) => item.key), ...plan.audioDelete])) {
    const old = snapshotAudio.get(key);
    if (old) inverse.audioPut.push(old); else inverse.audioDelete.push(key);
  }

  for (const key of new Set([...Object.keys(plan.settingsPut), ...plan.settingsDelete])) {
    if (Object.prototype.hasOwnProperty.call(snapshot.settings, key)) {
      inverse.settingsPut[key] = snapshot.settings[key];
      const time = snapshot.settingTimes?.[key];
      if (typeof time === "number" && Number.isFinite(time) && time > 0) inverse.settingTimesPut[key] = time;
      else inverse.settingTimesDelete.push(key);
    } else {
      inverse.settingsDelete.push(key);
      inverse.settingTimesDelete.push(key);
    }
  }
  return inverse;
}

async function applySongs(plan: RestorePlan) {
  if (!plan.songsPut.length && !plan.songsDelete.length && !plan.deletedPut.length && !plan.deletedDelete.length && plan.active === null) return;
  const db = await openDb("openprod-songs", 2, upgradeSongs);
  try {
    await writeTx(db, ["songs", "meta", "bin"], (transaction) => {
      const songs = transaction.objectStore("songs");
      for (const id of plan.songsDelete) songs.delete(id);
      for (const song of plan.songsPut) songs.put(song);
      if (plan.active !== null) {
        const meta = transaction.objectStore("meta");
        if (plan.active) meta.put(plan.active, "active"); else meta.delete("active");
      }
      const bin = transaction.objectStore("bin");
      for (const id of plan.deletedDelete) bin.delete(id);
      for (const item of plan.deletedPut) bin.put(item);
    });
  } finally { db.close(); }
}

async function applyHistory(plan: RestorePlan) {
  const deleteKeys = new Set(plan.versionsDelete);
  const puts = new Map<string, BackupVersion>();
  for (const version of plan.versionsPut) puts.set(versionKey(version), version);
  if (!deleteKeys.size && !puts.size) return;
  const db = await openDb("openprod-history", 1, upgradeHistory);
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction("versions", "readwrite");
      const store = transaction.objectStore("versions");
      let failed = false;
      try {
        const request = store.getAll();
        request.onerror = () => { /* the transaction aborts */ };
        request.onsuccess = () => {
          try {
            const rows = request.result as Array<BackupVersion & { id?: number }>;
            const have = new Set<string>();
            for (const row of rows) {
              const key = versionKey(row);
              if (deleteKeys.has(key)) {
                if (row.id !== undefined) store.delete(row.id);
              } else {
                have.add(key);
              }
            }
            for (const [key, version] of puts) {
              if (have.has(key)) continue;
              store.add({ song: version.song, at: version.at, name: version.name, manual: version.manual, json: version.json });
              have.add(key);
            }
          } catch (e) {
            failed = true;
            try { transaction.abort(); } catch { /* already ended */ }
            reject(e);
          }
        };
      } catch (e) {
        failed = true;
        try { transaction.abort(); } catch { /* already ended */ }
        reject(e);
      }
      transaction.oncomplete = () => { if (!failed) resolve(); };
      transaction.onabort = transaction.onerror = () => {
        if (!failed) reject(transaction.error ?? new Error("Earlier versions could not be restored."));
      };
    });
  } finally { db.close(); }
}

async function applyLibrary(plan: RestorePlan, hooks?: TaskOptions) {
  const hasMeta = plan.tracksPut.length > 0 || plan.tracksDelete.length > 0 ||
    plan.playlistsPut.length > 0 || plan.playlistsDelete.length > 0 ||
    plan.generatedPut.length > 0 || plan.generatedDelete.length > 0 ||
    plan.audioDelete.length > 0 || (!hooks && plan.audioPut.length > 0);
  if (!hasMeta && !plan.audioPut.length) return;
  const db = await openDb("openprod-library", 2, upgradeLibrary);
  try {
    if (hasMeta) {
      await writeTx(db, ["tracks", "playlists", "audio"], (transaction) => {
        const tracks = transaction.objectStore("tracks");
        for (const id of plan.tracksDelete) tracks.delete(id);
        for (const track of plan.tracksPut) tracks.put(track);
        const playlists = transaction.objectStore("playlists");
        for (const id of plan.playlistsDelete) playlists.delete(id);
        for (const playlist of plan.playlistsPut) playlists.put(playlist);
        const audio = transaction.objectStore("audio");
        for (const key of plan.generatedDelete) audio.delete(key);
        for (const item of plan.generatedPut) audio.put(item.value, item.key);
        for (const key of plan.audioDelete) {
          audio.delete(key);
          audio.delete("wave:" + key);
        }
        if (!hooks) {
          for (const item of plan.audioPut) {
            audio.delete("wave:" + item.key);
            audio.put(item.blob, item.key);
          }
        }
      });
    }
    if (hooks && plan.audioPut.length) {
      const total = plan.audioPut.length;
      for (let i = 0; i < total; i++) {
        throwIfCancelled(hooks.signal);
        const item = plan.audioPut[i];
        await writeTx(db, ["audio"], (transaction) => {
          const audio = transaction.objectStore("audio");
          audio.delete("wave:" + item.key);
          audio.put(item.blob, item.key);
        });
        throwIfCancelled(hooks.signal);
        hooks.onProgress?.({ done: i + 1, total: total + 1, label: `Restoring audio file ${i + 1} of ${total}...` });
        await yieldToPage();
        throwIfCancelled(hooks.signal);
      }
    }
  } finally { db.close(); }
}

async function applyPlan(plan: RestorePlan, hooks?: TaskOptions): Promise<void> {
  if (hooks) {
    throwIfCancelled(hooks.signal);
    hooks.onProgress?.({ done: 0, total: plan.audioPut.length + 1, label: "Writing settings and library..." });
  }
  applySettings(plan);
  await applySongs(plan);
  if (hooks) throwIfCancelled(hooks.signal);
  await applyHistory(plan);
  if (hooks) throwIfCancelled(hooks.signal);
  await applyLibrary(plan, hooks);
}

// Deletes audio that the target state does not have before writing, to free space for a rollback or undo.
async function freeAudio(plan: RestorePlan): Promise<void> {
  if (!plan.audioDelete.length) return;
  const db = await openDb("openprod-library", 2, upgradeLibrary);
  try {
    await writeTx(db, ["audio"], (transaction) => {
      const audio = transaction.objectStore("audio");
      for (const key of plan.audioDelete) {
        audio.delete(key);
        audio.delete("wave:" + key);
      }
    });
  } finally { db.close(); }
}

type JournalKind = "restore" | "undo";

async function applyWithJournal(plan: RestorePlan, snapshot: DeviceSnapshot, finish: () => Promise<void>, kind: JournalKind, hooks?: TaskOptions): Promise<void> {
  const incomplete = kind === "undo" ? ERROR_GUIDES.backupUndoIncomplete : ERROR_GUIDES.backupRestoreIncomplete;
  const unchanged = kind === "undo" ? ERROR_GUIDES.backupUndoUnchanged : ERROR_GUIDES.backupRestoreUnchanged;
  let pending: PendingRecord | undefined;
  try {
    pending = await readPoint<PendingRecord>("pending");
  } catch (e) {
    throw new UserError(unchanged, e);
  }
  if (pending) throw new UserError(incomplete);
  try {
    await writePoint("pending", { createdAt: Date.now(), snapshot, plan } satisfies PendingRecord);
  } catch (e) {
    throw new UserError(kind === "undo" ? ERROR_GUIDES.backupUndoUnchanged : ERROR_GUIDES.backupRestorePoint, e);
  }
  try {
    await freeAudio(plan);
    await applyPlan(plan, hooks);
    if (hooks) throwIfCancelled(hooks.signal);
    await finish();
  } catch (e) {
    try {
      const rollback = inversePlan(snapshot, plan);
      await freeAudio(rollback);
      await applyPlan(rollback);
      await deletePoint("pending");
    } catch (rollbackError) {
      throw new UserError(incomplete, rollbackError);
    }
    if (isCancelled(e)) throw e;
    throw new UserError(unchanged, e);
  }
}

export async function restorePointInfo(): Promise<RestorePointInfo | null> {
  try {
    const info = await readPoint<RestorePointInfo>("info");
    return info && typeof info.createdAt === "number" ? info : null;
  } catch {
    return null;
  }
}

// Runs before the studio loads the library. An interrupted restore is rolled back from its pending record.
export async function recoverInterruptedRestore(): Promise<boolean> {
  let pending: PendingRecord | undefined;
  try {
    pending = await readPoint<PendingRecord>("pending");
  } catch (e) {
    throw new UserError(ERROR_GUIDES.backupRestoreIncomplete, e);
  }
  if (!pending) return false;
  try {
    const rollback = inversePlan(pending.snapshot, pending.plan);
    await freeAudio(rollback);
    await applyPlan(rollback);
    await deletePoint("pending");
    return true;
  } catch (e) {
    throw new UserError(ERROR_GUIDES.backupRestoreIncomplete, e);
  }
}

export async function undoRestore(): Promise<void> {
  const undo = await readPoint<UndoRecord>("undo");
  if (!undo) throw new UserError(ERROR_GUIDES.backupUndoMissing);
  const snapshot = await captureSnapshot();
  const plan = inversePlan(undo.snapshot, undo.plan);
  if (!planHasChanges(plan)) {
    await clearRestorePoints();
    return;
  }
  await applyWithJournal(plan, snapshot, clearRestorePoints, "undo");
}

export async function applyBackup(
  manifest: BackupManifest,
  files: Map<string, Uint8Array | Blob>,
  choice: RestoreChoice,
  task: TaskOptions = {},
): Promise<RestorePreview> {
  throwIfCancelled(task.signal);
  const snapshot = await captureSnapshot();
  throwIfCancelled(task.signal);
  const audioFingerprints: Record<string, string> = {};
  const wanted = new Set(manifest.audio.filter((item) => item.fingerprint).map((item) => item.key));
  if (wanted.size) {
    const blobs = new Map(snapshot.audio.map((item) => [item.key, item.blob]));
    for (const key of wanted) {
      const blob = blobs.get(key);
      if (!blob) continue;
      audioFingerprints[key] = await fingerprintBlob(blob, { signal: task.signal });
    }
  }
  throwIfCancelled(task.signal);
  const existing = snapshotExisting(snapshot, audioFingerprints);
  const preview = restorePreview(manifest, existing, choice);
  if (!snapshotExistingHasChanges(preview)) return preview;
  const plan = backupPlan(manifest, files, preview);
  if (!planHasChanges(plan)) return preview;
  const total = plan.audioPut.length + 1;
  task.onProgress?.({ done: 0, total, label: "Saving a restore point..." });
  await applyWithJournal(plan, snapshot, async () => { await promotePending(); }, "restore", task);
  task.onProgress?.({ done: total, total, label: "Restore complete." });
  return preview;
}

function snapshotExistingHasChanges(preview: RestorePreview): boolean {
  return preview.songs.add.length > 0 || preview.songs.replace.length > 0 ||
    preview.versionsToAdd.length > 0 || preview.deleted.add.length > 0 || preview.deleted.replace.length > 0 ||
    preview.tracks.add.length > 0 || preview.tracks.replace.length > 0 ||
    preview.playlists.add.length > 0 || preview.playlists.replace.length > 0 ||
    preview.generated.add.length > 0 || preview.generated.replace.length > 0 ||
    preview.audio.add.length > 0 || preview.audio.replace.length > 0 ||
    preview.settings.add.length > 0 || preview.settings.replace.length > 0 ||
    preview.activeChanged;
}
