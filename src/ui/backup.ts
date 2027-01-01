import { saved } from "../io/songs.ts";
import { enoughSpace, formatSize } from "../io/save-health.ts";
import {
  BACKUP_EXTENSION, BackupBaseNeededError, BackupDamagedError, hasRestoreChanges, packBackupBlob, restorePreview,
  restoreRequiredBytes, reuseSourceFromBackup, unpackBackupBlob, verifyBackup, type AudioReuseSource, type BackupAudio,
  type BackupFile, type BackupManifest, type ExistingDevice, type RestorePreview,
} from "../io/backup.ts";
import { BackupPasswordError, decryptBackup, encryptBackup, isEncryptedBackup } from "../io/backup-crypto.ts";
import { markBackupDone, readScheduleState, writeScheduleState } from "../io/backup-schedule.ts";
import { applyBackup, audioStats, captureBackup, deviceFreeSpace, existingDevice, restorePointInfo, undoRestore } from "../io/device-backup.ts";
import { ERROR_GUIDES, UserError } from "../io/error-guidance.ts";
import { cancelledError, isCancelled } from "../io/portable.ts";
import type { ProgressInfo } from "../io/task.ts";
import { app } from "./app.ts";
import { button, download, h, icon, pickFile, setErrorText, toast, toastError } from "./dom.ts";
import { progressDialog, type ProgressHandle } from "./progress.ts";

export const BACKUP_CANCELLED = "Backup cancelled. Nothing was downloaded.";
export const RESTORE_CANCELLED = "Restore cancelled. The device is unchanged.";
export const VERIFY_CANCELLED = "Verification cancelled. Nothing was changed.";

// Only pending edits need a save before a backup or restore. An unchanged song keeps its old save time,
// so a newer copy in a backup can still replace an older one on this device.
async function keepCurrent(next: "back up this device" | "restore a backup") {
  const guide = { ...ERROR_GUIDES.saveCurrent, action: `Export this project before you ${next}` };
  if (app.status === "Save failed") throw new UserError(guide);
  if (app.status === "Edited" && !app.save(true)) throw new UserError(guide);
  try { await saved(); } catch { /* the status below says whether the save failed */ }
  if (app.status === "Save failed") throw new UserError(guide);
}

export async function undoLastRestore() {
  let info;
  try {
    info = await restorePointInfo();
  } catch (e) {
    toastError(e, ERROR_GUIDES.backupDevice);
    return;
  }
  if (!info) {
    toastError(new UserError(ERROR_GUIDES.backupUndoMissing), ERROR_GUIDES.backupUndoUnchanged);
    return;
  }
  const when = new Date(info.createdAt).toLocaleString();
  if (!confirm(`Undo the last restore from ${when}? Songs, library items and settings changed by that restore go back to their earlier copies. Items the restore added are removed.`)) return;
  try {
    await keepCurrent("restore a backup");
    toast("Undoing the last restore...");
    await undoRestore();
    toast("Restore undone. Reloading the studio...");
    setTimeout(() => location.reload(), 300);
  } catch (e) {
    toastError(e, ERROR_GUIDES.backupUndoUnchanged);
  }
}

function askBackupPassword(message: string, wrong = false, labels = { title: "Open encrypted backup", action: "Open backup" }): Promise<string | null> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (value: string | null) => { if (done) return; done = true; resolve(value); };
    const input = h("input", { type: "password", class: "name-in", placeholder: "Backup password", "aria-label": "Backup password", autocomplete: "off" }) as HTMLInputElement;
    const messageLine = h("p", { class: wrong ? "bad" : "muted sm", role: wrong ? "alert" : "status" }, message);
    const dialog = h("dialog", { class: "song-dialog backup-dialog", "aria-label": labels.title });
    const open = button(labels.action, () => {
      if (!input.value) {
        messageLine.className = "bad";
        messageLine.setAttribute("role", "alert");
        messageLine.textContent = "Enter the backup password.";
        input.focus();
        return;
      }
      finish(input.value);
      dialog.close();
    }, { class: "primary" });
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        open.click();
      }
    });
    dialog.append(
      h("div", { class: "song-line" }, h("h2", null, labels.title), button(icon("x"), () => { finish(null); dialog.close(); }, { class: "ghost", title: "Close" })),
      messageLine,
      h("p", { class: "muted xs" }, "This backup is locked with a password. If you lose the password, the backup cannot be opened. No one can recover it."),
      h("div", { class: "song-line" }, h("span", { class: "muted sm" }, "Backup password"), input),
      h("div", { class: "song-line backup-actions" }, button("Cancel", () => { finish(null); dialog.close(); }), open),
    );
    dialog.onclose = () => { if (!done) finish(null); dialog.remove(); };
    document.body.append(dialog);
    dialog.showModal();
    input.focus();
  });
}

