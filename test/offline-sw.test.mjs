import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const SOURCE = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");
const BASE = "https://example.test/app/";
const INDEX_HTML = `<!doctype html><html><head><title>OpenProd</title><link rel="manifest" href="./manifest.webmanifest"><link rel="icon" href="./icon.svg"><link rel="apple-touch-icon" href="/icon-192.png"><link rel="stylesheet" href="./assets/app.css"><link rel="preconnect" href="https://cdn.example"></head><body><script type="module" src="./assets/app.js"></script></body></html>`;
const OFFLINE_HTML = `<!doctype html><html><body><h1>OpenProd is offline</h1></body></html>`;

const response = (body, status = 200, type = "text/html") => new Response(body, { status, headers: { "Content-Type": type } });

function defaultFetch(input) {
  const url = new URL(typeof input === "string" ? input : input.url, BASE).href;
  const files = {
    [new URL("./", BASE).href]: response(INDEX_HTML),
    [new URL("./index.html", BASE).href]: response(INDEX_HTML),
    [new URL("./offline.html", BASE).href]: response(OFFLINE_HTML),
    [new URL("./manifest.webmanifest", BASE).href]: response("{}", 200, "application/manifest+json"),
    [new URL("./icon.svg", BASE).href]: response("<svg/>", 200, "image/svg+xml"),
    [new URL("/icon-192.png", BASE).href]: response("png", 200, "image/png"),
    [new URL("./assets/app.js", BASE).href]: response("console.log('app')", 200, "text/javascript"),
    [new URL("./assets/app.css", BASE).href]: response("body{}", 200, "text/css"),
  };
  const found = files[url];
  return Promise.resolve(found ? found.clone() : response("Not found", 404, "text/plain"));
}

function createWorker(options = {}) {
  const cacheStore = new Map();
  let fetchImpl = options.fetch ?? defaultFetch;
  let skipWaitingCalls = 0;
  let claimCalls = 0;
  const listeners = new Map();
  const resolve = (request) => new URL(typeof request === "string" ? request : request.url, BASE).href;

  for (const [name, entries] of Object.entries(options.caches ?? {})) {
    cacheStore.set(name, new Map(Object.entries(entries).map(([url, res]) => [new URL(url, BASE).href, res.clone()])));
  }

  const cacheFor = (name) => {
    const store = cacheStore.get(name);
    return {
      async put(request, res) { store.set(resolve(request), res.clone()); },
      async match(request, opts = {}) {
        const key = resolve(request);
        if (store.has(key)) return store.get(key).clone();
        if (opts.ignoreSearch) {
          const want = new URL(key);
          want.search = "";
          for (const [cachedKey, res] of store) {
            const have = new URL(cachedKey);
            have.search = "";
            if (have.href === want.href) return res.clone();
          }
        }
        return undefined;
      },
      async addAll(urls) {
        for (const url of urls) {
          const res = await fetchImpl(url);
          if (!res.ok) throw new Error(`Failed to cache ${url}: ${res.status}`);
          store.set(resolve(url), res.clone());
        }
      },
    };
  };

  const caches = {
    async open(name) {
      if (!cacheStore.has(name)) cacheStore.set(name, new Map());
      return cacheFor(name);
    },
    async keys() { return [...cacheStore.keys()]; },
    async delete(name) { return cacheStore.delete(name); },
    async match(request, opts = {}) {
      for (const name of cacheStore.keys()) {
        const hit = await cacheFor(name).match(request, opts);
        if (hit) return hit;
      }
      return undefined;
    },
  };

  const self = {
    location: { origin: new URL(BASE).origin, href: new URL("sw.js", BASE).href },
    addEventListener(type, fn) { listeners.set(type, fn); },
    skipWaiting() { skipWaitingCalls++; return Promise.resolve(); },
    clients: { claim() { claimCalls++; return Promise.resolve(); } },
  };

  vm.runInNewContext(SOURCE, {
    self, caches, fetch: (input, init) => fetchImpl(input, init), Response, Headers, URL, console,
  }, { filename: "public/sw.js" });

  const fire = async (type, extra = {}) => {
    const waits = [];
    const event = {
      ...extra,
      waits,
      response: null,
      waitUntil(promise) { waits.push(Promise.resolve(promise)); },
      respondWith(promise) { this.response = Promise.resolve(promise); },
    };
    const fn = listeners.get(type);
    assert.ok(fn, `missing ${type} listener`);
    await fn(event);
    await Promise.all(waits);
    return event;
  };

  return {
    caches,
    fire,
    skipWaiting: () => skipWaitingCalls,
    claims: () => claimCalls,
    setFetch: (fn) => { fetchImpl = fn; },
  };
}

const request = (url, mode = "cors", headers = new Headers()) => ({
  url: new URL(url, BASE).href,
  method: "GET",
  mode,
  headers,
});

