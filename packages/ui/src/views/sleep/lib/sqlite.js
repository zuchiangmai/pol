/* 读 SQLite 的库文件：只读、不改，整个文件在内存里（Uint8Array）。用在 Health Connect 的导出上（一个没加密的 SQLite 库）。
   只认普通的表（带 rowid 的 b 树），WITHOUT ROWID 的表和索引跳过；溢出页、INTEGER PRIMARY KEY、后来加的列都认。
   格式照 https://www.sqlite.org/fileformat2.html。不拉一整个 SQLite 的 wasm 进来：要的只是把几张表按行读出来。 */

const MAGIC = "SQLite format 3\0";

export function open(buf) {
  if (buf.length < 100 || new TextDecoder().decode(buf.subarray(0, 16)) !== MAGIC) throw new Error("not a sqlite file");
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const raw = dv.getUint16(16);
  const pageSize = raw === 1 ? 65536 : raw;
  const usable = pageSize - buf[20];
  const enc = dv.getUint32(56);
  const text = new TextDecoder(enc === 2 ? "utf-16le" : enc === 3 ? "utf-16be" : "utf-8");
  const pageAt = (n) => (n - 1) * pageSize;

  function varint(p) {
    let v = 0;
    for (let i = 0; i < 8; i++) {
      const b = buf[p + i];
      v = v * 128 + (b & 0x7f);
      if (b < 0x80) return [v, i + 1];
    }
    return [v * 256 + buf[p + 8], 9];
  }

  /* 一格的内容：本页放不下的接在溢出页上 */
  function payload(p, size) {
    const most = usable - 35;
    if (size <= most) return buf.subarray(p, p + size);
    const least = Math.floor(((usable - 12) * 32) / 255) - 23;
    const k = least + ((size - least) % (usable - 4));
    const here = k <= most ? k : least;
    const out = new Uint8Array(size);
    out.set(buf.subarray(p, p + here));
    let got = here, next = dv.getUint32(p + here), guard = 0;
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
  function record(bytes) {
    const d = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let [headLen, n] = varint2(bytes, 0);
    const types = [];
    while (n < headLen) { const [t, m] = varint2(bytes, n); types.push(t); n += m; }
    let p = headLen;
    return types.map((t) => {
      if (t === 0) return null;
      if (t === 8) return 0;
      if (t === 9) return 1;
      if (t >= 1 && t <= 6) {
        const len = [0, 1, 2, 3, 4, 6, 8][t];
        let v = 0n;
        for (let i = 0; i < len; i++) v = (v << 8n) | BigInt(bytes[p + i]);
        if (bytes[p] & 0x80) v -= 1n << BigInt(len * 8);
        p += len;
        return Number(v);
      }
      if (t === 7) { const v = d.getFloat64(p); p += 8; return v; }
      const len = (t - (t % 2 ? 13 : 12)) / 2;
      const v = bytes.subarray(p, p + len);
      p += len;
      return t % 2 ? text.decode(v) : v;
    });
  }

  /* 一棵表的 b 树，从根页起按 rowid 的次序一行一行给出来：[rowid, 各列] */
  function* walk(root) {
    const stack = [root], seen = new Set();
    while (stack.length) {
      const page = stack.pop();
      if (seen.has(page) || page < 1 || pageAt(page) >= buf.length) continue;
      seen.add(page);
      const base = pageAt(page), head = page === 1 ? base + 100 : base;
      const kind = buf[head], cells = dv.getUint16(head + 3);
      if (kind === 5) {
        const kids = [];
        for (let i = 0; i < cells; i++) kids.push(dv.getUint32(base + dv.getUint16(head + 12 + i * 2)));
        kids.push(dv.getUint32(head + 8));
        for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
      } else if (kind === 13) {
        for (let i = 0; i < cells; i++) {
          let p = base + dv.getUint16(head + 8 + i * 2);
          const [size, a] = varint(p); p += a;
          const [rowid, b] = varint(p); p += b;
          yield [rowid, record(payload(p, size))];
        }
      }
    }
  }

  /* sqlite_master：每张表的根页和建表语句，从建表语句里拿到列名 */
  const tables = new Map();
  for (const [, row] of walk(1)) {
    const [type, name, , rootpage, sql] = row;
    if (type !== "table" || typeof sql !== "string" || /WITHOUT\s+ROWID\s*$/i.test(sql)) continue;
    tables.set(name, { name, root: rootpage, ...columnsOf(sql) });
  }

  return {
    tables: () => [...tables.values()].map((x) => ({ name: x.name, columns: x.columns.slice() })),
    /* 一张表的每一行，按列名给成对象；INTEGER PRIMARY KEY 那一列就是 rowid */
    *rows(name) {
      const t = tables.get(name);
      if (!t) return;
      for (const [rowid, vals] of walk(t.root)) {
        const o = {};
        /* 记录里的值比列少：是后加的列（ALTER TABLE ADD COLUMN 不改写旧行），取建表语句里写的默认值（fileformat2 §2.1） */
        t.columns.forEach((c, i) => { o[c] = i === t.key ? rowid : i < vals.length ? vals[i] : t.defaults[i]; });
        yield o;
      }
    },
  };
}

/* 记录头里的 varint 和页上的一样，只是在一段单独的字节上 */
function varint2(bytes, p) {
  let v = 0;
  for (let i = 0; i < 8; i++) {
    const b = bytes[p + i];
    v = v * 128 + (b & 0x7f);
    if (b < 0x80) return [v, i + 1];
  }
  return [v * 256 + bytes[p + 8], 9];
}

/* 从 CREATE TABLE 里拿列名、每一列的默认值，和哪一列是 rowid 的别名（类型正好是 INTEGER 的 PRIMARY KEY）。
   后加的列（ALTER TABLE ADD COLUMN）会接在这句建表语句里，默认值也写在里面 */
export function columnsOf(sql) {
  const from = sql.indexOf("("), to = sql.lastIndexOf(")");
  const body = sql.slice(from + 1, to);
  const parts = [];
  let depth = 0, cur = "", quote = "";
  for (const ch of body) {
    if (quote) { cur += ch; if (ch === quote) quote = ""; continue; }
    if (ch === '"' || ch === "'" || ch === "`") { quote = ch; cur += ch; continue; }
    if (ch === "[") { quote = "]"; cur += ch; continue; }
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) { parts.push(cur); cur = ""; continue; }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur);
  const columns = [], defaults = [];
  let key = -1;
  for (const part of parts) {
    const def = part.trim();
    if (/^(CONSTRAINT|PRIMARY|UNIQUE|CHECK|FOREIGN)\b/i.test(def)) continue;
    const m = /^("([^"]+)"|`([^`]+)`|\[([^\]]+)\]|'([^']+)'|(\S+))\s*(.*)$/s.exec(def);
    if (!m) continue;
    const name = m[2] ?? m[3] ?? m[4] ?? m[5] ?? m[6];
    if (/^INTEGER\s+PRIMARY\s+KEY\b/i.test(m[7] || "") && !/\bDESC\b/i.test(m[7])) key = columns.length;
    columns.push(name);
    defaults.push(defaultOf(m[7] || ""));
  }
  return { columns, key, defaults };
}

