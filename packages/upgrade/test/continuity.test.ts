import type { Layer } from "@pol/boot";
import { bundle } from "@pol/bundle-device";
import type { HeldRecord } from "@pol/device";
import { Cid, DRISL, didOfGenesis, encode, type Header, type PlcOperation, secretKeySigner, toHex, utf8 } from "@pol/zu";
import { expect, test } from "vitest";
import {
  type CarryResult,
  type ContinueEnv,
  choose,
  claimsOf,
  continueOld,
  type Found,
  type Held,
  resolveOld,
  zuPubOf,
} from "../src/continuity.ts";
import { type OldIdentity, TABLE_TYPE, WRITES } from "../src/device.ts";
import { FROM_TYPE } from "../src/records.ts";
import { identityOf } from "../src/v02.ts";

const SEED = new Uint8Array(32).fill(7);
const OLD_ID = "a".repeat(64);
const v2: OldIdentity = { id: OLD_ID, v: 2, sign: { privateKey: { type: "seed", seed: SEED } } };
const PUB = secretKeySigner(SEED).pub;
const OTHER = secretKeySigner(new Uint8Array(32).fill(9)).pub;

function link(by: string, at: number, pub = PUB, key = OLD_ID): HeldRecord {
  const header = { $type: "record", v: 1, by, to: "did:zu:city", type: FROM_TYPE, key, at, prev: [], body: null, pub } as unknown as Header;
  return { cid: Cid.of(DRISL, utf8(`${by}${at}`)), header, body: undefined };
}

const nothing: Found = { verified: [], reached: true, claims: [] };

test("the earliest checked link with this key decides, even with no network", () => {
  const found: Found = {
    verified: [link("did:zu:later", 20), link("did:zu:first", 10), link("did:zu:other", 1, OTHER)],
    reached: false,
    claims: [],
  };
  expect(choose(OLD_ID, PUB, found)).toEqual({ kind: "same", did: "did:zu:first" });
});

test("with no answer from the city nothing is made; a link the host names but this device has not checked waits too", () => {
  expect(choose(OLD_ID, PUB, { verified: [], reached: false, claims: [] })).toEqual({ kind: "wait", why: "offline" });
  expect(choose(OLD_ID, PUB, { verified: [], reached: true, claims: ["did:zu:x"] })).toEqual({ kind: "wait", why: "unchecked" });
  expect(choose(OLD_ID, PUB, nothing)).toEqual({ kind: "new" });
  expect(
    choose(OLD_ID, PUB, { verified: [link("did:zu:y", 1, PUB, "b".repeat(64)), link("did:zu:z", 1, OTHER)], reached: true, claims: [] }),
  ).toEqual({
    kind: "new",
  });
});

test("an old identity the city links to a DID of another key is taken: nothing is made, on any device", () => {
  expect(choose(OLD_ID, PUB, { ...nothing, linked: { did: "did:zu:theirs", key: OTHER } })).toEqual({
    kind: "taken",
    did: "did:zu:theirs",
  });
  expect(
    choose(OLD_ID, PUB, { verified: [link("did:zu:mine", 5)], reached: true, claims: [], linked: { did: "did:zu:mine", key: PUB } }),
  ).toEqual({ kind: "same", did: "did:zu:mine" });
  expect(choose(OLD_ID, PUB, { ...nothing, linked: { did: "did:zu:mine", key: PUB } })).toEqual({ kind: "wait", why: "unchecked" });
  expect(choose(OLD_ID, PUB, { ...nothing, linked: { did: "did:zu:theirs" } })).toEqual({ kind: "taken", did: "did:zu:theirs" });
  expect(choose(OLD_ID, PUB, { verified: [], reached: true, claims: ["did:zu:mine"], linked: { did: "did:zu:mine" } })).toEqual({
    kind: "wait",
    why: "unchecked",
  });
  expect(choose(OLD_ID, PUB, { verified: [], reached: false, claims: [], linked: { did: "did:zu:theirs", key: OTHER } })).toEqual({
    kind: "wait",
    why: "offline",
  });
});

test("the host's answer is read for links of this identity with this key, and its cursor", () => {
  const header = (by: string, key: string, pub: string) => ({ $type: "record", by, type: FROM_TYPE, key, pub });
  const answer = encode({
    recs: [
      header("did:zu:a", OLD_ID, PUB),
      header("did:zu:a", OLD_ID, PUB),
      header("did:zu:b", OLD_ID, OTHER),
      header("did:zu:c", "c".repeat(64), PUB),
    ],
    next: "page-2",
  });
  expect(claimsOf(answer, OLD_ID, PUB)).toEqual({ claims: ["did:zu:a"], next: "page-2" });
  expect(claimsOf(encode({ recs: [] }), OLD_ID, PUB)).toEqual({ claims: [], next: undefined });
  expect(() => claimsOf(encode({ nope: 1 }), OLD_ID, PUB)).toThrow();
});

function env(found: Found, current = true): ContinueEnv & { submitted: string[]; kept: Held[]; carried: OldIdentity[] } {
  const submitted: string[] = [];
  const kept: Held[] = [];
  const carried: OldIdentity[] = [];
  return {
    submitted,
    kept,
    carried,
    find: async () => found,
    submit: async (did: string, op: PlcOperation) => {
      expect(didOfGenesis(op)).toBe(did);
      submitted.push(did);
    },
    isCurrentKey: async () => current,
    keep: async (held: Held) => {
      kept.push(held);
    },
    carry: async (old: OldIdentity): Promise<CarryResult> => {
      carried.push(old);
      return { written: 3, same: 1, waiting: 2 };
    },
  };
}

