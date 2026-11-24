/* pol: the sync core (the health repo's docs/lan-sync.md §6), ported rule for rule from the desktop app's
   health-core/src/sync.rs: a device's inventory, the per-import fingerprints, the digest, the wire form with a
   bounded parser, and what one side wants from the other. Pure data: no network, no clock.

   Every value is written so Rust and JS agree byte for byte: integers in decimal (read from SQL as text, since
   they may pass 2^53), reals as the 16 hex digits of their IEEE-754 bits, text as `<UTF-8 byte length>:<text>`,
   null as `n`. Lines sort by UTF-8 bytes, never by UTF-16 code units. */

import { sha256 } from "@noble/hashes/sha2.js";
import { BIRTH, ETHNICITIES } from "../profile-values.ts";
import type { Db } from "./engine.ts";
import { HLC_SHIFT } from "./hlc.ts";
import { MAX_SKEW_MS, metaObj, setAtOf } from "./merge.ts";

const utf8 = new TextEncoder();
const SHA = /^[0-9a-f]{64}$/;

/** Compares two strings in UTF-8 byte order (code point order), without encoding them */
export function utf8Cmp(a: string, b: string): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    let x = a.charCodeAt(i);
    let y = b.charCodeAt(i);
    if (x === y) continue;
    /* surrogates (U+D800–DFFF, code points above U+FFFF) sort after U+E000–FFFF in UTF-8 */
    x += x >= 0xd800 && x <= 0xdfff ? 0x2000 : x >= 0xe000 ? -0x800 : 0;
    y += y >= 0xd800 && y <= 0xdfff ? 0x2000 : y >= 0xe000 ? -0x800 : 0;
    return x - y;
  }
  return a.length - b.length;
}

const utf8Len = (s: string): number => {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      n += 4;
      i++;
    } else n += 3;
  }
  return n;
};

/** `<byte length>:<text>` */
export const text = (s: string): string => `${utf8Len(s)}:${s}`;
const optText = (s: string | null): string => (s === null ? "n" : text(s));
const optInt = (s: string | null): string => (s === null ? "n" : s);

const bits = new DataView(new ArrayBuffer(8));
/** `<typeof> <value>`, typeof as SQLite names it. An integer arrives as its decimal text (CAST in the query) */
export function typed(type: string, v: unknown): string {
  switch (type) {
    case "integer":
      return `integer ${String(v)}`;
    case "real": {
      /* -0.0 and 0.0 are equal to SQLite: one encoding (merge-fixes R12) */
      const r = Number(v);
      bits.setFloat64(0, r === 0 ? 0 : r);
      return `real ${bits.getBigUint64(0).toString(16).padStart(16, "0")}`;
    }
    case "text":
      return `text ${text(String(v))}`;
    case "null":
      return "null n";
    default:
      throw new RangeError(`typeof ${type}`);
  }
}

const hex = (b: Uint8Array): string => {
  let s = "";
  for (const x of b) s += x.toString(16).padStart(2, "0");
  return s;
};

/** Sum modulo 2^256 of SHA-256 digests (big-endian): order-free, so rows need no sort */
function add256(acc: Uint8Array, h: Uint8Array): void {
  let carry = 0;
  for (let i = 31; i >= 0; i--) {
    const s = (acc[i] as number) + (h[i] as number) + carry;
    acc[i] = s & 0xff;
    carry = s >> 8;
  }
}

/** Rows read per query while scanning a table: the whole table never sits in memory */
const PAGE = 20_000;