export function openBackupDialog() {
  const dialog = h("dialog", { class: "song-dialog backup-dialog", "aria-label": "Back up this device" });
  const include = h("input", { type: "checkbox", checked: true }) as HTMLInputElement;
  const encrypt = h("input", { type: "checkbox", checked: false }) as HTMLInputElement;
  const password = h("input", { type: "password", class: "name-in", placeholder: "Backup password", "aria-label": "Backup password", autocomplete: "new-password" }) as HTMLInputElement;
  const passwordRow = h("div", { hidden: true },
    h("div", { class: "song-line" }, h("span", { class: "muted sm" }, "Backup password"), password),
    h("p", { class: "muted xs" }, "If you lose this password, the backup cannot be opened. No one can recover it."),
  );
  encrypt.onchange = () => {
    passwordRow.hidden = !encrypt.checked;
    if (encrypt.checked) password.focus();
  };
  const reuse = h("input", { type: "checkbox", checked: false }) as HTMLInputElement;
  let baseFile: File | null = null;
  const reuseName = h("span", { class: "muted xs" }, "No earlier backup chosen");
  const reuseRow = h("div", { class: "song-line", hidden: true },
    h("span", { class: "muted sm" }, "Earlier backup"), reuseName,
    button("Choose earlier backup", async () => {
      const [chosen] = await pickFile(`${BACKUP_EXTENSION},.zip`);
      if (!chosen) return;
      baseFile = chosen;
      reuseName.textContent = chosen.name;
      reuse.checked = true;
    }));
  reuse.onchange = () => { reuseRow.hidden = !reuse.checked; };
  const audioInfo = h("span", { class: "muted xs" }, "Checking local audio...");
  const status = h("p", { role: "status" });
  const go = button("Back up this device", async () => {
    status.className = "";
    const locked = encrypt.checked;
    const secret = password.value;
    if (locked && !secret) {
      status.className = "bad";
      status.textContent = "Enter a password, or turn off encryption.";
      password.focus();
      return;
    }
    const wantReuse = include.checked && reuse.checked;
    if (wantReuse && !baseFile) {
      status.className = "bad";
      status.textContent = "Choose an earlier backup file, or turn off audio reuse.";
      return;
    }
    go.disabled = true;
    const ui = progressDialog("Backing up this device", "Saving the current song...");
    const stage = (start: number, span: number) => (info: ProgressInfo) => {
      const ratio = info.total > 0 ? Math.min(1, Math.max(0, info.done / info.total)) : 0;
      ui.update(start + span * ratio, 100, info.label);
    };
    try {
      await keepCurrent("back up this device");
      const { manifest, files } = await captureBackup({ includeAudio: include.checked }, undefined, {
        signal: ui.signal,
        onProgress: stage(0, locked ? 15 : 20),
      });
      let reuseSource: AudioReuseSource | undefined;
      if (wantReuse && baseFile) {
        if (await isEncryptedBackup(baseFile)) throw new UserError(ERROR_GUIDES.backupBase, "Encrypted earlier backup");
        reuseSource = await reuseSourceFromBackup(baseFile, baseFile.name, { signal: ui.signal });
      }
      let packedManifest = manifest;
      let file = await packBackupBlob(manifest, files, {
        signal: ui.signal,
        reuse: reuseSource,
        onPrepared: (prepared) => { packedManifest = prepared; },
        onProgress: stage(locked ? 15 : 20, locked ? 50 : 80),
      });
      if (locked) {
        file = await encryptBackup(file, secret, {
          signal: ui.signal,
          onProgress: stage(65, 35),
        });
      }
      if (ui.signal.aborted) throw cancelledError();
      ui.update(100, 100, "Finishing backup...");
      ui.close();
      const date = new Date(manifest.createdAt).toISOString().slice(0, 10);
      const fileName = `openprod-device-${date}${BACKUP_EXTENSION}`;
      download(fileName, file, locked ? "application/octet-stream" : "application/zip");
      writeScheduleState(markBackupDone(readScheduleState(), manifest.createdAt, file.size, fileName));
      const audioNote = manifest.includesAudio ? count(manifest.audio.length, "audio file") : "no audio";
      const reused = packedManifest.audio.filter((item) => item.reuse).length;
      const reuseNote = reused ? ` ${count(reused, "audio file")} reused from ${packedManifest.base?.name ?? "the earlier backup"}. Keep both files together.` : "";
      status.textContent = `Backup saved: ${count(manifest.songs.length, "song")}, ${count(manifest.versions.length, "earlier version")}, ${count(manifest.deleted.length, "recently deleted song")}, ${count(manifest.tracks.length, "DJ track")}, ${audioNote}, ${formatSize(file.size)}.${reuseNote} Keep the file somewhere safe.${locked ? " The file is locked with your password." : ""}`;
      go.textContent = "Back up again";
    } catch (e) {
      ui.close();
      if (isCancelled(e)) {
        status.className = "";
        status.textContent = BACKUP_CANCELLED;
      } else {
        status.className = "bad";
        setErrorText(status, e, ERROR_GUIDES.backupSave);
      }
    } finally {
      go.disabled = false;
    }
  }, { class: "primary" });
  dialog.append(
    h("div", { class: "song-line" }, h("h2", null, "Back up this device"), button(icon("x"), () => dialog.close(), { class: "ghost", title: "Close" })),
    h("p", { class: "muted sm" }, "One file for your songs and earlier versions, Recently deleted songs and their earlier versions, DJ library, saved patches, generated genres, MIDI mappings, workspaces, themes and other settings."),
    h("label", { class: "backup-check" }, include, h("span", null, "Include DJ audio, recordings and local samples", audioInfo)),
    h("p", { class: "muted xs" }, "Without audio, the backup keeps the DJ library, cues and playlists, but audio files and recordings stay on this device. Waveform caches rebuild when a track loads again."),
    h("label", { class: "backup-check" }, reuse, h("span", null, "Reuse unchanged audio from an earlier backup")),
    reuseRow,
    h("p", { class: "muted xs" }, "Choose an earlier backup made on this device. Audio that did not change stays only in that earlier file, so keep both files together. Audio that changed goes into the new backup."),
    h("label", { class: "backup-check" }, encrypt, h("span", null, "Encrypt this backup with a password")),
    passwordRow,
    h("p", { class: "muted xs" }, "Plugin trust and code approvals stay on this device. Plugins and live code wait for your approval after a restore."),
    status,
    h("div", { class: "song-line backup-actions" }, button("Close", () => dialog.close()), go),
  );
  void audioStats().then(({ count, bytes }) => {
    audioInfo.textContent = count ? `${count} file${count === 1 ? "" : "s"}, ${formatSize(bytes)} in local audio.` : "No local audio is stored.";
  }, () => { audioInfo.textContent = "Could not measure local audio size. The browser did not report it. The backup still works."; });
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
}

