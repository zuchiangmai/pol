import type { EmbassyAppKey } from "./model.ts";

type Apps = Readonly<Record<string, readonly EmbassyAppKey[]>> | undefined;

const isSet = (apps: Apps, platform: string, name: string): boolean => apps?.[platform]?.some((k) => k.name === name && k.set) === true;

/**
 * Whether a platform still lacks the application credentials its OAuth sign-in needs, by svc-social's own rule:
 * Instagram with neither its own App ID nor secret reuses Facebook's pair, so it lacks keys only when no pair is whole.
 * A platform whose keys this device has not read is never counted as lacking them.
 */
export function appKeyMissing(platform: string, apps: Apps): boolean {
  const parts = apps?.[platform];
  if (parts === undefined) return false;
  if (platform === "ins") {
    const ownId = isSet(apps, "ins", "appId");
    const ownSecret = isSet(apps, "ins", "appSecret");
    if (ownId || ownSecret) return !(ownId && ownSecret);
    return !(isSet(apps, "fb", "appId") && isSet(apps, "fb", "appSecret"));
  }
  return parts.length === 0 || !parts.every((k) => k.set);
}

/**
 * Where the city's Instagram sign-in opens, by svc-social's own rule: Instagram's own page when the city has
 * Instagram's own App ID and secret and no configuration ID, Facebook Login otherwise. Undefined until this device
 * has read Instagram's keys.
 */
export function insSignInVia(apps: Apps): "instagram" | "facebook" | undefined {
  if (apps?.ins === undefined) return undefined;
  const own = !isSet(apps, "ins", "configId") && isSet(apps, "ins", "appId") && isSet(apps, "ins", "appSecret");
  return own ? "instagram" : "facebook";
}
