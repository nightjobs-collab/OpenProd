import test from "node:test";
import assert from "node:assert/strict";
import {
  ERROR_LOG_LIMIT, browserName, createErrorLog, errorLog, errorMessage, recordError,
  scrubMessage, setErrorContextProvider, shortMessage,
} from "../src/io/error-log.ts";

const errorTextSample = () => "Could not decode that audio file. It may be damaged. Choose another file.";

const context = { view: "arrange", browser: "Chrome 131", version: "0.3.0", audio: "running, 48 kHz, playing" };

test("browserName names common browsers", () => {
  assert.equal(browserName("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36"), "Chrome 131");
  assert.equal(browserName("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 HeadlessChrome/131.0.0.0 Safari/537.36"), "Chrome 131");
  assert.equal(browserName("Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0"), "Firefox 133");
  assert.equal(browserName("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.1 Safari/605.1.15"), "Safari 18");
  assert.equal(browserName("Mozilla/5.0 Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0"), "Edge 131");
  assert.equal(browserName("Mozilla/5.0 Chrome/130.0.0.0 Safari/537.36 OPR/115.0.0.0"), "Opera 115");
  assert.equal(browserName("Something else"), "Unknown browser");
});

test("scrubMessage removes file paths and local data links", () => {
  const raw = "Could not open C:\\Users\\Alice\\Song.wav and /Users/alice/song.wav from file:///home/alice/song.wav data:audio/wav;base64,AAAA blob:https://app/123";
  const clean = scrubMessage(raw);
  for (const bad of ["Alice", "alice", "Song.wav", "song.wav", "base64", "file://", "data:", "blob:"]) {
    assert.ok(!clean.includes(bad), clean);
  }
  assert.ok(clean.includes("<path>"));
  assert.ok(clean.includes("<data>"));
  assert.ok(clean.includes("<blob>"));
  assert.ok(!scrubMessage("x ".repeat(500)).includes("x".repeat(700)));
});

test("errorMessage uses messages and drops extra object fields", () => {
  assert.equal(errorMessage(new TypeError("bad value")), "TypeError: bad value");
  assert.equal(errorMessage({ message: "boom", song: "Secret lyrics", path: "/Users/me/x" }), "boom");
  const safe = errorMessage({ song: "Secret lyrics", lyrics: "la la" });
  assert.ok(!safe.includes("Secret"));
  assert.ok(!safe.includes("la la"));
  assert.equal(errorMessage("plain problem"), "plain problem");
  assert.equal(errorMessage(null), "Unknown error");
});

test("shortMessage makes a short single-line message", () => {
  assert.equal(shortMessage("a\n\nb"), "a b");
  const short = shortMessage("x".repeat(200), 20);
  assert.equal(short.length, 20);
  assert.ok(short.endsWith("..."));
});

test("error log keeps the last entries and formats a report with context", () => {
  assert.equal(ERROR_LOG_LIMIT, 20);
  let t = 1000;
  const log = createErrorLog({ limit: 3, now: () => (t += 1000) });
  log.add("first", "toast", context);
  log.add("second", "error", { ...context, view: "mixer", audio: "suspended, 48 kHz, stopped" });
  log.add("third /Users/alice/song.wav", "rejection", context);
  log.add("fourth", "toast", { ...context, view: "master" });
  assert.equal(log.size(), 3);
  assert.deepEqual(log.entries().map((entry) => entry.message), ["second", "third <path>", "fourth"]);
  const copy = log.entries();
  copy.pop();
  assert.equal(log.size(), 3);

  const report = log.report(context, 9000);
  for (const bit of [
    "OpenProd error report",
    "Generated: 1970-01-01T00:00:09.000Z",
    "Errors: 3",
    "App version: 0.3.0",
    "Browser: Chrome 131",
    "View: arrange",
    "Audio: running, 48 kHz, playing",
    "1. 1970-01-01T00:00:03.000Z [error]",
    "Message: second",
    "View: mixer",
    "Audio: suspended, 48 kHz, stopped",
    "3. 1970-01-01T00:00:05.000Z [toast]",
    "Message: fourth",
    "View: master",
  ]) assert.ok(report.includes(bit), bit);
  assert.ok(!report.includes("alice"));
  assert.ok(!report.includes("song.wav"));

  log.clear();
  assert.equal(log.size(), 0);
  const empty = log.report(context, 10000);
  assert.match(empty, /Errors: 0/);
  assert.match(empty, /No errors recorded/);
});

test("error log keeps technical detail separate and scrubs it", () => {
  const log = createErrorLog({ now: () => 5000 });
  const entry = log.add(
    errorTextSample(),
    "toast",
    { ...context, view: "master" },
    "TypeError: decode failed at C:\\Users\\Alice\\song.wav",
  );
  assert.equal(entry.message, errorTextSample());
  assert.equal(entry.detail, "TypeError: decode failed at <path>");
  const report = log.report(context, 5000);
  assert.ok(report.includes(`Message: ${errorTextSample()}`));
  assert.ok(report.includes("Detail: TypeError: decode failed at <path>"));
  assert.ok(!report.includes("Alice"));
  assert.ok(!report.includes("song.wav"));
});

test("recordError uses the active context provider", () => {
  errorLog.clear();
  setErrorContextProvider(() => ({ ...context, view: "dj", audio: "running, 44 kHz, stopped" }));
  const entry = recordError("failure /Users/alice/private.wav", "rejection", "TypeError: /Users/alice/private.wav");
  assert.equal(entry.view, "dj");
  assert.equal(entry.source, "rejection");
  assert.equal(entry.detail, "TypeError: <path>");
  assert.ok(!entry.message.includes("alice"));
  const report = errorLog.report();
  assert.ok(report.includes("View: dj"));
  assert.ok(report.includes("Audio: running, 44 kHz, stopped"));
  assert.ok(!report.includes("private.wav"));
  assert.ok(report.includes("Detail: TypeError: <path>"));
  errorLog.clear();
});
