// @vitest-environment happy-dom

import { CAPABILITIES_OFF, cell } from "@pol/app-kit";
import { domain } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { Ev, EvCity, EventsSnap, OsRecord } from "../src/model.ts";
import { person, rec } from "./screens/data.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const {
  EventsCard,
  EventsFeatured,
  EventsFeaturedQuick,
  EventsNextQuick,
  EventsSeasons,
  EventsSeasonsQuick,
  EventsTimeline,
  EventsTimelineQuick,
  EventsWeek,
  EventsWeekQuick,
  featuredEvent,
  MINE,
  nextEvents,
  nextOnly,
  nextOptions,
  rowState,
  SEASON_TILES,
  shownSeasons,
  venueCode,
  WHOLE_CITY,
} = await import("../src/client/card.tsx");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const HOST = "did:zu:host";
const ME = "did:zu:me";
const OTHER = "did:zu:other";
const CITY = "did:zu:city";
const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 11, 4, 9);
const MARK = { icon: "p-theatre", ground: "p-theatre" };
const t = domain("events");

const city: EvCity = { id: CITY, name: "City", loaded: true, members: new Set([HOST, ME]), member: true, reviewer: false };

const goingOf = (...who: string[]): ReadonlyMap<string, OsRecord> => new Map(who.map((w) => [w, rec("ev/join", w, NOW - HOUR)]));

function ev(key: string, title: string, start: number, over: Partial<Ev> = {}): Ev {
  const id = `${HOST}~${key}`;
  return {
    id,
    host: HOST,
    by: HOST,
    at: NOW - HOUR,
    title,
    about: "",
    place: "Shared Kitchen",
    start,
    end: start + 2 * HOUR,
    tz: "UTC",
    scope: "public",
    polis: CITY,
    state: "",
    stateAt: 0,
    stateFrom: "",
    sequence: 0,
    updated: NOW - HOUR,
    agenda: [],
    steps: [],
    cover: "",
    coverType: "",
    image: "",
    srcHosts: [],
    tint: "teal",
    motif: "rings",
    crew: [],
    mods: [],
    guests: [],
    medal: "",
    frame: "stamp",
    going: new Map(),
    here: new Map(),
    seen: new Map(),
    badges: new Map(),
    review: "ok",
    why: "",
    reviewRec: "",
    reviewBy: "",
    reviewAt: 0,
    leads: [],
    lead: "",
    src: null,
    hosts: [HOST],
    hostLog: [{ at: Number.NEGATIVE_INFINITY, id, by: HOST, hosts: [HOST] }],
    plan: null,
    approve: false,
    checkin: "off",
    checkinCode: "",
    tags: [],
    people: new Map(),
    checked: new Map(),
    atStart: new Set(),
    removed: false,
    removedBy: "",
    removedRec: "",
    everListed: true,
    key,
    cap: null,
    pending: false,
    capabilities: CAPABILITIES_OFF,
    ...over,
  };
}

const worldOf = (events: readonly Ev[]): ReadonlyMap<string, Ev> => new Map(events.map((e) => [e.id, e]));

const snapOf = (events: readonly Ev[], over: Partial<EventsSnap> = {}): EventsSnap => ({
  loaded: true,
  me: ME,
  world: worldOf(events),
  gone: new Set(),
  city,
  pref: {},
  reviewSeen: { since: 0, ids: {} },
  joinSeen: { since: 0, ids: {} },
  ...over,
});

let root: Root | undefined;
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
});

type Widget = typeof EventsCard;

function draw(Widget: Widget, snap: EventsSnap, files: Readonly<Record<string, string>> = {}, choice?: string): HTMLElement {
  const box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  act(() =>
    root?.render(
      <Widget
        {...standardKit({ useFile: (cid: string) => files[cid] })}
        size="large"
        mark={MARK}
        name="Widget"
        {...(choice !== undefined ? { choice } : {})}
        useEvents={hookOf(cell(snap))}
        useClock={hookOf(cell(NOW))}
        t={t}
      />,
    ),
  );
  return box;
}

const text = (box: ParentNode, selector: string): string | undefined => box.querySelector(selector)?.textContent ?? undefined;
const texts = (box: ParentNode, selector: string): (string | null)[] => [...box.querySelectorAll(selector)].map((x) => x.textContent);

