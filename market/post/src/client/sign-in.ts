// How a sign-in on a platform's own page came back: the host's OAuth callback says it in the address it sends the
// browser to (`?connected=x`, or `?social_err=<reason>&platform=x`; packages/svc-social oauth-return.ts).

import { SOCIAL_PLATFORMS, type SocialPlatform } from "@pol/contract/svc/social";

export interface SignInReturn {
  /** Absent when an older host named no platform with its error. */
  readonly platform?: SocialPlatform;
  readonly connected: boolean;
  /** `denied`, `expired`, `missing_code` or `failed`; empty when connected. */
  readonly reason: string;
  readonly openConnect?: SocialPlatform;
  readonly draftId?: string;
}

/** The parameters the host's callback or deep links add, taken off the address once read. */
export const SIGN_IN_PARAMS = ["connected", "social_err", "platform", "connect", "draft"] as const;

const platformOf = (raw: string | null): SocialPlatform | undefined => SOCIAL_PLATFORMS.find((p) => p === raw);

export function signInFrom(search: string): SignInReturn | null {
  const q = new URLSearchParams(search);
  const openConnect = platformOf(q.get("connect"));
  const draftId = q.get("draft")?.trim() || undefined;
  const connected = platformOf(q.get("connected"));
  if (connected) {
    return {
      platform: connected,
      connected: true,
      reason: "",
      ...(openConnect ? { openConnect } : {}),
      ...(draftId ? { draftId } : {}),
    };
  }
  const reason = q.get("social_err");
  if (reason) {
    const platform = platformOf(q.get("platform"));
    return {
      ...(platform ? { platform } : {}),
      connected: false,
      reason,
      ...(openConnect ? { openConnect } : {}),
      ...(draftId ? { draftId } : {}),
    };
  }
  if (openConnect || draftId) {
    return {
      connected: false,
      reason: "",
      ...(openConnect ? { openConnect } : {}),
      ...(draftId ? { draftId } : {}),
    };
  }
  return null;
}
