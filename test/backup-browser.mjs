// Run after npm run build.
import { chromium } from "playwright-core";
import { preview } from "vite";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("device backup carries Recently deleted songs and restores their earlier versions", async t => {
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

  await page.goto(server.resolvedUrls.local[0]);
  await boot();
  await click("Songs");
  await page.getByLabel("Song name").fill("Garden");
  await click("Rename");
  await click("Songs");
  await page.getByLabel("Song name").fill("Garden v2");
  await click("Rename");
  await click("Songs");
  await click("New");
  await click("Songs");
  await page.getByTitle("Delete Garden v2", { exact: true }).click();
  const deleted = page.locator(".recently-deleted .deleted-item").filter({ hasText: "Garden v2" });
  await deleted.waitFor();
  assert.match(await deleted.textContent(), /2 earlier versions/);

  // Back up while the song is in Recently deleted.
  await click("Back up this device");
  const backupDialog = page.getByRole("dialog", { name: "Back up this device" });
  await backupDialog.waitFor();
  const download = page.waitForEvent("download");
  await backupDialog.getByRole("button", { name: "Back up this device", exact: true }).click();
  const bytes = await readFile(await (await download).path());
  await backupDialog.getByText(/Backup saved: .*1 recently deleted song/).waitFor();
  await backupDialog.getByRole("button", { name: "Close", exact: true }).last().click();

  // Remove the item from this device, then restore the backup.
  await click("Songs");
  await page.getByRole("button", { name: "Delete forever Garden v2", exact: true }).click();
  await page.getByText("Nothing deleted recently.").waitFor();
  const choose = page.waitForEvent("filechooser");
  await click("Restore from backup");
  await (await choose).setFiles({ name: "device.openprod-backup", mimeType: "application/zip", buffer: bytes });
  const restoreDialog = page.getByRole("dialog", { name: "Restore from backup" });
  await restoreDialog.waitFor();
  const previewText = await restoreDialog.textContent();
  assert.match(previewText, /1 recently deleted song/);
  assert.match(previewText, /Add 1 recently deleted song: Garden v2\./);
  await restoreDialog.getByRole("button", { name: "Restore backup", exact: true }).click();

  await page.getByRole("button", { name: "Start the studio", exact: true }).waitFor();
  await boot();
  await click("Songs");
  const restored = page.locator(".recently-deleted .deleted-item").filter({ hasText: "Garden v2" });
  await restored.waitFor();
  assert.match(await restored.textContent(), /2 earlier versions/);
  await restored.getByRole("button", { name: "Restore Garden v2", exact: true }).click();
  await page.getByTitle("Open Garden v2", { exact: true }).waitFor();
  await page.getByTitle("Open Garden v2", { exact: true }).click();
  assert.equal(await page.evaluate(() => openprod.project.name), "Garden v2");
  await page.getByTitle("Open, save and export").click();
  await page.getByRole("button", { name: /Earlier versions/ }).click();
  const history = page.getByRole("dialog", { name: "Earlier versions" });
  await history.waitFor();
  await page.waitForFunction(() => document.querySelectorAll('dialog[aria-label="Earlier versions"] .song-list .btn').length >= 2);
  assert.ok(await history.locator(".song-list .btn").count() >= 2);
  assert.deepEqual(errors, []);
});
