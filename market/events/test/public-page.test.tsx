// @vitest-environment happy-dom

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CAPABILITIES_OFF, type CapabilityId, type EventCapabilityMap } from "@pol/app-kit";
import { isSafeInternalRoute, keepsInShell } from "@pol/contract/routes";
import { hookOf } from "@pol/ui/testing";
import { act, type ReactNode } from "react";
import { afterEach, describe, expect, expectTypeOf, test, vi } from "vitest";
import type * as CheckinModule from "../src/client/checkin.tsx";
import type { PageProps } from "../src/client/event.tsx";
import type * as PublicModule from "../src/client/public.tsx";
import type { ActionCard, RoleBanner } from "../src/client/public.tsx";
import type * as TicketModule from "../src/client/ticket.tsx";
import type { Ev, EvCity, EventSlotOwner, OsRecord, Person, PublicEventView } from "../src/model.ts";
import { publicEvOf } from "../src/select.ts";
import { anchored, type Drawn, draw, type Setting } from "./face.tsx";

const handed = vi.hoisted(() => [] as [string, PageProps][]);

vi.mock("../src/client/public.tsx", async (importOriginal) => {
  const real = await importOriginal<typeof PublicModule>();
  return {
    ...real,
    PublicPage: (p: PageProps) => {
      handed.push(["public", p]);
      return <real.PublicPage {...p} />;
    },
    Join: (p: PageProps) => {
      handed.push(["join", p]);
      return <real.Join {...p} />;
    },
  };
});
vi.mock("../src/client/ticket.tsx", async (importOriginal) => {
  const real = await importOriginal<typeof TicketModule>();
  return {
    ...real,
    TicketSheet: (p: PageProps) => {
      handed.push(["ticket", p]);
      return <real.TicketSheet {...p} />;
    },
  };
});
vi.mock("../src/client/checkin.tsx", async (importOriginal) => {
  const real = await importOriginal<typeof CheckinModule>();
  return {
    ...real,
    SelfCheckinPage: (p: PageProps) => {
      handed.push(["self", p]);
      return <real.SelfCheckinPage {...p} />;
    },
  };
});

const HOST = "did:zu:host";
const COHOST = "did:zu:cohost";
const GUEST = "did:zu:guest";
const OTHER = "did:zu:other";
const CREW = "did:zu:crew";
const CURATOR = "did:zu:curator";
const COORD = "did:zu:coord";
const ADDED = "did:zu:added";
const STRANGER = "did:zu:stranger";
const CITY = "did:zu:city";
const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 10, 20, 10, 0);
const ID = `${HOST}~k1`;
const VENUE = "venue-secret-123";
const OTHERS_REASON = "名额已满-私密理由";
const MY_REASON = "请补充资料";
const REVIEW_WHY = "地点不对-审核理由";

const city: EvCity = {
  id: CITY,
  name: "本城",
  loaded: true,
  members: new Set([HOST, COHOST, GUEST, OTHER, CREW, CURATOR, COORD]),
  member: true,
  reviewer: false,
  curators: new Set([CURATOR]),
  coordinators: new Set([COORD]),
};

const rec = (type: string, by: string, pending = false): OsRecord => ({
  id: `${type}-${by}`,
  type,
  by,
  key: "",
  links: [],
  body: {},
  at: NOW - HOUR,
  deps: 0,
  path: "",
  pending,
});

const person = (who: string, status: "going" | "pending" | "rejected" | "checked", why = ""): Person => ({
  who,
  status,
  signup: status === "checked" ? "going" : status,
  joinAt: NOW - HOUR,
  okAt: null,
  okBy: "",
  noAt: null,
  noBy: "",
  why,
  checkAt: status === "checked" ? NOW - HOUR : null,
  checkBy: "",
  kind: "",
  start: false,
  recs: [],
  log: [],
});

const on = (...ids: CapabilityId[]): EventCapabilityMap => {
  const map: Record<CapabilityId, EventCapabilityMap[CapabilityId]> = { ...CAPABILITIES_OFF };
  for (const id of ids) map[id] = { enabled: true, source: "record" };
  return map;
};

type When = "before" | "day" | "after" | "cancelled";
const START: Record<When, number> = { before: NOW + 48 * HOUR, day: NOW - 20 * 60_000, after: NOW - 6 * HOUR, cancelled: NOW + 48 * HOUR };

