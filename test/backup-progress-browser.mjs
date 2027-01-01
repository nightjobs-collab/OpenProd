// Run after npm run build.
import { chromium } from "playwright-core";
import { preview } from "vite";
import test from "node:test";
import assert from "node:assert/strict";
import { stat } from "node:fs/promises";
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

function manifest(extra = {}) {
  return {
    format: BACKUP_FORMAT, version: BACKUP_VERSION, app: "OpenProd", createdAt: 1000,
    includesAudio: false, songs: [], active: "", versions: [], deleted: [], tracks: [],
    playlists: [], generated: [], audio: [], settings: {}, ...extra,
  };
}

async function readDevice(page) {
  return page.evaluate(async () => {
    const openDb = (name, version, upgrade) => new Promise((resolve, reject) => {
      const request = indexedDB.open(name, version);
      request.onupgradeneeded = () => upgrade(request.result);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve(request.result);
    });
    const upgradeSongs = (db) => {
      if (!db.objectStoreNames.contains("songs")) db.createObjectStore("songs", { keyPath: "id" });
      if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta");
      if (!db.objectStoreNames.contains("bin")) db.createObjectStore("bin", { keyPath: "id" });
    };
    const upgradeLibrary = (db) => {
      if (!db.objectStoreNames.contains("tracks")) db.createObjectStore("tracks", { keyPath: "id" });
      if (!db.objectStoreNames.contains("playlists")) db.createObjectStore("playlists", { keyPath: "id" });
      if (!db.objectStoreNames.contains("audio")) db.createObjectStore("audio");
    };
    const upgradePoints = (db) => { if (!db.objectStoreNames.contains("points")) db.createObjectStore("points"); };
    const readAll = async (dbName, version, upgrade, store) => {
      const db = await openDb(dbName, version, upgrade);
      try {
        return await new Promise((resolve, reject) => {
          const request = db.transaction(store, "readonly").objectStore(store).getAll();
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
      } finally { db.close(); }
    };
    const readKeys = async (dbName, version, upgrade, store) => {
      const db = await openDb(dbName, version, upgrade);
      try {
        return await new Promise((resolve, reject) => {
          const request = db.transaction(store, "readonly").objectStore(store).getAllKeys();
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
      } finally { db.close(); }
    };
    const songs = await readAll("openprod-songs", 2, upgradeSongs, "songs");
    const audio = await readKeys("openprod-library", 2, upgradeLibrary, "audio");
    const points = await readKeys("openprod-restore-points", 1, upgradePoints, "points");
    return {
      songNames: songs.map((item) => item.name),
      audioKeys: audio.map(String),
      points,
    };
  });
}

test("backup shows progress and Cancel stops it without a download", async t => {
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
      for (let i = 0; i < 5; i++) {
        transaction.objectStore("audio").put(new Blob([new Uint8Array(600000)], { type: "audio/wav" }), "sample:big" + i);
      }
    });
    db.close();
    const original = Blob.prototype.arrayBuffer;
    Blob.prototype.arrayBuffer = async function () {
      if (this.size > 100000) await new Promise(resolve => setTimeout(resolve, 150));
      return original.call(this);
    };
  });

  await click("Songs");
  await click("Back up this device");
  const backupDialog = page.getByRole("dialog", { name: "Back up this device" });
  await backupDialog.waitFor();
  const downloads = [];
  page.on("download", download => downloads.push(download));
  await backupDialog.getByRole("button", { name: "Back up this device", exact: true }).click();
  const progress = page.getByRole("dialog", { name: "Backing up this device" });
  await progress.waitFor();
  await progress.getByText(/Packing audio file/).waitFor();
  const barValue = await progress.locator("progress").evaluate((el) => el.value);
  assert.ok(barValue > 0 && barValue <= 1);
  await progress.getByRole("button", { name: "Cancel", exact: true }).click();
  await progress.waitFor({ state: "detached" });
  await backupDialog.getByText("Backup cancelled. Nothing was downloaded.").waitFor();
  assert.equal(downloads.length, 0);
  assert.equal(await backupDialog.getByRole("button", { name: "Back up this device", exact: true }).isEnabled(), true);

  const downloadPromise = page.waitForEvent("download");
  await backupDialog.getByRole("button", { name: "Back up this device", exact: true }).click();
  const download = await downloadPromise;
  await backupDialog.getByText(/Backup saved:/).waitFor();
  assert.match(download.suggestedFilename(), /^openprod-device-\d{4}-\d{2}-\d{2}\.openprod-backup$/);
  assert.ok((await stat(await download.path())).size > 3_000_000);
  assert.deepEqual(errors, []);
});

