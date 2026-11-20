// What a person sealed for themself in V0.2, opened on their own device (sealed-v02.ts, zumind 0166): V0.2's boxes,
// made here the way V0.2 made them (src/lib/box.js), open with the person's old key and with no one else's; what is
// inside counts only when it verifies.

import { base64urlEncode, randomSecretKey, secretKeySigner, utf8 } from "@pol/zu";
import { expect, test } from "vitest";
import type { Line } from "../src/corpus.ts";
import type { OldIdentity } from "../src/identity.ts";
import { oldBoxKey, openOwn } from "../src/sealed-v02.ts";
import { type Entry, identityOf, signV3 } from "../src/v02.ts";

const T0 = 1_760_000_000_000;

function person() {
  const seed = randomSecretKey();
  const signer = secretKeySigner(seed);
  const id = identityOf(`did:key:${signer.pub}`);
  const old: OldIdentity = { id, privateKey: { type: "seed", seed } } as OldIdentity;
  return { seed, signer, id, old };
}

/** V0.2's box: HKDF-SHA-256 of S (salt sibian-box-1, info the purpose), AES-GCM, base64url(iv) "." base64url(ct). */
async function seal(seed: Uint8Array, purpose: string, value: unknown): Promise<string> {
  const base = await crypto.subtle.importKey("raw", seed.slice(), "HKDF", false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: utf8("sibian-box-1").slice(), info: utf8(purpose).slice() },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt"],
  );
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, utf8(JSON.stringify(value)).slice()));
  return `${base64urlEncode(iv)}.${base64urlEncode(ct)}`;
}

async function line(who: ReturnType<typeof person>, type: string, body: unknown, links: string[], at: number): Promise<Line> {
  const entry: Entry = { v: 3, type, by: who.id, key: `did:key:${who.signer.pub}`, deps: [], links, body, at };
  return { tag: `me:${who.id.slice(0, 16)}`, raw: JSON.stringify(await signV3(who.signer, entry)) };
}

test("the person's own boxes open with their old key: whom they know, the names they gave, the installs, and where they wrote", async () => {
  const me = person();
  const friend = person();
  const know = JSON.parse((await line(me, "link/know", {}, [friend.id], T0)).raw);
  const pet = JSON.parse((await line(me, "name/pet", { name: "老友" }, [friend.id], T0 + 1)).raw);
  const install = JSON.parse((await line(me, "os/install", { app: "events", shell: "sibian-os" }, [], T0 + 2)).raw);
  const index = { v: 1, me: ["hub-a"], polis: ["polis:abc"] };
  const lines = [
    await line(me, "id/sealed", { box: await seal(me.seed, "self", [know, ""]) }, [], T0 + 10),
    await line(me, "id/sealed", { box: await seal(me.seed, "self", [pet, ""]) }, [], T0 + 11),
    await line(me, "id/sealed", { box: await seal(me.seed, "self", [install, ""]) }, [], T0 + 12),
    await line(me, "id/index", { box: await seal(me.seed, "index", { v: 1, me: [], polis: [] }) }, [], T0 + 20),
    await line(me, "id/index", { box: await seal(me.seed, "index", index) }, [], T0 + 21),
  ];
  const got = await openOwn(me.old, lines);
  expect([got.opened, got.failed]).toEqual([5, 0]);
  // Whom they know and the names they gave, as V0.2 kept them; the newest index.
  expect(got.people.map((raw) => JSON.parse(raw).e.type).sort()).toEqual(["link/know", "name/pet"]);
  expect(JSON.parse(got.where as string)).toEqual(index);
  // Every record inside goes on, the installs to the app roster.
  expect(got.inner.map((l) => JSON.parse(l.raw).e.type).sort()).toEqual(["link/know", "name/pet", "os/install"]);
});

test("another person's key opens nothing, a changed box opens nothing, and a record inside that does not verify is left out", async () => {
  const me = person();
  const stranger = person();
  const know = JSON.parse((await line(me, "link/know", {}, [stranger.id], T0)).raw);
  const forged = { ...know, e: { ...know.e, links: ["f".repeat(64)] } };
  const box = await seal(me.seed, "self", [know, ""]);
  const changed = `${box.slice(0, -2)}AA`;
  const lines = [
    await line(me, "id/sealed", { box }, [], T0 + 10),
    await line(me, "id/sealed", { box: changed }, [], T0 + 11),
    await line(me, "id/sealed", { box: await seal(me.seed, "self", [forged, ""]) }, [], T0 + 12),
  ];
  // The stranger holds another key: none of the person's boxes opens, and the person's records are not theirs anyway.
  const theirs = await openOwn(stranger.old, lines);
  expect([theirs.opened, theirs.inner.length]).toEqual([0, 0]);
  const got = await openOwn(me.old, lines);
  expect([got.opened, got.failed]).toEqual([2, 1]);
  expect(got.people).toHaveLength(1);
});

test("a keyring of version 2 opens with the key bytes it kept, and one with neither S nor them opens nothing", async () => {
  const me = person();
  const raw = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "HKDF", hash: "SHA-256", salt: utf8("sibian-box-1").slice(), info: utf8("self").slice() },
      await crypto.subtle.importKey("raw", me.seed.slice(), "HKDF", false, ["deriveBits"]),
      256,
    ),
  );
  const v2 = { id: me.id, v: 2, legacy: { self: { box: raw } } } as unknown as OldIdentity;
  expect(await oldBoxKey(v2, "self")).toBeDefined();
  expect(await oldBoxKey({ id: me.id, v: 2 } as OldIdentity, "self")).toBeUndefined();
  const know = JSON.parse((await line(me, "link/know", {}, ["a".repeat(64)], T0)).raw);
  const got = await openOwn(v2, [await line(me, "id/sealed", { box: await seal(me.seed, "self", [know, ""]) }, [], T0 + 10)]);
  expect(got.opened).toBe(1);
});

test("their own records on their own tag, and the archive items they kept private, are kept for them alone", async () => {
  const me = person();
  const rkeys = await line(me, "id/rkeys", { hashes: ["a".repeat(64)] }, [], T0);
  const note = { ...(await line(me, "arc/block", { kind: "text", title: "只给自己", private: true }, [], T0 + 1)), tag: "polis:abc" };
  const open = { ...(await line(me, "arc/block", { kind: "text", title: "公开的" }, [], T0 + 2)), tag: "polis:abc" };
  const got = await openOwn(me.old, [rkeys, note, open]);
  expect(got.own.map((raw) => JSON.parse(raw).e.type).sort()).toEqual(["arc/block", "id/rkeys"]);
  expect(got.own.some((raw) => JSON.parse(raw).e.body.title === "公开的")).toBe(false);
});
