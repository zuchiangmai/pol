// @vitest-environment happy-dom

import { CAPABILITIES_OFF, cell } from "@pol/app-kit";
import { qrFigure } from "@pol/contract/view";
import { appWords } from "@pol/locale/words";
import type { CityNow } from "@pol/ui";
import { hookOf } from "@pol/ui/testing";
import { act } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { bodyFor } from "../src/api.ts";
import { ics, inputValue, localTz, zoned } from "../src/client/lib/ev.ts";
import type { Ev, EvCity, EvFields, OsRecord, Person } from "../src/model.ts";
import { DEFAULT_APPS, type Drawn, draw, type Setting } from "./face.tsx";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const ME = "did:zu:host";
const OTHER = "did:zu:guest";
const CITY = "did:zu:city";
const HOUR = 3_600_000;
const READING = `${ME}~a1`;
const TEA = `${OTHER}~t1`;

const city: EvCity = { id: CITY, name: "本城", loaded: true, members: new Set([ME, OTHER]), member: true, reviewer: false };

let drawn: Drawn | undefined;

afterEach(() => {
  drawn?.unmount();
  drawn = undefined;
  document.body.replaceChildren();
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 20)));
};
const type = (field: HTMLInputElement | HTMLTextAreaElement, value: string): void => {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")?.set;
  setter?.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
};
const shown = (box: ParentNode, selector: string): Promise<void> =>
  vi.waitFor(() => expect(box.querySelector(selector)).not.toBeNull(), { timeout: 20_000 });
const button = (box: ParentNode, text: string): HTMLButtonElement | undefined =>
  [...box.querySelectorAll("button")].find((b) => b.textContent === text);
const links = (box: ParentNode | null | undefined): (string | null)[] =>
  [...(box?.querySelectorAll("a") ?? [])].map((a) => a.getAttribute("href"));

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
    key: id.split("~")[1] ?? "",
    cap: null,
    pending: false,
    capabilities: CAPABILITIES_OFF,
    ...over,
  };
}

test("the agenda leads on the calendar and public page and a speaker who hosts keeps their profile link", async () => {
  const events = [
    ev(READING, ME, "Open studio", {
      hosts: [ME, OTHER],
      agenda: [
        { at: 1, title: "First", who: "Speaker", by: OTHER },
        { at: 2, title: "Second", who: "Guest artist" },
        { at: 3, title: "Questions", who: "Speaker", by: OTHER },
      ],
    }),
  ];
  const details = { names: { [ME]: "Desk", [OTHER]: "Speaker" }, handles: { [ME]: "desk", [OTHER]: "speaker" } };
  const calendar = await open("", events, details);
  const line = calendar.box.querySelector(".ev-card-hosts")?.textContent;
  expect(line).toContain("Speaker");
  expect(line).toContain("Guest artist");
  expect(line).not.toContain("Desk");
  const compact = await open("", events, { ...details, pref: { view: "compact" } });
  expect(compact.box.querySelector(".ev-card.compact .ev-performers")?.textContent).toContain("Guest artist");
  const form = await open(`${READING}/feedback`, events, details);
  expect(form.box.querySelector(".ev-form-meta")?.textContent).toContain("Guest artist");
  const page = await open(READING, events, details);
  const speakers = page.box.querySelector(".ev-pub > .ev-performers");
  expect(links(speakers)).toEqual(["/@speaker"]);
  expect(speakers?.textContent).toContain("Guest artist");
  expect(links(page.box.querySelector(".ev-people"))).toEqual(["/@desk"]);
  const roles = [...page.box.querySelectorAll(".ev-pub > .ev-performers, .ev-pub > .ev-people")];
  expect(roles[0]).toBe(speakers);
});

const joined = (e: Ev, who = ME): Ev => ({
  ...e,
  going: new Map([...e.going, [who, rec("ev/join", who, Date.now())]]),
  people: new Map([...e.people, [who, person(who, "going")]]),
});

async function open(sub: string, events: readonly Ev[], over: Partial<Setting> = {}): Promise<Drawn> {
  drawn?.unmount();
  document.body.replaceChildren();
  const page: Drawn = await draw(sub, {
    me: ME,
    events,
    city,
    title: "events",
    ...over,
    actions: {
      join: async (id: string) => {
        const cur = page.snap.getSnapshot().world.get(id);
        if (cur) page.put(joined(cur));
      },
      edit: async () => {},
      checkIn: async () => {},
      ...over.actions,
    },
  });
  drawn = page;
  await shown(page.box, ".v2bar");
  await settle();
  return page;
}

test("the home page opens on the community calendar, before the person's own events; V0.2's cards", async () => {
  const { box, asked, snap } = await open("", [ev(READING, ME, "读书会"), ev(TEA, OTHER, "茶会")]);
  expect(box.querySelector(".v2bar h1")?.textContent).toBe("events");
  const tabs = [...box.querySelectorAll(".ev-tabs button")];
  expect(tabs.map((b) => [b.textContent, b.getAttribute("aria-selected")])).toEqual([
    ["社区日历", "true"],
    ["你的活动", "false"],
  ]);
  const cal = box.querySelector(".ev-list")?.textContent ?? "";
  expect(cal).toContain("读书会");
  expect(cal).toContain("茶会");
  (tabs[1] as HTMLElement).click();
  await settle();
  const mine = box.querySelector(".ev-list")?.textContent ?? "";
  expect(mine).toContain("读书会");
  expect(mine).not.toContain("茶会");
  expect(asked).toContainEqual(["setPref", "tab", "mine"]);
  expect(snap.getSnapshot().pref.tab).toBe("mine");
}, 30_000);

test("the calendar says which time zone its times are in only to a person whose own clock is another", async () => {
  const own = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const far = own === "Pacific/Kiritimati" ? "Pacific/Pago_Pago" : "Pacific/Kiritimati";
  const line = (box: HTMLElement): string | null => box.querySelector(".ev-calh-z")?.textContent ?? null;
  expect(line((await open("", [ev(TEA, OTHER, "茶会", { tz: own })])).box)).toBeNull();
  expect(line((await open("", [ev(TEA, OTHER, "茶会", { tz: far })])).box)).toMatch(/^时间按 GMT[+-]\d/);
}, 30_000);

test("an event's page draws its title, place and hosts; signing up reaches the model", async () => {
  const { box, asked } = await open(TEA, [ev(TEA, OTHER, "茶会")]);
  await shown(box, ".ev-page");
  const page = box.querySelector(".ev-page") as HTMLElement;
  expect(page.textContent).toContain("茶会");
  expect(page.textContent).toContain("天台");
  const join = button(page, "报名");
  expect(join).toBeDefined();
  join?.click();
  await settle();
  expect(asked).toContainEqual(["join", TEA]);
  expect(page.querySelector(".ev-to")).toBeNull();
  expect(page.textContent).not.toContain("发送至本场活动");
  expect(box.querySelector(".ev-page")?.textContent).toContain("已报名");
  expect(box.querySelector(".ev-page")?.textContent).toContain("取消报名");
});

test("making an event through the form reaches the model with what was written", async () => {
  const { box, asked } = await open("new", []);
  await shown(box, ".ev-title-in");
  expect(box.querySelector(".ev-new")).toBeNull();
  type(box.querySelector(".ev-title-in") as HTMLTextAreaElement, "读书会");
  await settle();
  const go = box.querySelector(".ev-go") as HTMLButtonElement;
  go.click();
  await settle();
  expect(asked.filter(([what]) => what === "create")).toEqual([]);
  expect(box.textContent).toContain("请先填写地点");

  type(box.querySelector('input[placeholder="输入地点或线上链接"]') as HTMLInputElement, "天台");
  await settle();
  expect(box.textContent).not.toContain("请先填写地点");

  type(
    box.querySelector('input[aria-label="会议链接"]') as HTMLInputElement,
    "邀请你参加腾讯会议\n点击链接入会：https://meeting.tencent.com/dm/abc123\n会议号：123",
  );
  await settle();
  expect((box.querySelector('input[aria-label="会议链接"]') as HTMLInputElement).value).toBe("https://meeting.tencent.com/dm/abc123");
  expect(box.textContent).toContain("已提取链接");

  const about = box.querySelector("textarea.ev-about-inline") as HTMLTextAreaElement;
  expect(about.maxLength).toBe(4000);
  type(about, "测".repeat(3800));
  await settle();
  expect(box.querySelector(".ev-about-count")?.textContent).toBe("3800/4000");
  expect(box.querySelector(".ev-about-count")?.classList.contains("near")).toBe(true);
  type(about, "带上最近读的书");
  await settle();
  expect(document.querySelector(".ui-sheet")).toBeNull();
  expect(box.querySelector(".ev-about-count")?.textContent).toBe("7/4000");
  expect(box.querySelector(".ev-about-count")?.classList.contains("near")).toBe(false);

  button(box, "添加环节")?.click();
  await settle();
  type(box.querySelector('input[aria-label="环节主题"]') as HTMLInputElement, "开场分享");
  await settle();

  go.click();
  await settle();
  const made = asked.find(([what]) => what === "create")?.[1] as EvFields | undefined;
  expect(made).toMatchObject({
    title: "读书会",
    place: "天台",
    link: "https://meeting.tencent.com/dm/abc123",
    about: "带上最近读的书",
    scope: "public",
    agenda: [expect.objectContaining({ title: "开场分享" })],
  });
  expect(typeof made?.start).toBe("number");
});

