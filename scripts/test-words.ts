import { hashId } from "../packages/locale/src/locale/i18n.ts";

const QUOTES = ['"', "'", "`"] as const;
const BETWEEN = /^[);}\]\n]/;
const PLUS = /\s*\+\s*(["'`])/y;
const ESCAPE = /\\(?:u\{([0-9a-fA-F]+)\}|u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|([\s\S]))/g;
const CONTEXT = /\$ctx["']?\s*:\s*(?=["'`])/g;
const HELD = /\$ctx["']?\s*:\s*([\w$]+)/g;
const NAMED = /\b(?:const|let|var)\s+([\w$]+)[^=;\n]*=\s*(?:\{\s*["']?\$ctx["']?\s*:\s*)?(?=["'`])/g;
const QUOTED = /“([^“”]+)”|「([^「」]+)」/g;
const UNTITLED = [""] as const;
const TITLED = ["", "manifest.name", "manifest.about"] as const;
const NONE: readonly string[] = [];
const LONGEST = 2000;
const LONGEST_TITLE = 300;
const CONTROL: Readonly<Record<string, string>> = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", v: "\v", "0": "\0", "\n": "" };

interface Said {
  readonly value: string;
  readonly at: number;
}

export type Words = Readonly<Record<string, Readonly<Record<string, unknown>>>>;

function unescaped(raw: string): string {
  if (!raw.includes("\\")) return raw;
  return raw.replace(ESCAPE, (_, code?: string, unit?: string, byte?: string, char = "") => {
    const hex = code ?? unit ?? byte;
    return hex === undefined ? (CONTROL[char] ?? char) : String.fromCodePoint(Number.parseInt(hex, 16));
  });
}

function closing(text: string, from: number): number {
  const quote = text[from] ?? "";
  for (let to = text.indexOf(quote, from + 1); to >= 0; to = text.indexOf(quote, to + 1)) {
    let slashes = 0;
    while (text[to - 1 - slashes] === "\\") slashes++;
    if (slashes % 2 === 0) return to;
  }
  return -1;
}

function joined(text: string, value: string, to: number): string {
  PLUS.lastIndex = to + 1;
  const more = PLUS.exec(text);
  if (!more) return value;
  const from = PLUS.lastIndex - 1;
  const end = closing(text, from);
  return end < 0 ? value : joined(text, value + unescaped(text.slice(from + 1, end)), end);
}

export function stringsIn(text: string): readonly Said[] {
  const out: Said[] = [];
  for (const quote of QUOTES) {
    let from = text.indexOf(quote);
    while (from >= 0) {
      const to = closing(text, from);
      if (to < 0) break;
      const raw = to - from <= LONGEST ? text.slice(from + 1, to) : "";
      if (raw !== "" && !BETWEEN.test(raw) && (quote === "`" || !raw.includes("\n"))) {
        const value = unescaped(raw);
        out.push({ value, at: from });
        if (value.includes("“") || value.includes("「")) {
          for (const m of value.matchAll(QUOTED)) out.push({ value: m[1] ?? m[2] ?? "", at: from });
        }
        const whole = joined(text, value, to);
        if (whole !== value) out.push({ value: whole, at: from });
      }
      from = to;
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

const literalAt = (text: string, from: number): string => unescaped(text.slice(from + 1, closing(text, from)));

function firstFrom(strings: readonly Said[], at: number): number {
  let low = 0;
  let high = strings.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((strings[middle]?.at ?? at) < at) low = middle + 1;
    else high = middle;
  }
  return low;
}

export class Sentences {
  private readonly entries = new Map<string, string[]>();
  private readonly known = new Map<string, readonly string[]>();
  private readonly contexts = new Set<string>();
  private readonly names = new Map<string, Set<string>>();

  constructor(tables: ReadonlyMap<string, Words>, texts: Iterable<string>) {
    for (const [table, domains] of tables) {
      for (const [domain, words] of Object.entries(domains)) {
        for (const [id, text] of Object.entries(words)) {
          const context = (text as { readonly ctx?: unknown } | null)?.ctx;
          if (typeof context === "string") this.contexts.add(context);
          const said = this.entries.get(id);
          const entry = `${table}\0${domain}\0${JSON.stringify(text)}`;
          if (said) said.push(entry);
          else this.entries.set(id, [entry]);
        }
      }
    }
    const written = [...texts].filter((text) => text.includes("$ctx"));
    for (const text of written) for (const m of text.matchAll(CONTEXT)) this.contexts.add(literalAt(text, m.index + m[0].length));
    for (const text of written) {
      const held = new Set([...text.matchAll(HELD)].map((m) => m[1]));
      for (const m of text.matchAll(NAMED)) {
        const context = literalAt(text, m.index + m[0].length);
        const name = m[1] ?? "";
        if (context === "" || !(held.has(name) || this.contexts.has(context))) continue;
        this.contexts.add(context);
        this.names.set(name, (this.names.get(name) ?? new Set()).add(context));
      }
    }
  }

  get ids(): Iterable<string> {
    return this.entries.keys();
  }

  wordsOf(ids: Iterable<string>): string {
    return [...ids]
      .sort()
      .map((id) => `${id}\0${(this.entries.get(id) ?? []).join("\0")}`)
      .join("\n");
  }

  private idsOf(value: string): readonly string[] {
    let ids = this.known.get(value);
    if (!ids) {
      const found: string[] = [];
      for (const context of value.length > LONGEST_TITLE ? UNTITLED : TITLED) {
        const id = hashId(value, context);
        if (this.entries.has(id)) found.push(id);
      }
      ids = found.length > 0 ? found : NONE;
      this.known.set(value, ids);
    }
    return ids;
  }

  private contextsAt(text: string, strings: readonly Said[]): readonly Said[] {
    const out = strings.filter(({ value }) => this.contexts.has(value));
    for (const [name, contexts] of this.names) {
      for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + name.length)) {
        for (const value of contexts) out.push({ value, at });
      }
    }
    return out;
  }

  saidIn(text: string): ReadonlySet<string> {
    const out = new Set<string>();
    if (this.entries.size === 0) return out;
    const strings = stringsIn(text);
    for (const { value } of strings) for (const id of this.idsOf(value)) out.add(id);
    for (const context of this.contextsAt(text, strings)) {
      if (this.entries.has(hashId("", context.value))) out.add(hashId("", context.value));
      for (let k = firstFrom(strings, context.at - LONGEST); (strings[k]?.at ?? Number.NaN) <= context.at + LONGEST; k++) {
        const id = hashId(strings[k]?.value ?? "", context.value);
        if (this.entries.has(id)) out.add(id);
      }
    }
    return out;
  }
}
