import { isPackId } from "../packs.ts";
import type { Db } from "./engine.ts";

export interface LibDoc {
  id: number;
  name: string;
  title: string | null;
  source: string | null;
  date: string | null;
  added: number;
  chars: number;
  parts: number;
}

export type LibKind = "user" | "public" | "expert";

export interface LibHit {
  doc: number;
  pack: string;
  kind: LibKind;
  topic: string;
  sha: string;
  name: string;
  date: string | null;
  audience?: string;
  part: number;
  sec: number;
  at: number;
  head: string;
  size: number;
  text: string;
}

export interface LibRead {
  sha: string;
  name: string;
  head: string;
  sec: number;
  from: number;
  to: number;
  more: boolean;
  next: string | null;
  prev: string | null;
  text: string;
}

interface Part {
  head: string;
  body: string;
  sec: number;
  at: number;
}

interface Sec {
  ord: number;
  level: number;
  head: string;
  start: number;
  stop: number;
  chars: number;
  parts: number;
}

const SCHEMA = 6;
const RESET_BELOW = 5;
const INDEX = 1;
const SHAPE = 1;
const SPAN = 2 ** 24;
const META_CHARS = 120;
const READ_CHARS = 3000;
const BACK_BYTES = 400;
const PART_CHARS = 700;
const OVERLAP = 160;
const MAX_TEXT = 8_000_000;
const MAX_GROUPS = 8;
const MAX_FORMS = 8;
const POOL = 200;
const PAGE = 400;
const SCAN = 4000;
const K1 = 1.2;
const B = 0.5;
const HEAD_WEIGHT = 3;
const SYNONYM_WEIGHT = 0.7;
const WORD_WEIGHT = 0.35;
const NEAR_CHARS = 80;
const MIN_SHARE = 0.3;
const LAMBDA = 0.7;
const MERGE_CHARS = 1400;
const PER_DOC = 3;
const PER_KIND = 3;

const USER = "user";

const DDL = [
  `CREATE TABLE IF NOT EXISTS lib_doc (
     id     INTEGER PRIMARY KEY AUTOINCREMENT,
     sha    TEXT    NOT NULL UNIQUE,
     name   TEXT    NOT NULL,
     title  TEXT,
     source TEXT,
     date   TEXT,
     origin TEXT    NOT NULL,
     added  INTEGER NOT NULL,
     bytes  INTEGER NOT NULL,
     chars  INTEGER NOT NULL,
     parts  INTEGER NOT NULL,
     idx    INTEGER NOT NULL,
     meta   TEXT
   ) STRICT`,
  "CREATE TABLE IF NOT EXISTS lib_src (doc INTEGER PRIMARY KEY, raw BLOB NOT NULL) STRICT",
  `CREATE TABLE IF NOT EXISTS lib_sec (
     doc   INTEGER NOT NULL,
     ord   INTEGER NOT NULL,
     level INTEGER NOT NULL,
     head  TEXT    NOT NULL,
     start INTEGER NOT NULL,
     stop  INTEGER NOT NULL,
     chars INTEGER NOT NULL,
     parts INTEGER NOT NULL,
     PRIMARY KEY (doc, ord)
   ) STRICT, WITHOUT ROWID`,
  "CREATE VIRTUAL TABLE IF NOT EXISTS lib_part USING fts5 (head, body, doc UNINDEXED, part UNINDEXED, sec UNINDEXED, at UNINDEXED, tokenize = 'trigram')",
  "CREATE TABLE IF NOT EXISTS lib_flag (name TEXT PRIMARY KEY, n INTEGER NOT NULL) STRICT, WITHOUT ROWID",
  `CREATE TABLE IF NOT EXISTS lib_member (
     doc   INTEGER NOT NULL,
     pack  TEXT    NOT NULL,
     topic TEXT    NOT NULL,
     PRIMARY KEY (doc, pack, topic)
   ) STRICT, WITHOUT ROWID`,
  "CREATE INDEX IF NOT EXISTS lib_member_pack ON lib_member (pack, topic)",
  `CREATE TABLE IF NOT EXISTS lib_pack (
     id       TEXT    PRIMARY KEY,
     kind     TEXT    NOT NULL,
     version  INTEGER NOT NULL,
     state    TEXT    NOT NULL,
     missing  INTEGER,
     manifest TEXT    NOT NULL,
     updated  INTEGER NOT NULL
   ) STRICT, WITHOUT ROWID`,
  "CREATE TABLE IF NOT EXISTS lib_catalog (id INTEGER PRIMARY KEY CHECK (id = 1), body TEXT NOT NULL, fetched INTEGER NOT NULL) STRICT",
];

const columns = (db: Db, table: string): string[] => db.all<{ name: string }>(`PRAGMA table_info("${table}")`).map((c) => String(c.name));

const MIGRATIONS: Record<number, (db: Db) => void> = {
  6: (db) => {
    if (!columns(db, "lib_doc").includes("meta")) db.exec("ALTER TABLE lib_doc ADD COLUMN meta TEXT");
    db.exec(`INSERT OR IGNORE INTO lib_member (doc, pack, topic) SELECT id, '${USER}', '' FROM lib_doc`);
  },
};

const has = (db: Db, table: string): boolean => db.all("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", [table]).length > 0;

const flag = (db: Db, name: string): number => Number(db.all<{ n: number }>("SELECT n FROM lib_flag WHERE name = ?", [name])[0]?.n ?? 0);

const setFlag = (db: Db, name: string, n: number) =>
  db.exec("INSERT INTO lib_flag (name, n) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET n = excluded.n", [name, n]);

export function initLibrary(db: Db): void {
  const v = Number(db.all<{ user_version: number }>("PRAGMA user_version")[0]?.user_version ?? 0);
  let lost = false;
  if (v < RESET_BELOW) {
    lost = has(db, "lib_doc") && db.all("SELECT 1 FROM lib_doc LIMIT 1").length > 0;
    for (const t of ["lib_part", "lib_sec", "lib_src", "lib_doc", "lib_flag", "lib_member", "lib_pack", "lib_catalog"])
      db.exec(`DROP TABLE IF EXISTS ${t}`);
  } else if (has(db, "lib_flag") && flag(db, "shape") < SHAPE) {
    db.exec("DROP TABLE IF EXISTS lib_part");
    db.exec("DROP TABLE IF EXISTS lib_sec");
    if (has(db, "lib_doc")) db.exec("UPDATE lib_doc SET idx = 0, parts = 0");
  }
  for (const s of DDL) db.exec(s);
  setFlag(db, "shape", SHAPE);
  if (lost) markCleared(db);
  if (v >= SCHEMA) return;
  if (v < RESET_BELOW) {
    db.exec(`PRAGMA user_version = ${SCHEMA}`);
    return;
  }
  for (let n = v + 1; n <= SCHEMA; n++)
    db.tx(() => {
      MIGRATIONS[n]?.(db);
      db.exec(`PRAGMA user_version = ${n}`);
    });
}

