// Offline support: cache successful responses, fall back only for page navigation,
// and remove old cache versions when a new worker activates.
const CACHE_PREFIX = "openprod-";
const CACHE = `${CACHE_PREFIX}v3`;
const SHELL = ["./", "./offline.html"];

async function cacheShell(cache) {
  const index = await fetch("./index.html", { cache: "reload" });
  if (!index.ok) throw new Error(`Could not fetch the home page: ${index.status}`);
  const html = await index.clone().text();
  const urls = new Set(SHELL);
  for (const match of html.matchAll(/(?:src|href)="((?:\.\/|\/(?!\/))[^"]+)"/g)) urls.add(match[1]);
  await cache.addAll([...urls]);
  await cache.put("./index.html", index);
}

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then(cacheShell));
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE).map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") self.skipWaiting();
});

async function cachedNavigation(cache, request) {
  const hit = await cache.match(request, { ignoreSearch: true });
  if (hit) return hit;
  const app = await cache.match("./index.html") || await cache.match("./");
  if (app) return app;
  const offline = await cache.match("./offline.html");
  if (offline) return offline;
  return new Response("<!doctype html><html lang=\"en\"><meta charset=\"utf-8\"><title>OpenProd is offline</title><body><h1>OpenProd is offline</h1><p>Connect to the internet, then try again. Saved songs on this device are safe.</p></body></html>", {
    status: 503,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.endsWith("/sw.js") || request.headers.has("range")) return;
  event.respondWith((async () => {
    try {
      const response = await fetch(request);
      if (response.ok && response.status !== 206 && !response.headers.has("Content-Range")) {
        try {
          const cache = await caches.open(CACHE);
          await cache.put(request, response.clone());
        } catch { /* keep the network response */ }
      }
      return response;
    } catch (error) {
      const cache = await caches.open(CACHE);
      const cached = await cache.match(request);
      if (cached) return cached;
      if (request.mode === "navigate") return cachedNavigation(cache, request);
      throw error;
    }
  })());
});
