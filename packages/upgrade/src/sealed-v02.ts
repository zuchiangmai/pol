// What a person sealed for themself in V0.2, opened on their own device as
// they upgrade (zumind 0166). Only the person's device can: the keys come
// from their V0.2 key, which the city never had.
//
// V0.2 sealed two kinds, each signed by the person and kept on their own tag
// (sibian-os src/lib/box.js, src/services/relay):
//   id/sealed   { box }: one record of theirs, sealed one at a time: whom they
//               know (link/know, link/forget, with that person's card), the
//               names they gave people (name/pet), and what they installed,
//               turned off and agreed to (os/*). Purpose "self".
//   id/index    { box }: where they had written (their cities and events),
//               sealed whole again on every change. Purpose "index".
// A box is base64url(iv) "." base64url(AES-GCM ciphertext) of the JSON; its
// key is HKDF-SHA-256 of the person's V0.2 secret S, salt "sibian-box-1",
// info the purpose (keyring version 1 holds S; version 2 keeps these keys'
// bytes as `legacy[purpose].box`).
//
// What comes out is kept in the person's own sealed records (me/box,
// packages/device sealed.ts), each slot a list of what V0.2 had, so nothing is
// lost and nobody else can read it:
//   v02/people  the V0.2 records of whom they know and the names they gave,
//               as V0.2 kept them, with the cards sealed beside them
//   v02/where   the newest index, as V0.2 kept it
//   v02/own     the rest of what V0.2 showed to them alone: their own
//               records on their own tag (their did:webvh log, inception,
//               backup key fingerprints, profile there) and the archive items
//               they kept private, as V0.2 kept them
// The installs inside go on to the app roster (apps.ts carry), as the ones the
// person's browser kept do.

import { base64urlDecode, utf8, type ValueMap } from "@pol/zu";
import { collect, type Line, withheld } from "./corpus.ts";
import { type OldIdentity, seedOf } from "./identity.ts";

/** What opening gave. */
export interface OpenedOwn {
  /** The records inside the person's id/sealed, as lines to read like any other. */
  readonly inner: readonly Line[];
  /** The records of whom they know and the names they gave, as V0.2 kept them (JSON). */
  readonly people: readonly string[];
  /** The newest index, as V0.2 kept it (JSON); undefined when there was none to open. */
  readonly where: string | undefined;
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

/** What a V0.2 box holds; undefined when this key did not seal it, or it changed. */
export async function unsealV02(key: CryptoKey, box: unknown): Promise<unknown> {
  const [iv, ct] = typeof box === "string" ? box.split(".") : [];
  if (!iv || !ct) return undefined;
  try {
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: base64urlDecode(iv).slice() }, key, base64urlDecode(ct).slice());
    return JSON.parse(new TextDecoder().decode(plain)) as unknown;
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
  const indexes = own.filter((r) => r.rec.e.type === "id/index").sort((a, b) => b.rec.e.at - a.rec.e.at);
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
    // V0.2's sealOne: the records, then a string that only pads the box.
    for (const x of got) if (x !== null && typeof x === "object" && !Array.isArray(x)) inner.push({ tag: "", raw: JSON.stringify(x) });
  }
  // Only records that verify count, as everywhere in the upgrade: a box holds what its sealer put in it.
  const checked = [...collect(inner).records.values()];
  const people = checked.filter((r) => PEOPLE.has(r.rec.e.type)).map((r) => r.raw);
  let where: string | undefined;
  const index = indexes.length > 0 ? await oldBoxKey(old, "index") : undefined;
  for (const r of indexes) {
    const got = index ? await unsealV02(index, (r.rec.e.body as ValueMap | undefined)?.box) : undefined;
    if (got === undefined) {
      failed++;
      continue;
    }
    opened++;
    where ??= JSON.stringify(got);
  }
  return { inner: checked.map((r) => ({ tag: "", raw: r.raw })), people, where, own: alone, opened, failed };
}
