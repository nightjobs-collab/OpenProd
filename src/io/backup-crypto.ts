import { throwIfCancelled, yieldToPage, type TaskOptions } from "./task.ts";

// Optional backup encryption with the Web Crypto API. The zip inside stays a normal OpenProd backup.
export const ENCRYPTED_BACKUP_MAGIC = new TextEncoder().encode("OPENPROD-ENC1\n");
const DEFAULT_ITERATIONS = 200_000;
const DEFAULT_CHUNK = 4 * 1024 * 1024;
const MAX_CHUNK = 64 * 1024 * 1024;
const MAX_CHUNKS = 1_000_000;
const HEADER_LIMIT = 64 * 1024;

export type EncryptOptions = TaskOptions & { iterations?: number; chunkSize?: number };

export class BackupPasswordError extends Error {
  constructor() {
    super("That password is wrong. Check the password and try again.");
    this.name = "BackupPasswordError";
  }
}

function damaged(): never {
  throw new Error("This backup is damaged or incomplete.");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function bytesToBase64(bytes: Uint8Array): string {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text);
}

function base64ToBytes(text: string): Uint8Array {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text)) damaged();
  const raw = atob(text);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function uint32(value: number): Uint8Array {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value, true);
  return bytes;
}

function nonceFor(base: Uint8Array, index: number): Uint8Array {
  const nonce = base.slice();
  const view = new DataView(nonce.buffer, nonce.byteOffset, nonce.byteLength);
  view.setUint32(8, (view.getUint32(8) + index) >>> 0);
  return nonce;
}

function aadFor(header: Uint8Array, index: number): Uint8Array {
  const out = new Uint8Array(header.length + 4);
  out.set(header);
  new DataView(out.buffer).setUint32(header.length, index, true);
  return out;
}

async function deriveKey(password: string, salt: Uint8Array, iterations: number, usage: KeyUsage): Promise<CryptoKey> {
  const raw = new TextEncoder().encode(password);
  const material = await crypto.subtle.importKey("raw", raw as BufferSource, "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: salt as BufferSource, iterations, hash: "SHA-256" },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    [usage],
  );
}

export async function isEncryptedBackup(file: Blob): Promise<boolean> {
  try {
    if (file.size < ENCRYPTED_BACKUP_MAGIC.length) return false;
    const head = new Uint8Array(await file.slice(0, ENCRYPTED_BACKUP_MAGIC.length).arrayBuffer());
    return head.length === ENCRYPTED_BACKUP_MAGIC.length && head.every((byte, i) => byte === ENCRYPTED_BACKUP_MAGIC[i]);
  } catch {
    return false;
  }
}

export async function encryptBackup(file: Blob, password: string, options: EncryptOptions = {}): Promise<Blob> {
  throwIfCancelled(options.signal);
  if (!password) throw new Error("Enter a password to encrypt this backup.");
  const iterations = options.iterations ?? DEFAULT_ITERATIONS;
  const chunkSize = options.chunkSize ?? DEFAULT_CHUNK;
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > 5_000_000) throw new Error("Invalid encryption settings.");
  if (!Number.isInteger(chunkSize) || chunkSize < 1 || chunkSize > MAX_CHUNK) throw new Error("Invalid encryption settings.");
  const chunks = file.size === 0 ? 0 : Math.ceil(file.size / chunkSize);
  if (chunks > MAX_CHUNKS) throw new Error("This backup is too large to encrypt.");
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const header = {
    format: "openprod-encrypted-backup",
    version: 1,
    cipher: "AES-GCM",
    kdf: "PBKDF2-SHA256",
    iterations,
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    chunkSize,
    chunks,
    size: file.size,
  };
  const headerBytes = new TextEncoder().encode(JSON.stringify(header));
  const parts: BlobPart[] = [
    ENCRYPTED_BACKUP_MAGIC as BlobPart,
    uint32(headerBytes.length) as BlobPart,
    headerBytes as BlobPart,
  ];
  const key = await deriveKey(password, salt, iterations, "encrypt");
  const total = Math.max(1, chunks);
  options.onProgress?.({ done: 0, total, label: "Encrypting backup..." });
  for (let i = 0; i < chunks; i++) {
    throwIfCancelled(options.signal);
    const start = i * chunkSize, end = Math.min(file.size, start + chunkSize);
    const plain = new Uint8Array(await file.slice(start, end).arrayBuffer());
    throwIfCancelled(options.signal);
    const cipher = new Uint8Array(await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: nonceFor(iv, i) as BufferSource, additionalData: aadFor(headerBytes, i) as BufferSource },
      key,
      plain as BufferSource,
    ));
    const frame = new Uint8Array(4 + cipher.length);
    new DataView(frame.buffer).setUint32(0, cipher.length, true);
    frame.set(cipher, 4);
    parts.push(new Blob([frame as BlobPart]));
    options.onProgress?.({ done: i + 1, total, label: `Encrypting backup part ${i + 1} of ${chunks}...` });
    await yieldToPage();
    throwIfCancelled(options.signal);
  }
  if (chunks === 0) options.onProgress?.({ done: 1, total: 1, label: "Encrypting backup..." });
  return new Blob(parts, { type: "application/octet-stream" });
}

