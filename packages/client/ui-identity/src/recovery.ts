import { domain } from "@pol/locale/words";
import {
  type AuditEntry,
  base64urlDecode,
  base64urlEncode,
  checkLog,
  deriveInitialVault,
  deriveRecoveryAgeIdentity,
  fromMultikey,
  normalizeOperation,
  type PlcOperation,
  publicKeyOf,
  randomSecretKey,
  rotationKey,
  toMultikey,
  updateOperation,
  ZU_FRAGMENT,
} from "@pol/zu";
import type { Held } from "./keys.ts";

const tId = domain("pol-identity");
const tKernel = domain("kernel");

export type Rotation = NonNullable<Held["rotation"]>;

/** V0.2's sentence (its source words; said in the person's words): the key exists only on this device, so leaving it would lose the identity. */
export const NOT_SAVED = "The recovery key isn’t saved on this device. Don’t sign out of this device.";
/** V0.2's sentence for a key that does not belong. */
export const NO_MATCH = "The recovery key doesn’t match.";

/** The recovery key as the person saves it: the curve, a colon, the 32 secret bytes in base64url. */
export function recoveryText(rotation: Rotation): string {
  return `${rotation.curve}:${base64urlEncode(rotation.secret)}`;
}

/** Reads a recovery key the person typed or pasted (spaces and line breaks ignored); undefined when it is not one. */
export function readRecoveryKey(text: string): Rotation | undefined {
  const m = /^(p256|k256):([A-Za-z0-9_-]{43})$/.exec(text.replace(/\s+/g, ""));
  if (!m) return undefined;
  try {
    const secret = base64urlDecode(m[2] as string);
    if (secret.length !== 32) return undefined;
    const curve = m[1] as Rotation["curve"];
    rotationKey(curve, secret);
    return { curve, secret };
  } catch {
    return undefined;
  }
}

/**
 * Whether what the person typed or pasted back is the key this device holds:
 * the whole key as it was shown, spaces and line breaks ignored. A part of it
 * does not confirm (owner 2026-11-20).
 */
export function typedBack(typed: string, rotation: Rotation): boolean {
  return typed.replace(/\s+/g, "") === recoveryText(rotation);
}

const DAY = 86_400_000;
const FIRST_CHECK = 14 * DAY;
const CHECK_EVERY = 183 * DAY;
const LATER = 7 * DAY;

/**
 * When the person is next asked to fill the kept key back, to show it is still where they saved it (owner
 * 2026-11-21: people forget it): two weeks after it was first filled back, then half a year after each time, and
 * never sooner than a week after 稍后. Undefined when this device does not keep it, or it is not saved yet.
 */
export function nextCheck(held: Pick<Held, "rotation" | "saved" | "checked" | "later">): number | undefined {
  if (!held.rotation || held.saved === undefined) return undefined;
  const last = held.checked ?? held.saved;
  const due = last + (last > held.saved ? CHECK_EVERY : FIRST_CHECK);
  return held.later === undefined ? due : Math.max(due, held.later + LATER);
}

/**
 * Why removing this account from this device is warned against unless forced: only when this device holds the only
 * copy of an unsaved recovery key. Accounts whose recovery key was saved already (or lives elsewhere) never ask for
 * the recovery key again on removal; ordinary sign-out keeps the account in the keyring and never refuses.
 */
export function removeRefusal(held: Pick<Held, "rotation" | "saved">): string | undefined {
  if (held.rotation && held.saved === undefined) return tKernel(NOT_SAVED);
  return undefined;
}

/**
 * Permanently removes an account's keys from this device. Refused while the recovery key is unsaved unless `force`
 * explicitly abandons the unsaved identity; never asks to re-enter a saved recovery key.
 */
export async function removeFromDevice(
  held: Pick<Held, "rotation" | "saved">,
  forget: () => Promise<void>,
  force = false,
): Promise<string | undefined> {
  if (!force) {
    const why = removeRefusal(held);
    if (why !== undefined) return why;
  }
  await forget();
  return undefined;
}

