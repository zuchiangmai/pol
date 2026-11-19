// @vitest-environment happy-dom
//
// 大使馆 as the device draws it: V0.2's embassy, given a city in the shape the
// app hands over (@pol/app-kit/views/embassy). A coordinator gets the console
// (today, the residents, the council); a resident who holds no office gets
// V0.2's one line; inviting goes through V0.2's sheets to the app.

import { type EmbassyApi, type EmbassyCity, type EmbassyInvite, FOREVER } from "@pol/app-kit/views/embassy";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { OsCityWindow, SheetMount, ViewOs } from "../../src/os.ts";
import { views } from "../../src/views/embassy/index.ts";

// The words are V0.2's language packs; these tests read the source words.
vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CITY = "did:zu:city";
const [COORD, INVITER, RESIDENT, NEWCOMER] = ["did:zu:coordinator1", "did:zu:inviter22", "did:zu:resident3", "did:zu:newcomer4"] as const;
const DAY = 86_400_000;
const T0 = Date.now() - 40 * DAY;

let mounted: Root | undefined;

afterEach(async () => {
  await act(async () => mounted?.unmount());
  mounted = undefined;
  document.body.replaceChildren();
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) await new Promise<void>((resolve) => setTimeout(resolve, 20));
};
const drawn = (box: HTMLElement, selector: string): Promise<void> => vi.waitFor(() => expect(box.querySelector(selector)).not.toBeNull(), { timeout: 5000 });
const texts = (box: HTMLElement, selector: string): string[] => [...box.querySelectorAll(selector)].map((n) => n.textContent ?? "");

const admit = (who: string, by: string, at: number) => ({
  id: `admit-${who}`,
  type: "polis/admit",
  by,
  at,
  links: [CITY, `join-${who}`, who],
  body: {},
  pending: false,
});

/** A city as the app would hand it over: a coordinator, an inviter let in by the coordinator, a resident who came by the inviter's invitation, and one join waiting. */
function city(): EmbassyCity {
  const invite: EmbassyInvite = {
    id: "inv-1",
    key: "inv-1",
    by: INVITER,
    at: T0 + 2 * DAY,
    n: 1,
    until: FOREVER,
    used: [RESIDENT],
    revoked: false,
    revokeRec: "",
    name: undefined,
    claimed: undefined,
    pending: false,
  };
  return {
    id: CITY,
    name: "测试城",
    at: T0,
    founder: "",
    founderOn: false,
    about: "",
    logo: "",
    home: "",
    slug: "",
    // On the public list, pol's default (zumind 0153).
    open: true,
    applyNote: "",
    admit: "manual",
    members: new Set([COORD, INVITER, RESIDENT]),
    coords: new Set([COORD]),
    curators: new Set(),
    inviters: new Set([INVITER]),
    coordLog: new Map([[COORD, [{ id: "c1", at: T0, by: CITY, on: true }]]]),
    curatorLog: new Map(),
    inviterLog: new Map([[INVITER, [{ id: "i1", at: T0 + DAY, by: COORD, on: true }]]]),
    pending: [
      { id: `join-${NEWCOMER}`, type: "polis/join", by: NEWCOMER, at: Date.now() - DAY, links: [CITY, `join-${NEWCOMER}`, NEWCOMER], body: {}, pending: false },
    ],
    joins: [],
    admits: [admit(COORD, CITY, T0), admit(INVITER, COORD, T0 + DAY), admit(RESIDENT, "inv-1", Date.now() - 3 * DAY)],
    invites: [invite],
    motions: [],
    programs: new Map<string, never>(),
    reviews: [],
    rekeys: [],
    rekeyed: new Set(),
    allies: new Map<string, never>(),
    names: new Map<string, never>(),
  };
}