/** Fingerprints of every done import, from one scan of each table (§6.2): import id → `<rows>:<sum>` */
export function fingerprints(db: Db): Map<number, string> {
  const acc = new Map<number, { n: number; h: Uint8Array }>();
  const add = (id: number, row: string) => {
    let e = acc.get(id);
    if (!e) {
      e = { n: 0, h: new Uint8Array(32) };
      acc.set(id, e);
    }
    e.n++;
    add256(e.h, sha256(utf8.encode(row)));
  };
  type O = {
    m: number;
    k: string;
    s: number;
    import_id: number;
    code: string;
    connector: string;
    external_id: string;
    end_ms: string | null;
    tz: string;
    t: string;
    v: unknown;
    detail: string | null;
  };
  /* keyset pages over the primary key (metric_id, start_ms, source_id) */
  const cols = `o.metric_id AS m, CAST(o.start_ms AS TEXT) AS k, o.source_id AS s, o.import_id, m.code, s.connector, s.external_id,
       CAST(o.end_ms AS TEXT) AS end_ms, CAST(o.tz_min AS TEXT) AS tz, typeof(o.value) AS t,
       CASE typeof(o.value) WHEN 'integer' THEN CAST(o.value AS TEXT) ELSE o.value END AS v, o.detail
     FROM observation o JOIN metric m ON m.id = o.metric_id JOIN source s ON s.id = o.source_id`;
  const first = db.prepare(`SELECT ${cols} ORDER BY o.metric_id, o.start_ms, o.source_id LIMIT ${PAGE}`);
  const next = db.prepare(
    `SELECT ${cols} WHERE (o.metric_id, o.start_ms, o.source_id) > (?, CAST(? AS INTEGER), ?) ORDER BY o.metric_id, o.start_ms, o.source_id LIMIT ${PAGE}`,
  );
  try {
    let rows = first.all<O>();
    while (rows.length) {
      for (const r of rows)
        add(
          Number(r.import_id),
          `o ${text(r.code)} ${text(r.connector)} ${text(r.external_id)} ${r.k} ${optInt(r.end_ms)} ${r.tz} ${typed(r.t, r.v)} ${optText(r.detail)}`,
        );
      if (rows.length < PAGE) break;
      const l = rows[rows.length - 1] as O;
      rows = next.all<O>([l.m, l.k, l.s]);
    }
  } finally {
    first.finalize();
    next.finalize();
  }
  for (const r of db.all<{ import_id: number; chrom: string; pos: string; rsid: string | null; genotype: string }>(
    "SELECT import_id, chrom, CAST(pos AS TEXT) AS pos, CAST(rsid AS TEXT) AS rsid, genotype FROM genotype",
  ))
    add(Number(r.import_id), `g ${text(r.chrom)} ${r.pos} ${optInt(r.rsid)} ${text(r.genotype)}`);
  for (const r of db.all<{ id: number; text: string }>("SELECT rowid AS id, text FROM report_text")) add(Number(r.id), `t ${text(r.text)}`);
  return new Map([...acc].map(([id, { n, h }]) => [id, `${n}:${hex(h)}`]));
}

export interface ImportLine {
  status: "done" | "review" | "erased";
  blob: string | null;
  /** `<rows>:<sum of row hashes>` for done imports, else null (`-`) */
  fp: string | null;
}

export interface Inventory {
  /** uid → line, for done, review and erased imports */
  imports: Map<string, ImportLine>;
  /** Section lines, each sorted bytewise */
  corrections: string[];
  settings: string[];
  aliases: string[];
  /** Files referenced here and missing here: import files and waveform pointers (section 5) */
  lacks: Set<string>;
  /** Imports being written here: never wanted (§6.4), and not sent */
  running: Set<string>;
}

export const emptyInventory = (): Inventory => ({
  imports: new Map(),
  corrections: [],
  settings: [],
  aliases: [],
  lacks: new Set(),
  running: new Set(),
});

const ZERO_FP = `0:${"0".repeat(64)}`;

/**
 * This device's inventory. `has` says whether a file is present here; `settings` are the lines of the synced
 * settings kept outside the database (`s profile`, `s whoop/stopped`, see settingLines).
 */
