import { library } from "../dj/library.ts";
import { clipsOf, uid, type Project } from "../core/project.ts";
import { parseProject } from "./songs.ts";

export type ProgressInfo = { done: number; total: number; label?: string };
export type ProjectLimits = { fileBytes: number; assets: number; decodedBytes: number };
export type LimitOverrides = Partial<ProjectLimits>;
export type TransferOptions = {
  signal?: AbortSignal;
  onProgress?: (info: ProgressInfo) => void;
};
export type PortableOptions = TransferOptions & {
  limits?: LimitOverrides;
  loadSample?: (id: string) => Promise<Blob | undefined>;
};
export type UnpackOptions = TransferOptions & {
  limits?: LimitOverrides;
  decode?: (bytes: ArrayBuffer) => Promise<unknown>;
  store?: (files: Map<string, Blob>) => Promise<void>;
  hasSample?: (id: string) => Promise<boolean>;
  newId?: () => string;
};

export const PROJECT_LIMITS: ProjectLimits = {
  fileBytes: 128 * 1024 * 1024,
  assets: 64,
  decodedBytes: 256 * 1024 * 1024,
};

type LimitContext = "import" | "export";
type Asset = { id: string; data: string };
type PortableProject = Project & { assets?: Asset[] };

export class ProjectLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProjectLimitError";
  }
}

function resolveLimits(limits?: LimitOverrides): ProjectLimits {
  const out = { ...PROJECT_LIMITS };
  if (limits?.fileBytes !== undefined) out.fileBytes = limits.fileBytes;
  if (limits?.assets !== undefined) out.assets = limits.assets;
  if (limits?.decodedBytes !== undefined) out.decodedBytes = limits.decodedBytes;
  return out;
}

