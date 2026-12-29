import { saved } from "../io/songs.ts";
import { freeSpace, formatSize } from "../io/save-health.ts";
import { app } from "./app.ts";
import { ERROR_GUIDES } from "../io/error-guidance.ts";
import { button, guideLink, h, toast, toastError } from "./dom.ts";
import { EXPORT_CANCELLED, exportProject } from "./files.ts";

function sendExport() {
  void exportProject().then((ok) => {
    if (!ok) toast(EXPORT_CANCELLED);
  }, (e) => toastError(e, ERROR_GUIDES.exportProject));
}

// A row above the studio when saving, history or free space needs attention. The save-failed row stays until a save works.
export function saveBanner(): HTMLElement | null {
  if (app.status === "Save failed") {
    return h("div", { class: "save-banner blocking", role: "alert", "data-health": "save-failed" },
      h("div", { class: "save-banner-text" },
        h("strong", null, "Save failed. This browser could not store the song."),
        h("span", null, "Export your project now. Then free some space or check browser storage and choose Try again. ", guideLink("save-failed-or-storage-is-almost-full"))),
      h("div", { class: "save-banner-actions" },
        button("Export project", sendExport, { class: "primary sm" }),
        button("Try again", async (e) => {
          const b = e.currentTarget as HTMLButtonElement;
          b.disabled = true;
          b.textContent = "Trying again...";
          app.save(true);
          try { await saved(); } catch { /* the banner stays */ }
          app.render();
        }, { class: "sm" })));
  }
  const notes: Node[] = [], actions: Node[] = [];
  const space = freeSpace(app.usage ?? 0, app.quota ?? 0);
  if (!app.historyOk) notes.push(h("span", null, "History failed. This browser could not save earlier versions. Your song can still save. Export your project to keep a copy."));
  if (space.known && space.low) notes.push(h("span", null, `Device storage is almost full (${formatSize(space.free)} free). Save may fail. Export your project to keep a copy.`));
  const heldCode = app.recoveryMode && app.project.tracks.some((t) => t.code !== undefined && app.isHeld(t.code));
  if (app.recoveryMode && (!app.pluginsEnabled || heldCode)) {
    notes.push(h("span", null, "Recovery mode. This is the last good version. Plugins and live code stay off until you turn them on."));
  }
  if (!notes.length) return null;
  if (!app.historyOk || space.known && space.low) actions.push(button("Export project", sendExport, { class: "sm" }));
  return h("div", { class: "save-banner warning", role: "status", "data-health": "storage-warning" },
    h("div", { class: "save-banner-text" }, ...notes),
    actions.length ? h("div", { class: "save-banner-actions" }, ...actions) : null);
}
