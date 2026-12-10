import {
  type CityState,
  Governance,
  type GovernanceRecord,
  INVITE_TYPE,
  type Invitation,
  type OfficeTerm,
  parseInvitation,
  parseRoleBody,
  ROLE_TYPE,
  type Role,
  SEAT_STEP_TYPES,
  type SeatStep,
} from "@pol/zu";
import type { HeldRecord, RecordQuery } from "./records.ts";

export interface RefreshOptions {
  /**
   * Bring the chain in line with the host now, however lately that was done: for a caller that is about to act on
   * what the host holds (who holds an office now), not for one that draws.
   */
  readonly force?: boolean;
}

/** What an app may know of where it runs: the city, the person, and who holds which office. Plain data. */
export interface CityView {
  readonly did: string;
  readonly label: string;
  /** The person on this device; undefined while no identity is unlocked. */
  readonly me: string | undefined;
  readonly resident: boolean;
  /** The offices the person holds in this city. */
  readonly roles: readonly Role[];
  readonly residents: readonly string[];
  readonly holders: Readonly<Record<Role, readonly string[]>>;
  /**
   * Who held which office when (officeTerms; heldAt reads it), to judge a record by the offices of the time it was
   * signed. ctx.city always gives it (empty until the chain has been read); a view made by hand without the chain
   * leaves it out, and then only `holders`, the offices now, is known.
   */
  readonly terms?: readonly OfficeTerm[];
  /** Settled reserved invitation stand-ins mapped to real person DIDs (`"did:seat:<cid>" -> personDid`). */
  readonly seatDids?: Readonly<Record<string, string>>;
  /** Unsettled reserved invitation stand-ins mapped to reserved handles (`"did:seat:<cid>" -> handle`). */
  readonly openSeats?: Readonly<Record<string, string>>;
  /** False until the city's chain has been read once. */
  readonly loaded: boolean;
  /**
   * When the city was closed, ms (zumind 0184), as its card on this device says; absent while it is open. A closed
   * city can be viewed and not changed: apps show what they hold and no way to add, change or send anything.
   */
  readonly closed?: number;
}

/** Projects plain-object `seatDids` and `openSeats` summaries from `CityState`, omitting empty maps. */
export function citySeatMaps(state: Pick<CityState, "seatDids" | "openSeats">): {
  readonly seatDids?: Readonly<Record<string, string>>;
  readonly openSeats?: Readonly<Record<string, string>>;
} {
  const seatDids = state.seatDids.size > 0 ? Object.fromEntries(state.seatDids) : undefined;
  const openSeats = state.openSeats.size > 0 ? Object.fromEntries([...state.openSeats].map(([did, seat]) => [did, seat.name])) : undefined;
  return {
    ...(seatDids === undefined ? {} : { seatDids }),
    ...(openSeats === undefined ? {} : { openSeats }),
  };
}

/** Maps a settled `did:seat:<cid>` stand-in to its bound person DID using `city.seatDids`, or returns `did` unchanged. */
export function resolveCityDid(city: Pick<CityView, "seatDids"> | null | undefined, did: string): string {
  return city?.seatDids?.[did] ?? did;
}

/** Maps the author DID prefix of a `<did>~<key>` record reference through `resolveCityDid`. */
export function resolveCityRef(city: Pick<CityView, "seatDids"> | null | undefined, refText: string): string {
  const tilde = refText.indexOf("~");
  if (tilde <= 0) return refText;
  const did = refText.slice(0, tilde);
  const resolved = resolveCityDid(city, did);
  return resolved === did ? refText : `${resolved}${refText.slice(tilde)}`;
}

export interface City {
  readonly did: string;
  readonly chain: readonly GovernanceRecord[];
  readonly state: CityState;
  /** Who held which office when. */
  readonly terms: readonly OfficeTerm[];
}

/** The city's own record of what it is called (pol's type, zumind 0110; the host signs it as the city, packages/host cities.ts). */
export const CITY_CARD_TYPE = "pol/city";
export const CITY_CARD_KEY = "card";

/** A coordinator's word for the city's card (pol's type): to the city, with the fields to change. */
export const CARD_ASK_TYPE = "pol/card";