function sizeText(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    const n = bytes / (1024 * 1024);
    return `${Number.isInteger(n) ? n : n.toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    const n = bytes / 1024;
    return `${Number.isInteger(n) ? n : n.toFixed(1)} KB`;
  }
  return `${bytes} B`;
}

export function cancelledError(): Error {
  const error = new Error("Cancelled");
  error.name = "AbortError";
  return error;
}

export function isCancelled(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

export function throwIfCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw cancelledError();
}

export function abortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    promise.catch(() => {});
    return Promise.reject(cancelledError());
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      signal.removeEventListener("abort", onAbort);
      reject(cancelledError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

export function checkProjectFileSize(bytes: number, limits?: LimitOverrides, context: LimitContext = "import"): void {
  const max = resolveLimits(limits).fileBytes;
  if (bytes <= max) return;
  const tail = context === "export"
    ? "Remove large samples or long recordings from the song, then try again. Nothing was downloaded."
    : "Remove large samples or long recordings from the song, then export it again. Your current song is unchanged.";
  const start = context === "export" ? "This project would be" : "This project file is";
  throw new ProjectLimitError(`${start} ${sizeText(bytes)}. The limit is ${sizeText(max)}. ${tail}`);
}

function checkAssetCount(count: number, limits: ProjectLimits, context: LimitContext): void {
  if (count <= limits.assets) return;
  const tail = context === "export"
    ? "Remove unused layers or tracks, then try again. Nothing was downloaded."
    : "Remove unused layers or tracks, then export it again. Your current song is unchanged.";
  const samples = `${count} ${count === 1 ? "sample" : "samples"}`;
  const max = `${limits.assets} ${limits.assets === 1 ? "sample" : "samples"}`;
  throw new ProjectLimitError(`This project has ${samples}. The limit is ${max}. ${tail}`);
}

function checkDecodedMemory(bytes: number, limits: ProjectLimits, context: LimitContext): void {
  if (bytes <= limits.decodedBytes) return;
  const tail = context === "export"
    ? "Use shorter recordings or fewer layers, then try again. Nothing was downloaded."
    : "Use shorter recordings or fewer layers, then export it again. Your current song is unchanged.";
  const what = context === "export" ? "song" : "project";
  throw new ProjectLimitError(`The samples in this ${what} need about ${sizeText(bytes)} of memory when decoded. The limit is ${sizeText(limits.decodedBytes)}. ${tail}`);
}

function utf8ByteLength(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length) {
      const d = text.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) { n += 4; i++; } else n += 3;
    } else n += 3;
  }
  return n;
}

function tag(bytes: Uint8Array, offset: number, text: string): boolean {
  if (offset < 0 || offset + text.length > bytes.length) return false;
  for (let i = 0; i < text.length; i++) if (bytes[offset + i] !== text.charCodeAt(i)) return false;
  return true;
}

function chunkId(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
}

function wavInfo(bytes: Uint8Array, totalLength: number): { frames: number; channels: number } | null {
  if (!tag(bytes, 0, "RIFF") || !tag(bytes, 8, "WAVE")) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let channels = 0, blockAlign = 0, dataSize: number | null = null, dataStart = 0;
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const id = chunkId(bytes, offset);
    const size = view.getUint32(offset + 4, true);
    if (id === "fmt " && offset + 24 <= bytes.length) {
      channels = view.getUint16(offset + 10, true);
      blockAlign = view.getUint16(offset + 20, true);
    } else if (id === "data") {
      dataSize = size;
      dataStart = offset + 8;
      break;
    }
    const next = offset + 8 + size + (size & 1);
    if (next <= offset) break;
    offset = next;
  }
  if (!channels || !blockAlign) return null;
  let dataBytes = dataSize;
  if (dataBytes === null || dataStart === 0) {
    dataStart ||= 12;
    dataBytes = Math.max(0, totalLength - dataStart);
  } else {
    dataBytes = Math.min(dataBytes, Math.max(0, totalLength - dataStart));
  }
  return { frames: Math.floor(dataBytes / blockAlign), channels };
}

function aiffInfo(bytes: Uint8Array): { frames: number; channels: number } | null {
  if (!tag(bytes, 0, "FORM") || !(tag(bytes, 8, "AIFF") || tag(bytes, 8, "AIFC"))) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const id = chunkId(bytes, offset);
    const size = view.getUint32(offset + 4, false);
    if (id === "COMM" && offset + 26 <= bytes.length) {
      const channels = view.getUint16(offset + 8, false);
      const frames = view.getUint32(offset + 10, false);
      if (channels > 0) return { frames, channels };
    }
    const next = offset + 8 + size + (size & 1);
    if (next <= offset) break;
    offset = next;
  }
  return null;
}

function flacInfo(bytes: Uint8Array): { frames: number; channels: number } | null {
  if (!tag(bytes, 0, "fLaC") || bytes.length < 42 || (bytes[4] & 0x7f) !== 0) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const hi = view.getUint32(18, false), lo = view.getUint32(22, false);
  const rate = hi >>> 12;
  const channels = ((hi >>> 9) & 7) + 1;
  const bits = ((hi >>> 4) & 31) + 1;
  const frames = (hi & 0xf) * 0x100000000 + lo;
  return rate > 0 && channels > 0 && bits > 0 && frames > 0 ? { frames, channels } : null;
}

// Estimated memory for a decoded AudioBuffer (32-bit float samples). WAV, AIFF and FLAC headers give an exact frame count; other formats fall back to 8 times the stored size.
export function estimateDecodedBytes(bytes: Uint8Array, totalLength = bytes.length): number {
  const info = wavInfo(bytes, totalLength) ?? aiffInfo(bytes) ?? flacInfo(bytes);
  if (info) return info.frames * info.channels * 4;
  return Math.max(0, Math.ceil(totalLength * 8));
}

function damagedSample(): Error {
  return new Error("Sample data in this project is damaged. Export the project again from OpenProd. Your current song is unchanged.");
}

function base64Bytes(data: string): Uint8Array {
  let text: string;
  try {
    text = atob(data);
  } catch {
    throw damagedSample();
  }
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
  return bytes;
}

const nextTick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

async function toBase64(bytes: Uint8Array, signal?: AbortSignal): Promise<string> {
  throwIfCancelled(signal);
  const parts: string[] = [];
  let chunks = 0;
  for (let i = 0; i < bytes.length; i += 16384) {
    if (chunks > 0 && chunks % 64 === 0) {
      throwIfCancelled(signal);
      await nextTick();
    }
    parts.push(String.fromCharCode(...bytes.subarray(i, i + 16384)));
    chunks++;
  }
  throwIfCancelled(signal);
  return btoa(parts.join(""));
}

function references(p: Project, map: (id: string) => string) {
  for (const t of p.tracks) {
    const i = t.instrument;
    for (const c of clipsOf(t)) if (c.audio) { c.audio.s = map(c.audio.s); for (const k of c.audio.takes ?? []) k.s = map(k.s); }
    if (i.type === "drums") for (const pad of i.params.pads) if (pad.sample) pad.sample = map(pad.sample);
    if (i.type === "sampler") {
      if (i.params.sample) i.params.sample = map(i.params.sample);
      for (const z of i.params.zones ?? []) z.s = map(z.s);
    }
  }
}

export async function portable(project: Project, options: PortableOptions = {}): Promise<string> {
  const limits = resolveLimits(options.limits);
  const signal = options.signal;
  const report = options.onProgress;
  throwIfCancelled(signal);
  const p = structuredClone(project) as PortableProject;
  delete p.assets;
  const ids = new Set<string>();
  references(p, (id) => { if (!id.startsWith("factory:")) ids.add(id); return id; });
  checkAssetCount(ids.size, limits, "export");
  const list = [...ids];
  const load = options.loadSample ?? ((id: string) => library.audio("sample:" + id));
  const entries: { id: string; blob: Blob }[] = [];
  let base64Bytes = 0;
  const total = list.length ? list.length * 2 : 1;
  report?.({ done: 0, total, label: list.length ? "Checking samples..." : "No samples to pack" });
  for (const id of list) {
    throwIfCancelled(signal);
    const blob = await load(id);
    if (!blob) throw new Error("Missing local sample: " + id + ". Export the project again from the browser where it is stored.");
    entries.push({ id, blob });
    base64Bytes += 4 * Math.ceil(blob.size / 3);
  }
  if (!entries.length) {
    throwIfCancelled(signal);
    report?.({ done: 1, total: 1, label: "No samples to pack" });
    return JSON.stringify(p);
  }
  const skeleton = JSON.stringify({ ...p, assets: entries.map(({ id }) => ({ id, data: "" })) });
  checkProjectFileSize(utf8ByteLength(skeleton) + base64Bytes, limits, "export");
  let decodedBytes = 0;
  for (let i = 0; i < entries.length; i++) {
    throwIfCancelled(signal);
    const { blob } = entries[i];
    const head = new Uint8Array(await blob.slice(0, 65536).arrayBuffer());
    throwIfCancelled(signal);
    decodedBytes += estimateDecodedBytes(head, blob.size);
    checkDecodedMemory(decodedBytes, limits, "export");
    report?.({ done: i + 1, total, label: `Checking sample ${i + 1} of ${entries.length}` });
  }
  const assets: Asset[] = [];
  for (let i = 0; i < entries.length; i++) {
    throwIfCancelled(signal);
    const { id, blob } = entries[i];
    const bytes = new Uint8Array(await blob.arrayBuffer());
    throwIfCancelled(signal);
    const data = await toBase64(bytes, signal);
    throwIfCancelled(signal);
    assets.push({ id, data });
    report?.({ done: entries.length + i + 1, total, label: `Packing sample ${i + 1} of ${entries.length}` });
  }
  throwIfCancelled(signal);
  const out = JSON.stringify({ ...p, assets });
  report?.({ done: total, total, label: "Ready" });
  return out;
}

export async function unpack(raw: string, ctx: AudioContext, options: UnpackOptions = {}): Promise<Project> {
  const limits = resolveLimits(options.limits);
  const signal = options.signal;
  const report = options.onProgress;
  throwIfCancelled(signal);
  checkProjectFileSize(utf8ByteLength(raw), limits, "import");
  let p: PortableProject;
  try {
    p = parseProject(raw) as PortableProject;
  } catch (e) {
    if (e instanceof SyntaxError) throw new Error("This file is not valid JSON. Choose an .openprod project exported by OpenProd. Your current song is unchanged.");
    throw e;
  }
  const rawAssets: unknown = p.assets;
  if (rawAssets !== undefined && !Array.isArray(rawAssets)) {
    throw new Error("The sample list in this project is damaged. Export the project again from OpenProd. Your current song is unchanged.");
  }
  const assets = (rawAssets ?? []) as Array<Partial<Asset> | null | undefined>;
  delete p.assets;
  checkAssetCount(assets.length, limits, "import");
  const total = assets.length ? assets.length * 2 + 1 : 2;
  report?.({ done: 0, total, label: assets.length ? "Reading sample data..." : "Checking project..." });
  const entries: { id: string; bytes: Uint8Array }[] = [];
  const seen = new Set<string>();
  let decodedBytes = 0;
  for (let i = 0; i < assets.length; i++) {
    throwIfCancelled(signal);
    const asset = assets[i];
    const id = asset?.id;
    const data = asset?.data;
    if (typeof id !== "string" || !id || id.startsWith("factory:") || seen.has(id)) {
      throw new Error("Invalid sample ID in this project. Export the project again from OpenProd. Your current song is unchanged.");
    }
    if (typeof data !== "string") throw damagedSample();
    seen.add(id);
    const bytes = base64Bytes(data);
    throwIfCancelled(signal);
    decodedBytes += estimateDecodedBytes(bytes);
    checkDecodedMemory(decodedBytes, limits, "import");
    entries.push({ id, bytes });
    report?.({ done: i + 1, total, label: `Reading sample ${i + 1} of ${assets.length}` });
  }
  const remap = new Map<string, string>();
  const files = new Map<string, Blob>();
  const decode = options.decode ?? ((data: ArrayBuffer) => ctx.decodeAudioData(data));
  const makeId = options.newId ?? (() => uid("local"));
  for (let i = 0; i < entries.length; i++) {
    throwIfCancelled(signal);
    const { id, bytes } = entries[i];
    report?.({ done: assets.length + i, total, label: `Decoding sample ${i + 1} of ${assets.length}` });
    try {
      await abortable(decode(bytes.buffer.slice(0) as ArrayBuffer), signal);
    } catch (e) {
      if (isCancelled(e)) throw e;
      throw new Error(`Sample "${id}" could not be decoded. It may be damaged or use a format this browser does not support. Export the project again from OpenProd. Your current song is unchanged.`);
    }
    throwIfCancelled(signal);
    const key = makeId();
    files.set(key, new Blob([bytes as Uint8Array<ArrayBuffer>]));
    remap.set(id, key);
    report?.({ done: assets.length + i + 1, total, label: `Decoded sample ${i + 1} of ${assets.length}` });
  }
  const missing = new Set<string>();
  references(p, (id) => {
    if (!id.startsWith("factory:") && !remap.has(id)) missing.add(id);
    return remap.get(id) ?? id;
  });
  const hasSample = options.hasSample ?? (async (id: string) => !!(await library.audio("sample:" + id)));
  if (missing.size) report?.({ done: assets.length * 2, total, label: "Checking local samples..." });
  for (const id of missing) {
    throwIfCancelled(signal);
    if (!await hasSample(id)) {
      throw new Error("Missing local sample: " + id + ". Export the project again with samples included, or open it where the sample is stored. Your current song is unchanged.");
    }
    throwIfCancelled(signal);
  }
  throwIfCancelled(signal);
  const store = options.store ?? ((list: Map<string, Blob>) => library.putSamples(list));
  await store(files);
  throwIfCancelled(signal);
  report?.({ done: total, total, label: "Ready" });
  return p;
}
