// The Traditional Chinese packs, and the English of what pol added to V0.2's views.
//
// Every sentence's Traditional Chinese is made from its source text with
// OpenCC, glyphs only: the mainland words in Traditional characters, Taiwan's
// glyph forms for zh-Hant and Hong Kong's for zh-Hant-HK, the latter holding
// only the sentences that differ (owner 2026-11-20, zumind 0155; V0.2 used
// Taiwan's words). Machine conversion, not a translation: a sentence is the
// same sentence in other characters. The sources are pol's own sentences (the
// pol-… domains), V0.2's catalogue (its domains) and
// packages/locale/src/locale/l10n/added.json (what pol added to V0.2's views, with
// its English, which goes into the English pack).
//
//   node scripts/hant-words.ts           writes the packs
//   node scripts/hant-words.ts --check   exits 1 when they are out of date
//
// A pack entry with no source in any of the three is left exactly as it is.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { shellWords } from "./shell-words.ts";

const root = new URL("..", import.meta.url).pathname;
const packs = join(root, "packages/locale/src/locale/l10n/packs");
const { hashId } = (await import("../packages/locale/src/locale/i18n.js")) as { hashId: (src: string, ctx: string) => string };
const { Converter } = (await import("opencc-js")) as { Converter: (o: { from: string; to: string }) => (s: string) => string };

// 签 here is nearly always to sign; OpenCC often gives 籤, which is right only in 標籤, 書籤 and the like.
const sign = (x: string): string => x.replace(/(?<![標書抽求牙竹])籤(?![筒詩])/g, "簽");
// "tw" and "hk" change glyphs only; "twp" would also swap in Taiwan's words (軟體, 資訊, 預設).
const cn2tw = Converter({ from: "cn", to: "tw" });
const cn2hk = Converter({ from: "cn", to: "hk" });
const tw = (x: string): string => sign(cn2tw(x));
const hk = (x: string): string => sign(cn2hk(x));

interface Source {
  readonly s?: string;
}
const catalog = JSON.parse(readFileSync(join(root, "packages/locale/src/locale/l10n/catalog.json"), "utf8")) as Record<
  string,
  Record<string, Source>
>;

type Pack = Record<string, Record<string, string>>;
const read = (name: string): Pack => JSON.parse(readFileSync(join(packs, name), "utf8")) as Pack;
const json = (o: unknown): string => `${JSON.stringify(o, null, 1)}\n`;

interface Added {
  readonly s: string;
  readonly ctx?: string;
  readonly en: string;
}
const added = JSON.parse(readFileSync(join(root, "packages/locale/src/locale/l10n/added.json"), "utf8")) as Record<string, Added[]>;

/** Puts what pol added to V0.2's views into V0.2's domains of a pack: a new id at the end, a known one in its place. */
function withAdded(pack: Pack, text: (x: Added) => string | undefined): void {
  for (const [domain, list] of Object.entries(added)) {
    for (const x of list) {
      const said = text(x);
      if (said === undefined) {
        delete pack[domain]?.[hashId(x.s, x.ctx ?? "")];
        continue;
      }
      pack[domain] ??= {};
      (pack[domain] as Record<string, string>)[hashId(x.s, x.ctx ?? "")] = said;
    }
  }
}

/** The pack made afresh from every source: V0.2's catalogue, what pol added to V0.2's views, and pol's own domains. */
function made(name: string, convert: (src: string) => string, only: (src: string, text: string) => boolean): string {
  const pack = Object.fromEntries(Object.entries(read(name)).filter(([domain]) => !domain.startsWith("pol-")));
  for (const [domain, ids] of Object.entries(catalog)) {
    const entries: Record<string, string> = pack[domain] ?? {};
    pack[domain] = entries;
    for (const [id, x] of Object.entries(ids)) {
      if (!x.s) continue;
      const text = convert(x.s);
      if (only(x.s, text)) entries[id] = text;
      else delete entries[id];
    }
  }
  withAdded(pack, (x) => (only(x.s, convert(x.s)) ? convert(x.s) : undefined));
  for (const [domain, entries] of Object.entries(pack)) if (Object.keys(entries).length === 0) delete pack[domain];
  const ours: Pack = {};
  for (const s of shellWords(root)) {
    if (!s.domain.startsWith("pol-") || s.src === "") continue;
    const text = convert(s.src);
    if (only(s.src, text)) {
      ours[s.domain] ??= {};
      (ours[s.domain] as Record<string, string>)[hashId(s.src, s.ctx)] = text;
    }
  }
  for (const domain of Object.keys(ours).sort()) {
    const entries = ours[domain] as Record<string, string>;
    pack[domain] = Object.fromEntries(
      Object.keys(entries)
        .sort()
        .map((id) => [id, entries[id] as string]),
    );
  }
  return json(pack);
}

/** The English pack with the English of what pol added to V0.2's views. */
function english(): string {
  const pack = read("en.json");
  withAdded(pack, (x) => x.en);
  return json(pack);
}

const wanted = {
  "en.json": english(),
  "zh-Hant.json": made("zh-Hant.json", tw, () => true),
  "zh-Hant-HK.json": made("zh-Hant-HK.json", hk, (src) => hk(src) !== tw(src)),
};
let stale = 0;
for (const [name, text] of Object.entries(wanted)) {
  const path = join(packs, name);
  if (readFileSync(path, "utf8") === text) continue;
  stale += 1;
  if (process.argv.includes("--check")) console.error(`${name} is out of date: run node scripts/hant-words.ts`);
  else writeFileSync(path, text);
}
if (process.argv.includes("--check") && stale > 0) process.exit(1);
console.info(stale === 0 ? "the packs hold what pol added, up to date" : `wrote ${stale} pack(s)`);