/** The longest name, tagline, description, and logo (a data: URL) a city's card takes, as the Embassy form allows. */
export const CARD_LIMITS = { name: 40, tagline: 60, about: 200, logo: 200_000 } as const;
const LOGO = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;

/**
 * The city's card as the city signed it: the body of its pol/city record at key "card". The city's host signs it
 * (packages/host cities.ts), and signs it again with what a coordinator's pol/card changes.
 */
export interface CardBody {
  readonly name: string;
  /** What follows the name on the home page's title (zumind 0180); absent, there is none. */
  readonly tagline?: string;
  readonly about?: string;
  /** A PNG, JPEG or WebP data: URL. */
  readonly logo?: string;
  /** "open": every join is admitted at once; "manual": coordinators admit. */
  readonly admit?: "open" | "manual";
  /** Off the public list (zumind 0153); absent, the city is listed. */
  readonly listed?: false;
  /** The time of the newest pol/card the city took. */
  readonly asked?: number;
  /**
   * When the city was closed, ms (zumind 0184): a closed city can be viewed and not changed, as it was on that day.
   * Absent, the city is open.
   */
  readonly closed?: number;
}

/** What a pol/card asks the card to become. */
export interface CardChange {
  readonly name?: string;
  readonly tagline?: string;
  readonly about?: string;
  readonly logo?: string;
  readonly admit?: "open" | "manual";
  /** On (true) or off (false) the public list. */
  readonly listed?: boolean;
  /** True closes the city at the pol/card's `at` (zumind 0184); false opens it again. */
  readonly closed?: boolean;
}

/**
 * The fields a pol/card body asks to change, or undefined when it asks for nothing a card takes: a name of 1 to 40
 * characters, a tagline of at most 60 and a description of at most 200 (each trimmed; empty removes it), a PNG, JPEG or
 * WebP data: URL (empty removes it), "open" or "manual" admission, whether the city is on the public list (a boolean),
 * and whether it is closed (a boolean).
 */
