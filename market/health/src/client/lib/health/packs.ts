import type { LibHit } from "./db/library.ts";

const FORMAT = 1;
const LANGS = ["en", "zh-Hans"] as const;
type PackLang = (typeof LANGS)[number];
export const ABSENT_MS = 24 * 3600 * 1000;

const PACK_ID = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/;
const TOPIC_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const HEX64 = /^[0-9a-f]{64}$/;
const CHAPTER = /^[0-9]{2}$/;
const PATH = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[a-z0-9._/-]{1,200}$/;
const MAX_FILES = 2000;
const MAX_TOPICS = 1000;
const MAX_FIELD = 200;

const HIDDEN: readonly (readonly [number, number])[] = [
  [0x0, 0x8],
  [0xb, 0x1f],
  [0x7f, 0x9f],
  [0xad, 0xad],
  [0x61c, 0x61c],
  [0x180e, 0x180e],
  [0x200b, 0x200f],
  [0x202a, 0x202e],
  [0x2060, 0x206f],
  [0xfeff, 0xfeff],
  [0xfff9, 0xfffb],
  [0xe000, 0xf8ff],
  [0xe0000, 0xe007f],
  [0xf0000, 0xffffd],
  [0x100000, 0x10fffd],
];

const INVISIBLE = new RegExp(`[${HIDDEN.map(([a, b]) => `\\u{${a.toString(16)}}-\\u{${b.toString(16)}}`).join("")}]`, "gu");

export const cleanText = (s: string): string => s.replace(/\r\n?/g, "\n").replace(INVISIBLE, "");

export const cleanLine = (s: string, max = MAX_FIELD): string => [...cleanText(s).replace(/\s+/g, " ").trim()].slice(0, max).join("");

export const isPackId = (s: string): boolean => s.length <= 80 && PACK_ID.test(s);

export type Role = "team" | "dietitian" | "coach" | "advisor";

interface Icd11 {
  code: string;
  uri: string;
  browser: string | null;
  who: { en: string | null; zh: string | null };
}

interface Metric {
  code: string;
  name: string;
}

interface Topic {
  id: string;
  title: string;
  icd11: Icd11 | null;
  chapter: string | null;
  metrics: Metric[];
  bytes: number;
}

interface BlobRef {
  sha256: string;
  bytes: number;
}

export interface CatPack {
  id: string;
  kind: "public" | "expert";
  status: "active" | "withdrawn";
  title: string;
  description: string;
  publisher: { name: string; role: Role };
  reviewed: boolean;
  reviewer: "owner" | "medical" | null;
  lang: PackLang;
  license: string;
  version: number;
  updated: string;
  manifest: BlobRef | null;
  bundle: BlobRef | null;
  withdrawnFiles: string[];
  topics: Topic[];
}

interface Chapter {
  id: string;
  uri: string;
  who: { en: string | null; zh: string | null };
}

interface TopicName {
  en: string | null;
  "zh-Hans": string | null;
  aka: string[];
}

export interface Catalog {
  notices: string[];
  icd11Release: string;
  topicNames: Record<string, TopicName>;
  chapters: Chapter[];
  packs: CatPack[];
}

interface Withdrawn {
  sha256: string;
  path: string;
  reason: string;
}

export interface Manifest {
  id: string;
  kind: "public" | "expert";
  version: number;
  status: "active" | "withdrawn";
  title: string;
  publisher: { name: string; role: Role };
  lang: PackLang;
  license: string;
  attribution: string;
  reviewed: boolean;
  reviewer: "owner" | "medical" | null;
  topics: Topic[];
  files: { path: string; sha256: string; bytes: number; topic: string }[];
  bundle: BlobRef;
  withdrawn: Withdrawn[];
  notices: string[];
}