test("接下来 lists the city's events that are not over, the one starting first before the others, five at most", () => {
  const coming = ["dinner", "night", "walk", "talk", "read", "run"].map((k, i) => ev(k, k, NOW + (i + 1) * 10 * HOUR));
  const world = worldOf([
    ...coming.toReversed(),
    ev("past", "past", NOW - 30 * HOUR),
    ev("off", "off", NOW + HOUR, { state: "cancelled" }),
    ev("link", "link", NOW + HOUR, { scope: "link" }),
    ev("wait", "wait", NOW + HOUR, { review: "wait" }),
    ev("else", "else", NOW + HOUR, { polis: "did:zu:else" }),
  ]);
  expect(nextEvents(world, city, NOW).map((e) => e.title)).toEqual(["dinner", "night", "walk", "talk", "read"]);
  expect(nextEvents(world, city, NOW, coming[0]).map((e) => e.title)).toEqual(["night", "walk", "talk", "read", "run"]);
  expect(nextEvents(world, null, NOW)).toEqual([]);
});

test("a row says the person is going when on the list, the list is full when its cap is reached without them, else nothing", () => {
  expect(rowState(ev("a", "a", NOW, { going: goingOf(ME) }), ME)).toBe("going");
  expect(rowState(ev("a", "a", NOW, { going: goingOf(ME, OTHER), cap: 2 }), ME)).toBe("going");
  expect(rowState(ev("a", "a", NOW, { going: goingOf(OTHER), cap: 1 }), ME)).toBe("full");
  expect(rowState(ev("a", "a", NOW, { going: goingOf(OTHER), cap: 2 }), ME)).toBe("");
  expect(rowState(ev("a", "a", NOW, { going: goingOf(OTHER) }), ME)).toBe("");
  expect(rowState(ev("a", "a", NOW, { going: goingOf(OTHER), cap: 1 }), "")).toBe("full");
});

test("下一场 is an event under way, else the soonest on the city's calendar or the person's own, not over, cancelled or taken away", () => {
  const mine = ev("mine", "mine", NOW + 30 * HOUR, { going: goingOf(ME) });
  const hosted = ev("hosted", "hosted", NOW + 20 * HOUR, { hosts: [ME] });
  const theirs = ev("theirs", "theirs", NOW + 10 * HOUR, { going: goingOf(OTHER) });
  const skipped = [
    ev("past", "past", NOW - 30 * HOUR, { going: goingOf(ME) }),
    ev("off", "off", NOW + HOUR, { going: goingOf(ME), state: "cancelled" }),
    ev("gone", "gone", NOW + HOUR, { going: goingOf(ME), removed: true }),
    ev("season", "season", NOW - 30 * HOUR, { kind: "season", end: NOW + 300 * HOUR }),
    ev("link", "link", NOW + HOUR, { scope: "link" }),
    ev("else", "else", NOW + HOUR, { polis: "did:zu:else" }),
  ];
  expect(featuredEvent(worldOf([mine, hosted, theirs, ...skipped]), city, ME, NOW)?.title).toBe("theirs");
  expect(featuredEvent(worldOf([mine, hosted, ...skipped]), city, ME, NOW)?.title).toBe("hosted");
  const live = ev("live", "live", NOW - HOUR, { going: goingOf(OTHER) });
  expect(featuredEvent(worldOf([live, theirs, mine]), city, ME, NOW)?.title).toBe("live");
  const mineLive = ev("mine-live", "mine live", NOW - 2 * HOUR + 1, { going: goingOf(ME) });
  expect(featuredEvent(worldOf([live, mineLive]), city, ME, NOW)?.title).toBe("mine live");
  const same = ev("a-same", "same", NOW + 30 * HOUR);
  expect(featuredEvent(worldOf([same, mine]), city, ME, NOW)?.title).toBe("mine");
  expect(featuredEvent(worldOf([theirs]), city, "", NOW)?.title).toBe("theirs");
  const linked = ev("linked", "linked", NOW + HOUR, { scope: "link", going: goingOf(ME) });
  expect(featuredEvent(worldOf([linked, theirs]), city, ME, NOW)?.title).toBe("linked");
  expect(featuredEvent(worldOf(skipped), city, ME, NOW)).toBeUndefined();
  expect(featuredEvent(worldOf([]), city, ME, NOW)).toBeUndefined();
});

