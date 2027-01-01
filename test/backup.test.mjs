import test from "node:test";
import assert from "node:assert/strict";
import { demoProject } from "../src/core/project.ts";
import { zip } from "../src/io/zip.ts";
import {
  BACKUP_FINGERPRINT_FILE, BACKUP_FORMAT, BACKUP_VERSION, BackupBaseNeededError, BackupDamagedError, audioFilePlanner,
  hasRestoreChanges, packBackup, packBackupBlob, restorePreview, restoreRequiredBytes, reuseSourceFromBackup, settingLabel,
  unpackBackup, unpackBackupBlob, validateBackup, verifyBackup,
} from "../src/io/backup.ts";
import { BackupPasswordError, encryptBackup, isEncryptedBackup } from "../src/io/backup-crypto.ts";
import { unzip } from "../src/io/zip.ts";
import { readSettingTimes, removeSetting, saveSetting } from "../src/io/local-times.ts";
import { enoughSpace, freeSpace } from "../src/io/save-health.ts";
import { isCancelled } from "../src/io/task.ts";

function project(name = "Song") {
  const p = demoProject();
  p.name = name;
  return JSON.stringify(p);
}

function song(id, name, updated, json = project(name)) {
  return { id, name, updated, manual: true, json };
}

function track(id, title = "Track") {
  return {
    id, title, artist: "Artist", file: title + ".wav", duration: 180, bpm: 120, firstBeat: 0,
    key: "8A", keyName: "Am", cues: [{ n: 0, sec: 1, name: "Intro" }], added: 10,
  };
}

function manifest(extra = {}) {
  return {
    format: BACKUP_FORMAT, version: BACKUP_VERSION, app: "OpenProd", createdAt: 1000,
    includesAudio: false, songs: [], active: "", versions: [], tracks: [], playlists: [],
    generated: [], audio: [], settings: {}, ...extra,
  };
}

function existing(extra = {}) {
  return {
    songs: [], active: "", versions: [], deleted: [], tracks: [], playlists: [], generated: [],
    audioKeys: [], settings: {}, ...extra,
  };
}

function deletedSong(id, name, deletedAt, versions = []) {
  return { id, name, updated: deletedAt, manual: true, json: project(name), deletedAt, versions };
}

function deletedVersion(at, name) {
  return { at, name, manual: false, json: project(name) };
}

test("a backup is checked before restore and safety approvals are never carried", () => {
  assert.throws(() => validateBackup(null), /not an OpenProd backup/);
  assert.throws(() => validateBackup({}), /not an OpenProd backup/);
  assert.throws(() => validateBackup(manifest({ version: 99 })), /different OpenProd version/);
  assert.throws(() => validateBackup(manifest({ songs: [{ ...song("s1", "Bad", 10), json: "{bad" }] })), /cannot be read/);
  assert.throws(() => validateBackup(manifest({ includesAudio: false, audio: [{ key: "sample:a", type: "audio/wav", size: 1, file: "audio/0001.bin" }] })), /says it has no audio/);
  assert.throws(() => validateBackup(manifest({ tracks: [{ id: "t1" }] })), /DJ track in this backup cannot be read/);
  assert.throws(() => validateBackup(manifest({ tracks: [{ ...track("t1"), updated: "soon" }] })), /DJ track in this backup cannot be read/);
  assert.throws(() => validateBackup(manifest({ playlists: [{ id: "p1", name: "List", tracks: [], updated: -1 }] })), /playlist in this backup cannot be read/);
  assert.throws(() => validateBackup(manifest({ generated: [{ id: "g1", name: "Loop", updated: "later" }] })), /Generated sample data in this backup cannot be read/);
  assert.throws(() => validateBackup(manifest({ settings: { "openprod-theme": "x" }, settingTimes: "soon" })), /Setting times in this backup cannot be read/);
  assert.throws(() => validateBackup(manifest({ settings: { "openprod-theme": "x" }, settingTimes: { "openprod-theme": -1 } })), /A setting time in this backup cannot be read/);
  assert.throws(() => validateBackup(manifest({ includesAudio: true, audio: [{ key: "sample:a", type: "audio/wav", size: 1, file: "../a.bin" }] })), /invalid file name/);

  const checked = validateBackup(manifest({
    songs: [song("s1", "Song", 10)],
    tracks: [{ ...track("t1"), updated: 1234 }],
    playlists: [{ id: "p1", name: "List", tracks: [], updated: 2345 }],
    generated: [{ id: "g1", name: "Loop", updated: 3456 }],
    samples: "ignored",
    settings: {
      "openprod-theme": "{\"name\":\"Mine\"}",
      "openprod-view-s1": "arrange",
      "openprod-view-gone": "arrange",
      "openprod-plugin-trust": "[\"https://plugins.example/a.js\"]",
      "openprod-unread-code": "[\"code\"]",
      "openprod-session": "{\"at\":1}",
    },
    settingTimes: {
      "openprod-theme": 123,
      "openprod-view-s1": 456,
      "openprod-view-gone": 789,
      "openprod-unknown": 100,
    },
  }));
  assert.deepEqual(Object.keys(checked.settings).sort(), ["openprod-theme", "openprod-view-s1"]);
  assert.deepEqual(checked.settingTimes, { "openprod-theme": 123, "openprod-view-s1": 456 });
  assert.equal(checked.tracks[0].updated, 1234);
  assert.equal(checked.playlists[0].updated, 2345);
  assert.equal(checked.generated[0].updated, 3456);
  assert.equal(checked.format, BACKUP_FORMAT);
  assert.equal(checked.version, BACKUP_VERSION);
});

