import { parseProject } from "./songs.ts";
import { unzip, zip } from "./zip.ts";
import type { DjTrack, Playlist } from "../dj/library.ts";
import type { DeletedSong, DeletedVersion } from "./recently-deleted.ts";

// A full device backup is a zip with one manifest and optional audio files.
// Restore plans are pure: they compare the backup with what is on this device and list every add or replace.
export const BACKUP_FORMAT = "openprod-backup";
export const BACKUP_VERSION = 1;
export const BACKUP_EXTENSION = ".openprod-backup";

export type BackupSong = { id: string; name: string; updated: number; manual: boolean; json: string };
export type BackupVersion = { song: string; at: number; name: string; manual: boolean; json: string };
export type BackupDeletedVersion = DeletedVersion;
export type BackupDeletedSong = DeletedSong;
export type BackupGenerated = { id: string; name: string };
export type BackupAudio = { key: string; type: string; size: number; file: string };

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
};

export type BackupFile = { manifest: BackupManifest; files: Map<string, Uint8Array> };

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
    return { id, name: item.name, tracks: [...item.tracks] as string[] };
  });

  const generatedIds = new Set<string>();
  const generated: BackupGenerated[] = raw.generated.map((item) => {
    if (!isRecord(item)) fail("Generated sample data in this backup cannot be read.");
    const id = text(item.id, "A generated sample in this backup has no ID.", 200);
    if (generatedIds.has(id)) fail("This backup has duplicate generated samples.");
    generatedIds.add(id);
    if (typeof item.name !== "string") fail("Generated sample data in this backup cannot be read.");
    return { id, name: item.name };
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
    return { key, type: item.type, size, file: item.file };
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
  };
}

export function packBackup(manifest: BackupManifest, files: Map<string, Uint8Array>): Uint8Array {
  const checked = validateBackup(manifest);
  const entries: Record<string, Uint8Array | string> = { "backup.json": JSON.stringify(checked) };
  for (const item of checked.audio) {
    const data = files.get(item.key);
    if (!data || data.length !== item.size) fail("The backup is missing an audio file.");
    entries[item.file] = data;
  }
  return zip(entries);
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
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    fail("This backup is damaged or incomplete.");
  }
  const manifest = validateBackup(parsed);
  const files = new Map<string, Uint8Array>();
  for (const item of manifest.audio) {
    const data = entries.get(item.file);
    if (!data || data.length !== item.size) fail("This backup is incomplete: an audio file is missing.");
    files.set(item.key, data);
  }
  return { manifest, files };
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
};

export type RestoreChoice = { overwriteNewer: boolean };
export type SongChange = { id: string; name: string; updated: number };
export type LabeledSetting = { key: string; label: string };
export type AudioRoleSummary = { add: number; replace: number; bytes: number };

export type RestorePreview = {
  songs: { add: SongChange[]; replace: SongChange[]; keep: SongChange[]; newer: SongChange[]; same: number };
  versionsToAdd: BackupVersion[];
  deleted: { add: BackupDeletedSong[]; replace: BackupDeletedSong[]; same: number };
  tracks: { add: DjTrack[]; replace: DjTrack[]; same: number };
  playlists: { add: Playlist[]; replace: Playlist[]; same: number };
  generated: { add: BackupGenerated[]; replace: BackupGenerated[]; same: number };
  audio: { included: boolean; add: BackupAudio[]; replace: BackupAudio[]; byRole: { dj: AudioRoleSummary; sample: AudioRoleSummary; other: AudioRoleSummary } };
  settings: { add: LabeledSetting[]; replace: LabeledSetting[]; same: number };
  nextActive: string;
  opensSong: string;
  activeChanged: boolean;
};

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const sameDeleted = (a: BackupDeletedSong, b: BackupDeletedSong) =>
  a.id === b.id && a.name === b.name && a.updated === b.updated && a.manual === b.manual &&
  a.json === b.json && a.deletedAt === b.deletedAt && a.versions.length === b.versions.length &&
  a.versions.every((v, i) => {
    const w = b.versions[i];
    return v.at === w.at && v.name === w.name && v.manual === w.manual && v.json === w.json;
  });