function ev(when: When, over: Partial<Ev> = {}): Ev {
  const start = START[when];
  return {
    id: ID,
    host: HOST,
    by: HOST,
    at: NOW - 2 * HOUR,
    title: "读书会",
    about: "带一本书。",
    place: "天台",
    start,
    end: start + 2 * HOUR,
    tz: "UTC",
    scope: "public",
    polis: CITY,
    state: when === "cancelled" ? "cancelled" : "",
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
    crew: [CREW],
    mods: [],
    guests: [ADDED],
    medal: "",
    frame: "stamp",
    going: new Map([
      [GUEST, rec("ev/join", GUEST)],
      [ADDED, rec("ev/join", ADDED)],
    ]),
    here: new Map(),
    seen: new Map(),
    badges: new Map(),
    review: "ok",
    why: REVIEW_WHY,
    reviewRec: "",
    reviewBy: CURATOR,
    reviewAt: 0,
    leads: [],
    lead: "",
    src: null,
    hosts: [HOST, COHOST],
    hostLog: [{ at: Number.NEGATIVE_INFINITY, id: ID, by: HOST, hosts: [HOST, COHOST] }],
    plan: 20,
    approve: true,
    checkin: "self",
    checkinCode: VENUE,
    tags: [],
    people: new Map([
      [GUEST, person(GUEST, "going")],
      [ADDED, person(ADDED, "going")],
      [OTHER, person(OTHER, "rejected", OTHERS_REASON)],
    ]),
    checked: new Map(),
    atStart: new Set(),
    removed: false,
    removedBy: "",
    removedRec: "",
    everListed: true,
    key: "k1",
    cap: null,
    pending: false,
    capabilities: CAPABILITIES_OFF,
    ...over,
  };
}

const withMe = (e: Ev, me: string, p: Person, pending = false): Ev => ({
  ...e,
  people: new Map([...e.people, [me, pending ? { ...p, pending } : p]]),
  going: p.signup === "going" ? new Map([...e.going, [me, rec("ev/join", me, pending)]]) : e.going,
});

let drawn: Drawn | undefined;
afterEach(() => {
  handed.length = 0;
  drawn?.unmount();
  drawn = undefined;
  document.body.replaceChildren();
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 10)));
};

type Slotted = [string, unknown][];

async function open(e: Ev, me: string, over: Partial<Setting> = {}, sub = ID): Promise<Drawn & { readonly slots: Slotted }> {
  drawn?.unmount();
  document.body.replaceChildren();
  const slots: Slotted = [];
  const renderSlot = ((name: string, owner: unknown): ReactNode => {
    slots.push([name, owner]);
    return <i data-place={name} />;
  }) as Setting["renderSlot"];
  const page = await draw(sub, { me, events: [e], city, now: NOW, title: "events", ...(renderSlot ? { renderSlot } : {}), ...over });
  drawn = page;
  await settle();
  return { ...page, slots };
}

const pub = (box: ParentNode): HTMLElement => {
  const found = box.querySelector(".ev-pub");
  if (!(found instanceof HTMLElement)) throw new Error("no public page");
  return found;
};
const buttons = (box: ParentNode): string[] => [...box.querySelectorAll("button")].map((b) => b.textContent ?? "");
const hrefs = (box: ParentNode | null): string[] => [...(box?.querySelectorAll("a") ?? [])].map((a) => a.getAttribute("href") ?? "");
const placed = (box: ParentNode, name: string): boolean => box.querySelector(`[data-place="${name}"]`) !== null;