test("restore preview lists every add on an empty device and opens the backup song", () => {
  const s = song("song-1", "Slow Sunday", 10);
  const p = manifest({
    includesAudio: true,
    songs: [s],
    active: s.id,
    versions: [{ song: s.id, at: 5, name: "Slow Sunday", manual: false, json: project("Old") }],
    tracks: [track("track-1", "Night")],
    playlists: [{ id: "pl-1", name: "Warm up", tracks: ["track-1"] }],
    generated: [{ id: "gen-1", name: "Deep loop" }],
    audio: [
      { key: "track-1", type: "audio/mpeg", size: 10, file: "audio/0001.bin" },
      { key: "sample:local-1", type: "audio/wav", size: 4, file: "audio/0002.bin" },
    ],
    settings: { "openprod-theme": "{\"name\":\"Mine\"}", "openprod-view-song-1": "arrange" },
  });
  const preview = restorePreview(p, existing());
  assert.deepEqual(preview.songs.add.map((x) => x.name), ["Slow Sunday"]);
  assert.equal(preview.songs.replace.length, 0);
  assert.equal(preview.songs.keep.length, 0);
  assert.equal(preview.versionsToAdd.length, 1);
  assert.deepEqual(preview.tracks.add.map((x) => x.title), ["Night"]);
  assert.deepEqual(preview.playlists.add.map((x) => x.name), ["Warm up"]);
  assert.deepEqual(preview.generated.add.map((x) => x.name), ["Deep loop"]);
  assert.equal(preview.audio.add.length, 2);
  assert.equal(preview.audio.byRole.dj.add, 1);
  assert.equal(preview.audio.byRole.sample.add, 1);
  assert.equal(preview.audio.byRole.other.add, 0);
  assert.deepEqual(preview.settings.add.map((x) => x.label).sort(), ["Song view: Slow Sunday", "Theme"]);
  assert.equal(preview.opensSong, "Slow Sunday");
  assert.equal(preview.nextActive, s.id);
  assert.equal(preview.activeChanged, true);
  assert.equal(hasRestoreChanges(preview), true);
});

test("a newer song on this device is kept unless the user chooses to replace it", () => {
  const local = song("same", "Slow Sunday", 200);
  const backup = manifest({
    songs: [song("same", "Slow Sunday", 100)],
    versions: [{ song: "same", at: 50, name: "Slow Sunday", manual: true, json: project("Older") }],
  });
  const keep = restorePreview(backup, existing({ songs: [local] }));
  assert.deepEqual(keep.songs.keep.map((x) => x.id), ["same"]);
  assert.equal(keep.songs.replace.length, 0);
  assert.equal(keep.songs.add.length, 0);
  assert.deepEqual(keep.songs.newer.map((x) => x.id), ["same"]);
  assert.equal(keep.versionsToAdd.length, 1, "earlier versions can be added without touching the newer song");

  const replace = restorePreview(backup, existing({ songs: [local] }), { overwriteNewer: true });
  assert.equal(replace.songs.keep.length, 0);
  assert.deepEqual(replace.songs.replace.map((x) => x.id), ["same"]);
  assert.equal(replace.songs.replace[0].updated, 200, "the preview shows the local copy that will be replaced");
  assert.equal(replace.songs.newer.length, 1);
  assert.equal(hasRestoreChanges(replace), true);
});

test("backup newer, identical items, versions and settings are classified correctly", () => {
  const newerJson = project("Newer backup");
  const sameJson = project("Same");
  const oldJson = project("Old");
  const backup = manifest({
    includesAudio: true,
    songs: [
      song("newer", "Newer backup", 100, newerJson),
      song("same", "Same", 100, sameJson),
    ],
    versions: [{ song: "newer", at: 50, name: "Old", manual: false, json: oldJson }],
    tracks: [track("t1", "Track"), track("t2", "Changed")],
    playlists: [{ id: "p1", name: "List", tracks: ["t1"] }, { id: "p2", name: "Changed list", tracks: [] }],
    generated: [{ id: "g1", name: "Loop" }, { id: "g2", name: "Changed loop" }],
    audio: [
      { key: "sample:a", type: "audio/wav", size: 4, file: "audio/0001.bin" },
      { key: "sample:b", type: "audio/wav", size: 8, file: "audio/0002.bin" },
    ],
    settings: { "openprod-theme": "same", "openprod-layout": "backup", "openprod-a11y": "new" },
  });
  const existingDevice = existing({
    songs: [song("newer", "Newer backup", 50, project("Older local")), song("same", "Same", 10, sameJson)],
    active: "same",
    versions: [{ song: "newer", at: 50, json: oldJson }],
    tracks: [track("t1", "Track"), track("t2", "Old title")],
    playlists: [{ id: "p1", name: "List", tracks: ["t1"] }, { id: "p2", name: "Old list", tracks: [] }],
    generated: [{ id: "g1", name: "Loop" }, { id: "g2", name: "Old loop" }],
    audioKeys: ["sample:a"],
    settings: { "openprod-theme": "same", "openprod-layout": "local" },
  });
  const preview = restorePreview(backup, existingDevice);
  assert.deepEqual(preview.songs.replace.map((x) => x.id), ["newer"]);
  assert.equal(preview.songs.same, 1);
  assert.equal(preview.versionsToAdd.length, 0);
  assert.deepEqual(preview.tracks.replace.map((x) => x.id), ["t2"]);
  assert.deepEqual(preview.tracks.add, []);
  assert.equal(preview.tracks.same, 1);
  assert.deepEqual(preview.playlists.replace.map((x) => x.id), ["p2"]);
  assert.equal(preview.playlists.same, 1);
  assert.deepEqual(preview.generated.replace.map((x) => x.id), ["g2"]);
  assert.equal(preview.generated.same, 1);
  assert.deepEqual(preview.audio.replace.map((x) => x.key), ["sample:a"]);
  assert.deepEqual(preview.audio.add.map((x) => x.key), ["sample:b"]);
  assert.deepEqual(preview.settings.replace.map((x) => x.key), ["openprod-layout"]);
  assert.deepEqual(preview.settings.add.map((x) => x.key), ["openprod-a11y"]);
  assert.equal(preview.settings.same, 1);
  assert.equal(preview.activeChanged, false, "an active song on this device is kept");
  assert.equal(preview.nextActive, "same");
});

test("a backup without audio never lists audio changes", () => {
  const json = project("Song");
  const p = manifest({ includesAudio: false, songs: [song("s1", "Song", 10, json)], settings: { "openprod-theme": "x" } });
  const local = existing({ audioKeys: ["sample:local"], songs: [song("s1", "Song", 10, json)], settings: { "openprod-theme": "x" } });
  const preview = restorePreview(p, local);
  assert.equal(preview.audio.included, false);
  assert.equal(preview.audio.add.length, 0);
  assert.equal(preview.audio.replace.length, 0);
  assert.equal(hasRestoreChanges(preview), false);
});

