import type { HeldRecord } from "@pol/device";
import { decode, type PlcOperation } from "@pol/zu";
import { continueAs, type OldIdentity, zuPubOf } from "./identity.ts";
import { FROM_TYPE } from "./records.ts";

export { zuPubOf };

export interface Held {
  did: string;
  secret: Uint8Array;
  rotation?: { curve: "p256" | "k256"; secret: Uint8Array };
}

export interface Found {
  readonly verified: readonly HeldRecord[];
  readonly reached: boolean;
  readonly claims: readonly string[];
  readonly linked?: { readonly did: string; readonly key?: string };
}

export type Choice =
  | { readonly kind: "same"; readonly did: string }
  | { readonly kind: "new" }
  | { readonly kind: "taken"; readonly did: string }
  | { readonly kind: "wait"; readonly why: "offline" | "unchecked" };

function linksOf(verified: readonly HeldRecord[], oldId: string, pub: string): HeldRecord[] {
  return verified.filter((r) => r.header.type === FROM_TYPE && r.header.key === oldId && r.header.pub === pub);
}

export function choose(oldId: string, pub: string, found: Found): Choice {
  const mine = linksOf(found.verified, oldId, pub).sort(
    (a, b) => Number(BigInt(a.header.at) - BigInt(b.header.at)) || a.cid.compare(b.cid),
  );
  const linked = found.reached ? found.linked : undefined;
  const byThisKey = (did: string): boolean => found.claims.includes(did) || mine.some((r) => r.header.by === did);
  if (linked && (linked.key === undefined ? !byThisKey(linked.did) : linked.key !== pub)) return { kind: "taken", did: linked.did };
  const first = (linked && mine.find((r) => r.header.by === linked.did)) ?? mine[0];
  if (first) return { kind: "same", did: first.header.by };
  if (!found.reached) return { kind: "wait", why: "offline" };
  if (found.claims.length > 0 || linked) return { kind: "wait", why: "unchecked" };
  return { kind: "new" };
}

const isMap = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Uint8Array);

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

export interface CarryResult {
  readonly written: number;
  readonly same: number;
  readonly waiting: number;
  readonly refused?: string;
}

export interface IdentitySide {
  submit(did: string, op: PlcOperation): Promise<void>;
  isCurrentKey(did: string, pub: string): Promise<boolean>;
  keep(held: Held): Promise<void>;
}

export interface ContinueEnv extends IdentitySide {
  find(oldId: string, pub: string): Promise<Found>;
  carry(old: OldIdentity): Promise<CarryResult>;
}

export type Settled =
  | { readonly state: "wait"; readonly why: "offline" | "unchecked" }
  | { readonly state: "moved"; readonly did: string }
  | { readonly state: "taken"; readonly did: string }
  | { readonly state: "kept"; readonly did: string; readonly made: boolean };

export type Outcome =
  | Exclude<Settled, { readonly state: "kept" }>
  | {
      readonly state: "done";
      readonly did: string;
      readonly made: boolean;
      readonly carried?: CarryResult;
      readonly carryError?: string;
      readonly needsName?: boolean;
    };

export async function settle(old: OldIdentity, env: IdentitySide & Pick<ContinueEnv, "find">): Promise<Settled> {
  const pub = await zuPubOf(old);
  const found = await env.find(old.id, pub);
  const choice = choose(old.id, pub, found);
  if (choice.kind === "wait") return { state: "wait", why: choice.why };
  if (choice.kind === "taken") return { state: "taken", did: choice.did };
  let held: Held;
  if (choice.kind === "same") {
    const c = await continueAs(
      old,
      found.verified.filter((r) => r.header.by === choice.did),
    );
    if (!(await env.isCurrentKey(c.did, pub))) return { state: "moved", did: c.did };
    held = { did: c.did, secret: c.secret };
  } else {
    const c = await continueAs(old);
    if (!c.genesis || !c.rotation) throw new Error("a new identity came without its genesis");
    await env.submit(c.did, c.genesis);
    held = { did: c.did, secret: c.secret, rotation: { curve: c.rotation.curve, secret: c.rotation.secret } };
  }
  await env.keep(held);
  return { state: "kept", did: held.did, made: choice.kind === "new" };
}

export type OldResolution =
  | { readonly state: "restore"; readonly did: string; readonly secret: Uint8Array }
  | { readonly state: "upgraded"; readonly did: string }
  | { readonly state: "unupgraded" }
  | { readonly state: "unknown" };

export async function resolveOld(old: OldIdentity, env: Pick<ContinueEnv, "find" | "isCurrentKey">): Promise<OldResolution> {
  const pub = await zuPubOf(old);
  const found = await env.find(old.id, pub);
  const choice = choose(old.id, pub, found);
  if (choice.kind === "wait") return { state: "unknown" };
  if (choice.kind === "taken") return { state: "upgraded", did: choice.did };
  if (choice.kind === "new") return { state: "unupgraded" };
  const c = await continueAs(
    old,
    found.verified.filter((r) => r.header.by === choice.did),
  );
  if (await env.isCurrentKey(c.did, pub)) return { state: "restore", did: c.did, secret: c.secret };
  return { state: "upgraded", did: c.did };
}

export async function continueOld(old: OldIdentity, env: ContinueEnv): Promise<Outcome> {
  const settled = await settle(old, env);
  if (settled.state !== "kept") return settled;
  const { did, made } = settled;
  try {
    return { state: "done", did, made, carried: await env.carry(old) };
  } catch (err) {
    return { state: "done", did, made, carryError: err instanceof Error ? err.message : String(err) };
  }
}
