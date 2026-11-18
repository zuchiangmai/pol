// host-cities (ARCHITECTURE.md "内核"; specs/city.md): a city's governance
// chain and the state worked out from it, `ctx.cities`. The chain checks run
// on the `records/check` capability event, in the same step as keeping the
// record, so two records can never both follow the city's latest one.

import {
  CHAIN_SKEW_MS,
  type Cid,
  type CityState,
  cityState,
  decode,
  type GovernanceRecord,
  type Header,
  INVITE_TYPE,
  type Invitation,
  orderChain,
  parseInviteBody,
  parseRoleBody,
  ROLE_TYPE,
  resolvePath,
  type ValueMap,
} from "@pol/zu";
import { type Context, Service } from "cordis";
import type { Stat } from "../deliver.ts";
import type { PersonStore } from "../person.ts";
import type { Storage } from "../storage.ts";

declare module "cordis" {
  interface Context {
    cities: CitiesService;
  }
}

export default class CitiesService extends Service {
  static readonly inject = ["records"];

  private readonly storage: Storage;

  constructor(ctx: Context) {
    super(ctx, "cities");
    this.storage = ctx.records.storage;
    ctx.on("records/check", (header, cid) => this.check(header, cid, Date.now()));
  }

  /** The host's decision on a record about to be kept (specs/city.md "The Chain"); undefined keeps it. */
  check(header: Header, cid: Cid, now: number): Stat | undefined {
    if (header.type !== ROLE_TYPE || header.to === undefined) return undefined;
    // Delivered again: it is on the chain already.
    if (this.storage.find(cid)) return undefined;
    // "A city/role record is written once. It is not updated or removed."
    if (header.body === null || (this.storage.existing(header.by)?.atPath(header.type, header.key).length ?? 0) > 0) return "deny";
    const latest = this.chain(header.to).chain.at(-1);
    if (latest && !header.prev.some((p) => p.equals(latest.cid))) return "stale";
    if (Math.abs(Number(header.at) - now) > CHAIN_SKEW_MS) return "stale";
    return undefined;
  }

  /** The city's governance records in chain order, as this host holds them. */
  chain(city: string): { chain: GovernanceRecord[]; forks: GovernanceRecord[] } {
    const records: GovernanceRecord[] = [];
    for (const store of this.storage.stores()) {
      for (const { cid, header } of store.select({ type: ROLE_TYPE, to: city })) {
        const body = bodyOf(store, header);
        records.push({ cid, header, body: body && parseRoleBody(body) });
      }
    }
    return orderChain(records);
  }

  /** The city's invitations current at their paths. */
  invitations(city: string): Invitation[] {
    const found: Invitation[] = [];
    for (const store of this.storage.stores()) {
      for (const { cid, header } of store.select({ type: INVITE_TYPE, to: city })) {
        const { refersTo } = resolvePath(store.atPath(header.type, header.key), this.storage.lookup);
        if (!refersTo?.cid.equals(cid)) continue;
        const body = bodyOf(store, header);
        const hash = body && parseInviteBody(body);
        if (hash) found.push({ cid, header, hash });
      }
    }
    return found;
  }

  /** Who is a resident of the city and who holds which role. */
  state(city: string): CityState {
    return cityState(city, this.chain(city).chain, this.invitations(city));
  }
}

function bodyOf(store: PersonStore, header: Header): ValueMap | undefined {
  if (header.body === null) return undefined;
  const bytes = store.getBody(header.body);
  if (!bytes) return undefined;
  const value = decode(bytes);
  return value !== null && typeof value === "object" && !Array.isArray(value) && !(value instanceof Uint8Array)
    ? (value as ValueMap)
    : undefined;
}
