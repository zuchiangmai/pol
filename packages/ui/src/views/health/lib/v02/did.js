/* 钥匙这一层的纯函数：Ed25519、did:key、带校验位的密钥串。
   钥匙存在哪、给谁用，由内核的 keyring 插件决定，这里不碰存储。
   Ed25519 平常走浏览器的 WebCrypto；浏览器没有它（华为、UC、小米浏览器，Chromium 137 以前的内核）就懒加载
   lib/ed-fallback.js（@noble/curves），不进首屏。验签收不收由这里的 edShape 先定死，不交给各家引擎自己判。 */
// @ts-check
/** @typedef {import("../types.ts").Key} Key */
import { domain } from "../../../../v02/lib/i18n.js";

const t = domain("os");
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
/** @param {...Uint8Array} parts */
const cat = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };
/** @param {ArrayBuffer | Uint8Array} buf */
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
/** @param {ArrayBuffer | Uint8Array} buf */
export const b64url = (buf) => b64(buf).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** @param {BufferSource} b */
const u8 = (b) => (b instanceof Uint8Array ? b : ArrayBuffer.isView(b) ? new Uint8Array(b.buffer, b.byteOffset, b.byteLength) : new Uint8Array(b));

/* ---------- 走哪条路：WebCrypto，还是后备 ---------- */
/* 这个浏览器有没有 WebCrypto 的 Ed25519，探一次记住。真的开一把、导出、签一下、验一下：只认得名字、签不出来的也算没有 */
/** @type {Promise<boolean> | null} */
let native = null;
export const nativeEd25519 = () => native ??= (async () => {
  try {
    const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
    await crypto.subtle.exportKey("pkcs8", pair.privateKey);
    const m = new Uint8Array(1);
    return await crypto.subtle.verify({ name: "Ed25519" }, pair.publicKey, await crypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, m), m);
  } catch (e) { return false; }
})();
/* 测试用：true 就当这个浏览器没有 Ed25519，全走后备；false 回到真探 */
/** @param {boolean} on */
export const softEd25519 = (on) => { native = on ? Promise.resolve(false) : null; };
/* 后备：用到才取，取不到（离线、还没存下）下次再取 */
/** @type {Promise<typeof import("./ed-fallback.js")> | null} */
let soft = null;
const fallback = () => soft ??= import("./ed-fallback.js").catch((e) => { soft = null; throw e; });
/* 后备路径上的私钥是 32 字节种子（这种浏览器造不出 Ed25519 的 CryptoKey），keyring 照样整个存进 IndexedDB。
   浏览器以后升级有了 Ed25519，签名时再导入成 CryptoKey，签出来一个字节都不差 */
/** @param {unknown} k @returns {Uint8Array | null} */
const seedIn = (k) => (k && typeof k === "object" && "seed" in k && k.seed instanceof Uint8Array ? k.seed : null);

/** @param {CryptoKey | Uint8Array} publicKey */
export async function didOf(publicKey) {
  const raw = publicKey instanceof Uint8Array ? publicKey : new Uint8Array(await crypto.subtle.exportKey("raw", publicKey));
  return "did:key:z" + base58(Uint8Array.from([0xed, 0x01, ...raw]));
}

/* 新钥匙。私钥可导出，只是为了能写成密钥串交给本人保管；只用一回、不存的（录音的字幕钥匙）传 false */
/** @param {boolean} [extractable] @returns {Promise<Key>} */
export async function generate(extractable = true) {
  if (!(await nativeEd25519())) return fromSeed(crypto.getRandomValues(new Uint8Array(32)));
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, extractable, ["sign", "verify"]);
  return { did: await didOf(pair.publicKey), privateKey: pair.privateKey, publicKey: pair.publicKey };
}

/* 密钥：私钥写成一长串字，固定前缀加 4 字节校验，粘错一位能发现，不会悄悄变成另一个身份。
   拿到它的人就能成为你，所以只给本人看，不上传。 */
