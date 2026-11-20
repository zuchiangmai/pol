/* 读 SQLite 的库文件：只读、不改，整个文件在内存里（Uint8Array）。用在 Health Connect 的导出上（一个没加密的 SQLite 库）。
   只认普通的表（带 rowid 的 b 树），WITHOUT ROWID 的表和索引跳过；溢出页、INTEGER PRIMARY KEY、后来加的列都认。
   格式照 https://www.sqlite.org/fileformat2.html。不拉一整个 SQLite 的 wasm 进来：要的只是把几张表按行读出来。 */

/** One value in a row: SQLite's NULL, an integer or a real, a text, a blob. */
export type SqlValue = null | number | string | Uint8Array;

/** A table: its name and its columns, in order. */
export interface SqlTable {
  readonly name: string;
  readonly columns: readonly string[];
}

/** A database opened for reading. */
export interface SqlFile {
  tables(): SqlTable[];
  /** Each row of a table, by column name; the INTEGER PRIMARY KEY column is the rowid. */
  rows(name: string): Iterable<Record<string, SqlValue>>;
}

interface Columns {
  readonly columns: string[];
  /** The column that is the rowid's alias, or -1. */
  readonly key: number;
  readonly defaults: SqlValue[];
}

const MAGIC = "SQLite format 3\u0000";

/* 记录头里的 varint 和页上的一样，只是在一段单独的字节上 */
function varintAt(bytes: Uint8Array, p: number): [number, number] {
  let v = 0;
  for (let i = 0; i < 8; i++) {
    const b = bytes[p + i] ?? 0;
    v = v * 128 + (b & 0x7f);
    if (b < 0x80) return [v, i + 1];
  }
  return [v * 256 + (bytes[p + 8] ?? 0), 9];
}

export function open(buf: Uint8Array): SqlFile {
  if (buf.length < 100 || new TextDecoder().decode(buf.subarray(0, 16)) !== MAGIC) throw new Error("not a sqlite file");
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const raw = dv.getUint16(16);
  const pageSize = raw === 1 ? 65536 : raw;
  const usable = pageSize - (buf[20] ?? 0);
  const enc = dv.getUint32(56);
  const text = new TextDecoder(enc === 2 ? "utf-16le" : enc === 3 ? "utf-16be" : "utf-8");
  const pageAt = (n: number): number => (n - 1) * pageSize;
  const byte = (p: number): number => buf[p] ?? 0;

  /* 一格的内容：本页放不下的接在溢出页上 */
  function payload(p: number, size: number): Uint8Array {
    const most = usable - 35;
    if (size <= most) return buf.subarray(p, p + size);
    const least = Math.floor(((usable - 12) * 32) / 255) - 23;
    const k = least + ((size - least) % (usable - 4));
    const here = k <= most ? k : least;
    const out = new Uint8Array(size);
    out.set(buf.subarray(p, p + here));
    let got = here;
    let next = dv.getUint32(p + here);
    let guard = 0;
    while (got < size && next && guard++ < 1e7) {
      const at = pageAt(next);
      const take = Math.min(usable - 4, size - got);
      out.set(buf.subarray(at + 4, at + 4 + take), got);
      got += take;
      next = dv.getUint32(at);
    }
    return out;
  }

  /* 一条记录：头里是每一列的类型，后面是值 */
  function record(bytes: Uint8Array): SqlValue[] {
    const d = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const [headLen, first] = varintAt(bytes, 0);
    let n = first;
    const types: number[] = [];
    while (n < headLen) {
      const [t, m] = varintAt(bytes, n);
      types.push(t);
      n += m;
    }
    let p = headLen;
    return types.map((t): SqlValue => {
      if (t === 0) return null;
      if (t === 8) return 0;
      if (t === 9) return 1;
      if (t >= 1 && t <= 6) {
        const len = [0, 1, 2, 3, 4, 6, 8][t] ?? 0;
        let v = 0n;
        for (let i = 0; i < len; i++) v = (v << 8n) | BigInt(bytes[p + i] ?? 0);
        if ((bytes[p] ?? 0) & 0x80) v -= 1n << BigInt(len * 8);
        p += len;
        return Number(v);
      }
      if (t === 7) {
        const v = d.getFloat64(p);
        p += 8;
        return v;
      }
      const len = (t - (t % 2 ? 13 : 12)) / 2;
      const v = bytes.subarray(p, p + len);
      p += len;
      return t % 2 ? text.decode(v) : v;
    });
  }

  /* 一棵表的 b 树，从根页起按 rowid 的次序一行一行给出来：[rowid, 各列] */
  function* walk(root: number): Generator<[number, SqlValue[]]> {
    const stack = [root];
    const seen = new Set<number>();
    while (stack.length) {
      const page = stack.pop() as number;
      if (seen.has(page) || page < 1 || pageAt(page) >= buf.length) continue;
      seen.add(page);
      const base = pageAt(page);
      const head = page === 1 ? base + 100 : base;
      const kind = byte(head);
      const cells = dv.getUint16(head + 3);
      if (kind === 5) {
        const kids: number[] = [];
        for (let i = 0; i < cells; i++) kids.push(dv.getUint32(base + dv.getUint16(head + 12 + i * 2)));
        kids.push(dv.getUint32(head + 8));
        for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i] as number);
      } else if (kind === 13) {
        for (let i = 0; i < cells; i++) {
          let p = base + dv.getUint16(head + 8 + i * 2);
          const [size, a] = varintAt(buf, p);
          p += a;
          const [rowid, b] = varintAt(buf, p);
          p += b;
          yield [rowid, record(payload(p, size))];
        }
      }
    }
  }

  /* sqlite_master：每张表的根页和建表语句，从建表语句里拿到列名 */
  const tables = new Map<string, { readonly name: string; readonly root: number } & Columns>();
  for (const [, row] of walk(1)) {
    const [type, name, , rootpage, sql] = row;
    if (type !== "table" || typeof name !== "string" || typeof rootpage !== "number") continue;
    if (typeof sql !== "string" || /WITHOUT\s+ROWID\s*$/i.test(sql)) continue;
    tables.set(name, { name, root: rootpage, ...columnsOf(sql) });
  }

  return {
    tables: () => [...tables.values()].map((x) => ({ name: x.name, columns: x.columns.slice() })),
    *rows(name) {
      const t = tables.get(name);
      if (!t) return;
      for (const [rowid, vals] of walk(t.root)) {
        const o: Record<string, SqlValue> = {};
        /* 记录里的值比列少：是后加的列（ALTER TABLE ADD COLUMN 不改写旧行），取建表语句里写的默认值（fileformat2 §2.1） */
        t.columns.forEach((c, i) => {
          o[c] = i === t.key ? rowid : i < vals.length ? (vals[i] ?? null) : (t.defaults[i] ?? null);
        });
        yield o;
      }
    },
  };
}

