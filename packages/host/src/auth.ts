import { checkStatement, NonceStore, originOf, readAuthorization } from "@pol/zu";
import { problem } from "./respond.ts";

export interface AuthOptions {
  /** Whether `pub` is a Zu signing key in the current DID document of `by`. */
  isCurrentKey(by: string, pub: string): boolean | Promise<boolean>;
  /** Other origins this host answers under, besides the one a request arrived at. */
  origins?: readonly string[];
  nonces: NonceStore;
  dev?: boolean;
}

/** Answered with 401: no statement, or one that does not pass. */
export class Unauthorized extends Error {
  override name = "Unauthorized";
}

/** Answered with 403: authenticated, or asking for private records that belong to another writer. */
export class Forbidden extends Error {
  override name = "Forbidden";
}

/** Whether `type` names the private `me/*` record class. */
export function isPrivateType(type: string | undefined): boolean {
  return type === "me" || (type !== undefined && type.startsWith("me/"));
}

/** Authenticated DID and signing public key extracted from a valid `Authorization: Zu ...` statement. */
export interface AuthenticatedCaller {
  readonly did: string;
  readonly pub: string;
}

/** Result of gating a query, diff, or live stream for `me/*` visibility. */
export interface PrivateGateResult {
  readonly includePrivate: boolean;
  readonly pub?: string;
}

/** Enforces owner-only read access on `me/*` and returns both visibility and the caller's signing key. */
export async function gatePrivateStream(
  req: Request,
  filter: { readonly by?: string; readonly type?: string },
  opts: {
    keys?: { isCurrentKey(by: string, pub: string): boolean | Promise<boolean> };
    nonces?: NonceStore;
    origins?: readonly string[];
    dev?: boolean;
  },
): Promise<PrivateGateResult> {
  const explicitPrivate = isPrivateType(filter.type);
  const keys = opts.keys;
  if (!keys) {
    if (explicitPrivate) throw new Unauthorized("this request needs an authentication statement");
    return { includePrivate: false };
  }
  opts.nonces ??= new NonceStore();
  const caller = await askingAuth(req, {
    isCurrentKey: (by, pub) => keys.isCurrentKey(by, pub),
    nonces: opts.nonces,
    ...(opts.origins ? { origins: opts.origins } : {}),
    ...(opts.dev ? { dev: true } : {}),
  });
  if (explicitPrivate) {
    if (caller === undefined) throw new Unauthorized("this request needs an authentication statement");
    if (filter.by !== caller.did) throw new Forbidden("private records belong to their writer");
    return { includePrivate: true, pub: caller.pub };
  }
  if (caller !== undefined && filter.by !== undefined && filter.by === caller.did) {
    return { includePrivate: true, pub: caller.pub };
  }
  return { includePrivate: false };
}

/**
 * Enforces owner-only read access on `me/*` queries, Negentropy diffs, and live streams:
 * - Explicit `me/*` filters require a valid current-key `Authorization` statement from `filter.by` (`401` if unauthenticated, `403` if `filter.by !== asking`).
 * - Broader filters (`type === undefined`) include `me/*` only when authenticated as `filter.by`.
 */
export async function gatePrivateRead(
  req: Request,
  filter: { readonly by?: string; readonly type?: string },
  opts: {
    keys?: { isCurrentKey(by: string, pub: string): boolean | Promise<boolean> };
    nonces?: NonceStore;
    origins?: readonly string[];
    dev?: boolean;
  },
): Promise<boolean> {
  return (await gatePrivateStream(req, filter, opts)).includePrivate;
}

export function newNonceStore(): NonceStore {
  return new NonceStore();
}

/** Authenticated DID and signing public key for a request, or undefined when it carries no statement. */
export async function askingAuth(req: Request, opts: AuthOptions): Promise<AuthenticatedCaller | undefined> {
  const header = req.headers.get("authorization");
  if (header === null) return undefined;
  const statement = readAuthorization(header);
  if (!statement) throw new Unauthorized("the Authorization header is not a Zu statement");
  const check = await checkStatement(statement, {
    origins: [originOf(req.url), ...(opts.origins ?? [])],
    isCurrentKey: opts.isCurrentKey,
    nonces: opts.nonces,
    ...(opts.dev ? { dev: true } : {}),
  });
  if (!check.ok) throw new Unauthorized(check.why);
  return { did: check.by, pub: statement.pub };
}

/** The DID a request is made for, or undefined when it carries no statement. Throws Unauthorized for one that does not pass. */
export async function askingDid(req: Request, opts: AuthOptions): Promise<string | undefined> {
  return (await askingAuth(req, opts))?.did;
}

/** The DID a request is made for; Unauthorized when it carries no valid statement. */
export async function requireDid(req: Request, opts: AuthOptions): Promise<string> {
  const did = await askingDid(req, opts);
  if (did === undefined) throw new Unauthorized("this request needs an authentication statement");
  return did;
}

export function unauthorized(err: Unauthorized): Response {
  const res = problem(401, err.message);
  res.headers.set("www-authenticate", "Zu");
  return res;
}
