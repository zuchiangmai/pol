// @vitest-environment happy-dom
//
// 黑客松's view, V0.2's, drawn by the React layer from an api as market/hack
// hands it over: an event's projects, the ranking, and handing in a project
// and marking one reaching the api.

import type { HackApi, Hackathon, HackEvent, HackProject, HackProjectInput, HackResult } from "@pol/app-kit/views/hack";
import { Context } from "cordis";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

// The kernel's modules are loaded at run time and not named to the compiler: this folder is checked with
// packages/ui/tsconfig.json, whose looser options packages/zu (reached through @pol/device) does not compile under.
const load = (path: string): Promise<any> => import(/* @vite-ignore */ path);
const [{ guarded }, { ViewService }, { UiService }, renderer, locale, { LayoutService }] = await Promise.all([
  load("@pol/boot/sandbox"),
  load("@pol/device"),
  load("../../src/index.ts"),
  load("../../src/renderer.ts"),
  load("../../src/locale.ts"),
  // The page's addresses are the layout's (packages/client/ui-layout): V0.2's addresses become pol's there.
  load("@pol/ui-layout"),
]);

/** Where the shell put the view (packages/ui service.ts Place). */
interface Place {
  readonly path: string;
  go(path: string): void;
  to(path: string): void;
  home(): void;
}

// The source words: the person here reads Simplified Chinese (see ui.test.tsx).
vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const ME = "did:zu:judge";
const EVENT = "did:zu:host~hk";
const KITCHEN = "did:zu:team-a~a";
const GARDEN = "did:zu:team-b~b";

let root: Context;

beforeEach(async () => {
  root = new Context();
  await root.plugin(ViewService);
  await root.plugin(renderer);
  await root.plugin(locale);
  await root.plugin(LayoutService);
  await root.plugin(UiService);
});

afterEach(async () => {
  await root.fiber.dispose();
  document.body.replaceChildren();
});

const drawn = (box: HTMLElement, selector: string): Promise<void> => vi.waitFor(() => expect(box.querySelector(selector)).not.toBeNull(), { timeout: 5000 });

const project = (id: string, by: string, title: string, line: string, at: number): HackProject => ({
  id,
  by,
  at,
  gone: false,
  title,
  line,
  about: "",
  team: [],
  links: [],
  files: [],
  members: new Set([by]),
  pending: false,
});

