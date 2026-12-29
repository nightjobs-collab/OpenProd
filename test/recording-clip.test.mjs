import { test } from "node:test";
import assert from "node:assert/strict";
import { CLIP_LEVEL, clipRangeText, clipSpans, findClipping } from "../src/core/clipping.ts";
import { shouldGuardClose } from "../src/core/close-guard.ts";
import { loadTake, stash, takeIndex } from "../src/core/clip-audio.ts";
import { demoProject, newClip } from "../src/core/project.ts";
import { parseProject } from "../src/io/songs.ts";

test("clipping counts samples at or near full scale", () => {
  const sr = 1000, x = new Float32Array(sr * 2);
  x[500] = CLIP_LEVEL; x[505] = -0.995;
  x[800] = 1;
  x[900] = 0.989; // below the near-full-scale limit
  const marks = findClipping([x], sr);
  assert.equal(marks.length, 2);
  assert.ok(Math.abs(marks[0].a - 0.5) < 1e-9 && Math.abs(marks[0].b - 0.506) < 1e-9);
  assert.equal(marks[0].n, 2);
  assert.ok(Math.abs(marks[1].a - 0.8) < 1e-9 && Math.abs(marks[1].b - 0.801) < 1e-9);
  assert.equal(marks[1].n, 1);
});

test("clipping merges nearby hits, counts stereo samples and respects the range", () => {
  const sr = 1000, x = new Float32Array(sr), y = new Float32Array(sr);
  x[100] = 1; x[150] = -1; // 50 ms apart: one range
  x[700] = 1; y[700] = -1; // both channels clipped in another range
  const all = findClipping([x, y], sr);
  assert.equal(all.length, 2);
  assert.equal(all[0].n, 2);
  assert.ok(Math.abs(all[0].a - 0.1) < 1e-9 && Math.abs(all[0].b - 0.151) < 1e-9);
  assert.equal(all[1].n, 2);
  const late = findClipping([x, y], sr, 0.5, 1);
  assert.equal(late.length, 1);
  assert.ok(Math.abs(late[0].a - 0.7) < 1e-9);
  assert.deepEqual(findClipping([x], sr, 0.8, 1), []);
});

test("clip marks become ranges in the take and short warning text", () => {
  const marks = [{ a: 5.5, b: 6, n: 4 }, { a: 7, b: 7.25, n: 2 }, { a: 9, b: 9.5, n: 3 }];
  assert.deepEqual(clipSpans(marks, 5.5), [{ a: 0, b: 0.5 }, { a: 1.5, b: 1.75 }, { a: 3.5, b: 4 }]);
  assert.equal(clipRangeText(marks, 5.5), "0:00.00 to 0:00.50, 0:01.50 to 0:01.75, and 1 more");
  assert.deepEqual(clipSpans([{ a: 1, b: 2, n: 1 }], 3), []);
  assert.equal(clipRangeText(undefined, 0), "");
});

test("switching takes keeps each take's clip marks", () => {
  const a = {
    s: "one", off: 0, gain: 0, fadeIn: 0, fadeOut: 0, warp: "off",
    clipMarks: [{ a: 1, b: 2, n: 2 }],
    takes: [
      { s: "one", off: 0, name: "Take 1", clipMarks: [{ a: 1, b: 2, n: 2 }] },
      { s: "two", off: 4, name: "Take 2", clipMarks: [{ a: 5, b: 6, n: 3 }] },
    ],
  };
  loadTake(a, 1);
  assert.equal(takeIndex(a), 1);
  assert.deepEqual(a.clipMarks, [{ a: 5, b: 6, n: 3 }]);
  a.clipMarks = [{ a: 5.25, b: 6.25, n: 4 }];
  stash(a);
  assert.deepEqual(a.takes[1].clipMarks, [{ a: 5.25, b: 6.25, n: 4 }]);
  loadTake(a, 0);
  assert.deepEqual(a.clipMarks, [{ a: 1, b: 2, n: 2 }]);
});

test("project files accept and validate clip marks", () => {
  const withMarks = (clipMarks) => {
    const p = demoProject();
    const c = { ...newClip("Take", 4, 0), audio: { s: "rec", off: 0, gain: 0, fadeIn: 0, fadeOut: 0, warp: "off", clipMarks } };
    p.tracks[0].pool = [c];
    p.tracks[0].lane.push({ clip: c.id, start: 0, len: 4 });
    return JSON.stringify(p);
  };
  const marks = [{ a: 1, b: 2, n: 3 }];
  assert.deepEqual(parseProject(withMarks(marks)).tracks[0].pool[0].audio.clipMarks, marks);
  assert.throws(() => parseProject(withMarks([{ a: 2, b: 1, n: 1 }])), /Invalid OpenProd project/);
  assert.throws(() => parseProject(withMarks([{ a: 1, b: 2, n: 0 }])), /Invalid OpenProd project/);
  assert.throws(() => parseProject(withMarks([{ a: 1, b: 2, n: 1.5 }])), /Invalid OpenProd project/);
});

test("the close guard asks only while recording or after a failed save", () => {
  assert.equal(shouldGuardClose(false, false), false);
  assert.equal(shouldGuardClose(true, false), true);
  assert.equal(shouldGuardClose(false, true), true);
  assert.equal(shouldGuardClose(true, true), true);
});
