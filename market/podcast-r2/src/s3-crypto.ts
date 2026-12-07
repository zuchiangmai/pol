import { refusal } from "@pol/app-kit";
import { equalBytes, sha256, toHex, utf8 } from "@pol/zu";
import type { R2BucketConfig, R2Transport } from "./model.ts";

const VAULT_CHUNK_BYTES = 4 * 1024 * 1024;
const HEADER_MAGIC = "PODV01\u0000\u0000";
const IV_BYTES = 12;
const TAG_BYTES = 16;

const SBOX = new Uint8Array([
  0x63, 0x7c, 0x77, 0x7b, 0xf2, 0x6b, 0x6f, 0xc5, 0x30, 0x01, 0x67, 0x2b, 0xfe, 0xd7, 0xab, 0x76, 0xca, 0x82, 0xc9, 0x7d, 0xfa, 0x59, 0x47,
  0xf0, 0xad, 0xd4, 0xa2, 0xaf, 0x9c, 0xa4, 0x72, 0xc0, 0xb7, 0xfd, 0x93, 0x26, 0x36, 0x3f, 0xf7, 0xcc, 0x34, 0xa5, 0xe5, 0xf1, 0x71, 0xd8,
  0x31, 0x15, 0x04, 0xc7, 0x23, 0xc3, 0x18, 0x96, 0x05, 0x9a, 0x07, 0x12, 0x80, 0xe2, 0xeb, 0x27, 0xb2, 0x75, 0x09, 0x83, 0x2c, 0x1a, 0x1b,
  0x6e, 0x5a, 0xa0, 0x52, 0x3b, 0xd6, 0xb3, 0x29, 0xe3, 0x2f, 0x84, 0x53, 0xd1, 0x00, 0xed, 0x20, 0xfc, 0xb1, 0x5b, 0x6a, 0xcb, 0xbe, 0x39,
  0x4a, 0x4c, 0x58, 0xcf, 0xd0, 0xef, 0xaa, 0xfb, 0x43, 0x4d, 0x33, 0x85, 0x45, 0xf9, 0x02, 0x7f, 0x50, 0x3c, 0x9f, 0xa8, 0x51, 0xa3, 0x40,
  0x8f, 0x92, 0x9d, 0x38, 0xf5, 0xbc, 0xb6, 0xda, 0x21, 0x10, 0xff, 0xf3, 0xd2, 0xcd, 0x0c, 0x13, 0xec, 0x5f, 0x97, 0x44, 0x17, 0xc4, 0xa7,
  0x7e, 0x3d, 0x64, 0x5d, 0x19, 0x73, 0x60, 0x81, 0x4f, 0xdc, 0x22, 0x2a, 0x90, 0x88, 0x46, 0xee, 0xb8, 0x14, 0xde, 0x5e, 0x0b, 0xdb, 0xe0,
  0x32, 0x3a, 0x0a, 0x49, 0x06, 0x24, 0x5c, 0xc2, 0xd3, 0xac, 0x62, 0x91, 0x95, 0xe4, 0x79, 0xe7, 0xc8, 0x37, 0x6d, 0x8d, 0xd5, 0x4e, 0xa9,
  0x6c, 0x56, 0xf4, 0xea, 0x65, 0x7a, 0xae, 0x08, 0xba, 0x78, 0x25, 0x2e, 0x1c, 0xa6, 0xb4, 0xc6, 0xe8, 0xdd, 0x74, 0x1f, 0x4b, 0xbd, 0x8b,
  0x8a, 0x70, 0x3e, 0xb5, 0x66, 0x48, 0x03, 0xf6, 0x0e, 0x61, 0x35, 0x57, 0xb9, 0x86, 0xc1, 0x1d, 0x9e, 0xe1, 0xf8, 0x98, 0x11, 0x69, 0xd9,
  0x8e, 0x94, 0x9b, 0x1e, 0x87, 0xe9, 0xce, 0x55, 0x28, 0xdf, 0x8c, 0xa1, 0x89, 0x0d, 0xbf, 0xe6, 0x42, 0x68, 0x41, 0x99, 0x2d, 0x0f, 0xb0,
  0x54, 0xbb, 0x16,
]);

const RCON = new Uint8Array([0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40]);

function xtime(a: number): number {
  return ((a << 1) ^ (a & 0x80 ? 0x1b : 0)) & 0xff;
}

