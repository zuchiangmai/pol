// Continuing as the person V0.2 knew (packages/upgrade README.md "设备一面"):
// one V0.2 identity is one did:zu, on every device and every origin it is
// opened on. Before a new did:zu is made, the city is asked whether this old
// identity already continues somewhere with this same key (a v02/from it
// signed). The answer decides:
//
//   - a checked v02/from with this key: that DID is taken again (continueAs),
//     after the directory confirms the key still signs for it;
//   - the city answers and has none: a new did:zu, its genesis given to the
//     directory before anything is kept, as the README says is safe for now;
//   - the city cannot be reached, or names one this device could not check
//     yet: nothing is made. Two devices offline would otherwise make two
//     people of one; the page says it will look again with the network.
//
// Then the old key and the DID name each other (`upgrade.link`) and the
// person's own V0.2 records are signed again under the DID (`carryOver`).

import type { HeldRecord } from "@pol/device";
import { FROM_TYPE } from "@pol/upgrade";
import { continueAs, keysOf, type OldIdentity } from "@pol/upgrade/device";
import { decode, type PlcOperation, secretKeySigner } from "@pol/zu";
import type { Held } from "../keys.ts";

/** What the city and this device know about where an old identity went. */
export interface Found {
  /** v02/from records held here, each checked against its signer's keys when it arrived. */
  readonly verified: readonly HeldRecord[];
  /** The city's host answered the question just now. */
  readonly reached: boolean;
  /** The DIDs the host's answer names as continuing this identity with this key, checked or not. */
  readonly claims: readonly string[];
}

export type Choice =
  | { readonly kind: "same"; readonly did: string }
  | { readonly kind: "new" }
  | { readonly kind: "wait"; readonly why: "offline" | "unchecked" };

/** The checked v02/from records that continue `oldId` with the Zu key `pub`. */
function linksOf(verified: readonly HeldRecord[], oldId: string, pub: string): HeldRecord[] {
  return verified.filter((r) => r.header.type === FROM_TYPE && r.header.key === oldId && r.header.pub === pub);
}

/** Which did:zu an old identity continues as, or why that cannot be said now. */
export function choose(oldId: string, pub: string, found: Found): Choice {
  const mine = linksOf(found.verified, oldId, pub).sort(
    (a, b) => Number(BigInt(a.header.at) - BigInt(b.header.at)) || a.cid.compare(b.cid),
  );
  const first = mine[0];
  if (first) return { kind: "same", did: first.header.by };
  if (!found.reached) return { kind: "wait", why: "offline" };
  if (found.claims.length > 0) return { kind: "wait", why: "unchecked" };
  return { kind: "new" };
}

const isMap = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Uint8Array);

/**
 * Reads one page of the host's answer to `GET /.well-known/zu-recs?to=<city>&type=v02/from`
 * (specs/query.md): the signers of the headers that continue `oldId` with `pub`, and the
 * cursor of the next page. Nothing here is checked; it only says whether there is one to wait for.
 */
export function claimsOf(answer: Uint8Array, oldId: string, pub: string): { claims: string[]; next: string | undefined } {
  const value: unknown = decode(answer);
  if (!isMap(value) || !Array.isArray(value.recs)) throw new Error("the answer to a query is not a map with `recs`");
  const claims: string[] = [];
  for (const h of value.recs) {
    if (!isMap(h) || h.type !== FROM_TYPE || h.key !== oldId || h.pub !== pub || typeof h.by !== "string") continue;
    if (!claims.includes(h.by)) claims.push(h.by);
  }
  return { claims, next: typeof value.next === "string" ? value.next : undefined };
}

/** What carrying the person's V0.2 records over did. */
export interface CarryResult {
  readonly written: number;
  readonly same: number;
  /** Records that wait for someone else to upgrade (an event's host, a comment's item's author). */
  readonly waiting: number;
  /** Why the city does not take this device's key as the old identity's (packages/upgrade LinkRefusal): nothing was signed again. */
  readonly refused?: string;
}

/** What the page needs to continue as an old identity. */
export interface ContinueEnv {
  find(oldId: string, pub: string): Promise<Found>;
  /** Gives a genesis to the directory; throws when it is not taken. */
  submit(did: string, op: PlcOperation): Promise<void>;
  /** Whether `pub` is a Zu signing key in the DID's current document, as the directory says. */
  isCurrentKey(did: string, pub: string): Promise<boolean>;
  /** Keeps the keys on this device and unlocks them for the kernel. */
  keep(held: Held): Promise<void>;
  /** Links the old identity and the DID, and signs the person's V0.2 records again. */
  carry(old: OldIdentity): Promise<CarryResult>;
}

export type Outcome =
  | { readonly state: "wait"; readonly why: "offline" | "unchecked" }
  /** The DID this identity went to no longer has this key: another device rotated it. */
  | { readonly state: "moved"; readonly did: string }
  | {
      readonly state: "done";
      readonly did: string;
      /** A new did:zu was made here (and its recovery key is now on this device, to be saved). */
      readonly made: boolean;
      readonly carried?: CarryResult;
      /** Why the records were not carried over this time; the identity is kept all the same. */
      readonly carryError?: string;
    };

/** The Zu key an old identity signs with in its did:zu. */
export async function zuPubOf(old: OldIdentity): Promise<string> {
  return secretKeySigner((await keysOf(old)).zuSeed).pub;
}

/** Continues as `old` on this device (the module comment says how). */
export async function continueOld(old: OldIdentity, env: ContinueEnv): Promise<Outcome> {
  const pub = await zuPubOf(old);
  const found = await env.find(old.id, pub);
  const choice = choose(old.id, pub, found);
  if (choice.kind === "wait") return { state: "wait", why: choice.why };
  let held: Held;
  if (choice.kind === "same") {
    const c = await continueAs(old, found.verified);
    if (!(await env.isCurrentKey(c.did, pub))) return { state: "moved", did: c.did };
    held = { did: c.did, secret: c.secret };
  } else {
    const c = await continueAs(old);
    if (!c.genesis || !c.rotation) throw new Error("a new identity came without its genesis");
    // The directory takes the genesis before the keys are kept: a DID the directory does not know signs nothing the host keeps.
    await env.submit(c.did, c.genesis);
    held = { did: c.did, secret: c.secret, rotation: { curve: c.rotation.curve, secret: c.rotation.secret } };
  }
  await env.keep(held);
  try {
    return { state: "done", did: held.did, made: choice.kind === "new", carried: await env.carry(old) };
  } catch (err) {
    return { state: "done", did: held.did, made: choice.kind === "new", carryError: err instanceof Error ? err.message : String(err) };
  }
}
