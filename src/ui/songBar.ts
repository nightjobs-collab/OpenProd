import { generator } from "./generator.ts";
import { demoProject, type Project } from "../core/project.ts";
import { deleteForever, deleteSong, openBook, readBook, recentlyDeleted, restoreDeletedSong, saveError, writeSong } from "../io/songs.ts";
import { ERROR_GUIDES, UserError, errorText } from "../io/error-guidance.ts";
import { versions, type Version } from "../io/history.ts";
import { deletedExpiresAt, deletedSize, RECENTLY_DELETED_BYTES, RECENTLY_DELETED_DAYS, type DeletedSong } from "../io/recently-deleted.ts";
import { elapsed, formatSize, freeSpace } from "../io/save-health.ts";
import { app } from "./app.ts";
import { button, h, icon, setErrorText, toast } from "./dom.ts";
import { EXPORT_CANCELLED, exportProject, openFile } from "./files.ts";
import { openBackupDialog, openRestoreBackup, undoLastRestore, verifyBackupFile } from "./backup.ts";
import { backupHealthReminder, openScheduleDialog } from "./backupSchedule.ts";
import { restorePointInfo } from "../io/device-backup.ts";
import { isBeat } from "./beat.ts";

export function songBar() {
  const title = app.project.name;
  return h("div", { class: "song-bar", role: "group", "aria-label": "Current song" },
    button("Songs", () => songs(), { title: "Song library" }),
    h("button", { class: "song-title", title: "Rename " + title, onclick: () => songs(true) }, title),
    h("span", { class: `save-state ${app.status === "Save failed" ? "bad" : ""}`, role: "status", title: app.status === "Save failed" ? saveError : app.status }, app.status),
    button("Save", () => app.save(true), { title: "Save on this device (Ctrl+S)" }));
}

function saveHealthText() {
  if (app.status === "Save failed") {
    return app.lastSaveAt ? `Save failed. Last saved ${elapsed(Date.now(), app.lastSaveAt)}. Export your project to keep a copy.` : "Save failed. Not saved on this device. Export your project to keep a copy.";
  }
  if (app.status === "Edited") {
    return app.lastSaveAt ? `Saving soon. Last saved ${elapsed(Date.now(), app.lastSaveAt)}.` : "Not saved yet.";
  }
  return app.lastSaveAt ? `Saved ${elapsed(Date.now(), app.lastSaveAt)}.` : "Not saved yet.";
}

function deletedRow(s: DeletedSong, restore: HTMLButtonElement, forever: HTMLButtonElement) {
  const count = s.versions.length;
  return h("div", { class: "deleted-item" },
    h("div", { class: "deleted-copy" },
      h("b", null, s.name),
      h("span", { class: "muted xs" }, `Deleted ${new Date(s.deletedAt).toLocaleDateString()}. Leaves ${new Date(deletedExpiresAt(s)).toLocaleDateString()}. ${count} earlier version${count === 1 ? "" : "s"}. ${formatSize(deletedSize(s))}.`)),
    h("div", { class: "deleted-actions" }, restore, forever));
}

