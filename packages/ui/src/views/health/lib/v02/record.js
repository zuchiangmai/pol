/* 一条记录：{ e, proof }（第 3 版）或者 { e, s }（第 2 版，以前的）。e 是条目：
     e = { v, type, by, key, deps, links, body, at }
   第 3 版的 proof 是 W3C Data Integrity 的证明集（eddsa-jcs-2022）：作者签 e 的那一份（verificationMethod 写他的 DID#钥匙，没有 DID 写 did:key），
   和作者的见证人签的收据；{ ...e, proof } 就是标准的已签名文档。第 2 版的 s 是对 e 规范化字节的 Ed25519 签名。
   开户记录、当面出示的一句照旧是第 2 版（身份号就是开户记录的指纹；出示的码里只放时刻和签名）。
   by 是作者的身份号，key 是签这一条的钥匙（did:key）——主权就是这两个字段。
   links 指向别的身份或记录——链接就是这个字段。
   deps 是同一作者此前的头，构成每个作者自己的有向无环图。
   一条记录的名字是 e 的指纹。 */
// @ts-check
import { seal, opened, fingerprint, diSeal, authorProof, MAX_DEPTH } from "./sign.js";
/** @typedef {import("../types.ts").Entry} Entry @typedef {import("../types.ts").Rec} Rec @typedef {import("../types.ts").Key} Key @typedef {import("../types.ts").Verdict} Verdict */
import { isEd25519Key } from "./did.js";
import { domain } from "../../../../v02/lib/i18n.js";

const t = domain("os");

const V = 2, V3 = 3;
export const INCEPTION = "id/inception";
/* 只封给自己、不发到任何公开标签的几种（services/relay/self.js 的 SELF）：认识谁、给人起的名字、装了什么、许可。
   验它们的只有本人自己的设备，也拿不到服务器的收据，所以作者换掉签名钥匙以后，这把钥匙在他规范的 DID 里出现过就照旧算 */
export const SELF_ONLY = ["link/know", "link/forget", "name/pet", "os/install", "os/uninstall", "os/suspend", "os/revive", "os/grant", "os/revoke"];

/* 自己签的也不许超过 RECORD_DEPTH 层：签出来的要别的设备、服务端收得下（自己写的直接进本机的集合，不经过 intrinsic） */
/** @param {Entry} e */
const fits = (e) => { if (deeper({ e }, RECORD_DEPTH)) throw new Error(t("内容过大", { $note: "要签的一条记录嵌套太深：一条最多 399 层" })); };

/* 第 2 版（{ e, s }）：开户记录、当面出示的一句 */
/** @param {Key} signer @param {string | null} by @param {string} type @param {any} [body] @param {{ deps?: string[], links?: string[], at?: number }} [opts]
    @returns {Promise<{ id: string, rec: Rec }>} */
async function make2(signer, by, type, body = {}, { deps = [], links = [], at = Date.now() } = {}) {
  /** @type {Entry} */
  const e = { v: V, type, by, key: signer.did, deps, links, body, at };
  fits(e);
  const rec = await seal(signer, e);
  return { id: await fingerprint(e), rec };
}

/* 签一条（第 3 版，Data Integrity）：signer.controller 是作者的 DID（迁移到 did:webvh 以后，kernel/session.js 给），verificationMethod 写 DID#钥匙；
   没有就写 did:key:钥匙#钥匙 */
/** @param {Key & { controller?: string }} signer @param {string | null} by @param {string} type @param {any} [body] @param {{ deps?: string[], links?: string[], at?: number }} [opts]
    @returns {Promise<{ id: string, rec: Rec }>} */
