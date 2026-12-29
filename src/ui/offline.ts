import { button, h } from "./dom.ts";

let root: HTMLElement | null = null;
let offlineNode: HTMLElement | null = null;
let updateNode: HTMLElement | null = null;

function container(): HTMLElement {
  if (!root?.isConnected) {
    root = h("div", { class: "app-notices" });
    document.body.append(root);
  }
  return root;
}

function syncOffline(): void {
  if (navigator.onLine) {
    offlineNode?.remove();
    offlineNode = null;
  } else if (!offlineNode) {
    offlineNode = h("div", { class: "app-notice offline", role: "status" },
      h("span", { class: "app-notice-text" }, h("strong", null, "Offline"), " Saved songs still work."));
    container().append(offlineNode);
  }
}

function showUpdate(reg: ServiceWorkerRegistration): void {
  if (updateNode?.isConnected) return;
  const reload = () => {
    const waiting = reg.waiting;
    if (!waiting) { location.reload(); return; }
    let done = false;
    const go = () => { if (done) return; done = true; location.reload(); };
    navigator.serviceWorker.addEventListener("controllerchange", go, { once: true });
    waiting.postMessage({ type: "SKIP_WAITING" });
  };
  updateNode = h("div", { class: "app-notice update", role: "status" },
    h("span", { class: "app-notice-text" }, h("strong", null, "Update ready"), " A new version is ready."),
    button("Reload", reload, { class: "primary sm" }));
  container().append(updateNode);
}

export function installOffline(): void {
  window.addEventListener("online", syncOffline);
  window.addEventListener("offline", syncOffline);
  syncOffline();
  const secure = location.protocol === "https:" || ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
  if (!("serviceWorker" in navigator) || !secure) return;
  void navigator.serviceWorker.register("./sw.js").then((reg) => {
    const offer = () => { if (reg.waiting && navigator.serviceWorker.controller) showUpdate(reg); };
    offer();
    reg.addEventListener("updatefound", () => {
      const worker = reg.installing;
      if (!worker) return;
      worker.addEventListener("statechange", () => {
        if (worker.state === "installed" && navigator.serviceWorker.controller) showUpdate(reg);
      });
    });
  }).catch(() => {});
}