test("the agenda can pick a reserved person and changing to plain text removes the identity", async () => {
  const seat = "did:seat:bafyreiaukcick4csgzcof2dkniykspgpkjct43bn2grkhwlxas7z5rguvq";
  const { box, asked } = await open("new", [], {
    city: { ...city, members: new Set([ME, seat]) },
    names: { [seat]: "Guest artist" },
    handles: { [seat]: "artist" },
  });
  type(box.querySelector(".ev-title-in") as HTMLTextAreaElement, "Art session");
  type(box.querySelector('input[placeholder="输入地点或线上链接"]') as HTMLInputElement, "Hall");
  await settle();
  for (const clear of [false, true]) {
    box.querySelector<HTMLButtonElement>(".ev-create-ag-add")?.click();
    await settle();
    const row = box.querySelector(".ev-create-ag-row:last-child");
    row?.querySelector<HTMLButtonElement>(".ev-ag-field > button")?.click();
    await settle();
    const choice = [...document.querySelectorAll<HTMLElement>(".ui-combo-item")].find((el) => el.textContent?.includes("@artist"));
    expect(choice).toBeDefined();
    choice?.click();
    await settle();
    expect(row?.querySelector(".ev-ag-picked")?.textContent).toContain("Guest artist");
    if (clear) {
      row?.querySelector<HTMLButtonElement>(".ev-ag-picked button")?.click();
      await settle();
      type(row?.querySelector(".ev-create-ag-who") as HTMLInputElement, "Guest artist");
      await settle();
    }
  }
  box.querySelector<HTMLButtonElement>(".ev-go")?.click();
  await settle();
  const created = asked.find(([action]) => action === "create")?.[1] as EvFields | undefined;
  expect(created?.agenda?.[0]).toMatchObject({ by: seat, who: "Guest artist" });
  expect(created?.agenda?.[1]).toMatchObject({ who: "Guest artist" });
  expect(created?.agenda?.[1]).not.toHaveProperty("by");
});

test("the name box takes no more than is kept: a name that fills it on the new or the edit page is saved whole", async () => {
  const room = async (sub: string, events: readonly Ev[]): Promise<number> => {
    const { box } = await open(sub, events);
    await shown(box, ".ev-title-in");
    return Number(box.querySelector(".ev-title-in")?.getAttribute("maxlength"));
  };
  for (const fits of [await room("new", []), await room(`${READING}/edit`, [ev(READING, ME, "读书会")])]) {
    const name = "字".repeat(fits);
    expect(bodyFor({ title: name }, undefined, Date.now()).title).toBe(name);
  }
});

test("the new page has no 「不属于任何城」 to choose: the city is written as it is, and visitors can publish public calendar events by default", async () => {
  const home = await open("new", []);
  await shown(home.box, ".ev-pub-box");
  const cityRow = home.box.querySelector(".ev-pub-row");
  expect(cityRow?.textContent).toBe("所属城本城");
  expect(cityRow?.querySelector("button")).toBeNull();
  expect(home.box.textContent).not.toContain("不属于任何城");
  button(home.box, "不公开 · 凭链接")?.click();
  await settle();
  expect(home.box.querySelector(".ev-pub-why")?.textContent).toBe("不进入任何日历、无需审核，收到链接的人可打开和报名");
  expect(home.box.querySelector('.ev-pub-why a[href="/passport"]')).toBeNull();

  const loading = await open("new", [], { city: { ...city, loaded: false, members: new Set(), member: false, allowVisitors: false } });
  await shown(loading.box, ".ev-pub-box");
  expect([...loading.box.querySelectorAll<HTMLButtonElement>(".ev-scope-seg button")].map((b) => [b.textContent, b.disabled])).toEqual([
    ["公开", true],
    ["仅本城居民", true],
    ["不公开 · 凭链接", false],
  ]);
  expect(loading.box.querySelector(".ev-pub-why")?.textContent).toBe("正在读取你在 本城 的居民身份…");
  expect(loading.box.querySelector('.ev-pub-why a[href="/passport"]')).toBeNull();

  const away = await open("new", [], { city: { ...city, members: new Set([OTHER]), member: false } });
  await shown(away.box, ".ev-pub-box");
  expect(away.box.querySelector(".ev-pub-row")?.textContent).toBe("所属城本城");
  const seen = [...away.box.querySelectorAll<HTMLButtonElement>(".ev-scope-seg button")];
  expect(seen.map((b) => [b.textContent, b.disabled, b.getAttribute("aria-pressed")])).toEqual([
    ["公开", false, "true"],
    ["仅本城居民", true, "false"],
    ["不公开 · 凭链接", false, "false"],
  ]);
  expect(away.box.querySelector(".ev-pub-why")?.textContent).toBe("首次在 本城 发起活动，提交后经策展审核进入日历");
  expect(away.box.querySelector('.ev-pub-why a[href="/passport"]')).toBeNull();
  expect(away.box.querySelector(".ev-go")?.textContent).toBe("提交审核");

  type(away.box.querySelector(".ev-title-in") as HTMLTextAreaElement, "茶会");
  type(away.box.querySelector('input[placeholder="输入地点或线上链接"]') as HTMLInputElement, "天台");
  type(away.box.querySelector('input[data-field="name"]') as HTMLInputElement, "小远");
  type(away.box.querySelector('input[data-field="contact-value"]') as HTMLInputElement, "@xiaoyuan");
  type(away.box.querySelector('textarea[data-field="background"]') as HTMLTextAreaElement, "常组织社区茶会");
  await settle();
  (away.box.querySelector(".ev-go") as HTMLButtonElement).click();
  await settle();
  const made = away.asked.find(([what]) => what === "create")?.[1] as EvFields | undefined;
  expect(made).toMatchObject({ title: "茶会", scope: "public" });

  const gated = await open("new", [], { city: { ...city, members: new Set([OTHER]), member: false, allowVisitors: false } });
  await shown(gated.box, ".ev-pub-box");
  const gatedSeen = [...gated.box.querySelectorAll<HTMLButtonElement>(".ev-scope-seg button")];
  expect(gatedSeen.map((b) => [b.textContent, b.disabled, b.getAttribute("aria-pressed")])).toEqual([
    ["公开", false, "true"],
    ["仅本城居民", true, "false"],
    ["不公开 · 凭链接", false, "false"],
  ]);
  expect(gated.box.querySelector(".ev-go")?.textContent).toBe("提交审核");

  const nowhere = await open("new", [], { city: null });
  await shown(nowhere.box, ".ev-pub-box");
  expect(nowhere.box.querySelector(".ev-pub-why")?.textContent).toBe("不进入任何日历、无需审核，收到链接的人可打开和报名");
  expect(nowhere.box.querySelector('.ev-pub-why a[href="/passport"]')).toBeNull();
}, 30_000);

test("new event page supports all-day toggle, inline style swatches, quick tag chips, account hosts, and custom plain names", async () => {
  const VISITOR = "did:zu:visitor";
  const existing = ev(TEA, OTHER, "茶会", { tags: ["读书", "夜聊"] });
  const { box, asked } = await open("new", [existing], {
    names: { [ME]: "我", [OTHER]: "小茶", [VISITOR]: "路过旅人" },
    handles: { [ME]: "me", [OTHER]: "xiaocha", [VISITOR]: "traveler" },
    known: [ME, OTHER, VISITOR],
  });
  await shown(box, ".ev-create");

  button(box, "+ 读书")?.click();
  await settle();
  expect(box.querySelector(".ui-tag-t")?.textContent).toBe("读书");

  (box.querySelector('.ev-tint-dot[aria-label="海蓝"]') as HTMLButtonElement).click();
  (box.querySelectorAll<HTMLButtonElement>(".ev-motif-btn")[2] as HTMLButtonElement).click();
  await settle();
  expect(document.querySelector(".ui-sheet")).toBeNull();
  expect(box.querySelector(".ev-create-poster")?.getAttribute("data-motif")).toBe("dots");

  (box.querySelector('.ev-time-allday [role="switch"]') as HTMLButtonElement).click();
  await settle();
  expect(box.querySelector(".ev-dur")?.textContent).toBe("全天");

  const cohostIn = box.querySelector(".ev-cohost-in") as HTMLInputElement;
  cohostIn.focus();
  type(cohostIn, "@traveler");
  await settle();
  const visitorOpt = [...box.querySelectorAll<HTMLElement>('.ev-cohost-search [role="option"]')].find((el) =>
    el.textContent?.includes("路过旅人"),
  );
  visitorOpt?.click();
  await settle();

  cohostIn.focus();
  type(cohostIn, "清迈老城茶馆");
  await settle();
  cohostIn.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await settle();

  const chipsText = box.querySelector(".ev-cohost-chips")?.textContent ?? "";
  expect(chipsText).toContain("我");
  expect(chipsText).toContain("路过旅人");
  expect(chipsText).toContain("@traveler");
  expect(chipsText).toContain("清迈老城茶馆");

  type(box.querySelector(".ev-title-in") as HTMLTextAreaElement, "全天市集");
  type(box.querySelector('input[placeholder="输入地点或线上链接"]') as HTMLInputElement, "广场");
  await settle();
  (box.querySelector(".ev-go") as HTMLButtonElement).click();
  await settle();
  const made = asked.find(([what]) => what === "create")?.[1] as EvFields | undefined;
  expect(made).toMatchObject({
    title: "全天市集",
    place: "广场",
    allDay: true,
    tint: "ocean",
    motif: "dots",
    tags: ["读书"],
    hosts: [ME, VISITOR, "清迈老城茶馆"],
  });
});

