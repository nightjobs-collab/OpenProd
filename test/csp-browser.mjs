// Run after npm run build.
import { chromium } from "playwright-core";
import { preview } from "vite";
import test from "node:test";
import assert from "node:assert/strict";

test("the built studio sends a baseline policy and keeps live coding", async t => {
  const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
  t.after(() => server.close());
  const browser = await chromium.launch(process.env.OPENPROD_CHROME ? { executablePath: process.env.OPENPROD_CHROME } : { channel: "chrome" });
  t.after(() => browser.close());
  const page = await browser.newPage({ reducedMotion: "reduce", serviceWorkers: "block" });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.route("https://example.invalid/**", r => r.abort());
  await page.goto(server.resolvedUrls.local[0]);

  const policy = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute("content");
  assert.ok(policy, "the built page has a content security policy");
  for (const rule of ["object-src 'none'", "base-uri 'none'", "frame-src 'none'", "form-action 'none'"]) {
    assert.ok(policy.includes(rule), rule);
  }

  // Live coding runs through new Function, so the policy must keep it working.
  assert.equal(await page.evaluate(() => new Function("return 40 + 2")()), 42);

  await page.getByRole("button", { name: "Start the studio", exact: true }).click();
  await page.waitForFunction(() => window.openprodApi);

  const violations = await page.evaluate(async () => {
    const seen = [];
    document.addEventListener("securitypolicyviolation", (event) => seen.push(event.violatedDirective));
    const base = document.createElement("base");
    base.href = "https://example.invalid/";
    document.head.append(base);
    const object = document.createElement("object");
    object.data = "./icon.svg";
    document.body.append(object);
    const frame = document.createElement("iframe");
    frame.src = "./icon.svg";
    document.body.append(frame);
    const form = document.createElement("form");
    form.action = "https://example.invalid/";
    form.method = "post";
    form.target = "_blank";
    document.body.append(form);
    form.submit();
    await new Promise(done => setTimeout(done, 300));
    return { seen, base: document.baseURI };
  });
  for (const directive of ["base-uri", "object-src", "frame-src", "form-action"]) {
    assert.ok(violations.seen.includes(directive), `${directive}: ${violations.seen.join(", ")}`);
  }
  assert.ok(!violations.base.startsWith("https://example.invalid/"), violations.base);
  assert.deepEqual(errors, []);
});
