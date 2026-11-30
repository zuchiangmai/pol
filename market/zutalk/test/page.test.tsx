// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import type { InternalRoute } from "@pol/contract/routes";
import { applyLanguages, domain } from "@pol/locale/words";
import type { CityNow } from "@pol/ui";
import { hookOf, standardKit } from "@pol/ui/testing";
import type { EventPhase, EventRole, EventSlotOwner, EventSurface } from "@pol-market/events";
import { act, createElement, type FunctionComponent } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { ZutalkDesk, ZutalkGrant } from "../src/model.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const { ZutalkPage } = await import("../src/client/page.tsx");
const { ZutalkTool } = await import("../src/client/slot.tsx");
const { zutalkStore } = await import("../src/client/store.ts");

afterEach(() => document.body.replaceChildren());

const DAY = Date.UTC(2026, 10, 18);
const makeGrant = (i: number, pending = false): ZutalkGrant => ({
  id: `did:zu:ada~g${i}`,
  by: "did:zu:ada",
  to: "did:zu:bob",
  at: DAY + i * 1000,
  cents: i * 500,
  until: DAY + 30 * 86_400_000,
  active: true,
  pending,
  mineToRevoke: true,
});

const makeDesk = (grants: readonly ZutalkGrant[], can = true): ZutalkDesk => ({
  city: { id: "did:zu:city", name: "测试城" },
  me: "did:zu:ada",
  can,
  residents: ["did:zu:bob", "did:zu:ada"],
  activeCents: grants.reduce((sum, g) => sum + (g.active ? g.cents : 0), 0),
  activeRecipients: grants.length > 0 ? 1 : 0,
  mine: { cents: 1000, count: 1, until: DAY + 30 * 86_400_000 },
  grants,
  events: new Map(),
});

function draw(source: ReturnType<typeof cell<ZutalkDesk>>, over: Partial<Parameters<typeof ZutalkPage>[0]> = {}) {
  const store = zutalkStore().create();
  const calls = {
    grant: [] as [string, number, number][],
    revoke: [] as string[],
    toast: [] as [string, boolean | undefined][],
  };
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const props = {
    ...standardKit({ toast: (text: string, bad?: boolean) => void calls.toast.push([text, bad]) }),
    sub: "",
    useDesk: hookOf(source),
    useStore: hookOf(store),
    actions: store.actions,
    grant: async (to: string, cents: number, days: number) => {
      calls.grant.push([to, cents, days]);
      return true;
    },
    revoke: async (id: string) => {
      calls.revoke.push(id);
      return true;
    },
    backTo: (fallback: InternalRoute) => fallback,
    t: domain("zutalk"),
    ...over,
  };
  act(() => root.render(<ZutalkPage {...props} />));
  return { box, calls, root, props };
}

test("page follows desk source and marks pending grants as unsent", () => {
  const source = cell(makeDesk([makeGrant(1)]));
  const { box } = draw(source);
  expect([...box.querySelectorAll(".zt-badge")].map((el) => el.textContent)).toEqual(["$5"]);

  act(() => source.set(makeDesk([makeGrant(2, true), makeGrant(1, false)])));
  expect([...box.querySelectorAll(".zt-badge")].map((el) => el.textContent)).toEqual(["$10", "$5"]);
  expect([...box.querySelectorAll(".zt-row")].map((row) => row.querySelector(".unsent") !== null)).toEqual([true, false]);
});

test("compose form submits selected resident, amount preset, and duration, and reports rejections via toast", async () => {
  const { box, calls } = draw(cell(makeDesk([])));
  const chip25 = [...box.querySelectorAll(".zt-chip")].find((b) => b.textContent === "$25") as HTMLButtonElement;
  const chip30 = [...box.querySelectorAll(".zt-chip")].find((b) => b.textContent === "30 天") as HTMLButtonElement;
  act(() => {
    chip25.click();
    chip30.click();
  });
  await act(async () => (box.querySelector(".zt-submit") as HTMLButtonElement).click());
  expect(calls.grant).toEqual([["did:zu:bob", 2500, 30]]);

  const refused = draw(cell(makeDesk([])), {
    grant: async () => {
      throw new Error("仅协调者可分配字幕额度");
    },
  });
  await act(async () => (refused.box.querySelector(".zt-submit") as HTMLButtonElement).click());
  expect(refused.calls.toast).toEqual([["仅协调者可分配字幕额度", true]]);
});

test("withdrawal asks for confirmation inline before calling revoke", async () => {
  const { box, calls } = draw(cell(makeDesk([makeGrant(2)])));
  act(() => (box.querySelector(".zt-row .zt-off") as HTMLElement).click());
  expect(box.querySelector(".zt-ask")?.textContent).toContain("撤回这笔额度？");
  expect(calls.revoke).toEqual([]);
  await act(async () => (box.querySelector(".zt-ask [data-yes]") as HTMLElement).click());
  expect(calls.revoke).toEqual(["did:zu:ada~g2"]);
  expect(box.querySelector(".zt-ask")).toBeNull();
});

test("closed city hides write controls while keeping ledger visible, and restores controls when reopened", () => {
  const city = cell<CityNow>({ did: "did:zu:city", name: "测试城", loaded: true, resident: true, roles: ["coordinator"], closed: DAY });
  const { box } = draw(cell(makeDesk([makeGrant(1)])), { useCity: hookOf(city) });
  expect(box.querySelector(".zt-compose")).toBeNull();
  expect(box.querySelector(".zt-row .zt-off")).toBeNull();
  expect(box.querySelector(".zt-badge")?.textContent).toBe("$5");

  act(() => city.set({ did: "did:zu:city", name: "测试城", loaded: true, resident: true, roles: ["coordinator"] }));
  expect(box.querySelector(".zt-compose")).not.toBeNull();
  expect(box.querySelector(".zt-row .zt-off")).not.toBeNull();
});