test("my events: one the person signed up for is under 你的活动 with their state; its ticket draws as a QR and is signed again before it expires", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
  try {
    const signed: number[] = [];
    const ticket = async (eventId: string): Promise<string> => {
      signed.push(Date.now());
      return `os:ticket:${eventId}-${signed.length}`;
    };
    const tea = joined(ev(TEA, OTHER, "茶会"));
    const home = await open("", [tea], { actions: { ticket } });
    const mine = home.box.querySelector(".ev-list")?.textContent ?? "";
    expect(mine).toContain("茶会");
    expect(mine).toContain("已通过");
    signed.length = 0;
    const { box } = await open(`${TEA}/ticket`, [tea], { actions: { ticket } });
    expect(box.textContent).toContain("茶会");
    await vi.waitFor(() => expect(document.querySelector(".ev-ticket-qr svg")).not.toBeNull(), { timeout: 5000 });
    expect(signed).toHaveLength(1);
    const first = document.querySelector(".ev-ticket-qr")?.innerHTML;
    vi.advanceTimersByTime(31_000);
    await vi.waitFor(() => expect(signed).toHaveLength(2), { timeout: 5000 });
    await vi.waitFor(() => expect(document.querySelector(".ev-ticket-qr")?.innerHTML).not.toBe(first), { timeout: 5000 });
  } finally {
    vi.useRealTimers();
  }
});

test("an event's page leaves its places to other apps with the event's id", async () => {
  const asked: [string, unknown][] = [];
  const renderSlot = ((name: string, owner: unknown) => {
    asked.push([name, owner]);
    return null;
  }) as Setting["renderSlot"];
  const archive = { ...CAPABILITIES_OFF, archive: { enabled: true, source: "record" as const } };
  await open(TEA, [ev(TEA, OTHER, "茶会", { state: "ended", live: true, capabilities: archive })], {
    ...(renderSlot ? { renderSlot } : {}),
  });
  const places = new Map(asked);
  expect(places.get("events.out")).toEqual({ sub: TEA });
  for (const name of ["events.live", "events.says", "events.materials", "events.poap", "events.record", "events.curate"]) {
    expect(places.has(name)).toBe(false);
  }
  expect(places.get("events.recap")).toMatchObject({
    sub: TEA,
    event: { event: TEA },
    surface: "public",
    phase: "after",
    from: `/events/t1`,
  });
  expect(places.has("events.echo")).toBe(false);
});

test("any account host edits through the edit page, finds the hosts in settings, and the public page links account hosts to their @handle", async () => {
  const shared = ev(READING, OTHER, "读书会", { hosts: [OTHER, ME, "清迈老城茶馆"] });
  const events = [shared, ev(TEA, OTHER, "茶会")];
  const { box, asked } = await open(`${READING}/edit`, events, {
    names: { [ME]: "我", [OTHER]: "小茶" },
    handles: { [ME]: "me", [OTHER]: "xiaocha" },
  });
  await shown(box, ".ev-title-in");
  const form = box.querySelector(".ev-form") as HTMLElement;
  expect(form.textContent).not.toContain("不能改");
  expect([...form.querySelectorAll(".ev-pill[data-locked]")].map((x) => x.textContent)).toEqual(["本城", "公开"]);
  expect(form.querySelector(".ev-hosts-card")).toBeNull();
  type(box.querySelector(".ev-title-in") as HTMLTextAreaElement, "读书夜");
  await settle();
  [...box.querySelectorAll<HTMLButtonElement>(".ev-go")].find((b) => b.textContent === "保存")?.click();
  await settle();
  expect(asked).toContainEqual(["edit", READING, expect.objectContaining({ title: "读书夜" })]);

  const settings = await open(`${READING}/manage/settings`, events, {
    names: { [ME]: "我", [OTHER]: "小茶" },
    handles: { [ME]: "me", [OTHER]: "xiaocha" },
  });
  await shown(settings.box, ".ev-hosts");
  expect(settings.box.querySelector(".ev-hosts")?.textContent).toContain("小茶@xiaocha");
  expect(settings.box.querySelector(".ev-hosts")?.textContent).toContain("清迈老城茶馆");

  const pub = await open(READING, events, {
    names: { [ME]: "我", [OTHER]: "小茶" },
    handles: { [ME]: "me", [OTHER]: "xiaocha" },
  });
  await shown(pub.box, ".ev-page");
  expect(links(pub.box.querySelector(".ev-people"))).toEqual(["/@xiaocha", "/@me"]);
  expect(pub.box.querySelector(".ev-people")?.textContent).toContain("清迈老城茶馆");

  const other = await open(`${TEA}/edit`, events);
  await shown(other.box, ".ev-page");
  expect(other.box.querySelector(".ev-title-in")).toBeNull();
  expect(other.box.querySelector(".ev-page")?.textContent).toContain("茶会");
});

test("the door and the manage page draw for a host; checking someone in by hand reaches the model", async () => {
  const e = joined(ev(READING, ME, "读书会"), OTHER);
  const door = await open(`${READING}/checkin`, [e], { pref: { cam: "off" } });
  await shown(door.box, ".ev-door-list");
  expect(door.box.querySelector(".ev-door-n")?.textContent).toBe("0 / 1 已签到");
  button(door.box.querySelector(".ev-door-list") as HTMLElement, "签到")?.click();
  await settle();
  expect(door.asked).toContainEqual(["checkIn", READING, OTHER, {}]);

  const manage = await open(`${READING}/manage/guests`, [e]);
  await shown(manage.box, ".ev-page");
  expect(manage.box.querySelector(".ev-page")?.textContent).toContain("读书会");
  expect(manage.box.querySelector(".ev-page")?.textContent).toContain("已通过 1");
});

test("someone with no identity sees the city's calendar and an event's public page; sharing and the calendar file carry its address", async () => {
  const tea = ev(TEA, OTHER, "茶会");
  const home = await open("", [tea], { me: "" });
  expect(home.box.querySelector(".ev-tabs")).toBeNull();
  expect(home.box.querySelector(".ev-list")?.textContent).toContain("茶会");

  const copied: string[] = [];
  const copyText = async (text: string): Promise<boolean> => {
    copied.push(text);
    return true;
  };
  const page = await open(TEA, [tea], { me: "", device: { copyText } });
  await shown(page.box, ".ev-page");
  expect(page.box.querySelector(".ev-page")?.textContent).toContain("茶会");
  (page.box.querySelector('.v2bar [aria-label="邀请"]') as HTMLButtonElement).click();
  await shown(document, ".ui-sheet");
  const sheet = document.querySelector(".ui-sheet") as HTMLElement;
  expect(sheet.textContent).not.toContain("http://localhost:3000/events/t1");
  const copy = [...sheet.querySelectorAll("button")].find((b) => b.textContent === "复制链接") as HTMLButtonElement;
  await act(async () => copy.click());
  expect(copied).toEqual(["http://localhost:3000/events/t1"]);

  const file = ics(tea, `https://city.example/events/t1`, Date.UTC(2026, 10, 18));
  expect(file).toContain(`UID:${TEA}`);
  expect(file).toContain("SUMMARY:茶会");
  expect(file).toContain("LOCATION:天台");
  expect(file).toContain("BEGIN:VEVENT");
});

