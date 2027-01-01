import { parseProject } from "./songs.ts";
import { decryptBackup, isEncryptedBackup } from "./backup-crypto.ts";
import { throwIfCancelled, yieldToPage, type TaskOptions } from "./task.ts";
import { readZipDirectory, readZipEntry, unzip, zip, zipStoredEntries, type ZipEntry, type ZipSource } from "./zip.ts";
import type { DjTrack, Playlist } from "../dj/library.ts";
import type { DeletedSong, DeletedVersion } from "./recently-deleted.ts";

// A full device backup is a zip with one manifest and optional audio files.
// Restore plans are pure: they compare the backup with what is on this device and list every add or replace.
export const BACKUP_FORMAT = "openprod-backup";
export const BACKUP_VERSION = 1;
export const BACKUP_EXTENSION = ".openprod-backup";
export const BACKUP_FINGERPRINT_FILE = "backup.fingerprint";
export const FINGERPRINT_LENGTH = 16;
const FINGERPRINT_CHUNK = 4 * 1024 * 1024;
const FINGERPRINT_HEX = /^[0-9a-f]{16}$/;

export class BackupDamagedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BackupDamagedError";
  }
}

// A short SHA-256 fingerprint over 4 MiB chunks, chained so large audio stays out of memory.
// The same rule runs in the app and in the command line verify command.
async function chainChunk(state: Uint8Array, chunk: Uint8Array): Promise<Uint8Array> {
  const input = new Uint8Array(state.length + chunk.length);
  input.set(state, 0);
  input.set(chunk, state.length);
  return new Uint8Array(await crypto.subtle.digest("SHA-256", input as BufferSource));
}

function fingerprintHex(state: Uint8Array): string {
  let out = "";
  for (let i = 0; i < 8; i++) out += state[i].toString(16).padStart(2, "0");
  return out;
}

export async function fingerprintBytes(bytes: Uint8Array, options: TaskOptions = {}): Promise<string> {
  throwIfCancelled(options.signal);
  let state: Uint8Array = new Uint8Array(32);
  if (bytes.length === 0) state = await chainChunk(state, new Uint8Array(0));
  for (let at = 0; at < bytes.length; at += FINGERPRINT_CHUNK) {
    throwIfCancelled(options.signal);
    state = await chainChunk(state, bytes.subarray(at, Math.min(bytes.length, at + FINGERPRINT_CHUNK)));
  }
  throwIfCancelled(options.signal);
  return fingerprintHex(state);
}

export async function fingerprintBlob(blob: Blob, options: TaskOptions = {}): Promise<string> {
  throwIfCancelled(options.signal);
  let state: Uint8Array = new Uint8Array(32);
  if (blob.size === 0) state = await chainChunk(state, new Uint8Array(0));
  for (let at = 0; at < blob.size; at += FINGERPRINT_CHUNK) {
    throwIfCancelled(options.signal);
    const end = Math.min(blob.size, at + FINGERPRINT_CHUNK);
    const chunk = new Uint8Array(await blob.slice(at, end).arrayBuffer());
    throwIfCancelled(options.signal);
    state = await chainChunk(state, chunk);
  }
  return fingerprintHex(state);
}

export type BackupSong = { id: string; name: string; updated: number; manual: boolean; json: string };
export type BackupVersion = { song: string; at: number; name: string; manual: boolean; json: string };
export type BackupDeletedVersion = DeletedVersion;
export type BackupDeletedSong = DeletedSong;
export type BackupGenerated = { id: string; name: string; updated?: number };
export type BackupAudio = { key: string; type: string; size: number; file: string; fingerprint?: string };

export type BackupManifest = {
  format: string;
  version: number;
  app: string;
  createdAt: number;
  includesAudio: boolean;
  songs: BackupSong[];
  active: string;
  versions: BackupVersion[];
  deleted: BackupDeletedSong[];
  tracks: DjTrack[];
  playlists: Playlist[];
  generated: BackupGenerated[];
  audio: BackupAudio[];
  settings: Record<string, string>;
  settingTimes?: Record<string, number>;
};

export type BackupFile = {
  manifest: BackupManifest;
  files: Map<string, Uint8Array | Blob>;
  verification?: { manifest: boolean; audio: number };
};

export type BackupVerifyResult = {
  encrypted: boolean;
  songs: number;
  versions: number;
  deleted: number;
  tracks: number;
  playlists: number;
  audioFiles: number;
  audioBytes: number;
  fingerprints: number;
  manifestFingerprint: boolean;
};

export type VerifyBackupOptions = TaskOptions & { password?: string };

// Local settings that belong to the user's work and preferences. Plugin trust and held-code approvals are
// deliberately left out: those are safety approvals and must be given again on another browser.
export const SETTING_KEYS = [
  "openprod-theme",
  "openprod-a11y",
  "openprod-layout",
  "openprod-workspaces",
  "openprod-shortcuts",
  "openprod-roll",
  "openprod-recording",
  "openprod-viz",
  "openprod-recipes-v1",
  "openprod-midi-map",
  "openprod-output",
  "openprod-dj-out",
  "openprod-plugins",
  "openprod-music-folder",
  "openprod-decks",
  "openprod-autosync",
  "openprod-mode",
  "openprod-export-format",
  "openprod-keys",
  "openprod-snap",
  "openprod-my-name",
  "openprod-join-far",
  "openprod-detail-h",
  "openprod-detail-w",
  "openprod-browser",
  "openprod-patches-v1",
  "openprod-user-samples",
];