describe("the action card evolves with the phase", () => {
  test("before: one not signed up is offered 申请报名 with the count and the plan", async () => {
    const { box, asked } = await open(ev("before"), STRANGER);
    const card = pub(box).querySelector(".ev-act");
    expect(card?.getAttribute("data-phase")).toBe("before");
    expect(card?.textContent).toContain("已报名 2 · 计划 20 人");
    const join = [...(card?.querySelectorAll("button") ?? [])].find((b) => b.textContent === "申请报名");
    join?.click();
    await settle();
    expect(asked).toContainEqual(["join", ID]);
    expect(pub(box).querySelectorAll(".ev-strip")).toHaveLength(1);
  });

  test("before: one going sees their tag, 添加到日历 and 取消报名, and no ticket yet", async () => {
    const { box } = await open(ev("before"), GUEST);
    const card = pub(box).querySelector(".ev-act");
    expect(card?.textContent).toContain("已报名");
    expect(buttons(card as Element)).toEqual(expect.arrayContaining(["取消报名", "添加到日历"]));
    expect(hrefs(card as Element)).not.toContain(`/events/k1/ticket`);
    expect(buttons(card as Element)).not.toContain("扫码签到");
  });

  test("before: one turned down reads their own reason and may ask again", async () => {
    const { box } = await open(withMe(ev("before"), STRANGER, person(STRANGER, "rejected", MY_REASON)), STRANGER);
    const card = pub(box).querySelector(".ev-act");
    expect(card?.textContent).toContain(MY_REASON);
    expect(buttons(card as Element)).toContain("再次报名");
    expect(pub(box).textContent).not.toContain(OTHERS_REASON);
  });

  test("day: the card becomes the pass, with self check-in, and the strip carries the public owner", async () => {
    const { box, slots } = await open(ev("day", { capabilities: on("live") }), GUEST);
    const card = pub(box).querySelector(".ev-act");
    expect(card?.getAttribute("data-phase")).toBe("day");
    expect(buttons(card as Element)).toContain("扫码签到");
    expect(buttons(card as Element)).not.toContain("添加到日历");
    const strip = pub(box).querySelector(".ev-strip");
    expect(strip?.querySelector(`a[href^="/live/"]`)).toBeNull();
    expect(strip?.querySelectorAll('a[href="/events/k1/upload"]')).toHaveLength(1);
    expect([...(strip?.querySelectorAll("[data-place]") ?? [])].map((x) => x.getAttribute("data-place"))).toEqual(["events.strip"]);
    const owner = slots.find(([name]) => name === "events.strip")?.[1];
    expect(owner).toEqual({
      event: { city: CITY, event: ID },
      sub: ID,
      phase: "day",
      surface: "public",
      role: "attendee",
      from: `/events/k1`,
      guestUpload: true,
      uploadTitle: ev("day").title,
    } satisfies EventSlotOwner);
  });

  test("day: with host check-in the pass is the ticket; once checked in it says so", async () => {
    const ticket = await open(ev("day", { checkin: "host" }), GUEST);
    expect(hrefs(pub(ticket.box).querySelector(".ev-act"))).toContain(`/events/k1/ticket`);
    const done = await open(withMe(ev("day"), GUEST, person(GUEST, "checked")), GUEST);
    const card = pub(done.box).querySelector(".ev-act");
    expect(card?.textContent).toContain("已签到");
    expect(buttons(card as Element)).not.toContain("扫码签到");
  });

  test("day: a capability left off takes no room: no 进入现场 and no old live, badge or materials place", async () => {
    const { box, slots } = await open(ev("day"), GUEST);
    expect(pub(box).textContent).not.toContain("进入现场");
    for (const name of ["events.live", "events.poap", "events.materials"]) {
      expect(slots.some(([x]) => x === name)).toBe(false);
    }
  });

  test("after: a visitor can read the full introduction and agenda alongside the recap without opening anything", async () => {
    const agenda = [{ at: 0, who: "Alice", title: "Open questions", by: HOST }];
    const { box } = await open(ev("after", { agenda }), STRANGER);
    const page = pub(box);
    const about = page.querySelector(".ev-about");
    const program = page.querySelector("#ev-agenda");
    expect(box.querySelector(".ev-listcol")?.childElementCount ?? 0).toBe(0);
    expect(page.querySelector(".ev-foot")).toBeNull();
    expect(about?.textContent).toBe("带一本书。");
    expect(program).toBeTruthy();
    expect(page.textContent).toContain("Open questions");
    for (const section of [about, program]) expect(section?.closest("details, [hidden]")).toBeNull();
    expect(page.innerHTML.indexOf('data-place="events.recap"')).toBeLessThan(page.innerHTML.indexOf("带一本书。"));
    expect(page.innerHTML.indexOf("带一本书。")).toBeLessThan(page.innerHTML.indexOf("Open questions"));
  });

  test("after: one who came gets the recap card; one who did not gets none; the flow lifts the recap above the description", async () => {
    const came = await open(withMe(ev("after", { capabilities: on("live") }), GUEST, person(GUEST, "checked")), GUEST);
    const card = pub(came.box).querySelector(".ev-act");
    expect(card?.getAttribute("data-phase")).toBe("after");
    expect(card?.textContent).toContain("已签到");
    expect(placed(pub(came.box), "events.strip")).toBe(true);
    const html = pub(came.box).innerHTML;
    expect(html.indexOf('data-place="events.recap"')).toBeGreaterThan(-1);
    expect(html.indexOf('data-place="events.recap"')).toBeLessThan(html.indexOf("带一本书。"));
    for (const name of ["events.live", "events.poap", "events.materials"]) expect(came.slots.some(([x]) => x === name)).toBe(false);
    expect(pub(came.box).textContent).not.toContain("进入现场");

    const missed = await open(ev("after"), STRANGER);
    expect(pub(missed.box).querySelector(".ev-act")).toBeNull();
    expect(buttons(pub(missed.box))).not.toContain("申请报名");
  });

  test("after: the strip is there for everyone, checked in or not, and its owner decides what to draw", async () => {
    const caps = { capabilities: on() };
    for (const [who, e] of [
      [GUEST, ev("after", caps)],
      [STRANGER, ev("after", caps)],
      ["", ev("after", caps)],
      [STRANGER, withMe(ev("after", caps), STRANGER, person(STRANGER, "going"))],
    ] as const) {
      const page = await open(e, who);
      const strips = pub(page.box).querySelectorAll(".ev-strip");
      expect(strips, who || "nobody").toHaveLength(1);
      expect(placed(strips[0] as Element, "events.strip")).toBe(true);
      expect(page.slots.findLast(([x]) => x === "events.strip")?.[1]).toMatchObject({ phase: "after", surface: "public" });
      expect(pub(page.box).querySelector(".ev-act")).toBeNull();
    }
  });

  test("day: the strip is there for one not signed up and for nobody signed in, too", async () => {
    for (const who of [STRANGER, ""]) {
      const page = await open(ev("day", { capabilities: on() }), who);
      expect(pub(page.box).querySelectorAll(".ev-strip"), who || "nobody").toHaveLength(1);
    }
  });

  test("cancelled: one who never signed up sees the heading alone, with no empty body under it", async () => {
    const { box } = await open(ev("cancelled"), STRANGER);
    const card = pub(box).querySelector(".ev-act");
    expect(card?.textContent).toContain("活动已取消");
    expect(card?.querySelector(".in")).toBeNull();
  });

  test("cancelled: the card only says so; nothing to sign up for, no strip", async () => {
    const { box, slots } = await open(ev("cancelled", { capabilities: on("live") }), GUEST);
    const card = pub(box).querySelector(".ev-act");
    expect(card?.getAttribute("data-phase")).toBe("cancelled");
    expect(card?.textContent).toContain("活动已取消");
    expect(card?.textContent).toContain("你报名了这场活动。");
    expect(card?.querySelectorAll("button, a")).toHaveLength(0);
    expect(slots.some(([x]) => x === "events.strip")).toBe(false);
  });

  test("offline: the person's own sign-up says it is not sent yet", async () => {
    const { box } = await open(withMe(ev("before"), STRANGER, person(STRANGER, "going"), true), STRANGER);
    expect(pub(box).querySelector(".ev-act .unsent")).not.toBeNull();
    const sent = await open(ev("before"), GUEST);
    expect(pub(sent.box).querySelector(".ev-act .unsent")).toBeNull();
  });

  test("leaving shows at once: the page hears the model's next read", async () => {
    const page = await open(ev("before"), GUEST);
    const leave = [...pub(page.box).querySelectorAll("button")].find((b) => b.textContent === "取消报名");
    leave?.click();
    await settle();
    expect(page.asked).toContainEqual(["leave", ID]);
    const people = new Map(ev("before").people);
    people.delete(GUEST);
    page.put({ ...ev("before"), people, going: new Map([[ADDED, rec("ev/join", ADDED)]]) });
    await settle();
    expect(buttons(pub(page.box))).toContain("申请报名");
    expect(pub(page.box).querySelector(".ev-act")?.textContent).toContain("已报名 1 · 计划 20 人");
  });
});