test("接下来 draws its head, a dated row per event with the person's state, and a link to all events, leaving out 下一场's", () => {
  const box = draw(
    EventsCard,
    snapOf([
      ev("now", "Under Way", NOW - HOUR),
      ev("dinner", "Community Dinner", NOW + 10 * HOUR, { going: goingOf(ME) }),
      ev("night", "Hardware Night", NOW + 34 * HOUR, { going: goingOf(OTHER), cap: 1, place: "" }),
      ev("walk", "City Walk", NOW + 58 * HOUR),
    ]),
  );
  expect(box.querySelector(".dc")?.hasAttribute("data-tinted")).toBe(false);
  expect(text(box, ".dc-head-title")).toBe("Widget");
  expect(texts(box, ".ev-w-name")).toEqual(["Community Dinner", "Hardware Night", "City Walk"]);
  expect(texts(box, ".ev-w-wd")).toEqual([t("Today"), "周六", "周日"]);
  expect(texts(box, ".ev-w-d")).toEqual(["4", "5", "6"]);
  expect(box.querySelectorAll(".ev-w-date[data-today]").length).toBe(1);
  expect(texts(box, ".ev-w-meta")).toEqual(["19:00 · Shared Kitchen", "19:00", "19:00 · Shared Kitchen"]);
  expect(texts(box, ".ev-w-state")).toEqual([t("Signed up"), t("List full")]);
  expect(box.querySelector(".ev-w-state.ok")?.textContent).toBe(t("Signed up"));
  const rows = [...box.querySelectorAll(".ev-w-row")].map((a) => a.getAttribute("href"));
  expect(rows.every((href) => href?.startsWith("/events/"))).toBe(true);
  expect(new Set(rows).size).toBe(3);
  expect(box.querySelector(".dc-more")?.getAttribute("href")).toBe("/events");
  expect(text(box, ".dc-more")).toBe(t("All Events"));
});

test("with no event coming 接下来 says so and leads to the calendar; before the records are read it says nothing", () => {
  const none = draw(EventsCard, snapOf([]));
  expect(text(none, ".dc-title")).toBe(t("No upcoming events"));
  expect(none.querySelector(".dc-lead")?.getAttribute("href")).toBe("/events");
  expect(none.querySelector(".ev-w-row")).toBeNull();
  act(() => root?.unmount());
  const unread = draw(EventsCard, snapOf([], { loaded: false }));
  expect(unread.querySelector(".dc-title")).toBeNull();
  expect(unread.querySelector(".dc-head")).not.toBeNull();
});

test("下一场 for a guest draws the cover, when it starts, that they signed up, what and where, and their ticket", () => {
  const box = draw(EventsFeatured, snapOf([ev("night", "Hardware Night", NOW + 10 * HOUR, { going: goingOf(ME) })]));
  expect(box.querySelector(".ev-w-ground")).not.toBeNull();
  expect(box.querySelector(".dc-head")?.hasAttribute("data-light")).toBe(false);
  expect(text(box, ".ev-w-when")).toBe(`${t("Today")} 19:00`);
  expect(text(box, ".ev-w-chip")).toBe(t("Signed up"));
  expect(text(box, ".ev-w-title")).toBe("Hardware Night");
  expect(text(box, ".ev-w-place")).toBe("Shared Kitchen");
  const page = box.querySelector(".ev-w-said")?.getAttribute("href") ?? "";
  expect(page).toMatch(/^\/events\/.+/);
  expect(box.querySelector(".ev-w-cover")?.getAttribute("href")).toBe(page);
  expect(box.querySelector(".ev-w-ticket")?.getAttribute("href")).toBe(`${page}/ticket`);
  expect(text(box, ".ev-w-ticket")).toBe(t("Ticket", { $ctx: "Link: view your own ticket (QR code) for this event" }));
  expect(box.querySelector(".ev-w-stats")).toBeNull();
});

test("下一场 draws the event's kept cover, or the picture of an event taken in, and says tomorrow's day", () => {
  const kept = draw(
    EventsFeatured,
    snapOf([ev("night", "Hardware Night", NOW + 34 * HOUR, { going: goingOf(ME), cover: "bafy", coverType: "image/jpeg" })]),
    { bafy: "blob:cover" },
  );
  expect(kept.querySelector(".ev-w-img")?.getAttribute("src")).toBe("blob:cover");
  expect(text(kept, ".ev-w-when")).toBe(`${t("Tomorrow")} 19:00`);
  act(() => root?.unmount());
  const src = { from: "luma", id: "x", url: "https://example.org/e", group: "", host: "", seen: 0, gid: "", series: "" };
  const taken = draw(
    EventsFeatured,
    snapOf([ev("night", "Hardware Night", NOW - HOUR, { going: goingOf(ME), src, image: "https://example.org/c.jpg" })]),
  );
  expect(taken.querySelector(".ev-w-img")?.getAttribute("src")).toBe("https://example.org/c.jpg");
  expect(text(taken, ".ev-w-when")).toBe(t("Happening now"));
});

