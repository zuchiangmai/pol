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
import { buildHorizonScale, resolveZutalkView, type ZutalkDesk, type ZutalkGrant, zutalkViewPath } from "../src/model.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const { ZutalkPage } = await import("../src/client/page.tsx");
const { ZutalkTool } = await import("../src/client/slot.tsx");
const { zutalkStore } = await import("../src/client/store.ts");

afterEach(() => document.body.replaceChildren());

const DAY = Date.UTC(2026, 10, 18);
const makeGrant = (i: number, pending = false, active = true): ZutalkGrant => ({
  id: `did:zu:ada~g${i}`,
  cid: `cid-g${i}`,
  by: "did:zu:ada",
  to: "did:zu:bob",
  toResident: true,
  at: DAY + i * 1000,
  cents: i * 500,
  until: active ? DAY + 30 * 86_400_000 : DAY - 1000,
  active,
  pending,
  mineToRevoke: true,
});

const makeDesk = (grants: readonly ZutalkGrant[], over: Partial<ZutalkDesk> = {}): ZutalkDesk => ({
  city: { id: "did:zu:city", name: "测试城" },
  me: "did:zu:ada",
  resident: true,
  can: true,
  served: false,
  residents: ["did:zu:bob", "did:zu:ada"],
  coordinators: ["did:zu:ada"],
  activeCents: grants.reduce((sum, g) => sum + (g.active ? g.cents : 0), 0),
  activeRecipients: grants.some((g) => g.active) ? 1 : 0,
  mine: { cents: 0, count: 0, until: 0 },
  liveQuota: null,
  overview: null,
  grants,
  events: new Map(),
  ...over,
});

function draw(source: ReturnType<typeof cell<ZutalkDesk>>, over: Partial<Parameters<typeof ZutalkPage>[0]> = {}) {
  const store = zutalkStore().create();
  const calls = {
    grant: [] as [string, number, number][],
    revoke: [] as string[],
    toast: [] as [string, boolean | undefined][],
    go: [] as string[],
  };
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const props = {
    ...standardKit({
      toast: (text: string, bad?: boolean) => void calls.toast.push([text, bad]),
      go: (to: string) => void calls.go.push(to),
    }),
    sub: "",
    useDesk: hookOf(source),
    useStore: hookOf(store),
    actions: store.actions,
    grant: async (to: string, cents: number, days: number) => {
      calls.grant.push([to, cents, days]);
      return {
        ok: true as const,
        data: { id: "did:zu:ada~g-new", code: "g-new", key: "g-new", to, cents, hours: 10, days, until: DAY + days * 86_400_000 },
      };
    },
    revoke: async (id: string) => {
      calls.revoke.push(id);
      return { ok: true as const, data: { removed: true, id, code: id } };
    },
    backTo: (fallback: InternalRoute) => fallback,
    t: domain("zutalk"),
    ...over,
  };
  act(() => root.render(<ZutalkPage {...props} />));
  return { box, calls, root, props, store };
}

test("multi-interface routing resolves sub-routes by role and navigates via floating glass dock", () => {
  expect(resolveZutalkView("", null, false)).toBe("quota");
  expect(resolveZutalkView("client", null, false)).toBe("client");
  expect(resolveZutalkView("pulse", null, false)).toBe("quota");
  expect(resolveZutalkView("accounts", null, false)).toBe("quota");
  expect(resolveZutalkView("pulse", null, true)).toBe("pulse");
  expect(resolveZutalkView("accounts", null, true)).toBe("accounts");
  expect(zutalkViewPath("quota")).toBe("/zutalk");
  expect(zutalkViewPath("pulse")).toBe("/zutalk/pulse");

  const { box, calls } = draw(cell(makeDesk([makeGrant(1)])));
  expect(box.querySelector('[data-surface="quota"]')).not.toBeNull();
  expect(box.querySelector(".zt-bridge-grid")).toBeNull();
  expect(box.querySelectorAll(".zt-view-btn")).toHaveLength(4);
  expect(box.querySelector(".zt-lanes")).not.toBeNull();

  act(() => (box.querySelector('[data-view="client"]') as HTMLButtonElement).click());
  expect(box.querySelector('[data-surface="client"]')).not.toBeNull();
  expect(box.querySelector(".zt-lanes")).toBeNull();
  expect(box.querySelector(".zt-rate-card")).toBeNull();
  expect(box.textContent).not.toContain("$");
  expect(calls.go).toContain("/zutalk/client");

  act(() => (box.querySelector('[data-view="pulse"]') as HTMLButtonElement).click());
  expect(box.querySelector('[data-surface="pulse"]')).not.toBeNull();
  expect(calls.go).toContain("/zutalk/pulse");

  act(() => (box.querySelector('[data-view="accounts"]') as HTMLButtonElement).click());
  expect(box.querySelector('[data-surface="accounts"]')).not.toBeNull();
  expect(calls.go).toContain("/zutalk/accounts");
});