test("recently deleted songs and their earlier versions travel in a backup", async () => {
  const old = deletedVersion(90, "Gone old");
  const gone = deletedSong("gone", "Gone", 500, [old]);
  const checked = validateBackup(manifest({
    songs: [song("s1", "Song", 10)],
    deleted: [gone],
    settings: { "openprod-view-gone": "arrange" },
  }));
  assert.deepEqual(checked.deleted, [gone]);
  assert.equal(checked.settings["openprod-view-gone"], "arrange");
  assert.equal(settingLabel("openprod-view-gone", checked), "Song view: Gone");

  const preview = restorePreview(checked, existing());
  assert.deepEqual(preview.deleted.add.map((item) => item.id), ["gone"]);
  assert.deepEqual(preview.deleted.add[0].versions, [old]);
  assert.equal(preview.settings.add.find((item) => item.key === "openprod-view-gone")?.label, "Song view: Gone");
  assert.equal(hasRestoreChanges(preview), true);

  const bytes = await packBackup(checked, new Map());
  const loaded = await unpackBackup(bytes);
  assert.deepEqual(loaded.manifest.deleted, [gone]);
  assert.deepEqual(loaded.manifest.deleted[0].versions, [old]);

  const older = validateBackup(manifest({ songs: [song("s1", "Song", 10)] }));
  assert.deepEqual(older.deleted, [], "backups made before Recently deleted was added still open");
});

test("restore preview adds, replaces, keeps newer and skips identical recently deleted songs", () => {
  const same = deletedSong("same", "Same", 100, [deletedVersion(50, "Same old")]);
  const local = deletedSong("replace", "Local bin copy", 300, [deletedVersion(250, "Local old")]);
  const backup = deletedSong("replace", "Backup bin copy", 200, [deletedVersion(150, "Backup old")]);
  const olderLocal = deletedSong("older", "Old local copy", 100);
  const olderBackup = deletedSong("older", "Backup newer copy", 200);
  const fresh = deletedSong("fresh", "Fresh", 80);
  const localDevice = existing({ deleted: [same, local, olderLocal] });
  const file = manifest({ deleted: [same, backup, fresh, olderBackup] });
  const preview = restorePreview(file, localDevice);
  assert.deepEqual(preview.deleted.add.map((item) => item.id), ["fresh"]);
  assert.deepEqual(preview.deleted.replace.map((item) => item.id), ["older"]);
  assert.equal(preview.deleted.replace[0].versions.length, 0);
  assert.deepEqual(preview.deleted.keep.map((item) => item.id), ["replace"]);
  assert.deepEqual(preview.deleted.newer.map((item) => item.id), ["replace"]);
  assert.equal(preview.deleted.same, 1);
  assert.equal(hasRestoreChanges(preview), true);

  const overwrite = restorePreview(file, localDevice, { overwriteNewer: true });
  assert.deepEqual(overwrite.deleted.replace.map((item) => item.id).sort(), ["older", "replace"]);
  assert.equal(overwrite.deleted.replace.find((item) => item.id === "replace").versions.length, 1);
  assert.equal(overwrite.deleted.keep.length, 0);
  assert.deepEqual(overwrite.deleted.newer.map((item) => item.id), ["replace"]);

  const matching = restorePreview(manifest({ deleted: [same] }), existing({ deleted: [same] }));
  assert.equal(matching.deleted.add.length, 0);
  assert.equal(matching.deleted.replace.length, 0);
  assert.equal(matching.deleted.same, 1);
  assert.equal(hasRestoreChanges(matching), false);
});

test("newer local data in every section stays unless the user chooses to replace it", () => {
  const backupTrack = { ...track("t1", "Backup track"), cues: [{ n: 0, sec: 1, name: "Backup cue" }], updated: 1000 };
  const localTrack = { ...track("t1", "Local track"), cues: [{ n: 0, sec: 2, name: "Local cue" }], added: 10, updated: 2000 };
  const backup = manifest({
    includesAudio: true,
    deleted: [deletedSong("d1", "Backup gone", 200)],
    tracks: [backupTrack],
    playlists: [
      { id: "p1", name: "Backup list", tracks: [], updated: 1000 },
      { id: "p2", name: "Backup older list", tracks: [], updated: 1000 },
    ],
    generated: [{ id: "g1", name: "Backup loop", updated: 1000 }],
    audio: [
      { key: "t1", type: "audio/wav", size: 10, file: "audio/0001.bin" },
      { key: "sample:g1", type: "audio/wav", size: 4, file: "audio/0002.bin" },
    ],
    settings: {
      "openprod-theme": "backup-theme",
      "openprod-layout": "backup-layout",
      "openprod-recipes-v1": "backup-recipes",
      "openprod-a11y": "backup-a11y",
    },
    settingTimes: { "openprod-theme": 1000, "openprod-layout": 500, "openprod-recipes-v1": 1000 },
  });
  const localDevice = existing({
    deleted: [deletedSong("d1", "Local gone", 300)],
    tracks: [localTrack],
    playlists: [
      { id: "p1", name: "Local list", tracks: ["t1"], updated: 2000 },
      { id: "p2", name: "Local older list", tracks: [], updated: 500 },
    ],
    generated: [{ id: "g1", name: "Local loop", updated: 2000 }],
    audioKeys: ["t1", "sample:g1"],
    settings: {
      "openprod-theme": "local-theme",
      "openprod-layout": "local-layout",
      "openprod-recipes-v1": "local-recipes",
    },
    settingTimes: { "openprod-theme": 2000, "openprod-layout": 300, "openprod-recipes-v1": 2000 },
  });

  const keep = restorePreview(backup, localDevice);
  assert.deepEqual(keep.deleted.keep.map((x) => x.id), ["d1"]);
  assert.deepEqual(keep.deleted.newer.map((x) => x.id), ["d1"]);
  assert.equal(keep.deleted.replace.length, 0);
  assert.deepEqual(keep.tracks.keep.map((x) => x.id), ["t1"]);
  assert.deepEqual(keep.tracks.newer.map((x) => x.id), ["t1"]);
  assert.equal(keep.tracks.replace.length, 0);
  assert.deepEqual(keep.playlists.keep.map((x) => x.id), ["p1"]);
  assert.deepEqual(keep.playlists.replace.map((x) => x.id), ["p2"]);
  assert.deepEqual(keep.playlists.newer.map((x) => x.id), ["p1"]);
  assert.deepEqual(keep.generated.keep.map((x) => x.id), ["g1"]);
  assert.deepEqual(keep.generated.newer.map((x) => x.id), ["g1"]);
  assert.equal(keep.generated.replace.length, 0);
  assert.deepEqual(keep.audio.keep.map((x) => x.key), ["t1", "sample:g1"]);
  assert.deepEqual(keep.audio.newer.map((x) => x.key), ["t1", "sample:g1"]);
  assert.equal(keep.audio.replace.length, 0);
  assert.equal(keep.audio.byRole.dj.replace, 0);
  assert.equal(keep.audio.byRole.sample.replace, 0);
  assert.deepEqual(keep.settings.keep.map((x) => x.key).sort(), ["openprod-recipes-v1", "openprod-theme"]);
  assert.deepEqual(keep.settings.newer.map((x) => x.key).sort(), ["openprod-recipes-v1", "openprod-theme"]);
  assert.deepEqual(keep.settings.replace.map((x) => x.key), ["openprod-layout"]);
  assert.deepEqual(keep.settings.add.map((x) => x.key), ["openprod-a11y"]);
  assert.equal(hasRestoreChanges(keep), true);

  const replace = restorePreview(backup, localDevice, { overwriteNewer: true });
  assert.equal(replace.deleted.keep.length, 0);
  assert.deepEqual(replace.deleted.replace.map((x) => x.id), ["d1"]);
  assert.equal(replace.deleted.replace[0].name, "Backup gone");
  assert.deepEqual(replace.tracks.replace.map((x) => x.id), ["t1"]);
  assert.equal(replace.tracks.keep.length, 0);
  assert.deepEqual(replace.playlists.replace.map((x) => x.id).sort(), ["p1", "p2"]);
  assert.equal(replace.playlists.keep.length, 0);
  assert.deepEqual(replace.generated.replace.map((x) => x.id), ["g1"]);
  assert.equal(replace.generated.keep.length, 0);
  assert.deepEqual(replace.audio.replace.map((x) => x.key), ["t1", "sample:g1"]);
  assert.equal(replace.audio.keep.length, 0);
  assert.equal(replace.audio.byRole.dj.replace, 1);
  assert.equal(replace.audio.byRole.sample.replace, 1);
  assert.deepEqual(replace.settings.replace.map((x) => x.key).sort(), ["openprod-layout", "openprod-recipes-v1", "openprod-theme"]);
  assert.equal(replace.settings.keep.length, 0);
  assert.deepEqual(replace.settings.add.map((x) => x.key), ["openprod-a11y"]);
});

