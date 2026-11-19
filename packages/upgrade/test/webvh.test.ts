// People who moved to did:webvh in V0.2 (its keyring of version 2), on data
// V0.2's own code made (fixtures/v02-city): their logs verify entry by entry
// as V0.2 verifies them, the key their device signs with now is theirs, a key
// they rotated away is not, and a log that was changed, or lost its
// witness's proofs, gives no key at all.

import type { Header } from "@pol/zu";
import { describe, expect, test } from "vitest";
import { collect } from "../src/corpus.ts";
import { keysOf as deviceKeys } from "../src/device.ts";
import { readDidFiles } from "../src/host.ts";
import { DID_TYPE, didLogs, FROM_TYPE, fromBody, keyCheckOf, readFrom, successorStatement } from "../src/records.ts";
import { read } from "../src/v02.ts";
import { type Candidate, canonicalOf, keysOf, verifyLog } from "../src/webvh.ts";
import { FIXTURE, keyrings, lines, oldIdentityOf, people, signerOf } from "./v02city.ts";

const corpus = collect(lines());
const files = readDidFiles(`${FIXTURE}/KEEP`);
const logs = didLogs(corpus, files);
const check = keyCheckOf(logs);
const NEW_DID = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";

/** A v02/from as a person's device signs it, with the key their keyring keeps. */
async function linkOf(role: "webvh-a" | "webvh-b" | "webvh-b-before-rotation" | "resident-a") {
  const id = keyrings[role].id;
  const body = fromBody(id, await successorStatement(signerOf(role), id, NEW_DID, Date.now()));
  return readFrom({ type: FROM_TYPE, by: NEW_DID, key: id } as Header, body, check);
}

describe("V0.2's did:webvh logs", () => {
  test("each migrated person's canonical log verifies, and is the DID their keyring names", () => {
    for (const role of ["webvh-a", "webvh-b"] as const) {
      const canon = canonicalOf(logs.get(people[role]) ?? [], people[role]);
      if (typeof canon === "string") throw new Error(`${role}: ${canon}`);
      expect(canon.did).toBe(keyrings[role].webvh);
      expect(keysOf(canon.versions).has(String(keyrings[role].sign?.did).slice("did:key:".length))).toBe(true);
    }
    // webvh-b's log has the rotation: one entry more, and K₁ is out of it.
    const b = canonicalOf(logs.get(people["webvh-b"]) ?? [], people["webvh-b"]);
    if (typeof b === "string") throw new Error(b);
    expect(b.versions).toHaveLength(4);
    expect(keysOf(b.versions).has(String(keyrings["webvh-b-before-rotation"].sign?.did).slice(8))).toBe(false);
  });

  test("people who never moved have no log, and their inception key is theirs", () => {
    expect(logs.has(people["resident-a"])).toBe(false);
    for (const r of corpus.records.values()) {
      if (r.author === people["resident-a"]) expect(check(people["resident-a"], r.rec.e.key)).toEqual({ ok: true, check: "inception" });
    }
  });

  test("every key a migrated person signed V0.2 records with is judged as V0.2 judges it now", () => {
    const verdicts = new Map<string, string>();
    for (const r of corpus.records.values()) {
      if (r.author !== people["webvh-b"]) continue;
      const v = check(people["webvh-b"], r.rec.e.key);
      verdicts.set(r.rec.e.key, v.ok ? v.check : v.code);
    }
    expect(verdicts.get(keyrings["webvh-b"].sign?.did as string)).toBe("did");
    expect(verdicts.get(keyrings["webvh-b-before-rotation"].sign?.did as string)).toBe("key-not-current");
    expect([...verdicts.values()].sort()).toEqual(["did", "inception", "key-not-current"]);
  });

  test("their version 3 records, signed under did:webvh, verify by V0.2's rules and archive", () => {
    const signed = [...corpus.records.values()].filter((r) =>
      String((r.rec.proof?.[0] as { verificationMethod?: unknown } | undefined)?.verificationMethod).startsWith("did:webvh:"),
    );
    expect(signed.length).toBeGreaterThanOrEqual(10);
    expect(new Set(signed.map((r) => r.author))).toEqual(new Set([people["webvh-a"], people["webvh-b"]]));
    for (const r of signed) expect(typeof read(r.raw)).toBe("object");
  });
});