describe("the role banner", () => {
  test("the host sees who they are, the review's word and the way to manage, in a slim banner, not a card", async () => {
    const { box, slots } = await open(ev("before", { review: "no", everListed: false }), HOST);
    const banner = pub(box).querySelector(".ev-banner");
    expect(banner?.getAttribute("data-role")).toBe("host");
    expect(banner?.textContent).toContain("你是发起人");
    expect(banner?.textContent).toContain(REVIEW_WHY);
    expect(hrefs(banner)).toContain(`/events/k1/manage`);
    expect(pub(box).querySelector(".ev-act")).toBeNull();
    expect(slots.find(([x]) => x === "events.banner")?.[1]).toMatchObject({ surface: "public", role: "host", phase: "before" });
  });

  test("a co-host is named as one", async () => {
    const { box } = await open(ev("day"), COHOST);
    const banner = pub(box).querySelector(".ev-banner");
    expect(banner?.getAttribute("data-role")).toBe("steward");
    expect(banner?.textContent).toContain("你是共同发起人");
    expect(buttons(banner as Element)).toContain("现场签到码");
  });

  test("crew are named in the banner, and its place is theirs to fill: 活动 draws no upload of its own", async () => {
    for (const capabilities of [undefined, on()]) {
      const page = await open(ev("day", capabilities ? { capabilities } : {}), CREW);
      const banner = pub(page.box).querySelector(".ev-banner");
      expect(banner?.textContent).toContain("你是本场记录员");
      expect(buttons(banner as Element)).toEqual([]);
      expect(placed(banner as Element, "events.banner")).toBe(true);
      expect(page.slots.find(([x]) => x === "events.banner")?.[1]).toMatchObject({ role: "crew" });
    }
  });

  test("with live, archive and ZuTalk on but none installed, no entry and no empty card is left on any phase", async () => {
    const capabilities = on("live");
    for (const at of ["before", "day", "after"] as const)
      for (const who of [HOST, CREW, GUEST, STRANGER]) {
        const base = ev(at, { capabilities, crew: [CREW] });
        const e = at === "after" ? withMe(base, GUEST, person(GUEST, "checked")) : base;
        const page = await open(e, who, { apps: [], renderSlot: anchored(() => null) });
        const box = pub(page.box);
        expect(box.textContent).not.toMatch(/进入现场|传资料|实时字幕|开启现场/);
        expect(box.querySelector('a[href^="/live/"], a[href^="/archive/"], a[href^="/zutalk"]')).toBeNull();
        const bare = (x: Element): boolean => [...x.children].every((c) => c.matches("[data-slot]") && c.childElementCount === 0);
        for (const x of box.querySelectorAll(".ev-strip, .ev-after > *")) expect(bare(x)).toBe(true);
      }
  });

  test("curators get only the place their apps fill", async () => {
    const { box, slots } = await open(ev("before", { review: "wait" }), CURATOR);
    const banner = pub(box).querySelector(".ev-banner");
    expect(banner?.getAttribute("data-role")).toBe("curator");
    expect(placed(banner as Element, "events.banner")).toBe(true);
    expect(banner?.querySelector(".ev-banner-me")).toBeNull();
    expect(slots.find(([x]) => x === "events.banner")?.[1]).toMatchObject({ role: "curator", surface: "public" });
  });

  test("a coordinator is told the city manages the event and is led to its management page, and may still sign up", async () => {
    const { box, slots } = await open(ev("before", { review: "wait" }), COORD);
    const banner = pub(box).querySelector(".ev-banner");
    expect(banner?.getAttribute("data-role")).toBe("space-admin");
    expect(placed(banner as Element, "events.banner")).toBe(true);
    expect(banner?.querySelector(".ev-banner-me")?.textContent).toContain("本场由本城代管");
    expect(banner?.querySelector('a[href$="/manage"]')).not.toBeNull();
    expect(banner?.textContent).not.toMatch(/你是共同发起人|你是发起人/);
    expect(slots.find(([x]) => x === "events.banner")?.[1]).toMatchObject({ role: "space-admin", surface: "public" });
  });

  test("attendees and visitors have no banner at all", async () => {
    for (const who of [GUEST, STRANGER, ""]) {
      const { box, slots } = await open(ev("day"), who);
      expect(pub(box).querySelector(".ev-banner")).toBeNull();
      expect(slots.some(([x]) => x === "events.banner")).toBe(false);
    }
  });
});

