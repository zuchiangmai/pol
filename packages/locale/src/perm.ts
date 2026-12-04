import { domain } from "./locale/i18n.ts";

export interface PermissionWord {
  readonly text: string;
  readonly code: string;
  readonly hot: boolean;
  readonly own: boolean;
}

const t = domain("os");
const tPol = domain("pol-perm");
const K = { $key: true };

interface DomainRule {
  readonly read: string;
  readonly write: string;
  readonly hot?: boolean;
  readonly hotWrite?: boolean;
}

const DOMAINS = (): Record<string, DomainRule> => ({
  "*": { read: t("Read all your records", K), write: t("Write any record", K), hot: true },
  id: { read: t("Read names and bios", K), write: t("Change your name and bio", K), hotWrite: true },
  name: { read: t("Read the nicknames you gave people", K), write: t("Give people nicknames", K) },
  link: { read: t("See your friends", K), write: t("Confirm friends as you", K), hot: true },
  polis: { read: t("See which cities you live in", K), write: t("Apply to join cities as you", K), hot: true },
  ev: { read: t("See events and which ones you attended", K), write: t("Host events, sign up and check in as you", K), hot: true },
  arc: { read: t("Read Archive", K), write: t("Add content to Archive as you", K), hotWrite: true },
  site: { read: t("Read personal websites", K), write: t("Publish websites as you, visible to everyone", K), hotWrite: true },
  garden: { read: t("Read the websites you gave the design assistant", K), write: t("Lay out pages with the design assistant as you", K) },
  os: { read: t("See which apps you’ve installed", K), write: t("Install or uninstall apps", K), hot: true },
  app: { read: t("Read Workshop releases", K), write: t("Publish apps as you", K), hotWrite: true },
  sleep: {
    read: t("Read sleep scores and comments shared in the city", K),
    write: t("Share sleep scores and comment in the city as you", K),
    hotWrite: true,
  },
});

interface TypeRule {
  readonly read?: string;
  readonly write?: string;
  readonly hot?: boolean;
}

const TYPES = (): Record<string, TypeRule> => ({
  "polis/keys": { write: t("Set up the city’s API keys as you", K), hot: true },
  "city/role": { write: t("Apply to join cities, admit residents and appoint or remove officers as you", K), hot: true },
  "city/invite": { write: t("Issue city invitations as you", K), hot: true },
  "pol/card": { write: t("Change the city’s name, description and logo as you", K), hot: true },
});

export function describe(type: string, mode: "read" | "write"): PermissionWord {
  const dom = type === "*" ? "*" : (String(type).split("/")[0] ?? "");
  const one = TYPES()[type];
  const oneText = one?.[mode];
  if (oneText) return { text: oneText, code: type, hot: !!one.hot, own: false };
  const d = DOMAINS()[dom];
  if (!d)
    return { text: mode === "read" ? t("Read its own records", K) : t("Write its own records", K), code: type, hot: false, own: true };
  return { text: mode === "read" ? d.read : d.write, code: type, hot: !!(d.hot || (mode === "write" && d.hotWrite)), own: false };
}

const NAMES = (): Record<string, string> => ({
  "*": t("Records"),
  id: t("Profile"),
  name: t("Nicknames"),
  link: t("Friends"),
  polis: t("Cities"),
  ev: t("Events"),
  arc: t("Archive"),
  site: t("Websites"),
  garden: tPol("Garden"),
  os: t("Apps"),
  app: t("Releases"),
  tape: t("Recorder"),
  live: t("Live"),
  notice: t("Notices"),
  pod: t("Podcasts"),
  sola: t("Social Layer"),
  v02: t("Upgrade"),
  pol: t("Cities"),
  health: t("Health"),
  hack: t("Hackathon"),
  sleep: t("Sleep"),
  near: t("Nearby"),
  aide: t("Assistant"),
  me: t("Private"),
  door: t("Websites"),
  clock: t("Water Clock"),
  echo: t("Echo"),
  desk: t("Home"),
  poap: t("POAP"),
  post: t("Releases"),
  space: t("Space"),
  spaces: t("Space"),
  talk: t("Caption Quota"),
  zutalk: t("Caption Quota"),
  plaza: t("Plaza"),
  curate: t("Curate"),
  embassy: t("Embassy"),
  passport: t("Passport"),
  "pod-r2": t("Podcasts"),
  local: t("Nearby"),
});

const ALIAS: Record<string, string> = { city: "polis" };

export const kindOf = (type: string): string => {
  if (type === "garden/name") return tPol("Handle");
  if (type === "site/card") return tPol("Profile Card");
  const p = String(type).split("/")[0] ?? "";
  return NAMES()[ALIAS[p] ?? p] ?? p;
};