export function libFlags(db: Db): { asked: boolean; autoOff: string[] } {
  const rows = db.all<{ name: string; n: number }>("SELECT name, n FROM lib_flag WHERE name = 'asked' OR name LIKE 'auto:%'");
  return {
    asked: rows.some((r) => r.name === "asked" && Number(r.n) > 0),
    autoOff: rows.filter((r) => r.name.startsWith("auto:") && Number(r.n) === 0).map((r) => r.name.slice(5)),
  };
}

export function setLibFlag(db: Db, f: { asked: true } | { pack: string; auto: boolean }): void {
  if ("asked" in f) setFlag(db, "asked", 1);
  else if (isPackId(f.pack)) setFlag(db, `auto:${f.pack}`, f.auto ? 1 : 0);
}

export function markCleared(db: Db): void {
  setFlag(db, "cleared", 1);
}

export function clearCleared(db: Db): void {
  db.exec("DELETE FROM lib_flag WHERE name = 'cleared'");
}

export function wasCleared(db: Db): boolean {
  return flag(db, "cleared") > 0;
}

export function staleDocs(db: Db): number[] {
  return db.all<{ id: number }>("SELECT id FROM lib_doc WHERE idx < ? ORDER BY id", [INDEX]).map((r) => Number(r.id));
}

const tidy = (s: string) => s.normalize("NFKC").replace(/[^\S\n]+/g, " ");

const JUNK_RUN = 200;
const DATA_RUN = 40;
const STUB = 40;
const isJunk = (c: number) =>
  (c >= 0x30 && c <= 0x3b) ||
  (c >= 0x41 && c <= 0x5a) ||
  (c >= 0x61 && c <= 0x7a) ||
  c === 0x5f ||
  c === 0x2b ||
  c === 0x2f ||
  c === 0x3d ||
  c === 0x2e ||
  c === 0x25 ||
  c === 0x2c ||
  c === 0x3f ||
  c === 0x26 ||
  c === 0x23 ||
  c === 0x7e ||
  c === 0x2d;
const isSpace = (c: number) =>
  c === 0x20 ||
  (c >= 0x09 && c <= 0x0d) ||
  c === 0x85 ||
  c === 0xa0 ||
  c === 0x1680 ||
  (c >= 0x2000 && c <= 0x200a) ||
  c === 0x2028 ||
  c === 0x2029 ||
  c === 0x202f ||
  c === 0x205f ||
  c === 0x3000 ||
  c === 0xfeff;
const isDataEnd = (c: number) => c === 0x29 || c === 0x22 || c === 0x27 || isSpace(c);
const stub = (s: string) => `${s.slice(0, STUB)}\u2026`;

function shortenJunk(s: string): string {
  let out = "";
  let i = 0;
  let from = 0;
  while (i < s.length) {
    if (s.startsWith("data:", i)) {
      let j = i + 5;
      while (j < s.length && !isDataEnd(s.charCodeAt(j))) j++;
      if (j - i - 5 >= DATA_RUN) {
        out += s.slice(from, i) + stub(s.slice(i, j));
        i = j;
        from = j;
        continue;
      }
    }
    if (isJunk(s.charCodeAt(i))) {
      let j = i + 1;
      while (j < s.length && isJunk(s.charCodeAt(j))) j++;
      if (j - i >= JUNK_RUN) {
        out += s.slice(from, i) + stub(s.slice(i, j));
        i = j;
        from = j;
        continue;
      }
      const d = s.slice(i + 1, j).indexOf("data:");
      i = d >= 0 ? i + 1 + d : j;
      continue;
    }
    i++;
  }
  return from ? out + s.slice(from) : s;
}
const tidyLine = (line: string) => shortenJunk(tidy(line));

function lineMap(raw: string, text: string): (off: number) => number {
  const tStart: number[] = [];
  const rStart: number[] = [];
  const same: boolean[] = [];
  let t = 0;
  let joined = "";
  for (const m of raw.matchAll(/\s+|\S+/g)) {
    const tok = m[0];
    const piece = /^\s/.test(tok) ? " " : shortenJunk(tok.normalize("NFKC"));
    tStart.push(t);
    rStart.push(m.index ?? 0);
    same.push(piece === tok);
    t += piece.length;
    joined += piece;
  }
  if (joined !== text) return (off) => Math.floor((off / Math.max(1, text.length)) * raw.length);
  tStart.push(t);
  rStart.push(raw.length);
  return (off) => {
    let lo = 0;
    let hi = tStart.length - 2;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((tStart[mid] ?? 0) <= off) lo = mid;
      else hi = mid - 1;
    }
    const ts = tStart[lo] ?? 0;
    const rs = rStart[lo] ?? 0;
    if (same[lo]) return Math.min(rs + (off - ts), raw.length);
    const tl = (tStart[lo + 1] ?? ts) - ts;
    const rl = (rStart[lo + 1] ?? rs) - rs;
    return rs + Math.floor(((off - ts) / Math.max(1, tl)) * rl);
  };
}

const utf8Len = (s: string): number => {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c < 0xdc00 && i + 1 < s.length) {
      n += 4;
      i++;
    } else n += 3;
  }
  return n;
};

