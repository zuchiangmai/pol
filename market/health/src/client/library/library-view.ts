import type { LibSub } from "../lib/health/db/lib-sub.ts";
import type { LibPack } from "../lib/health/db/library.ts";
import { type Catalog, type CatPack, isPackId } from "../lib/health/packs.ts";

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
}

interface ChapterGroup {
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
    });
  }
  return [...groups.values()].sort((a, b) => (a.id === null ? 1 : b.id === null ? -1 : a.id.localeCompare(b.id)));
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
    const main = g.find((p) => p.lang === want && p.status === "active") ?? g.find((p) => p.status === "active") ?? g[0];
    return main ? [{ main, others: g.filter((p) => p !== main) }] : [];
  });
}

export function topicNames(cat: Catalog, p: CatPack, ui: UiLang): string[] {
  return p.topics.map((x) => topicName(cat, p, x.id, x.title, ui));
}

type PackStatus = { s: "off" } | { s: "installing" } | { s: "failed" } | { s: "withdrawn" } | { s: "on"; picked: LibSub["picked"] };

export function statusOf(id: string, packs: readonly LibPack[], subs: readonly LibSub[], failed: readonly string[] = []): PackStatus {
  const sub = subs.find((s) => s.pack === id);
  const h = packs.find((x) => x.id === id);
  if (h?.state === "withdrawn") return { s: "withdrawn" };
  if (!sub || sub.picked === null) return { s: "off" };
  if (!h || h.state === "installing") return { s: failed.includes(id) ? "failed" : "installing" };
  return { s: "on", picked: sub.picked };
}

export const staleDays = (fetched: number | null, now: number): number | null =>
  fetched === null || now - fetched < 2 * 86_400_000 ? null : Math.floor((now - fetched) / 86_400_000);

export const members = (fam: PackFamily): CatPack[] => [fam.main, ...fam.others];

export const liveMembers = (fam: PackFamily): CatPack[] => members(fam).filter((p) => p.status === "active");

export function familyPack(fam: PackFamily): CatPack {
  const seen = new Set<string>();
  const from = liveMembers(fam).length ? liveMembers(fam) : members(fam);
  const topics = from.flatMap((p) => p.topics.filter((x) => !seen.has(x.id) && (seen.add(x.id), true)));
  return { ...fam.main, topics };
}

export const familyBytes = (fam: PackFamily): number => liveMembers(fam).reduce((n, p) => n + (p.bundle?.bytes ?? 0), 0);

export type FamilyStatus = { s: "off" } | { s: "installing" } | { s: "failed" } | { s: "partial" } | { s: "withdrawn" } | { s: "on" };

export function familyStatus(
  fam: PackFamily,
  packs: readonly LibPack[],
  subs: readonly LibSub[],
  failed: readonly string[] = [],
): FamilyStatus {
  const all = members(fam).map((p) => ({ p, st: statusOf(p.id, packs, subs, failed) }));
  const live = all.filter((x) => x.p.status === "active" && x.st.s !== "withdrawn");
  const held = all.filter((x) => x.st.s !== "off");
  if (!live.length) return held.length ? { s: "withdrawn" } : { s: "off" };
  if (live.every((x) => x.st.s === "off")) return held.length ? { s: "partial" } : { s: "off" };
  if (live.some((x) => x.st.s === "failed")) return { s: "failed" };
  if (live.some((x) => x.st.s === "installing")) return { s: "installing" };
  const on = live.flatMap((x) => (x.st.s === "on" ? [x.st] : []));
  if (on.length < live.length || on.some((x) => x.picked !== "all")) return { s: "partial" };
  return { s: "on" };
}

export function familyOf(fams: readonly PackFamily[], id: string): PackFamily | null {
  return fams.find((f) => members(f).some((p) => p.id === id)) ?? null;
}
