// The made-up device 设置's screens are kept under (screens/*.html): the
// person, what the device keeps and how it stands with the city, the cities
// the page keeps, and the languages, with how far each is translated. The
// same data draws V0.2's view (before it was rewritten) and the page after
// DeepSeek Harness; nothing here is anyone's.

export const T = 1794528000000;

/** The person on this device, and the name the city knows them by. */
export const ME = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
export const ME_NAME = "林夏";

/** The city the page is in. */
export const CITY = "zutest";
export const HOST = "https://city.example";
export const APPS = 7;

export const ACTIVE_SERVICES = ["ai", "link"] as const;

export const INSTALLED_APPS = [
  {
    id: "pol:archive",
    name: "archive",
    title: "档案馆",
    version: "0.1.32",
    publisher: "pol",
    city: "did:zu:zutest",
    icon: "i-book",
    color: "blue",
    byDefault: true,
    enabled: true,
    grants: { store: { read: ["arc/*"], write: ["arc/item"] }, keys: { types: ["arc/item"] } },
    services: ["ai", "link"],
  },
  {
    id: "pol:echo",
    name: "echo",
    title: "回声",
    version: "0.1.25",
    publisher: "pol",
    city: "did:zu:zutest",
    icon: "i-spark",
    color: "clay",
    byDefault: false,
    enabled: true,
    grants: { store: { read: ["ev/*"] } },
    services: ["ai", "stt"],
    waiting: {
      version: "0.1.26",
      grants: { store: { write: ["arc/item"] } },
      services: ["shot"],
    },
  },
  {
    id: "pol:clock",
    name: "clock",
    title: "水钟",
    version: "0.1.14",
    publisher: "pol",
    city: "did:zu:zutest",
    icon: "i-clock",
    color: "teal",
    byDefault: false,
    enabled: false,
    grants: {},
    services: [],
  },
] as const;

export const DATA = { records: 12, mine: 5, pending: 1, refused: 2 } as const;
/** Nothing waits: everything reached the city. */
export const SENT = { records: 3, mine: 3, pending: 0, refused: 0 } as const;
export const FILES = { kept: 3, pending: 1 } as const;
export const SPACE = { used: 88_000, quota: 200_000_000 } as const;

/** The person's newest signed records: one named by the app that signs it, two by their kind. */
export const SIGNED = [
  { type: "hack/project", at: T, app: "黑客松" },
  { type: "ev/join", at: T - 86_400_000, app: "活动", appName: "events" },
  { type: "city/role", at: T - 2 * 86_400_000 },
] as const;

export interface City {
  readonly did: string;
  readonly name: string;
  readonly about?: string;
  readonly host?: string;
  readonly standing?: "coordinator" | "curator" | "resident" | "waiting" | "visitor";
  readonly own: boolean;
  readonly shown: boolean;
  readonly quiet: boolean;
  readonly records: number;
  readonly lastCoordinator: boolean;
  readonly closed?: number;
  readonly days?: number;
}

export const CITIES: readonly City[] = [
  {
    did: "did:zu:zutest",
    name: "zutest",
    standing: "coordinator",
    own: true,
    shown: true,
    quiet: false,
    records: 40,
    lastCoordinator: false,
  },
  {
    did: "did:zu:chiangmai",
    name: "清迈",
    about: "Zuzalu 在清迈的城",
    host: "https://zuchiangmai.com",
    standing: "resident",
    own: false,
    shown: false,
    quiet: false,
    records: 4210,
    lastCoordinator: false,
  },
  { did: "did:zu:dali", name: "大理", standing: "visitor", own: false, shown: false, quiet: true, records: 0, lastCoordinator: false },
  { did: "did:zu:lanna", name: "兰纳", standing: "waiting", own: false, shown: false, quiet: false, records: 2, lastCoordinator: false },
  {
    did: "did:zu:pai",
    name: "拜县",
    standing: "coordinator",
    own: false,
    shown: false,
    quiet: false,
    records: 18,
    lastCoordinator: true,
  },
];

/** A city the person lived in for 80 days that closed on 20 November 2026 (zumind 0184), kept after the others. */
export const CLOSED: City = {
  did: "did:zu:seasideseasideseasidesea",
  name: "海边村",
  standing: "resident",
  own: false,
  shown: false,
  quiet: true,
  records: 1284,
  lastCoordinator: false,
  closed: Date.UTC(2026, 10, 20, 9),
  days: 80,
};

/** The languages that can be picked, as V0.2's pick.js lists them: nothing picked, so the browser's. */
export const CHOICES = {
  cur: "",
  list: [
    ["en", "English"],
    ["ja", "日本語"],
    ["zh-Hans", "简体中文"],
    ["zh-Hant", "繁體中文"],
  ] as [string, string][],
  auto: "跟随浏览器 · 简体中文",
};

interface Count {
  readonly total: number;
  readonly human: number;
  readonly machine: number;
  readonly stale: number;
}

const count = (total: number, human: number, machine: number, stale: number): Count => ({ total, human, machine, stale });

/** How far each built-in language is translated, as V0.2's coverage.js counts it. */
export const COVERAGE = [
  {
    locale: "en",
    ...count(400, 380, 0, 10),
    missing: 10,
    source: "author",
    domains: [
      { domain: "hall", ...count(120, 118, 0, 2) },
      { domain: "os", ...count(280, 262, 0, 8) },
      { domain: "empty", ...count(0, 0, 0, 0) },
    ],
  },
  {
    locale: "ja",
    ...count(400, 0, 300, 20),
    missing: 80,
    source: "machine",
    domains: [
      { domain: "hall", ...count(120, 0, 100, 0) },
      { domain: "os", ...count(280, 0, 200, 20) },
    ],
  },
  {
    locale: "zh-Hant",
    ...count(400, 400, 0, 0),
    missing: 0,
    source: "author",
    domains: [
      { domain: "hall", ...count(120, 120, 0, 0) },
      { domain: "os", ...count(280, 280, 0, 0) },
    ],
  },
];
