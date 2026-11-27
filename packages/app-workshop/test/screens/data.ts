// The made-up data every screen of the workshop is drawn with (screens.test.tsx):
// one city, its listings, what this device has installed, what came with pol,
// the city services, and the names on residents' cards. Fixed DIDs and a
// fixed clock, so a screen comes out the same on every run.

import type { AppStatus, Shipped } from "@pol/apps";
import type { City } from "@pol/contract/city";
import type { Listing, Market } from "@pol/contract/market";
import type { ServiceStatus } from "@pol/device";
import { appId, codeCid } from "@pol/device";

export const NOW = Date.UTC(2026, 10, 20, 12, 0, 0);
export const MINUTE = 60_000;

export const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
export const OTHER = "did:web:other.example";
export const ME = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
export const AUTHOR = "did:zu:a7m1n9qx3k2v5w8r4t6y0p1z";
export const LABEL = "Zuzalu ChiangMai";

/** The names on residents' cards in the city. */
export const NAMES: Readonly<Record<string, string>> = { [AUTHOR]: "阿明" };

const bundle = (inject: unknown, grants: object): string =>
  `(require) => ({ inject: ${JSON.stringify(inject)}, grants: ${JSON.stringify(grants)}, apply(ctx) {} })`;

function listing(
  publisher: string,
  name: string,
  title: string,
  version: string,
  over: Partial<Omit<Listing, "id" | "publisher" | "name" | "title" | "version">> & { readonly inject?: unknown } = {},
): Listing {
  const { inject = ["views"], ...rest } = over;
  const grants = rest.grants ?? {};
  const code = rest.code ?? bundle(inject, grants);
  return {
    id: appId(publisher, name),
    cid: codeCid(code),
    publisher,
    name,
    title,
    summary: `${title}的简介`,
    version,
    notes: "",
    category: "工具",
    icon: "a-sheet",
    color: "blue",
    for: [],
    desk: true,
    at: NOW - 5 * MINUTE,
    services: [],
    ...rest,
    code,
    grants,
  };
}

const THREAD = { data: { read: ["aide/thread"], write: ["aide/thread"] }, keys: { types: ["aide/share"] } };
const PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
const MEMO = {
  keys: { types: ["memo/note", "ev/join", "memo/share"] },
  data: { read: ["memo/pref"], write: ["memo/pref", "memo/note"] },
  files: { write: ["image/*", PPTX] },
  near: { topics: ["memo/hello"] },
};

/** 助手: installed at 0.1.1; its newer 0.1.2 asks for more, and waits. */
export const AIDE_OLD = listing(AUTHOR, "aide", "助手", "0.1.1", { at: NOW - 3 * 86_400_000, notes: "第一版", category: "AI" });
export const AIDE = listing(AUTHOR, "aide", "助手", "0.1.2", {
  grants: THREAD,
  notes: "可以分享对话",
  at: NOW - 30_000,
  category: "AI",
  types: [{ type: "aide/share", word: "助手", reach: "public", growth: "state" }],
});
/** 会议纪要: needs a city service this city has not loaded. */
export const MINUTES = listing(AUTHOR, "minutes", "会议纪要", "1.0.0", {
  inject: ["views", "svc.llm"],
  services: ["llm"],
  color: "violet",
  category: "记录",
});
/** 笔记: uses a city service it can do without. */
export const NOTES = listing(ME, "notes", "笔记", "1.0.0", {
  inject: { required: ["views"], optional: ["svc.llm"] },
  services: ["llm"],
  icon: "p-heroes",
  category: "记录",
});
/** 备忘: asks for much, one kind of it sensitive; a service it can do without, and one the city has. No tile: it opens in 活动's page. */
export const MEMO_APP = listing(AUTHOR, "memo", "备忘", "1.0.0", {
  grants: MEMO,
  inject: { required: ["views", "svc.link"], optional: ["svc.llm"] },
  services: ["llm", "link"],
  color: "clay",
  desk: false,
  fills: ["events"],
});
/** 活动: came with pol, a default of the city's. */
export const EVENTS = listing("pol", "events", "活动", "1.0.0", { at: 0, summary: "城里的活动", icon: "a-cal", category: "活动" });
/** 播客: taken down in this city, and installed here. */
export const CAST = listing(AUTHOR, "cast", "播客", "1.0.0", { color: "green" });
/** 大使馆: for the coordinators only. */
export const EMBASSY = listing("pol", "embassy", "大使馆", "1.0.0", { at: 0, summary: "城的职务", for: ["coordinator"] });

export const MARKET: Market = {
  listings: [AIDE, NOTES, MINUTES, MEMO_APP, EVENTS, EMBASSY, AIDE_OLD],
  defaults: new Set([EVENTS.id]),
  notDefault: new Set(),
  deskShown: new Set(),
  deskHidden: new Set(),
  takenDown: new Set([CAST.id]),
  withdrawn: new Set(),
  down: [CAST],
};

export const EMPTY_MARKET: Market = {
  listings: [],
  defaults: new Set(),
  notDefault: new Set(),
  deskShown: new Set(),
  deskHidden: new Set(),
  takenDown: new Set(),
  withdrawn: new Set(),
  down: [],
};

/** The city with the person in it, a coordinator or not. */
export function town(coordinator: boolean): City {
  return {
    did: CITY,
    chain: [],
    terms: [],
    state: {
      residents: new Set([ME, AUTHOR]),
      roles: new Map(coordinator ? [[ME, new Set(["coordinator"] as const)]] : []),
      proposals: [],
    },
  };
}

function installed(l: Listing, over: Partial<AppStatus> = {}): AppStatus {
  return {
    id: l.id,
    city: CITY,
    publisher: l.publisher,
    name: l.name,
    title: l.title,
    version: l.version,
    listing: l.cid,
    code: l.code,
    grants: l.grants,
    services: l.services,
    byDefault: false,
    icon: l.icon,
    color: l.color,
    for: l.for,
    desk: l.desk,
    enabled: true,
    error: undefined,
    waiting: undefined,
    client: false,
    ...over,
  };
}

export const APPS: readonly AppStatus[] = [
  installed(AIDE_OLD, { waiting: { version: "0.1.2", listing: AIDE.cid, grants: THREAD, services: [] } }),
  installed(EVENTS, { byDefault: true }),
  installed(CAST),
  installed(EMBASSY, { byDefault: true }),
  installed(NOTES, { enabled: false }),
];

function part(id: string, name: string, title: string, over: Partial<Shipped> = {}): Shipped {
  return { id, name, title, summary: `${title} summary`, version: "0.3.1", home: undefined, uses: [], grants: {}, running: true, ...over };
}

export const SHIPPED: readonly Shipped[] = [
  part("keys", "@pol/device/keys", "签名", { grants: { keys: { types: [] } } }),
  part("views", "@pol/device/views", "插槽", { uses: ["store"] }),
  part("app-workshop", "@pol/app-workshop", "工坊", {
    home: "/workshop",
    uses: ["views", "store"],
    grants: { keys: { types: ["app/default"] } },
  }),
  part("upgrade", "@pol/upgrade/device", "升级", { running: false, version: "" }),
  part("odd", "@pol/odd", "odd", { summary: "", version: "" }),
];

export const SERVICES: readonly ServiceStatus[] = [
  { name: "llm", sources: [], chosen: undefined, active: undefined },
  { name: "link", sources: [], chosen: undefined, active: "host" },
];