export function cardChange(body: Readonly<Record<string, unknown>> | undefined): CardChange | undefined {
  if (!body) return undefined;
  const out: { -readonly [K in keyof CardChange]: CardChange[K] } = {};
  const { name, tagline, about, logo, admit, listed, closed } = body;
  if (admit !== undefined) {
    if (admit !== "open" && admit !== "manual") return undefined;
    out.admit = admit;
  }
  if (listed !== undefined) {
    if (typeof listed !== "boolean") return undefined;
    out.listed = listed;
  }
  if (closed !== undefined) {
    if (typeof closed !== "boolean") return undefined;
    out.closed = closed;
  }
  if (name !== undefined) {
    if (typeof name !== "string" || name.trim() === "" || [...name.trim()].length > CARD_LIMITS.name) return undefined;
    out.name = name.trim();
  }
  if (tagline !== undefined) {
    if (typeof tagline !== "string" || [...tagline.trim()].length > CARD_LIMITS.tagline) return undefined;
    out.tagline = tagline.trim();
  }
  if (about !== undefined) {
    if (typeof about !== "string" || [...about.trim()].length > CARD_LIMITS.about) return undefined;
    out.about = about.trim();
  }
  if (logo !== undefined) {
    if (typeof logo !== "string" || logo.length > CARD_LIMITS.logo || (logo !== "" && !LOGO.test(logo))) return undefined;
    out.logo = logo;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

const isTime = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x) && x > 0;

/**
 * A pol/city card's body as the card reads: undefined when it has no name (a string); each other field only when it
 * is one a card takes. Every reader of a city's card reads it through this.
 */
export function cardOf(body: Readonly<Record<string, unknown>> | undefined): CardBody | undefined {
  if (typeof body?.name !== "string") return undefined;
  const { tagline, about, logo, admit, listed, asked, closed } = body;
  return {
    name: body.name,
    ...(typeof tagline === "string" && tagline !== "" ? { tagline } : {}),
    ...(typeof about === "string" && about !== "" ? { about } : {}),
    ...(typeof logo === "string" && logo !== "" ? { logo } : {}),
    ...(admit === "open" || admit === "manual" ? { admit } : {}),
    ...(listed === false ? { listed: false as const } : {}),
    ...(typeof asked === "number" ? { asked } : {}),
    ...(isTime(closed) ? { closed } : {}),
  };
}

/** The store face needed to read a city's card or governance chain. */
export interface CityReader {
  query(filter: RecordQuery): Promise<HeldRecord[]>;
  localQuery?(filter: RecordQuery): Promise<HeldRecord[]>;
}

const localReaderOf = (store: CityReader): ((filter: RecordQuery) => Promise<HeldRecord[]>) =>
  typeof store.localQuery === "function" ? (filter) => (store.localQuery as CityReader["query"])(filter) : (filter) => store.query(filter);

/** The card the city signed, as `cardOf` reads it; undefined when the city has signed none, or none that checks. */
export async function readCityCard(store: CityReader, did: string): Promise<CardBody | undefined> {
  const records = await store.query({ by: did, to: did, type: CITY_CARD_TYPE, key: CITY_CARD_KEY });
  return cardOf(records.find((r) => r.header.by === did && r.header.key === CITY_CARD_KEY)?.body);
}

/** The card the city signed on this device without waiting on host sync. */
export async function readCityCardLocal(store: CityReader, did: string): Promise<CardBody | undefined> {
  const read = localReaderOf(store);
  const records = await read({ by: did, to: did, type: CITY_CARD_TYPE, key: CITY_CARD_KEY });
  return cardOf(records.find((r) => r.header.by === did && r.header.key === CITY_CARD_KEY)?.body);
}

/**
 * What a city calls itself: the name in the pol/city record the city signed,
 * read from its host and checked here like any record. Undefined when the
 * city has signed none, or none that checks.
 */
export async function readCityName(store: CityReader, did: string): Promise<string | undefined> {
  const name = (await readCityCard(store, did))?.name;
  return name !== undefined && name !== "" ? name : undefined;
}

function foldCityRecords(
  did: string,
  roles: readonly HeldRecord[],
  invites: readonly HeldRecord[],
  seatRecords: readonly HeldRecord[],
  kept: Governance,
): City {
  const records: GovernanceRecord[] = roles
    .filter((r) => r.header.type === ROLE_TYPE && r.cid !== undefined)
    .map((r) => ({ cid: r.cid, header: r.header, body: r.body && parseRoleBody(r.body) }));
  const invitations: Invitation[] = [];
  for (const r of invites) {
    if (r.cid === undefined) continue;
    const inv = parseInvitation(r.cid, r.header, r.body);
    if (inv) invitations.push(inv);
  }
  const seatSteps: SeatStep[] = seatRecords
    .filter((r) => r.cid !== undefined && (SEAT_STEP_TYPES as readonly string[]).includes(r.header.type))
    .map((r) => ({ cid: r.cid, header: r.header, body: r.body }));
  kept.seats(seatSteps);
  kept.invite(invitations);
  kept.hold(records);
  const { chain, state, terms } = kept.now();
  return { did, chain, state, terms };
}

/**
 * The city's chain, state and office terms from the governance records and invitations `store` holds. `kept` is the
 * Governance a caller keeps for this city between readings, such as the device's ctx.city: a reading then works out
 * only what changed since the last one. Without it, everything is worked out for this reading alone.
 */
export async function readCity(store: CityReader, did: string, kept: Governance = new Governance(did)): Promise<City> {
  const [roles, invites, ...seatLists] = await Promise.all([
    store.query({ to: did, type: ROLE_TYPE, all: true }),
    store.query({ to: did, type: INVITE_TYPE }),
    ...SEAT_STEP_TYPES.map((type) => store.query({ to: did, type })),
  ]);
  return foldCityRecords(did, roles, invites, seatLists.flat(), kept);
}

/** Local-first variant of `readCity` that reads held governance records without waiting on host sync. */
export async function readCityLocal(store: CityReader, did: string, kept: Governance = new Governance(did)): Promise<City> {
  const read = localReaderOf(store);
  const [roles, invites, ...seatLists] = await Promise.all([
    read({ to: did, type: ROLE_TYPE, all: true }),
    read({ to: did, type: INVITE_TYPE }),
    ...SEAT_STEP_TYPES.map((type) => read({ to: did, type })),
  ]);
  return foldCityRecords(did, roles, invites, seatLists.flat(), kept);
}
