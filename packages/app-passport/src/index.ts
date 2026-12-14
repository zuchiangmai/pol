import {
  type ClockLike,
  cell,
  claimCode,
  clockNow,
  derive,
  keepFields,
  LINK_TYPE,
  readSite,
  SEAT_CLAIM_TYPE,
  SEAT_RELEASE_TYPE,
  SEAT_STEP_TYPES,
  type Seat,
  type Source,
  sameData,
  seatDid,
  seatState,
} from "@pol/app-kit";
import { field, fields } from "@pol/boot/config";
import { CITY_CARD_KEY, CITY_CARD_TYPE, type City, readCityCardLocal, readCityLocal } from "@pol/contract/city";
import { didOfRef } from "@pol/contract/places";
import type { ProjectionSource, ProjectionState } from "@pol/contract/projection";
import type { HeldRecord, RecordQuery } from "@pol/contract/records";
import type {} from "@pol/garden/device";
import { domain } from "@pol/locale/words";
import {
  base64urlEncode,
  bodyCid,
  Cid,
  CityFold,
  type Invitation as CityInvitation,
  encode,
  fromHex,
  INVITE_TYPE,
  isValueMap,
  parseInviteBody,
  ROLE_TYPE,
  readLoginCode,
  sha256,
  toHex,
  type ValueMap,
} from "@pol/zu";
import type { Context } from "cordis";
import pkg from "../package.json" with { type: "json" };
import { checkCode, PASSPORT_TYPE, whyNotChecked } from "./check.ts";
import { type PassportLookup, passportCommands, type VisaOut } from "./commands.ts";
import { type Invitation, readInvitation, whyNot } from "./invite.ts";
import type { Booklet, HeldVisaInvite, Holder, Met, PassportModel, Took, VisaPage, Wanted } from "./model.ts";
import { type PassportFoldView, passportBookletUnit } from "./unit.ts";

export { type Checked, CODE_MS, checkCode, PASSPORT_TYPE } from "./check.ts";
export { type PassportCommandOps, type PassportCommands, passportCommands } from "./commands.ts";
export { type Invitation, invitationLink, readInvitation } from "./invite.ts";
export { type HeldVisaInvite, REDO_MS } from "./model.ts";

export const name = "app-passport";
export const about = {
  title: "Passport",
  summary: "Your identity and the cities you live in or visit",
  version: pkg.version,
  home: "/passport",
};
export const inject = ["store", "keys"];

const GARDEN_NAME = "garden/name";
const tPol = domain("pol-passport");

export interface Config {
  readonly city: string;
  readonly label: string;
  readonly heldKey: string;
}

export const Config = fields<Config>({
  city: field.string(""),
  label: field.string("This city"),
  heldKey: field.string("pol.passport.held"),
});

export interface HeldInvite {
  readonly city: string;
  readonly inviter: string;
  readonly reserved?: { readonly name: string; readonly card: string; readonly key: string; readonly code: Uint8Array };
}

export type Taken =
  | { readonly city: string; readonly state: "held" | "guest" }
  | { readonly city: string; readonly state: "resident" }
  | { readonly error: string };

export type Standing = "none" | "visitor" | "waiting" | "resident";

export interface Passport {
  joinWith(code: string): Promise<Taken>;
  standing(): Promise<Standing>;
  ask(note?: string): Promise<Standing>;
  heldInvite?(city?: string): HeldInvite | undefined;
  claimHeld?(city?: string): Promise<Standing>;
  admission?(city?: string): Promise<"open" | "manual">;
  leave(city: string): Promise<void>;
  stay?(city: string): Promise<{ readonly from: number; readonly until?: number } | undefined>;
}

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

export function hue(city: string): number {
  let h = 0;
  for (const ch of city) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return h;
}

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

function sameRecordFields(a: object, b: object): boolean {
  if (Object.is(a, b)) return true;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) {
    if (!sameData(Reflect.get(a, key), Reflect.get(b, key))) return false;
  }
  return true;
}

export function keptBooklet(was: Booklet, next: Booklet): Booklet {
  const holder = sameRecordFields(was.holder, next.holder) ? was.holder : next.holder;
  const each = next.pages.map((p) => {
    const prev = was.pages.find((q) => q.city === p.city);
    return prev && sameRecordFields(prev, p) ? prev : p;
  });
  const pages = each.length === was.pages.length && each.every((p, i) => p === was.pages[i]) ? was.pages : each;
  return keepFields(was, { holder, pages, now: next.now });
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
      const inv: unknown = entry[1];
      if (isValueMap(inv) && typeof inv.city === "string" && typeof inv.cid === "string" && typeof inv.secret === "string") {
        out.set(entry[0], {
          city: inv.city,
          cid: inv.cid,
          secret: inv.secret,
          ...(typeof inv.handle === "string" ? { handle: inv.handle } : {}),
        });
      }
    }
  } catch {
    return out;
  }
  return out;
}

