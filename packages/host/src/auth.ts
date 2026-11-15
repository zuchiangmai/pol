// Who is asking: the authentication statement of specs/auth.md, checked by the host.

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

export function newNonceStore(): NonceStore {
  return new NonceStore();
}

/** The DID a request is made for, or undefined when it carries no statement. Throws Unauthorized for one that does not pass. */
export async function askingDid(req: Request, opts: AuthOptions): Promise<string | undefined> {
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
  return check.by;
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
