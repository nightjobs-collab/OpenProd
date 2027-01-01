// Run after npm run build.
import { chromium } from "playwright-core";
import { preview } from "vite";
import test from "node:test";
import assert from "node:assert/strict";

const DAY = 24 * 60 * 60 * 1000;
const SCHEDULED = /^openprod-scheduled-\d{4}-\d{2}-\d{2}-\d{6}-\d{3}\.openprod-backup$/;

test("scheduled backups write to a folder, keep the last copies, show the last date and run when due", async t => {
  const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
  t.after(() => server.close());
  const browser = await chromium.launch(process.env.OPENPROD_CHROME
    ? { executablePath: process.env.OPENPROD_CHROME } : undefined);
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("dialog", d => { void d.accept(); });
  // Headless Chrome has no native folder picker. Use an OPFS folder as the chosen backup folder.
  await page.addInitScript(() => {
    Object.defineProperty(window, "showDirectoryPicker", {
      configurable: true,
      value: async () => {
        const root = await navigator.storage.getDirectory();
        return root.getDirectoryHandle("backup-folder", { create: true });
      },
    });
  });
  const click = name => page.getByRole("button", { name, exact: true }).click();
  const boot = async () => {
    await click("Start the studio");
    await page.waitForFunction(() => window.openprodApi);
  };
  const folderNames = () => page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle("backup-folder");
    const names = [];
    for await (const [name] of dir.entries()) names.push(name);
    return names.sort();
  });

  await page.goto(server.resolvedUrls.local[0]);
  await boot();
  await click("Songs");
  await page.getByLabel("Song name").fill("Scheduled Song");
  await click("Rename");
  await click("Songs");
  const health = page.locator(".backup-health");
  await health.getByText(/No backup yet\./).waitFor();

  await click("Scheduled backups");
  const dialog = page.getByRole("dialog", { name: "Scheduled backups" });
  await dialog.waitFor();
  await dialog.getByText(/No backup yet\./).waitFor();
  await dialog.getByRole("button", { name: "Choose folder", exact: true }).click();
  await dialog.getByText("backup-folder", { exact: true }).waitFor();
  await dialog.getByLabel("Backup schedule").selectOption("daily");

  const status = dialog.locator(".schedule-status");
  const waitSaved = async (previous = "") => {
    await page.waitForFunction((prev) => {
      const el = document.querySelector('dialog[aria-label="Scheduled backups"] .schedule-status');
      return !!el && el.textContent !== prev && el.textContent.startsWith("Backup saved to backup-folder:");
    }, previous);
    return status.textContent();
  };
  await dialog.getByRole("button", { name: "Save schedule", exact: true }).click();
  const firstStatus = await waitSaved();
  assert.match(firstStatus, /Backup saved to backup-folder: openprod-scheduled-.*\.openprod-backup/);
  const firstFiles = await folderNames();
  assert.equal(firstFiles.length, 1);
  assert.match(firstFiles[0], SCHEDULED);
  const firstFile = firstFiles[0];

  let previous = firstStatus;
  let latest = firstFile;
  for (let i = 0; i < 3; i++) {
    await dialog.getByRole("button", { name: "Back up now", exact: true }).click();
    previous = await waitSaved(previous);
    latest = (previous.match(/openprod-scheduled-[^ ()]+/) ?? [""])[0];
  }
  const kept = await folderNames();
  assert.equal(kept.length, 3, "the folder keeps the last 3 scheduled copies");
  for (const name of kept) assert.match(name, SCHEDULED);
  assert.equal(kept.includes(firstFile), false, "the oldest copy is removed");
  assert.ok(kept.includes(latest), "the newest copy is kept");
  assert.equal(await dialog.locator(".muted.xs").filter({ hasText: /3 scheduled copies in this folder/ }).count(), 1);

  await dialog.getByRole("button", { name: "Close", exact: true }).last().click();
  await click("Songs");
  await health.getByText(/Last backup /).waitFor();
  await health.getByText(/No work changed since the last backup\./).waitFor();
  await page.getByLabel("Song name").fill("Scheduled Song 2");
  await click("Rename");
  await click("Songs");
  await health.getByText(/1 song.*changed since the last backup\./).waitFor();
  await page.getByTitle("Close library").click();

  // A due schedule runs on the next start and keeps the newest copies again.
  const beforeMax = kept[kept.length - 1];
  const oldAt = Date.now() - 2 * DAY;
  await page.evaluate((at) => {
    const state = JSON.parse(localStorage.getItem("openprod-backup-schedule"));
    state.lastBackupAt = at;
    localStorage.setItem("openprod-backup-schedule", JSON.stringify(state));
  }, oldAt);
  await page.reload();
  await boot();
  let afterAuto = await folderNames();
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline && !afterAuto.some(name => name > beforeMax)) {
    await page.waitForTimeout(300);
    afterAuto = await folderNames();
  }
  const state = await page.evaluate(() => JSON.parse(localStorage.getItem("openprod-backup-schedule")));
  assert.ok(afterAuto.some(name => name > beforeMax), JSON.stringify({ beforeMax, afterAuto, state }));
  assert.equal(afterAuto.length, 3, "the automatic run also keeps only 3 copies");
  assert.ok(state.lastBackupAt > oldAt, "the automatic run records the new backup date");
  assert.equal(state.lastError, undefined);
  assert.deepEqual(errors, []);
});