test.each(["invite", "promote"])("the %s QR, saved image, clipboard and share link target the selected page", async (mode) => {
  const t = appWords("events");
  const copyText = vi.fn(async () => true);
  const share = vi.fn(async () => {});
  const saveQrImage = vi.fn(async () => {});
  const device = { copyText, share, saveQrImage, canShare: () => true, publicUrl: (path: string) => `https://city.example${path}` };
  const page = await open(mode === "invite" ? READING : `${READING}/manage`, [ev(READING, ME, "读书会")], {
    me: mode === "invite" ? "" : ME,
    device,
  });
  const openSheet = mode === "invite" ? '.v2bar [aria-label="邀请"]' : ".ev-promote-open";
  await shown(page.box, openSheet);
  await act(async () => page.box.querySelector<HTMLButtonElement>(openSheet)?.click());
  await shown(document, ".ui-sheet");
  const sheet = document.querySelector(".ui-sheet") as HTMLElement;
  const qr = () => sheet.querySelector(".ev-qr path")?.getAttribute("d");
  const url = "https://city.example/events/a1";
  expect(qr()).toBe(qrFigure(url).path);
  expect(button(sheet, "保存二维码")).toBeUndefined();
  await act(async () => button(sheet, t("Upload Materials"))?.click());
  expect(qr()).toBe(qrFigure(`${url}/upload`).path);
  await act(async () => button(sheet, "保存二维码")?.click());
  expect(saveQrImage).toHaveBeenCalledExactlyOnceWith(`${url}/upload`, "a1-upload-qr.png");
  await act(async () => button(sheet, t("Copy Upload Link"))?.click());
  await act(async () => button(sheet, t("Share"))?.click());
  expect(copyText).toHaveBeenCalledWith(`${url}/upload`);
  expect(share).toHaveBeenCalledWith("读书会", `${url}/upload`);
  await act(async () => button(sheet, t("Public Page"))?.click());
  expect(qr()).toBe(qrFigure(url).path);
  expect(button(sheet, "保存二维码")).toBeUndefined();
});

test("if the upload QR image can’t be saved, the sheet keeps the upload link available", async () => {
  const t = appWords("events");
  const copyText = vi.fn(async () => true);
  const page = await open(READING, [ev(READING, ME, "读书会")], {
    device: { copyText, saveQrImage: vi.fn().mockRejectedValue(new Error("Canvas unavailable")) },
  });
  await act(async () => page.box.querySelector<HTMLButtonElement>('.v2bar [aria-label="邀请"]')?.click());
  await shown(document, ".ui-sheet");
  await act(async () => button(document, t("Upload Materials"))?.click());
  await act(async () => button(document, "保存二维码")?.click());
  expect(page.said).toContain("!无法保存二维码。可以复制上传链接。");
  await act(async () => button(document, t("Copy Upload Link"))?.click());
  expect(copyText).toHaveBeenCalledWith("http://localhost:3000/events/a1/upload");
});

test("an event that is no longer public stops offering the upload QR", async () => {
  const t = appWords("events");
  const e = ev(READING, ME, "读书会");
  const page = await open(READING, [e]);
  await act(async () => page.box.querySelector<HTMLButtonElement>('.v2bar [aria-label="邀请"]')?.click());
  await shown(document, ".ui-sheet");
  await act(async () => button(document, t("Upload Materials"))?.click());
  expect(button(document, "保存二维码")).toBeDefined();
  page.put({ ...e, scope: "polis" });
  expect(button(document, t("Upload Materials"))).toBeUndefined();
  expect(button(document, "保存二维码")).toBeUndefined();
});

test("the scanner preserves the upload path for an event in this city", async () => {
  let scan: ((code: string) => void) | undefined;
  const page = await open("", [ev(READING, ME, "读书会")], {
    me: "",
    device: {
      lens: (_, take) => {
        scan = take;
        return () => {};
      },
    },
  });
  await act(async () => page.box.querySelector<HTMLButtonElement>('.v2bar [aria-label="扫码"]')?.click());
  await vi.waitFor(() => expect(scan).toBeDefined());
  await act(async () => scan?.("http://localhost:3000/events/a1/upload"));
  expect(page.went).toEqual(["/events/a1/upload"]);
});

test("an event's cover is the file the model names, shown by the address useFile gives", async () => {
  const asked: [string, string][] = [];
  const fileUrl = (cid: string, type: string): string | undefined => {
    asked.push([cid, type]);
    return "blob:cover";
  };
  const { box } = await open(TEA, [ev(TEA, OTHER, "茶会", { cover: "bafkreicover", coverType: "image/jpeg" })], { useFile: fileUrl });
  await shown(box, ".ev-page");
  await vi.waitFor(() => expect(box.querySelector(".ev-poster.cover img")?.getAttribute("src")).toBe("blob:cover"), { timeout: 5000 });
  expect(asked).toContainEqual(["bafkreicover", "image/jpeg"]);
});

test("an event the city keeps from V0.2 shows as any event, unmarked, and is signed up for; it has no manage page (zumind 0165)", async () => {
  const host = `did:v02:${"a".repeat(64)}`;
  const OLD = `${host}~talk`;
  const kept = ev(OLD, host, "去年的分享会", {
    archived: true,
    checkin: "host",
    going: new Map([[OTHER, rec("ev/join", OTHER, Date.now() - HOUR)]]),
    src: {
      from: "Social Layer",
      id: "42",
      url: "https://app.sola.day/event/detail/42",
      group: "g",
      host: "",
      seen: 0,
      gid: "",
      series: "",
    },
  });
  const { box, asked } = await open(OLD, [kept]);
  await shown(box, ".ev-page");
  const page = box.querySelector(".ev-page") as HTMLElement;
  expect(page.textContent).toContain("去年的分享会");
  expect(page.textContent).not.toContain("Social Layer · g");
  expect(page.querySelector('.ev-who a[href="https://app.sola.day/event/detail/42"]')?.textContent).toBe("g");
  expect(page.textContent).not.toContain("旧版");
  expect(page.textContent).not.toContain("暂时不能在这里报名");
  expect(page.querySelector('a[href$="/manage"]')).toBeNull();
  expect(asked).toEqual([]);
  button(page, "报名")?.click();
  await settle();
  expect(asked).toContainEqual(["join", OLD]);
  const after = box.querySelector(".ev-page")?.textContent ?? "";
  expect(after).toContain("取消报名");
  expect(after).toContain("添加到日历");
  expect(links(box.querySelector(".ev-pub .ev-act"))).not.toContain("/events/talk/ticket");

  const home = await open("", [joined(kept)], { pref: { tab: "mine" } });
  const item = [...home.box.querySelectorAll(".ev-item")].find((c) => c.textContent?.includes("去年的分享会"));
  expect(item?.textContent).not.toContain("旧版");
  expect(links(item)).toContain("/events/talk/ticket");
}, 30_000);

test("an old link to an event, by the id it had in V0.2, leads to that event as it is now", async () => {
  const OLD = `did:v02:${"a".repeat(64)}~v02-${"c".repeat(64)}`;
  const kept = ev(OLD, `did:v02:${"a".repeat(64)}`, "旧链接指的那一场", { archived: true, was: "c".repeat(64) });
  expect((await open(`${"c".repeat(64)}/manage`, [kept])).went).toEqual(["/events/cccccccccc/manage"]);
  expect((await open("d".repeat(64), [kept])).went).toEqual([]);
});

test("a link to an event the city has since taken in itself leads to the city's record, by V0.2's id or by the ref it was kept at", async () => {
  const KEPT = `did:v02:${"a".repeat(64)}~v02-${"c".repeat(64)}`;
  const NOW_AT = "did:zu:city~sola-77";
  const taken = ev(NOW_AT, "did:zu:city", "城自己收进来的那一场", { also: [KEPT, "c".repeat(64)] });
  expect((await open("c".repeat(64), [taken])).went).toEqual(["/events/sola-77"]);
  expect((await open(`${KEPT}/manage`, [taken])).went).toEqual(["/events/sola-77/manage"]);
  expect((await open(NOW_AT, [taken])).went).toEqual([]);
});

test("English event titles format Notion/Luma-style slug + short code URLs and survive title renames", async () => {
  const DINNER = `${ME}~m3k9x2-1a2b`;
  const dinner = ev(DINNER, ME, "Weekly Dinner #4", { checkin: "host" });
  const home = await open("", [dinner]);
  expect(links(home.box.querySelector(".ev-list"))).toContain("/events/weekly-dinner-4-m3k9x2-1a2b");

  const renamed = ev(DINNER, ME, "Friday Potluck", { checkin: "host" });
  const stale = await open("weekly-dinner-4-m3k9x2-1a2b", [renamed]);
  await shown(stale.box, ".ev-page");
  expect(stale.box.querySelector(".ev-title")?.textContent).toBe("Friday Potluck");
});

