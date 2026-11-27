// 护照: the person's identity, the cities they live in or visit (specs/city.md),
// joining a city, and a code that shows who they are. Underneath, a visa is
// residence worked out from the city's chain, and a code is a signed
// pol/passport record that anyone can check against the signer's DID
// document. It belongs to the boot group, so it runs with its real ctx
// (zumind 0132) and provides its model itself, as a DeepSeek Harness plugin
// provides its object layer's service: `model.passport` (model.ts), for as
// long as it stays loaded. Its interface plugin (client/) injects that service
// and draws the booklet as the page `main` shows at /passport.
//
// The model is read from the records on this device into one source, the
// booklet: it reads as the plugin comes up, and again whenever records change
// here, the person's identity changes or the page keeps another city
// (ctx.places). A reading again reads this device alone: bringing it in line
// with the host is the sync service's work. A part of the booklet that did
// not change keeps its reference.
//
// An invitation comes as a link, its QR or its code (invite.ts). The
// interface plugin (client/) hands one from the address to
// `ctx.passport.joinWith`; the 扫码 sheet hands
// one to the model's `take`. Taking an invitation signs nothing: it holds the
// city's page as 待领签证 and asks the booklet to turn there (`wanted`), and
// the person's press on 入城 signs the join that carries it (zumind 0142: a
// step with consequences is pressed in the page).
//
// Asking to join with no invitation (申请加入 on the city's visa, or the
// city's sheet in the shell through `ctx.passport.ask`) signs one join. Until
// a coordinator admits it the visa says 待准入, and no second join is signed:
// `join` reads the city's chain and decides there.
//
// A city whose card says it is closed (zumind 0184) is a page only for a person
// who lived there: it is in the past, ending at the day they left or the day it
// closed, whichever came first, with no 出示. Of a closed city they only asked
// to join, were invited to or visited, there is no page. 申请加入 is not
// pressed while the city cannot be reached: a join is a governance record,
// which needs the city's host.

import { cell, readSite } from "@pol/app-kit";
import { field, fields } from "@pol/boot/config";
import { type City, readCity, readCityCard } from "@pol/contract/city";
import { domain } from "@pol/locale/words";
import {
  base64urlEncode,
  bodyCid,
  Cid,
  CityFold,
  type Invitation as CityInvitation,
  encode,
  fromHex,
  hasRole,
  INVITE_TYPE,
  parseInviteBody,
  ROLE_TYPE,
  readLoginCode,
  type ValueMap,
} from "@pol/zu";
import type { Context } from "cordis";
import pkg from "../package.json" with { type: "json" };
import { checkCode, PASSPORT_TYPE, whyNotChecked } from "./check.ts";
import { type Invitation, readInvitation, whyNot } from "./invite.ts";
import type { Booklet, Holder, Met, PassportModel, Took, VisaPage, Wanted } from "./model.ts";
import { passportBookletUnit } from "./unit.ts";

export { type Checked, CODE_MS, checkCode, PASSPORT_TYPE } from "./check.ts";
export { type Invitation, invitationLink, readInvitation } from "./invite.ts";
export { REDO_MS } from "./model.ts";

/** What the booklet reads of a city's card. */
interface CardSaid {
  readonly name: string;
  readonly about: string;
  readonly admit?: "open" | "manual";
  /** When the city was closed (zumind 0184); absent while it is open. */
  readonly closed?: number;
}

export const name = "app-passport";
export const about = { title: "护照", summary: "本人的身份，和住在、参观的城", version: pkg.version, home: "/passport" };
export const inject = ["store", "keys"];

/** The record a resident takes a name in a city with (packages/garden; its key is the name). Read here, never written. */
const GARDEN_NAME = "garden/name";

// pol's sentences in pol-passport (packages/ui words.ts); a ticket's in V0.2's 活动, as it said them.
const tPol = domain("pol-passport");
const tEvents = domain("events");

