import test from "node:test";
import assert from "node:assert/strict";
import {
  LOW_SPACE_BYTES, RECOVERY_KEY, elapsed, formatSize, freeSpace, markSessionClean, markSessionStart, uncleanStart,
} from "../src/io/save-health.ts";

function memory(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (k) => data.has(k) ? data.get(k) : null,
    setItem: (k, v) => { data.set(k, String(v)); },
    removeItem: (k) => { data.delete(k); },
    value: (k) => data.get(k) ?? null,
  };
}

test("free space warns before the disk or browser quota is full", () => {
  const roomy = freeSpace(100_000_000, 1_000_000_000);
  assert.equal(roomy.known, true);
  assert.equal(roomy.low, false);
  assert.equal(roomy.free, 900_000_000);

  assert.equal(freeSpace(0, LOW_SPACE_BYTES).low, false);
  assert.equal(freeSpace(0, LOW_SPACE_BYTES - 1).low, true);
  assert.equal(freeSpace(1_000_000_000, 1_000_000_000).free, 0);
  assert.equal(freeSpace(1_000_000_000, 1_000_000_000).low, true);
  assert.equal(freeSpace(0, 0).known, false);
  assert.equal(freeSpace(Number.NaN, 1).known, false);
  assert.equal(formatSize(1_500_000_000), "1.5 GB");
  assert.equal(formatSize(2_500_000), "3 MB");
  assert.equal(formatSize(Number.NaN), "unknown");
});

test("elapsed time is short and readable", () => {
  const now = 10_000_000;
  assert.equal(elapsed(now, now), "just now");
  assert.equal(elapsed(now, now - 125_000), "2 min ago");
  assert.equal(elapsed(now, now - 3 * 3600_000), "3 h ago");
});

test("the recovery marker stays after a bad start and clears after a clean one", () => {
  const store = memory();
  assert.equal(uncleanStart(store), null);
  markSessionStart("song-1", "Slow Sunday", store, 1234);
  assert.deepEqual(uncleanStart(store), { at: 1234, song: "song-1", name: "Slow Sunday" });
  const stored = JSON.parse(store.value(RECOVERY_KEY));
  assert.deepEqual(stored, { at: 1234, song: "song-1", name: "Slow Sunday" });

  // A new start still sees the old marker until this start ends cleanly.
  assert.equal(uncleanStart(store).song, "song-1");
  markSessionClean(store);
  assert.equal(uncleanStart(store), null);
  assert.equal(store.value(RECOVERY_KEY), null);
});

test("broken markers and blocked storage do not stop the studio", () => {
  assert.equal(uncleanStart(memory({ [RECOVERY_KEY]: "{not json" })), null);
  assert.equal(uncleanStart(memory({ [RECOVERY_KEY]: JSON.stringify({ song: 1, name: "x", at: 2 }) })), null);
  const broken = {
    getItem() { throw new Error("storage is off"); },
    setItem() { throw new Error("storage is full"); },
    removeItem() { throw new Error("storage is off"); },
  };
  assert.doesNotThrow(() => markSessionStart("s", "name", broken));
  assert.doesNotThrow(() => markSessionClean(broken));
  assert.equal(uncleanStart(broken), null);
});