/* 从 CREATE TABLE 里拿列名、每一列的默认值，和哪一列是 rowid 的别名（类型正好是 INTEGER 的 PRIMARY KEY）。
   后加的列（ALTER TABLE ADD COLUMN）会接在这句建表语句里，默认值也写在里面 */
export function columnsOf(sql: string): Columns {
  const from = sql.indexOf("(");
  const to = sql.lastIndexOf(")");
  const body = sql.slice(from + 1, to);
  const parts: string[] = [];
  let depth = 0;
  let cur = "";
  let quote = "";
  for (const ch of body) {
    if (quote) {
      cur += ch;
      if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === "[") {
      quote = "]";
      cur += ch;
      continue;
    }
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) {
      parts.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur);
  const columns: string[] = [];
  const defaults: SqlValue[] = [];
  let key = -1;
  for (const part of parts) {
    const def = part.trim();
    if (/^(CONSTRAINT|PRIMARY|UNIQUE|CHECK|FOREIGN)\b/i.test(def)) continue;
    const m = /^("([^"]+)"|`([^`]+)`|\[([^\]]+)\]|'([^']+)'|(\S+))\s*(.*)$/s.exec(def);
    if (!m) continue;
    const name = m[2] ?? m[3] ?? m[4] ?? m[5] ?? m[6] ?? "";
    const rest = m[7] ?? "";
    if (/^INTEGER\s+PRIMARY\s+KEY\b/i.test(rest) && !/\bDESC\b/i.test(rest)) key = columns.length;
    columns.push(name);
    defaults.push(defaultOf(rest));
  }
  return { columns, key, defaults };
}

/* 列定义里（列名后面那一段）括号和引号以外的词：[大写的词, 起, 止] */
function* words(def: string): Generator<[string, number, number]> {
  let depth = 0;
  let quote = "";
  for (let i = 0; i < def.length; i++) {
    const ch = def[i] as string;
    if (quote) {
      if (ch === quote) quote = "";
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "[") {
      quote = "]";
      continue;
    }
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    else if (!depth && /[A-Za-z_]/.test(ch) && !/\w/.test(def[i - 1] ?? "")) {
      const w = (/^\w+/.exec(def.slice(i)) as RegExpExecArray)[0];
      yield [w.toUpperCase(), i, i + w.length];
      i += w.length - 1;
    }
  }
}

/* 一列的默认值。后加的列只许拿常量当默认值：数（可带正负号、十六进制）、带引号的字、X'..' 的字节、NULL、TRUE/FALSE，可以套一层括号；
   不带引号的词、双引号里的也当字（SQLite 就这么认）。CURRENT_TIMESTAMP 这类不是常量的当 null——后加的列本来就不许用它们。
   再照这一列的类型亲和性转（datatype3 §3）：数字类的列里像数的字当数；文字类的列里整数写成十进制，带小数点、指数的照写的原样 */
