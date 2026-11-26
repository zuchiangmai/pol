// Login (specs/login.md): handing a Zu signing key from the page that holds it
// to another page, on one device by postMessage, and between devices sealed
// to a one-time P-256 key and passed through the receiving host's relay.
// Only WebCrypto is used: ECDH P-256, HKDF-SHA-256, AES-256-GCM.

import { base64urlDecode, base64urlEncode } from "./base.ts";
import { concat, fromHex, toHex } from "./bytes.ts";
import { DecodeError, decode, encode, type Value, type ValueMap } from "./drisl.ts";
import { publicKeyOf, toMultikey } from "./ed25519.ts";

export interface LoginRequest extends ValueMap {
  $type: "login";
  v: 1;
  did?: string;
}

export interface KeyMessage extends ValueMap {
  $type: "key";
  v: 1;
  did: string;
  /** The 32 bytes of the Ed25519 private key. */
  key: Uint8Array;
  /** Optional first-city sync anchor DID (`homeCity`) carried across devices on login. */
  home?: string;
}

export interface Sealed extends ValueMap {
  $type: "sealed";
  v: 1;
  epk: Uint8Array;
  iv: Uint8Array;
  ct: Uint8Array;
}

/** What the login page sends to its opener when it is ready (same device, step 2). */
export const READY = "zu-login-ready";

function isMap(v: Value): v is ValueMap {
  return typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Uint8Array);
}

export function loginRequest(did?: string): Uint8Array {
  return encode(did === undefined ? { $type: "login", v: 1 } : { $type: "login", v: 1, did });
}

export function readLoginRequest(bytes: Uint8Array): LoginRequest | undefined {
  try {
    const v = decode(bytes);
    if (!isMap(v) || v.$type !== "login" || v.v !== 1) return undefined;
    if (v.did !== undefined && typeof v.did !== "string") return undefined;
    return v as LoginRequest;
  } catch (err) {
    if (err instanceof DecodeError) return undefined;
    throw err;
  }
}

export function keyMessage(did: string, secretKey: Uint8Array, home?: string): Uint8Array {
  return encode(
    home !== undefined && home !== "" ? { $type: "key", v: 1, did, key: secretKey, home } : { $type: "key", v: 1, did, key: secretKey },
  );
}

/** The first checks of "Receiving the Key": the shape, and the DID the person named, if any. */
export function readKeyMessage(bytes: Uint8Array, expectedDid?: string): KeyMessage | undefined {
  try {
    const v = decode(bytes);
    if (!isMap(v) || v.$type !== "key" || v.v !== 1 || typeof v.did !== "string") return undefined;
    if (!(v.key instanceof Uint8Array) || v.key.length !== 32) return undefined;
    if (v.home !== undefined && typeof v.home !== "string") return undefined;
    if (expectedDid !== undefined && v.did !== expectedDid) return undefined;
    return v as KeyMessage;
  } catch (err) {
    if (err instanceof DecodeError) return undefined;
    throw err;
  }
}

/** The last check: the key's public key is one of the DID's Zu signing keys. Then the key may be stored. */
export async function keyBelongs(
  msg: KeyMessage,
  isCurrentKey: (did: string, pub: string) => boolean | Promise<boolean>,
): Promise<boolean> {
  return isCurrentKey(msg.did, toMultikey(publicKeyOf(msg.key)));
}

// ------------------------------------------------------- between devices

const subtle = () => globalThis.crypto.subtle;
const EC = { name: "ECDH", namedCurve: "P-256" } as const;
const INFO = new TextEncoder().encode("zu-login-1");

export interface LoginCode {
  /** https://<receiving origin>/.well-known/zu-relay/<room>#<public key> */
  url: string;
  /** The URL without its fragment. */
  roomUrl: string;
  privateKey: CryptoKey;
  /** The 65-byte uncompressed public key. */
  publicKey: Uint8Array;
}

/** Makes a one-time key pair and room, and the code the receiving page shows. */
export async function newLoginCode(origin: string): Promise<LoginCode> {
  const pair = (await subtle().generateKey(EC, false, ["deriveBits"])) as CryptoKeyPair;
  const publicKey = new Uint8Array(await subtle().exportKey("raw", pair.publicKey));
  const room = new Uint8Array(16);
  crypto.getRandomValues(room);
  const roomUrl = `${new URL(origin).origin}/.well-known/zu-relay/${toHex(room)}`;
  return { url: `${roomUrl}#${base64urlEncode(publicKey)}`, roomUrl, privateKey: pair.privateKey, publicKey };
}

