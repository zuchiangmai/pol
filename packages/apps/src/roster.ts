import { field, fields } from "@pol/boot/config";
import type {} from "@pol/device";
import { isValueMap, type Value, type ValueMap } from "@pol/zu";
import type { Context } from "cordis";
import { type Arranged, arrangedOf, type Choice, laterArranged, mergeChoices } from "./choices.ts";
import { VERSION } from "./version.ts";

export const name = "roster";
export const about = { title: "应用跟着人走", summary: "本人装了、卸了、停了哪些应用，带到本人的每台设备", version: VERSION };
export const inject = ["apps", "store", "keys"];

export interface Config {
  /** Which part of the slot is this page's roster: the DID of the city the page shows. */
  readonly part: string;
}

export const Config = fields<Config>({ part: field.string("") });

const SLOT = "apps";

type Parts = Record<string, Record<string, Choice>>;
type Desk = Record<string, Arranged>;

function isMap(v: Value | undefined): v is ValueMap {
  return v !== null && typeof v === "object" && !Array.isArray(v) && !(v instanceof Uint8Array);
}

function choiceOf(v: Value | undefined): Choice | undefined {
  if (!isMap(v) || typeof v.on !== "boolean") return undefined;
  const at = typeof v.at === "bigint" ? Number(v.at) : v.at;
  if (typeof at !== "number" || !Number.isSafeInteger(at) || at < 0) return undefined;
  if (v.services !== undefined && !(Array.isArray(v.services) && v.services.every((s) => typeof s === "string"))) return undefined;
  if (v.grants !== undefined && !isMap(v.grants)) return undefined;
  return {
    at,
    on: v.on,
    ...(typeof v.enabled === "boolean" ? { enabled: v.enabled } : {}),
    ...(typeof v.city === "string" ? { city: v.city } : {}),
    ...(typeof v.listing === "string" ? { listing: v.listing } : {}),
    ...(v.grants === undefined ? {} : { grants: v.grants as Readonly<Record<string, unknown>> }),
    ...(v.services === undefined ? {} : { services: v.services as string[] }),
  };
}

function partsOf(version: ValueMap): Parts {
  const out: Parts = {};
  if (!isMap(version.apps)) return out;
  for (const [part, choices] of Object.entries(version.apps)) {
    if (!isMap(choices)) continue;
    const kept: Record<string, Choice> = {};
    for (const [id, v] of Object.entries(choices)) {
      const choice = choiceOf(v);
      if (choice) kept[id] = choice;
    }
    if (Object.keys(kept).length > 0) out[part] = kept;
  }
  return out;
}

function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (v !== null && typeof v === "object") {
    const entries = Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, x]) => `${JSON.stringify(k)}:${stable(x)}`).join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

function choiceValue(c: Choice): ValueMap {
  return {
    at: c.at,
    on: c.on,
    ...(c.enabled === undefined ? {} : { enabled: c.enabled }),
    ...(c.city === undefined ? {} : { city: c.city }),
    ...(c.listing === undefined ? {} : { listing: c.listing }),
    ...(c.grants !== undefined && isValueMap(c.grants) ? { grants: c.grants } : {}),
    ...(c.services === undefined ? {} : { services: [...c.services] }),
  };
}

function partsValue(parts: Parts): ValueMap {
  const out: ValueMap = {};
  for (const [part, choices] of Object.entries(parts)) {
    const map: ValueMap = {};
    for (const [id, choice] of Object.entries(choices)) map[id] = choiceValue(choice);
    out[part] = map;
  }
  return out;
}

function deskOf(version: ValueMap): Desk {
  const out: Desk = {};
  if (!isMap(version.desk)) return out;
  for (const [part, v] of Object.entries(version.desk)) {
    const arranged = arrangedOf(v);
    if (arranged) out[part] = arranged;
  }
  return out;
}

function laterOf(a: Arranged | undefined, b: Arranged | undefined): Arranged | undefined {
  if (!a) return b;
  if (!b) return a;
  return laterArranged(b, a) ? b : a;
}

function deskValue(desk: Desk): ValueMap {
  const out: ValueMap = {};
  for (const [part, a] of Object.entries(desk))
    out[part] = {
      at: a.at,
      order: [...a.order],
      ...(a.home
        ? {
            home: {
              pages: a.home.pages.map((page) => ({
                id: page.id,
                widgets: [...page.widgets],
                ...(page.sizes ? { sizes: { ...page.sizes } } : {}),
                ...(page.choices ? { choices: { ...page.choices } } : {}),
                ...(page.hidden ? { hidden: true as const } : {}),
              })),
            },
          }
        : {}),
    };
  return out;
}

export function apply(ctx: Context, config: Config): void {
  const slot = ctx.store.sealed(SLOT);
  const log = ctx.logger("roster");
  let owner: string | undefined;
  let signed: string | undefined;
  let refusedAtOnce = false;

  const settle = async (): Promise<void> => {
    const did = ctx.keys.did();
    if (!did || !ctx.keys.seals()) return;
    owner ??= did;
    if (did !== owner) return;
    const versions = (await slot.read()).map((version) => ({ parts: partsOf(version), desk: deskOf(version) }));
    const all: Parts = {};
    const desk: Desk = {};
    for (const { parts, desk: arranged } of versions) {
      for (const [part, choices] of Object.entries(parts)) all[part] = mergeChoices(all[part] ?? {}, choices);
      for (const [part, a] of Object.entries(arranged)) desk[part] = laterOf(desk[part], a) ?? a;
    }
    await ctx.apps.adopt(all[config.part] ?? {}, desk[config.part]);
    const mine = mergeChoices(all[config.part] ?? {}, ctx.apps.choices());
    if (Object.keys(mine).length > 0) all[config.part] = mine;
    const here = laterOf(desk[config.part], ctx.apps.arrangement());
    if (here) desk[config.part] = here;
    const whole = stable({ apps: all, desk });
    const newest = versions[0];
    if (
      (Object.keys(all).length === 0 && Object.keys(desk).length === 0) ||
      whole === stable({ apps: newest?.parts ?? {}, desk: newest?.desk ?? {} })
    )
      return;
    if (whole === signed && (refusedAtOnce || ((await slot.refused()) ?? "stale") !== "stale")) return;
    signed = whole;
    refusedAtOnce = false;
    try {
      await slot.write({ v: 1, apps: partsValue(all), desk: deskValue(desk) });
    } catch (err) {
      const word = (err as { word?: unknown } | null)?.word;
      refusedAtOnce = typeof word === "string" && word !== "stale";
      throw err;
    }
  };

  let last: Promise<void> = Promise.resolve();
  const later = (): void => {
    last = last.then(settle).catch((err: unknown) => log.warn(err instanceof Error ? err.message : String(err)));
  };

  ctx.on("apps/chosen", later);
  ctx.on("keys/loaded", later);
  slot.watch(later);
  later();
}