export function inventory(db: Db, has: (sha: string) => boolean, settings: readonly string[] = []): Inventory {
  const fps = fingerprints(db);
  const inv = emptyInventory();
  const imports: Array<[string, ImportLine]> = [];
  for (const r of db.all<{ id: number; uid: string; status: ImportLine["status"]; blob: string | null }>(
    "SELECT id, uid, status, blob FROM import WHERE status IN ('done', 'review', 'erased')",
  )) {
    /* a done import that owns nothing now still has a fingerprint: zero rows */
    const fp = r.status === "done" ? (fps.get(Number(r.id)) ?? ZERO_FP) : null;
    if (r.blob !== null && r.status !== "erased" && !has(r.blob)) inv.lacks.add(r.blob);
    imports.push([r.uid, { status: r.status, blob: r.blob, fp }]);
  }
  imports.sort((a, b) => utf8Cmp(a[0], b[0]));
  inv.imports = new Map(imports);
  for (const r of db.all<{ uid: string }>("SELECT uid FROM import WHERE status = 'running'")) inv.running.add(r.uid);
  /* waveform pointers (agg 'none' values naming a file) */
  for (const r of db.all<{ value: string }>(
    "SELECT DISTINCT value FROM observation WHERE metric_id IN (SELECT id FROM metric WHERE agg = 'none') AND typeof(value) = 'text'",
  ))
    if (SHA.test(r.value) && !has(r.value)) inv.lacks.add(r.value);
  inv.lacks = new Set([...inv.lacks].sort(utf8Cmp));
  inv.corrections = db
    .all<{ code: string; connector: string; external_id: string; k: string; at: string; t: string; v: unknown }>(
      `SELECT m.code, s.connector, s.external_id, CAST(c.start_ms AS TEXT) AS k, CAST(c.at AS TEXT) AS at, typeof(c.value) AS t,
              CASE typeof(c.value) WHEN 'integer' THEN CAST(c.value AS TEXT) ELSE c.value END AS v
         FROM correction c JOIN metric m ON m.id = c.metric_id JOIN source s ON s.id = c.source_id`,
    )
    .map((r) => `c ${text(r.code)} ${text(r.connector)} ${text(r.external_id)} ${r.k} ${r.at} ${typed(r.t, r.v)}`);
  inv.settings = db
    .all<{ connector: string; external_id: string; name: string; priority: string; meta: string | null }>(
      "SELECT connector, external_id, name, CAST(priority AS TEXT) AS priority, meta FROM source",
    )
    .map((r) => {
      const m = metaObj(r.meta);
      const by = typeof m.set_by === "string" ? m.set_by : "";
      return `s source ${text(r.connector)} ${text(r.external_id)} ${setAtOf(m)} ${text(by)} ${r.priority} ${text(r.name)}`;
    })
    .concat(settings);
  inv.aliases = db
    .all<{ alias: string; unit: string; code: string }>(
      "SELECT a.alias, a.unit, m.code FROM metric_alias a JOIN metric m ON m.id = a.metric_id",
    )
    .map((r) => `a ${text(r.alias)} ${text(r.unit)} ${text(r.code)}`);
  for (const v of [inv.corrections, inv.settings, inv.aliases]) v.sort(utf8Cmp);
  return inv;
}

/** The inventory text, sections in order (imports, corrections, settings, aliases), each line ending in `\n`.
    Missing files (`b` lines) are left out: they are wants, not data */
export function inventoryText(inv: Inventory): string {
  const out: string[] = [];
  for (const [uid, l] of inv.imports) out.push(`i ${uid} ${l.status} ${l.blob ?? "-"} ${l.fp ?? "-"}\n`);
  for (const l of [...inv.corrections, ...inv.settings, ...inv.aliases]) out.push(`${l}\n`);
  return out.join("");
}

/** SHA-256 of the text of sections 1–4 */
export const digest = (inv: Inventory): string => hex(sha256(utf8.encode(inventoryText(inv))));

/** What goes over the channel: the text, then a `b <sha>` line per missing file */
export function wire(inv: Inventory): string {
  let out = inventoryText(inv);
  for (const b of inv.lacks) out += `b ${b}\n`;
  return out;
}

/** At most this many lines in an inventory from the other side (§6.5) */
export const MAX_LINES = 500_000;

export class InventoryError extends Error {
  code: "bad_inventory" | "inventory_large";
  constructor(code: "bad_inventory" | "inventory_large", why: string) {
    super(`${code}: ${why}`);
    this.code = code;
  }
}

