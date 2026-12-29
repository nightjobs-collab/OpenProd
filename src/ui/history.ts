import { app } from "./app.ts";
import { button, guideLink, h, icon, toast } from "./dom.ts";
import { versions, type Version } from "../io/history.ts";
import { elapsed } from "../io/save-health.ts";
import { parseProject } from "../io/songs.ts";

export async function openHistory() {
  let all: Version[] = [], failed = false;
  if (app.songId) {
    try { all = await versions(app.songId); } catch { failed = true; }
  }
  const broken = failed || !app.historyOk;
  const note = failed ? "Earlier versions could not be read. The browser may be blocking or missing their storage. Your song is unchanged; export it to keep a copy."
    : !app.historyOk ? "History failed. Newer versions are not being saved and earlier versions may be missing. Export your project to keep a copy."
    : all.length ? "Kept on this device. Going back can be undone."
    : "Nothing yet. A version is kept every few minutes while you work, and each time you save.";
  const d = h("dialog", { class: "song-dialog", "aria-label": "Earlier versions" }, h("div", { class: "song-line" }, h("h2", null, "Earlier versions"), button(icon("x"), () => d.close(), { class: "ghost", title: "Close" })),
    h("p", { class: broken ? "bad" : "muted", role: broken ? "alert" : undefined }, note, broken ? [" ", guideLink("save-failed-or-storage-is-almost-full")] : null),
    h("div", { class: "song-list" }, ...all.map((v) => button(h("span", null, `${elapsed(Date.now(), v.at)}${v.manual ? ", saved by you" : ""}`, h("em", { class: "muted" }, ` ${JSON.parse(v.json).tracks.length} tracks`)), () => {
      app.checkpoint();
      app.project = parseProject(v.json);
      app.stop();
      app.changed({ rebuild: true });
      app.compileAll();
      void app.ensureSamples().then(() => app.render());
      d.close();
      toast("Went back. Undo returns to where you were.");
    }))));
  d.onclose = () => d.remove();
  document.body.append(d);
  d.showModal();
}
