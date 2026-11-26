import { createDecipheriv, createECDH, hkdfSync } from "node:crypto";
import { describe, expect, test } from "vitest";
import {
  base64urlEncode,
  concat,
  decode,
  encode,
  keyBelongs,
  keyMessage,
  loginRequest,
  newLoginCode,
  publicKeyOf,
  randomSecretKey,
  readKeyMessage,
  readLoginCode,
  readLoginRequest,
  sealKey,
  toMultikey,
  unsealKey,
  waitForSealed,
} from "../src/index.ts";

const DID = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";

describe("messages", () => {
  test("a request, with or without a DID", () => {
    expect(readLoginRequest(loginRequest())).toEqual({ $type: "login", v: 1 });
    expect(readLoginRequest(loginRequest(DID))).toEqual({ $type: "login", v: 1, did: DID });
    expect(readLoginRequest(encode({ $type: "key", v: 1 }))).toBeUndefined();
  });

  test("a key message: its shape, and the DID the person named", async () => {
    const sk = randomSecretKey();
    const bytes = keyMessage(DID, sk);
    expect(readKeyMessage(bytes)?.key).toEqual(sk);
    expect(readKeyMessage(bytes, "did:zu:q4cm5j2xk7hvn3oaz6t2wplb")).toBeUndefined();
    expect(readKeyMessage(encode({ $type: "key", v: 1, did: DID, key: sk.slice(0, 31) }))).toBeUndefined();
    const msg = readKeyMessage(bytes);
    if (!msg) throw new Error("unread");
    expect(await keyBelongs(msg, (_d, pub) => pub === toMultikey(publicKeyOf(sk)))).toBe(true);
    expect(await keyBelongs(msg, () => false)).toBe(false);
  });
});

describe("between devices", () => {
  test("the code is a room URL with the public key in its fragment", async () => {
    const code = await newLoginCode("https://pol.4seas.example/anything");
    expect(code.url).toMatch(/^https:\/\/pol\.4seas\.example\/\.well-known\/zu-relay\/[0-9a-f]{32}#[A-Za-z0-9_-]{87}$/);
    expect(readLoginCode(code.url)).toEqual({ roomUrl: code.roomUrl, origin: "https://pol.4seas.example", publicKey: code.publicKey });
    expect(() => readLoginCode("https://pol.4seas.example/.well-known/zu-relay/xyz#AAAA")).toThrow();
  });

  test("sealed by the login page, opened by the receiving page; altered or misdirected, it does not open", async () => {
    const code = await newLoginCode("https://pol.4seas.example");
    const message = keyMessage(DID, randomSecretKey());
    const { roomUrl, sealed } = await sealKey(code.url, message);
    expect(roomUrl).toBe(code.roomUrl);
    expect(await unsealKey(code, sealed)).toEqual(message);

    const s = decode(sealed) as { ct: Uint8Array };
    s.ct[0] = (s.ct[0] as number) ^ 1;
    expect(await unsealKey(code, encode(s as never))).toBeUndefined();
    // Another room: change the last character to one it is not.
    const other = code.roomUrl.endsWith("0") ? "1" : "0";
    expect(await unsealKey({ ...code, roomUrl: `${code.roomUrl.slice(0, -1)}${other}` }, sealed)).toBeUndefined();
    expect(await unsealKey(await newLoginCode("https://pol.4seas.example"), sealed)).toBeUndefined();
  });

  test("the sealing parameters agree with node:crypto (ECDH, HKDF salt order and info, AES-GCM with the room URL as data)", async () => {
    const receiver = createECDH("prime256v1");
    const pub = new Uint8Array(receiver.generateKeys());
    const roomUrl = "https://pol.4seas.example/.well-known/zu-relay/00112233445566778899aabbccddeeff";
    const message = keyMessage(DID, randomSecretKey());
    const { sealed } = await sealKey(`${roomUrl}#${base64urlEncode(pub)}`, message);
    const { epk, iv, ct } = decode(sealed) as { epk: Uint8Array; iv: Uint8Array; ct: Uint8Array };
    const secret = receiver.computeSecret(epk);
    const key = Buffer.from(hkdfSync("sha256", secret, concat(pub, epk), "zu-login-1", 32));
    const d = createDecipheriv("aes-256-gcm", key, iv);
    d.setAAD(Buffer.from(roomUrl));
    d.setAuthTag(ct.subarray(ct.length - 16));
    const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
    expect(new Uint8Array(plain)).toEqual(message);
  });

  test("waitForSealed bypasses HTTP cache and survives transient network errors", async () => {
    const payload = new Uint8Array([9, 8, 7]);
    const caches: (RequestCache | undefined)[] = [];
    let calls = 0;
    const fakeFetch: typeof fetch = async (_input, init) => {
      caches.push(init?.cache);
      calls++;
      if (calls === 1) throw new TypeError("Failed to fetch");
      if (calls === 2) return new Response("nothing yet\n", { status: 404 });
      return new Response(payload.slice(), { status: 200 });
    };
    const got = await waitForSealed("https://pol.4seas.example/.well-known/zu-relay/00112233445566778899aabbccddeeff", {
      fetch: fakeFetch,
      intervalMs: 1,
      timeoutMs: 500,
    });
    expect(got).toEqual(payload);
    expect(caches).toEqual(["no-store", "no-store", "no-store"]);
  });
});
