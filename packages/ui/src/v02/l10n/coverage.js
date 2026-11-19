/* 覆盖度：每门语言、每个域，当前原文里有多少句有译文（设计见 I18N.md 第五节）。
   分四份：人翻的（作者自带、人工改译）、机翻的、过时的（原文改过，还在用旧译文）、缺的。
   只在打开市政厅「语言」时算：要载全部原文（catalog.json）和各门语言的包。 */
import { catalog, builtinPack, builtinLocales } from "./load.js";
import SOURCES from "./packs.json";
import { candidates } from "../lib/i18n.js";

/* 一门语言的内置包是谁翻的：author 是作者（人）翻的，machine 是机翻、等人校 */
const sourceOf = (loc) => SOURCES[loc] || "machine";

export async function coverage(extra = []) {
  const cat = await catalog();
  const locs = [...new Set([...builtinLocales(), ...extra.map((l) => l.locale)])];
  const out = [];
  for (const loc of locs) {
    /* 上一级语言的译文也算：zh-Hant-HK 缺的句子沿回退链用 zh-Hant，fr-CA 用 fr */
    const chainOf = [...candidates(loc).slice(1).reverse(), loc];
    const pack = {};
    for (const l of chainOf) for (const [d, m] of Object.entries((await builtinPack(l)) || {})) pack[d] = { ...(pack[d] || {}), ...m };
    const machine = sourceOf(loc) === "machine";
    const doms = [];
    let total = 0, human = 0, mt = 0, stale = 0;
    for (const [d, entries] of Object.entries(cat)) {
      const mine = pack[d] || {}, more = extra.filter((l) => l.locale === loc && l.domain === d);
      let n = 0, h = 0, m = 0, s = 0;
      for (const [id, e] of Object.entries(entries)) {
        n++;
        const hit = mine[id] ? (machine ? "m" : "h") : more.find((l) => l.entries?.[id])?.tier === 5 ? "m" : more.some((l) => l.entries?.[id]) ? "h" : "";
        if (hit === "h") h++;
        else if (hit === "m") m++;
        else if ((e.prev || []).some((o) => mine[o] || more.some((l) => l.entries?.[o]))) s++;
      }
      doms.push({ domain: d, total: n, human: h, machine: m, stale: s });
      total += n; human += h; mt += m; stale += s;
    }
    out.push({ locale: loc, total, human, machine: mt, stale, missing: total - human - mt - stale, source: sourceOf(loc), domains: doms });
  }
  return out;
}

/* 一个数：有译文的（人翻 + 机翻）占多少，过时的算一半 */
export const pct = (c) => (c.total ? Math.floor(((c.human + c.machine + c.stale / 2) / c.total) * 100) : 0);