test("closing and restoring: the row says once what it does, the dialog only asks, and the button is busy until the model has the record", async () => {
  const targets: string[] = [];
  let land = (): void => {};
  const state = (eventId: string, target: string): Promise<void> =>
    new Promise<void>((resolve) => {
      targets.push(target);
      land = () => {
        const cur = drawn?.snap.getSnapshot().world.get(eventId);
        if (cur) drawn?.put({ ...cur, state: target === "cancelled" ? "cancelled" : "", stateAt: Date.now() });
        resolve();
      };
    });
  const { box } = await open(`${READING}/manage/settings`, [ev(READING, ME, "读书会")], { actions: { state } });
  await shown(box, ".ev-settings-tab");
  const tab = (): HTMLElement => box.querySelector(".ev-settings-tab") as HTMLElement;
  expect(tab().textContent).not.toContain("取消与删除");
  expect(tab().textContent).toContain("停止报名并从日历撤下；结束以前可以重新开启");

  button(tab(), "关闭活动")?.click();
  const dialog = await vi.waitFor(() => {
    const found = document.querySelector('[role="alertdialog"]');
    expect(found).not.toBeNull();
    return found as HTMLElement;
  });
  expect(dialog.textContent).toContain("关闭「读书会」？");
  expect(dialog.textContent).not.toContain("停止报名并从日历撤下");
  button(dialog, "关闭活动")?.click();
  await settle();
  expect(targets).toEqual(["cancelled"]);
  expect(button(tab(), "正在关闭…")?.disabled).toBe(true);
  expect(button(tab(), "关闭活动")).toBeUndefined();
  land();
  await settle();
  expect(button(tab(), "正在关闭…")).toBeUndefined();

  button(tab(), "恢复活动")?.click();
  await settle();
  expect(targets).toEqual(["cancelled", "upcoming"]);
  expect(button(tab(), "正在恢复…")?.disabled).toBe(true);
  land();
  await settle();
  expect(button(tab(), "关闭活动")?.disabled).toBe(false);
}, 30_000);

test("a host starts the event before its time and ends it: each asks once, writes the state and goes back to manage", async () => {
  const targets: string[] = [];
  let land = (): void => {};
  const state = (eventId: string, target: string): Promise<void> =>
    new Promise<void>((resolve) => {
      targets.push(target);
      land = () => {
        const cur = drawn?.snap.getSnapshot().world.get(eventId);
        if (cur) drawn?.put({ ...cur, state: target === "live" || target === "ended" ? target : "", stateAt: Date.now() });
        resolve();
      };
    });
  const { box, went, at: go } = await open(`${READING}/manage`, [ev(READING, ME, "读书会")], { actions: { state } });
  await shown(box, '.ev-overview[data-phase="before"]');
  expect(button(box, "结束活动")).toBeUndefined();

  button(box, "提前开始")?.click();
  const asked = await vi.waitFor(() => {
    const found = document.querySelector('[role="alertdialog"]');
    expect(found).not.toBeNull();
    return found as HTMLElement;
  });
  expect(asked.textContent).toContain("现在开始「读书会」？");
  button(asked, "开始活动")?.click();
  await settle();
  expect(targets).toEqual(["live"]);
  expect(button(box, "正在开始…")?.disabled).toBe(true);
  land();
  await settle();
  expect(went).toContain(`/events/a1/manage`);

  await go(`${READING}/manage`);
  await shown(box, ".ev-live-tab");
  expect(button(box, "提前开始")).toBeUndefined();
  button(box, "结束活动")?.click();
  const ending = await vi.waitFor(() => {
    const found = document.querySelector('[role="alertdialog"]');
    expect(found).not.toBeNull();
    return found as HTMLElement;
  });
  expect(ending.textContent).toContain("结束「读书会」？");
  button(ending, "结束活动，查看复盘")?.click();
  await settle();
  expect(targets).toEqual(["live", "ended"]);
  land();
  await settle();
  await go(`${READING}/manage`);
  await shown(box, '.ev-overview[data-phase="after"]');
  expect(button(box, "结束活动")).toBeUndefined();
  expect(button(box, "提前开始")).toBeUndefined();
}, 30_000);

test("the 活动中 tab, opened before the day, offers to start now", async () => {
  const { box } = await open(`${READING}/manage/live`, [ev(READING, ME, "读书会")]);
  await shown(box, ".ev-live-tab");
  expect(button(box, "提前开始")?.disabled).toBe(false);
  expect(button(box, "结束活动")).toBeUndefined();
}, 30_000);

test("the overview says no 「0 人已报名」 and the hosts card, in settings, keeps 添加发起人 in its header without redundant curator-removal copy", async () => {
  const waiting = ev(READING, ME, "读书会", { approve: true, people: new Map([[OTHER, person(OTHER, "pending")]]) });
  const { box, at: go } = await open(`${READING}/manage`, [waiting]);
  await shown(box, ".ev-overview");
  const sum = box.querySelector(".ev-ov-sum") as HTMLElement;
  expect(sum.textContent).not.toContain("人已报名");
  expect(sum.textContent).toContain("待审批 1");
  expect(box.querySelector(".ev-overview .ev-hosts")).toBeNull();
  await go(`${READING}/manage/settings`);
  await settle();
  expect(box.querySelector(".ev-hosts-head")?.textContent).toContain("添加发起人");
  expect(box.querySelector(".ev-hosts")?.textContent).not.toContain("本城策展人或协调者可在策展中移除你");

  const none = await open(`${READING}/manage`, [ev(READING, ME, "读书会")]);
  await shown(none.box, ".ev-overview");
  expect(none.box.querySelector(".ev-ov-sum p")?.textContent).toBe("暂无报名");
}, 30_000);