test("bad recently deleted data in a backup is refused", () => {
  assert.throws(() => validateBackup(manifest({ deleted: "not a list" })), /Recently deleted songs/);
  assert.throws(() => validateBackup(manifest({ deleted: [deletedSong("d1", "One", 1), deletedSong("d1", "Two", 2)] })), /duplicate deleted songs/);
  assert.throws(() => validateBackup(manifest({ deleted: [{ ...deletedSong("d1", "One", 1), json: "{bad" }] })), /cannot be read/);
  assert.throws(() => validateBackup(manifest({ deleted: [{ ...deletedSong("d1", "One", 1), versions: "not a list" }] })), /Earlier versions/);
  assert.throws(() => validateBackup(manifest({ deleted: [{ ...deletedSong("d1", "One", 1), versions: [{ ...deletedVersion(5, "Old"), json: "{bad" }] }] })), /cannot be read/);
});

test("setting save times change only when the stored value changes", () => {
  const old = globalThis.localStorage;
  const map = new Map();
  const storage = {
    get length() { return map.size; },
    clear() { map.clear(); },
    getItem(key) { return map.has(key) ? map.get(key) : null; },
    key(index) { return [...map.keys()][index] ?? null; },
    removeItem(key) { map.delete(key); },
    setItem(key, value) { map.set(key, String(value)); },
  };
  Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true, writable: true });
  try {
    saveSetting("openprod-theme", "one", 100);
    assert.equal(readSettingTimes()["openprod-theme"], 100);
    saveSetting("openprod-theme", "one", 200);
    assert.equal(readSettingTimes()["openprod-theme"], 100, "saving the same value keeps its time");
    saveSetting("openprod-theme", "two", 300);
    assert.equal(readSettingTimes()["openprod-theme"], 300);
    saveSetting("openprod-layout", "x", 400);
    removeSetting("openprod-theme");
    assert.equal(map.get("openprod-theme"), undefined);
    assert.equal(readSettingTimes()["openprod-theme"], undefined);
    assert.equal(readSettingTimes()["openprod-layout"], 400);
    storage.setItem("openprod-setting-times", "{bad");
    assert.deepEqual(readSettingTimes(), {});
    saveSetting("openprod-theme", "three", 500);
    assert.deepEqual(readSettingTimes(), { "openprod-theme": 500 });
  } finally {
    if (old === undefined) delete globalThis.localStorage;
    else Object.defineProperty(globalThis, "localStorage", { value: old, configurable: true, writable: true });
  }
});

