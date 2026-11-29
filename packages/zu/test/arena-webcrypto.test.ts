import { describe, expect, test } from "vitest";
import {
  bodyCid,
  equalBytes,
  fromHex,
  fromMultikey,
  generateWebCryptoSigner,
  importWebCryptoSigner,
  recordCid,
  secretKeySigner,
  signRecord,
  verify,
  verifyRecord,
} from "../src/index.ts";

const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const ALICE = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const RFC8032_SEED = fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60");

async function expectInvalidAccessError(promise: Promise<unknown>): Promise<void> {
  let caught: unknown;
  try {
    await promise;
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(DOMException);
  expect(["InvalidAccessError", "InvalidAccessException"]).toContain((caught as DOMException).name);
  expect((caught as DOMException).message).toMatch(/not extractable/i);
}

describe("WebCrypto non-extractable Ed25519 signing keys (Route A)", () => {
  test("generates non-extractable Ed25519 CryptoKey and signs/verifies real Zu records", async () => {
    const { signer, privateKey, publicKey } = await generateWebCryptoSigner();
    expect(privateKey.extractable).toBe(false);
    expect(privateKey.usages).toEqual(["sign"]);
    expect(publicKey.extractable).toBe(true);

    const body = { title: "Pure dsh Townhall", tags: ["arena", "webcrypto"] };
    const header = await signRecord(
      {
        by: ALICE,
        to: CITY,
        type: "ev/event",
        key: "ev-1",
        at: 1_764_000_000_000,
        body: bodyCid(body),
      },
      signer,
    );

    expect(header.pub).toBe(signer.pub);
    const verifyCtx = { isKeyOf: async (by: string, pub: string) => by === ALICE && pub === signer.pub };
    expect(await verifyRecord(header, verifyCtx)).toEqual({ ok: true, cid: recordCid(header) });

    const tampered = { ...header, key: "ev-tampered" };
    expect(await verifyRecord(tampered, verifyCtx)).toMatchObject({ ok: false, invalid: "sig" });
  });

  test("imports 32-byte seed with extractable: false and matches @noble/curves RFC 8032 signature byte-for-byte", async () => {
    const nobleSigner = secretKeySigner(RFC8032_SEED);
    const { signer: subtleSigner, privateKey } = await importWebCryptoSigner(RFC8032_SEED);

    expect(privateKey.extractable).toBe(false);
    expect(subtleSigner.pub).toBe(nobleSigner.pub);

    const body = { text: "deterministic parity check" };
    const input = {
      by: ALICE,
      to: CITY,
      type: "notice/post",
      key: "n-1",
      at: 1_764_000_123_456,
      body: bodyCid(body),
    };

    const nobleHeader = await signRecord(input, nobleSigner);
    const subtleHeader = await signRecord(input, subtleSigner);

    expect(equalBytes(subtleHeader.sig, nobleHeader.sig)).toBe(true);
    expect(recordCid(subtleHeader).toString()).toBe(recordCid(nobleHeader).toString());
    const verifyCtx = { isKeyOf: async (by: string, pub: string) => by === ALICE && pub === subtleSigner.pub };
    expect(await verifyRecord(subtleHeader, verifyCtx)).toEqual({ ok: true, cid: recordCid(subtleHeader) });
  });

  test("blocks raw, pkcs8, and jwk exportKey with InvalidAccessError even across structuredClone, while proving same-origin signing-oracle residual risk", async () => {
    const { signer, privateKey } = await generateWebCryptoSigner();

    for (const format of ["raw", "pkcs8", "jwk"] as const) {
      await expectInvalidAccessError(crypto.subtle.exportKey(format, privateKey));
    }

    expect(JSON.stringify(privateKey)).toBe("{}");
    expect(Object.keys(privateKey)).toEqual([]);
    expect(Object.getOwnPropertyNames(privateKey)).toEqual([]);

    const idbClonedKey = structuredClone(privateKey);
    expect(idbClonedKey.extractable).toBe(false);
    await expectInvalidAccessError(crypto.subtle.exportKey("pkcs8", idbClonedKey));

    const forgedPayload = new TextEncoder().encode("same-origin uncurated script invoking subtle.sign without extracting seed");
    const oracleSig = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, idbClonedKey, forgedPayload));
    expect(verify(fromMultikey(signer.pub), forgedPayload, oracleSig)).toBe(true);
  });

  test("benchmarks signRecord throughput: WebCrypto non-extractable CryptoKey vs @noble/curves Uint8Array", async () => {
    const nobleSigner = secretKeySigner(RFC8032_SEED);
    const { signer: subtleSigner } = await importWebCryptoSigner(RFC8032_SEED);
    const cid = bodyCid({ text: "benchmark payload" });
    const iterations = 500;

    for (let i = 0; i < 25; i++) {
      await signRecord({ by: ALICE, to: CITY, type: "notice/post", key: `w-${i}`, at: 1_764_000_000_000 + i, body: cid }, nobleSigner);
      await signRecord({ by: ALICE, to: CITY, type: "notice/post", key: `w-${i}`, at: 1_764_000_000_000 + i, body: cid }, subtleSigner);
    }

    const tNoble0 = performance.now();
    for (let i = 0; i < iterations; i++) {
      await signRecord({ by: ALICE, to: CITY, type: "notice/post", key: `n-${i}`, at: 1_764_000_000_000 + i, body: cid }, nobleSigner);
    }
    const nobleMs = performance.now() - tNoble0;

    const tSubtle0 = performance.now();
    for (let i = 0; i < iterations; i++) {
      await signRecord({ by: ALICE, to: CITY, type: "notice/post", key: `s-${i}`, at: 1_764_000_000_000 + i, body: cid }, subtleSigner);
    }
    const subtleMs = performance.now() - tSubtle0;

    const nobleOpsPerSec = Math.round((iterations / nobleMs) * 1000);
    const subtleOpsPerSec = Math.round((iterations / subtleMs) * 1000);

    expect(nobleOpsPerSec).toBeGreaterThan(100);
    expect(subtleOpsPerSec).toBeGreaterThan(100);
  });
});