test("restore shows progress, cancels with rollback, and checks free space before writing", async t => {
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

  const audio = [], files = new Map();
  for (let i = 0; i < 80; i++) {
    const key = "sample:a" + i;
    audio.push({ key, type: "audio/wav", size: 4, file: `audio/${String(i + 1).padStart(4, "0")}.bin` });
    files.set(key, new Uint8Array([1, 2, 3, 4]));
  }
  const backup = validateBackup(manifest({
    includesAudio: true,
    songs: [song("backup-song", "Backup Song", Date.now())],
    active: "backup-song",
    audio,
  }));
  const bytes = await packBackup(backup, files);
  const before = await (async () => {
    await page.goto(server.resolvedUrls.local[0]);
    await boot();
    return readDevice(page);
  })();

  const openRestore = async () => {
    await click("Songs");
    const choose = page.waitForEvent("filechooser");
    await click("Restore from backup");
    await (await choose).setFiles({ name: "device.openprod-backup", mimeType: "application/zip", buffer: Buffer.from(bytes) });
    const dialog = page.getByRole("dialog", { name: "Restore from backup" });
    await dialog.waitFor();
    return dialog;
  };

  let dialog = await openRestore();
  assert.match(await dialog.textContent(), /add 80 files/);

  // Cancel during the audio writes. The journal puts every changed item back.
  await dialog.getByRole("button", { name: "Restore backup", exact: true }).click();
  const restoreProgress = page.getByRole("dialog", { name: "Restoring backup" });
  await restoreProgress.waitFor();
  await restoreProgress.getByText(/Restoring audio file \d+ of 80/).waitFor();
  await restoreProgress.getByRole("button", { name: "Cancel", exact: true }).click();
  await restoreProgress.waitFor({ state: "detached" });
  await dialog.getByText("Restore cancelled. The device is unchanged.").waitFor();
  assert.equal(await dialog.getByRole("button", { name: "Restore backup", exact: true }).isEnabled(), true);
  const afterCancel = await readDevice(page);
  assert.deepEqual(afterCancel.songNames, before.songNames);
  assert.deepEqual(afterCancel.audioKeys, before.audioKeys);
  assert.ok(!afterCancel.points.includes("pending"));

  // A low free-space report stops the restore before it writes anything.
  await page.evaluate(() => {
    Object.defineProperty(navigator.storage, "estimate", {
      value: async () => ({ usage: 1000, quota: 1001 }),
      configurable: true,
    });
  });
  await dialog.getByRole("button", { name: "Restore backup", exact: true }).click();
  await dialog.getByText(/Not enough free space to restore this backup/).waitFor();
  assert.equal(await page.getByRole("dialog", { name: "Restoring backup" }).count(), 0);
  assert.equal(await dialog.getByRole("button", { name: "Restore backup", exact: true }).isEnabled(), true);
  const afterSpace = await readDevice(page);
  assert.deepEqual(afterSpace.songNames, before.songNames);
  assert.deepEqual(afterSpace.audioKeys, before.audioKeys);
  assert.ok(!afterSpace.points.includes("pending"));

  // With space free again, the same restore finishes.
  await page.evaluate(() => { delete navigator.storage.estimate; });
  await dialog.getByRole("button", { name: "Restore backup", exact: true }).click();
  await page.getByRole("button", { name: "Start the studio", exact: true }).waitFor();
  await boot();
  const done = await readDevice(page);
  assert.ok(done.songNames.includes("Backup Song"));
  assert.equal(done.audioKeys.filter((key) => key.startsWith("sample:a")).length, 80);
  assert.deepEqual(errors, []);
});