const SP = 0x20;
const NL = 0x0a;
const strict = new TextDecoder("utf-8", { fatal: true });
const isDigit = (c: number) => c >= 0x30 && c <= 0x39;
const isHex = (c: number) => isDigit(c) || (c >= 0x61 && c <= 0x66);
const ascii = (b: Uint8Array): string => String.fromCharCode(...b);
const bytesCmp = (a: Uint8Array, b: Uint8Array): number => {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return (a[i] as number) - (b[i] as number);
  return a.length - b.length;
};

/** A cursor over an inventory's bytes. Each read consumes one field and the single space before it (none before the line's tag) */
class Cur {
  i = 0;
  readonly s: Uint8Array;
  constructor(s: Uint8Array) {
    this.s = s;
  }

  /** The next space-free word; a leading space is consumed unless at the line start */
  word(): Uint8Array | null {
    const s = this.s;
    if (this.i > 0 && s[this.i - 1] !== NL) {
      if (s[this.i] !== SP) return null;
      this.i++;
    }
    const start = this.i;
    while (this.i < s.length && s[this.i] !== SP && s[this.i] !== NL) this.i++;
    return this.i > start ? s.subarray(start, this.i) : null;
  }

  int(): boolean {
    const w = this.word();
    if (!w) return false;
    const d = w[0] === 0x2d ? w.subarray(1) : w;
    return d.length > 0 && d.length <= 19 && d.every(isDigit);
  }

  /** `<byte length>:<bytes>` */
  text(): boolean {
    const s = this.s;
    if (s[this.i] !== SP) return false;
    this.i++;
    const start = this.i;
    while (this.i < s.length && isDigit(s[this.i] as number) && this.i - start < 10) this.i++;
    if (this.i === start || s[this.i] !== 0x3a) return false;
    const n = Number(ascii(s.subarray(start, this.i)));
    this.i++;
    const end = this.i + n;
    if (end > s.length) return false;
    try {
      strict.decode(s.subarray(this.i, end));
    } catch {
      return false;
    }
    this.i = end;
    return true;
  }

  typed(): boolean {
    const w = this.word();
    if (!w) return false;
    switch (ascii(w)) {
      case "integer":
        return this.int();
      case "real": {
        const r = this.word();
        return !!r && r.length === 16 && r.every(isHex);
      }
      case "text":
        return this.text();
      case "null": {
        const r = this.word();
        return !!r && r.length === 1 && r[0] === 0x6e;
      }
      default:
        return false;
    }
  }

  /** `i <uid> <status> <blob or -> <fp or ->` */
  importLine(inv: Inventory): boolean {
    const uid = this.word();
    /* merge-fixes P5: 1-64 bytes of printable ASCII */
    if (!uid || uid.length > 64 || !uid.every((b) => b >= 0x21 && b <= 0x7e)) return false;
    const status = this.word();
    const blob = this.word();
    const fp = this.word();
    if (!status || !blob || !fp) return false;
    const st = ascii(status);
    if (st !== "done" && st !== "review" && st !== "erased") return false;
    const b = ascii(blob);
    if (b !== "-" && !SHA.test(b)) return false;
    const f = ascii(fp);
    let fpv: string | null = null;
    if (f === "-" && st !== "done") fpv = null;
    else if (st === "done") {
      const c = f.indexOf(":");
      if (c < 0) return false;
      const n = f.slice(0, c);
      const h = f.slice(c + 1);
      if (!/^[0-9]{1,19}$/.test(n) || !SHA.test(h)) return false;
      fpv = f;
    } else return false;
    const u = ascii(uid);
    if (inv.imports.has(u)) return false;
    inv.imports.set(u, { status: st, blob: b === "-" ? null : b, fp: fpv });
    return true;
  }
}

const SECTION: Record<string, number> = { i: 1, c: 2, s: 3, a: 4, b: 5 };

/**
 * Reads the other side's inventory (untrusted): every line by its grammar, sections in order, each sorted bytewise
 * without repeats. Text fields are read by their byte length, so a newline inside one can't forge a line.
 */