const FENCE = /^(?:```|~~~)/;
const HEADING = /^(#{1,6}) +(.+?)(?: +#+)?$/;
const SENTENCE = /(?<=[.!?;:])\s+|(?<=[\u3002\uff01\uff1f\uff1b])/u;
const WIDE_END = /[\u3002\uff01\uff1f\uff1b]$/u;
const glue = (a: string, b: string) => (WIDE_END.test(a) ? `${a}${b}` : `${a} ${b}`);

function sentences(p: string): string[] {
  const out: string[] = [];
  for (const s of p.split(SENTENCE)) {
    let rest = s.trim();
    while (rest.length > PART_CHARS) {
      const space = rest.lastIndexOf(" ", PART_CHARS);
      const cut = space > PART_CHARS / 2 ? space : PART_CHARS;
      out.push(rest.slice(0, cut).trim());
      rest = rest.slice(cut).trim();
    }
    if (rest) out.push(rest);
  }
  return out;
}

function tail(body: string): string {
  const parts = sentences(body);
  let out = "";
  for (let i = parts.length - 1; i >= 0; i--) {
    const next = out ? glue(parts[i] ?? "", out) : (parts[i] ?? "");
    if (next.length > OVERLAP) break;
    out = next;
  }
  return out;
}

export function scanMarkdown(raw: string, base = 0): { secs: Sec[]; parts: Part[] } {
  const parts: Part[] = [];
  const secs: Sec[] = [{ ord: 0, level: 0, head: "", start: base, stop: base, chars: 0, parts: 0 }];
  let secChar = 0;
  const path: string[] = [];
  let head = "";
  let cur = "";
  let fresh = false;
  let fence = false;
  let at = base;
  let para: { text: string; raw: string; at: number; map?: (off: number) => number }[] = [];
  const flush = (carry: boolean) => {
    const body = cur.trim();
    if (fresh && body) parts.push({ head, body, sec: secs.length - 1, at });
    cur = carry && body ? tail(body) : "";
    fresh = false;
  };
  const add = (s: string, sep: string | null, from: number) => {
    if (cur && cur.length + 1 + s.length > PART_CHARS && fresh) flush(true);
    if (!fresh) at = from;
    cur = !cur ? s : sep === null ? glue(cur, s) : `${cur}${sep}${s}`;
    fresh = true;
  };
  const takePara = () => {
    const joined = para.map((l) => l.text).join("\n");
    const p = joined.trim();
    if (p) {
      const first = para[0]?.at ?? at;
      if (p.length <= PART_CHARS) add(p, "\n", first);
      else {
        const lead = joined.length - joined.trimStart().length;
        let li = 0;
        let lineAt = 0;
        let ci = 0;
        let ciBytes = 0;
        const byteOf = (k: number): number => {
          let l = para[li];
          while (l && li + 1 < para.length && k > lineAt + l.text.length) {
            lineAt += l.text.length + 1;
            li++;
            l = para[li];
            ci = 0;
            ciBytes = 0;
          }
          if (!l) return first;
          l.map ??= lineMap(l.raw, l.text);
          let want = Math.min(l.raw.length, Math.max(0, l.map(Math.max(0, k - lineAt))));
          const c = l.raw.charCodeAt(want);
          if (c >= 0xdc00 && c < 0xe000) want--;
          if (want > ci) {
            ciBytes += utf8Len(l.raw.slice(ci, want));
            ci = want;
          }
          return l.at + ciBytes;
        };
        let from = 0;
        for (const [i, s] of sentences(p).entries()) {
          const k = p.indexOf(s, from);
          const here = k >= 0 ? k : from;
          from = here + s.length;
          add(s, i ? null : "\n", byteOf(lead + here));
        }
      }
    }
    para = [];
  };
  const LINE = /\r\n|\r|\n/g;
  let pos = 0;
  let bytes = base;
  let chars = 0;
  while (pos <= raw.length && chars < MAX_TEXT) {
    LINE.lastIndex = pos;
    const m = LINE.exec(raw);
    const end = m ? m.index : raw.length;
    const line = raw.slice(pos, end);
    const start = bytes;
    const lineChar = pos;
    bytes += utf8Len(line) + (m ? m[0].length : 0);
    chars += line.length + 1;
    pos = m ? end + m[0].length : raw.length + 1;
    const text = tidyLine(line);
    if (!text) {
      takePara();
      continue;
    }
    const mark = FENCE.test(text.trim());
    const h = fence || mark ? null : HEADING.exec(text.trim());
    if (mark) fence = !fence;
    if (!h) {
      para.push({ text, raw: line, at: start });
      continue;
    }
    takePara();
    flush(false);
    const level = h[1]?.length ?? 1;
    path.length = Math.min(path.length, level - 1);
    while (path.length < level - 1) path.push("");
    path.push((h[2] ?? "").replace(/[*_`]/g, "").trim());
    head = path.filter(Boolean).join(" > ");
    const last = secs[secs.length - 1];
    if (last) {
      last.stop = start;
      last.chars = lineChar - secChar;
    }
    secChar = lineChar;
    secs.push({ ord: secs.length, level, head, start, stop: start, chars: 0, parts: 0 });
  }
  takePara();
  flush(false);
  const last = secs[secs.length - 1];
  if (last) {
    last.stop = bytes;
    last.chars = Math.min(raw.length, pos) - secChar;
  }
  for (const p of parts) {
    const sec = secs[p.sec];
    if (sec) sec.parts++;
  }
  return { secs, parts };
}

export function splitMarkdown(text: string): Part[] {
  return scanMarkdown(text).parts;
}

const FRONT_KEYS: Record<string, "title" | "source" | "date"> = {
  title: "title",
  source: "source",
  publisher: "source",
  author: "source",
  date: "date",
  published: "date",
  updated: "date",
};

