// Same-network transfer (在地传输), the host's half: who sees whom, and the
// few words two devices pass through the host to open a WebRTC data channel.
// It follows V0.2's server/near.py, with one change: the host verifies each
// card before it holds it, so that a slot in the room, and with it a pass
// through the iroh relay, is held only under a real identity.
//
// Two devices see each other when they gave the same code (no code is a
// code too) and either reach the host from the same network (the same public
// address; for IPv6 the same /64), or, with a code given, report geohash
// cells next to each other (the same cell or one of the 8 around it). The
// room is in memory only; an endpoint not asked about for `ttlMs` is gone.
// The host keeps no address: a network is a fingerprint of one.

import { createHash, randomBytes } from "node:crypto";
import type { KeyResolver } from "@pol/host";
import { base64urlDecode, bodyCid, Cid, DRISL, decodeHeader, isValueMap, isWellFormed, ResolveError, verifyRecord } from "@pol/zu";

// ------------------------------------------------------------- networks

type Address = { v: 4; bytes: number[] } | { v: 6; groups: number[] };

function parse4(text: string): number[] | undefined {
  const parts = text.split(".");
  if (parts.length !== 4) return undefined;
  const out: number[] = [];
  for (const part of parts) {
    // As Python's ipaddress reads it: decimal, no leading zeros.
    if (!/^(0|[1-9][0-9]{0,2})$/.test(part)) return undefined;
    const n = Number(part);
    if (n > 255) return undefined;
    out.push(n);
  }
  return out;
}

function parse6(text: string): number[] | undefined {
  let s = text;
  const tail: number[] = [];
  if (s.includes(".")) {
    const at = s.lastIndexOf(":");
    const v4 = parse4(s.slice(at + 1));
    if (!v4) return undefined;
    tail.push(((v4[0] as number) << 8) | (v4[1] as number), ((v4[2] as number) << 8) | (v4[3] as number));
    s = s.slice(0, at + 1);
    if (!s.endsWith("::")) s = s.slice(0, -1);
  }
  const halves = s.split("::");
  if (halves.length > 2) return undefined;
  const groups = (part: string): number[] | undefined => {
    if (part === "") return [];
    const out: number[] = [];
    for (const g of part.split(":")) {
      if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return undefined;
      out.push(Number.parseInt(g, 16));
    }
    return out;
  };
  const left = groups(halves[0] as string);
  if (!left) return undefined;
  if (halves.length === 1) {
    const all = [...left, ...tail];
    return all.length === 8 ? all : undefined;
  }
  const right = groups(halves[1] as string);
  if (!right) return undefined;
  const fill = 8 - left.length - right.length - tail.length;
  // "::" stands for one group at least.
  if (fill < 1) return undefined;
  return [...left, ...new Array<number>(fill).fill(0), ...right, ...tail];
}

/** An IP address without its zone; an IPv4-mapped IPv6 address is read as the IPv4 address. */
function parseAddress(text: string): Address | undefined {
  const bare = text.split("%")[0] as string;
  const v4 = parse4(bare);
  if (v4) return { v: 4, bytes: v4 };
  const groups = parse6(bare);
  if (!groups) return undefined;
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    const [hi, lo] = [groups[6] as number, groups[7] as number];
    return { v: 4, bytes: [hi >> 8, hi & 0xff, lo >> 8, lo & 0xff] };
  }
  return { v: 6, groups };
}

type Net4 = [number[], number];
type Net6 = [number[], number];

const net4 = (text: string): Net4 => {
  const [a, bits] = text.split("/") as [string, string];
  return [parse4(a) as number[], Number(bits)];
};
const net6 = (text: string): Net6 => {
  const [a, bits] = text.split("/") as [string, string];
  return [parse6(a) as number[], Number(bits)];
};

// Python's ipaddress (3.14): the networks it calls private, from IANA's special-purpose registries.
const PRIVATE4 = [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.0.0.0/24",
  "192.0.0.170/31",
  "192.0.2.0/24",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "198.51.100.0/24",
  "203.0.113.0/24",
  "240.0.0.0/4",
  "255.255.255.255/32",
].map(net4);
const PRIVATE4_EXCEPT = ["192.0.0.9/32", "192.0.0.10/32"].map(net4);
const PRIVATE6 = [
  "::1/128",
  "::/128",
  "64:ff9b:1::/48",
  "100::/64",
  "2001::/23",
  "2001:db8::/32",
  "2002::/16",
  "3fff::/20",
  "fc00::/7",
  "fe80::/10",
].map(net6);
const PRIVATE6_EXCEPT = ["2001:1::1/128", "2001:1::2/128", "2001:3::/32", "2001:4:112::/48", "2001:20::/28", "2001:30::/28"].map(net6);