test("progressive backup zip reports progress, supports cancelling and reads audio lazily", async () => {
  const audio = new Uint8Array(2_500_000).fill(7);
  const m = validateBackup(manifest({
    includesAudio: true,
    songs: [song("s1", "Song", 10)],
    audio: [
      { key: "sample:big", type: "audio/wav", size: audio.length, file: "audio/0001.bin" },
      { key: "track-1", type: "audio/mpeg", size: 3, file: "audio/0002.bin" },
    ],
  }));
  const files = new Map([
    ["sample:big", new Blob([audio], { type: "audio/wav" })],
    ["track-1", new Uint8Array([1, 2, 3])],
  ]);
  const packed = [];
  const blob = await packBackupBlob(m, files, { onProgress: (info) => packed.push(info) });
  assert.ok(blob instanceof Blob);
  assert.ok(packed.length >= 4, "the zip reports progress through large chunks");
  assert.equal(packed.at(-1).done, packed.at(-1).total);

  const read = [];
  const loaded = await unpackBackupBlob(blob, { onProgress: (info) => read.push(info) });
  assert.equal(loaded.manifest.audio.length, 2);
  const lazy = loaded.files.get("sample:big");
  assert.ok(lazy instanceof Blob, "stored audio stays in the source file until restore uses it");
  assert.equal(lazy.size, audio.length);
  const bytes = new Uint8Array(await lazy.arrayBuffer());
  assert.equal(bytes[0], 7);
  assert.equal(bytes.at(-1), 7);
  const small = loaded.files.get("track-1");
  assert.ok(small instanceof Blob);
  assert.deepEqual([...new Uint8Array(await small.arrayBuffer())], [1, 2, 3]);
  assert.ok(read.length >= 4);
  assert.equal(read.at(-1).done, read.at(-1).total);

  const packAbort = new AbortController();
  await assert.rejects(() => packBackupBlob(m, files, {
    signal: packAbort.signal,
    onProgress: (info) => { if (info.done > 0) packAbort.abort(); },
  }), (error) => { assert.equal(isCancelled(error), true); return true; });

  const readAbort = new AbortController();
  await assert.rejects(() => unpackBackupBlob(blob, {
    signal: readAbort.signal,
    onProgress: (info) => { if (info.done > 0) readAbort.abort(); },
  }), (error) => { assert.equal(isCancelled(error), true); return true; });

  const already = new AbortController();
  already.abort();
  await assert.rejects(() => unpackBackupBlob(blob, { signal: already.signal }),
    (error) => { assert.equal(isCancelled(error), true); return true; });
  await assert.rejects(() => packBackupBlob(m, new Map()), /missing an audio file/);
  await assert.rejects(() => unpackBackupBlob(new Blob([new Uint8Array([1, 2, 3])])), /not an OpenProd backup/);
});

test("restore size checks include changed audio and refuse known low space", () => {
  const m = validateBackup(manifest({
    includesAudio: true,
    songs: [song("s1", "Song", 10)],
    audio: [{ key: "sample:a", type: "audio/wav", size: 1000, file: "audio/0001.bin" }],
  }));
  const preview = restorePreview(m, existing());
  const needed = restoreRequiredBytes(preview, m);
  assert.ok(needed > 1000 + 64 * 1024);
  assert.equal(enoughSpace(freeSpace(0, needed + 1), needed), true);
  assert.equal(enoughSpace(freeSpace(0, needed - 1), needed), false);
  assert.equal(enoughSpace(freeSpace(NaN, NaN), needed), true, "unknown space still tries the restore");
});

test("backup archive carries audio bytes and checks for missing files", async () => {
  const t = track("track-1", "Night");
  const m = validateBackup(manifest({
    includesAudio: true,
    songs: [song("s1", "Song", 10)],
    tracks: [t],
    audio: [
      { key: "sample:a", type: "audio/wav", size: 3, file: "audio/0001.bin" },
      { key: "track-1", type: "audio/mpeg", size: 2, file: "audio/0002.bin" },
    ],
  }));
  const files = new Map([
    ["sample:a", new Uint8Array([1, 2, 3])],
    ["track-1", new Uint8Array([4, 5])],
  ]);
  const bytes = await packBackup(m, files);
  const loaded = await unpackBackup(bytes);
  assert.equal(loaded.manifest.songs[0].name, "Song");
  assert.equal(loaded.manifest.audio.length, 2);
  assert.deepEqual([...loaded.files.get("sample:a")], [1, 2, 3]);
  assert.deepEqual([...loaded.files.get("track-1")], [4, 5]);

  await assert.rejects(() => packBackup(m, new Map()), /missing an audio file/);
  await assert.rejects(() => packBackup(m, new Map([
    ["sample:a", new Uint8Array([1, 2, 3])],
    ["track-1", new Uint8Array([4])],
  ])), /missing an audio file/);
  const missing = zip({ "backup.json": JSON.stringify(m) });
  await assert.rejects(() => unpackBackup(missing), /audio file is missing/);
  const short = zip({
    "backup.json": JSON.stringify(m),
    "audio/0001.bin": new Uint8Array([1]),
    "audio/0002.bin": new Uint8Array([4, 5]),
  });
  await assert.rejects(() => unpackBackup(short), /audio file is missing/);
  await assert.rejects(() => unpackBackup(new Uint8Array([1, 2, 3])), /not an OpenProd backup/);
});

test("backups store fingerprints for the details and each audio file and catch same-size damage", async () => {
  const m = validateBackup(manifest({
    includesAudio: true,
    songs: [song("s1", "Song", 10)],
    audio: [
      { key: "sample:a", type: "audio/wav", size: 3, file: "audio/0001.bin" },
      { key: "sample:b", type: "audio/wav", size: 2, file: "audio/0002.bin" },
    ],
  }));
  const files = new Map([
    ["sample:a", new Uint8Array([1, 2, 3])],
    ["sample:b", new Uint8Array([4, 5])],
  ]);
  const bytes = await packBackup(m, files);
  const entries = await unzip(bytes);
  assert.match(new TextDecoder().decode(entries.get(BACKUP_FINGERPRINT_FILE)), /^[0-9a-f]{16}$/);
  const stored = JSON.parse(new TextDecoder().decode(entries.get("backup.json")));
  for (const item of stored.audio) assert.match(item.fingerprint, /^[0-9a-f]{16}$/);

  const result = await verifyBackup(new Blob([bytes]));
  assert.equal(result.encrypted, false);
  assert.equal(result.songs, 1);
  assert.equal(result.audioFiles, 2);
  assert.equal(result.audioBytes, 5);
  assert.equal(result.fingerprints, 4);
  assert.equal(result.manifestFingerprint, true);
  const loaded = await unpackBackup(bytes);
  assert.deepEqual(loaded.verification, { manifest: true, songFiles: 1, audio: 2 });

  const changedAudio = new Map(entries);
  changedAudio.set("audio/0002.bin", new Uint8Array([4, 6]));
  const damagedAudio = zip(Object.fromEntries(changedAudio));
  await assert.rejects(() => verifyBackup(new Blob([damagedAudio])), (error) => {
    assert.ok(error instanceof BackupDamagedError);
    assert.match(error.message, /damaged/);
    assert.match(error.message, /audio file/);
    return true;
  });
  await assert.rejects(() => unpackBackup(damagedAudio), /damaged/);
  await assert.rejects(() => unpackBackupBlob(new Blob([damagedAudio])), /damaged/);

  const changedDetails = new Map(entries);
  const edited = JSON.parse(new TextDecoder().decode(changedDetails.get("backup.json")));
  edited.songs[0].name = "Other";
  changedDetails.set("backup.json", new TextEncoder().encode(JSON.stringify(edited)));
  const damagedDetails = zip(Object.fromEntries(changedDetails));
  await assert.rejects(() => verifyBackup(new Blob([damagedDetails])), (error) => {
    assert.ok(error instanceof BackupDamagedError);
    assert.match(error.message, /damaged/);
    assert.match(error.message, /details/);
    return true;
  });

  assert.throws(() => validateBackup(manifest({
    includesAudio: true,
    audio: [{ key: "sample:a", type: "audio/wav", size: 3, file: "audio/0001.bin", fingerprint: "nope" }],
  })), /invalid fingerprint/);
});