export async function decryptBackup(file: Blob, password: string, options: TaskOptions = {}): Promise<Blob> {
  throwIfCancelled(options.signal);
  if (!password) throw new Error("Enter the backup password.");
  if (!await isEncryptedBackup(file)) throw new Error("This is not an encrypted OpenProd backup.");
  const prefix = ENCRYPTED_BACKUP_MAGIC.length + 4;
  if (file.size < prefix) damaged();
  const lengthBytes = new Uint8Array(await file.slice(ENCRYPTED_BACKUP_MAGIC.length, prefix).arrayBuffer());
  const headerLength = new DataView(lengthBytes.buffer).getUint32(0, true);
  if (headerLength < 2 || headerLength > HEADER_LIMIT || prefix + headerLength > file.size) damaged();
  const headerBytes = new Uint8Array(await file.slice(prefix, prefix + headerLength).arrayBuffer());
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder().decode(headerBytes));
  } catch {
    damaged();
  }
  if (!isRecord(raw) || raw.format !== "openprod-encrypted-backup" || raw.version !== 1 ||
      raw.cipher !== "AES-GCM" || raw.kdf !== "PBKDF2-SHA256") damaged();
  const iterations = raw.iterations, chunkSize = raw.chunkSize, chunks = raw.chunks, size = raw.size;
  if (!Number.isInteger(iterations) || (iterations as number) < 1 || (iterations as number) > 5_000_000) damaged();
  if (!Number.isInteger(chunkSize) || (chunkSize as number) < 1 || (chunkSize as number) > MAX_CHUNK) damaged();
  if (!Number.isInteger(chunks) || (chunks as number) < 0 || (chunks as number) > MAX_CHUNKS) damaged();
  if (!Number.isInteger(size) || (size as number) < 0) damaged();
  if ((size === 0 ? 0 : Math.ceil((size as number) / (chunkSize as number))) !== chunks) damaged();
  if (typeof raw.salt !== "string" || typeof raw.iv !== "string") damaged();
  const salt = base64ToBytes(raw.salt);
  const iv = base64ToBytes(raw.iv);
  if (salt.length !== 16 || iv.length !== 12) damaged();
  const key = await deriveKey(password, salt, iterations as number, "decrypt");
  const parts: BlobPart[] = [];
  let offset = prefix + headerLength;
  const total = Math.max(1, chunks as number);
  options.onProgress?.({ done: 0, total, label: "Unlocking backup..." });
  for (let i = 0; i < (chunks as number); i++) {
    throwIfCancelled(options.signal);
    if (offset + 4 > file.size) damaged();
    const lengthBytes = new Uint8Array(await file.slice(offset, offset + 4).arrayBuffer());
    const cipherLength = new DataView(lengthBytes.buffer).getUint32(0, true);
    offset += 4;
    if (cipherLength < 16 || offset + cipherLength > file.size) damaged();
    const cipher = new Uint8Array(await file.slice(offset, offset + cipherLength).arrayBuffer());
    offset += cipherLength;
    throwIfCancelled(options.signal);
    let plain: Uint8Array;
    try {
      plain = new Uint8Array(await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: nonceFor(iv, i) as BufferSource, additionalData: aadFor(headerBytes, i) as BufferSource },
        key,
        cipher as BufferSource,
      ));
    } catch {
      throw new BackupPasswordError();
    }
    const expected = i === (chunks as number) - 1
      ? (size as number) - i * (chunkSize as number)
      : chunkSize as number;
    if (plain.length !== expected) damaged();
    parts.push(new Blob([plain as BlobPart]));
    options.onProgress?.({ done: i + 1, total, label: `Unlocking backup part ${i + 1} of ${chunks}...` });
    await yieldToPage();
    throwIfCancelled(options.signal);
  }
  if (offset !== file.size) damaged();
  if (chunks === 0) options.onProgress?.({ done: 1, total: 1, label: "Unlocking backup..." });
  return new Blob(parts, { type: "application/zip" });
}
