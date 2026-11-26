// Sealing and opening Pod-attached `ctx.data` spaces (`personal`, excluding standalone `health`)
// inside a DASL `.car` archive or `.zu/local/*.seal`.
//
// Default mode ("self"): sealed with the person's own `self-key` via `ctx.keys.sealOwn`,
// bound to `pol/vault/space\n<did>\n<space>`, so any device holding the person's Zu
// signing key restores personal spaces with zero password prompt.
// Optional mode ("passphrase"): PBKDF2-HMAC-SHA256 (210,000 iterations) + AES-GCM-256,
// bound to `pol/vault/pass\n<space>`, allowing recovery even after key rotation.

import type { DataItem } from "@pol/device";
import { decode, encode, isValueMap, utf8, type ValueMap } from "@pol/zu";

const PBKDF2_ITERATIONS = 210_000;
const ISOLATED_EXTERNAL_SPACES: ReadonlySet<string> = new Set(["health"]);

export function isPodAttachedSpace(space: string): boolean {
  return space !== "" && !ISOLATED_EXTERNAL_SPACES.has(space);
}

export interface SealedSpaceBox {
  readonly space: string;
  readonly count: number;
  readonly box: Uint8Array;
}

export interface SealedSpacesBundle {
  readonly mode: "self" | "passphrase";
  readonly salt?: Uint8Array;
  readonly boxes: readonly SealedSpaceBox[];
}

export interface SelfSealer {
  readonly did: string;
  seal(plain: Uint8Array, bound: Uint8Array): Promise<Uint8Array>;
  open(sealed: Uint8Array, bound: Uint8Array): Promise<Uint8Array | undefined>;
}

function selfBound(did: string, space: string): Uint8Array<ArrayBuffer> {
  return utf8(`pol/vault/space\n${did}\n${space}`).slice();
}

function legacySelfBound(did: string, space: string): Uint8Array<ArrayBuffer> {
  return utf8(`pol/pod/space\n${did}\n${space}`).slice();
}

function passBound(space: string): Uint8Array<ArrayBuffer> {
  return utf8(`pol/vault/pass\n${space}`).slice();
}

function legacyPassBound(space: string): Uint8Array<ArrayBuffer> {
  return utf8(`pol/pod/pass\n${space}`).slice();
}

async function derivePassphraseKey(passphrase: string, salt: Uint8Array): Promise<CryptoKey> {
  const baseKey = await crypto.subtle.importKey("raw", utf8(passphrase).slice(), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: salt.slice(), iterations: PBKDF2_ITERATIONS, hash: "SHA-256" },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

function encodeItems(items: readonly DataItem[]): Uint8Array {
  return encode({
    v: 1,
    items: items.map((item) => ({ type: item.type, key: item.key, value: item.value })),
  });
}

function decodeItems(plain: Uint8Array): DataItem[] {
  const parsed = decode(plain);
  if (!isValueMap(parsed) || !Array.isArray(parsed.items)) {
    throw new Error("本机数据包格式损坏。");
  }
  const out: DataItem[] = [];
  for (const entry of parsed.items) {
    if (!isValueMap(entry)) continue;
    if (typeof entry.type === "string" && typeof entry.key === "string" && isValueMap(entry.value)) {
      out.push({ type: entry.type, key: entry.key, value: entry.value });
    }
  }
  return out;
}

export async function sealSpaces(
  spaces: readonly { readonly space: string; readonly items: readonly DataItem[] }[],
  options: { readonly passphrase?: string; readonly self?: SelfSealer },
): Promise<SealedSpacesBundle | undefined> {
  const nonEmpty = spaces.filter((s) => isPodAttachedSpace(s.space) && s.items.length > 0);
  if (nonEmpty.length === 0) return undefined;

  const pass = options.passphrase?.trim() ?? "";
  if (pass !== "") {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const key = await derivePassphraseKey(pass, salt);
    const boxes: SealedSpaceBox[] = [];
    for (const { space, items } of nonEmpty) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: passBound(space) }, key, encodeItems(items).slice());
      const packed = new Uint8Array(12 + ct.byteLength);
      packed.set(iv, 0);
      packed.set(new Uint8Array(ct), 12);
      boxes.push({ space, count: items.length, box: packed });
    }
    return { mode: "passphrase", salt, boxes };
  }

  if (!options.self) return undefined;
  const boxes: SealedSpaceBox[] = [];
  for (const { space, items } of nonEmpty) {
    const box = await options.self.seal(encodeItems(items), selfBound(options.self.did, space));
    boxes.push({ space, count: items.length, box });
  }
  return { mode: "self", boxes };
}

