// Run after npm run build.
import { chromium } from "playwright-core";
import { preview } from "vite";
import test from "node:test";
import assert from "node:assert/strict";
import { demoProject } from "../src/core/project.ts";
import { BACKUP_FORMAT, BACKUP_VERSION, packBackup, validateBackup } from "../src/io/backup.ts";

function project(name = "Song") {
  const p = demoProject();
  p.name = name;
  return JSON.stringify(p);
}

function song(id, name, updated, json = project(name)) {
  return { id, name, updated, manual: true, json };
}

function deletedSong(id, name, deletedAt) {
  return { id, name, updated: deletedAt, manual: false, json: project(name), deletedAt, versions: [] };
}

function track(id, title = "Track") {
  return {
    id, title, artist: "Artist", file: title + ".wav", duration: 180, bpm: 120, firstBeat: 0,
    key: "8A", keyName: "Am", cues: [], added: 10,
  };
}

function manifest(extra = {}) {
  return {
    format: BACKUP_FORMAT, version: BACKUP_VERSION, app: "OpenProd", createdAt: 1000,
    includesAudio: false, songs: [], active: "", versions: [], deleted: [], tracks: [],
    playlists: [], generated: [], audio: [], settings: {}, ...extra,
  };
}

async function setup(browser, root) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("dialog", dialog => { void dialog.accept(); });
  const click = name => page.getByRole("button", { name, exact: true }).click();
  const boot = async () => {
    await click("Start the studio");
    await page.waitForFunction(() => window.openprodApi);
  };
  await page.goto(root);
  await boot();
  await click("Songs");
  await page.getByLabel("Song name").fill("Local Garden");
  await click("Rename");
  await page.evaluate(() => localStorage.setItem("openprod-export-format", "wav16"));
  await click("Songs");
  const localId = await page.locator(".song-list .btn").first().getAttribute("data-song");
  assert.ok(localId, "the local song has an ID");
  return { context, page, errors, click, boot, localId };
}

async function restoreDialog(page, bytes) {
  const choose = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Restore from backup", exact: true }).click();
  await (await choose).setFiles({ name: "device.openprod-backup", mimeType: "application/zip", buffer: Buffer.from(bytes) });
  const dialog = page.getByRole("dialog", { name: "Restore from backup" });
  await dialog.waitFor();
  return dialog;
}

async function readState(page) {
  return page.evaluate(async () => {
    const readAll = (dbName, store) => new Promise((resolve, reject) => {
      const request = indexedDB.open(dbName);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        try {
          if (!db.objectStoreNames.contains(store)) { db.close(); resolve([]); return; }
          const all = db.transaction(store, "readonly").objectStore(store).getAll();
          all.onsuccess = () => { db.close(); resolve(all.result); };
          all.onerror = () => { db.close(); reject(all.error); };
        } catch (error) {
          db.close();
          reject(error);
        }
      };
    });
    const points = await new Promise((resolve, reject) => {
      const request = indexedDB.open("openprod-restore-points", 1);
      request.onupgradeneeded = () => { request.result.createObjectStore("points"); };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const keys = db.transaction("points", "readonly").objectStore("points").getAllKeys();
        keys.onsuccess = () => { const result = keys.result; db.close(); resolve(result); };
        keys.onerror = () => { db.close(); reject(keys.error); };
      };
    });
    return {
      songs: await readAll("openprod-songs", "songs"),
      bin: await readAll("openprod-songs", "bin"),
      versions: await readAll("openprod-history", "versions"),
      tracks: await readAll("openprod-library", "tracks"),
      playlists: await readAll("openprod-library", "playlists"),
      points,
    };
  });
}