function askBaseBackup(name: string): Promise<File | null> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (value: File | null) => { if (done) return; done = true; resolve(value); };
    const dialog = h("dialog", { class: "song-dialog backup-dialog", "aria-label": "Choose earlier backup" });
    const choose = button("Choose earlier backup", async () => {
      const [file] = await pickFile(`${BACKUP_EXTENSION},.zip`);
      finish(file ?? null);
      dialog.close();
    }, { class: "primary" });
    dialog.append(
      h("div", { class: "song-line" }, h("h2", null, "Choose earlier backup"), button(icon("x"), () => { finish(null); dialog.close(); }, { class: "ghost", title: "Close" })),
      h("p", { class: "muted sm" }, `This backup reuses audio from ${name}. Choose that earlier backup file. Keep both files together.`),
      h("div", { class: "song-line backup-actions" }, button("Cancel", () => { finish(null); dialog.close(); }), choose),
    );
    dialog.onclose = () => { if (!done) finish(null); dialog.remove(); };
    document.body.append(dialog);
    dialog.showModal();
    choose.focus();
  });
}

export async function verifyBackupFile() {
  const [file] = await pickFile(`${BACKUP_EXTENSION},.zip`);
  if (!file) return;
  const encrypted = await isEncryptedBackup(file);
  let password: string | undefined;
  let base: Blob | undefined;
  let message = "This backup is encrypted. Enter its password.";
  let wrong = false;
  while (true) {
    if (encrypted) {
      const secret = await askBackupPassword(message, wrong, { title: "Verify encrypted backup", action: "Check backup" });
      if (secret === null) return;
      password = secret;
    }
    const ui = progressDialog("Verify backup", encrypted ? "Unlocking backup..." : "Checking backup...");
    try {
      const result = await verifyBackup(file, {
        password,
        base,
        signal: ui.signal,
        onProgress: (info) => {
          const ratio = info.total > 0 ? Math.min(1, Math.max(0, info.done / info.total)) : 0;
          ui.update(ratio * 100, 100, info.label);
        },
      });
      if (ui.signal.aborted) throw cancelledError();
      ui.update(100, 100, "Backup checked.");
      ui.close();
      const audio = result.audioFiles
        ? `${count(result.audioFiles, "audio file")} (${formatSize(result.audioBytes)})`
        : "no audio";
      const prints = result.fingerprints ? ` ${count(result.fingerprints, "fingerprint")} matched.` : "";
      toast(`Backup is valid. ${count(result.songs, "song")}, ${count(result.versions, "earlier version")}, ${count(result.deleted, "recently deleted song")}, ${count(result.tracks, "DJ track")}, ${count(result.playlists, "playlist")}, ${audio}.${prints}`);
      return;
    } catch (e) {
      ui.close();
      if (isCancelled(e)) {
        toast(VERIFY_CANCELLED);
        return;
      }
      if (encrypted && e instanceof BackupPasswordError) {
        message = e.message;
        wrong = true;
        continue;
      }
      if (e instanceof BackupBaseNeededError) {
        const earlier = await askBaseBackup(e.base.name);
        if (!earlier) { toast(VERIFY_CANCELLED); return; }
        if (await isEncryptedBackup(earlier)) {
          toastError(new UserError(ERROR_GUIDES.backupBase), ERROR_GUIDES.backupBase);
          return;
        }
        base = earlier;
        continue;
      }
      if (e instanceof BackupDamagedError) {
        if (/earlier backup/.test(e.message)) toastError(new UserError(ERROR_GUIDES.backupBase, e), ERROR_GUIDES.backupBase);
        else toastError(new UserError(ERROR_GUIDES.backupDamaged, e), ERROR_GUIDES.backupDamaged);
        return;
      }
      toastError(e, ERROR_GUIDES.backupRead);
      return;
    }
  }
}