export function parseInventory(bytes: Uint8Array): Inventory {
  const bad = (why: string) => new InventoryError("bad_inventory", why);
  const p = new Cur(bytes);
  const inv = emptyInventory();
  let section = 0;
  let last: Uint8Array | null = null;
  let lines = 0;
  while (p.i < bytes.length) {
    lines++;
    if (lines > MAX_LINES) throw new InventoryError("inventory_large", `over ${MAX_LINES} lines`);
    const start = p.i;
    const tag = p.word();
    const sec = tag ? SECTION[ascii(tag)] : undefined;
    if (sec === undefined) throw bad("tag");
    if (sec < section) throw bad("order");
    if (sec > section) {
      last = null;
      section = sec;
    }
    let ok: boolean;
    switch (sec) {
      case 1:
        ok = p.importLine(inv);
        break;
      case 2:
        ok = p.text() && p.text() && p.text() && p.int() && p.int() && p.typed();
        break;
      case 3: {
        const w = p.word();
        const k = w ? ascii(w) : "";
        ok =
          k === "source"
            ? p.text() && p.text() && p.int() && p.text() && p.int() && p.text()
            : k === "profile"
              ? p.int() && p.text() && p.text() && p.text() && p.text()
              : k === "whoop/stopped"
                ? p.int() && p.text() && p.int()
                : false;
        break;
      }
      case 4:
        ok = p.text() && p.text() && p.text();
        break;
      default: {
        const w = p.word();
        ok = !!w && w.length === 64 && w.every(isHex);
        if (ok) inv.lacks.add(ascii(w as Uint8Array));
      }
    }
    if (!ok || bytes[p.i] !== NL) throw bad("syntax");
    const line = bytes.subarray(start, p.i);
    p.i++;
    /* sorted for the compares to mean anything; import lines are sorted by uid, which their bytes follow */
    if (last && bytesCmp(last, line) >= 0) throw bad("order");
    last = line;
    if (sec >= 2 && sec <= 4) {
      let owned: string;
      try {
        owned = strict.decode(line);
      } catch {
        throw bad("utf8");
      }
      (sec === 2 ? inv.corrections : sec === 3 ? inv.settings : inv.aliases).push(owned);
    }
  }
  return inv;
}

/** What this side asks the other for (§6.4) */
export interface Want {
  imports: string[];
  corrections: boolean;
  settings: boolean;
  aliases: boolean;
  blobs: string[];
}

export const wantIsEmpty = (w: Want): boolean => !w.imports.length && !w.corrections && !w.settings && !w.aliases && !w.blobs.length;

const sameLines = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((l, i) => l === b[i]);

/** Compares this side's inventory with the other's. `skip` holds uids a negative cache keeps out (§6.4) */
export function wants(local: Inventory, remote: Inventory, skip: (uid: string) => boolean = () => false): Want {
  const w: Want = { imports: [], corrections: false, settings: false, aliases: false, blobs: [] };
  for (const [uid, r] of remote.imports) {
    /* being written here: its own writer finishes it (§6.4) */
    if (local.running.has(uid)) continue;
    const l = local.imports.get(uid);
    let want: boolean;
    if (!l) want = true;
    else if (r.status === "erased") want = l.status !== "erased";
    else if (l.status === "done" && r.status === "done") want = l.fp !== r.fp || l.blob !== r.blob;
    else if (l.status === "review" && r.status === "done") want = true;
    /* the same review on both sides: only its file can differ (merge-fixes R6b) */ else if (l.status === "review" && r.status === "review")
      want = l.blob !== r.blob;
    else want = false;
    if (want && !skip(uid)) w.imports.push(uid);
  }
  w.corrections = !sameLines(local.corrections, remote.corrections);
  w.settings = !sameLines(local.settings, remote.settings);
  w.aliases = !sameLines(local.aliases, remote.aliases);
  /* a file missing here and not missing there; waveform pointers aren't listed, so the other side may simply not
     reference it: it sends what it has, and the session's negative cache keeps the rest out (§6.4) */
  w.blobs = [...local.lacks].filter((b) => !remote.lacks.has(b));
  return w;
}

