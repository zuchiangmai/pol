// What the person chose among apps follows them to their other devices
// (zumind 0163).
//
// The choices of this page's roster (apps.ts `choices`) are kept in one sealed
// record of the person's own (sealed.ts), the slot "apps": one record for all
// of them, so that what is seen from outside is that the record changed, not
// which apps it names or how many. It holds a part for each city's roster, by
// the city's DID; a page changes its own part and keeps the others as they are.
//
// Local first: a choice is in the roster at once (apps.ts). Here it is sealed,
// signed and queued as any record is, and the host gets it when it can be
// reached. Every version held is read, not only the newest, and for each app
// the later choice stands (mergeChoices): two devices that chose at the same
// time both keep what they chose. When the newest version lacks something
// held here, the whole is written after it; when it lacks nothing, nothing is
// written, so two devices that put the same two versions together stop there.
//
// Nothing is signed for a default the person never touched, and a device
// with no choice of the person's signs nothing.
//
// Beside the parts, the record keeps how the person arranged each page's
// desktop (`desk`, by the city's DID as the parts are; zumind 0172): the
// apps' IDs in the order their tiles stand, with when. The later arrangement
// stands as a whole; a device takes it and puts its tiles in that order
// (apps.ts `adopt`). A version written before arrangements were has none.

import { field, fields } from "@pol/boot/config";
import type {} from "@pol/device";
import { isValueMap, type Value, type ValueMap } from "@pol/zu";
import type { Context } from "cordis";
import { type Arranged, arrangedOf, type Choice, laterArranged, mergeChoices } from "./index.ts";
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
/** How the person arranged the desktop of each city's page (zumind 0172), by the city's DID, as the parts are. */
type Desk = Record<string, Arranged>;

function isMap(v: Value | undefined): v is ValueMap {
  return v !== null && typeof v === "object" && !Array.isArray(v) && !(v instanceof Uint8Array);
}

/** One choice as a sealed version says it; undefined when it is not one. */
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

/** The parts one sealed version holds; what is not a choice in it is left out. */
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

/** The same text for the same content, whatever order it was put together in. */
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

/** The arrangements one sealed version holds; a version written before arrangements were holds none. */
function deskOf(version: ValueMap): Desk {
  const out: Desk = {};
  if (!isMap(version.desk)) return out;
  for (const [part, v] of Object.entries(version.desk)) {
    const arranged = arrangedOf(v);
    if (arranged) out[part] = arranged;
  }
  return out;
}

/** The later of two arrangements of one page; either may be missing. */
function laterOf(a: Arranged | undefined, b: Arranged | undefined): Arranged | undefined {
  if (!a) return b;
  if (!b) return a;
  return laterArranged(b, a) ? b : a;
}

function deskValue(desk: Desk): ValueMap {
  const out: ValueMap = {};
  for (const [part, a] of Object.entries(desk)) out[part] = { at: a.at, order: [...a.order] };
  return out;
}

export function apply(ctx: Context, config: Config): void {
  const slot = ctx.store.sealed(SLOT);
  const log = ctx.logger("roster");
  /** The person this roster instance belongs to once unlocked; never settles for another identity before reload. */
  let owner: string | undefined;
  /** The whole this page signed last, and whether the host turned it down as it was written (records.ts `commit`). */
  let signed: string | undefined;
  let refusedAtOnce = false;

  /** Takes what the person's other devices chose, then writes what this one holds beyond the newest version. */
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
    // The host turned this same whole down: a version it refused answers no query, so without this the slot looks
    // behind again and the same whole is signed again, every few seconds for as long as the host refuses. It goes
    // again with the next choice made here, or when the page is opened again. "stale" asks for exactly that.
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

  // One at a time, in order: a choice made while the last one is being written is written after it.
  let last: Promise<void> = Promise.resolve();
  const later = (): void => {
    last = last.then(settle).catch((err: unknown) => log.warn(err instanceof Error ? err.message : String(err)));
  };

  ctx.on("apps/chosen", later);
  ctx.on("keys/loaded", later);
  slot.watch(later);
  later();
}
