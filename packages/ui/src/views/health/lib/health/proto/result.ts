/* 收到一份结果以后的验证（协议 2.3 第 1–3 步的纯部分）。解密在它前面，入库在它后面。
   不放界面文字：只返回代码，由应用翻成话。 */
import { verify } from "../../v02/did.js";
import { intrinsic } from "../../v02/record.js";
import { authorProof, bytesOf, fingerprint, sha256, unb64url } from "../../v02/sign.js";

export interface LabKey {
  /** did:key:z… */
  key: string;
  /** 这把钥匙许签哪几种 src */
  may: ("lab" | "room")[];
}
export interface ResultContext {
  /** 本人的身份号 */
  me: string;
  /** App 内建的检测室公钥清单 */
  labKeys: LabKey[];
  /** 服务人员的签名钥匙集合：有 DID 就是它最新一条 assertionMethod 的钥匙（multikey，不带 did:key: 前缀）；没有（没迁移过，或一时取不到）返回 null（开发指导 9 的 P3） */
  /** did：签名人写在这条记录里的 did:webvh（没有就不给）。os.didOf(by, did) 凭它去那个 DID 的主机取日志，所以本机没见过这个人也查得到 */
  assertOf(by: string, did?: string): Promise<Set<string> | null>;
}
/** drop：丢弃并记一份；later：一时验不了（查不到签名人的 DID），游标停在它前面，下次再试（协议 2.3 第 3 步） */
export type Verdict = { ok: true; doc: Record<string, unknown> } | { ok: false; drop: string } | { ok: false; later: true };

const drop = (why: string): Verdict => ({ ok: false, drop: why });
const isObj = (x: unknown): x is Record<string, any> => !!x && typeof x === "object" && !Array.isArray(x);

/** 用 key 写出的规范开户记录的指纹 = 身份号（没迁移过的身份，签名钥匙就是开户那把）。 */
const inceptionOf = (key: string): Promise<string> => fingerprint({ v: 2, type: "id/inception", by: null, key, deps: [], links: [], body: {}, at: 0 });

export async function checkResult(plain: Uint8Array | string, ctx: ResultContext): Promise<Verdict> {
  let doc: unknown;
  try {
    doc = JSON.parse(typeof plain === "string" ? plain : new TextDecoder().decode(plain));
  } catch {
    return drop("parse");
  }
  if (!isObj(doc)) return drop("parse");
  if (doc.v !== 1) return drop("version");
  if (doc.uid !== ctx.me) return drop("uid");
  if (typeof doc.id !== "string" || typeof doc.src !== "string" || typeof doc.at !== "number" || !Array.isArray(doc.obs) || !isObj(doc.sig))
    return drop("shape");

  const kind = /^(lab|room|staff):/.exec(doc.src)?.[1] as "lab" | "room" | "staff" | undefined;
  if (!kind) return drop("src");
  const { sig, ...bare } = doc;
  /* 规范化字节：嵌套过深之类的对象会让它抛错。这是文件本身有毛病，永远验不过，要丢掉；
     不能让异常往外冒——收件箱把任何异常当成「稍后再试」，游标就卡在这份上，后面的结果都排在它后面（审核 C1a） */
  let bytes: Uint8Array;
  try {
    bytes = bytesOf(bare);
  } catch {
    return drop("parse");
  }

  if (kind !== "staff") {
    if (typeof sig.key !== "string" || typeof sig.s !== "string" || "rec" in sig) return drop("sig-kind");
    const k = ctx.labKeys.find((x) => x.key === sig.key);
    if (!k || !k.may.includes(kind)) return drop("key");
    let ok = false;
    try {
      ok = await verify(sig.key, bytes, unb64url(sig.s));
    } catch {
      ok = false;
    }
    if (!ok) return drop("signature");
  } else {
    if (!isObj(sig.rec) || "key" in sig) return drop("sig-kind");
    const rec = sig.rec;
    let intrinsicOk = false;
    try {
      intrinsicOk = (await intrinsic(rec)) === "ok";
    } catch {
      intrinsicOk = false;
    }
    if (!intrinsicOk) return drop("rec");
    const e = rec.e;
    if (e.type !== "health/result") return drop("type");
    if (!Array.isArray(e.deps) || e.deps.length || !Array.isArray(e.links) || e.links.length) return drop("links");
    if (!isObj(e.body) || e.body.h !== (await sha256(bytes))) return drop("hash");
    /* by 不是 64 位十六进制：查不到任何 DID，也不会有一天能查到，不是「稍后」（审核 C1b） */
    if (typeof e.by !== "string" || !/^[0-9a-f]{64}$/.test(e.by)) return drop("signer");
    const vm: string = authorProof(rec)?.verificationMethod ?? "";
    const did = vm.startsWith("did:webvh:") ? vm.slice(0, vm.lastIndexOf("#")) : undefined;
    const assert = await ctx.assertOf(e.by, did);
    if (assert) {
      if (!assert.has(String(e.key).slice("did:key:".length))) return drop("signer");
    } else if ((await inceptionOf(e.key)) !== e.by) return { ok: false, later: true };
  }

  const seen = new Set<string>();
  for (const o of doc.obs) {
    if (!isObj(o) || typeof o.code !== "string") return drop("obs");
    const k = JSON.stringify([o.code, o.t ?? doc.at, o.s ?? null]);
    if (seen.has(k)) return drop("dup");
    seen.add(k);
  }
  return { ok: true, doc };
}
