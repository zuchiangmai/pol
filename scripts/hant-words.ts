import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Plugin } from "vite";
import { hashId } from "../packages/locale/src/locale/i18n.ts";

const DEFAULT_ROOT = resolve(import.meta.dirname, "..");
const HAN = /[\u3400-\u9fff\uf900-\ufaff]/;

export type Pack = Record<string, Record<string, string>>;

interface CatalogSource {
  readonly s?: string;
}

let converters: { readonly tw: (x: string) => string; readonly hk: (x: string) => string } | undefined;

async function getConverters(): Promise<{ readonly tw: (x: string) => string; readonly hk: (x: string) => string }> {
  if (converters) return converters;
  const { Converter } = (await import("opencc-js")) as {
    Converter: (o: { from: string; to: string }) => (s: string) => string;
  };
  const sign = (x: string): string => x.replace(/(?<![標書抽求牙竹])籤(?![筒詩])/g, "簽");
  const dry = (x: string): string => x.replace(/偏幹/g, "偏乾");
  const cn2tw = Converter({ from: "cn", to: "tw" });
  const cn2hk = Converter({ from: "cn", to: "hk" });
  converters = {
    tw: (x: string): string => dry(sign(cn2tw(x))),
    hk: (x: string): string => dry(sign(cn2hk(x))),
  };
  return converters;
}

export function readHansPack(root: string = DEFAULT_ROOT): Pack {
  const hansDir = join(root, "packages/locale/src/locale/l10n/hans");
  if (!statSync(hansDir, { throwIfNoEntry: false })?.isDirectory()) return {};
  const out: Pack = {};
  for (const name of readdirSync(hansDir).sort()) {
    if (!name.endsWith(".json")) continue;
    const domain = name.slice(0, -".json".length);
    out[domain] = JSON.parse(readFileSync(join(hansDir, name), "utf8")) as Record<string, string>;
  }
  return out;
}

function sortPack(pack: Pack): Pack {
  const out: Pack = {};
  for (const domain of Object.keys(pack).sort()) {
    const entries = pack[domain] ?? {};
    const keys = Object.keys(entries).sort();
    if (keys.length === 0) continue;
    out[domain] = Object.fromEntries(keys.map((id) => [id, entries[id] as string]));
  }
  return out;
}

function addMarketManifestSources(root: string, put: (domain: string, id: string, src: string) => void): void {
  const marketDir = join(root, "market");
  if (!statSync(marketDir, { throwIfNoEntry: false })?.isDirectory()) return;
  for (const sub of readdirSync(marketDir).sort()) {
    const pkgPath = join(marketDir, sub, "package.json");
    if (!statSync(pkgPath, { throwIfNoEntry: false })?.isFile()) continue;
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
      pol?: { name?: string; title?: string; summary?: string };
    };
    if (!pkg.pol) continue;
    const domain = String(pkg.pol.name ?? sub);
    const title = String(pkg.pol.title ?? "");
    const summary = String(pkg.pol.summary ?? "");
    if (HAN.test(title)) put(domain, hashId(title, "manifest.name"), title);
    if (HAN.test(summary)) put(domain, hashId(summary, "manifest.about"), summary);
  }
}

export async function buildHantPacks(root: string = DEFAULT_ROOT): Promise<{
  readonly "zh-Hant": Pack;
  readonly "zh-Hant-HK": Pack;
}> {
  const { tw, hk } = await getConverters();
  const l10n = join(root, "packages/locale/src/locale/l10n");
  const catalog = JSON.parse(readFileSync(join(l10n, "catalog.json"), "utf8")) as Record<string, Record<string, CatalogSource>>;
  const hans = readHansPack(root);
  const hant: Pack = {};
  const hantHk: Pack = {};

  const put = (domain: string, id: string, src: string): void => {
    if (!src) return;
    const twText = tw(src);
    hant[domain] ??= {};
    (hant[domain] as Record<string, string>)[id] = twText;
    const hkText = hk(src);
    if (hkText !== twText) {
      hantHk[domain] ??= {};
      (hantHk[domain] as Record<string, string>)[id] = hkText;
    }
  };

  for (const [domain, ids] of Object.entries(catalog)) {
    for (const [id, entry] of Object.entries(ids)) {
      if (!entry.s) continue;
      put(domain, id, hans[domain]?.[id] ?? entry.s);
    }
  }
  addMarketManifestSources(root, put);
  for (const [domain, ids] of Object.entries(hans)) {
    for (const [id, src] of Object.entries(ids)) {
      put(domain, id, src);
    }
  }

  return {
    "zh-Hant": sortPack(hant),
    "zh-Hant-HK": sortPack(hantHk),
  };
}

