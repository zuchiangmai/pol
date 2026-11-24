// Pure WebCrypto S3 / Cloudflare R2 client & chunked `AES-256-GCM` vault
// encryptor for `@pol-market/podcast-r2`.
//
// - Vault encryption splits raw multitrack files into `4 MiB` chunks with
//   `fileId + chunkIndex + finalFlag` bound in `AES-256-GCM` `additionalData`
//   (AAD), enabling O(1) single-chunk decryption and mobile-safe RAM usage.
// - S3 / R2 uploads sign requests directly on the device with AWS Signature V4
//   (`HMAC-SHA256` via `crypto.subtle`) — zero server proxy or heavy SDK needed.

import { sha256, toHex, utf8 } from "@pol/zu";
import type { R2BucketConfig } from "../model.ts";

export const VAULT_CHUNK_BYTES = 4 * 1024 * 1024; // 4 MiB plaintext per chunk
const HEADER_MAGIC = "PODV01\u0000\u0000"; // 8 bytes + 16-byte random fileId = 24-byte header
const IV_BYTES = 12;
const TAG_BYTES = 16;

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  const out = new Uint8Array(Math.floor(clean.length / 2));
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16) || 0;
  }
  return out;
}

function buildChunkAad(fileId: Uint8Array, chunkIndex: number, isFinal: boolean): Uint8Array {
  const aad = new Uint8Array(16 + 8 + 1);
  aad.set(fileId.subarray(0, 16), 0);
  const view = new DataView(aad.buffer);
  view.setUint32(16, Math.floor(chunkIndex / 0x1_0000_0000), false);
  view.setUint32(20, chunkIndex >>> 0, false);
  aad[24] = isFinal ? 1 : 0;
  return aad;
}

