/* pol: LAN sync signalling (the health repo's docs/lan-sync.md §4, §5), ported from the desktop app's
   health-proto/src/lan.rs (health bcd4938): the day's key and rendezvous id from the AMK, sealed messages, the checks
   on receipt, and keeping only host candidates of private addresses in an SDP. Pure apart from WebCrypto: the time,
   random bytes and the messages are handed in. */

import { b64url, unb64url } from "../../sig.ts";

const SALT = new TextEncoder().encode("health-amk-v1");
/** A message is accepted within this much of the local clock (§5.3) */
export const MAX_AGE_MS = 120_000;
/** Message ids are remembered this long, so a replay is ignored */
export const SEEN_MS = 600_000;
/** Largest sealed message (decoded) the relay carries */
export const MAX_CT = 8 * 1024;
const DAY_MS = 86_400_000;
const enc = new TextEncoder();

/** RFC 4648 base32, upper case, no padding */
export function base32(b: Uint8Array): string {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let out = "";
  let acc = 0;
  let bits = 0;
  for (const x of b) {
    acc = (acc << 8) | x;
    bits += 8;
    while (bits >= 5) {
      out += A[(acc >>> (bits - 5)) & 31];
      bits -= 5;
    }
    acc &= (1 << bits) - 1;
  }
  if (bits > 0) out += A[(acc << (5 - bits)) & 31];
  return out;
}

/** `YYYY-MM-DD` of a UTC time */
export function utcDay(ms: number): string {
  return new Date(Math.floor(ms / DAY_MS) * DAY_MS).toISOString().slice(0, 10);
}

/** The days whose rid this device polls and posts at `now` (§4): today, plus yesterday for 10 minutes after midnight
    and tomorrow for 2 minutes before it. The first is the one to post to */
export function daysAt(now: number): string[] {
  const out = [utcDay(now)];
  const into = ((now % DAY_MS) + DAY_MS) % DAY_MS;
  if (into < 10 * 60_000) out.push(utcDay(now - DAY_MS));
  if (into >= DAY_MS - 2 * 60_000) out.push(utcDay(now + DAY_MS));
  return out;
}

async function derive(amk: Uint8Array<ArrayBuffer>, info: string): Promise<Uint8Array<ArrayBuffer>> {
  const k = await crypto.subtle.importKey("raw", amk, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: SALT, info: enc.encode(info) }, k, 256));
}

/** One UTC day's signalling key and rendezvous id */
export interface Day {
  /** YYYY-MM-DD (UTC) */
  day: string;
  key: CryptoKey;
  /** 16 bytes, base32 lower case without padding (26 characters) */
  rid: string;
}

export async function dayOf(amk: Uint8Array, day: string): Promise<Day> {
  const a = new Uint8Array(amk);
  const raw = await derive(a, `lan-sync/key/v1/${day}`);
  const rid = base32((await derive(a, `lan-sync/rid/v1/${day}`)).subarray(0, 16)).toLowerCase();
  const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
  raw.fill(0);
  return { day, key, rid };
}

/** Seals a message JSON for this day's rid: base64url of nonce ‖ AES-256-GCM(json, aad = rid) */
export async function seal(d: Day, json: Uint8Array<ArrayBuffer>, nonce: Uint8Array<ArrayBuffer>): Promise<string> {
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, additionalData: enc.encode(d.rid) }, d.key, json));
  const out = new Uint8Array(12 + ct.length);
  out.set(nonce);
  out.set(ct, 12);
  return b64url(out);
}

export async function open(d: Day, ct: string): Promise<Uint8Array | null> {
  let raw: Uint8Array<ArrayBuffer>;
  try {
    if (!/^[A-Za-z0-9_-]*$/.test(ct)) return null;
    raw = unb64url(ct);
  } catch {
    return null;
  }
  if (raw.length < 12 + 16 || raw.length > MAX_CT) return null;
  try {
    return new Uint8Array(
      await crypto.subtle.decrypt({ name: "AES-GCM", iv: raw.subarray(0, 12), additionalData: enc.encode(d.rid) }, d.key, raw.subarray(12)),
    );
  } catch {
    return null;
  }
}

/** A signalling message (§5.2) */
export type Body =
  | { type: "hello"; name: string; proto: number[] }
  | { type: "offer"; to: string; sdp: string }
  | { type: "answer"; to: string; re: string; sdp: string };
export type Signal = { v: number; t: number; id: string; from: string } & Body;

/** Why a received message was ignored. `skew` repeated means this clock is off (§5.3) */
export type Ignored = "undecryptable" | "malformed" | "skew" | "replay" | "mine" | "not_for_me" | "unknown_offer";

const DEVICE = /^[0-9a-f]{32}$/;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