describe("event material links", () => {
  const sample = ev("day", { link: "https://example.org/meeting" });
  const preview = {
    event: ID,
    title: sample.title,
    details: { start: sample.start, tz: sample.tz, place: sample.place, state: "" as const },
  };

  test.each(["", GUEST, HOST])("one click opens intake for %s before the event history arrives and keeps it open", async (me) => {
    const page = await open(sample, me, { events: [], actions: { previewEvent: async () => preview } }, "k1");
    const entry = () => pub(page.box).querySelector<HTMLAnchorElement>('a[href="/events/k1/upload"]');
    const owner = () => page.slots.findLast(([name]) => name === "events.strip")?.[1] as EventSlotOwner;
    const first = entry();
    if (!first) throw new Error("Missing upload entry");
    const current = new URL("https://example.org/events/k1");
    expect(
      keepsInShell(new URL(first.getAttribute("href") ?? "", current), current, {
        button: 0,
        modified: false,
        target: first.target,
        download: first.hasAttribute("download"),
      }),
    ).toBe(false);
    let handled: boolean | undefined;
    document.addEventListener(
      "click",
      (event) => {
        handled = event.defaultPrevented;
        event.preventDefault();
      },
      { once: true },
    );
    act(() => {
      first.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, metaKey: true }));
    });
    expect(handled).toBe(false);
    expect(owner().uploadRequest).toBeUndefined();
    expect(pub(page.box).textContent).toContain(sample.place);
    expect(pub(page.box).querySelector(".ev-act")).toBeNull();
    expect(owner()).toMatchObject({ guestUpload: true, uploadTitle: sample.title, sub: ID, role: "visitor" });
    const primary = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    act(() => {
      first.dispatchEvent(primary);
    });
    expect(primary.defaultPrevented).toBe(true);
    expect(owner().uploadRequest).toBe(1);
    expect(page.went).toEqual([]);
    page.put(sample);
    await settle();
    expect(entry()).toBe(first);
    expect(owner().uploadRequest).toBe(1);
    expect(pub(page.box).querySelectorAll(".ev-strip")).toHaveLength(1);
    expect(pub(page.box).querySelectorAll('a[href="https://example.org/meeting"]')).toHaveLength(1);
    act(() => first.click());
    expect(owner().uploadRequest).toBe(2);
    expect(page.went).toEqual([]);
    expect(page.asked).toEqual([["previewEvent", "k1"]]);
  });

  test("a stale lookup cannot reopen the previous event or show its title on the next route", async () => {
    let complete!: (value: typeof preview) => void;
    const old = new Promise<typeof preview>((resolve) => {
      complete = resolve;
    });
    const page = await open(
      sample,
      "",
      { events: [], actions: { previewEvent: (slug) => (slug === "k1" ? old : Promise.reject(new Error("offline"))) } },
      "k1/upload",
    );
    await page.at("another");
    complete(preview);
    await settle();
    expect(page.box.querySelector(".ev-pub")).toBeNull();
    expect(page.slots.find(([name]) => name === "events.strip")).toBeUndefined();
    page.put(sample);
    await page.at("k1");
    expect(pub(page.box).querySelectorAll(".ev-strip")).toHaveLength(1);
  });

  test("an unsupported lightweight lookup falls back to the local calendar on direct upload", async () => {
    const page = await open(
      sample,
      "",
      {
        events: [],
        actions: {
          previewEvent: async () => {
            throw new Error("unsupported");
          },
        },
      },
      "k1/upload",
    );
    expect(page.box.querySelector(".ev-pub")).toBeNull();
    page.put(sample);
    await settle();
    expect(page.slots.findLast(([name]) => name === "events.strip")?.[1]).toMatchObject({ upload: true, sub: ID });
  });

  test.each(["before", "day", "after"] as const)("a signed-out visitor lands on this event’s upload sheet %s", async (when) => {
    const { box, slots, asked, at } = await open(ev(when), "", {}, "k1/upload");
    expect(pub(box).querySelectorAll(".ev-strip")).toHaveLength(1);
    const owner = () => slots.findLast(([name]) => name === "events.strip")?.[1];
    expect(owner()).toEqual({
      event: { city: CITY, event: ID },
      sub: ID,
      role: "visitor",
      surface: "public",
      phase: when,
      from: "/events/k1",
      guestUpload: true,
      uploadTitle: ev(when).title,
      upload: true,
    } satisfies EventSlotOwner);
    expect(asked).toEqual([]);
    await at("k1");
    expect(owner()).toMatchObject({ guestUpload: true });
    expect(owner()).not.toHaveProperty("upload");
  });

  test("the public page links to upload even before companion apps have loaded", async () => {
    const { box } = await open(ev("before"), "", {
      renderSlot: (name, _owner, options) => (name === "events.strip" ? options?.fallback : null),
    });
    expect(pub(box).querySelector(".ev-strip a")?.getAttribute("href")).toBe("/events/k1/upload");
  });

  test.each([
    ["before", "events.strip", "prepare"],
    ["day", "events.strip", "live"],
    ["after", "events.recap", "recap"],
  ] as const)("the default management tab supports guest review %s the event", async (when, slot, surface) => {
    const { slots } = await open(ev(when), HOST, {}, "k1/manage");
    expect(slots.findLast(([name]) => name === slot)?.[1]).toMatchObject({ surface, sub: ID, guestUpload: true });
  });

  test("a host can also use the upload link before the event", async () => {
    const { slots } = await open(ev("before"), HOST, {}, "k1/upload");
    expect(slots.findLast(([key]) => key === "events.strip")?.[1]).toMatchObject({ role: "host", upload: true, guestUpload: true });
  });

  test("an unavailable upload link gives a reason without requesting a sheet", async () => {
    const closed = hookOf({ did: CITY, name: "City", loaded: true, resident: false, roles: [], closed: NOW });
    for (const [e, settings] of [
      [ev("cancelled"), {}],
      [ev("before", { scope: "polis" }), {}],
      [ev("day", { scope: "link" }), {}],
      [ev("after", { archived: true }), {}],
      [ev("day", { review: "wait" }), {}],
      [ev("day", { review: "no" }), {}],
      [ev("day", { removed: true }), {}],
      [ev("day", { kind: "season" }), {}],
      [ev("day", { pending: true }), {}],
      [ev("day"), { useCity: closed }],
      [ev("day"), { apps: [] }],
    ] as const) {
      const { box, slots } = await open(e, "", settings, "k1/upload");
      expect(box.querySelector(".ev-page > [role=status]")?.textContent).toBeTruthy();
      for (const [, owner] of slots.filter(([key]) => key === "events.strip")) {
        expect(owner).not.toHaveProperty("upload");
        expect(owner).not.toHaveProperty("guestUpload");
      }
    }
  });
});

