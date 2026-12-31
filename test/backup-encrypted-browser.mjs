// Run after npm run build.
import { chromium } from "playwright-core";
import { preview } from "vite";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { ENCRYPTED_BACKUP_MAGIC, isEncryptedBackup } from "../src/io/backup-crypto.ts";

test("an encrypted backup warns about a lost password, rejects a wrong password and restores with the right one", async t => {
  const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
  t.after(() => server.close());
  const browser = await chromium.launch(process.env.OPENPROD_CHROME
    ? { executablePath: process.env.OPENPROD_CHROME } : undefined);
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(10000);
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
  await click("Songs");
  await page.getByLabel("Song name").fill("Secret Garden");
  await click("Rename");
  await click("Songs");

  await click("Back up this device");
  const backupDialog = page.getByRole("dialog", { name: "Back up this device" });
  await backupDialog.waitFor();
  const downloads = [];
  page.on("download", download => downloads.push(download));
  await backupDialog.getByLabel("Encrypt this backup with a password").check();
  await backupDialog.getByText("If you lose this password, the backup cannot be opened. No one can recover it.").waitFor();
  await backupDialog.getByRole("button", { name: "Back up this device", exact: true }).click();
  await backupDialog.getByText("Enter a password, or turn off encryption.").waitFor();
  assert.equal(downloads.length, 0);

  await backupDialog.getByLabel("Backup password").fill("correct horse battery");
  const downloadPromise = page.waitForEvent("download");
  await backupDialog.getByRole("button", { name: "Back up this device", exact: true }).click();
  const download = await downloadPromise;
  await backupDialog.getByText(/Backup saved: .*The file is locked with your password\./).waitFor();
  const bytes = await readFile(await download.path());
  assert.equal(await isEncryptedBackup(new Blob([bytes])), true);
  assert.deepEqual([...bytes.subarray(0, ENCRYPTED_BACKUP_MAGIC.length)], [...ENCRYPTED_BACKUP_MAGIC]);
  assert.equal(new TextDecoder().decode(bytes).includes("Secret Garden"), false);
  await backupDialog.getByRole("button", { name: "Close", exact: true }).last().click();

  await click("Songs");
  await click("New");
  await click("Songs");
  await page.getByTitle("Delete Secret Garden", { exact: true }).click();
  const deleted = page.locator(".recently-deleted .deleted-item").filter({ hasText: "Secret Garden" });
  await deleted.waitFor();
  await page.getByRole("button", { name: "Delete forever Secret Garden", exact: true }).click();
  await page.getByText("Nothing deleted recently.").waitFor();

  const choose = page.waitForEvent("filechooser");
  await click("Restore from backup");
  await (await choose).setFiles({ name: "locked.openprod-backup", mimeType: "application/octet-stream", buffer: bytes });
  const passwordDialog = page.getByRole("dialog", { name: "Open encrypted backup" });
  await passwordDialog.waitFor();
  await passwordDialog.getByText("This backup is encrypted. Enter its password.").waitFor();
  await passwordDialog.getByText("This backup is locked with a password. If you lose the password, the backup cannot be opened. No one can recover it.").waitFor();
  await passwordDialog.getByLabel("Backup password").fill("wrong password");
  await passwordDialog.getByRole("button", { name: "Open backup", exact: true }).click();
  await passwordDialog.getByText("That password is wrong. Check the password and try again.").waitFor();
  assert.equal(await page.getByRole("dialog", { name: "Restore from backup" }).count(), 0, "a wrong password does not open the preview");

  await passwordDialog.getByLabel("Backup password").fill("correct horse battery");
  await passwordDialog.getByRole("button", { name: "Open backup", exact: true }).click();
  const restoreDialog = page.getByRole("dialog", { name: "Restore from backup" });
  await restoreDialog.waitFor();
  assert.match(await restoreDialog.textContent(), /Add 1 song: Secret Garden/);
  await restoreDialog.getByRole("button", { name: "Restore backup", exact: true }).click();

  await page.getByRole("button", { name: "Start the studio", exact: true }).waitFor();
  await boot();
  await click("Songs");
  await page.getByTitle("Open Secret Garden", { exact: true }).waitFor();
  assert.deepEqual(errors, []);
});