test("backups without fingerprints still open and verify", async () => {
  const m = validateBackup(manifest({
    includesAudio: true,
    songs: [song("s1", "Song", 10)],
    audio: [{ key: "sample:a", type: "audio/wav", size: 3, file: "audio/0001.bin" }],
  }));
  const legacy = zip({ "backup.json": JSON.stringify(m), "audio/0001.bin": new Uint8Array([1, 2, 3]) });
  const loaded = await unpackBackup(legacy);
  assert.equal(loaded.files.size, 1);
  assert.deepEqual(loaded.verification, { manifest: false, songFiles: 0, audio: 0 });
  const result = await verifyBackup(new Blob([legacy]));
  assert.equal(result.songs, 1);
  assert.equal(result.audioFiles, 1);
  assert.equal(result.fingerprints, 0);
  assert.equal(result.manifestFingerprint, false);
});

test("verifyBackup unlocks an encrypted backup with its password", async () => {
  const m = validateBackup(manifest({
    includesAudio: true,
    songs: [song("s1", "Song", 10)],
    audio: [{ key: "sample:a", type: "audio/wav", size: 3, file: "audio/0001.bin" }],
  }));
  const packed = await packBackupBlob(m, new Map([["sample:a", new Blob([new Uint8Array([1, 2, 3])])]]));
  const locked = await encryptBackup(packed, "correct horse", { iterations: 1000, chunkSize: 1024 });
  assert.equal(await isEncryptedBackup(locked), true);
  const result = await verifyBackup(locked, { password: "correct horse" });
  assert.equal(result.encrypted, true);
  assert.equal(result.audioFiles, 1);
  assert.equal(result.fingerprints, 3);
  await assert.rejects(() => verifyBackup(locked, { password: "wrong horse" }), (error) => {
    assert.ok(error instanceof BackupPasswordError);
    assert.match(error.message, /password is wrong/);
    return true;
  });
  await assert.rejects(() => verifyBackup(locked), /encrypted/);
  const abort = new AbortController();
  abort.abort();
  await assert.rejects(() => verifyBackup(locked, { password: "correct horse", signal: abort.signal }),
    (error) => { assert.equal(isCancelled(error), true); return true; });
});

test("backups store songs as readable .openprod files, keep audio names and add a README", async () => {
  const first = song("s1", "Slow Sunday", 10);
  const second = song("s2", "Slow Sunday", 11);
  const version = { song: "s1", at: 5, name: "Slow Sunday", manual: false, json: project("Old Sunday") };
  const deleted = deletedSong("s3", "Garden", 20, [deletedVersion(12, "Garden")]);
  const t = track("track-1", "Night");
  const m = validateBackup(manifest({
    includesAudio: true,
    songs: [first, second],
    versions: [version],
    deleted: [deleted],
    tracks: [{ ...t, file: "Artist - Night.mp3" }, { ...track("track-2", "Dawn"), file: "Night.mp3" }],
    generated: [{ id: "g1", name: "Deep loop" }],
    audio: [
      { key: "track-1", type: "audio/mpeg", size: 3, file: "audio/Artist - Night.mp3" },
      { key: "track-2", type: "audio/mpeg", size: 2, file: "audio/Night.mp3" },
      { key: "sample:g1", type: "audio/wav", size: 2, file: "audio/Deep loop.wav" },
      { key: "sample:u:s1", type: "audio/wav", size: 2, file: "audio/Voice.wav" },
    ],
    settings: { "openprod-user-samples": JSON.stringify([{ id: "u:s1", name: "Voice", sample: "u:s1" }]) },
  }));
  const files = new Map([
    ["track-1", new Uint8Array([1, 2, 3])],
    ["track-2", new Uint8Array([1, 2])],
    ["sample:g1", new Uint8Array([3, 4])],
    ["sample:u:s1", new Uint8Array([5, 6])],
  ]);
  const bytes = await packBackup(m, files);
  const entries = await unzip(bytes);
  const text = (name) => new TextDecoder().decode(entries.get(name));
  assert.match(text("README.txt"), /OpenProd device backup/);
  assert.match(text("README.txt"), /songs\/ holds each song/);
  assert.equal(text("songs/Slow Sunday.openprod"), first.json);
  assert.equal(text("songs/Slow Sunday (2).openprod"), second.json);
  assert.equal(text("versions/Slow Sunday/5-Slow Sunday.openprod"), version.json);
  assert.equal(text("recently-deleted/Garden.openprod"), deleted.json);
  assert.equal(text("recently-deleted/versions/Garden/12-Garden.openprod"), deleted.versions[0].json);
  assert.deepEqual([...entries.get("audio/Artist - Night.mp3")], [1, 2, 3]);
  assert.deepEqual([...entries.get("audio/Night.mp3")], [1, 2]);
  assert.deepEqual([...entries.get("audio/Deep loop.wav")], [3, 4]);
  assert.deepEqual([...entries.get("audio/Voice.wav")], [5, 6]);

  const stored = JSON.parse(text("backup.json"));
  assert.equal(stored.songs[0].json, undefined);
  assert.equal(stored.songs[0].file, "songs/Slow Sunday.openprod");
  assert.match(stored.songs[0].fingerprint, /^[0-9a-f]{16}$/);
  assert.equal(stored.versions[0].file, "versions/Slow Sunday/5-Slow Sunday.openprod");
  assert.equal(stored.deleted[0].versions[0].file, "recently-deleted/versions/Garden/12-Garden.openprod");

  const loaded = await unpackBackup(bytes);
  assert.equal(loaded.manifest.songs[0].json, first.json);
  assert.equal(loaded.manifest.versions[0].json, version.json);
  assert.equal(loaded.manifest.deleted[0].json, deleted.json);
  assert.equal(loaded.manifest.deleted[0].versions[0].json, deleted.versions[0].json);
  assert.deepEqual(loaded.verification, { manifest: true, songFiles: 5, audio: 4 });
  const result = await verifyBackup(new Blob([bytes]));
  assert.equal(result.fingerprints, 10);

  const changed = new Map(entries);
  changed.set("songs/Slow Sunday.openprod", new TextEncoder().encode(first.json.replace("Slow Sunday", "Other")));
  await assert.rejects(() => verifyBackup(new Blob([zip(Object.fromEntries(changed))])), (error) => {
    assert.ok(error instanceof BackupDamagedError);
    assert.match(error.message, /song file/);
    assert.match(error.message, /damaged/);
    return true;
  });
  const missing = new Map(entries);
  missing.delete("songs/Slow Sunday.openprod");
  await assert.rejects(() => unpackBackup(zip(Object.fromEntries(missing))), /song file is missing/);
  const old = await packBackup(validateBackup(manifest({})), new Map());
  assert.match(new TextDecoder().decode((await unzip(old)).get("README.txt")), /OpenProd device backup/);
});

