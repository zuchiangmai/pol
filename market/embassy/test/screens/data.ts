import { SOCIAL_PLATFORMS } from "@pol/contract/svc/social";
import type {
  Embassy,
  EmbassyCity,
  EmbassyInvite,
  EmbassyKey,
  EmbassyRecord,
  EmbassySocialAccount,
  EmbassySocialEntity,
  EmbassySocialGrant,
  LogEntry,
  SocialPlatform,
} from "../../src/model.ts";

export const NOW = Date.UTC(2026, 10, 20, 10, 0);
const DAY = 86_400_000;
const HOUR = 3_600_000;
export const T0 = NOW - 60 * DAY;

export const CITY = "did:zu:cityzuzalu";
export const [ADA, BEA, CAL, DEE, EVE, NEW1, NEW2] = [
  "did:zu:adacoordinator",
  "did:zu:beacoordinator",
  "did:zu:calinviter001",
  "did:zu:deecurator001",
  "did:zu:everesident01",
  "did:zu:newcomer00001",
  "did:zu:newcomer00002",
] as const;

/** What each person is called on this device. */
export const NAMES: Readonly<Record<string, string>> = {
  [ADA]: "林安",
  [BEA]: "白蓓",
  [CAL]: "陈卡",
  [DEE]: "邓迪",
  [EVE]: "叶伊",
  [NEW1]: "牛一",
  [NEW2]: "钮二",
};

/** A person's name as the page says it: their own, else the end of their DID. */
export const nameOf = (did: string): string => NAMES[did] ?? `…${did.slice(-6)}`;

export const HANDLES: Readonly<Record<string, string>> = {
  [ADA]: "ada",
  [BEA]: "bea",
  [CAL]: "cal",
  [DEE]: "dee",
  [EVE]: "eve",
  [NEW1]: "new1",
  [NEW2]: "new2",
};

export const handleOf = (did: string): string | undefined => HANDLES[did];

const admit = (who: string, by: string, at: number): EmbassyRecord => ({
  id: `admit-${who}`,
  type: "polis/admit",
  by,
  at,
  links: [CITY, `join-${who}`, who],
  pending: false,
});

const join = (who: string, at: number): EmbassyRecord => ({
  id: `join-${who}`,
  type: "polis/join",
  by: who,
  at,
  links: [CITY, `join-${who}`, who],
  pending: false,
});

const invite = (id: string, by: string, at: number, over: Partial<EmbassyInvite> = {}): EmbassyInvite => ({
  id,
  key: id,
  by,
  at,
  used: [],
  revoked: false,
  revokeRec: "",
  pending: false,
  ...over,
});

/** The city as the app hands it over. */
export function city(): EmbassyCity {
  return {
    id: CITY,
    name: "祖城",
    at: T0,
    tagline: "",
    about: "做东西的人的城",
    logo: "",
    open: true,
    admit: "manual",
    closed: 0,
    members: new Set([ADA, BEA, CAL, DEE, EVE]),
    coords: new Set([ADA, BEA]),
    curators: new Set([DEE]),
    inviters: new Set([CAL]),
    coordLog: new Map([
      [ADA, [{ id: "c-ada", at: T0, by: CITY, on: true }]],
      [BEA, [{ id: "c-bea", at: T0 + 2 * DAY, by: ADA, on: true }]],
    ]),
    curatorLog: new Map([[DEE, [{ id: "u-dee", at: NOW - 2 * DAY, by: ADA, on: true }]]]),
    inviterLog: new Map([[CAL, [{ id: "i-cal", at: T0 + DAY, by: ADA, on: true }]]]),
    pending: [join(NEW1, NOW - DAY), join(NEW2, NOW - 2 * DAY - 3 * HOUR)],
    admits: [
      admit(ADA, CITY, T0),
      admit(BEA, ADA, T0 + 2 * DAY),
      admit(CAL, ADA, T0 + DAY),
      admit(DEE, "inv-1", NOW - 3 * DAY),
      admit(EVE, BEA, NOW - 40 * DAY),
    ],
    invites: [
      invite("inv-1", CAL, NOW - 5 * DAY, { used: [DEE] }),
      invite("inv-2", ADA, NOW - 4 * DAY),
      invite("inv-3", ADA, NOW - 6 * DAY, { revoked: true, revokeRec: "rm-3" }),
      invite("inv-4", CAL, NOW - 2 * HOUR, { pending: true }),
    ],
    motions: [
      {
        id: "vote-1",
        kind: "coord",
        who: EVE,
        on: true,
        by: BEA,
        at: NOW - DAY,
        until: NOW + 13 * DAY,
        n: 2,
        need: 2,
        votes: new Set([BEA]),
        why: "",
      },
    ],
  };
}

/** The same city with nothing waiting: no join, no open invitation, no proposal. */
export function quiet(): EmbassyCity {
  const c = city();
  return { ...c, pending: [], invites: c.invites.filter((i) => i.used.length > 0), motions: [] };
}

/** The same city with no description on its card. */
export function untold(): EmbassyCity {
  return { ...city(), about: "" };
}

/** The same city off the public list. */
export function unlisted(): EmbassyCity {
  return { ...city(), open: false };
}

/** The city closed by a coordinator a day ago (zumind 0184): its card can be opened again. */
export function closed(): EmbassyCity {
  return { ...city(), closed: NOW - DAY };
}

