// 护照: the person's identity, the cities they live in or visit (specs/city.md),
// joining a city, and a code that shows who they are. It keeps V0.2's
// passport booklet as it was (the holder page, one visa page per city, the
// empty page; apps/web/src/passport.css); underneath, a visa is residence
// worked out from the city's chain, and a code is a signed pol/passport record
// that anyone can check against the signer's DID document. It belongs to the
// boot group (real ctx, zumind 0132). Its page is a view that came with pol
// (packages/ui/src/views/passport, a booklet turned sideways with a ribbon at
// "now"), handed an `api` (@pol/app-kit/views/passport) with ctx.views.show;
// where the React layer is not there, it draws through passport.page as before.
//
// An invitation comes as a link, its QR or its code (invite.ts). The shell
// hands one from the address to `ctx.passport.joinWith`; the 扫码 sheet
// (scan.ts) takes one from the camera. Taking an invitation signs nothing: it
// turns the booklet to the city's page, 待领签证, and the person's press on
// 领取签证 signs the join that carries it (zumind 0142: a step with
// consequences is pressed in the page).
//
// Asking to join with no invitation (申请加入 on the city's visa, or the
// city's sheet in the shell through `ctx.passport.ask`) signs one join. Until
// a coordinator admits it the visa says 待准入, and no second join is signed:
// `join` reads the city's chain and decides there.

import { readSite } from "@pol/app-kit";
import type { Met, PassportApi, Took, VisaPage } from "@pol/app-kit/views/passport";
import { field, fields } from "@pol/boot/config";
import { CITY_CARD_KEY, CITY_CARD_TYPE, type City, readCity, type View, v } from "@pol/device";
import { domain, fmt } from "@pol/ui/words";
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
  type ValueMap,
} from "@pol/zu";
import type { Context } from "cordis";
import pkg from "../package.json" with { type: "json" };
import { type Badge, openBadge, readBadges, stampDate } from "./badges.ts";
import { type Checked, checkCode, PASSPORT_TYPE, whyNotChecked } from "./check.ts";
import { type Invitation, readInvitation, whyNot } from "./invite.ts";
import { openScanner } from "./scan.ts";

export { type Badge, badgesOf, stampDate } from "./badges.ts";
export { type Checked, CODE_MS, checkCode, PASSPORT_TYPE } from "./check.ts";
export { type Invitation, invitationLink, readInvitation } from "./invite.ts";

export const name = "app-passport";
export const about = { title: "护照", summary: "本人的身份，和住在、参观的城", version: pkg.version, home: "/passport" };
export const inject = ["views", "store", "keys"];

/** The record a resident takes a name in a city with (packages/garden; its key is the name). Read here, never written. */
const GARDEN_NAME = "garden/name";

/** While it is shown, the code is signed again this often (V0.2's REDO); the bar under it runs this long. */
export const REDO_MS = 30_000;

// V0.2's passport sentences in its domain, so their translations apply; pol's own in pol-passport (packages/ui words.ts).
const tPassport = domain("passport");
const tPol = domain("pol-passport");
const tKernel = domain("kernel");
const tEvents = domain("events");

/** The button that claims a held invitation, as V0.2 described it to translators. */
const CLAIM = { $ctx: "按钮：已经住在城里的人，把写了自己名字的待领签证领走" } as const;

export interface Config {
  readonly city: string;
  readonly label: string;
}

export const Config = fields<Config>({ city: field.string(""), label: field.string("本城") });

/** Where an invitation taken by `joinWith` stands. */
export type Taken =
  /** Held on the city's page as 待领签证; the person presses 领取签证 (with no identity, after making one or signing in). */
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
   * page is in). Signs nothing. Turns the booklet to the city's page, where
   * it waits as 待领签证 until the person presses 领取签证. When the person
   * lives in the city already, that page says so.
   */
  joinWith(code: string): Promise<Taken>;
  /** How the person stands in the page's city, from the city's chain on this device. */
  standing(): Promise<Standing>;
  /**
   * Asks to join the page's city, as 申请加入 on its visa does: signs one join, unless the person lives there or a
   * join of theirs waits. Resolves to how they stand then; fails with what to say when the join cannot be signed.
   */
  ask(): Promise<Standing>;
  /**
   * Leaves a city the person lives in (specs/city.md "Residents": a record of their own that says they leave; it
   * takes effect at once and ends every office they hold there). Signs nothing where they do not live. It needs the
   * city's host, as every governance record does: fails with what to say when it cannot be reached.
   */
  leave(city: string): Promise<void>;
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

/** A keepsake's day under its stamp, in the person's language (9月15日, Sep 15), on the event's own calendar. */
function monthDay(b: Badge): string {
  try {
    return fmt.dateTime(b.start, { month: "short", day: "numeric", timeZone: b.tz });
  } catch {
    return fmt.dateTime(b.start, { month: "short", day: "numeric" });
  }
}

