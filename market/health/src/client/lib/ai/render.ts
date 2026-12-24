export type Inline =
  | { k: "t"; text: string }
  | { k: "b"; inl: Inline[] }
  | { k: "code"; text: string }
  | { k: "link"; text: string; url: string }
  | { k: "cite"; id: string };

export type Node =
  | { k: "p"; inl: Inline[] }
  | { k: "h"; inl: Inline[] }
  | { k: "ul" | "ol"; items: Inline[][]; start?: number }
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

const TRUSTED_HOSTS = ["who.int", "loinc.org"];
const URLS = /https:\/\/[^\s<>()"'\]]+/g;
const tidyUrl = (u: string) => u.replace(/[.,;:!?\uff0c\u3002\uff1b\uff1a\uff01\uff1f]+$/, "");

export type LinkGate = (url: string) => boolean;

export function linkGate(seen: readonly string[] = []): LinkGate {
  const known = new Set<string>();
  for (const s of seen)
    for (const m of s.matchAll(URLS)) {
      const u = safeUrl(tidyUrl(m[0]));
      if (u) known.add(u);
    }
  return (url) => {
    if (known.has(url)) return true;
    try {
      const host = new URL(url).hostname;
      return TRUSTED_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
    } catch {
      return false;
    }
  };
}

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
};

const TOKEN = /(\*\*([^*]+)\*\*)|(`([^`]+)`)|(!?\[([^\]]*)\]\(([^)\s]*)\))|(\[(r\d{1,4})\])|(https:\/\/[^\s<>()]+)/g;

function inline(s: string, cites: ReadonlySet<string>, gate: LinkGate): Inline[] {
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
    if (m[1]) out.push({ k: "b", inl: inline(m[2] as string, cites, gate) });
    else if (m[3]) out.push({ k: "code", text: m[4] as string });
    else if (m[5]) {
      const url = m[5].startsWith("!") ? null : safeUrl(m[7] as string);
      const said = (m[6] as string) || url || "";
      if (url && gate(url)) out.push({ k: "link", text: said, url });
      else if (url) text(said === url ? url : `${said} (${hostOf(url)})`);
      else text(m[0]);
    } else if (m[8]) {
      if (cites.has(m[9] as string)) out.push({ k: "cite", id: m[9] as string });
      else text(m[0]);
    } else if (m[10]) {
      const bare = tidyUrl(m[10]);
      const url = safeUrl(bare);
      if (url && gate(url)) {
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

export function render(md: string, cites: ReadonlySet<string> = new Set(), gate: LinkGate = linkGate()): Node[] {
  const lines = md.replace(/\r\n?/g, "\n").split("\n");
  const out: Node[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) out.push({ k: "p", inl: inline(para.join("\n"), cites, gate) });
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
      out.push({ k: "h", inl: inline(h[1] as string, cites, gate) });
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1] ?? "")) {
      flush();
      const head = cells(line).map((c) => inline(c, cites, gate));
      const rows: Inline[][][] = [];
      for (i += 2; i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i] as string); i++)
        rows.push(cells(lines[i] as string).map((c) => inline(c, cites, gate)));
      i--;
      out.push({ k: "table", head, rows });
      continue;
    }
    const li = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (li) {
      flush();
      const k = /\d/.test(li[1] as string) ? "ol" : "ul";
      const items: Inline[][] = [inline(li[2] as string, cites, gate)];
      for (; i + 1 < lines.length; i++) {
        const n = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(lines[i + 1] as string);
        if (!n || /\d/.test(n[1] as string) !== (k === "ol")) break;
        items.push(inline(n[2] as string, cites, gate));
      }
      const start = Number.parseInt(li[1] as string, 10);
      out.push({ k, items, ...(k === "ol" && start !== 1 ? { start } : {}) });
      continue;
    }
    const q = /^\s*>\s?(.*)$/.exec(line);
    if (q) {
      flush();
      out.push({ k: "quote", inl: inline(q[1] as string, cites, gate) });
      continue;
    }
    if (!line.trim()) flush();
    else para.push(line);
  }
  flush();
  return out;
}
