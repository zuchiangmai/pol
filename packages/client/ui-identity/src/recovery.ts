import { planSigningKeyAddition } from "@pol/app-kit/recovery";
import { domain } from "@pol/locale/words";
import {
  type AuditEntry,
  base64urlDecode,
  base64urlEncode,
  checkLog,
  deriveInitialVault,
  deriveRecoveryAgeIdentity,
  normalizeOperation,
  type PlcOperation,
  publicKeyOf,
  randomSecretKey,
  rotationKey,
  signOperation,
} from "@pol/zu";
import type { Held } from "./keys.ts";

const tId = domain("pol-identity");
const tKernel = domain("kernel");

export type Rotation = NonNullable<Held["rotation"]>;

export const NOT_SAVED = "The recovery key isn’t saved on this device. Don’t sign out of this device.";
export const NO_MATCH = "The recovery key doesn’t match.";

export function recoveryText(rotation: Rotation): string {
  return `${rotation.curve}:${base64urlEncode(rotation.secret)}`;
}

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

export function typedBack(typed: string, rotation: Rotation): boolean {
  return typed.replace(/\s+/g, "") === recoveryText(rotation);
}

const DAY = 86_400_000;
const FIRST_CHECK = 14 * DAY;
const CHECK_EVERY = 183 * DAY;
const LATER = 7 * DAY;

export function nextCheck(held: Pick<Held, "rotation" | "saved" | "checked" | "later">): number | undefined {
  if (!held.rotation || held.saved === undefined) return undefined;
  const last = held.checked ?? held.saved;
  const due = last + (last > held.saved ? CHECK_EVERY : FIRST_CHECK);
  return held.later === undefined ? due : Math.max(due, held.later + LATER);
}

export function removeRefusal(held: Pick<Held, "rotation" | "saved">): string | undefined {
  if (held.rotation && held.saved === undefined) return tKernel(NOT_SAVED);
  return undefined;
}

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

function currentOperation(log: readonly AuditEntry[]) {
  const entry = log.findLast((e) => !e.nullified);
  if (!entry) throw new Error(tId("The directory doesn’t have this identity"));
  const op = normalizeOperation(entry.operation as PlcOperation);
  if (op.type !== "plc_operation") throw new Error(tId("This identity has been deactivated"));
  return { op, cid: entry.cid };
}

export function latestOperation(log: readonly AuditEntry[]): PlcOperation {
  return currentOperation(log).op;
}

export interface RecoverEnv {
  log(did: string): Promise<AuditEntry[]>;
  submit(did: string, op: PlcOperation): Promise<void>;
  newSecret?: () => Uint8Array;
}

export async function recover(did: string, key: Rotation, env: RecoverEnv): Promise<Held> {
  const log = (await env.log(did)).filter((entry) => entry.did === did);
  const check = checkLog(did, log);
  if (!check.ok) throw new Error(tId("The directory’s records for this identity don’t match ({why})", { why: check.why }));
  const { op: latest, cid } = currentOperation(log);
  const signer = rotationKey(key.curve, key.secret);
  if (!latest.rotationKeys.includes(signer.didKey)) throw new Error(tKernel(NO_MATCH));

  const secret = (env.newSecret ?? randomSecretKey)();
  const addition = planSigningKeyAddition(latest.verificationMethods, publicKeyOf(secret));
  if (addition.kind === "conflict") {
    throw new Error(tId("The directory’s records for this identity don’t match ({why})", { why: addition.name }));
  }
  if (addition.kind === "append") {
    const op = await signOperation({ ...latest, verificationMethods: addition.methods, prev: cid }, signer);
    await env.submit(did, op);
  }
  const vault = await deriveInitialVault(did, key.secret);
  const recoveryAge = deriveRecoveryAgeIdentity(did, key.secret);
  return { did, secret, vault, recoveryAge };
}

const SHEET_PREFIX = "zu-recovery:";

export function sheetText(did: string, key: string): string {
  return `${SHEET_PREFIX}${did}#${key.replace(/\s+/g, "")}`;
}

export function readSheet(text: string): { readonly did: string; readonly key: string } | undefined {
  const m = /^zu-recovery:(did:[a-z0-9]+:[^#\s]+)#(\S+)$/.exec(text.trim());
  if (!m || !readRecoveryKey(m[2] as string)) return undefined;
  return { did: m[1] as string, key: m[2] as string };
}