/* 列定义里（列名后面那一段）括号和引号以外的词：[大写的词, 起, 止] */
function* words(def) {
  let depth = 0, quote = "";
  for (let i = 0; i < def.length; i++) {
    const ch = def[i];
    if (quote) { if (ch === quote) quote = ""; continue; }
    if (ch === "'" || ch === '"' || ch === "`") { quote = ch; continue; }
    if (ch === "[") { quote = "]"; continue; }
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    else if (!depth && /[A-Za-z_]/.test(ch) && !/\w/.test(def[i - 1] || "")) {
      const w = /^\w+/.exec(def.slice(i))[0];
      yield [w.toUpperCase(), i, i + w.length];
      i += w.length - 1;
    }
  }
}

/* 一列的默认值。后加的列只许拿常量当默认值：数（可带正负号、十六进制）、带引号的字、X'..' 的字节、NULL、TRUE/FALSE，可以套一层括号；
   不带引号的词、双引号里的也当字（SQLite 就这么认）。CURRENT_TIMESTAMP 这类不是常量的当 null——后加的列本来就不许用它们。
   再照这一列的类型亲和性转（datatype3 §3）：数字类的列里像数的字当数；文字类的列里整数写成十进制，带小数点、指数的照写的原样 */
const CONSTRAINT = new Set(["CONSTRAINT", "PRIMARY", "NOT", "NULL", "UNIQUE", "CHECK", "DEFAULT", "COLLATE", "REFERENCES", "GENERATED", "AS"]);
const NUMERIC_TEXT = /^\s*[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?\s*$/;
function defaultOf(def) {
  let type = null, at = -1;
  for (const [w, i, j] of words(def)) {
    if (type === null && CONSTRAINT.has(w)) type = def.slice(0, i);
    if (w === "DEFAULT") { at = j; break; }
  }
  if (at < 0) return null;
  const lit = literal(def.slice(at).trim());
  if (!lit || lit.v === null) return null;
  const aff = affinity(type ?? def);
  if (lit.kind === "blob" || aff === "blob") return lit.v;
  if (aff === "text") return lit.kind === "text" ? lit.v : lit.kind === "real" ? lit.raw : String(lit.v);
  return lit.kind === "text" && NUMERIC_TEXT.test(lit.v) ? Number(lit.v) : lit.v;
}

/* 列的类型亲和性（datatype3 §3.1）：按类型名里的字挑，次序要紧 */
function affinity(type) {
  const t = type.toUpperCase();
  if (t.includes("INT")) return "integer";
  if (/CHAR|CLOB|TEXT/.test(t)) return "text";
  if (t.includes("BLOB") || !t.trim()) return "blob";
  if (/REAL|FLOA|DOUB/.test(t)) return "real";
  return "numeric";
}

/* 默认值那一个常量：{ kind, v, raw, len }（len 是它占了几个字），认不出返回 null */
function literal(s) {
  let m;
  if (s[0] === "(") {
    let depth = 0, quote = "", end = -1;
    for (let i = 0; i < s.length && end < 0; i++) {
      const ch = s[i];
      if (quote) { if (ch === quote) quote = ""; continue; }
      if (ch === "'" || ch === '"') quote = ch;
      else if (ch === "(") depth++;
      else if (ch === ")" && --depth === 0) end = i;
    }
    const inner = end < 0 ? "" : s.slice(1, end).trim();
    const lit = inner ? literal(inner) : null;
    return lit && lit.len === inner.length ? { ...lit, len: end + 1 } : null;
  }
  if ((m = /^'((?:[^']|'')*)'/.exec(s))) return { kind: "text", v: m[1].replace(/''/g, "'"), len: m[0].length };
  if ((m = /^[xX]'([0-9a-fA-F]*)'/.exec(s))) {
    if (m[1].length % 2) return null;
    return { kind: "blob", v: Uint8Array.from(m[1].match(/../g) || [], (h) => parseInt(h, 16)), len: m[0].length };
  }
  if ((m = /^([+-])?\s*(0[xX][0-9a-fA-F]+|(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?)(?![\w.])/.exec(s))) {
    const neg = m[1] === "-", tok = m[2];
    if (/^0x/i.test(tok)) { const v = Number(BigInt.asIntN(64, BigInt(tok))); return { kind: "int", v: neg ? -v : v, len: m[0].length }; }
    return { kind: /[.eE]/.test(tok) ? "real" : "int", v: neg ? -Number(tok) : Number(tok), raw: (neg ? "-" : "") + tok, len: m[0].length };
  }
  if ((m = /^(NULL|TRUE|FALSE|CURRENT_TIME|CURRENT_DATE|CURRENT_TIMESTAMP)\b/i.exec(s))) {
    const w = m[1].toUpperCase();
    return { kind: "int", v: w === "TRUE" ? 1 : w === "FALSE" ? 0 : null, len: m[0].length };
  }
  if ((m = /^"((?:[^"]|"")*)"/.exec(s))) return { kind: "text", v: m[1].replace(/""/g, '"'), len: m[0].length };
  if ((m = /^`((?:[^`]|``)*)`/.exec(s))) return { kind: "text", v: m[1].replace(/``/g, "`"), len: m[0].length };
  if ((m = /^\[([^\]]*)\]/.exec(s))) return { kind: "text", v: m[1], len: m[0].length };
  if ((m = /^[A-Za-z_]\w*/.exec(s))) return { kind: "text", v: m[0], len: m[0].length };
  return null;
}
