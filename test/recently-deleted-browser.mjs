import { chromium } from "playwright-core";
import { preview } from "vite";
import test from "node:test";
import assert from "node:assert/strict";

test("deleted songs wait in Recently deleted and can be restored or removed", async t => {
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
  await page.getByTitle("Delete Garden v2", { exact: true }).waitFor();
  await page.getByTitle("Delete Garden v2", { exact: true }).click();

  const deleted = page.locator(".recently-deleted .deleted-item").filter({ hasText: "Garden v2" });
  await deleted.waitFor();
  assert.match(await deleted.textContent(), /2 earlier versions/);
  assert.match(await page.locator(".recently-deleted").textContent(), /stay for 30 days/);
  assert.match(await page.locator(".recently-deleted").textContent(), /removes them automatically/);
  assert.match(await page.locator(".recently-deleted").textContent(), /50 MB/);
  assert.equal(await page.getByTitle("Open Garden v2", { exact: true }).count(), 0);

  await page.reload();
  await boot();
  await click("Songs");
  const persisted = page.locator(".recently-deleted .deleted-item").filter({ hasText: "Garden v2" });
  await persisted.waitFor();
  await persisted.getByRole("button", { name: "Restore Garden v2" }).click();
  await page.getByTitle("Open Garden v2", { exact: true }).waitFor();
  await page.waitForFunction(() => !document.querySelector(".recently-deleted .deleted-item"));

  await page.getByTitle("Open Garden v2", { exact: true }).click();
  assert.equal(await page.evaluate(() => openprod.project.name), "Garden v2");
  await page.getByTitle("Open, save and export").click();
  await page.getByRole("button", { name: /Earlier versions/ }).click();
  const history = page.getByRole("dialog", { name: "Earlier versions" });
  await history.waitFor();
  await page.waitForFunction(() => document.querySelectorAll('dialog[aria-label="Earlier versions"] .song-list .btn').length >= 2);
  assert.ok(await history.locator(".song-list .btn").count() >= 2);
  await history.getByTitle("Close").click();

  await click("Songs");
  await click("New");
  await click("Songs");
  await page.getByTitle("Delete Garden v2", { exact: true }).click();
  const again = page.locator(".recently-deleted .deleted-item").filter({ hasText: "Garden v2" });
  await again.waitFor();
  await again.getByRole("button", { name: "Delete forever Garden v2" }).click();
  await page.getByText("Nothing deleted recently.").waitFor();
  assert.equal(await page.locator(".recently-deleted .deleted-item").count(), 0);

  await page.reload();
  await boot();
  await click("Songs");
  await page.getByText("Nothing deleted recently.").waitFor();
  assert.equal(await page.getByTitle("Open Garden v2", { exact: true }).count(), 0);
  assert.deepEqual(errors, []);
});
