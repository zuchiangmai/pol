// The words pol added to V0.2's, in the languages that can be made here.
//
// pol's own sentences (the pol-… domains) get their Traditional Chinese from
// the source text the way V0.2 made its own (sibian-os scripts/l10n.mjs):
// OpenCC, Taiwan's words for zh-Hant and Hong Kong's for zh-Hant-HK, the
// latter holding only the sentences that differ. Machine conversion, not a
// translation: a sentence is the same sentence in other characters.
//
// The sentences pol added to V0.2's views, in V0.2's own domains, are listed
// with their English in packages/ui/src/v02/l10n/added.json (V0.2's catalogue
// does not hold them): their English goes into the English pack and their
// Traditional Chinese is made the same way.
//
//   node scripts/hant-words.ts           writes the packs
//   node scripts/hant-words.ts --check   exits 1 when they are out of date
//
// Everything else in the packs is left exactly as it is.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { shellWords } from "./shell-words.ts";

const root = new URL("..", import.meta.url).pathname;
const packs = join(root, "packages/ui/src/v02/l10n/packs");
const { hashId } = (await import("../packages/ui/src/v02/lib/i18n.js")) as { hashId: (src: string, ctx: string) => string };
const { Converter } = (await import("opencc-js")) as { Converter: (o: { from: string; to: string }) => (s: string) => string };

// As V0.2: OpenCC's Taiwan words, with the interface's usual spellings put back.
const TW_FIX: readonly (readonly [string, string])[] = [
  ["賬號", "帳號"],
  ["賬戶", "帳戶"],
  ["賬本", "帳本"],
  ["臺", "台"],
  // OpenCC's Taiwan phrases turn 社区 into 社群; the owner's words are the mainland ones in Traditional characters.
  ["社群日曆", "社區日曆"],
  // The same for 审核 (稽核) and 默认 (預設).
  ["稽核", "審核"],
  ["預設", "默認"],
  ["金鑰", "密鑰"],
];
// 签 here is nearly always to sign; OpenCC often gives 籤, which is right only in 標籤, 書籤 and the like.
const sign = (x: string): string => x.replace(/(?<![標書抽求牙竹])籤(?![筒詩])/g, "簽");
const cn2tw = Converter({ from: "cn", to: "twp" });
const cn2hk = Converter({ from: "cn", to: "hk" });
const tw = (x: string): string => TW_FIX.reduce((s, [a, b]) => s.split(a).join(b), sign(cn2tw(x)));
const hk = (x: string): string => sign(cn2hk(x));

type Pack = Record<string, Record<string, string>>;
const read = (name: string): Pack => JSON.parse(readFileSync(join(packs, name), "utf8")) as Pack;
const json = (o: unknown): string => `${JSON.stringify(o, null, 1)}\n`;

interface Added {
  readonly s: string;
  readonly ctx?: string;
  readonly en: string;
}
const added = JSON.parse(readFileSync(join(root, "packages/ui/src/v02/l10n/added.json"), "utf8")) as Record<string, Added[]>;

/** Puts what pol added to V0.2's views into V0.2's domains of a pack: a new id at the end, a known one in its place. */
function withAdded(pack: Pack, text: (x: Added) => string | undefined): void {
  for (const [domain, list] of Object.entries(added)) {
    for (const x of list) {
      const said = text(x);
      if (said === undefined) continue;
      pack[domain] ??= {};
      (pack[domain] as Record<string, string>)[hashId(x.s, x.ctx ?? "")] = said;
    }
  }
}

/** The pack with its pol-… domains made afresh, what pol added to V0.2's views put in, and the rest left alone. */
function made(name: string, convert: (src: string) => string, only: (src: string, text: string) => boolean): string {
  const pack = Object.fromEntries(Object.entries(read(name)).filter(([domain]) => !domain.startsWith("pol-")));
  withAdded(pack, (x) => (only(x.s, convert(x.s)) ? convert(x.s) : undefined));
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
