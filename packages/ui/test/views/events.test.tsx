// @vitest-environment happy-dom
//
// 活动's view, V0.2's events, as its folder hands it to the shell (index.ts),
// drawn with an `os` like the shell's and the app's api kept in memory, which
// writes down what reached it. (The shell drawing a view an app showed is
// tested in ../ui.test.tsx; the view tests stay clear of the kernel's types.)

import type { Ev, EventsApi, EvFields, OsRecord, Person } from "@pol/app-kit/views/events";
import { createElement, type FunctionComponent } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { OsCity, OsCityWindow, ViewOs } from "../../src/os.ts";
import { shortName } from "../../src/os.ts";
import { views } from "../../src/views/events/index.ts";
import { ics } from "../../src/views/events/lib/ev.js";
import type { ViewProps } from "../../src/views/types.ts";

// The words are V0.2's source words: the person here writes Simplified Chinese (as in ui.test.tsx).
vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const ME = "did:zu:host";
const OTHER = "did:zu:guest";
const CITY = "did:zu:city";
const HOUR = 3_600_000;

let root: Root | undefined;

afterEach(() => {
  root?.unmount();
  root = undefined;
  document.body.replaceChildren();
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) await new Promise<void>((resolve) => setTimeout(resolve, 20));
};
/** Types into a field React keeps, as a person would: the value, then the input event React listens for. */
const type = (field: HTMLInputElement | HTMLTextAreaElement, value: string): void => {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")?.set;
  setter?.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
};
const drawn = (box: HTMLElement, selector: string): Promise<void> => vi.waitFor(() => expect(box.querySelector(selector)).not.toBeNull(), { timeout: 20_000 });

const rec = (type: string, by: string, at: number): OsRecord => ({
  id: `${type}-${by}-${at}`,
  type,
  by,
  key: "",
  links: [],
  body: {},
  at,
  deps: 0,
  path: "",
  pending: false,
});

/** One event as the app's fold gives it. */
function ev(id: string, host: string, title: string, over: Partial<Ev> = {}): Ev {
  const start = Date.now() + 48 * HOUR;
  return {
    id,
    host,
    by: host,
    at: Date.now() - HOUR,
    title,
    about: "带一本书。",
    place: "天台",
    start,
    end: start + 2 * HOUR,
    tz: "UTC",
    scope: "public",
    polis: CITY,
    state: "",
    stateAt: 0,
    stateFrom: "",
    sequence: 0,
    updated: Date.now() - HOUR,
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
    hosts: [host],
    hostLog: [{ at: Number.NEGATIVE_INFINITY, id, by: host, hosts: [host] }],
    plan: null,
    approve: false,
    tags: [],
    people: new Map(),
    checked: new Map(),
    atStart: new Set(),
    removed: false,
    removedBy: "",
    removedRec: "",
    everListed: true,
    key: id.split("~")[1] ?? "",
    cap: null,
    pending: false,
    ...over,
  };
}

