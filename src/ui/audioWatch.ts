import { watchAudio, type AudioNotice } from "../io/audio-watch.ts";
import { ERROR_GUIDES } from "../io/error-guidance.ts";
import { app } from "./app.ts";
import { button, h, toastError } from "./dom.ts";
import { refreshAudioInput } from "./recording.ts";

let watch: ReturnType<typeof watchAudio> | null = null;
let currentNotice: AudioNotice | null = null;

async function recheckDevices(): Promise<void> {
  try { await app.out.refresh(); } catch { /* keep the current output */ }
  let lostInput = false;
  try { lostInput = await refreshAudioInput(); } catch { /* keep watching */ }
  if (lostInput) toastError(undefined, ERROR_GUIDES.audioInputLost);
  app.render();
}

export function installAudioWatch(): void {
  if (watch || !app.ctx) return;
  watch = watchAudio({
    ctx: app.ctx,
    page: document,
    devices: navigator.mediaDevices ?? null,
    checkDevices: recheckDevices,
    onChange: (next) => { currentNotice = next; app.render(); },
  });
  currentNotice = watch.notice();
}

export function audioBanner(): HTMLElement | null {
  const notice = currentNotice;
  if (!notice) return null;
  const reload = notice.action === "reload";
  const action = reload
    ? button("Reload", () => location.reload(), { class: "primary sm" })
    : button("Resume", async (e) => {
        const b = e.currentTarget as HTMLButtonElement;
        b.disabled = true;
        b.textContent = "Resuming...";
        try { await watch?.resume(); }
        catch (e) { toastError(e, ERROR_GUIDES.audioResume); }
        app.render();
      }, { class: "primary sm" });
  return h("div", { class: `save-banner audio-banner ${reload ? "blocking" : "warning"}`, role: "alert", "data-audio": notice.kind },
    h("div", { class: "save-banner-text" },
      h("strong", null, notice.title),
      h("span", null, notice.detail)),
    h("div", { class: "save-banner-actions" }, action));
}
