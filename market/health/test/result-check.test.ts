/* checkResult：「永远验不过」和「稍后再试」要分开：前者丢掉，后者才让游标等。
   服务人员手工录入的结果（sig.att，协议 2.1）只用内建的后端附签公钥验。 */

import { ed25519 } from "@noble/curves/ed25519.js";
import { b64u } from "@pol/app-kit/health-account";
import { describe, expect, it } from "vitest";
import { checkResult, type ResultContext } from "../src/client/lib/health/proto/result.ts";
import { bytesOf, sha256 } from "../src/client/lib/sig.ts";

const ME = "a".repeat(64);
const STAFF = "b".repeat(64);
const ISS = "api.example";
const SEED = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const KEY = ed25519.getPublicKey(SEED);
const base = {
  v: 1,
  uid: ME,
  id: "0193a5c2-7e1f-7b3a-9c4d-2f6e8a1b5c91",
  src: "staff:seca",
  at: 1,
  obs: [{ code: "loinc:29463-7", v: 61, u: "kg" }],
};
const ctx = (key: Uint8Array | null = KEY): ResultContext => ({ me: ME, labKeys: [], att: { key, iss: ISS } });
const enc = (o: unknown) => b64u(new TextEncoder().encode(JSON.stringify(o)));
function att(h: string, o: { seed?: Uint8Array; iss?: string; head?: object } = {}): string {
  const head = enc(o.head ?? { alg: "EdDSA", typ: "health-att" });
  const body = enc({ h, staff: STAFF, iss: o.iss ?? ISS, at: 1 });
  return `${head}.${body}.${b64u(ed25519.sign(new TextEncoder().encode(`${head}.${body}`), o.seed ?? SEED))}`;
}

describe("checkResult", () => {
  it("a deeply nested field makes the canonical form blow up: drop, do not throw", async () => {
    const n = 200_000;
    const base2 = JSON.stringify({ ...base, src: "lab:seca", sig: { key: "did:key:zx", s: "AA" } });
    const text = `${base2.slice(0, -1)},"extra":${"[".repeat(n)}1${"]".repeat(n)}}`;
    expect(await checkResult(text, ctx())).toEqual({ ok: false, drop: "parse" });
  });

  it("takes a staff result the backend attested, naming the document's hash; a uid in capitals is still the person's", async () => {
    const h = await sha256(bytesOf(base));
    expect(await checkResult(JSON.stringify({ ...base, sig: { att: att(h) } }), ctx())).toMatchObject({ ok: true, doc: { id: base.id } });
    const up = { ...base, uid: ME.toUpperCase() };
    expect((await checkResult(JSON.stringify({ ...up, sig: { att: att(await sha256(bytesOf(up))) } }), ctx())).ok).toBe(true);
  });

  it("drops an attestation by another key, for another backend, with a key in its header, or for another hash", async () => {
    const h = await sha256(bytesOf(base));
    const other = Uint8Array.from({ length: 32 }, (_, i) => i + 9);
    const doc = (a: string) => JSON.stringify({ ...base, sig: { att: a } });
    expect(await checkResult(doc(att(h, { seed: other })), ctx())).toEqual({ ok: false, drop: "signer" });
    expect(await checkResult(doc(att(h, { iss: "evil.example" })), ctx())).toEqual({ ok: false, drop: "signer" });
    expect(
      await checkResult(
        doc(
          att(h, {
            seed: other,
            head: { alg: "EdDSA", typ: "health-att", jwk: { kty: "OKP", crv: "Ed25519", x: b64u(ed25519.getPublicKey(other)) } },
          }),
        ),
        ctx(),
      ),
    ).toEqual({ ok: false, drop: "signer" });
    expect(await checkResult(doc(att("0".repeat(64))), ctx())).toEqual({ ok: false, drop: "hash" });
  });

  it("the kind of signature must fit the source", async () => {
    const h = await sha256(bytesOf(base));
    expect(await checkResult(JSON.stringify({ ...base, sig: { att: att(h), key: "x" } }), ctx())).toEqual({ ok: false, drop: "sig-kind" });
    expect(await checkResult(JSON.stringify({ ...base, src: "lab:seca", sig: { att: att(h) } }), ctx())).toEqual({
      ok: false,
      drop: "sig-kind",
    });
  });

  it("waits (later) when the app has no attestation key for its backend", async () => {
    const h = await sha256(bytesOf(base));
    expect(await checkResult(JSON.stringify({ ...base, sig: { att: att(h) } }), ctx(null))).toEqual({ ok: false, later: true });
  });
});