test("on the edit page the poster keeps its date clear of overlay buttons, while the new page places cover controls below the poster", async () => {
  const { readFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const css = readFileSync(join(import.meta.dirname, "../src/client/events.css"), "utf8");
  expect(css).toContain(".ev-form-l .ev-poster.big:not(.cover) { padding-bottom: calc(22px + var(--ev-cover-b)); }");
  expect(css).toMatch(/\.ev-cover-b \{ height: var\(--ev-cover-b\);/);
  expect(css).toMatch(/\.ev-cover-bs \{ position: absolute; z-index: 2; right: 10px; bottom: 10px;/);
  expect(css).toContain(".ev-cover { --ev-cover-b: 36px; }");

  const editPage = await open(`${READING}/edit`, [ev(READING, ME, "读书会")]);
  await shown(editPage.box, ".ev-form-l .ev-cover .ev-poster.big");
  expect(editPage.box.querySelector(".ev-form-l .ev-cover .ev-cover-bs")?.textContent).toContain("上传图片");

  const newPage = await open("new", []);
  await shown(newPage.box, ".ev-create-side .ev-create-poster");
  expect(newPage.box.querySelector(".ev-create-side .ev-cover-bs")).toBeNull();
  expect(newPage.box.querySelector(".ev-create-side .ev-poster-bar")?.textContent).toContain("上传图片");
});

test("a rejected event: its hosts read why on its page, and are offered only to copy it, or delete it, not to send it out or run it", async () => {
  const e = ev(READING, ME, "读书会", { review: "no", why: "地点不对", everListed: false });
  const page = await open(READING, [e]);
  await shown(page.box, ".ev-banner");
  const box = page.box.querySelector(".ev-banner")?.textContent ?? "";
  expect(box).toContain("已驳回");
  expect(box).toContain("驳回原因");
  expect(box).toContain("地点不对");

  const manage = await open(`${READING}/manage`, [e]);
  await shown(manage.box, ".ev-overview");
  const overview = manage.box.querySelector(".ev-overview")?.textContent ?? "";
  expect(overview).toContain("地点不对");
  expect(overview).toContain("复制活动");
  expect(overview).toContain("删除活动");
  for (const word of ["邀请", "分享", "签到", "进入现场", "录制", "编辑活动"]) expect(overview).not.toContain(word);

  const list = await open("", [e], { pref: { tab: "mine" } });
  await shown(list.box, ".ev-acts");
  expect([...list.box.querySelectorAll(".ev-acts a")].map((a) => a.textContent)).toEqual(["管理", "复制活动"]);
}, 30_000);

test("an event on the calendar is 已发布 to its host; their card says it once, with no 「你办的」 beside 「… 发起」", async () => {
  const { box } = await open("", [ev(READING, ME, "读书会", { reviewRec: "r1", reviewAt: Date.now() })], { pref: { tab: "mine" } });
  await shown(box, ".ev-card");
  const card = box.querySelector(".ev-card")?.textContent ?? "";
  expect(card).toContain("已发布");
  expect(card).toContain("发起");
  expect(card).not.toContain("你办的");
  expect(box.querySelector(".ev-note-r")?.textContent).toBe("已发布");
}, 30_000);

test("an event written on this device and not yet kept by the city says 未发送 on its card, in the list and the compact view", async () => {
  const events = [ev(READING, ME, "读书会", { pending: true }), ev(TEA, OTHER, "茶会")];
  for (const view of ["list", "compact"]) {
    const page = await open("", events, { pref: { view } });
    drawn = page;
    await shown(page.box, ".ev-card");
    const card = (title: string): Element | undefined =>
      [...page.box.querySelectorAll(".ev-card")].find((c) => c.textContent?.includes(title));
    expect(card("读书会")?.querySelector(".unsent")?.textContent).toContain("未发送");
    expect(card("茶会")?.querySelector(".unsent")).toBeNull();
    page.unmount();
    drawn = undefined;
    document.body.replaceChildren();
  }
}, 30_000);

test("manage separates 活动中 into its own tab: opens on 活动中 during the day while keeping 概览 intact, and returns to manage from checkin and edit", async () => {
  const now = Date.now();
  const upcoming = ev(READING, ME, "读书会", { start: now + 24 * HOUR, end: now + 26 * HOUR });
  const before = await open(`${READING}/manage`, [upcoming], { now });
  const beforeTabs = [...before.box.querySelectorAll(".ev-manage .ev-tabs a")];
  expect(beforeTabs.map((a) => [a.textContent?.trim(), a.getAttribute("aria-selected")])).toEqual([
    ["概览", "true"],
    ["活动中", "false"],
    ["名单", "false"],
    ["设置", "false"],
  ]);
  expect(before.box.querySelector(".ev-overview")?.textContent).toContain("编辑活动内容");
  expect(before.box.querySelector(".ev-overview")?.textContent).not.toContain("进入现场");

  await before.at(`${READING}/manage/live`);
  await settle();
  expect(before.box.querySelector(".ev-live-tab")?.textContent).not.toContain("已签到");
  expect(before.box.querySelector('.ev-live-tab [aria-label="开启现场"]')).toBeNull();
  expect(before.box.querySelector('.ev-live-tab a[href^="/live/"]')).toBeNull();

  const liveEv = ev(READING, ME, "读书会", {
    start: now - 30 * 60_000,
    end: now + 90 * 60_000,
    live: true,
    checkin: "host",
  });
  const day = await open(`${READING}/manage`, [liveEv], {
    now,
    renderSlot: (name, owner) => {
      if (name === "events.strip") return <div data-slot={(owner as { surface?: string }).surface}>本场素材</div>;
      if (name === "events.toolbox")
        return (
          <a href="/zutalk" data-record={(owner as { sub?: string }).sub}>
            ZuTalk
          </a>
        );
      return null;
    },
  });
  const dayTabs = [...day.box.querySelectorAll(".ev-manage .ev-tabs a")];
  expect(dayTabs.map((a) => [a.textContent?.trim(), a.getAttribute("aria-selected")])).toEqual([
    ["概览", "false"],
    ["活动中", "true"],
    ["名单", "false"],
    ["设置", "false"],
  ]);
  expect(day.box.querySelector(".ev-live-dot")).not.toBeNull();
  expect(day.box.querySelector('.ev-live-tab [data-slot="live"]')?.textContent).toBe("本场素材");
  const scan = day.box.querySelector(`.ev-live-tab a[href^="/events/a1/checkin?"]`)?.getAttribute("href") ?? "";
  expect(new URL(scan, "http://x").searchParams.get("from")).toBe(`/events/a1/manage`);
  await act(async () => button(day.box, "更多工具")?.click());
  await settle();
  expect(document.querySelector(`a[href="/zutalk"][data-record="${READING}"]`)?.textContent).toContain("ZuTalk");

  await day.at(`${READING}/manage/overview`);
  await settle();
  expect(day.box.querySelector(".ev-overview")?.textContent).toContain("发起人与协作者");

  const checkin = await open(`${READING}/checkin`, [liveEv], {
    now,
    device: { query: (k) => (k === "from" ? `/events/a1/manage` : "") },
  });
  const backBtn = checkin.box.querySelector(".v2bar .sq.dark") as HTMLButtonElement;
  expect(backBtn?.getAttribute("aria-label")).toBe("返回管理");
  backBtn?.click();
  expect(checkin.went).toEqual([`/events/a1/manage`]);

  const legacy = await open(`${READING}/checkin`, [liveEv], { now, device: { query: (k) => (k === "from" ? "manage" : "") } });
  const legacyBack = legacy.box.querySelector(".v2bar .sq.dark") as HTMLButtonElement;
  expect(legacyBack?.getAttribute("aria-label")).toBe("返回活动");
  legacyBack?.click();
  expect(legacy.went).toEqual(["/events/a1"]);
}, 30_000);

test("the public page lifts only the recap above the description once over, and draws no old live or materials place", async () => {
  const now = Date.now();
  const renderSlot = (name: string) => <div data-place={name}>{name}</div>;

  const upcomingEv = ev(TEA, OTHER, "预告讨论会", { start: now + 2 * HOUR, end: now + 4 * HOUR, crew: [ME] });
  const before = await open(TEA, [upcomingEv], { now, renderSlot });
  expect(before.box.querySelector('a[href^="/tape/"]')).toBeNull();
  expect(before.box.textContent).not.toContain("录制");
  expect(before.box.querySelector('[data-place="events.echo"]')).toBeNull();

  const defaultDayEv = ev(TEA, OTHER, "默认讨论会", { start: now - 20 * 60_000, end: now + HOUR, about: "长介绍正文", crew: [ME] });
  const duringOff = await open(TEA, [defaultDayEv], { now, renderSlot });
  expect(duringOff.box.querySelector('a[href^="/live/"]')).toBeNull();
  expect(duringOff.box.textContent).not.toContain("进入现场");

  const liveEv = ev(TEA, OTHER, "现场讨论会", { start: now - 20 * 60_000, end: now + HOUR, about: "长介绍正文", crew: [ME], live: true });
  const during = await open(TEA, [liveEv], { now, renderSlot });
  expect(during.box.querySelector('a[href^="/live/"]')).toBeNull();
  expect(during.box.querySelector('[data-place="events.strip"]')).not.toBeNull();
  expect(during.box.querySelector('a[href^="/tape/"]')).toBeNull();
  expect(during.box.textContent).not.toContain("录制");
  expect(during.box.querySelector('[data-place="events.echo"]')).toBeNull();
  expect(during.box.querySelector(".ev-after")).toBeNull();
  expect(during.box.querySelector('[data-place="events.materials"], [data-place="events.live"]')).toBeNull();

  const endedEv = ev(TEA, OTHER, "往期讨论会", { start: now - 4 * HOUR, end: now - 2 * HOUR, about: "长介绍正文", crew: [ME], live: true });
  const after = await open(TEA, [endedEv], { now, renderSlot });
  expect(after.box.querySelector('a[href^="/tape/"]')).toBeNull();
  expect(after.box.textContent).not.toContain("录制");
  expect(after.box.querySelector('[data-place="events.echo"]')).toBeNull();
  const afterHtml = after.box.querySelector(".ev-pub")?.innerHTML ?? "";
  expect(afterHtml.indexOf('data-place="events.recap"')).toBeGreaterThan(-1);
  expect(afterHtml.indexOf('data-place="events.recap"')).toBeLessThan(afterHtml.indexOf("长介绍正文"));
  expect(after.box.querySelector('[data-place="events.materials"], [data-place="events.live"]')).toBeNull();
}, 30_000);

test("enabling Live and check-in in manage/settings immediately saves each as a rule and legacy registration/more routes open Settings", async () => {
  const { box, asked, at } = await open(`${READING}/manage/registration`, [ev(READING, ME, "读书会")], {
    actions: { saveRules: async () => ({ ok: true, data: undefined }) },
  });
  await shown(box, ".ev-settings-tab");
  expect(box.querySelector('.ev-tabs a[aria-selected="true"]')?.textContent?.trim()).toBe("设置");
  const checkinSwitch = box.querySelector<HTMLButtonElement>('.ev-cap[data-cap="checkin"] [role="switch"]');
  const liveSwitch = box.querySelector<HTMLButtonElement>('.ev-cap[data-cap="live"] [role="switch"]');
  expect(checkinSwitch?.getAttribute("aria-checked")).toBe("false");
  expect(liveSwitch?.getAttribute("aria-checked")).toBe("false");
  liveSwitch?.click();
  await settle();
  const key = { city: CITY, event: READING };
  expect(asked).toContainEqual(["saveRules", { key, patch: { live: true } }]);
  checkinSwitch?.click();
  await settle();
  expect(asked).toContainEqual(["saveRules", { key, patch: { checkin: "self" } }]);
  expect(asked.filter(([what]) => what === "edit")).toEqual([]);

  await at(`${READING}/manage/more`);
  await settle();
  expect(box.querySelector(".ev-settings-tab")).not.toBeNull();
  expect(box.querySelector('.ev-tabs a[aria-selected="true"]')?.textContent?.trim()).toBe("设置");
}, 30_000);

test("self check-in event shows venue QR for host and lets attendees confirm on /self-checkin", async () => {
  const now = Date.now();
  const selfEv = ev(TEA, ME, "开放分享", {
    start: now - 15 * 60_000,
    end: now + HOUR,
    checkin: "self",
    checkinCode: "venue-xyz",
  });
  const manage = await open(`${TEA}/manage`, [selfEv], { now });
  const qrBtn = button(manage.box, "现场签到码");
  expect(qrBtn).toBeDefined();
  qrBtn?.click();
  await settle();
  expect(document.body.textContent).toContain("在现场投屏或打印展示，来宾扫码即可自助签到");

  const guestEv = ev(TEA, OTHER, "开放分享", {
    start: now - 15 * 60_000,
    end: now + HOUR,
    checkin: "self",
    checkinCode: "venue-xyz",
  });
  const selfPage = await open(`${TEA}/self-checkin`, [guestEv], {
    now,
    device: { query: (k) => (k === "k" ? "venue-xyz" : "") },
  });
  const confirmBtn = button(selfPage.box, "确认签到");
  expect(confirmBtn).toBeDefined();
  confirmBtn?.click();
  await settle();
  expect(selfPage.asked).toContainEqual(["selfCheckIn", TEA, "venue-xyz"]);
}, 30_000);

const NOW = Date.UTC(2026, 10, 20, 10, 0);
const CLOSED = NOW - HOUR;
const cityNow = (closed?: number): CityNow => ({
  did: CITY,
  name: "本城",
  loaded: true,
  resident: true,
  roles: [],
  ...(closed === undefined ? {} : { closed }),
});
const at = (start: number, e: Ev): Ev => ({ ...e, start, end: start + 2 * HOUR });
const card = (box: ParentNode, title: string): Element | undefined =>
  [...box.querySelectorAll(".ev-card")].find((c) => c.querySelector("strong")?.textContent === title);

test("in a closed city the detail view keeps the person's own sign-up, with why there is no 报名 or 取消报名; reopened, they are back", async () => {
  const city = cell(cityNow(CLOSED));
  const tea = joined(at(NOW + 3 * HOUR, ev(TEA, OTHER, "茶会", { checkin: "host" })));
  const { box } = await open(TEA, [tea], { now: NOW, useCity: hookOf(city) });
  const signUp = box.querySelector(".ev-box");
  expect(box.querySelector(".ev-title")?.textContent).toBe("茶会");
  expect(signUp?.textContent).toContain("你报名了这场活动。");
  expect(signUp?.textContent).toContain("这座城已关闭，不能再报名或取消。");
  expect(button(box, "取消报名")).toBeUndefined();
  expect(button(box, "报名")).toBeUndefined();
  expect(links(signUp)).toEqual([]);
  expect(box.querySelector(".ev-unheld")).toBeNull();
  const title = box.querySelector(".ev-title");
  act(() => city.set(cityNow()));
  expect(box.querySelector(".ev-title")).toBe(title);
  expect(box.textContent).not.toContain("这座城已关闭");
  expect(button(box, "取消报名")).toBeDefined();
  expect(links(box.querySelector(".ev-box"))).toContain("/events/t1/ticket");
});

test("in a closed city one not signed up for says only that the city has closed", async () => {
  const tea = at(NOW + 3 * HOUR, ev(TEA, OTHER, "茶会"));
  const { box } = await open(TEA, [tea], { now: NOW, useCity: hookOf(cityNow(CLOSED)) });
  const signUp = box.querySelector(".ev-box .in");
  expect(signUp?.textContent).toBe("这座城已关闭，不能再报名或取消。");
  expect(box.querySelectorAll(".ev-box button")).toHaveLength(0);
});

test("an event after the day the city closed is tagged 城已关闭，未举行 in the list and its detail; one before it is not", async () => {
  const LATE = `${OTHER}~late`;
  const late = at(NOW + 48 * HOUR, ev(LATE, OTHER, "夜谈"));
  const soon = at(NOW + 3 * HOUR, ev(TEA, OTHER, "茶会"));
  const page = await open("", [late, soon], { now: NOW, useCity: hookOf(cityNow(CLOSED)) });
  const { box } = page;
  expect(card(box, "夜谈")?.querySelector(".ev-unheld")?.textContent).toBe("城已关闭，未举行");
  expect(card(box, "夜谈")?.classList.contains("unheld")).toBe(true);
  expect(card(box, "茶会")?.querySelector(".ev-unheld")).toBeNull();
  expect(card(box, "茶会")?.classList.contains("unheld")).toBe(false);
  await page.at(LATE);
  await settle();
  expect(box.querySelector(".ev-pub .ev-unheld")?.textContent).toBe("城已关闭，未举行");
  await page.at(TEA);
  await settle();
  expect(box.querySelector(".ev-pub .ev-unheld")).toBeNull();
});

test("in a closed city a host has no 新建活动, no 管理 · 签到 · 复制活动, and 管理 is the public page; reopened, they are back", async () => {
  const city = cell(cityNow(CLOSED));
  const reading = at(NOW + 3 * HOUR, ev(READING, ME, "读书会", { checkin: "host" }));
  const page = await open("", [reading], { now: NOW, useCity: hookOf(city), pref: { tab: "mine" } });
  const { box } = page;
  expect(box.querySelector(".ev-new")).toBeNull();
  expect(card(box, "读书会")).toBeDefined();
  expect(box.querySelector(".ev-acts")).toBeNull();
  const app = box.querySelector(".ev-app");
  act(() => city.set(cityNow()));
  expect(box.querySelector(".ev-app")).toBe(app);
  expect(box.querySelector(".ev-new")).not.toBeNull();
  expect(links(box.querySelector(".ev-acts"))).toEqual(["/events/a1/manage", "/events/a1/checkin", "/events/new/copy/a1"]);
  act(() => city.set(cityNow(CLOSED)));
  await page.at(`${READING}/manage`);
  await settle();
  expect(box.querySelector(".ev-pub .ev-banner")?.textContent).toContain("这座城已关闭，不能再管理这场活动。");
  expect(links(box.querySelector(".ev-pub .ev-banner"))).toEqual([]);
  expect(box.querySelector(".ev-pub .ev-act")).toBeNull();
  await page.at("new");
  await settle();
  expect(box.querySelector(".ev-app")?.getAttribute("data-at")).toBe("");
  expect(box.querySelector(".ev-onecol")?.childElementCount).toBe(0);
});

test("a long calendar draws its first fifty events and fifty more on asking; past events too", async () => {
  const many = Array.from({ length: 120 }, (_, i) =>
    ev(`${OTHER}~u${i}`, OTHER, `场次${i}`, { start: Date.now() + (48 + i) * HOUR, end: Date.now() + (49 + i) * HOUR }),
  );
  const { box } = await open("", many);
  const cards = (): number => box.querySelectorAll(".ev-list .ev-item").length;
  expect(cards()).toBe(50);
  const more = button(box, "再显示 50 场");
  expect(more).toBeDefined();
  await act(async () => more?.click());
  expect(cards()).toBe(100);
  await act(async () => button(box, "再显示 20 场")?.click());
  expect(cards()).toBe(120);
  expect(button(box, "再显示 20 场")).toBeUndefined();

  const field = box.querySelector<HTMLInputElement>(".ev-find input");
  if (!field) throw new Error("no search field");
  await act(async () => type(field, "场次"));
  await settle();
  expect(cards()).toBe(50);

  const past = Array.from({ length: 60 }, (_, i) =>
    ev(`${OTHER}~p${i}`, OTHER, `往期${i}`, { start: Date.now() - (48 + i) * HOUR, end: Date.now() - (47 + i) * HOUR }),
  );
  const again = await open("", past);
  await act(async () => button(again.box, "往期")?.click());
  await settle();
  expect(again.box.querySelectorAll(".ev-list .ev-item").length).toBe(50);
  expect(again.box.querySelector(".ev-list .ev-item")?.textContent).toContain("往期0");
  await act(async () => button(again.box, "再显示 10 场")?.click());
  expect(again.box.querySelectorAll(".ev-list .ev-item").length).toBe(60);
}, 60_000);

test("Escape leaves only the event's own page, never an edit or manage page with work on it", async () => {
  const reading = at(NOW + 2 * HOUR, ev(READING, ME, "读书会", { about: "详细介绍" }));
  const asked: string[] = [];
  const onEscape = (): (() => void) => {
    asked.push("esc");
    return () => {};
  };
  for (const sub of [`${READING}/edit`, `${READING}/manage`, `${READING}/manage/settings`]) {
    await open(sub, [reading], { device: { onEscape } });
    expect(asked, sub).toEqual([]);
  }
  await open(READING, [reading], { device: { onEscape } });
  expect(asked).toEqual(["esc"]);
});

test("the home right-side peek drawer leaves its banner to other apps and asks for no old materials place", async () => {
  const reading = at(NOW + 2 * HOUR, ev(READING, ME, "读书会", { about: "详细介绍" }));
  const asked: string[] = [];
  const page = await open(`peek/${READING}`, [reading], {
    now: NOW,
    renderSlot: (name) => {
      asked.push(name);
      return null;
    },
  });
  await settle();
  expect(page.box.querySelector(".ev-drawer")).not.toBeNull();
  expect(asked).toContain("events.banner");
  expect(asked).not.toContain("events.materials");
  expect(page.box.querySelector(".ev-drawer .ev-after")).toBeNull();
});

const hintText = (box: ParentNode): string =>
  [...box.querySelectorAll(".ev-when-why, .ui-space-panel")].map((x) => x.textContent ?? "").join(" ");

test("new and edit pages show day schedule for selected fixed space, flag overlaps by time alone, re-check a moved event, disable submit, and say nothing without 空间", async () => {
  const tz = localTz();
  const baseDay = Date.UTC(2026, 10, 22, 12, 0);
  const tomorrow = inputValue(baseDay + 24 * HOUR, tz).split("T")[0] ?? "";
  const existStart = zoned(`${tomorrow}T19:00`, tz);
  const existEnd = zoned(`${tomorrow}T21:00`, tz);
  const editStart = zoned(`${tomorrow}T14:00`, tz);
  const editEnd = zoned(`${tomorrow}T16:00`, tz);
  const existing = ev(TEA, OTHER, "现有工作坊", {
    place: "主厅",
    space: "sp-hall",
    start: existStart,
    end: existEnd,
    tz,
  });
  const editable = ev(READING, ME, "可编辑分享", {
    place: "主厅",
    space: "sp-hall",
    start: editStart,
    end: editEnd,
    tz,
  });
  const freeEditId = `${ME}~a2`;
  const editableOverlapOtherPlace = ev(freeEditId, ME, "改场地活动", {
    place: "临时客厅",
    start: existStart + 30 * 60_000,
    end: existEnd - 30 * 60_000,
    tz,
  });
  const spaceCity: EvCity = {
    ...city,
    spaces: [
      {
        id: "sp-hall",
        name: "主厅",
        place: "一楼",
        kind: "public",
        cap: 60,
        hours: "09:00–22:00",
        rule: "direct",
        about: "",
        order: 0,
        by: ME,
        at: baseDay - HOUR,
        pending: false,
      },
    ],
    spaceHolds: [
      {
        id: `ev:${TEA}`,
        key: "t1",
        space: "sp-hall",
        start: existStart,
        end: existEnd,
        tz,
        title: "现有工作坊",
        by: OTHER,
        at: baseDay - HOUR,
        standing: "ok",
        why: "",
        reviewBy: "",
        reviewAt: 0,
        from: "events",
        ref: TEA,
        eventHold: true,
        pending: false,
      },
      {
        id: `ev:${READING}`,
        key: "a1",
        space: "sp-hall",
        start: editStart,
        end: editEnd,
        tz,
        title: "可编辑分享",
        by: ME,
        at: baseDay - HOUR,
        standing: "ok",
        why: "",
        reviewBy: "",
        reviewAt: 0,
        from: "events",
        ref: READING,
        eventHold: true,
        pending: false,
      },
    ],
  };

  vi.useFakeTimers({ toFake: ["Date"], now: baseDay });
  try {
    const withSpaces = [...DEFAULT_APPS, "spaces"];
    const createPage = await open("new", [existing, editable], { city: spaceCity, now: baseDay, apps: withSpaces });
    await shown(createPage.box, ".ev-title-in");
    type(createPage.box.querySelector(".ev-title-in") as HTMLTextAreaElement, "新沙龙");

    const placeInput = createPage.box.querySelector('input[aria-label="地点"]') as HTMLInputElement;
    type(placeInput, "  主厅  ");
    await settle();

    const panelText = createPage.box.querySelector(".ui-space-panel")?.textContent ?? "";
    expect(panelText).toContain(`主厅 · ${tomorrow}`);
    expect(panelText).not.toContain("现有工作坊");
    expect(panelText).toContain("19:00–21:00");
    expect(panelText).toContain("14:00–16:00");
    expect(createPage.box.querySelector(".ui-space-bar")).not.toBeNull();
    expect(createPage.box.textContent).toContain("该时段已被占用（19:00–21:00）");
    expect(hintText(createPage.box)).toContain("19:00–21:00");
    expect(hintText(createPage.box)).not.toContain("现有工作坊");
    expect(createPage.box.querySelector(".ui-space-note")).toBeNull();
    const submitBtn = createPage.box.querySelector(".ev-go") as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);

    type(placeInput, "街角咖啡馆");
    await settle();
    expect(createPage.box.querySelector(".ui-space-panel")).toBeNull();
    expect(createPage.box.textContent).not.toContain("已被占用");
    expect(submitBtn.disabled).toBe(false);

    const editPage = await open(`${READING}/edit`, [existing, editable], { city: spaceCity, now: baseDay, apps: withSpaces });
    await shown(editPage.box, ".ev-title-in");
    const editPanel = editPage.box.querySelector(".ui-space-panel")?.textContent ?? "";
    expect(editPanel).toContain("19:00–21:00");
    expect(editPanel).not.toContain("现有工作坊");
    expect(editPanel).not.toContain("可编辑分享");
    expect(editPage.box.textContent).not.toContain("已被占用");
    const saveBtn = editPage.box.querySelector(".ev-go") as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(false);

    const overlapEdit = await open(`${freeEditId}/edit`, [existing, editableOverlapOtherPlace], {
      city: spaceCity,
      now: baseDay,
      apps: withSpaces,
    });
    await shown(overlapEdit.box, ".ev-title-in");
    const overlapSaveBtn = overlapEdit.box.querySelector(".ev-go") as HTMLButtonElement;
    expect(overlapSaveBtn.disabled).toBe(false);
    (overlapEdit.box.querySelector('button[aria-label="地点"]') as HTMLButtonElement).click();
    await settle();
    const comboSearch = document.body.querySelector('input[placeholder="输入地点或线上链接"]') as HTMLInputElement;
    type(comboSearch, "主厅");
    await settle();
    (document.body.querySelector('[role="option"]') as HTMLElement | null)?.click();
    await settle();
    expect(overlapEdit.box.textContent).toContain("该时段已被占用（19:00–21:00）");
    expect(hintText(overlapEdit.box)).toContain("该时段已被占用");
    expect(hintText(overlapEdit.box)).not.toContain("现有工作坊");
    expect(overlapSaveBtn.disabled).toBe(true);

    const reviewed: EvCity = { ...spaceCity, spaces: (spaceCity.spaces ?? []).map((x) => ({ ...x, rule: "review" as const })) };
    const ruled = await open("new", [existing, editable], { city: reviewed, now: baseDay, apps: withSpaces });
    await shown(ruled.box, ".ev-title-in");
    type(ruled.box.querySelector('input[aria-label="地点"]') as HTMLInputElement, "主厅");
    await settle();
    expect(ruled.box.querySelector(".ui-space-note")?.textContent).toBe("该空间需空间管理员审批，审批前活动仍可保存并在城内分享");

    const without = await open("new", [existing, editable], { city: spaceCity, now: baseDay });
    await shown(without.box, ".ev-title-in");
    type(without.box.querySelector('input[aria-label="地点"]') as HTMLInputElement, "主厅");
    await settle();
    expect(without.box.querySelector(".ui-space-panel")).toBeNull();
    expect(without.box.textContent).not.toContain("已被占用");
  } finally {
    vi.useRealTimers();
  }
});

test("hostless city takeover hides Hosts section and explicit ev/hosts on Sola event links the resident handle", async () => {
  const takeoverId = `${CITY}~v02-takeover`;
  const takeover = ev(takeoverId, CITY, "城邦接管活动", {
    hosts: [],
    polis: CITY,
  });
  const solaId = `${CITY}~sola-kitmah`;
  const sola = ev(solaId, CITY, "Kitmah Sola 活动", {
    polis: CITY,
    hosts: [OTHER],
    hostLog: [
      { at: Number.NEGATIVE_INFINITY, id: solaId, by: CITY, hosts: [] },
      { at: Date.now() - HOUR, id: `${ME}~1`, by: ME, hosts: [OTHER] },
    ],
    src: {
      from: "Social Layer",
      id: "900",
      url: "https://app.sola.day/event/detail/900",
      group: "ZuChiangMai",
      host: "4Seas Community",
      seen: Date.now(),
      gid: "g1",
      series: "",
    },
    srcHosts: [{ id: "4s", name: "4Seas Community", image: "", url: "https://app.sola.day/profile/4s", own: true }],
  });

  const takeoverView = await open(takeoverId, [takeover]);
  await shown(takeoverView.box, ".ev-page");
  expect(takeoverView.box.querySelector(".ev-people")).toBeNull();
  expect(takeoverView.box.textContent).not.toContain("发起人");

  const solaView = await open(solaId, [sola]);
  await shown(solaView.box, ".ev-page");
  const hostLink = solaView.box.querySelector(".ev-people a.ev-who-link");
  expect(hostLink).not.toBeNull();
  expect(solaView.box.textContent).not.toContain("4Seas Community");
});

test("a slow event sync cannot turn the upload route into a missing event", async () => {
  const page = await open("a1/upload", []);
  const t = appWords("events");
  act(() => page.snap.set({ ...page.snap.getSnapshot(), syncing: true }));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await page.at("t1/upload");
    await act(async () => {
      vi.advanceTimersByTime(22000);
    });
    expect(page.box.textContent).toContain(t("Looking for the event…"));
    expect(page.box.textContent).not.toContain(t("Event not found"));
    expect(page.box.textContent).toContain(t("Back to Events"));
    page.put(ev(TEA, OTHER, "Workshop"));
    expect(page.box.textContent).toContain("Workshop");
  } finally {
    vi.useRealTimers();
  }
});