test("下一场 for a host draws the tinted card with its numbers, check-in and the list; pending sign-ups when it takes approvals", () => {
  const people = new Map([
    [OTHER, person(OTHER, "checked", NOW - HOUR)],
    ["did:zu:wait", person("did:zu:wait", "pending", NOW - HOUR)],
  ]);
  const hosted = ev("night", "Hardware Night", NOW + 10 * HOUR, { hosts: [ME], going: goingOf(OTHER, HOST), people, approve: true });
  const box = draw(EventsFeatured, snapOf([hosted]));
  expect(box.querySelector(".dc")?.hasAttribute("data-tinted")).toBe(true);
  expect(text(box, ".ev-w-kicker")).toBe(t("{when} · You host", { when: `${t("Today")} 19:00` }));
  expect(text(box, ".ev-w-title")).toBe("Hardware Night");
  expect(texts(box, ".ev-w-stat-l")).toEqual([t("Signed up"), t("Checked in"), t("Pending approval")]);
  expect(texts(box, ".ev-w-stat-n")).toEqual(["2", "1", "1"]);
  expect(box.querySelector(".ev-w-stat[data-due]")).not.toBeNull();
  const page =
    box
      .querySelector(".ev-w-host")
      ?.getAttribute("href")
      ?.replace(/\/manage$/, "") ?? "";
  expect(page).toMatch(/^\/events\/.+/);
  expect([...box.querySelectorAll(".ev-w-btn")].map((a) => a.getAttribute("href"))).toEqual([
    `${page}/checkin`,
    `${page}/manage/guests/pending`,
  ]);
  expect(texts(box, ".ev-w-btn")).toEqual([
    t("Scan Tickets", { $ctx: "Button: the host scans arriving guests' tickets on the check-in page" }),
    t("Guests", { $ctx: "Manage page tab: the people who signed up" }),
  ]);
  expect(box.querySelector(".ev-w-ticket")).toBeNull();
  act(() => root?.unmount());
  const open = draw(EventsFeatured, snapOf([{ ...hosted, approve: false, people: new Map() }]));
  expect(texts(open, ".ev-w-stat-l")).toEqual([t("Signed up"), t("Checked in")]);
  expect(open.querySelectorAll(".ev-w-btn")[1]?.getAttribute("href")).toMatch(/\/manage\/guests$/);
});

test("下一场 draws an event the person is not on the list of with its cover, when and where, but no chip or ticket", () => {
  const box = draw(
    EventsFeatured,
    snapOf([ev("theirs", "Theirs", NOW + HOUR, { going: goingOf(OTHER), cover: "bafy", coverType: "image/jpeg" })]),
    {
      bafy: "blob:poster",
    },
  );
  expect(box.querySelector(".ev-w-img")?.getAttribute("src")).toBe("blob:poster");
  expect(text(box, ".ev-w-title")).toBe("Theirs");
  expect(text(box, ".ev-w-when")).toBe(`${t("Today")} 10:00`);
  expect(box.querySelector(".ev-w-chip")).toBeNull();
  expect(box.querySelector(".ev-w-ticket")).toBeNull();
});

test("with no event to come 下一场 still draws, says so, and leads to all events", () => {
  const box = draw(EventsFeatured, snapOf([ev("past", "Past", NOW - 30 * HOUR)]));
  expect(text(box, ".dc-head-title")).toBe("Widget");
  expect(text(box, ".ev-w-none")).toBe(t("No upcoming events"));
  expect(box.querySelector(".dc-more")?.getAttribute("href")).toBe("/events");
  act(() => root?.unmount());
  const unread = draw(EventsFeatured, snapOf([], { loaded: false }));
  expect(text(unread, ".ev-w-none")).toBe("");
});

const DAY = 24 * HOUR;
const season = (key: string, title: string, start: number, days: number, over: Partial<Ev> = {}): Ev =>
  ev(key, title, start, { kind: "season", end: start + days * DAY, ...over });

