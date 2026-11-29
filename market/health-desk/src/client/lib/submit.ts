import { base64urlEncode, sha256, toHex, utf8 } from "@pol/zu";
import type { Code } from "./desk.ts";
import { hpkeSeal } from "./hpke.ts";
import { CATALOG, type CatalogRow } from "./metrics/catalog.data.ts";
import { allowedUnits } from "./metrics/units.ts";
import { decodeIdentity } from "./qr.ts";

const MAX_DEPTH = 400;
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
const fingerprint = (v: unknown): string => toHex(sha256(utf8(canon(v, 0))));

const MAX_CT = 8 * 1024 * 1024;
const INFO = new TextEncoder().encode("sibian-health-1");
const MAX_ROWS = 50;

export interface ManualObs {
  code: string;
  v: number | string;
  u?: string;
}

type EntryError = "metric" | "value" | "unit";
/** 表单里的一行：metric 是目录里的一条，value 是打的字，unit 是选的单位（多单位的指标不选就是空） */
export interface Entry {
  metric: CatalogRow | null;
  value: string;
  unit: string;
}

const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

/** 这个指标可选的单位，规范单位在最前；只有一个就不用选 */
export const unitsOf = (m: CatalogRow): string[] => allowedUnits({ code: m[0], unit: m[2] });

function entryToObs(e: Entry): { ok: true; obs: ManualObs } | { ok: false; code: EntryError } {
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
    if (!text) return { ok: false, code: "value" };
    v = text;
  } else if (NUMBER.test(text) && Number.isFinite(Number(text))) {
    const n = Number(text);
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

type SubmitFailure = "qr" | "empty" | "toobig" | Code;
/** ct：b64url(enc（32 字节）‖ AES-GCM 的密文) */
export type Built = { ok: true; id: string; ct: string; bytes: number; uid: string } | { ok: false; code: SubmitFailure };

interface BuildOptions {
  readonly qr: string;
  readonly device: string;
  readonly obs: readonly ManualObs[];
  readonly at: number;
  readonly id: string;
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