describe("visitors", () => {
  test("with no identity they read everything public, and the one sign-up action is signing in, which brings them back", async () => {
    for (const e of [ev("before", { approve: false }), ev("before"), ev("day", { approve: false })]) {
      const { box, asked } = await open(e, "");
      const page = pub(box);
      expect(page.textContent).toContain("带一本书。");
      expect(page.textContent).toContain("天台");
      const card = page.querySelector(".ev-act");
      expect(buttons(card as Element)).not.toContain("报名");
      expect(buttons(card as Element)).not.toContain("申请报名");
      const login = card?.querySelector<HTMLAnchorElement>("a.btn.primary");
      expect(login?.textContent).toBe("登录后报名");
      const href = login?.getAttribute("href") ?? "";
      expect(href.startsWith("/receive?from=")).toBe(true);
      expect(isSafeInternalRoute(href)).toBe(true);
      expect(new URLSearchParams(href.split("?")[1]).get("from")).toBe(`/events/k1`);
      expect(asked.some(([name]) => name === "join")).toBe(false);
    }
  });

  test("in the wide drawer too, nobody signed in is offered signing in, never a sign-up that writes", async () => {
    for (const e of [ev("before", { approve: false }), ev("before")]) {
      const { box, asked } = await open(e, "", { device: { wide: () => true } }, `peek/${ID}`);
      const drawer = box.querySelector(".ev-drawer");
      expect(drawer).not.toBeNull();
      expect(buttons(drawer as Element)).not.toContain("报名");
      expect(buttons(drawer as Element)).not.toContain("申请报名");
      const login = [...(drawer?.querySelectorAll<HTMLAnchorElement>("a.btn.primary") ?? [])].find((a) => a.textContent === "登录后报名");
      const href = login?.getAttribute("href") ?? "";
      expect(isSafeInternalRoute(href)).toBe(true);
      expect(href.startsWith("/receive?from=")).toBe(true);
      expect(new URLSearchParams(href.split("?")[1]).get("from")).toBe(`/events/k1`);
      expect(asked.some(([name]) => name === "join")).toBe(false);
    }
  });

  test("one not living in the city is sent to join it, and back, for an event only residents may join", async () => {
    const { box } = await open(ev("before", { scope: "polis" }), STRANGER);
    const card = pub(box).querySelector(".ev-act");
    expect(buttons(card as Element)).not.toContain("申请报名");
    expect(card?.textContent).toContain("仅本城居民可报名");
    const href = card?.querySelector(".ev-handoff a")?.getAttribute("href") ?? "";
    expect(href.startsWith("/passport?from=")).toBe(true);
    expect(new URLSearchParams(href.split("?")[1]).get("from")).toBe(`/events/k1`);
  });
});

