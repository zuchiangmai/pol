import type { EmbassyAppKey } from "./model.ts";

type Apps = Readonly<Record<string, readonly EmbassyAppKey[]>> | undefined;

const isSet = (apps: Apps, platform: string, name: string): boolean => apps?.[platform]?.some((k) => k.name === name && k.set) === true;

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

export function insSignInVia(apps: Apps): "instagram" | "facebook" | undefined {
  if (apps?.ins === undefined) return undefined;
  const own = !isSet(apps, "ins", "configId") && isSet(apps, "ins", "appId") && isSet(apps, "ins", "appSecret");
  return own ? "instagram" : "facebook";
}