export async function openSpaces(
  bundle: SealedSpacesBundle,
  options: { readonly passphrase?: string; readonly self?: SelfSealer; readonly exporterDid: string },
): Promise<
  | { readonly ok: true; readonly spaces: readonly { readonly space: string; readonly items: readonly DataItem[] }[] }
  | { readonly ok: false; readonly needsPassphrase: boolean; readonly why: string }
> {
  const boxes = bundle.boxes.filter((b) => isPodAttachedSpace(b.space));
  if (boxes.length === 0) return { ok: true, spaces: [] };

  if (bundle.mode === "passphrase") {
    const pass = options.passphrase?.trim() ?? "";
    if (pass === "") {
      return { ok: false, needsPassphrase: true, why: "此归档包含口令加密的本机数据，请输入口令以恢复。" };
    }
    if (!(bundle.salt instanceof Uint8Array) || bundle.salt.length < 8) {
      return { ok: false, needsPassphrase: false, why: "本机数据包的口令盐值缺失。" };
    }
    const key = await derivePassphraseKey(pass, bundle.salt);
    const opened: { space: string; items: DataItem[] }[] = [];
    for (const entry of boxes) {
      if (entry.box.length < 13) return { ok: false, needsPassphrase: false, why: "本机数据密文长度无效。" };
      const iv = entry.box.subarray(0, 12);
      const ct = entry.box.subarray(12);
      try {
        const plain = await crypto.subtle.decrypt(
          { name: "AES-GCM", iv: iv.slice(), additionalData: passBound(entry.space) },
          key,
          ct.slice(),
        );
        opened.push({ space: entry.space, items: decodeItems(new Uint8Array(plain)) });
      } catch {
        try {
          const plain = await crypto.subtle.decrypt(
            { name: "AES-GCM", iv: iv.slice(), additionalData: legacyPassBound(entry.space) },
            key,
            ct.slice(),
          );
          opened.push({ space: entry.space, items: decodeItems(new Uint8Array(plain)) });
        } catch {
          return { ok: false, needsPassphrase: true, why: "本机数据解密口令不正确。" };
        }
      }
    }
    return { ok: true, spaces: opened };
  }

  if (!options.self) {
    return { ok: false, needsPassphrase: false, why: "当前设备未打开身份密钥，暂无法解开 self-key 封装的本机数据。" };
  }
  const candidateDids = [...new Set([options.self.did, options.exporterDid].filter((d) => d !== ""))];
  const opened: { space: string; items: DataItem[] }[] = [];
  for (const entry of boxes) {
    let plain: Uint8Array | undefined;
    for (const did of candidateDids) {
      plain =
        (await options.self.open(entry.box, selfBound(did, entry.space))) ??
        (await options.self.open(entry.box, legacySelfBound(did, entry.space)));
      if (plain) break;
    }
    if (!plain) {
      return { ok: false, needsPassphrase: false, why: `无法用当前身份密钥解开本机空间「${entry.space}」（可能由其他身份钥匙封装）。` };
    }
    opened.push({ space: entry.space, items: decodeItems(plain) });
  }
  return { ok: true, spaces: opened };
}

export function spacesToValue(bundle: SealedSpacesBundle): ValueMap {
  return {
    mode: bundle.mode,
    ...(bundle.salt ? { salt: bundle.salt } : {}),
    boxes: bundle.boxes.filter((b) => isPodAttachedSpace(b.space)).map((b) => ({ space: b.space, count: b.count, box: b.box })),
  };
}

export function valueToSpaces(value: unknown): SealedSpacesBundle | undefined {
  if (!isValueMap(value)) return undefined;
  if (value.mode !== "self" && value.mode !== "passphrase") return undefined;
  if (!Array.isArray(value.boxes)) return undefined;
  const boxes: SealedSpaceBox[] = [];
  for (const item of value.boxes) {
    if (!isValueMap(item)) continue;
    if (
      typeof item.space === "string" &&
      isPodAttachedSpace(item.space) &&
      (typeof item.count === "number" || typeof item.count === "bigint") &&
      item.box instanceof Uint8Array
    ) {
      boxes.push({ space: item.space, count: Number(item.count), box: item.box });
    }
  }
  return {
    mode: value.mode,
    ...(value.salt instanceof Uint8Array ? { salt: value.salt } : {}),
    boxes,
  };
}
