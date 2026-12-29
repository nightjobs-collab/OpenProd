import { version as APP_VERSION } from "../../package.json";
import {
  browserName, errorLog, errorMessage, recordError, setErrorContextProvider, shortMessage,
  type ErrorContext, type ErrorEntry, type ErrorSource,
} from "../io/error-log.ts";
import { app } from "./app.ts";
import { button, h, icon, toast } from "./dom.ts";

const SOURCE_LABEL: Record<ErrorSource, string> = {
  toast: "Message",
  error: "Uncaught error",
  rejection: "Promise error",
};

function errorContext(): ErrorContext {
  const ctx = app.ctx;
  let audio = "not started";
  if (ctx) {
    const rate = ctx.sampleRate ? `${Math.round(ctx.sampleRate / 1000)} kHz` : "unknown rate";
    const parts = [ctx.state || "unknown", rate];
    if (app.engine) parts.push(app.engine.playing ? "playing" : "stopped");
    audio = parts.join(", ");
  }
  return {
    view: ctx ? app.view : "welcome",
    browser: browserName(navigator.userAgent || ""),
    version: APP_VERSION,
    audio,
  };
}

async function copyText(text: string): Promise<boolean> {
  let timer = 0;
  try {
    if (navigator.clipboard?.writeText) {
      const attempt = navigator.clipboard.writeText(text).then(() => true, () => false);
      const timeout = new Promise<boolean>((resolve) => { timer = window.setTimeout(() => resolve(false), 1000); });
      if (await Promise.race([attempt, timeout])) return true;
    }
  } catch { /* try the older copy path */ } finally {
    clearTimeout(timer);
  }
  try {
    const area = h("textarea", { value: text, readOnly: true, style: "position:fixed;left:-9999px;top:0" });
    document.body.append(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

function when(at: number): string {
  try {
    return new Date(at).toLocaleString();
  } catch {
    return new Date(at).toISOString();
  }
}

function entryView(entry: ErrorEntry): HTMLElement {
  return h("article", { class: "error-item" },
    h("div", { class: "error-meta" },
      h("time", { datetime: new Date(entry.at).toISOString() }, when(entry.at)),
      h("span", null, SOURCE_LABEL[entry.source]),
      h("span", null, `View: ${entry.view}`)),
    h("p", { class: "error-message" }, entry.message),
    h("p", { class: "error-context" }, `${entry.browser}. OpenProd ${entry.version}. Audio: ${entry.audio}.`));
}

export function installErrorHandlers(): void {
  if (typeof window === "undefined") return;
  const flag = "__openprodErrorHandlers" as const;
  const holder = window as unknown as Record<string, unknown>;
  if (holder[flag]) return;
  holder[flag] = true;
  setErrorContextProvider(errorContext);
  window.addEventListener("error", (event) => {
    const e = event as ErrorEvent;
    const message = errorMessage(e.error ?? e.message);
    recordError(message, "error");
    toast(`Unexpected error: ${shortMessage(message)}`, "error", false);
  });
  window.addEventListener("unhandledrejection", (event) => {
    const e = event as PromiseRejectionEvent;
    const message = errorMessage(e.reason);
    recordError(message, "rejection");
    toast(`Unexpected error: ${shortMessage(message)}`, "error", false);
  });
}

export function openErrorLog(): void {
  const status = h("p", { class: "error-status", role: "status" });
  const summary = h("p", { class: "error-log-summary" });
  const list = h("div", { class: "error-list" });
  const copy = button("Copy report", async () => {
    const ok = await copyText(errorLog.report(errorContext()));
    status.className = ok ? "error-status" : "error-status bad";
    status.textContent = ok ? "Report copied." : "Could not copy the report. Your browser blocked clipboard access.";
  }, { class: "primary" });
  const clear = button("Clear", () => {
    errorLog.clear();
    draw();
    status.className = "error-status";
    status.textContent = "Error log cleared.";
  });
  const dialog = h("dialog", { class: "song-dialog error-log-dialog", "aria-label": "Error log" });

  function draw() {
    const entries = errorLog.entries().slice().reverse();
    summary.textContent = entries.length
      ? `${entries.length} ${entries.length === 1 ? "error" : "errors"} kept in this tab.`
      : "No errors recorded in this tab.";
    clear.disabled = !entries.length;
    list.replaceChildren();
    if (!entries.length) list.append(h("p", { class: "muted sm" }, "No errors recorded."));
    else for (const entry of entries) list.append(entryView(entry));
  }

  dialog.append(
    h("div", { class: "song-line" }, h("h2", null, "Error log"), button(icon("x"), () => dialog.close(), { class: "ghost", title: "Close error log" })),
    h("p", { class: "muted sm" }, "Errors stay in this tab until you clear them or reload. Reports do not include song content, lyrics, recordings or file paths."),
    summary,
    list,
    status,
    h("div", { class: "song-line error-actions" }, button("Close", () => dialog.close()), clear, copy),
  );
  draw();
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
}