test("install caches the app shell and assets, skips other sites, and waits for activation", async () => {
  const worker = createWorker({
    caches: {
      "openprod-v1": { "./old.js": response("old", 200, "text/javascript") },
      "other-cache": { "./other.js": response("other", 200, "text/javascript") },
    },
  });
  await worker.fire("install");
  assert.equal(worker.skipWaiting(), 0);
  const keys = (await worker.caches.keys()).sort();
  assert.deepEqual(keys, ["openprod-v1", "openprod-v3", "other-cache"]);

  const cache = await worker.caches.open("openprod-v3");
  assert.ok(await cache.match("./"));
  assert.ok(await cache.match("./index.html"));
  assert.ok(await cache.match("./offline.html"));
  assert.ok(await cache.match("./manifest.webmanifest"));
  assert.ok(await cache.match("./icon.svg"));
  assert.ok(await cache.match("/icon-192.png"));
  assert.ok(await cache.match("./assets/app.js"));
  assert.ok(await cache.match("./assets/app.css"));
  assert.equal(await cache.match("https://cdn.example/x.js"), undefined);

  await worker.fire("activate");
  assert.deepEqual((await worker.caches.keys()).sort(), ["openprod-v3", "other-cache"]);
  assert.equal(worker.claims(), 1);

  await worker.fire("message", { data: { type: "SKIP_WAITING" } });
  assert.equal(worker.skipWaiting(), 1);
});

test("fetch caches only successful responses and skips range and cross-origin requests", async () => {
  const worker = createWorker({
    fetch: (input) => {
      const url = new URL(typeof input === "string" ? input : input.url, BASE).href;
      if (url.endsWith("/good.js")) return Promise.resolve(response("ok", 200, "text/javascript"));
      if (url.endsWith("/bad.js")) return Promise.resolve(response("error", 500, "text/plain"));
      if (url.endsWith("/partial.js")) return Promise.resolve(response("part", 206, "text/javascript"));
      return defaultFetch(input);
    },
  });

  let event = await worker.fire("fetch", { request: request("./good.js") });
  assert.equal((await event.response).status, 200);
  let cache = await worker.caches.open("openprod-v3");
  assert.equal(await (await cache.match("./good.js"))?.text(), "ok");

  event = await worker.fire("fetch", { request: request("./bad.js") });
  assert.equal((await event.response).status, 500);
  assert.equal(await cache.match("./bad.js"), undefined);

  event = await worker.fire("fetch", { request: request("./partial.js") });
  assert.equal((await event.response).status, 206);
  assert.equal(await cache.match("./partial.js"), undefined);

  event = await worker.fire("fetch", { request: request("./good.js", "cors", new Headers([["range", "bytes=0-10"]])) });
  assert.equal(event.response, null);

  event = await worker.fire("fetch", { request: request("https://other.test/x.js") });
  assert.equal(event.response, null);
});

test("offline navigation returns the cached app, then the offline page", async () => {
  let offline = false;
  const worker = createWorker({
    fetch: (input) => offline ? Promise.reject(new TypeError("Failed to fetch")) : defaultFetch(input),
  });
  await worker.fire("install");
  offline = true;

  let event = await worker.fire("fetch", { request: request("./", "navigate") });
  let res = await event.response;
  assert.equal(res.status, 200);
  assert.match(await res.text(), /<title>OpenProd<\/title>/);

  event = await worker.fire("fetch", { request: request("./docs/not-cached.html", "navigate") });
  res = await event.response;
  assert.equal(res.status, 200);
  assert.match(await res.text(), /<title>OpenProd<\/title>/);

  const offlineOnly = createWorker({
    caches: { "openprod-v3": { "./offline.html": response(OFFLINE_HTML) } },
    fetch: () => Promise.reject(new TypeError("Failed to fetch")),
  });
  event = await offlineOnly.fire("fetch", { request: request("./somewhere", "navigate") });
  res = await event.response;
  assert.equal(res.status, 200);
  assert.match(await res.text(), /OpenProd is offline/);

  const empty = createWorker({
    caches: { "openprod-v3": {} },
    fetch: () => Promise.reject(new TypeError("Failed to fetch")),
  });
  event = await empty.fire("fetch", { request: request("./somewhere", "navigate") });
  res = await event.response;
  assert.equal(res.status, 503);
  assert.match(await res.text(), /offline/i);
});

test("offline asset misses fail normally while cached assets still load", async () => {
  let offline = false;
  const worker = createWorker({
    fetch: (input) => offline ? Promise.reject(new TypeError("Failed to fetch")) : defaultFetch(input),
  });

  let event = await worker.fire("fetch", { request: request("./assets/app.js") });
  assert.equal((await event.response).status, 200);
  offline = true;

  event = await worker.fire("fetch", { request: request("./assets/app.js") });
  const res = await event.response;
  assert.equal(res.status, 200);
  assert.match(await res.text(), /console\.log/);

  event = await worker.fire("fetch", { request: request("./assets/missing.js") });
  await assert.rejects(event.response, /Failed to fetch/);
});