/** The app's side, kept in memory: what the view asked of it is written down in `asked`. */
function app(list: Ev[]) {
  const listeners = new Set<() => void>();
  let world = new Map(list.map((e) => [e.id, e]));
  const asked: [string, ...unknown[]][] = [];
  const say = (): void => {
    for (const listener of [...listeners]) listener();
  };
  const no = async (): Promise<never> => {
    throw new Error("not in this test");
  };
  let pref: Record<string, string> = {};
  const api: EventsApi = {
    me: ME,
    get pref() {
      return pref;
    },
    setPref(key, value) {
      pref = { ...pref, [key]: value };
    },
    world: () => world,
    gone: () => false,
    curates: () => false,
    online: () => true,
    onChange(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    load: () => {},
    look: () => {},
    reviewSeen: () => ({ since: 0, ids: {} }),
    joinSeen: () => ({ since: 0, ids: {} }),
    seeReview: () => {},
    hostPicks: () => [],
    walkIns: () => [],
    refused: () => new Set(),
    coverOf: (e) => (e.coverType === "" ? null : { cid: e.cover, type: e.coverType }),
    waiting: () => 0,
    serves: () => false,
    async create(fields: EvFields) {
      asked.push(["create", fields]);
      const made = ev(`${ME}~new`, ME, fields.title ?? "");
      world = new Map([...world, [made.id, made]]);
      say();
      return made.id;
    },
    copy: no,
    edit: async (e, patch) => void asked.push(["edit", e.id, patch]),
    state: no,
    setHosts: no,
    hostNow: async () => false,
    async join(e) {
      asked.push(["join", e.id]);
      const person: Person = {
        who: ME,
        status: "going",
        signup: "going",
        joinAt: Date.now(),
        okAt: null,
        okBy: "",
        noAt: null,
        noBy: "",
        why: "",
        checkAt: null,
        checkBy: "",
        kind: "",
        start: false,
        recs: [],
        log: [],
      };
      const joined: Ev = { ...e, going: new Map([[ME, rec("ev/join", ME, Date.now())]]), people: new Map([[ME, person]]) };
      world = new Map([...world, [e.id, joined]]);
      say();
    },
    leave: async (e) => void asked.push(["leave", e.id]),
    decide: no,
    async checkIn(e, who, how) {
      asked.push(["checkIn", e.id, who, how ?? {}]);
      return true;
    },
    checkInMany: no,
    undoCheck: no,
    uncheck: no,
    uncheckMany: no,
    review: no,
    ticket: no,
    readTicket: no,
    uploadCover: no,
    covers: no,
    medals: no,
    badge: no,
    linkCard: no,
    places: no,
    importFrom: no,
    pushTo: no,
  };
  /** The app read an event again (a record of it landed): the view hears of it. */
  const put = (e: Ev): void => {
    world = new Map([...world, [e.id, e]]);
    say();
  };
  return { api, asked, put };
}

/** The city as the shell's os gives it: the person and the guest live there. */
const city: OsCity = {
  id: CITY,
  name: "本城",
  about: "",
  founder: "",
  at: 0,
  home: "",
  logo: "",
  members: new Set([ME, OTHER]),
  count: 2,
  pending: 0,
  founded: true,
  steward: false,
  visa: false,
  inviter: false,
  applied: false,
  declined: null,
  member: true,
  visiting: false,
  role: "member",
  manages: false,
  delisted: new Set(),
  featured: "",
  defaults: [],
  pins: new Map(),
  apps: new Map(),
};

/** An os like the shell's (packages/ui/src/service.ts), in memory: where the view asked to go is written down. */
function osOf(went: string[], sheets: string[], me: string, files: ViewOs["file"] = async () => undefined): ViewOs {
  const window: OsCityWindow = {
    now: () => city,
    list: () => [city],
    go: () => {},
    ready: () => true,
    watch: () => () => {},
    on: () => () => {},
    get: () => city,
    role: (who) => (city.members.has(who) ? "member" : ""),
    can: () => false,
    members: () => [...city.members],
    count: () => city.count,
    seats: () => [],
    all: () => new Map([[city.id, city]]),
    programs: () => [],
    host: () => city,
    tag: () => CITY,
    key: () => null,
    keyNow: async () => null,
    recheck: async () => null,
    differ: () => {},
  };
  return {
    app: "events",
    manifest: { id: "events", name: "活动", reads: [], frame: "own" },
    me: () => ({ id: me, name: "" }),
    name: (did, fallback) => fallback ?? shortName(did),
    who: (did) => did,
    seat: () => null,
    file: files,
    title: () => "events",
    toast: () => {},
    go: (path) => void went.push(path),
    sheet: (html) => {
      sheets.push(html);
      return () => {};
    },
    onBatch: () => () => {},
    versionOf: () => 0,
    city: window,
    circle: { on: () => () => {} },
  };
}

/** Where the view last asked the shell to go (os.go), for the view opened last. */
let wentTo: string[] = [];

async function open(
  api: EventsApi,
  sub = "",
  sheets: string[] = [],
  files?: ViewOs["file"],
  renderSlot: ViewProps<EventsApi>["renderSlot"] = () => null,
): Promise<HTMLElement> {
  const View = (await views.events?.load()) as unknown as FunctionComponent<ViewProps<EventsApi>>;
  const box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  const went: string[] = [];
  wentTo = went;
  flushSync(() => root?.render(createElement(View, { os: osOf(went, sheets, api.me, files), api, sub, renderSlot })));
  await drawn(box, ".ev-appbar");
  await settle();
  return box;
}

const READING = `${ME}~a1`;
const TEA = `${OTHER}~t1`;

test("the home page opens on the community calendar, before the person's own events; V0.2's cards", async () => {
  const { api } = app([ev(READING, ME, "读书会"), ev(TEA, OTHER, "茶会")]);
  const box = await open(api);
  expect(box.querySelector(".ev-appbar h1")?.textContent).toBe("events");
  // The community calendar comes first and is open: every public event that is on the calendar.
  const tabs = [...box.querySelectorAll(".ev-tabs button")];
  expect(tabs.map((b) => [b.textContent, b.getAttribute("aria-selected")])).toEqual([
    ["社区日历", "true"],
    ["你的活动", "false"],
  ]);
  const cal = box.querySelector(".ev-list")?.textContent ?? "";
  expect(cal).toContain("读书会");
  expect(cal).toContain("茶会");
  // 你的活动: the one the person hosts is there; the one they have nothing to do with is not.
  (tabs[1] as HTMLElement).click();
  await settle();
  const mine = box.querySelector(".ev-list")?.textContent ?? "";
  expect(mine).toContain("读书会");
  expect(mine).not.toContain("茶会");
  // The choice is kept: the next time the page opens on 你的活动.
  expect(api.pref.tab).toBe("mine");
}, 30_000);

test("the calendar says which time zone its times are in only to a person whose own clock is another", async () => {
  const own = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const far = own === "Pacific/Kiritimati" ? "Pacific/Pago_Pago" : "Pacific/Kiritimati";
  const line = (box: HTMLElement) => box.querySelector(".ev-calh-z")?.textContent ?? null;
  const here = await open(app([ev(TEA, OTHER, "茶会", { tz: own })]).api);
  expect(line(here)).toBeNull();
  root?.unmount();
  document.body.replaceChildren();
  const away = await open(app([ev(TEA, OTHER, "茶会", { tz: far })]).api);
  expect(line(away)).toMatch(/^时间按 GMT[+-]\d/);
}, 30_000);

test("an event's page draws its title, place and hosts; signing up reaches the app", async () => {
  const { api, asked } = app([ev(TEA, OTHER, "茶会")]);
  const box = await open(api, TEA);
  await drawn(box, ".ev-page");
  const page = box.querySelector(".ev-page") as HTMLElement;
  expect(page.textContent).toContain("茶会");
  expect(page.textContent).toContain("天台");
  const join = [...page.querySelectorAll("button")].find((b) => b.textContent === "报名") as HTMLButtonElement | undefined;
  expect(join).toBeDefined();
  join?.click();
  await settle();
  expect(asked).toContainEqual(["join", TEA]);
  // No grey line under the button: V0.2's 「发送至本场活动」 told nobody anything.
  expect(page.querySelector(".ev-to")).toBeNull();
  expect(page.textContent).not.toContain("发送至本场活动");
  // The app said the person is going: the page says so, and offers to take it back.
  expect(box.querySelector(".ev-page")?.textContent).toContain("已报名");
  expect(box.querySelector(".ev-page")?.textContent).toContain("取消报名");
});

test("making an event through V0.2's form reaches the app with what was written", async () => {
  const { api, asked } = app([]);
  const box = await open(api, "new");
  await drawn(box, ".ev-title-in");
  // One primary button on the page: the form's; the bar's 新建活动 is not on the new page itself.
  expect(box.querySelector(".ev-new")).toBeNull();
  const title = box.querySelector(".ev-title-in") as HTMLTextAreaElement;
  type(title, "读书会");
  await settle();
  // The place is asked for before anything is signed.
  const go = box.querySelector(".ev-go") as HTMLButtonElement;
  go.click();
  await settle();
  expect(asked.filter(([what]) => what === "create")).toEqual([]);
  expect(box.textContent).toContain("请先填写地点");

  const where = box.querySelector(".ev-srow") as HTMLElement;
  where.click();
  await settle();
  const input = document.querySelector('input[placeholder="输入地点或线上链接"]') as HTMLInputElement;
  type(input, "天台");
  await settle();
  // The place is filled: the line that asked for it goes before anything is pressed again.
  expect(box.textContent).not.toContain("请先填写地点");
  go.click();
  await settle();
  const made = asked.find(([what]) => what === "create")?.[1] as EvFields | undefined;
  expect(made).toMatchObject({ title: "读书会", place: "天台", scope: "public" });
  expect(typeof made?.start).toBe("number");
});

test("my events: one the person signed up for is under 你的活动 with their state; its ticket draws as a QR and is signed again before it expires", async () => {
  // Only the ticket page's interval and clock are fake, so the page's own redraw can be moved along; React's timers stay real.
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
  try {
    const { api } = app([ev(TEA, OTHER, "茶会")]);
    await api.join(api.world().get(TEA) as Ev);
    const asked: number[] = [];
    const ticket: EventsApi = {
      ...api,
      me: api.me,
      pref: api.pref,
      ticket: async (e) => {
        asked.push(Date.now());
        return `os:ticket:${e.id}-${asked.length}`;
      },
    };
    const box = await open(ticket);
    const mine = box.querySelector(".ev-list")?.textContent ?? "";
    expect(mine).toContain("茶会");
    expect(mine).toContain("已通过");
    root?.unmount();
    document.body.replaceChildren();
    const page = await open(ticket, `${TEA}/ticket`);
    expect(page.textContent).toContain("茶会");
    await vi.waitFor(() => expect(document.querySelector(".ev-ticket-qr svg")).not.toBeNull(), { timeout: 5000 });
    expect(asked).toHaveLength(1);
    const first = document.querySelector(".ev-ticket-qr")?.innerHTML;
    // Thirty seconds on, well inside the minute a ticket counts: a new one is signed and drawn.
    vi.advanceTimersByTime(31_000);
    await vi.waitFor(() => expect(asked).toHaveLength(2), { timeout: 5000 });
    await vi.waitFor(() => expect(document.querySelector(".ev-ticket-qr")?.innerHTML).not.toBe(first), { timeout: 5000 });
  } finally {
    vi.useRealTimers();
  }
});

test("an event's page leaves its places to other apps with the event's id; 黑客松's two are not drawn, as in V0.2", async () => {
  const { api } = app([ev(TEA, OTHER, "茶会", { state: "ended" })]);
  const asked: [string, unknown][] = [];
  await open(api, TEA, [], undefined, ((name: string, owner: unknown) => {
    asked.push([name, owner]);
    return null;
  }) as ViewProps<EventsApi>["renderSlot"]);
  const places = new Map(asked);
  // What the fillers V0.2 had take: the event's id (archive's materials and echo's card took `id`; pol's views get it as `sub`).
  for (const name of ["events.live", "events.materials", "events.echo", "events.out", "events.curate"]) expect(places.get(name)).toEqual({ sub: TEA });
  // V0.2 stopped drawing events.hack and events.prep on the event page (2026-11-06): 黑客松 is not entered from 活动.
  expect(places.has("events.hack")).toBe(false);
  expect(places.has("events.prep")).toBe(false);
});

test("a host edits through V0.2's edit page, and the change reaches the app; someone else sees the public page", async () => {
  const { api, asked } = app([ev(READING, ME, "读书会"), ev(TEA, OTHER, "茶会")]);
  const box = await open(api, `${READING}/edit`);
  await drawn(box, ".ev-title-in");
  // The city, who sees it and the first host cannot be changed: shown as plain values, with no 「不能改」 on each.
  const form = box.querySelector(".ev-form") as HTMLElement;
  expect(form.textContent).not.toContain("不能改");
  expect([...form.querySelectorAll(".ev-pill[data-locked]")].map((x) => x.textContent)).toEqual(["本城", "公开"]);
  expect(form.querySelector(".ev-opt-v[data-locked]")?.textContent).toBe(shortName(ME));
  type(box.querySelector(".ev-title-in") as HTMLTextAreaElement, "读书夜");
  await settle();
  const save = [...box.querySelectorAll(".ev-go")].find((b) => b.textContent === "保存") as HTMLButtonElement;
  save.click();
  await settle();
  expect(asked).toContainEqual(["edit", READING, expect.objectContaining({ title: "读书夜" })]);

  // The edit address of an event the person does not host is its public page.
  root?.unmount();
  document.body.replaceChildren();
  const other = await open(api, `${TEA}/edit`);
  await drawn(other, ".ev-page");
  expect(other.querySelector(".ev-title-in")).toBeNull();
  expect(other.querySelector(".ev-page")?.textContent).toContain("茶会");
});

test("the door and the manage page draw for a host; checking someone in by hand reaches the app", async () => {
  const going: Person = {
    who: OTHER,
    status: "going",
    signup: "going",
    joinAt: Date.now() - HOUR,
    okAt: null,
    okBy: "",
    noAt: null,
    noBy: "",
    why: "",
    checkAt: null,
    checkBy: "",
    kind: "",
    start: false,
    recs: [],
    log: [{ k: "join", at: Date.now() - HOUR, by: OTHER }],
  };
  const e = ev(READING, ME, "读书会", { people: new Map([[OTHER, going]]), going: new Map([[OTHER, rec("ev/join", OTHER, Date.now() - HOUR)]]) });
  const { api, asked } = app([e]);
  api.setPref("cam", "off");
  const door = await open(api, `${READING}/checkin`);
  await drawn(door, ".ev-door-list");
  expect(door.querySelector(".ev-door-n")?.textContent).toBe("0 / 1 已签到");
  const sign = [...door.querySelectorAll(".ev-door-list button")].find((b) => b.textContent === "签到") as HTMLButtonElement;
  sign.click();
  await settle();
  expect(asked).toContainEqual(["checkIn", READING, OTHER, {}]);

  root?.unmount();
  document.body.replaceChildren();
  const manage = await open(api, `${READING}/manage/guests`);
  await drawn(manage, ".ev-page");
  expect(manage.querySelector(".ev-page")?.textContent).toContain("读书会");
  expect(manage.querySelector(".ev-page")?.textContent).toContain("已通过 1");
});

test("someone with no identity sees the city's calendar and an event's public page; sharing and the calendar file carry its address", async () => {
  const { api } = app([ev(TEA, OTHER, "茶会")]);
  const guest: EventsApi = { ...api, me: "", pref: api.pref };
  const box = await open(guest);
  // No identity: no 你的活动 tab, only the calendar.
  expect(box.querySelector(".ev-tabs")).toBeNull();
  expect(box.querySelector(".ev-list")?.textContent).toContain("茶会");

  root?.unmount();
  document.body.replaceChildren();
  const sheets: string[] = [];
  const page = await open(guest, TEA, sheets);
  await drawn(page, ".ev-page");
  expect(page.querySelector(".ev-page")?.textContent).toContain("茶会");
  (page.querySelector('.ev-appbar [aria-label="邀请"]') as HTMLButtonElement).click();
  await vi.waitFor(() => expect(sheets.length).toBe(1), { timeout: 5000 });
  expect(sheets[0]).toContain(`/events/${TEA}`);
  expect(sheets[0]).toContain("复制链接");

  // 添加到日历: the .ics names the event by its id and links back to it.
  const e = api.world().get(TEA) as Ev;
  const file = ics(e, `https://city.example/events/${TEA}`, Date.UTC(2026, 10, 18)) as string;
  expect(file).toContain(`UID:${TEA}`);
  expect(file).toContain("SUMMARY:茶会");
  expect(file).toContain("LOCATION:天台");
  expect(file).toContain("BEGIN:VEVENT");
});

test("an event's cover is the file the app names, shown by the address os.file gives", async () => {
  const { api } = app([ev(TEA, OTHER, "茶会", { cover: "bafkreicover", coverType: "image/jpeg" })]);
  const asked: [string, string | undefined][] = [];
  const released: string[] = [];
  const files: ViewOs["file"] = async (cid, type) => {
    asked.push([cid, type]);
    return { url: "blob:cover", release: () => void released.push(cid) };
  };
  const box = await open(api, TEA, [], files);
  await drawn(box, ".ev-page");
  await vi.waitFor(() => expect(box.querySelector(".ev-poster.cover img")?.getAttribute("src")).toBe("blob:cover"), { timeout: 5000 });
  expect(asked).toContainEqual(["bafkreicover", "image/jpeg"]);
  root?.unmount();
  root = undefined;
  expect(released).toContain("bafkreicover");
});

test("the tile's count is the sign-ups waiting for the person, said through os.waiting; the dot through os.unread", async () => {
  const { api } = app([ev(READING, ME, "读书会")]);
  const counting: EventsApi = { ...api, me: api.me, pref: api.pref, waiting: () => 3 };
  const Tile = (await views["events.tile"]?.load()) as unknown as FunctionComponent<ViewProps<EventsApi>>;
  const said: [number, string | undefined][] = [];
  const dots: boolean[] = [];
  const os = { ...osOf([], [], ME), waiting: (n: number, label?: string) => void said.push([n, label]), unread: (on: boolean) => void dots.push(on) };
  const box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  flushSync(() => root?.render(createElement(Tile, { os, api: counting, sub: "", renderSlot: () => null })));
  await settle();
  expect(said.at(-1)).toEqual([3, "3 人待审批"]);
  expect(dots.at(-1)).toBe(false);
  expect(box.textContent).toBe("");
});

test("an event the city keeps from V0.2 is marked 旧版 and offers no sign-up and no manage page, only why and its source", async () => {
  const OLD = `did:v02:${"a".repeat(64)}~talk`;
  const host = `did:v02:${"a".repeat(64)}`;
  const kept = ev(OLD, host, "旧版的分享会", {
    archived: true,
    going: new Map([[OTHER, rec("ev/join", OTHER, Date.now() - HOUR)]]),
    src: { from: "Social Layer", id: "42", url: "https://app.sola.day/event/detail/42", group: "g", host: "", seen: 0, gid: "", series: "" },
  });
  const { api, asked } = app([kept]);
  const box = await open(api, OLD);
  await drawn(box, ".ev-page");
  const page = box.querySelector(".ev-page") as HTMLElement;
  expect(page.textContent).toContain("旧版的分享会");
  expect(page.textContent).toContain("已报名 1 人");
  expect(page.textContent).toContain("这场活动来自旧版，主办还没有升级，暂时不能在这里报名或管理。");
  const mark = page.querySelector(".ev-box .ev-tag.dim");
  expect(mark?.textContent).toBe("旧版");
  expect(mark?.getAttribute("title")).toContain("旧版保留");
  // No sign-up, no manage page; the way out is the source's own page.
  expect([...page.querySelectorAll("button")].map((b) => b.textContent)).not.toContain("报名");
  expect(page.querySelector('a[href$="/manage"]')).toBeNull();
  expect([...page.querySelectorAll("a")].some((a) => a.getAttribute("href") === "https://app.sola.day/event/detail/42")).toBe(true);
  expect(asked).toEqual([]);

  // On the city's calendar it carries the same mark.
  root?.unmount();
  document.body.replaceChildren();
  const home = await open(api);
  const card = [...home.querySelectorAll(".ev-card")].find((c) => c.textContent?.includes("旧版的分享会"));
  expect(card?.querySelector(".ev-tag.dim")?.textContent).toBe("旧版");
}, 30_000);

test("an old link to an event, by the id it had in V0.2, leads to that event as it is now", async () => {
  const OLD = `did:v02:${"a".repeat(64)}~v02-${"c".repeat(64)}`;
  const kept = ev(OLD, `did:v02:${"a".repeat(64)}`, "旧链接指的那一场", { archived: true, was: "c".repeat(64) });
  const { api } = app([kept]);
  await open(api, `${"c".repeat(64)}/manage`);
  expect(wentTo).toEqual([`events/${OLD}/manage`]);
  // An id nothing here had in V0.2: the calendar stays, and the view goes nowhere.
  root?.unmount();
  document.body.replaceChildren();
  await open(api, "d".repeat(64));
  expect(wentTo).toEqual([]);
});

test("a link to an event the city has since taken in itself leads to the city's record, by V0.2's id or by the ref it was kept at", async () => {
  const KEPT = `did:v02:${"a".repeat(64)}~v02-${"c".repeat(64)}`;
  const NOW_AT = "did:zu:city~sola-77";
  const taken = ev(NOW_AT, "did:zu:city", "城自己收进来的那一场", { also: [KEPT, "c".repeat(64)] });
  const { api } = app([taken]);
  await open(api, "c".repeat(64));
  expect(wentTo).toEqual([`events/${NOW_AT}`]);
  root?.unmount();
  document.body.replaceChildren();
  wentTo.length = 0;
  await open(api, `${KEPT}/manage`);
  expect(wentTo).toEqual([`events/${NOW_AT}/manage`]);
  // The event's own address goes nowhere else.
  root?.unmount();
  document.body.replaceChildren();
  wentTo.length = 0;
  await open(api, NOW_AT);
  expect(wentTo).toEqual([]);
});

/** Someone on an event's list, as the app's fold gives them. */
const person = (who: string, status: Person["status"]): Person => ({
  who,
  status,
  signup: status === "pending" ? "pending" : "going",
  joinAt: Date.now() - HOUR,
  okAt: null,
  okBy: "",
  noAt: null,
  noBy: "",
  why: "",
  checkAt: null,
  checkBy: "",
  kind: "",
  start: false,
  recs: [],
  log: [{ k: "join", at: Date.now() - HOUR, by: who }],
});

const button = (box: ParentNode, text: string): HTMLButtonElement | undefined => [...box.querySelectorAll("button")].find((b) => b.textContent === text);

test("cancelling: the row says once what it does, the dialog only asks, and the button is busy until the app has the record", async () => {
  const { api, put } = app([ev(READING, ME, "读书会")]);
  const asked: string[] = [];
  let land = (): void => {};
  // The app answers when it has read its record back; here, when the test says so.
  const slow: EventsApi = {
    ...api,
    me: api.me,
    pref: api.pref,
    state: (e, target) =>
      new Promise<void>((resolve) => {
        asked.push(target);
        land = () => {
          put({ ...e, state: target === "cancelled" ? "cancelled" : "", stateAt: Date.now() });
          resolve();
        };
      }),
  };
  const box = await open(slow, `${READING}/manage/more`);
  await drawn(box, ".ev-more-tab");
  const tab = (): HTMLElement => box.querySelector(".ev-more-tab") as HTMLElement;
  // A published event offers only cancelling: no heading that promises 删除 too.
  expect(tab().querySelector(".ev-panel-h")).toBeNull();
  expect(tab().textContent).not.toContain("取消与删除");
  expect(tab().textContent).toContain("报名的人会看到已取消；结束以前可以恢复");

  button(tab(), "取消活动")?.click();
  const dialog = await vi.waitFor(() => {
    const found = document.querySelector('[role="alertdialog"]');
    expect(found).not.toBeNull();
    return found as HTMLElement;
  });
  expect(dialog.textContent).toContain("取消「读书会」？");
  expect(dialog.textContent).not.toContain("结束以前可以恢复");
  button(dialog, "取消活动")?.click();
  await settle();
  expect(asked).toEqual(["cancelled"]);
  // Until the record is read back the button says it is under way and cannot be pressed again.
  expect(button(tab(), "正在取消…")?.disabled).toBe(true);
  expect(button(tab(), "取消活动")).toBeUndefined();
  land();
  await settle();
  expect(button(tab(), "正在取消…")).toBeUndefined();

  // Restoring is the same.
  button(tab(), "恢复活动")?.click();
  await settle();
  expect(asked).toEqual(["cancelled", "upcoming"]);
  expect(button(tab(), "正在恢复…")?.disabled).toBe(true);
  land();
  await settle();
  expect(button(tab(), "取消活动")?.disabled).toBe(false);
}, 30_000);

test("the overview says no 「0 人已报名」 and the first host's own row says who can remove them", async () => {
  const waiting = ev(READING, ME, "读书会", { approve: true, people: new Map([[OTHER, person(OTHER, "pending")]]) });
  const { api } = app([waiting]);
  const box = await open(api, `${READING}/manage`);
  await drawn(box, ".ev-overview");
  const sum = box.querySelector(".ev-ov-sum") as HTMLElement;
  expect(sum.textContent).not.toContain("人已报名");
  expect(sum.textContent).toContain("待审批 1");
  expect(box.querySelector(".ev-hosts")?.textContent).toContain("本城策展人或协调者可在策展中移除你");

  root?.unmount();
  document.body.replaceChildren();
  const none = await open(app([ev(READING, ME, "读书会")]).api, `${READING}/manage`);
  await drawn(none, ".ev-overview");
  expect(none.querySelector(".ev-ov-sum p")?.textContent).toBe("暂无报名");
}, 30_000);

test("on the new and edit pages the poster keeps its date clear of the buttons over its bottom edge", async () => {
  const { readFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const css = readFileSync(join(import.meta.dirname, "../../src/views/events/events.css"), "utf8");
  // The strip the poster keeps clear is the buttons' own height (one variable) plus their 10px offset and a 12px gap.
  expect(css).toContain(".ev-form-l .ev-poster.big:not(.cover) { padding-bottom: calc(22px + var(--ev-cover-b)); }");
  expect(css).toMatch(/\.ev-cover-b \{ height: var\(--ev-cover-b\);/);
  expect(css).toMatch(/\.ev-cover-bs \{ position: absolute; z-index: 2; right: 10px; bottom: 10px;/);
  expect(css).toContain(".ev-cover { --ev-cover-b: 36px; }");

  const { api } = app([]);
  const box = await open(api, "new");
  await drawn(box, ".ev-form-l .ev-cover .ev-poster.big");
  expect(box.querySelector(".ev-form-l .ev-cover .ev-cover-bs")?.textContent).toContain("上传图片");
});

test("a rejected event: its hosts read why on its page, and are offered only to copy it, or delete it, not to send it out or run it", async () => {
  const e = ev(READING, ME, "读书会", { review: "no", why: "地点不对", everListed: false });
  const { api } = app([e]);
  const page = await open(api, READING);
  await drawn(page, ".ev-box");
  const box = page.querySelector(".ev-box")?.textContent ?? "";
  expect(box).toContain("已驳回");
  expect(box).toContain("驳回原因");
  expect(box).toContain("地点不对");

  root?.unmount();
  document.body.replaceChildren();
  const manage = await open(api, `${READING}/manage`);
  await drawn(manage, ".ev-overview");
  const overview = manage.querySelector(".ev-overview")?.textContent ?? "";
  expect(overview).toContain("地点不对");
  expect(overview).toContain("复制活动");
  expect(overview).toContain("删除活动");
  for (const word of ["邀请", "分享", "签到", "进入现场", "录制", "编辑活动"]) expect(overview).not.toContain(word);

  // In 你的活动 its card offers 管理 and 复制活动, with no 签到.
  root?.unmount();
  document.body.replaceChildren();
  api.setPref("tab", "mine");
  const list = await open(api);
  await drawn(list, ".ev-acts");
  expect([...list.querySelectorAll(".ev-acts a")].map((a) => a.textContent)).toEqual(["管理", "复制活动"]);
}, 30_000);

test("an event on the calendar is 已发布 to its host; their card says it once, with no 「你办的」 beside 「… 主办」", async () => {
  const { api } = app([ev(READING, ME, "读书会", { reviewRec: "r1", reviewAt: Date.now() })]);
  api.setPref("tab", "mine");
  const box = await open(api);
  await drawn(box, ".ev-card");
  const card = box.querySelector(".ev-card")?.textContent ?? "";
  expect(card).toContain("已发布");
  expect(card).toContain("主办");
  expect(card).not.toContain("你办的");
  // The review's note at the top says the same word.
  expect(box.querySelector(".ev-note-r")?.textContent).toBe("已发布");
}, 30_000);
