// Minimal ZIP: writes stored (uncompressed) entries, reads stored and deflated ones.
import { throwIfCancelled, yieldToPage, type TaskOptions } from "./task.ts";

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crcUpdate(c: number, d: Uint8Array) {
  for (let i = 0; i < d.length; i++) c = CRC[(c ^ d[i]) & 255] ^ (c >>> 8);
  return c;
}
export function crc32(d: Uint8Array) {
  return (crcUpdate(0xffffffff, d) ^ 0xffffffff) >>> 0;
}

export function zip(files: Record<string, Uint8Array | string>): Uint8Array {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [], central: Uint8Array[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = typeof content === "string" ? enc.encode(content) : content;
    const nm = enc.encode(name), crc = crc32(data);
    const local = new Uint8Array(30 + nm.length), lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint16(6, 0x0800, true);
    lv.setUint32(14, crc, true); lv.setUint32(18, data.length, true); lv.setUint32(22, data.length, true); lv.setUint16(26, nm.length, true);
    local.set(nm, 30);
    const cen = new Uint8Array(46 + nm.length), cv = new DataView(cen.buffer);
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true); cv.setUint16(8, 0x0800, true);
    cv.setUint32(16, crc, true); cv.setUint32(20, data.length, true); cv.setUint32(24, data.length, true); cv.setUint16(28, nm.length, true);
    cv.setUint32(42, offset, true);
    cen.set(nm, 46);
    parts.push(local, data);
    central.push(cen);
    offset += local.length + data.length;
  }
  const cenSize = central.reduce((s, c) => s + c.length, 0);
  const end = new Uint8Array(22), ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, central.length, true); ev.setUint16(10, central.length, true);
  ev.setUint32(12, cenSize, true); ev.setUint32(16, offset, true);
  const all = [...parts, ...central, end];
  const out = new Uint8Array(all.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of all) { out.set(p, o); o += p.length; }
  return out;
}

export type ZipSource = { name: string; data: Blob | Uint8Array | string; label?: string };
export type ZipEntry = { name: string; method: number; size: number; compressedSize: number; start: number };

// Writes stored entries as a Blob. Large Blobs stay in place and only their checksums are read in chunks.
export async function zipStoredEntries(entries: ZipSource[], options: TaskOptions = {}): Promise<Blob> {
  const { signal, onProgress } = options;
  throwIfCancelled(signal);
  const enc = new TextEncoder();
  const prepared = entries.map((entry) => {
    const nameBytes = enc.encode(entry.name);
    const data = typeof entry.data === "string" ? enc.encode(entry.data) : entry.data;
    const size = data instanceof Blob ? data.size : data.length;
    return { ...entry, nameBytes, data, size };
  });
  const sum = prepared.reduce((total, entry) => total + entry.size, 0);
  const total = Math.max(1, sum);
  let processed = 0;
  const chunkBytes = 1024 * 1024;
  onProgress?.({ done: 0, total, label: "Packing backup..." });
  const parts: BlobPart[] = [], central: Uint8Array[] = [];
  let offset = 0;
  for (const entry of prepared) {
    throwIfCancelled(signal);
    let crc = 0xffffffff;
    if (entry.data instanceof Blob) {
      for (let at = 0; at < entry.size; at += chunkBytes) {
        throwIfCancelled(signal);
        const chunk = new Uint8Array(await entry.data.slice(at, Math.min(entry.size, at + chunkBytes)).arrayBuffer());
        throwIfCancelled(signal);
        crc = crcUpdate(crc, chunk);
        processed += chunk.length;
        onProgress?.({ done: processed, total, label: entry.label ?? "Packing backup..." });
        await yieldToPage();
      }
    } else {
      for (let at = 0; at < entry.size; at += chunkBytes) {
        throwIfCancelled(signal);
        const chunk = entry.data.subarray(at, Math.min(entry.size, at + chunkBytes));
        crc = crcUpdate(crc, chunk);
        processed += chunk.length;
        onProgress?.({ done: processed, total, label: entry.label ?? "Packing backup..." });
        if (entry.size > chunkBytes) await yieldToPage();
      }
    }
    throwIfCancelled(signal);
    const nm = entry.nameBytes;
    const local = new Uint8Array(30 + nm.length), lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint16(6, 0x0800, true);
    lv.setUint32(14, (crc ^ 0xffffffff) >>> 0, true); lv.setUint32(18, entry.size, true); lv.setUint32(22, entry.size, true); lv.setUint16(26, nm.length, true);
    local.set(nm, 30);
    const cen = new Uint8Array(46 + nm.length), cv = new DataView(cen.buffer);
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true); cv.setUint16(8, 0x0800, true);
    cv.setUint32(16, (crc ^ 0xffffffff) >>> 0, true); cv.setUint32(20, entry.size, true); cv.setUint32(24, entry.size, true); cv.setUint16(28, nm.length, true);
    cv.setUint32(42, offset, true);
    cen.set(nm, 46);
    parts.push(local as BlobPart, entry.data as BlobPart);
    central.push(cen);
    offset += local.length + entry.size;
  }
  const cenSize = central.reduce((s, c) => s + c.length, 0);
  const end = new Uint8Array(22), ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, central.length, true); ev.setUint16(10, central.length, true);
  ev.setUint32(12, cenSize, true); ev.setUint32(16, offset, true);
  parts.push(...central.map((part) => part as BlobPart), end as BlobPart);
  const out = new Blob(parts, { type: "application/zip" });
  onProgress?.({ done: total, total, label: "Packing backup..." });
  return out;
}

