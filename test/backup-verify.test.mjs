import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { demoProject } from "../src/core/project.ts";
import { BACKUP_FORMAT, BACKUP_VERSION, packBackup, packBackupBlob, validateBackup } from "../src/io/backup.ts";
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
    assert.match(ok.stdout, /The backup is valid\. 1 song, 0 earlier versions, 0 recently deleted songs, 0 DJ tracks, 0 playlists, 1 audio file\. 2 fingerprints matched\./);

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
    assert.match(ok.stdout, /2 fingerprints matched\./);
    assert.match(ok.stdout, /locked with a password/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
