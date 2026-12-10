import { base64urlDecode, base64urlEncode } from "./base.ts";
import { Cid } from "./cid.ts";
import { DecodeError, decode, encode, type Value, type ValueMap } from "./drisl.ts";
import { fromMultikey, type Signer } from "./ed25519.ts";
import { isAcceptedDid } from "./path.ts";
import { checkSignature, signMap } from "./signed.ts";

export interface Statement extends ValueMap {
  $type: "auth";
  v: 1;
  by: string;
  aud: string;
  at: number | bigint;
  nonce: Uint8Array;
  pub: string;
  cap?: Cid;
  sig: Uint8Array;
}

/** Extracts the Ed25519 multikey (`z6Mk...`) from a `did:key` identifier, or `undefined` when it is not one. */
export function ed25519DidKeyToMultikey(did: string): string | undefined {
  if (!did.startsWith("did:key:")) return undefined;
  const pub = did.slice("did:key:".length);
  try {
    fromMultikey(pub);
    return pub;
  } catch {
    return undefined;
  }
}

/** Formats a validated Ed25519 multikey string (`z6Mk...`) as a `did:key` identifier. */
export function multikeyToDidKey(pub: string): string {
  fromMultikey(pub);
  return `did:key:${pub}`;
}

/** Within 5 minutes of the host's clock, before or after. */
export const STATEMENT_WINDOW_MS = 5 * 60_000;
/** Nonces are kept for the whole span in which a statement's `at` can be accepted. */
export const NONCE_KEEP_MS = 10 * 60_000;

/** The origin of a URL, as `aud` names a host: scheme, hostname, and a port only when it is not the default. */
export function originOf(url: string): string {
  return new URL(url).origin;
}

/** Signs a statement for one request to `url`. */
export async function signStatement(
  by: string,
  url: string,
  signer: Signer,
  now: number = Date.now(),
  options?: { cap?: Cid },
): Promise<Statement> {
  const nonce = new Uint8Array(16);
  crypto.getRandomValues(nonce);
  const unsigned: ValueMap = { $type: "auth", v: 1, by, aud: originOf(url), at: now, nonce, pub: signer.pub };
  if (options?.cap !== undefined) unsigned.cap = Cid.fromBytes(options.cap.bytes);
  return (await signMap(unsigned, signer)) as Statement;
}

/** The value of the Authorization header that carries a statement. */
export function authorization(statement: Statement): string {
  return `Zu ${base64urlEncode(encode(statement))}`;
}

/** A fresh Authorization header value for one request to `url`. */
export async function authorize(by: string, url: string, signer: Signer, options?: { cap?: Cid; now?: number }): Promise<string> {
  return authorization(
    await signStatement(by, url, signer, options?.now ?? Date.now(), options?.cap !== undefined ? { cap: options.cap } : undefined),
  );
}

function isStatement(v: Value): v is Statement {
  if (typeof v !== "object" || v === null || Array.isArray(v) || v instanceof Uint8Array || Cid.isCid(v)) return false;
  const m = v as ValueMap;
  return (
    m.$type === "auth" &&
    m.v === 1 &&
    typeof m.by === "string" &&
    typeof m.aud === "string" &&
    (typeof m.at === "bigint" || (typeof m.at === "number" && Number.isSafeInteger(m.at))) &&
    m.nonce instanceof Uint8Array &&
    m.nonce.length >= 16 &&
    typeof m.pub === "string" &&
    (m.cap === undefined || Cid.isCid(m.cap)) &&
    m.sig instanceof Uint8Array
  );
}

/** Reads the statement from an Authorization header, or undefined when there is none of the Zu scheme or it is not one. */
export function readAuthorization(header: string | null): Statement | undefined {
  if (!header) return undefined;
  const m = /^Zu ([A-Za-z0-9_-]+)$/.exec(header.trim());
  if (!m) return undefined;
  try {
    const v = decode(base64urlDecode(m[1] as string));
    return isStatement(v) ? v : undefined;
  } catch (err) {
    if (err instanceof DecodeError || err instanceof Error) return undefined;
    throw err;
  }
}

/**
 * Nonces a host has accepted, per DID, kept long enough to refuse a statement used twice. The map keeps them in the
 * order they came, so forgetting looks only at the oldest: each nonce is looked at once more when it goes. A clock
 * that went back leaves a later nonce in front, and the ones behind it are kept a little longer, never shorter.
 */
export class NonceStore {
  private readonly seen = new Map<string, number>();

  /** Records the nonce; false when it was seen before. */
  remember(by: string, nonce: Uint8Array, now: number): boolean {
    for (const [k, t] of this.seen) {
      if (now - t <= NONCE_KEEP_MS) break;
      this.seen.delete(k);
    }
    const id = `${by} ${base64urlEncode(nonce)}`;
    if (this.seen.has(id)) return false;
    this.seen.set(id, now);
    return true;
  }

  /** How many nonces are kept now. */
  get size(): number {
    return this.seen.size;
  }
}

export interface StatementContext {
  /** The origins under which the host received the request. */
  origins: readonly string[];
  /** Whether `pub` is a Zu signing key in the current DID document of `by`. */
  isCurrentKey(by: string, pub: string): boolean | Promise<boolean>;
  nonces: NonceStore;
  now?: number;
  dev?: boolean;
}

export type StatementCheck = { ok: true; by: string } | { ok: false; why: string };

/** The checks of specs/auth.md "Verifying a Statement". */
export async function checkStatement(s: Statement, ctx: StatementContext): Promise<StatementCheck> {
  const now = ctx.now ?? Date.now();
  if (s.cap !== undefined && !Cid.isCid(s.cap)) return { ok: false, why: "cap is not a CID" };
  const holderKey = ed25519DidKeyToMultikey(s.by);
  if (holderKey !== undefined) {
    if (s.cap === undefined) return { ok: false, why: "did:key requires a pass in cap" };
  } else if (!isAcceptedDid(s.by, ctx.dev ? { dev: true } : {})) {
    return { ok: false, why: "by is not a DID Zu accepts" };
  }
  if (!ctx.origins.includes(s.aud)) return { ok: false, why: `the statement is for ${s.aud}` };
  const skew = BigInt(s.at) - BigInt(now);
  if (skew > BigInt(STATEMENT_WINDOW_MS) || -skew > BigInt(STATEMENT_WINDOW_MS)) return { ok: false, why: "at is more than 5 minutes off" };
  if (!checkSignature(s, s.pub)) return { ok: false, why: "the signature does not verify" };
  if (holderKey !== undefined) {
    if (s.pub !== holderKey) return { ok: false, why: "pub is not the key that did:key names" };
  } else if (!(await ctx.isCurrentKey(s.by, s.pub))) {
    return { ok: false, why: "pub is not a current Zu signing key of by" };
  }
  if (!ctx.nonces.remember(s.by, s.nonce, now)) return { ok: false, why: "the statement was used before" };
  return { ok: true, by: s.by };
}
