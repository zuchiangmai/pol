import { type Cid, checkStatement, NonceStore, originOf, readAuthorization } from "@pol/zu";
import { problem } from "./respond.ts";

export interface AuthOptions {
  isCurrentKey(by: string, pub: string): boolean | Promise<boolean>;
  origins?: readonly string[];
  nonces: NonceStore;
  dev?: boolean;
}

export class Unauthorized extends Error {
  override name = "Unauthorized";
}

export class Forbidden extends Error {
  override name = "Forbidden";
}

export function isPrivateType(type: string | undefined): boolean {
  return type === "me" || (type !== undefined && type.startsWith("me/"));
}

export interface AuthenticatedCaller {
  readonly did: string;
  readonly pub: string;
  readonly cap?: Cid;
}

export interface PrivateGateResult {
  readonly includePrivate: boolean;
  readonly pub?: string;
}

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
  if (caller?.cap !== undefined) throw new Unauthorized("passes are only valid for service calls");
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

export async function askingAuth(
  req: Request,
  opts: AuthOptions,
  options?: { allowPass?: boolean },
): Promise<AuthenticatedCaller | undefined> {
  const header = req.headers.get("authorization");
  if (header === null) return undefined;
  const statement = readAuthorization(header);
  if (!statement) throw new Unauthorized("the Authorization header is not a Zu statement");
  if (statement.cap !== undefined && !options?.allowPass) {
    throw new Unauthorized("passes are only valid for service calls");
  }
  const check = await checkStatement(statement, {
    origins: [originOf(req.url), ...(opts.origins ?? [])],
    isCurrentKey: opts.isCurrentKey,
    nonces: opts.nonces,
    ...(opts.dev ? { dev: true } : {}),
  });
  if (!check.ok) throw new Unauthorized(check.why);
  return statement.cap === undefined ? { did: check.by, pub: statement.pub } : { did: check.by, pub: statement.pub, cap: statement.cap };
}

export async function askingDid(req: Request, opts: AuthOptions): Promise<string | undefined> {
  const caller = await askingAuth(req, opts);
  if (caller?.cap !== undefined) throw new Unauthorized("passes are only valid for service calls");
  return caller?.did;
}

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
