import test from "node:test";
import assert from "node:assert/strict";
import { demoProject } from "../src/core/project.ts";
import { encodeWav } from "../src/io/wav.ts";
import {
  PROJECT_LIMITS, ProjectLimitError, checkProjectFileSize, estimateDecodedBytes, isCancelled, portable, unpack,
} from "../src/io/portable.ts";

const base64 = (bytes) => Buffer.from(bytes).toString("base64");

function projectWithSamples(ids) {
  const p = demoProject();
  const base = structuredClone(p.tracks[0]);
  p.tracks = ids.map((id, i) => {
    const t = structuredClone(base);
    t.id = "track-" + i;
    t.name = "Track " + i;
    t.instrument = { type: "sampler", params: { sample: id } };
    return t;
  });
  return p;
}

function projectWithAsset(asset) {
  return JSON.stringify({ ...projectWithSamples([asset.id]), assets: [asset] });
}

test("project limits are clear and the file check names the limit and next step", () => {
  assert.deepEqual(PROJECT_LIMITS, {
    fileBytes: 128 * 1024 * 1024,
    assets: 64,
    decodedBytes: 256 * 1024 * 1024,
  });
  assert.doesNotThrow(() => checkProjectFileSize(PROJECT_LIMITS.fileBytes));
  assert.throws(() => checkProjectFileSize(PROJECT_LIMITS.fileBytes + 1), /limit is 128 MB/);
  assert.throws(() => checkProjectFileSize(200, { fileBytes: 100 }, "import"), /This project file is 200 B\. The limit is 100 B\..*Your current song is unchanged/);
  assert.throws(() => checkProjectFileSize(200, { fileBytes: 100 }, "export"), /This project would be 200 B\. The limit is 100 B\..*Nothing was downloaded/);
  assert.equal(new ProjectLimitError("x").name, "ProjectLimitError");
});

test("decoded sample memory uses the audio header before decode", () => {
  const wav = encodeWav([new Float32Array(100), new Float32Array(100)], 44100, 16);
  assert.equal(estimateDecodedBytes(wav), 800);
  assert.equal(estimateDecodedBytes(new Uint8Array([1, 2, 3])), 24);
});

test("unpack rejects a project file over the size limit before parsing or decoding", async () => {
  let decoded = 0;
  await assert.rejects(
    () => unpack("x".repeat(200), {}, { limits: { fileBytes: 100 }, decode: async () => { decoded++; return {}; } }),
    (error) => {
      assert.equal(error.name, "ProjectLimitError");
      assert.match(error.message, /This project file is 200 B\. The limit is 100 B\..*Your current song is unchanged/);
      return true;
    },
  );
  assert.equal(decoded, 0);
});

test("unpack rejects too many asset entries before decoding", async () => {
  const raw = JSON.stringify({
    ...projectWithSamples(["a"]),
    assets: [{ id: "a", data: "AA==" }, { id: "b", data: "AA==" }],
  });
  let decoded = 0;
  await assert.rejects(
    () => unpack(raw, {}, { limits: { assets: 1 }, decode: async () => { decoded++; return {}; } }),
    (error) => {
      assert.equal(error.name, "ProjectLimitError");
      assert.match(error.message, /This project has 2 samples\. The limit is 1 sample\..*Your current song is unchanged/);
      return true;
    },
  );
  assert.equal(decoded, 0);
});

test("unpack rejects too much decoded sample memory before decoding", async () => {
  const wav = encodeWav([new Float32Array(100), new Float32Array(100)], 44100, 16);
  const raw = projectWithAsset({ id: "old-id", data: base64(wav) });
  let decoded = 0;
  await assert.rejects(
    () => unpack(raw, {}, { limits: { decodedBytes: 400 }, decode: async () => { decoded++; return {}; } }),
    (error) => {
      assert.equal(error.name, "ProjectLimitError");
      assert.match(error.message, /need about 800 B of memory when decoded\. The limit is 400 B\..*Your current song is unchanged/);
      return true;
    },
  );
  assert.equal(decoded, 0);
});