const roleOf = (key: string, trackIds: Set<string>): "dj" | "sample" | "other" =>
  trackIds.has(key) ? "dj" : key.startsWith("sample:") ? "sample" : "other";

// Lists exactly what restore will add or replace. A newer local song needs overwriteNewer before it changes.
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
  let deletedSame = 0;
  for (const item of manifest.deleted ?? []) {
    const local = localDeleted.get(item.id);
    if (!local) deletedAdd.push(item);
    else if (sameDeleted(local, item)) deletedSame++;
    else deletedReplace.push(item);
  }

  const localTracks = new Map(existing.tracks.map((t) => [t.id, t]));
  const trackAdd: DjTrack[] = [], trackReplace: DjTrack[] = [];
  let trackSame = 0;
  for (const track of manifest.tracks) {
    const local = localTracks.get(track.id);
    if (!local) trackAdd.push(track);
    else if (sameJson(local, track)) trackSame++;
    else trackReplace.push(track);
  }

  const localPlaylists = new Map(existing.playlists.map((p) => [p.id, p]));
  const playlistAdd: Playlist[] = [], playlistReplace: Playlist[] = [];
  let playlistSame = 0;
  for (const playlist of manifest.playlists) {
    const local = localPlaylists.get(playlist.id);
    if (!local) playlistAdd.push(playlist);
    else if (sameJson(local, playlist)) playlistSame++;
    else playlistReplace.push(playlist);
  }

  const localGenerated = new Map(existing.generated.map((g) => [g.id, g]));
  const generatedAdd: BackupGenerated[] = [], generatedReplace: BackupGenerated[] = [];
  let generatedSame = 0;
  for (const item of manifest.generated) {
    const local = localGenerated.get(item.id);
    if (!local) generatedAdd.push(item);
    else if (local.name === item.name) generatedSame++;
    else generatedReplace.push(item);
  }

  const existingAudio = new Set(existing.audioKeys);
  const audioAdd: BackupAudio[] = [], audioReplace: BackupAudio[] = [];
  const trackIds = new Set(manifest.tracks.map((t) => t.id));
  const byRole: RestorePreview["audio"]["byRole"] = {
    dj: { add: 0, replace: 0, bytes: 0 },
    sample: { add: 0, replace: 0, bytes: 0 },
    other: { add: 0, replace: 0, bytes: 0 },
  };
  for (const item of manifest.audio) {
    const isReplace = existingAudio.has(item.key), role = roleOf(item.key, trackIds);
    if (isReplace) audioReplace.push(item); else audioAdd.push(item);
    byRole[role][isReplace ? "replace" : "add"]++;
    byRole[role].bytes += item.size;
  }

  const settingAdd: LabeledSetting[] = [], settingReplace: LabeledSetting[] = [];
  let settingSame = 0;
  for (const [key, value] of Object.entries(manifest.settings)) {
    const label = settingLabel(key, manifest);
    const local = Object.prototype.hasOwnProperty.call(existing.settings, key) ? existing.settings[key] : null;
    if (local === null) settingAdd.push({ key, label });
    else if (local === value) settingSame++;
    else settingReplace.push({ key, label });
  }

  const finalSongs = new Map(localSongs);
  for (const song of manifest.songs) if (!finalSongs.has(song.id)) finalSongs.set(song.id, song);
  const nextActive = existing.active || (manifest.active && finalSongs.has(manifest.active) ? manifest.active : "");
  const activeChanged = !existing.active && !!nextActive;
  const activeSong = nextActive ? finalSongs.get(nextActive) : undefined;

  return {
    songs: { add, replace, keep, newer, same },
    versionsToAdd,
    deleted: { add: deletedAdd, replace: deletedReplace, same: deletedSame },
    tracks: { add: trackAdd, replace: trackReplace, same: trackSame },
    playlists: { add: playlistAdd, replace: playlistReplace, same: playlistSame },
    generated: { add: generatedAdd, replace: generatedReplace, same: generatedSame },
    audio: { included: manifest.includesAudio, add: audioAdd, replace: audioReplace, byRole },
    settings: { add: settingAdd, replace: settingReplace, same: settingSame },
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
