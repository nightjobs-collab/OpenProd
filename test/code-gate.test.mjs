import test from "node:test";
import assert from "node:assert/strict";
import { CodeGate, HELD_NOTICE, UNREAD_CODE_KEY } from "../src/pattern/gate.ts";
import { demoProject } from "../src/core/project.ts";

function memory(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (k) => data.has(k) ? data.get(k) : null,
    setItem: (k, v) => { data.set(k, String(v)); },
    value: (k) => data.get(k) ?? null,
  };
}

test("live code from an imported project waits until Run, even after a reload", () => {
  const store = memory();
  const project = demoProject();
  const track = project.tracks.find((t) => t.code !== undefined);
  const code = 'globalThis.__openprodGateRan = 1; return s("bd")';
  track.code = code;
  delete globalThis.__openprodGateRan;

  const gate = new CodeGate(store);
  gate.holdProject(project);
  const blocked = gate.compile(code);
  assert.equal(blocked.held, true);
  assert.equal(blocked.error, HELD_NOTICE);
  assert.equal(globalThis.__openprodGateRan, undefined);
  assert.deepEqual(JSON.parse(store.value(UNREAD_CODE_KEY)), [code]);

  // A new page reads the same hold from storage.
  const restarted = new CodeGate(store);
  assert.equal(restarted.isHeld(code), true);
  assert.equal(restarted.compile(code).held, true);
  assert.equal(globalThis.__openprodGateRan, undefined);

  // Run releases this code, so it compiles and executes.
  restarted.release(code);
  const result = restarted.compile(code);
  assert.equal(result.held, undefined);
  assert.equal(result.error, undefined);
  assert.ok(result.pattern);
  assert.equal(globalThis.__openprodGateRan, 1);
  assert.deepEqual(JSON.parse(store.value(UNREAD_CODE_KEY)), []);
  delete globalThis.__openprodGateRan;
});

test("holding imported tracks leaves allowed code alone and ignores tracks without code", () => {
  const store = memory();
  const gate = new CodeGate(store);
  const allowed = 'globalThis.__openprodAllowed = 1; return s("bd")';
  gate.holdProject({ tracks: [{ code: allowed }] });
  gate.release(allowed);

  const imported = 'stack(s("bd"), s("cp"))';
  gate.holdProject({ tracks: [{}, { code: imported }] });
  assert.equal(gate.isHeld(allowed), false);
  assert.equal(gate.isHeld(imported), true);
  assert.deepEqual(JSON.parse(store.value(UNREAD_CODE_KEY)), [imported]);
  assert.ok(gate.compile(allowed).pattern);
  assert.equal(globalThis.__openprodAllowed, 1);
  delete globalThis.__openprodAllowed;
});

test("an unreadable or full store still holds code for this page", () => {
  const broken = {
    getItem() { throw new Error("storage is off"); },
    setItem() { throw new Error("storage is full"); },
  };
  const gate = new CodeGate(broken);
  const code = 'globalThis.__openprodBrokenStore = 1; return s("bd")';
  gate.holdProject({ tracks: [{ code }] });
  assert.equal(gate.isHeld(code), true);
  assert.equal(gate.compile(code).held, true);
  assert.equal(globalThis.__openprodBrokenStore, undefined);
});