/** A synced setting's clock (§8): `set_at` an HLC as a decimal string (merge-fixes G5), `set_by` a device id */
export interface Stamp {
  set_at: string;
  set_by: string;
}
export interface ProfileSetting extends Stamp {
  birth?: string;
  gender?: string;
  ethnicity?: string;
}
export interface StoppedSetting extends Stamp {
  /** When WHOOP stopped (ms) */
  at: number;
}
/** The `settings` message (§6.3) and what this device keeps of it */
export interface Settings {
  profile?: ProfileSetting;
  whoop_stopped?: StoppedSetting;
}

/** The synced settings kept outside the database as inventory lines (section 3), field by field so Rust and JS
    write the same bytes. Both lines are always present: an unset setting is `0`, empty text and `0` */
export function settingLines(s: Settings): string[] {
  const p = s.profile;
  const w = s.whoop_stopped;
  return [
    `s profile ${p?.set_at ?? "0"} ${text(p?.set_by ?? "")} ${text(p?.birth ?? "")} ${text(p?.gender ?? "")} ${text(p?.ethnicity ?? "")}`,
    `s whoop/stopped ${w?.set_at ?? "0"} ${text(w?.set_by ?? "")} ${w?.at ?? 0}`,
  ];
}

// ---- synced settings kept outside the database (§8) -----------------------------------------------------------

const SET_AT = /^(0|[1-9][0-9]{0,18})$/;
const I64_MAX = (1n << 63n) - 1n;
const PRINTABLE = /^[\x21-\x7e]*$/;

/** The next HLC for a change on this device (the desktop's correction::next_at): above every correction and every
    source stamp here that isn't from more than MAX_SKEW_MS ahead */
export function nextAt(db: Db, now: number): bigint {
  const limit = BigInt(Math.max(0, Math.floor(now)) + MAX_SKEW_MS) << HLC_SHIFT;
  const row = db.all<{ m: string | null }>(
    `SELECT CAST(max(m) AS TEXT) AS m FROM (SELECT max(at) AS m FROM correction
       UNION ALL SELECT max(s) FROM (
         SELECT CAST(v AS INTEGER) AS s FROM (
           SELECT CASE WHEN json_valid(meta) AND json_type(meta, '$.set_at') = 'text' THEN json_extract(meta, '$.set_at') END AS v FROM source)
          WHERE v GLOB '[1-9]*' AND v NOT GLOB '*[^0-9]*' AND length(v) <= 19) WHERE s <= CAST(? AS INTEGER))`,
    [limit.toString()],
  )[0];
  const last = row?.m ? BigInt(row.m) : 0n;
  const wall = BigInt(Math.max(0, Math.floor(now))) << HLC_SHIFT;
  return wall > last ? wall : last + 1n;
}

/** The next stamp for a setting kept outside the database (the desktop's next_stamp): above `dbNext` (nextAt) and
    above every stamp the settings here carry */
export function nextStamp(dbNext: bigint, here: Settings): bigint {
  let top = -1n;
  for (const s of [here.profile, here.whoop_stopped]) if (s && SET_AT.test(s.set_at) && BigInt(s.set_at) > top) top = BigInt(s.set_at);
  return dbNext > top + 1n ? dbNext : top + 1n;
}