export const KEY_PREFIX = "sibian-key-1:";
const PKCS8_HEAD = Uint8Array.from([0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20]);
/** @param {Uint8Array} seed */
const checksum = async (seed) => new Uint8Array(await crypto.subtle.digest("SHA-256", cat(new TextEncoder().encode(KEY_PREFIX), seed))).slice(0, 4);
/* 一粒 32 字节的种子变成一把钥匙：恢复、化名、后备路径上的新钥匙都走这里 */
/** @param {Uint8Array} seed @returns {Promise<Key>} */
export async function fromSeed(seed) {
  if (!(await nativeEd25519())) {
    const publicKey = (await fallback()).publicOf(seed);
    return { did: await didOf(publicKey), privateKey: { type: "seed", seed }, publicKey };
  }
  const privateKey = await crypto.subtle.importKey("pkcs8", cat(PKCS8_HEAD, seed), { name: "Ed25519" }, true, ["sign"]);
  const { x } = await crypto.subtle.exportKey("jwk", privateKey);
  const publicKey = await crypto.subtle.importKey("jwk", { kty: "OKP", crv: "Ed25519", x }, { name: "Ed25519" }, true, ["verify"]);
  return { did: await didOf(publicKey), privateKey, publicKey };
}
/* 私钥的 32 字节种子：密钥串、给自己看的盒子（lib/box.js）都从它来 */
/** @param {{ privateKey: Key["privateKey"] }} me */
export async function seedOf(me) {
  const seed = seedIn(me.privateKey);
  return seed ? seed.slice() : new Uint8Array(await crypto.subtle.exportKey("pkcs8", /** @type {CryptoKey} */ (me.privateKey))).slice(-32);
}
/** @param {Key} me */
export async function keyString(me) {
  const seed = await seedOf(me);
  return KEY_PREFIX + base58(cat(seed, await checksum(seed)));
}
/* 填进来、粘进来的恢复密钥：空白一概不算，前缀可以不写——恢复单上四个一组地印，照着打的人常常只打后面那一段 */
/** @param {string} text */
export const keyIn = (text) => { const s = String(text || "").replace(/\s+/g, ""); return s && !s.startsWith(KEY_PREFIX) ? KEY_PREFIX + s : s; };
/* 和手上这一把是不是同一串：从密码管理器填回来核对、照恢复单重打核对都看它 */
/** @param {string} text @param {string} key */
export const sameKey = (text, key) => !!key && keyIn(text) === key;
/* 密钥串和它的 36 个字节（种子 32 + 校验 4）互换：通行密钥里放的就是这 36 个字节（lib/passkey.js） */
/** @param {string} text */
export const keyStringBytes = (text) => unbase58(String(text || "").replace(/\s+/g, "").slice(KEY_PREFIX.length));
/** @param {Uint8Array} bytes */
export const keyStringOf = (bytes) => KEY_PREFIX + base58(bytes);
/* person-os（花园的上游）的备份码：base58(0x96 0x01 ‖ 种子 ‖ SHA-256(0x96 0x01 ‖ 种子) 的前 4 字节)，52 个字，PC 开头。
   种子一样就是同一个身份，认得出就换成我们的密钥串；不是这个形状给 null，照我们的密钥串去认。
   找回页会替只粘了后半段的人补上我们的前缀，所以前面带着它也认 */