function saveHeldInvites(key: string, held: ReadonlyMap<string, Invitation>): void {
  if (key === "") return;
  try {
    if (held.size === 0) globalThis.sessionStorage?.removeItem(key);
    else globalThis.sessionStorage?.setItem(key, JSON.stringify([...held.entries()]));
  } catch {
    return;
  }
}

interface UiState {
  readonly did: string | undefined;
  readonly cities: readonly string[];
  readonly placeCities: readonly string[];
  readonly held: ReadonlyMap<string, Invitation>;
  readonly asking: ReadonlySet<string>;
  readonly errors: ReadonlyMap<string, string>;
  readonly offlineCities: ReadonlySet<string>;
  readonly labelHere: string;
}

export function apply(ctx: Context, config: Config): void {
  const nowMs = (): number => clockNow(ctx.get("clock") as ClockLike | undefined);
  const cities: string[] = config.city ? [config.city] : [];
  const errors = new Map<string, string>();
  const held = loadHeldInvites(config.heldKey);
  const asking = new Set<string>();
  const wanted = cell<Wanted | null>(null);

  const me = (): string | undefined => ctx.keys.did();
  const isDefaultLabel = (label: string): boolean => label === "本城" || label === "This city";
  const here = (): string => (isDefaultLabel(config.label) ? tPol("This city") : config.label);
  const isOffline = (city: string): boolean =>
    (ctx.get("places")?.get(city)?.link ?? (city === config.city ? ctx.get("link")?.state : undefined)) === "down";
  const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));
  const localQuery = (q: RecordQuery): Promise<HeldRecord[]> => {
    if (typeof ctx.store.want === "function") void ctx.store.want(q).catch(() => undefined);
    return typeof ctx.store.localQuery === "function" ? ctx.store.localQuery(q) : ctx.store.query(q);
  };
  const localStore = {
    query: localQuery,
    write: (input: Parameters<typeof ctx.store.write>[0]) => ctx.store.write(input),
    remove: (input: Parameters<typeof ctx.store.remove>[0]) => ctx.store.remove(input),
    verify: (header: Parameters<typeof ctx.store.verify>[0]) => ctx.store.verify(header),
  };
  async function townOf(city: string, syncFresh = false): Promise<City> {
    const keeper = ctx.get("places")?.cityOf(city) ?? (city === config.city ? ctx.get("city") : undefined);
    if (syncFresh) {
      if (keeper) {
        await keeper.refresh({ force: true }).catch(() => undefined);
      } else {
        await ctx.store.want?.({ to: city, type: ROLE_TYPE }).catch(() => undefined);
        await ctx.store.want?.({ to: city, type: INVITE_TYPE }).catch(() => undefined);
        const sync = ctx.get("places")?.syncOf(city) ?? (city === config.city ? ctx.get("sync") : undefined);
        await sync?.now({ to: city, type: "city/*" }).catch(() => undefined);
      }
    }
    const town = await keeper?.town?.();
    if (town?.did === city) return town;
    if (typeof ctx.store.want === "function") {
      void ctx.store.want({ to: city, type: ROLE_TYPE }).catch(() => undefined);
      void ctx.store.want({ to: city, type: INVITE_TYPE }).catch(() => undefined);
    }
    return readCityLocal(ctx.store, city);
  }
  const add = (city: string): void => {
    if (city !== "" && !cities.includes(city)) cities.push(city);
  };
  for (const city of held.keys()) add(city);

  const readPlaceCities = (): readonly string[] =>
    (ctx.get("places")?.list() ?? []).filter((p) => p.standing !== undefined && p.standing !== "visitor").map((p) => p.did);

  const snapshotUi = (): UiState => {
    const placeCities = readPlaceCities();
    for (const c of placeCities) add(c);
    const offlineSet = new Set<string>();
    for (const c of cities) {
      if (isOffline(c)) offlineSet.add(c);
    }
    return {
      did: me(),
      cities: [...cities],
      placeCities,
      held: new Map(held),
      asking: new Set(asking),
      errors: new Map(errors),
      offlineCities: offlineSet,
      labelHere: here(),
    };
  };

  const uiCell = cell<UiState>(snapshotUi());
  const syncUi = (): void => {
    uiCell.set(keepFields(uiCell.getSnapshot(), snapshotUi()));
  };

  const unit = passportBookletUnit();
  let projSlice: ProjectionSource<PassportFoldView> | undefined;
  const fallbackFoldCell = cell<PassportFoldView>(unit.view(unit.init()));
  const fallbackStatusCell = cell<ProjectionState>({ ready: false });

  const attachRegistered = (scopeCtx: Context, registered: ProjectionSource<PassportFoldView>): void => {
    projSlice = registered;
    const syncFromProj = (): void => {
      fallbackFoldCell.set(registered.getSnapshot());
      fallbackStatusCell.set(registered.status.getSnapshot());
    };
    scopeCtx.effect(() => {
      const stops = [registered.subscribe(syncFromProj), registered.status.subscribe(syncFromProj)];
      syncFromProj();
      return () => {
        for (const stop of stops) stop();
        if (projSlice === registered) projSlice = undefined;
      };
    }, "passport.booklet");
  };

  const refreshFallback = async (): Promise<void> => {
    if (projSlice) {
      await projSlice.settled();
      fallbackFoldCell.set(projSlice.getSnapshot());
      fallbackStatusCell.set(projSlice.status.getSnapshot());
      return;
    }
    let state = unit.init();
    const slices = await Promise.all(unit.reads.map((q) => localQuery(q).catch(() => [])));
    for (const recs of slices) {
      for (const r of recs) state = unit.apply(state, r);
    }
    fallbackFoldCell.set(unit.view(state));
    fallbackStatusCell.set({ ready: true });
  };

  const activeFoldSource: Source<PassportFoldView> = fallbackFoldCell;
  const activeStatusSource: Source<ProjectionState> = fallbackStatusCell;

  const primedSync = new Set<string>();
  const wantBg = (q: RecordQuery): void => {
    if (typeof ctx.store.want === "function") void ctx.store.want(q).catch(() => undefined);
    else void ctx.store.query(q).catch(() => undefined);
  };
  const primeCitySync = (targetCities: readonly string[], did: string | undefined): void => {
    const anySync = Boolean(ctx.get("sync") ?? ctx.get("places"));
    if (did && anySync && !primedSync.has(`by:${did}`)) {
      primedSync.add(`by:${did}`);
      wantBg({ by: did, type: ROLE_TYPE, all: true });
    }
    for (const c of targetCities) {
      if (c === "") continue;
      const hasCitySync = Boolean(ctx.get("places")?.syncOf(c) ?? (c === config.city ? ctx.get("sync") : undefined));
      if (!primedSync.has(`city:${c}`)) {
        if (hasCitySync) primedSync.add(`city:${c}`);
        wantBg({ by: c, to: c, type: CITY_CARD_TYPE, key: CITY_CARD_KEY });
        wantBg({ to: c, type: ROLE_TYPE, all: true });
        wantBg({ to: c, type: INVITE_TYPE, all: true });
        wantBg({ to: c, type: "site/card" });
        wantBg({ by: c, to: c, type: LINK_TYPE });
        for (const type of SEAT_STEP_TYPES) wantBg({ to: c, type });
      }
      if (did && !primedSync.has(`me:${c}:${did}`)) {
        if (hasCitySync) primedSync.add(`me:${c}:${did}`);
        wantBg({ by: did, to: c, type: GARDEN_NAME });
        wantBg({ by: did, to: c, type: "site/card", key: "card" });
      }
    }
  };

  const labelFor = (city: string, folded: PassportFoldView, labelHere: string): string => {
    const cardName = folded.cities.get(city)?.card?.name || "";
    if (city === config.city) return cardName !== "" && isDefaultLabel(config.label) ? cardName : labelHere;
    return cardName || `${city.slice(0, 12)}…`;
  };

  const resolveInviteCid = (inv: Invitation | undefined, folded: PassportFoldView): string => {
    if (!inv) return "";
    if (inv.cid !== "") return inv.cid;
    try {
      return folded.inviteCidsByHash.get(`${inv.city}\u0000${toHex(sha256(fromHex(inv.secret)))}`) ?? "";
    } catch {
      return "";
    }
  };

  const openSeat = (inv: Invitation | undefined, folded: PassportFoldView): Seat | undefined => {
    const cid = resolveInviteCid(inv, folded);
    const seat = inv && cid !== "" ? folded.seats.get(inv.city)?.seat(cid) : undefined;
    return seat && seatState(seat, nowMs()) === "open" ? seat : undefined;
  };

  const assignedTo = (city: string, did: string | undefined, folded: PassportFoldView): Seat | undefined =>
    did === undefined
      ? undefined
      : folded.seats.get(city)?.list.find((s) => s.claim?.assigned !== undefined && s.claim.by === did && s.released !== true);

  let last: Booklet = EMPTY;

  const rawBooklet = derive([activeFoldSource, activeStatusSource, uiCell], (folded, status, ui): Booklet => {
    if (!status.ready && ui.held.size === 0 && ui.did === undefined) return last;
    const did = ui.did;
    const orderedCities = [...ui.cities];
    if (did) {
      for (const joinedCity of folded.joinedByDid.get(did) ?? []) {
        if (!orderedCities.includes(joinedCity)) orderedCities.push(joinedCity);
        add(joinedCity);
      }
    }
    primeCitySync(orderedCities, did);

    const activeHeld = new Map(ui.held);
    if (did) {
      let droppedHeld = false;
      for (const c of [...activeHeld.keys()]) {
        if (!ui.asking.has(c) && folded.cities.get(c)?.residents.has(did) && !openSeat(activeHeld.get(c), folded)) {
          activeHeld.delete(c);
          held.delete(c);
          droppedHeld = true;
        }
      }
      if (droppedHeld) saveHeldInvites(config.heldKey, held);
    }

    const holderName = did && config.city !== "" ? (folded.siteNames.get(`${config.city}\u0000${did}`) ?? "") : "";
    const holder: Holder = { did, name: holderName };

    const targetList = did ? orderedCities : [...activeHeld.keys()];
    const rawPages: VisaPage[] = [];
    for (const city of targetList) {
      const cityFold = folded.cities.get(city);
      const card = cityFold?.card;
      const resident = did !== undefined && (cityFold?.residents.has(did) ?? false);
      const stay = did !== undefined ? cityFold?.stays.get(did) : undefined;
      const offline = ui.offlineCities.has(city);
      const name = labelFor(city, folded, ui.labelHere);
      const about = card?.about ?? "";
      const handle = did !== undefined ? (folded.handles.get(`${city}\u0000${did}`) ?? "") : "";

      if (card?.closed !== undefined) {
        if (stay?.from === undefined) continue;
        rawPages.push({
          city,
          name,
          about,
          hue: hue(city),
          kind: "past",
          coordinator: false,
          here: city === config.city,
          handle,
          from: stay.from,
          until: resident || stay.until === undefined ? card.closed : Math.min(stay.until, card.closed),
          inviter: "",
          busy: false,
          error: "",
          closed: card.closed,
          offline,
        });
        continue;
      }

      const inv = resident ? undefined : activeHeld.get(city);
      const seat = openSeat(activeHeld.get(city), folded);
      const assigned = assignedTo(city, did, folded);
      const waiting = !resident && !inv && did !== undefined && (cityFold?.waiting.has(did) ?? false);
      const past = !resident && !inv && !waiting && stay?.from !== undefined && stay.until !== undefined;
      const invCid = resolveInviteCid(inv, folded);
      const invAuthor = invCid !== "" ? folded.inviteAuthors.get(invCid) : undefined;
      const inviter = invAuthor && invAuthor.city === city ? (folded.siteNames.get(`${city}\u0000${invAuthor.by}`) ?? "") : "";

      rawPages.push({
        city,
        name,
        about,
        hue: hue(city),
        kind: resident ? "resident" : inv ? "held" : waiting ? "waiting" : past ? "past" : "visit",
        coordinator: resident && did !== undefined && (cityFold?.coordinators.has(did) ?? false),
        here: city === config.city,
        handle,
        from: resident || past ? stay?.from : undefined,
        until: past ? stay?.until : undefined,
        inviter,
        busy: ui.asking.has(city),
        error: ui.errors.get(city) ?? "",
        ...(card?.admit ? { admit: card.admit } : {}),
        offline,
        ...(seat ? { reserved: seat.name } : {}),
        ...(assigned && resident && handle !== "" && handle !== assigned.name ? { assigned: assigned.name } : {}),
      });
    }

    const pages = inBooklet(rawPages);
    const next: Booklet = { holder, pages, now: did ? pages.filter((p) => p.kind === "past").length : 0 };
    last = keptBooklet(last, next);
    return last;
  });

  async function nameIn(city: string, did: string): Promise<string> {
    const cached = activeFoldSource.getSnapshot().siteNames.get(`${city}\u0000${did}`);
    if (cached !== undefined && cached !== "") return cached;
    try {
      return (await readSite(localStore, city, did)).card?.body.name ?? "";
    } catch {
      return "";
    }
  }

  async function residenceOf(city: string, town: City, did: string): Promise<{ from: number | undefined; until: number | undefined }> {
    const invitations: CityInvitation[] = [];
    for (const r of await localQuery({ to: city, type: INVITE_TYPE })) {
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

  const ensureReady = async (): Promise<void> => {
    await refreshFallback();
    syncUi();
    rawBooklet.getSnapshot();
    rawHeld.getSnapshot();
  };

  let awake = false;
  const wake = (): void => {
    if (awake) return;
    awake = true;
    const immediate = ctx.get("projections")?.register(passportBookletUnit());
    if (immediate) {
      attachRegistered(ctx, immediate);
    } else {
      ctx.inject(["projections"], (c) => {
        if (!projSlice) attachRegistered(c, c.projections.register(passportBookletUnit()));
      });
    }
    primeCitySync(cities, me());
    void ensureReady().catch((err: unknown) => ctx.logger("passport").debug(err));
  };

  const booklet: Source<Booklet> = {
    getSnapshot() {
      wake();
      return rawBooklet.getSnapshot();
    },
    subscribe(listener) {
      wake();
      return rawBooklet.subscribe(listener);
    },
  };

  let lastHeld: HeldVisaInvite | null = null;
  const rawHeld = derive([activeFoldSource, uiCell], (folded, ui): HeldVisaInvite | null => {
    const preferred = config.city !== "" ? ui.held.get(config.city) : undefined;
    const candidates = preferred ? [preferred, ...ui.held.values()] : [...ui.held.values()];
    for (const inv of candidates) {
      const seat = openSeat(inv, folded);
      if (!seat) continue;
      const cityName = labelFor(inv.city, folded, ui.labelHere);
      const cardName = folded.siteNames.get(`${inv.city}\u0000${seatDid(seat.cid)}`) ?? "";
      const invCid = resolveInviteCid(inv, folded);
      const invAuthor = invCid !== "" ? folded.inviteAuthors.get(invCid) : undefined;
      const inviter = invAuthor && invAuthor.city === inv.city ? (folded.siteNames.get(`${inv.city}\u0000${invAuthor.by}`) ?? "") : "";
      const next: HeldVisaInvite = {
        city: inv.city,
        cityName,
        handle: seat.name,
        cardName,
        inviter,
      };
      if (
        lastHeld &&
        lastHeld.city === next.city &&
        lastHeld.cityName === next.cityName &&
        lastHeld.handle === next.handle &&
        lastHeld.cardName === next.cardName &&
        lastHeld.inviter === next.inviter
      ) {
        return lastHeld;
      }
      lastHeld = next;
      return next;
    }
    lastHeld = null;
    return null;
  });

  const heldSource: Source<HeldVisaInvite | null> = {
    getSnapshot() {
      wake();
      return rawHeld.getSnapshot();
    },
    subscribe(listener) {
      wake();
      return rawHeld.subscribe(listener);
    },
  };

  async function waitForAdmission(city: string, inv: Invitation | undefined): Promise<void> {
    const did = me();
    if (!did) return;
    if (!inv) {
      const foldedAdmit = activeFoldSource.getSnapshot().cities.get(city)?.card?.admit;
      const admit = foldedAdmit ?? (await readCityCardLocal(ctx.store, city).catch(() => undefined))?.admit;
      if (admit !== "open") return;
    }
    const sync = ctx.get("places")?.syncOf(city) ?? (city === config.city ? ctx.get("sync") : undefined);
    for (let i = 0; i < 10; i++) {
      if (i === 0 || i === 2) await sync?.now({ to: city, type: "city/*" }).catch(() => undefined);
      const town = await townOf(city);
      if (town.state.residents.has(did)) return;
      await new Promise((r) => setTimeout(r, 250));
    }
  }

  const hasPendingJoin = (did: string, city: string): boolean =>
    did !== "" &&
    typeof ctx.store.pending === "function" &&
    ctx.store.pending().some((e) => e.header.by === did && e.header.to === city && e.header.type === ROLE_TYPE);

  async function join(city: string, inv: Invitation | undefined, note?: string): Promise<void> {
    const cleanNote = inv ? "" : (note?.trim().slice(0, 200) ?? "");
    for (let attempt = 0; attempt < 2; attempt++) {
      const town = await townOf(city, attempt > 0);
      const did = me() ?? "";
      if (town.state.residents.has(did) || (!inv && (waitsIn(town, did) || hasPendingJoin(did, city)))) return;
      let inviteCid = inv ? resolveInviteCid(inv, activeFoldSource.getSnapshot()) : "";
      if (inv && inviteCid === "") {
        const targetHashHex = toHex(sha256(fromHex(inv.secret)));
        for (const r of await localQuery({ to: city, type: INVITE_TYPE }).catch(() => [])) {
          const h = r.body && parseInviteBody(r.body);
          if (h && toHex(h) === targetHashHex) {
            inviteCid = r.cid.toString();
            break;
          }
        }
      }
      if (inv && inviteCid === "") throw new Error(whyNot("broken"));
      const latest = town.chain.at(-1)?.cid;
      const prev = [...(latest ? [latest] : []), ...(inviteCid !== "" ? [Cid.parse(inviteCid)] : [])];
      const body: ValueMap = {
        who: did,
        kind: "resident",
        ok: true,
        ...(inv ? { code: fromHex(inv.secret) } : {}),
        ...(cleanNote !== "" ? { note: cleanNote } : {}),
      };
      try {
        await ctx.store.write({ type: ROLE_TYPE, key: `join-${nowMs()}`, to: city, body, prev });
        return;
      } catch (err) {
        if (!(err instanceof Error && "word" in err && err.word === "stale") || attempt > 0) throw err;
      }
    }
  }

  async function claimSeat(city: string, inv: Invitation | undefined): Promise<string | undefined> {
    const did = me();
    if (!did || !inv) return undefined;
    const folded = activeFoldSource.getSnapshot();
    const open = openSeat(inv, folded);
    const invCid = resolveInviteCid(inv, folded);
    const rawSeat = invCid !== "" ? folded.seats.get(inv.city)?.seat(invCid) : undefined;
    const seat = open ?? (rawSeat?.claim?.by === did ? rawSeat : undefined);
    if (!seat) return undefined;
    if (open) {
      const mine = await localQuery({ by: did, to: city, type: SEAT_CLAIM_TYPE, key: seat.cid }).catch(() => []);
      if (mine.length === 0) {
        await ctx.store.write({
          type: SEAT_CLAIM_TYPE,
          key: seat.cid,
          to: city,
          body: { code: claimCode(fromHex(inv.secret)) },
          confirmed: true,
        });
      }
    }
    return seat.name;
  }

  async function askToJoin(city: string, inv: Invitation | undefined, note?: string): Promise<string | undefined> {
    if (asking.has(city)) return undefined;
    asking.add(city);
    syncUi();
    try {
      const reserved = await claimSeat(city, inv);
      await join(city, inv, note);
      await waitForAdmission(city, inv);
      return reserved;
    } finally {
      asking.delete(city);
      await ensureReady().catch(() => undefined);
    }
  }

  function standingIn(town: City, did: string): Standing {
    if (town.state.residents.has(did)) return "resident";
    return waitsIn(town, did) || hasPendingJoin(did, town.did) ? "waiting" : "visitor";
  }

  async function standing(): Promise<Standing> {
    const did = me();
    if (!did || config.city === "") return "none";
    const town = await townOf(config.city);
    return standingIn(town, did);
  }

  async function ask(note?: string): Promise<Standing> {
    if (config.city === "") return "none";
    wake();
    add(config.city);
    await askToJoin(config.city, undefined, note);
    const did = me();
    if (!did) return "none";
    const town = await townOf(config.city);
    return standingIn(town, did);
  }

  function heldInvite(targetCity?: string): HeldInvite | undefined {
    const target = targetCity ?? config.city;
    const inv = target !== "" ? held.get(target) : [...held.values()][0];
    if (!inv) return undefined;
    wake();
    const did = me();
    const folded = activeFoldSource.getSnapshot();
    const seat = openSeat(inv, folded);
    if (!seat && did && folded.cities.get(inv.city)?.residents.has(did)) return undefined;
    const invCid = resolveInviteCid(inv, folded);
    const invAuthor = invCid !== "" ? folded.inviteAuthors.get(invCid) : undefined;
    const inviter = invAuthor && invAuthor.city === inv.city ? (folded.siteNames.get(`${inv.city}\u0000${invAuthor.by}`) ?? "") : "";
    return seat
      ? {
          city: inv.city,
          inviter,
          reserved: {
            name: seat.name,
            card: folded.siteNames.get(`${inv.city}\u0000${seatDid(seat.cid)}`) ?? "",
            key: seat.cid,
            code: claimCode(fromHex(inv.secret)),
          },
        }
      : { city: inv.city, inviter };
  }

  async function claimHeld(targetCity?: string): Promise<Standing> {
    const target = targetCity || config.city;
    if (target === "") return "none";
    const inv = held.get(target);
    if (!inv) return standing();
    wake();
    add(target);
    await askToJoin(target, inv);
    const did = me();
    if (!did) return "none";
    const town = await townOf(target);
    const res = standingIn(town, did);
    if (res === "resident" && held.delete(target)) {
      saveHeldInvites(config.heldKey, held);
      syncUi();
      rawBooklet.getSnapshot();
    }
    return res;
  }

  async function admission(targetCity?: string): Promise<"open" | "manual"> {
    const target = targetCity || config.city;
    if (target === "") return "manual";
    if (awake) {
      const foldedAdmit = activeFoldSource.getSnapshot().cities.get(target)?.card?.admit;
      if (foldedAdmit !== undefined) return foldedAdmit;
    }
    try {
      const card = await readCityCardLocal(ctx.store, target);
      return card?.admit === "open" ? "open" : "manual";
    } catch {
      return "manual";
    }
  }

  function resolveInviteCityLocal(ref: string): string | undefined {
    if (ref.startsWith("did:")) return ref;
    const places = ctx.get("places") as { list(): readonly { readonly did: string; readonly handle?: string }[] } | undefined;
    const kept = places?.list().find((p) => p.handle?.toLowerCase() === ref.toLowerCase())?.did;
    if (kept) return kept;
    if (config.city !== "" && typeof location !== "undefined" && location.hostname.toLowerCase() === ref.toLowerCase()) {
      return config.city;
    }
    return undefined;
  }

  async function resolveInviteCity(ref: string): Promise<string | undefined> {
    const local = resolveInviteCityLocal(ref);
    if (local) return local;
    return didOfRef(ref, { dev: false });
  }

  function typed(city: string, text: string): Invitation | undefined {
    if (text === "") return undefined;
    const inv = readInvitation(text, city);
    if ("why" in inv) throw new Error(whyNot(inv.why));
    const resolved = resolveInviteCityLocal(inv.city) ?? inv.city;
    const matchesTarget =
      resolved === city ||
      (!inv.city.startsWith("did:") && ctx.get("places")?.get?.(city)?.handle?.toLowerCase() === inv.city.toLowerCase());
    if (!matchesTarget) throw new Error(tPol("This invite is for another city."));
    return { ...inv, city };
  }

  async function joinWith(text: string): Promise<Taken> {
    const raw = readInvitation(text, config.city);
    if ("why" in raw) return { error: whyNot(raw.why) };
    const resolvedCity = await resolveInviteCity(raw.city);
    if (!resolvedCity) return { error: tPol("Could not reach this city. Connect to the internet and try again.") };
    wake();
    add(resolvedCity);
    const did = me();
    primeCitySync([resolvedCity], did);
    await ensureReady();
    let cid = resolveInviteCid({ ...raw, city: resolvedCity }, activeFoldSource.getSnapshot());
    if (cid === "" || !activeFoldSource.getSnapshot().inviteAuthors.has(cid)) {
      const sync = ctx.get("places")?.syncOf(resolvedCity) ?? (resolvedCity === config.city ? ctx.get("sync") : undefined);
      if (sync) {
        await Promise.race([
          Promise.all([
            sync.now({ by: resolvedCity, to: resolvedCity, type: CITY_CARD_TYPE, key: CITY_CARD_KEY }).catch(() => undefined),
            sync.now({ to: resolvedCity, type: ROLE_TYPE, all: true }).catch(() => undefined),
            sync.now({ to: resolvedCity, type: INVITE_TYPE, all: true }).catch(() => undefined),
            sync.now({ to: resolvedCity, type: "site/card" }).catch(() => undefined),
            ...SEAT_STEP_TYPES.map((type) => sync.now({ to: resolvedCity, type }).catch(() => undefined)),
          ]),
          new Promise<void>((r) => setTimeout(r, 3_000)),
        ]);
        await ensureReady();
        cid = resolveInviteCid({ ...raw, city: resolvedCity }, activeFoldSource.getSnapshot());
      }
    }
    if (cid === "") {
      const targetHashHex = toHex(sha256(fromHex(raw.secret)));
      for (const r of await localQuery({ to: resolvedCity, type: INVITE_TYPE }).catch(() => [])) {
        const h = r.body && parseInviteBody(r.body);
        if (h && toHex(h) === targetHashHex) {
          cid = r.cid.toString();
          break;
        }
      }
    }
    if (raw.handle !== undefined && cid === "" && !isOffline(resolvedCity)) {
      return { error: whyNot("kind") };
    }
    const inv: Invitation = { ...raw, city: resolvedCity, cid };
    held.set(inv.city, inv);
    saveHeldInvites(config.heldKey, held);
    errors.delete(inv.city);
    syncUi();
    rawBooklet.getSnapshot();
    rawHeld.getSnapshot();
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
      const town = await townOf(city, attempt > 0);
      if (!town.state.residents.has(did)) return;
      const latest = town.chain.at(-1)?.cid;
      const body: ValueMap = { who: did, kind: "resident", ok: false };
      try {
        await ctx.store.write({ type: ROLE_TYPE, key: `leave-${nowMs()}`, to: city, body, prev: latest ? [latest] : [] });
        await ensureReady();
        return;
      } catch (err) {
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

  async function code(city: string | undefined): Promise<string> {
    const did = me();
    if (!did) throw new Error(tPol("No identity"));
    const body: ValueMap = city ? { city } : {};
    const header = await ctx.keys.sign({
      by: did,
      type: PASSPORT_TYPE,
      key: crypto.randomUUID(),
      at: nowMs(),
      body: bodyCid(body),
    });
    return base64urlEncode(encode({ h: header, b: body }));
  }

  function loginCodeOf(text: string): string | undefined {
    try {
      readLoginCode(text);
      return text;
    } catch {
      void 0;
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

  async function take(input: string): Promise<Took> {
    const text = input.trim();
    const login = loginCodeOf(text);
    if (login) return { kind: "login", code: login };
    if (text.startsWith("os:ticket:")) return { kind: "no", why: tPol("This code is for a host to scan.") };
    const taken = await joinWith(text);
    if (!("error" in taken)) return { kind: "city", city: taken.city };
    if (taken.error !== whyNot("kind")) return { kind: "no", why: taken.error };
    const got = await checkCode(text, { verify: (h) => ctx.store.verify(h), readCity: townOf, now: nowMs() });
    if (!got.ok) return { kind: "no", why: whyNotChecked(got.why) };
    const folded = activeFoldSource.getSnapshot();
    const seen: Met = {
      who: got.who,
      name: got.city ? await nameIn(got.city.city, got.who) : "",
      at: got.at,
      city: got.city?.city ?? "",
      cityName: got.city ? labelFor(got.city.city, folded, here()) : "",
      standing: got.city?.standing ?? "",
    };
    return { kind: "met", met: seen };
  }

  const pressed = async (city: string, fn: () => Promise<void>): Promise<void> => {
    errors.delete(city);
    syncUi();
    try {
      await fn();
    } catch (err) {
      errors.set(city, message(err));
    }
    syncUi();
  };

  const claimAction = (city: string, keep = false): Promise<void> => {
    wake();
    return pressed(city, async () => {
      const reserved = await askToJoin(city, held.get(city));
      if (reserved === undefined) return;
      const did = me();
      if (!keep) {
        const currentHandle = did ? activeFoldSource.getSnapshot().handles.get(`${city}\u0000${did}`) : undefined;
        if (currentHandle !== reserved) {
          await ctx.store.write({ type: GARDEN_NAME, key: reserved, to: city, body: {}, confirmed: true });
        }
        if (did) ctx.get("garden")?.forget(did);
      }
      if (held.delete(city)) saveHeldInvites(config.heldKey, held);
      await ensureReady().catch(() => undefined);
    });
  };
  const settleAction = (city: string, keep: boolean): Promise<void> => {
    wake();
    return pressed(city, async () => {
      const did = me();
      const seat = assignedTo(city, did, activeFoldSource.getSnapshot());
      if (!seat) return;
      if (keep) await ctx.store.write({ type: SEAT_RELEASE_TYPE, key: seat.cid, to: city, body: {}, confirmed: true });
      else {
        await ctx.store.write({ type: GARDEN_NAME, key: seat.name, to: city, body: {}, confirmed: true });
        if (did) ctx.get("garden")?.forget(did);
      }
      await ensureReady().catch(() => undefined);
    });
  };
  const askAction = (city: string, invitation: string, note?: string): Promise<void> => {
    wake();
    return pressed(city, async () => {
      await askToJoin(city, typed(city, invitation.trim()), note);
    });
  };
  const takeAction = (input: string): Promise<Took> => {
    wake();
    return take(input);
  };
  const errOf = (city: string, run: Promise<void>): Promise<string | undefined> => run.then(() => errors.get(city));
  const lookupPerson = (who: string, cf?: string): PassportLookup | undefined => {
    wake();
    const folded = activeFoldSource.getSnapshot();
    const q = who.trim();
    const needle = q.replace(/^@/, "").toLowerCase();
    let did = q.startsWith("did:") ? q : undefined;
    if (!did) {
      for (const [k, h] of folded.handles) {
        const [c, d] = k.split("\u0000");
        if ((!cf || c === cf) && h.toLowerCase() === needle && d) {
          did = d;
          break;
        }
      }
    }
    if (!did) return undefined;
    const visas: VisaOut[] = [];
    for (const [c, f] of folded.cities) {
      if (cf && c !== cf) continue;
      const res = f.residents.has(did);
      const wait = !res && f.waiting.has(did);
      const st = f.stays.get(did);
      const past = !res && !wait && st?.from !== undefined && st.until !== undefined;
      if (!res && !wait && !past) continue;
      visas.push({
        city: c,
        name: labelFor(c, folded, here()),
        kind: res ? "resident" : wait ? "waiting" : "past",
        coordinator: res && f.coordinators.has(did),
        here: c === config.city,
        handle: folded.handles.get(`${c}\u0000${did}`) ?? "",
        ...(st?.from !== undefined ? { from: st.from } : {}),
        ...(past && st?.until !== undefined ? { until: st.until } : {}),
        inviter: "",
        offline: isOffline(c),
      });
    }
    const name = folded.siteNames.get(`${cf || config.city}\u0000${did}`) ?? "";
    return visas.length > 0 || name ? { did, name, visas } : undefined;
  };

  const ready = async (): Promise<void> => {
    wake();
    await ensureReady();
  };

  const commands = passportCommands({
    booklet: () => booklet.getSnapshot(),
    held: () => heldSource.getSnapshot(),
    ready,
    lookup: lookupPerson,
    code,
    joinWith: async (input) => {
      const taken = await joinWith(input);
      if ("error" in taken) return taken;
      const reserved = heldInvite(taken.city)?.reserved?.name;
      return reserved ? { ...taken, reserved } : taken;
    },
    claim: async (city, keep) => {
      await ready();
      if (!held.has(city)) return { code: "not_found", message: "No held invite." };
      return errOf(city, claimAction(city, keep));
    },
    settle: async (city, keep) => {
      await ready();
      if (!assignedTo(city, me(), activeFoldSource.getSnapshot())) return { code: "not_found", message: "No reserved seat." };
      return errOf(city, settleAction(city, keep));
    },
    ask: (city, invitation, note) => errOf(city, askAction(city, invitation, note)),
    take: takeAction,
    leave,
    signedIn: () => me() !== undefined,
  });

  const model: PassportModel = {
    sources: { booklet, wanted, held: heldSource },
    commands,
    async turned(n) {
      if (wanted.getSnapshot()?.n === n) wanted.set(null);
    },
  };
  ctx.provide("model.passport", model);

  ctx.on("keys/loaded", () => {
    if (!awake) return;
    syncUi();
    primeCitySync(cities, me());
    if (!projSlice) void refreshFallback();
  });
  ctx.on("places/changed", () => {
    if (!awake) return;
    syncUi();
    primeCitySync(cities, me());
    if (!projSlice) void refreshFallback();
  });
  ctx.on("internal/service", (svc) => {
    if (!awake) return;
    if (svc === "sync" || svc === "places") primeCitySync(cities, me());
  });
  ctx.on("link/state", () => {
    if (awake) syncUi();
  });
}
