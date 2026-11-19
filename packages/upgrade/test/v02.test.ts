// Reading and verifying V0.2 records against V0.2's own test vectors, and
// records of both versions signed here.

import { readFileSync } from "node:fs";
import { randomSecretKey, secretKeySigner } from "@pol/zu";
import { describe, expect, test } from "vitest";
import { canonicalInception, fingerprint, identityOf, intrinsic, jcs, parse, read, signV2, signV3 } from "../src/v02.ts";

interface Vector {
  name: string;
  text: string;
  verdict: string;
  canonical?: string;
  fingerprint?: string;
  inception?: boolean;
}

const vectors = JSON.parse(readFileSync(new URL("./fixtures/v02-vectors.json", import.meta.url), "utf8")) as {
  records: Vector[];
  numbers: { text: string; canonical: string }[];
};

describe("V0.2's test vectors", () => {
  for (const v of vectors.records) {
    test(v.name, () => {
      const got = read(v.text);
      if (v.verdict !== "ok") {
        expect(got).toBe(v.verdict);
        return;
      }
      if (typeof got === "string") throw new Error(`refused: ${got}`);
      expect(jcs(got.rec.e)).toBe(v.canonical);
      expect(got.id).toBe(v.fingerprint);
      if (v.inception !== undefined) expect(canonicalInception(got.rec.e)).toBe(v.inception);
    });
  }

  test("numbers are written as V0.2 writes them", () => {
    const wrong = vectors.numbers.filter((n) => jcs(parse(n.text)) !== n.canonical);
    expect(wrong).toEqual([]);
  });
});

describe("records signed here", () => {
  const signer = secretKeySigner(randomSecretKey());
  const key = `did:key:${signer.pub}`;
  const id = identityOf(key);
  const entry = { v: 2, type: "notice/post", by: id, key, deps: [], links: ["c".repeat(64)], body: { text: "hi" }, at: 1_700_000_000_000 };

  test("an inception's id is the identity number of its key", async () => {
    const inc = await signV2(signer, { v: 2, type: "id/inception", by: null, key, deps: [], links: [], body: {}, at: 0 });
    const got = read(JSON.stringify(inc));
    if (typeof got === "string") throw new Error(got);
    expect(got.id).toBe(id);
    expect(got.author).toBe(id);
    expect(got.ownKey).toBe(true);
  });

  test("version 2 and version 3 both verify, and say whose key signed", async () => {
    for (const rec of [await signV2(signer, entry), await signV3(signer, { ...entry, v: 3 })]) {
      const got = read(JSON.stringify(rec));
      if (typeof got === "string") throw new Error(got);
      expect(got.author).toBe(id);
      expect(got.ownKey).toBe(true);
    }
  });

  test("a changed body or another key does not verify", async () => {
    const v3 = await signV3(signer, { ...entry, v: 3 });
    expect(intrinsic({ ...v3, e: { ...v3.e, body: { text: "changed" } } })).toBe("signature");
    const other = secretKeySigner(randomSecretKey());
    const forged = await signV2(other, entry);
    expect(intrinsic(forged)).toBe("signature");
    const theirs = await signV2(other, { ...entry, key: `did:key:${other.pub}` });
    const got = read(JSON.stringify(theirs));
    if (typeof got === "string") throw new Error(got);
    expect(got.ownKey).toBe(false);
  });

  test("the id does not depend on the signature", async () => {
    const a = await signV2(signer, entry);
    const b = await signV3(signer, { ...entry, v: 3 });
    expect(fingerprint(a.e)).not.toBe(fingerprint(b.e));
    expect(fingerprint(a.e)).toBe(fingerprint({ ...entry }));
  });
});