function readSignal(bytes: Uint8Array): Signal | null {
  try {
    const v = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
    if (!isObj(v) || !Number.isSafeInteger(v.v) || !Number.isSafeInteger(v.t) || typeof v.id !== "string" || typeof v.from !== "string")
      return null;
    const head = { v: v.v as number, t: v.t as number, id: v.id, from: v.from };
    if (v.type === "hello") {
      const name = v.name ?? "";
      const proto = v.proto ?? [];
      if (typeof name !== "string" || !Array.isArray(proto) || !proto.every((p) => Number.isSafeInteger(p) && p >= 0)) return null;
      return { ...head, type: "hello", name, proto: proto as number[] };
    }
    if (v.type === "offer" && typeof v.to === "string" && typeof v.sdp === "string")
      return { ...head, type: "offer", to: v.to, sdp: v.sdp };
    if (v.type === "answer" && typeof v.to === "string" && typeof v.re === "string" && typeof v.sdp === "string")
      return { ...head, type: "answer", to: v.to, re: v.re, sdp: v.sdp };
    return null;
  } catch {
    return null;
  }
}

/** The receiving side's memory: ids seen in the last 10 minutes and the offers this device sent. Owned by the LAN
    loop that uses it */
export class Inbox {
  private seen = new Map<string, number>();
  private offers = new Map<string, { to: string; at: number }>();

  /** Remembers an offer this device sent to `to`, so its answer is recognised */
  sentOffer(id: string, to: string, now: number): void {
    this.offers.set(id, { to, at: now });
  }

  /** Checks a sealed item from any of `days` (§5.3). `me` is this device's id */
  async receive(days: readonly Day[], ct: string, me: string, now: number): Promise<Signal | Ignored> {
    for (const [k, t] of this.seen) if (now - t >= SEEN_MS) this.seen.delete(k);
    for (const [k, o] of this.offers) if (now - o.at >= SEEN_MS) this.offers.delete(k);
    let plain: Uint8Array | null = null;
    for (const d of days) {
      plain = await open(d, ct);
      if (plain) break;
    }
    if (!plain) return "undecryptable";
    const s = readSignal(plain);
    if (!s || s.v !== 1 || !DEVICE.test(s.from) || !s.id || s.id.length > 64) return "malformed";
    if (Math.abs(now - s.t) > MAX_AGE_MS) return "skew";
    if (this.seen.has(s.id)) return "replay";
    if (s.from === me) return "mine";
    if ((s.type === "offer" || s.type === "answer") && s.to !== me) return "not_for_me";
    if (s.type === "answer" && this.offers.get(s.re)?.to !== s.from) return "unknown_offer";
    this.seen.set(s.id, now);
    return s;
  }
}

/** Seals a signal from `from` for the day, with a fresh id and nonce: the item to post, and the id */
export async function sealSignal(
  d: Day,
  from: string,
  body: Body,
  now: number,
  random: (n: number) => Uint8Array<ArrayBuffer>,
): Promise<{ ct: string; id: string }> {
  const id = b64url(random(16));
  const s: Signal = { v: 1, t: now, id, from, ...body };
  return { ct: await seal(d, enc.encode(JSON.stringify(s)), random(12)), id };
}

function ipv4(a: string): number[] | null {
  const p = a.split(".");
  if (p.length !== 4 || !p.every((x) => /^(0|[1-9][0-9]{0,2})$/.test(x) && Number(x) <= 255)) return null;
  return p.map(Number);
}

/** An address the data may travel to (§5.3, §5.4): private (RFC 1918, 169.254/16, fe80::/10, fc00::/7) or loopback */
export function privateAddress(addr: string): boolean {
  const v4 = ipv4(addr);
  if (v4) {
    const [a, b] = v4 as [number, number];
    return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || a === 127;
  }
  if (!/^[0-9a-fA-F:]+$/.test(addr) || !addr.includes(":")) return false;
  const l = addr.toLowerCase();
  if (l === "::1") return true;
  const first = l.startsWith("::") ? 0 : Number.parseInt(l.split(":")[0] as string, 16);
  return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80;
}

/** The SDP with only host candidates on private addresses or mDNS `.local` names (§5.3). Line endings are kept */
export function hostOnly(sdp: string): string {
  return (sdp.match(/[^\n]*\n|[^\n]+$/g) ?? [])
    .filter((l) => {
      const t = l.trimEnd();
      if (!t.startsWith("a=candidate:")) return true;
      const f = t.slice("a=candidate:".length).split(/\s+/).filter(Boolean);
      const i = f.indexOf("typ");
      const typ = i >= 0 ? f[i + 1] : undefined;
      const addr = f[4] ?? "";
      return typ === "host" && (addr.endsWith(".local") || privateAddress(addr));
    })
    .join("");
}
