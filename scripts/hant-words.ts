import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { shellWords } from "./shell-words.ts";

const root = new URL("..", import.meta.url).pathname;
const packs = join(root, "packages/locale/src/locale/l10n/packs");
const { hashId } = (await import("../packages/locale/src/locale/i18n.ts")) as { hashId: (src: string, ctx: string) => string };
const { Converter } = (await import("opencc-js")) as { Converter: (o: { from: string; to: string }) => (s: string) => string };

const sign = (x: string): string => x.replace(/(?<![標書抽求牙竹])籤(?![筒詩])/g, "簽");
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