/** Whether the first `bits` bits of two addresses, as units of `width` bits each, are the same. */
function samePrefix(a: readonly number[], b: readonly number[], bits: number, width: number): boolean {
  for (let i = 0; bits > 0; i++, bits -= width) {
    const take = Math.min(width, bits);
    const shift = width - take;
    if ((a[i] as number) >> shift !== (b[i] as number) >> shift) return false;
  }
  return true;
}

/** Private, loopback or link-local, as Python's ipaddress says (all three are in its private list). */
function isPrivate(a: Address): boolean {
  if (a.v === 4) {
    const within = ([net, bits]: Net4) => samePrefix(a.bytes, net, bits, 8);
    return PRIVATE4.some(within) && !PRIVATE4_EXCEPT.some(within);
  }
  const within = ([net, bits]: Net6) => samePrefix(a.groups, net, bits, 16);
  return PRIVATE6.some(within) && !PRIVATE6_EXCEPT.some(within);
}

/** An IPv6 address as Python writes it: lowercase, the longest run of two zero groups or more as "::". */
function format6(groups: readonly number[]): string {
  let best = -1;
  let bestLength = 0;
  for (let i = 0; i < groups.length; ) {
    if (groups[i] !== 0) {
      i++;
      continue;
    }
    let j = i;
    while (j < groups.length && groups[j] === 0) j++;
    if (j - i > bestLength) [best, bestLength] = [i, j - i];
    i = j;
  }
  const hex = groups.map((g) => g.toString(16));
  if (bestLength < 2) return hex.join(":");
  return `${hex.slice(0, best).join(":")}::${hex.slice(best + bestLength).join(":")}`;
}

/** Whether an address is the machine's own: only the relay on this machine may ask `_access`. */
export function isLoopback(address: string): boolean {
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}

/**
 * Which network a request came from, as a fingerprint (V0.2's `net_of`):
 * private, loopback and link-local addresses are all one network ("lan");
 * an IPv6 address counts by its first `v6` bits; an IPv4 address by itself.
 * X-Forwarded-For is believed only when the direct peer is loopback or
 * private, that is a proxy on this machine or its network, and then only its
 * last entry, the one the proxy wrote: the entries before it are the
 * client's to write. Undefined when the address cannot be read.
 */
export function netOf(direct: string, forwarded: string, v6 = 64): string | undefined {
  const peer = parseAddress(direct);
  const viaProxy = peer !== undefined && isPrivate(peer);
  const text = forwarded !== "" && viaProxy ? (forwarded.split(",").at(-1) as string).trim() : direct;
  const a = parseAddress(text);
  if (!a) return undefined;
  let key: string;
  if (isPrivate(a)) key = "lan";
  else if (a.v === 6) {
    const masked = a.groups.map((g, i) => {
      const keep = Math.max(0, Math.min(16, v6 - i * 16));
      return keep === 0 ? 0 : g & (0xffff << (16 - keep)) & 0xffff;
    });
    key = `${format6(masked)}/${v6}`;
  } else key = a.bytes.join(".");
  return createHash("sha256").update(`near:${key}`).digest("hex").slice(0, 16);
}

// -------------------------------------------------------------- geohash

const B32 = "0123456789bcdefghjkmnpqrstuvwxyz";

/** A geohash cell: 7 characters, about 150 metres a side. */
export const CELL = /^[0-9b-hjkmnp-z]{7}$/;

function cellBox(cell: string): { lat: [number, number]; lng: [number, number] } {
  const lat: [number, number] = [-90, 90];
  const lng: [number, number] = [-180, 180];
  let even = true;
  for (const ch of cell) {
    const v = B32.indexOf(ch);
    for (const bit of [16, 8, 4, 2, 1]) {
      const range = even ? lng : lat;
      const mid = (range[0] + range[1]) / 2;
      if (v & bit) range[0] = mid;
      else range[1] = mid;
      even = !even;
    }
  }
  return { lat, lng };
}

