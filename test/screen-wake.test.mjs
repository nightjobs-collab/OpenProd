import test from "node:test";
import assert from "node:assert/strict";
import { watchScreenWake } from "../src/io/screen-wake.ts";

class FakeSentinel {
  released = false;
  releaseCalls = 0;
  listeners = new Map();
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  removeEventListener(type, fn) {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((x) => x !== fn));
  }
  fire(type) {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn();
  }
  async release() {
    this.releaseCalls++;
    if (this.released) return;
    this.released = true;
    this.fire("release");
  }
}

class FakeWakeLock {
  calls = 0;
  sentinels = [];
  failures = 0;
  gate = null;
  async request(type) {
    assert.equal(type, "screen");
    this.calls++;
    if (this.failures > 0) {
      this.failures--;
      throw new Error("NotAllowedError");
    }
    if (this.gate) await this.gate.promise;
    const s = new FakeSentinel();
    this.sentinels.push(s);
    return s;
  }
}

class FakePage extends EventTarget {
  visibilityState = "visible";
}

test("a screen lock is held while active and released on stop", async () => {
  const unsupported = watchScreenWake({ wakeLock: null, active: () => true });
  assert.equal(unsupported.supported, false);
  assert.equal(await unsupported.refresh(), "unavailable");
  unsupported.stop();

  const api = new FakeWakeLock();
  let active = false;
  const states = [];
  const wake = watchScreenWake({
    wakeLock: api,
    page: new FakePage(),
    active: () => active,
    onChange: (state) => states.push(state),
  });
  assert.equal(wake.supported, true);
  assert.equal(await wake.refresh(), "off");
  assert.equal(api.calls, 0);

  active = true;
  assert.equal(await wake.refresh(), "held");
  assert.equal(api.calls, 1);
  assert.equal(api.sentinels[0].released, false);
  assert.equal(await wake.refresh(), "held");
  assert.equal(api.calls, 1);

  active = false;
  assert.equal(await wake.refresh(), "off");
  assert.equal(api.sentinels[0].released, true);
  assert.equal(api.sentinels[0].releaseCalls, 1);
  assert.deepEqual(states, ["held", "off"]);
  wake.stop();
});

test("a screen lock is released when hidden and requested again when visible", async () => {
  const api = new FakeWakeLock();
  const page = new FakePage();
  const wake = watchScreenWake({ wakeLock: api, page, active: () => true });
  assert.equal(await wake.refresh(), "held");
  assert.equal(api.calls, 1);

  page.visibilityState = "hidden";
  page.dispatchEvent(new Event("visibilitychange"));
  await wake.refresh();
  assert.equal(wake.state(), "off");
  assert.equal(api.sentinels[0].released, true);

  page.visibilityState = "visible";
  page.dispatchEvent(new Event("visibilitychange"));
  await wake.refresh();
  assert.equal(wake.state(), "held");
  assert.equal(api.calls, 2);
  assert.equal(api.sentinels[1].released, false);
  wake.stop();
});

test("a denied request stays quiet and retries only when asked", async () => {
  const api = new FakeWakeLock();
  api.failures = 1;
  const wake = watchScreenWake({ wakeLock: api, active: () => true });
  assert.equal(await wake.refresh(), "denied");
  assert.equal(api.calls, 1);

  assert.equal(await wake.refresh(), "denied");
  assert.equal(api.calls, 1);

  api.failures = 1;
  assert.equal(await wake.retry(), "denied");
  assert.equal(api.calls, 2);
  assert.equal(await wake.retry(), "held");
  assert.equal(api.calls, 3);
  wake.stop();
});

test("a browser release is retried on a new active period", async () => {
  const api = new FakeWakeLock();
  let active = true;
  const wake = watchScreenWake({ wakeLock: api, active: () => active });
  assert.equal(await wake.refresh(), "held");
  assert.equal(api.calls, 1);

  const first = api.sentinels[0];
  first.released = true;
  first.fire("release");
  assert.equal(wake.state(), "off");
  assert.equal(await wake.refresh(), "off");
  assert.equal(api.calls, 1);

  active = false;
  await wake.refresh();
  active = true;
  assert.equal(await wake.refresh(), "held");
  assert.equal(api.calls, 2);
  wake.stop();
});

test("a late lock is released if playback stopped before it arrived", async () => {
  let releaseGate;
  const gate = { promise: new Promise((resolve) => { releaseGate = resolve; }) };
  const api = new FakeWakeLock();
  api.gate = gate;
  let active = true;
  const wake = watchScreenWake({ wakeLock: api, active: () => active });
  const pending = wake.refresh();
  await Promise.resolve();
  assert.equal(api.calls, 1);
  active = false;
  releaseGate();
  assert.equal(await pending, "off");
  assert.equal(api.sentinels[0].released, true);
  assert.equal(wake.state(), "off");
  wake.stop();
});