test("主题季 shows the city's Seasons that are not over, the first to start before the others, four at most", () => {
  const on = season("on", "Opening", NOW - 20 * DAY, 50);
  const later = ["a", "b", "c", "d"].map((k, i) => season(k, k, NOW + (i + 1) * 10 * DAY, 30));
  const world = worldOf([
    ...later.toReversed(),
    on,
    season("done", "Done", NOW - 60 * DAY, 30),
    season("off", "Off", NOW + DAY, 30, { state: "cancelled" }),
    season("else", "Else", NOW + DAY, 30, { polis: "did:zu:else" }),
    ev("plain", "Plain", NOW + HOUR),
  ]);
  expect(shownSeasons(world, city, NOW).map((e) => e.title)).toEqual(["Opening", "a", "b", "c"]);
  expect(shownSeasons(world, city, NOW)).toHaveLength(SEASON_TILES);
});

test("主题季 draws each Season's cover, name, days and events, marks the one on now, and leads to its page", () => {
  const on = season("on", "ETHChiangmai Opening", NOW - 20 * DAY, 50, { cover: "bafy", coverType: "image/jpeg" });
  const next = season("next", "Longevity Month", NOW + 10 * DAY, 30);
  const box = draw(
    EventsSeasons,
    snapOf([on, next, ev("talk", "Talk", NOW + HOUR, { season: on.id }), ev("walk", "Walk", NOW + 2 * HOUR, { season: on.id })]),
    { bafy: "blob:season" },
  );
  expect(texts(box, ".ev-w-name")).toEqual(["ETHChiangmai Opening", "Longevity Month"]);
  const meta = texts(box, ".ev-w-meta");
  expect(meta[0]).toMatch(new RegExp(`${t("{n, plural, one {# event} other {# events}}", { n: 2 })}$`));
  expect(meta[1]).toMatch(new RegExp(`${t("{n, plural, one {# event} other {# events}}", { n: 0 })}$`));
  expect(box.querySelector(".ev-w-season .ev-w-img")?.getAttribute("src")).toBe("blob:season");
  expect(texts(box, ".ev-w-season-on")).toEqual([t("Happening now")]);
  const links = [...box.querySelectorAll(".ev-w-season")].map((a) => a.getAttribute("href"));
  expect(links.every((href) => href?.startsWith("/events/"))).toBe(true);
  act(() => root?.unmount());
  const none = draw(EventsSeasons, snapOf([ev("plain", "Plain", NOW + HOUR)]));
  expect(text(none, ".ev-w-none")).toBe(t("No Seasons on now or coming"));
});

test("接下来 set by 编辑小组件 lists the person's own, or a Season's on the city's calendar; a Season gone or cancelled, the whole city", () => {
  const fest = season("fest", "Winter Fest", NOW - DAY, 30);
  const past = season("past", "Last Year", NOW - 400 * DAY, 30);
  const mine = ev("dinner", "Community Dinner", NOW + 10 * HOUR, { going: goingOf(ME) });
  const inFest = ev("walk", "City Walk", NOW + 30 * HOUR, { season: fest.id });
  const other = ev("talk", "Talk", NOW + 5 * HOUR);
  const world = worldOf([fest, past, mine, inFest, other]);
  const titles = (only: ReturnType<typeof nextOnly>): string[] => nextEvents(world, city, NOW, undefined, only).map((e) => e.title);
  expect(titles(nextOnly(world, city, ME, MINE))).toEqual(["Community Dinner"]);
  expect(titles(nextOnly(world, city, "", MINE))).toEqual([]);
  expect(titles(nextOnly(world, city, ME, fest.id))).toEqual(["City Walk"]);
  expect(nextOnly(world, city, ME, other.id)).toBeUndefined();
  expect(nextOnly(world, city, ME, "gone")).toBeUndefined();
  expect(nextOnly(world, city, ME, WHOLE_CITY)).toBeUndefined();
  expect(nextOnly(worldOf([{ ...fest, state: "cancelled" }]), city, ME, fest.id)).toBeUndefined();

  const options = nextOptions({ world, city }, NOW, (s) => s);
  expect(options.map((one) => [one.value, one.label])).toEqual([
    [WHOLE_CITY, "Whole City"],
    [MINE, "My Events"],
    [fest.id, "Winter Fest"],
  ]);
  expect(options[2]?.note).toBeTruthy();

  const box = draw(EventsCard, snapOf([fest, mine, inFest, other]), {}, fest.id);
  expect(text(box, ".dc-head-title")).toBe("Winter Fest");
  expect(box.querySelector(".dc-head-name")?.getAttribute("href")).toMatch(/^\/events\/./);
  expect(texts(box, ".ev-w-name")).toEqual(["City Walk"]);
  act(() => root?.unmount());
  const own = draw(EventsCard, snapOf([fest, mine, inFest, other]), {}, MINE);
  expect(text(own, ".dc-head-title")).toBe(t("My Events"));
  expect(texts(own, ".ev-w-name")).toEqual(["Community Dinner"]);
});