test("a new did:zu is made only when the city has none: its genesis goes to the directory before the keys are kept", async () => {
  const e = env(nothing);
  const out = await continueOld(v2, e);
  expect(out).toMatchObject({ state: "done", made: true, carried: { written: 3, same: 1, waiting: 2 } });
  expect(e.submitted).toHaveLength(1);
  expect(e.kept[0]?.did).toBe(e.submitted[0]);
  expect(toHex(e.kept[0]?.secret ?? new Uint8Array())).toBe(toHex(SEED));
  expect(e.kept[0]?.rotation?.curve).toBe("p256");
  expect(e.carried).toEqual([v2]);
});

test("another device's DID for the same key is taken again, with no new genesis and no recovery key here", async () => {
  const e = env({ verified: [link("did:zu:first", 10)], reached: true, claims: ["did:zu:first"] });
  expect(await continueOld(v2, e)).toMatchObject({ state: "done", did: "did:zu:first", made: false });
  expect(e.submitted).toEqual([]);
  expect(e.kept).toEqual([{ did: "did:zu:first", secret: SEED }]);
});

test("a DID whose key was rotated elsewhere is not taken; with no answer from the city nothing is kept", async () => {
  const moved = env({ verified: [link("did:zu:first", 10)], reached: true, claims: [] }, false);
  expect(await continueOld(v2, moved)).toEqual({ state: "moved", did: "did:zu:first" });
  expect(moved.kept).toEqual([]);
  const offline = env({ verified: [], reached: false, claims: [] });
  expect(await continueOld(v2, offline)).toEqual({ state: "wait", why: "offline" });
  expect(offline.submitted).toEqual([]);
  expect(offline.kept).toEqual([]);
});

test("an old identity taken by another key's DID: no genesis, no keys kept, nothing carried", async () => {
  const e = env({ ...nothing, linked: { did: "did:zu:theirs", key: OTHER } });
  expect(await continueOld(v2, e)).toEqual({ state: "taken", did: "did:zu:theirs" });
  expect(e.submitted).toEqual([]);
  expect(e.kept).toEqual([]);
  expect(e.carried).toEqual([]);
});

test("records that cannot be carried over now leave the identity kept and say why", async () => {
  const e = env(nothing);
  e.carry = async () => {
    throw new Error("no roster");
  };
  expect(await continueOld(v2, e)).toMatchObject({ state: "done", made: true, carryError: "no roster" });
  expect(e.kept).toHaveLength(1);
});

test("a keyring of version 1 signs in Zu with K1 derived from its recovery secret, never with the secret itself", async () => {
  const v1: OldIdentity = { id: identityOf(`did:key:${PUB}`), privateKey: { type: "seed", seed: SEED } };
  const pub = await zuPubOf(v1);
  expect(pub).not.toBe(PUB);
  const e = env(nothing);
  await continueOld(v1, e);
  expect(secretKeySigner(e.kept[0]?.secret ?? new Uint8Array()).pub).toBe(pub);
});

test("the device bundle's upgrade row is granted exactly the types the upgrade writes, and its own table on the device", () => {
  const rows = (bundle as Layer).patches.flatMap((p) => (p.op === "insert" ? [p.row] : []));
  expect(rows.find((r) => r.id === "upgrade")?.intercept).toEqual({
    keys: { types: [...WRITES] },
    data: { read: [TABLE_TYPE], write: [TABLE_TYPE] },
  });
});

test("resolveOld distinguishes live same-key restore, rotated or taken already-upgraded identities, un-upgraded keys, and offline waits without submitting genesis", async () => {
  await expect(
    resolveOld(v2, {
      find: async () => ({ verified: [link("did:zu:mine", 10)], reached: true, claims: ["did:zu:mine"] }),
      isCurrentKey: async (did, pub) => did === "did:zu:mine" && pub === PUB,
    }),
  ).resolves.toEqual({ state: "restore", did: "did:zu:mine", secret: SEED });

  await expect(
    resolveOld(v2, {
      find: async () => ({ verified: [link("did:zu:mine", 10)], reached: true, claims: ["did:zu:mine"] }),
      isCurrentKey: async () => false,
    }),
  ).resolves.toEqual({ state: "upgraded", did: "did:zu:mine" });

  await expect(
    resolveOld(v2, {
      find: async () => ({ ...nothing, linked: { did: "did:zu:theirs", key: OTHER } }),
      isCurrentKey: async () => true,
    }),
  ).resolves.toEqual({ state: "upgraded", did: "did:zu:theirs" });

  await expect(
    resolveOld(v2, {
      find: async () => nothing,
      isCurrentKey: async () => true,
    }),
  ).resolves.toEqual({ state: "unupgraded" });

  await expect(
    resolveOld(v2, {
      find: async () => ({ verified: [], reached: false, claims: [] }),
      isCurrentKey: async () => true,
    }),
  ).resolves.toEqual({ state: "unknown" });
});
