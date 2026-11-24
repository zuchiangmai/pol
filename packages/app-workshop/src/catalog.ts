// The apps that came with pol, as the page serves them (market/dist): its
// catalogue, and each app's code, whose manifest is read from the code itself,
// as 出品 reads it (0135). And the city services a bundle can do without, read
// once from its code (0136).

import { evaluateBundle } from "@pol/boot/sandbox";
import { appId, audienceOf, codeCid, type Listing, manifestOf } from "@pol/contract/market";
import { POL } from "./model.ts";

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
}

/** Reads the catalogue at `address` and each app's code next to it; none when there is no catalogue. */
export async function readShipped(address: string): Promise<Shipped> {
  if (!address) return { listings: [], defaults: new Set() };
  const index = new URL(address, globalThis.location?.href);
  const res = await fetch(index);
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
  const read = async (entry: Record<string, unknown>): Promise<Listing | undefined> => {
    const { name, title, summary, version, category, icon, color } = entry;
    if (![name, title, summary, version, category, icon, color].every((x) => typeof x === "string")) return undefined;
    const got = await fetch(new URL(`${name as string}.js`, index));
    if (!got.ok) return undefined;
    const code = await got.text();
    const manifest = manifestOf(code);
    if (entry.default === true) defaults.add(appId(POL, name as string));
    return {
      id: appId(POL, name as string),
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
  return { listings: all.filter((l): l is Listing => l !== undefined), defaults, ...(catalogued ? { catalogued } : {}) };
}

/** The city services a bundle names in `inject.optional`; none when it names none or cannot be read. */
export function optionalOf(code: string): readonly string[] {
  try {
    const exports = evaluateBundle("manifest", code, { shared: { "@pol/view": {} }, print: () => {} }) as { inject?: unknown } | null;
    const inject = exports?.inject;
    if (inject === null || typeof inject !== "object" || Array.isArray(inject)) return [];
    const optional: unknown = (inject as { optional?: unknown }).optional;
    if (!Array.isArray(optional)) return [];
    return optional.filter((x): x is string => typeof x === "string" && x.startsWith("svc.")).map((x) => x.slice(4));
  } catch {
    return [];
  }
}
