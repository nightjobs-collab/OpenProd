// Scheduled device backups: local schedule state, file names, pruning and a backup age reminder.
// This module has no DOM or IndexedDB use of its own, so tests can call it directly.
import { BACKUP_EXTENSION, type ExistingDevice } from "./backup.ts";

export const SCHEDULE_STORAGE_KEY = "openprod-backup-schedule";
export const SCHEDULE_PREFIX = "openprod-scheduled-";
export const SCHEDULE_KEEP = 3;
export const SCHEDULE_REMINDER_DAYS = 7;
export const SCHEDULE_NAMES = /^openprod-scheduled-\d{4}-\d{2}-\d{2}-\d{6}-\d{3}\.openprod-backup$/;

const DAY_MS = 24 * 60 * 60 * 1000;

export type BackupSchedule = "off" | "daily" | "weekly" | "monthly";
export type ScheduleStorage = Pick<Storage, "getItem" | "setItem">;

export const SCHEDULE_OPTIONS: { value: BackupSchedule; label: string }[] = [
  { value: "off", label: "Off" },
  { value: "daily", label: "Every day" },
  { value: "weekly", label: "Every week" },
  { value: "monthly", label: "Every month" },
];

export const SCHEDULE_DAYS: Record<BackupSchedule, number> = {
  off: 0,
  daily: 1,
  weekly: 7,
  monthly: 30,
};

export type BackupScheduleState = {
  schedule: BackupSchedule;
  includeAudio: boolean;
  keep: number;
  lastBackupAt: number | null;
  lastName: string;
  lastSize: number;
  lastError?: string;
};

export type BackupChanges = {
  songs: number;
  versions: number;
  deleted: number;
  tracks: number;
  playlists: number;
  generated: number;
  settings: number;
  total: number;
};

const defaultState = (): BackupScheduleState => ({
  schedule: "off",
  includeAudio: true,
  keep: SCHEDULE_KEEP,
  lastBackupAt: null,
  lastName: "",
  lastSize: 0,
});

function defaultStorage(): ScheduleStorage | null {
  try { return globalThis.localStorage ?? null; } catch { return null; }
}

function isSchedule(value: unknown): value is BackupSchedule {
  return value === "off" || value === "daily" || value === "weekly" || value === "monthly";
}

export function parseScheduleState(raw: unknown): BackupScheduleState {
  const base = defaultState();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return base;
  const value = raw as Record<string, unknown>;
  if (isSchedule(value.schedule)) base.schedule = value.schedule;
  if (typeof value.includeAudio === "boolean") base.includeAudio = value.includeAudio;
  if (typeof value.keep === "number" && Number.isInteger(value.keep) && value.keep >= 1 && value.keep <= 10) base.keep = value.keep;
  if (typeof value.lastBackupAt === "number" && Number.isFinite(value.lastBackupAt) && value.lastBackupAt > 0) base.lastBackupAt = value.lastBackupAt;
  if (typeof value.lastName === "string" && value.lastName.length <= 200) base.lastName = value.lastName;
  if (typeof value.lastSize === "number" && Number.isFinite(value.lastSize) && value.lastSize >= 0) base.lastSize = value.lastSize;
  if (typeof value.lastError === "string" && value.lastError.length <= 500) base.lastError = value.lastError;
  return base;
}

export function readScheduleState(storage: ScheduleStorage | null = defaultStorage()): BackupScheduleState {
  if (!storage) return defaultState();
  try {
    const raw = storage.getItem(SCHEDULE_STORAGE_KEY);
    if (!raw) return defaultState();
    return parseScheduleState(JSON.parse(raw));
  } catch {
    return defaultState();
  }
}

export function writeScheduleState(state: BackupScheduleState, storage: ScheduleStorage | null = defaultStorage()): void {
  if (!storage) return;
  try { storage.setItem(SCHEDULE_STORAGE_KEY, JSON.stringify(state)); } catch { /* the schedule stays for this session */ }
}

export function markBackupDone(state: BackupScheduleState, at: number, size: number, name = ""): BackupScheduleState {
  const next: BackupScheduleState = { ...state, lastBackupAt: at, lastSize: size, lastName: name };
  delete next.lastError;
  return next;
}

export function markBackupFailed(state: BackupScheduleState, message: string): BackupScheduleState {
  return { ...state, lastError: message.slice(0, 500) };
}

export function scheduleIntervalMs(schedule: BackupSchedule): number {
  return SCHEDULE_DAYS[schedule] * DAY_MS;
}

