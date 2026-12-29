import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ERROR_GUIDES, UserError, errorText, guidanceFor, technicalDetail, troubleshootingHref,
} from "../src/io/error-guidance.ts";

const guides = Object.entries(ERROR_GUIDES).filter(([, value]) => typeof value !== "function");

test("every error guide follows the failed, cause and action pattern", () => {
  for (const [name, guide] of guides) {
    for (const part of [guide.failed, guide.cause, guide.action]) {
      assert.equal(typeof part, "string", name);
      assert.ok(part.trim().length > 5, `${name}: ${part}`);
      assert.ok(!/[.!?]$/.test(part), `${name} part should not end with punctuation: ${part}`);
      assert.ok(!part.includes(" — "), `${name} has an em dash`);
    }
    const text = errorText(guide);
    assert.equal(text.split(". ").length, 3, `${name}: ${text}`);
    assert.ok(text.endsWith("."), `${name}: ${text}`);
    assert.ok(!/[.!?]\.$/.test(text), `${name} has doubled punctuation: ${text}`);
  }
});

test("the suggestion examples now name a cause and an action", () => {
  const decode = errorText(ERROR_GUIDES.audioDecode);
  assert.equal(decode, "Could not decode that audio file. It may be damaged or use a format this browser does not support. Choose a WAV, MP3, OGG or FLAC file.");
  const connect = errorText(ERROR_GUIDES.togetherHostConnect);
  assert.equal(connect, "The connection did not work. A network between you may block direct connections. Make a new invite and try again.");
  for (const text of [decode, connect]) {
    assert.ok(text.includes(". "));
    assert.ok(text.endsWith("."));
  }
});

test("a user error keeps the first line friendly and the technical detail separate", () => {
  const raw = new TypeError("Failed to execute decodeAudioData: /Users/alice/Song.wav");
  const error = new UserError(ERROR_GUIDES.audioDecode, raw);
  assert.equal(error.message, errorText(ERROR_GUIDES.audioDecode));
  assert.ok(!error.message.includes("decodeAudioData"));
  assert.ok(!error.message.includes("alice"));
  const info = guidanceFor(error, ERROR_GUIDES.fileRead);
  assert.equal(info.text, errorText(ERROR_GUIDES.audioDecode));
  assert.equal(info.section, "a-file-will-not-open-or-play");
  assert.match(info.detail, /TypeError: Failed to execute decodeAudioData/);
  assert.ok(!info.detail.includes("alice"));
  assert.ok(!info.detail.includes("Song.wav"));
});

test("a plain exception gets the fallback text and keeps its technical detail", () => {
  const raw = new RangeError("out of memory");
  const info = guidanceFor(raw, ERROR_GUIDES.masterRun);
  assert.equal(info.text, errorText(ERROR_GUIDES.masterRun));
  assert.equal(info.section, "a-file-will-not-open-or-play");
  assert.equal(info.detail, "RangeError: out of memory");
  assert.equal(technicalDetail("plain detail"), "plain detail");
  assert.equal(guidanceFor(undefined, ERROR_GUIDES.unexpected).detail, undefined);
});

test("links point to real troubleshooting sections", () => {
  const md = readFileSync(new URL("../docs/troubleshooting.md", import.meta.url), "utf8");
  const slugs = new Set([...md.matchAll(/^##\s+(.*)$/gm)].map((match) =>
    match[1].toLowerCase().replace(/`/g, "").replace(/[^a-z0-9 -]/g, "").trim().replace(/\s+/g, "-")));
  for (const [name, guide] of guides) {
    if (!guide.section) continue;
    assert.ok(slugs.has(guide.section), `${name} links to missing section ${guide.section}`);
    assert.equal(troubleshootingHref(guide.section), `./docs/troubleshooting.html#${guide.section}`);
  }
  assert.match(errorText(ERROR_GUIDES.samplesLoad(1)), /^1 sample could not be loaded\. .+\. .+\.$/);
  assert.match(errorText(ERROR_GUIDES.samplesLoad(3)), /^3 samples could not be loaded\. /);
});