export async function make(signer, by, type, body = {}, { deps = [], links = [], at = Date.now() } = {}) {
  if (type === INCEPTION || type === PRESENT) return make2(signer, by, type, body, { deps, links, at });
  /** @type {Entry} */
  const e = { v: V3, type, by, key: signer.did, deps, links, body, at };
  fits(e);
  const mk = signer.did.slice("did:key:".length);
  const own = typeof signer.controller === "string" && signer.controller.startsWith("did:webvh:") && typeof by === "string" && signer.controller.endsWith(":u:" + by.slice(0, 16));
  const did = own ? /** @type {string} */ (signer.controller) : "did:key:" + mk;
  const rec = /** @type {Rec} */ (/** @type {any} */ (await diSeal(signer, e, did + "#" + mk)));
  return { id: await fingerprint(e), rec };
}

/* 第 2 版照样签得出（测试、对照以前的记录用） */
export const makeV2 = make2;

/* 开户记录的时间固定为 0，所以同一把钥匙永远得到同一条开户记录、同一个身份号：
   密钥串恢复出钥匙，也就恢复出这个身份。 */
/** @param {Key} signer */
export const inception = (signer) => make2(signer, null, INCEPTION, {}, { at: 0 });

/** @param {Rec} rec */
export const idOf = (rec) => fingerprint(rec.e);

/** @param {unknown} x @returns {x is string[]} */
const strs = (x) => Array.isArray(x) && x.every((s) => typeof s === "string" && s.length <= 128);
/* Ed25519 的签名 64 字节，base64url 不带填充正好 86 个字。只认这一种写法：atob 会跳过空白；最后一个字只有高 2 位是签名的，
   低 4 位解码时丢掉，只认低 4 位是 0 的（A、Q、g、w）。不然同一个签名能写出好几种样子，按签名去重的地方每种样子都当一条新的（#136） */
const SIG = /^[A-Za-z0-9_-]{85}[AQgw]$/;
/* 第 3 版的签名：multibase base58btc（z 开头），64 字节写出来 86 到 88 个字；created 到毫秒、UTC（和 server/record.py 一样） */
const PROOF_VALUE = /^z[1-9A-HJ-NP-Za-km-z]{80,90}$/;
const DI_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,3})?Z$/;

/* 一条记录本身最多 399 层（服务端整批 loads 是 400 层，数组占一层）：{ e, s } 或 { e, proof } 整个算第 1 层，
   收下的都能原样装进数组发回服务端。再深的当作不合规（malformed），
   和坏掉的一样拒收，不往下验、不存（IndexedDB 存盘用的结构化克隆几千层就出错）。同网、当面、别的城来的记录不经过本城的服务端，靠这一道 */
export const RECORD_DEPTH = MAX_DEPTH - 1;
/* 这个值嵌套得比 max 层还深吗（数组、对象各算一层，最外面的算第 1 层；和服务端数一段 JSON 有几层同一个数法）：
   不递归，几万层也只往下走到 max + 1 层就停 */
/** @param {any} v @param {number} max */
export function deeper(v, max) {
  /** @type {[any, number][]} */
  const todo = [[v, 1]];
  while (todo.length) {
    const [x, d] = /** @type {[any, number]} */ (todo.pop());
    if (!x || typeof x !== "object") continue;
    if (d > max) return true;
    for (const y of Object.values(x)) if (y && typeof y === "object") todo.push([y, d + 1]);
  }
  return false;
}

/* 只看形状、钥匙和签名，不看它在集合里站不站得住（那要看依赖齐不齐，见 facts-core.js）。
   钥匙认不出来和签名对不上是两回事，分开报：前者是这条记录根本没法验，后者是验了没过。嵌套太深的先拒（RECORD_DEPTH） */