export const SETTING_LABELS: Record<string, string> = {
  "openprod-theme": "Theme",
  "openprod-a11y": "Accessibility",
  "openprod-layout": "Layout",
  "openprod-workspaces": "Workspaces",
  "openprod-shortcuts": "Shortcuts",
  "openprod-roll": "Note editor",
  "openprod-recording": "Recording",
  "openprod-viz": "Visualizer",
  "openprod-recipes-v1": "Generated genres",
  "openprod-midi-map": "MIDI mapping",
  "openprod-output": "Audio output",
  "openprod-dj-out": "DJ outputs",
  "openprod-plugins": "Recent plugins",
  "openprod-music-folder": "DJ music folder",
  "openprod-decks": "DJ deck count",
  "openprod-autosync": "DJ auto sync",
  "openprod-mode": "Simple mode",
  "openprod-export-format": "Audio export format",
  "openprod-keys": "On-screen keys",
  "openprod-snap": "Timeline snap",
  "openprod-my-name": "Your name",
  "openprod-join-far": "Join setting",
  "openprod-detail-h": "Panel height",
  "openprod-detail-w": "Panel width",
  "openprod-browser": "Sound browser",
  "openprod-patches-v1": "Saved patches",
  "openprod-user-samples": "Your samples",
};

const VIEW_PREFIX = "openprod-view-";

export function isBackupSettingKey(key: string): boolean {
  if (SETTING_KEYS.includes(key)) return true;
  return key.startsWith(VIEW_PREFIX) && key.length > VIEW_PREFIX.length && key.length <= 200;
}

export function settingLabel(key: string, manifest?: BackupManifest): string {
  if (SETTING_LABELS[key]) return SETTING_LABELS[key];
  if (key.startsWith(VIEW_PREFIX)) {
    const id = key.slice(VIEW_PREFIX.length);
    const song = manifest?.songs.find((s) => s.id === id) ?? manifest?.deleted?.find((s) => s.id === id);
    return `Song view: ${song?.name ?? id}`;
  }
  return key;
}

function fail(message: string): never {
  throw new Error(message);
}

function isRecord(x: unknown): x is Record<string, unknown> {
  return x !== null && typeof x === "object" && !Array.isArray(x);
}

function text(x: unknown, message: string, max = 500): string {
  if (typeof x !== "string" || !x.trim() || x.length > max) fail(message);
  return x;
}

function finite(x: unknown, message: string, min = 0): number {
  if (typeof x !== "number" || !Number.isFinite(x) || x < min) fail(message);
  return x;
}

function projectJson(x: unknown): string {
  if (typeof x !== "string") fail("A song in this backup cannot be read.");
  try {
    parseProject(x);
  } catch {
    fail("A song in this backup cannot be read.");
  }
  return x;
}

