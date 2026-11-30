/* 内置的语言包：packs/<语言>.json 是 { 域: { 编号: 译文 } }，跟着城邦的代码走，算「作者自带」。 */
import { VERSION } from "../../version.ts";
import { chain, type Layer, type Meta, packsFor, resolve, SOURCE, use } from "../i18n.ts";
import META from "./meta.json" with { type: "json" };

export interface CatalogEntry {
  readonly s: string;
  readonly ctx?: string;
  readonly note?: string;
  readonly max?: number;
  readonly key?: boolean;
  readonly f?: readonly string[];
  readonly prev?: readonly string[];
}

export type Pack = Readonly<Record<string, Readonly<Record<string, string>>>>;

const PACKS = import.meta.glob<Pack>("./packs/*.json", { import: "default" });
const REV = VERSION;
let builtin: Layer[] = [];

export const builtinLocales = (): string[] => Object.keys(PACKS).map((p) => p.slice("./packs/".length, -".json".length));

export const catalog = (): Promise<Readonly<Record<string, Readonly<Record<string, CatalogEntry>>>>> =>
  import("./catalog.json").then((m) => m.default as Readonly<Record<string, Readonly<Record<string, CatalogEntry>>>>);

export async function builtinPack(loc: string): Promise<Pack | null> {
  const f = PACKS[`./packs/${loc}.json`];
  return f ? await f() : null;
}

/** Returns the built-in locale packs needed for `chainList`, stopping once `SOURCE` covers all remaining fallbacks. */
export function bootPacksFor(chainList: readonly string[]): string[] {
  const sourceAt = chainList.indexOf(SOURCE);
  const needed = sourceAt >= 0 ? chainList.slice(0, sourceAt) : chainList;
  return packsFor(needed).filter((l) => l !== SOURCE && `./packs/${l}.json` in PACKS);
}

export async function bootL10n(): Promise<void> {
  const want = bootPacksFor(chain());
  if (want.length === 0) {
    builtin = [];
    apply();
    return;
  }
  const got = await Promise.all(want.map(async (loc): Promise<[string, Pack | null]> => [loc, await builtinPack(loc)]));
  builtin = got
    .filter((entry): entry is [string, Pack] => entry[1] !== null)
    .flatMap(([loc, pack]) =>
      Object.entries(pack).map(([domain, entries]) => ({ domain, locale: loc, tier: 4, entries, safe: true, builtin: true, at: 0 })),
    );
  apply();
}

function apply(): void {
  use(resolve(chain(), builtin, META as Meta), { rev: REV });
}