function expandAes256Key(key: Uint8Array): Uint8Array {
  if (key.byteLength !== 32) throw new Error("The master encryption key must be 256 bits.");
  const rk = new Uint8Array(240);
  rk.set(key, 0);
  let i = 32;
  let rconIdx = 0;
  while (i < 240) {
    let t0 = rk[i - 4] ?? 0;
    let t1 = rk[i - 3] ?? 0;
    let t2 = rk[i - 2] ?? 0;
    let t3 = rk[i - 1] ?? 0;
    if (i % 32 === 0) {
      const tmp = SBOX[t0] ?? 0;
      t0 = (SBOX[t1] ?? 0) ^ (RCON[rconIdx] ?? 0);
      t1 = SBOX[t2] ?? 0;
      t2 = SBOX[t3] ?? 0;
      t3 = tmp;
      rconIdx += 1;
    } else if (i % 32 === 16) {
      t0 = SBOX[t0] ?? 0;
      t1 = SBOX[t1] ?? 0;
      t2 = SBOX[t2] ?? 0;
      t3 = SBOX[t3] ?? 0;
    }
    rk[i] = (rk[i - 32] ?? 0) ^ t0;
    rk[i + 1] = (rk[i - 31] ?? 0) ^ t1;
    rk[i + 2] = (rk[i - 30] ?? 0) ^ t2;
    rk[i + 3] = (rk[i - 29] ?? 0) ^ t3;
    i += 4;
  }
  return rk;
}

function aes256EncryptBlock(rk: Uint8Array, input: Uint8Array, out: Uint8Array): void {
  const s = new Uint8Array(16);
  for (let i = 0; i < 16; i++) s[i] = (input[i] ?? 0) ^ (rk[i] ?? 0);

  for (let round = 1; round <= 14; round++) {
    for (let i = 0; i < 16; i++) s[i] = SBOX[s[i] ?? 0] ?? 0;

    const t1 = s[1] ?? 0;
    s[1] = s[5] ?? 0;
    s[5] = s[9] ?? 0;
    s[9] = s[13] ?? 0;
    s[13] = t1;

    const t2 = s[2] ?? 0;
    const t6 = s[6] ?? 0;
    s[2] = s[10] ?? 0;
    s[6] = s[14] ?? 0;
    s[10] = t2;
    s[14] = t6;

    const t15 = s[15] ?? 0;
    s[15] = s[11] ?? 0;
    s[11] = s[7] ?? 0;
    s[7] = s[3] ?? 0;
    s[3] = t15;

    if (round < 14) {
      for (let c = 0; c < 16; c += 4) {
        const a0 = s[c] ?? 0;
        const a1 = s[c + 1] ?? 0;
        const a2 = s[c + 2] ?? 0;
        const a3 = s[c + 3] ?? 0;
        const t = a0 ^ a1 ^ a2 ^ a3;
        s[c] = a0 ^ t ^ xtime(a0 ^ a1);
        s[c + 1] = a1 ^ t ^ xtime(a1 ^ a2);
        s[c + 2] = a2 ^ t ^ xtime(a2 ^ a3);
        s[c + 3] = a3 ^ t ^ xtime(a3 ^ a0);
      }
    }

    const base = round * 16;
    for (let i = 0; i < 16; i++) s[i] = (s[i] ?? 0) ^ (rk[base + i] ?? 0);
  }
  out.set(s);
}

function gfMul(x: Uint8Array, y: Uint8Array): Uint8Array {
  const z = new Uint8Array(16);
  const v = y.slice();
  for (let i = 0; i < 16; i++) {
    const byte = x[i] ?? 0;
    for (let bit = 7; bit >= 0; bit--) {
      if ((byte >>> bit) & 1) {
        for (let j = 0; j < 16; j++) z[j] = (z[j] ?? 0) ^ (v[j] ?? 0);
      }
      const lsb = (v[15] ?? 0) & 1;
      for (let j = 15; j > 0; j--) {
        v[j] = ((v[j] ?? 0) >>> 1) | (((v[j - 1] ?? 0) & 1) << 7);
      }
      v[0] = ((v[0] ?? 0) >>> 1) ^ (lsb ? 0xe1 : 0);
    }
  }
  return z;
}

function ghashUpdate(h: Uint8Array, state: Uint8Array, data: Uint8Array): Uint8Array {
  let y: Uint8Array = state;
  const block = new Uint8Array(16);
  for (let offset = 0; offset < data.byteLength; offset += 16) {
    block.fill(0);
    const len = Math.min(16, data.byteLength - offset);
    for (let i = 0; i < len; i++) block[i] = data[offset + i] ?? 0;
    for (let i = 0; i < 16; i++) y[i] = (y[i] ?? 0) ^ (block[i] ?? 0);
    y = gfMul(y, h);
  }
  return y;
}