test("switching language updates words without remounting form inputs", async () => {
  const { box, root, props } = draw(cell(makeDesk([])));
  const select = box.querySelector(".zt-compose select") as HTMLSelectElement;
  const setSelect = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
  act(() => {
    setSelect?.call(select, "__custom__");
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const input = box.querySelector('.zt-compose input[type="text"]') as HTMLInputElement;
  const setInput = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  act(() => {
    setInput?.call(input, "did:zu:custom");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

  await applyLanguages(["en"]);
  const t = domain("zutalk");
  act(() => root.render(<ZutalkPage {...props} t={(s, v) => t(s, v)} />));
  expect(box.querySelector(".zt-submit")?.textContent).toBe("Allocate");
  expect(box.querySelector('.zt-compose input[type="text"]')).toBe(input);
  expect(input.value).toBe("did:zu:custom");
  await applyLanguages(["zh-Hans"]);
});

const EV = "did:zu:ada~ev1";
const toolOwner = (more: Partial<EventSlotOwner> = {}): EventSlotOwner => ({
  event: { city: "did:zu:city", event: EV },
  sub: EV,
  phase: "day",
  surface: "live",
  role: "host",
  from: `/events/${EV}/manage`,
  ...more,
});

function tool(
  who: EventSlotOwner,
  ev: { readonly on: boolean; readonly hosts: readonly string[] } | null = { on: true, hosts: ["did:zu:ada"] },
  more: { readonly cents?: number; readonly mac?: boolean; readonly closed?: boolean } = {},
): HTMLElement {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const d: ZutalkDesk = {
    ...makeDesk([]),
    mine: { cents: more.cents ?? 0, count: more.cents ? 1 : 0, until: 0 },
    events: new Map(ev ? [[EV, ev]] : []),
  };
  const city: CityNow = {
    did: "did:zu:city",
    name: "测试城",
    loaded: true,
    resident: true,
    roles: [],
    ...(more.closed ? { closed: DAY } : {}),
  };
  const props: Record<string, unknown> = {
    ...standardKit({ useCity: hookOf(city) }),
    useDesk: hookOf(cell(d)),
    onMac: () => more.mac ?? true,
    t: domain("zutalk"),
    ...who,
  };
  const Tool = ZutalkTool as FunctionComponent<Record<string, unknown>>;
  act(() => root.render(createElement(Tool, props)));
  cleanup.push(() => act(() => root.unmount()));
  return box;
}
const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const done of cleanup.splice(0)) done();
});

test("ZuTalk is one item of the day's 更多工具 for the event's hosts while it is on, and nowhere else", () => {
  const ROLES: readonly EventRole[] = ["host", "steward", "crew", "attendee", "visitor", "curator", "space-admin"];
  const PHASES: readonly EventPhase[] = ["before", "day", "after", "cancelled"];
  const SURFACES: readonly EventSurface[] = ["public", "prepare", "live", "recap", "settings", "create"];
  const where: string[] = [];
  for (const phase of PHASES)
    for (const surface of SURFACES)
      for (const role of ROLES) if (tool(toolOwner({ phase, surface, role })).innerHTML !== "") where.push(`${phase}/${surface}/${role}`);
  expect(where).toEqual(PHASES.flatMap((p) => ["host", "steward"].map((r) => `${p}/live/${r}`)));
});

test("with ZuTalk off, an event it does not know, or someone its hosts are not, there is no item; a closed city has none", () => {
  expect(tool(toolOwner(), { on: false, hosts: ["did:zu:ada"] }).innerHTML).toBe("");
  expect(tool(toolOwner(), null).innerHTML).toBe("");
  expect(tool(toolOwner(), { on: true, hosts: ["did:zu:bob"] }).innerHTML).toBe("");
  expect(tool(toolOwner(), undefined, { closed: true }).innerHTML).toBe("");
});

test("the item says the person's quota and platform, and links to ZuTalk with the way back; an unsafe from is dropped", () => {
  const box = tool(toolOwner(), undefined, { cents: 1800 });
  const a = box.querySelector("a.zt-tool");
  expect(a?.getAttribute("href")).toBe(`/zutalk?${new URLSearchParams({ from: `/events/${EV}/manage` })}`);
  expect(a?.querySelector(".zt-tool-m")?.textContent).toBe("约 100 小时额度 · macOS");
  expect(tool(toolOwner(), undefined, { mac: false }).querySelector(".zt-tool-m")?.textContent).toBe("暂无字幕额度 · 需在 macOS 上使用");
  for (const from of ["//evil.com", "https://evil.com", "javascript:alert(1)"])
    expect(
      tool(toolOwner({ from: from as InternalRoute }))
        .querySelector("a")
        ?.getAttribute("href"),
    ).toBe("/zutalk");
});

test("the page goes back where the address says it came from, and to the desktop otherwise", () => {
  const went: string[] = [];
  const { box, root } = draw(cell(makeDesk([])), {
    backTo: () => `/events/${EV}/manage`,
    go: (to: string) => void went.push(to),
    renderFactorySlot: (_name, _props, options) => options?.fallback ?? null,
  });
  const back = box.querySelector<HTMLElement>(".v2bar > button");
  expect(back?.getAttribute("aria-label")).toBe("返回");
  act(() => back?.click());
  expect(went).toEqual([`/events/${EV}/manage`]);
  act(() => root.unmount());
});