/** A city's hue on its visa page, from its DID, as V0.2 coloured each city's paper by its fingerprint. */
export function hue(city: string): number {
  let h = 0;
  for (const ch of city) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return h;
}

interface Shown {
  readonly city: string | undefined;
  readonly text: string;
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

export function apply(ctx: Context, config: Config): void {
  // The cities in the booklet: the one the page is in, those the person has asked to join, and those an invitation names.
  const cities: string[] = config.city ? [config.city] : [];
  const towns = new Map<string, City>();
  const errors = new Map<string, string>();
  /** Invitations taken and not used yet, by city: V0.2's 待领签证. Kept by this plugin, for as long as the page runs. */
  const held = new Map<string, Invitation>();
  /** The name of whoever opened each held invitation, from their card in the city; empty while they have none. */
  const inviters = new Map<string, string>();
  /** What each city's card says: its name and description. */
  const cards = new Map<string, { readonly name: string; readonly about: string }>();
  /** Cities a join is being signed for now: their 申请加入 is not pressed again meanwhile. */
  const asking = new Set<string>();
  /** The city whose invitation was just taken by someone who lives there already: its page says so. */
  let told: string | undefined;
  let shown: Shown | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  // The booklet: the first page in view and how many fit across (two when it lies open on a wide screen).
  let page = 0;
  let per = 1;
  let invite = "";
  let pasted = "";
  let checked: string | undefined;
  /** 相遇: the person whose code was just checked, drawn over the booklet (V0.2's Met, its upper half). */
  let met: Extract<Checked, { ok: true }> | undefined;
  /** 纪念章 by city, worked out from the city's ev/* records at each read (badges.ts); none is kept as a record. */
  const badges = new Map<string, readonly Badge[]>();
  /** The visa page turned over to its album (V0.2's /passport/<城>/medals). */
  let turned: string | undefined;
  let loading = false;
  let loadedAt = 0;
  /** The holder's name: the one on their card in the home city, or on the card the city keeps from their V0.2 identity. */
  let named = "";
  /** When the person became a resident of each city and, once they left, when: the city's chain applied a record at a time. */
  const terms = new Map<string, { readonly from: number | undefined; readonly until: number | undefined }>();
  /** The name the person took in each city (garden/name); none while they took none. */
  const handles = new Map<string, string>();
  /** The city the view should turn to: an invitation was just taken for it. */
  let wanted: string | undefined;
  /** The view hears of every change the page is drawn again for. */
  const listeners = new Set<() => void>();
  const refresh = (): void => {
    ctx.views.refresh();
    for (const listener of [...listeners]) listener();
  };

  const me = (): string | undefined => ctx.keys.did();
  // The default label is the source word 本城, said in the person's words; a city's own name is said as it is.
  const here = (): string => (config.label === "本城" ? tPol("本城") : config.label);
  const label = (city: string): string => (city === config.city ? here() : cards.get(city)?.name || `${city.slice(0, 12)}…`);
  /** A visually hidden name for a button that shows only a picture, for screen readers. */
  const spoken = (text: string): View => v("span", { class: "visually-hidden" }, text);
  const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));
  const add = (city: string): void => {
    if (!cities.includes(city)) cities.push(city);
  };

  async function load(): Promise<void> {
    loading = true;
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
          const town = await readCity(ctx.store, city);
          towns.set(city, town);
          errors.delete(city);
          if (did) {
            terms.set(city, await residenceOf(city, town, did));
            handles.set(city, await handleIn(city, did));
            const reviewers = new Set([...town.state.roles].filter(([, r]) => r.has("curator") || r.has("coordinator")).map(([w]) => w));
            badges.set(city, await readBadges(ctx.store, did, city, reviewers));
          }
          const inv = held.get(city);
          if (inv) {
            if (did && town.state.residents.has(did)) held.delete(city);
            else {
              const made = (await ctx.store.query({ to: city, type: INVITE_TYPE, all: true })).find((r) => r.cid.toString() === inv.cid);
              if (made) inviters.set(city, await nameIn(city, made.header.by));
            }
          }
        } catch (err) {
          errors.set(city, message(err));
        }
      }),
    );
    loading = false;
    loadedAt = Date.now();
    refresh();
  }

  /** What a city's card says (pol/city, key "card", signed by the city): its name and description, empty while it says none. */
  async function cardOf(city: string): Promise<{ name: string; about: string }> {
    const card = (await ctx.store.query({ by: city, to: city, type: CITY_CARD_TYPE, key: CITY_CARD_KEY })).find(
      (r) => r.header.by === city,
    );
    const text = (x: unknown): string => (typeof x === "string" ? x.trim() : "");
    return { name: text(card?.body?.name), about: text(card?.body?.about) };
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

  /** After a join, the city admits it in its own time: read again until it has, for a few seconds. */
  async function waitForAdmission(city: string): Promise<void> {
    const did = me();
    for (let i = 0; i < 10 && did; i++) {
      const town = await readCity(ctx.store, city);
      towns.set(city, town);
      if (town.state.residents.has(did)) return;
      await new Promise((r) => setTimeout(r, 300));
    }
  }

  /**
   * Joins a city: a city/role join after its latest governance record; with an invitation, listing it and carrying its
   * secret. Signs nothing for a resident, and nothing without an invitation while a join of theirs waits.
   */
  async function join(city: string, inv: Invitation | undefined): Promise<void> {
    const did = me();
    if (!did) return;
    for (let attempt = 0; attempt < 2; attempt++) {
      const town = await readCity(ctx.store, city);
      if (town.state.residents.has(did) || (!inv && waitsIn(town, did))) return;
      const latest = town.chain.at(-1)?.cid;
      const prev = [...(latest ? [latest] : []), ...(inv ? [Cid.parse(inv.cid)] : [])];
      const body: ValueMap = { who: did, kind: "resident", ok: true, ...(inv ? { code: fromHex(inv.secret) } : {}) };
      try {
        await ctx.store.write({ type: ROLE_TYPE, key: `join-${Date.now()}`, to: city, body, prev });
        invite = "";
        return;
      } catch (err) {
        // The chain moved on in between (specs/city.md "The Chain"): read the latest and sign again, once.
        if (!(err instanceof Error && "word" in err && err.word === "stale") || attempt > 0) throw err;
      }
    }
  }

  /** 申请加入 and 领取签证: joins, gives the city a moment to admit, and reads it again. A press while one is on its way does nothing. */
  async function askToJoin(city: string, inv: Invitation | undefined): Promise<void> {
    if (asking.has(city)) return;
    asking.add(city);
    refresh();
    try {
      await join(city, inv);
      await waitForAdmission(city);
    } finally {
      asking.delete(city);
    }
    await load();
  }

  async function standing(): Promise<Standing> {
    const did = me();
    if (!did || config.city === "") return "none";
    const town = await readCity(ctx.store, config.city);
    if (town.state.residents.has(did)) return "resident";
    return waitsIn(town, did) ? "waiting" : "visitor";
  }

  async function ask(): Promise<Standing> {
    if (config.city !== "" && me()) {
      add(config.city);
      await askToJoin(config.city, undefined);
    }
    return standing();
  }

  /** The invitation the visa page's field holds, read as a link or a code; none when the field is empty. */
  function typed(city: string): Invitation | undefined {
    if (invite === "") return undefined;
    const inv = readInvitation(invite, city);
    if ("why" in inv) throw new Error(whyNot(inv.why));
    if (inv.city !== city) throw new Error(tPol("这是另一座城的邀请"));
    return inv;
  }

  /** Where a city's page is in the booklet now. */
  const pageOf = (city: string): number => {
    const did = me();
    return did ? 1 + cities.indexOf(city) : 1 + [...held.keys()].indexOf(city);
  };

  /** Takes an invitation: the shell's entry point, and what a scanned or pasted invitation does. */
  async function joinWith(text: string): Promise<Taken> {
    const inv = readInvitation(text, config.city);
    if ("why" in inv) return { error: whyNot(inv.why) };
    add(inv.city);
    held.set(inv.city, inv);
    errors.delete(inv.city);
    told = undefined;
    const did = me();
    await load();
    // Held still unless the person lives in the city (load lets go of it then): their visa says they do.
    const taken: Taken = !did
      ? { city: inv.city, state: "guest" }
      : held.has(inv.city)
        ? { city: inv.city, state: "held" }
        : { city: inv.city, state: "resident" };
    if ("state" in taken && taken.state === "resident") told = inv.city;
    page = Math.max(0, pageOf(inv.city));
    wanted = inv.city;
    refresh();
    return taken;
  }

  async function leave(city: string): Promise<void> {
    const did = me();
    if (!did) return;
    for (let attempt = 0; attempt < 2; attempt++) {
      const town = await readCity(ctx.store, city);
      if (!town.state.residents.has(did)) return;
      const latest = town.chain.at(-1)?.cid;
      const body: ValueMap = { who: did, kind: "resident", ok: false };
      try {
        await ctx.store.write({ type: ROLE_TYPE, key: `leave-${Date.now()}`, to: city, body, prev: latest ? [latest] : [] });
        await load();
        refresh();
        return;
      } catch (err) {
        // The chain moved on in between (specs/city.md "The Chain"): read the latest and sign again, once.
        if (!(err instanceof Error && "word" in err && err.word === "stale") || attempt > 0) throw err;
      }
    }
  }

  ctx.provide("passport", { joinWith, standing, ask, leave } satisfies Passport);

  /** V0.2's 扫码: an invitation is taken, a 身份码 is checked and opens 相遇; anything else is said under the field. */
  function scan(title = tPassport("扫码")): void {
    if (typeof document === "undefined") return;
    openScanner(document, title, "", async (code) => {
      const text = code.trim();
      if (text.startsWith("os:ticket:")) return tEvents("此码应由主办扫描");
      if (text.startsWith("pol:meet:")) return tPol("这是友人的码，请在「友人」中扫描");
      const taken = await joinWith(text);
      if (!("error" in taken)) return true;
      if (taken.error !== whyNot("kind")) return taken.error;
      const got = await check(text);
      if (!got.ok) return whyNotChecked(got.why);
      met = got;
      refresh();
      return true;
    });
  }

  /** A code that shows who this person is, and the city they show it for. */
  async function code(city: string | undefined): Promise<string> {
    const did = me();
    if (!did) throw new Error(tPol("没有身份"));
    const body: ValueMap = city ? { city } : {};
    const keys = ctx.get("keys");
    if (!keys) throw new Error(tPol("没有身份"));
    const header = await keys.sign({ by: did, type: PASSPORT_TYPE, key: crypto.randomUUID(), at: Date.now(), body: bodyCid(body) });
    return base64urlEncode(encode({ h: header, b: body }));
  }

  /** Checks a code by pol's rules (check.ts): anyone can, with no identity and from any city. */
  function check(text: string): Promise<Checked> {
    return checkCode(text, { verify: (h) => ctx.store.verify(h), readCity: (did) => readCity(ctx.store, did), now: Date.now() });
  }

  /** What 查验 says of a checked code, in one line (V0.2's words). */
  function said(got: Checked): string {
    if (!got.ok) return whyNotChecked(got.why);
    const who = got.who;
    if (!got.city) return tPol("是 {who} 本人。", { who });
    const city = label(got.city.city);
    if (got.city.standing === "unknown") return tPol("是 {who} 本人。无法读取{city}的记录，未能核实是否居民。", { who, city });
    if (got.city.standing === "not") return tPol("是 {who} 本人，不是{city}居民。", { who, city });
    return got.city.standing === "coordinator"
      ? tPol("是 {who} 本人，{city}协调者。", { who, city })
      : tPol("是 {who} 本人，{city}居民。", { who, city });
  }

  function act(fn: () => Promise<void>, onError: (text: string) => void): () => Promise<void> {
    return async () => {
      try {
        await fn();
      } catch (err) {
        onError(message(err));
      }
      refresh();
    };
  }

  /** Opens the code sheet for a city (or for the person alone) and signs it again every REDO_MS while it is open. */
  async function show(city: string | undefined): Promise<void> {
    close();
    shown = { city, text: await code(city) };
    timer = setInterval(() => {
      void code(city).then(
        (text) => {
          if (shown?.city === city) shown = { city, text };
          refresh();
        },
        () => {},
      );
    }, REDO_MS);
  }

  function close(): void {
    if (timer !== undefined) clearInterval(timer);
    timer = undefined;
    shown = undefined;
  }
  ctx.effect(() => close, "passport code timer");

  // ---- the view's api (packages/ui/src/views/passport) ----

  /** A city's page as the view draws it: how the person stands there, read from what `load` last read. */
  function visaPage(city: string, did: string | undefined): VisaPage {
    const town = towns.get(city);
    const resident = did !== undefined && (town?.state.residents.has(did) ?? false);
    const term = terms.get(city);
    const inv = resident ? undefined : held.get(city);
    const waiting = !resident && !inv && did !== undefined && town !== undefined && waitsIn(town, did);
    // They lived here and left, and have not asked again: the page is kept, with its days.
    const past = !resident && !inv && !waiting && term?.from !== undefined && term.until !== undefined;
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
    };
  }

  /** The city pages in the booklet's order: those left (longest ago first), where they live, invitations, joins waiting, the city visited. */
  function visaPages(): VisaPage[] {
    const did = me();
    return inBooklet((did ? cities : [...held.keys()]).map((c) => visaPage(c, did)));
  }

  /** A scanned or pasted code: an invitation is held on its city's page, a person's code is checked (V0.2's 扫码). */
  async function take(input: string): Promise<Took> {
    const text = input.trim();
    if (text.startsWith("os:ticket:")) return { kind: "no", why: tEvents("此码应由主办扫描") };
    if (text.startsWith("pol:meet:")) return { kind: "no", why: tPol("这是友人的码，请在「友人」中扫描") };
    const taken = await joinWith(text);
    if (!("error" in taken)) return { kind: "city", city: taken.city };
    if (taken.error !== whyNot("kind")) return { kind: "no", why: taken.error };
    const got = await check(text);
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

  /** A step pressed in the view: what goes wrong is said on the city's page, and the view is told either way. */
  const pressed = async (city: string, fn: () => Promise<void>): Promise<void> => {
    errors.delete(city);
    try {
      await fn();
    } catch (err) {
      errors.set(city, message(err));
    }
    refresh();
  };

  const api: PassportApi = {
    holder: () => ({ did: me(), name: named }),
    pages: visaPages,
    now: () => visaPages().filter((p) => p.kind === "past").length,
    turnTo: () => {
      const city = wanted;
      wanted = undefined;
      return city;
    },
    redoMs: REDO_MS,
    code,
    claim: (city) => pressed(city, () => askToJoin(city, held.get(city))),
    ask: (city, invitation) =>
      pressed(city, async () => {
        invite = invitation.trim();
        await askToJoin(city, typed(city));
      }),
    take,
    reload: async () => {
      if (!loading) await load();
    },
    watch: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  ctx.views.show("passport", api);

  // ---- pages ----

  function holder(did: string): View {
    const visas = cities.filter((c) => towns.get(c)?.state.residents.has(did)).length;
    const medals = [...badges.values()].reduce((n, l) => n + l.length, 0);
    const mrz = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "<");
    const id = did.replace(/^did:zu:/, "");
    return v(
      "article",
      { class: "pp-page pp-holder" },
      v("p", { class: "pp-kicker" }, tPassport("护照")),
      v("div", { class: "pp-photo" }, v("sigil", { value: did, size: 132 })),
      // As V0.2's passport: the holder's name, or 持照人 in the lighter face while they have none.
      // No DID under it: the mark above is who they are until they have a name.
      named !== "" ? v("h2", { class: "pp-name" }, named) : v("h2", { class: "pp-name none" }, tPol("持照人")),
      v(
        "dl",
        { class: "pp-facts" },
        v("div", {}, v("dt", {}, tPassport("签证")), v("dd", {}, fmt.number(visas))),
        // A count of none says nothing: shown once there is one.
        medals > 0 && v("div", {}, v("dt", {}, tPassport("纪念章")), v("dd", {}, fmt.number(medals))),
      ),
      v(
        "button",
        {
          // Plain: the booklet's primary is a visa's 出示签证 (or the step to get one), and the holder's page sits beside it.
          class: "pp-btn pp-show",
          onClick: act(
            () => show(undefined),
            (t) => errors.set("me", t),
          ),
        },
        tPassport("身份码"),
      ),
      errors.get("me") && v("p", { class: "pp-to" }, errors.get("me")),
      v(
        "div",
        { class: "pp-mrz" },
        v("span", {}, `P<ZU<${mrz(id).slice(0, 39)}`.padEnd(44, "<")),
        v("span", {}, `${mrz(id).slice(0, 24)}<<<`.padEnd(44, "<")),
      ),
    );
  }

  /** The guest's first page: no holder yet, two ways in (V0.2's). */
  function guest(): View {
    return v(
      "article",
      { class: "pp-page pp-holder pp-guest" },
      v("p", { class: "pp-kicker" }, tPassport("护照")),
      v("h2", { class: "pp-name" }, tPassport("欢迎")),
      v(
        "div",
        { class: "pp-fork" },
        v("a", { class: "pp-btn", href: "/new" }, tPassport("新建身份")),
        v("a", { class: "pp-btn", href: "/receive" }, tPassport("登录已有账号")),
      ),
    );
  }

  /** A visa page: 签证 where the person lives, 待领签证 for an invitation taken, 待准入 while their join waits, 参观 otherwise. */
  function visa(city: string, did: string | undefined): View {
    const town = towns.get(city);
    const resident = did !== undefined && (town?.state.residents.has(did) ?? false);
    const coordinator = did !== undefined && town ? hasRole(town.state, did, "coordinator") : false;
    const inv = resident ? undefined : held.get(city);
    // V0.2's 待准入: asked, and a coordinator has not admitted them yet. There is no second 申请加入.
    const waiting = !resident && !inv && did !== undefined && town !== undefined && waitsIn(town, did);
    const visit = !resident && !inv && !waiting;
    const error = errors.get(city);
    const by = inviters.get(city);
    // What the city says it is, where it is introduced to someone who does not live there; nothing when it says nothing.
    const about = resident ? "" : (cards.get(city)?.about ?? "");
    const line = town ? tPassport("{n} 位居民", { n: town.state.residents.size }) : loading ? "…" : "";
    const claim = v(
      "button",
      {
        // The city's host answers a join: with no way to the city the button says so (the shell's `net`).
        class: "pp-btn primary net",
        disabled: asking.has(city),
        onClick: act(
          () => askToJoin(city, inv),
          (t) => errors.set(city, t),
        ),
      },
      tPassport("领取签证", CLAIM),
    );
    return v(
      "article",
      {
        class: `pp-page pp-visa pp-turn${turned === city ? " turned" : ""}${visit ? " visit" : ""}${inv || waiting ? " wait" : ""}`,
        vars: { "--h": hue(city) },
      },
      v(
        "div",
        { class: "pp-card" },
        v(
          "div",
          { class: "pp-face pp-front" },
          v(
            "p",
            { class: "pp-kicker" },
            resident ? tPassport("签证") : inv ? tPassport("待领签证") : waiting ? tPassport("申请") : tPassport("参观"),
            city === config.city && [" ", v("span", { class: "pp-here" }, tPassport("当前所在"))],
          ),
          v(
            "div",
            { class: "pp-city" },
            v("sigil", { value: city, size: 56 }),
            v(
              "div",
              { class: "grow" },
              v("h2", {}, label(city)),
              // Whoever invited, by the name on their card; with none, the invitation alone.
              v("p", {}, inv ? (by ? tPassport("{name} 邀请你", { name: by }) : tPol("邀请你入城")) : line),
            ),
          ),
          about !== "" && v("p", { class: "pp-about" }, about),
          did && medalRow(city),
          v(
            "span",
            { class: "pp-seal" },
            coordinator
              ? tPassport("协调者")
              : resident
                ? tPassport("居民")
                : inv
                  ? tPassport("待领取", { $ctx: "护照上签证页的章：邀请给了，还没领" })
                  : waiting
                    ? tPassport("待准入")
                    : tPassport("参观"),
          ),
          v(
            "div",
            { class: "pp-acts" },
            resident
              ? v(
                  "button",
                  {
                    class: "pp-btn primary",
                    onClick: act(
                      () => show(city),
                      (t) => errors.set(city, t),
                    ),
                  },
                  tPassport("出示签证"),
                )
              : inv
                ? did
                  ? claim
                  : [
                      v("a", { class: "pp-btn primary", href: "/new" }, tPassport("新建身份")),
                      v("a", { class: "pp-btn", href: "/receive" }, tPassport("登录已有账号")),
                    ]
                : visit && [
                    v(
                      "div",
                      { class: "field" },
                      v("input", { placeholder: tPol("邀请码（可不填）"), value: invite, onInput: (t) => (invite = t.trim()) }),
                    ),
                    v(
                      "button",
                      {
                        class: "pp-btn primary net",
                        // Pressed once: it stays down until the join is signed and the page says 待准入 (or 签证).
                        disabled: asking.has(city),
                        onClick: act(
                          () => askToJoin(city, typed(city)),
                          (t) => errors.set(city, t),
                        ),
                      },
                      tPassport("申请加入"),
                    ),
                  ],
          ),
          inv && !did && v("p", { class: "pp-to" }, tPol("新建身份或登录后领取签证")),
          visit && v("p", { class: "pp-to" }, tPassport("发送至本城")),
          waiting && v("p", { class: "pp-to" }, tPol("申请已发送，等待协调者准入")),
          resident && told === city && v("p", { class: "pp-to" }, tPassport("已是本城居民")),
          error && v("p", { class: "pp-to" }, error),
        ),
        did && album(city),
      ),
    );
  }

  /**
   * 纪念章 on a visa's front: the latest few, how many; pressing it turns the page over (V0.2's MedalRow).
   * With none there is no row: nothing to count, and the back would only say 暂无纪念章.
   */
  function medalRow(city: string): View {
    const list = badges.get(city) ?? [];
    if (list.length === 0) return null;
    return v(
      "button",
      {
        class: "pp-medals",
        onClick: () => {
          turned = city;
        },
      },
      list.length > 0 &&
        v(
          "span",
          { class: "pp-mini" },
          list
            .slice(-5)
            .reverse()
            .map(() => v("span", {}, v("sigil", { value: city, size: 22 }))),
        ),
      v("span", {}, `${tPassport("纪念章")} `, v("b", {}, fmt.number(list.length))),
    );
  }

  /** The back of a visa: the city's album, a stamp for each event the person was checked in at, earliest first (No.01 on). */
  function album(city: string): View {
    const list = badges.get(city) ?? [];
    return v(
      "div",
      { class: "pp-face pp-back" },
      v("p", { class: "pp-kicker" }, tPassport("纪念章")),
      v(
        "div",
        { class: "pp-city pp-album-head" },
        v("sigil", { value: city, size: 44 }),
        v("div", { class: "grow" }, v("h2", {}, label(city))),
      ),
      list.length > 0
        ? v(
            "div",
            { class: "pp-sheet" },
            list.map((b, i) =>
              v(
                "div",
                { class: "pp-slot" },
                v("span", { class: "pp-st" }, stamp(b, `No.${String(i + 1).padStart(2, "0")}`)),
                v("b", {}, b.title || tPassport("未命名活动")),
                v("span", { class: "pp-slot-d" }, monthDay(b)),
              ),
            ),
          )
        : v("p", { class: "pp-empty" }, tPassport("暂无纪念章")),
      list.length > 0 &&
        v(
          "button",
          {
            class: "link",
            onClick: act(
              async () => openBadge(list[0] as Badge),
              (t) => errors.set(`${city}/album`, t),
            ),
          },
          tPassport("导出徽章", {
            $ctx: "按钮：把这枚纪念章导出成 Open Badges 3.0 徽章（图里带着签名的凭证），放进别的徽章钱包",
          }),
        ),
      errors.get(`${city}/album`) && v("p", { class: "pp-to" }, errors.get(`${city}/album`)),
      v(
        "button",
        {
          class: "link pp-back-to",
          onClick: () => {
            turned = undefined;
          },
        },
        tPassport("返回签证页"),
      ),
    );
  }

  /**
   * One keepsake as V0.2 drew it without a picture: a stamp whose face is a
   * date stamp (the city, the event, the day; ink from the city's hue) and a
   * band with the city and its number. The hosts' picked picture is not drawn:
   * pol's page draws no images (packages/device view.ts has no img).
   */
  function stamp(b: Badge, no: string): View {
    return v(
      "span",
      { class: "v02" },
      v(
        "span",
        { class: "stamp-at" },
        v(
          "span",
          { class: "stamp-sh" },
          v(
            "span",
            { class: "stamp" },
            v(
              "span",
              { class: "stamp-pic" },
              v(
                "span",
                { class: "pp-ds", vars: { "--h": hue(b.city) } },
                v("small", {}, [...label(b.city)].slice(0, 8).join("")),
                v("strong", {}, b.title || tPassport("未命名活动")),
                v("small", { class: "mono" }, stampDate(b)),
              ),
            ),
            v("span", { class: "stamp-band" }, v("span", {}, label(b.city)), v("b", {}, no)),
          ),
        ),
      ),
    );
  }

  function blank(): View {
    return v(
      "article",
      { class: "pp-page pp-blank" },
      v("p", { class: "pp-kicker" }, tPassport("签证")),
      v("p", { class: "pp-empty" }, tPassport("暂无签证")),
      v("button", { class: "pp-btn primary", onClick: () => scan() }, tPassport("扫描邀请码")),
    );
  }

  /** The code, as V0.2 showed it: a sheet over the booklet, the navy card with a QR and a bar that runs until it is signed again. */
  function codeSheet(did: string, open: Shown): View {
    const town = open.city ? towns.get(open.city) : undefined;
    const coordinator = town !== undefined && hasRole(town.state, did, "coordinator");
    return v(
      "div",
      { class: "sheet-wrap on" },
      v("div", { class: "sheet-dim", onClick: () => close() }),
      v(
        "div",
        { class: "sheet" },
        v(
          "div",
          { class: "pp-code" },
          v("p", { class: "pp-code-t" }, tPassport("身份码")),
          v(
            "div",
            { class: "pp-code-who" },
            // Their name, as on the holder's page; the code itself says who they are.
            named !== "" && v("b", {}, named),
            open.city &&
              v(
                "span",
                { class: "pp-code-city" },
                coordinator
                  ? tPassport("{city} · 协调者", { city: label(open.city) })
                  : tPassport("{city} · 居民", { city: label(open.city) }),
              ),
          ),
          v("div", { class: "pp-code-qr" }, v("qr", { value: open.text })),
          v("div", { class: "pp-code-bar" }, v("i", {})),
          v("p", { class: "pp-code-text mono" }, open.text),
          v("div", { class: "pp-code-acts" }, v("button", { class: "link", onClick: () => close() }, tKernel("关闭"))),
        ),
      ),
    );
  }

  function sheet(): View {
    return v(
      "article",
      { class: "pp-page" },
      v("p", { class: "pp-kicker" }, tPassport("身份码")),
      v("div", { class: "field" }, v("input", { placeholder: tPol("粘贴别人的码"), value: pasted, onInput: (t) => (pasted = t) })),
      v(
        "button",
        {
          class: "pp-btn",
          onClick: act(
            async () => {
              const got = await check(pasted);
              checked = said(got);
              if (got.ok) met = got;
            },
            (t) => (checked = t),
          ),
        },
        tPol("验证"),
      ),
      v("button", { class: "pp-btn", onClick: () => scan() }, tPassport("扫码")),
      checked && v("p", { class: "pp-to" }, checked),
    );
  }

  /** 相遇 (V0.2's Met): the person just checked, as the checker reads them; who they are, how fresh the code, the city it shows. */
  function meeting(got: Extract<Checked, { ok: true }>): View {
    const age = Math.max(0, Math.round((Date.now() - got.at) / 1000));
    const c = got.city;
    const chip = (text: string, tone = "") => v("span", { class: `chip${tone ? ` ${tone}` : ""}` }, text);
    return v(
      "section",
      { class: "pp-layer pp-met" },
      v(
        "header",
        { class: "pp-bar" },
        v(
          "button",
          {
            class: "pp-icon",
            title: tPassport("返回护照"),
            onClick: () => {
              met = undefined;
            },
          },
          v("icon", { name: "i-left" }),
          spoken(tPassport("返回护照")),
        ),
        v("span", { class: "pp-title" }, tPassport("相遇")),
        v("button", { class: "pp-icon pp-scan-i", title: tPassport("扫码"), onClick: () => scan() }, spoken(tPassport("扫码"))),
      ),
      v(
        "div",
        { class: "pp-met-who" },
        v("span", { class: "pp-met-photo" }, v("sigil", { value: got.who, size: 104 })),
        v("h2", {}, `${got.who.slice(0, 16)}…`),
        v(
          "p",
          {},
          v("span", { class: "mono" }, `${got.who.slice(0, 12)}…`),
          age <= 30 ? chip(tPassport("本人"), "pp-ok") : chip(tPol("{n} 秒前生成", { n: age }), "pp-warn"),
        ),
      ),
      v(
        "div",
        { class: "pp-met-paper" },
        c &&
          v(
            "div",
            { class: "pp-met-chips" },
            c.standing === "unknown"
              ? v(
                  "span",
                  { class: "pp-met-city" },
                  v("sigil", { value: c.city, size: 20 }),
                  tPol("{city} · 未能核实", { city: label(c.city) }),
                )
              : c.standing === "not"
                ? v(
                    "span",
                    { class: "pp-met-city" },
                    v("sigil", { value: c.city, size: 20 }),
                    tPol("不是{city}居民", { city: label(c.city) }),
                  )
                : v(
                    "span",
                    { class: "pp-met-city" },
                    v("sigil", { value: c.city, size: 20 }),
                    c.standing === "coordinator"
                      ? tPassport("{city} · 协调者", { city: label(c.city) })
                      : tPassport("{city} · 居民", { city: label(c.city) }),
                  ),
          ),
        c?.standing === "unknown" &&
          v("p", { class: "pp-met-where" }, tPol("本机读不到{city}的记录，是否居民未能核实", { city: label(c.city) })),
        v("p", { class: "pp-met-where" }, tPol("签名已按 TA 的身份文档核验")),
        v("div", { class: "pp-met-links" }, v("button", { class: "link", onClick: () => scan() }, tPassport("扫码"))),
      ),
    );
  }

  /** The booklet's pages, in order: the holder, a visa per city (or the empty page), the code page. A guest sees the invitations they hold. */
  function pages(did: string | undefined): View[] {
    // A guest checks others' codes too: 查验 needs no identity (check.ts).
    if (!did) return [guest(), ...[...held.keys()].map((c) => visa(c, undefined)), sheet()];
    // V0.2's 驻留凭证 page is left out: pol has no residency programmes, so it could only ever be empty.
    return [holder(did), ...(cities.length > 0 ? cities.map((c) => visa(c, did)) : [blank()]), sheet()];
  }
  const last = (did: string | undefined): number => pages(did).length - 1;

  ctx.views.register("passport.page", (): View => {
    const did = me();
    // Read the city again when what is drawn is old; not while the code is open, so its bar is not restarted.
    if (!shown && !loading && cities.length > 0 && Date.now() - loadedAt > 5000) void load();
    const all = pages(did);
    return v(
      "div",
      { class: "frame" },
      v(
        "div",
        { class: "pp" },
        v(
          "header",
          { class: "pp-bar" },
          v(
            "a",
            { class: "home ghost", href: "/", title: tPassport("返回桌面") },
            v("icon", { name: "i-left" }),
            spoken(tPassport("返回桌面")),
          ),
          v("span", { class: "pp-title" }, tPassport("护照")),
          // The buttons that show only a picture are named for screen readers too: the page's renderer takes no aria-label.
          v("button", { class: "pp-icon pp-scan-i", title: tPassport("扫码"), onClick: () => scan() }, spoken(tPassport("扫码"))),
        ),
        v(
          "div",
          { class: "pp-desk" },
          v(
            "button",
            {
              class: "pp-flip prev",
              title: tPassport("上一页"),
              onClick: () => {
                page = Math.max(0, page - per);
              },
            },
            v("icon", { name: "i-left" }),
            spoken(tPassport("上一页")),
          ),
          v(
            "div",
            {
              class: "pp-book",
              pager: {
                page,
                per,
                onPage: (p, n) => {
                  page = p;
                  per = n;
                },
              },
            },
            all,
          ),
          v(
            "button",
            {
              class: "pp-flip next",
              title: tPassport("下一页"),
              onClick: () => {
                page = Math.min(last(did), page + per);
              },
            },
            v("icon", { name: "i-right" }),
            spoken(tPassport("下一页")),
          ),
        ),
        all.length > 1 &&
          v(
            "nav",
            { class: "pp-dots" },
            // Each dot is a button to its page, so a screen reader names it by its number.
            all.map((_, i) =>
              v(
                "i",
                {
                  class: i >= page && i < page + per ? "on" : "",
                  onClick: () => {
                    page = i - (i % per);
                  },
                },
                spoken(tPol("第 {n} 页", { n: i + 1 })),
              ),
            ),
          ),
        met && meeting(met),
      ),
      did && shown && codeSheet(did, shown),
    );
  });
}
