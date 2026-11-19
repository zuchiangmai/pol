// geo: finding a place by its name as one types it (ARCHITECTURE.md
// "能力的先后顺序"), for the place of an event. The provider is Photon, as in
// V0.2: Nominatim's usage policy forbids lookups as one types. Anyone may
// ask; V0.2's limits: a query of 2 to 100 characters, six places, 60 queries
// a minute for each asker (those who give no statement share one allowance),
// an answer kept ten minutes. No key.
//
//   geo/find  { q, lang? } → { items: [{ label, place }] }

import { field, fields } from "@pol/boot/config";
import type { Description, ValueMap } from "@pol/zu";
import type { Context } from "cordis";
import { type Provider, SvcFailure } from "../svc.ts";
import { Allowance, asFailure, asObject, isWho, operatedCity, providerJson, timedFetch, type Who, whoField } from "./svc-kit.ts";

export const name = "geo";
export const inject = ["svc", "cities"];

export interface Config {
  readonly base: string;
  readonly who: Who;
  /** Queries an asker may make a minute. */
  readonly perMinute: number;
  /** Queries all who ask without a statement may make together a minute. */
  readonly anonymousPerMinute: number;
  readonly limit: number;
  readonly timeoutMs: number;
  readonly cacheMs: number;
}

export const Config = fields<Config>({
  base: field.string("https://photon.komoot.io/api/"),
  who: whoField("anyone"),
  perMinute: field.integer(0, 100_000, 60),
  anonymousPerMinute: field.integer(0, 1_000_000, 600),
  limit: field.integer(1, 50, 6),
  timeoutMs: field.integer(500, 60_000, 3_000),
  cacheMs: field.integer(0, 86_400_000, 600_000),
});

export const description: Description = {
  $type: "svc",
  v: 1,
  name: "geo",
  doc: "Finds places by name, for a place one is typing.",
  calls: {
    find: {
      doc: "The places whose names match a query, best first.",
      args: {
        type: "map",
        req: ["q"],
        fields: {
          q: { type: "string", doc: "2 to 100 characters." },
          lang: { type: "string", doc: "The language of the names: en, de or fr; otherwise each place's own." },
        },
      },
      ret: {
        type: "map",
        req: ["items"],
        fields: {
          items: {
            type: "list",
            items: {
              type: "map",
              req: ["label", "place"],
              fields: {
                label: { type: "string", doc: "The place's own name, short." },
                place: { type: "string", doc: "The name with its street, district, city, region and country." },
              },
            },
          },
        },
      },
    },
  },
};

export interface Place {
  label: string;
  place: string;
}

/** Who does the work: places for a query. Throws ProviderError when the provider fails. */
export type Finder = (q: string, lang: string | undefined, limit: number) => Promise<Place[]>;

const UA = "pol geo proxy";
const LANGS: ReadonlySet<string> = new Set(["en", "de", "fr"]);

/** The places in a Photon answer (GeoJSON features), as V0.2 wrote them. */
export function placesOf(answer: unknown): Place[] {
  const out: Place[] = [];
  const seen = new Set<string>();
  for (const f of (asObject(answer)?.features as unknown[] | undefined) ?? []) {
    const p = asObject(asObject(f)?.properties) ?? {};
    const s = (k: string) => (typeof p[k] === "string" ? (p[k] as string).trim() : "");
    const street = [s("housenumber"), s("street")].filter(Boolean).join(" ");
    const parts: string[] = [];
    for (const part of [s("name"), street, s("district") || s("locality"), s("city"), s("state"), s("country")]) {
      if (part && !parts.includes(part)) parts.push(part);
    }
    const label = parts[0];
    if (!label) continue;
    const place = parts.join(", ").slice(0, 200);
    if (seen.has(place.toLowerCase())) continue;
    seen.add(place.toLowerCase());
    out.push({ label, place });
  }
  return out;
}

/** Photon's search. */
export function photon(base: string, timeoutMs: number, fetcher: typeof fetch = fetch): Finder {
  return async (q, lang, limit) => {
    const url = new URL(base);
    url.searchParams.set("q", q);
    url.searchParams.set("limit", String(limit));
    if (lang) url.searchParams.set("lang", lang);
    const res = await timedFetch(
      "Photon",
      fetcher,
      url.toString(),
      { headers: { "user-agent": UA, accept: "application/json" } },
      timeoutMs,
    );
    return placesOf(await providerJson("Photon", res));
  };
}

export interface GeoOptions {
  config: Config;
  finder: Finder;
  is(asker: string | undefined, who: Who): boolean;
  now?: () => number;
}

const CACHE_MAX = 2_000;

/** The geo service as a provider for zu-svc. */
export function geoProvider(opts: GeoOptions): Provider {
  const { config, finder, is } = opts;
  const now = opts.now ?? Date.now;
  const minute = new Allowance(60_000, now);
  const cache = new Map<string, { items: Place[]; at: number }>();
  return {
    description,
    allows: (asker) => is(asker, config.who),
    async call(_call, input, ctx) {
      const q = (input.q as string).replace(/\s+/g, " ").trim();
      if (q.length < 2 || q.length > 100) throw new SvcFailure("bad", "a query has 2 to 100 characters");
      const lang = typeof input.lang === "string" && LANGS.has(input.lang) ? input.lang : undefined;
      const key = `${q.toLowerCase()}\n${lang ?? ""}`;
      const hit = cache.get(key);
      if (hit && now() - hit.at < config.cacheMs) return { items: hit.items as unknown as ValueMap[] };
      minute.take(ctx.asker === undefined ? ["anonymous", config.anonymousPerMinute] : [`p:${ctx.asker}`, config.perMinute]);
      let items: Place[];
      try {
        items = await finder(q, lang, config.limit);
      } catch (err) {
        throw asFailure(err);
      }
      // A provider's failure is not kept: the next query asks again.
      cache.set(key, { items, at: now() });
      if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string);
      return { items: items as unknown as ValueMap[] };
    },
  };
}

export function apply(ctx: Context, config: Config): void {
  const city = operatedCity(ctx, name);
  ctx.svc.provide(
    city,
    geoProvider({ config, finder: photon(config.base, config.timeoutMs), is: (asker, who) => isWho(ctx, city, asker, who) }),
  );
}