const CONSTRAINT = new Set([
  "CONSTRAINT",
  "PRIMARY",
  "NOT",
  "NULL",
  "UNIQUE",
  "CHECK",
  "DEFAULT",
  "COLLATE",
  "REFERENCES",
  "GENERATED",
  "AS",
]);
const NUMERIC_TEXT = /^\s*[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?\s*$/;
function defaultOf(def: string): SqlValue {
  let type: string | null = null;
  let at = -1;
  for (const [w, i, j] of words(def)) {
    if (type === null && CONSTRAINT.has(w)) type = def.slice(0, i);
    if (w === "DEFAULT") {
      at = j;
      break;
    }
  }
  if (at < 0) return null;
  const lit = literal(def.slice(at).trim());
  if (!lit || lit.v === null) return null;
  const aff = affinity(type ?? def);
  if (lit.kind === "blob" || aff === "blob") return lit.v;
  if (aff === "text") return lit.kind === "text" ? lit.v : lit.kind === "real" ? (lit.raw ?? String(lit.v)) : String(lit.v);
  return lit.kind === "text" && typeof lit.v === "string" && NUMERIC_TEXT.test(lit.v) ? Number(lit.v) : lit.v;
}

/* 列的类型亲和性（datatype3 §3.1）：按类型名里的字挑，次序要紧 */
function affinity(type: string): "integer" | "text" | "blob" | "real" | "numeric" {
  const t = type.toUpperCase();
  if (t.includes("INT")) return "integer";
  if (/CHAR|CLOB|TEXT/.test(t)) return "text";
  if (t.includes("BLOB") || !t.trim()) return "blob";
  if (/REAL|FLOA|DOUB/.test(t)) return "real";
  return "numeric";
}

/** A constant written in SQL: what kind, its value, how it was written (for a real), and how many characters it took. */
interface Literal {
  readonly kind: "text" | "blob" | "int" | "real";
  readonly v: SqlValue;
  readonly raw?: string;
  readonly len: number;
}

/* 默认值那一个常量，认不出返回 null */
function literal(s: string): Literal | null {
  let m: RegExpExecArray | null;
  if (s[0] === "(") {
    let depth = 0;
    let quote = "";
    let end = -1;
    for (let i = 0; i < s.length && end < 0; i++) {
      const ch = s[i];
      if (quote) {
        if (ch === quote) quote = "";
        continue;
      }
      if (ch === "'" || ch === '"') quote = ch;
      else if (ch === "(") depth++;
      else if (ch === ")" && --depth === 0) end = i;
    }
    const inner = end < 0 ? "" : s.slice(1, end).trim();
    const lit = inner ? literal(inner) : null;
    return lit && lit.len === inner.length ? { ...lit, len: end + 1 } : null;
  }
  m = /^'((?:[^']|'')*)'/.exec(s);
  if (m) return { kind: "text", v: (m[1] ?? "").replace(/''/g, "'"), len: m[0].length };
  m = /^[xX]'([0-9a-fA-F]*)'/.exec(s);
  if (m) {
    const hex = m[1] ?? "";
    if (hex.length % 2) return null;
    return { kind: "blob", v: Uint8Array.from(hex.match(/../g) ?? [], (h) => Number.parseInt(h, 16)), len: m[0].length };
  }
  m = /^([+-])?\s*(0[xX][0-9a-fA-F]+|(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?)(?![\w.])/.exec(s);
  if (m) {
    const neg = m[1] === "-";
    const tok = m[2] ?? "";
    if (/^0x/i.test(tok)) {
      const v = Number(BigInt.asIntN(64, BigInt(tok)));
      return { kind: "int", v: neg ? -v : v, len: m[0].length };
    }
    return { kind: /[.eE]/.test(tok) ? "real" : "int", v: neg ? -Number(tok) : Number(tok), raw: (neg ? "-" : "") + tok, len: m[0].length };
  }
  m = /^(NULL|TRUE|FALSE|CURRENT_TIME|CURRENT_DATE|CURRENT_TIMESTAMP)\b/i.exec(s);
  if (m) {
    const w = (m[1] ?? "").toUpperCase();
    return { kind: "int", v: w === "TRUE" ? 1 : w === "FALSE" ? 0 : null, len: m[0].length };
  }
  m = /^"((?:[^"]|"")*)"/.exec(s);
  if (m) return { kind: "text", v: (m[1] ?? "").replace(/""/g, '"'), len: m[0].length };
  m = /^`((?:[^`]|``)*)`/.exec(s);
  if (m) return { kind: "text", v: (m[1] ?? "").replace(/``/g, "`"), len: m[0].length };
  m = /^\[([^\]]*)\]/.exec(s);
  if (m) return { kind: "text", v: m[1] ?? "", len: m[0].length };
  m = /^[A-Za-z_]\w*/.exec(s);
  if (m) return { kind: "text", v: m[0], len: m[0].length };
  return null;
}
