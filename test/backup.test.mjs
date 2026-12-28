import test from "node:test";
import assert from "node:assert/strict";
import { demoProject } from "../src/core/project.ts";
import { zip } from "../src/io/zip.ts";
import {
  BACKUP_FORMAT, BACKUP_VERSION, hasRestoreChanges, packBackup, restorePreview, unpackBackup, validateBackup,
} from "../src/io/backup.ts";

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
    songs: [], active: "", versions: [], tracks: [], playlists: [], generated: [],
    audioKeys: [], settings: {}, ...extra,
  };
}

test("a backup is checked before restore and safety approvals are never carried", () => {
  assert.throws(() => validateBackup(null), /not an OpenProd backup/);
  assert.throws(() => validateBackup({}), /not an OpenProd backup/);
  assert.throws(() => validateBackup(manifest({ version: 99 })), /different OpenProd version/);
  assert.throws(() => validateBackup(manifest({ songs: [{ ...song("s1", "Bad", 10), json: "{bad" }] })), /cannot be read/);
  assert.throws(() => validateBackup(manifest({ includesAudio: false, audio: [{ key: "sample:a", type: "audio/wav", size: 1, file: "audio/0001.bin" }] })), /says it has no audio/);
  assert.throws(() => validateBackup(manifest({ tracks: [{ id: "t1" }] })), /DJ track in this backup cannot be read/);
  assert.throws(() => validateBackup(manifest({ includesAudio: true, audio: [{ key: "sample:a", type: "audio/wav", size: 1, file: "../a.bin" }] })), /invalid file name/);

  const checked = validateBackup(manifest({
    songs: [song("s1", "Song", 10)],
    samples: "ignored",
    settings: {
      "openprod-theme": "{\"name\":\"Mine\"}",
      "openprod-view-s1": "arrange",
      "openprod-view-gone": "arrange",
      "openprod-plugin-trust": "[\"https://plugins.example/a.js\"]",
      "openprod-unread-code": "[\"code\"]",
      "openprod-session": "{\"at\":1}",
    },
  }));
  assert.deepEqual(Object.keys(checked.settings).sort(), ["openprod-theme", "openprod-view-s1"]);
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
  const bytes = packBackup(m, files);
  const loaded = await unpackBackup(bytes);
  assert.equal(loaded.manifest.songs[0].name, "Song");
  assert.equal(loaded.manifest.audio.length, 2);
  assert.deepEqual([...loaded.files.get("sample:a")], [1, 2, 3]);
  assert.deepEqual([...loaded.files.get("track-1")], [4, 5]);

  assert.throws(() => packBackup(m, new Map()), /missing an audio file/);
  assert.throws(() => packBackup(m, new Map([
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