export function scheduleDue(state: BackupScheduleState, now: number): boolean {
  if (state.schedule === "off") return false;
  if (state.lastBackupAt === null) return true;
  return now - state.lastBackupAt >= scheduleIntervalMs(state.schedule);
}

export function nextDueAt(state: BackupScheduleState): number | null {
  if (state.schedule === "off") return null;
  if (state.lastBackupAt === null) return 0;
  return state.lastBackupAt + scheduleIntervalMs(state.schedule);
}

// Local date and time with milliseconds, so names sort in time order and never collide in one second.
export function backupFileName(at: number): string {
  const d = new Date(at);
  const pad = (n: number, width = 2) => String(n).padStart(width, "0");
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}-${pad(d.getMilliseconds(), 3)}`;
  return `${SCHEDULE_PREFIX}${stamp}${BACKUP_EXTENSION}`;
}

export function isScheduledBackupName(name: string): boolean {
  return SCHEDULE_NAMES.test(name);
}

// Returns the scheduled backup names to remove, oldest first. Other files in the folder are never touched.
export function pruneScheduledNames(names: string[], keep = SCHEDULE_KEEP): string[] {
  const count = Number.isInteger(keep) && keep >= 1 ? keep : 1;
  const mine = names.filter(isScheduledBackupName).sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));
  return mine.slice(count).reverse();
}

const itemTime = (updated: number | undefined, fallback: number) =>
  typeof updated === "number" && Number.isFinite(updated) ? updated : fallback;

export function changesSince(device: ExistingDevice, at: number): BackupChanges {
  const songs = device.songs.filter((song) => song.updated > at).length;
  const versions = device.versions.filter((version) => version.at > at).length;
  const deleted = (device.deleted ?? []).filter((song) => song.deletedAt > at).length;
  const tracks = device.tracks.filter((track) => itemTime(track.updated, track.added) > at).length;
  const playlists = device.playlists.filter((playlist) => itemTime(playlist.updated, 0) > at).length;
  const generated = device.generated.filter((sample) => itemTime(sample.updated, 0) > at).length;
  const settings = Object.keys(device.settings).filter((key) => itemTime(device.settingTimes?.[key], 0) > at).length;
  return {
    songs, versions, deleted, tracks, playlists, generated, settings,
    total: songs + versions + deleted + tracks + playlists + generated + settings,
  };
}

const count = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

export function describeChanges(changes: BackupChanges): string {
  if (!changes.total) return "No work changed since the last backup.";
  const parts: string[] = [];
  if (changes.songs) parts.push(count(changes.songs, "song"));
  if (changes.versions) parts.push(count(changes.versions, "earlier version"));
  if (changes.deleted) parts.push(count(changes.deleted, "recently deleted song"));
  if (changes.tracks) parts.push(count(changes.tracks, "DJ track"));
  if (changes.playlists) parts.push(count(changes.playlists, "playlist"));
  if (changes.generated) parts.push(count(changes.generated, "generated sample"));
  if (changes.settings) parts.push(count(changes.settings, "setting"));
  return `${parts.join(", ")} changed since the last backup.`;
}

export function reminderText(state: BackupScheduleState, now: number, changes: BackupChanges | null): { text: string; warn: boolean } {
  if (state.lastBackupAt === null) {
    return { text: "No backup yet. Keep a copy of this device in case storage is cleared.", warn: true };
  }
  const date = new Date(state.lastBackupAt).toLocaleString();
  const changed = changes ? describeChanges(changes) : "";
  if (state.schedule !== "off") {
    const due = scheduleDue(state, now);
    const parts = [`Last backup ${date}.`];
    if (changed) parts.push(changed);
    if (due) parts.push("The scheduled backup is due.");
    else parts.push(`Next scheduled backup ${new Date(nextDueAt(state)!).toLocaleString()}.`);
    return { text: parts.join(" "), warn: due || !!state.lastError };
  }
  const stale = now - state.lastBackupAt > SCHEDULE_REMINDER_DAYS * DAY_MS;
  const parts = [`Last backup ${date}.`];
  if (changed) parts.push(changed);
  if (stale) parts.push(`It is older than ${SCHEDULE_REMINDER_DAYS} days.`);
  return { text: parts.join(" "), warn: stale || !!state.lastError };
}

export function lastBackupLabel(state: BackupScheduleState): string {
  if (state.lastBackupAt === null) return "no backup yet";
  return `last ${new Date(state.lastBackupAt).toLocaleDateString()}`;
}