test("dynamic 1-lane vs 3-lane switcher converts remaining hours and Swiss horizon ruler across resident base and grants", () => {
  const scale1 = buildHorizonScale({
    monthlyLeftMicros: 3_600_000,
    grantLeftMicros: 0,
    monthlyUsedMicros: 0,
    grantUsedMicros: 0,
    lanes: 1,
    rateMicros: 50,
  });
  const scale3 = buildHorizonScale({
    monthlyLeftMicros: 3_600_000,
    grantLeftMicros: 0,
    monthlyUsedMicros: 0,
    grantUsedMicros: 0,
    lanes: 3,
    rateMicros: 50,
  });
  expect(scale1.ticks.at(-1)?.hours).toBeCloseTo(20, 4);
  expect(scale3.ticks.at(-1)?.hours).toBeCloseTo(20 / 3, 4);

  const residentDesk = makeDesk([makeGrant(2), { ...makeGrant(1, false, false), to: "did:zu:carol" }], {
    me: "did:zu:bob",
    resident: true,
    can: false,
    mine: { cents: 1000, count: 1, until: DAY + 30 * 86_400_000 },
  });
  const { box } = draw(cell(residentDesk));

  expect(box.querySelectorAll(".zt-view-btn")).toHaveLength(2);
  expect(box.querySelector(".zt-balance-main b")?.textContent).toBe("75.6 小时");
  expect(box.querySelector(".zt-accounts")).toBeNull();
  expect(box.querySelectorAll(".zt-row")).toHaveLength(1);

  const lane3 = box.querySelector('[data-lanes="3"]') as HTMLButtonElement;
  act(() => lane3.click());
  expect(box.querySelector(".zt-balance-main b")?.textContent).toBe("25.2 小时");
  expect(box.textContent).toContain("6.7 / 6.7 小时");
  expect(box.querySelector(".zt-badge")?.textContent).toBe("+18.5 小时");
  expect(box.textContent).not.toContain("$");
});

test("coordinator pulse and accounts views render 3-service Swiss bars, filter rows, and inspect vouchers in floating glass sheet", () => {
  const source = cell(
    makeDesk([makeGrant(1)], {
      overview: {
        sttReady: true,
        aiReady: true,
        microsPerSecond: 50,
        asyncMicrosPerSecond: 28,
        residentMonthlyMicros: 3_600_000,
        monthResetsAt: DAY + 13 * 86_400_000,
        monthLiveSeconds: 4500,
        monthLiveMicros: 225_000,
        monthAsyncSeconds: 900,
        monthAsyncMicros: 25_200,
        monthAiCalls: 7,
        monthActiveUsers: 1,
        openLanes: 1,
        maxOpenLanes: 24,
        recipientUsage: {
          "did:zu:bob": {
            did: "did:zu:bob",
            grantTotalMicros: 5_000_000,
            grantUsedMicros: 0,
            grantLeftMicros: 5_000_000,
            monthResidentUsedMicros: 250_200,
            liveSeconds: 4500,
            liveMicros: 225_000,
            asyncSeconds: 900,
            asyncMicros: 25_200,
            aiCalls: 7,
            openLanes: 1,
            lastUsedAt: DAY,
          },
        },
      },
    }),
  );
  const { box } = draw(source, { sub: "pulse" });
  expect(box.querySelector('[data-surface="pulse"]')?.textContent).toContain("1 小时 15 分");
  expect(box.querySelectorAll(".zt-rank-row")).toHaveLength(1);

  act(() => (box.querySelector('[data-view="accounts"]') as HTMLButtonElement).click());
  expect([...box.querySelectorAll(".zt-acct")].map((el) => el.getAttribute("data-did"))).toEqual(["did:zu:bob", "did:zu:ada"]);
  expect(box.querySelector('[data-did="did:zu:bob"]')?.textContent).toContain("1 小时 15 分");
  expect(box.querySelector('[data-did="did:zu:bob"]')?.textContent).toContain("15 分");
  expect(box.querySelector('[data-did="did:zu:bob"]')?.textContent).toContain("7 次");

  const filterButtons = [...box.querySelectorAll<HTMLButtonElement>(".zt-filter-btn")];
  act(() => filterButtons[1]?.click());
  expect([...box.querySelectorAll(".zt-acct")].map((el) => el.getAttribute("data-did"))).toEqual(["did:zu:bob"]);

  act(() => filterButtons[3]?.click());
  expect([...box.querySelectorAll(".zt-acct")].map((el) => el.getAttribute("data-did"))).toEqual(["did:zu:bob"]);

  act(() => filterButtons[0]?.click());
  act(() => (box.querySelector('[data-did="did:zu:bob"] .zt-manage-btn') as HTMLButtonElement).click());
  expect([...box.querySelectorAll(".zt-badge")].map((el) => el.textContent)).toEqual(["+27.8 小时"]);

  act(() => source.set(makeDesk([makeGrant(2, true), makeGrant(1, false)])));
  expect([...box.querySelectorAll(".zt-badge")].map((el) => el.textContent)).toEqual(["+55.6 小时", "+27.8 小时"]);
  expect([...box.querySelectorAll(".zt-row")].map((row) => row.querySelector(".unsent") !== null)).toEqual([true, false]);
  expect(box.textContent).not.toContain("$");
});