test("device restore is all-or-nothing and Undo restore puts the earlier work back", async t => {
  const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
  t.after(() => server.close());
  const browser = await chromium.launch(process.env.OPENPROD_CHROME
    ? { executablePath: process.env.OPENPROD_CHROME } : undefined);
  t.after(() => browser.close());
  const root = server.resolvedUrls.local[0];

  // A failed restore late in the write must roll back every section and keep the newer local song.
  {
    const run = await setup(browser, root);
    t.after(() => run.context.close());
    const backup = validateBackup(manifest({
      includesAudio: true,
      songs: [song(run.localId, "Backup replacement", 100)],
      versions: [{ song: run.localId, at: 500, name: "Backup old", manual: false, json: project("Backup old") }],
      deleted: [deletedSong("gone-1", "Backup Gone", 200)],
      tracks: [track("track-1", "Backup Track")],
      playlists: [{ id: "pl-1", name: "Backup List", tracks: ["track-1"] }],
      audio: [
        { key: "track-1", type: "audio/wav", size: 2, file: "audio/0001.bin" },
        { key: "sample:boom", type: "audio/wav", size: 4, file: "audio/0002.bin" },
      ],
      settings: { "openprod-export-format": "flac24" },
    }));
    const bytes = await packBackup(backup, new Map([
      ["track-1", new Uint8Array([9, 9])],
      ["sample:boom", new Uint8Array([1, 2, 3, 4])],
    ]));
    await run.page.getByTitle("Close library").click();
    await run.page.evaluate(() => {
      const original = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (value, key) {
        if (this.name === "audio" && key === "sample:boom") {
          throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
        }
        return original.call(this, value, key);
      };
    });
    await run.click("Songs");
    const dialog = await restoreDialog(run.page, bytes);
    await dialog.locator('input[type="checkbox"]').check();
    await dialog.getByRole("button", { name: "Restore backup", exact: true }).click();
    await dialog.getByText(/device is unchanged/).waitFor();

    assert.equal(await run.page.evaluate(() => localStorage.getItem("openprod-export-format")), "wav16");
    const state = await readState(run.page);
    assert.ok(state.songs.some(item => item.id === run.localId && item.name === "Local Garden"), "the newer local song is kept");
    assert.ok(!state.songs.some(item => item.name === "Backup replacement"), "the backup song is not left behind");
    assert.equal(state.bin.length, 0, "Recently deleted is unchanged");
    assert.ok(!state.versions.some(version => version.at === 500), "the backup version is not left behind");
    assert.ok(!state.tracks.some(item => item.id === "track-1"), "the DJ track is not left behind");
    assert.ok(!state.playlists.some(item => item.id === "pl-1"), "the playlist is not left behind");
    assert.deepEqual(state.points, [], "a failed restore does not leave a restore point");

    await run.page.reload();
    await run.boot();
    assert.equal(await run.page.evaluate(() => openprod.project.name), "Local Garden");
    await run.click("Songs");
    await run.page.getByTitle("Open Local Garden", { exact: true }).waitFor();
    assert.equal(await run.page.getByTitle("Open Backup replacement", { exact: true }).count(), 0);
    await run.page.getByText("Nothing deleted recently.").waitFor();
    assert.equal(await run.page.evaluate(() => localStorage.getItem("openprod-export-format")), "wav16");
    assert.deepEqual(run.errors, []);
  }

  // A completed restore saves a restore point and Undo restore reverts only what the restore changed.
  {
    const run = await setup(browser, root);
    t.after(() => run.context.close());
    const backup = validateBackup(manifest({
      songs: [song("backup-song-1", "Backup Song", 100)],
      versions: [{ song: "backup-song-1", at: 50, name: "Backup Song", manual: false, json: project("Backup old") }],
      deleted: [deletedSong("backup-gone", "Backup Gone", Date.now() - 1000)],
      playlists: [{ id: "pl-backup", name: "Backup List", tracks: [] }],
      settings: { "openprod-export-format": "flac24" },
    }));
    const bytes = await packBackup(backup, new Map());
    await run.page.getByTitle("Close library").click();
    await run.click("Songs");
    const dialog = await restoreDialog(run.page, bytes);
    await dialog.getByRole("button", { name: "Restore backup", exact: true }).click();
    await run.page.getByRole("button", { name: "Start the studio", exact: true }).waitFor();
    await run.boot();
    assert.equal(await run.page.evaluate(() => localStorage.getItem("openprod-export-format")), "flac24");
    assert.equal(await run.page.evaluate(() => openprod.project.name), "Local Garden");

    await run.page.getByTitle("Open, save and export").click();
    await run.page.waitForFunction(() => {
      const button = [...document.querySelectorAll(".menu button")].find(item => item.textContent.includes("Undo restore"));
      return button && !button.disabled;
    });
    await run.click("Songs");
    const undo = run.page.getByRole("dialog", { name: "Song library" }).getByRole("button", { name: "Undo restore", exact: true });
    await undo.waitFor();
    await run.page.getByText(/Restore point from/).waitFor();
    await run.page.getByTitle("Open Backup Song", { exact: true }).waitFor();
    await run.page.getByText("Backup Gone").waitFor();
    await undo.click();
    await run.page.getByRole("button", { name: "Start the studio", exact: true }).waitFor();
    await run.boot();
    assert.equal(await run.page.evaluate(() => localStorage.getItem("openprod-export-format")), "wav16");
    assert.equal(await run.page.evaluate(() => openprod.project.name), "Local Garden");
    await run.click("Songs");
    await run.page.getByTitle("Open Local Garden", { exact: true }).waitFor();
    assert.equal(await run.page.getByTitle("Open Backup Song", { exact: true }).count(), 0);
    await run.page.getByText("Nothing deleted recently.").waitFor();
    assert.equal(await run.page.getByRole("button", { name: "Undo restore", exact: true }).count(), 0);
    const state = await readState(run.page);
    assert.ok(!state.songs.some(item => item.id === "backup-song-1"));
    assert.ok(!state.versions.some(version => version.song === "backup-song-1"));
    assert.ok(!state.playlists.some(item => item.id === "pl-backup"));
    assert.deepEqual(state.points, []);
    assert.deepEqual(run.errors, []);
  }

  // A restore that cannot roll back leaves its pending record. The next start puts the device back.
  {
    const run = await setup(browser, root);
    t.after(() => run.context.close());
    const backup = validateBackup(manifest({
      songs: [song(run.localId, "Backup replacement", 100)],
      settings: { "openprod-export-format": "flac24" },
    }));
    const bytes = await packBackup(backup, new Map());
    await run.page.getByTitle("Close library").click();
    await run.page.evaluate(() => {
      const original = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (value, key) {
        if (this.name === "songs" && value && (value.name === "Backup replacement" || value.name === "Local Garden")) {
          throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
        }
        return original.call(this, value, key);
      };
    });
    await run.click("Songs");
    const dialog = await restoreDialog(run.page, bytes);
    await dialog.locator('input[type="checkbox"]').check();
    await dialog.getByRole("button", { name: "Restore backup", exact: true }).click();
    await dialog.getByText(/could not finish restoring/i).waitFor();
    assert.ok((await readState(run.page)).points.includes("pending"), "the pending record waits for recovery");

    await run.page.reload();
    await run.boot();
    assert.equal(await run.page.evaluate(() => openprod.project.name), "Local Garden");
    await run.click("Songs");
    await run.page.getByTitle("Open Local Garden", { exact: true }).waitFor();
    assert.equal(await run.page.getByTitle("Open Backup replacement", { exact: true }).count(), 0);
    assert.equal(await run.page.getByRole("button", { name: "Undo restore", exact: true }).count(), 0);
    assert.equal(await run.page.evaluate(() => localStorage.getItem("openprod-export-format")), "wav16");
    const state = await readState(run.page);
    assert.ok(state.songs.some(item => item.id === run.localId && item.name === "Local Garden"));
    assert.deepEqual(state.points, []);
    assert.deepEqual(run.errors, []);
  }
});