/** Reads a scanned code: the room URL, the receiving origin, and the public key. */
export function readLoginCode(url: string): { roomUrl: string; origin: string; publicKey: Uint8Array } {
  const u = new URL(url);
  const m = /^\/\.well-known\/zu-relay\/([0-9a-f]{32})$/.exec(u.pathname);
  if (!m || u.search !== "") throw new Error("not a login code");
  const publicKey = base64urlDecode(u.hash.slice(1));
  if (publicKey.length !== 65 || publicKey[0] !== 4) throw new Error("the code does not carry an uncompressed P-256 public key");
  return { roomUrl: `${u.origin}${u.pathname}`, origin: u.origin, publicKey };
}

async function aesKey(privateKey: CryptoKey, peer: Uint8Array, salt: Uint8Array): Promise<CryptoKey> {
  const peerKey = await subtle().importKey("raw", peer.slice(), EC, false, []);
  const shared = await subtle().deriveBits({ name: "ECDH", public: peerKey }, privateKey, 256);
  const ikm = await subtle().importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  return subtle().deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: salt.slice(), info: INFO },
    ikm,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/** The login page seals a key message to the code it scanned (login.md "Sealing the Key"). */
export async function sealKey(code: string, message: Uint8Array): Promise<{ roomUrl: string; sealed: Uint8Array }> {
  const { roomUrl, publicKey: theirs } = readLoginCode(code);
  const pair = (await subtle().generateKey(EC, false, ["deriveBits"])) as CryptoKeyPair;
  const ours = new Uint8Array(await subtle().exportKey("raw", pair.publicKey));
  // salt: the public key from the code first, then its own
  const key = await aesKey(pair.privateKey, theirs, concat(theirs, ours));
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const aad = new TextEncoder().encode(roomUrl);
  const ct = new Uint8Array(await subtle().encrypt({ name: "AES-GCM", iv, additionalData: aad }, key, message.slice()));
  return { roomUrl, sealed: encode({ $type: "sealed", v: 1, epk: ours, iv, ct }) };
}

/** The receiving page opens what it fetched from its room; undefined when it does not open. */
export async function unsealKey(code: LoginCode, sealedBytes: Uint8Array): Promise<Uint8Array | undefined> {
  let v: Value;
  try {
    v = decode(sealedBytes);
  } catch {
    return undefined;
  }
  if (!isMap(v) || v.$type !== "sealed" || v.v !== 1) return undefined;
  const { epk, iv, ct } = v;
  if (!(epk instanceof Uint8Array) || epk.length !== 65 || !(iv instanceof Uint8Array) || iv.length !== 12 || !(ct instanceof Uint8Array))
    return undefined;
  try {
    const key = await aesKey(code.privateKey, epk, concat(code.publicKey, epk));
    const aad = new TextEncoder().encode(code.roomUrl);
    return new Uint8Array(await subtle().decrypt({ name: "AES-GCM", iv: iv.slice(), additionalData: aad }, key, ct.slice()));
  } catch {
    return undefined; // altered, or sealed to another code
  }
}

/** Asks the relay until the sealed message is there, or the time runs out. */
export async function waitForSealed(
  roomUrl: string,
  options: { timeoutMs?: number; intervalMs?: number; fetch?: typeof fetch; signal?: AbortSignal } = {},
): Promise<Uint8Array | undefined> {
  const f = options.fetch ?? fetch;
  const end = Date.now() + (options.timeoutMs ?? 5 * 60_000);
  while (Date.now() < end && !options.signal?.aborted) {
    try {
      const res = await f(roomUrl, { cache: "no-store", ...(options.signal ? { signal: options.signal } : {}) });
      if (res.ok) return new Uint8Array(await res.arrayBuffer());
    } catch {
      if (options.signal?.aborted) return undefined;
    }
    await new Promise((r) => setTimeout(r, options.intervalMs ?? 1000));
  }
  return undefined;
}

/** The login page posts the sealed message to the room. */
export async function postSealed(roomUrl: string, sealed: Uint8Array, fetchFn: typeof fetch = fetch): Promise<void> {
  const res = await fetchFn(roomUrl, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: sealed.slice() });
  if (!res.ok) throw new Error(res.status === 409 ? "this code was used already" : `the relay answered ${res.status}`);
}

/** Room numbers as the relay names them: 32 lowercase hex characters. */
export function isRoom(text: string): boolean {
  return /^[0-9a-f]{32}$/.test(text) && toHex(fromHex(text)) === text;
}
