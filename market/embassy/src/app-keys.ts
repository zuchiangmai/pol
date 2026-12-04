import type { EmbassyAppKey } from "./model.ts";

/**
 * Whether a platform still lacks the application credentials its OAuth sign-in needs, by svc-social's own rule:
 * Instagram with neither its own App ID nor secret reuses Facebook's pair, so it lacks keys only when no pair is whole.
 * A platform whose keys this device has not read is never counted as lacking them.
 */
export function appKeyMissing(platform: string, apps: Readonly<Record<string, readonly EmbassyAppKey[]>> | undefined): boolean {
  const parts = apps?.[platform];
  if (parts === undefined) return false;
  const set = (pl: string, name: string): boolean => apps?.[pl]?.some((k) => k.name === name && k.set) === true;
  if (platform === "ins") {
    const ownId = set("ins", "appId");
    const ownSecret = set("ins", "appSecret");
    if (ownId || ownSecret) return !(ownId && ownSecret);
    return !(set("fb", "appId") && set("fb", "appSecret"));
  }
  return parts.length === 0 || !parts.every((k) => k.set);
}
