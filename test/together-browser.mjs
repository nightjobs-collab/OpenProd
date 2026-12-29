// Build first. Three browsers join one song through invite and reply codes, on this computer only.
import { chromium } from "playwright-core";
import { preview } from "vite";
import test from "node:test";
import assert from "node:assert/strict";
import { encodeWav } from "../src/io/wav.ts";
import { hash } from "../src/core/together.ts";

test("people edit, undo, record and play one song together", async (t) => {
  const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
  t.after(() => server.close());
  const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"], ...(process.env.OPENPROD_CHROME ? { executablePath: process.env.OPENPROD_CHROME } : { channel: "chrome" }) });
  t.after(() => browser.close());
  const errors = [], all = [];
  const enter = async (name, url) => {
    const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
    page.on("pageerror", (e) => errors.push(`${name}: ${e.message}`));
    page.setDefaultTimeout(9000);
    // No address server: everyone is on this computer.
    await page.addInitScript((n) => { localStorage.setItem("openprod-join-far", "0"); localStorage.setItem("openprod-my-name", n); }, name);
    await page.goto(url);
    await page.locator(".studio-entry").click();
    await page.waitForFunction(() => window.openprodApi);
    return page;
  };
  const host = await enter("Ana", server.resolvedUrls.local[0]);
  all.push(host);
  const panel = (page) => page.getByTitle("Work together").click(), close = (page) => page.locator(".together").getByTitle("Close").click();
  const said = (page, text) => page.waitForFunction((s) => document.querySelector(".toast-msg")?.textContent?.includes(s), text);
  const codeOf = async (p, selector) => {
    await p.waitForFunction((s) => {
      const el = document.querySelector(s);
      return !!el && /^\d{3} \d{3} \d{3}$/.test(el.textContent?.trim() ?? "");
    }, selector);
    return (await p.locator(selector).last().textContent())?.trim();
  };
  // Invite one person and wait until both sides show the same safety code. The host dialog stays open.
  const invite = async (name) => {
    await panel(host);
    await host.getByRole("button", { name: /^Invite someone/ }).click();
    const page = await enter(name, await host.getByLabel("Invite link").inputValue());
    await page.getByRole("button", { name: "Make my reply" }).click();
    await host.getByLabel("The reply").fill(await page.getByLabel("Your reply").inputValue());
    const hostCode = await codeOf(host, ".together .person.pending .code");
    const guestCode = await codeOf(page, ".together .safety-code");
    assert.equal(hostCode, guestCode);
    return page;
  };
  const add = async (name, role = "Can edit") => {
    const page = await invite(name);
    if (role === "Can view") await host.getByLabel(`Role for ${name}`).selectOption({ label: "Can view" });
    await host.getByRole("button", { name: "Approve" }).click();
    await page.waitForFunction(() => openprod.shared);
    await close(host);
    all.push(page);
    return page;
  };
  const settle = async (pages = all) => {
    let songs;
    for (let i = 0; i < 30; i++) {
      await host.waitForTimeout(200);
      songs = await Promise.all(pages.map((p) => p.evaluate(() => JSON.parse(JSON.stringify(openprod.project)))));
      if (new Set(songs.map(hash)).size === 1) return songs[0];
    }
    assert.fail("The songs differ");
  };
  const ben = await add("Ben");
  await settle();
  await ben.evaluate(() => { openprod.checkpoint(); openprod.project.tracks[1].vol = -20; openprod.changed({ mix: true }); });
  await host.evaluate(() => { openprod.checkpoint(); openprod.project.tracks[2].pan = 0.5; openprod.project.bpm = 100; openprod.changed({ mix: true }); });
  assert.equal((await settle()).tracks[1].vol, -20);
  // Undo takes back Ben's edit and keeps Ana's.
  await ben.evaluate(() => openprod.undo());
  const song = await settle();
  assert.deepEqual([song.tracks[1].vol, song.tracks[2].pan, song.bpm], [-6, 0.5, 100]);
  // A recording made by one guest reaches the other through the host.
  const wav = Buffer.from(encodeWav([Float32Array.from({ length: 44100 * 4 }, (_, i) => 0.4 * Math.sin(i * 0.03))], 44100)).toString("base64");
  await ben.evaluate((b) => openprodApi.addAudio(new Blob([Uint8Array.from(atob(b), (c) => c.charCodeAt(0))], { type: "audio/wav" }), { track: "Voice", name: "voice.wav" }), wav);
  const cleo = await add("Cleo");
  for (const p of all) await p.waitForFunction(() => { const id = openprod.project.tracks.find((x) => x.name === "Voice")?.pool?.[0]?.audio.s; return openprod.samples.get(id)?.duration === 4; });
  // Code somebody else wrote does not run by itself, not even after a reload.
  await cleo.evaluate(() => { const x = openprod.project.tracks.find((k) => k.code !== undefined); x.code = 'globalThis.ran = 1; return s("bd")'; openprod.compile(x); openprod.changed(); });
  await settle();
  assert.deepEqual(await Promise.all(all.map((p) => p.evaluate(() => globalThis.ran))), [undefined, undefined, 1].map((x) => x ?? undefined));
  assert.match(await host.evaluate(() => [...openprod.codeErrors.values()].join()), /This code came from another person or an imported file/);
  // Play together.
  for (const p of all) { await panel(p); await p.getByLabel("Play together").check(); await close(p); }
  await ben.evaluate(() => { openprod.engine.mode = "arrange"; openprodApi.play(4); });
  await host.waitForFunction(() => openprod.engine.playing);
  await host.waitForTimeout(1000);
  const at = await Promise.all(all.map((p) => p.evaluate(() => (openprod.engine.beat * 60) / 100 - (performance.timeOrigin + performance.now()) / 1000)));
  assert.ok(Math.max(...at) - Math.min(...at) < 0.12, at.join(" "));
  await cleo.evaluate(() => openprodApi.stop());
  await host.waitForFunction(() => !openprod.engine.playing);
  // Deny a join. The guest stays on their own song.
  const dana = await invite("Dana");
  await host.locator(".together .person.pending", { hasText: "Dana" }).getByRole("button", { name: "Deny" }).click();
  await Promise.all([said(host, "Dana was not approved"), said(dana, "The host did not approve this join. You keep your own song.")]);
  await dana.waitForFunction(() => !openprod.shared);
  assert.equal(await host.locator(".together .person.pending", { hasText: "Dana" }).count(), 0);
  await close(host);
  // Approve a guest as Can view. Their edits go back to the host copy and never reach the host.
  const eve = await add("Eve", "Can view");
  await said(eve, "You joined in view only mode.");
  await panel(host);
  assert.equal(await host.getByLabel("Role for Eve").inputValue(), "view");
  const hostVol = await host.evaluate(() => openprod.project.tracks[1].vol);
  await eve.evaluate(() => { openprod.checkpoint(); openprod.project.tracks[1].vol = -33; openprod.changed({ mix: true }); });
  await eve.waitForFunction((v) => openprod.project.tracks[1].vol === v, hostVol);
  assert.equal(await host.evaluate(() => openprod.project.tracks[1].vol), hostVol);
  await settle();
  // A role change to Can edit lets the guest change the shared song.
  await host.getByLabel("Role for Eve").selectOption({ label: "Can edit" });
  await said(eve, "The host changed your role to Can edit.");
  assert.equal(await host.getByLabel("Role for Eve").inputValue(), "edit");
  await eve.evaluate(() => { openprod.checkpoint(); openprod.project.tracks[2].pan = -0.25; openprod.changed({ mix: true }); });
  await host.waitForFunction(() => openprod.project.tracks[2].pan === -0.25);
  assert.equal((await settle()).tracks[2].pan, -0.25);
  // A role change back to Can view reverts a fresh local edit.
  await host.getByLabel("Role for Eve").selectOption({ label: "Can view" });
  await said(eve, "The host changed your role to Can view.");
  assert.equal(await host.getByLabel("Role for Eve").inputValue(), "view");
  await eve.evaluate(() => { openprod.checkpoint(); openprod.project.tracks[2].pan = 0.9; openprod.changed({ mix: true }); });
  await eve.waitForFunction(() => openprod.project.tracks[2].pan === -0.25);
  assert.equal(await host.evaluate(() => openprod.project.tracks[2].pan), -0.25);
  await panel(eve);
  assert.match(await eve.locator(".together").innerText(), /You can view this song/);
  await close(eve);
  // Remove a guest. They keep their copy and stop receiving later edits.
  await host.locator(".together .person", { hasText: "Eve" }).getByRole("button", { name: "Remove" }).click();
  await Promise.all([said(host, "Eve was removed"), said(eve, "The host removed you. You keep a copy of the song.")]);
  await eve.waitForFunction(() => !openprod.shared);
  const eveSong = await eve.evaluate(() => JSON.parse(JSON.stringify(openprod.project)));
  assert.equal(await host.locator(".together .person", { hasText: "Eve" }).count(), 0);
  all.splice(all.indexOf(eve), 1);
  await host.evaluate(() => { openprod.checkpoint(); openprod.project.tracks[3].vol = -17; openprod.changed({ mix: true }); });
  assert.equal((await settle()).tracks[3].vol, -17);
  assert.equal(hash(await eve.evaluate(() => openprod.project)), hash(eveSong));
  // The host leaves. The others keep the song and get the host-end message.
  const beforeLeave = await settle();
  await host.getByRole("button", { name: "Leave", exact: true }).click();
  await Promise.all([said(host, "You stopped sharing"), said(ben, "The host ended the session. You keep a copy of the song."), said(cleo, "The host ended the session. You keep a copy of the song.")]);
  await Promise.all([host, ben, cleo].map((p) => p.waitForFunction(() => !openprod.shared)));
  assert.equal(await ben.evaluate(() => openprod.project.tracks.length), beforeLeave.tracks.length);
  const kept = await Promise.all([ben, cleo].map((p) => p.evaluate(() => JSON.parse(JSON.stringify(openprod.project)))));
  assert.ok(kept.every((p) => hash(p) === hash(beforeLeave)));
  assert.deepEqual(errors, []);
});
