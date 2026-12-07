import type { CityView } from "@pol/contract/city";
import { compareCid } from "@pol/contract/projection";
import { base64urlDecode, base64urlEncode, concat, equalBytes, fromHex, heldAt, INVITE_TYPE, sha256, utf8 } from "@pol/zu";
import type { Item } from "../record.ts";
import type { V02Held } from "./v02.ts";

/** A claim of a reserved visa: its signer takes the visa's handle and garden. Key: the visa's invitation CID; body `{ code }`. */
export const SEAT_CLAIM_TYPE = "seat/claim";
/** A coordinator binds a reserved visa to someone who already has an identity. Key: the visa's invitation CID; body `{ did }`. */
export const SEAT_ASSIGN_TYPE = "seat/assign";
/** The person a reserved visa went to lets its handle go and keeps their own. Key: the visa's invitation CID; body `{}`. */
export const SEAT_RELEASE_TYPE = "seat/release";
/** A coordinator withdraws a reserved visa: its handle and garden are no longer held. Key: the visa's invitation CID; body `{}`. */
export const SEAT_WITHDRAW_TYPE = "seat/withdraw";
/** Every record type that settles a reserved visa after it was issued. */
export const SEAT_STEP_TYPES = [SEAT_CLAIM_TYPE, SEAT_ASSIGN_TYPE, SEAT_RELEASE_TYPE, SEAT_WITHDRAW_TYPE] as const;
const NAME = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])$/;
const SEAT_DID = "did:seat:";
const INVITE_KEY = /^seat:([a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9]))$/;
const SEAT_LINK_KEY = /^seat-link:([a-z0-9]{8,128})$/;
const SEAT_KEY = /^seat:([a-z0-9]{8,128}):(.+)$/;
const CLAIM_SALT = utf8("pol/seat-claim:");

