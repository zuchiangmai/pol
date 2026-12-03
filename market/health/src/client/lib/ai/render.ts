/** Inline content of an answer. Only these kinds exist: nothing here can load a remote resource. */
export type Inline =
  | { k: "t"; text: string }
  | { k: "b"; inl: Inline[] }
  | { k: "code"; text: string }
  | { k: "link"; text: string; url: string }
  | { k: "cite"; id: string };

/** A block of an answer. */
export type Node =
  | { k: "p"; inl: Inline[] }
  | { k: "h"; inl: Inline[] }
  | { k: "ul" | "ol"; items: Inline[][] }
  | { k: "code"; text: string }
  | { k: "quote"; inl: Inline[] }
  | { k: "table"; head: Inline[][]; rows: Inline[][][] };

const safeUrl = (raw: string): string | null => {
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && !u.username && !u.password ? u.href : null;
  } catch {
    return null;
  }
};

const TOKEN = /(\*\*([^*]+)\*\*)|(`([^`]+)`)|(!?\[([^\]]*)\]\(([^)\s]*)\))|(\[(r\d{1,4})\])|(https:\/\/[^\s<>()]+)/g;

function inline(s: string, cites: ReadonlySet<string>): Inline[] {
  const out: Inline[] = [];
  let last = 0;
  const text = (t: string) => {
    if (!t) return;
    const prev = out.at(-1);
    if (prev?.k === "t") prev.text += t;
    else out.push({ k: "t", text: t });
  };
  for (const m of s.matchAll(TOKEN)) {
    const at = m.index ?? 0;
    text(s.slice(last, at));
    last = at + m[0].length;
    if (m[1]) out.push({ k: "b", inl: inline(m[2] as string, cites) });
    else if (m[3]) out.push({ k: "code", text: m[4] as string });
    else if (m[5]) {
      const url = m[5].startsWith("!") ? null : safeUrl(m[7] as string);
      if (url) out.push({ k: "link", text: (m[6] as string) || url, url });
      else text(m[0]);
    } else if (m[8]) {
      if (cites.has(m[9] as string)) out.push({ k: "cite", id: m[9] as string });
      else text(m[0]);
    } else if (m[10]) {
      const bare = m[10].replace(/[.,;:!?，。；：！？]+$/, "");
      const url = safeUrl(bare);
      if (url) {
        out.push({ k: "link", text: bare, url });
        last = at + bare.length;
      } else text(m[0]);
    }
  }
  text(s.slice(last));
  return out;
}

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());

/** Turns an answer's markdown into the nodes the page draws; raw HTML is never interpreted, only shown as text. */
export function render(md: string, cites: ReadonlySet<string> = new Set()): Node[] {
  const lines = md.replace(/\r\n?/g, "\n").split("\n");
  const out: Node[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) out.push({ k: "p", inl: inline(para.join("\n"), cites) });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string;
    if (/^\s*```/.test(line)) {
      flush();
      const body: string[] = [];
      for (i++; i < lines.length && !/^\s*```/.test(lines[i] as string); i++) body.push(lines[i] as string);
      out.push({ k: "code", text: body.join("\n") });
      continue;
    }
    const h = /^\s{0,3}#{1,6}\s+(.*)$/.exec(line);
    if (h) {
      flush();
      out.push({ k: "h", inl: inline(h[1] as string, cites) });
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1] ?? "")) {
      flush();
      const head = cells(line).map((c) => inline(c, cites));
      const rows: Inline[][][] = [];
      for (i += 2; i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i] as string); i++)
        rows.push(cells(lines[i] as string).map((c) => inline(c, cites)));
      i--;
      out.push({ k: "table", head, rows });
      continue;
    }
    const li = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (li) {
      flush();
      const k = /\d/.test(li[1] as string) ? "ol" : "ul";
      const items: Inline[][] = [inline(li[2] as string, cites)];
      for (; i + 1 < lines.length; i++) {
        const n = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(lines[i + 1] as string);
        if (!n || /\d/.test(n[1] as string) !== (k === "ol")) break;
        items.push(inline(n[2] as string, cites));
      }
      out.push({ k, items });
      continue;
    }
    const q = /^\s*>\s?(.*)$/.exec(line);
    if (q) {
      flush();
      out.push({ k: "quote", inl: inline(q[1] as string, cites) });
      continue;
    }
    if (!line.trim()) flush();
    else para.push(line);
  }
  flush();
  return out;
}