// Checks every field the app will write back. Unknown settings are dropped, never restored.
export function validateBackup(raw: unknown): BackupManifest {
  if (!isRecord(raw)) fail("This is not an OpenProd backup file.");
  if (raw.format !== BACKUP_FORMAT) fail("This is not an OpenProd backup file.");
  if (raw.version !== BACKUP_VERSION) fail("This backup was made by a different OpenProd version.");
  const app = typeof raw.app === "string" ? raw.app : "OpenProd";
  const createdAt = finite(raw.createdAt, "This backup is missing its date.");
  if (typeof raw.includesAudio !== "boolean") fail("This backup is missing its audio choice.");
  const includesAudio = raw.includesAudio;
  if (!Array.isArray(raw.songs) || !Array.isArray(raw.versions) || !Array.isArray(raw.tracks) ||
      !Array.isArray(raw.playlists) || !Array.isArray(raw.generated) || !Array.isArray(raw.audio) ||
      !isRecord(raw.settings)) fail("This backup is damaged or incomplete.");
  if (typeof raw.active !== "string") fail("This backup has no active song setting.");
  if (raw.deleted !== undefined && !Array.isArray(raw.deleted)) fail("Recently deleted songs in this backup cannot be read.");

  const songIds = new Set<string>();
  const songs: BackupSong[] = raw.songs.map((item) => {
    if (!isRecord(item)) fail("A song in this backup cannot be read.");
    const id = text(item.id, "A song in this backup has no ID.", 200);
    if (songIds.has(id)) fail("This backup has duplicate songs.");
    songIds.add(id);
    return {
      id,
      name: typeof item.name === "string" ? item.name : "",
      updated: finite(item.updated, "A song in this backup has no save time."),
      manual: Boolean(item.manual),
      json: projectJson(item.json),
    };
  });

  const versions: BackupVersion[] = raw.versions.map((item) => {
    if (!isRecord(item)) fail("An earlier version in this backup cannot be read.");
    return {
      song: text(item.song, "An earlier version in this backup has no song.", 200),
      at: finite(item.at, "An earlier version in this backup has no time."),
      name: typeof item.name === "string" ? item.name : "",
      manual: Boolean(item.manual),
      json: projectJson(item.json),
    };
  });

  const deletedIds = new Set<string>();
  const deleted: BackupDeletedSong[] = (raw.deleted === undefined ? [] : raw.deleted).map((item) => {
    if (!isRecord(item)) fail("A deleted song in this backup cannot be read.");
    const id = text(item.id, "A deleted song in this backup has no ID.", 200);
    if (deletedIds.has(id)) fail("This backup has duplicate deleted songs.");
    deletedIds.add(id);
    if (!Array.isArray(item.versions)) fail("Earlier versions for a deleted song in this backup cannot be read.");
    const oldVersions: BackupDeletedVersion[] = item.versions.map((version) => {
      if (!isRecord(version)) fail("An earlier version of a deleted song in this backup cannot be read.");
      return {
        at: finite(version.at, "An earlier version of a deleted song in this backup has no time."),
        name: typeof version.name === "string" ? version.name : "",
        manual: Boolean(version.manual),
        json: projectJson(version.json),
      };
    });
    return {
      id,
      name: typeof item.name === "string" ? item.name : "",
      updated: finite(item.updated, "A deleted song in this backup has no save time."),
      manual: Boolean(item.manual),
      json: projectJson(item.json),
      deletedAt: finite(item.deletedAt, "A deleted song in this backup has no delete time."),
      versions: oldVersions,
    };
  });

  const trackIds = new Set<string>();
  const tracks = raw.tracks.map((item) => {
    if (!isRecord(item)) fail("A DJ track in this backup cannot be read.");
    const id = text(item.id, "A DJ track in this backup has no ID.", 200);
    if (trackIds.has(id)) fail("This backup has duplicate DJ tracks.");
    trackIds.add(id);
    for (const field of ["title", "artist", "file", "key", "keyName"]) {
      if (typeof item[field] !== "string") fail("A DJ track in this backup cannot be read.");
    }
    for (const field of ["duration", "bpm", "firstBeat", "added"]) {
      if (typeof item[field] !== "number" || !Number.isFinite(item[field] as number)) fail("A DJ track in this backup cannot be read.");
    }
    if (item.updated !== undefined && (typeof item.updated !== "number" || !Number.isFinite(item.updated) || item.updated < 0)) {
      fail("A DJ track in this backup cannot be read.");
    }
    if (!Array.isArray(item.cues) || item.cues.some((cue) => !isRecord(cue) ||
        typeof cue.n !== "number" || !Number.isInteger(cue.n) ||
        typeof cue.sec !== "number" || !Number.isFinite(cue.sec) || cue.sec < 0)) {
      fail("A DJ track in this backup has cues that cannot be read.");
    }
    return item as unknown as DjTrack;
  });

  const playlistIds = new Set<string>();
  const playlists = raw.playlists.map((item) => {
    if (!isRecord(item)) fail("A playlist in this backup cannot be read.");
    const id = text(item.id, "A playlist in this backup has no ID.", 200);
    if (playlistIds.has(id)) fail("This backup has duplicate playlists.");
    playlistIds.add(id);
    if (typeof item.name !== "string" || !Array.isArray(item.tracks) ||
        item.tracks.some((id) => typeof id !== "string")) fail("A playlist in this backup cannot be read.");
    if (item.updated !== undefined && (typeof item.updated !== "number" || !Number.isFinite(item.updated) || item.updated < 0)) {
      fail("A playlist in this backup cannot be read.");
    }
    const playlist: Playlist = { id, name: item.name, tracks: [...item.tracks] as string[] };
    if (typeof item.updated === "number") playlist.updated = item.updated;
    return playlist;
  });

  const generatedIds = new Set<string>();
  const generated: BackupGenerated[] = raw.generated.map((item) => {
    if (!isRecord(item)) fail("Generated sample data in this backup cannot be read.");
    const id = text(item.id, "A generated sample in this backup has no ID.", 200);
    if (generatedIds.has(id)) fail("This backup has duplicate generated samples.");
    generatedIds.add(id);
    if (typeof item.name !== "string") fail("Generated sample data in this backup cannot be read.");
    if (item.updated !== undefined && (typeof item.updated !== "number" || !Number.isFinite(item.updated) || item.updated < 0)) {
      fail("Generated sample data in this backup cannot be read.");
    }
    const sample: BackupGenerated = { id, name: item.name };
    if (typeof item.updated === "number") sample.updated = item.updated;
    return sample;
  });

  if (!includesAudio && raw.audio.length) fail("This backup says it has no audio, but it lists audio files.");
  const audioKeys = new Set<string>(), audioFiles = new Set<string>();
  const audio: BackupAudio[] = raw.audio.map((item) => {
    if (!isRecord(item)) fail("An audio entry in this backup cannot be read.");
    const key = text(item.key, "An audio entry in this backup has no key.", 2000);
    if (audioKeys.has(key)) fail("This backup has duplicate audio files.");
    audioKeys.add(key);
    if (typeof item.file !== "string" || !/^audio\/[0-9]{1,6}\.bin$/.test(item.file)) fail("An audio entry in this backup has an invalid file name.");
    if (audioFiles.has(item.file)) fail("This backup has duplicate audio files.");
    audioFiles.add(item.file);
    if (typeof item.type !== "string" || item.type.length > 200) fail("An audio entry in this backup has an invalid type.");
    const size = finite(item.size, "An audio entry in this backup has no size.");
    if (!Number.isInteger(size)) fail("An audio entry in this backup has an invalid size.");
    if (item.fingerprint !== undefined && (typeof item.fingerprint !== "string" || !FINGERPRINT_HEX.test(item.fingerprint))) {
      fail("An audio entry in this backup has an invalid fingerprint.");
    }
    const entry: BackupAudio = { key, type: item.type, size, file: item.file };
    if (typeof item.fingerprint === "string") entry.fingerprint = item.fingerprint;
    return entry;
  });

  const settings: Record<string, string> = {};
  let settingChars = 0;
  for (const [key, value] of Object.entries(raw.settings)) {
    if (!isBackupSettingKey(key)) continue;
    if (key.startsWith(VIEW_PREFIX)) {
      const id = key.slice(VIEW_PREFIX.length);
      if (!songIds.has(id) && !deletedIds.has(id)) continue;
    }
    if (typeof value !== "string") fail("A setting in this backup cannot be read.");
    settingChars += value.length;
    if (value.length > 2_000_000 || settingChars > 8_000_000) fail("The settings in this backup are too large.");
    settings[key] = value;
  }

  const settingTimes: Record<string, number> = {};
  if (raw.settingTimes !== undefined) {
    if (!isRecord(raw.settingTimes)) fail("Setting times in this backup cannot be read.");
    for (const [key, time] of Object.entries(raw.settingTimes)) {
      if (!Object.prototype.hasOwnProperty.call(settings, key)) continue;
      if (typeof time !== "number" || !Number.isFinite(time) || time < 0) fail("A setting time in this backup cannot be read.");
      if (time > 0) settingTimes[key] = time;
    }
  }

  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    app,
    createdAt,
    includesAudio,
    songs,
    active: raw.active,
    versions,
    deleted,
    tracks,
    playlists,
    generated,
    audio,
    settings,
    ...(Object.keys(settingTimes).length ? { settingTimes } : {}),
  };
}

