import { compareCid } from "@pol/contract/projection";
import { concat, equalBytes, INVITE_TYPE, sha256, utf8 } from "@pol/zu";
import type { Item } from "../record.ts";
import type { V02Held } from "./v02.ts";

/** A claim of a reserved visa: its signer takes the visa's handle and garden. Key: the visa's invitation CID; body `{ code }`. */
export const SEAT_CLAIM_TYPE = "seat/claim";
/** A handle: 2 to 32 of a-z, 0-9 and "-", starting and ending with a letter or a digit (garden's NAME). */
const NAME = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])$/;
const SEAT_DID = "did:seat:";
const INVITE_KEY = /^seat:([a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9]))$/;
const SEAT_KEY = /^seat:([a-z0-9]{8,128}):(.+)$/;
const CLAIM_SALT = utf8("pol/seat-claim:");

/** The key of a city/invite that reserves `name` (a reserved visa); its body adds `seat` and `until` to `hash`. */
export const seatInviteKey = (name: string): string => `seat:${name}`;
/** The handle a city/invite key reserves; undefined for an invitation that reserves none. */
export function reservedNameOf(inviteKey: string): string | undefined {
  return INVITE_KEY.exec(inviteKey)?.[1];
}
/** The stand-in a reserved visa's garden is written as until someone claims it. */
export const seatDid = (cid: string): string => `${SEAT_DID}${cid}`;
/** The invitation CID a stand-in is written for; undefined for any other DID. */
export function seatOfDid(did: string): string | undefined {
  const cid = did.startsWith(SEAT_DID) ? did.slice(SEAT_DID.length) : "";
  return /^[a-z0-9]{8,128}$/.test(cid) ? cid : undefined;
}
/** The key the issuer writes a reserved visa's garden record at, for the record's own `key`. */
export const seatKey = (cid: string, key: string): string => `seat:${cid}:${key}`;
/** The visa and the record's own key a seat key names; undefined for any other key. */
export function seatPathOf(key: string): { readonly seat: string; readonly key: string } | undefined {
  const m = SEAT_KEY.exec(key);
  return m?.[1] && m[2] ? { seat: m[1], key: m[2] } : undefined;
}
/** What a claim shows of a visa's secret: a hash of it, so the claim does not give away the secret a join uses. */
export const claimCode = (secret: Uint8Array): Uint8Array => sha256(concat(CLAIM_SALT, secret));
/** What a reserved visa's invitation carries in `seat`: the hash of the claim code. */
export const seatLock = (secret: Uint8Array): Uint8Array => sha256(claimCode(secret));

/** The claim that took a reserved visa. */
export interface SeatClaim {
  readonly cid: string;
  readonly by: string;
  readonly at: number;
}

/** A reserved visa: a current city/invite that reserves a handle. */
export interface Seat {
  /** The invitation's CID. */
  readonly cid: string;
  /** Who issued it. */
  readonly by: string;
  readonly name: string;
  readonly at: number;
  /** When it ends unclaimed, in milliseconds. */
  readonly until: number;
  readonly claim?: SeatClaim;
}

/** Where a reserved visa stands at `now`. */
export const seatState = (seat: Seat, now: number): "open" | "claimed" | "expired" =>
  seat.claim ? "claimed" : now > seat.until ? "expired" : "open";

/** The city's reserved visas, as its records say. */
export interface Seats {
  /** Oldest first. */
  readonly list: readonly Seat[];
  seat(cid: string): Seat | undefined;
  /** The visa that reserves a handle; the oldest when several do. */
  named(name: string): Seat | undefined;
  /** The DID a claimed visa's stand-in is now; any other DID as it is. */
  did(did: string): string;
  /**
   * Items with the issuer's seat keys taken to the stand-in and the record's own key, while they count: signed by the
   * visa's issuer and, once it is claimed, no later than the claim. Other seat-keyed items are left out; the rest stay.
   */
  with<T>(items: readonly Item<T>[]): Item<T>[];
}

const isMap = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);
const bytes32 = (x: unknown): x is Uint8Array => x instanceof Uint8Array && x.length === 32;

interface Lock {
  readonly seat: Seat;
  readonly lock: Uint8Array;
}

/**
 * Reads the reserved visas from the records the city holds (pure): `held` are the city/invite records current at
 * their paths and the seat/claim records. A claim counts when its code hashes to the visa's lock, it is no later
 * than `until`, and no earlier claim counts (by `at`, then CID).
 */
export function seatsOf(held: readonly V02Held[], city: string): Seats {
  const open: Lock[] = [];
  for (const r of held) {
    const { header, body } = r;
    if (header.type !== INVITE_TYPE || header.to !== city || !isMap(body)) continue;
    const name = reservedNameOf(header.key);
    if (name === undefined || !NAME.test(name) || !bytes32(body.hash) || !bytes32(body.seat)) continue;
    const until = body.until;
    if (typeof until !== "number" || !Number.isSafeInteger(until) || until <= 0) continue;
    open.push({ seat: { cid: r.cid.toString(), by: header.by, name, at: Number(header.at), until }, lock: body.seat });
  }
  open.sort((a, b) => a.seat.at - b.seat.at || compareCid(a.seat.cid, b.seat.cid));
  const locks = new Map(open.map((l) => [l.seat.cid, l]));
  const claims = new Map<string, SeatClaim>();
  for (const r of held) {
    const { header, body } = r;
    if (header.type !== SEAT_CLAIM_TYPE || header.to !== city || !isMap(body) || !bytes32(body.code)) continue;
    const l = locks.get(header.key);
    const at = Number(header.at);
    if (!l || at > l.seat.until || !equalBytes(sha256(body.code), l.lock)) continue;
    const cid = r.cid.toString();
    const was = claims.get(header.key);
    if (!was || at < was.at || (at === was.at && compareCid(cid, was.cid) < 0)) claims.set(header.key, { cid, by: header.by, at });
  }
  const list = open.map(({ seat }) => {
    const claim = claims.get(seat.cid);
    return claim ? { ...seat, claim } : seat;
  });
  const byCid = new Map(list.map((s) => [s.cid, s]));
  const byName = new Map<string, Seat>();
  for (const s of list) if (!byName.has(s.name)) byName.set(s.name, s);
  return {
    list,
    seat: (cid) => byCid.get(cid),
    named: (name) => byName.get(name),
    did(did) {
      const cid = seatOfDid(did);
      return (cid === undefined ? undefined : byCid.get(cid)?.claim?.by) ?? did;
    },
    with<T>(items: readonly Item<T>[]): Item<T>[] {
      const out: Item<T>[] = [];
      for (const item of items) {
        const path = seatPathOf(item.key);
        if (!path) {
          out.push(item);
          continue;
        }
        const s = byCid.get(path.seat);
        if (!s || s.by !== item.by || (s.claim && item.at > s.claim.at)) continue;
        out.push({ ...item, by: seatDid(s.cid), key: path.key });
      }
      return out;
    },
  };
}

/** No reserved visas. */
export const NO_SEATS: Seats = seatsOf([], "");
