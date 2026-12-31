import test from "node:test";
import assert from "node:assert/strict";
import { demoProject } from "../src/core/project.ts";
import { BACKUP_FORMAT, BACKUP_VERSION, packBackupBlob, unpackBackupBlob, validateBackup } from "../src/io/backup.ts";
import {
  BackupPasswordError, ENCRYPTED_BACKUP_MAGIC, decryptBackup, encryptBackup, isEncryptedBackup,
} from "../src/io/backup-crypto.ts";
import { isCancelled } from "../src/io/task.ts";

function project(name = "Song") {
  const p = demoProject();
  p.name = name;
  return JSON.stringify(p);
}

function manifest(extra = {}) {
  return {
    format: BACKUP_FORMAT, version: BACKUP_VERSION, app: "OpenProd", createdAt: 1000,
    includesAudio: false, songs: [], active: "", versions: [], tracks: [], playlists: [],
    generated: [], audio: [], settings: {}, ...extra,
  };
}

test("encrypted backups need the right password and restore the same audio", async () => {
  const audio = new Uint8Array(1500);
  for (let i = 0; i < audio.length; i++) audio[i] = (i * 37) % 251;
  const m = validateBackup(manifest({
    includesAudio: true,
    songs: [{ id: "s1", name: "Secret Song", updated: 10, manual: true, json: project("Secret Song") }],
    audio: [{ key: "sample:secret", type: "audio/wav", size: audio.length, file: "audio/0001.bin" }],
  }));
  const packed = await packBackupBlob(m, new Map([["sample:secret", audio]]));
  assert.equal(await isEncryptedBackup(packed), false);

  const lock = [];
  const encrypted = await encryptBackup(packed, "correct horse battery", {
    iterations: 1000,
    chunkSize: 64,
    onProgress: (info) => lock.push(info),
  });
  assert.equal(await isEncryptedBackup(encrypted), true);
  assert.ok(encrypted.size > packed.size);
  assert.ok(lock.length >= 6, "encryption reports each chunk");
  assert.equal(lock.at(-1).done, lock.at(-1).total);
  const head = new Uint8Array(await encrypted.slice(0, ENCRYPTED_BACKUP_MAGIC.length).arrayBuffer());
  assert.deepEqual([...head], [...ENCRYPTED_BACKUP_MAGIC]);
  const raw = new TextDecoder().decode(new Uint8Array(await encrypted.arrayBuffer()));
  assert.equal(raw.includes("Secret Song"), false, "the song name is not stored in clear text");

  await assert.rejects(() => decryptBackup(encrypted, "wrong password"), (error) => {
    assert.ok(error instanceof BackupPasswordError);
    assert.match(error.message, /password is wrong/);
    return true;
  });

  const unlock = [];
  const decrypted = await decryptBackup(encrypted, "correct horse battery", {
    onProgress: (info) => unlock.push(info),
  });
  assert.ok(unlock.length >= 6, "unlocking reports each chunk");
  assert.equal(unlock.at(-1).done, unlock.at(-1).total);
  assert.equal(await isEncryptedBackup(decrypted), false);
  assert.deepEqual(
    new Uint8Array(await decrypted.arrayBuffer()),
    new Uint8Array(await packed.arrayBuffer()),
    "the decrypted file is the original zip",
  );
  const loaded = await unpackBackupBlob(decrypted);
  assert.equal(loaded.manifest.songs[0].name, "Secret Song");
  const restored = loaded.files.get("sample:secret");
  assert.ok(restored instanceof Blob);
  assert.deepEqual(new Uint8Array(await restored.arrayBuffer()), audio);
});

test("encryption and unlocking can be cancelled and refuse damaged or missing input", async () => {
  const packed = await packBackupBlob(validateBackup(manifest()), new Map());
  await assert.rejects(() => encryptBackup(packed, ""), /Enter a password/);
  await assert.rejects(() => decryptBackup(packed, "secret"), /not an encrypted/);

  const already = new AbortController();
  already.abort();
  await assert.rejects(() => encryptBackup(packed, "secret", { signal: already.signal }),
    (error) => { assert.equal(isCancelled(error), true); return true; });

  const encrypted = await encryptBackup(packed, "secret", { iterations: 1000, chunkSize: 32 });
  await assert.rejects(() => decryptBackup(encrypted, "secret", { signal: already.signal }),
    (error) => { assert.equal(isCancelled(error), true); return true; });

  const lockAbort = new AbortController();
  await assert.rejects(() => encryptBackup(packed, "secret", {
    iterations: 1000,
    chunkSize: 32,
    signal: lockAbort.signal,
    onProgress: (info) => { if (info.done > 0) lockAbort.abort(); },
  }), (error) => { assert.equal(isCancelled(error), true); return true; });

  const unlockAbort = new AbortController();
  await assert.rejects(() => decryptBackup(encrypted, "secret", {
    signal: unlockAbort.signal,
    onProgress: (info) => { if (info.done > 0) unlockAbort.abort(); },
  }), (error) => { assert.equal(isCancelled(error), true); return true; });

  await assert.rejects(() => decryptBackup(encrypted.slice(0, encrypted.size - 20), "secret"), /damaged or incomplete/);
  await assert.rejects(() => decryptBackup(new Blob([new Uint8Array([1, 2, 3])]), "secret"), /not an encrypted/);
});