/** The key of a city/invite that reserves `name` (a reserved visa); its body adds `seat` and `until` to `hash`. */
export const seatInviteKey = (name: string): string => `seat:${name}`;
/** The handle a city/invite key reserves; undefined for an invitation that reserves none. */
export function reservedNameOf(inviteKey: string): string | undefined {
  return INVITE_KEY.exec(inviteKey)?.[1];
}
/** The key of a coordinator-signed city/invite that adds another invite link for an existing reserved visa `cid`. */
export const seatLinkKey = (cid: string): string => `seat-link:${cid}`;
/** The reserved visa CID a coordinator invite link points to; undefined for any other invitation key. */
export function seatLinkOf(inviteKey: string): string | undefined {
  return SEAT_LINK_KEY.exec(inviteKey)?.[1];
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

const HEX_SECRET = /^(?:[0-9a-f]{32}|[0-9a-f]{64})$/i;
const B64_SECRET = /^(?:[A-Za-z0-9_-]{22}|[A-Za-z0-9_-]{43})$/;

/** Draws a 16-byte (128-bit) invitation secret whose 22-char base64url token never resembles a lowercase heading slug. */
export function newInviteSecret(randomBytes: (count: number) => Uint8Array): Uint8Array {
  let secret = randomBytes(16);
  for (let i = 0; i < 8 && !/[A-Z]/.test(base64urlEncode(secret)); i++) {
    secret = randomBytes(16);
  }
  return secret;
}

/** Decodes a 16-byte or 32-byte invitation secret from base64url (22 or 43 chars) or hex (32 or 64 chars). */
export function decodeInviteSecret(raw: string): Uint8Array | undefined {
  if (HEX_SECRET.test(raw)) return fromHex(raw.toLowerCase());
  if (!B64_SECRET.test(raw)) return undefined;
  try {
    const bytes = base64urlDecode(raw);
    return bytes.length === 16 || bytes.length === 32 ? bytes : undefined;
  } catch {
    return undefined;
  }
}

/** Formats an invitation secret (`Uint8Array`, `<cid>.<hex>`, hex, or base64url) as compact unpadded base64url. */
export function encodeInviteSecret(secret: Uint8Array | string): string {
  if (secret instanceof Uint8Array) return base64urlEncode(secret);
  const dot = secret.lastIndexOf(".");
  const raw = dot >= 0 ? secret.slice(dot + 1) : secret;
  const bytes = decodeInviteSecret(raw);
  return bytes ? base64urlEncode(bytes) : raw;
}

/** Formats a short invitation URL (`/@<handle>#<token>` for reserved visas, `/join#<token>` for general invites). */
export function shortInviteLink(
  origin: string,
  code: string,
  options?: { readonly reservedHandle?: string; readonly city?: string },
): string {
  const base = origin.replace(/\/+$/, "");
  const token = encodeInviteSecret(code);
  const handle = options?.reservedHandle?.trim().replace(/^@/, "").toLowerCase() ?? "";
  const city = options?.city?.trim() ?? "";
  if (handle !== "") {
    return city !== "" ? `${base}/${city}/@${handle}#${token}` : `${base}/@${handle}#${token}`;
  }
  return city !== "" ? `${base}/join/${city}#${token}` : `${base}/join#${token}`;
}

/** Says whether `did` held the coordinator's office at `at` (ms): what counts a coordinator's word on a reserved visa. */
export type SeatOffice = (did: string, at: number) => boolean;
const NO_OFFICE: SeatOffice = () => false;
/** The coordinator's office as a city view on the device knows it: by its terms when it has them, else who holds it now. */
export function seatOffice(view: Pick<CityView, "holders" | "terms">): SeatOffice {
  const { terms } = view;
  if (terms) return (did, at) => heldAt(terms, did, "coordinator", at);
  const now = new Set(view.holders.coordinator);
  return (did) => now.has(did);
}

/** What bound a reserved visa to a person: their own claim, or a coordinator's assignment to them. */
export interface SeatClaim {
  /** The claim's or the assignment's CID. */
  readonly cid: string;
  /** The person the visa went to. */
  readonly by: string;
  readonly at: number;
  /** For an assignment: the coordinator who signed it. */
  readonly assigned?: string;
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
  /** The person it went to let its handle go and kept their own (seat/release). */
  readonly released?: boolean;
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
   * Items with seat keys taken to the stand-in and the record's own key, while they count: signed by the visa's issuer
   * or by someone in the coordinator's office when they signed, and, once the visa is bound, no later than that. Other
   * seat-keyed items are left out; the rest stay.
   */
  with<T>(items: readonly Item<T>[]): Item<T>[];
}

const isMap = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);
const bytes32 = (x: unknown): x is Uint8Array => x instanceof Uint8Array && x.length === 32;
const PERSON = /^did:[a-z0-9]+:[A-Za-z0-9._:%-]+$/;
/** A DID a visa can be assigned to: a person's, not a stand-in. */
export const assignable = (did: string): boolean => PERSON.test(did) && seatOfDid(did) === undefined && !did.startsWith("did:v02:");

interface Lock {
  readonly seat: Seat;
  readonly locks: Uint8Array[];
}

interface Step {
  readonly cid: string;
  readonly at: number;
  readonly claim?: SeatClaim;
}

const before = (a: Step, b: Step): boolean => a.at < b.at || (a.at === b.at && compareCid(a.cid, b.cid) < 0);

/**
 * Reads the reserved visas from the records the city holds (pure): `held` are the city/invite records current at
 * their paths and the seat/claim, seat/assign, seat/release and seat/withdraw records. `office` says who was a
 * coordinator when; without it no assignment or withdrawal counts and only the issuer's seat records do.
 *
 * The first of these steps (by `at`, then CID) settles a visa: a claim whose code hashes to the visa's lock, an
 * assignment to a person's DID signed in office, or a withdrawal signed in office (the visa is then gone). Claims and
 * assignments after `until` do not count. A release by the person the visa went to frees its handle.
 */
