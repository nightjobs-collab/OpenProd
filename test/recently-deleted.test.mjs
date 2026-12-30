import test from "node:test";
import assert from "node:assert/strict";
import {
  RECENTLY_DELETED_BYTES, RECENTLY_DELETED_DAYS, RECENTLY_DELETED_MS,
  deletedDaysLeft, deletedExpiresAt, deletedSize, pruneDeleted,
} from "../src/io/recently-deleted.ts";

function entry(id, deletedAt, size = 8, versions = []) {
  return {
    id, name: id, updated: deletedAt, manual: true, json: "x".repeat(size),
    deletedAt, versions,
  };
}

test("recently deleted keeps songs for 30 days and reports the expiry", () => {
  const now = 1_800_000_000_000;
  assert.equal(RECENTLY_DELETED_DAYS, 30);
  assert.equal(RECENTLY_DELETED_MS, 30 * 24 * 60 * 60 * 1000);
  const fresh = entry("fresh", now - RECENTLY_DELETED_MS + 1);
  const expired = entry("expired", now - RECENTLY_DELETED_MS);
  assert.deepEqual(pruneDeleted([expired, fresh], now).map((s) => s.id), ["fresh"]);
  assert.equal(deletedExpiresAt(fresh), fresh.deletedAt + RECENTLY_DELETED_MS);
  assert.equal(deletedDaysLeft(fresh.deletedAt, now), 1);
  assert.equal(deletedDaysLeft(expired.deletedAt, now), 0);
});

test("recently deleted size counts earlier versions and drops the oldest songs first", () => {
  assert.equal(RECENTLY_DELETED_BYTES, 50_000_000);
  const now = 1_800_000_000_000;
  const newest = entry("newest", now - 1, 100);
  const middle = entry("middle", now - 2, 100);
  const oldest = entry("oldest", now - 3, 100);
  assert.ok(deletedSize(entry("with versions", now, 100, [
    { at: 1, name: "old", manual: false, json: "v".repeat(50) },
  ])) > deletedSize(entry("plain", now, 100)));
  const max = deletedSize(newest) + deletedSize(middle) + 1;
  assert.deepEqual(pruneDeleted([oldest, newest, middle], now, max).map((s) => s.id), ["newest", "middle"]);
  const huge = entry("huge", now, 1000);
  assert.deepEqual(pruneDeleted([huge], now, deletedSize(huge) - 1), []);
  assert.deepEqual(pruneDeleted([newest, huge, middle], now, max).map((s) => s.id), ["newest", "middle"]);
});
