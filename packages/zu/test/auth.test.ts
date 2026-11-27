import { describe, expect, test, vi } from "vitest";
import {
  authorization,
  base64urlDecode,
  base64urlEncode,
  checkStatement,
  encode,
  fromHex,
  NONCE_KEEP_MS,
  NonceStore,
  readAuthorization,
  STATEMENT_WINDOW_MS,
  secretKeySigner,
  signStatement,
} from "../src/index.ts";

const alice = secretKeySigner(fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"));
const ALICE = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const HOST = "https://pol.4seas.example";
const T = 1794528000000;

function ctx(over: Partial<Parameters<typeof checkStatement>[1]> = {}) {
  return {
    origins: [HOST],
    isCurrentKey: (by: string, pub: string) => by === ALICE && pub === alice.pub,
    nonces: new NonceStore(),
    now: T,
    ...over,
  };
}

describe("authentication statements", () => {
  test("signed, sent in the Authorization header, read back and accepted", async () => {
    const s = await signStatement(ALICE, `${HOST}/.well-known/zu-svc`, alice, T);
    expect(s.aud).toBe(HOST);
    expect(s.nonce.length).toBe(16);
    const header = authorization(s);
    expect(header).toMatch(/^Zu [A-Za-z0-9_-]+$/);
    const read = readAuthorization(header);
    expect(read).toEqual(s);
    expect(await checkStatement(read as NonNullable<typeof read>, ctx())).toEqual({ ok: true, by: ALICE });
  });

  test("a statement is used once", async () => {
    const s = await signStatement(ALICE, HOST, alice, T);
    const c = ctx();
    expect(await checkStatement(s, c)).toMatchObject({ ok: true });
    expect(await checkStatement(s, c)).toMatchObject({ ok: false, why: /used before/ });
  });

  test("refused: another host, more than 5 minutes off, a key not current, a changed field", async () => {
    const s = await signStatement(ALICE, HOST, alice, T);
    expect(await checkStatement(s, ctx({ origins: ["https://other.example"] }))).toMatchObject({ ok: false, why: /for https:\/\/pol/ });
    expect(await checkStatement(s, ctx({ now: T + STATEMENT_WINDOW_MS + 1 }))).toMatchObject({ ok: false, why: /5 minutes/ });
    expect(await checkStatement(s, ctx({ now: T - STATEMENT_WINDOW_MS }))).toMatchObject({ ok: true });
    expect(await checkStatement(s, ctx({ isCurrentKey: () => false }))).toMatchObject({ ok: false, why: /current/ });
    expect(await checkStatement({ ...s, aud: "https://other.example" }, ctx({ origins: ["https://other.example"] }))).toMatchObject({
      ok: false,
      why: /signature/,
    });
  });

  test("a failed statement does not use up its nonce", async () => {
    const s = await signStatement(ALICE, HOST, alice, T);
    const c = ctx();
    expect(await checkStatement(s, { ...c, isCurrentKey: () => false })).toMatchObject({ ok: false });
    expect(await checkStatement(s, c)).toMatchObject({ ok: true });
  });

  test("headers that are not Zu statements are not read", async () => {
    const s = await signStatement(ALICE, HOST, alice, T);
    expect(readAuthorization(null)).toBeUndefined();
    expect(readAuthorization("Bearer abc")).toBeUndefined();
    expect(readAuthorization(`Zu ${base64urlEncode(encode({ ...s, $type: "record" }))}`)).toBeUndefined();
    expect(readAuthorization(`Zu ${base64urlEncode(encode(s))}=`)).toBeUndefined();
    expect(readAuthorization(`Zu ${base64urlEncode(encode({ ...s, nonce: new Uint8Array(8) }))}`)).toBeUndefined();
  });

  test("the nonce store forgets a nonce once it is kept long enough, and looks only at the oldest to do so", () => {
    const store = new NonceStore();
    const nonce = (i: number): Uint8Array => {
      const n = new Uint8Array(16);
      new DataView(n.buffer).setUint32(0, i);
      return n;
    };
    expect(store.remember(ALICE, nonce(0), T)).toBe(true);
    expect(store.remember(ALICE, nonce(0), T + NONCE_KEEP_MS)).toBe(false);
    expect(store.remember("did:zu:other", nonce(0), T)).toBe(true);
    expect(store.remember(ALICE, nonce(0), T + NONCE_KEEP_MS + 1)).toBe(true);
    const back = new NonceStore();
    back.remember(ALICE, nonce(1), T + 1000);
    back.remember(ALICE, nonce(2), T);
    expect(back.remember(ALICE, nonce(2), T + NONCE_KEEP_MS + 500)).toBe(false);
    expect(back.remember(ALICE, nonce(2), T + NONCE_KEEP_MS + 1001)).toBe(true);
    const busy = new NonceStore();
    const step = 1000;
    const calls = 3 * (NONCE_KEEP_MS / step);
    const entries: Iterator<unknown> = Object.getPrototypeOf(new Map().entries());
    const looked = vi.spyOn(entries, "next");
    try {
      for (let i = 0; i < calls; i++) busy.remember(ALICE, nonce(i), T + i * step);
      expect(busy.size).toBeLessThanOrEqual(NONCE_KEEP_MS / step + 1);
      expect(looked.mock.calls.length).toBeLessThan(3 * calls);
    } finally {
      looked.mockRestore();
    }
  }, 60_000);

  test("base64url is strict", () => {
    expect(base64urlDecode("AQID")).toEqual(Uint8Array.of(1, 2, 3));
    expect(base64urlEncode(Uint8Array.of(0xfb, 0xff))).toBe("-_8");
    expect(() => base64urlDecode("AQI=")).toThrow();
    expect(() => base64urlDecode("+/8")).toThrow();
    expect(() => base64urlDecode("AQJ")).toThrow();
  });
});