const PO_HEAD = Uint8Array.from([0x96, 0x01]);
/** @param {string} text @returns {Promise<string | null>} */
export async function fromPersonOs(text) {
  let s = String(text || "").replace(/\s+/g, "");
  if (s.startsWith(KEY_PREFIX)) s = s.slice(KEY_PREFIX.length);
  if (!/^PC[1-9A-HJ-NP-Za-km-z]{50}$/.test(s)) return null;
  const bytes = unbase58(s);
  if (bytes.length !== 38 || bytes[0] !== PO_HEAD[0] || bytes[1] !== PO_HEAD[1]) return null;
  const seed = bytes.slice(2, 34), sum = new Uint8Array(await crypto.subtle.digest("SHA-256", cat(PO_HEAD, seed))).slice(0, 4);
  if (!sum.every((b, i) => b === bytes[34 + i])) throw new Error(t("恢复密钥有一位字符不正确，请核对"));
  return KEY_PREFIX + base58(cat(seed, await checksum(seed)));
}
/** @param {string} text @returns {Promise<Key>} */
export async function restoreKey(text) {
  const po = await fromPersonOs(text);
  if (po) return restoreKey(po);
  const s = String(text || "").replace(/\s+/g, "");
  if (!s.startsWith(KEY_PREFIX)) throw new Error(t("不是有效的恢复密钥"));
  if (s.length - KEY_PREFIX.length > B58_MAX) throw new Error(t("恢复密钥长度不正确"));
  let bytes; try { bytes = unbase58(s.slice(KEY_PREFIX.length)); } catch (e) { throw new Error(t("恢复密钥含有无效字符")); }
  if (bytes.length !== 36) throw new Error(t("恢复密钥长度不正确"));
  const seed = bytes.slice(0, 32), sum = await checksum(seed);
  if (!sum.every((b, i) => b === bytes[32 + i])) throw new Error(t("恢复密钥有一位字符不正确，请核对"));
  return fromSeed(seed);
}
/* 化名：用我的私钥加一个标签派生出另一把钥匙。同一把钥匙、同一个标签，在哪台设备上都派生出同一个化名；
   换一个标签就是另一个化名。别人拿到化名，推不回我是谁（HMAC-SHA256，钥匙是我的私钥种子）。 */
/** @param {Key} me @param {string} label @returns {Promise<Key>} */
export async function derive(me, label) {
  return deriveFrom(await seedOf(me), label);
}
/* 从 32 字节的根派生化名：迁移到 did:webvh 以后，化名从设备的根 D 派生（lib/keyroot.js 的 rootOf），不再从恢复密钥 */
/** @param {Uint8Array} root @param {string} label @returns {Promise<Key>} */
export async function deriveFrom(root, label) {
  const mac = await crypto.subtle.importKey("raw", root, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return fromSeed(new Uint8Array(await crypto.subtle.sign("HMAC", mac, new TextEncoder().encode("sibian-alias-1:" + label))));
}
/* 签。种子钥匙在有 WebCrypto 的浏览器上（升级以后）导入了签，没有才用后备；照 RFC 8032 签是确定的，两条路签出来一样。
   别家的实现可以带随机数签（线上就有同一条开户记录签了几次、签名不一样的），所以认一条记录只认名字、不认签名（#136） */
/** @param {{ privateKey: Key["privateKey"] }} me @param {BufferSource} bytes */
export async function signBytes(me, bytes) {
  const seed = seedIn(me.privateKey);
  if (!seed) return new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, /** @type {CryptoKey} */ (me.privateKey), bytes));
  if (!(await nativeEd25519())) return (await fallback()).sign(seed, u8(bytes));
  const key = await crypto.subtle.importKey("pkcs8", cat(PKCS8_HEAD, seed), { name: "Ed25519" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, key, bytes));
}

/* did:key 里的那把公钥：z 开头的 multibase，解出来 34 字节，头两个字节是 Ed25519 的 multicodec（0xed 0x01）。
   前缀要真的核一遍：只跳过两个字节不看它们写的是什么，那么换一个前缀套同一把公钥，就又是一个能验过签的 DID——
   同一个人凭空多出一个身份，而两边的签名都是对的。认不出来的一律抛错，不能算成「签名对不上」。 */
const ED25519 = [0xed, 0x01];
/* 解过的钥匙记着：一条记录要解两回（看它是不是 Ed25519 的钥匙、验签），一个人的几千条记录都是同一把；
   解 base58 是大数乘法，在手机上是验一条记录里最费主线程的一步。只记解得出来的；钥匙串是别人写的，最多记这么多把，满了从头记。
   给出去的是一份拷贝，拿到的一方改它不会改到记着的那份 */
/** @type {Map<string, Uint8Array>} */
const keySeen = new Map();
/** @param {unknown} didStr */
function keyBytes(didStr) {
  const s = String(didStr || "");
  const hit = keySeen.get(s);
  if (hit) return hit.slice();
  if (!s.startsWith("did:key:z")) throw new Error(t("身份标识格式不正确"));
  const bytes = unbase58(s.slice("did:key:z".length));
  if (bytes.length !== 2 + 32) throw new Error(t("身份标识长度不正确"));
  if (!ED25519.every((b, i) => b === bytes[i])) throw new Error(t("身份标识的公钥类型不受支持"));
  if (keySeen.size >= 4096) keySeen.clear();
  keySeen.set(s, bytes.slice(2));
  return bytes.slice(2);
}
/* 只问这是不是一把合规的 Ed25519 did:key，不验签名 */
/** @param {unknown} didStr */
export const isEd25519Key = (didStr) => { try { keyBytes(didStr); return true; } catch (e) { return false; } };

