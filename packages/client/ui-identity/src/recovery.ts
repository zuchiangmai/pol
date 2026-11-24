// The recovery key (the did:zu rotation key, zumind 0033): how it is written
// for the person, checked when they say they saved it, kept from being lost
// at sign-out, and used to come back on a new or wiped device.
//
// Coming back follows specs/did-zu.md "Key Rotation & Account Recovery": the
// latest operation in the directory's checked log is updated, signed with the
// rotation key, to name a new Zu signing key made on this device. The other
// Zu keys are dropped, so a lost device signs nothing more; the person's other
// devices are linked again from this one. The rotation keys stay as they were.

import { domain } from "@pol/locale/words";
import {
  type AuditEntry,
  base64urlDecode,
  base64urlEncode,
  checkLog,
  normalizeOperation,
  type PlcOperation,
  publicKeyOf,
  randomSecretKey,
  rotationKey,
  toMultikey,
  updateOperation,
} from "@pol/zu";
import type { Held } from "./keys.ts";

const tId = domain("pol-identity");
const tKernel = domain("kernel");

export type Rotation = NonNullable<Held["rotation"]>;

/** V0.2's sentence (its source words; said in the person's words): the key exists only on this device, so leaving it would lose the identity. */
export const NOT_SAVED = "本机未保存恢复密钥，请勿从本机退出";
/** V0.2's sentence for a key that does not belong. */
export const NO_MATCH = "恢复密钥不匹配";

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
    rotationKey(curve, secret); // throws for bytes that are not a key on the curve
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

/** Signing out takes the device's copy of the key with it: it is filled back first, within this long before. */
export const CHECK_FRESH = 10 * 60_000;
/** Said when the key is kept here, saved, and has not been filled back just now. */
export const CHECK_FIRST = "退出前请先核对一次恢复密钥：退出后本机不再留着它";

const DAY = 86_400_000;
/**
 * Signal's VerifyBackupKeyReminderSchedule (Signal-Android, "1 reminder within 14 days of creation, every 6 months
 * after that; allow snooze only once, for a week"), which is V0.2's rhythm too (save-remind.tsx, #492).
 */
export const FIRST_CHECK = 14 * DAY;
export const CHECK_EVERY = 183 * DAY;
export const LATER = 7 * DAY;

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
 * Why this device must not sign out now; undefined when it may. While the key is only here, V0.2's sentence; while
 * it is kept here too, signing out drops this copy, so the person fills it back first (within CHECK_FRESH).
 */
export function signOutRefusal(held: Pick<Held, "rotation" | "saved" | "checked">, now = Date.now()): string | undefined {
  if (!held.rotation) return undefined;
  if (held.saved === undefined) return tKernel(NOT_SAVED);
  return held.checked !== undefined && now - held.checked <= CHECK_FRESH ? undefined : tId(CHECK_FIRST);
}

/**
 * Signs out: the keys leave this device. Refused, with V0.2's sentence, while
 * the recovery key is still only here, and until it is filled back while a
 * copy is kept here: the refusal is made here, in the step that forgets, not
 * by a hidden button.
 */
export async function signOut(
  held: Pick<Held, "rotation" | "saved" | "checked">,
  forget: () => Promise<void>,
  now = Date.now(),
): Promise<string | undefined> {
  const why = signOutRefusal(held, now);
  if (why !== undefined) return why;
  await forget();
  return undefined;
}

/** The operation in force: the last one the directory has not nullified. */
export function latestOperation(log: readonly AuditEntry[]): PlcOperation {
  const entry = [...log].reverse().find((e) => !e.nullified);
  if (!entry) throw new Error(tId("目录里没有这个身份"));
  const op = normalizeOperation(entry.operation as PlcOperation);
  if (op.type !== "plc_operation") throw new Error(tId("这个身份已经停用"));
  return op as PlcOperation;
}

export interface RecoverEnv {
  /** The DID's audit log from the directory. */
  log(did: string): Promise<AuditEntry[]>;
  submit(did: string, op: PlcOperation): Promise<void>;
  /** A new Zu signing key for this device; random unless a test gives one. */
  newSecret?: () => Uint8Array;
}

/** Comes back as `did` with its recovery key: a new signing key for this device, rotated in. */
export async function recover(did: string, key: Rotation, env: RecoverEnv): Promise<Held> {
  const log = await env.log(did);
  const check = checkLog(did, log);
  if (!check.ok) throw new Error(tId("目录里这个身份的记录核对不上（{why}）", { why: check.why }));
  const latest = latestOperation(log);
  const signer = rotationKey(key.curve, key.secret);
  if (!latest.rotationKeys.includes(signer.didKey)) throw new Error(tKernel(NO_MATCH));

  const secret = (env.newSecret ?? randomSecretKey)();
  const op = await updateOperation(latest, { zuKeys: [toMultikey(publicKeyOf(secret))] }, signer);
  await env.submit(did, op);
  // The person holds the recovery key already: it is not kept on this device.
  return { did, secret };
}

/** What a 恢复单's QR code holds: the identity and its recovery key, so that one picture is enough to come back. */
export const SHEET_PREFIX = "zu-recovery:";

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
