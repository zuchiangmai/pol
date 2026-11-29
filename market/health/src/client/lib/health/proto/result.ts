import { verifyAtt } from "@pol/health-kit/account";
import { bytesOf, sha256, unb64url, verify } from "../../sig.ts";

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
  /** 服务人员手工录入的：后端的附签（协议 2.1）只用 App 内建的、这个后端的附签公钥验；key 为 null 是附签「未配置」 */
  att: { key: Uint8Array | null; iss: string };
}
type Verdict = { ok: true; doc: Record<string, unknown> } | { ok: false; drop: string } | { ok: false; later: true };

const drop = (why: string): Verdict => ({ ok: false, drop: why });
const isObj = (x: unknown): x is Record<string, any> => !!x && typeof x === "object" && !Array.isArray(x);

export async function checkResult(plain: Uint8Array | string, ctx: ResultContext): Promise<Verdict> {
  let doc: unknown;
  try {
    doc = JSON.parse(typeof plain === "string" ? plain : new TextDecoder().decode(plain));
  } catch {
    return drop("parse");
  }
  if (!isObj(doc)) return drop("parse");
  if (doc.v !== 1) return drop("version");
  if (typeof doc.uid !== "string" || doc.uid.toLowerCase() !== ctx.me.toLowerCase()) return drop("uid");
  if (typeof doc.id !== "string" || typeof doc.src !== "string" || typeof doc.at !== "number" || !Array.isArray(doc.obs) || !isObj(doc.sig))
    return drop("shape");

  const kind = /^(lab|room|staff):/.exec(doc.src)?.[1] as "lab" | "room" | "staff" | undefined;
  if (!kind) return drop("src");
  const { sig, ...bare } = doc;
  let bytes: Uint8Array;
  try {
    bytes = bytesOf(bare);
  } catch {
    return drop("parse");
  }

  if (kind !== "staff") {
    if (typeof sig.key !== "string" || typeof sig.s !== "string" || "att" in sig) return drop("sig-kind");
    const k = ctx.labKeys.find((x) => x.key === sig.key);
    if (!k?.may.includes(kind)) return drop("key");
    let ok = false;
    try {
      ok = await verify(sig.key, bytes, unb64url(sig.s));
    } catch {
      ok = false;
    }
    if (!ok) return drop("signature");
  } else {
    if (typeof sig.att !== "string" || Object.keys(sig).length !== 1) return drop("sig-kind");
    if (!ctx.att.key) return { ok: false, later: true };
    const a = verifyAtt(sig.att, ctx.att.key, ctx.att.iss);
    if (!a) return drop("signer");
    if (a.h !== (await sha256(new Uint8Array(bytes)))) return drop("hash");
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