type QuickWidget = typeof EventsFeaturedQuick;

function drawWithFace(
  Widget: Widget,
  snap: EventsSnap,
  opts: {
    readonly size?: "medium" | "large";
    readonly join?: (id: string) => void;
    readonly leave?: (id: string) => void;
  } = {},
): HTMLElement {
  const box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  act(() =>
    root?.render(
      <Widget
        {...standardKit({ useFile: () => undefined })}
        size={opts.size ?? "large"}
        mark={MARK}
        name="Widget"
        useEvents={hookOf(cell(snap))}
        useClock={hookOf(cell(NOW))}
        {...(opts.join ? { join: opts.join } : {})}
        {...(opts.leave ? { leave: opts.leave } : {})}
        t={t}
      />,
    ),
  );
  return box;
}

function drawQuick(
  Quick: QuickWidget,
  snap: EventsSnap,
  opts: {
    readonly choice?: string;
    readonly join?: (id: string) => void;
    readonly leave?: (id: string) => void;
    readonly go?: (href: string) => void;
    readonly close?: () => void;
  } = {},
): HTMLElement {
  const box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  act(() =>
    root?.render(
      <Quick
        {...standardKit({ useFile: () => undefined })}
        mark={MARK}
        name="Quick"
        {...(opts.choice !== undefined ? { choice: opts.choice } : {})}
        close={opts.close ?? (() => {})}
        go={opts.go ?? (() => {})}
        useEvents={hookOf(cell(snap))}
        useClock={hookOf(cell(NOW))}
        {...(opts.join ? { join: opts.join } : {})}
        {...(opts.leave ? { leave: opts.leave } : {})}
        t={t}
      />,
    ),
  );
  return box;
}

test("City Now renders host check-in radial ring, multi-venue live elevation across venues, and boarding stub in-place sign-up", () => {
  expect(venueCode("Library 3F")).toBe("LIB");
  expect(venueCode("Shared Kitchen")).toBe("SHK");
  expect(venueCode("Teak Pavilion Courtyard")).toBe("TPC");

  const people = new Map([[OTHER, person(OTHER, "checked", NOW - HOUR)]]);
  const hosted = ev("host-gate", "Host Gate", NOW - HOUR, { hosts: [ME], going: goingOf(OTHER, HOST), people });
  const hostBox = draw(EventsFeatured, snapOf([hosted]));
  expect(text(hostBox, ".ev-host-ring-pct")).toBe("50%");
  expect([...hostBox.querySelectorAll(".ev-w-btn")].every((el) => el.hasAttribute("data-no-quick"))).toBe(true);
  act(() => root?.unmount());

  const liveLib = ev("lib-live", "Reading Salon", NOW - HOUR, { place: "Library 3F" });
  const livePav = ev("pav-live", "Teak Circle", NOW - 30 * 60_000, { place: "Commons Pavilion" });
  const nextLab = ev("lab-next", "Biosensor Bench", NOW + 2 * HOUR, { place: "Longevity Hall" });
  const multiBox = drawWithFace(EventsFeatured, snapOf([liveLib, livePav, nextLab]));
  expect(multiBox.querySelectorAll(".ev-bldg-col")).toHaveLength(3);
  expect(texts(multiBox, ".ev-bldg-code")).toEqual(["LIB", "COP", "LOH"]);
  expect(multiBox.querySelectorAll(".ev-live-dot").length).toBeGreaterThanOrEqual(2);
  expect(multiBox.querySelectorAll(".ev-mini-prog > i").length).toBe(2);
  act(() => root?.unmount());

  const joined: string[] = [];
  const stubLead = ev("stub-lead", "Morning Biomarkers", NOW + 2 * HOUR, { place: "Longevity 3F" });
  const stubLater1 = ev("stub-l1", "Afternoon Tea", NOW + 26 * HOUR, { place: "Teak Yard" });
  const stubLater2 = ev("stub-l2", "Night Synth", NOW + 50 * HOUR, { place: "Studio" });
  const stubBox = drawWithFace(EventsFeatured, snapOf([stubLead, stubLater1, stubLater2]), {
    join: (id) => joined.push(id),
  });
  expect(stubBox.querySelector(".ev-boarding-stub")).not.toBeNull();
  expect(stubBox.querySelector(".ev-stub-perf")).not.toBeNull();
  expect(text(stubBox, ".ev-stub-clock")).toBe("11:00");
  expect(texts(stubBox, ".ev-stub-row-name")).toEqual(["Afternoon Tea", "Night Synth"]);
  const joinBtn = stubBox.querySelector("button.ev-join-btn") as HTMLButtonElement;
  expect(joinBtn).not.toBeNull();
  act(() => joinBtn.click());
  expect(joined).toEqual([stubLead.id]);
});