type Parsed<T> = { ok: true; value: T } | { ok: false; why: "format" | "bad" };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown, max = MAX_FIELD): string | null => (typeof v === "string" ? cleanLine(v, max) || null : null);
const nat = (v: unknown): number | null => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const hex = (v: unknown): string | null => (typeof v === "string" && HEX64.test(v) ? v : null);
const isLang = (v: unknown): v is PackLang => typeof v === "string" && LANGS.some((l) => l === v);
const ROLES: readonly Role[] = ["team", "dietitian", "coach", "advisor"];
const role = (v: unknown): Role => ROLES.find((r) => r === v) ?? "team";

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

const blob = (v: unknown): BlobRef | null => {
  if (!isObj(v)) return null;
  const sha256 = hex(v.sha256);
  const bytes = nat(v.bytes);
  return sha256 && bytes !== null ? { sha256, bytes } : null;
};

const who = (v: unknown): { en: string | null; zh: string | null } =>
  isObj(v) ? { en: str(v.en, 400), zh: str(v.zh, 400) } : { en: null, zh: null };

const icd11 = (v: unknown): Icd11 | null => {
  if (!isObj(v)) return null;
  const code = str(v.code, 40);
  const uri = str(v.uri, 300);
  if (!code || !uri || !/^https?:\/\/id\.who\.int\//.test(uri)) return null;
  const browser = str(v.browser, 300);
  return { code, uri, browser: browser && /^https:\/\/icd\.who\.int\//.test(browser) ? browser : null, who: who(v.who) };
};

const LOINC_CODE = /^[0-9]{1,7}-[0-9]$/;

type LoincNames = ReadonlyMap<string, string>;

const loincOf = (v: unknown): LoincNames => {
  const out = new Map<string, string>();
  const terms = isObj(v) && isObj(v.terms) ? v.terms : {};
  for (const [code, t] of Object.entries(terms)) {
    const name = isObj(t) ? str(t.name, 200) : null;
    if (LOINC_CODE.test(code) && name) out.set(code, name);
  }
  return out;
};

const topic = (v: unknown, loinc: LoincNames): Topic | null => {
  if (!isObj(v) || typeof v.id !== "string" || v.id.length > 64 || !TOPIC_ID.test(v.id)) return null;
  const chapter = typeof v.chapter === "string" && CHAPTER.test(v.chapter) ? v.chapter : null;
  return {
    id: v.id,
    title: str(v.title) ?? v.id,
    icd11: icd11(v.icd11),
    chapter,
    metrics: list(v.metrics).flatMap((m) => {
      const name = typeof m === "string" ? loinc.get(m) : undefined;
      return typeof m === "string" && name ? [{ code: m, name }] : [];
    }),
    bytes: nat(v.bytes) ?? 0,
  };
};

const topics = (v: unknown, loinc: LoincNames): Topic[] => {
  const seen = new Set<string>();
  const out: Topic[] = [];
  for (const t of list(v).slice(0, MAX_TOPICS)) {
    const x = topic(t, loinc);
    if (x && !seen.has(x.id)) {
      seen.add(x.id);
      out.push(x);
    }
  }
  return out;
};

const reviewOf = (kind: "public" | "expert", v: Record<string, unknown>): { reviewed: boolean; reviewer: "owner" | "medical" | null } => {
  const reviewed = kind === "public" && v.reviewed === true;
  return { reviewed, reviewer: reviewed ? (v.reviewer === "medical" ? "medical" : "owner") : null };
};

const publisherOf = (v: unknown): { name: string; role: Role } =>
  isObj(v) ? { name: str(v.name, 120) ?? "", role: role(v.role) } : { name: "", role: "team" };

const catPack = (v: unknown, loinc: LoincNames): CatPack | null => {
  if (!isObj(v) || typeof v.id !== "string" || !isPackId(v.id) || !isLang(v.lang)) return null;
  const kind = v.kind === "public" ? "public" : v.kind === "expert" ? "expert" : null;
  if (!kind || v.access !== "public" || (kind === "public") !== v.id.startsWith("public.")) return null;
  const status = v.status === "active" ? "active" : v.status === "withdrawn" ? "withdrawn" : null;
  const version = nat(v.version) ?? (status === "withdrawn" ? 0 : null);
  if (!status || version === null || (status === "active" && version < 1)) return null;
  const manifest = blob(v.manifest);
  const bundle = blob(v.bundle);
  if (status === "active" && (!manifest || !bundle)) return null;
  return {
    id: v.id,
    kind,
    status,
    title: str(v.title) ?? v.id,
    description: str(v.description) ?? "",
    publisher: publisherOf(v.publisher),
    ...reviewOf(kind, v),
    lang: v.lang,
    license: str(v.license, 60) ?? "",
    version,
    updated: str(v.updated, 40) ?? "",
    manifest,
    bundle,
    withdrawnFiles: list(v.withdrawnFiles)
      .map(hex)
      .filter((h): h is string => !!h),
    topics: topics(v.topics, loinc),
  };
};

export function parseCatalog(text: string): Parsed<Catalog> {
  const v = parseJson(text);
  if (!isObj(v) || nat(v.format) === null) return { ok: false, why: "bad" };
  if (Number(v.format) > FORMAT) return { ok: false, why: "format" };
  const loinc = loincOf(v.loinc);
  const packs: CatPack[] = [];
  const seen = new Set<string>();
  for (const p of list(v.packs)) {
    const x = catPack(p, loinc);
    if (x && !seen.has(x.id)) {
      seen.add(x.id);
      packs.push(x);
    }
  }
  if (!packs.some((p) => p.status === "active")) return { ok: false, why: "bad" };
  const names: Record<string, TopicName> = {};
  if (isObj(v.topicNames))
    for (const [id, n] of Object.entries(v.topicNames)) {
      if (!TOPIC_ID.test(id) || !isObj(n)) continue;
      const aka = isObj(n.aka) ? n.aka : {};
      names[id] = {
        en: str(n.en),
        "zh-Hans": str(n["zh-Hans"]),
        aka: LANGS.flatMap((l) => list(aka[l]).map((a) => str(a, 80))).filter((a): a is string => !!a),
      };
    }
  const chapters: Chapter[] = [];
  for (const c of list(v.chapters)) {
    if (!isObj(c) || typeof c.id !== "string" || !CHAPTER.test(c.id)) continue;
    chapters.push({ id: c.id, uri: str(c.uri, 300) ?? "", who: who(c.who) });
  }
  return {
    ok: true,
    value: {
      notices: list(v.notices)
        .map((n) => str(n, 1000))
        .filter((n): n is string => !!n),
      icd11Release: str(v.icd11Release, 20) ?? "",
      topicNames: names,
      chapters,
      packs,
    },
  };
}

export function parseManifest(text: string, want: { id: string; version: number }): Parsed<Manifest> {
  const v = parseJson(text);
  if (!isObj(v) || nat(v.format) === null) return { ok: false, why: "bad" };
  if (Number(v.format) > FORMAT) return { ok: false, why: "format" };
  const kind = v.kind === "public" ? "public" : v.kind === "expert" ? "expert" : null;
  const bundle = blob(v.bundle);
  if (v.id !== want.id || v.version !== want.version || !kind || !bundle || !isLang(v.lang) || v.status !== "active")
    return { ok: false, why: "bad" };
  const t = topics(v.topics, loincOf(v.loinc));
  const ids = new Set(t.map((x) => x.id));
  const files: Manifest["files"] = [];
  const paths = new Set<string>();
  for (const f of list(v.files)) {
    if (!isObj(f) || typeof f.path !== "string" || !PATH.test(f.path) || paths.has(f.path)) return { ok: false, why: "bad" };
    const sha256 = hex(f.sha256);
    const bytes = nat(f.bytes);
    if (!sha256 || bytes === null || typeof f.topic !== "string" || !ids.has(f.topic)) return { ok: false, why: "bad" };
    paths.add(f.path);
    files.push({ path: f.path, sha256, bytes, topic: f.topic });
  }
  if (files.length > MAX_FILES) return { ok: false, why: "bad" };
  const withdrawn: Withdrawn[] = [];
  for (const w of list(v.withdrawn)) {
    const sha256 = isObj(w) ? hex(w.sha256) : null;
    if (isObj(w) && sha256) withdrawn.push({ sha256, path: str(w.path) ?? "", reason: str(w.reason, 400) ?? "" });
  }
  const gone = new Set(withdrawn.map((w) => w.sha256));
  if (files.some((f) => gone.has(f.sha256))) return { ok: false, why: "bad" };
  return {
    ok: true,
    value: {
      id: want.id,
      kind,
      version: want.version,
      status: "active",
      title: str(v.title) ?? want.id,
      publisher: publisherOf(v.publisher),
      lang: v.lang,
      license: str(v.license, 60) ?? "",
      attribution: str(v.attribution) ?? "",
      ...reviewOf(kind, v),
      topics: t,
      files,
      bundle,
      withdrawn,
      notices: list(v.notices)
        .map((n) => str(n, 1000))
        .filter((n): n is string => !!n),
    },
  };
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as BufferSource));
  return Array.from(d, (b) => b.toString(16).padStart(2, "0")).join("");
}