async function prepareManifest(
  manifest: BackupManifest,
  files: Map<string, Uint8Array | Blob>,
  options: TaskOptions,
  report: boolean,
): Promise<{ manifest: BackupManifest; json: string; fingerprint: string }> {
  throwIfCancelled(options.signal);
  const checked = validateBackup(manifest);
  const total = checked.audio.length;
  for (let i = 0; i < total; i++) {
    throwIfCancelled(options.signal);
    const item = checked.audio[i];
    const data = files.get(item.key);
    const size = data instanceof Blob ? data.size : data?.length ?? -1;
    if (!data || size !== item.size) fail("The backup is missing an audio file.");
    item.fingerprint = data instanceof Blob
      ? await fingerprintBlob(data, { signal: options.signal })
      : await fingerprintBytes(data, { signal: options.signal });
    if (report) {
      options.onProgress?.({ done: i, total, label: `Fingerprinting audio file ${i + 1} of ${total}...` });
      await yieldToPage();
    }
  }
  const json = JSON.stringify(checked);
  const fingerprint = await fingerprintBytes(new TextEncoder().encode(json), { signal: options.signal });
  return { manifest: checked, json, fingerprint };
}

export async function packBackup(manifest: BackupManifest, files: Map<string, Uint8Array>): Promise<Uint8Array> {
  const prepared = await prepareManifest(manifest, files, {}, false);
  const entries: Record<string, Uint8Array | string> = {
    "backup.json": prepared.json,
    [BACKUP_FINGERPRINT_FILE]: prepared.fingerprint,
  };
  for (const item of prepared.manifest.audio) entries[item.file] = files.get(item.key)!;
  return zip(entries);
}

export async function packBackupBlob(manifest: BackupManifest, files: Map<string, Uint8Array | Blob>, options: TaskOptions = {}): Promise<Blob> {
  throwIfCancelled(options.signal);
  const prepared = await prepareManifest(manifest, files, options, true);
  const sources: ZipSource[] = [
    { name: "backup.json", data: prepared.json, label: "Packing backup details..." },
    { name: BACKUP_FINGERPRINT_FILE, data: prepared.fingerprint, label: "Packing backup details..." },
  ];
  const total = prepared.manifest.audio.length;
  for (let i = 0; i < total; i++) {
    const item = prepared.manifest.audio[i];
    sources.push({ name: item.file, data: files.get(item.key)!, label: `Packing audio file ${i + 1} of ${total}...` });
  }
  return zipStoredEntries(sources, options);
}

