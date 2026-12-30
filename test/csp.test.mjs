import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { requestAllowed, trustedOriginsOf } from "../desktop/policy.mjs";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");

function policy() {
  const match = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/i);
  assert.ok(match, "index.html has a content security policy");
  return match[1];
}

function directives(text) {
  return new Map(text.split(";").map((part) => part.trim()).filter(Boolean).map((part) => {
    const [name, ...values] = part.split(/\s+/);
    return [name, values.join(" ")];
  }));
}

test("the web build blocks objects, base changes, frames and form posts", () => {
  const policyText = policy();
  const rules = directives(policyText);
  assert.equal(rules.get("object-src"), "'none'");
  assert.equal(rules.get("base-uri"), "'none'");
  assert.equal(rules.get("frame-src"), "'none'");
  assert.equal(rules.get("form-action"), "'none'");
  assert.equal(rules.get("default-src"), "'self'");
  assert.equal(rules.get("worker-src"), "'self' blob:");
  assert.match(rules.get("script-src") ?? "", /'unsafe-eval'/);
  assert.match(rules.get("script-src") ?? "", /https:/);
  assert.match(rules.get("connect-src") ?? "", /https:/);
});

test("web and desktop policies allow live coding and local work", () => {
  const policyText = policy();
  assert.match(policyText, /script-src[^;]*'self'[^;]*'unsafe-eval'/);
  assert.match(policyText, /connect-src[^;]*ws:\/\/127\.0\.0\.1:\*/);
  assert.match(policyText, /connect-src[^;]*http:\/\/localhost:\*/);
});

test("the desktop network policy allows trusted plugin origins, the sample host and localhost", () => {
  const trusted = trustedOriginsOf(["https://cdn.example/plugin/index.js"]);
  assert.equal(requestAllowed("https://cdn.example/plugin/index.js", trusted), true);
  assert.equal(requestAllowed("https://cdn.example/plugin/helper.js", trusted), true);
  assert.equal(requestAllowed("https://evil.example/plugin.js", trusted), false);
  assert.equal(requestAllowed("wss://evil.example/socket", trusted), false);
  assert.equal(requestAllowed("https://raw.githubusercontent.com/sgossner/VCSL/x.wav", trusted), true);
  assert.equal(requestAllowed("https://raw.githubusercontent.com.evil.test/x.wav", trusted), false);
  assert.equal(requestAllowed("http://localhost:5170/plugin.js", trusted), true);
  assert.equal(requestAllowed("http://127.0.0.1:7400/ws", trusted), true);
  assert.equal(requestAllowed("ws://127.0.0.1:7400", trusted), true);
  assert.equal(requestAllowed("ws://[::1]:7400", trusted), true);
  assert.equal(requestAllowed("app://openprod/assets/app.js", trusted), true);
  assert.equal(requestAllowed("blob:app://openprod/123", trusted), true);
  assert.equal(requestAllowed("not a url", trusted), false);
});

test("only http and https plugin addresses become trusted origins", () => {
  assert.deepEqual(
    [...trustedOriginsOf(["javascript:alert(1)", "file:///plugin.js", "not a url", 4, "https://Plugin.Example/a.js"])],
    ["https://plugin.example"],
  );
  assert.equal(trustedOriginsOf("https://plugin.example/a.js").size, 0);
});
