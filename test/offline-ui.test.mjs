import test from "node:test";
import assert from "node:assert/strict";

class FakeText {
  constructor(text) { this.textContent = String(text); this.parent = null; }
  remove() { if (this.parent) { this.parent.children = this.parent.children.filter((c) => c !== this); this.parent = null; } }
}

class FakeElement {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.parent = null;
    this.className = "";
    this.attrs = new Map();
    this.listeners = new Map();
    this.connected = false;
  }
  get isConnected() { return this.connected || !!this.parent?.isConnected; }
  get textContent() { return this.children.map((c) => c.textContent).join(""); }
  set textContent(value) { this.children = [new FakeText(value)]; }
  appendChild(child) { child.parent = this; this.children.push(child); return child; }
  append(...children) { for (const child of children) this.appendChild(child); }
  remove() {
    if (this.parent) { this.parent.children = this.parent.children.filter((c) => c !== this); this.parent = null; }
    this.connected = false;
  }
  addEventListener(type, fn) { if (!this.listeners.has(type)) this.listeners.set(type, []); this.listeners.get(type).push(fn); }
  setAttribute(name, value) { this.attrs.set(name, String(value)); }
  getAttribute(name) { return this.attrs.get(name) ?? null; }
  click() { for (const fn of this.listeners.get("click") ?? []) fn({ currentTarget: this }); }
}

const find = (root, cls) => root.children.find((c) => c.className?.split(/\s+/).includes(cls));

test("offline notices show offline state and reload when an update is waiting", async () => {
  const saved = {
    window: Object.getOwnPropertyDescriptor(globalThis, "window"),
    document: Object.getOwnPropertyDescriptor(globalThis, "document"),
    navigator: Object.getOwnPropertyDescriptor(globalThis, "navigator"),
    location: Object.getOwnPropertyDescriptor(globalThis, "location"),
  };
  const document = { body: new FakeElement("body"), createElement: (tag) => new FakeElement(tag), createTextNode: (text) => new FakeText(text) };
  document.body.connected = true;
  const windowListeners = new Map();
  let online = false;
  let reloads = 0;
  let posted = null;
  const controller = {};
  const swListeners = new Map();
  const registrationListeners = new Map();
  const workerListeners = new Map();
  let waiting = null;
  let installing = null;
  const registration = {
    get waiting() { return waiting; },
    get installing() { return installing; },
    addEventListener(type, fn) { if (!registrationListeners.has(type)) registrationListeners.set(type, []); registrationListeners.get(type).push(fn); },
  };
  const worker = {
    state: "installing",
    postMessage(message) { posted = message; },
    addEventListener(type, fn) { if (!workerListeners.has(type)) workerListeners.set(type, []); workerListeners.get(type).push(fn); },
  };
  const serviceWorker = {
    controller,
    addEventListener(type, fn) { if (!swListeners.has(type)) swListeners.set(type, []); swListeners.get(type).push(fn); },
    async register(url) { assert.equal(url, "./sw.js"); return registration; },
  };
  const fireWindow = (type) => { for (const fn of windowListeners.get(type) ?? []) fn(); };
  const fireMap = (map, type) => { for (const fn of [...(map.get(type) ?? [])]) fn(); };

  Object.defineProperty(globalThis, "window", { configurable: true, value: { addEventListener(type, fn) { if (!windowListeners.has(type)) windowListeners.set(type, []); windowListeners.get(type).push(fn); } } });
  Object.defineProperty(globalThis, "document", { configurable: true, value: document });
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { get onLine() { return online; }, serviceWorker } });
  Object.defineProperty(globalThis, "location", { configurable: true, value: { protocol: "https:", reload() { reloads++; } } });

  try {
    const { installOffline } = await import("../src/ui/offline.ts");
    installOffline();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const root = find(document.body, "app-notices");
    assert.ok(root);
    let offline = find(root, "offline");
    assert.ok(offline);
    assert.equal(offline.getAttribute("role"), "status");
    assert.match(offline.textContent, /Offline/);
    assert.match(offline.textContent, /Saved songs still work/);

    online = true;
    fireWindow("online");
    offline = find(root, "offline");
    assert.equal(offline, undefined);

    installing = worker;
    fireMap(registrationListeners, "updatefound");
    worker.state = "installed";
    fireMap(workerListeners, "statechange");
    const update = find(root, "update");
    assert.ok(update);
    assert.equal(update.getAttribute("role"), "status");
    assert.match(update.textContent, /Update ready/);
    const reload = update.children.find((c) => c.tagName === "BUTTON");
    assert.equal(reload?.textContent, "Reload");

    waiting = worker;
    reload.click();
    assert.deepEqual(posted, { type: "SKIP_WAITING" });
    fireMap(swListeners, "controllerchange");
    assert.equal(reloads, 1);
  } finally {
    for (const [name, descriptor] of Object.entries(saved)) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  }
});
