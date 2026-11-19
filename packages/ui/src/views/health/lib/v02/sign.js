/* 签名这一层：把一个对象规范化成一串字节，用本人的钥匙签，别人拿公钥能验。
   规范化用 JCS（键排序），签名分离存放，不塞进被签的对象里——被签的东西一个字节都不能动。 */
// @ts-check
import { signBytes, verify as verifyRaw, b64url, base58, unbase58 } from "./did.js";
/** @typedef {import("../types.ts").Key} Key */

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

/* 签：返回 { e, s }——e 是原样的对象，s 是签名。验的时候只看这两样。 */
/** @template T @param {Key} me @param {T} obj @returns {Promise<{ e: T, s: string }>} */
export const seal = async (me, obj) => ({ e: obj, s: b64url(await signBytes(me, bytesOf(obj))) });
/* ---------- 第 3 版：W3C Data Integrity（eddsa-jcs-2022） ----------
   记录是 { e, proof }，proof 是证明集：作者签的那一份 verificationMethod 写 did:key:<钥匙>#<钥匙> 或者作者的 DID#<钥匙>（钥匙就是 e.key），
   签的字节是证明的配置和 e 各 JCS、SHA-256 接在一起；{ ...e, proof } 就是标准的已签名文档。证明集里别的几份是见证人的收据（lib/receipt.js） */
const sha = async (/** @type {Uint8Array} */ b) => new Uint8Array(await crypto.subtle.digest("SHA-256", b));
/** @param {any} config @param {any} doc */
export const diBytes = async (config, doc) => { const a = await sha(bytesOf(config)), b = await sha(bytesOf(doc)), out = new Uint8Array(64); out.set(a); out.set(b, 32); return out; };
/* 毫秒写进 created（XML Schema 的 dateTimeStamp 许小数）：和 e.at 是同一刻 */
export const createdOf = (/** @type {number} */ at) => new Date(at).toISOString();
/* 作者签的那一份：verificationMethod 的片段是 e.key 的那把，前面是 did:key 或者 did:webvh */
/** @param {any} rec */
export function authorProof(rec) {
  const e = rec?.e, list = rec?.proof;
  if (!e || e.v !== 3 || !Array.isArray(list) || typeof e.key !== "string" || !e.key.startsWith("did:key:")) return null;
  const mk = e.key.slice(8);
  for (const p of list.slice(0, 8)) {
    const vm = typeof p?.verificationMethod === "string" ? p.verificationMethod : "";
    if (!vm.endsWith("#" + mk)) continue;
    const did = vm.slice(0, -mk.length - 1);
    /* 写 DID 的要是作者自己的：did:webvh 的路径是 u/<作者身份号前 16 位>（和 server/record.py 的 author_proof 一样） */
    if (did === "did:key:" + mk || (did.startsWith("did:webvh:") && typeof e.by === "string" && did.endsWith(":u:" + e.by.slice(0, 16)))) return p;
  }
  return null;
}
/* 一条记录的签名字符串：第 2 版是 s，第 3 版是作者那一份证明的 proofValue（按签名去重、对照「没收下」的那几条用） */
/** @param {any} rec @returns {string} */
export const sigOf = (rec) => (rec?.e?.v !== 3 && typeof rec?.s === "string" ? rec.s : authorProof(rec)?.proofValue || "");
/* 签第 3 版：vm 是 verificationMethod（作者的 DID#钥匙，没有 DID 就 did:key:钥匙#钥匙） */
/** @template T @param {Key} me @param {T & { at: number }} e @param {string} vm */
export async function diSeal(me, e, vm) {
  const config = { type: "DataIntegrityProof", cryptosuite: "eddsa-jcs-2022", verificationMethod: vm, created: createdOf(e.at), proofPurpose: "assertionMethod" };
  return { e, proof: [{ ...config, proofValue: "z" + base58(await signBytes(me, await diBytes(config, e))) }] };
}

/* 验签用条目里写明的签名钥匙 key；没有 key 的老式条目用 by。第 3 版验作者那一份 Data Integrity 证明 */
/** @param {any} rec @returns {Promise<boolean>} */
export async function opened(rec) {
  if (rec?.e?.v === 3) {
    const p = authorProof(rec);
    if (!p || p.type !== "DataIntegrityProof" || p.cryptosuite !== "eddsa-jcs-2022" || p.proofPurpose !== "assertionMethod" || typeof p.proofValue !== "string" || !p.proofValue.startsWith("z")) return false;
    const { proofValue, ...config } = p;
    try { return await verifyRaw(rec.e.key, await diBytes(config, rec.e), unbase58(proofValue.slice(1))); } catch (e) { return false; }
  }
  const who = rec && rec.e && (rec.e.key || rec.e.by);
  if (!who || !rec.s) return false;
  try { return await verifyRaw(who, bytesOf(rec.e), unb64url(rec.s)); } catch (e) { return false; }
}

/* 给别人的一小段：一条签过名的条目打成一串字符，扫码或者粘贴都行。 */
/** @param {any} obj */
export const pack = (obj) => b64url(enc.encode(JSON.stringify(obj)));
/** @param {string} s */
export const unpack = (s) => JSON.parse(new TextDecoder().decode(unb64url(s)));
