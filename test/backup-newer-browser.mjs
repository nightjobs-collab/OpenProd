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
  return { id, name, updated: deletedAt, manual: true, json: project(name), deletedAt, versions: [] };
}

function track(id, title, cueName) {
  return {
    id, title, artist: "Artist", file: title + ".wav", duration: 180, bpm: 120, firstBeat: 0,
    key: "8A", keyName: "Am", cues: [{ n: 0, sec: 25, name: cueName }], added: 10, updated: 1000,
  };
}

function manifest(extra = {}) {
  return {
    format: BACKUP_FORMAT, version: BACKUP_VERSION, app: "OpenProd", createdAt: 1000,
    includesAudio: true, songs: [], active: "", versions: [], deleted: [], tracks: [],
    playlists: [], generated: [], audio: [], settings: {}, ...extra,
  };
}

async function readState(page) {
  return page.evaluate(async () => {
    const openDb = (name) => new Promise((resolve, reject) => {
      const request = indexedDB.open(name);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve(request.result);
    });
    const readAll = async (dbName, store) => {
      const db = await openDb(dbName);
      try {
        if (!db.objectStoreNames.contains(store)) return [];
        return await new Promise((resolve, reject) => {
          const request = db.transaction(store, "readonly").objectStore(store).getAll();
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
      } finally { db.close(); }
    };
    const readAudio = async (keys) => {
      const db = await openDb("openprod-library");
      try {
        const out = {};
        for (const key of keys) {
          out[key] = await new Promise((resolve, reject) => {
            const request = db.transaction("audio", "readonly").objectStore("audio").get(key);
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
          });
        }
        return out;
      } finally { db.close(); }
    };
    const audio = await readAudio(["generated:local-gen", "sample:local-gen"]);
    return {
      songs: await readAll("openprod-songs", "songs"),
      bin: await readAll("openprod-songs", "bin"),
      tracks: await readAll("openprod-library", "tracks"),
      playlists: await readAll("openprod-library", "playlists"),
      generated: audio["generated:local-gen"],
      sampleText: audio["sample:local-gen"]?.text ? await audio["sample:local-gen"].text() : null,
      settings: {
        theme: localStorage.getItem("openprod-theme"),
        format: localStorage.getItem("openprod-export-format"),
        patches: localStorage.getItem("openprod-patches-v1"),
        recipes: localStorage.getItem("openprod-recipes-v1"),
        joinFar: localStorage.getItem("openprod-join-far"),
      },
      times: JSON.parse(localStorage.getItem("openprod-setting-times") ?? "{}"),
    };
  });
}

test("restore keeps newer local copies in every section unless the user ticks the replace choice", async t => {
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
  await page.getByLabel("Song name").fill("Local Garden");
  await click("Rename");
  await click("Songs");
  const localId = await page.locator(".song-list .btn").first().getAttribute("data-song");
  assert.ok(localId, "the local song has an ID");
  await page.getByTitle("Close library").click();

  const { theme: localTheme, localTime } = await page.evaluate(async ({ localDeletedJson }) => {
    const localTime = Date.now();
    const openDb = (name, version, upgrade) => new Promise((resolve, reject) => {
      const request = indexedDB.open(name, version);
      request.onupgradeneeded = () => upgrade(request.result);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const library = await openDb("openprod-library", 2, (db) => {
      if (!db.objectStoreNames.contains("tracks")) db.createObjectStore("tracks", { keyPath: "id" });
      if (!db.objectStoreNames.contains("playlists")) db.createObjectStore("playlists", { keyPath: "id" });
      if (!db.objectStoreNames.contains("audio")) db.createObjectStore("audio");
    });
    await new Promise((resolve, reject) => {
      const transaction = library.transaction(["tracks", "playlists", "audio"], "readwrite");
      transaction.oncomplete = () => resolve();
      transaction.onabort = transaction.onerror = () => reject(transaction.error);
      transaction.objectStore("tracks").put({
        id: "local-track", title: "Local track", artist: "Local Artist", file: "local.wav",
        duration: 180, bpm: 120, firstBeat: 0, key: "8A", keyName: "Am",
        cues: [{ n: 0, sec: 75, name: "Local cue" }], added: 10, updated: localTime,
      });
      transaction.objectStore("playlists").put({ id: "local-list", name: "Local list", tracks: ["local-track"], updated: localTime });
      transaction.objectStore("audio").put(new Blob(["local-audio"], { type: "audio/wav" }), "sample:local-gen");
      transaction.objectStore("audio").put({ id: "local-gen", name: "Local loop", updated: localTime }, "generated:local-gen");
    });
    library.close();

    const songs = await openDb("openprod-songs", 2, (db) => {
      if (!db.objectStoreNames.contains("songs")) db.createObjectStore("songs", { keyPath: "id" });
      if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta");
      if (!db.objectStoreNames.contains("bin")) db.createObjectStore("bin", { keyPath: "id" });
    });
    await new Promise((resolve, reject) => {
      const transaction = songs.transaction("bin", "readwrite");
      transaction.oncomplete = () => resolve();
      transaction.onabort = transaction.onerror = () => reject(transaction.error);
      transaction.objectStore("bin").put({
        id: "local-gone", name: "Local gone", updated: localTime, manual: true,
        json: localDeletedJson, deletedAt: localTime, versions: [],
      });
    });
    songs.close();

    const baseTheme = JSON.parse(localStorage.getItem("openprod-theme"));
    const theme = JSON.stringify({ ...baseTheme, name: "Local Theme" });
    localStorage.setItem("openprod-theme", theme);
    localStorage.setItem("openprod-export-format", "wav16");
    localStorage.setItem("openprod-patches-v1", JSON.stringify([{ id: "local-patch", name: "Local patch", instrument: {}, fx: [] }]));
    localStorage.setItem("openprod-recipes-v1", "[]");
    localStorage.setItem("openprod-setting-times", JSON.stringify({
      "openprod-theme": localTime,
      "openprod-export-format": localTime,
      "openprod-patches-v1": localTime,
      "openprod-recipes-v1": localTime,
    }));
    return { theme, localTime };
  }, { localDeletedJson: project("Local gone") });

  const backupTheme = JSON.stringify({ ...JSON.parse(localTheme), name: "Backup Theme" });
  const backupCreatedAt = localTime - 10000;
  const backupItemTime = localTime - 5000;
  const backup = validateBackup(manifest({
    createdAt: backupCreatedAt,
    songs: [song(localId, "Backup Garden", backupItemTime)],
    active: localId,
    deleted: [deletedSong("local-gone", "Backup gone", backupItemTime)],
    tracks: [{ ...track("local-track", "Backup track", "Backup cue"), updated: backupItemTime }],
    playlists: [{ id: "local-list", name: "Backup list", tracks: [], updated: backupItemTime }],
    generated: [{ id: "local-gen", name: "Backup loop", updated: backupItemTime }],
    audio: [{ key: "sample:local-gen", type: "audio/wav", size: 12, file: "audio/0001.bin" }],
    settings: {
      "openprod-theme": backupTheme,
      "openprod-export-format": "flac24",
      "openprod-patches-v1": JSON.stringify([{ id: "backup-patch", name: "Backup patch", instrument: {}, fx: [] }]),
      "openprod-recipes-v1": JSON.stringify([["Backup genre", {}]]),
      "openprod-join-far": "1",
    },
  }));
  const bytes = await packBackup(backup, new Map([["sample:local-gen", new Uint8Array(Buffer.from("backup-audio"))]]));

  const openRestore = async () => {
    await click("Songs");
    const choose = page.waitForEvent("filechooser");
    await click("Restore from backup");
    await (await choose).setFiles({ name: "device.openprod-backup", mimeType: "application/zip", buffer: Buffer.from(bytes) });
    const dialog = page.getByRole("dialog", { name: "Restore from backup" });
    await dialog.waitFor();
    return dialog;
  };
  const finishRestore = async (dialog) => {
    await dialog.getByRole("button", { name: "Restore backup", exact: true }).click();
    await page.getByRole("button", { name: "Start the studio", exact: true }).waitFor();
    await boot();
  };

  // Keep the newer local copies by default. The backup adds only the missing join setting.
  let dialog = await openRestore();
  const keepPreview = await dialog.textContent();
  assert.match(keepPreview, /Keep 1 newer song on this device: Local Garden\./);
  assert.match(keepPreview, /Keep 1 newer recently deleted song on this device: Local gone\./);
  assert.match(keepPreview, /Keep 1 newer DJ track on this device: Local Artist - Local track\./);
  assert.match(keepPreview, /Keep 1 newer playlist on this device: Local list\./);
  assert.match(keepPreview, /Keep 1 newer generated sample on this device: Local loop\./);
  assert.match(keepPreview, /Keep 1 newer audio file on this device\./);
  assert.match(keepPreview, /Keep 4 newer settings on this device: .*Theme/);
  assert.match(keepPreview, /Add settings: Join setting\./);
  const checkbox = dialog.locator('input[type="checkbox"]');
  assert.equal(await checkbox.isChecked(), false);
  assert.match(await dialog.locator(".backup-check.warn").textContent(), /Replace 10 newer items on this device/);
  await finishRestore(dialog);

  const kept = await readState(page);
  assert.equal(kept.songs.find(item => item.id === localId)?.name, "Local Garden");
  assert.equal(kept.bin.find(item => item.id === "local-gone")?.name, "Local gone");
  assert.equal(kept.tracks.find(item => item.id === "local-track")?.title, "Local track");
  assert.equal(kept.tracks.find(item => item.id === "local-track")?.cues[0]?.name, "Local cue");
  assert.equal(kept.playlists.find(item => item.id === "local-list")?.name, "Local list");
  assert.equal(kept.generated?.name, "Local loop");
  assert.equal(kept.sampleText, "local-audio");
  assert.equal(JSON.parse(kept.settings.theme).name, "Local Theme");
  assert.equal(kept.settings.format, "wav16");
  assert.equal(JSON.parse(kept.settings.patches)[0].name, "Local patch");
  assert.equal(kept.settings.recipes, "[]");
  assert.equal(kept.settings.joinFar, "1");
  assert.equal(kept.times["openprod-export-format"], localTime);

  // Tick the choice to let the older backup copies replace the newer local ones.
  dialog = await openRestore();
  await dialog.locator('input[type="checkbox"]').check();
  const replacePreview = await dialog.textContent();
  assert.match(replacePreview, /Replace 1 song: Backup Garden\. Includes copies that are newer on this device\./);
  assert.match(replacePreview, /Replace 1 recently deleted song: Backup gone\. Includes copies that are newer on this device\./);
  assert.match(replacePreview, /Replace 1 DJ track: Artist - Backup track\. Includes copies that are newer on this device\./);
  assert.match(replacePreview, /Replace 1 playlist: Backup list\. Includes copies that are newer on this device\./);
  assert.match(replacePreview, /Replace 1 generated sample: Backup loop\. Includes copies that are newer on this device\./);
  assert.match(replacePreview, /Replace settings: .*Theme.*Includes settings that are newer on this device\./);
  await finishRestore(dialog);

  const replaced = await readState(page);
  assert.equal(replaced.songs.find(item => item.id === localId)?.name, "Backup Garden");
  assert.equal(replaced.bin.find(item => item.id === "local-gone")?.name, "Backup gone");
  assert.equal(replaced.tracks.find(item => item.id === "local-track")?.title, "Backup track");
  assert.equal(replaced.tracks.find(item => item.id === "local-track")?.cues[0]?.name, "Backup cue");
  assert.equal(replaced.playlists.find(item => item.id === "local-list")?.name, "Backup list");
  assert.equal(replaced.generated?.name, "Backup loop");
  assert.equal(replaced.sampleText, "backup-audio");
  assert.equal(JSON.parse(replaced.settings.theme).name, "Backup Theme");
  assert.equal(replaced.settings.format, "flac24");
  assert.equal(JSON.parse(replaced.settings.patches)[0].name, "Backup patch");
  assert.match(replaced.settings.recipes, /Backup genre/);
  assert.equal(replaced.settings.joinFar, "1");
  assert.equal(replaced.times["openprod-export-format"], backupCreatedAt);
  assert.deepEqual(errors, []);
});
