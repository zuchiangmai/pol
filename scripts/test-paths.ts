import { posix } from "node:path";

export interface Token {
  readonly kind: "word" | "text" | "template" | "mark";
  readonly value: string;
  readonly holes?: readonly (readonly Token[])[];
  readonly pieces?: readonly string[];
}

export interface PathUse {
  readonly path: string;
  readonly open: boolean;
  readonly main: boolean;
  readonly cwd: boolean;
  readonly names?: readonly string[];
}

export interface PathScan {
  readonly uses: readonly PathUse[];
  readonly texts: readonly string[];
  readonly runs: boolean;
  readonly loads: boolean;
}

interface Val {
  readonly s: string;
  readonly open: boolean;
  readonly tail?: string;
}

interface Bound {
  readonly from: number;
  readonly to: number;
  readonly val: Val | undefined;
}

const HOME = "/@";
const REGEX_BEFORE = /[(,=:[!&|?{};+\-*%^~<>]$/;
const REGEX_WORDS = new Set(["return", "typeof", "void", "delete", "in", "of", "instanceof", "new", "throw", "case", "yield", "await"]);
const JOINS = new Set(["join", "resolve"]);
const SAME = new Set(["fileURLToPath", "pathToFileURL", "realpathSync", "normalize", "String"]);
const PATH_OBJECTS = new Set(["path", "posix", "nodePath"]);
const COMPARES = new Set([
  "startsWith",
  "endsWith",
  "includes",
  "replace",
  "replaceAll",
  "split",
  "relative",
  "isAbsolute",
  "toBe",
  "toEqual",
  "toContain",
]);
const TREE_TOOLS = new Set(["git", "npm", "npx", "rg", "grep", "find", "tar", "ls"]);
const LEADING_PATH = /^[\w@.\-/]*/;
const URL_FIELDS = new Set(["href", "pathname"]);
const DECLARES = new Set(["const", "let", "var"]);
const WALKS = new Set(["map", "flatMap", "forEach", "filter", "some", "every"]);
const LOOKS = new Set([...WALKS, "length", "includes", "indexOf", "join", "at", "slice", "entries", "find", "reduce"]);
const MODIFIERS = new Set(["async", "default", "function", ...DECLARES]);
const CONTROLS = new Set(["if", "while", "for", "with"]);
const STATEMENTS = new Set([...CONTROLS, "switch"]);
const GLOB_PLUGIN = "viteImportGlobPlugin";
const LISTERS = new Set(["readdirSync", "readdir", "opendirSync", "opendir"]);
const ASKS = new Set(["startsWith", "endsWith", "includes", "indexOf", "lastIndexOf", "localeCompare"]);
const SHELL_PATH = /(?:^|[\s"'=(])((?:\.\/)?(?:apps|packages|market|vendor|scripts|deploy|docs|vectors|\.github|\.agents)\/[\w@.\-/]+)/g;
const RUNNERS = new Set([
  "spawn",
  "spawnSync",
  "execFile",
  "execFileSync",
  "exec",
  "execSync",
  "fork",
  "Worker",
  "build",
  "createServer",
  "buildApp",
  "buildAll",
  "rolldown",
  "ssrLoadModule",
  "loadConfigFromFile",
  "glob",
]);
const LEX =
  /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\\n])*"?|'(?:\\[\s\S]|[^'\\\n])*'?|`|\/|[A-Za-z_$][\w$]*|\d[\w.]*|\s+|\.\.\.|=>|[^\s]/g;
const REGEX_BODY = /\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\[\n])+\/[a-z]*/y;

function unquote(raw: string): string {
  return raw.replace(/\\([\s\S])/g, (_, c: string) => (c === "n" ? "\n" : c === "t" ? "\t" : c));
}

export function tokenize(text: string, start = 0, inHole = false): { readonly tokens: Token[]; readonly end: number } {
  const tokens: Token[] = [];
  const lex = new RegExp(LEX);
  lex.lastIndex = start;
  const controls: boolean[] = [];
  let afterControl = false;
  let depth = 0;
  for (let m = lex.exec(text); m; m = lex.exec(text)) {
    const v = m[0];
    const c = v.charCodeAt(0);
    if (c === 32 || (c >= 9 && c <= 13)) continue;
    if (v.startsWith("//") || v.startsWith("/*")) continue;
    if (v === "/") {
      const prev = tokens.at(-1);
      const starts =
        !prev ||
        (prev.kind === "mark"
          ? REGEX_BEFORE.test(prev.value) || (prev.value === ")" && afterControl)
          : prev.kind === "word" && REGEX_WORDS.has(prev.value));
      if (starts) {
        REGEX_BODY.lastIndex = m.index;
        const body = REGEX_BODY.exec(text);
        if (body) {
          lex.lastIndex = m.index + body[0].length;
          tokens.push({ kind: "text", value: "" });
          continue;
        }
      }
      tokens.push({ kind: "mark", value: v });
      continue;
    }
    if (c === 34 || c === 39) {
      tokens.push({ kind: "text", value: unquote(v.slice(1, v.length > 1 && v.at(-1) === v[0] ? -1 : undefined)) });
      continue;
    }
    if (v === "`") {
      const pieces: string[] = [];
      const holes: Token[][] = [];
      let i = lex.lastIndex;
      let piece = "";
      while (i < text.length && text[i] !== "`") {
        if (text[i] === "\\") {
          piece += text[i + 1] ?? "";
          i += 2;
        } else if (text[i] === "$" && text[i + 1] === "{") {
          pieces.push(piece);
          piece = "";
          const hole = tokenize(text, i + 2, true);
          holes.push(hole.tokens);
          i = hole.end;
        } else {
          piece += text[i];
          i++;
        }
      }
      pieces.push(piece);
      lex.lastIndex = i + 1;
      tokens.push(holes.length ? { kind: "template", value: "", pieces, holes } : { kind: "text", value: pieces[0] ?? "" });
      continue;
    }
    if (inHole) {
      if (v === "{") depth++;
      else if (v === "}") {
        if (depth === 0) return { tokens, end: lex.lastIndex };
        depth--;
      }
    }
    if (v === "(") controls.push(CONTROLS.has(tokens.at(-1)?.value ?? ""));
    else if (v === ")") afterControl = controls.pop() ?? false;
    const word = (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36;
    tokens.push({ kind: word ? "word" : "mark", value: v });
  }
  return { tokens, end: text.length };
}

const OPENERS = new Set(["(", "[", "{"]);
const CLOSERS = new Set([")", "]", "}"]);

class Reader {
  readonly uses: PathUse[] = [];
  readonly texts: string[] = [];
  private readonly closeOf: Int32Array;
  private readonly openOf: Int32Array;
  private readonly bounds = new Map<string, Bound[]>();
  private readonly mains: (readonly [number, number])[] = [];
  private readonly inHoles = new Set<string>();

  private readonly tokens: readonly Token[];
  private readonly file: string;
  private readonly cwd: boolean;
  loads = false;

  constructor(tokens: readonly Token[], file: string, cwd: boolean) {
    this.tokens = tokens;
    this.file = file;
    this.cwd = cwd;
    this.closeOf = new Int32Array(tokens.length).fill(-1);
    this.openOf = new Int32Array(tokens.length).fill(-1);
    const stack: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const v = this.mark(i);
      if (CLOSERS.has(v)) {
        const open = stack.pop();
        if (open !== undefined) this.closeOf[open] = i;
      }
      this.openOf[i] = stack.at(-1) ?? -1;
      if (OPENERS.has(v)) stack.push(i);
    }
    const note = (hole: readonly Token[]): void => {
      for (const t of hole) {
        if (t.kind === "word") this.inHoles.add(t.value);
        for (const inner of t.holes ?? []) note(inner);
      }
    };
    for (const t of tokens) for (const hole of t.holes ?? []) note(hole);
  }

  private mark(i: number): string {
    const t = this.tokens[i];
    return t?.kind === "mark" ? t.value : "";
  }

  private word(i: number): string {
    const t = this.tokens[i];
    return t?.kind === "word" ? t.value : "";
  }

  private close(i: number): number {
    const end = this.closeOf[i] ?? -1;
    return end < 0 ? this.tokens.length : end;
  }

  private blockEnd(i: number): number {
    let open = this.openOf[i] ?? -1;
    while (open >= 0 && this.mark(open) !== "{") open = this.openOf[open] ?? -1;
    return open < 0 ? this.tokens.length : this.close(open);
  }

  private callee(i: number): string {
    const open = this.openOf[i] ?? -1;
    return open >= 0 && this.mark(open) === "(" ? this.word(open - 1) : "";
  }

  private lookup(name: string, at: number): Bound | undefined {
    let best: Bound | undefined;
    for (const b of this.bounds.get(name) ?? []) {
      if (at >= b.from && at <= b.to && (!best || b.to - b.from <= best.to - best.from)) best = b;
    }
    return best;
  }

  private bound(name: string, from: number, to: number, val: Val | undefined): void {
    const known = this.bounds.get(name);
    if (known) known.push({ from, to, val });
    else this.bounds.set(name, [{ from, to, val }]);
  }

  private args(open: number): (readonly [number, number])[] {
    const end = this.close(open);
    const out: (readonly [number, number])[] = [];
    let from = open + 1;
    for (let i = open + 1; i < end; i++) {
      const v = this.mark(i);
      if (OPENERS.has(v)) i = this.close(i);
      else if (v === ",") {
        out.push([from, i]);
        from = i + 1;
      }
    }
    if (from < end) out.push([from, end]);
    return out;
  }

  private within(hole: readonly Token[], at: number): Reader {
    const inner = new Reader(hole, this.file, this.cwd);
    for (const name of this.bounds.keys()) {
      const seen = this.lookup(name, at);
      if (seen) inner.bound(name, 0, hole.length, seen.val);
    }
    return inner;
  }

  private whole(from: number, to: number): Val | undefined {
    const got = this.value(from);
    return got && got.next === to ? got.val : undefined;
  }

  private joined(open: number, isResolve: boolean): Val | undefined {
    let s = "";
    let first = true;
    for (const [from, to] of this.args(open)) {
      const val = this.mark(from) === "..." ? undefined : this.whole(from, to);
      if (!val) return first ? undefined : { s, open: true, ...(to - from === 1 ? { tail: this.word(from) } : {}) };
      if (val.s.startsWith("/") && (first || isResolve)) s = val.s;
      else s = first ? val.s : posix.join(s, val.s);
      if (val.open) return { s, open: true };
      first = false;
    }
    return first ? undefined : { s, open: false };
  }

  private value(i: number): { readonly val: Val | undefined; readonly next: number } | undefined {
    let got = this.primary(i);
    while (got) {
      const at: number = got.next;
      const field = this.mark(at) === "." ? this.word(at + 1) : "";
      if (URL_FIELDS.has(field)) got = { val: got.val, next: at + 2 };
      else if (field === "toString" && this.mark(at + 2) === "(") got = { val: got.val, next: this.close(at + 2) + 1 };
      else if (this.word(at) === "as" && this.word(at + 1) !== "") got = { val: got.val, next: at + 2 };
      else if (this.mark(at) === "+") {
        const more = this.primary(at + 1);
        const left: Val | undefined = got.val;
        if (!left) return undefined;
        got = more?.val
          ? { val: left.open ? left : { s: left.s + more.val.s, open: more.val.open }, next: more.next }
          : { val: { s: left.s, open: true }, next: more?.next ?? this.tokens.length };
      } else break;
    }
    return got;
  }

  private primary(i: number): { readonly val: Val | undefined; readonly next: number } | undefined {
    const t = this.tokens[i];
    if (!t) return undefined;
    if (t.kind === "text") return { val: { s: t.value, open: false }, next: i + 1 };
    if (t.kind === "template") {
      let s = "";
      for (let k = 0; k < (t.pieces?.length ?? 0); k++) {
        s += t.pieces?.[k] ?? "";
        const hole = t.holes?.[k];
        if (!hole) continue;
        const only = this.within(hole, i).whole(0, hole.length);
        if (!only || only.open) {
          const last = s.endsWith("/") && k + 2 === t.pieces?.length && t.pieces[k + 1] === "" && hole.length === 1 && !only;
          return { val: { s: s + (only?.s ?? ""), open: true, ...(last ? { tail: hole[0]?.value ?? "" } : {}) }, next: i + 1 };
        }
        s += only.s;
      }
      return { val: { s, open: false }, next: i + 1 };
    }
    if (t.kind === "mark") {
      if (t.value !== "(") return undefined;
      const end = this.close(i);
      const inner = this.whole(i + 1, end);
      return inner ? { val: inner, next: end + 1 } : undefined;
    }
    const w = t.value;
    if (this.mark(i - 1) === "." && !(JOINS.has(w) && PATH_OBJECTS.has(this.word(i - 2)))) return undefined;
    if (w === "import" && this.mark(i + 1) === "." && this.word(i + 2) === "meta" && this.mark(i + 3) === ".") {
      const field = this.word(i + 4);
      if (field === "dirname") return { val: { s: `${HOME}/${posix.dirname(this.file)}`, open: false }, next: i + 5 };
      if (field === "url" || field === "filename") return { val: { s: `${HOME}/${this.file}`, open: false }, next: i + 5 };
      return undefined;
    }
    if (w === "__dirname") return { val: { s: `${HOME}/${posix.dirname(this.file)}`, open: false }, next: i + 1 };
    if (w === "__filename") return { val: { s: `${HOME}/${this.file}`, open: false }, next: i + 1 };
    if (this.cwd && w === "process" && this.mark(i + 1) === "." && this.word(i + 2) === "cwd" && this.mark(i + 3) === "(") {
      return { val: { s: HOME, open: false }, next: this.close(i + 3) + 1 };
    }
    if (this.cwd && w === "process" && this.word(i + 2) === "env" && (this.word(i + 4) === "PWD" || this.word(i + 4) === "INIT_CWD")) {
      return { val: { s: HOME, open: false }, next: i + 5 };
    }
    if (PATH_OBJECTS.has(w) && this.mark(i + 1) === "." && this.mark(i + 3) === "(") return this.primary(i + 2);
    if (JOINS.has(w) && this.mark(i + 1) === "(") return { val: this.joined(i + 1, w === "resolve"), next: this.close(i + 1) + 1 };
    if ((SAME.has(w) || w === "dirname") && this.mark(i + 1) === "(") {
      const arg = this.args(i + 1)[0];
      const val = arg ? this.whole(arg[0], arg[1]) : undefined;
      const next = this.close(i + 1) + 1;
      if (!val || w !== "dirname") return { val, next };
      return { val: val.open ? val : { s: posix.dirname(val.s), open: false }, next };
    }
    if (w === "new" && this.word(i + 1) === "URL" && this.mark(i + 2) === "(") {
      const [a, b] = this.args(i + 2);
      const next = this.close(i + 2) + 1;
      const base = b ? this.whole(b[0], b[1]) : undefined;
      const rel = a ? this.whole(a[0], a[1]) : undefined;
      if (!b) return { val: rel, next };
      if (!base) return { val: undefined, next };
      const dir = base.s.endsWith("/") ? base.s : posix.dirname(base.s);
      if (base.open || !rel) return { val: { s: dir, open: true }, next };
      return { val: { s: posix.join(dir, rel.s), open: rel.open }, next };
    }
    const bound = this.lookup(w, i);
    return bound?.val ? { val: bound.val, next: i + 1 } : undefined;
  }

  private static anchored(val: Val | undefined): Val | undefined {
    return val && (val.s === HOME || val.s.startsWith(`${HOME}/`)) ? val : undefined;
  }

  bind(): void {
    for (let i = 0; i < this.tokens.length; i++) {
      if (this.word(i) === "if" && this.mark(i + 1) === "(") {
        const end = this.close(i + 1);
        const test = this.tokens.slice(i + 2, end).map((t) => t.value);
        const main = test.includes("main") && test.includes("meta") && !test.includes("!");
        if ((main || test.includes("argv")) && this.mark(end + 1) === "{") this.mains.push([end + 1, this.close(end + 1)]);
      }
    }
    for (let pass = 0; pass < 2; pass++) {
      this.bounds.clear();
      for (let i = 0; i < this.tokens.length; i++) if (DECLARES.has(this.word(i))) this.declareAt(i);
      for (let i = 0; i < this.tokens.length; i++) if (this.takes(i)) this.shadow(i);
    }
  }

  private declareAt(i: number): void {
    const loop = this.word((this.openOf[i] ?? 0) - 1) === "for";
    const to = loop ? this.bodyEnd(this.openOf[i] ?? -1) : this.blockEnd(i);
    for (let at = i + 1; at < this.tokens.length; at++) {
      const from = at - 1;
      if (OPENERS.has(this.mark(at))) {
        for (let k = at + 1; k < this.close(at); k++) if (this.word(k) !== "") this.bound(this.word(k), from, to, undefined);
      } else if (this.word(at) === "") return;
      else if (from === i || ["=", ":", ",", ";"].includes(this.mark(at + 1))) {
        this.bound(this.word(at), from, to, this.initial(at, to, this.word(i) === "const"));
      }
      while (at < to && this.mark(at) !== "," && this.mark(at) !== ";" && !CLOSERS.has(this.mark(at))) {
        at = OPENERS.has(this.mark(at)) ? this.close(at) + 1 : at + 1;
      }
      if (this.mark(at) !== ",") return;
    }
  }

  private initial(name: number, to: number, constant: boolean): Val | undefined {
    const eq = this.equals(name + 1);
    const got = eq < 0 ? undefined : this.value(eq + 1);
    if (!got) return undefined;
    if (!constant && this.changed(this.word(name), name + 1, to)) return Reader.anchored(got.val) ? { s: HOME, open: true } : undefined;
    const after = this.mark(got.next);
    return after === "" || after === ";" || after === "," || after === "}" ? got.val : undefined;
  }

  private takes(open: number): boolean {
    if (this.mark(open) !== "(" || STATEMENTS.has(this.word(open - 1))) return false;
    const after = this.mark(this.close(open) + 1);
    if (after === "=>" || after === "{") return true;
    if (after !== ":") return false;
    if (this.word(open - 1) === "" || this.word(open - 2) === "function") return true;
    return this.args(open).some(([a]) => this.word(a) !== "" && this.mark(this.mark(a + 1) === "?" ? a + 2 : a + 1) === ":");
  }

  private shadow(open: number): void {
    for (const [a, b] of this.args(open)) {
      for (let k = a; k < b && this.mark(k) !== ":" && this.mark(k) !== "="; k++) {
        const names = OPENERS.has(this.mark(k)) ? this.tokens.slice(k, this.close(k)) : [this.tokens[k]];
        for (const t of names) if (t?.kind === "word" && this.bounds.has(t.value)) this.bound(t.value, open, this.bodyEnd(open), undefined);
        if (OPENERS.has(this.mark(k))) k = this.close(k);
      }
    }
  }

  private assigned(i: number): boolean {
    const [a, b, c] = [this.mark(i + 1), this.mark(i + 2), this.mark(i + 3)];
    if (a === "=") return b !== "=";
    return "+-*/%|&?".includes(a || " ") && (b === "=" || (b === a && (c === "=" || a === "+" || a === "-")));
  }

  private changed(name: string, from: number, to: number): boolean {
    for (let j = from; j <= to; j++) if (this.word(j) === name && this.mark(j - 1) !== "." && this.assigned(j)) return true;
    return false;
  }

  private hidden(name: number): boolean {
    let k = name - 1;
    while (MODIFIERS.has(this.word(k))) k--;
    return this.word(k) !== "export";
  }

  private rebound(name: string, from: number, to: number): boolean {
    for (let j = from; j <= to; j++) {
      if (this.word(j) !== name || this.mark(j - 1) === ".") continue;
      if (DECLARES.has(this.word(j - 1)) || this.assigned(j)) return true;
      for (let open = this.openOf[j] ?? -1; open >= from; open = this.openOf[open] ?? -1) {
        if (DECLARES.has(this.word(open - 1)) || this.takes(open)) return true;
      }
    }
    return false;
  }

  private fixed(name: string, declared: number): boolean {
    if (!this.hidden(declared) || this.inHoles.has(name)) return false;
    return this.tokens.every((_, j) => {
      if (this.word(j) !== name || j === declared || this.mark(j - 1) === ".") return true;
      if (this.word(j - 1) === "of" || this.mark(j - 1) === "...") return true;
      if (this.mark(j + 1) === ".") return LOOKS.has(this.word(j + 2));
      return this.mark(j - 1) === "(" && this.word(j - 2) === "each";
    });
  }

  private equals(i: number): number {
    if (this.mark(i) === "=") return i;
    if (this.mark(i) !== ":") return -1;
    for (let k = i + 1; k < i + 12; k++) {
      const v = this.mark(k);
      if (v === "=") return k;
      if (v === ";" || v === "=>" || v === "(") return -1;
    }
    return -1;
  }

  private declared(i: number): boolean {
    if (this.mark(i - 1) !== "=") return false;
    let k = i - 2;
    while (k > 0 && k > i - 12 && !DECLARES.has(this.word(k))) k--;
    if (!DECLARES.has(this.word(k)) || this.equals(k + 2) !== i - 1) return false;
    if (this.word(k - 1) === "export") return false;
    return this.lookup(this.word(k + 1), i)?.val !== undefined;
  }

  private workdir(i: number): boolean {
    const isDefault = this.mark(i - 1) === "=" && this.mark(i - 3) === ":";
    const named = isDefault ? this.word(i - 4) : this.mark(i - 1) === ":" ? this.word(i - 2) : "";
    if (named !== "cwd" && named !== "root") return false;
    let open = this.openOf[i] ?? -1;
    while (open >= 0 && this.mark(open) !== "(") open = this.openOf[open] ?? -1;
    if (named === "root" && !isDefault) return this.word(open - 1) === GLOB_PLUGIN;
    const command = this.tokens[open + 1];
    return open < 0 || !TREE_TOOLS.has(command?.kind === "text" ? (command.value.trim().split(/\s/)[0] ?? "") : "");
  }

  private listOf(from: number, to: number): readonly string[] | undefined {
    const end = this.word(to - 1) === "const" && this.word(to - 2) === "as" ? to - 2 : to;
    if (this.mark(from) === "[" && this.close(from) === end - 1) {
      const items = this.args(from).map(([a, b]) => (b - a === 1 && this.tokens[a]?.kind === "text" ? this.tokens[a]?.value : undefined));
      return items.every((item) => item !== undefined) ? items : undefined;
    }
    if (end - from !== 1 || this.word(from) === "") return undefined;
    const bound = this.lookup(this.word(from), from);
    if (!bound || this.word(bound.from) !== "const" || !this.fixed(this.word(from), bound.from + 1)) return undefined;
    const eq = this.equals(bound.from + 2);
    let stop = eq + 1;
    while (stop < this.tokens.length && this.mark(stop) !== ";" && this.mark(stop) !== ",")
      stop = OPENERS.has(this.mark(stop)) ? this.close(stop) + 1 : stop + 1;
    return eq < 0 ? undefined : this.listOf(eq + 1, stop);
  }

  private bodyEnd(open: number): number {
    let at = this.close(open) + 1;
    while (at < this.tokens.length && this.mark(at) !== "{" && this.mark(at) !== "=>" && this.mark(at) !== ";") at++;
    if (this.mark(at) === "=>") at++;
    if (this.mark(at) === "{") return this.close(at);
    const outer = this.openOf[open] ?? -1;
    while (at < this.tokens.length && this.mark(at) !== ";" && at !== this.close(outer))
      at = OPENERS.has(this.mark(at)) ? this.close(at) + 1 : at + 1;
    return at;
  }

  private givenTo(open: number): readonly string[] | undefined {
    const call = this.openOf[open] ?? -1;
    if (call < 0 || this.mark(call) !== "(") return undefined;
    if (this.mark(call - 1) === ")") {
      const each = this.closeOf.indexOf(call - 1);
      return this.word(each - 1) === "each" ? this.listOf(each + 1, call - 1) : undefined;
    }
    if (open !== call + 1 || !WALKS.has(this.word(call - 1)) || this.mark(call - 2) !== ".") return undefined;
    const from = this.mark(call - 3) === "]" ? this.closeOf.indexOf(call - 3) : call - 3;
    return this.mark(from - 1) === "." ? undefined : this.listOf(from, call - 2);
  }

  private calledWith(open: number, name: number, depth: number): readonly string[] | undefined {
    const at = this.word(name);
    if (at === "" || !this.hidden(name) || this.inHoles.has(at)) return undefined;
    const found: string[] = [];
    for (let j = 0; j < this.tokens.length; j++) {
      if (this.word(j) !== at || j === name || this.mark(j - 1) === ".") continue;
      const first = this.mark(j + 1) === "(" ? this.args(j + 1)[0] : undefined;
      if (!first || first[1] - first[0] !== 1) return undefined;
      const arg = this.tokens[first[0]];
      const values = arg?.kind === "text" ? [arg.value] : arg?.kind === "word" ? this.choices(arg.value, first[0], depth + 1) : undefined;
      if (!values) return undefined;
      found.push(...values);
    }
    return this.mark(open) === "(" && found.length > 0 ? found : undefined;
  }

  private choices(name: string, at: number, depth = 0): readonly string[] | undefined {
    if (depth > 3) return undefined;
    for (let k = at - 1; k > 0; k--) {
      if (this.word(k) !== name) continue;
      const open = this.openOf[k] ?? -1;
      if (this.mark(open) !== "(" || at > this.bodyEnd(open)) continue;
      if (this.inHoles.has(name) || this.rebound(name, this.close(open) + 1, this.bodyEnd(open))) return undefined;
      if (DECLARES.has(this.word(k - 1)) && this.word(k + 1) === "of") return this.listOf(k + 2, this.close(open));
      if (k !== open + 1 || at < this.close(open) || (this.mark(k + 1) !== ":" && this.mark(k + 1) !== ")" && this.mark(k + 1) !== ","))
        continue;
      if (this.mark(open - 1) === "=" && DECLARES.has(this.word(open - 3))) return this.calledWith(open, open - 2, depth);
      if (this.word(open - 2) === "function") return this.calledWith(open, open - 1, depth);
      return this.givenTo(open);
    }
    return undefined;
  }

  private unknownModule(i: number): boolean {
    const given = this.mark(i - 1) !== "." && !this.takes(i + 1) ? this.args(i + 1)[0] : undefined;
    const first = given ? this.tokens[given[0]] : undefined;
    if (!given || first?.kind === "text" || (first?.pieces?.[0] ?? "") !== "") return false;
    return Reader.anchored(this.whole(given[0], given[1])) === undefined;
  }

  private isMain(i: number): boolean {
    return this.mains.some(([from, to]) => i >= from && i <= to);
  }

  scan(from = 0, to = this.tokens.length): void {
    for (let i = from; i < to; i++) {
      const t = this.tokens[i];
      if (!t) continue;
      if (t.kind === "text") {
        if (t.value !== "") this.texts.push(t.value);
        if (/\s/.test(t.value)) for (const m of t.value.matchAll(SHELL_PATH)) this.texts.push(m[1] ?? "");
        continue;
      }
      if (t.kind === "template") {
        const val = this.primary(i)?.val;
        const place = Reader.anchored(val);
        if (place && !this.declared(i)) this.add(i, place);
        else if (!place && val && val.s !== "" && !(t.pieces ?? []).some((p) => /\s/.test(p)))
          this.texts.push(val.open ? `${val.s}*` : val.s);
        for (const [k, hole] of (t.holes ?? []).entries()) {
          const after = t.pieces?.[k + 1] ?? "";
          const inner = this.within(hole, i);
          const only = place ? undefined : Reader.anchored(inner.whole(0, hole.length));
          if (only) {
            const rest = LEADING_PATH.exec(after)?.[0] ?? "";
            this.add(i, { s: only.s + rest, open: only.open || (rest === after && k + 1 < (t.holes?.length ?? 0)) });
            continue;
          }
          inner.scan();
          this.loads ||= inner.loads;
          this.texts.push(...inner.texts);
          if (!place) this.uses.push(...inner.uses);
        }
        continue;
      }
      if (t.kind !== "word") continue;
      if (DECLARES.has(t.value)) {
        i++;
        continue;
      }
      if (this.mark(i + 1) === ":" && this.mark(i - 1) !== "?" && !this.lookup(t.value, i)?.val) continue;
      if (t.value === "import" && this.mark(i + 1) === "(") this.loads ||= this.unknownModule(i);
      const listed = LISTERS.has(t.value) && this.mark(i + 1) === "(" ? this.tokens[i + 2] : undefined;
      if (listed?.kind === "text") this.texts.push(`${listed.value}/`);
      const got = this.value(i);
      const place = got ? Reader.anchored(got.val) : undefined;
      if (got && place) {
        const isKey = this.mark(i + 1) === ":" && (this.mark(i - 1) === "{" || this.mark(i - 1) === ",");
        const field = this.mark(got.next) === "." && got.next === i + 1;
        const compared = COMPARES.has(this.callee(i));
        const changes = this.mark(got.next) === "." && this.mark(got.next + 2) === "(" && !ASKS.has(this.word(got.next + 1));
        if (changes) this.add(i, { s: HOME, open: true });
        else if (!isKey && !field && !compared && !this.declared(i)) this.add(i, place);
        if (place.open) {
          for (let k = i + 1; k < got.next; k++) {
            const inner = this.mark(k) === "," ? this.value(k + 1) : undefined;
            if (inner && Reader.anchored(inner.val) && this.mark(inner.next) !== ")" && this.mark(inner.next) !== ",")
              this.scan(k + 1, inner.next);
          }
        }
        i = got.next - 1;
        continue;
      }
      if (JOINS.has(t.value) && this.mark(i + 1) === "(") {
        const parts = this.args(i + 1);
        const head = parts[0];
        if (parts.length > 1 && head && !this.whole(head[0], head[1])) {
          for (const [a, b] of parts) if (b - a > 1 || this.tokens[a]?.kind !== "text") this.scan(a, b);
          i = this.close(i + 1);
        }
      }
    }
  }

  private add(i: number, val: Val): void {
    const rest = posix.normalize(val.s).slice(HOME.length + 1);
    if (val.s !== HOME && !posix.normalize(val.s).startsWith(`${HOME}/`)) return;
    const main = this.isMain(i);
    const names = val.open && val.tail ? this.choices(val.tail, i) : undefined;
    if (names) {
      for (const name of names) this.uses.push({ path: posix.join(rest, name), open: false, main, cwd: false });
      return;
    }
    const path = val.open && !val.s.endsWith("/") && val.tail === undefined && !this.atSegment(i) ? posix.dirname(rest) : rest;
    this.uses.push({
      path: path === "." ? "" : path.replace(/\/$/, ""),
      open: val.open,
      main,
      cwd: this.workdir(i),
      ...(val.tail ? { names: [val.tail] } : {}),
    });
  }

  private atSegment(i: number): boolean {
    const w = this.word(i);
    return JOINS.has(w) || PATH_OBJECTS.has(w) || w === "new";
  }
}

export function scanPaths(source: string | readonly Token[], file: string, options: { readonly cwd: boolean }): PathScan {
  const tokens = typeof source === "string" ? tokenize(source).tokens : source;
  const reader = new Reader(tokens, file, options.cwd);
  reader.bind();
  reader.scan();
  const runs = tokens.some((t, i) => {
    if (t.kind !== "word" || !RUNNERS.has(t.value)) return false;
    const next = tokens[i + 1];
    const before = tokens[i - 1];
    if (before?.value === "(" && tokens[i - 2]?.value === "promisify") return true;
    return next?.kind === "mark" && next.value === "(" && !(t.value === "exec" && before?.value === ".");
  });
  return { uses: reader.uses, texts: reader.texts, runs, loads: reader.loads };
}
