/* 覆盖度：每门语言、每个域，当前原文里有多少句有译文（设计见 I18N.md 第五节）。
   分四份：人翻的（作者自带、人工改译）、机翻的、过时的（原文改过，还在用旧译文）、缺的。
   只在打开市政厅「语言」时算：要载全部原文（catalog.json）和各门语言的包。 */
import { candidates, HANS, sourceLang } from "../i18n.ts";
import { builtinLocales, builtinPack, catalog } from "./load.ts";
import SOURCES from "./packs.json" with { type: "json" };

export interface DomainCoverage {
  readonly domain: string;
  readonly total: number;
  readonly human: number;
  readonly machine: number;
  readonly stale: number;
}

export interface Coverage {
  readonly locale: string;
  readonly total: number;
  readonly human: number;
  readonly machine: number;
  readonly stale: number;
  readonly missing: number;
  readonly source: string;
  readonly domains: readonly DomainCoverage[];
}

export interface ExtraLayer {
  readonly locale: string;
  readonly domain: string;
  readonly tier?: number;
  readonly entries?: Readonly<Record<string, string>>;
}

const sourcesMap = SOURCES as Readonly<Record<string, string>>;
const sourceOf = (loc: string): string => sourcesMap[loc] || "machine";

export async function coverage(extra: readonly ExtraLayer[] = []): Promise<Coverage[]> {
  const cat = await catalog();
  const locs = [...new Set([...builtinLocales(), ...extra.map((l) => l.locale)])];
  const out: Coverage[] = [];
  for (const loc of locs) {
    const chainOf = [...candidates(loc).slice(1).reverse(), loc];
    const pack: Record<string, Record<string, string>> = {};
    for (const l of chainOf) {
      for (const [d, m] of Object.entries((await builtinPack(l)) || {})) pack[d] = { ...(pack[d] || {}), ...m };
    }
    const machine = sourceOf(loc) === "machine";
    const doms: DomainCoverage[] = [];
    let total = 0;
    let human = 0;
    let mt = 0;
    let stale = 0;
    for (const [d, entries] of Object.entries(cat)) {
      const mine = pack[d] || {};
      const more = extra.filter((l) => l.locale === loc && l.domain === d);
      let n = 0;
      let h = 0;
      let m = 0;
      let s = 0;
      for (const [id, e] of Object.entries(entries)) {
        n++;
        const hit = mine[id]
          ? machine
            ? "m"
            : "h"
          : more.find((l) => l.entries?.[id])?.tier === 5
            ? "m"
            : more.some((l) => l.entries?.[id])
              ? "h"
              : "";
        if (hit === "h" || (loc === HANS && sourceLang(e.s) === HANS)) h++;
        else if (hit === "m") m++;
        else if ((e.prev || []).some((o) => mine[o] || more.some((l) => l.entries?.[o]))) s++;
      }
      doms.push({ domain: d, total: n, human: h, machine: m, stale: s });
      total += n;
      human += h;
      mt += m;
      stale += s;
    }
    out.push({ locale: loc, total, human, machine: mt, stale, missing: total - human - mt - stale, source: sourceOf(loc), domains: doms });
  }
  return out;
}

export const pct = (c: { readonly total: number; readonly human: number; readonly machine: number; readonly stale: number }): number =>
  c.total ? Math.floor(((c.human + c.machine + c.stale / 2) / c.total) * 100) : 0;