function cellOf(lat: number, lng: number, length: number): string {
  const la: [number, number] = [-90, 90];
  const lo: [number, number] = [-180, 180];
  let out = "";
  let bits = 0;
  let v = 0;
  let even = true;
  while (out.length < length) {
    const [range, x] = even ? [lo, lng] : [la, lat];
    const mid = (range[0] + range[1]) / 2;
    v <<= 1;
    if (x >= mid) {
      v |= 1;
      range[0] = mid;
    } else range[1] = mid;
    even = !even;
    bits++;
    if (bits === 5) {
      out += B32[v];
      bits = 0;
      v = 0;
    }
  }
  return out;
}

/** A cell and the 8 around it; none past a pole, and around the date line the other side. */
export function cellsAround(cell: string): Set<string> {
  const box = cellBox(cell);
  const lat = (box.lat[0] + box.lat[1]) / 2;
  const lng = (box.lng[0] + box.lng[1]) / 2;
  const h = box.lat[1] - box.lat[0];
  const w = box.lng[1] - box.lng[0];
  const out = new Set<string>();
  for (const i of [-1, 0, 1]) {
    const la = lat + i * h;
    if (la <= -90 || la >= 90) continue;
    for (const j of [-1, 0, 1]) {
      // Python's % is never negative for a positive divisor; JavaScript's is.
      const lo = ((((lng + j * w + 180) % 360) + 360) % 360) - 180;
      out.add(cellOf(la, lo, cell.length));
    }
  }
  return out;
}

// ---------------------------------------------------------------- cards

/** The type of a card's record. */
export const NEAR_CARD_TYPE = "near/card";
/** How far a card's `at` may be from the host's clock: a card is made when its device opens the room. */
export const NEAR_CARD_SKEW_MS = 10 * 60_000;
/** How long a card that verified is remembered, so that posting it again is cheap. */
const VERIFIED_MS = 60_000;

const HEX64 = /^[0-9a-f]{64}$/;
const TOPIC = /^[a-z]{0,16}$/;

export function isEndpoint(value: unknown): value is string {
  return typeof value === "string" && HEX64.test(value);
}

/** What a card says: the iroh endpoint this device listens on now, what it opened the room for, and a name to show. */
export interface NearCardBody {
  readonly endpoint: string;
  readonly role: "take" | "give";
  readonly topic: string;
  readonly name: string;
}

/** A card as devices post it and the room hands it on: the record's header in DRISL, base64url, and its body. */
export interface NearCard {
  readonly header: string;
  readonly body: NearCardBody;
}

export class CardError extends Error {
  override name = "CardError";
  /** "bad": the card is wrong; "busy": the signer's keys could not be read now. */
  readonly word: "bad" | "busy";
  constructor(word: "bad" | "busy", message: string) {
    super(message);
    this.word = word;
  }
}