describe("what never reaches the page", () => {
  const ROLES = [HOST, COHOST, CREW, CURATOR, COORD, GUEST, STRANGER, ""];
  for (const when of ["before", "day", "after", "cancelled"] as const) {
    for (const who of ROLES) {
      test(`${when}, as ${who || "nobody"}: no list, venue code or someone else's reason in the DOM`, async () => {
        const e = ev(when, { capabilities: on("live") });
        const { box } = await open(e, who);
        const html = pub(box).outerHTML;
        for (const secret of [VENUE, OTHERS_REASON, ADDED, OTHER, CREW]) expect(html).not.toContain(secret);
        if (who !== HOST && who !== COHOST) expect(html).not.toContain(REVIEW_WHY);
        if (who !== GUEST) expect(html).not.toContain(GUEST);
        const banner = pub(box).querySelector(".ev-banner");
        if (banner) expect(banner.textContent).not.toContain(VENUE);
      });
    }
  }

  test("the owner handed to the strip and banner carries no person but the role", async () => {
    const { slots } = await open(ev("day", { capabilities: on("live") }), HOST);
    for (const [name, owner] of slots.filter(([name]) => name === "events.strip" || name === "events.banner")) {
      const fields = ["event", "from", "phase", "role", "sub", "surface"];
      if (name === "events.strip") fields.push("guestUpload", "uploadTitle");
      expect(Object.keys(owner as object).sort()).toEqual(fields.sort());
    }
  });

  test("the card and banner take the public view, never the event with its list", () => {
    expectTypeOf<Parameters<typeof ActionCard>[0]>().toHaveProperty("view").toEqualTypeOf<PublicEventView>();
    expectTypeOf<Parameters<typeof ActionCard>[0]>().not.toHaveProperty("e");
    expectTypeOf<Parameters<typeof RoleBanner>[0]>().toHaveProperty("view").toEqualTypeOf<PublicEventView>();
    expectTypeOf<Parameters<typeof RoleBanner>[0]>().not.toHaveProperty("e");
  });
});

describe("the ticket", () => {
  test("one turned down reads their own reason; someone else's never shows", async () => {
    await open(withMe(ev("day", { checkin: "host" }), STRANGER, person(STRANGER, "rejected", MY_REASON)), STRANGER, {}, `${ID}/ticket`);
    await vi.waitFor(() => expect(document.querySelector(".ev-ticket")).not.toBeNull());
    const sheet = document.querySelector(".ev-ticket")?.textContent ?? "";
    expect(sheet).toContain(MY_REASON);
    expect(document.body.innerHTML).not.toContain(OTHERS_REASON);
    expect(document.body.innerHTML).not.toContain(VENUE);
  });

  test("checked in, the ticket asks for no old badge place, badges on or off", async () => {
    for (const capabilities of [undefined, on()]) {
      const e = withMe(ev("day", capabilities ? { capabilities } : {}), GUEST, person(GUEST, "checked"));
      const page = await open(e, GUEST, {}, `${ID}/ticket`);
      await vi.waitFor(() => expect(document.querySelector(".ev-ticket")?.textContent).toContain("已签到"));
      expect(page.slots.some(([x]) => x === "events.poap")).toBe(false);
    }
  });
});