function trackName(t: { artist: string; title: string; file: string; id: string }) {
  const name = [t.artist, t.title].filter(Boolean).join(" - ");
  return name || t.file || t.id;
}

function joined(items: string[]) {
  return items.join(", ");
}

function count(n: number, one: string, many = one + "s") {
  return `${n} ${n === 1 ? one : many}`;
}

function alreadyMatch(n: number, one: string, many = one + "s") {
  return `${count(n, one, many)} already ${n === 1 ? "matches" : "match"}.`;
}

function section(title: string, ...lines: Array<Node | string | null | false>) {
  const content = lines.filter(Boolean);
  if (!content.length) return null;
  return h("div", { class: "backup-group" }, h("h3", null, title), ...content);
}

function audioSize(items: BackupAudio[]) {
  return items.reduce((sum, item) => sum + item.size, 0);
}

function newerCount(preview: RestorePreview) {
  return preview.songs.newer.length + preview.deleted.newer.length + preview.tracks.newer.length +
    preview.playlists.newer.length + preview.generated.newer.length + preview.audio.newer.length +
    preview.settings.newer.length;
}

function previewContent(preview: RestorePreview, manifest: BackupManifest) {
  const box = h("div");
  const add = (...groups: Array<HTMLElement | null>) => { for (const group of groups) if (group) box.append(group); };
  if (!hasRestoreChanges(preview)) {
    box.append(h("p", null, newerCount(preview)
      ? "Nothing will change. Newer copies on this device stay."
      : "Nothing will change. The backup matches this device."));
  }
  const songLines: Array<Node | null> = [];
  if (preview.songs.add.length) songLines.push(h("p", null, h("b", null, `Add ${count(preview.songs.add.length, "song")}: `), joined(preview.songs.add.map((s) => s.name)) + "."));
  if (preview.songs.replace.length) {
    const newerIds = new Set(preview.songs.newer.map((s) => s.id));
    const note = preview.songs.replace.some((s) => newerIds.has(s.id)) ? " Includes copies that are newer on this device." : "";
    songLines.push(h("p", null, h("b", null, `Replace ${count(preview.songs.replace.length, "song")}: `), joined(preview.songs.replace.map((s) => s.name)) + ".", note));
  }
  if (preview.songs.keep.length) songLines.push(h("p", null, h("b", null, `Keep ${count(preview.songs.keep.length, "newer song")} on this device: `), joined(preview.songs.keep.map((s) => s.name)) + ". These copies are not changed."));
  if (preview.songs.same > 0) songLines.push(h("p", { class: "muted xs" }, alreadyMatch(preview.songs.same, "song")));
  if (preview.versionsToAdd.length) songLines.push(h("p", null, `Add ${count(preview.versionsToAdd.length, "earlier version")}.`));
  if (preview.activeChanged && preview.opensSong) songLines.push(h("p", null, `Open after restore: ${preview.opensSong}.`));
  add(section("Songs", ...songLines));

  const deletedLines: Array<Node | null> = [];
  if (preview.deleted.add.length) deletedLines.push(h("p", null, h("b", null, `Add ${count(preview.deleted.add.length, "recently deleted song")}: `), joined(preview.deleted.add.map((s) => s.name)) + "."));
  if (preview.deleted.replace.length) {
    const newerIds = new Set(preview.deleted.newer.map((s) => s.id));
    const note = preview.deleted.replace.some((s) => newerIds.has(s.id)) ? " Includes copies that are newer on this device." : "";
    deletedLines.push(h("p", null, h("b", null, `Replace ${count(preview.deleted.replace.length, "recently deleted song")}: `), joined(preview.deleted.replace.map((s) => s.name)) + ".", note));
  }
  if (preview.deleted.keep.length) deletedLines.push(h("p", null, h("b", null, `Keep ${count(preview.deleted.keep.length, "newer recently deleted song")} on this device: `), joined(preview.deleted.keep.map((s) => s.name)) + ". These copies are not changed."));
  if (preview.deleted.same > 0) deletedLines.push(h("p", { class: "muted xs" }, alreadyMatch(preview.deleted.same, "recently deleted song")));
  add(section("Recently deleted", ...deletedLines));

  const djLines: Array<Node | null> = [];
  if (preview.tracks.add.length) djLines.push(h("p", null, h("b", null, `Add ${count(preview.tracks.add.length, "DJ track")}: `), joined(preview.tracks.add.map(trackName)) + "."));
  if (preview.tracks.replace.length) {
    const newerIds = new Set(preview.tracks.newer.map((t) => t.id));
    const note = preview.tracks.replace.some((t) => newerIds.has(t.id)) ? " Includes copies that are newer on this device." : "";
    djLines.push(h("p", null, h("b", null, `Replace ${count(preview.tracks.replace.length, "DJ track")}: `), joined(preview.tracks.replace.map(trackName)) + ".", note));
  }
  if (preview.tracks.keep.length) djLines.push(h("p", null, h("b", null, `Keep ${count(preview.tracks.keep.length, "newer DJ track")} on this device: `), joined(preview.tracks.keep.map(trackName)) + ". These copies are not changed."));
  if (preview.tracks.same > 0) djLines.push(h("p", { class: "muted xs" }, alreadyMatch(preview.tracks.same, "DJ track")));
  if (preview.playlists.add.length) djLines.push(h("p", null, h("b", null, `Add ${count(preview.playlists.add.length, "playlist")}: `), joined(preview.playlists.add.map((p) => p.name)) + "."));
  if (preview.playlists.replace.length) {
    const newerIds = new Set(preview.playlists.newer.map((p) => p.id));
    const note = preview.playlists.replace.some((p) => newerIds.has(p.id)) ? " Includes copies that are newer on this device." : "";
    djLines.push(h("p", null, h("b", null, `Replace ${count(preview.playlists.replace.length, "playlist")}: `), joined(preview.playlists.replace.map((p) => p.name)) + ".", note));
  }
  if (preview.playlists.keep.length) djLines.push(h("p", null, h("b", null, `Keep ${count(preview.playlists.keep.length, "newer playlist")} on this device: `), joined(preview.playlists.keep.map((p) => p.name)) + ". These copies are not changed."));
  if (preview.playlists.same > 0) djLines.push(h("p", { class: "muted xs" }, alreadyMatch(preview.playlists.same, "playlist")));
  if (preview.generated.add.length) djLines.push(h("p", null, h("b", null, `Add ${count(preview.generated.add.length, "generated sample")}: `), joined(preview.generated.add.map((g) => g.name)) + "."));
  if (preview.generated.replace.length) {
    const newerIds = new Set(preview.generated.newer.map((g) => g.id));
    const note = preview.generated.replace.some((g) => newerIds.has(g.id)) ? " Includes copies that are newer on this device." : "";
    djLines.push(h("p", null, h("b", null, `Replace ${count(preview.generated.replace.length, "generated sample")}: `), joined(preview.generated.replace.map((g) => g.name)) + ".", note));
  }
  if (preview.generated.keep.length) djLines.push(h("p", null, h("b", null, `Keep ${count(preview.generated.keep.length, "newer generated sample")} on this device: `), joined(preview.generated.keep.map((g) => g.name)) + ". These copies are not changed."));
  if (preview.generated.same > 0) djLines.push(h("p", { class: "muted xs" }, alreadyMatch(preview.generated.same, "generated sample")));
  add(section("DJ library and samples", ...djLines));

  const audioLines: Array<Node | null> = [];
  if (!preview.audio.included) {
    audioLines.push(h("p", null, "Audio is not included in this backup. Existing audio on this device stays."));
    audioLines.push(h("p", { class: "muted xs" }, "Songs and DJ tracks from the backup may need their original audio files."));
  } else if (!manifest.audio.length) {
    audioLines.push(h("p", null, "No audio files are in this backup."));
  } else {
    const parts: string[] = [];
    if (preview.audio.add.length) parts.push(`add ${count(preview.audio.add.length, "file")} (${formatSize(audioSize(preview.audio.add))})`);
    if (preview.audio.replace.length) parts.push(`replace ${count(preview.audio.replace.length, "file")} (${formatSize(audioSize(preview.audio.replace))})`);
    if (parts.length) audioLines.push(h("p", null, h("b", null, "Audio files: "), parts.join("; "), "."));
    const roles: string[] = [];
    const roleNames: [keyof RestorePreview["audio"]["byRole"], string][] = [["dj", "DJ audio"], ["sample", "Recordings and samples"], ["other", "Other audio"]];
    for (const [role, label] of roleNames) {
      const row = preview.audio.byRole[role];
      if (!row.add && !row.replace) continue;
      const bits = [];
      if (row.add) bits.push(`${row.add} added`);
      if (row.replace) bits.push(`${row.replace} replaced`);
      roles.push(`${label}: ${bits.join(", ")}`);
    }
    if (roles.length) audioLines.push(h("p", null, roles.join(". ") + "."));
    if (preview.audio.keep.length) audioLines.push(h("p", null, h("b", null, `Keep ${count(preview.audio.keep.length, "newer audio file")} on this device. `), "These files are not changed."));
    if (preview.audio.same > 0) audioLines.push(h("p", { class: "muted xs" }, alreadyMatch(preview.audio.same, "audio file")));
  }
  add(section("Audio", ...audioLines));

  const settingLines: Array<Node | null> = [];
  if (preview.settings.add.length) settingLines.push(h("p", null, h("b", null, "Add settings: "), joined(preview.settings.add.map((s) => s.label)) + "."));
  if (preview.settings.replace.length) {
    const newerKeys = new Set(preview.settings.newer.map((s) => s.key));
    const note = preview.settings.replace.some((s) => newerKeys.has(s.key)) ? " Includes settings that are newer on this device." : "";
    settingLines.push(h("p", null, h("b", null, "Replace settings: "), joined(preview.settings.replace.map((s) => s.label)) + ".", note));
  }
  if (preview.settings.keep.length) settingLines.push(h("p", null, h("b", null, `Keep ${count(preview.settings.keep.length, "newer setting")} on this device: `), joined(preview.settings.keep.map((s) => s.label)) + ". These settings are not changed."));
  if (preview.settings.same > 0) settingLines.push(h("p", { class: "muted xs" }, alreadyMatch(preview.settings.same, "setting")));
  add(section("Settings", ...settingLines));
  return box;
}