test("floating glass sheet allocates hours to resident or pasted external DID and reports rejections via toast", async () => {
  const { box, calls } = draw(cell(makeDesk([])), { sub: "accounts" });
  act(() => (box.querySelector('[data-did="did:zu:bob"] .zt-manage-btn') as HTMLButtonElement).click());
  expect(box.querySelector(".zt-send span")?.textContent).toBe("1–2 语约 20 小时 · 3–4 语同传约 6.7 小时");
  const chip50 = [...box.querySelectorAll(".zt-chip")].find((b) => b.textContent === "50 小时") as HTMLButtonElement;
  const chip30 = [...box.querySelectorAll(".zt-chip")].find((b) => b.textContent === "30 天") as HTMLButtonElement;
  act(() => {
    chip50.click();
    chip30.click();
  });
  await act(async () => (box.querySelector(".zt-submit") as HTMLButtonElement).click());
  expect(calls.grant).toEqual([["did:zu:bob", 900, 30]]);

  const search = box.querySelector(".zt-search") as HTMLInputElement;
  const setVal = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  act(() => {
    setVal?.call(search, "did:zu:externalguest");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const extBtn = box.querySelector('.is-external-slot[data-did="did:zu:externalguest"] .zt-manage-btn') as HTMLButtonElement;
  expect(extBtn).not.toBeNull();
  act(() => extBtn.click());
  await act(async () => (box.querySelector(".zt-submit") as HTMLButtonElement).click());
  expect(calls.grant[1]).toEqual(["did:zu:externalguest", 900, 30]);

  const refused = draw(cell(makeDesk([])), {
    sub: "accounts",
    grant: async () => ({
      ok: false as const,
      error: {
        code: "forbidden" as const,
        retryable: false,
        messageKey: "仅协调者可分配字幕额度",
        nextStep: "Sign in as coordinator.",
      },
    }),
  });
  act(() => (refused.box.querySelector('[data-did="did:zu:bob"] .zt-manage-btn') as HTMLButtonElement).click());
  await act(async () => (refused.box.querySelector(".zt-submit") as HTMLButtonElement).click());
  expect(refused.calls.toast).toEqual([["仅协调者可分配字幕额度", true]]);
});

test("withdrawal asks for confirmation inline inside floating glass sheet before calling revoke", async () => {
  const { box, calls } = draw(cell(makeDesk([makeGrant(2)])), { sub: "accounts" });
  act(() => (box.querySelector('[data-did="did:zu:bob"] .zt-manage-btn') as HTMLElement).click());
  act(() => (box.querySelector(".zt-row .zt-off") as HTMLElement).click());
  expect(box.querySelector(".zt-ask")?.textContent).toContain("撤回这笔额度？");
  expect(calls.revoke).toEqual([]);
  await act(async () => (box.querySelector(".zt-ask [data-yes]") as HTMLElement).click());
  expect(calls.revoke).toEqual(["did:zu:ada~g2"]);
  expect(box.querySelector(".zt-ask")).toBeNull();
});

test("closed city hides write controls while keeping voucher history sheet visible, and restores controls when reopened", () => {
  const city = cell<CityNow>({ did: "did:zu:city", name: "测试城", loaded: true, resident: true, roles: ["coordinator"], closed: DAY });
  const { box } = draw(cell(makeDesk([makeGrant(1)])), { sub: "accounts", useCity: hookOf(city) });
  act(() => (box.querySelector('[data-did="did:zu:bob"] .zt-manage-btn') as HTMLElement).click());
  expect(box.querySelector(".zt-compose")).toBeNull();
  expect(box.querySelector(".zt-row .zt-off")).toBeNull();
  expect(box.querySelector(".zt-badge")?.textContent).toBe("+27.8 小时");

  act(() => city.set({ did: "did:zu:city", name: "测试城", loaded: true, resident: true, roles: ["coordinator"] }));
  expect(box.querySelector(".zt-compose")).not.toBeNull();
  expect(box.querySelector(".zt-row .zt-off")).not.toBeNull();
});

test("switching language updates words without remounting search input or closing open sheet", async () => {
  const { box, root, props } = draw(cell(makeDesk([])), { sub: "accounts" });
  const search = box.querySelector(".zt-search") as HTMLInputElement;
  const setInput = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  act(() => {
    setInput?.call(search, "did:zu:custom");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  act(() => (box.querySelector(".is-external-slot .zt-manage-btn") as HTMLButtonElement).click());

  await applyLanguages(["en"]);
  const t = domain("zutalk");
  act(() => root.render(<ZutalkPage {...props} sub="accounts" t={(s, v) => t(s, v)} />));
  expect(box.querySelector(".zt-submit")?.textContent).toBe("Allocate");
  expect(box.querySelector(".zt-search")).toBe(search);
  expect(search.value).toBe("did:zu:custom");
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
  ev: { readonly hosts: readonly string[] } | null = { hosts: ["did:zu:ada"] },
  more: { readonly cents?: number; readonly resident?: boolean; readonly mac?: boolean; readonly closed?: boolean } = {},
): HTMLElement {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const resident = more.resident ?? true;
  const d: ZutalkDesk = {
    ...makeDesk([]),
    resident,
    mine: { cents: more.cents ?? 0, count: more.cents ? 1 : 0, until: 0 },
    events: new Map(ev ? [[EV, ev]] : []),
  };
  const city: CityNow = {
    did: "did:zu:city",
    name: "测试城",
    loaded: true,
    resident,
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

test("ZuTalk is one item of the day's 更多工具 for the event's hosts, and nowhere else", () => {
  const ROLES: readonly EventRole[] = ["host", "steward", "crew", "attendee", "visitor", "curator", "space-admin"];
  const PHASES: readonly EventPhase[] = ["before", "day", "after", "cancelled"];
  const SURFACES: readonly EventSurface[] = ["public", "prepare", "live", "recap", "settings", "create"];
  const where: string[] = [];
  for (const phase of PHASES)
    for (const surface of SURFACES)
      for (const role of ROLES) if (tool(toolOwner({ phase, surface, role })).innerHTML !== "") where.push(`${phase}/${surface}/${role}`);
  expect(where).toEqual(PHASES.flatMap((p) => ["host", "steward"].map((r) => `${p}/live/${r}`)));
});

test("for an event it does not know, or someone its hosts are not, there is no item; a closed city has none", () => {
  expect(tool(toolOwner(), null).innerHTML).toBe("");
  expect(tool(toolOwner(), { hosts: ["did:zu:bob"] }).innerHTML).toBe("");
  expect(tool(toolOwner(), undefined, { closed: true }).innerHTML).toBe("");
});

test("the item says the person's quota and platform, and links directly to ZuTalk client sub-view with the way back; an unsafe from is dropped", () => {
  expect(tool(toolOwner()).querySelector(".zt-tool-m")?.textContent).toBe("约 20 小时额度 · macOS");
  const box = tool(toolOwner(), undefined, { resident: false, cents: 1800 });
  const a = box.querySelector("a.zt-tool");
  expect(a?.getAttribute("href")).toBe(`/zutalk/client?${new URLSearchParams({ from: `/events/${EV}/manage` })}`);
  expect(a?.querySelector(".zt-tool-m")?.textContent).toBe("约 100 小时额度 · macOS");
  expect(tool(toolOwner(), undefined, { resident: false, mac: false }).querySelector(".zt-tool-m")?.textContent).toBe(
    "暂无字幕额度 · 需在 macOS 上使用",
  );
  for (const from of ["//evil.com", "https://evil.com", "javascript:alert(1)"])
    expect(
      tool(toolOwner({ from: from as InternalRoute }))
        .querySelector("a")
        ?.getAttribute("href"),
    ).toBe("/zutalk/client");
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