export async function unpackBackupBlob(file: Blob, options: TaskOptions = {}): Promise<BackupFile> {
  const { signal, onProgress } = options;
  throwIfCancelled(signal);
  let entries: Map<string, ZipEntry>;
  try {
    entries = await readZipDirectory(file, { signal });
  } catch (e) {
    throwIfCancelled(signal);
    fail("This is not an OpenProd backup file.");
  }
  const rawEntry = entries.get("backup.json");
  if (!rawEntry) fail("This is not an OpenProd backup file.");
  const rawData = await readZipEntry(file, rawEntry, { signal });
  const rawBytes = rawData instanceof Blob ? new Uint8Array(await rawData.arrayBuffer()) : rawData;
  let manifestChecked = false;
  const fingerprintEntry = entries.get(BACKUP_FINGERPRINT_FILE);
  if (fingerprintEntry) {
    const fpData = await readZipEntry(file, fingerprintEntry, { signal });
    const stored = (fpData instanceof Blob ? await fpData.text() : new TextDecoder().decode(fpData)).trim();
    const actual = await fingerprintBytes(rawBytes, { signal });
    if (stored !== actual) throw new BackupDamagedError("This backup is damaged. Its details do not match their fingerprint.");
    manifestChecked = true;
  }
  throwIfCancelled(signal);
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(rawBytes));
  } catch {
    fail("This backup is damaged or incomplete.");
  }
  const manifest = validateBackup(parsed);
  const total = 2 + manifest.audio.length;
  onProgress?.({ done: 1, total, label: "Checking backup details..." });
  const files = new Map<string, Uint8Array | Blob>();
  let checkedAudio = 0;
  for (let i = 0; i < manifest.audio.length; i++) {
    throwIfCancelled(signal);
    const item = manifest.audio[i];
    const entry = entries.get(item.file);
    if (!entry) fail("This backup is incomplete: an audio file is missing.");
    const data = await readZipEntry(file, entry, { signal });
    const size = data instanceof Blob ? data.size : data.length;
    if (size !== item.size) fail("This backup is incomplete: an audio file is missing.");
    if (item.fingerprint) {
      const actual = data instanceof Blob
        ? await fingerprintBlob(data, { signal })
        : await fingerprintBytes(data, { signal });
      if (actual !== item.fingerprint) throw new BackupDamagedError("This backup is damaged. An audio file does not match its fingerprint.");
      checkedAudio++;
    }
    files.set(item.key, data);
    onProgress?.({ done: 2 + i, total, label: `Checking audio file ${i + 1} of ${manifest.audio.length}...` });
    if ((i + 1) % 8 === 0) await yieldToPage();
  }
  throwIfCancelled(signal);
  onProgress?.({ done: total, total, label: "Backup checked." });
  return { manifest, files, verification: { manifest: manifestChecked, audio: checkedAudio } };
}

export async function unpackBackup(bytes: Uint8Array): Promise<BackupFile> {
  let entries: Map<string, Uint8Array>;
  try {
    entries = await unzip(bytes);
  } catch {
    fail("This is not an OpenProd backup file.");
  }
  const raw = entries.get("backup.json");
  if (!raw) fail("This is not an OpenProd backup file.");
  let manifestChecked = false;
  const fingerprintBytesEntry = entries.get(BACKUP_FINGERPRINT_FILE);
  if (fingerprintBytesEntry) {
    const stored = new TextDecoder().decode(fingerprintBytesEntry).trim();
    if (stored !== await fingerprintBytes(raw)) throw new BackupDamagedError("This backup is damaged. Its details do not match their fingerprint.");
    manifestChecked = true;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    fail("This backup is damaged or incomplete.");
  }
  const manifest = validateBackup(parsed);
  const files = new Map<string, Uint8Array | Blob>();
  let checkedAudio = 0;
  for (const item of manifest.audio) {
    const data = entries.get(item.file);
    if (!data || data.length !== item.size) fail("This backup is incomplete: an audio file is missing.");
    if (item.fingerprint) {
      if (await fingerprintBytes(data) !== item.fingerprint) throw new BackupDamagedError("This backup is damaged. An audio file does not match its fingerprint.");
      checkedAudio++;
    }
    files.set(item.key, data);
  }
  return { manifest, files, verification: { manifest: manifestChecked, audio: checkedAudio } };
}

// Checks a backup without writing anything. Encrypted backups unlock with their password first.
export async function verifyBackup(file: Blob, options: VerifyBackupOptions = {}): Promise<BackupVerifyResult> {
  throwIfCancelled(options.signal);
  const encrypted = await isEncryptedBackup(file);
  let source = file;
  if (encrypted) {
    if (!options.password) throw new Error("This backup is encrypted. Enter its password.");
    source = await decryptBackup(file, options.password, options);
  }
  throwIfCancelled(options.signal);
  const { manifest, verification } = await unpackBackupBlob(source, options);
  return {
    encrypted,
    songs: manifest.songs.length,
    versions: manifest.versions.length,
    deleted: manifest.deleted.length,
    tracks: manifest.tracks.length,
    playlists: manifest.playlists.length,
    audioFiles: manifest.audio.length,
    audioBytes: manifest.audio.reduce((sum, item) => sum + item.size, 0),
    fingerprints: (verification?.manifest ? 1 : 0) + (verification?.audio ?? 0),
    manifestFingerprint: verification?.manifest ?? false,
  };
}

