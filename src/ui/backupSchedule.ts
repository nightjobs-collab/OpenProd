import { packBackupBlob } from "../io/backup.ts";
import { captureBackup, existingDevice } from "../io/device-backup.ts";
import { ERROR_GUIDES, UserError } from "../io/error-guidance.ts";
import { cancelledError, isCancelled } from "../io/portable.ts";
import type { ProgressInfo } from "../io/task.ts";
import {
  changesSince, markBackupDone, markBackupFailed, readScheduleState, reminderText, scheduleDue, writeScheduleState,
  SCHEDULE_KEEP, SCHEDULE_OPTIONS, type BackupSchedule,
} from "../io/backup-schedule.ts";
import {
  canPickBackupFolder, folderPermission, listScheduledBackups, loadBackupFolder, pickBackupFolder,
  requestFolderPermission, writeScheduledBackup, type BackupDir, type FolderPermission,
} from "../io/backup-folder.ts";
import { formatSize } from "../io/save-health.ts";
import { app } from "./app.ts";
import { button, h, icon, select, setErrorText, toast, toastError } from "./dom.ts";
import { progressDialog } from "./progress.ts";

export const SCHEDULE_CANCELLED = "Scheduled backup cancelled. Nothing was saved.";

const ratioOf = (info: ProgressInfo) => (info.total > 0 ? Math.min(1, Math.max(0, info.done / info.total)) : 0);

export type ScheduledBackupResult = { name: string; size: number; removed: string[]; at: number; dirName: string };

let running = false;
let started = false;
let lastFailureAt = 0;

export const scheduleBackupRunning = () => running;

export async function runScheduledBackup(options: {
  dir?: BackupDir;
  at?: number;
  signal?: AbortSignal;
  onProgress?: (ratio: number, label: string) => void;
} = {}): Promise<ScheduledBackupResult> {
  if (running) throw new Error("A scheduled backup is already running.");
  running = true;
  try {
    const state = readScheduleState();
    const dir = options.dir ?? await loadBackupFolder();
    if (!dir) throw new UserError(ERROR_GUIDES.backupFolder);
    if (await folderPermission(dir) !== "granted") throw new UserError(ERROR_GUIDES.backupFolder);
    if (app.status === "Save failed") throw new UserError(ERROR_GUIDES.saveCurrent);
    if (app.status === "Edited" && !app.save(true)) throw new UserError(ERROR_GUIDES.saveCurrent);
    const at = options.at ?? Date.now();
    const { manifest, files } = await captureBackup({ includeAudio: state.includeAudio }, at, {
      signal: options.signal,
      onProgress: (info) => options.onProgress?.(0.2 * ratioOf(info), info.label ?? ""),
    });
    const blob = await packBackupBlob(manifest, files, {
      signal: options.signal,
      onProgress: (info) => options.onProgress?.(0.2 + 0.8 * ratioOf(info), info.label ?? ""),
    });
    let written;
    try {
      written = await writeScheduledBackup(dir, blob, at, state.keep, { signal: options.signal });
    } catch (e) {
      if (isCancelled(e)) throw e;
      throw new UserError(ERROR_GUIDES.backupFolder, e);
    }
    const next = markBackupDone(readScheduleState(), at, blob.size, written.name);
    writeScheduleState(next);
    options.onProgress?.(1, "Scheduled backup saved.");
    return { name: written.name, size: blob.size, removed: written.removed, at, dirName: dir.name };
  } catch (e) {
    if (!isCancelled(e)) {
      writeScheduleState(markBackupFailed(readScheduleState(), e instanceof Error ? e.message : String(e)));
    }
    throw e;
  } finally {
    running = false;
  }
}

async function autoRun() {
  if (running) return;
  const state = readScheduleState();
  if (state.schedule === "off" || !scheduleDue(state, Date.now())) return;
  if (lastFailureAt && Date.now() - lastFailureAt < 10 * 60_000) return;
  const dir = await loadBackupFolder().catch(() => null);
  if (!dir) return;
  if (await folderPermission(dir) !== "granted") return;
  try {
    const result = await runScheduledBackup({ dir });
    toast(`Scheduled backup saved to ${result.dirName}.`);
  } catch (e) {
    lastFailureAt = Date.now();
    toastError(e, ERROR_GUIDES.backupSave);
  }
}