const metaValue = (v: string): string | null => {
  if (/^\s*[|>][-+0-9]*\s*$/.test(v)) return null;
  const x = tidy(v)
    .replace(/^\s*(["'])(.*)\1\s*$/, "$2")
    .replace(/[\p{Cc}\u2028\u2029[\]<>{}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, META_CHARS);
  return x || null;
};

interface Extra {
  lang?: string;
  audience?: string;
  topics?: string[];
  metrics?: string[];
}

interface Meta {
  title: string | null;
  source: string | null;
  date: string | null;
  extra?: Extra;
}

const EXTRA_ONE: Record<string, "lang" | "audience"> = { lang: "lang", language: "lang", audience: "audience" };
const EXTRA_LIST: Record<string, "topics" | "metrics"> = { topics: "topics", tags: "topics", metrics: "metrics" };
const MAX_LIST = 16;

const metaList = (v: string): string[] => {
  const inner = /^\s*\[(.*)\]\s*$/.exec(v)?.[1] ?? v;
  const out: string[] = [];
  for (const part of inner.split(",")) {
    const x = metaValue(part);
    if (x && !out.includes(x)) out.push(x);
    if (out.length >= MAX_LIST) break;
  }
  return out;
};

const audienceOf = (json: string | null): { audience?: string } => {
  if (!json) return {};
  try {
    const v: unknown = JSON.parse(json);
    return v && typeof v === "object" && "audience" in v && typeof v.audience === "string" ? { audience: v.audience } : {};
  } catch {
    return {};
  }
};

const metaJson = (m: Meta): string | null => (m.extra && Object.keys(m.extra).length ? JSON.stringify(m.extra) : null);

export function frontMatter(text: string): { meta: Meta; skip: number } {
  const none = { meta: { title: null, source: null, date: null }, skip: 0 };
  const lines = text.split(/\r\n|\r|\n/, 42);
  if (lines[0]?.trimEnd() !== "---") return none;
  const meta: Meta = { title: null, source: null, date: null };
  let known = false;
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i] as string;
    if (line.trimEnd() === "---" || line.trimEnd() === "...") {
      if (!known) return none;
      let skip = 0;
      for (let k = 0; k <= i; k++) {
        skip += (lines[k] as string).length;
        const sep = /^\r\n|^\r|^\n/.exec(text.slice(skip, skip + 2));
        skip += sep ? sep[0].length : 0;
      }
      return { meta, skip };
    }
    if (!line.trim() || /^\s/.test(line) || /^-\s/.test(line)) continue;
    const kv = /^([A-Za-z][\w-]*)\s*:\s*(.*)$/.exec(line);
    if (!kv) return none;
    const name = (kv[1] as string).toLowerCase();
    const one = EXTRA_ONE[name];
    const many = EXTRA_LIST[name];
    if (one || many) {
      known = true;
      meta.extra ??= {};
      const extra: Extra = meta.extra;
      if (one && extra[one] === undefined) {
        const x = metaValue(kv[2] as string);
        if (x) extra[one] = x;
      } else if (many && extra[many] === undefined) {
        const xs = metaList(kv[2] as string);
        if (xs.length) extra[many] = xs;
      }
      continue;
    }
    const key = FRONT_KEYS[name];
    if (!key) continue;
    known = true;
    meta[key] ??= metaValue(kv[2] as string);
  }
  return none;
}

const BOM = [0xef, 0xbb, 0xbf];
const hasBom = (raw: Uint8Array) => BOM.every((b, i) => raw[i] === b);
const decode = (raw: Uint8Array) => new TextDecoder("utf-8", { fatal: true }).decode(raw);

function indexDoc(db: Db, id: number, raw: Uint8Array): { meta: Meta; parts: Part[] } {
  const text = decode(raw);
  const { meta, skip } = frontMatter(text);
  const base = (hasBom(raw) ? 3 : 0) + utf8Len(text.slice(0, skip));
  const { secs, parts } = scanMarkdown(text.slice(skip), base);
  if (parts.length >= SPAN) throw new RangeError("too many passages");
  db.exec("DELETE FROM lib_part WHERE rowid >= ? AND rowid < ?", [id * SPAN, (id + 1) * SPAN]);
  db.exec("DELETE FROM lib_sec WHERE doc = ?", [id]);
  const sec = db.prepare("INSERT INTO lib_sec (doc, ord, level, head, start, stop, chars, parts) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
  try {
    for (const s of secs) sec.run([id, s.ord, s.level, s.head, s.start, s.stop, s.chars, s.parts]);
  } finally {
    sec.finalize();
  }
  const st = db.prepare("INSERT INTO lib_part (rowid, head, body, doc, part, sec, at) VALUES (?, ?, ?, ?, ?, ?, ?)");
  try {
    for (const [i, p] of parts.entries()) st.run([id * SPAN + i + 1, p.head, p.body, id, i + 1, p.sec, p.at]);
  } finally {
    st.finalize();
  }
  return { meta, parts };
}

const member = (db: Db, doc: number, pack: string, topic: string): boolean => {
  db.exec("INSERT OR IGNORE INTO lib_member (doc, pack, topic) VALUES (?, ?, ?)", [doc, pack, topic]);
  return Number(db.all<{ n: number }>("SELECT changes() AS n")[0]?.n ?? 0) > 0;
};

export function addDoc(
  db: Db,
  a: { sha: string; name: string; raw: Uint8Array; now: number; pack?: string; topic?: string },
): { id: number; parts: number; fresh: boolean } {
  const pack = a.pack ?? USER;
  const topic = pack === USER ? "" : (a.topic ?? "");
  let out = { id: 0, parts: 0, fresh: false };
  db.tx(() => {
    const had = db.all<{ id: number; idx: number }>("SELECT id, idx FROM lib_doc WHERE sha = ?", [a.sha])[0];
    if (had) {
      const id = Number(had.id);
      if (Number(had.idx) < INDEX) reindexDoc(db, id);
      const parts = Number(db.all<{ parts: number }>("SELECT parts FROM lib_doc WHERE id = ?", [id])[0]?.parts ?? 0);
      out = { id, parts, fresh: parts > 0 && member(db, id, pack, topic) };
      return;
    }
    db.exec("INSERT INTO lib_doc (sha, name, origin, added, bytes, chars, parts, idx) VALUES (?, ?, ?, ?, ?, 0, 0, ?)", [
      a.sha,
      a.name.slice(0, 200) || "untitled",
      pack === USER ? "user" : "official",
      Math.floor(a.now),
      a.raw.length,
      INDEX,
    ]);
    const id = Number(db.all<{ id: number }>("SELECT last_insert_rowid() AS id")[0]?.id ?? 0);
    const { meta, parts } = indexDoc(db, id, a.raw);
    if (!parts.length) {
      db.exec("DELETE FROM lib_sec WHERE doc = ?", [id]);
      db.exec("DELETE FROM lib_doc WHERE id = ?", [id]);
      return;
    }
    db.exec("INSERT INTO lib_src (doc, raw) VALUES (?, ?)", [id, a.raw]);
    member(db, id, pack, topic);
    db.exec("UPDATE lib_doc SET title = ?, source = ?, date = ?, meta = ?, chars = ?, parts = ? WHERE id = ?", [
      meta.title,
      meta.source,
      meta.date,
      metaJson(meta),
      parts.reduce((n, p) => n + p.body.length, 0),
      parts.length,
      id,
    ]);
    clearCleared(db);
    out = { id, parts: parts.length, fresh: true };
  });
  return out;
}

export function reindexDoc(db: Db, id: number): boolean {
  const raw = db.all<{ raw: Uint8Array }>("SELECT raw FROM lib_src WHERE doc = ?", [id])[0]?.raw;
  if (!raw) return false;
  db.tx(() => {
    const { meta, parts } = indexDoc(db, id, raw);
    db.exec("UPDATE lib_doc SET title = ?, source = ?, date = ?, meta = ?, chars = ?, parts = ?, idx = ? WHERE id = ?", [
      meta.title,
      meta.source,
      meta.date,
      metaJson(meta),
      parts.reduce((n, p) => n + p.body.length, 0),
      parts.length,
      INDEX,
      id,
    ]);
  });
  return true;
}

export function rebuildStale(db: Db, o: { open: () => boolean; run: (job: () => void) => Promise<void> }): Promise<number> {
  const stale = staleDocs(db);
  let done = 0;
  const step = async (): Promise<number> => {
    const id = stale.shift();
    if (id === undefined || !o.open()) return done;
    await o
      .run(() => {
        if (o.open() && reindexDoc(db, id)) done++;
      })
      .catch((e: unknown) => console.warn("health: library rebuild failed", e));
    return step();
  };
  return step();
}

export function listDocs(db: Db): LibDoc[] {
  return db
    .all<LibDoc>(
      `SELECT id, name, title, source, date, added, chars, parts FROM lib_doc
       WHERE id IN (SELECT doc FROM lib_member WHERE pack = '${USER}') ORDER BY added DESC, id DESC`,
    )
    .map((r) => ({
      id: Number(r.id),
      name: r.name,
      title: r.title ?? null,
      source: r.source ?? null,
      date: r.date ?? null,
      added: Number(r.added),
      chars: Number(r.chars),
      parts: Number(r.parts),
    }));
}

export interface MineFile {
  sha: string;
  name: string;
  added: number;
  raw: Uint8Array;
}

export function exportMine(db: Db, cap: number): { files: MineFile[]; left: number } {
  const files: MineFile[] = [];
  let used = 0;
  let left = 0;
  for (const r of db.all<{ id: number; sha: string; name: string; added: number; bytes: number }>(
    `SELECT id, sha, name, added, bytes FROM lib_doc WHERE id IN (SELECT doc FROM lib_member WHERE pack = '${USER}')
     ORDER BY added DESC, id DESC`,
  )) {
    const size = Number(r.bytes);
    if (used + size > cap) {
      left++;
      continue;
    }
    const raw = db.all<{ raw: Uint8Array }>("SELECT raw FROM lib_src WHERE doc = ?", [r.id])[0]?.raw;
    if (!raw) continue;
    used += size;
    files.push({ sha: r.sha, name: r.name, added: Number(r.added), raw });
  }
  return { files, left };
}

function dropDoc(db: Db, id: number): void {
  db.exec("DELETE FROM lib_part WHERE rowid >= ? AND rowid < ?", [id * SPAN, (id + 1) * SPAN]);
  db.exec("DELETE FROM lib_sec WHERE doc = ?", [id]);
  db.exec("DELETE FROM lib_src WHERE doc = ?", [id]);
  db.exec("DELETE FROM lib_doc WHERE id = ?", [id]);
}

function sweep(db: Db): number {
  const lone = db.all<{ id: number }>("SELECT id FROM lib_doc WHERE id NOT IN (SELECT doc FROM lib_member)").map((r) => Number(r.id));
  for (const id of lone) dropDoc(db, id);
  return lone.length;
}

export function removeDoc(db: Db, id: number): boolean {
  let gone = false;
  db.tx(() => {
    db.exec(`DELETE FROM lib_member WHERE doc = ? AND pack = '${USER}'`, [id]);
    gone = Number(db.all<{ n: number }>("SELECT changes() AS n")[0]?.n ?? 0) > 0;
    sweep(db);
  });
  return gone;
}

type PackState = "installing" | "active" | "withdrawn";

export interface LibPack {
  id: string;
  kind: "public" | "expert";
  version: number;
  state: PackState;
  missing: number | null;
  manifest: string;
  updated: number;
  docs: number;
  bytes: number;
}

const USABLE = `SELECT doc FROM lib_member WHERE pack = '${USER}' OR pack IN (SELECT id FROM lib_pack WHERE state = 'active')`;

const changed = (db: Db): number => Number(db.all<{ n: number }>("SELECT changes() AS n")[0]?.n ?? 0);

export function packBegin(db: Db, a: { id: string; kind: "public" | "expert"; version: number; manifest: string; now: number }): void {
  db.exec(
    `INSERT INTO lib_pack (id, kind, version, state, missing, manifest, updated) VALUES (?, ?, ?, 'installing', NULL, ?, ?)
     ON CONFLICT (id) DO NOTHING`,
    [a.id, a.kind, a.version, a.manifest, Math.floor(a.now)],
  );
}

export function packMembers(db: Db, pack: string): { sha: string; topic: string }[] {
  return db.all<{ sha: string; topic: string }>(
    "SELECT d.sha AS sha, m.topic AS topic FROM lib_member m JOIN lib_doc d ON d.id = m.doc WHERE m.pack = ? ORDER BY m.topic, d.sha",
    [pack],
  );
}

export function packDone(db: Db, a: { id: string; version: number; manifest: string; now: number }): boolean {
  db.exec(
    `UPDATE lib_pack SET state = CASE state WHEN 'installing' THEN 'active' ELSE state END, version = ?, manifest = ?, updated = ?
     WHERE id = ? AND version <= ?`,
    [a.version, a.manifest, Math.floor(a.now), a.id, a.version],
  );
  return changed(db) > 0;
}

export function packSetState(db: Db, a: { id: string; state: "active" | "withdrawn"; missing: number | null }): void {
  db.exec("UPDATE lib_pack SET state = ?, missing = ? WHERE id = ? AND state <> 'installing'", [a.state, a.missing, a.id]);
}

export function packDrop(
  db: Db,
  a: { pack: string; topics?: readonly string[]; shas?: readonly string[]; members?: readonly { topic: string; sha: string }[] },
): number {
  let n = 0;
  db.tx(() => {
    for (const t of a.topics ?? []) {
      db.exec("DELETE FROM lib_member WHERE pack = ? AND topic = ?", [a.pack, t]);
      n += changed(db);
    }
    for (const m of a.members ?? []) {
      db.exec("DELETE FROM lib_member WHERE pack = ? AND topic = ? AND doc IN (SELECT id FROM lib_doc WHERE sha = ?)", [
        a.pack,
        m.topic,
        m.sha,
      ]);
      n += changed(db);
    }
    for (const sha of a.shas ?? []) {
      db.exec("DELETE FROM lib_member WHERE pack = ? AND doc IN (SELECT id FROM lib_doc WHERE sha = ?)", [a.pack, sha]);
      n += changed(db);
    }
    sweep(db);
  });
  return n;
}

export function packRemove(db: Db, id: string): void {
  if (id === USER) return;
  db.tx(() => {
    db.exec("DELETE FROM lib_member WHERE pack = ?", [id]);
    db.exec("DELETE FROM lib_pack WHERE id = ?", [id]);
    sweep(db);
  });
}

export function listPacks(db: Db): LibPack[] {
  return db
    .all<LibPack>(
      `SELECT p.id, p.kind, p.version, p.state, p.missing, p.manifest, p.updated,
         (SELECT count(DISTINCT m.doc) FROM lib_member m WHERE m.pack = p.id) AS docs,
         (SELECT coalesce(sum(d.bytes), 0) FROM lib_doc d WHERE d.id IN (SELECT m.doc FROM lib_member m WHERE m.pack = p.id)) AS bytes
       FROM lib_pack p ORDER BY p.id`,
    )
    .map((r) => ({
      id: r.id,
      kind: r.kind === "expert" ? "expert" : "public",
      version: Number(r.version),
      state: r.state === "active" || r.state === "withdrawn" ? r.state : "installing",
      missing: r.missing === null ? null : Number(r.missing),
      manifest: r.manifest,
      updated: Number(r.updated),
      docs: Number(r.docs),
      bytes: Number(r.bytes),
    }));
}

export function saveCatalog(db: Db, body: string, now: number): void {
  db.exec(
    "INSERT INTO lib_catalog (id, body, fetched) VALUES (1, ?, ?) ON CONFLICT (id) DO UPDATE SET body = excluded.body, fetched = excluded.fetched",
    [body, Math.floor(now)],
  );
}

export function loadCatalog(db: Db): { body: string; fetched: number } | null {
  const r = db.all<{ body: string; fetched: number }>("SELECT body, fetched FROM lib_catalog WHERE id = 1")[0];
  return r ? { body: r.body, fetched: Number(r.fetched) } : null;
}

export function hasUsable(db: Db): boolean {
  return db.all(`${USABLE} LIMIT 1`).length > 0;
}

interface Owner {
  pack: string;
  kind: LibKind;
  topic: string;
}

function owners(db: Db): Map<number, Owner> {
  const out = new Map<number, Owner>();
  const rank = (k: LibKind) => (k === "public" ? 0 : k === "expert" ? 1 : 2);
  for (const r of db.all<{ doc: number; pack: string; kind: string | null; topic: string }>(
    `SELECT m.doc AS doc, m.pack AS pack, p.kind AS kind, m.topic AS topic FROM lib_member m LEFT JOIN lib_pack p ON p.id = m.pack
     WHERE m.pack = '${USER}' OR p.state = 'active' ORDER BY m.pack, m.topic`,
  )) {
    const kind: LibKind = r.pack === USER ? "user" : r.kind === "expert" ? "expert" : "public";
    const doc = Number(r.doc);
    const had = out.get(doc);
    if (!had || rank(kind) < rank(had.kind)) out.set(doc, { pack: r.pack, kind, topic: r.topic });
  }
  return out;
}

const norm = (s: string) =>
  tidy(s)
    .trim()
    .toLowerCase()
    .replace(/[\s"\u201c\u201d'\u2018\u2019,\uff0c\u3001;\uff1b:\uff1a?\uff1f!\uff01]+/gu, " ")
    .trim();

const ascii = (s: string) => /^[\x20-\x7e]+$/.test(s);
const reEscape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

interface Term {
  text: string;
  group: number;
  weight: number;
  re: RegExp | null;
  form: string | null;
}

function termsOf(groups: readonly (readonly string[])[]): Term[] {
  const out: Term[] = [];
  const seen = new Map<string, Term>();
  const put = (text: string, group: number, weight: number, form: string | null = null) => {
    if (!text || ([...text].length < 2 && !/^\p{Script=Han}$/u.test(text))) return;
    const had = seen.get(`${group}:${text}`);
    if (had) {
      had.weight = Math.max(had.weight, weight);
      return;
    }
    const short = [...text].length <= 4;
    const re = ascii(text) ? new RegExp(`(?<![a-z0-9])${reEscape(text)}${short ? "(?![a-z0-9])" : ""}`, "g") : null;
    const t = { text, group, weight, re, form };
    seen.set(`${group}:${text}`, t);
    out.push(t);
  };
  for (const [g, forms] of groups.slice(0, MAX_GROUPS).entries())
    for (const [i, raw] of forms.slice(0, MAX_FORMS).entries()) {
      const f = norm(raw).slice(0, 60);
      const w = i ? SYNONYM_WEIGHT : 1;
      put(f, g, w);
      const words = f.split(" ");
      if (words.length > 1) for (const x of words) if (x.length >= 4 || !ascii(x)) put(x, g, w * WORD_WEIGHT, `${g}:${f}`);
    }
  return out;
}

function positions(hay: string, t: Term): number[] {
  const out: number[] = [];
  if (t.re) {
    t.re.lastIndex = 0;
    for (let m = t.re.exec(hay); m && out.length < 20; m = t.re.exec(hay)) out.push(m.index);
    return out;
  }
  for (let at = hay.indexOf(t.text); at >= 0 && out.length < 20; at = hay.indexOf(t.text, at + t.text.length)) out.push(at);
  return out;
}

const grams = (s: string): Set<string> => {
  const out = new Set<string>();
  const x = s.toLowerCase();
  for (let i = 0; i + 3 <= x.length; i++) out.add(x.slice(i, i + 3));
  return out;
};

const jaccard = (a: Set<string>, b: Set<string>): number => {
  let n = 0;
  for (const g of a) if (b.has(g)) n++;
  return n ? n / (a.size + b.size - n) : 0;
};

function stitch(a: string, b: string, head: string | null): string {
  if (head !== null) return `${a}\n\n${head}\n${b}`;
  const carry = tail(a);
  if (carry && b.startsWith(carry)) return `${a}${b.slice(carry.length)}`;
  return `${a}\n${b}`;
}

const last = (head: string) => head.split(" > ").at(-1) ?? head;

interface Row {
  id: number;
  head: string;
  body: string;
  doc: number;
  part: number;
  sec: number;
  at: number;
}

export function searchLibrary(db: Db, groups: readonly (readonly string[])[], limit = 5): LibHit[] {
  const terms = termsOf(groups);
  if (!terms.length) return [];
  const own = owners(db);
  if (!own.size) return [];
  const stat = db.all<{ n: number; c: number }>(`SELECT sum(parts) AS n, sum(chars) AS c FROM lib_doc WHERE id IN (${USABLE})`)[0];
  const total = Math.max(1, Number(stat?.n ?? 0));
  const avg = Math.max(1, Number(stat?.c ?? 0) / total);
  const pool = new Map<number, Row>();
  const df = new Map<Term, number>();
  for (const t of terms) {
    const long = [...t.text].length >= 3;
    const where = long ? "lib_part MATCH ?" : "(head LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\')";
    const like = `%${t.text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const args = long ? [`"${t.text.replace(/"/g, '""')}"`] : [like, like];
    const hits: { r: Row; n: number }[] = [];
    let seen = 0;
    let done = false;
    while (seen < SCAN && !(long && hits.length >= POOL)) {
      const page = db.all<Row>(
        `SELECT rowid AS id, head, body, doc, part, sec, at FROM lib_part WHERE ${where}${long ? " ORDER BY rank" : ""} LIMIT ? OFFSET ?`,
        [...args, PAGE, seen],
      );
      seen += page.length;
      for (const r of page) {
        if (!own.has(Number(r.doc))) continue;
        const n = HEAD_WEIGHT * positions(r.head.toLowerCase(), t).length + positions(r.body.toLowerCase(), t).length;
        if (n)
          hits.push({
            r: {
              id: Number(r.id),
              head: r.head,
              body: r.body,
              doc: Number(r.doc),
              part: Number(r.part),
              sec: Number(r.sec),
              at: Number(r.at),
            },
            n,
          });
      }
      if (page.length < PAGE) {
        done = true;
        break;
      }
    }
    const all = done ? seen : Number(db.all<{ n: number }>(`SELECT count(*) AS n FROM lib_part WHERE ${where}`, args)[0]?.n ?? seen);
    df.set(t, seen ? Math.round((hits.length * all) / seen) : 0);
    if (!long) hits.sort((x, y) => y.n - x.n);
    for (const h of hits.slice(0, POOL)) pool.set(h.r.id, h.r);
  }
  const scored: { r: Row; score: number }[] = [];
  for (const r of pool.values()) {
    const head = r.head.toLowerCase();
    const body = r.body.toLowerCase();
    const best = new Map<number, number>();
    const at = new Map<number, number[]>();
    const found = terms.map((t) => ({ t, inHead: positions(head, t).length, inBody: positions(body, t) }));
    const words = new Map<string, number>();
    for (const f of found) if (f.t.form && f.inHead + f.inBody.length) words.set(f.t.form, (words.get(f.t.form) ?? 0) + 1);
    for (const { t, inHead, inBody } of found) {
      const tf = HEAD_WEIGHT * inHead + inBody.length;
      if (!tf || (t.form && (words.get(t.form) ?? 0) < 2)) continue;
      const n = df.get(t) ?? 0;
      const idf = Math.log(1 + (total - n + 0.5) / (n + 0.5));
      const s = t.weight * idf * ((tf * (K1 + 1)) / (tf + K1 * (1 - B + (B * body.length) / avg)));
      if (s > (best.get(t.group) ?? 0)) best.set(t.group, s);
      if (inBody.length) at.set(t.group, [...(at.get(t.group) ?? []), ...inBody]);
    }
    if (!best.size) continue;
    let score = [...best.values()].reduce((a, b) => a + b, 0) * (1 + 0.25 * (best.size - 1));
    const spots = [...at.values()];
    if (
      spots.length > 1 &&
      spots.some((a, i) => spots.slice(i + 1).some((b) => a.some((x) => b.some((y) => Math.abs(x - y) <= NEAR_CHARS))))
    )
      score *= 1.15;
    scored.push({ r, score });
  }
  scored.sort((x, y) => y.score - x.score || x.r.doc - y.r.doc || x.r.part - y.r.part);
  const top = scored[0]?.score ?? 0;
  const cands = scored.filter((s) => s.score >= top * MIN_SHARE).slice(0, 40);
  const want = Math.min(Math.max(1, limit), 12);
  const picked: {
    doc: number;
    from: number;
    to: number;
    sec: number;
    at: number;
    body: string;
    head: string;
    tail: string;
    score: number;
    g: Set<string>;
  }[] = [];
  const left = cands.map((c) => ({ ...c, g: grams(c.r.body) }));
  const kindOf = (doc: number): LibKind => own.get(doc)?.kind ?? "user";
  const mixed = new Set(cands.map((c) => kindOf(c.r.doc))).size > 1;
  while (left.length) {
    let bi = 0;
    let bv = Number.NEGATIVE_INFINITY;
    for (const [i, c] of left.entries()) {
      const sim = picked.reduce((m, p) => Math.max(m, p.doc === c.r.doc ? jaccard(p.g, c.g) : 0), 0);
      const v = LAMBDA * (c.score / top) - (1 - LAMBDA) * sim;
      if (v > bv) {
        bv = v;
        bi = i;
      }
    }
    const [c] = left.splice(bi, 1);
    if (!c) break;
    const near = picked.find((p) => p.doc === c.r.doc && (p.to + 1 === c.r.part || p.from - 1 === c.r.part));
    if (near) {
      const after = near.to + 1 === c.r.part;
      const body = after
        ? stitch(near.body, c.r.body, c.r.head === near.tail ? null : last(c.r.head))
        : stitch(c.r.body, near.body, c.r.head === near.head ? null : last(near.head));
      if (body.length <= MERGE_CHARS) {
        if (c.r.part < near.from) {
          near.head = c.r.head || near.head;
          near.sec = c.r.sec;
          near.at = c.r.at;
        }
        near.body = body;
        near.from = Math.min(near.from, c.r.part);
        near.to = Math.max(near.to, c.r.part);
        if (after) near.tail = c.r.head;
        near.g = grams(body);
        const next = picked.find((p) => p !== near && p.doc === near.doc && p.from === near.to + 1);
        const prev = picked.find((p) => p !== near && p.doc === near.doc && p.to + 1 === near.from);
        for (const [x, y] of [
          [prev, near],
          [near, next],
        ]) {
          if (!x || !y || !picked.includes(x) || !picked.includes(y)) continue;
          const joined = stitch(x.body, y.body, y.head === x.tail ? null : last(y.head));
          if (joined.length > MERGE_CHARS) continue;
          Object.assign(x, { body: joined, to: y.to, tail: y.tail, score: Math.max(x.score, y.score), g: grams(joined) });
          picked.splice(picked.indexOf(y), 1);
        }
        continue;
      }
    }
    if (picked.length >= want || picked.filter((p) => p.doc === c.r.doc).length >= PER_DOC) continue;
    if (mixed && picked.filter((p) => kindOf(p.doc) === kindOf(c.r.doc)).length >= PER_KIND) continue;
    picked.push({
      doc: c.r.doc,
      from: c.r.part,
      to: c.r.part,
      sec: c.r.sec,
      at: c.r.at,
      body: c.r.body,
      head: c.r.head,
      tail: c.r.head,
      score: c.score,
      g: c.g,
    });
  }
  const docs = new Map(
    db
      .all<{ id: number; sha: string; name: string; title: string | null; date: string | null; meta: string | null }>(
        "SELECT id, sha, name, title, date, meta FROM lib_doc",
      )
      .map((r) => [Number(r.id), r]),
  );
  const sizeOf = (doc: number, sec: number): number =>
    Number(db.all<{ n: number }>("SELECT chars AS n FROM lib_sec WHERE doc = ? AND ord = ?", [doc, sec])[0]?.n ?? 0);
  return picked.map((p) => {
    const d = docs.get(p.doc);
    const o = own.get(p.doc) ?? { pack: USER, kind: "user" as const, topic: "" };
    return {
      doc: p.doc,
      pack: o.pack,
      kind: o.kind,
      topic: o.topic,
      sha: d?.sha ?? "",
      name: d?.title ?? d?.name ?? "",
      date: d?.date ?? null,
      ...audienceOf(d?.meta ?? null),
      part: p.from,
      sec: p.sec,
      at: p.at,
      head: p.head,
      size: sizeOf(p.doc, p.sec),
      text: p.head ? `${p.head}\n${p.body}` : p.body,
    };
  });
}

function cut(text: string): string {
  if (text.length <= READ_CHARS) return text;
  const head = text.slice(0, READ_CHARS);
  for (const sep of ["\n\n", "\n", "\u3002", ". "]) {
    const k = head.lastIndexOf(sep);
    if (k >= READ_CHARS / 2) return head.slice(0, k + sep.length);
  }
  return head;
}

const JUMP_BYTES = 1 << 20;

export function readSection(
  db: Db,
  a: { sha: string; sec: number; at?: number; from?: number; go?: "here" | "next" | "prev" },
): LibRead | null {
  const d = db.all<{ id: number; name: string; title: string | null }>(
    `SELECT id, name, title FROM lib_doc WHERE sha = ? AND id IN (${USABLE})`,
    [a.sha],
  )[0];
  if (!d) return null;
  const id = Number(d.id);
  const name = d.title ?? d.name;
  type SecRow = { ord: number; head: string; start: number; stop: number };
  const cols = "SELECT ord, head, start, stop FROM lib_sec WHERE doc = ? AND parts > 0";
  const go = a.go ?? "here";
  const row =
    go === "next"
      ? db.all<SecRow>(`${cols} AND ord > ? ORDER BY ord LIMIT 1`, [id, a.sec])[0]
      : go === "prev"
        ? db.all<SecRow>(`${cols} AND ord < ? ORDER BY ord DESC LIMIT 1`, [id, a.sec])[0]
        : a.from !== undefined
          ? (db.all<SecRow>(`${cols} AND start <= ? AND stop > ? LIMIT 1`, [id, a.from, a.from])[0] ??
            db.all<SecRow>(`${cols} AND ord = ?`, [id, a.sec])[0])
          : db.all<SecRow>(`${cols} AND ord = ?`, [id, a.sec])[0];
  if (!row) return { sha: a.sha, name, head: "", sec: a.sec, from: 0, to: 0, more: false, next: null, prev: null, text: "" };
  const sec = Number(row.ord);
  const start = Number(row.start);
  const stop = Number(row.stop);
  const want = go === "here" ? (a.from ?? a.at ?? start) : start;
  let from = Math.min(Math.max(start, Math.floor(want)), stop);
  const bytes = (off: number, len: number): Uint8Array =>
    db.all<{ b: Uint8Array }>("SELECT substr(raw, ?, ?) AS b FROM lib_src WHERE doc = ?", [off + 1, len, id])[0]?.b ?? new Uint8Array();
  const decode = (b: Uint8Array, stream = false) => new TextDecoder("utf-8", { ignoreBOM: true }).decode(b, { stream });
  if (go === "here" && a.from === undefined && from > start) {
    let back = Math.max(start, from - BACK_BYTES);
    const raw = bytes(back, from - back);
    let i = 0;
    while (i < raw.length && ((raw[i] ?? 0) & 0xc0) === 0x80) i++;
    back += i;
    const before = decode(raw.subarray(i));
    const dot = before.lastIndexOf(". ");
    const k = Math.max(before.lastIndexOf("\n"), dot >= 0 ? dot + 1 : -1, before.lastIndexOf("\u3002"));
    from = k >= 0 ? back + utf8Len(before.slice(0, k + 1)) : back;
  }
  const lead = bytes(from, Math.min(4, stop - from));
  let skip = 0;
  while (skip < lead.length && ((lead[skip] ?? 0) & 0xc0) === 0x80) skip++;
  from += skip;
  let text = "";
  let to = from;
  for (let round = 0; to < stop && round < 64 && text.length < READ_CHARS / 2; round++) {
    const kept = cut(decode(bytes(to, Math.min(stop - to, READ_CHARS * 4)), true));
    if (!kept) break;
    const piece = shortenJunk(kept);
    if (text && text.length + piece.length > READ_CHARS) break;
    const junk = piece !== kept && !piece.replace(/[\w+/=.:%;,?&#~-]*\u2026/g, "").trim();
    if (!(junk && text.endsWith("\u2026"))) text += piece;
    to = Math.min(stop, to + utf8Len(kept));
    if (junk && isJunk(kept.charCodeAt(kept.length - 1))) {
      const look = bytes(to, Math.min(stop - to, JUMP_BYTES));
      const k = look.findIndex((b) => !isJunk(b));
      to = Math.min(stop, to + (k >= 0 ? k : look.length));
    }
  }
  const near = (dir: "next" | "prev") =>
    db.all<{ head: string }>(
      dir === "next" ? `${cols} AND ord > ? ORDER BY ord LIMIT 1` : `${cols} AND ord < ? ORDER BY ord DESC LIMIT 1`,
      [id, sec],
    )[0];
  const next = near("next");
  const prev = near("prev");
  return {
    sha: a.sha,
    name,
    head: row.head,
    sec,
    from,
    to,
    more: to < stop,
    next: next ? next.head || "untitled" : null,
    prev: prev ? prev.head || "untitled" : null,
    text: text.trim(),
  };
}
