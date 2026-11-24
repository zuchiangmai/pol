// The city as the device works it out (packages/device city.ts; specs/city.md): what an app may know of where it
// runs, how it asks for the city again, and the pure readers of the city's card and governance chain.

import {
  type CityState,
  cityState,
  type GovernanceRecord,
  INVITE_TYPE,
  type Invitation,
  type OfficeTerm,
  officeTerms,
  orderChain,
  parseInviteBody,
  parseRoleBody,
  ROLE_TYPE,
  type Role,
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
  /** False until the city's chain has been read once. */
  readonly loaded: boolean;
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

/** The store face needed to read a city's card or governance chain. */
export interface CityReader {
  query(filter: RecordQuery): Promise<HeldRecord[]>;
}

/**
 * What a city calls itself: the name in the pol/city record the city signed,
 * read from its host and checked here like any record. Undefined when the
 * city has signed none, or none that checks.
 */
export async function readCityName(store: CityReader, did: string): Promise<string | undefined> {
  const records = await store.query({ by: did, to: did, type: CITY_CARD_TYPE, key: CITY_CARD_KEY });
  const card = records.find((r) => r.header.by === did && r.header.key === CITY_CARD_KEY);
  const name = card?.body?.name;
  return typeof name === "string" && name !== "" ? name : undefined;
}

export async function readCity(store: CityReader, did: string): Promise<City> {
  const [roles, invites] = await Promise.all([
    store.query({ to: did, type: ROLE_TYPE, all: true }),
    store.query({ to: did, type: INVITE_TYPE }),
  ]);
  const records: GovernanceRecord[] = roles.map((r) => ({ cid: r.cid, header: r.header, body: r.body && parseRoleBody(r.body) }));
  const invitations: Invitation[] = [];
  for (const r of invites) {
    const hash = r.body && parseInviteBody(r.body);
    if (hash) invitations.push({ cid: r.cid, header: r.header, hash });
  }
  const { chain } = orderChain(records);
  return { did, chain, state: cityState(did, chain, invitations), terms: officeTerms(did, chain, invitations) };
}
