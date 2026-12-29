import { watchScreenWake, type ScreenWake, type ScreenWakeState, type WakeLockApi } from "../io/screen-wake.ts";
import { app } from "./app.ts";
import { h, button } from "./dom.ts";
import { rec } from "./recording.ts";
import { anyDeckPlaying, anyDeckRecording } from "./dj.ts";

let wake: ScreenWake | null = null;

export function busyForWake(): boolean {
  return !!(app.engine?.playing || rec.on || anyDeckPlaying() || anyDeckRecording());
}

export function installScreenWake(): void {
  if (wake || !app.ctx) return;
  const api = (navigator as Navigator & { wakeLock?: WakeLockApi | null }).wakeLock ?? null;
  wake = watchScreenWake({ wakeLock: api, page: document, active: busyForWake });
  const sync = () => { void wake?.refresh(); };
  app.on(sync);
  sync();
  window.setInterval(sync, 1000);
}

export function screenWakeState(): ScreenWakeState {
  return wake?.state() ?? "unavailable";
}

export function screenWakeSupported(): boolean {
  return !!wake?.supported;
}

export function retryScreenWake(): Promise<ScreenWakeState> {
  return wake ? wake.retry() : Promise.resolve("unavailable");
}

export function screenWakeSection(): HTMLElement {
  if (!wake?.supported) {
    return h("p", { class: "muted sm" }, "This browser does not support screen wake lock. The screen can still sleep during playback.");
  }
  const state = screenWakeState();
  const text = state === "held"
    ? "On. The screen stays awake while a song, deck or recording runs."
    : state === "denied"
      ? "Blocked by the browser. Allow wake lock for this site in the browser settings, then choose Try again."
      : "OpenProd asks the browser to keep the screen on while a song, deck or recording runs.";
  const retry = state === "denied" || (state === "off" && busyForWake());
  return h("div", { class: "stack" },
    h("p", { class: "muted sm" }, text),
    retry ? button("Try again", async () => { await retryScreenWake(); app.render(); }, { class: "sm" }) : null);
}
