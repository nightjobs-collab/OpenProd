// Deleted songs wait here before they leave for good. Pure rules, so tests can call them directly.

export const RECENTLY_DELETED_DAYS = 30;
export const RECENTLY_DELETED_MS = RECENTLY_DELETED_DAYS * 24 * 60 * 60 * 1000;
export const RECENTLY_DELETED_BYTES = 50_000_000;

export type DeletedVersion = { at: number; name: string; manual: boolean; json: string };
export type DeletedSong = {
  id: string;
  name: string;
  updated: number;
  manual: boolean;
  json: string;
  deletedAt: number;
  versions: DeletedVersion[];
};

const byteLength = (text: string) => new TextEncoder().encode(text).length;

export function deletedSize(item: DeletedSong): number {
  return byteLength(JSON.stringify(item));
}

export function deletedExpiresAt(item: Pick<DeletedSong, "deletedAt">): number {
  return item.deletedAt + RECENTLY_DELETED_MS;
}

// Days left before automatic removal, rounded up so a partial day still counts.
export function deletedDaysLeft(deletedAt: number, now = Date.now()): number {
  const left = deletedAt + RECENTLY_DELETED_MS - now;
  return left <= 0 ? 0 : Math.ceil(left / (24 * 60 * 60 * 1000));
}

// Keeps entries newer than 30 days, newest first, until the size limit is reached.
// An entry larger than the whole limit cannot be kept.
export function pruneDeleted(items: DeletedSong[], now = Date.now(), maxBytes = RECENTLY_DELETED_BYTES): DeletedSong[] {
  const live = items
    .filter((item) => Number.isFinite(item.deletedAt) && now - item.deletedAt < RECENTLY_DELETED_MS)
    .sort((a, b) => b.deletedAt - a.deletedAt);
  const kept: DeletedSong[] = [];
  let total = 0;
  for (const item of live) {
    const size = deletedSize(item);
    if (size > maxBytes) continue;
    if (total + size > maxBytes) break;
    kept.push(item);
    total += size;
  }
  return kept;
}
