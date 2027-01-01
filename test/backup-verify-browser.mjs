// Run after npm run build.
import { chromium } from "playwright-core";
import { preview } from "vite";
import test from "node:test";
import assert from "node:assert/strict";
import { demoProject } from "../src/core/project.ts";
import { BACKUP_FORMAT, BACKUP_VERSION, packBackup, validateBackup } from "../src/io/backup.ts";
import { encryptBackup } from "../src/io/backup-crypto.ts";
import { unzip, zip } from "../src/io/zip.ts";

function project(name) {
  const p = demoProject();
  p.name = name;
  return JSON.stringify(p);
}

function manifest() {
  return validateBackup({
    format: BACKUP_FORMAT, version: BACKUP_VERSION, app: "OpenProd", createdAt: 1000,
    includesAudio: true,
    songs: [{ id: "verify-song", name: "Verify Song", updated: 10, manual: true, json: project("Verify Song") }],
    active: "verify-song", versions: [], tracks: [], playlists: [], generated: [],
    audio: [{ key: "sample:a", type: "audio/wav", size: 3, file: "audio/0001.bin" }],
    settings: {},
  });
}

test("Verify backup checks a backup and an encrypted one with its password before any restore", async t => {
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
  const click = name => page.getByRole("button", { name, exact: true }).click();
  const boot = async () => {
    await click("Start the studio");
    await page.waitForFunction(() => window.openprodApi);
  };

  const bytes = await packBackup(manifest(), new Map([["sample:a", new Uint8Array([1, 2, 3])]]));
  const locked = await encryptBackup(new Blob([bytes]), "correct horse", { iterations: 1000, chunkSize: 1024 });
  const entries = await unzip(bytes);
  const changed = new Map(entries);
  changed.set("audio/0001.bin", new Uint8Array([1, 2, 4]));
  const damagedBytes = zip(Object.fromEntries(changed));

  await page.goto(server.resolvedUrls.local[0]);
  await boot();
  const beforeName = await page.evaluate(() => openprod.project.name);

  // Verify an encrypted backup from the Songs dialog.
  await click("Songs");
  const chooseLocked = page.waitForEvent("filechooser");
  await click("Verify backup");
  await (await chooseLocked).setFiles({
    name: "locked.openprod-backup", mimeType: "application/octet-stream",
    buffer: Buffer.from(await locked.arrayBuffer()),
  });
  const passwordDialog = page.getByRole("dialog", { name: "Verify encrypted backup" });
  await passwordDialog.waitFor();
  await passwordDialog.getByText("This backup is encrypted. Enter its password.").waitFor();
  await passwordDialog.getByLabel("Backup password").fill("wrong password");
  await passwordDialog.getByRole("button", { name: "Check backup", exact: true }).click();
  await passwordDialog.getByText("That password is wrong. Check the password and try again.").waitFor();
  await passwordDialog.getByLabel("Backup password").fill("correct horse");
  await passwordDialog.getByRole("button", { name: "Check backup", exact: true }).click();
  await page.getByText(/Backup is valid\. 1 song, .*1 audio file.*2 fingerprints matched\./).waitFor();
  assert.equal(await page.getByRole("dialog", { name: "Restore from backup" }).count(), 0, "verify does not open a restore preview");
  assert.equal(await page.evaluate(() => openprod.project.name), beforeName, "verify does not change the current song");

  // A damaged backup is named as damaged from the folder menu.
  await page.getByTitle("Open, save and export").click();
  const chooseDamaged = page.waitForEvent("filechooser");
  await page.locator(".menu button").filter({ hasText: "Verify backup" }).click();
  await (await chooseDamaged).setFiles({ name: "damaged.openprod-backup", mimeType: "application/zip", buffer: Buffer.from(damagedBytes) });
  const errorToast = page.locator(".toast.error");
  await errorToast.getByText(/This backup is damaged\./).waitFor();
  await page.getByRole("button", { name: "Dismiss error", exact: true }).click();
  await page.waitForFunction(() => !document.querySelector(".toast.error")?.classList.contains("show"));

  // Restore also stops on a damaged file before the preview.
  await click("Songs");
  const chooseRestore = page.waitForEvent("filechooser");
  await click("Restore from backup");
  await (await chooseRestore).setFiles({ name: "damaged.openprod-backup", mimeType: "application/zip", buffer: Buffer.from(damagedBytes) });
  await page.locator(".toast.error").filter({ hasText: "This backup is damaged." }).waitFor();
  assert.equal(await page.getByRole("dialog", { name: "Restore from backup" }).count(), 0, "a damaged backup does not open the restore preview");
  assert.deepEqual(errors, []);
});