interface BundleFile {
  sha256: string;
  topic: string;
  path: string;
  raw: Uint8Array;
}

export async function openBundle(bytes: Uint8Array, m: Manifest): Promise<BundleFile[] | null> {
  if (bytes.length !== m.bundle.bytes || (await sha256Hex(bytes)) !== m.bundle.sha256) return null;
  let v: unknown;
  try {
    v = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return null;
  }
  if (!isObj(v) || v.id !== m.id || v.version !== m.version) return null;
  const got = list(v.files);
  if (got.length !== m.files.length) return null;
  const out: BundleFile[] = [];
  const enc = new TextEncoder();
  for (const [i, f] of m.files.entries()) {
    const g = got[i];
    if (!isObj(g) || g.path !== f.path || g.sha256 !== f.sha256 || typeof g.text !== "string") return null;
    const raw = enc.encode(g.text);
    if ((await sha256Hex(raw)) !== f.sha256) return null;
    out.push({ sha256: f.sha256, topic: f.topic, path: f.path, raw });
  }
  return out;
}

interface Held {
  id: string;
  version: number;
  state: "installing" | "active" | "withdrawn";
  missing: number | null;
}

export interface PackStep {
  id: string;
  state: "active" | "withdrawn";
  missing: number | null;
  withdraw: string[];
  update: CatPack | null;
}