export function seatsOf(held: readonly V02Held[], city: string, office: SeatOffice = NO_OFFICE): Seats {
  const open: Lock[] = [];
  for (const r of held) {
    const { header, body } = r;
    if (header.type !== INVITE_TYPE || header.to !== city || !isMap(body)) continue;
    const name = reservedNameOf(header.key);
    if (name === undefined || !NAME.test(name) || !bytes32(body.hash) || !bytes32(body.seat)) continue;
    const until = body.until;
    if (typeof until !== "number" || !Number.isSafeInteger(until) || until <= 0) continue;
    open.push({ seat: { cid: r.cid.toString(), by: header.by, name, at: Number(header.at), until }, locks: [body.seat] });
  }
  open.sort((a, b) => a.seat.at - b.seat.at || compareCid(a.seat.cid, b.seat.cid));
  const locks = new Map(open.map((l) => [l.seat.cid, l]));
  const linkToSeatCid = new Map<string, string>();
  for (const r of held) {
    const { header, body } = r;
    if (header.type !== INVITE_TYPE || header.to !== city || !isMap(body)) continue;
    const target = seatLinkOf(header.key);
    if (target === undefined || body.for !== target || !bytes32(body.hash) || !bytes32(body.seat)) continue;
    const l = locks.get(target);
    if (!l) continue;
    const at = Number(header.at);
    if (at > l.seat.until) continue;
    if (header.by !== l.seat.by && !office(header.by, at)) continue;
    l.locks.push(body.seat);
    linkToSeatCid.set(r.cid.toString(), target);
  }
  const firsts = new Map<string, Step>();
  const releases: { readonly key: string; readonly by: string }[] = [];
  for (const r of held) {
    const { header, body } = r;
    if (header.to !== city || !isMap(body)) continue;
    const l = locks.get(header.key);
    if (!l) continue;
    const at = Number(header.at);
    const cid = r.cid.toString();
    let step: Step | undefined;
    if (header.type === SEAT_CLAIM_TYPE) {
      const code = body.code;
      if (bytes32(code) && at <= l.seat.until && l.locks.some((lock) => equalBytes(sha256(code), lock)))
        step = { cid, at, claim: { cid, by: header.by, at } };
    } else if (header.type === SEAT_ASSIGN_TYPE) {
      const did = body.did;
      if (typeof did === "string" && assignable(did) && at <= l.seat.until && office(header.by, at))
        step = { cid, at, claim: { cid, by: did, at, assigned: header.by } };
    } else if (header.type === SEAT_WITHDRAW_TYPE) {
      if (office(header.by, at) || header.by === l.seat.by) step = { cid, at };
    } else if (header.type === SEAT_RELEASE_TYPE) {
      releases.push({ key: header.key, by: header.by });
    }
    if (!step) continue;
    const was = firsts.get(header.key);
    if (!was || before(step, was)) firsts.set(header.key, step);
  }
  const list: Seat[] = [];
  for (const { seat } of open) {
    const first = firsts.get(seat.cid);
    if (first && !first.claim) continue;
    const claim = first?.claim;
    if (!claim) {
      list.push(seat);
      continue;
    }
    const released = releases.some((r) => r.key === seat.cid && r.by === claim.by);
    list.push(released ? { ...seat, claim, released } : { ...seat, claim });
  }
  const byCid = new Map(list.map((s) => [s.cid, s]));
  const byName = new Map<string, Seat>();
  for (const s of list) if (!byName.has(s.name)) byName.set(s.name, s);
  return {
    list,
    seat: (cid) => byCid.get(cid) ?? byCid.get(linkToSeatCid.get(cid) ?? ""),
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
        if (!s || (s.by !== item.by && !office(item.by, item.at)) || (s.claim && item.at > s.claim.at)) continue;
        out.push({ ...item, by: seatDid(s.cid), key: path.key });
      }
      return out;
    },
  };
}

/** No reserved visas. */
export const NO_SEATS: Seats = seatsOf([], "");
