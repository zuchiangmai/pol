import { base64urlDecode, utf8, type ValueMap } from "@pol/zu";
import { collect, type Line, withheld } from "./corpus.ts";
import { type OldIdentity, seedOf } from "./identity.ts";

/** What opening gave. */
export interface OpenedOwn {
  /** The records inside the person's id/sealed, as lines to read like any other. */
  readonly inner: readonly Line[];
  /** The records of whom they know and the names they gave, as V0.2 kept them (JSON). */
  readonly people: readonly string[];
  /** Their own records V0.2 showed to them alone, besides the sealed ones (JSON). */
  readonly own: readonly string[];
  /** How many boxes opened, and how many did not (sealed by another key, or changed). */
  readonly opened: number;
  readonly failed: number;
}

const SALT = utf8("sibian-box-1");
const PEOPLE = new Set(["link/know", "link/forget", "name/pet", "id/profile", "site/card"]);

/** The AES-GCM key V0.2 sealed with for `purpose`; undefined when this identity holds neither S nor the key's bytes. */
export async function oldBoxKey(old: OldIdentity, purpose: string): Promise<CryptoKey | undefined> {
  const legacy = (old as { legacy?: Record<string, { box?: unknown }> }).legacy?.[purpose]?.box;
  if (legacy instanceof Uint8Array) {
    return crypto.subtle.importKey("raw", legacy.slice(), { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
  }
  if (old.v === 2 || old.privateKey === undefined) return undefined;
  const seed = await seedOf(old.privateKey);
  const base = await crypto.subtle.importKey("raw", seed.slice(), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: SALT.slice(), info: utf8(purpose).slice() },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["decrypt"],
  );
}

async function unsealV02(key: CryptoKey, box: unknown): Promise<unknown> {
  const [iv, ct] = typeof box === "string" ? box.split(".") : [];
  if (!iv || !ct) return undefined;
  try {
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: base64urlDecode(iv).slice() }, key, base64urlDecode(ct).slice());
    const parsed: unknown = JSON.parse(new TextDecoder().decode(plain));
    return parsed;
  } catch {
    return undefined;
  }
}

/** Opens what the person sealed for themself among `lines` (their own records only, their signatures checked). */
export async function openOwn(old: OldIdentity, lines: readonly Line[]): Promise<OpenedOwn> {
  const corpus = collect(lines);
  const own = [...corpus.records.values()].filter((r) => r.author === old.id);
  const held = withheld(corpus);
  const alone = own
    .filter((r) => r.rec.e.type !== "id/sealed" && r.rec.e.type !== "id/index" && !r.rec.e.type.startsWith("os/"))
    .filter((r) => held.get(r.id) === "self" || held.get(r.id) === "private")
    .map((r) => r.raw);
  const sealed = own.filter((r) => r.rec.e.type === "id/sealed");
  let opened = 0;
  let failed = 0;
  const inner: Line[] = [];
  const self = sealed.length > 0 ? await oldBoxKey(old, "self") : undefined;
  for (const r of sealed) {
    const got = self ? await unsealV02(self, (r.rec.e.body as ValueMap | undefined)?.box) : undefined;
    if (!Array.isArray(got)) {
      failed++;
      continue;
    }
    opened++;
    for (const x of got) if (x !== null && typeof x === "object" && !Array.isArray(x)) inner.push({ tag: "", raw: JSON.stringify(x) });
  }
  const checked = [...collect(inner).records.values()];
  const people = checked.filter((r) => PEOPLE.has(r.rec.e.type)).map((r) => r.raw);
  return { inner: checked.map((r) => ({ tag: "", raw: r.raw })), people, own: alone, opened, failed };
}