/** A city with a tagline after its name on its home page's title (zumind 0180). */
export function taglined(): EmbassyCity {
  return { ...city(), tagline: "一座做东西的城" };
}

/** A logo kept as 大使馆 keeps one since zumind 0180: a square PNG (its start, 192 on a side, which says its shape). */
export const SQUARE_LOGO = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAMAAAADACAYAAAAAAAAA";

/** A city with that logo: it is the site's icon too. */
export function logoed(): EmbassyCity {
  return { ...city(), logo: SQUARE_LOGO };
}

/** A city with a logo kept as WebP, as 大使馆 kept them before zumind 0180: a search engine does not take it as an icon. */
export function webpLogoed(): EmbassyCity {
  return { ...city(), logo: "data:image/webp;base64,UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA/vuUAAA=" };
}

/** The city's log, newest first. */
export const LOG: readonly LogEntry[] = [
  { id: "log-1", type: "polis/coord", at: NOW - HOUR, by: BEA, kind: "coord", who: EVE, on: true, pending: true },
  { id: "log-2", type: "polis/edit", at: NOW - 2 * HOUR, by: ADA, kind: "look", fields: ["about"] },
  { id: "log-3", type: "pol/admit", at: NOW - 3 * HOUR, by: ADA, kind: "gate", on: false },
  { id: "log-4", type: "polis/invite", at: NOW - DAY - HOUR, by: CAL, kind: "invite" },
  { id: "log-5", type: "polis/keys", at: NOW - DAY - 2 * HOUR, by: ADA, kind: "server", what: "deepseek", on: true },
  { id: "log-6", type: "polis/curator", at: NOW - 2 * DAY, by: ADA, kind: "coord", who: DEE, on: true },
  { id: "log-7", type: "polis/admit", at: NOW - 3 * DAY, by: DEE, kind: "gate", who: DEE, via: "link" },
  { id: "log-8", type: "polis/review", at: NOW - 4 * DAY, by: DEE, kind: "events", on: false, title: "读书会" },
  { id: "log-9", type: "polis/default", at: NOW - 5 * DAY, by: ADA, kind: "apps", on: true, name: "布告栏" },
];

/** What the city's host said of its keyed services: DeepSeek's key refused by the provider, Soniox's not set, OpenRouter's active with balance. */
export const KEYS: Readonly<Record<string, EmbassyKey>> = {
  deepseek: { state: "invalid", at: NOW - 5 * HOUR, from: "city" },
  soniox: { state: "missing", at: 0, from: "" },
  openrouter: { state: "ok", at: NOW - 2 * HOUR, from: "city", model: "gemini-image", balance: "12.50", currency: "USD" },
};

export const SERVICES: readonly string[] = ["ai", "stt", "art", "link", "geo"];

/** The rows the machine's operator hands the city to switch, as zuchiangmai.com's layer does: shot and social off, the rest on; social turned off by ADA. */
export const SWITCHES: NonNullable<Embassy["switches"]> = [
  { id: "ai", on: true },
  { id: "stt", on: true },
  { id: "art", on: true },
  { id: "link", on: true },
  { id: "geo", on: true },
  { id: "shot", on: false },
  { id: "social", on: false, by: ADA, at: NOW - DAY },
];

/** What the city's host said of the social platforms' application credentials: X's set by the city, Instagram's and Facebook's not set, Farcaster's the host's own. */
export const APPS: NonNullable<Embassy["apps"]> = {
  x: [
    { name: "clientId", set: true, from: "city" },
    { name: "clientSecret", set: true, from: "city" },
  ],
  ins: [
    { name: "appId", set: false, from: "" },
    { name: "appSecret", set: false, from: "" },
  ],
  fb: [
    { name: "appId", set: false, from: "" },
    { name: "appSecret", set: false, from: "" },
  ],
  farcaster: [{ name: "apiKey", set: true, from: "host" }],
};

/** The code of the open invitation ADA opened on this device. */
export const CODE = `inv-2.${"ab".repeat(32)}`;

/** The model's snapshot over the made-up city, as `me` reads it. */
export function embassy(
  me: string,
  c: EmbassyCity | null = city(),
  keys: Embassy["keys"] = KEYS,
  settled = true,
  services: readonly string[] = Object.keys(keys).length > 0 ? SERVICES : [],
  apps: NonNullable<Embassy["apps"]> = Object.keys(keys).length > 0 ? APPS : {},
  switches: NonNullable<Embassy["switches"]> = Object.keys(keys).length > 0 ? SWITCHES : [],
  socialAccounts: readonly EmbassySocialAccount[] = [],
  socialGrants: readonly EmbassySocialGrant[] = [],
  socialEntities: readonly EmbassySocialEntity[] = [],
  socialRead: readonly SocialPlatform[] = SOCIAL_PLATFORMS,
): Embassy {
  const coordinator = !!c?.coords.has(me);
  const resident = !!c?.members.has(me);
  return {
    me,
    settled,
    city: settled ? c : null,
    runs: settled && (coordinator || (!!c?.inviters.has(me) && resident)),
    resident,
    log: LOG,
    keys: coordinator ? keys : {},
    apps: coordinator ? apps : {},
    services: settled ? services : [],
    switches: coordinator && settled ? switches : [],
    socialAccounts: coordinator && settled ? socialAccounts : [],
    socialGrants: coordinator && settled ? socialGrants : [],
    socialEntities: coordinator && settled ? socialEntities : [],
    socialRead: coordinator && settled ? socialRead : [],
  };
}