function computeGcmTag(rk: Uint8Array, h: Uint8Array, j0: Uint8Array, aad: Uint8Array, cipher: Uint8Array): Uint8Array {
  let y: Uint8Array = new Uint8Array(16);
  if (aad.byteLength > 0) y = ghashUpdate(h, y, aad);
  if (cipher.byteLength > 0) y = ghashUpdate(h, y, cipher);
  const lengths = new Uint8Array(16);
  const view = new DataView(lengths.buffer);
  const aadBits = BigInt(aad.byteLength) * 8n;
  const cipherBits = BigInt(cipher.byteLength) * 8n;
  view.setBigUint64(0, aadBits, false);
  view.setBigUint64(8, cipherBits, false);
  for (let i = 0; i < 16; i++) y[i] = (y[i] ?? 0) ^ (lengths[i] ?? 0);
  y = gfMul(y, h);
  const s0 = new Uint8Array(16);
  aes256EncryptBlock(rk, j0, s0);
  const tag = new Uint8Array(16);
  for (let i = 0; i < 16; i++) tag[i] = (y[i] ?? 0) ^ (s0[i] ?? 0);
  return tag;
}

function gctr(rk: Uint8Array, j0: Uint8Array, input: Uint8Array): Uint8Array {
  const out = new Uint8Array(input.byteLength);
  const counter = j0.slice();
  const keystream = new Uint8Array(16);
  const view = new DataView(counter.buffer);
  let ctr = view.getUint32(12, false);
  for (let offset = 0; offset < input.byteLength; offset += 16) {
    ctr = (ctr + 1) >>> 0;
    view.setUint32(12, ctr, false);
    aes256EncryptBlock(rk, counter, keystream);
    const len = Math.min(16, input.byteLength - offset);
    for (let i = 0; i < len; i++) {
      out[offset + i] = (input[offset + i] ?? 0) ^ (keystream[i] ?? 0);
    }
  }
  return out;
}

function aes256GcmSeal(key: Uint8Array, iv: Uint8Array, aad: Uint8Array, plain: Uint8Array): Uint8Array {
  const rk = expandAes256Key(key);
  const h = new Uint8Array(16);
  aes256EncryptBlock(rk, new Uint8Array(16), h);
  const j0 = new Uint8Array(16);
  j0.set(iv.subarray(0, 12), 0);
  j0[15] = 1;
  const cipher = gctr(rk, j0, plain);
  const tag = computeGcmTag(rk, h, j0, aad, cipher);
  const out = new Uint8Array(cipher.byteLength + TAG_BYTES);
  out.set(cipher, 0);
  out.set(tag, cipher.byteLength);
  return out;
}

function aes256GcmOpen(key: Uint8Array, iv: Uint8Array, aad: Uint8Array, cipherAndTag: Uint8Array): Uint8Array {
  if (cipherAndTag.byteLength < TAG_BYTES) throw new Error("The encrypted backup is damaged.");
  const rk = expandAes256Key(key);
  const h = new Uint8Array(16);
  aes256EncryptBlock(rk, new Uint8Array(16), h);
  const j0 = new Uint8Array(16);
  j0.set(iv.subarray(0, 12), 0);
  j0[15] = 1;
  const cipher = cipherAndTag.subarray(0, cipherAndTag.byteLength - TAG_BYTES);
  const expectedTag = cipherAndTag.subarray(cipherAndTag.byteLength - TAG_BYTES);
  const actualTag = computeGcmTag(rk, h, j0, aad, cipher);
  if (!equalBytes(actualTag, expectedTag)) {
    throw new Error("The encrypted backup is damaged.");
  }
  return gctr(rk, j0, cipher);
}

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