export interface Config {
  readonly city: string;
  readonly label: string;
  /** Where held invitations are kept across same-tab reloads (e.g. during onboarding); empty disables storage. */
  readonly heldKey: string;
}

export const Config = fields<Config>({
  city: field.string(""),
  label: field.string("本城"),
  heldKey: field.string("pol.passport.held"),
});

/** An unused invitation held on this device, as offered to the onboarding flow. */
export interface HeldInvite {
  readonly city: string;
  readonly inviter: string;
}

/** Where an invitation taken by `joinWith` stands. */
export type Taken =
  /** Held on the city's page as 待领签证; the person presses 入城 (with no identity, after making one or signing in). */
  | { readonly city: string; readonly state: "held" | "guest" }
  /** The person lives in the city already: nothing is held. */
  | { readonly city: string; readonly state: "resident" }
  /** Not an invitation, or one of V0.2's links: what to say, in V0.2's words. */
  | { readonly error: string };

/**
 * How the person stands in the page's city: no identity on this device (or no city), a visitor, a visitor whose
 * join waits for a coordinator (待准入), or a resident.
 */
export type Standing = "none" | "visitor" | "waiting" | "resident";

/** What the passport offers the shell, as `ctx.passport`. */
export interface Passport {
  /**
   * Takes an invitation: a link `/join/<city>#<cid>.<hex>` (whole, or its
   * path and hash), the text of its QR, or the code alone (for the city the
   * page is in). Signs nothing. Holds it on the city's page as 待领签证 until
   * the person presses 入城, and asks the booklet to turn there. When the
   * person lives in the city already, nothing is held.
   */
  joinWith(code: string): Promise<Taken>;
  /** How the person stands in the page's city, from the city's chain on this device. */
  standing(): Promise<Standing>;
  /**
   * Asks to join the page's city, as 申请加入 on its visa does: signs one join, unless the person lives there or a
   * join of theirs waits. Resolves to how they stand then; fails with what to say when the join cannot be signed.
   */
  ask(note?: string): Promise<Standing>;
  /** Any unused invitation currently held for `city` (defaults to the page's city, or the first held city). */
  heldInvite?(city?: string): HeldInvite | undefined;
  /** Claims the held invitation for `city` (defaults to the page's city), admitting the person at once. */
  claimHeld?(city?: string): Promise<Standing>;
  /** How `city` (defaults to the page's city) admits joins according to its signed card: "open" or "manual". */
  admission?(city?: string): Promise<"open" | "manual">;
  /**
   * Leaves a city the person lives in (specs/city.md "Residents": a record of their own that says they leave; it
   * takes effect at once and ends every office they hold there). Signs nothing where they do not live. It needs the
   * city's host, as every governance record does: fails with what to say when it cannot be reached.
   */
  leave(city: string): Promise<void>;
  /**
   * When the person lived in `city`, from its chain on this device: from the day they became a resident to the day
   * they left (`until` absent while they live there). Undefined when they never lived there. Asks no host.
   */
  stay?(city: string): Promise<{ readonly from: number; readonly until?: number } | undefined>;
}

/**
 * Whether `did` has asked to join and is not admitted yet: their latest own resident record on the chain is a join
 * (ok), and they are not a resident. The same joins 大使馆 lists for coordinators to admit.
 */
export function waitsIn(town: Pick<City, "chain" | "state">, did: string): boolean {
  if (town.state.residents.has(did)) return false;
  let asked = false;
  for (const { header, body } of town.chain) {
    if (body?.kind === "resident" && header.by === did && body.who === did) asked = body.ok;
  }
  return asked;
}

declare module "cordis" {
  interface Context {
    passport: Passport;
  }
}

/** A city's hue on its visa page, from its DID, as V0.2 coloured each city's paper by its fingerprint. */
export function hue(city: string): number {
  let h = 0;
  for (const ch of city) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return h;
}

