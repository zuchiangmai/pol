import type { Db } from "./engine.ts";

export interface LibDoc {
  id: number;
  name: string;
  added: number;
  chars: number;
  parts: number;
}

export interface LibHit {
  doc: number;
  name: string;
  part: number;
  text: string;
}

interface Part {
  head: string;
  body: string;
}

const VERSION = 2;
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

const DDL = [
  `CREATE TABLE IF NOT EXISTS lib_doc (
     id    INTEGER PRIMARY KEY,
     sha   TEXT    NOT NULL UNIQUE,
     name  TEXT    NOT NULL,
     added INTEGER NOT NULL,
     chars INTEGER NOT NULL,
     parts INTEGER NOT NULL
   ) STRICT`,
  "CREATE VIRTUAL TABLE IF NOT EXISTS lib_part USING fts5 (head, body, doc UNINDEXED, part UNINDEXED, tokenize = 'trigram')",
];

export function initLibrary(db: Db): void {
  const v = Number(db.all<{ user_version: number }>("PRAGMA user_version")[0]?.user_version ?? 0);
  if (v < VERSION) {
    db.exec("DROP TABLE IF EXISTS lib_part");
    db.exec("DROP TABLE IF EXISTS lib_doc");
  }
  for (const s of DDL) db.exec(s);
  if (v < VERSION) db.exec(`PRAGMA user_version = ${VERSION}`);
}

const clean = (s: string) =>
  s
    .normalize("NFKC")
    .replace(/\r\n?/g, "\n")
    .replace(/[^\S\n]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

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

export function splitMarkdown(text: string): Part[] {
  const out: Part[] = [];
  const path: string[] = [];
  let head = "";
  let cur = "";
  let fresh = false;
  let fence = false;
  const flush = (carry: boolean) => {
    const body = cur.trim();
    if (fresh && body) out.push({ head, body });
    cur = carry && body ? tail(body) : "";
    fresh = false;
  };
  const add = (s: string, sep: string | null) => {
    if (cur && cur.length + 1 + s.length > PART_CHARS && fresh) flush(true);
    cur = !cur ? s : sep === null ? glue(cur, s) : `${cur}${sep}${s}`;
    fresh = true;
  };
  for (const block of clean(text)
    .slice(0, MAX_TEXT)
    .split(/\n{2,}/)) {
    const lines = block.split("\n");
    let para: string[] = [];
    const takePara = () => {
      const p = para.join("\n").trim();
      para = [];
      if (!p) return;
      if (p.length <= PART_CHARS) add(p, "\n");
      else for (const [i, s] of sentences(p).entries()) add(s, i ? null : "\n");
    };
    for (const line of lines) {
      const mark = FENCE.test(line.trim());
      const h = fence || mark ? null : HEADING.exec(line.trim());
      if (mark) fence = !fence;
      if (!h) {
        para.push(line);
        continue;
      }
      takePara();
      flush(false);
      const level = h[1]?.length ?? 1;
      path.length = Math.min(path.length, level - 1);
      while (path.length < level - 1) path.push("");
      path.push((h[2] ?? "").replace(/[*_`]/g, "").trim());
      head = path.filter(Boolean).join(" > ");
    }
    takePara();
  }
  flush(false);
  return out;
}

export function addDoc(db: Db, a: { sha: string; name: string; text: string; now: number }): { id: number; parts: number; fresh: boolean } {
  const had = db.all<{ id: number; parts: number }>("SELECT id, parts FROM lib_doc WHERE sha = ?", [a.sha])[0];
  if (had) return { id: Number(had.id), parts: Number(had.parts), fresh: false };
  const parts = splitMarkdown(a.text);
  if (!parts.length) return { id: 0, parts: 0, fresh: false };
  let id = 0;
  db.tx(() => {
    db.exec("INSERT INTO lib_doc (sha, name, added, chars, parts) VALUES (?, ?, ?, ?, ?)", [
      a.sha,
      a.name.slice(0, 200) || "untitled",
      Math.floor(a.now),
      parts.reduce((n, p) => n + p.body.length, 0),
      parts.length,
    ]);
    id = Number(db.all<{ id: number }>("SELECT last_insert_rowid() AS id")[0]?.id ?? 0);
    const st = db.prepare("INSERT INTO lib_part (head, body, doc, part) VALUES (?, ?, ?, ?)");
    try {
      for (const [i, p] of parts.entries()) st.run([p.head, p.body, id, i + 1]);
    } finally {
      st.finalize();
    }
  });
  return { id, parts: parts.length, fresh: true };
}

export function listDocs(db: Db): LibDoc[] {
  return db
    .all<LibDoc>("SELECT id, name, added, chars, parts FROM lib_doc ORDER BY added DESC, id DESC")
    .map((r) => ({ id: Number(r.id), name: r.name, added: Number(r.added), chars: Number(r.chars), parts: Number(r.parts) }));
}

export function removeDoc(db: Db, id: number): boolean {
  let gone = false;
  db.tx(() => {
    db.exec("DELETE FROM lib_part WHERE doc = ?", [id]);
    db.exec("DELETE FROM lib_doc WHERE id = ?", [id]);
    gone = Number(db.all<{ n: number }>("SELECT changes() AS n")[0]?.n ?? 0) > 0;
  });
  return gone;
}

const norm = (s: string) =>
  clean(s)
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
}

export function searchLibrary(db: Db, groups: readonly (readonly string[])[], limit = 5): LibHit[] {
  const terms = termsOf(groups);
  if (!terms.length) return [];
  const stat = db.all<{ n: number; c: number }>("SELECT sum(parts) AS n, sum(chars) AS c FROM lib_doc")[0];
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
        `SELECT rowid AS id, head, body, doc, part FROM lib_part WHERE ${where}${long ? " ORDER BY rank" : ""} LIMIT ? OFFSET ?`,
        [...args, PAGE, seen],
      );
      seen += page.length;
      for (const r of page) {
        const n = HEAD_WEIGHT * positions(r.head.toLowerCase(), t).length + positions(r.body.toLowerCase(), t).length;
        if (n) hits.push({ r: { id: Number(r.id), head: r.head, body: r.body, doc: Number(r.doc), part: Number(r.part) }, n });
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
  const picked: { doc: number; from: number; to: number; body: string; head: string; tail: string; score: number; g: Set<string> }[] = [];
  const left = cands.map((c) => ({ ...c, g: grams(c.r.body) }));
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
        if (c.r.part < near.from) near.head = c.r.head || near.head;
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
    picked.push({ doc: c.r.doc, from: c.r.part, to: c.r.part, body: c.r.body, head: c.r.head, tail: c.r.head, score: c.score, g: c.g });
  }
  const names = new Map(db.all<{ id: number; name: string }>("SELECT id, name FROM lib_doc").map((r) => [Number(r.id), r.name]));
  return picked.map((p) => ({ doc: p.doc, name: names.get(p.doc) ?? "", part: p.from, text: p.head ? `${p.head}\n${p.body}` : p.body }));
}
