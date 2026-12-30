import type { DjTrack, Playlist } from "../dj/library.ts";
import {
  BACKUP_FORMAT, BACKUP_VERSION, isBackupSettingKey, restorePreview, validateBackup,
  type BackupAudio, type BackupDeletedSong, type BackupGenerated, type BackupManifest, type BackupSong, type BackupVersion,
  type ExistingDevice, type RestoreChoice, type RestorePreview,
} from "./backup.ts";
import { pruneDeleted } from "./recently-deleted.ts";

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

type LibraryContents = {
  tracks: DjTrack[];
  playlists: Playlist[];
  generated: BackupGenerated[];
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
          const item = value as { id?: unknown; name?: unknown };
          if (typeof item.id === "string" && typeof item.name === "string") generated.push({ id: item.id, name: item.name });
        }
        cursor.continue();
      };
    });
    const [tracks, playlists] = await Promise.all([done(tracksRequest), done(playlistsRequest), walked]);
    await finished;
    return { tracks, playlists, generated, blobs };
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

function writeSettings(settings: Record<string, string>) {
  try {
    for (const [key, value] of Object.entries(settings)) {
      if (isBackupSettingKey(key)) localStorage.setItem(key, value);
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

export async function existingDevice(): Promise<ExistingDevice> {
  const [songs, versions, library] = await Promise.all([readSongs(), readVersions(), readLibrary()]);
  const settings = readSettings();
  return {
    songs: songs.songs,
    active: songs.active,
    versions: versions.map((v) => ({ song: v.song, at: v.at, json: v.json })),
    deleted: songs.deleted,
    tracks: library.tracks,
    playlists: library.playlists,
    generated: library.generated,
    audioKeys: [...library.blobs.keys()],
    settings,
  };
}

export async function captureBackup(options: { includeAudio: boolean }, now = Date.now()): Promise<{ manifest: BackupManifest; files: Map<string, Uint8Array> }> {
  const [songs, allVersions, library] = await Promise.all([readSongs(), readVersions(), readLibrary()]);
  const settings = readSettings();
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
  };
  const files = new Map<string, Uint8Array>();
  if (options.includeAudio) {
    const ordered = [...library.blobs.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    let index = 0;
    for (const [key, blob] of ordered) {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const file = `audio/${String(++index).padStart(4, "0")}.bin`;
      manifest.audio.push({ key, type: blob.type || "application/octet-stream", size: bytes.length, file });
      files.set(key, bytes);
    }
  }
  return { manifest: validateBackup(manifest), files };
}

export async function applyBackup(manifest: BackupManifest, files: Map<string, Uint8Array>, choice: RestoreChoice): Promise<RestorePreview> {
  const existing = await existingDevice();
  const preview = restorePreview(manifest, existing, choice);
  const audioChanges: BackupAudio[] = [...preview.audio.add, ...preview.audio.replace];
  for (const item of audioChanges) {
    const bytes = files.get(item.key);
    if (!bytes || bytes.length !== item.size) throw new Error("This backup is incomplete: an audio file is missing.");
  }
  const settingKeys = [...preview.settings.add, ...preview.settings.replace].map((s) => s.key);
  if (settingKeys.length) {
    const settings: Record<string, string> = {};
    for (const key of settingKeys) settings[key] = manifest.settings[key];
    writeSettings(settings);
  }

  const rows = [...preview.songs.add, ...preview.songs.replace];
  if (rows.length || preview.activeChanged) {
    const byId = new Map(manifest.songs.map((s) => [s.id, s]));
    const db = await openDb("openprod-songs", 2, upgradeSongs);
    try {
      const transaction = db.transaction(["songs", "meta"], "readwrite");
      const finished = completed(transaction);
      const songs = transaction.objectStore("songs");
      for (const row of rows) {
        const song = byId.get(row.id);
        if (song) songs.put(song);
      }
      if (preview.activeChanged && preview.nextActive) transaction.objectStore("meta").put(preview.nextActive, "active");
      await finished;
    } finally { db.close(); }
  }

  const deletedRows = [...preview.deleted.add, ...preview.deleted.replace];
  if (deletedRows.length) {
    const db = await openDb("openprod-songs", 2, upgradeSongs);
    try {
      const transaction = db.transaction("bin", "readwrite");
      const finished = completed(transaction);
      const bin = transaction.objectStore("bin");
      for (const item of deletedRows) bin.put(item);
      await finished;
    } finally { db.close(); }
  }

  if (preview.versionsToAdd.length) {
    const db = await openDb("openprod-history", 1, upgradeHistory);
    try {
      const transaction = db.transaction("versions", "readwrite");
      const finished = completed(transaction);
      const store = transaction.objectStore("versions");
      for (const version of preview.versionsToAdd) {
        store.add({ song: version.song, at: version.at, name: version.name, manual: version.manual, json: version.json });
      }
      await finished;
    } finally { db.close(); }
  }

  const tracks = [...preview.tracks.add, ...preview.tracks.replace];
  const playlists = [...preview.playlists.add, ...preview.playlists.replace];
  const generated = [...preview.generated.add, ...preview.generated.replace];
  if (tracks.length || playlists.length || generated.length || audioChanges.length) {
    const db = await openDb("openprod-library", 2, upgradeLibrary);
    try {
      const transaction = db.transaction(["tracks", "playlists", "audio"], "readwrite");
      const finished = completed(transaction);
      const trackStore = transaction.objectStore("tracks");
      const playlistStore = transaction.objectStore("playlists");
      const audioStore = transaction.objectStore("audio");
      for (const track of tracks) trackStore.put(track);
      for (const playlist of playlists) playlistStore.put(playlist);
      for (const item of generated) audioStore.put({ id: item.id, name: item.name }, "generated:" + item.id);
      const trackIds = new Set(manifest.tracks.map((t) => t.id));
      for (const item of audioChanges) {
        const bytes = files.get(item.key)!;
        audioStore.put(new Blob([new Uint8Array(bytes)], { type: item.type }), item.key);
        if (trackIds.has(item.key)) audioStore.delete("wave:" + item.key);
      }
      await finished;
    } finally { db.close(); }
  }
  return preview;
}