/* ---------- 验签的规矩：这里和服务器（server/record.py 的 ed_shape）写死同一条，不交给各家引擎自己判 ----------
   RFC 8032 没把验签定死到每个比特，各家引擎在小阶点、非规范编码上判得不一样（Chrome 和 Safari、Firefox 今天就有一处相反），
   同一批记录在不同设备上就会算出不同的结果。这里照 libsodium 1.0.22 的拒收清单先挡一遍，过了才交给 WebCrypto（或后备）：
   - 签名的后半 S 必须小于 L（群的阶）；
   - 公钥必须是规范编码（y < p）；
   - 公钥和签名的前半 R 都不许是下面 7 个小阶编码之一，比最后一个字节时去掉符号位。
   小阶的钥匙配上 S = 0，对任何消息都验得过；正常生成的钥匙和签名碰上这份清单的概率可以忽略。
   过了这几条，余下的只剩等式：OpenSSL（服务器、Node）、BoringSSL（Chrome）、后备都用不带余因子的那条，判得一样。
   两边对不对得上，看 test/ed25519-edges.json（test/ed25519.test.mjs）。 */
const L = 2n ** 252n + 27742317777372353535851937790883648493n;
const P = 2n ** 255n - 19n;
const SMALL = [
  "0000000000000000000000000000000000000000000000000000000000000000", // 0（4 阶）
  "0100000000000000000000000000000000000000000000000000000000000000", // 1（单位元）
  "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05", // 8 阶
  "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a", // 8 阶
  "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f", // p−1（2 阶）
  "edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f", // p，也就是 0 的非规范写法
  "eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f", // p+1，也就是 1 的非规范写法
].map((h) => Uint8Array.from(h.match(/../g) || [], (x) => parseInt(x, 16)));
/** @param {Uint8Array} b 小端 */
const le = (b) => b.reduceRight((n, x) => (n << 8n) | BigInt(x), 0n);
/** @param {Uint8Array} p */
const small = (p) => SMALL.some((q) => q.every((b, i) => b === (i === 31 ? p[i] & 0x7f : p[i])));
/* 公钥（32 字节）和签名（64 字节）过不过上面几条；只看形状，不验签名本身 */
/** @param {Uint8Array} pub @param {Uint8Array} sig */
export const edShape = (pub, sig) => pub.length === 32 && sig.length === 64 && le(sig.subarray(32)) < L
  && (le(pub) & (2n ** 255n - 1n)) < P && !small(pub) && !small(sig.subarray(0, 32));

/** @type {Map<string, CryptoKey>} */
const verifyKeys = new Map();
/* 用 32 字节的公钥验签：先过 edShape，再交给 WebCrypto 或后备。公钥解不出一个点，也是验不过 */
/** @param {Uint8Array} pub @param {BufferSource} bytes @param {BufferSource} sig @returns {Promise<boolean>} */
export async function edVerify(pub, bytes, sig) {
  const s = u8(sig);
  if (!edShape(pub, s)) return false;
  if (!(await nativeEd25519())) return (await fallback()).verify(pub, u8(bytes), s);
  const id = String(pub);
  let key = verifyKeys.get(id);
  if (!key) {
    try { key = await crypto.subtle.importKey("raw", pub, { name: "Ed25519" }, false, ["verify"]); } catch (e) { return false; }
    verifyKeys.set(id, key);
  }
  return crypto.subtle.verify({ name: "Ed25519" }, key, s, bytes);
}
/* 用 DID 里的公钥验签：did:key 解出来就是公钥，不需要问任何服务器 */
/** @param {string} didStr @param {BufferSource} bytes @param {BufferSource} sig */
export const verify = async (didStr, bytes, sig) => edVerify(keyBytes(didStr), bytes, sig);