test("This Week draws 7 Mon-Sun stacked bars separating recurring series from one-off talks and marks peak count", () => {
  const oneOff1 = ev("fri-1", "Longevity Keynote", NOW + HOUR);
  const oneOff2 = ev("fri-2", "Hardware Demo", NOW + 3 * HOUR);
  const recSeries = ev("fri-rec", "Morning Run", NOW - HOUR, { series: "run-weekly" });
  const wedRec = ev("wed-rec", "Tea Standup", NOW - 2 * DAY, { title: "↻ Tea Standup" });
  const box = drawWithFace(EventsWeek, snapOf([oneOff1, oneOff2, recSeries, wedRec]));
  expect(box.querySelectorAll(".ev-wk-col")).toHaveLength(7);
  expect(text(box, ".dc-head-aside")).toBe(t("Peak · {n}", { n: 3 }));
  expect(texts(box, ".ev-wk-count")).toEqual(["0", "0", "1", "0", "3", "0", "0"]);
  const friCol = box.querySelectorAll(".ev-wk-col")[4];
  expect(friCol?.hasAttribute("data-today")).toBe(true);
  expect(friCol?.hasAttribute("data-peak")).toBe(true);
  expect(friCol?.querySelector(".ev-wk-series")).not.toBeNull();
  expect(friCol?.querySelector(".ev-wk-fresh")).not.toBeNull();
});

test("Today’s Pulse draws the 07:00-22:00 SVG curve, updates scrubber tooltip on pointermove, packs venue lanes, and handles quiet days", () => {
  const morning = ev("tl-1", "Biomarkers", NOW + HOUR, { place: "Library 3F" });
  const eclipsed = ev("tl-2", "Eclipsed Subsession", NOW + HOUR + 10 * 60_000, {
    end: NOW + 2 * HOUR,
    place: "Library 3F",
  });
  const recurringAfternoon = ev("tl-3", "Reading Group", NOW + 4 * HOUR, { place: "Library 3F", series: "read" });
  const pavilion = ev("tl-4", "Pavilion Circle", NOW + 6 * HOUR, { place: "Teak Pavilion" });
  const box = drawWithFace(EventsTimeline, snapOf([morning, eclipsed, recurringAfternoon, pavilion]));

  expect(box.querySelector(".ev-pulse-svg polyline.ev-pulse-line")).not.toBeNull();
  expect(box.querySelector(".ev-pulse-orb")).not.toBeNull();
  expect(box.querySelectorAll(".ev-pulse-lane")).toHaveLength(2);
  expect(box.querySelectorAll(".ev-pulse-lane")[0]?.querySelectorAll(".ev-pulse-pill")).toHaveLength(2);
  expect(box.querySelector('.ev-pulse-pill[data-kind="series"]')?.textContent).toContain("↻");

  const stage = box.querySelector(".ev-pulse-stage") as HTMLElement;
  vi.spyOn(stage, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: 600,
    bottom: 40,
    width: 600,
    height: 40,
    toJSON: () => ({}),
  });
  const EvCtor = typeof PointerEvent === "function" ? PointerEvent : MouseEvent;
  act(() => {
    stage.dispatchEvent(new EvCtor("pointermove", { bubbles: true, clientX: 120 }));
  });
  expect(box.querySelector(".ev-pulse-wrap")?.hasAttribute("data-scrubbing")).toBe(true);
  expect(text(box, ".ev-pulse-tip")).toContain("10:00");
  act(() => {
    stage.dispatchEvent(new EvCtor("pointerout", { bubbles: true, relatedTarget: document.body }));
  });
  expect(box.querySelector(".ev-pulse-wrap")?.hasAttribute("data-scrubbing")).toBe(false);

  act(() => root?.unmount());
  const tomorrowTalk = ev("tmr", "Tomorrow Salon", NOW + 28 * HOUR);
  const quiet = drawWithFace(EventsTimeline, snapOf([tomorrowTalk]));
  expect(quiet.querySelector(".ev-pulse-lane")).toBeNull();
  expect(text(quiet, ".ev-pulse-next")).toContain("Tomorrow Salon");
});

