import { SOCIAL_PLATFORMS, type SocialPlatform } from "@pol/contract/svc/social";

export interface SignInReturn {
  readonly platform?: SocialPlatform;
  readonly connected: boolean;
  readonly reason: string;
  readonly openConnect?: SocialPlatform;
  readonly draftId?: string;
}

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