function hantSourceFiles(root: string): string[] {
  const l10n = join(root, "packages/locale/src/locale/l10n");
  const hansDir = join(l10n, "hans");
  const files = [join(l10n, "catalog.json")];
  if (statSync(hansDir, { throwIfNoEntry: false })?.isDirectory()) {
    for (const name of readdirSync(hansDir).sort()) {
      if (name.endsWith(".json")) files.push(join(hansDir, name));
    }
  }
  const marketDir = join(root, "market");
  if (statSync(marketDir, { throwIfNoEntry: false })?.isDirectory()) {
    for (const sub of readdirSync(marketDir).sort()) {
      const pkgPath = join(marketDir, sub, "package.json");
      if (statSync(pkgPath, { throwIfNoEntry: false })?.isFile()) files.push(pkgPath);
    }
  }
  return files;
}

const HANT_SUFFIX = "/packages/locale/src/locale/l10n/packs/zh-Hant.ts";
const HANT_HK_SUFFIX = "/packages/locale/src/locale/l10n/packs/zh-Hant-HK.ts";

export function hantPacksPlugin(root: string = DEFAULT_ROOT): Plugin {
  const resolvedRoot = resolve(root);
  const l10nPrefix = `${join(resolvedRoot, "packages/locale/src/locale/l10n").replace(/\\/g, "/")}/`;
  const marketPrefix = `${join(resolvedRoot, "market").replace(/\\/g, "/")}/`;
  let cached: Promise<{ readonly "zh-Hant": Pack; readonly "zh-Hant-HK": Pack }> | undefined;

  const getPacks = () => {
    cached ??= buildHantPacks(resolvedRoot);
    return cached;
  };

  return {
    name: "pol-hant-packs",
    async load(id) {
      const clean = id.split("?")[0]?.replace(/\\/g, "/") ?? "";
      const key = clean.endsWith(HANT_SUFFIX) ? "zh-Hant" : clean.endsWith(HANT_HK_SUFFIX) ? "zh-Hant-HK" : undefined;
      if (!key) return null;
      if (typeof this.addWatchFile === "function") {
        for (const file of hantSourceFiles(resolvedRoot)) this.addWatchFile(file);
      }
      const packs = await getPacks();
      return `export default ${JSON.stringify(packs[key])};\n`;
    },
    handleHotUpdate({ file, server }) {
      const norm = file.replace(/\\/g, "/");
      const isHansOrCatalog = norm.startsWith(l10nPrefix) && (norm.includes("/hans/") || norm.endsWith("/catalog.json"));
      const isMarketManifest = norm.startsWith(marketPrefix) && norm.endsWith("/package.json");
      if (!isHansOrCatalog && !isMarketManifest) return;
      cached = undefined;
      const invalidated = [
        server.moduleGraph.getModuleById(join(resolvedRoot, HANT_SUFFIX.slice(1))),
        server.moduleGraph.getModuleById(join(resolvedRoot, HANT_HK_SUFFIX.slice(1))),
      ].filter((m): m is NonNullable<typeof m> => Boolean(m));
      for (const mod of invalidated) server.moduleGraph.invalidateModule(mod);
      return invalidated.length > 0 ? invalidated : undefined;
    },
  };
}

if (import.meta.main) {
  const packs = await buildHantPacks(DEFAULT_ROOT);
  const hans = readHansPack(DEFAULT_ROOT);
  const missingDomains = Object.keys(hans).filter((d) => packs["zh-Hant"][d] === undefined && Object.keys(hans[d] ?? {}).length > 0);
  if (missingDomains.length > 0) {
    console.error(`zh-Hant missing domain(s): ${missingDomains.join(", ")}`);
    process.exit(1);
  }
  const hantEntries = Object.values(packs["zh-Hant"]).reduce((n, m) => n + Object.keys(m).length, 0);
  const hkEntries = Object.values(packs["zh-Hant-HK"]).reduce((n, m) => n + Object.keys(m).length, 0);
  console.info(`ok  computed zh-Hant (${hantEntries} entries) and zh-Hant-HK (${hkEntries} entries)`);
}
