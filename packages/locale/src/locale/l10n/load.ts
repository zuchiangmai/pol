import { VERSION } from "../../version.ts";
import { chain, type Layer, type Meta, packsFor, resolve, use } from "../i18n.ts";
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

const PACK_NAME = /^\.\/packs\/(.+)\.(?:json|ts)$/;
const PACKS: Readonly<Record<string, () => Promise<Pack>>> = Object.fromEntries(
  Object.entries(import.meta.glob<Pack>(["./packs/*.json", "./packs/*.ts"], { import: "default" })).flatMap(([path, load]) => {
    const loc = PACK_NAME.exec(path)?.[1];
    return loc ? [[loc, load] as const] : [];
  }),
);
const REV = VERSION;
let builtin: Layer[] = [];

export const builtinLocales = (): string[] => Object.keys(PACKS);

export const catalog = (): Promise<Readonly<Record<string, Readonly<Record<string, CatalogEntry>>>>> =>
  import("./catalog.json", { with: { type: "json" } }).then(
    (m) => m.default as Readonly<Record<string, Readonly<Record<string, CatalogEntry>>>>,
  );

export async function builtinPack(loc: string): Promise<Pack | null> {
  const f = PACKS[loc];
  return f ? await f() : null;
}

export function bootPacksFor(chainList: readonly string[]): string[] {
  return packsFor(chainList).filter((l) => l in PACKS);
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
