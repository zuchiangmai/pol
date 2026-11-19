/* 没有 WebCrypto Ed25519 的浏览器（华为、UC、小米浏览器，Chromium 137 以前的内核）用的后备：@noble/curves
   （MIT，Cure53 2024-09、Trail of Bits 2026-08 审过）。只由 lib/did.js 懒加载，不进首屏。
   - 签：照 RFC 8032，是确定的，和 WebCrypto 签出来的逐字节一样（test/ed25519.test.mjs 核对）。
   - 验：不用 ed25519.verify——它用带余因子的等式，会收下服务器（OpenSSL）和各家浏览器都拒的「混合阶 R」。
     这里照 OpenSSL、libsodium 的做法算 R' = [S]B − [k]A，写成字节和签名的前半 R 逐字节比。
     S < L、公钥规范、小阶那几条由 did.js 的 edShape 先挡过了，这里只管等式。 */
// @ts-check
import { ed25519 } from "@noble/curves/ed25519.js";

const { Point } = ed25519;
const L = 2n ** 252n + 27742317777372353535851937790883648493n;
/** @param {Uint8Array} b 小端 */
const le = (b) => b.reduceRight((n, x) => (n << 8n) | BigInt(x), 0n);
/** @param {...Uint8Array} parts */
const cat = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };

/* 种子 → 32 字节的公钥 */
/** @param {Uint8Array} seed */
export const publicOf = (seed) => ed25519.getPublicKey(seed);
/** @param {Uint8Array} seed @param {Uint8Array} msg */
export const sign = (seed, msg) => ed25519.sign(msg, seed);
/** @param {Uint8Array} pub @param {Uint8Array} msg @param {Uint8Array} sig @returns {Promise<boolean>} */
export async function verify(pub, msg, sig) {
  if (pub.length !== 32 || sig.length !== 64) return false;
  const S = le(sig.subarray(32));
  if (S >= L) return false;
  let A;
  try { A = Point.fromBytes(pub); } catch (e) { return false; }
  const k = le(new Uint8Array(await crypto.subtle.digest("SHA-512", cat(sig.subarray(0, 32), pub, msg)))) % L;
  const R = Point.BASE.multiplyUnsafe(S).subtract(A.multiplyUnsafe(k)).toBytes();
  return R.every((b, i) => b === sig[i]);
}
