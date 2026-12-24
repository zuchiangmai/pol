import { ed25519 } from "@noble/curves/ed25519.js";
import {
  accountOf,
  b64u,
  base32,
  linkCheck,
  linkCode,
  readLinkCode,
  requestPayload,
  signerOf,
  unb64u,
  unbase32,
  verifyAtt,
} from "@pol/health-kit/account";
import { describe, expect, it } from "vitest";
import { createAccount, partitioned } from "../src/client/lib/account.ts";

const u8 = (n: number, f = 7) => Uint8Array.from({ length: n }, (_, i) => (i * f + 3) & 255);
const json = (s: string) => JSON.parse(Buffer.from(s, "base64url").toString("utf8"));

describe("health account", () => {
  it("base64url and base32 round-trip as Node writes them", () => {
    for (const n of [0, 1, 2, 3, 31, 32, 33, 64]) {
      const b = u8(n);
      expect(b64u(b)).toBe(Buffer.from(b).toString("base64url"));
      expect(unb64u(b64u(b))).toEqual(b);
      expect(unbase32(base32(b), n)).toEqual(b);
    }
    expect(unb64u("A")).toBeNull();
    expect(unb64u("AB")).toBeNull();
  });

  it("derives a stable account; the id is sha256 of the public key; signs a strict JWS", () => {
    const a = accountOf(u8(32));
    const b = accountOf(u8(32));
    expect(a.id).toBe(b.id);
    expect(a.id).toMatch(/^[0-9a-f]{64}$/);
    expect(a.id).toBe(Buffer.from(require("node:crypto").createHash("sha256").update(a.signPub).digest()).toString("hex"));
    const jws = a.sign("health-key", requestPayload({ pk: "x" }, "api.example", 123, u8(16)));
    const [h, p, s] = jws.split(".") as [string, string, string];
    expect(json(h)).toEqual({ alg: "EdDSA", typ: "health-key", jwk: { kty: "OKP", crv: "Ed25519", x: b64u(a.signPub) } });
    expect(json(p)).toEqual({ pk: "x", aud: "api.example", at: 123, jti: b64u(u8(16)) });
    expect(ed25519.verify(Buffer.from(s, "base64url"), new TextEncoder().encode(`${h}.${p}`), a.signPub)).toBe(true);
    expect(signerOf(jws)).toBe(a.id);
    expect(accountOf(u8(32, 9)).id).not.toBe(a.id);
  });

  it("checks an attestation only against the pinned key, header exactly alg+typ, iss and shape", () => {
    const seed = u8(32, 5);
    const key = ed25519.getPublicKey(seed);
    const make = (head: object, body: object, k = seed) => {
      const h = b64u(new TextEncoder().encode(JSON.stringify(head)));
      const p = b64u(new TextEncoder().encode(JSON.stringify(body)));
      return `${h}.${p}.${b64u(ed25519.sign(new TextEncoder().encode(`${h}.${p}`), k))}`;
    };
    const body = { h: "a".repeat(64), staff: "b".repeat(64), iss: "api.example", at: 1 };
    const good = make({ alg: "EdDSA", typ: "health-att" }, body);
    expect(verifyAtt(good, key, "api.example")).toEqual(body);
    expect(verifyAtt(good, key, "other.example")).toBeNull();
    const other = u8(32, 11);
    const x = b64u(ed25519.getPublicKey(other));
    expect(
      verifyAtt(make({ alg: "EdDSA", typ: "health-att", jwk: { kty: "OKP", crv: "Ed25519", x } }, body, other), key, "api.example"),
    ).toBeNull();
    expect(
      verifyAtt(make({ alg: "EdDSA", typ: "health-att", jwk: { kty: "OKP", crv: "Ed25519", x: b64u(key) } }, body), key, "api.example"),
    ).toBeNull();
    expect(verifyAtt(make({ alg: "EdDSA", typ: "health-desk" }, body), key, "api.example")).toBeNull();
    expect(verifyAtt(make({ alg: "EdDSA", typ: "health-att" }, body, other), key, "api.example")).toBeNull();
    expect(verifyAtt(make({ alg: "EdDSA", typ: "health-att" }, { ...body, h: "XYZ" }), key, "api.example")).toBeNull();
  });

  it("link code and check: bound to the channel, the one-time key and the account", () => {
    const ch = base32(u8(16));
    const pk = u8(32, 3);
    const text = linkCode(ch, pk);
    expect(text).toMatch(/^ZUHL1:[A-Z2-7]{26}:[A-Z2-7]{52}$/);
    expect(readLinkCode(text)).toEqual({ channel: ch, pk });
    expect(readLinkCode(text.toLowerCase())).toBeNull();
    expect(readLinkCode(text.replace(/^ZUHL1:/, "SBHL1:"))).toBeNull();
    const c = linkCheck(ch, pk, "a".repeat(64));
    expect(c).toMatch(/^\d{4} \d{4}$/);
    expect(linkCheck(ch, pk, "b".repeat(64))).not.toBe(c);
    expect(linkCheck(base32(u8(16, 9)), pk, "a".repeat(64))).not.toBe(c);
  });

  it("health keeps one AMK per partition, made once even when asked twice at once, and signs requests", async () => {
    const kept = new Map<string, unknown>();
    const scratch = {
      get: async (k: string) => kept.get(k),
      set: async (k: string, v: unknown) => void (v === undefined ? kept.delete(k) : kept.set(k, v)),
    };
    const box = { seal: async (v: unknown) => JSON.stringify(v), open: async (s: string) => JSON.parse(s) };
    const a = createAccount({ scratch: partitioned(scratch, "p:did:zu:one"), box, now: () => 5 });
    expect(await a.get(false)).toBeNull();
    const [x, y] = await Promise.all([a.get(true), a.get(true)]);
    expect(x?.id).toBe(y?.id);
    expect([...kept.keys()]).toEqual(["p:did:zu:one:amk"]);
    const { jws } = await a.detach("health/self", { aud: "api.example", device: "d", pk: "k" });
    expect(json(jws.split(".")[0] as string).typ).toBe("health-self");
    expect(json(jws.split(".")[1] as string)).toMatchObject({ device: "d", pk: "k", aud: "api.example", at: 5 });
    const b = createAccount({ scratch: partitioned(scratch, "p:did:zu:two"), box });
    expect((await b.get(true))?.id).not.toBe(x?.id);
    await b.adopt((await a.amk()) as Uint8Array);
    expect((await b.get(false))?.id).toBe(x?.id);
  });

  it("two tabs follow the identity that is stored now, and say when it changes", async () => {
    const kept = new Map<string, unknown>();
    const scratch = { get: async (k: string) => kept.get(k), set: async (k: string, v: unknown) => void kept.set(k, v) };
    const box = { seal: async (v: unknown) => JSON.stringify(v), open: async (s: string) => JSON.parse(s) };
    let changed = 0;
    const one = createAccount({ scratch, box, changed: () => void changed++ });
    const two = createAccount({ scratch, box });
    const before = await one.get(true);
    expect((await two.get(false))?.id).toBe(before?.id);
    expect(changed).toBe(1);
    await one.adopt(new Uint8Array(32).fill(4));
    expect(changed).toBe(2);
    const after = await two.get(false);
    expect(after?.id).not.toBe(before?.id);
    expect(after?.id).toBe((await one.get(false))?.id);
  });
});