// Runs due scheduled backups after the studio opens and checks again while the page stays open.
export function startBackupSchedule() {
  if (started) return;
  started = true;
  window.setTimeout(() => { void autoRun(); }, 1200);
  window.setInterval(() => { void autoRun(); }, 60_000);
}

export async function backupHealthReminder(): Promise<{ text: string; warn: boolean }> {
  const state = readScheduleState();
  let changes = null;
  if (state.lastBackupAt !== null) {
    try { changes = changesSince(await existingDevice(), state.lastBackupAt); } catch { changes = null; }
  }
  const info = reminderText(state, Date.now(), changes);
  const text = state.lastError ? `${info.text} The last scheduled backup failed. Open Scheduled backups.` : info.text;
  return { text, warn: info.warn || !!state.lastError };
}

export function openScheduleDialog() {
  const initial = readScheduleState();
  let schedule: BackupSchedule = initial.schedule;
  let chosenDir: BackupDir | null = null;
  let permission: FolderPermission = "granted";
  let busy = false;

  const dialog = h("dialog", { class: "song-dialog backup-dialog", "aria-label": "Scheduled backups" });
  const folderName = h("span", { class: "muted sm" }, "Not chosen");
  const folderNote = h("p", { class: "muted xs" }, "");
  const folderInfo = h("p", { class: "muted xs" }, "");
  const reminder = h("p", { class: "muted sm", role: "status", "aria-label": "Backup reminder" }, "Checking the last backup...");
  const status = h("p", { class: "schedule-status", role: "status", "aria-label": "Scheduled backup status" }, "");
  const scheduleSelect = select(schedule, SCHEDULE_OPTIONS.map((item) => [item.value, item.label] as [BackupSchedule, string]), (value) => {
    schedule = value;
    updateButtons();
  }, "sm");
  scheduleSelect.setAttribute("aria-label", "Backup schedule");
  const include = h("input", { type: "checkbox", checked: initial.includeAudio }) as HTMLInputElement;
  const choose = button("Choose folder", () => { void chooseFolder(); });
  const allow = button("Allow folder", () => { void allowFolder(); });
  allow.hidden = true;
  const save = button("Save schedule", () => { void saveSchedule(); }, { class: "primary" });
  const backUp = button("Back up now", () => { void backupNow(); });
  const supported = canPickBackupFolder();

  function setStatus(text: string, bad = false) {
    status.className = bad ? "schedule-status bad" : "schedule-status";
    status.textContent = text;
  }

  function updateButtons() {
    choose.disabled = busy || !supported;
    allow.hidden = !(chosenDir && permission !== "granted");
    allow.disabled = busy;
    save.disabled = busy;
    backUp.disabled = busy || !supported;
  }

  function updateFolder() {
    folderName.textContent = chosenDir ? chosenDir.name : "Not chosen";
    if (!supported) folderNote.textContent = "This browser cannot write to a folder. Use Chrome or Edge, or use Back up this device.";
    else if (!chosenDir) folderNote.textContent = "Choose a folder on this device. OpenProd writes scheduled copies there.";
    else if (permission === "granted") folderNote.textContent = "OpenProd can write scheduled copies to this folder.";
    else if (permission === "prompt") folderNote.textContent = "The browser needs your permission to write in this folder. Choose Allow folder.";
    else folderNote.textContent = "The browser blocked access to this folder. Allow it in the browser settings, then choose the folder again.";
    updateButtons();
  }

  async function refreshCopies() {
    if (!chosenDir) { folderInfo.textContent = ""; return; }
    try {
      const names = await listScheduledBackups(chosenDir);
      folderInfo.textContent = names.length
        ? `${names.length} scheduled ${names.length === 1 ? "copy" : "copies"} in this folder. The last ${SCHEDULE_KEEP} are kept.`
        : "No scheduled copies in this folder yet.";
    } catch {
      folderInfo.textContent = "";
    }
  }

  async function refreshReminder() {
    try {
      const info = await backupHealthReminder();
      reminder.textContent = info.text;
      reminder.classList.toggle("warn", info.warn);
    } catch {
      reminder.textContent = "Could not read the last backup date.";
    }
  }

  async function chooseFolder() {
    if (busy) return;
    try {
      const dir = await pickBackupFolder();
      if (!dir) return;
      chosenDir = dir;
      permission = await folderPermission(dir);
      setStatus("");
      updateFolder();
      await refreshCopies();
    } catch (e) {
      setStatus("", false);
      setErrorText(status, e, ERROR_GUIDES.backupFolder);
      status.className = "schedule-status bad";
    }
  }

  async function allowFolder() {
    if (!chosenDir || busy) return;
    permission = await requestFolderPermission(chosenDir);
    updateFolder();
    await refreshCopies();
    await refreshReminder();
  }

  async function backupNow() {
    if (busy) return;
    if (!supported) { setStatus("This browser cannot write to a folder. Use Back up this device.", true); return; }
    if (!chosenDir) { setStatus("Choose a backup folder first.", true); return; }
    if (permission !== "granted") {
      permission = await requestFolderPermission(chosenDir);
      updateFolder();
      if (permission !== "granted") { setStatus("Allow the backup folder in the browser and try again.", true); return; }
    }
    busy = true;
    updateButtons();
    setStatus("Starting scheduled backup...");
    const ui = progressDialog("Scheduled backup", "Preparing backup...");
    try {
      const result = await runScheduledBackup({
        dir: chosenDir,
        signal: ui.signal,
        onProgress: (ratio, label) => ui.update(ratio * 100, 100, label),
      });
      if (ui.signal.aborted) throw cancelledError();
      ui.update(100, 100, "Scheduled backup saved.");
      ui.close();
      setStatus(`Backup saved to ${result.dirName}: ${result.name} (${formatSize(result.size)}).`);
      await refreshCopies();
      await refreshReminder();
    } catch (e) {
      ui.close();
      if (isCancelled(e)) setStatus(SCHEDULE_CANCELLED);
      else {
        setStatus("", true);
        setErrorText(status, e, ERROR_GUIDES.backupSave);
        status.className = "schedule-status bad";
      }
      await refreshReminder();
    } finally {
      busy = false;
      updateButtons();
    }
  }

  async function saveSchedule() {
    if (busy) return;
    if (schedule !== "off") {
      if (!supported) { setStatus("This browser cannot write to a folder. Use Back up this device.", true); return; }
      if (!chosenDir) { setStatus("Choose a backup folder first.", true); return; }
    }
    const next = { ...readScheduleState(), schedule, includeAudio: include.checked };
    writeScheduleState(next);
    if (schedule === "off") {
      setStatus("Backup schedule saved. The schedule is off.");
      await refreshReminder();
      return;
    }
    if (permission !== "granted") {
      permission = await requestFolderPermission(chosenDir!);
      updateFolder();
      if (permission !== "granted") { setStatus("Allow the backup folder to run scheduled backups.", true); return; }
    }
    if (!scheduleDue(next, Date.now())) {
      setStatus("Backup schedule saved.");
      await refreshReminder();
      return;
    }
    await backupNow();
  }

  dialog.append(
    h("div", { class: "song-line" }, h("h2", null, "Scheduled backups"), button(icon("x"), () => dialog.close(), { class: "ghost", title: "Close" })),
    h("p", { class: "muted sm" }, `Save a copy of this device to a folder on your computer on a schedule. OpenProd keeps the last ${SCHEDULE_KEEP} scheduled copies in that folder and removes older scheduled copies. Scheduled copies are not encrypted. Use Back up this device for a locked copy.`),
    h("div", { class: "song-line" }, h("span", { class: "muted sm" }, "Backup folder"), folderName, choose, allow),
    folderNote,
    folderInfo,
    h("div", { class: "song-line" }, h("label", { class: "muted sm" }, "Backup schedule"), scheduleSelect),
    h("label", { class: "backup-check" }, include, h("span", null, "Include DJ audio, recordings and local samples")),
    reminder,
    status,
    h("div", { class: "song-line backup-actions" }, button("Close", () => dialog.close()), backUp, save),
  );
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
  updateFolder();
  void refreshReminder();
  void loadBackupFolder().then(async (dir) => {
    if (!dir) return;
    chosenDir = dir;
    permission = await folderPermission(dir);
    updateFolder();
    await refreshCopies();
  }, () => { /* the folder stays unchosen */ });
}
