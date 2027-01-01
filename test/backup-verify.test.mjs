import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { demoProject } from "../src/core/project.ts";
import { BACKUP_FORMAT, BACKUP_VERSION, packBackup, packBackupBlob, reuseSourceFromBackup, validateBackup } from "../src/io/backup.ts";
import { encryptBackup } from "../src/io/backup-crypto.ts";
import { unzip, zip } from "../src/io/zip.ts";

const CLI = fileURLToPath(new URL("../bin/openprod.mjs", import.meta.url));

function manifest(extra = {}) {
  return {
    format: BACKUP_FORMAT, version: BACKUP_VERSION, app: "OpenProd", createdAt: 1000,
    includesAudio: false, songs: [], active: "", versions: [], tracks: [], playlists: [],
    generated: [], audio: [], settings: {}, ...extra,
  };
}

function song(id, name, updated) {
  const p = demoProject();
  p.name = name;
  return { id, name, updated, manual: true, json: JSON.stringify(p) };
}

function run(args) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
}

async function backupBytes() {
  const m = validateBackup(manifest({
    includesAudio: true,
    songs: [song("s1", "Song", 10)],
    audio: [{ key: "sample:a", type: "audio/wav", size: 3, file: "audio/0001.bin" }],
  }));
  return packBackup(m, new Map([["sample:a", new Uint8Array([1, 2, 3])]]));
}