/** The app's side, kept in memory; what the view asked of it is in `asked`. */
function app(me: string, change: (c: EmbassyCity) => EmbassyCity = (c) => c) {
  const asked: string[] = [];
  const listeners = new Set<() => void>();
  const c = change(city());
  const coordinator = c.coords.has(me);
  const no = async (): Promise<never> => {
    throw new Error("pol has no such thing yet");
  };
  const api: EmbassyApi = {
    me,
    settled: () => true,
    mine: () => (coordinator || c.inviters.has(me) ? [c] : []),
    city: () => c,
    resident: () => c.members.has(me),
    standing: () => ({ resident: c.members.has(me), coordinator, curator: false, inviter: c.inviters.has(me), invites: coordinator || c.inviters.has(me) }),
    log: () => [{ id: "admit-x", type: "polis/admit", at: Date.now() - DAY, by: COORD, kind: "gate", who: INVITER }],
    admitOf: (cc, who) => cc.admits.find((a) => a.links[2] === who),
    onChange(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    load: () => {},
    async invite() {
      asked.push("invite");
      return { key: "inv-2", code: `inv-2.${"ab".repeat(32)}` };
    },
    codeOf: async () => undefined,
    revoke: async () => void asked.push("revoke"),
    admit: async (join) => void asked.push(`admit ${join.by}`),
    appoint: async (who, kind, on) => void asked.push(`appoint ${who} ${kind} ${on}`),
    vote: async (who, on) => void asked.push(`vote ${who} ${on}`),
    resign: async (kind) => void asked.push(`resign ${kind}`),
    leave: async () => void asked.push("leave"),
    decline: no,
    seat: no,
    inviteMany: no,
    veto: no,
    object: no,
    edit: no,
    logo: no,
    setApplyNote: no,
    rename: no,
    rekey: no,
    setOpen: no,
    setHome: no,
    setKey: no,
    probeKey: no,
    keys: () => ({}),
    setAdmit: no,
    ally: no,
    found: no,
    saveProgram: no,
    cohort: no,
  };
  return { api, asked };
}

/** The shell's side, as packages/ui's service answers a view: names by the end of a DID, sheets on the page, moves noted. */
function shell(): ViewOs & { readonly went: string[] } {
  const went: string[] = [];
  const city: OsCityWindow = {
    now: () => null,
    list: () => [],
    go: () => {},
    ready: () => true,
    watch: () => () => {},
    on: () => () => {},
    get: () => null,
    role: () => "",
    can: () => false,
    members: () => [],
    count: () => 0,
    seats: () => [],
    all: () => new Map(),
    programs: () => [],
    host: () => null,
    tag: () => "",
    key: () => null,
    keyNow: async () => null,
    recheck: async () => null,
    differ: () => {},
  };
  return {
    went,
    app: "embassy",
    manifest: { id: "embassy", name: "embassy", reads: [], frame: "own" },
    me: () => ({ id: "", name: "" }),
    name: (did, fallback) => fallback ?? (did.length > 10 ? `…${did.slice(-6)}` : did),
    who: (did) => did,
    seat: () => null,
    file: async () => undefined,
    title: () => "大使馆",
    toast: (text) => void went.push(`toast:${text}`),
    go: (path) => void went.push(`go:${path}`),
    sheet(html: string, onMount?: SheetMount) {
      const wrap = document.createElement("div");
      wrap.className = "sheet-wrap";
      wrap.innerHTML = `<div class="sheet" role="dialog">${html}</div>`;
      document.body.append(wrap);
      let stop: unknown;
      const close = (): void => {
        wrap.remove();
        if (typeof stop === "function") stop();
      };
      wrap.addEventListener("click", (event) => {
        if (event.target instanceof Element && event.target.closest("[data-close]")) close();
      });
      stop = onMount?.(wrap.firstElementChild as HTMLElement, close);
      return close;
    },
    onBatch: () => () => {},
    versionOf: () => 0,
    city,
    circle: { on: () => () => {} },
  };
}

/** Draws 大使馆's view at `path` (the address within the app) with this api. */
async function open(api: EmbassyApi, path = "", os = shell()): Promise<HTMLElement> {
  const view = await views.embassy?.load();
  if (!view) throw new Error("no embassy view");
  const box = document.createElement("div");
  document.body.append(box);
  mounted = createRoot(box);
  await act(async () => mounted?.render(createElement(view as never, { os, api, sub: path, renderSlot: () => null })));
  return document.body;
}

test("a coordinator's embassy opens on its overview: the residents, the join waiting, and every section in its group", async () => {
  const box = await open(app(COORD).api);
  await drawn(box, ".em-head h1");
  expect(box.querySelector(".em-head h1")?.textContent).toBe("概览");
  expect(box.querySelector(".em-brand b")?.textContent).toBe("大使馆");
  expect(box.querySelector(".em-switch b")?.textContent).toBe("测试城");
  // Residents and joins waiting; pol has no named visas, so no count of them.
  expect(texts(box, ".em-stat span")).toEqual(["居民", "待审核"]);
  expect(texts(box, ".em-stat b")).toEqual(["3", "1"]);
  expect(box.querySelector(".em-todo")?.textContent).toContain("1 份入城申请");
  // One workbench in groups, as the owner asked (2026-11-20), instead of V0.2's two halves.
  expect(box.querySelector(".em-door")).toBeNull();
  expect(texts(box, ".em-rail .em-group-t")).toEqual(["人", "城", "主机", "记录"]);
  expect(texts(box, ".em-rail .em-nav a .grow")).toEqual([
    "概览",
    "入城",
    "居民",
    "授权",
    "协调者",
    "议案",
    "城的资料",
    "本城的应用",
    "城规",
    "服务与密钥",
    "城志",
  ]);
  // A phone's foot: the overview, joins, residents, and 全部, which lists every section in its group.
  expect(texts(box, ".em-tabs .em-tl")).toEqual(["概览", "入城", "居民", "全部"]);
  expect(box.querySelector(".em-today")?.textContent).toContain("准入");
});

test("a resident who holds no office is told the embassy is for coordinators and inviters", async () => {
  const box = await open(app(RESIDENT).api);
  await drawn(box, ".em-nocity");
  expect(box.querySelector(".em-empty")?.textContent).toBe("仅协调者和邀请人可访问");
  expect(box.querySelector(".em-rail")).toBeNull();
});

test("the residents list shows each resident, their office and who let them in", async () => {
  const box = await open(app(COORD).api, `${CITY}/people`);
  await drawn(box, ".em-tr");
  const rows = [...box.querySelectorAll(".em-tr")];
  expect(rows).toHaveLength(3);
  const resident = rows.find((r) => r.getAttribute("href")?.endsWith(RESIDENT)) as HTMLElement;
  // Came in by the inviter's invitation: the inviter is the one shown, with V0.2's tag for a link.
  expect(resident.querySelector(".c-by")?.textContent).toContain("链接");
  const coordinator = rows.find((r) => r.getAttribute("href")?.endsWith(COORD)) as HTMLElement;
  expect(coordinator.querySelector(".c-role")?.textContent).toContain("协调者");
});

test("an invitation link is opened at once for one person, and its sheet gives one way to copy it and no raw identifiers", async () => {
  const { api, asked } = app(COORD);
  const box = await open(api);
  await drawn(box, ".em-head .em-b.primary");
  (box.querySelector(".em-head .em-b.primary") as HTMLElement).click();
  await drawn(box, ".em-pick");
  // pol's invitation: one person, until it is used or withdrawn. Nothing to choose, so no form.
  expect(box.querySelector('.em-pick [data-k="link"] span')?.textContent).toBe("供一人入城，用过或撤回前有效");
  (box.querySelector('.em-pick [data-k="link"]') as HTMLElement).click();
  await vi.waitFor(() => expect(box.querySelector(".sheet [data-copy]")).not.toBeNull(), { timeout: 2000 });
  expect(asked).toEqual(["invite"]);
  const sheet = box.querySelector(".sheet") as HTMLElement;
  expect(sheet.querySelector("h2")?.textContent).toBe("邀请链接");
  expect(sheet.querySelector("[data-line]")?.textContent).toBe("尚未使用");
  expect(sheet.querySelector("[data-n], [data-d]")).toBeNull();
  // The link carries the city's DID, the invitation's CID and its secret: none is written out.
  for (const raw of [CITY, encodeURIComponent(CITY), "inv-2", "ab".repeat(32), "/join/"]) expect(sheet.textContent).not.toContain(raw);
  expect(sheet.querySelectorAll("[data-copy]")).toHaveLength(1);
  const copied: string[] = [];
  Object.defineProperty(navigator, "clipboard", { value: { writeText: async (text: string) => void copied.push(text) }, configurable: true });
  (sheet.querySelector("[data-copy]") as HTMLElement).click();
  await vi.waitFor(() => expect(copied).toHaveLength(1));
  expect(copied[0]).toContain(`/join/${encodeURIComponent(CITY)}#inv-2.${"ab".repeat(32)}`);
});

test("what pol lacks is still offered, and says what is missing", async () => {
  const box = await open(app(COORD).api, `${CITY}/review`);
  await drawn(box, ".em-rfoot");
  // Declining: V0.2's sheet, and the app's error on it.
  const decline = [...box.querySelectorAll(".em-rfoot button")].find((b) => b.textContent?.startsWith("拒绝")) as HTMLElement;
  decline.click();
  await vi.waitFor(() => expect(box.querySelector(".sheet [data-yes]")).not.toBeNull(), { timeout: 2000 });
  (box.querySelector(".sheet [data-yes]") as HTMLElement).click();
  await settle();
  expect(box.querySelector(".sheet [data-err]")?.textContent).toBe("pol has no such thing yet");
});

test("admitting from the one-by-one review reaches the app", async () => {
  const { api, asked } = app(COORD);
  const box = await open(api, `${CITY}/review`);
  await drawn(box, ".em-rfoot .em-b.primary");
  expect(box.querySelector(".em-who-big b")?.textContent).toContain("…comer4");
  (box.querySelector(".em-rfoot .em-b.primary") as HTMLElement).click();
  await settle();
  expect(asked).toEqual([`admit ${NEWCOMER}`]);
});

/** The same city with the inviter in office as a second coordinator, and a proposal she opened to make the resident a third. */
const council = (c: EmbassyCity): EmbassyCity => ({
  ...c,
  coords: new Set([COORD, INVITER]),
  motions: [
    {
      id: "vote-1",
      kind: "coord",
      who: RESIDENT,
      on: true,
      by: INVITER,
      at: Date.now() - DAY,
      until: Date.now() + 13 * DAY,
      n: 2,
      need: 2,
      votes: new Set([INVITER]),
      why: "",
    },
  ],
});

test("the council shows an open proposal with its votes, and agreeing to it is a vote the app signs", async () => {
  const { api, asked } = app(COORD, council);
  const box = await open(api, `${CITY}/council`);
  await drawn(box, ".em-motion");
  // pol's threshold: 2 coordinators, a new proposal needs 2 votes.
  expect(box.querySelector(".em-head .em-sub")?.textContent).toBe("2 位协调者 · 新提议需 2 票");
  expect(box.querySelector(".em-motion .em-serif")?.textContent).toBe("任命 …ident3 为协调者");
  expect(box.querySelector(".em-motion .em-pips b")?.textContent).toBe("1 / 2");
  expect(box.querySelector(".em-motion")?.textContent).toContain("待你表态");
  // pol has no veto: the one who has not voted may object or agree.
  const agree = [...box.querySelectorAll(".em-mfoot button")].find((b) => b.textContent?.startsWith("同意")) as HTMLElement;
  agree.click();
  await vi.waitFor(() => expect(box.querySelector(".sheet [data-yes]")).not.toBeNull(), { timeout: 2000 });
  expect(box.querySelector(".sheet")?.textContent).toContain("已有 1 / 2 票");
  await act(async () => (box.querySelector(".sheet [data-yes]") as HTMLElement).click());
  await settle();
  expect(asked).toEqual([`vote ${RESIDENT} true`]);
});

test("the charter says pol's rules, with the threshold for the coordinators in office", async () => {
  const box = await open(app(COORD, council).api, `${CITY}/charter`);
  await drawn(box, ".em-charter");
  expect(box.querySelector(".em-charter h1")?.textContent).toBe("测试城 · 城规");
  expect(box.querySelector(".em-art p")?.textContent).toContain("现有 2 位协调者，需 2 票");
});

test("on the grants page a coordinator dismisses an inviter at once", async () => {
  const { api, asked } = app(COORD);
  const box = await open(api, `${CITY}/grants`);
  await drawn(box, ".em-grant");
  const row = box.querySelector(".em-grant .em-rows li") as HTMLElement;
  expect(row.textContent).toContain("任命");
  await act(async () => (row.querySelector("button") as HTMLElement).click());
  await settle();
  expect(asked).toEqual([`appoint ${INVITER} inviter false`]);
});

test("an inviter who is not a coordinator sees only the invitations and the charter", async () => {
  const box = await open(app(INVITER).api);
  await drawn(box, ".em-head h1");
  expect(box.querySelector(".em-head h1")?.textContent).toBe("邀请");
  expect(box.querySelector(".em-door")).toBeNull();
  expect(texts(box, ".em-nav a span.grow")).toEqual(["邀请", "城规"]);
  // The invitation she opened let the resident in.
  expect(texts(box, ".em-stat b")).toEqual(["1", "0"]);
});

test("入城 says how joins are admitted and changes it with one press", async () => {
  const { api } = app(COORD);
  const asked: string[] = [];
  const admitting: EmbassyApi = { ...api, setAdmit: async (mode) => void asked.push(mode) };
  const box = await open(admitting, `${CITY}/gate`);
  await drawn(box, ".em-admit");
  expect(texts(box, ".em-admit .em-chip")).toEqual(["逐个审核", "直接入城"]);
  expect(box.querySelector(".em-admit .em-chip.on")?.textContent).toBe("逐个审核");
  expect(box.querySelector(".em-admit .em-quiet")?.textContent).toBe("申请由协调者逐个审核。");
  // What pol cannot do yet is not offered: no residencies, no named visas.
  expect(box.querySelector(".em-head")?.textContent).not.toContain("驻留计划");
  expect(texts(box, ".em-tools .em-chip")).toEqual(["全部", "申请1", "邀请链接"]);
  // A lane's count is said only when there is something in it; the page has one primary button.
  expect(texts(box, ".em-lane h2")).toEqual(["待审核1逐个审核", "待领取", "落脚1"]);
  expect([...box.querySelectorAll(".em-scroll .em-b.primary")].map((b) => b.textContent)).toEqual(["邀请"]);
  (box.querySelectorAll(".em-admit .em-chip")[1] as HTMLButtonElement).click();
  await vi.waitFor(() => expect(asked).toEqual(["open"]));
});

test("城的资料 says the city is on the public list, and taking it off asks first, then reaches the app", async () => {
  const { api } = app(COORD);
  const asked: { on?: boolean; slug?: string }[] = [];
  const listing: EmbassyApi = { ...api, setOpen: async (patch) => void asked.push(patch) };
  const box = await open(listing, `${CITY}/profile`);
  await drawn(box, ".em-rows .em-tag");
  const row = [...box.querySelectorAll(".em-rows li")].find((li) => li.textContent?.includes("公开本城")) as HTMLElement;
  expect(row.querySelector(".em-tag")?.textContent).toBe("已公开");
  expect(row.querySelector(".em-tag.on")).not.toBeNull();
  // V0.2's short name and 主域名 are not offered: pol has neither.
  expect(box.querySelector(".em-rows")?.textContent).not.toContain("短名");
  const button = row.querySelector("button") as HTMLElement;
  expect(button.textContent).toBe("取消公开");
  await act(async () => button.click());
  await vi.waitFor(() => expect(box.querySelector(".sheet [data-yes]")).not.toBeNull(), { timeout: 2000 });
  expect(box.querySelector(".sheet")?.textContent).toContain("本城将不再列在服务器门口");
  expect(asked).toEqual([]);
  await act(async () => (box.querySelector(".sheet [data-yes]") as HTMLElement).click());
  await vi.waitFor(() => expect(asked).toEqual([{ on: false }]));
});

test("a city off the public list says so, and putting it back is cancelled by closing the sheet", async () => {
  const { api } = app(COORD, (c) => ({ ...c, open: false }));
  const asked: { on?: boolean; slug?: string }[] = [];
  const box = await open({ ...api, setOpen: async (patch) => void asked.push(patch) }, `${CITY}/profile`);
  await drawn(box, ".em-rows .em-tag");
  const row = [...box.querySelectorAll(".em-rows li")].find((li) => li.textContent?.includes("公开本城")) as HTMLElement;
  expect(row.querySelector(".em-tag")?.textContent).toBe("未公开");
  expect(row.querySelector("button")?.textContent).toBe("公开");
  await act(async () => (row.querySelector("button") as HTMLElement).click());
  await vi.waitFor(() => expect(box.querySelector(".sheet [data-close]")).not.toBeNull(), { timeout: 2000 });
  expect(box.querySelector(".sheet")?.textContent).toContain("本城将列在服务器门口，任何人都可参观、申请");
  await act(async () => (box.querySelector(".sheet [data-close]") as HTMLElement).click());
  await settle();
  expect(asked).toEqual([]);
});

test("someone who came in today is said to have come in 今天, not 0 天", async () => {
  const today = (c: EmbassyCity): EmbassyCity => ({ ...c, admits: c.admits.map((a) => (a.links[2] === RESIDENT ? { ...a, at: Date.now() } : a)) });
  const box = await open(app(COORD, today).api, `${CITY}/gate`);
  await drawn(box, ".em-lane .em-k");
  const lane = [...box.querySelectorAll(".em-lane")].find((l) => l.querySelector("h2")?.textContent?.startsWith("落脚")) as HTMLElement;
  expect(texts(lane, ".em-k .m")).toContain("今天 · 经 …iter22 的邀请链接");
  expect(lane.textContent).not.toContain("0 天");
});

test("城志's filters are what pol logs, and a change of the card says which field it changed", async () => {
  const { api } = app(COORD);
  const at = Date.now() - 60_000;
  const logged: EmbassyApi = {
    ...api,
    log: () => [
      { id: "e1", type: "polis/edit", at, by: COORD, kind: "look", fields: ["about"] },
      { id: "e2", type: "polis/review", at, by: COORD, kind: "events", on: false, title: "读书会" },
      { id: "e3", type: "polis/delist", at, by: COORD, kind: "apps", on: true, name: "" },
    ],
  };
  const box = await open(logged, `${CITY}/log`);
  await drawn(box, ".em-logrow");
  expect(texts(box, ".em-tools .em-chip")).toEqual(["全部", "入城", "邀请", "协调者", "活动", "外观", "应用", "服务与密钥"]);
  expect(texts(box, ".em-logrow .em-what")).toEqual(["…nator1 修改城的简介", "…nator1 驳回「读书会」", "…nator1 在本城下架一个应用"]);
  const look = [...box.querySelectorAll(".em-tools .em-chip")].find((b) => b.textContent === "外观") as HTMLElement;
  await act(async () => look.click());
  expect(texts(box, ".em-logrow .em-what")).toEqual(["…nator1 修改城的简介"]);
});

test("the city's description is saved once per value, however the pause and leaving the field overlap", async () => {
  const { api } = app(COORD);
  const saved: string[] = [];
  let finish: () => void = () => {};
  const editing: EmbassyApi = {
    ...api,
    edit: (field, value) => {
      saved.push(`${field}:${value}`);
      return new Promise<void>((done) => {
        finish = done;
      });
    },
  };
  const box = await open(editing, `${CITY}/profile`);
  await drawn(box, ".em-about");
  const about = box.querySelector(".em-about") as HTMLElement;
  const type = (text: string): void => {
    about.textContent = text;
    about.dispatchEvent(new Event("input", { bubbles: true }));
  };
  // The pause saves it; leaving the field while that save is on its way, and again after, saves nothing more.
  type("做东西的人的城");
  await vi.waitFor(() => expect(saved).toEqual(["about:做东西的人的城"]), { timeout: 2000 });
  about.dispatchEvent(new Event("blur"));
  finish();
  await settle();
  about.dispatchEvent(new Event("blur"));
  await settle();
  expect(saved).toEqual(["about:做东西的人的城"]);
  // A second value is a second save; what was typed while it was on its way is saved after it.
  type("做东西的人");
  await vi.waitFor(() => expect(saved).toHaveLength(2), { timeout: 2000 });
  type("做东西的人们");
  about.dispatchEvent(new Event("blur"));
  finish();
  await vi.waitFor(() => expect(saved).toHaveLength(3), { timeout: 2000 });
  finish();
  await settle();
  about.dispatchEvent(new Event("blur"));
  await settle();
  expect(saved).toEqual(["about:做东西的人的城", "about:做东西的人", "about:做东西的人们"]);
});

test("全部邀请 lists the invitation links, the used ones folded under one line, with no 待领签证 tab", async () => {
  const box = await open(app(COORD).api, `${CITY}/invites`);
  await drawn(box, ".em-fold");
  expect(box.querySelector(".em-seg")).toBeNull();
  expect(box.querySelector(".em-scroll")?.textContent).not.toContain("待领签证");
  expect(box.querySelector(".em-fold")?.textContent).toBe("已使用或撤回 1 个");
  await act(async () => (box.querySelector(".em-fold") as HTMLElement).click());
  // One line of status, and who it let in.
  expect(texts(box, ".em-rows .m").map((x) => x.trim())).toEqual(["已使用", "…ident3"]);
});
