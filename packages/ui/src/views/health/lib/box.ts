// V0.2's box (sibian-os src/lib/box.js), for health's own key. The box key is
// derived from a 32-byte seed with HKDF-SHA256 (salt "sibian-box-1", info the
// purpose) and seals with AES-GCM; files are sealed with a nonce taken from
// the content's HMAC. The bytes come out as V0.2's did, so a value V0.2 sealed
// opens here with V0.2's seed, and a value sealed here has the same shape.
// In pol the seed is the health space's secret (the app's api, `secret`).

import type { BoxApi } from "./os-types.ts";

const enc = new TextEncoder();
const SALT = enc.encode("sibian-box-1");

/** The purpose V0.2's kernel gave health's box (kernel/caps-core.js: "app:" + manifest id). */
export const PURPOSE = "app:health";

const b64url = (bytes: Uint8Array): string => {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const unb64url = (s: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));

const info = (s: string) => ({ name: "HKDF", hash: "SHA-256", salt: SALT, info: enc.encode(s) });

/** The AES-GCM box key for a purpose (box.js boxKey). */
export async function boxKey(seed: Uint8Array<ArrayBuffer>, purpose = PURPOSE): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", seed, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(info(purpose), base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

export interface FileKeys {
  key: CryptoKey;
  mac: CryptoKey;
}

/** The two keys files are sealed with (box.js fileKeys). */
export async function fileKeys(seed: Uint8Array<ArrayBuffer>, purpose = PURPOSE): Promise<FileKeys> {
  const base = await crypto.subtle.importKey("raw", seed, "HKDF", false, ["deriveKey"]);
  return {
    key: await crypto.subtle.deriveKey(info(`${purpose}/file`), base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]),
    mac: await crypto.subtle.deriveKey(info(`${purpose}/nonce`), base, { name: "HMAC", hash: "SHA-256", length: 256 }, false, ["sign"]),
  };
}

export async function seal(key: CryptoKey, value: unknown): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, enc.encode(JSON.stringify(value)));
  return `${b64url(iv)}.${b64url(new Uint8Array(ct))}`;
}

/** Throws when the box was not sealed with this key, or was changed. */
export async function unseal(key: CryptoKey, box: string): Promise<any> {
  const [iv, ct] = String(box || "").split(".");
  if (!iv || !ct) throw new Error("not a sealed box");
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64url(iv) }, key, unb64url(ct));
  return JSON.parse(new TextDecoder().decode(plain));
}

export async function sealFile({ key, mac }: FileKeys, bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  const iv = new Uint8Array(await crypto.subtle.sign("HMAC", mac, bytes)).slice(0, 12);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, bytes));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv);
  out.set(ct, 12);
  return out;
}

export async function openFile({ key }: FileKeys, bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  if (!(bytes instanceof Uint8Array) || bytes.length < 28) throw new Error("not a sealed file");
  return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.subarray(0, 12) }, key, bytes.subarray(12)));
}

/** A box over one seed: what V0.2's os.box was for health. */
export function boxOf(seed: () => Promise<Uint8Array>): BoxApi {
  let keys: Promise<{ box: CryptoKey; files: FileKeys }> | null = null;
  const get = (): Promise<{ box: CryptoKey; files: FileKeys }> => {
    keys ??= seed().then(async (s) => {
      const raw = new Uint8Array(s);
      return { box: await boxKey(raw), files: await fileKeys(raw) };
    });
    keys.catch(() => {
      keys = null;
    });
    return keys;
  };
  return {
    seal: async (value) => seal((await get()).box, value),
    open: async (sealed) => unseal((await get()).box, sealed),
    sealFile: async (bytes) => sealFile((await get()).files, new Uint8Array(bytes)),
    openFile: async (bytes) => openFile((await get()).files, new Uint8Array(bytes)),
  };
}

/** A box that opens with the first of several that can, and seals with the first. */
export function either(first: BoxApi, ...rest: BoxApi[]): BoxApi {
  const tryAll = async <T>(fn: (b: BoxApi) => Promise<T>): Promise<T> => {
    let err: unknown;
    for (const b of [first, ...rest]) {
      try {
        return await fn(b);
      } catch (e) {
        err = e;
      }
    }
    throw err;
  };
  return {
    seal: (value) => first.seal(value),
    open: (sealed) => tryAll((b) => b.open(sealed)),
    sealFile: (bytes) => first.sealFile(bytes),
    openFile: (bytes) => tryAll((b) => b.openFile(bytes)),
  };
}