/** The operation in force: the last one the directory has not nullified. */
export function latestOperation(log: readonly AuditEntry[]): PlcOperation {
  const entry = [...log].reverse().find((e) => !e.nullified);
  if (!entry) throw new Error(tId("The directory doesn’t have this identity"));
  const op = normalizeOperation(entry.operation as PlcOperation);
  if (op.type !== "plc_operation") throw new Error(tId("This identity has been deactivated"));
  return op as PlcOperation;
}

export interface RecoverEnv {
  /** The DID's audit log from the directory. */
  log(did: string): Promise<AuditEntry[]>;
  submit(did: string, op: PlcOperation): Promise<void>;
  /** A new Zu signing key for this device; random unless a test gives one. */
  newSecret?: () => Uint8Array;
}

const MAX_VERIFICATION_METHODS = 10;

function validEd25519Multikey(didKey: string): string | undefined {
  if (!didKey.startsWith("did:key:")) return undefined;
  const mk = didKey.slice("did:key:".length);
  try {
    fromMultikey(mk);
    return mk;
  } catch {
    return undefined;
  }
}

function appendedZuKeys(latest: PlcOperation, nextMultikey: string): string[] {
  const existing: string[] = [];
  let nonZuCount = 0;
  for (const [name, value] of Object.entries(latest.verificationMethods)) {
    if (!ZU_FRAGMENT.test(name)) {
      nonZuCount += 1;
      continue;
    }
    const mk = validEd25519Multikey(value);
    if (mk && mk !== nextMultikey && !existing.includes(mk)) existing.push(mk);
  }
  const maxExisting = Math.max(0, MAX_VERIFICATION_METHODS - 1 - nonZuCount);
  const kept = existing.length > maxExisting ? existing.slice(existing.length - maxExisting) : existing;
  return [...kept, nextMultikey];
}

/** Signs in as `did` with its recovery key by appending a new signing key for this device. */
export async function recover(did: string, key: Rotation, env: RecoverEnv): Promise<Held> {
  const log = await env.log(did);
  const check = checkLog(did, log);
  if (!check.ok) throw new Error(tId("The directory’s records for this identity don’t match ({why})", { why: check.why }));
  const latest = latestOperation(log);
  const signer = rotationKey(key.curve, key.secret);
  if (!latest.rotationKeys.includes(signer.didKey)) throw new Error(tKernel(NO_MATCH));

  const secret = (env.newSecret ?? randomSecretKey)();
  const nextMultikey = toMultikey(publicKeyOf(secret));
  const alreadyPresent = Object.values(latest.verificationMethods).includes(`did:key:${nextMultikey}`);
  if (!alreadyPresent) {
    const op = await updateOperation(latest, { zuKeys: appendedZuKeys(latest, nextMultikey) }, signer);
    await env.submit(did, op);
  }
  const vault = await deriveInitialVault(did, key.secret);
  const recoveryAge = deriveRecoveryAgeIdentity(did, key.secret);
  return { did, secret, vault, recoveryAge };
}

const SHEET_PREFIX = "zu-recovery:";

/** The text of a 恢复单's QR code: zu-recovery:<DID>#<recovery key as written>. */
export function sheetText(did: string, key: string): string {
  return `${SHEET_PREFIX}${did}#${key.replace(/\s+/g, "")}`;
}

/** A 恢复单's QR code read back: its DID and recovery key; undefined when the text is not one. */
export function readSheet(text: string): { readonly did: string; readonly key: string } | undefined {
  const m = /^zu-recovery:(did:[a-z0-9]+:[^#\s]+)#(\S+)$/.exec(text.trim());
  if (!m || !readRecoveryKey(m[2] as string)) return undefined;
  return { did: m[1] as string, key: m[2] as string };
}