// Reads only the zip directory. Stored file data stays in the source Blob until it is used.
export async function readZipDirectory(blob: Blob, options: TaskOptions = {}): Promise<Map<string, ZipEntry>> {
  const { signal, onProgress } = options;
  throwIfCancelled(signal);
  if (blob.size < 22) throw new Error("Not a zip file");
  onProgress?.({ done: 0, total: 1, label: "Reading backup..." });
  const tailStart = Math.max(0, blob.size - 65557);
  const tail = new Uint8Array(await blob.slice(tailStart).arrayBuffer());
  throwIfCancelled(signal);
  const tv = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) if (tv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("Not a zip file");
  const count = tv.getUint16(eocd + 10, true);
  const cdSize = tv.getUint32(eocd + 12, true);
  const cdOffset = tv.getUint32(eocd + 16, true);
  if (cdOffset + cdSize > blob.size) throw new Error("Not a zip file");
  const cd = new Uint8Array(await blob.slice(cdOffset, cdOffset + cdSize).arrayBuffer());
  throwIfCancelled(signal);
  const cv = new DataView(cd.buffer, cd.byteOffset, cd.byteLength);
  const dec = new TextDecoder();
  const out = new Map<string, ZipEntry>();
  let p = 0;
  for (let k = 0; k < count; k++) {
    throwIfCancelled(signal);
    if (p + 46 > cd.length) throw new Error("Not a zip file");
    const method = cv.getUint16(p + 10, true), csize = cv.getUint32(p + 20, true), size = cv.getUint32(p + 24, true);
    const nlen = cv.getUint16(p + 28, true), xlen = cv.getUint16(p + 30, true), clen = cv.getUint16(p + 32, true);
    const local = cv.getUint32(p + 42, true);
    if (p + 46 + nlen + xlen + clen > cd.length) throw new Error("Not a zip file");
    const name = dec.decode(cd.subarray(p + 46, p + 46 + nlen));
    p += 46 + nlen + xlen + clen;
    if (local + 30 > blob.size) throw new Error("Not a zip file");
    const head = new Uint8Array(await blob.slice(local, local + 30).arrayBuffer());
    throwIfCancelled(signal);
    const hv = new DataView(head.buffer, head.byteOffset, head.byteLength);
    if (hv.getUint32(0, true) !== 0x04034b50) throw new Error("Not a zip file");
    const start = local + 30 + hv.getUint16(26, true) + hv.getUint16(28, true);
    if (start + csize > blob.size) throw new Error("Not a zip file");
    out.set(name, { name, method, size, compressedSize: csize, start });
  }
  onProgress?.({ done: 1, total: 1, label: "Reading backup..." });
  return out;
}

export async function readZipEntry(blob: Blob, entry: ZipEntry, options: TaskOptions = {}): Promise<Blob | Uint8Array> {
  throwIfCancelled(options.signal);
  const raw = blob.slice(entry.start, entry.start + entry.compressedSize);
  if (entry.method === 0) return raw;
  if (entry.method === 8) {
    const compressed = new Uint8Array(await raw.arrayBuffer());
    throwIfCancelled(options.signal);
    const stream = new Blob([compressed as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    const data = new Uint8Array(await new Response(stream).arrayBuffer());
    throwIfCancelled(options.signal);
    return data;
  }
  throw new Error("This backup uses a zip format that OpenProd cannot read.");
}

export async function unzip(buf: Uint8Array): Promise<Map<string, Uint8Array>> {
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) if (v.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("Not a zip file");
  const count = v.getUint16(eocd + 10, true);
  let p = v.getUint32(eocd + 16, true);
  const out = new Map<string, Uint8Array>();
  const dec = new TextDecoder();
  for (let k = 0; k < count; k++) {
    const method = v.getUint16(p + 10, true), csize = v.getUint32(p + 20, true);
    const nlen = v.getUint16(p + 28, true), xlen = v.getUint16(p + 30, true), clen = v.getUint16(p + 32, true);
    const local = v.getUint32(p + 42, true);
    const name = dec.decode(buf.subarray(p + 46, p + 46 + nlen));
    const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    const raw = buf.subarray(start, start + csize);
    if (method === 0) out.set(name, raw.slice());
    else if (method === 8) {
      const stream = new Blob([raw as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
      out.set(name, new Uint8Array(await new Response(stream).arrayBuffer()));
    }
    p += 46 + nlen + xlen + clen;
  }
  return out;
}
