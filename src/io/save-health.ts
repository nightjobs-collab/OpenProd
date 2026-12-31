// Backup health: how much room is left, and a marker that finds a start that did not finish cleanly.
// This module has no DOM or IndexedDB use of its own, so tests can call it directly.
export type HealthStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
export const RECOVERY_KEY = "openprod-session";
export const LOW_SPACE_BYTES = 20 * 1024 * 1024;
export const LOW_SPACE_RATIO = 0.02;

export type SessionMarker = { at: number; song: string; name: string };
export type SpaceReport = { known: boolean; free: number; ratio: number; low: boolean };

function defaultStorage(): HealthStorage | null {
  try { return globalThis.localStorage ?? null; } catch { return null; }
}

export function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "unknown";
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${Math.max(1, Math.round(bytes / 1e6))} MB`;
  return `${Math.max(0, Math.round(bytes / 1e3))} KB`;
}

// A save can still fail on a disk that reports a small free space, or when the browser quota is nearly used.
export function freeSpace(usage: number, quota: number): SpaceReport {
  if (!Number.isFinite(usage) || !Number.isFinite(quota) || quota <= 0) return { known: false, free: 0, ratio: 0, low: false };
  const free = Math.max(0, quota - Math.max(0, usage)), ratio = free / quota;
  return { known: true, free, ratio, low: free < LOW_SPACE_BYTES || ratio < LOW_SPACE_RATIO };
}

// Unknown space still lets a restore start, so the browser can report a quota error if it runs out.
export function enoughSpace(report: SpaceReport, needed: number): boolean {
  return !report.known || !Number.isFinite(needed) || needed <= 0 || report.free >= needed;
}

export function elapsed(now: number, at: number): string {
  const m = Math.max(0, Math.round((now - at) / 60000));
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  if (m < 1440) return `${Math.round(m / 60)} h ago`;
  return new Date(at).toLocaleDateString();
}

export function markSessionStart(song: string, name: string, storage: HealthStorage | null = defaultStorage(), now = Date.now()): void {
  if (!storage) return;
  try { storage.setItem(RECOVERY_KEY, JSON.stringify({ at: now, song, name } satisfies SessionMarker)); } catch { /* optional marker */ }
}

export function markSessionClean(storage: HealthStorage | null = defaultStorage()): void {
  if (!storage) return;
  try { storage.removeItem(RECOVERY_KEY); } catch { /* optional marker */ }
}

export function uncleanStart(storage: HealthStorage | null = defaultStorage()): SessionMarker | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(RECOVERY_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<SessionMarker> | null;
    if (!value || typeof value.song !== "string" || typeof value.name !== "string" ||
        typeof value.at !== "number" || !Number.isFinite(value.at)) return null;
    return { at: value.at, song: value.song, name: value.name };
  } catch {
    return null;
  }
}