function songs(rename = false) {
  const name = h("input", { value: app.project.name, maxLength: 160, "aria-label": "Song name" });
  const message = h("p", { role: "alert" });
  const list = h("div", { class: "song-list" });
  const deletedList = h("div", { class: "deleted-list" });
  const saveHealth = h("span"), versionHealth = h("span"), spaceHealth = h("span"), lastBackupHealth = h("span");
  const health = h("div", { class: "backup-health", role: "status", "aria-label": "Backup health" },
    h("span", null, h("b", null, "Last save"), saveHealth),
    h("span", null, h("b", null, "Last version"), versionHealth),
    h("span", null, h("b", null, "Free space"), spaceHealth),
    h("span", null, h("b", null, "Last backup"), lastBackupHealth));
  let lastVersions: Version[] | null = null, versionFailed = false;
  const showSave = () => {
    saveHealth.textContent = saveHealthText();
    saveHealth.classList.toggle("bad", app.status === "Save failed");
  };
  const showVersions = () => {
    versionHealth.classList.toggle("bad", versionFailed || !app.historyOk);
    if (!app.historyOk) {
      versionHealth.textContent = lastVersions?.[0] ? `History failed. Last version ${elapsed(Date.now(), lastVersions[0].at)}. Export your project to keep a copy.` : "History failed. Earlier versions are not being saved. Export your project to keep a copy.";
    } else if (versionFailed) {
      versionHealth.textContent = "History failed. Earlier versions could not be read. Export your project to keep a copy.";
    } else if (!app.songId) {
      versionHealth.textContent = "No song yet.";
    } else if (lastVersions) {
      versionHealth.textContent = lastVersions[0] ? `Last version ${elapsed(Date.now(), lastVersions[0].at)}.` : "None yet.";
    } else {
      versionHealth.textContent = "Checking...";
    }
  };
  const loadVersions = () => {
    versionFailed = false;
    lastVersions = null;
    showVersions();
    const id = app.songId;
    if (!id) return;
    void versions(id).then((all) => {
      if (app.songId !== id) return;
      lastVersions = all;
      showVersions();
    }, () => {
      if (app.songId !== id) return;
      versionFailed = true;
      showVersions();
    });
  };
  const showLastBackup = () => {
    void backupHealthReminder().then((info) => {
      if (!dialog.isConnected) return;
      lastBackupHealth.textContent = info.text;
      lastBackupHealth.classList.toggle("warn", info.warn);
    }, () => {
      if (!dialog.isConnected) return;
      lastBackupHealth.textContent = "Could not read the last backup date.";
    });
  };
  const showSpace = () => {
    const space = freeSpace(app.usage ?? 0, app.quota ?? 0);
    spaceHealth.classList.toggle("warn", space.known && space.low);
    spaceHealth.textContent = space.known ? `${formatSize(space.free)} free of ${formatSize(app.quota ?? 0)}.${space.low ? " Storage is almost full." : ""}` : "Unknown.";
  };
  const restorePointHost = h("div", { class: "restore-point" });
  const dialog = h("dialog", { class: "song-dialog", "aria-label": "Song library" });
  const action = (label: string, fn: () => void | Promise<void>) => button(label, async () => {
    try { await fn(); } catch (e) {
      if (e instanceof UserError) setErrorText(message, e, ERROR_GUIDES.songStorage);
      else message.textContent = e instanceof Error ? e.message : saveError;
      showSave();
    }
  });
  const title = () => {
    if (!name.value.trim()) throw new Error("The song name is empty. A song needs a name. Type a name and save again.");
    return name.value.trim();
  };
  const keep = () => {
    if (!app.save(true)) throw new Error(saveError);
  };
  const open = (project: Project, id?: string) => {
    keep();
    app.setProject(project, true, id);
    app.engine.loop = null;
    app.selClip = null;
    app.view = "session";
    app.engine.mode = "session";
    if (isBeat(project)) app.engine.launchScene(0);
    else if (id) app.recallView();
    app.save();
    app.render();
    dialog.close();
  };
  const refresh = () => {
    const { songs } = readBook();
    list.replaceChildren(...songs.map(s => {
      const b = action(s.name, () => {
        if (app.songId === s.id) { dialog.close(); return; }
        open(s.project, s.id);
      });
      b.dataset.song = s.id;
      b.title = "Open " + s.name;
      if (s.id === app.songId) b.setAttribute("aria-current", "true");
      const drop = action("", async () => {
        if (!confirm(`Move "${s.name}" and its earlier versions to Recently deleted? You can restore them for ${RECENTLY_DELETED_DAYS} days.`)) return;
        const { kept } = await deleteSong(s.id);
        refresh();
        await loadDeleted();
        if (!kept) toast("That song was too large for Recently deleted, so it was deleted permanently.");
      });
      drop.className = "btn xs ghost";
      drop.title = "Delete " + s.name;
      drop.append(icon("trash"));
      return h("div", { class: "song-item" }, b, s.id === app.songId ? null : drop);
    }));
  };
  const loadDeleted = async () => {
    try {
      const all = await recentlyDeleted();
      deletedList.replaceChildren(...(all.length ? all.map((s) => {
        const restore = action("Restore", async () => {
          const result = await restoreDeletedSong(s.id);
          refresh();
          await loadDeleted();
          toast(result.versionsRestored ? `Restored "${s.name}".` : `Restored "${s.name}". Earlier versions could not be restored.`);
        });
        restore.title = "Restore " + s.name;
        restore.setAttribute("aria-label", "Restore " + s.name);
        const forever = action("Delete forever", async () => {
          if (!confirm(`Delete "${s.name}" forever? This cannot be undone.`)) return;
          await deleteForever(s.id);
          await loadDeleted();
        });
        forever.title = "Delete forever " + s.name;
        forever.setAttribute("aria-label", "Delete forever " + s.name);
        return deletedRow(s, restore, forever);
      }) : [h("p", { class: "muted sm" }, "Nothing deleted recently.")]));
    } catch {
      deletedList.replaceChildren(h("p", { class: "bad sm" }, errorText(ERROR_GUIDES.songStorage)));
    }
  };
  const apply = action("Rename", () => {
    const next = title();
    app.project.name = next;
    app.render();
    keep();
    dialog.close();
  });
  name.onkeydown = e => { if (e.key === "Enter") apply.click(); };
  dialog.append(h("div", { class: "song-line" }, h("h2", null, "Songs on this device"), button(icon("x"), () => dialog.close(), { title: "Close library" })),
    h("div", { class: "song-line" }, name, apply),
    h("div", { class: "song-line" },
      action("New", () => open({ ...demoProject(), name: "Untitled", tracks: [] })),
      action("Generate music", () => generator((project, form) => {
        keep();
        const id = writeSong(project, undefined, true, false);
        open(project, id);
        if (form === "Song") {
          app.view = "arrange";
          app.engine.mode = "arrange";
        } else app.engine.launchScene(0);
        app.rememberView();
        app.render();
      })),
      action("Save as", () => {
        const next = title();
        keep();
        if (!app.save(true, next)) throw new Error(saveError);
        app.render();
        dialog.close();
      }),
      action("Duplicate", () => {
        keep();
        writeSong({ ...app.project, name: app.project.name + " copy" }, undefined, true, false);
        refresh();
      })),
    message, h("h3", null, "Open a song"), list, health,
    h("section", { class: "recently-deleted" },
      h("h3", null, "Recently deleted"),
      h("p", { class: "muted xs" }, `Each song and its earlier versions stay for ${RECENTLY_DELETED_DAYS} days. OpenProd removes them automatically after that. The bin keeps up to ${formatSize(RECENTLY_DELETED_BYTES)} and removes the oldest songs first.`),
      deletedList),
    h("div", { class: "song-line" },
      action("Import project", async () => { dialog.close(); await openFile(); }),
      action("Export project", async () => {
        message.textContent = "";
        if (!(await exportProject())) message.textContent = EXPORT_CANCELLED;
      })),
    restorePointHost,
    h("div", { class: "song-line" },
      action("Back up this device", () => { dialog.close(); openBackupDialog(); }),
      action("Scheduled backups", () => { dialog.close(); openScheduleDialog(); }),
      action("Restore from backup", async () => { dialog.close(); await openRestoreBackup(); }),
      action("Verify backup", async () => { dialog.close(); await verifyBackupFile(); })));
  const loadRestorePoint = async () => {
    try {
      const info = await restorePointInfo();
      if (!info) { restorePointHost.replaceChildren(); return; }
      const undo = button("Undo restore", async () => {
        dialog.close();
        await undoLastRestore();
      });
      undo.title = "Put back the items changed by the last restore";
      const when = new Date(info.createdAt).toLocaleString();
      restorePointHost.replaceChildren(
        h("p", { class: "muted xs" }, `Restore point from ${when}. Undo restore puts back the items changed by the last restore and removes items it added.`),
        undo,
      );
    } catch {
      restorePointHost.replaceChildren();
    }
  };
  showSave();
  showVersions();
  showSpace();
  showLastBackup();
  loadVersions();
  const stopHealth = app.on(() => { showSave(); showVersions(); });
  void navigator.storage?.estimate?.().then((est) => {
    if (est) { app.usage = est.usage ?? 0; app.quota = est.quota ?? 0; }
    showSpace();
  }, () => showSpace());
  // Another tab may have saved something since.
  void openBook().then(refresh, () => { message.textContent = errorText(ERROR_GUIDES.songStorage); });
  try { refresh(); } catch { message.textContent = errorText(ERROR_GUIDES.songStorage); }
  void loadDeleted();
  void loadRestorePoint();
  dialog.onclose = () => { stopHealth(); dialog.remove(); };
  document.body.append(dialog);
  dialog.showModal();
  if (rename) name.select();
}