/** null: malformed; false: from more than MAX_SKEW_MS ahead (retried later); true: taken */
function stampOk(s: Stamp, now: number): boolean | null {
  if (!SET_AT.test(s.set_at) || BigInt(s.set_at) > I64_MAX) return null;
  const at = BigInt(s.set_at);
  /* unstamped (0, "") or a real stamp: set_by is a device id, printable ASCII */
  if (s.set_by.length > 64 || !PRINTABLE.test(s.set_by) || (at === 0n) !== (s.set_by === "")) return null;
  return at <= BigInt(Math.max(0, Math.floor(now)) + MAX_SKEW_MS) << HLC_SHIFT;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const onlyKeys = (o: Record<string, unknown>, keys: readonly string[]) => Object.keys(o).every((k) => keys.includes(k));

/**
 * The `settings` message as it arrives (untrusted): its shape, as the desktop's serde reads it (no unknown fields,
 * a null field is absent, set_at a decimal string). Throws on anything else; the values are checked by applySettings.
 */
export function readSettings(v: unknown): Settings {
  const bad = () => new RangeError("sync_message");
  if (!isObj(v) || !onlyKeys(v, ["t", "profile", "whoop_stopped"])) throw bad();
  const out: Settings = {};
  const stamp = (o: Record<string, unknown>): Stamp => {
    if (typeof o.set_at !== "string" || typeof o.set_by !== "string") throw bad();
    return { set_at: o.set_at, set_by: o.set_by };
  };
  if (v.profile != null) {
    const p = v.profile;
    if (!isObj(p) || !onlyKeys(p, ["set_at", "set_by", "birth", "gender", "ethnicity"])) throw bad();
    const r: ProfileSetting = stamp(p);
    for (const k of ["birth", "gender", "ethnicity"] as const) {
      const x = p[k];
      if (x == null) continue;
      if (typeof x !== "string") throw bad();
      r[k] = x;
    }
    out.profile = r;
  }
  if (v.whoop_stopped != null) {
    const w = v.whoop_stopped;
    if (!isObj(w) || !onlyKeys(w, ["at", "set_at", "set_by"]) || !Number.isSafeInteger(w.at)) throw bad();
    out.whoop_stopped = { at: w.at as number, ...stamp(w) };
  }
  return out;
}

/** What this device holds of the synced settings, and its WHOOP connection (null: none; connectedAt absent: a
    connection made before connectedAt was kept, or a sign-in still pending) */
export interface SettingsHere extends Settings {
  whoop: { connectedAt?: number } | null;
}

export interface SettingsApplied {
  profile: boolean;
  whoop_stopped: boolean;
  /** WHOOP was connected here before the other device stopped it: disconnect here too */
  whoop_disconnected: boolean;
  /** A stamp from the future or a malformed value (the negative cache keeps it out) */
  refused: boolean;
}

const profileKey = (p: ProfileSetting | undefined): [bigint, string, string[]] => [
  p ? BigInt(p.set_at) : 0n,
  p?.set_by ?? "",
  [p?.birth ?? "", p?.gender ?? "", p?.ethnicity ?? ""],
];
function cmpKey(a: [bigint, string, (string | number)[]], b: [bigint, string, (string | number)[]]): number {
  if (a[0] !== b[0]) return a[0] > b[0] ? 1 : -1;
  const by = utf8Cmp(a[1], b[1]);
  if (by) return by;
  for (let i = 0; i < a[2].length; i++) {
    const x = a[2][i] as string | number;
    const y = b[2][i] as string | number;
    const c = typeof x === "number" ? Math.sign(x - (y as number)) : utf8Cmp(x, y as string);
    if (c) return c;
  }
  return 0;
}

/**
 * Takes each incoming setting whose (set_at, set_by, value) is larger than the one here (§6.4), as the desktop's
 * apply_settings. Untrusted input: every field is checked, and a stamp from the future is refused. Returns the
 * settings to keep and what changed; the caller stores them and disconnects WHOOP when told to.
 */
export function applySettings(here: SettingsHere, incoming: Settings, now: number): { next: SettingsHere; applied: SettingsApplied } {
  const next: SettingsHere = { ...here };
  const applied: SettingsApplied = { profile: false, whoop_stopped: false, whoop_disconnected: false, refused: false };
  const p = incoming.profile;
  if (p) {
    const valid =
      (p.birth === undefined || BIRTH.test(p.birth)) &&
      (p.gender === undefined || p.gender === "Male" || p.gender === "Female") &&
      (p.ethnicity === undefined || (ETHNICITIES as readonly string[]).includes(p.ethnicity));
    if (stampOk(p, now) === true && valid) {
      if (cmpKey(profileKey(p), profileKey(here.profile)) > 0) {
        next.profile = { ...p };
        applied.profile = true;
      }
    } else applied.refused = true;
  }
  const w = incoming.whoop_stopped;
  if (w) {
    if (stampOk(w, now) === true && w.at >= 0 && w.at <= now + MAX_SKEW_MS) {
      const mine = here.whoop_stopped;
      const k = (s: StoppedSetting | undefined): [bigint, string, number[]] => [s ? BigInt(s.set_at) : 0n, s?.set_by ?? "", [s?.at ?? 0]];
      if (cmpKey(k(w), k(mine)) > 0) {
        next.whoop_stopped = { ...w };
        applied.whoop_stopped = true;
        if (here.whoop && (here.whoop.connectedAt === undefined || here.whoop.connectedAt < w.at)) {
          next.whoop = null;
          applied.whoop_disconnected = true;
        }
      }
    } else applied.refused = true;
  }
  return { next, applied };
}

// ---- sync state (§9): per device, never synced, never in backups -------------------------------------------------

export interface Peer {
  name: string;
  last_seen: number;
  last_synced?: number;
  up_to_date: boolean;
}
/** Something wanted from `peer` that a merge couldn't make equal: not wanted again while both sides stay as they were */
export interface Skip {
  peer: string;
  /** `i <uid>`, `c`, `s`, `a` or `b <sha>` */
  what: string;
  local: string;
  remote: string;
  /** Retried after this time (ms) */
  until?: number;
}
export interface SyncState {
  /** "Sync on this network" (on by default) */
  enabled: boolean;
  /** The person allowed this device's first sync (§10) */
  joined: boolean;
  /** "Not now" on a large erase: no sync until the person continues */
  paused: boolean;
  peers: Record<string, Peer>;
  skip: Skip[];
  /** Split imports received in part: uid → where the next part starts */
  resume: Record<string, { code: string; start_ms: number }>;
}

export const defaultSyncState = (): SyncState => ({ enabled: true, joined: false, paused: false, peers: {}, skip: [], resume: {} });

/** The stored sync state, with defaults for fields it doesn't have yet. A damaged one (a field of the wrong shape)
    resets whole, as the desktop's load_or_reset: it costs only a resend and asking to join again, the safe side */
export function readSyncState(v: unknown): SyncState {
  const d = defaultSyncState();
  if (v === undefined) return d;
  if (!isObj(v)) return d;
  const str = (x: unknown) => typeof x === "string";
  const int = (x: unknown) => Number.isSafeInteger(x);
  const bool = (x: unknown) => x === undefined || typeof x === "boolean";
  const peers = v.peers ?? {};
  const skip = v.skip ?? [];
  const resume = v.resume ?? {};
  const ok =
    bool(v.enabled) &&
    bool(v.joined) &&
    bool(v.paused) &&
    isObj(peers) &&
    Object.values(peers).every(
      (p) =>
        isObj(p) &&
        (p.name === undefined || str(p.name)) &&
        (p.last_seen === undefined || int(p.last_seen)) &&
        (p.last_synced === undefined || int(p.last_synced)) &&
        bool(p.up_to_date),
    ) &&
    Array.isArray(skip) &&
    skip.every((k) => isObj(k) && str(k.peer) && str(k.what) && str(k.local) && str(k.remote) && (k.until === undefined || int(k.until))) &&
    isObj(resume) &&
    Object.values(resume).every((c) => isObj(c) && str(c.code) && int(c.start_ms));
  if (!ok) return d;
  const ps: Record<string, Peer> = {};
  for (const [id, p] of Object.entries(peers as Record<string, Record<string, unknown>>))
    ps[id] = {
      name: (p.name as string | undefined) ?? "",
      last_seen: (p.last_seen as number | undefined) ?? 0,
      ...(p.last_synced !== undefined ? { last_synced: p.last_synced as number } : {}),
      up_to_date: p.up_to_date === true,
    };
  return {
    enabled: v.enabled !== false,
    joined: v.joined === true,
    paused: v.paused === true,
    peers: ps,
    skip: (skip as Skip[]).map((k) => ({
      peer: k.peer,
      what: k.what,
      local: k.local,
      remote: k.remote,
      ...(k.until !== undefined ? { until: k.until } : {}),
    })),
    resume: Object.fromEntries(
      Object.entries(resume as Record<string, { code: string; start_ms: number }>).map(([u, c]) => [
        u,
        { code: c.code, start_ms: c.start_ms },
      ]),
    ),
  };
}