/** An api as market/hack would hand it over: one score-mode hackathon whose judge is the person here. */
function hackApi() {
  const calls: { submit: HackProjectInput[]; score: [string, readonly number[]][]; read: string[] } = { submit: [], score: [], read: [] };
  const event: HackEvent = {
    id: EVENT,
    title: "周末黑客松",
    start: Date.UTC(2026, 10, 18, 2),
    end: Date.UTC(2026, 10, 20, 2),
    host: "did:zu:host",
    hosts: ["did:zu:host"],
    hostLog: [{ at: 0, hosts: ["did:zu:host"] }],
    by: "did:zu:host",
    going: new Set([ME, "did:zu:team-a", "did:zu:team-b"]),
    here: new Set(),
    tz: "UTC",
    polis: "did:zu:city",
  };
  const projects = [project(KITCHEN, "did:zu:team-a", "共享厨房", "谁做饭，一眼看清", 1), project(GARDEN, "did:zu:team-b", "社区菜园", "", 2)];
  const results: HackResult[] = [
    { id: GARDEN, title: "社区菜园", score: 4.5, judges: 1, by: [{ judge: ME, avg: [5, 4], total: 4.5 }], place: 1 },
    { id: KITCHEN, title: "共享厨房", score: 3, judges: 1, by: [{ judge: ME, avg: [3, 3], total: 3 }], place: 2 },
  ];
  const state: Hackathon = {
    on: true,
    by: "did:zu:host",
    at: 1,
    id: "cid-setup",
    mode: "score",
    criteria: [
      { name: "创意", w: 1 },
      { name: "完成度", w: 1 },
    ],
    judges: [ME],
    due: Date.UTC(2099, 0, 1),
    team: 5,
    open: null,
    publishers: ["did:zu:host"],
    projects,
    byId: new Map(projects.map((p) => [p.id, p])),
    memberOf: new Map(projects.map((p) => [p.by, p.id])),
    scores: new Map(),
    ranks: new Map(),
    results: () => results,
    runs: () => false,
    canPublish: () => false,
    closed: () => false,
    isJudge: (who) => who === ME,
  };
  const listeners = new Set<() => void>();
  const api: HackApi = {
    me: ME,
    world: () => new Map([[EVENT, event]]),
    state: () => state,
    look: () => {},
    runs: () => false,
    resident: () => true,
    canUpload: () => true,
    kind: () => "pdf",
    online: () => true,
    onChange(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    canSubmit: () => true,
    setup: async () => {},
    async submit(_e, body) {
      calls.submit.push(body);
      return "did:zu:judge~new";
    },
    edit: async () => {},
    withdraw: async () => {},
    join: async () => {},
    leave: async () => {},
    async score(_e, pid, s) {
      calls.score.push([pid, s]);
    },
    rank: async () => {},
    publish: async () => {},
    keepDeck: async () => {
      throw new Error("not in this test");
    },
    async deckBytes(f) {
      calls.read.push(f.file);
      return new Uint8Array([37, 80, 68, 70]);
    },
    linksOn: () => false,
    linkCard: async () => null,
  };
  return { api, calls };
}

function place(path: string): Place & { readonly went: string[] } {
  const went: string[] = [];
  return { path, went, go: (to) => went.push(`go:${to}`), to: (to) => went.push(`to:${to}`), home: () => went.push("home") };
}

async function open(api: HackApi, path: string): Promise<{ box: HTMLElement; at: ReturnType<typeof place> }> {
  await root.plugin(guarded({ inject: ["views"], apply: (ctx: any) => void ctx.views.show("hack", api) }, "hack"));
  const at = place(path);
  const box = (root as any).ui.surface("hack", at) as HTMLElement;
  document.body.append(box);
  await drawn(box, ".hk-top h1");
  return { box, at };
}

/** Types into a field as a person would: React hears the input event. */
function type(input: HTMLInputElement, value: string): void {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

const texts = (box: HTMLElement, selector: string): string[] => [...box.querySelectorAll(selector)].map((n) => n.textContent ?? "");

test("an event's page shows its hackathon: the status, the way to hand in, and the projects", async () => {
  const { api } = hackApi();
  const { box } = await open(api, EVENT);
  expect(box.querySelector(".hk-top h1")?.textContent).toBe("周末黑客松");
  expect(box.querySelector(".hk-kicker")?.textContent).toBe("hack");
  expect(box.querySelector(".hk-home .hk-line")?.textContent).toContain("2 个项目");
  expect(texts(box, ".hk-card b")).toEqual(["共享厨房", "社区菜园"]);
  expect(box.querySelector(".hk-card-l")?.textContent).toBe("谁做饭，一眼看清");
  expect(box.querySelector("a.hk-submit")?.getAttribute("href")).toBe(`/hack/${EVENT}/submit`);
  // A judge gets the way to mark and to the ranking; not the settings.
  expect(texts(box, ".hk-nav a")).toEqual(["评分", "名次"]);
});

test("with no project yet the page says 暂无项目 once, with no 0 个项目 above it", async () => {
  const { api } = hackApi();
  const none = { ...api.state(api.world().get(EVENT) as never), projects: [], byId: new Map(), memberOf: new Map() };
  const { box } = await open({ ...api, state: () => none }, EVENT);
  await drawn(box, ".hk-home .empty");
  expect(box.querySelector(".hk-home .empty")?.textContent).toBe("暂无项目");
  expect(box.querySelector(".hk-home .hk-line")?.textContent).not.toContain("个项目");
});

test("the ranking lists the projects by place, and opens a judge's marks", async () => {
  const { api } = hackApi();
  const { box } = await open(api, `${EVENT}/results`);
  await drawn(box, ".hk-res");
  expect(box.querySelector(".hk-results .hk-tag")?.textContent).toBe("未公布");
  expect(texts(box, ".hk-res b")).toEqual(["社区菜园", "共享厨房"]);
  expect(texts(box, ".hk-res .hk-place")).toEqual(["1", "2"]);
  expect(texts(box, ".hk-res .hk-num")).toEqual(["4.5", "3"]);
  (box.querySelector(".hk-res") as HTMLElement).click();
  await drawn(box, ".hk-detail table");
  expect(texts(box, ".hk-detail th")).toEqual(["评委", "创意", "完成度", "加权"]);
  expect(texts(box, ".hk-detail tbody td").slice(1)).toEqual(["5", "4", "4.5"]);
});

test("handing in a project reaches the api, and the page moves to it", async () => {
  const { api, calls } = hackApi();
  const { box, at } = await open(api, `${EVENT}/submit`);
  await drawn(box, "form.hk-form");
  expect(box.querySelector(".hk-title")?.textContent).toBe("提交项目");
  const [name, line] = [...box.querySelectorAll("form.hk-form input.field")] as HTMLInputElement[];
  type(name as HTMLInputElement, "夜市地图");
  type(line as HTMLInputElement, "摊位一目了然");
  (box.querySelector("form.hk-form") as HTMLFormElement).dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(calls.submit).toHaveLength(1));
  expect(calls.submit[0]).toMatchObject({ title: "夜市地图", line: "摊位一目了然", team: [], links: [], files: [] });
  // No apps service here: the shell sends the address to the workshop.
  await vi.waitFor(() => expect(at.went).toEqual(["to:/workshop"]));
});

test("a judge marks a project, criterion by criterion, and saving reaches the api", async () => {
  const { api, calls } = hackApi();
  const { box } = await open(api, `${EVENT}/p/${KITCHEN}`);
  await drawn(box, ".hk-score");
  expect(box.querySelector(".hk-title")?.textContent).toBe("共享厨房");
  const save = [...box.querySelectorAll(".hk-score button")].find((b) => b.textContent === "保存评分") as HTMLButtonElement;
  expect(save.disabled).toBe(true);
  // 创意 4, 完成度 2: the fourth dot of the first row, the second of the second.
  const dots = [...box.querySelectorAll(".hk-dots")].map((row) => [...row.querySelectorAll("button")]);
  dots[0]?.[3]?.click();
  dots[1]?.[1]?.click();
  await vi.waitFor(() => expect(save.disabled).toBe(false));
  save.click();
  await vi.waitFor(() => expect(calls.score).toEqual([[KITCHEN, [4, 2]]]));
});

test("a link inside the view is followed by the shell, by V0.2's address, keeping the rest of the path", async () => {
  root.provide("apps", { list: () => [{ name: "hack", id: "hack-app", title: "黑客松", publisher: "pol" }] });
  const { api } = hackApi();
  const { box } = await open(api, EVENT);
  expect(box.querySelector(".hk-kicker")?.textContent).toBe("黑客松");
  const layout = (root as any).layout;
  (box.querySelector(".hk-card") as HTMLElement).click();
  // The layout takes the link (as on the page): 黑客松 is installed, and its page is at its short name.
  expect(layout.panelInfo.getSnapshot()).toMatchObject({ path: `/hack/${EVENT}/p/${KITCHEN}`, app: "hack-app", rest: `/${EVENT}/p/${KITCHEN}` });
  // Back to the event: events is not installed here, so the address stays V0.2's for the shell's own page to answer.
  (box.querySelector(".hk-top a.home") as HTMLElement).click();
  expect(layout.panelInfo.getSnapshot()).toMatchObject({ path: `/events/${EVENT}`, missing: { kind: "app", name: "events" } });
});

test("a project's deck is read through the app, by its CID, and named with its size", async () => {
  const { api, calls } = hackApi();
  const p = api.state(api.world().get(EVENT) as HackEvent).byId.get(GARDEN) as HackProject;
  Object.assign(p, { files: [{ file: "bafkreideck", size: 2048, type: "application/pdf", name: "演示.pdf" }] });
  const { box } = await open(api, `${EVENT}/p/${GARDEN}`);
  await drawn(box, ".hk-deck");
  await vi.waitFor(() => expect(calls.read).toEqual(["bafkreideck"]));
  expect(box.querySelector(".hk-deck-name b")?.textContent).toBe("演示.pdf");
  expect(box.querySelector(".hk-deck-name .m")?.textContent).toBe("PDF · 2 KB");
  // Once the bytes are here, 下载 hands over this device's copy.
  await vi.waitFor(() => expect(box.querySelector(".hk-deck a[download]")?.getAttribute("href")).toMatch(/^blob:/));
});
