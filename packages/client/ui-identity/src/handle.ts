// The person's handle in this city, claimed in their DID document (owner
// 2026-11-21: 「我建议做法1」, the readable identity the Zu protocol gives).
// specs/map.md: a handle is a hostname, <name>.<city's domain> when the city
// issues handles (garden's `domain`); the DID claims it as zu://<handle> in
// alsoKnownAs, the first one being the one shown, and the city's host
// confirms it at https://<handle>/.well-known/zu-did. The host keeps its side
// when the name is kept (packages/garden host.ts); this is the person's side.
//
// Only the device that keeps the recovery key can claim it: an operation on
// the directory's log is signed with the rotation key (specs/did-zu.md). It
// claims it when the name is taken, and again whenever it finds the document
// naming another handle of this city first (the name changed) or none.
// Handles of other cities stay, after this one.

import { type AuditEntry, checkLog, type PlcOperation, rotationKey, updateOperation } from "@pol/zu";
import type { Held } from "./keys.ts";
import { latestOperation } from "./recovery.ts";

export interface ClaimEnv {
  readonly load: () => Promise<Held | undefined>;
  /** The handle this city issued for the person's name; undefined when it issues none or they have no name. */
  readonly handle: () => Promise<string | undefined>;
  readonly log: (did: string) => Promise<AuditEntry[]>;
  readonly submit: (did: string, op: PlcOperation) => Promise<void>;
  /**
   * The primary handle of the DID as the device's resolver last read it, so that a handle already claimed costs no
   * read of the whole log; undefined when it cannot say.
   */
  readonly primary?: (did: string) => Promise<string | undefined>;
}

/** What claiming came to: written, already so, nothing to claim, or no recovery key here to sign with. */
export type Claimed = "claimed" | "same" | "none" | "no-key";

/** The alsoKnownAs with `handle` first: other handles under its domain (the old name) dropped, the rest kept after it. */
export function claimed(alsoKnownAs: readonly string[], handle: string): string[] {
  const uri = `zu://${handle}`;
  const domain = handle.slice(handle.indexOf(".") + 1);
  const ours = (aka: string): boolean => aka.startsWith("zu://") && aka.slice(5).endsWith(`.${domain}`);
  return [uri, ...alsoKnownAs.filter((aka) => aka !== uri && !ours(aka))];
}

/** Claims the person's handle in this city in their DID document, when this device can sign for it. */
export async function claimHandle(env: ClaimEnv): Promise<Claimed> {
  const held = await env.load();
  if (!held?.rotation) return "no-key";
  const handle = await env.handle();
  if (handle === undefined) return "none";
  if ((await env.primary?.(held.did).catch(() => undefined)) === handle) return "same";
  const log = await env.log(held.did);
  const check = checkLog(held.did, log);
  if (!check.ok) throw new Error(check.why);
  const latest = latestOperation(log);
  const first = latest.alsoKnownAs.find((aka) => aka.startsWith("zu://"));
  if (first === `zu://${handle}`) return "same";
  const signer = rotationKey(held.rotation.curve, held.rotation.secret);
  if (!latest.rotationKeys.includes(signer.didKey)) return "no-key";
  const op = await updateOperation(latest, { alsoKnownAs: claimed(latest.alsoKnownAs, handle) }, signer);
  await env.submit(held.did, op);
  return "claimed";
}