/** @param {any} rec @returns {Promise<Verdict>} */
export async function intrinsic(rec) {
  if (deeper(rec, RECORD_DEPTH)) return "malformed";
  const e = rec && rec.e;
  /* 第 3 版：作者那一份 Data Integrity 证明的形状（签名本身下面 opened 验）；第 2 版：s 的写法唯一 */
  const p = e?.v === V3 ? authorProof(rec) : null;
  const signedShape = e?.v === V3
    ? !!p && p.type === "DataIntegrityProof" && p.cryptosuite === "eddsa-jcs-2022" && p.proofPurpose === "assertionMethod"
      && typeof p.created === "string" && DI_TIME.test(p.created) && typeof p.proofValue === "string" && PROOF_VALUE.test(p.proofValue)
      && e.type !== INCEPTION && e.type !== PRESENT && !("s" in rec)
    : e?.v === V && typeof rec.s === "string" && SIG.test(rec.s);
  if (!e || !signedShape || typeof e.type !== "string" || !e.type || e.type.length > 64
    || (e.by !== null && typeof e.by !== "string") || typeof e.key !== "string"
    || !strs(e.deps) || !strs(e.links) || e.deps.length > 64 || e.links.length > 64
    || typeof e.at !== "number" || !Number.isFinite(e.at) || e.body === undefined) return "malformed";
  if (!isEd25519Key(e.key)) return "badkey";
  if (!(await opened(rec))) return "signature";
  return "ok";
}

/* 一把钥匙只能有一个身份号：开户记录只有一种合规的写法（时间 0、没有依赖、没有链接、内容为空），
   否则同一把钥匙换一下内容就能签出第二个身份，两边的签名都对，数据里分不出来。 */
/** @param {Entry} e */
export const canonicalInception = (e) => e.type === INCEPTION && e.by === null && e.at === 0 && !e.deps.length && !e.links.length
  && e.body !== null && typeof e.body === "object" && !Array.isArray(e.body) && Object.keys(e.body).length === 0;

/* 当面出示的一句「此刻是我」：和记录一样签，但没有前因，谁的事实集合都收不进（facts-core.js 的 #closed），只拿来当场验。
   写下来的记录总有前因，所以一条旧记录冒充不了它；截图留下的，签的时刻也早就过了 */
export const PRESENT = "id/present";
/** @param {Key} signer @param {string} by @returns {Promise<Rec>} */
export const present = async (signer, by) => (await make2(signer, by, PRESENT, {}, { deps: [] })).rec;
/* 码里只放签的时刻和签名：出示的一句别的都是定死的，照开户记录补回来。迁移到 did:webvh 以后签的钥匙是设备的签名钥匙，码里另写（key） */
/** @param {Rec} inc @param {number} at @param {string} s @param {string} [key] @returns {Promise<Rec>} */
export const presentOf = async (inc, at, s, key = inc.e.key) => ({ e: { v: V, type: PRESENT, by: await idOf(inc), key, deps: [], links: [], body: {}, at }, s });
/* 验一句出示：签名对，签的钥匙是 inc 这个身份的——开户的那一把，或者 keyOk 说算（迁移以后：他的 DID 里认证用的钥匙）。
   验得过返回签的时刻，验不过是 0；离现在多近由验的人看 */
/** @param {any} rec @param {Rec | null | undefined} inc @param {((key: string) => Promise<boolean>) | null} [keyOk] @returns {Promise<number>} */
export async function presented(rec, inc, keyOk = null) {
  const e = rec?.e;
  if (!e || e.type !== PRESENT || !Array.isArray(e.deps) || e.deps.length || !inc || !canonicalInception(inc.e)) return 0;
  if (e.by !== (await idOf(inc))) return 0;
  if (e.key !== inc.e.key && !(keyOk && (await keyOk(e.key)))) return 0;
  return (await intrinsic(rec)) === "ok" ? e.at : 0;
}

/* 拒收的理由：函数，用的时候才取译文 */
export const WHY = () => ({
  malformed: t("格式不正确"),
  signature: t("签名不匹配：内容已被修改，或并非由此身份签署"),
  key: t("签名公钥不属于此身份"),
  badkey: t("公钥不是有效的 Ed25519 did:key，无法验证"),
  inception: t("身份创建记录不符合规范形式：一个公钥仅对应一个身份"),
  deps: t("依赖项指向他人的记录"),
});
