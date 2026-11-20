// The made-up data every screen of 出品 is drawn under (screens.test.tsx): one
// resident with three apps of their own (one published, in two versions, one
// withdrawn, one the city took down), one app that came with pol and is not
// in their workshop yet, and the city's services. Times are fixed against NOW.

import { appId, type Listing, type PublishedApp, type PublishedStatus } from "@pol/device";

export const NOW = Date.UTC(2026, 10, 20, 12, 0, 0);
const DAY = 86_400_000;

export const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
export const ME = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
/** The name on the person's own card in the city. */
export const MY_NAME = "林夏";
/** Where the page is served: the host an app's address starts with. */
export const HOST = "pol.test";

export const bundle = (inject: string[], grants: object): string =>
  `(require) => ({ inject: ${JSON.stringify(inject)}, grants: ${JSON.stringify(grants)}, apply(ctx) {} })`;

export const MINUTES = bundle(["views", "svc.llm"], { data: { read: ["events/event", "minutes/note"], write: ["minutes/note"] } });
export const MINUTES_NEXT = bundle(["views", "svc.llm", "svc.image"], {
  data: { read: ["events/event", "minutes/note", "recording/file"], write: ["minutes/note"] },
});

function listing(over: Partial<Listing> & Pick<Listing, "name" | "title" | "version">): Listing {
  return {
    id: appId(ME, over.name),
    cid: `bafy-${over.name}-${over.version}`,
    publisher: ME,
    summary: "",
    notes: "",
    code: MINUTES,
    grants: { data: { read: ["events/event", "minutes/note"], write: ["minutes/note"] } },
    services: ["llm"],
    category: "工具",
    icon: "a-sheet",
    color: "blue",
    for: [],
    desk: true,
    at: NOW,
    ...over,
  };
}

function app(status: PublishedStatus, versions: Listing[]): PublishedApp {
  const latest = versions[0] as Listing;
  return { id: latest.id, name: latest.name, latest, versions, first: (versions.at(-1) as Listing).at, status };
}

export const MINUTES_APP = app("published", [
  listing({
    name: "minutes",
    title: "会议纪要",
    summary: "录音转写，整理要点与待办。",
    version: "1.2.0",
    notes: "纪要可配图",
    at: NOW - 2 * DAY,
    category: "记录",
    color: "teal",
  }),
  listing({
    name: "minutes",
    title: "会议纪要",
    summary: "录音转写，整理要点与待办。",
    version: "1.1.0",
    at: NOW - 9 * DAY,
    category: "记录",
    color: "teal",
  }),
]);
export const TAPE_APP = app("withdrawn", [
  listing({
    name: "tape",
    title: "录音带",
    summary: "录下一段，留给城里的人听。",
    version: "0.3.0",
    at: NOW - 30 * DAY,
    icon: "p-heroes",
    services: [],
    grants: {},
  }),
]);
export const QUIZ_APP = app("takenDown", [
  listing({
    name: "quiz",
    title: "问答",
    summary: "每周一题",
    version: "0.1.0",
    at: NOW - 5 * DAY,
    color: "rose",
    services: [],
    grants: {},
  }),
]);
export const APPS: readonly PublishedApp[] = [MINUTES_APP, QUIZ_APP, TAPE_APP];

/** One app that came with pol, as the page's catalogue lists it, and its code. */
export const SHIPPED = {
  name: "almanac",
  title: "历书",
  summary: "每天一条",
  version: "0.1.0",
  category: "工具",
  icon: "a-cal",
  color: "teal",
};
export const ALMANAC = bundle(["views", "store"], { keys: { types: ["almanac/day"] } });

/** The city's services as the service table lists them: llm is loaded here, image is not. */
export const SERVICES = [{ name: "llm", sources: [], chosen: undefined, active: "llm-host" }];
