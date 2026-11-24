/* HPKE（RFC 9180）base 模式、单次：DHKEM(X25519, HKDF-SHA256)、HKDF-SHA256、AES-128-GCM（协议 2.2）。
   X25519 用倉庫已有的 @noble/curves，HKDF 和 AES-GCM 用浏览器自带的 WebCrypto。info、aad 都是参数（RFC 向量不是本协议的值）。 */
/* 懒加载：@noble 不许静态引进首屏（test/ed25519.test.mjs 卡），第一次封 / 开时才取 */
const curve = async () => (await import("@noble/curves/ed25519.js")).x25519;

const te = new TextEncoder();
const cat = (...p: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(p.reduce((n, x) => n + x.length, 0));
  let o = 0;
  for (const x of p) {
    out.set(x, o);
    o += x.length;
  }
  return out;
};
const i2 = (n: number) => Uint8Array.of(n >> 8, n & 255);
const bs = (u: Uint8Array): Uint8Array<ArrayBuffer> =>
  u.buffer instanceof ArrayBuffer ? new Uint8Array(u.buffer, u.byteOffset, u.byteLength) : new Uint8Array(u);

const KEM = cat(te.encode("KEM"), i2(32));
const SUITE = cat(te.encode("HPKE"), i2(32), i2(1), i2(1));

async function hmac(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey("raw", bs(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, bs(data)));
}
/* RFC 5869：空 salt 等于 32 个零字节（WebCrypto 不收长度 0 的钥匙） */
const extract = (salt: Uint8Array, ikm: Uint8Array) => hmac(salt.length ? salt : new Uint8Array(32), ikm);
async function expand(prk: Uint8Array, info: Uint8Array, len: number): Promise<Uint8Array> {
  let t: Uint8Array = new Uint8Array(0);
  const out: Uint8Array[] = [];
  for (let i = 1; out.length * 32 < len; i++) {
    t = await hmac(prk, cat(t, info, Uint8Array.of(i)));
    out.push(t);
  }
  return cat(...out).slice(0, len);
}
const V1 = te.encode("HPKE-v1");
const lExtract = (suite: Uint8Array, salt: Uint8Array, label: string, ikm: Uint8Array) =>
  extract(salt, cat(V1, suite, te.encode(label), ikm));
const lExpand = (suite: Uint8Array, prk: Uint8Array, label: string, info: Uint8Array, len: number) =>
  expand(prk, cat(i2(len), V1, suite, te.encode(label), info), len);

async function schedule(dh: Uint8Array, enc: Uint8Array, pkR: Uint8Array, info: Uint8Array) {
  if (dh.every((b) => b === 0)) throw new Error("hpke: low-order point");
  const eae = await lExtract(KEM, new Uint8Array(0), "eae_prk", dh);
  const shared = await lExpand(KEM, eae, "shared_secret", cat(enc, pkR), 32);
  const empty = new Uint8Array(0);
  const pskIdHash = await lExtract(SUITE, empty, "psk_id_hash", empty);
  const infoHash = await lExtract(SUITE, empty, "info_hash", info);
  const ctx = cat(Uint8Array.of(0), pskIdHash, infoHash);
  const secret = await lExtract(SUITE, shared, "secret", empty);
  const key = await lExpand(SUITE, secret, "key", ctx, 16);
  const nonce = await lExpand(SUITE, secret, "base_nonce", ctx, 12);
  return { key: await crypto.subtle.importKey("raw", bs(key), "AES-GCM", false, ["encrypt", "decrypt"]), nonce };
}

export interface HpkeOptions {
  info: Uint8Array;
  aad?: Uint8Array;
}

/** `ephemeralSecret` 只供测试向量；正常调用不给，每次随机。 */
export async function hpkeSeal(
  pkR: Uint8Array,
  plaintext: Uint8Array,
  o: HpkeOptions & { ephemeralSecret?: Uint8Array },
): Promise<{ enc: Uint8Array; ct: Uint8Array }> {
  const x25519 = await curve();
  const skE = o.ephemeralSecret ?? x25519.utils.randomSecretKey();
  const enc = x25519.getPublicKey(skE);
  const { key, nonce } = await schedule(x25519.getSharedSecret(skE, pkR), enc, pkR, o.info);
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: bs(nonce), additionalData: bs(o.aad ?? new Uint8Array(0)) },
    key,
    bs(plaintext),
  );
  return { enc, ct: new Uint8Array(ct) };
}

/** 任何一步不对（enc 长度、认证、钥匙）都返回 null，不抛。 */
export async function hpkeOpen(skR: Uint8Array, enc: Uint8Array, ct: Uint8Array, o: HpkeOptions): Promise<Uint8Array | null> {
  try {
    if (enc.length !== 32) return null;
    const x25519 = await curve();
    const pkR = x25519.getPublicKey(skR);
    const { key, nonce } = await schedule(x25519.getSharedSecret(skR, enc), enc, pkR, o.info);
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bs(nonce), additionalData: bs(o.aad ?? new Uint8Array(0)) }, key, bs(ct));
    return new Uint8Array(pt);
  } catch {
    return null;
  }
}