export async function openRestoreBackup() {
  const [file] = await pickFile(`${BACKUP_EXTENSION},.zip`);
  if (!file) return;
  let source: Blob = file;
  if (await isEncryptedBackup(file)) {
    let message = "This backup is encrypted. Enter its password.";
    let wrong = false;
    while (true) {
      const secret = await askBackupPassword(message, wrong);
      if (secret === null) return;
      const unlockUi = progressDialog("Restoring backup", "Unlocking backup...");
      try {
        source = await decryptBackup(file, secret, {
          signal: unlockUi.signal,
          onProgress: (info) => {
            const ratio = info.total > 0 ? Math.min(1, Math.max(0, info.done / info.total)) : 0;
            unlockUi.update(ratio * 100, 100, info.label);
          },
        });
        if (unlockUi.signal.aborted) throw cancelledError();
        unlockUi.close();
        break;
      } catch (e) {
        unlockUi.close();
        if (isCancelled(e)) {
          toast(RESTORE_CANCELLED);
          return;
        }
        if (e instanceof BackupPasswordError) {
          message = e.message;
          wrong = true;
          continue;
        }
        toastError(e, ERROR_GUIDES.backupRead);
        return;
      }
    }
  }
  let loaded: BackupFile | undefined;
  let existingData: ExistingDevice | undefined;
  let base: Blob | undefined;
  try {
    await keepCurrent("restore a backup");
    while (true) {
      const readUi = progressDialog("Restoring backup", "Reading backup...");
      try {
        loaded = await unpackBackupBlob(source, {
          signal: readUi.signal,
          base,
          onProgress: (info) => {
            const ratio = info.total > 0 ? Math.min(1, Math.max(0, info.done / info.total)) : 0;
            readUi.update(ratio * 80, 100, info.label);
          },
        });
        if (readUi.signal.aborted) throw cancelledError();
        readUi.update(80, 100, "Checking this device...");
        try {
          const keys = loaded.manifest.audio.filter((item) => item.fingerprint).map((item) => item.key);
          existingData = await existingDevice(keys);
        } catch (e) {
          if (isCancelled(e)) throw e;
          throw new UserError(ERROR_GUIDES.backupDevice, e);
        }
        if (readUi.signal.aborted) throw cancelledError();
        readUi.close();
        break;
      } catch (e) {
        readUi.close();
        if (isCancelled(e)) throw e;
        if (e instanceof BackupBaseNeededError) {
          const earlier = await askBaseBackup(e.base.name);
          if (!earlier) throw cancelledError();
          if (await isEncryptedBackup(earlier)) throw new UserError(ERROR_GUIDES.backupBase);
          base = earlier;
          continue;
        }
        if (e instanceof BackupDamagedError) {
          if (/earlier backup/.test(e.message)) throw new UserError(ERROR_GUIDES.backupBase, e);
          throw new UserError(ERROR_GUIDES.backupDamaged, e);
        }
        if (e instanceof UserError) throw e;
        throw new UserError(ERROR_GUIDES.backupRead, e);
      }
    }
  } catch (e) {
    if (isCancelled(e)) toast(RESTORE_CANCELLED);
    else toastError(e, ERROR_GUIDES.backupRead);
    return;
  }
  if (!loaded || !existingData) return;
  const { manifest, files } = loaded;
  const existing = existingData;
  let overwriteNewer = false;

  const dialog = h("dialog", { class: "song-dialog backup-dialog", "aria-label": "Restore from backup" });
  const choiceHost = h("div");
  const previewBox = h("div", { class: "backup-preview" });
  const status = h("p", { role: "status" });
  const restore = button("Restore backup", async () => {
    restore.disabled = true;
    choiceHost.querySelectorAll("input").forEach((input) => { input.disabled = true; });
    status.className = "";
    status.textContent = "Checking free space...";
    let ui: ProgressHandle | null = null;
    try {
      const choice = { overwriteNewer };
      const preview = restorePreview(manifest, existing, choice);
      const needed = restoreRequiredBytes(preview, manifest);
      const space = await deviceFreeSpace();
      if (!enoughSpace(space, needed)) throw new UserError(ERROR_GUIDES.backupNoSpace);
      ui = progressDialog("Restoring backup", "Preparing restore...");
      await applyBackup(manifest, files, choice, {
        signal: ui.signal,
        onProgress: (info) => ui?.update(info.done, info.total, info.label),
      });
      if (ui.signal.aborted) throw cancelledError();
      ui.update(1, 1, "Restored. Reloading the studio...");
      ui.close();
      status.textContent = "Restored. Reloading the studio...";
      dialog.close();
      setTimeout(() => location.reload(), 300);
    } catch (e) {
      ui?.close();
      if (isCancelled(e)) {
        status.className = "";
        status.textContent = RESTORE_CANCELLED;
        const canRetry = hasRestoreChanges(restorePreview(manifest, existing, { overwriteNewer }));
        restore.disabled = !canRetry;
        restore.title = restore.disabled ? "Nothing to restore." : "";
        choiceHost.querySelectorAll("input").forEach((input) => { input.disabled = false; });
      } else {
        status.className = "bad";
        setErrorText(status, e, ERROR_GUIDES.backupRestoreUnchanged);
        const needsReload = e instanceof UserError && e.guidance === ERROR_GUIDES.backupRestoreIncomplete;
        restore.disabled = needsReload || !hasRestoreChanges(restorePreview(manifest, existing, { overwriteNewer }));
        restore.title = needsReload ? "Reload the page to finish recovery." : restore.disabled ? "Nothing to restore." : "";
        choiceHost.querySelectorAll("input").forEach((input) => { input.disabled = needsReload; });
      }
    }
  }, { class: "primary" });

  const draw = () => {
    const preview = restorePreview(manifest, existing, { overwriteNewer });
    choiceHost.replaceChildren();
    const newer = newerCount(preview);
    if (newer) {
      const box = h("input", {
        type: "checkbox",
        checked: overwriteNewer,
        onchange: (e: Event) => { overwriteNewer = (e.target as HTMLInputElement).checked; draw(); },
      }) as HTMLInputElement;
      choiceHost.append(h("label", { class: "backup-check warn" }, box,
        h("span", null, `Replace ${count(newer, "newer item")} on this device with the backup copies`,
          h("span", { class: "muted xs" }, " Leave this off to keep the newer copies on this device."))));
    }
    previewBox.replaceChildren(previewContent(preview, manifest));
    restore.disabled = !hasRestoreChanges(preview);
    restore.title = restore.disabled ? "Nothing to restore." : "";
  };

  const audioText = manifest.includesAudio ? `${count(manifest.audio.length, "audio file")}` : "audio not included";
  dialog.append(
    h("div", { class: "song-line" }, h("h2", null, "Restore from backup"), button(icon("x"), () => dialog.close(), { class: "ghost", title: "Close" })),
    h("p", { class: "muted sm" }, `Made ${new Date(manifest.createdAt).toLocaleString()}. ${count(manifest.songs.length, "song")}, ${count(manifest.versions.length, "earlier version")}, ${count(manifest.deleted.length, "recently deleted song")}, ${count(manifest.tracks.length, "DJ track")}, ${count(manifest.playlists.length, "playlist")}, ${audioText}.`),
    choiceHost,
    previewBox,
    h("p", { class: "muted xs" }, "Items on this device that are not in the backup stay. Plugin trust and code approvals are not restored."),
    status,
    h("div", { class: "song-line backup-actions" }, button("Cancel", () => dialog.close()), restore),
  );
  draw();
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
}
