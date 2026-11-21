/* 手动提交（开发指导 M2 的 health-desk，协议 2.1、4 attest）：把服务人员填的几行指标组成结果文件，先查大小，
   再把它的 h 交给后端要附签（attest：后端确认这是服务人员，用自己的钥匙签），附签放进文件，封给顾客的公钥，
   交给 desk.submit 发出。明文只在这个浏览器里；后端只看到 h 和 ct。
   id = uuidv7()，src = "staff:" + 设备；h = sha256(JCS(去掉 sig 的 doc))；sig = { att }。
   不放界面文字：只返回代码，由页面翻成话。在界面插件的 apply 里做（WebCrypto 是浏览器的能力）。 */

import { base64urlEncode, sha256, toHex, utf8 } from "@pol/zu";
import type { Code } from "./desk.ts";
import { hpkeSeal } from "./hpke.ts";
import { CATALOG, type CatalogRow } from "./metrics/catalog.data.ts";
import { allowedUnits } from "./metrics/units.ts";
import { decodeIdentity } from "./qr.ts";

/* 嵌套最多这么多层，和 V0.2 的 lib/sign.js 一样（结果文件只有三层，这里只防写错） */
const MAX_DEPTH = 400;
/* RFC 8785：对象键按 UTF-16 码元排序，数和字符串交给 JSON.stringify（V0.2 lib/sign.js 的 jcs，一个字节不差） */
function canon(v: unknown, depth: number): string {
  if (depth > MAX_DEPTH) throw new RangeError(`jcs: nested deeper than ${MAX_DEPTH}`);
  if (Array.isArray(v)) return `[${v.map((x) => canon(x, depth + 1)).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canon(o[k], depth + 1)}`)
      .join(",")}}`;
  }
  return JSON.stringify(v);
}
/** 规范化（JCS）以后的 SHA-256，十六进制小写 */
export const fingerprint = (v: unknown): string => toHex(sha256(utf8(canon(v, 0))));

/** ct 解码后上限 8 MiB（协议 2.2）；封之前先自己查 */
export const MAX_CT = 8 * 1024 * 1024;
const INFO = new TextEncoder().encode("sibian-health-1");
/** 一次最多提交几行指标 */
export const MAX_ROWS = 50;

export interface ManualObs {
  code: string;
  v: number | string;
  u?: string;
}

export type EntryError = "metric" | "value" | "unit";
/** 表单里的一行：metric 是目录里的一条，value 是打的字，unit 是选的单位（多单位的指标不选就是空） */
export interface Entry {
  metric: CatalogRow | null;
  value: string;
  unit: string;
}

const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

/** 这个指标可选的单位，规范单位在最前；只有一个就不用选 */
export const unitsOf = (m: CatalogRow): string[] => allowedUnits({ code: m[0], unit: m[2] });

/** 一行变成一条观测。多单位的指标必须明确选一个（需求 5.1）；只有一个单位的自动带上。 */
export function entryToObs(e: Entry): { ok: true; obs: ManualObs } | { ok: false; code: EntryError } {
  if (!e.metric) return { ok: false, code: "metric" };
  const [code, , canonical, agg] = e.metric;
  const units = unitsOf(e.metric);
  let unit = canonical;
  if (units.length > 1) {
    if (!units.includes(e.unit)) return { ok: false, code: "unit" };
    unit = e.unit;
  }
  const text = e.value.trim();
  let v: number | string;
  if (agg === "none") {
    /* 文本型指标（如月经流量「1」）：数字也是文字，原样发；转成数字顾客端会按文本型拒收，结果就丢了 */
    if (!text) return { ok: false, code: "value" };
    v = text;
  } else if (NUMBER.test(text) && Number.isFinite(Number(text))) {
    const n = Number(text);
    /* 超过 2^53 的整数存进库会让日聚合的 sum() 溢出，顾客端永远收不下这一份（审核 C2） */
    if (Number.isInteger(n) && !Number.isSafeInteger(n)) return { ok: false, code: "value" };
    v = n;
  } else return { ok: false, code: "value" };
  return { ok: true, obs: { code, v, ...(unit ? { u: unit } : {}) } };
}

/** 整张表单：每一行都对，指标不重复（同一份里 (code, t, s) 不得重复，协议 2.1）。 */
export function entriesToObs(
  rows: readonly Entry[],
): { ok: true; obs: ManualObs[] } | { ok: false; code: EntryError | "empty" | "dup" | "many"; row?: number } {
  if (!rows.length) return { ok: false, code: "empty" };
  if (rows.length > MAX_ROWS) return { ok: false, code: "many" };
  const obs: ManualObs[] = [];
  for (const [i, r] of rows.entries()) {
    const o = entryToObs(r);
    if (!o.ok) return { ok: false, code: o.code, row: i };
    if (obs.some((x) => x.code === o.obs.code)) return { ok: false, code: "dup", row: i };
    obs.push(o.obs);
  }
  return { ok: true, obs };
}

/** 在目录里按名字或代码找，最多 limit 条；名字靠前的排在前面 */
export function findMetrics(query: string, limit = 40, all: readonly CatalogRow[] = CATALOG): CatalogRow[] {
  /* 时段（睡眠分期）和连续值（家居设备）手动提交进不了库，别列出来让人白填 */
  const rows = all.filter((r) => r[3] !== "interval" && r[3] !== "level");
  const q = query.trim().toLowerCase();
  if (!q) return rows.slice(0, limit);
  const starts: CatalogRow[] = [];
  const has: CatalogRow[] = [];
  for (const r of rows) {
    const name = r[1].toLowerCase();
    if (name.startsWith(q)) starts.push(r);
    else if (name.includes(q) || r[0].toLowerCase().includes(q)) has.push(r);
  }
  return [...starts, ...has].slice(0, limit);
}

export type SubmitFailure = "qr" | "empty" | "toobig" | Code;
/** ct：b64url(enc（32 字节）‖ AES-GCM 的密文) */
export type Built = { ok: true; id: string; ct: string; bytes: number; uid: string } | { ok: false; code: SubmitFailure };

export interface BuildOptions {
  readonly qr: string;
  readonly device: string;
  readonly obs: readonly ManualObs[];
  /** 检测时刻 */
  readonly at: number;
  /** 这份结果的 id（uuidv7） */
  readonly id: string;
  /** 密文上限（字节，解码后），默认 MAX_CT */
  readonly max?: number;
}

/** 组文件、要附签、封给 qr 上的公钥。超过上限返回 toobig，此时没有发任何请求；附签没要到返回请求的错误码。 */
export async function buildSubmission(
  attest: (h: string) => Promise<{ ok: true; body: { att: string } } | { ok: false; code: Code }>,
  o: BuildOptions,
): Promise<Built> {
  const who = decodeIdentity(o.qr);
  if (!who) return { ok: false, code: "qr" };
  if (!o.obs.length) return { ok: false, code: "empty" };
  const { at, id } = o;
  const bare = { v: 1, id, uid: who.uid, src: `staff:${o.device}`, at, tz: -new Date(at).getTimezoneOffset(), obs: o.obs };
  const h = fingerprint(bare);
  const max = o.max ?? MAX_CT;
  /* 先量（附签是一段不到 400 字节的 JWS，留 1 KiB）：太大的不去要附签。enc 32 字节 + AES-GCM 的 16 字节校验 */
  if (32 + new TextEncoder().encode(JSON.stringify(bare)).length + 1024 + 16 > max) return { ok: false, code: "toobig" };
  const a = await attest(h);
  if (!a.ok) return { ok: false, code: a.code };
  const plain = new TextEncoder().encode(JSON.stringify({ ...bare, sig: { att: a.body.att } }));
  if (32 + plain.length + 16 > max) return { ok: false, code: "toobig" };
  const sealed = await hpkeSeal(who.pk, plain, { info: INFO });
  const joined = new Uint8Array(sealed.enc.length + sealed.ct.length);
  joined.set(sealed.enc);
  joined.set(sealed.ct, sealed.enc.length);
  if (joined.length > max) return { ok: false, code: "toobig" };
  return { ok: true, id, ct: base64urlEncode(joined), bytes: joined.length, uid: who.uid };
}