test("audio names keep original track names, sample names and formats with safe fallbacks", () => {
  const plan = audioFilePlanner({
    tracks: [
      { id: "t1", file: "Artist - Night.MP3", title: "Night", artist: "Artist" },
      { id: "t2", file: "Night.mp3", title: "Night" },
      { id: "t3", file: "Bad: Name?.wav", title: "Bad" },
    ],
    generated: [{ id: "g1", name: "Deep loop" }],
    settings: { "openprod-user-samples": JSON.stringify([
      { id: "u:s1", name: "Voice", sample: "u:s1" },
      { id: "u:s2", name: "Voice", sample: "u:s2" },
    ]) },
  });
  assert.equal(plan("t1", "audio/mpeg"), "audio/Artist - Night.MP3");
  assert.equal(plan("t2", "audio/mpeg"), "audio/Night.mp3");
  assert.equal(plan("t3", "audio/wav"), "audio/Bad Name.wav");
  assert.equal(plan("sample:g1", "audio/wav"), "audio/Deep loop.wav");
  assert.equal(plan("sample:u:s1", "audio/mpeg"), "audio/Voice.mp3");
  assert.equal(plan("sample:u:s2", "audio/mpeg"), "audio/Voice (2).mp3");
  assert.equal(plan("sample:local-1", "audio/flac"), "audio/local-1.flac");
  assert.equal(plan("odd/key", "application/octet-stream"), "audio/odd key.bin");
});

test("identical audio is not marked as a replacement in the restore preview", () => {
  const audio = [
    { key: "track-1", type: "audio/mpeg", size: 10, file: "audio/Night.mp3", fingerprint: "0123456789abcdef" },
    { key: "sample:same", type: "audio/wav", size: 4, file: "audio/Voice.wav", fingerprint: "1111111111111111" },
    { key: "sample:diff", type: "audio/wav", size: 4, file: "audio/Diff.wav", fingerprint: "2222222222222222" },
  ];
  const m = manifest({ includesAudio: true, audio });
  const local = existing({
    audioKeys: ["track-1", "sample:same", "sample:diff"],
    audioFingerprints: {
      "track-1": "0123456789abcdef",
      "sample:same": "1111111111111111",
      "sample:diff": "3333333333333333",
    },
  });
  const preview = restorePreview(m, local);
  assert.equal(preview.audio.same, 2);
  assert.deepEqual(preview.audio.replace.map((x) => x.key), ["sample:diff"]);
  assert.equal(preview.audio.add.length, 0);
  assert.equal(preview.audio.byRole.dj.add, 0);
  assert.equal(preview.audio.byRole.sample.replace, 1);
  assert.equal(hasRestoreChanges(preview), true);
  assert.equal(restoreRequiredBytes(preview, m) < 64 * 1024 + 64, true, "identical audio needs no restore space");

  const sameOnly = manifest({ includesAudio: true, audio: [audio[0]] });
  const clean = restorePreview(sameOnly, existing({
    audioKeys: ["track-1"],
    audioFingerprints: { "track-1": "0123456789abcdef" },
  }));
  assert.equal(clean.audio.same, 1);
  assert.equal(clean.audio.replace.length, 0);
  assert.equal(clean.audio.keep.length, 0);
  assert.equal(hasRestoreChanges(clean), false);

  const withoutPrints = restorePreview(sameOnly, existing({ audioKeys: ["track-1"] }));
  assert.equal(withoutPrints.audio.same, 0);
  assert.deepEqual(withoutPrints.audio.replace.map((x) => x.key), ["track-1"]);
});