describe("a log is evidence only when it holds", () => {
  const b = people["webvh-b"];
  const key = keyrings["webvh-b"].sign?.did as string;
  const theirs = (): Candidate[] => logs.get(b) ?? [];
  const judge = (cands: readonly Candidate[]) => keyCheckOf(new Map([[b, cands]]))(b, key);

  test("as kept, the current key holds", () => {
    expect(judge(theirs())).toEqual({ ok: true, check: "did" });
  });

  test("an entry changed after it was signed: the log stops before it, and no key past it holds", () => {
    const changed = theirs().map((c) => {
      const log = structuredClone(c.log) as { state: { service?: unknown[] } }[];
      const last = log.at(-1);
      if (last) last.state.service = [];
      return { ...c, log };
    });
    expect(judge(changed)).toMatchObject({ ok: false });
    const res = verifyLog(changed[0]?.log, changed[0]?.witness);
    expect(res.bad?.message).toMatch(/signature|hash/);
  });

  test("without the witness's proofs the migration entry does not hold, so pre-rotation was never armed", () => {
    expect(judge(theirs().map((c) => ({ ...c, witness: [] })))).toEqual({ ok: false, code: "did-log-invalid" });
  });

  test("a witness proof that was changed does not count", () => {
    const forged = theirs().map((c) => ({
      ...c,
      witness: (c.witness as { versionId: string; proof: { proofValue: string }[] }[]).map((w) => ({
        ...w,
        proof: w.proof.map((p) => ({ ...p, proofValue: `${p.proofValue.slice(0, -2)}11` })),
      })),
    }));
    expect(judge(forged)).toEqual({ ok: false, code: "did-log-invalid" });
  });

  test("someone else's log does not speak for this identity", () => {
    expect(keyCheckOf(new Map([[b, logs.get(people["webvh-a"]) ?? []]]))(b, key)).toEqual({ ok: false, code: "did-log-invalid" });
  });

  test("an id/did carrying the log must be signed by a key the log knows", () => {
    const stranger = "did:key:z6MkhaXgBZDvotDkL5257faiztiGiC2QtKLGpbnnEGta2doK";
    expect(judge(theirs().map((c) => ({ ...c, signedBy: stranger })))).toEqual({ ok: false, code: "did-log-invalid" });
  });

  test("the witness proofs V0.2 kept in KEEP/did are read, and are enough on their own", () => {
    expect(files.witness.size).toBe(2);
    const fromFiles = theirs().map((c) => ({
      ...c,
      witness: files.witness.get((c.log as { parameters: { scid: string } }[])[0]?.parameters.scid as string),
    }));
    expect(judge(fromFiles)).toEqual({ ok: true, check: "did" });
  });
});

describe("the two-way link of a person on did:webvh", () => {
  test("their device's key now links them; a device left behind on the rotated key does not", async () => {
    expect(await linkOf("webvh-a")).toMatchObject({ ok: true, check: "did" });
    expect(await linkOf("webvh-b")).toMatchObject({ ok: true, check: "did" });
    expect(await linkOf("webvh-b-before-rotation")).toMatchObject({ ok: false, code: "key-not-current" });
    expect(await linkOf("resident-a")).toMatchObject({ ok: true, check: "inception" });
  });

  test("the device reads the keyring V0.2 left: the statement key is the signing key it keeps", async () => {
    const old = await oldIdentityOf("webvh-b");
    const { statement, zuSeed } = await deviceKeys(old);
    expect(`did:key:${statement.pub}`).toBe(keyrings["webvh-b"].sign?.did);
    expect(zuSeed).toEqual(new Uint8Array(await crypto.subtle.exportKey("pkcs8", old.sign?.privateKey as CryptoKey)).slice(-32));
  });

  test("the evidence travels with V0.2's records: id/did records by each migrated person, on public tags too", () => {
    const dids = [...corpus.records.values()].filter((r) => r.rec.e.type === DID_TYPE);
    expect(new Set(dids.map((r) => r.author))).toEqual(new Set([people["webvh-a"], people["webvh-b"]]));
    expect(dids.some((r) => r.tags.some((t) => !t.startsWith("me:")))).toBe(true);
  });
});