function plain(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOnly(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every((k) => keys.includes(k));
}

function readBody(value: unknown): NearCardBody {
  if (!plain(value) || !hasOnly(value, ["endpoint", "role", "topic", "name"])) {
    throw new CardError("bad", "a card's body is { endpoint, role, topic, name }");
  }
  const { endpoint, role, topic, name } = value;
  if (!isEndpoint(endpoint)) throw new CardError("bad", "endpoint is 64 lowercase hex digits");
  if (role !== "take" && role !== "give") throw new CardError("bad", "role is take or give");
  if (typeof topic !== "string" || !TOPIC.test(topic)) throw new CardError("bad", "topic is up to 16 of a-z");
  if (typeof name !== "string" || !isWellFormed(name) || [...name].length > 40) {
    throw new CardError("bad", "name is text of up to 40 characters");
  }
  return { endpoint, role, topic, name };
}

export interface CardCheckOptions {
  /** The city this host operates: a card is addressed to it. */
  readonly city: string;
  /** Whose keys are whose: the host's DID resolver. */
  readonly keys: Pick<KeyResolver, "isKeyOf">;
  /** Accept did:web:localhost, for tests and development. */
  readonly dev?: boolean;
  /** Most cards remembered as verified. */
  readonly maxRemembered?: number;
  readonly now?: () => number;
}

/**
 * Verifies a card as specs/record.md verifies a record, and what makes it a
 * card for this room: type near/card, addressed to this city, keyed by the
 * endpoint its body names, the body the one the header names, and signed
 * within NEAR_CARD_SKEW_MS of now. A card is never kept as a record.
 */
export class CardCheck {
  private readonly verified = new Map<string, number>();
  private readonly options: CardCheckOptions;
  private readonly now: () => number;

  constructor(options: CardCheckOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
  }

  /** The card, and the CID of its record; throws CardError. */
  async check(value: unknown): Promise<{ card: NearCard; id: string }> {
    if (!plain(value) || !hasOnly(value, ["header", "body"]) || typeof value.header !== "string") {
      throw new CardError("bad", "a card is { header, body }");
    }
    const body = readBody(value.body);
    let bytes: Uint8Array;
    try {
      bytes = base64urlDecode(value.header);
    } catch {
      throw new CardError("bad", "the header is not base64url");
    }
    const h = decodeHeader(bytes);
    if (typeof h === "string") throw new CardError("bad", `the header is not a record's: ${h}`);
    if (h.type !== NEAR_CARD_TYPE) throw new CardError("bad", `the record is a ${h.type}, not a ${NEAR_CARD_TYPE}`);
    if (h.to !== this.options.city) throw new CardError("bad", "the card is not addressed to this city");
    if (h.key !== body.endpoint) throw new CardError("bad", "the record's key is not the card's endpoint");
    if (!(h.body instanceof Cid) || !isValueMap(body) || !h.body.equals(bodyCid(body))) {
      throw new CardError("bad", "the body is not the one the record names");
    }
    const now = this.now();
    const at = Number(h.at);
    if (!(Math.abs(at - now) <= NEAR_CARD_SKEW_MS)) throw new CardError("bad", "the card was not signed in the last 10 minutes");
    const id = Cid.of(DRISL, bytes).toString();
    const card: NearCard = { header: value.header, body };
    if ((this.verified.get(id) ?? 0) > now) return { card, id };
    let verdict: Awaited<ReturnType<typeof verifyRecord>>;
    try {
      verdict = await verifyRecord(h, {
        isKeyOf: (by, pub, signedAt) => this.options.keys.isKeyOf(by, pub, signedAt),
        ...(this.options.dev ? { dev: true } : {}),
      });
    } catch (err) {
      if (!(err instanceof ResolveError)) throw err;
      if (err.failure === "unavailable") throw new CardError("busy", `the signer's keys cannot be read now: ${err.message}`);
      throw new CardError("bad", err.message);
    }
    if (!verdict.ok) throw new CardError("bad", `the record does not verify (${verdict.invalid}): ${verdict.detail}`);
    this.remember(id, now);
    return { card, id };
  }

  private remember(id: string, now: number): void {
    if (this.verified.size >= (this.options.maxRemembered ?? 10_000)) {
      for (const [k, until] of this.verified) if (until <= now) this.verified.delete(k);
      // Still full: the oldest go first.
      for (const k of this.verified.keys()) {
        if (this.verified.size < (this.options.maxRemembered ?? 10_000)) break;
        this.verified.delete(k);
      }
    }
    this.verified.set(id, now + VERIFIED_MS);
  }
}

// ----------------------------------------------------------------- room
//
// Who sees whom is kept in two indexes: by topic, code and network, and by
// topic, code and cell. A device's list is read from them, so it costs what
// it holds, not what the room holds; and a change to one device reaches only
// the devices that see it, before or after.
//
// A device that asks for changes (`changes`) is told only what changed since
// the last answer it took: each device the host tells changes to has a list
// of what it is still to be told, one entry per other device in the order
// of the changes, each with a number. An answer carries the first of them, a
// page at a time, and its `v` says up to which; the device's next ask names
// that `v`, and only then are those taken off. An answer that did not arrive
// is told again. A `v` the host does not know (it restarted; a new device)
// starts that device's list over from what it sees now, as `full`.

export type How = "net" | "geo";

/** A word passed from one device to another to open a WebRTC data channel: { from, offer | answer | ice }. */
export type NearMail = Record<string, unknown>;

/** A device another sees, as the room hands it on. */
export interface NearPeerOut {
  readonly card: NearCard;
  readonly how: How;
}

export interface NearList {
  /** False when the endpoint asked about is not held: post the card again. */
  readonly here: boolean;
  /** The list's fingerprint; asking with it waits until the list changes. */
  readonly v: string;
  readonly peers: readonly NearPeerOut[];
  /** Taken: each word is answered once. */
  readonly msgs: readonly NearMail[];
}

/** What changed in what one device sees, since the `v` it asked with. */
export interface NearChanges {
  /** False when the endpoint asked about is not held: post the card again. */
  readonly here: boolean;
  /** Up to which change this answer tells: the next ask names it. */
  readonly v: string;
  /** The list starts over: what was listed before goes, and `add` begins the new one. */
  readonly full?: true;
  /** Devices newly seen, or seen with a new card or in another way. */
  readonly add: readonly NearPeerOut[];
  /** Devices no longer seen. */
  readonly gone: readonly string[];
  /** More changes wait: ask again at once. */
  readonly more?: true;
  /** Taken: each word is answered once. */
  readonly msgs: readonly NearMail[];
}

export interface NearLimits {
  /** An endpoint not asked about for this long is gone. */
  readonly ttlMs: number;
  /** How long a list waits for a change. */
  readonly waitMs: number;
  /** Most endpoints held at once. */
  readonly maxEndpoints: number;
  /** Most words waiting for one endpoint; the oldest go first. */
  readonly mailPerEndpoint: number;
  /** Most bytes of words waiting for all endpoints together. */
  readonly maxMailTotalBytes: number;
  /** Most devices with one topic and code on one network, who all see one another; beyond, a new card is refused. Default 256. */
  readonly maxPerNet?: number;
  /** Most devices one answer of changes carries; the rest follow at once. Default 64. */
  readonly pagePeers?: number;
  /** Most bytes of cards one answer carries, a card at least. Default 256 KiB. */
  readonly maxAnswerBytes?: number;
}

export const NEAR_PAGE = { maxPerNet: 256, pagePeers: 64, maxAnswerBytes: 256 * 1024 } as const;

interface Held {
  card: NearCard;
  /** The CID of the card's record: the list's fingerprint changes with it. */
  id: string;
  /** How many bytes the card takes in an answer. */
  size: number;
  net: string;
  code: string;
  cell: string;
  topic: string;
  around: ReadonlySet<string>;
}

interface Waiting {
  readonly me: string;
  wake(): void;
}

/** What one device is still to be told, by the other device it is about, in the order of the changes. */
interface Viewer {
  readonly epoch: string;
  readonly pending: Map<string, { readonly at: number; readonly peer: NearPeerOut | null }>;
}

const NONE: ReadonlySet<string> = new Set();

/** How two devices meet, or undefined (V0.2's `meets`; a device lists only its own topic, so the host does too). */
function meets(a: Held, b: Held): How | undefined {
  if (a.code !== b.code || a.topic !== b.topic) return undefined;
  if (a.net === b.net) return "net";
  if (a.code !== "" && a.cell !== "" && a.around.has(b.cell)) return "geo";
  return undefined;
}

const netKey = (topic: string, code: string, net: string): string => `${topic}\n${code}\n${net}`;
const cellKey = (topic: string, code: string, cell: string): string => `${topic}\n${code}\n${cell}`;

function index(map: Map<string, Set<string>>, key: string, endpoint: string, add: boolean): void {
  const set = map.get(key);
  if (add) {
    if (set) set.add(endpoint);
    else map.set(key, new Set([endpoint]));
  } else if (set) {
    set.delete(endpoint);
    if (set.size === 0) map.delete(key);
  }
}

/** Who sees whom, and the mailbox; in memory only. */
export class NearRoom {
  private readonly held = new Map<string, Held>();
  /** The endpoints in the order they were last asked about: the first are the first to go. */
  private readonly seenOrder = new Map<string, number>();
  private readonly nets = new Map<string, Set<string>>();
  private readonly cells = new Map<string, Set<string>>();
  private readonly mail = new Map<string, { msg: NearMail; size: number }[]>();
  private mailBytes = 0;
  private readonly waiting = new Map<string, Set<Waiting>>();
  private readonly viewers = new Map<string, Viewer>();
  /** The number of the last change told to any device. */
  private clock = 0;
  private closed = false;
  private readonly limits: Required<NearLimits>;
  private readonly now: () => number;

  constructor(limits: NearLimits, now: () => number = Date.now) {
    this.limits = { ...NEAR_PAGE, ...limits };
    this.now = now;
  }

  /** The endpoints held now. */
  get size(): number {
    return this.held.size;
  }

  /** Whether an endpoint is held now. */
  has(endpoint: string): boolean {
    this.sweep();
    return this.held.has(endpoint);
  }

  /**
   * Holds a verified card, or changes the code and cell it is held with; "full" when no more endpoints may be held,
   * "crowded" when as many devices as may see one another on that network already do.
   */
  hold(card: NearCard, id: string, net: string, code: string, cell: string): "ok" | "full" | "crowded" {
    this.sweep();
    const endpoint = card.body.endpoint;
    const before = this.held.get(endpoint);
    if (!before && this.held.size >= this.limits.maxEndpoints) return "full";
    const topic = card.body.topic;
    const group = this.nets.get(netKey(topic, code, net));
    if (!group?.has(endpoint) && (group?.size ?? 0) >= this.limits.maxPerNet) return "crowded";
    const seen = before ? this.view(endpoint, before) : new Map<string, How>();
    if (before) this.unindex(endpoint, before);
    // Held again, an endpoint keeps its place in the list, as in V0.2.
    const now: Held = {
      card,
      id,
      size: JSON.stringify(card).length,
      net,
      code,
      cell,
      topic,
      around: cell === "" ? NONE : cellsAround(cell),
    };
    this.held.set(endpoint, now);
    this.indexOf(endpoint, now);
    this.touch(endpoint);
    this.moved(endpoint, seen);
    return "ok";
  }

  /** The device left: its card and its mail go. */
  bye(endpoint: string): void {
    if (this.held.has(endpoint)) this.drop(endpoint);
  }

  /** Puts a word in `to`'s mailbox: "ok"; "none" when the two do not see each other; "full" when the room holds too much mail. */
  send(to: string, msg: NearMail, size: number): "ok" | "none" | "full" {
    this.sweep();
    const from = this.held.get(String(msg.from));
    const target = this.held.get(to);
    if (!from || !target || !meets(from, target)) return "none";
    const box = this.mail.get(to) ?? [];
    const dropped = box.length + 1 > this.limits.mailPerEndpoint ? (box[0]?.size ?? 0) : 0;
    if (this.mailBytes - dropped + size > this.limits.maxMailTotalBytes) return "full";
    box.push({ msg, size });
    this.mailBytes += size;
    while (box.length > this.limits.mailPerEndpoint) this.mailBytes -= box.shift()?.size ?? 0;
    this.mail.set(to, box);
    this.wake(to);
    return "ok";
  }

  /**
   * The whole list `me` sees and the words waiting for it, as devices asked before there were changes (`changes`).
   * Asking renews `me` and records the network it asks from now. With `since` the fingerprint of the list as it is
   * now and no mail, it waits up to `waitMs` for either to change. Undefined when `signal` says nobody is waiting
   * for the answer any more; the mail then stays for the next ask.
   */
  async list(me: string, since: string, net: string, signal?: AbortSignal): Promise<NearList | undefined> {
    const absent: NearList = { here: false, v: "", peers: [], msgs: [] };
    return this.ask(me, net, signal, absent, (mine, last) => {
      const seen = this.view(me, mine);
      const peers: NearPeerOut[] = [];
      const keys: [string, How][] = [];
      for (const [endpoint, how] of seen) {
        const p = this.held.get(endpoint) as Held;
        peers.push({ card: p.card, how });
        keys.push([p.id, how]);
      }
      keys.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
      const v = createHash("sha256").update(JSON.stringify(keys)).digest("hex").slice(0, 16);
      const box = this.mail.get(me);
      if (v === since && box === undefined && !last) return undefined;
      this.takeMail(me);
      return { here: true, v, peers, msgs: (box ?? []).map((m) => m.msg) };
    });
  }

  /**
   * What changed in the list `me` sees since `since` (the `v` of the last answer it took), and the words waiting
   * for it. Asking renews `me` and records the network it asks from now. With nothing changed and no mail, it waits
   * up to `waitMs`. Undefined when `signal` says nobody is waiting for the answer any more; the mail then stays.
   */
  async changes(me: string, since: string, net: string, signal?: AbortSignal): Promise<NearChanges | undefined> {
    let full = false;
    let first = true;
    const absent: NearChanges = { here: false, v: "", add: [], gone: [], msgs: [] };
    return this.ask(me, net, signal, absent, (mine, last) => {
      let viewer = this.viewers.get(me);
      const dot = since.lastIndexOf(".");
      const epoch = dot < 0 ? "" : since.slice(0, dot);
      const upTo = dot < 0 ? Number.NaN : Number(since.slice(dot + 1));
      if (first) {
        first = false;
        if (!viewer || viewer.epoch !== epoch || !Number.isSafeInteger(upTo) || upTo > this.clock) {
          viewer = this.restart(me, mine);
          full = true;
        }
      }
      const pending = (viewer as Viewer).pending;
      // Taken by the device: what the answer it asks after told.
      if (!full) {
        for (const [endpoint, entry] of pending) {
          if (entry.at > upTo) break;
          pending.delete(endpoint);
        }
      }
      const box = this.mail.get(me);
      if (pending.size === 0 && box === undefined && !last && !full) return undefined;
      const add: NearPeerOut[] = [];
      const gone: string[] = [];
      let bytes = 0;
      let told = 0;
      let at = this.clock;
      for (const [endpoint, entry] of pending) {
        const size = entry.peer ? (this.held.get(endpoint)?.size ?? 0) : endpoint.length;
        if (told >= this.limits.pagePeers || (told > 0 && bytes + size > this.limits.maxAnswerBytes)) break;
        if (entry.peer) add.push(entry.peer);
        else gone.push(endpoint);
        bytes += size;
        told++;
        at = entry.at;
      }
      this.takeMail(me);
      const more = told < pending.size;
      return {
        here: true,
        v: `${(viewer as Viewer).epoch}.${more ? at : this.clock}`,
        ...(full ? { full: true as const } : {}),
        add,
        gone,
        ...(more ? { more: true as const } : {}),
        msgs: (box ?? []).map((m) => m.msg),
      };
    });
  }

  /** Drops the endpoints not asked about for `ttlMs`; one with a list waiting counts as asking. */
  sweep(): void {
    const now = this.now();
    for (const [endpoint, seen] of this.seenOrder) {
      if (now - seen <= this.limits.ttlMs) break;
      if (this.waiting.has(endpoint)) this.touch(endpoint);
      else this.drop(endpoint);
    }
  }

  /** Every waiting list answers now; used when the plugin unloads. */
  close(): void {
    this.closed = true;
    for (const set of [...this.waiting.values()]) for (const w of [...set]) w.wake();
  }

  /**
   * One ask of either kind: renews `me`, moves it to the network it asks from, and answers what `answer` gives, or
   * waits for a change that concerns it (or mail, or the end of the wait) and tries again.
   */
  private async ask<T>(
    me: string,
    net: string,
    signal: AbortSignal | undefined,
    absent: T,
    answer: (mine: Held, last: boolean) => T | undefined,
  ): Promise<T | undefined> {
    let wake = (): void => {};
    let expired = false;
    const waiting: Waiting = { me, wake: () => wake() };
    const timer = setTimeout(() => {
      expired = true;
      wake();
    }, this.limits.waitMs);
    const onAbort = (): void => wake();
    signal?.addEventListener("abort", onAbort);
    try {
      for (let first = true; ; first = false) {
        this.sweep();
        const mine = this.held.get(me);
        if (!mine) return absent;
        this.touch(me);
        // Only when asked: a device that asks from two networks at once is not flipped back and forth.
        if (first && mine.net !== net) this.move(me, mine, net);
        if (signal?.aborted) return undefined;
        const out = answer(mine, expired || this.closed);
        if (out !== undefined) return out;
        await new Promise<void>((resolve) => {
          wake = resolve;
          const set = this.waiting.get(me);
          if (set) set.add(waiting);
          else this.waiting.set(me, new Set([waiting]));
        });
        this.unwait(waiting);
        wake = () => {};
      }
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      this.unwait(waiting);
    }
  }

  private unwait(w: Waiting): void {
    const set = this.waiting.get(w.me);
    if (!set) return;
    set.delete(w);
    if (set.size === 0) this.waiting.delete(w.me);
  }

  private wake(endpoint: string): void {
    for (const w of [...(this.waiting.get(endpoint) ?? [])]) w.wake();
  }

  private touch(endpoint: string): void {
    this.seenOrder.delete(endpoint);
    this.seenOrder.set(endpoint, this.now());
  }

  private move(endpoint: string, mine: Held, net: string): void {
    const seen = this.view(endpoint, mine);
    this.unindex(endpoint, mine);
    mine.net = net;
    this.indexOf(endpoint, mine);
    this.moved(endpoint, seen);
  }

  private drop(endpoint: string): void {
    const p = this.held.get(endpoint);
    if (!p) return;
    const seen = this.view(endpoint, p);
    this.unindex(endpoint, p);
    this.held.delete(endpoint);
    this.seenOrder.delete(endpoint);
    this.viewers.delete(endpoint);
    this.takeMail(endpoint);
    this.moved(endpoint, seen);
    // Its own lists answer that it is not here.
    this.wake(endpoint);
  }

  private takeMail(endpoint: string): void {
    for (const m of this.mail.get(endpoint) ?? []) this.mailBytes -= m.size;
    this.mail.delete(endpoint);
  }

  private indexOf(endpoint: string, p: Held): void {
    index(this.nets, netKey(p.topic, p.code, p.net), endpoint, true);
    if (p.code !== "" && p.cell !== "") index(this.cells, cellKey(p.topic, p.code, p.cell), endpoint, true);
  }

  private unindex(endpoint: string, p: Held): void {
    index(this.nets, netKey(p.topic, p.code, p.net), endpoint, false);
    if (p.code !== "" && p.cell !== "") index(this.cells, cellKey(p.topic, p.code, p.cell), endpoint, false);
  }

  /** The devices `me` sees, and how, from the indexes: as many steps as it sees. */
  private view(me: string, mine: Held): Map<string, How> {
    const out = new Map<string, How>();
    for (const endpoint of this.nets.get(netKey(mine.topic, mine.code, mine.net)) ?? NONE) if (endpoint !== me) out.set(endpoint, "net");
    if (mine.code !== "" && mine.cell !== "") {
      for (const cell of mine.around) {
        for (const endpoint of this.cells.get(cellKey(mine.topic, mine.code, cell)) ?? NONE) {
          if (endpoint === me || out.has(endpoint)) continue;
          const p = this.held.get(endpoint) as Held;
          const how = meets(mine, p);
          if (how) out.set(endpoint, how);
        }
      }
    }
    return out;
  }

  /**
   * `endpoint` was held, moved, given a new card or dropped; `before` is who saw it until now. Seeing is mutual, so
   * those are also the devices it saw: each of them, before or after, is told about it, and it about each of them.
   */
  private moved(endpoint: string, before: ReadonlyMap<string, How>): void {
    const mine = this.held.get(endpoint);
    const after = mine ? this.view(endpoint, mine) : new Map<string, How>();
    for (const other of before.keys()) {
      if (after.has(other)) continue;
      this.tell(other, endpoint, null);
      if (mine) this.tell(endpoint, other, null);
    }
    for (const [other, how] of after) {
      const p = this.held.get(other) as Held;
      this.tell(other, endpoint, { card: (mine as Held).card, how });
      if (before.get(other) !== how) this.tell(endpoint, other, { card: p.card, how });
    }
  }

  /** Puts a change about `about` in `viewer`'s list of what it is to be told, if it is told changes, and wakes its lists. */
  private tell(viewer: string, about: string, peer: NearPeerOut | null): void {
    const v = this.viewers.get(viewer);
    if (v) {
      v.pending.delete(about);
      v.pending.set(about, { at: ++this.clock, peer });
    }
    this.wake(viewer);
  }

  /** `me`'s list told over from the start: everything it sees now. */
  private restart(me: string, mine: Held): Viewer {
    const v: Viewer = { epoch: randomBytes(6).toString("hex"), pending: new Map() };
    this.viewers.set(me, v);
    for (const [endpoint, how] of this.view(me, mine)) {
      v.pending.set(endpoint, { at: ++this.clock, peer: { card: (this.held.get(endpoint) as Held).card, how } });
    }
    return v;
  }
}