test("Seasons renders the Braun precision day-tick ruler with active day readout and today's tick lit", () => {
  const active = season("s-on", "Winter Residency", NOW - 11 * DAY, 30);
  const milestone = ev("s-ev", "Summit", NOW + 5 * DAY, { season: active.id });
  const box = drawWithFace(EventsSeasons, snapOf([active, milestone]));
  expect(text(box, ".ev-braun-day")).toBe(t("Day {d} of {total}", { d: 12, total: 30 }));
  expect(box.querySelectorAll(".ev-braun-tick")).toHaveLength(30);
  expect(box.querySelectorAll('.ev-braun-tick[data-state="today"]')).toHaveLength(1);
  expect(box.querySelectorAll('.ev-braun-tick[data-state="event"]')).toHaveLength(1);
});

test("all five quick-look sheets switch tabs or filters, invoke join in-place, and navigate via owner.go", () => {
  const joined: string[] = [];
  const visited: string[] = [];
  const activeSeason = season("qs", "Longevity Season", NOW - 3 * DAY, 20);
  const e1 = ev("q1", "Library Talk", NOW + HOUR, {
    place: "Library 3F",
    about: "Deep dive on metabolic markers.",
    season: activeSeason.id,
  });
  const e2 = ev("q2", "Weekly Tea", NOW + 3 * HOUR, {
    place: "Commons",
    series: "tea-weekly",
  });
  const snap = snapOf([activeSeason, e1, e2]);

  const qFeat = drawQuick(EventsFeaturedQuick, snap, {
    join: (id) => joined.push(id),
    go: (href) => visited.push(href),
  });
  expect(text(qFeat, ".ev-q-about")).toBe("Deep dive on metabolic markers.");
  const tabs = qFeat.querySelectorAll(".ev-q-tab");
  expect(tabs).toHaveLength(2);
  act(() => (tabs[1] as HTMLButtonElement).click());
  expect(text(qFeat, ".ev-q-hero-title")).toBe("Weekly Tea");
  act(() => (qFeat.querySelector('.ev-pill-btn[data-variant="primary"]') as HTMLButtonElement).click());
  expect(joined).toEqual([e2.id]);
  act(() => root?.unmount());

  const qWeek = drawQuick(EventsWeekQuick, snap, { go: (href) => visited.push(href) });
  expect(qWeek.querySelectorAll(".ev-q-row")).toHaveLength(2);
  const hideBtn = [...qWeek.querySelectorAll("button")].find((b) => b.textContent === t("Hide Recurring")) as HTMLButtonElement;
  act(() => hideBtn.click());
  expect(qWeek.querySelectorAll(".ev-q-row")).toHaveLength(1);
  act(() => (qWeek.querySelector(".ev-q-row-main") as HTMLButtonElement).click());
  expect(visited.at(-1)).toMatch(/^\/events\/.+/);
  act(() => root?.unmount());

  const qTime = drawQuick(EventsTimelineQuick, snap);
  expect(qTime.querySelectorAll(".ev-q-row")).toHaveLength(2);
  const venueBtn = [...qTime.querySelectorAll("button")].find((b) => b.textContent === "Library 3F") as HTMLButtonElement;
  act(() => venueBtn.click());
  expect(qTime.querySelectorAll(".ev-q-row")).toHaveLength(1);
  act(() => root?.unmount());

  const qSeason = drawQuick(EventsSeasonsQuick, snap);
  expect(text(qSeason, ".ev-braun-day")).toBe(t("Day {d} of {total}", { d: 4, total: 20 }));
  expect(qSeason.querySelectorAll(".ev-q-row")).toHaveLength(1);
  act(() => root?.unmount());

  const qNext = drawQuick(EventsNextQuick, snap);
  expect(qNext.querySelectorAll(".ev-q-row")).toHaveLength(2);
});
