/* V0.2 的 lib/sign.js 和 lib/did.js 里不签名的那几样：编码、规范化（JCS）、指纹。
   签名、验签和 V0.2 的记录外壳没有带过来：在 pol 里记录归应用那一侧（ctx.store），视图不自己签。 */
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
/** @param {Uint8Array | number[]} bytes */
export function base58(bytes) {
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let s = "";
  while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const b of bytes) { if (b !== 0) break; s = "1" + s; }
  return s;
}
/* base58 写的东西最长的是签名（64 字节，88 个字）。解它是一个字一个字做大数乘法，长一倍慢四倍：
   别人给的记录、证明里写一个十几万字的，验一条就卡好几秒。再长的不解（server/record.py 的 B58_MAX 同一个数） */
export const B58_MAX = 128;
/** @param {string} s */
export function unbase58(s) {
  if (s.length > B58_MAX) throw new Error("too long");
  let n = 0n;
  for (const ch of s) { const i = B58.indexOf(ch); if (i < 0) throw new Error("bad char"); n = n * 58n + BigInt(i); }
  const out = [];
  while (n > 0n) { out.unshift(Number(n % 256n)); n /= 256n; }
  for (const ch of s) { if (ch !== "1") break; out.unshift(0); }
  return Uint8Array.from(out);
}
/** @param {ArrayBuffer | Uint8Array} buf */
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
/** @param {ArrayBuffer | Uint8Array} buf */
export const b64url = (buf) => b64(buf).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");


const enc = new TextEncoder();
/** @param {string} s */
export const unb64url = (s) => Uint8Array.from(atob(String(s).replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
/** @param {Uint8Array} bytes */
export const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
/** @param {BufferSource} bytes */
export const sha256 = async (bytes) => hex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));

/* 嵌套最多这么多层（数组、对象套数组、对象）：和服务端同一个数，层数也一样数（#202 起是 server/record.ts 的 MAX_DEPTH；Python 版到 500 层左右才算不出）——
   最外面那个值是第 0 层，往里一层加一，哪个值（连数、字符串在内）在第 400 层以下就规范化不了。正常的记录嵌套不到十层；
   再深的不往下算（不把调用栈撑爆），抛一个说得清的错。记录进门时另有一道（record.js 的 intrinsic），不靠这里拦 */
export const MAX_DEPTH = 400;

/* RFC 8785：对象键按 UTF-16 码元排序（sort() 默认就是这么比的），数和字符串交给 JSON.stringify，它的写法就是 RFC 8785 要的那种。
   服务器（server/record.py）照这里一个字节不差地写，两边对不对得上看 test/vectors.json；嵌套的上限对拍看 test/depth-vectors.json。 */
/** @param {any} v @param {number} depth @returns {string} */
function canon(v, depth) {
  if (depth > MAX_DEPTH) throw new RangeError(`jcs：嵌套超过 ${MAX_DEPTH} 层`); // l10n-ignore：写代码的人看的
  if (Array.isArray(v)) return "[" + v.map((x) => canon(x, depth + 1)).join(",") + "]";
  if (v && typeof v === "object") return "{" + Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => JSON.stringify(k) + ":" + canon(v[k], depth + 1)).join(",") + "}";
  return JSON.stringify(v);
}
/** @param {any} v @returns {string} */
export const jcs = (v) => canon(v, 0);

/** @param {any} obj */
export const bytesOf = (obj) => enc.encode(jcs(obj));
/* 一个对象的指纹：规范化之后的 SHA-256。同样的内容在哪台机器上都是同一个指纹。
   规范化不了（嵌套太深）是给回一个被拒的 Promise，不当场抛：调用的一方照常 .catch（facts-core.js 的 merge 靠它把这一条当不合规） */
/** @param {any} obj @returns {Promise<string>} */
export const fingerprint = async (obj) => sha256(bytesOf(obj));

/* 给别人的一小段：一条签过名的条目打成一串字符，扫码或者粘贴都行。 */
/** @param {any} obj */
export const pack = (obj) => b64url(enc.encode(JSON.stringify(obj)));
/** @param {string} s */
export const unpack = (s) => JSON.parse(new TextDecoder().decode(unb64url(s)));
