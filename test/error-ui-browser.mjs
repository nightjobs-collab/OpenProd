import { chromium } from "playwright-core";
import { preview } from "vite";
import test from "node:test";
import assert from "node:assert/strict";

test("error toast links open help and the error log shows scrubbed detail", async t => {
  // Run after npm run build. Serve under the GitHub Pages repository prefix.
  const server = await preview({ base: "/OpenProd/", preview: { host: "127.0.0.1", port: 0 } });
  t.after(() => server.close());
  const root = server.resolvedUrls.local[0];
  const browser = await chromium.launch(process.env.OPENPROD_CHROME
    ? { executablePath: process.env.OPENPROD_CHROME } : undefined);
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.route("**/*", route => route.request().url().startsWith(root) ? route.continue() : route.abort());
  await page.goto(root);
  await page.locator(".studio-entry").click();
  await page.waitForFunction(() => window.openprodApi);

  await page.getByRole("button", { name: "Songs", exact: true }).click();
  const choose = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Import project", exact: true }).click();
  await (await choose).setFiles({
    name: "broken.openprod",
    mimeType: "application/json",
    buffer: Buffer.from('{"version":1,"tracks":[]}'),
  });
  const toast = page.locator(".toast");
  await toast.waitFor();
  assert.equal(
    await toast.locator(".toast-msg").textContent(),
    "Could not open that project file. It may be damaged or not be an OpenProd project. Choose an .openprod file exported by OpenProd. Troubleshooting",
  );
  const link = toast.locator("a.toast-link");
  assert.equal(await link.textContent(), "Troubleshooting");
  assert.equal(await link.getAttribute("href"), "./docs/troubleshooting.html#a-file-will-not-open-or-play");
  const [docs] = await Promise.all([page.waitForEvent("popup"), link.click()]);
  await docs.waitForLoadState("domcontentloaded");
  assert.equal(new URL(docs.url()).pathname, "/OpenProd/docs/troubleshooting.html");
  assert.equal(new URL(docs.url()).hash, "#a-file-will-not-open-or-play");
  assert.match(await docs.locator("#a-file-will-not-open-or-play").textContent(), /A file will not open or play/);
  await docs.close();

  await page.evaluate(() => {
    window.dispatchEvent(new ErrorEvent("error", { error: new Error("Boom at C:\\Users\\me\\secret.wav from data:audio/wav;base64,AAAA") }));
  });
  await page.waitForFunction(() => document.querySelector(".toast .toast-msg")?.textContent?.includes("Something unexpected stopped that action"));
  assert.equal(await toast.locator("a.toast-link").getAttribute("href"), "./docs/troubleshooting.html#an-unexpected-error-appeared");

  await page.getByTitle("Open, save and export").click();
  await page.getByRole("button", { name: /Error log/ }).click();
  const dialog = page.getByRole("dialog", { name: "Error log" });
  await dialog.waitFor();
  assert.equal(await dialog.locator(".error-log-summary").textContent(), "2 errors kept in this tab.");
  const latest = dialog.locator(".error-item").first();
  assert.match(await latest.textContent(), /Uncaught error/);
  assert.match(await latest.locator(".error-message").textContent(), /Something unexpected stopped that action/);
  assert.equal(await latest.locator(".error-detail").textContent(), "Detail: Boom at <path> from <data>");
  const earlier = dialog.locator(".error-item").nth(1);
  assert.match(await earlier.locator(".error-message").textContent(), /Could not open that project file/);
  assert.match(await earlier.locator(".error-detail").textContent(), /^Detail: Invalid OpenProd project/);
  assert.deepEqual(errors, []);
});
