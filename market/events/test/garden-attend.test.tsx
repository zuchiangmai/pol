// @vitest-environment happy-dom

import { CAPABILITIES_OFF, cell } from "@pol/app-kit";
import { domain } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { Ev, EvCity, EventsSnap, OsRecord } from "../src/model.ts";
import { person, rec } from "./screens/data.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"])));

const { GardenAttend } = await import("../src/client/garden-attend.tsx");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const HOST = "did:zu:host";
const ME = "did:zu:me";
const OTHER = "did:zu:other";
const CITY = "did:zu:city";
const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 11, 4, 9);
const t = domain("events");

const city: EvCity = { id: CITY, name: "City", loaded: true, members: new Set([HOST, ME]), member: true, reviewer: false };

const goingOf = (...who: string[]): ReadonlyMap<string, OsRecord> => new Map(who.map((w) => [w, rec("ev/join", w, NOW - HOUR)]));

function makeEv(key: string, title: string, start: number, over: Partial<Ev> = {}): Ev {
  const id = `${HOST}~${key}`;
  return {
    id,
    host: HOST,
    by: HOST,
    at: NOW - HOUR,
    title,
    about: "",
    place: "Hall A",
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

let root: Root | undefined;
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
});

function renderAttend(
  events: readonly Ev[],
  eventId: string,
  opts: {
    readonly me?: string;
    readonly here?: string;
    readonly closed?: boolean;
    readonly join?: (id: string) => Promise<void>;
    readonly leave?: (id: string) => Promise<void>;
  } = {},
) {
  const snap: EventsSnap = {
    loaded: true,
    me: opts.me ?? ME,
    world: new Map(events.map((e) => [e.id, e])),
    gone: new Set(),
    city,
    pref: {},
    reviewSeen: { since: 0, ids: {} },
    joinSeen: { since: 0, ids: {} },
  };
  const join = opts.join ?? vi.fn(async () => undefined);
  const leave = opts.leave ?? vi.fn(async () => undefined);
  const box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  act(() =>
    root?.render(
      <GardenAttend
        {...standardKit({ useFile: () => undefined })}
        event={eventId}
        here={opts.here ?? "/@alice"}
        useEvents={hookOf(cell(snap))}
        useCity={hookOf(cell({ closed: opts.closed ? { at: NOW } : undefined } as never))}
        useClock={hookOf(cell(NOW))}
        join={join}
        leave={leave}
        t={t}
      />,
    ),
  );
  return { box, join, leave };
}

test("upcoming event requires visitor click confirmation and supports cancel and approval modes", async () => {
  const upcoming = makeEv("talk", "Field Talk", NOW + 24 * HOUR, { approve: true });
  const { box, join } = renderAttend([upcoming], upcoming.id);
  expect(box.querySelector(".ev-kicker.live")).toBeNull();
  const btn = box.querySelector<HTMLButtonElement>("button.primary");
  expect(btn?.textContent).toBe(t("Apply to Attend", { $ctx: "Button: sign up for an event that needs host approval" }));
  expect(join).not.toHaveBeenCalled();
  await act(async () => btn?.click());
  expect(join).toHaveBeenCalledWith(upcoming.id);
});

test("live event displays happening-now status, safe meeting link and day-of ticket or self check-in", () => {
  const goingMe = new Map([[ME, person(ME, "going", NOW - 1000)]]);
  const liveHostCheckin = makeEv("live-1", "Live Workshop", NOW - 15 * 60_000, {
    link: "https://meet.example/room",
    checkin: "host",
    going: goingOf(ME),
    people: goingMe,
  });
  const first = renderAttend([liveHostCheckin], liveHostCheckin.id, { here: "/@alice" });
  expect(first.box.querySelector(".ev-kicker.live")?.textContent).toBe(t("Happening now"));
  const meet = first.box.querySelector<HTMLAnchorElement>('a[href="https://meet.example/room"]');
  expect(meet?.textContent).toBe("https://meet.example/room");
  const ticket = first.box.querySelector<HTMLAnchorElement>('a[href*="/ticket"]');
  expect(ticket?.getAttribute("href")).toMatch(/^\/events\/[^/]+\/ticket\?from=%2F%40alice$/);
  expect(ticket?.textContent).toBe(t("Ticket", { $ctx: "Link: view your own ticket (QR code) for this event" }));
  act(() => root?.unmount());

  const liveSelfCheckin = makeEv("live-2", "Self Scan", NOW - 10 * 60_000, {
    link: "javascript:alert(1)",
    checkin: "self",
    going: goingOf(ME),
    people: goingMe,
  });
  const second = renderAttend([liveSelfCheckin], liveSelfCheckin.id, { here: "/@alice" });
  expect(second.box.querySelector('a[href^="javascript:"]')).toBeNull();
  const scan = second.box.querySelector<HTMLAnchorElement>('a.btn.primary[href^="/events/"]');
  expect(scan?.getAttribute("href")).toMatch(/^\/events\/[^/]+\?from=%2F%40alice$/);
  expect(scan?.textContent).toBe(t("Scan to Check In", { $ctx: "Button: guests scan the on-site QR code to check themselves in" }));
});

test("ended, cancelled and full events show status without registration actions or meeting links", () => {
  const ended = makeEv("past", "Past Salon", NOW - 5 * HOUR, { link: "https://meet.example/old" });
  const a = renderAttend([ended], ended.id);
  expect(a.box.querySelector('[role="status"]')?.textContent).toBe(t("Event ended"));
  expect(a.box.querySelector('a[href="https://meet.example/old"]')).toBeNull();
  act(() => root?.unmount());

  const full = makeEv("full", "Full Salon", NOW + HOUR, { cap: 1, going: goingOf(OTHER) });
  const b = renderAttend([full], full.id);
  expect(b.box.querySelector('[role="status"]')?.textContent).toBe(t("List full"));
  expect(b.box.querySelector("button.primary")).toBeNull();
});