test("a new backup reuses unchanged audio from an earlier backup and writes changed audio", async () => {
  const baseManifest = validateBackup(manifest({
    includesAudio: true,
    songs: [song("s1", "Song", 10)],
    audio: [
      { key: "sample:a", type: "audio/wav", size: 3, file: "audio/0001.bin" },
      { key: "sample:b", type: "audio/wav", size: 2, file: "audio/0002.bin" },
      { key: "sample:c", type: "audio/wav", size: 2, file: "audio/0003.bin" },
    ],
  }));
  const baseBytes = await packBackup(baseManifest, new Map([
    ["sample:a", new Uint8Array([1, 2, 3])],
    ["sample:b", new Uint8Array([4, 5])],
    ["sample:c", new Uint8Array([6, 7])],
  ]));
  const source = await reuseSourceFromBackup(baseBytes, "first.openprod-backup");
  assert.equal(source.name, "first.openprod-backup");
  assert.match(source.fingerprint, /^[0-9a-f]{16}$/);
  assert.equal(source.audio.size, 3);
  assert.equal(source.audio.get("sample:a").fingerprint.length, 16);

  const next = validateBackup(manifest({
    includesAudio: true,
    songs: [song("s1", "Song", 10)],
    audio: [
      { key: "sample:a", type: "audio/wav", size: 3, file: "audio/a.wav" },
      { key: "sample:b", type: "audio/wav", size: 2, file: "audio/b.wav" },
      { key: "sample:c", type: "audio/wav", size: 2, file: "audio/c.wav" },
    ],
  }));
  const nextFiles = new Map([
    ["sample:a", new Uint8Array([1, 2, 3])],
    ["sample:b", new Uint8Array([4, 5])],
    ["sample:c", new Uint8Array([6, 8])],
  ]);
  let prepared;
  const bytes = await packBackup(next, nextFiles, { reuse: source, onPrepared: (value) => { prepared = value; } });
  const entries = await unzip(bytes);
  const text = (name) => new TextDecoder().decode(entries.get(name));
  const stored = JSON.parse(text("backup.json"));
  assert.deepEqual(stored.base, { name: "first.openprod-backup", fingerprint: source.fingerprint });
  assert.equal(stored.audio.find((item) => item.key === "sample:a").reuse, "audio/0001.bin");
  assert.equal(stored.audio.find((item) => item.key === "sample:b").reuse, "audio/0002.bin");
  assert.equal(stored.audio.find((item) => item.key === "sample:c").reuse, undefined);
  assert.equal(entries.has("audio/a.wav"), false);
  assert.equal(entries.has("audio/b.wav"), false);
  assert.deepEqual([...entries.get("audio/c.wav")], [6, 8]);
  assert.match(text("README.txt"), /reused from first\.openprod-backup/);
  assert.equal(prepared.audio.filter((item) => item.reuse).length, 2);

  const full = await packBackup(prepared, nextFiles);
  const fullEntries = await unzip(full);
  const fullStored = JSON.parse(new TextDecoder().decode(fullEntries.get("backup.json")));
  assert.equal(fullStored.base, undefined);
  assert.equal(fullStored.audio.every((item) => item.reuse === undefined), true);
  assert.deepEqual([...fullEntries.get("audio/a.wav")], [1, 2, 3]);
  assert.deepEqual([...fullEntries.get("audio/b.wav")], [4, 5]);

  await assert.rejects(() => unpackBackup(bytes), (error) => {
    assert.ok(error instanceof BackupBaseNeededError);
    assert.equal(error.base.name, "first.openprod-backup");
    assert.match(error.message, /first\.openprod-backup/);
    return true;
  });
  const loaded = await unpackBackup(bytes, { base: baseBytes });
  assert.deepEqual([...loaded.files.get("sample:a")], [1, 2, 3]);
  assert.deepEqual([...loaded.files.get("sample:b")], [4, 5]);
  assert.deepEqual([...loaded.files.get("sample:c")], [6, 8]);
  assert.equal(loaded.manifest.audio.find((item) => item.key === "sample:a").reuse, "audio/0001.bin");
  assert.deepEqual(loaded.verification, { manifest: true, songFiles: 1, audio: 3 });
  const result = await verifyBackup(new Blob([bytes]), { base: new Blob([baseBytes]) });
  assert.equal(result.audioFiles, 3);
  assert.equal(result.fingerprints, 5);
  const loadedBlob = await unpackBackupBlob(new Blob([bytes]), { base: async (base) => base.name === "first.openprod-backup" ? new Blob([baseBytes]) : undefined });
  assert.deepEqual([...new Uint8Array(await loadedBlob.files.get("sample:a").arrayBuffer())], [1, 2, 3]);

  const otherBase = await packBackup(validateBackup(manifest({})), new Map());
  await assert.rejects(() => unpackBackup(bytes, { base: otherBase }), /earlier backup/);
  await assert.rejects(() => unpackBackup(bytes, { base: new Uint8Array([1, 2, 3]) }), /not an OpenProd backup/);
  const damagedBase = new Map(await unzip(baseBytes));
  damagedBase.set("audio/0001.bin", new Uint8Array([1, 2, 4]));
  await assert.rejects(() => unpackBackup(bytes, { base: zip(Object.fromEntries(damagedBase)) }), /audio file does not match/);

  const legacyBase = zip({ "backup.json": JSON.stringify(baseManifest), "audio/0001.bin": new Uint8Array([1]) });
  await assert.rejects(() => reuseSourceFromBackup(legacyBase, "old.openprod-backup"), /no fingerprint/);
  const lockedBase = await encryptBackup(new Blob([baseBytes]), "correct horse", { iterations: 1000, chunkSize: 1024 });
  await assert.rejects(() => reuseSourceFromBackup(lockedBase, "locked.openprod-backup"), /encrypted/);
  assert.throws(() => validateBackup(manifest({
    includesAudio: true,
    audio: [{ key: "a", type: "audio/wav", size: 1, file: "audio/a.wav", fingerprint: "0123456789abcdef", reuse: "audio/a.wav" }],
  })), /no earlier backup details/);
  assert.throws(() => validateBackup(manifest({ base: { name: "x", fingerprint: "nope" } })), /earlier backup details/);
  assert.throws(() => validateBackup(manifest({ base: { name: "x", fingerprint: "0123456789abcdef" } })), /no reused audio/);
});

test("stored song files in backup details must have valid paths and fingerprints", async () => {
  const badPath = zip({ "backup.json": JSON.stringify(manifest({
    songs: [{ id: "s1", name: "Song", updated: 10, manual: true, file: "../Song.openprod", fingerprint: "0123456789abcdef" }],
  })) });
  await assert.rejects(() => unpackBackup(badPath), /invalid file name/);
  const badPrint = zip({ "backup.json": JSON.stringify(manifest({
    songs: [{ id: "s1", name: "Song", updated: 10, manual: true, file: "songs/Song.openprod", fingerprint: "nope" }],
  })) });
  await assert.rejects(() => unpackBackup(badPrint), /invalid fingerprint/);
  const duplicate = zip({
    "backup.json": JSON.stringify(manifest({
      songs: [
        { id: "s1", name: "Song", updated: 10, manual: true, file: "songs/Song.openprod", fingerprint: "0123456789abcdef" },
        { id: "s2", name: "Song", updated: 11, manual: true, file: "songs/Song.openprod", fingerprint: "0123456789abcdef" },
      ],
    })),
    "songs/Song.openprod": "{}",
  });
  await assert.rejects(() => unpackBackup(duplicate), /duplicate files/);
});
