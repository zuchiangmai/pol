import { manifestOf, optionalOf, optionalOfInWorker } from "@pol/app-kit/platform";
import { appId, audienceOf, codeCid, type Listing, SHORT_NAME, scanOptionalServices } from "@pol/contract/market";
import { POL } from "./model.ts";

export { optionalOf, optionalOfInWorker, scanOptionalServices };

export interface Shipped {
  readonly listings: readonly Listing[];
  /** The ones that come with pol as default installs (their catalogue entry says `default`), by ID. */
  readonly defaults: ReadonlySet<string>;
  /**
   * Every app the catalogue lists, by ID, its code read or not; undefined when the catalogue itself was not had (no
   * address, a refused request, not a list). An app pol published that it does not list goes from this device
   * (ctx.apps.retire, zumind 0168).
   */
  readonly catalogued?: ReadonlySet<string>;
  /** Precompiled optional city services by listing CID when `index.json` carries bundle metadata. */
  readonly optional?: ReadonlyMap<string, readonly string[]>;
}

function stringList(value: unknown): readonly string[] {
  return Array.isArray(value) ? value.filter((x): x is string => typeof x === "string") : [];
}

const FILLS_MAX = 64;

function fillList(value: unknown): readonly string[] {
  return [...new Set(stringList(value).filter((name) => SHORT_NAME.test(name)))].sort().slice(0, FILLS_MAX);
}

function precompiledTypes(value: unknown): Listing["types"] {
  if (!Array.isArray(value)) return undefined;
  const out: NonNullable<Listing["types"]>[number][] = [];
  for (const item of value) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) continue;
    const x = item as Record<string, unknown>;
    if (typeof x.type === "string" && typeof x.word === "string" && typeof x.reach === "string" && typeof x.growth === "string") {
      out.push({
        type: x.type,
        word: x.word,
        reach: x.reach,
        growth: x.growth,
        ...(typeof x.sign === "string" ? { sign: x.sign } : {}),
        ...(typeof x.key === "string" ? { key: x.key } : {}),
      });
    }
  }
  return out.length > 0 ? out : undefined;
}

/** Reads the catalogue at `address`; uses precompiled metadata in `index.json` when present, falling back to `<name>.js`. */
export async function readShipped(address: string): Promise<Shipped> {
  if (!address) return { listings: [], defaults: new Set() };
  const index = new URL(address, globalThis.location?.href);
  const res = await fetch(index, { cache: "no-store" });
  if (res.status >= 500 || res.status === 408 || res.status === 429) {
    throw new Error(`workshop catalog answered ${res.status}`);
  }
  const entries: unknown = res.ok ? await res.json() : [];
  if (!Array.isArray(entries)) return { listings: [], defaults: new Set() };
  const catalogued = res.ok
    ? new Set(
        entries.flatMap((entry: unknown) => {
          const name = (entry as { name?: unknown } | null)?.name;
          return typeof name === "string" ? [appId(POL, name)] : [];
        }),
      )
    : undefined;
  const defaults = new Set<string>();
  const optional = new Map<string, readonly string[]>();
  const read = async (entry: Record<string, unknown>): Promise<Listing | undefined> => {
    const { name, title, summary, version, category, icon, color } = entry;
    if (![name, title, summary, version, category, icon, color].every((x) => typeof x === "string")) return undefined;
    const id = appId(POL, name as string);
    const codeUrl = new URL(`${name as string}.js`, index).href;
    if (
      typeof entry.cid === "string" &&
      entry.cid !== "" &&
      entry.grants !== null &&
      typeof entry.grants === "object" &&
      !Array.isArray(entry.grants) &&
      Array.isArray(entry.services)
    ) {
      if (entry.default === true) defaults.add(id);
      optional.set(entry.cid, stringList(entry.optional));
      const types = precompiledTypes(entry.types);
      const fills = fillList(entry.fills);
      return {
        id,
        cid: entry.cid,
        publisher: POL,
        name: name as string,
        title: title as string,
        summary: summary as string,
        version: version as string,
        notes: "",
        code: "",
        codeUrl,
        grants: entry.grants as Record<string, unknown>,
        services: stringList(entry.services),
        category: category as string,
        icon: icon as string,
        color: color as string,
        for: audienceOf(entry.for),
        desk: entry.desk !== false,
        at: 0,
        ...(types ? { types } : {}),
        ...(fills.length > 0 ? { fills } : {}),
        ...(entry.hasTile === true ? { hasTile: true } : {}),
      };
    }
    const got = await fetch(codeUrl);
    if (!got.ok) return undefined;
    const code = await got.text();
    const manifest = manifestOf(code);
    if (entry.default === true) defaults.add(id);
    return {
      id,
      cid: codeCid(code),
      publisher: POL,
      name: name as string,
      title: title as string,
      summary: summary as string,
      version: version as string,
      notes: "",
      code,
      grants: manifest.grants,
      services: manifest.services,
      category: category as string,
      icon: icon as string,
      color: color as string,
      for: audienceOf(entry.for),
      desk: entry.desk !== false,
      at: 0,
    };
  };
  const all = await Promise.all(entries.map((entry) => read(entry as Record<string, unknown>).catch(() => undefined)));
  return {
    listings: all.filter((l): l is Listing => l !== undefined),
    defaults,
    ...(catalogued ? { catalogued } : {}),
    ...(optional.size > 0 ? { optional } : {}),
  };
}