export type ExistingDevice = {
  songs: BackupSong[];
  active: string;
  versions: { song: string; at: number; json: string }[];
  deleted: BackupDeletedSong[];
  tracks: DjTrack[];
  playlists: Playlist[];
  generated: BackupGenerated[];
  audioKeys: string[];
  settings: Record<string, string>;
  settingTimes?: Record<string, number>;
};

export type RestoreChoice = { overwriteNewer: boolean };
export type SongChange = { id: string; name: string; updated: number };
export type LabeledSetting = { key: string; label: string };
export type AudioRoleSummary = { add: number; replace: number; bytes: number };

export type RestorePreview = {
  songs: { add: SongChange[]; replace: SongChange[]; keep: SongChange[]; newer: SongChange[]; same: number };
  versionsToAdd: BackupVersion[];
  deleted: { add: BackupDeletedSong[]; replace: BackupDeletedSong[]; keep: BackupDeletedSong[]; newer: BackupDeletedSong[]; same: number };
  tracks: { add: DjTrack[]; replace: DjTrack[]; keep: DjTrack[]; newer: DjTrack[]; same: number };
  playlists: { add: Playlist[]; replace: Playlist[]; keep: Playlist[]; newer: Playlist[]; same: number };
  generated: { add: BackupGenerated[]; replace: BackupGenerated[]; keep: BackupGenerated[]; newer: BackupGenerated[]; same: number };
  audio: { included: boolean; add: BackupAudio[]; replace: BackupAudio[]; keep: BackupAudio[]; newer: BackupAudio[]; byRole: { dj: AudioRoleSummary; sample: AudioRoleSummary; other: AudioRoleSummary } };
  settings: { add: LabeledSetting[]; replace: LabeledSetting[]; keep: LabeledSetting[]; newer: LabeledSetting[]; same: number };
  nextActive: string;
  opensSong: string;
  activeChanged: boolean;
};

const sameDeleted = (a: BackupDeletedSong, b: BackupDeletedSong) =>
  a.id === b.id && a.name === b.name && a.updated === b.updated && a.manual === b.manual &&
  a.json === b.json && a.deletedAt === b.deletedAt && a.versions.length === b.versions.length &&
  a.versions.every((v, i) => {
    const w = b.versions[i];
    return v.at === w.at && v.name === w.name && v.manual === w.manual && v.json === w.json;
  });
const roleOf = (key: string, trackIds: Set<string>): "dj" | "sample" | "other" =>
  trackIds.has(key) ? "dj" : key.startsWith("sample:") ? "sample" : "other";
const sameContent = (a: unknown, b: unknown) => {
  const cut = (x: unknown) => {
    if (!x || typeof x !== "object" || Array.isArray(x)) return JSON.stringify(x);
    const { updated: _updated, ...rest } = x as Record<string, unknown>;
    return JSON.stringify(rest);
  };
  return cut(a) === cut(b);
};
const itemTime = (updated: number | undefined, fallback: number) =>
  typeof updated === "number" && Number.isFinite(updated) ? updated : fallback;
const localTrackTime = (t: DjTrack) => itemTime(t.updated, t.added);
const localPlaylistTime = (p: Playlist) => itemTime(p.updated, 0);
const localGeneratedTime = (g: BackupGenerated) => itemTime(g.updated, 0);
const backupItemTime = (updated: number | undefined, manifest: BackupManifest) => itemTime(updated, manifest.createdAt);
const localSettingTime = (existing: ExistingDevice, key: string) => itemTime(existing.settingTimes?.[key], 0);
const backupSettingTime = (manifest: BackupManifest, key: string) => itemTime(manifest.settingTimes?.[key], manifest.createdAt);

