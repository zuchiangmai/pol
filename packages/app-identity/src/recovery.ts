import { domain } from "@pol/locale/words";
import {
  type AuditEntry,
  base64urlDecode,
  base64urlEncode,
  checkLog,
  concat,
  decode,
  deriveInitialVault,
  deriveRecoveryAgeIdentity,
  fromMultikey,
  isValueMap,
  normalizeOperation,
  type PlcOperation,
  publicKeyOf,
  randomSecretKey,
  readLoginCode,
  rotationKey,
  sha256,
  toMultikey,
  updateOperation,
  utf8,
  ZU_FRAGMENT,
} from "@pol/zu";
import type { Held } from "./keys.ts";

const tId = domain("pol-identity");
const tKernel = domain("kernel");

export type Rotation = NonNullable<Held["rotation"]>;

const NOT_SAVED = "The recovery key isn’t saved on this device. Don’t sign out of this device.";
const NO_MATCH = "The recovery key doesn’t match.";
const CHECK_LABEL = utf8("pol-login-check-1");

export function recoveryText(rotation: Rotation): string {
  return `${rotation.curve}:${base64urlEncode(rotation.secret)}`;
}

export function readRecoveryKey(text: string): Rotation | undefined {
  const cleaned = text.trim();
  const sheetMatch = /^zu-recovery:did:[a-z0-9]+:[^#\s]+#(\S+)$/.exec(cleaned);
  const target = (sheetMatch ? (sheetMatch[1] ?? "") : cleaned).replace(/\s+/g, "");
  const m = /^(p256|k256):([A-Za-z0-9_-]{43})$/.exec(target);
  if (!m) return undefined;
  const curve = m[1] === "k256" ? "k256" : "p256";
  const encoded = m[2];
  if (!encoded) return undefined;
  try {
    const secret = base64urlDecode(encoded);
    if (secret.length !== 32) return undefined;
    rotationKey(curve, secret);
    return { curve, secret };
  } catch {
    return undefined;
  }
}

export function accountOf(account: string): string {
  const sheetMatch = /^zu-recovery:(did:[a-z0-9]+:[^#\s]+)#\S+$/.exec(account.trim());
  if (sheetMatch?.[1]) return sheetMatch[1];
  const did = /did:[a-z0-9]+:[A-Za-z0-9._:%-]+/.exec(account)?.[0];
  if (did) return did;
  return account
    .trim()
    .replace(/^zu:\/\//i, "")
    .replace(/^@/, "")
    .replace(/\/+$/, "")
    .toLowerCase();
}

export function removeRefusal(held: Pick<Held, "rotation" | "saved">): string | undefined {
  if (held.rotation && held.saved === undefined) return tKernel(NOT_SAVED);
  return undefined;
}

export function latestOperation(log: readonly AuditEntry[]): PlcOperation {
  const entry = [...log].reverse().find((e) => !e.nullified);
  if (!entry) throw new Error(tId("The directory doesn’t have this identity"));
  const op = normalizeOperation(entry.operation as PlcOperation);
  if (op.type !== "plc_operation") throw new Error(tId("This identity has been deactivated"));
  return op as PlcOperation;
}

export interface RecoverEnv {
  log(did: string): Promise<AuditEntry[]>;
  submit(did: string, op: PlcOperation): Promise<void>;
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

export async function recoverWithKey(did: string, key: Rotation, env: RecoverEnv): Promise<Held> {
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

export type ClaimHandleResult = "claimed" | "same" | "none" | "no-key";

export function claimedAlsoKnownAs(alsoKnownAs: readonly string[], handle: string): string[] {
  const uri = `zu://${handle}`;
  const domainPart = handle.slice(handle.indexOf(".") + 1);
  const ours = (aka: string): boolean => aka.startsWith("zu://") && aka.slice(5).endsWith(`.${domainPart}`);
  return [uri, ...alsoKnownAs.filter((aka) => aka !== uri && !ours(aka))];
}

export async function claimPlcHandle(env: {
  readonly load: () => Promise<Held | undefined>;
  readonly handle: () => Promise<string | undefined>;
  readonly log: (did: string) => Promise<AuditEntry[]>;
  readonly submit: (did: string, op: PlcOperation) => Promise<void>;
  readonly primary?: (did: string) => Promise<string | undefined>;
}): Promise<ClaimHandleResult> {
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
  const op = await updateOperation(latest, { alsoKnownAs: claimedAlsoKnownAs(latest.alsoKnownAs, handle) }, signer);
  await env.submit(held.did, op);
  return "claimed";
}

export function normalizeLoginCode(input: string): string | undefined {
  const trimmed = input.trim();
  try {
    readLoginCode(trimmed);
    return trimmed;
  } catch {}
  try {
    const u = new URL(trimmed);
    if (!/^\/link\/?$/.test(u.pathname)) return undefined;
    const room = u.searchParams.get("room") ?? "";
    const candidate = `${u.origin}/.well-known/zu-relay/${room}${u.hash}`;
    readLoginCode(candidate);
    return candidate;
  } catch {
    return undefined;
  }
}

export function checkNumber(codeKey: Uint8Array, epk: Uint8Array): string {
  const h = sha256(concat(CHECK_LABEL, codeKey, epk));
  const n = (((h[0] ?? 0) << 24) | ((h[1] ?? 0) << 16) | ((h[2] ?? 0) << 8) | (h[3] ?? 0)) >>> 0;
  return String(n % 1_000_000).padStart(6, "0");
}

export const spacedDigits = (digits: string): string => `${digits.slice(0, 3)} ${digits.slice(3)}`;

export function epkOf(sealed: Uint8Array): Uint8Array | undefined {
  try {
    const v = decode(sealed);
    if (!isValueMap(v)) return undefined;
    const epk = v.epk;
    return v.$type === "sealed" && epk instanceof Uint8Array && epk.length === 65 ? epk : undefined;
  } catch {
    return undefined;
  }
}

const RELAY_BACKOFF_MS: readonly number[] = [600, 1400, 2800];
const MAX_RETRY_AFTER_MS = 4000;

function parseRetryAfterMs(header: string | null): number | undefined {
  if (!header) return undefined;
  const secs = Number(header.trim());
  if (Number.isFinite(secs) && secs >= 0) {
    return Math.min(MAX_RETRY_AFTER_MS, Math.max(200, Math.round(secs * 1000)));
  }
  return undefined;
}

export async function postSealedWithRetry(
  roomUrl: string,
  sealed: Uint8Array,
  options: {
    readonly fetch?: typeof fetch | undefined;
    readonly sleep?: ((ms: number) => Promise<void>) | undefined;
  } = {},
): Promise<void> {
  const f = options.fetch ?? fetch;
  const wait = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await f(roomUrl, {
        method: "POST",
        headers: { "content-type": "application/octet-stream" },
        body: sealed.slice(),
      });
    } catch (err) {
      const delay = RELAY_BACKOFF_MS[attempt];
      if (delay === undefined) throw err;
      await wait(delay);
      continue;
    }
    if (res.ok) return;
    if (res.status === 409) throw new Error("this code was used already");
    const retryable = res.status === 408 || res.status === 429 || res.status >= 500;
    const delay = RELAY_BACKOFF_MS[attempt];
    if (!retryable || delay === undefined) throw new Error(`the relay answered ${res.status}`);
    const retryAfter = parseRetryAfterMs(res.headers.get("retry-after"));
    await wait(retryAfter ?? delay);
  }
}
