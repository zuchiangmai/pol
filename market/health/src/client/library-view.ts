import type { LibSub } from "./lib/health/db/lib-sub.ts";
import type { LibPack } from "./lib/health/db/library.ts";
import { type Catalog, type CatPack, isPackId } from "./lib/health/packs.ts";

export type UiLang = "en" | "zh-Hans" | "zh-Hant";

export const uiLangOf = (lang: string): UiLang => {
  const l = lang.toLowerCase();
  if (!l.startsWith("zh")) return "en";
  return /^zh-(hant|tw|hk|mo)/.test(l) ? "zh-Hant" : "zh-Hans";
};

const OFFICIAL = "https://zuchiangmai.com";
const OFFICIAL_WWW = "https://www.zuchiangmai.com";

export function packLink(text: string, here: string): string | null {
  let u: URL;
  try {
    u = new URL(text.trim());
  } catch {
    return null;
  }
  let home: string;
  try {
    home = new URL(here).origin;
  } catch {
    home = OFFICIAL;
  }
  if (u.origin !== OFFICIAL && u.origin !== OFFICIAL_WWW && u.origin !== home) return null;
  if (!/^\/health\/lib\/?$/.test(u.pathname)) return null;
  return packOfHash(u.hash);
}

export function packOfHash(hash: string): string | null {
  const p = new URLSearchParams(hash.replace(/^#/, "")).get("p");
  return p && isPackId(p) ? p : null;
}

const recommendedId = (ui: UiLang): string => (ui === "en" ? "public.en" : "public.zh-hans");

export function recommended(cat: Catalog, ui: UiLang): CatPack | null {
  const live = cat.packs.filter((p) => p.kind === "public" && p.status === "active");
  return live.find((p) => p.id === recommendedId(ui)) ?? live[0] ?? null;
}

interface TopicRow {
  id: string;
  name: string;
  icd: string | null;
  bytes: number;
  metrics: string[];
}

export interface ChapterGroup {
  id: string | null;
  title: string | null;
  topics: TopicRow[];
}

const topicName = (cat: Catalog, p: CatPack, id: string, fallback: string, ui: UiLang): string => {
  if (p.kind !== "public") return fallback;
  const n = cat.topicNames[id];
  return (ui === "en" ? n?.en : (n?.["zh-Hans"] ?? n?.en)) ?? fallback;
};

export function chapterTree(cat: Catalog, p: CatPack, ui: UiLang): ChapterGroup[] {
  const known = new Map(cat.chapters.map((c) => [c.id, c]));
  const groups = new Map<string | null, ChapterGroup>();
  for (const t of p.topics) {
    const c = t.chapter ? known.get(t.chapter) : undefined;
    const key = c ? c.id : null;
    let g = groups.get(key);
    if (!g) {
      g = { id: key, title: c ? (ui === "en" ? c.who.en : c.who.zh) : null, topics: [] };
      groups.set(key, g);
    }
    g.topics.push({
      id: t.id,
      name: topicName(cat, p, t.id, t.title, ui),
      icd: t.icd11 ? `ICD-11 ${t.icd11.code} · ${(ui === "en" ? t.icd11.who.en : t.icd11.who.zh) ?? t.icd11.who.en ?? ""}`.trim() : null,
      bytes: t.bytes,
      metrics: t.metrics.map((m) => m.code),
    });
  }
  return [...groups.values()].sort((a, b) => (a.id === null ? 1 : b.id === null ? -1 : a.id.localeCompare(b.id)));
}

interface Elsewhere {
  id: string;
  name: string;
  pack: string;
  lang: CatPack["lang"];
}

export function onlyElsewhere(cat: Catalog, p: CatPack, ui: UiLang): Elsewhere[] {
  if (p.kind !== "public") return [];
  const here = new Set(p.topics.map((t) => t.id));
  const out = new Map<string, Elsewhere>();
  for (const o of cat.packs)
    if (o.id !== p.id && o.kind === "public" && o.status === "active")
      for (const t of o.topics)
        if (!here.has(t.id) && !out.has(t.id))
          out.set(t.id, { id: t.id, name: topicName(cat, o, t.id, t.title, ui), pack: o.id, lang: o.lang });
  return [...out.values()];
}

export interface PackFamily {
  main: CatPack;
  others: CatPack[];
}

const familyId = (p: CatPack): string => {
  const suffix = `.${p.lang.toLowerCase()}`;
  return p.id.endsWith(suffix) ? p.id.slice(0, -suffix.length) : p.id;
};

export function families(packs: readonly CatPack[], ui: UiLang): PackFamily[] {
  const by = new Map<string, CatPack[]>();
  for (const p of packs) by.set(familyId(p), [...(by.get(familyId(p)) ?? []), p]);
  const want = ui === "en" ? "en" : "zh-Hans";
  return [...by.values()].flatMap((g) => {
    const main = g.find((p) => p.lang === want) ?? g[0];
    return main ? [{ main, others: g.filter((p) => p !== main) }] : [];
  });
}

export function topicNames(cat: Catalog, p: CatPack, ui: UiLang, picked: LibSub["picked"] = "all"): string[] {
  const shown = picked === "all" || picked === null ? p.topics : p.topics.filter((x) => picked.includes(x.id));
  return shown.map((x) => topicName(cat, p, x.id, x.title, ui));
}

export function related(groups: readonly ChapterGroup[], flagged: ReadonlySet<string>): string[] {
  return groups.flatMap((g) => g.topics.filter((t) => t.metrics.some((m) => flagged.has(m))).map((t) => t.id));
}

export type PackStatus =
  | { s: "off" }
  | { s: "installing"; picked: "all" | string[] }
  | { s: "failed"; picked: "all" | string[] }
  | { s: "withdrawn" }
  | { s: "on"; version: number; updated: number; docs: number; bytes: number; picked: LibSub["picked"] };

export function statusOf(id: string, packs: readonly LibPack[], subs: readonly LibSub[], failed: readonly string[] = []): PackStatus {
  const sub = subs.find((s) => s.pack === id);
  const h = packs.find((x) => x.id === id);
  if (h?.state === "withdrawn") return { s: "withdrawn" };
  if (!sub || sub.picked === null) return { s: "off" };
  if (!h || h.state === "installing") return { s: failed.includes(id) ? "failed" : "installing", picked: sub.picked };
  return { s: "on", version: h.version, updated: h.updated, docs: h.docs, bytes: h.bytes, picked: sub.picked };
}

export const staleDays = (fetched: number | null, now: number): number | null =>
  fetched === null || now - fetched < 2 * 86_400_000 ? null : Math.floor((now - fetched) / 86_400_000);