test("openprod verify checks a backup file and reports fingerprints", async () => {
  const dir = mkdtempSync(join(tmpdir(), "openprod-verify-"));
  try {
    const file = join(dir, "device.openprod-backup");
    const bytes = await backupBytes();
    writeFileSync(file, bytes);
    const ok = run(["verify", file]);
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /The backup is valid\. 1 song, 0 earlier versions, 0 recently deleted songs, 0 DJ tracks, 0 playlists, 1 audio file\. 3 fingerprints matched\./);

    const entries = await unzip(bytes);
    const damaged = new Map(entries);
    damaged.set("audio/0001.bin", new Uint8Array([1, 2, 4]));
    const badFile = join(dir, "damaged.openprod-backup");
    writeFileSync(badFile, zip(Object.fromEntries(damaged)));
    const bad = run(["verify", badFile]);
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /damaged/);
    assert.match(bad.stderr, /audio file/);

    const changed = new Map(entries);
    const edited = JSON.parse(new TextDecoder().decode(changed.get("backup.json")));
    edited.songs[0].name = "Other";
    changed.set("backup.json", new TextEncoder().encode(JSON.stringify(edited)));
    const badDetails = join(dir, "details.openprod-backup");
    writeFileSync(badDetails, zip(Object.fromEntries(changed)));
    const details = run(["verify", badDetails]);
    assert.equal(details.status, 1);
    assert.match(details.stderr, /damaged/);

    const otherFile = join(dir, "other.bin");
    writeFileSync(otherFile, "not a backup");
    const other = run(["verify", otherFile]);
    assert.equal(other.status, 1);
    assert.match(other.stderr, /not an OpenProd backup/);

    const missing = run(["verify", join(dir, "missing.openprod-backup")]);
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /Could not find/);

    const usage = run(["verify"]);
    assert.equal(usage.status, 1);
    assert.match(usage.stderr, /Usage: npx openprod verify/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("openprod verify unlocks an encrypted backup with --password", async () => {
  const dir = mkdtempSync(join(tmpdir(), "openprod-verify-locked-"));
  try {
    const m = validateBackup(manifest({
      includesAudio: true,
      songs: [song("s1", "Song", 10)],
      audio: [{ key: "sample:a", type: "audio/wav", size: 3, file: "audio/0001.bin" }],
    }));
    const packed = await packBackupBlob(m, new Map([["sample:a", new Blob([new Uint8Array([1, 2, 3])])]]));
    const locked = await encryptBackup(packed, "correct horse", { iterations: 1000, chunkSize: 1024 });
    const file = join(dir, "locked.openprod-backup");
    writeFileSync(file, Buffer.from(await locked.arrayBuffer()));

    const noPassword = run(["verify", file]);
    assert.equal(noPassword.status, 1);
    assert.match(noPassword.stderr, /encrypted/);

    const wrong = run(["verify", file, "--password", "wrong password"]);
    assert.equal(wrong.status, 1);
    assert.match(wrong.stderr, /password is wrong/);

    const ok = run(["verify", file, "--password", "correct horse"]);
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /The backup is valid\./);
    assert.match(ok.stdout, /3 fingerprints matched\./);
    assert.match(ok.stdout, /locked with a password/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

async function readableBackupBytes() {
  const t = {
    id: "track-1", title: "Night", artist: "Artist", file: "Artist - Night.mp3", duration: 180, bpm: 120, firstBeat: 0,
    key: "8A", keyName: "Am", cues: [], added: 10,
  };
  const m = validateBackup(manifest({
    includesAudio: true,
    songs: [song("s1", "Slow Sunday", 10)],
    tracks: [t],
    audio: [{ key: "track-1", type: "audio/mpeg", size: 3, file: "audio/Artist - Night.mp3" }],
  }));
  return { m, bytes: await packBackup(m, new Map([["track-1", new Uint8Array([1, 2, 3])]])) };
}

test("openprod list shows what a backup holds and extract unpacks the readable layout", async () => {
  const dir = mkdtempSync(join(tmpdir(), "openprod-list-"));
  try {
    const { m, bytes } = await readableBackupBytes();
    const file = join(dir, "device.openprod-backup");
    writeFileSync(file, bytes);
    const listed = run(["list", file]);
    assert.equal(listed.status, 0, listed.stderr);
    assert.match(listed.stdout, /Songs: 1/);
    assert.match(listed.stdout, /Slow Sunday \(songs\/Slow Sunday\.openprod\)/);
    assert.match(listed.stdout, /Audio files: 1/);
    assert.match(listed.stdout, /audio\/Artist - Night\.mp3 \(audio\/mpeg, 3 bytes\)/);
    assert.match(listed.stdout, /Files in zip: 5/);

    const out = join(dir, "out");
    const extracted = run(["extract", file, out]);
    assert.equal(extracted.status, 0, extracted.stderr);
    assert.match(extracted.stdout, /Extracted 5 files/);
    assert.equal(readFileSync(join(out, "README.txt"), "utf8").includes("OpenProd device backup"), true);
    assert.equal(JSON.parse(readFileSync(join(out, "songs", "Slow Sunday.openprod"), "utf8")).name, "Slow Sunday");
    assert.deepEqual([...readFileSync(join(out, "audio", "Artist - Night.mp3"))], [1, 2, 3]);
    assert.equal(readFileSync(join(out, "backup.json"), "utf8").includes(m.songs[0].json), false);

    const entries = await unzip(bytes);
    const damaged = new Map(entries);
    damaged.set("songs/Slow Sunday.openprod", new TextEncoder().encode(JSON.stringify({ name: "Other" })));
    const badSong = join(dir, "bad-song.openprod-backup");
    writeFileSync(badSong, zip(Object.fromEntries(damaged)));
    const badVerify = run(["verify", badSong]);
    assert.equal(badVerify.status, 1);
    assert.match(badVerify.stderr, /song file/);
    assert.match(badVerify.stderr, /damaged/);
    const badOut = join(dir, "bad-out");
    const badExtract = run(["extract", badSong, badOut]);
    assert.equal(badExtract.status, 1);
    assert.match(badExtract.stderr, /damaged/);
    assert.equal(existsSync(badOut), false, "extract verifies before writing files");

    const unsafe = join(dir, "unsafe.openprod-backup");
    writeFileSync(unsafe, zip({ "backup.json": JSON.stringify(manifest()), "../outside.txt": "x" }));
    const unsafeOut = join(dir, "unsafe-out");
    const badPath = run(["extract", unsafe, unsafeOut]);
    assert.equal(badPath.status, 1);
    assert.match(badPath.stderr, /unsafe file path/);
    assert.equal(existsSync(unsafeOut), false);
    assert.equal(existsSync(join(dir, "outside.txt")), false);

    assert.match(run(["list"]).stderr, /Usage: npx openprod list/);
    assert.match(run(["extract"]).stderr, /Usage: npx openprod extract/);
    assert.equal(run(["list", join(dir, "missing.openprod-backup")]).status, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("openprod verify and extract use the earlier backup for reused audio", async () => {
  const dir = mkdtempSync(join(tmpdir(), "openprod-reuse-"));
  try {
    const { bytes: baseBytes } = await readableBackupBytes();
    const baseFile = join(dir, "earlier.openprod-backup");
    writeFileSync(baseFile, baseBytes);
    const source = await reuseSourceFromBackup(baseBytes, "earlier.openprod-backup");
    const t = {
      id: "track-1", title: "Night", artist: "Artist", file: "Artist - Night.mp3", duration: 180, bpm: 120, firstBeat: 0,
      key: "8A", keyName: "Am", cues: [], added: 10,
    };
    const m = validateBackup(manifest({
      includesAudio: true,
      songs: [song("s1", "Slow Sunday", 10)],
      tracks: [t],
      audio: [{ key: "track-1", type: "audio/mpeg", size: 3, file: "audio/Night.mp3" }],
    }));
    const bytes = await packBackup(m, new Map([["track-1", new Uint8Array([1, 2, 3])]]), { reuse: source });
    const file = join(dir, "next.openprod-backup");
    writeFileSync(file, bytes);
    const entries = await unzip(bytes);
    assert.equal(entries.has("audio/Night.mp3"), false, "unchanged audio is not written again");

    const listed = run(["list", file]);
    assert.equal(listed.status, 0, listed.stderr);
    assert.match(listed.stdout, /Reuses audio from: earlier\.openprod-backup/);
    assert.match(listed.stdout, /audio\/Night\.mp3 \(audio\/mpeg, 3 bytes, reused from earlier\.openprod-backup\)/);
    assert.match(listed.stdout, /Files in zip: 4/);

    const noBase = run(["verify", file]);
    assert.equal(noBase.status, 1);
    assert.match(noBase.stderr, /Add --base/);
    assert.match(noBase.stderr, /earlier\.openprod-backup/);
    const ok = run(["verify", file, "--base", baseFile]);
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /1 audio file\. 3 fingerprints matched\./);

    const wrongBase = join(dir, "wrong.openprod-backup");
    writeFileSync(wrongBase, await packBackup(validateBackup(manifest({})), new Map()));
    const wrong = run(["verify", file, "--base", wrongBase]);
    assert.equal(wrong.status, 1);
    assert.match(wrong.stderr, /earlier backup/);
    const lockedBase = await encryptBackup(new Blob([baseBytes]), "secret", { iterations: 1000, chunkSize: 1024 });
    const lockedBaseFile = join(dir, "locked-base.openprod-backup");
    writeFileSync(lockedBaseFile, Buffer.from(await lockedBase.arrayBuffer()));
    const encryptedBase = run(["verify", file, "--base", lockedBaseFile]);
    assert.equal(encryptedBase.status, 1);
    assert.match(encryptedBase.stderr, /encrypted/);

    const noBaseExtract = run(["extract", file, join(dir, "no-base-out")]);
    assert.equal(noBaseExtract.status, 1);
    assert.match(noBaseExtract.stderr, /Add --base/);
    const out = join(dir, "out");
    const extracted = run(["extract", file, out, "--base", baseFile]);
    assert.equal(extracted.status, 0, extracted.stderr);
    assert.match(extracted.stdout, /Extracted 5 files/);
    assert.deepEqual([...readFileSync(join(out, "audio", "Night.mp3"))], [1, 2, 3]);
    assert.equal(JSON.parse(readFileSync(join(out, "songs", "Slow Sunday.openprod"), "utf8")).name, "Slow Sunday");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("openprod list and extract unlock an encrypted backup with --password", async () => {
  const dir = mkdtempSync(join(tmpdir(), "openprod-list-locked-"));
  try {
    const { bytes } = await readableBackupBytes();
    const locked = await encryptBackup(new Blob([bytes]), "correct horse", { iterations: 1000, chunkSize: 1024 });
    const file = join(dir, "locked.openprod-backup");
    writeFileSync(file, Buffer.from(await locked.arrayBuffer()));
    const noPassword = run(["list", file]);
    assert.equal(noPassword.status, 1);
    assert.match(noPassword.stderr, /encrypted/);
    const listed = run(["list", file, "--password", "correct horse"]);
    assert.equal(listed.status, 0, listed.stderr);
    assert.match(listed.stdout, /locked with a password/);
    assert.match(listed.stdout, /Audio files: 1/);
    const wrong = run(["extract", file, join(dir, "wrong-out"), "--password", "wrong password"]);
    assert.equal(wrong.status, 1);
    assert.match(wrong.stderr, /password is wrong/);
    assert.equal(existsSync(join(dir, "wrong-out")), false);
    const out = join(dir, "out");
    const extracted = run(["extract", file, out, "--password", "correct horse"]);
    assert.equal(extracted.status, 0, extracted.stderr);
    assert.deepEqual([...readFileSync(join(out, "audio", "Artist - Night.mp3"))], [1, 2, 3]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