// Lists exactly what restore will add or replace. A newer local copy needs overwriteNewer before it changes.
export function restorePreview(manifest: BackupManifest, existing: ExistingDevice, choice: RestoreChoice = { overwriteNewer: false }): RestorePreview {
  const localSongs = new Map(existing.songs.map((s) => [s.id, s]));
  const add: SongChange[] = [], replace: SongChange[] = [];
  const newer: SongChange[] = [], newerBackup: SongChange[] = [];
  let same = 0;
  for (const song of manifest.songs) {
    const local = localSongs.get(song.id);
    const info = { id: song.id, name: song.name, updated: song.updated };
    if (!local) add.push(info);
    else if (local.json === song.json) same++;
    else if (local.updated > song.updated) {
      newer.push({ id: local.id, name: local.name, updated: local.updated });
      newerBackup.push({ ...info, updated: local.updated });
    } else replace.push(info);
  }
  const keep = choice.overwriteNewer ? [] : newer;
  const overwrite = choice.overwriteNewer ? newerBackup : [];
  for (const item of overwrite) replace.push(item);
  const manifestSongIds = new Set(manifest.songs.map((s) => s.id));

  const existingVersionKeys = new Set(existing.versions.map((v) => `${v.song}\u0000${v.at}\u0000${v.json}`));
  const versionsToAdd: BackupVersion[] = [];
  for (const version of manifest.versions) {
    if (!manifestSongIds.has(version.song)) continue;
    const key = `${version.song}\u0000${version.at}\u0000${version.json}`;
    if (existingVersionKeys.has(key)) continue;
    existingVersionKeys.add(key);
    versionsToAdd.push(version);
  }

  const localDeleted = new Map((existing.deleted ?? []).map((item) => [item.id, item]));
  const deletedAdd: BackupDeletedSong[] = [], deletedReplace: BackupDeletedSong[] = [];
  const deletedKeep: BackupDeletedSong[] = [], deletedNewer: BackupDeletedSong[] = [];
  let deletedSame = 0;
  for (const item of manifest.deleted ?? []) {
    const local = localDeleted.get(item.id);
    if (!local) deletedAdd.push(item);
    else if (sameDeleted(local, item)) deletedSame++;
    else if (local.deletedAt > item.deletedAt) {
      deletedNewer.push(local);
      if (choice.overwriteNewer) deletedReplace.push(item); else deletedKeep.push(local);
    } else deletedReplace.push(item);
  }

  const localTracks = new Map(existing.tracks.map((t) => [t.id, t]));
  const trackAdd: DjTrack[] = [], trackReplace: DjTrack[] = [];
  const trackKeep: DjTrack[] = [], trackNewer: DjTrack[] = [];
  let trackSame = 0;
  for (const track of manifest.tracks) {
    const local = localTracks.get(track.id);
    if (!local) trackAdd.push(track);
    else if (sameContent(local, track)) trackSame++;
    else if (localTrackTime(local) > backupItemTime(track.updated, manifest)) {
      trackNewer.push(local);
      if (choice.overwriteNewer) trackReplace.push(track); else trackKeep.push(local);
    } else trackReplace.push(track);
  }

  const localPlaylists = new Map(existing.playlists.map((p) => [p.id, p]));
  const playlistAdd: Playlist[] = [], playlistReplace: Playlist[] = [];
  const playlistKeep: Playlist[] = [], playlistNewer: Playlist[] = [];
  let playlistSame = 0;
  for (const playlist of manifest.playlists) {
    const local = localPlaylists.get(playlist.id);
    if (!local) playlistAdd.push(playlist);
    else if (sameContent(local, playlist)) playlistSame++;
    else if (localPlaylistTime(local) > backupItemTime(playlist.updated, manifest)) {
      playlistNewer.push(local);
      if (choice.overwriteNewer) playlistReplace.push(playlist); else playlistKeep.push(local);
    } else playlistReplace.push(playlist);
  }

  const localGenerated = new Map(existing.generated.map((g) => [g.id, g]));
  const generatedAdd: BackupGenerated[] = [], generatedReplace: BackupGenerated[] = [];
  const generatedKeep: BackupGenerated[] = [], generatedNewer: BackupGenerated[] = [];
  let generatedSame = 0;
  for (const item of manifest.generated) {
    const local = localGenerated.get(item.id);
    if (!local) generatedAdd.push(item);
    else if (sameContent(local, item)) generatedSame++;
    else if (localGeneratedTime(local) > backupItemTime(item.updated, manifest)) {
      generatedNewer.push(local);
      if (choice.overwriteNewer) generatedReplace.push(item); else generatedKeep.push(local);
    } else generatedReplace.push(item);
  }

  const existingAudio = new Set(existing.audioKeys);
  const audioAdd: BackupAudio[] = [], audioReplace: BackupAudio[] = [];
  const audioKeep: BackupAudio[] = [], audioNewer: BackupAudio[] = [];
  const trackIds = new Set(manifest.tracks.map((t) => t.id));
  const manifestTracks = new Map(manifest.tracks.map((t) => [t.id, t]));
  const manifestGenerated = new Map(manifest.generated.map((g) => [g.id, g]));
  const localAudioTime = (key: string) => {
    const track = localTracks.get(key);
    if (track) return localTrackTime(track);
    if (key.startsWith("sample:")) {
      const generated = localGenerated.get(key.slice(7));
      if (generated) return localGeneratedTime(generated);
      if (Object.prototype.hasOwnProperty.call(existing.settings, "openprod-user-samples")) return localSettingTime(existing, "openprod-user-samples");
    }
    return 0;
  };
  const backupAudioTime = (key: string) => {
    const track = manifestTracks.get(key);
    if (track) return backupItemTime(track.updated, manifest);
    if (key.startsWith("sample:")) {
      const generated = manifestGenerated.get(key.slice(7));
      if (generated) return backupItemTime(generated.updated, manifest);
      if (Object.prototype.hasOwnProperty.call(manifest.settings, "openprod-user-samples")) return backupSettingTime(manifest, "openprod-user-samples");
    }
    return manifest.createdAt;
  };
  const byRole: RestorePreview["audio"]["byRole"] = {
    dj: { add: 0, replace: 0, bytes: 0 },
    sample: { add: 0, replace: 0, bytes: 0 },
    other: { add: 0, replace: 0, bytes: 0 },
  };
  for (const item of manifest.audio) {
    const isReplace = existingAudio.has(item.key), role = roleOf(item.key, trackIds);
    if (!isReplace) {
      audioAdd.push(item);
      byRole[role].add++;
      byRole[role].bytes += item.size;
    } else if (localAudioTime(item.key) > backupAudioTime(item.key)) {
      audioNewer.push(item);
      if (choice.overwriteNewer) {
        audioReplace.push(item);
        byRole[role].replace++;
        byRole[role].bytes += item.size;
      } else audioKeep.push(item);
    } else {
      audioReplace.push(item);
      byRole[role].replace++;
      byRole[role].bytes += item.size;
    }
  }

  const settingAdd: LabeledSetting[] = [], settingReplace: LabeledSetting[] = [];
  const settingKeep: LabeledSetting[] = [], settingNewer: LabeledSetting[] = [];
  let settingSame = 0;
  for (const [key, value] of Object.entries(manifest.settings)) {
    const label = settingLabel(key, manifest);
    const local = Object.prototype.hasOwnProperty.call(existing.settings, key) ? existing.settings[key] : null;
    if (local === null) settingAdd.push({ key, label });
    else if (local === value) settingSame++;
    else if (localSettingTime(existing, key) > backupSettingTime(manifest, key)) {
      const info = { key, label };
      settingNewer.push(info);
      if (choice.overwriteNewer) settingReplace.push(info); else settingKeep.push(info);
    } else settingReplace.push({ key, label });
  }

  const finalSongs = new Map(localSongs);
  for (const song of manifest.songs) if (!finalSongs.has(song.id)) finalSongs.set(song.id, song);
  const nextActive = existing.active || (manifest.active && finalSongs.has(manifest.active) ? manifest.active : "");
  const activeChanged = !existing.active && !!nextActive;
  const activeSong = nextActive ? finalSongs.get(nextActive) : undefined;

  return {
    songs: { add, replace, keep, newer, same },
    versionsToAdd,
    deleted: { add: deletedAdd, replace: deletedReplace, keep: deletedKeep, newer: deletedNewer, same: deletedSame },
    tracks: { add: trackAdd, replace: trackReplace, keep: trackKeep, newer: trackNewer, same: trackSame },
    playlists: { add: playlistAdd, replace: playlistReplace, keep: playlistKeep, newer: playlistNewer, same: playlistSame },
    generated: { add: generatedAdd, replace: generatedReplace, keep: generatedKeep, newer: generatedNewer, same: generatedSame },
    audio: { included: manifest.includesAudio, add: audioAdd, replace: audioReplace, keep: audioKeep, newer: audioNewer, byRole },
    settings: { add: settingAdd, replace: settingReplace, keep: settingKeep, newer: settingNewer, same: settingSame },
    nextActive,
    opensSong: activeSong?.name ?? "",
    activeChanged,
  };
}

