import test from "node:test";
import assert from "node:assert/strict";
import {
  PLUGIN_TRUST_KEY, distrustPlugin, isPluginTrusted, pluginSource, syncPluginTrust, trustPlugin, trustedPlugins,
} from "../src/io/plugin-trust.ts";

function memory(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (k) => data.has(k) ? data.get(k) : null,
    setItem: (k, v) => { data.set(k, String(v)); },
    value: (k) => data.get(k) ?? null,
  };
}

test("plugin trust covers one exact address, not its whole site", () => {
  const store = memory();
  const quiet = "https://plugins.example/quiet/index.js";
  const loud = "https://plugins.example/loud/index.js";

  assert.equal(isPluginTrusted(quiet, store), false);
  assert.equal(trustPlugin(quiet, store), true);
  assert.equal(isPluginTrusted(quiet, store), true);
  assert.equal(isPluginTrusted(loud, store), false);
  assert.equal(isPluginTrusted(`${quiet}?v=2`, store), false);
  assert.equal(isPluginTrusted("https://plugins.example/other/quiet/index.js", store), false);
  assert.equal(isPluginTrusted("https://PLUGINS.example:443/quiet/index.js", store), true);
  assert.deepEqual(trustedPlugins(store), [quiet]);

  // A version in the address is a separate source.
  assert.equal(trustPlugin(`${quiet}?v=2`, store), true);
  assert.equal(isPluginTrusted(`${quiet}?v=2`, store), true);
  assert.equal(isPluginTrusted(`${quiet}?v=3`, store), false);

  assert.equal(distrustPlugin(quiet, store), true);
  assert.equal(isPluginTrusted(quiet, store), false);
  assert.equal(isPluginTrusted(`${quiet}?v=2`, store), true);
  assert.deepEqual(trustedPlugins(store), [`${quiet}?v=2`]);
});

test("the desktop bridge receives the exact trust list when it changes", () => {
  const store = memory();
  const quiet = "https://plugins.example/quiet/index.js";
  const loud = "https://plugins.example/loud/index.js";
  const seen = [];
  const had = "openprodDesktop" in globalThis;
  const previous = globalThis.openprodDesktop;
  try {
    globalThis.openprodDesktop = { trustChanged: (urls) => seen.push([...urls]) };
    assert.equal(trustPlugin(quiet, store), true);
    assert.equal(trustPlugin(loud, store), true);
    assert.equal(distrustPlugin(quiet, store), true);
    syncPluginTrust(store);
  } finally {
    if (had) globalThis.openprodDesktop = previous;
    else delete globalThis.openprodDesktop;
  }
  assert.deepEqual(seen, [[quiet], [quiet, loud], [loud], [loud]]);
});

test("old site-wide approvals and bad addresses do not grant trust", () => {
  const store = memory({ "openprod-plugin-sites": JSON.stringify(["https://plugins.example"]) });
  const quiet = "https://plugins.example/quiet/index.js";
  assert.equal(isPluginTrusted(quiet, store), false);
  assert.equal(pluginSource("javascript:alert(1)"), "");
  assert.equal(pluginSource("not a url"), "");
  assert.equal(trustPlugin("javascript:alert(1)", store), false);
  assert.equal(isPluginTrusted(quiet, store), false);
});

test("unreadable trust data is ignored and a full store does not grant trust", () => {
  const corrupt = memory({ [PLUGIN_TRUST_KEY]: "{not json" });
  assert.deepEqual(trustedPlugins(corrupt), []);
  assert.equal(isPluginTrusted("https://plugins.example/quiet/index.js", corrupt), false);

  const broken = {
    getItem() { return "[]"; },
    setItem() { throw new Error("storage is full"); },
  };
  assert.equal(trustPlugin("https://plugins.example/quiet/index.js", broken), false);
  assert.deepEqual(trustedPlugins(broken), []);
});