/**
 * The city pages in the booklet's order: the cities left first, the one left
 * longest ago first; then where the person lives, invitations held, joins
 * waiting, the city visited. Among those of one kind the city this page of
 * the device is in comes first, so the booklet, which opens at the first page
 * that is not in the past, opens at where the person is; the others keep the
 * order they were given in.
 */
export function inBooklet(pages: readonly VisaPage[]): VisaPage[] {
  const rank = { past: 0, resident: 1, held: 2, waiting: 3, visit: 4 } as const;
  return pages
    .map((p, i) => ({ p, i }))
    .sort(
      (a, b) =>
        rank[a.p.kind] - rank[b.p.kind] ||
        (a.p.kind === "past" ? (a.p.until ?? 0) - (b.p.until ?? 0) : Number(b.p.here) - Number(a.p.here) || a.i - b.i),
    )
    .map(({ p }) => p);
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** `next`, with each part that reads the same as in `was` kept as `was` had it (each page on its own); `was` itself when nothing changed. */
export function keptBooklet(was: Booklet, next: Booklet): Booklet {
  const holder = same(was.holder, next.holder) ? was.holder : next.holder;
  const each = next.pages.map((p) => was.pages.find((q) => q.city === p.city && same(q, p)) ?? p);
  const pages = each.length === was.pages.length && each.every((p, i) => p === was.pages[i]) ? was.pages : each;
  return holder === was.holder && pages === was.pages && next.now === was.now ? was : { holder, pages, now: next.now };
}

const EMPTY: Booklet = { holder: { did: undefined, name: "" }, pages: [], now: 0 };

function loadHeldInvites(key: string): Map<string, Invitation> {
  const out = new Map<string, Invitation>();
  if (key === "") return out;
  try {
    const raw = globalThis.sessionStorage?.getItem(key);
    if (!raw) return out;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return out;
    for (const entry of parsed) {
      if (!Array.isArray(entry) || typeof entry[0] !== "string") continue;
      const inv = entry[1] as Partial<Invitation> | null;
      if (inv && typeof inv.city === "string" && typeof inv.cid === "string" && typeof inv.secret === "string") {
        out.set(entry[0], { city: inv.city, cid: inv.cid, secret: inv.secret });
      }
    }
  } catch {
    // sessionStorage unavailable or malformed: keep in memory only
  }
  return out;
}

function saveHeldInvites(key: string, held: ReadonlyMap<string, Invitation>): void {
  if (key === "") return;
  try {
    if (held.size === 0) globalThis.sessionStorage?.removeItem(key);
    else globalThis.sessionStorage?.setItem(key, JSON.stringify([...held.entries()]));
  } catch {
    // sessionStorage unavailable: keep in memory only
  }
}

export function apply(ctx: Context, config: Config): void {
  // The cities in the booklet: the one the page is in, those the person has asked to join, and those an invitation names.
  const cities: string[] = config.city ? [config.city] : [];
  const towns = new Map<string, City>();
  const errors = new Map<string, string>();
  /** Invitations taken and not used yet, by city: V0.2's 待领签证. Kept across onboarding reloads via sessionStorage. */
  const held = loadHeldInvites(config.heldKey);
  /** The name of whoever opened each held invitation, from their card in the city; empty while they have none. */
  const inviters = new Map<string, string>();
  /** What each city's card says: its name, description, and admission policy. */
  const cards = new Map<string, CardSaid>();
  /** Cities a join is being signed for now: their 申请加入 is not pressed again meanwhile. */
  const asking = new Set<string>();
  /** The holder's name: the one on their card in the home city, or on the card the city keeps from their V0.2 identity. */
  let named = "";
  /** When the person became a resident of each city and, once they left, when: the city's chain applied a record at a time. */
  const terms = new Map<string, { readonly from: number | undefined; readonly until: number | undefined }>();
  /** The name the person took in each city (garden/name); none while they took none. */
  const handles = new Map<string, string>();

  const booklet = cell<Booklet>(EMPTY);
  const wanted = cell<Wanted | null>(null);

  const me = (): string | undefined => ctx.keys.did();
  // The default label is the source word 本城, said in the person's words; a city's own name is said as it is.
  const here = (): string => (config.label === "本城" ? tPol("本城") : config.label);
  const label = (city: string): string => (city === config.city ? here() : cards.get(city)?.name || `${city.slice(0, 12)}…`);
  /** Whether a city cannot be reached now: its link on this page is down (ctx.places; the page's own link for the page's city). */
  const offline = (city: string): boolean =>
    (ctx.get("places")?.get(city)?.link ?? (city === config.city ? ctx.get("link")?.state : undefined)) === "down";
  const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));
  /**
   * A city's chain and state. The city's own service on this page works it out once for every plugin that asks
   * (ctx.city for the page's city, ctx.places' for another one it keeps); without one, or with one that keeps no
   * chain (a stand-in has no `town`), it is read here.
   */
  async function townOf(city: string): Promise<City> {
    const keeper = ctx.get("places")?.cityOf(city) ?? (city === config.city ? ctx.get("city") : undefined);
    const town = await keeper?.town?.();
    return town?.did === city ? town : await readCity(ctx.store, city);
  }
  const add = (city: string): void => {
    if (!cities.includes(city)) cities.push(city);
  };
  for (const city of held.keys()) add(city);

  /**
   * A city's page as the booklet draws it: how the person stands there, read from what `read` last read. None for a
   * closed city they never lived in.
   */
  function visaPage(city: string, did: string | undefined): VisaPage | undefined {
    const town = towns.get(city);
    const resident = did !== undefined && (town?.state.residents.has(did) ?? false);
    const term = terms.get(city);
    const closed = cards.get(city)?.closed;
    if (closed !== undefined) return closedPage(city, closed, resident);
    const inv = resident ? undefined : held.get(city);
    const waiting = !resident && !inv && did !== undefined && town !== undefined && waitsIn(town, did);
    // They lived here and left, and have not asked again: the page is kept, with its days.
    const past = !resident && !inv && !waiting && term?.from !== undefined && term.until !== undefined;
    const cardAdmit = cards.get(city)?.admit;
    return {
      city,
      name: label(city),
      about: cards.get(city)?.about ?? "",
      hue: hue(city),
      kind: resident ? "resident" : inv ? "held" : waiting ? "waiting" : past ? "past" : "visit",
      // Of a city they left, the offices they hold now say nothing: the seal says 居民.
      coordinator: resident && did !== undefined && town !== undefined && hasRole(town.state, did, "coordinator"),
      here: city === config.city,
      handle: handles.get(city) ?? "",
      from: resident || past ? term?.from : undefined,
      until: past ? term?.until : undefined,
      inviter: inviters.get(city) ?? "",
      busy: asking.has(city),
      error: errors.get(city) ?? "",
      ...(cardAdmit ? { admit: cardAdmit } : {}),
      offline: offline(city),
    };
  }

  /**
   * A closed city's page (zumind 0184): in the past for one who lived there, from the day they became a resident to
   * the day they left or it closed, whichever came first; none for one who did not.
   */
  function closedPage(city: string, closed: number, resident: boolean): VisaPage | undefined {
    const term = terms.get(city);
    if (term?.from === undefined) return undefined;
    return {
      city,
      name: label(city),
      about: cards.get(city)?.about ?? "",
      hue: hue(city),
      kind: "past",
      coordinator: false,
      here: city === config.city,
      handle: handles.get(city) ?? "",
      from: term.from,
      until: resident || term.until === undefined ? closed : Math.min(term.until, closed),
      inviter: "",
      busy: false,
      error: "",
      closed,
      offline: offline(city),
    };
  }

  /** Sets the booklet from what was read last, keeping what did not change. */
  function publish(): void {
    const did = me();
    const holder: Holder = { did, name: did ? named : "" };
    const pages = inBooklet((did ? cities : [...held.keys()]).map((c) => visaPage(c, did)).filter((p) => p !== undefined));
    const next: Booklet = { holder, pages, now: did ? pages.filter((p) => p.kind === "past").length : 0 };
    booklet.set(keptBooklet(booklet.getSnapshot(), next));
  }

  /** What a city's card says (pol/city, key "card", signed by the city): its name, description, admission mode, and when it closed. */
  async function cardOf(city: string): Promise<CardSaid> {
    const card = await readCityCard(ctx.store, city);
    return {
      name: card?.name.trim() ?? "",
      about: card?.about?.trim() ?? "",
      ...(card?.admit ? { admit: card.admit } : {}),
      ...(card?.closed !== undefined ? { closed: card.closed } : {}),
    };
  }

  /** The name on a person's card in a city; empty while they have none or it cannot be read. */
  async function nameIn(city: string, did: string): Promise<string> {
    try {
      return (await readSite(ctx.store, city, did)).card?.body.name ?? "";
    } catch {
      return "";
    }
  }

  /**
   * When `did` became a resident of a city and when they left: the chain applied one record at a time (as
   * officeTerms does for offices), each change noted at the `at` of the record that made it. The last stay counts.
   */
  async function residenceOf(city: string, town: City, did: string): Promise<{ from: number | undefined; until: number | undefined }> {
    const invitations: CityInvitation[] = [];
    for (const r of await ctx.store.query({ to: city, type: INVITE_TYPE })) {
      const hash = r.body && parseInviteBody(r.body);
      if (hash) invitations.push({ cid: r.cid, header: r.header, hash });
    }
    const fold = new CityFold(city);
    let at = Number.NEGATIVE_INFINITY;
    let from: number | undefined;
    let until: number | undefined;
    let was = false;
    for (const record of town.chain) {
      fold.apply(record, invitations);
      at = Math.max(at, Number(record.header.at));
      const is = fold.residents.has(did);
      if (is && !was) {
        from = at;
        until = undefined;
      } else if (!is && was) until = at;
      was = is;
    }
    return { from, until };
  }

  /** The name a person took in a city: their latest garden/name there that is not given back; empty with none. */
  async function handleIn(city: string, did: string): Promise<string> {
    try {
      const taken = (await ctx.store.query({ by: did, to: city, type: GARDEN_NAME })).filter((r) => r.header.by === did && r.body);
      taken.sort((a, b) => Number(b.header.at) - Number(a.header.at));
      return taken[0]?.header.key ?? "";
    } catch {
      return "";
    }
  }

  /** Reads the cities from this device's records into the maps the booklet is made from. */
  async function read(): Promise<void> {
    const did = me();
    // Every city the person has signed a join to is a page of the booklet, as in V0.2, and so is every city the page
    // keeps that they live in or wait for (ctx.places, zumind 0157).
    for (const place of ctx.get("places")?.list() ?? []) if (place.standing !== undefined && place.standing !== "visitor") add(place.did);
    if (did) {
      try {
        for (const r of await ctx.store.query({ by: did, type: ROLE_TYPE, all: true })) {
          if (r.header.to && r.body?.who === did && r.body.kind === "resident" && r.body.ok === true) add(r.header.to);
        }
      } catch {
        // The person's own records cannot be read now: the cities already listed stay.
      }
    }
    if (did && config.city !== "") {
      try {
        named = (await readSite(ctx.store, config.city, did)).card?.body.name ?? "";
      } catch {
        // The card cannot be read now: the name already shown stays.
      }
    } else named = "";
    await Promise.all(
      cities.map(async (city) => {
        try {
          cards.set(city, await cardOf(city));
        } catch {
          // The card cannot be read now: what it said stays.
        }
        try {
          const town = await townOf(city);
          towns.set(city, town);
          errors.delete(city);
          if (did) {
            terms.set(city, await residenceOf(city, town, did));
            handles.set(city, await handleIn(city, did));
          }
          const inv = held.get(city);
          if (inv) {
            // Let go of an invitation once its holder lives in the city: the person read for, if they are still the one here.
            if (did && did === me() && town.state.residents.has(did)) {
              held.delete(city);
              saveHeldInvites(config.heldKey, held);
            } else {
              const made = (await ctx.store.query({ to: city, type: INVITE_TYPE, all: true })).find((r) => r.cid.toString() === inv.cid);
              if (made) inviters.set(city, await nameIn(city, made.header.by));
            }
          }
        } catch (err) {
          errors.set(city, message(err));
        }
      }),
    );
  }

  /** The reading under way, and the one that follows it: a change that comes meanwhile is read once more after it. */
  let reading: Promise<void> | undefined;
  let after: Promise<void> | undefined;
  /** Reads the booklet again; resolves once a reading that began after the call is done. */
  function load(): Promise<void> {
    if (!reading) {
      reading = read()
        .then(publish)
        .finally(() => {
          reading = undefined;
        });
      return reading;
    }
    after ??= reading.then(
      () => {
        after = undefined;
        return load();
      },
      () => {
        after = undefined;
        return load();
      },
    );
    return after;
  }
  const reload = (): void => void load().catch((err: unknown) => ctx.logger("passport").debug(err));

  /** After an invitation or open-admission join, pull and poll briefly for the host's admission; manual joins settle at once. */
  async function waitForAdmission(city: string, inv: Invitation | undefined): Promise<void> {
    const did = me();
    if (!did) return;
    if (!inv) {
      if (!cards.has(city)) {
        try {
          cards.set(city, await cardOf(city));
        } catch {
          // card unavailable: treat as manual below so the button does not hang
        }
      }
      if (cards.get(city)?.admit !== "open") return;
    }
    const sync = ctx.get("places")?.syncOf(city) ?? (city === config.city ? ctx.get("sync") : undefined);
    for (let i = 0; i < 10; i++) {
      if (i === 0 || i === 2) await sync?.now({ to: city, type: "city/*" }).catch(() => undefined);
      const town = await townOf(city);
      towns.set(city, town);
      if (town.state.residents.has(did)) return;
      await new Promise((r) => setTimeout(r, 250));
    }
  }

  /**
   * Joins a city: a city/role join after its latest governance record; with an invitation, listing it and carrying its
   * secret. Signs nothing for a resident, and nothing without an invitation while a join of theirs waits. With no
   * identity here it is written all the same: the store asks the person for one, then refuses it with `auth` before
   * anything is signed (store/no-identity, docs/前端质量标准.md 12), and that refusal is what the page is given.
   */
  async function join(city: string, inv: Invitation | undefined, note?: string): Promise<void> {
    const cleanNote = inv ? "" : (note?.trim().slice(0, 200) ?? "");
    for (let attempt = 0; attempt < 2; attempt++) {
      const town = await townOf(city);
      const did = me() ?? "";
      if (town.state.residents.has(did) || (!inv && waitsIn(town, did))) return;
      const latest = town.chain.at(-1)?.cid;
      const prev = [...(latest ? [latest] : []), ...(inv ? [Cid.parse(inv.cid)] : [])];
      const body: ValueMap = {
        who: did,
        kind: "resident",
        ok: true,
        ...(inv ? { code: fromHex(inv.secret) } : {}),
        ...(cleanNote !== "" ? { note: cleanNote } : {}),
      };
      try {
        await ctx.store.write({ type: ROLE_TYPE, key: `join-${Date.now()}`, to: city, body, prev });
        return;
      } catch (err) {
        // The chain moved on in between (specs/city.md "The Chain"): read the latest and sign again, once.
        if (!(err instanceof Error && "word" in err && err.word === "stale") || attempt > 0) throw err;
      }
    }
  }

  /** 申请加入 and 入城: joins, gives the city a moment to admit, and reads it again. A press while one is on its way does nothing. */
  async function askToJoin(city: string, inv: Invitation | undefined, note?: string): Promise<void> {
    if (asking.has(city)) return;
    asking.add(city);
    publish();
    try {
      await join(city, inv, note);
      await waitForAdmission(city, inv);
    } finally {
      asking.delete(city);
    }
    await load();
  }

  function standingIn(town: City, did: string): Standing {
    if (town.state.residents.has(did)) return "resident";
    return waitsIn(town, did) ? "waiting" : "visitor";
  }

  async function standing(): Promise<Standing> {
    const did = me();
    if (!did || config.city === "") return "none";
    const town = await townOf(config.city);
    towns.set(config.city, town);
    return standingIn(town, did);
  }

  async function ask(note?: string): Promise<Standing> {
    if (config.city === "") return "none";
    add(config.city);
    await askToJoin(config.city, undefined, note);
    const did = me();
    if (!did) return "none";
    const town = towns.get(config.city) ?? (await townOf(config.city));
    return standingIn(town, did);
  }

  function heldInvite(targetCity?: string): HeldInvite | undefined {
    const target = targetCity ?? config.city;
    const inv = target !== "" ? held.get(target) : [...held.values()][0];
    if (!inv) return undefined;
    const did = me();
    if (did && towns.get(inv.city)?.state.residents.has(did)) return undefined;
    return { city: inv.city, inviter: inviters.get(inv.city) ?? "" };
  }

  async function claimHeld(targetCity?: string): Promise<Standing> {
    const target = targetCity || config.city;
    if (target === "") return "none";
    const inv = held.get(target);
    if (!inv) return standing();
    add(target);
    await askToJoin(target, inv);
    const did = me();
    if (!did) return "none";
    const town = towns.get(target) ?? (await townOf(target));
    return standingIn(town, did);
  }

  async function admission(targetCity?: string): Promise<"open" | "manual"> {
    const target = targetCity || config.city;
    if (target === "") return "manual";
    if (!cards.has(target)) {
      try {
        cards.set(target, await cardOf(target));
      } catch {
        return "manual";
      }
    }
    return cards.get(target)?.admit === "open" ? "open" : "manual";
  }

  /** The invitation a visa page's field holds, read as a link or a code; none when the field is empty. */
  function typed(city: string, text: string): Invitation | undefined {
    if (text === "") return undefined;
    const inv = readInvitation(text, city);
    if ("why" in inv) throw new Error(whyNot(inv.why));
    if (inv.city !== city) throw new Error(tPol("这是另一座城的邀请"));
    return inv;
  }

  /** Takes an invitation: the shell's entry point, and what a scanned or pasted invitation does. */
  async function joinWith(text: string): Promise<Taken> {
    const inv = readInvitation(text, config.city);
    if ("why" in inv) return { error: whyNot(inv.why) };
    add(inv.city);
    held.set(inv.city, inv);
    saveHeldInvites(config.heldKey, held);
    errors.delete(inv.city);
    const did = me();
    await load();
    // Held still unless the person lives in the city (read lets go of it then): their visa says they do.
    const taken: Taken = !did
      ? { city: inv.city, state: "guest" }
      : held.has(inv.city)
        ? { city: inv.city, state: "held" }
        : { city: inv.city, state: "resident" };
    wanted.set({ city: inv.city, n: (wanted.getSnapshot()?.n ?? 0) + 1 });
    return taken;
  }

  async function leave(city: string): Promise<void> {
    const did = me();
    if (!did) return;
    for (let attempt = 0; attempt < 2; attempt++) {
      const town = await townOf(city);
      if (!town.state.residents.has(did)) return;
      const latest = town.chain.at(-1)?.cid;
      const body: ValueMap = { who: did, kind: "resident", ok: false };
      try {
        await ctx.store.write({ type: ROLE_TYPE, key: `leave-${Date.now()}`, to: city, body, prev: latest ? [latest] : [] });
        await load();
        return;
      } catch (err) {
        // The chain moved on in between (specs/city.md "The Chain"): read the latest and sign again, once.
        if (!(err instanceof Error && "word" in err && err.word === "stale") || attempt > 0) throw err;
      }
    }
  }

  async function stay(city: string): Promise<{ readonly from: number; readonly until?: number } | undefined> {
    const did = me();
    if (!did) return undefined;
    const term = await residenceOf(city, await townOf(city), did);
    if (term.from === undefined) return undefined;
    return term.until === undefined ? { from: term.from } : { from: term.from, until: term.until };
  }

  ctx.provide("passport", { joinWith, standing, ask, heldInvite, claimHeld, admission, leave, stay } satisfies Passport);

  /** A code that shows who this person is, and the city they show it for. */
  async function code(city: string | undefined): Promise<string> {
    const did = me();
    if (!did) throw new Error(tPol("没有身份"));
    const body: ValueMap = city ? { city } : {};
    const header = await ctx.keys.sign({ by: did, type: PASSPORT_TYPE, key: crypto.randomUUID(), at: Date.now(), body: bodyCid(body) });
    return base64urlEncode(encode({ h: header, b: body }));
  }

  function loginCodeOf(text: string): string | undefined {
    try {
      readLoginCode(text);
      return text;
    } catch {
      // Try redirected /link?room=<room>#<pk>
    }
    try {
      const u = new URL(text);
      if (!/^\/link\/?$/.test(u.pathname)) return undefined;
      const room = u.searchParams.get("room") ?? "";
      const candidate = `${u.origin}/.well-known/zu-relay/${room}${u.hash}`;
      readLoginCode(candidate);
      return candidate;
    } catch {
      return undefined;
    }
  }

  /** A scanned or pasted code: a device login code goes to 连接新设备, an invitation is held on its city's page, a person's code is checked (check.ts). */
  async function take(input: string): Promise<Took> {
    const text = input.trim();
    const login = loginCodeOf(text);
    if (login) return { kind: "login", code: login };
    if (text.startsWith("os:ticket:")) return { kind: "no", why: tEvents("此码应由主办扫描") };
    const taken = await joinWith(text);
    if (!("error" in taken)) return { kind: "city", city: taken.city };
    if (taken.error !== whyNot("kind")) return { kind: "no", why: taken.error };
    // Anyone checks a code: with no identity and from any city.
    const got = await checkCode(text, { verify: (h) => ctx.store.verify(h), readCity: townOf, now: Date.now() });
    if (!got.ok) return { kind: "no", why: whyNotChecked(got.why) };
    const seen: Met = {
      who: got.who,
      name: got.city ? await nameIn(got.city.city, got.who) : "",
      at: got.at,
      city: got.city?.city ?? "",
      cityName: got.city ? label(got.city.city) : "",
      standing: got.city?.standing ?? "",
    };
    return { kind: "met", met: seen };
  }

  /** A step pressed on a city's page: what goes wrong is said on that page. */
  const pressed = async (city: string, fn: () => Promise<void>): Promise<void> => {
    errors.delete(city);
    try {
      await fn();
    } catch (err) {
      errors.set(city, message(err));
    }
    publish();
  };

  const model: PassportModel = {
    sources: { booklet, wanted },
    code,
    claim: (city) => pressed(city, () => askToJoin(city, held.get(city))),
    ask: (city, invitation, note) => pressed(city, () => askToJoin(city, typed(city, invitation.trim()), note)),
    take,
    async turned(n) {
      if (wanted.getSnapshot()?.n === n) wanted.set(null);
    },
  };
  ctx.provide("model.passport", model);

  // Records change behind the booklet, the person changes, or the page keeps another city: read again.
  ctx.inject(["projections"], (c) => {
    const watched = c.projections.register(passportBookletUnit());
    let ready = false;
    c.effect(
      () =>
        watched.subscribe(() => {
          if (!ready) {
            ready = true;
            return;
          }
          reload();
        }),
      "passport.booklet",
    );
  });
  ctx.on("keys/loaded", reload);
  ctx.on("places/changed", reload);
  // A city's link went down or came back: whether 申请加入 can be pressed.
  ctx.on("link/state", () => publish());
  reload();
}
