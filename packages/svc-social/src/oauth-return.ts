// Where a platform's OAuth callback sends the browser. It always goes back to the page that started the sign-in
// (`returnTo`, when the host still knows the sign-in), and says how it went: `connected=<platform>`, or
// `social_err=<reason>&platform=<platform>` with reason `denied` (the person said no on the platform), `missing_code`,
// `expired` (the sign-in is not known here: too old, or started on another host) or `failed` (the platform did not
// accept the code). Why it failed goes to the host's log, never to the address.

import type { SocialPlatform } from "@pol/contract/svc/social";
import type { PendingAuthTable } from "./store.ts";

const FALLBACK = "/post";

/** A path of this site: one leading slash, no `..`, and safe URL path characters including city handles and DIDs. */
function safePath(path: string | undefined): string {
  return path && /^\/[A-Za-z0-9._:/-]*$/.test(path) && !path.startsWith("//") && !path.includes("..") ? path : FALLBACK;
}

export interface OAuthReturnIn {
  readonly platform: SocialPlatform;
  readonly code: string;
  readonly state: string;
  /** The platform's `error` parameter: set when the person declined. */
  readonly error: string;
}

export interface OAuthReturnDeps {
  readonly origin: string;
  readonly pending: PendingAuthTable;
  /** Exchanges the code and keeps the account for `by`. */
  complete(platform: SocialPlatform, by: string, code: string, state: string): Promise<void>;
  log(platform: SocialPlatform, reason: string, detail: string): void;
}

/** The address to send the browser to after a platform's callback. */
export async function oauthReturn(input: OAuthReturnIn, deps: OAuthReturnDeps): Promise<string> {
  const { platform, code, state, error } = input;
  const entry = state ? deps.pending.peek(state, platform) : undefined;
  const back = `${deps.origin}${safePath(entry?.returnTo)}`;
  const fail = (reason: string, detail: string): string => {
    deps.log(platform, reason, detail);
    return `${back}?social_err=${reason}&platform=${platform}`;
  };
  if (error) {
    if (entry) deps.pending.take(state, platform);
    return fail("denied", error);
  }
  if (!code || !state) return fail("missing_code", "the callback carried no code or state");
  if (!entry) return fail("expired", "no sign-in waits under this state");
  try {
    await deps.complete(platform, entry.by, code, state);
    return `${back}?connected=${platform}`;
  } catch (err) {
    return fail("failed", err instanceof Error ? err.message : String(err));
  }
}