export function planCatalog(held: readonly Held[], cat: Catalog, now: number): PackStep[] {
  const byId = new Map(cat.packs.map((p) => [p.id, p]));
  return held.map((h) => {
    const p = byId.get(h.id);
    if (!p) {
      if (h.missing === null)
        return { id: h.id, state: h.state === "withdrawn" ? "withdrawn" : "active", missing: now, withdraw: [], update: null };
      const gone = now - h.missing >= ABSENT_MS;
      return { id: h.id, state: gone || h.state === "withdrawn" ? "withdrawn" : "active", missing: h.missing, withdraw: [], update: null };
    }
    if (p.status === "withdrawn") return { id: h.id, state: "withdrawn", missing: null, withdraw: [], update: null };
    return { id: h.id, state: "active", missing: null, withdraw: p.withdrawnFiles, update: p.version > h.version ? p : null };
  });
}

export type LibFound = LibHit & { src: LibSource | null };

export interface LibSource {
  kind: "public" | "expert";
  pack: string;
  title: string;
  version: number;
  publisher: string;
  role: Role;
  reviewed: boolean;
  reviewer: "owner" | "medical" | null;
  lang: PackLang;
  license: string;
  attribution: string;
  topic: string | null;
}

export function sourceOf(m: Manifest, topic: string): LibSource {
  return {
    kind: m.kind,
    pack: m.id,
    title: m.title,
    version: m.version,
    publisher: m.publisher.name,
    role: m.publisher.role,
    reviewed: m.reviewed,
    reviewer: m.reviewer,
    lang: m.lang,
    license: m.license,
    attribution: m.attribution,
    topic: m.topics.find((t) => t.id === topic)?.title ?? null,
  };
}