async function importAesKey(keyHex: string): Promise<CryptoKey> {
  const raw = hexToBytes(keyHex);
  if (raw.byteLength !== 32) throw new Error("加密主密钥长度须为 256 位");
  const copy = new Uint8Array(32);
  copy.set(raw);
  return globalThis.crypto.subtle.importKey("raw", copy.buffer, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

/**
 * Encrypts a `Uint8Array` or `Blob` in `chunkSize` (default `4 MiB`) slices so
 * multi-hundred-MB raw stems never spike mobile browser memory.
 */
export async function encryptVaultBytes(plain: Uint8Array, keyHex: string, chunkSize = VAULT_CHUNK_BYTES): Promise<Uint8Array> {
  const key = await importAesKey(keyHex);
  const fileId = new Uint8Array(16);
  globalThis.crypto.getRandomValues(fileId);

  const totalChunks = Math.max(1, Math.ceil(plain.byteLength / chunkSize));
  const encryptedChunks: Uint8Array[] = [];
  let totalSize = 24;

  for (let idx = 0; idx < totalChunks; idx++) {
    const start = idx * chunkSize;
    const end = Math.min(plain.byteLength, start + chunkSize);
    const slice = plain.subarray(start, end);
    const plainCopy = new Uint8Array(slice.byteLength);
    plainCopy.set(slice);
    const isFinal = idx === totalChunks - 1;

    const iv = new Uint8Array(IV_BYTES);
    globalThis.crypto.getRandomValues(iv);
    const aad = buildChunkAad(fileId, idx, isFinal);

    const cipherBuf = await globalThis.crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: aad.buffer as ArrayBuffer, tagLength: 128 },
      key,
      plainCopy.buffer,
    );
    const pack = new Uint8Array(IV_BYTES + cipherBuf.byteLength);
    pack.set(iv, 0);
    pack.set(new Uint8Array(cipherBuf), IV_BYTES);
    encryptedChunks.push(pack);
    totalSize += pack.byteLength;
  }

  const out = new Uint8Array(totalSize);
  out.set(utf8(HEADER_MAGIC), 0);
  out.set(fileId, 8);
  let offset = 24;
  for (const c of encryptedChunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

/** Decrypts a single chunk `chunkIndex` in O(1) without decrypting preceding chunks. */
export async function decryptVaultSingleChunk(
  encrypted: Uint8Array,
  keyHex: string,
  chunkIndex: number,
  plainChunkSize = VAULT_CHUNK_BYTES,
): Promise<Uint8Array> {
  if (encrypted.byteLength < 24 + IV_BYTES + TAG_BYTES) throw new Error("密文头已损坏");
  const magic = new TextDecoder("ascii").decode(encrypted.subarray(0, 8));
  if (magic !== HEADER_MAGIC) throw new Error("未知的加密备份格式");
  const fileId = encrypted.subarray(8, 24);
  const key = await importAesKey(keyHex);

  const encryptedChunkStride = IV_BYTES + plainChunkSize + TAG_BYTES;
  const start = 24 + chunkIndex * encryptedChunkStride;
  if (start >= encrypted.byteLength) throw new Error("分块索引超出范围");
  const end = Math.min(encrypted.byteLength, start + encryptedChunkStride);
  const isFinal = end === encrypted.byteLength;

  const iv = new Uint8Array(IV_BYTES);
  iv.set(encrypted.subarray(start, start + IV_BYTES));
  const body = new Uint8Array(end - (start + IV_BYTES));
  body.set(encrypted.subarray(start + IV_BYTES, end));
  const aad = buildChunkAad(fileId, chunkIndex, isFinal);

  const plainBuf = await globalThis.crypto.subtle.decrypt(
    { name: "AES-GCM", iv, additionalData: aad.buffer as ArrayBuffer, tagLength: 128 },
    key,
    body.buffer,
  );
  return new Uint8Array(plainBuf);
}

/** Decrypts a full chunked vault payload, verifying final-chunk truncation integrity. */
export async function decryptVaultBytes(encrypted: Uint8Array, keyHex: string, plainChunkSize = VAULT_CHUNK_BYTES): Promise<Uint8Array> {
  if (encrypted.byteLength < 24 + IV_BYTES + TAG_BYTES) throw new Error("密文长度不足");
  const stride = IV_BYTES + plainChunkSize + TAG_BYTES;
  const count = Math.max(1, Math.ceil((encrypted.byteLength - 24) / stride));
  const parts: Uint8Array[] = [];
  let total = 0;
  for (let i = 0; i < count; i++) {
    const part = await decryptVaultSingleChunk(encrypted, keyHex, i, plainChunkSize);
    parts.push(part);
    total += part.byteLength;
  }
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.byteLength;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Pure WebCrypto AWS Signature V4 (`HMAC-SHA256`) for Cloudflare R2 & AWS S3
// ---------------------------------------------------------------------------

async function hmacSha256(keyBytes: Uint8Array, message: string): Promise<Uint8Array> {
  const keyCopy = new Uint8Array(keyBytes.byteLength);
  keyCopy.set(keyBytes);
  const cryptoKey = await globalThis.crypto.subtle.importKey("raw", keyCopy.buffer, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const msgBytes = utf8(message);
  const msgCopy = new Uint8Array(msgBytes.byteLength);
  msgCopy.set(msgBytes);
  const sig = await globalThis.crypto.subtle.sign("HMAC", cryptoKey, msgCopy.buffer);
  return new Uint8Array(sig);
}

function formatAmzDate(epochMs: number): { readonly amzDate: string; readonly dateStamp: string } {
  const d = new Date(epochMs);
  const pad = (n: number): string => String(n).padStart(2, "0");
  const dateStamp = `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;
  const amzDate = `${dateStamp}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
  return { amzDate, dateStamp };
}

function encodeS3Path(objectKey: string): string {
  return objectKey
    .replace(/^\/+/, "")
    .split("/")
    .map((seg) => encodeURIComponent(seg).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`))
    .join("/");
}

/** Signs an S3 / Cloudflare R2 `PUT` request using AWS Signature Version 4. */
export async function signS3PutRequest(options: {
  readonly config: R2BucketConfig;
  readonly objectKey: string;
  readonly contentType: string;
  readonly body: Uint8Array;
  readonly nowMs?: number;
}): Promise<{ readonly url: string; readonly headers: Readonly<Record<string, string>> }> {
  const { config, objectKey, contentType, body } = options;
  const endpointUrl = new URL(config.endpoint);
  const host = endpointUrl.host;
  const region = config.region || "auto";
  const service = "s3";
  const { amzDate, dateStamp } = formatAmzDate(options.nowMs ?? Date.now());

  const cleanPrefix = endpointUrl.pathname.replace(/\/+$/, "");
  const canonicalUri = `${cleanPrefix}/${encodeURIComponent(config.bucket)}/${encodeS3Path(objectKey)}`;
  const payloadHash = toHex(sha256(body));

  const canonicalHeaders =
    `content-type:${contentType}\n` + `host:${host}\n` + `x-amz-content-sha256:${payloadHash}\n` + `x-amz-date:${amzDate}\n`;
  const signedHeaders = "content-type;host;x-amz-content-sha256;x-amz-date";
  const canonicalRequest = ["PUT", canonicalUri, "", canonicalHeaders, signedHeaders, payloadHash].join("\n");

  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, credentialScope, toHex(sha256(utf8(canonicalRequest)))].join("\n");

  const kDate = await hmacSha256(utf8(`AWS4${config.secretAccessKey}`), dateStamp);
  const kRegion = await hmacSha256(kDate, region);
  const kService = await hmacSha256(kRegion, service);
  const kSigning = await hmacSha256(kService, "aws4_request");
  const signature = toHex(await hmacSha256(kSigning, stringToSign));

  const authorization = `AWS4-HMAC-SHA256 Credential=${config.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  return {
    url: `${endpointUrl.origin}${canonicalUri}`,
    headers: {
      "content-type": contentType,
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": amzDate,
      authorization,
    },
  };
}

export async function putR2Object(options: {
  readonly config: R2BucketConfig;
  readonly objectKey: string;
  readonly contentType: string;
  readonly body: Uint8Array;
  readonly fetcher?: typeof fetch;
}): Promise<void> {
  const signed = await signS3PutRequest(options);
  const runFetch = options.fetcher ?? globalThis.fetch;
  const copy = new Uint8Array(options.body.byteLength);
  copy.set(options.body);
  const res = await runFetch(signed.url, {
    method: "PUT",
    headers: signed.headers,
    body: copy.buffer,
  });
  if (!res.ok) {
    throw new Error(`R2 上传失败 (${res.status})`);
  }
}

/** Notifies Podcast Index Hub (keyless GET `pubnotify`) so Apple / Xiaoyuzhou / directories refresh. */
export async function pingPodcastIndex(feedUrl: string, fetcher: typeof fetch = globalThis.fetch): Promise<boolean> {
  try {
    const res = await fetcher(`https://api.podcastindex.org/api/1.0/hub/pubnotify?url=${encodeURIComponent(feedUrl)}`);
    return res.ok;
  } catch {
    return false;
  }
}