export async function encryptVaultBytes(
  plain: Uint8Array,
  keyHex: string,
  chunkSize = VAULT_CHUNK_BYTES,
  randomBytes?: (count: number) => Uint8Array,
): Promise<Uint8Array> {
  const key = hexToBytes(keyHex);
  if (key.byteLength !== 32 || !randomBytes) throw new Error("The master encryption key must be 256 bits.");
  const fileId = randomBytes(16);

  const totalChunks = Math.max(1, Math.ceil(plain.byteLength / chunkSize));
  const encryptedChunks: Uint8Array[] = [];
  let totalSize = 24;

  for (let idx = 0; idx < totalChunks; idx++) {
    const start = idx * chunkSize;
    const end = Math.min(plain.byteLength, start + chunkSize);
    const slice = plain.subarray(start, end);
    const isFinal = idx === totalChunks - 1;
    const iv = randomBytes(IV_BYTES);
    const aad = buildChunkAad(fileId, idx, isFinal);
    const cipherAndTag = aes256GcmSeal(key, iv, aad, slice);
    const pack = new Uint8Array(IV_BYTES + cipherAndTag.byteLength);
    pack.set(iv, 0);
    pack.set(cipherAndTag, IV_BYTES);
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

export async function decryptVaultSingleChunk(
  encrypted: Uint8Array,
  keyHex: string,
  chunkIndex: number,
  plainChunkSize = VAULT_CHUNK_BYTES,
): Promise<Uint8Array> {
  if (encrypted.byteLength < 24 + IV_BYTES + TAG_BYTES) throw new Error("The encrypted backup is damaged.");
  const magic = new TextDecoder("ascii").decode(encrypted.subarray(0, 8));
  if (magic !== HEADER_MAGIC) throw new Error("Couldn’t recognize this encrypted backup format.");
  const fileId = encrypted.subarray(8, 24);
  const key = hexToBytes(keyHex);
  if (key.byteLength !== 32) throw new Error("The master encryption key must be 256 bits.");

  const encryptedChunkStride = IV_BYTES + plainChunkSize + TAG_BYTES;
  const start = 24 + chunkIndex * encryptedChunkStride;
  if (start >= encrypted.byteLength) throw new Error("Couldn’t read part of the encrypted backup.");
  const end = Math.min(encrypted.byteLength, start + encryptedChunkStride);
  const isFinal = end === encrypted.byteLength;

  const iv = encrypted.subarray(start, start + IV_BYTES);
  const body = encrypted.subarray(start + IV_BYTES, end);
  const aad = buildChunkAad(fileId, chunkIndex, isFinal);
  return aes256GcmOpen(key, iv, aad, body);
}

export async function decryptVaultBytes(encrypted: Uint8Array, keyHex: string, plainChunkSize = VAULT_CHUNK_BYTES): Promise<Uint8Array> {
  if (encrypted.byteLength < 24 + IV_BYTES + TAG_BYTES) throw new Error("The encrypted backup is incomplete.");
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

function hmacSha256(keyBytes: Uint8Array, message: string): Uint8Array {
  const blockSize = 64;
  const k = new Uint8Array(blockSize);
  const normalized = keyBytes.byteLength > blockSize ? sha256(keyBytes) : keyBytes;
  k.set(normalized, 0);
  const ipad = new Uint8Array(blockSize);
  const opad = new Uint8Array(blockSize);
  for (let i = 0; i < blockSize; i++) {
    ipad[i] = (k[i] ?? 0) ^ 0x36;
    opad[i] = (k[i] ?? 0) ^ 0x5c;
  }
  const msgBytes = utf8(message);
  const innerInput = new Uint8Array(blockSize + msgBytes.byteLength);
  innerInput.set(ipad, 0);
  innerInput.set(msgBytes, blockSize);
  const innerHash = sha256(innerInput);
  const outerInput = new Uint8Array(blockSize + innerHash.byteLength);
  outerInput.set(opad, 0);
  outerInput.set(innerHash, blockSize);
  return sha256(outerInput);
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

export async function signS3PutRequest(options: {
  readonly config: R2BucketConfig;
  readonly objectKey: string;
  readonly contentType: string;
  readonly body: Uint8Array;
  readonly nowMs: number;
}): Promise<{ readonly url: string; readonly headers: Readonly<Record<string, string>> }> {
  const { config, objectKey, contentType, body } = options;
  const endpointUrl = new URL(config.endpoint);
  const host = endpointUrl.host;
  const region = config.region || "auto";
  const service = "s3";
  const { amzDate, dateStamp } = formatAmzDate(options.nowMs);

  const cleanPrefix = endpointUrl.pathname.replace(/\/+$/, "");
  const canonicalUri = `${cleanPrefix}/${encodeURIComponent(config.bucket)}/${encodeS3Path(objectKey)}`;
  const payloadHash = toHex(sha256(body));

  const canonicalHeaders =
    `content-type:${contentType}\n` + `host:${host}\n` + `x-amz-content-sha256:${payloadHash}\n` + `x-amz-date:${amzDate}\n`;
  const signedHeaders = "content-type;host;x-amz-content-sha256;x-amz-date";
  const canonicalRequest = ["PUT", canonicalUri, "", canonicalHeaders, signedHeaders, payloadHash].join("\n");

  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, credentialScope, toHex(sha256(utf8(canonicalRequest)))].join("\n");

  const kDate = hmacSha256(utf8(`AWS4${config.secretAccessKey}`), dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  const kSigning = hmacSha256(kService, "aws4_request");
  const signature = toHex(hmacSha256(kSigning, stringToSign));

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
  readonly nowMs: number;
  readonly fetcher: R2Transport;
}): Promise<void> {
  const signed = await signS3PutRequest(options);
  const copy = new Uint8Array(options.body.byteLength);
  copy.set(options.body);
  const res = await options.fetcher(signed.url, {
    method: "PUT",
    headers: signed.headers,
    body: copy.buffer,
  });
  if (!res.ok) {
    throw refusal("R2 upload failed ({status}).", { status: res.status });
  }
}

export async function pingPodcastIndex(feedUrl: string, fetcher: R2Transport): Promise<boolean> {
  try {
    const res = await fetcher(`https://api.podcastindex.org/api/1.0/hub/pubnotify?url=${encodeURIComponent(feedUrl)}`);
    return res.ok;
  } catch {
    return false;
  }
}