test("an empty slot leaves no chrome: the banner and strip hide when nothing in them drew", () => {
  const css = readFileSync(join(import.meta.dirname, "../src/client/events.css"), "utf8");
  expect(css).toMatch(/\.ev-banner:not\(:has\(/);
  expect(css).toMatch(/\.ev-strip:not\(:has\(/);
});

describe("what a page for someone who does not host is handed", () => {
  test("their own entries only, no venue code unless they hold it, no review notes or host history", () => {
    const e = withMe(
      ev("day", {
        atStart: new Set([GUEST, ADDED]),
        reviewRec: "rec:review",
        reviewAt: NOW - HOUR,
        removedBy: CURATOR,
        removedRec: "rec:remove",
        steps: [{ i: 0, at: NOW - HOUR, by: HOST }],
      }),
      CREW,
      person(CREW, "going"),
    );
    const seen = publicEvOf(e, GUEST);
    expect([...seen.people.keys()]).toEqual([GUEST]);
    expect([...seen.going.keys()]).toEqual([GUEST]);
    expect([...seen.atStart]).toEqual([GUEST]);
    expect(seen.guests).toEqual([]);
    expect(seen.crew).toEqual([]);
    expect(seen.checkinCode).toBe("");
    expect(seen.why).toBe("");
    expect(seen.reviewBy).toBe("");
    expect(seen.reviewRec).toBe("");
    expect(seen.hostLog).toEqual([]);
    expect(seen.reviewAt).toBe(0);
    expect(seen.removedBy).toBe("");
    expect(seen.removedRec).toBe("");
    expect(seen.steps).toEqual([{ i: 0, at: NOW - HOUR, by: "" }]);
    expect(seen.hosts).toEqual(e.hosts);
    expect(publicEvOf(e, CREW).crew).toEqual([CREW]);
    expect(publicEvOf(e, ADDED).guests).toEqual([ADDED]);
    expect(publicEvOf(e, GUEST, VENUE).checkinCode).toBe(VENUE);
    expect(publicEvOf(e, GUEST, "guess").checkinCode).toBe("");
    expect([...publicEvOf(e, "").people.keys()]).toEqual([]);
  });

  test("the public page and the ticket get that event alone, while the count still counts everyone", async () => {
    const e = withMe(ev("day", { plan: null, checkin: "host" }), GUEST, person(GUEST, "going"));
    const { box } = await open(e, GUEST);
    const [, page] = handed.find(([x]) => x === "public") ?? [];
    expect([...(page?.e.people.keys() ?? [])]).toEqual([GUEST]);
    expect(page?.e.checkinCode).toBe("");
    expect(page?.e.why).toBe("");
    expect([...(page?.k.world.values() ?? [])]).toEqual([page?.e]);
    expect(pub(box).querySelector(".ev-act")?.textContent).toContain("已报名 2 人");
    handed.length = 0;
    await open(e, GUEST, {}, `${ID}/ticket`);
    for (const [, p] of handed) {
      expect([...p.e.people.keys()]).toEqual([GUEST]);
      expect([...p.k.world.keys()]).toEqual([ID]);
    }
    expect(handed.map(([x]) => x)).toEqual(expect.arrayContaining(["public", "ticket"]));
  });

  test("self check-in is handed the venue code only when the scanned code is it", async () => {
    const e = withMe(ev("day"), GUEST, person(GUEST, "going"));
    await open(e, GUEST, { device: { query: (q) => (q === "k" ? VENUE : "") } }, `${ID}/self-checkin`);
    expect(handed.find(([x]) => x === "self")?.[1].e.checkinCode).toBe(VENUE);
    expect(document.querySelector(".ev-self-checkin button:not([disabled])")).not.toBeNull();
    handed.length = 0;
    await open(e, GUEST, { device: { query: (q) => (q === "k" ? "wrong" : "") } }, `${ID}/self-checkin`);
    const [, wrong] = handed.find(([x]) => x === "self") ?? [];
    expect(wrong?.e.checkinCode).toBe("");
    expect([...(wrong?.e.people.keys() ?? [])]).toEqual([GUEST]);
  });

  test("the wide drawer hands someone who does not host that event alone, too", async () => {
    const e = withMe(ev("before", { reviewRec: "rec:review" }), GUEST, person(GUEST, "going"));
    await open(e, GUEST, { device: { wide: () => true } }, `peek/${ID}`);
    const [, join] = handed.find(([x]) => x === "join") ?? [];
    expect(join).toBeDefined();
    expect([...(join?.e.people.keys() ?? [])]).toEqual([GUEST]);
    expect(join?.e.checkinCode).toBe("");
    expect(join?.e.why).toBe("");
    expect(join?.e.reviewBy).toBe("");
    expect([...(join?.k.world.keys() ?? [])]).toEqual([ID]);
    expect([...(join?.k.world.values() ?? [])]).toEqual([join?.e]);
  });

  test("a host and a co-host still get the whole event", async () => {
    for (const me of [HOST, COHOST]) {
      handed.length = 0;
      await open(ev("day"), me);
      const [, page] = handed.find(([x]) => x === "public") ?? [];
      expect(page?.e.checkinCode).toBe(VENUE);
      expect(page?.e.people.has(OTHER)).toBe(true);
    }
  });
});
