// Run after npm run build.
import { chromium } from "playwright-core";
import { preview } from "vite";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { unzip } from "../src/io/zip.ts";

test("backup reuses unchanged audio, asks for the earlier file and skips identical audio on restore", async t => {
  const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
  t.after(() => server.close());
  const browser = await chromium.launch(process.env.OPENPROD_CHROME
    ? { executablePath: process.env.OPENPROD_CHROME } : undefined);
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("dialog", dialog => { void dialog.accept(); });
  const click = name => page.getByRole("button", { name, exact: true }).click();
  const boot = async () => {
    await click("Start the studio");
    await page.waitForFunction(() => window.openprodApi);
  };

  await page.goto(server.resolvedUrls.local[0]);
  await boot();
  await page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open("openprod-library", 2);
      request.onupgradeneeded = () => {
        const value = request.result;
        if (!value.objectStoreNames.contains("tracks")) value.createObjectStore("tracks", { keyPath: "id" });
        if (!value.objectStoreNames.contains("playlists")) value.createObjectStore("playlists", { keyPath: "id" });
        if (!value.objectStoreNames.contains("audio")) value.createObjectStore("audio");
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise((resolve, reject) => {
      const transaction = db.transaction("audio", "readwrite");
      transaction.oncomplete = () => resolve();
      transaction.onabort = transaction.onerror = () => reject(transaction.error);
      transaction.objectStore("audio").put(new Blob([new Uint8Array(120000).fill(7)], { type: "audio/wav" }), "sample:a");
    });
    db.close();
  });

  // First backup holds the audio in its own file.
  await click("Songs");
  await click("Back up this device");
  const backupDialog = page.getByRole("dialog", { name: "Back up this device" });
  await backupDialog.waitFor();
  const firstDownload = page.waitForEvent("download");
  await backupDialog.getByRole("button", { name: "Back up this device", exact: true }).click();
  const baseBytes = await readFile(await (await firstDownload).path());
  await backupDialog.getByText(/Backup saved:/).waitFor();

  // Second backup reuses the unchanged audio from the first file.
  await backupDialog.getByLabel("Reuse unchanged audio from an earlier backup").check();
  const chooseBase = page.waitForEvent("filechooser");
  await backupDialog.getByRole("button", { name: "Choose earlier backup", exact: true }).click();
  await (await chooseBase).setFiles({
    name: "earlier.openprod-backup", mimeType: "application/zip", buffer: baseBytes,
  });
  await backupDialog.getByText("earlier.openprod-backup").waitFor();
  const secondDownload = page.waitForEvent("download");
  await backupDialog.getByRole("button", { name: "Back up again", exact: true }).click();
  const reuseBytes = await readFile(await (await secondDownload).path());
  await backupDialog.getByText(/1 audio file reused from earlier\.openprod-backup/).waitFor();
  assert.ok(reuseBytes.length < baseBytes.length, "the reused backup is smaller than the full backup");
  const entries = await unzip(new Uint8Array(reuseBytes));
  assert.equal([...entries.keys()].some(name => name.startsWith("audio/")), false, "reused audio is not stored again");
  const stored = JSON.parse(new TextDecoder().decode(entries.get("backup.json")));
  assert.equal(stored.base.name, "earlier.openprod-backup");
  assert.match(stored.audio[0].reuse, /^audio\/.*\.wav$/);
  await backupDialog.getByRole("button", { name: "Close", exact: true }).last().click();

  // Restore asks for the earlier file and skips identical audio already on this device.
  await click("Songs");
  const chooseRestore = page.waitForEvent("filechooser");
  await click("Restore from backup");
  await (await chooseRestore).setFiles({ name: "next.openprod-backup", mimeType: "application/zip", buffer: reuseBytes });
  const baseDialog = page.getByRole("dialog", { name: "Choose earlier backup" });
  await baseDialog.waitFor();
  await baseDialog.getByText(/This backup reuses audio from earlier\.openprod-backup/).waitFor();
  const chooseEarlier = page.waitForEvent("filechooser");
  await baseDialog.getByRole("button", { name: "Choose earlier backup", exact: true }).click();
  await (await chooseEarlier).setFiles({ name: "earlier.openprod-backup", mimeType: "application/zip", buffer: baseBytes });
  const restoreDialog = page.getByRole("dialog", { name: "Restore from backup" });
  await restoreDialog.waitFor();
  const previewText = await restoreDialog.textContent();
  assert.match(previewText, /Nothing will change\. The backup matches this device\./);
  assert.match(previewText, /1 audio file already matches\./);
  assert.equal(await restoreDialog.getByRole("button", { name: "Restore backup", exact: true }).isDisabled(), true);
  await restoreDialog.getByRole("button", { name: "Cancel", exact: true }).click();

  // Verify backup asks for the earlier file too and checks the reused audio.
  await page.getByTitle("Open, save and export").click();
  const chooseVerify = page.waitForEvent("filechooser");
  await page.locator(".menu button").filter({ hasText: "Verify backup" }).click();
  await (await chooseVerify).setFiles({ name: "next.openprod-backup", mimeType: "application/zip", buffer: reuseBytes });
  const verifyBaseDialog = page.getByRole("dialog", { name: "Choose earlier backup" });
  await verifyBaseDialog.waitFor();
  const chooseVerifyBase = page.waitForEvent("filechooser");
  await verifyBaseDialog.getByRole("button", { name: "Choose earlier backup", exact: true }).click();
  await (await chooseVerifyBase).setFiles({ name: "earlier.openprod-backup", mimeType: "application/zip", buffer: baseBytes });
  await page.getByText(/Backup is valid\..*1 audio file.*2 fingerprints matched\./).waitFor();
  assert.deepEqual(errors, []);
});