test("unpack remaps samples, stores them and reports progress", async () => {
  const wav = encodeWav([new Float32Array(8)], 44100, 16);
  const raw = projectWithAsset({ id: "old-id", data: base64(wav) });
  const events = [];
  let decoded = 0, stored = null;
  const out = await unpack(raw, {}, {
    decode: async (data) => { decoded++; assert.ok(data.byteLength > 0); return {}; },
    store: async (files) => { stored = files; },
    hasSample: async () => false,
    newId: () => "local-test",
    onProgress: (info) => events.push(info),
  });
  assert.equal(decoded, 1);
  assert.equal(out.tracks[0].instrument.params.sample, "local-test");
  assert.ok(stored?.has("local-test"));
  assert.equal((await stored.get("local-test").arrayBuffer()).byteLength, wav.length);
  assert.ok(events.length >= 3);
  const last = events.at(-1);
  assert.equal(last.done, last.total);
  assert.equal(last.total, 3);
});

test("cancel during decode stops import and leaves samples unwritten", async () => {
  const wav = encodeWav([new Float32Array(8)], 44100, 16);
  const raw = projectWithAsset({ id: "old-id", data: base64(wav) });
  const controller = new AbortController();
  let decoded = 0, stored = 0;
  await assert.rejects(
    () => unpack(raw, {}, {
      signal: controller.signal,
      decode: async () => { decoded++; controller.abort(); return {}; },
      store: async () => { stored++; },
      hasSample: async () => false,
      newId: () => "local-test",
    }),
    (error) => { assert.equal(isCancelled(error), true); return true; },
  );
  assert.equal(decoded, 1);
  assert.equal(stored, 0);
});

test("portable packs samples as base64 with progress", async () => {
  const wav = encodeWav([new Float32Array(8)], 44100, 16);
  const events = [];
  const text = await portable(projectWithSamples(["local-a"]), {
    loadSample: async (id) => id === "local-a" ? new Blob([wav]) : undefined,
    onProgress: (info) => events.push(info),
  });
  const parsed = JSON.parse(text);
  assert.equal(parsed.assets.length, 1);
  assert.equal(parsed.assets[0].id, "local-a");
  assert.deepEqual([...Buffer.from(parsed.assets[0].data, "base64")], [...wav]);
  const last = events.at(-1);
  assert.equal(last.done, last.total);
  assert.equal(last.total, 2);
});

test("portable checks sample count before loading samples", async () => {
  let loaded = 0;
  await assert.rejects(
    () => portable(projectWithSamples(["a", "b"]), {
      limits: { assets: 1 },
      loadSample: async () => { loaded++; return new Blob([new Uint8Array(8)]); },
    }),
    /This project has 2 samples\. The limit is 1 sample\./,
  );
  assert.equal(loaded, 0);
});

test("portable checks output size before reading full samples or packing base64", async () => {
  let slices = 0, reads = 0;
  const blob = {
    size: 200,
    slice: () => { slices++; return new Blob([new Uint8Array(16)]); },
    arrayBuffer: async () => { reads++; return new ArrayBuffer(200); },
  };
  await assert.rejects(
    () => portable(projectWithSamples(["a"]), { limits: { fileBytes: 100 }, loadSample: async () => blob }),
    (error) => {
      assert.equal(error.name, "ProjectLimitError");
      assert.match(error.message, /This project would be .*\. The limit is 100 B\..*Nothing was downloaded/);
      return true;
    },
  );
  assert.equal(slices, 0);
  assert.equal(reads, 0);
});

test("portable checks decoded sample memory before reading full samples", async () => {
  const wav = encodeWav([new Float32Array(100), new Float32Array(100)], 44100, 16);
  const source = new Blob([wav]);
  let reads = 0;
  const blob = {
    size: source.size,
    slice: (start, end) => source.slice(start, end),
    arrayBuffer: async () => { reads++; return source.arrayBuffer(); },
  };
  await assert.rejects(
    () => portable(projectWithSamples(["a"]), { limits: { decodedBytes: 400 }, loadSample: async () => blob }),
    (error) => {
      assert.equal(error.name, "ProjectLimitError");
      assert.match(error.message, /need about 800 B of memory when decoded\. The limit is 400 B\..*Nothing was downloaded/);
      return true;
    },
  );
  assert.equal(reads, 0);
});

test("cancel during project export stops before loading samples", async () => {
  const controller = new AbortController();
  let loaded = 0;
  await assert.rejects(
    () => portable(projectWithSamples(["a"]), {
      signal: controller.signal,
      onProgress: (info) => { if (info.done === 0) controller.abort(); },
      loadSample: async () => { loaded++; return new Blob([new Uint8Array(8)]); },
    }),
    (error) => { assert.equal(isCancelled(error), true); return true; },
  );
  assert.equal(loaded, 0);
});
