import test from "node:test";
import assert from "node:assert/strict";
import { audioNotice, formatRate, inputLost, watchAudio } from "../src/io/audio-watch.ts";

class FakeContext extends EventTarget {
  state = "suspended";
  sampleRate = 48000;
  resumeCalls = 0;
  failResume = false;
  async resume() {
    this.resumeCalls++;
    if (this.failResume) throw new Error("blocked");
    this.state = "running";
    this.dispatchEvent(new Event("statechange"));
  }
}
class FakePage extends EventTarget {
  visibilityState = "visible";
}
class FakeDevices extends EventTarget {}

test("audioNotice asks for a resume when audio is suspended or interrupted", () => {
  assert.equal(audioNotice("running", 48000, 48000), null);
  const suspended = audioNotice("suspended", 48000, 48000);
  assert.equal(suspended?.title, "Audio stopped");
  assert.equal(suspended?.action, "resume");
  assert.match(suspended?.detail ?? "", /Choose Resume/);
  const interrupted = audioNotice("interrupted", 48000, 48000);
  assert.equal(interrupted?.title, "Audio stopped");
  assert.equal(interrupted?.action, "resume");
  assert.match(interrupted?.detail ?? "", /interrupted/);
});

test("audioNotice asks for a reload when closed or sample rate changes", () => {
  const closed = audioNotice("closed", 48000, 48000);
  assert.equal(closed?.action, "reload");
  assert.match(closed?.title ?? "", /Audio stopped/);
  assert.match(closed?.detail ?? "", /Reload/);
  const changed = audioNotice("running", 96000, 48000);
  assert.equal(changed?.kind, "reload");
  assert.equal(changed?.action, "reload");
  assert.match(changed?.title ?? "", /Reload/);
  assert.match(changed?.detail ?? "", /48 kHz/);
  assert.match(changed?.detail ?? "", /96 kHz/);
  assert.match(changed?.detail ?? "", /Reload/);
  assert.equal(formatRate(44100), "44.1 kHz");
  assert.equal(formatRate(0), "unknown rate");
});

test("inputLost spots ended streams and missing named devices", () => {
  assert.equal(inputLost("", [], false), false);
  assert.equal(inputLost("mic1", [{ id: "mic1" }], false), false);
  assert.equal(inputLost("mic1", [{ id: "mic1" }], true), true);
  assert.equal(inputLost("mic1", [], false), true);
  assert.equal(inputLost("", [], true), true);
});

test("watchAudio follows context, page and device events", async () => {
  const ctx = new FakeContext();
  const page = new FakePage();
  const devices = new FakeDevices();
  const notices = [];
  let checks = 0;
  const watcher = watchAudio({
    ctx,
    page,
    devices,
    checkDevices: async () => { checks++; },
    onChange: (notice) => notices.push(notice),
  });
  assert.equal(watcher.notice()?.action, "resume");
  assert.equal(notices.length, 1);

  ctx.state = "running";
  ctx.dispatchEvent(new Event("statechange"));
  assert.equal(watcher.notice(), null);
  assert.equal(notices.at(-1), null);

  ctx.state = "interrupted";
  ctx.dispatchEvent(new Event("statechange"));
  assert.equal(watcher.notice()?.title, "Audio stopped");
  assert.match(watcher.notice()?.detail ?? "", /interrupted/);
  await watcher.resume();
  assert.equal(ctx.resumeCalls, 1);
  assert.equal(ctx.state, "running");
  assert.equal(watcher.notice(), null);

  page.visibilityState = "hidden";
  page.dispatchEvent(new Event("visibilitychange"));
  await Promise.resolve();
  assert.equal(checks, 0);
  page.visibilityState = "visible";
  page.dispatchEvent(new Event("visibilitychange"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(checks, 1);

  ctx.sampleRate = 96000;
  devices.dispatchEvent(new Event("devicechange"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(checks, 2);
  assert.equal(watcher.notice()?.action, "reload");
  assert.match(watcher.notice()?.detail ?? "", /48 kHz/);
  assert.match(watcher.notice()?.detail ?? "", /96 kHz/);

  ctx.sampleRate = 48000;
  ctx.dispatchEvent(new Event("statechange"));
  assert.equal(watcher.notice(), null);

  watcher.stop();
  ctx.state = "suspended";
  ctx.dispatchEvent(new Event("statechange"));
  devices.dispatchEvent(new Event("devicechange"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(watcher.notice(), null);
  assert.equal(notices.at(-1), null);
  assert.equal(checks, 2);
});

test("watchAudio keeps the notice when resume fails", async () => {
  const ctx = new FakeContext();
  ctx.failResume = true;
  const watcher = watchAudio({ ctx });
  assert.equal(watcher.notice()?.action, "resume");
  await assert.rejects(watcher.resume(), /blocked/);
  assert.equal(ctx.resumeCalls, 1);
  assert.equal(watcher.notice()?.action, "resume");
  watcher.stop();
});

test("watchAudio does not resume when a reload is needed", async () => {
  const ctx = new FakeContext();
  ctx.state = "running";
  const watcher = watchAudio({ ctx });
  ctx.sampleRate = 44100;
  watcher.refresh();
  assert.equal(watcher.notice()?.action, "reload");
  await watcher.resume();
  assert.equal(ctx.resumeCalls, 0);
  assert.equal(watcher.notice()?.action, "reload");
  watcher.stop();
});