export function hasRestoreChanges(preview: RestorePreview): boolean {
  return preview.songs.add.length > 0 || preview.songs.replace.length > 0 ||
    preview.versionsToAdd.length > 0 || preview.deleted.add.length > 0 || preview.deleted.replace.length > 0 ||
    preview.tracks.add.length > 0 || preview.tracks.replace.length > 0 ||
    preview.playlists.add.length > 0 || preview.playlists.replace.length > 0 ||
    preview.generated.add.length > 0 || preview.generated.replace.length > 0 ||
    preview.audio.add.length > 0 || preview.audio.replace.length > 0 ||
    preview.settings.add.length > 0 || preview.settings.replace.length > 0 ||
    preview.activeChanged;
}

// Estimates the space a restore needs for changed data, with room for database overhead.
export function restoreRequiredBytes(preview: RestorePreview, manifest: BackupManifest): number {
  const enc = new TextEncoder();
  const sizeOf = (value: unknown) => enc.encode(JSON.stringify(value)).length;
  let bytes = 64 * 1024;
  for (const item of [...preview.audio.add, ...preview.audio.replace]) bytes += item.size;
  const songs = new Map(manifest.songs.map((song) => [song.id, song]));
  for (const change of [...preview.songs.add, ...preview.songs.replace]) {
    const song = songs.get(change.id);
    if (song) bytes += enc.encode(song.json).length + enc.encode(song.name).length + 128;
  }
  for (const version of preview.versionsToAdd) bytes += enc.encode(version.json).length + enc.encode(version.name).length + 96;
  for (const item of [...preview.deleted.add, ...preview.deleted.replace]) {
    bytes += enc.encode(item.json).length + enc.encode(item.name).length + sizeOf(item.versions) + 96;
  }
  for (const item of [...preview.tracks.add, ...preview.tracks.replace]) bytes += sizeOf(item) + 64;
  for (const item of [...preview.playlists.add, ...preview.playlists.replace]) bytes += sizeOf(item) + 64;
  for (const item of [...preview.generated.add, ...preview.generated.replace]) bytes += sizeOf(item) + 64;
  for (const item of [...preview.settings.add, ...preview.settings.replace]) {
    bytes += enc.encode(item.key).length + enc.encode(manifest.settings[item.key] ?? "").length + 64;
  }
  return bytes;
}
