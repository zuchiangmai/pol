// @vitest-environment happy-dom

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cell, seatDid } from "@pol/app-kit";
import { defaultCityRoutes } from "@pol/svc-kit/catalog";
import type { CityNow } from "@pol/ui";
import { hookOf } from "@pol/ui/testing";
import { act } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { EmbassyConfigState, EmbassyProvider } from "../src/model.ts";
import * as data from "./screens/data.ts";
import { button, click, draw, settle, sheet, unmount } from "./screens/draw.tsx";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(async () => {
  await unmount();
  vi.useRealTimers();
  document.body.replaceChildren();
});

const texts = (box: ParentNode, selector: string): string[] => [...box.querySelectorAll(selector)].map((n) => n.textContent ?? "");
const { CITY } = data;

function expectInView(item: Element | null) {
  expect(item).not.toBeNull();
  expect(item?.closest("details, [hidden], [inert], [aria-hidden=true]"), "Fix: Show the setting directly in the open view.").toBeNull();
}

test("a coordinator's embassy opens on its overview: the shell's city bar, the residents, the joins waiting, and every section in its group", async () => {
  const factories: [string, unknown][] = [];
  const { box, places } = await draw({
    over: {
      renderFactorySlot: ((name: string, props: unknown, options?: { readonly fallback?: unknown }) => {
        factories.push([name, props]);
        return (options?.fallback ?? null) as never;
      }) as never,
    },
  });
  expect(factories).toEqual([
    ["city.bar", { title: "大使馆", picture: { art: "acropolis" } }],
    ["city.line", {}],
  ]);
  expect(box.querySelector(".v2bar h1")?.textContent).toBe("大使馆");
  expect(box.querySelector(".em-head h2")?.textContent).toBe("概览");
  expect(box.querySelector(".em-standing b")?.textContent).toBe("祖城");
  expect(box.querySelector(".em-standing span span")?.textContent).toBe("协调者");
  expect(texts(box, ".em-stat span")).toEqual(["居民", "待审核"]);
  expect(texts(box, ".em-stat b")).toEqual(["5", "2"]);
  expect(box.querySelector(".em-todo")?.textContent).toContain("2 份入城申请");
  expect(box.querySelector(".em-todo")?.textContent).toContain("Soniox 密钥未配置");
  expect(box.querySelector(".em-todo")?.textContent).toContain("祖城：DeepSeek API 密钥无效");
  expect(texts(box, ".em-rail .em-group-t")).toEqual(["人", "城", "对外", "配置", "记录"]);
  expect(texts(box, ".em-tabs .em-tl")).toEqual(["概览", "入城", "居民", "全部"]);
  expect(places).toContainEqual(["embassy.today", { sub: CITY }]);
});

test("本城的应用 is the workshop's, drawn in the place left for it", async () => {
  const { places } = await draw({ sub: `${CITY}/apps` });
  expect(places).toEqual([["embassy.apps", { sub: "apps" }]]);
});

test("AI budgets distinguish the city, role and account and require a fresh preview after a concurrent edit", async () => {
  let revision = 1;
  const attempts: object[] = [];
  const picks: string[] = [];
  const { box } = await draw({
    sub: "quota/budgets",
    over: {
      aiBudgets: async ({ key }) => {
        picks.push(key);
        return {
          now: data.NOW,
          key,
          renews: data.NOW + 1000,
          month: 24000,
          revision,
          amount: 2_000_000,
          nextAmount: 2_000_000,
          total: { spent: 300_000, held: 0, pending: 100_000 },
          changes:
            key === "coordinator"
              ? [{ revision, at: data.NOW, starts: data.NOW, by: data.ADA, previous: 1_000_000, amount: 2_000_000, reason: "试用" }]
              : [],
          groups: [],
          ...(key.startsWith("did:")
            ? { balance: { spent: 200_000, held: 0, pending: 0, limit: 2_000_000, available: 1_800_000, source: "personal" } }
            : {}),
        };
      },
      previewAiBudget: async (input) => {
        attempts.push(input);
        return {
          key: input.key,
          month: 24000,
          revision,
          starts: data.NOW,
          before: 2_000_000,
          after: 0,
          changed: 1,
          overridden: 0,
          overrides: [],
          paused: 1,
          tasks: 1,
          pausedTasks: [{ payer: data.ADA, ref: "abc123def456" }],
          conflict: false,
          saved: false,
        };
      },
      setAiBudget: async (input) => {
        attempts.push(input);
        revision++;
        return {
          key: input.key,
          month: 24000,
          revision,
          starts: data.NOW,
          before: 3_000_000,
          changed: 0,
          overridden: 0,
          overrides: [],
          paused: 0,
          tasks: 0,
          conflict: true,
          saved: false,
        };
      },
    },
  });
  const action = (id: string) => click(box.querySelector(`[data-budget="${id}"]`));
  await action("city");
  expect(picks.at(-1)).toBe(CITY);
  expect(box.querySelector(".em-ai-change")).toBeNull();
  await action("back");
  await action("roles");
  await action("coordinator");
  expect(picks.at(-1)).toBe("coordinator");
  const change = box.querySelector(".em-ai-change");
  expectInView(change);
  expect(change?.textContent).toContain("试用");
  await action("pause");
  await action("next");
  await action("preview");
  expect(attempts).toEqual([expect.objectContaining({ key: "coordinator", clear: false, next: true, amount: 0, revision: 1 })]);
  expect(box.querySelector(".em-ai-impact")?.textContent).toContain("abc123def456");
  await action("save");
  expect(box.querySelector('[data-budget="save"]')).toBeNull();
  expect(box.querySelector('[role="alert"]')).not.toBeNull();
  expect(attempts).toHaveLength(2);
  await action("back");
  await action("people");
  await click(box.querySelector('[data-budget="person"]'));
  const value = box.querySelector<HTMLInputElement>(".em-ai-form .num");
  if (!value) throw Error("Missing amount");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(value, "1.2345678");
    value.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await action("preview");
  expect(attempts).toHaveLength(2);
  await action("clear");
  await action("preview");
  expect(attempts.at(-1)).toMatchObject({ clear: true, next: false, revision: 2 });
  expect(attempts.at(-1)).not.toHaveProperty("amount");
});

test("personal budget preview explains pending usage, city impact and actual request errors", async () => {
  const changes: string[] = [];
  let unavailable = true;
  let pending = 2_000_000;
  const { box } = await draw({
    sub: "quota/budgets",
    me: data.ADA,
    over: {
      aiBudgets: async ({ key, group }) => ({
        key,
        month: 24000,
        revision: 0,
        now: data.NOW,
        renews: data.NOW + 1000,
        total: { spent: 4_000_000, pending: 1_000_000 + pending, held: 500_000 },
        balance: { spent: 1_000_000, pending, held: 500_000, source: "service" },
        groups: group === "rule" ? [{ key: "legacy", pending: 1_800_000, spent: 500_000, held: 0, attempts: 2, failed: 0 }] : [],
        changes: [],
      }),
      previewAiBudget: async (input) => {
        expect(input.key).toBe(data.ADA);
        expect(input.amount).toBe(30_000_000);
        changes.push("preview");
        if (unavailable || input.amount === undefined) throw Error("Request failed");
        return {
          key: input.key,
          month: input.month,
          revision: 0,
          starts: data.NOW,
          after: input.amount,
          selfAfter: input.amount,
          sourceAfter: "personal",
          effectiveAfter: input.amount,
          cityAfter: 0,
          changed: 2,
          overridden: 0,
          overrides: [],
          paused: 1,
          tasks: 0,
          pausedTasks: [],
          conflict: false,
          saved: false,
        };
      },
      setAiBudget: async (input) => {
        expect(input.key).toBe(data.ADA);
        changes.push("save");
        throw Error("Request failed");
      },
    },
  });
  const action = (id: string) => click(box.querySelector(`[data-budget="${id}"]`));
  const people = box.querySelectorAll('[data-budget="person"]');
  expect(people[0]?.textContent).toContain(data.nameOf(data.ADA));
  expect(people[0]?.textContent).toContain("本人");
  expect([...people].filter((item) => item.textContent?.includes("本人"))).toHaveLength(1);
  expect(box.querySelector('[data-budget="total"]')?.textContent).toContain("含个人和城邦账户");
  await click(people[0] ?? null);
  expect(box.querySelector('.em-ai-detail a[href="/settings/hall/services"]')?.textContent).toContain("AI 用量");
  const value = box.querySelector<HTMLInputElement>(".em-ai-form .num");
  if (!value) throw Error("Missing amount");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(value, "30");
    value.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await action("preview");
  expect(box.querySelector('[role="alert"]')?.textContent).toBe("无法预览预算。");
  expect(box.querySelector(".em-ai-detail")?.textContent).toContain("1.80");
  expect(box.querySelector(".em-ai-detail")?.textContent).toContain("未计入已用");
  expect(box.querySelector(".em-ai-detail")?.textContent).toContain("无需操作");
  expect(box.querySelector(".em-ai-detail")?.textContent).not.toContain("暂占预算");
  unavailable = false;
  pending = 4_000_000;
  await action("preview");
  const impact = box.querySelector(".em-ai-impact")?.textContent;
  expect(impact).toContain("24.50");
  expect(box.querySelector(".em-ai-detail .em-ai-figures")?.textContent).toContain("4.00");
  expect(impact).toContain("城邦账户将暂停付费");
  expect(changes).toEqual(["preview", "preview"]);
  await action("save");
  expect(changes).toEqual(["preview", "preview", "save"]);
  expect(box.querySelector('[role="alert"]')?.textContent).toBe("无法保存预算。");
});

test("a legacy AI meter never shows the unlimited marker as dollars and temporary credits preserve microdollar precision", async () => {
  const base = data.QUOTA.meters[0];
  if (!base) throw new Error("Missing meter");
  const meter = { ...base, key: "ai.spend", id: "spend", unit: "usd-micros", window: "month", perPerson: 0, editable: false };
  const { box, asked } = await draw({
    sub: `quota/people/${encodeURIComponent(data.EVE)}`,
    quota: {
      ...data.QUOTA,
      meters: [meter],
      person: {
        did: data.EVE,
        resident: true,
        grants: [],
        meters: [{ key: "ai.spend", used: 31, granted: 0, limit: Number.MAX_SAFE_INTEGER, full: false }],
      },
    },
  });
  const row = box.querySelector('[data-meter="ai.spend"]');
  expect(row?.textContent).toContain("0.000031");
  expect(row?.textContent).not.toMatch(/9,?007,?199/);
  await click(box.querySelector(".em-qacts .primary"));
  const grant = await sheet();
  const input = grant.querySelector<HTMLInputElement>(".num");
  if (!input) throw new Error("Missing credit amount");
  const give = async (amount: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, amount);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click(grant.querySelector(".em-sheet-acts .primary"));
  };
  await give("0.0000009");
  expect(asked.filter((call) => call.startsWith("grantQuota"))).toHaveLength(0);
  await give("0.000031");
  expect(asked.find((call) => call.startsWith("grantQuota"))).toContain('"amount":31');
});

test("a resident who holds no office is told the embassy is for coordinators and inviters", async () => {
  const { box } = await draw({ me: data.EVE });
  expect(box.querySelector(".ui-empty-title")?.textContent).toBe("仅协调者和邀请人可访问");
  expect(box.querySelector(".em-rail")).toBeNull();
});

test("an invitation link is opened at once for one person, and its sheet gives one way to copy it and no raw identifiers", async () => {
  const copied: string[] = [];
  const { box, asked } = await draw({
    over: {
      copy: async (text: string) => {
        copied.push(text);
        return true;
      },
    },
  });
  await click(box.querySelector(".em-head .em-b.primary"));
  await click((await sheet()).querySelector('[data-k="link"]'));
  await vi.waitFor(() => expect(document.querySelector(".ui-sheet [data-copy]")).not.toBeNull());
  expect(asked).toEqual(["invite"]);
  const shown = await sheet();
  expect(shown.querySelector(".ui-sheet-title")?.textContent).toBe("邀请链接");
  expect(shown.querySelector("[data-line]")?.textContent).toBe("尚未使用");
  for (const raw of [CITY, encodeURIComponent(CITY), "inv-5", "cd".repeat(16), "/join/"]) expect(shown.textContent).not.toContain(raw);
  expect(shown.querySelectorAll("[data-copy]")).toHaveLength(1);
  await click(shown.querySelector("[data-copy]"));
  expect(copied).toHaveLength(1);
  expect(copied[0]).toMatch(new RegExp(`^${location.origin.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\\\$&")}/join#[A-Za-z0-9_-]{22}$`));
});

test("what pol lacks is still offered, and its sheet says it is not supported", async () => {
  const { box } = await draw({ sub: `${CITY}/review` });
  await click(button(box, ".em-rfoot button", "拒绝"));
  await click((await sheet()).querySelector("[data-yes]"));
  expect((await sheet()).querySelector(".ui-sheet-error")?.textContent).toBe("暂不支持此操作");
});

test("the one-by-one review admits the oldest join first, by its button and by A", async () => {
  let heard: (e: KeyboardEvent) => void = () => {};
  const { box, asked } = await draw({
    sub: `${CITY}/review`,
    over: {
      keys: (h: (e: KeyboardEvent) => void) => {
        heard = h;
        return () => {};
      },
    },
  });
  expect(box.querySelector(".em-who-big b")?.textContent).toBe("钮二");
  await click(box.querySelector(".em-rfoot .em-b.primary"));
  expect(asked).toEqual([`admit join-${data.NEW2}`]);
  heard(new KeyboardEvent("keydown", { key: "a" }));
  await settle();
  expect(asked).toEqual([`admit join-${data.NEW2}`, `admit join-${data.NEW2}`]);
});

test("the council shows the open proposal with its votes, and agreeing to it is a vote the model signs", async () => {
  const { box, asked } = await draw({ sub: `${CITY}/council` });
  expect(box.querySelector(".em-head .em-sub")?.textContent).toBe("2 位协调者 · 新提议需 2 票");
  expect(box.querySelector(".em-motion .em-serif")?.textContent).toBe("任命 叶伊 为协调者");
  expect(box.querySelector(".em-motion .em-pips b")?.textContent).toBe("1 / 2");
  expect(box.querySelector(".em-motion")?.textContent).toContain("待你表态");
  await click(button(box, ".em-mfoot button", "同意"));
  expect((await sheet()).textContent).toContain("已有 1 / 2 票");
  await click((await sheet()).querySelector("[data-yes]"));
  expect(asked).toEqual([`vote ${data.EVE} true`]);
  expect(document.querySelector(".ui-sheet")).toBeNull();
});

test("a coordinator proposes removing a resident from the person's page, and the model signs the vote", async () => {
  const { box, asked } = await draw({ sub: `${CITY}/people/${data.EVE}` });
  await click(button(box, ".em-actions button", "移出本城"));
  const s = await sheet();
  expect(s.querySelector(".ui-sheet-title")?.textContent).toBe("提议将 叶伊 移出本城？");
  expect(s.textContent).toContain("句柄放出");
  expect(s.textContent).toContain("需 2 / 2 位协调者同意");
  await click(s.querySelector("[data-yes]"));
  expect(asked).toEqual([`remove ${data.EVE}`]);
});

test("nominating picks a resident, then asks before the vote", async () => {
  const { box, asked } = await draw({ sub: `${CITY}/coords` });
  await click(button(box, ".em-head button", "提名协调者"));
  const picks = (await sheet()).querySelectorAll("[data-who]");
  expect([...picks].map((b) => [b.getAttribute("data-who"), (b as HTMLButtonElement).disabled])).toEqual([
    [data.CAL, false],
    [data.EVE, false],
    [data.DEE, false],
    [data.BEA, true],
  ]);
  await click((await sheet()).querySelector(`[data-who="${data.DEE}"]`));
  expect((await sheet()).querySelector(".ui-sheet-title")?.textContent).toBe("提名 邓迪 为协调者？");
  await click((await sheet()).querySelector("[data-yes]"));
  expect(asked).toEqual([`vote ${data.DEE} true`]);
});

test("the charter says pol's rules, with the threshold for the coordinators in office", async () => {
  const { box } = await draw({ sub: `${CITY}/charter` });
  expect(box.querySelector(".em-charter h2")?.textContent).toBe("祖城 · 城规");
  expect(box.querySelector(".em-art p")?.textContent).toContain("现有 2 位协调者，需 2 票");
});

test("on the grants page a coordinator dismisses an inviter at once", async () => {
  const { box, asked } = await draw({ sub: `${CITY}/grants` });
  const row = box.querySelector(".em-grant .em-rows li") as HTMLElement;
  expect(row.textContent).toContain("任命");
  await click(row.querySelector("button"));
  expect(asked).toEqual([`appoint ${data.CAL} inviter false`]);
});

test("an inviter who is not a coordinator sees only the invitations and the charter", async () => {
  const { box } = await draw({ me: data.CAL });
  expect(box.querySelector(".em-head h2")?.textContent).toBe("邀请");
  expect(texts(box, ".em-nav a span.grow")).toEqual(["邀请", "城规"]);
  expect(texts(box, ".em-stat b")).toEqual(["1", "1"]);
  expect(box.querySelector(".em-rows .unsent")).not.toBeNull();
});

test("入城 says how joins are admitted and changes it with one press", async () => {
  const { box, asked } = await draw({ sub: `${CITY}/gate` });
  expect(texts(box, ".em-admit .em-chip")).toEqual(["逐个审核", "直接入城"]);
  expect(box.querySelector(".em-admit .em-chip.on")?.textContent).toBe("逐个审核");
  expect(texts(box, ".em-tools .em-chip")).toEqual(["全部", "申请2", "邀请链接2"]);
  await click(box.querySelectorAll(".em-admit .em-chip")[1]);
  expect(asked).toEqual(["setAdmit open"]);
});

test("城的资料: taking the city off the public list asks first; closing the sheet signs nothing", async () => {
  const first = await draw({ sub: `${CITY}/profile` });
  const row = (box: HTMLElement) =>
    [...box.querySelectorAll(".em-rows li")].find((li) => li.textContent?.includes("公开本城")) as HTMLElement;
  expect(row(first.box).querySelector(".em-tag")?.textContent).toBe("已公开");
  await click(row(first.box).querySelector("button"));
  expect((await sheet()).textContent).toContain("本城将不再列在服务器门口，搜索引擎不再收录");
  await click((await sheet()).querySelector("[data-close]"));
  expect(first.asked).toEqual([]);
  expect(document.querySelector(".ui-sheet")).toBeNull();
  await click(row(first.box).querySelector("button"));
  await click((await sheet()).querySelector("[data-yes]"));
  expect(first.asked).toEqual(["setOpen false"]);
});

test("城的资料 shows the city as a search engine lists it: its name, the public address the page is given, its description", async () => {
  const { box } = await draw({ sub: `${CITY}/profile`, over: { origin: () => "https://city.example" } });
  const serp = box.querySelector(".em-serp-card") as HTMLElement;
  expect(serp.querySelector("h3")?.textContent).toBe("搜索结果预览");
  expect(serp.querySelector(".em-serp-icon")?.getAttribute("src")).toBe("/icon-192.png");
  expect(texts(serp, ".em-serp-site b, .em-serp-site i, .em-serp-title, .em-serp-desc")).toEqual([
    "祖城",
    "https://city.example",
    "祖城",
    "做东西的人的城",
  ]);
  expect(serp.querySelector(".em-serp-note")?.textContent).toBe(
    "取自城的名称、副标题和简介。搜索引擎更新需要数天至数周，实际显示由搜索引擎决定",
  );
  expect(box.querySelector(".em-rows .em-say")?.textContent).toBe("列在服务器门口，搜索引擎可以收录");
});

test("the search result preview follows the model's source: a new name or an emptied description shows at once", async () => {
  const src = cell(data.embassy(data.ADA));
  const { box } = await draw({ sub: `${CITY}/profile`, over: { useEmbassy: hookOf(src) } });
  await act(async () => src.set(data.embassy(data.ADA, { ...data.city(), name: "新城", about: "" })));
  const serp = box.querySelector(".em-serp") as HTMLElement;
  expect(texts(serp, ".em-serp-site b, .em-serp-title")).toEqual(["新城", "新城"]);
  expect(serp.querySelector(".em-serp-desc.none")?.textContent).toBe("未填写城的简介，搜索结果中没有说明文字");
  const about = box.querySelector(".em-about") as HTMLElement;
  expect(about.textContent).toBe("");
  expect(about.hasAttribute("data-empty")).toBe(true);
  expect(about.dataset.ph).toBe("城的简介");
});

test("城的资料 of a city off the public list draws no search result, and listing it says search engines may index it", async () => {
  const { box, asked } = await draw({ city: data.unlisted, sub: `${CITY}/profile` });
  expect(box.querySelector(".em-serp")).toBeNull();
  expect(texts(box, ".em-serp-card .em-quiet")).toEqual(["本城未公开，搜索引擎不收录"]);
  expect(box.querySelector(".em-rows .em-say")?.textContent).toBe("不列在服务器门口，搜索引擎不收录");
  await click(button(box, ".em-rows button", "公开"));
  expect((await sheet()).querySelector(".em-sheet-say")?.textContent).toBe("本城将列在服务器门口，搜索引擎可以收录，任何人都可参观、申请");
  await click((await sheet()).querySelector("[data-yes]"));
  expect(asked).toEqual(["setOpen true"]);
});

test("a field edited in place says what goes there while it holds no text, a line break left by deleting included", async () => {
  const { box } = await draw({ sub: `${CITY}/profile`, over: { edit: async () => {} } });
  const about = box.querySelector(".em-about") as HTMLElement;
  const type = async (text: string): Promise<void> =>
    act(async () => {
      about.textContent = text;
      about.dispatchEvent(new Event("input", { bubbles: true }));
    });
  expect(about.hasAttribute("data-empty")).toBe(false);
  await type("\n");
  expect(about.hasAttribute("data-empty")).toBe(true);
  await type("做");
  expect(about.hasAttribute("data-empty")).toBe(false);
  await type("");
  expect(about.hasAttribute("data-empty")).toBe(true);
});

test("the city's description is saved once per value, however the pause and leaving the field overlap", async () => {
  const saved: string[] = [];
  let finish: () => void = () => {};
  const { box } = await draw({
    sub: `${CITY}/profile`,
    over: {
      edit: (field: string, value: string) => {
        saved.push(`${field}:${value}`);
        return new Promise<void>((done) => {
          finish = done;
        });
      },
    },
  });
  const about = box.querySelector(".em-about") as HTMLElement;
  const type = (text: string): void => {
    about.textContent = text;
    about.dispatchEvent(new Event("input", { bubbles: true }));
  };
  type("做东西的人");
  await vi.waitFor(() => expect(saved).toEqual(["about:做东西的人"]), { timeout: 2000 });
  about.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  finish();
  await settle();
  about.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  await settle();
  expect(saved).toEqual(["about:做东西的人"]);
});

test("someone who came in today is said to have come in 今天, not 0 天", async () => {
  const today = () => {
    const c = data.city();
    return { ...c, admits: c.admits.map((a) => (a.links[2] === data.DEE ? { ...a, at: data.NOW } : a)) };
  };
  const { box } = await draw({ city: today, sub: `${CITY}/gate` });
  const lane = [...box.querySelectorAll(".em-lane")].find((l) => l.querySelector("h2")?.textContent?.startsWith("落脚")) as HTMLElement;
  expect(texts(lane, ".em-k .m")).toContain("今天 · 经 陈卡 的邀请链接");
  expect(lane.textContent).not.toContain("0 天");
});

test("城志's filters are what pol logs, and a filter shows its lines only", async () => {
  const { box } = await draw({ sub: `${CITY}/log` });
  expect(texts(box, ".em-tools .em-chip")).toEqual(["全部", "入城", "邀请", "协调者", "活动", "外观", "应用", "服务与密钥"]);
  await click(button(box, ".em-tools .em-chip", "外观"));
  expect(texts(box, ".em-logrow .em-what")).toEqual(["林安 修改城的简介"]);
});

test("an old address opens where its page is now", async () => {
  expect((await draw({ sub: `${CITY}/events/abc` })).went).toEqual(["/curate/inbox/abc"]);
  await unmount();
  expect((await draw({ sub: "did:zu:another" })).went).toEqual(["/embassy"]);
  await unmount();
  const { box } = await draw({ sub: `${CITY}/settings/keys` });
  expect(box.querySelector('.em-setup-tabs [aria-current="page"]')?.textContent).toBe("API 服务");
  expect(box.querySelector('.em-rail a[aria-current="page"]')?.textContent).toBe("模型与服务");
  await unmount();
  const cap = await draw({ sub: `${CITY}/foundations` });
  expect(cap.box.querySelector('.em-setup-tabs [aria-current="page"]')?.textContent).toBe("服务开关");
  expect(cap.box.querySelector('.em-rail a[aria-current="page"]')?.textContent).toBe("模型与服务");
});

test("第三方服务 shows categorized providers, origin and balance, filters by category, and saves or clears credentials", async () => {
  const { box, asked } = await draw({ sub: `${CITY}/providers` });
  expect(box.querySelector('[data-provider="openrouter"]')?.textContent).toContain("OpenRouter");
  expect(box.querySelector('[data-provider="openrouter"] [data-facts]')?.textContent).toContain("本城密钥 · 余额 USD 12.50");
  await click(box.querySelector('[data-config-provider="deepseek"]'));
  await click((await sheet()).querySelector("[data-clear]"));
  expect(asked).toEqual([]);
  await click((await sheet()).querySelector("[data-yes]"));
  expect(asked).toEqual(['setProviderCredentials deepseek {"key":""}']);

  await changeField(box, "[data-provider-filter]", "voice");
  expect(box.querySelector('[data-provider="soniox"]')).not.toBeNull();
  expect(box.querySelector('[data-provider="openrouter"]')).toBeNull();
});

test("OAuth setup distinguishes configured credentials from verified keys and requires explicit removal", async () => {
  const { box, asked } = await draw({ sub: `${CITY}/providers` });
  expect(box.querySelector('[data-provider="x"] .em-tag[data-state]')?.textContent).toBe("已配置");
  expect(box.querySelector('[data-provider="x"] [data-facts]')?.textContent).toBe("本城密钥");
  expect(box.querySelector('[data-provider="ins"] .em-tag[data-state]')?.textContent).toBe("未配置");
  expect(box.querySelector('[data-provider="neynar"] [data-facts]')?.textContent).toBe("主机密钥");

  await click(box.querySelector('[data-config-provider="ins"]'));
  let open = await sheet();
  const fill = async (part: string, text: string): Promise<void> => {
    const input = open.querySelector(`[data-part="${part}"] input`) as HTMLInputElement;
    expect(input.type).toBe("password");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  expect(open.querySelector("[data-clear]")).toBeNull();
  await fill("appId", "1234");
  await click(open.querySelector("[data-yes]"));
  expect(asked).toEqual([]);
  expect(open.textContent).toContain("请先粘贴密钥");
  await fill("appSecret", "s3cret");
  await click(open.querySelector("[data-yes]"));
  expect(asked).toEqual(['setProviderCredentials ins {"appId":"1234","appSecret":"s3cret"}']);

  await click(box.querySelector('[data-config-provider="ins"]'));
  open = await sheet();
  await fill("configId", "cfg-unified-88");
  await click(open.querySelector("[data-yes]"));
  expect(asked.at(-1)).toBe('setProviderCredentials ins {"configId":"cfg-unified-88"}');

  await click(box.querySelector('[data-config-provider="x"]'));
  open = await sheet();
  await click(open.querySelector("[data-clear]"));
  expect(asked).toHaveLength(2);
  await click(open.querySelector("[data-yes]"));
  expect(asked.at(-1)).toBe('setProviderCredentials x {"clientId":"","clientSecret":""}');
});

async function changeField(box: ParentNode, selector: string, text: string): Promise<void> {
  const input = box.querySelector<HTMLInputElement | HTMLSelectElement>(selector);
  if (!input) throw new Error(`Missing field ${selector}`);
  const select = input instanceof HTMLSelectElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(select ? HTMLSelectElement.prototype : HTMLInputElement.prototype, "value")?.set?.call(input, text);
    input.dispatchEvent(new Event(select ? "change" : "input", { bubbles: true }));
  });
}

test("custom APIs generate their own ID and accept a local base URL without a key", async () => {
  const { box, asked } = await draw({ sub: "providers", config: data.modelConfig() });
  await click(box.querySelector("[data-add-custom]"));
  const open = await sheet();
  expect(open.querySelector("[data-custom-id]")).toBeNull();
  await changeField(open, "[data-custom-label]", "城邦 Ollama");
  await changeField(open, "[data-custom-models]", "qwen3:32b, llama3.3，qwen3:32b");
  await changeField(open, "[data-custom-url]", "https://example.org/v1?key=wrong-place");
  await click(open.querySelector("[data-yes]"));
  expect(asked).toEqual([]);
  expect(open.querySelector('[role="alert"]')).not.toBeNull();
  await changeField(open, "[data-custom-url]", "http://127.0.0.1:11434/v1/");
  await click(open.querySelector("[data-yes]"));
  expect(asked).toEqual([
    'saveCustomProvider {"id":"ollama","label":"城邦 Ollama","baseUrl":"http://127.0.0.1:11434/v1","models":["qwen3:32b","llama3.3"]}',
  ]);
});

test("a task shows its effective model and only saves the selected override", async () => {
  const { box, asked } = await draw({ sub: "models", config: data.modelConfig() });
  expect(texts(box, ".em-setup-tabs a")).toEqual(["模型", "API 服务", "服务开关"]);
  expect(box.querySelector('[data-model-slot="writing"]')?.textContent).toContain("自动");
  expect(box.querySelector('[data-model-slot="writing"]')?.textContent).toContain("DeepSeek · Flash");
  expect(box.querySelector('[data-model-slot="assistant"]')?.textContent).toContain("已指定");
  await click(box.querySelector('[data-model-slot="writing"]'));
  const open = await sheet();
  expect(open.querySelector('[data-route="writing-provider"]')).toBeNull();
  expect(open.querySelector<HTMLInputElement>('[data-profile-cap="writing:web"]')?.checked).toBe(true);
  expect(open.querySelector('[data-profile-cap="operations:web"]')).toBeNull();
  await click(open.querySelector('[data-route="writing-pin"]'));
  expect(open.querySelector('[data-route="writing-provider"] option[value="exe"]')).toBeNull();
  await changeField(open, '[data-route="writing-provider"]', "openrouter");
  await changeField(open, '[data-route="writing-model"]', "");
  expect(open.querySelector<HTMLButtonElement>("[data-yes]")?.disabled).toBe(true);
  await changeField(open, "[data-model-id]", " custom/writer ");
  await click(open.querySelector("[data-yes]"));
  expect(asked).toEqual(['setRoutes {"aiWriting":{"provider":"openrouter","model":"custom/writer","zdr":true}}']);
});

test.each(["writing", "assistant", "curation", "operations"])("%s exposes access, thinking, tools and sources on opening", async (id) => {
  const { box, asked } = await draw({ sub: "models", config: data.modelConfig() });
  await click(box.querySelector(`[data-model-slot="${id}"]`));
  const open = await sheet();
  expectInView(open.querySelector(`[data-route="${id}-who"]`));
  expectInView(open.querySelector(`[data-route="${id}-think"]`));
  expectInView(open.querySelector(`[data-profile-cap="${id}:web"]`));
  expectInView(open.querySelector(`[data-profile-plugin="${id}:events"]`));
  expect(open.querySelector("[data-yes]:disabled")).not.toBeNull();
  expect(asked).toEqual([]);
});

test("assistant profile sheet lists all 18 queryable city data sources with labels", async () => {
  const { box } = await draw({ sub: "models", config: data.modelConfig() });
  await click(box.querySelector('[data-model-slot="assistant"]'));
  const open = await sheet();
  const boxes = [...open.querySelectorAll<HTMLInputElement>('input[data-profile-plugin^="assistant:"]')];
  expect(boxes).toHaveLength(18);
  expect(boxes.map((input) => input.dataset.profilePlugin?.slice("assistant:".length))).toEqual([
    "events",
    "spaces",
    "archive",
    "bulletin",
    "who",
    "embassy",
    "post",
    "role",
    "live",
    "garden",
    "podcast",
    "poap",
    "curate",
    "plaza",
    "card",
    "echo",
    "sola",
    "zutalk",
  ]);
  for (const input of boxes) {
    expect(input.closest("label")?.textContent?.trim()).toBeTruthy();
  }
});

test("role, thinking and source labels change only the selected task and save together", async () => {
  const { box, asked } = await draw({ sub: "models", config: data.modelConfig() });
  await click(box.querySelector('[data-model-slot="writing"]'));
  const open = await sheet();
  const role = open.querySelector<HTMLInputElement>('[name="writing-who"][value="coordinator"]');
  const source = open.querySelector<HTMLInputElement>('[data-profile-plugin="writing:events"]');
  const thinking = open.querySelector('[data-route="writing-think"]');
  expect(role?.checked).toBe(false);
  expect(source?.checked).toBe(true);
  expect(thinking?.getAttribute("aria-checked")).toBe("true");
  await click(role?.closest("label"));
  await click(thinking?.closest("label"));
  await click(source?.closest("label"));
  expect(role?.checked).toBe(true);
  expect(source?.checked).toBe(false);
  expect(thinking?.getAttribute("aria-checked")).toBe("false");
  expect(asked).toEqual([]);
  await click(open.querySelector("[data-yes]"));
  expect(asked).toEqual(['setRoutes {"profiles":{"writing":{"who":"coordinator","think":false,"plugins":["archive","who","post"]}}}']);
});

test("returning to automatic changes only the requested task", async () => {
  const { box, asked } = await draw({ sub: "models", config: data.modelConfig() });
  await click(box.querySelector('[data-model-slot="assistant"]'));
  const open = await sheet();
  await click(open.querySelector('[data-route="assistant-auto"]'));
  await click(open.querySelector("[data-yes]"));
  expect(asked).toEqual(['setRoutes {"clearAiAssistant":true}']);
});

test("model rows name each fallback and show a pinned assistant model without changing its ID", async () => {
  const base = data.modelConfig();
  const assistant = { provider: "openrouter", model: "google/gemini-4-neon", zdr: true };
  const fallbacks = [assistant, { provider: "openrouter", model: "custom/archived-model" }];
  const config = {
    ...base,
    routes: { ...base.routes, ai: { ...base.routes.ai, assistant, fallbacks } },
    resolved: { ...base.resolved, aiAssistant: [assistant] },
  };
  const { box, asked } = await draw({ sub: "models", config });
  expect(box.querySelector('[data-model-slot="fallbacks"] .em-model-detail')?.textContent).toBe(
    "OpenRouter · Gemini 4 Neon → OpenRouter · custom/archived-model",
  );
  const row = box.querySelector('[data-model-slot="assistant"]');
  expect(row?.querySelector(".em-model-detail")?.textContent).toBe("OpenRouter · Gemini 4 Neon");
  await click(row);
  const open = await sheet();
  expect(open.querySelector<HTMLSelectElement>('[data-route="assistant-model"]')?.value).toBe(assistant.model);
  expect(open.querySelector("[data-yes]:disabled")).not.toBeNull();
  expect(asked).toEqual([]);
});

test("a previous illustration choice is distinct from current suggestions and only art changes on save", async () => {
  const base = data.modelConfig();
  const art = { provider: "openrouter", model: "google/gemini-2.5-flash-image" };
  const config = {
    ...base,
    providers: base.providers.map((p) => (p.id === "openrouter" ? { ...p, powers: [...p.powers, "art" as const] } : p)),
    routes: { ...base.routes, art },
    resolved: { ...base.resolved, art: [art] },
  };
  const { box, asked } = await draw({ sub: "models", config });
  await click(box.querySelector('[data-model-slot="art"]'));
  const open = await sheet();
  const select = open.querySelector<HTMLSelectElement>('[data-route="art-model"]');
  expect(select?.value).toBe(art.model);
  expect(select?.selectedOptions[0]?.textContent).toContain("已指定");
  const sunburst = "openai/gpt-image-2.5-sunburst";
  const next = open.querySelector<HTMLOptionElement>(`option[value="${sunburst}"]`);
  expect(next?.textContent).toBe("GPT-Image-2.5 Sunburst");
  expect(next?.title).toBe(sunburst);
  expect(asked).toEqual([]);
  await changeField(open, '[data-route="art-model"]', sunburst);
  await click(open.querySelector("[data-yes]"));
  expect(asked).toEqual(['setRoutes {"art":{"provider":"openrouter","model":"openai/gpt-image-2.5-sunburst"}}']);
});

test("the image recognition editor only suggests providers with visual input", async () => {
  const base = data.modelConfig();
  const ready = base.providers.find((v) => v.id === "openrouter");
  if (!ready) throw new Error("Missing fixture");
  const config = { ...base, providers: [...base.providers, { ...ready, id: "groq", label: "Groq" }] };
  const { box } = await draw({ sub: "models", config });
  await click(box.querySelector('[data-model-slot="vision"]'));
  const open = await sheet();
  await click(open.querySelector('[data-route="vision-pin"]'));
  expect(open.querySelector('[data-route="vision-provider"] option[value="groq"]')).toBeNull();
  await changeField(open, '[data-route="vision-provider"]', "deepseek");
  expect(open.querySelector<HTMLSelectElement>('[data-route="vision-model"]')?.value).toBe("deepseek-flash");
  expect(open.querySelector('option[value="deepseek-v4-pro"]')).toBeNull();
});

test("fallbacks reorder with their original flags, including explicit false", async () => {
  const { box, asked } = await draw({ sub: "models", config: data.modelConfig() });
  await click(box.querySelector('[data-model-slot="fallbacks"]'));
  const open = await sheet();
  expect(open.querySelectorAll("[data-fallback]")).toHaveLength(2);
  await click(open.querySelector('[data-fallback="1"] [data-move="up"]'));
  expect(open.querySelector('[data-fallback="0"]')?.textContent).toContain("beta");
  await click(open.querySelector("[data-yes]"));
  expect(asked).toEqual([
    'setRoutes {"aiFallbacks":[{"provider":"deepseek","model":"beta"},{"provider":"openrouter","model":"alpha","zdr":false}]}',
  ]);
});

test("an offline save keeps the draft and retries the same scoped change", async () => {
  const updates: unknown[] = [];
  const { box } = await draw({
    sub: "models",
    config: data.modelConfig(),
    over: {
      setRoutes: async (update) => {
        updates.push(update);
        if (updates.length === 1) throw Error("offline");
      },
    },
  });
  await click(box.querySelector('[data-model-slot="main"]'));
  const open = await sheet();
  await changeField(open, '[data-route="main-provider"]', "openrouter");
  const model = open.querySelector<HTMLSelectElement>('[data-route="main-model"]')?.value;
  expect(model).toBeTruthy();
  await click(open.querySelector("[data-yes]"));
  expect(open.querySelector('[role="alert"]')?.textContent).toContain("无法保存模型设置");
  expect(open.querySelector<HTMLSelectElement>('[data-route="main-model"]')?.value).toBe(model);
  await click(open.querySelector("[data-yes]"));
  const expected = { aiMain: { provider: "openrouter", model, zdr: true } };
  expect(updates).toEqual([expected, expected]);
});

test("a missing unified state never submits synthetic model settings or offers unsupported custom APIs", async () => {
  const models = await draw({ sub: "models" });
  expect(models.box.querySelector("[data-model-slot]")).toBeNull();
  expect(models.box.querySelector('[role="status"]')?.textContent).toContain("无法读取模型设置");
  await unmount();
  const providers = await draw({ sub: "providers" });
  expect(providers.box.querySelector("[data-add-custom]")).toBeNull();
  expect(providers.box.querySelector("[data-config-provider]")).not.toBeNull();
});

test("a task search finds compatible providers and clearing filters restores all services", async () => {
  const { box } = await draw({ sub: "providers" });
  await changeField(box, '[type="search"]', "语音转写");
  expect(box.querySelector('[data-provider="openai"]')).not.toBeNull();
  expect(box.querySelector('[data-provider="soniox"]')).not.toBeNull();
  expect(box.querySelector('[data-provider="deepseek"]')).toBeNull();
  await changeField(box, '[type="search"]', "按需提供云电脑");
  expect(box.querySelector('[data-provider="exe"]')).not.toBeNull();
  await changeField(box, '[type="search"]', "not-in-the-list");
  await click(box.querySelector(".em-api-empty button"));
  expect(box.querySelector('[data-provider="deepseek"]')).not.toBeNull();
});

test("adding a service while choosing a model returns to the task without saving it yet", async () => {
  const config = data.modelConfig();
  const state = cell({ ...data.embassy(data.ADA), config });
  const { box, asked } = await draw({
    sub: "models",
    over: {
      useEmbassy: hookOf(state),
      saveCustomProvider: async (input) => {
        const { id, baseUrl, models, label } = input;
        const service: EmbassyProvider = {
          id: `custom:${id}`,
          baseUrl,
          label,
          custom: true,
          summary: "",
          category: "ai",
          fields: [],
          powers: ["ai"],
          status: "ok",
          from: "city",
          at: 0,
        };
        state.set({
          ...state.getSnapshot(),
          config: {
            ...config,
            providers: [...config.providers, service],
            routes: { ...config.routes, customProviders: [{ id, baseUrl, models, label }] },
          },
        });
      },
    },
  });
  await click(box.querySelector('[data-model-slot="writing"]'));
  let open = await sheet();
  await click(open.querySelector('[data-route="writing-pin"]'));
  await changeField(open, '[data-route="writing-provider"]', "");
  open = await sheet();
  await changeField(open, "[data-custom-label]", "Studio");
  await changeField(open, "[data-custom-url]", "https://studio.example/v1");
  await changeField(open, "[data-custom-models]", "story, translation");
  await changeField(open, "[data-custom-key]", "mock-credential");
  await click(open.querySelector("[data-yes]"));
  open = await sheet();
  expect(open.textContent).not.toContain("mock-credential");
  expect(open.querySelector<HTMLSelectElement>('[data-route="writing-provider"]')?.value).toBe("custom:studio");
  expect(open.querySelector<HTMLSelectElement>('[data-route="writing-model"]')?.value).toBe("story");
  expect(asked).toEqual([]);
  await click(open.querySelector("[data-yes]"));
  expect(asked).toEqual(['setRoutes {"aiWriting":{"provider":"custom:studio","model":"story"}}']);
});

test("a refreshed route prevents a stale editor overwriting the other coordinator’s choice", async () => {
  const config = data.modelConfig();
  const state = cell({ ...data.embassy(data.ADA), config });
  const { box, asked } = await draw({ sub: "models", over: { useEmbassy: hookOf(state) } });
  await click(box.querySelector('[data-model-slot="main"]'));
  const open = await sheet();
  await changeField(open, '[data-route="main-provider"]', "openrouter");
  expect(open.querySelector<HTMLButtonElement>("[data-yes]")?.disabled).toBe(false);
  const routes = { ...config.routes, ai: { ...config.routes.ai, main: { provider: "deepseek", model: "elsewhere" } } };
  await act(async () => state.set({ ...state.getSnapshot(), config: { ...config, routes } }));
  expect(open.querySelector('[role="alert"]')?.textContent).toContain("设置已更新");
  expect(open.querySelector<HTMLButtonElement>("[data-yes]")?.disabled).toBe(true);
  expect(asked).toEqual([]);
});

test("custom service edits retain the address and key, and deletion requires a second action", async () => {
  const base = data.modelConfig();
  const def = { id: "studio", label: "Studio", baseUrl: "https://studio.example/v1", models: ["writer"] };
  const service: EmbassyProvider = {
    id: "custom:studio",
    label: def.label,
    custom: true,
    summary: "",
    category: "ai",
    fields: [],
    powers: ["ai"],
    status: "ok",
    from: "city",
    at: 0,
    baseUrl: def.baseUrl,
  };
  const config = {
    ...base,
    providers: [...base.providers, service],
    routes: { ...base.routes, customProviders: [def], ai: { ...base.routes.ai, main: { provider: service.id, model: "writer" } } },
  };
  const { box, asked } = await draw({ sub: "providers", config });
  await click(box.querySelector("[data-edit-custom]"));
  let open = await sheet();
  expect(open.querySelector<HTMLInputElement>("[data-custom-url]")?.readOnly).toBe(true);
  expect(open.querySelector("[data-custom-key]")).toBeNull();
  await changeField(open, "[data-custom-models]", "writer, reader");
  await click(open.querySelector("[data-yes]"));
  expect(asked).toEqual([
    'saveCustomProvider {"id":"studio","label":"Studio","baseUrl":"https://studio.example/v1","models":["writer","reader"]}',
  ]);
  await click(box.querySelector("[data-edit-custom]"));
  open = await sheet();
  await click(open.querySelector("[data-remove-custom]"));
  expect(open.textContent).toContain("默认模型将恢复");
  await click(open.querySelector("[data-close]"));
  expect(asked).toHaveLength(1);
  await click(open.querySelector("[data-remove-custom]"));
  await click(open.querySelector("[data-yes]"));
  expect(asked.at(-1)).toBe("removeCustomProvider studio");
});

test("an unavailable preferred service exposes the active alternative, with no automatic change on open", async () => {
  const base = data.modelConfig();
  const routes = { ...base.routes, ai: { ...base.routes.ai, writing: { provider: "openrouter", model: "custom/not-in-catalog" } } };
  const config: EmbassyConfigState = {
    ...base,
    routes,
    providers: base.providers.map((p) => (p.id === "openrouter" ? { ...p, from: "", status: "missing" } : p)),
  };
  const { box, asked } = await draw({ sub: "models", config });
  const writing = box.querySelector('[data-model-slot="writing"]');
  expect(writing?.textContent).toContain("需要密钥");
  expect(writing?.textContent).toContain("当前使用 · DeepSeek");
  await click(writing);
  const open = await sheet();
  expect(open.querySelector<HTMLButtonElement>("[data-yes]")?.disabled).toBe(true);
  await click(open.querySelector("[data-setup-key]"));
  expect((await sheet()).textContent).toContain("OpenRouter");
  await click((await sheet()).querySelector("[data-close]"));
  const restored = await sheet();
  expect(restored.querySelector<HTMLSelectElement>('[data-route="writing-model"]')?.value).toBe("custom/not-in-catalog");
  await changeField(restored, '[data-route="writing-provider"]', "deepseek");
  expect(restored.querySelector<HTMLSelectElement>('[data-route="writing-model"]')?.value).not.toBe("custom/not-in-catalog");
  expect(restored.querySelector<HTMLButtonElement>("[data-yes]")?.disabled).toBe(false);
  await changeField(restored, '[data-route="writing-provider"]', "openrouter");
  expect(restored.querySelector<HTMLSelectElement>('[data-route="writing-model"]')?.value).toBe("custom/not-in-catalog");
  expect(restored.querySelector("[data-yes]:disabled")).not.toBeNull();
  expect(asked).toEqual([]);
});

test("AI settings stay private to coordinators", async () => {
  const { box } = await draw({ me: data.CAL, sub: "models", config: data.modelConfig() });
  expect(box.querySelector("[data-model-slot], .em-setup-tabs, [data-config-provider]")).toBeNull();
  expect(box.textContent).not.toContain("deepseek-flash");
  expect(box.textContent).not.toContain("DeepSeek · Flash");
});

test("入城 and 逐个审核 render an applicant's self-introduction note and hide broken garden links when no handle exists", async () => {
  const withNote = () => {
    const c = data.city();
    return {
      ...c,
      pending: c.pending.map((j, i) => (i === 1 ? { ...j, note: "来自清迈共居社区，平时做分布式系统" } : j)),
    };
  };
  const gate = await draw({ city: withNote, sub: `${CITY}/gate` });
  expect(gate.box.querySelector(".em-k .em-why")?.textContent).toBe("来自清迈共居社区，平时做分布式系统");
  await unmount();

  const review = await draw({
    city: withNote,
    sub: `${CITY}/review`,
    over: { useNames: hookOf({ of: data.nameOf }) },
  });
  expect(review.box.querySelector(".em-rmain .em-why")?.textContent).toBe("来自清迈共居社区，平时做分布式系统");
  expect(review.box.querySelector(".em-rmain a.em-more")).toBeNull();
});

test("changing one model permission preserves every fallback and its retention setting", async () => {
  const config = data.modelConfig();
  const { box, asked } = await draw({ sub: `${CITY}/models`, config });
  await click(box.querySelector('[data-model-slot="operations"]'));
  const open = await sheet();
  expect(open.querySelector<HTMLInputElement>('[data-profile-cap="operations:web"]')?.checked).toBe(false);
  await click(open.querySelector('[data-profile-cap="operations:web"]'));
  expect(open.querySelector<HTMLInputElement>('[data-profile-cap="operations:web"]')?.checked).toBe(true);
  await click(open.querySelector("[data-yes]"));
  expect(asked).toEqual(['setRoutes {"profiles":{"operations":{"capabilities":["records","blobs","web"]}}}']);
});

function assistantConfig(cloud: EmbassyProvider["status"], model: EmbassyProvider["status"] = "ok"): EmbassyConfigState {
  const provider = (id: string, label: string, status: EmbassyProvider["status"]): EmbassyProvider => ({
    id,
    label,
    status,
    category: "ai",
    summary: "",
    custom: false,
    from: "city",
    at: 0,
    fields: [],
    powers: ["demos"],
  });
  const main = { provider: "openrouter", model: "main" };
  return {
    routes: defaultCityRoutes(),
    providers: [provider("exe", "exe.xyz", cloud), provider("deepseek", "DeepSeek", model), provider("openrouter", "OpenRouter", "ok")],
    resolved: {
      aiMain: [main],
      aiAssistant: model === "missing" ? [] : [{ provider: "deepseek", model: "Flash" }, main],
      aiFast: [],
      aiVision: [],
      aiWriting: [],
      aiCuration: [],
      aiOperations: [],
      art: [],
      stt: [],
    },
  };
}

async function assistantRow(config?: EmbassyConfigState, on = true) {
  const { box } = await draw({ sub: `${CITY}/capabilities`, switches: [{ id: "demos", on }], config });
  const row = box.querySelector<HTMLElement>('[data-svc="demos"]');
  if (!row) throw new Error("Missing assistant row");
  return row;
}

test("assistant dependencies show the assistant route, its fallback and the on-demand personal cloud computer", async () => {
  const row = await assistantRow(assistantConfig("ok"));
  expect(row.textContent).toContain("在同一城邦，你的个人助手按需共用一台云电脑。普通聊天无需启动云电脑。");
  expect(row.textContent).toContain("密钥已验证");
  expect(row.textContent).toContain("对话模型DeepSeek · Flash");
  expect(row.textContent).toContain("备用模型OpenRouter · main");
  expect(row.textContent).toContain("云电脑exe.xyz");
  expect(row.textContent).toContain("工作区自动保存");
  expect(row.querySelectorAll('[role="switch"]')).toHaveLength(1);
  expect(row.textContent).not.toMatch(/可选|沙箱|已接入/);
});

test("a model alone cannot make a cloud computer available and the setup action opens its key sheet", async () => {
  const row = await assistantRow(assistantConfig("missing"));
  expect(row.textContent).toContain("普通聊天无需启动云电脑。");
  expect(row.textContent).not.toContain("密钥已验证");
  expect(row.querySelector("button.em-inline-link")?.textContent).toBe("配置云电脑");
  await click(row.querySelector("button.em-inline-link"));
  expect((await sheet()).textContent).toContain("exe.xyz");
});

test("an empty assistant route needs a model even when a main route and cloud computer exist", async () => {
  const row = await assistantRow(assistantConfig("ok", "missing"));
  expect(row.textContent).not.toContain("密钥已验证");
  expect(row.querySelector("a")?.textContent).toBe("配置模型");
  expect(row.querySelector("a")?.getAttribute("href")).toMatch(/\/providers$/);
});

test.each([
  ["unknown", "尚未验证"],
  ["invalid", "密钥无效"],
  ["unreachable", "无法连接"],
  ["empty", "余额不足"],
] as const)("a cloud computer with status %s does not count as verified", async (status, message) => {
  const row = await assistantRow(assistantConfig(status));
  expect(row.textContent).not.toContain("密钥已验证");
  expect(row.textContent).toContain(message);
});

test("assistant dependencies distinguish a disabled assistant, unverified data and a failed model probe", async () => {
  const off = await assistantRow(assistantConfig("missing"), false);
  expect(off.textContent).toContain("未启用");
  expect(off.textContent).not.toContain("配置云电脑");
  await unmount();
  const unknown = await assistantRow();
  expect(unknown.textContent).toContain("尚未验证");
  expect(unknown.textContent).not.toMatch(/配置云电脑|配置模型|密钥已验证/);
  await unmount();
  const failed = await assistantRow(assistantConfig("ok", "unreachable"));
  expect(failed.textContent).toContain("无法连接");
  expect(failed.textContent).not.toContain("密钥已验证");
});

test("主机服务: a service the operator offers has a switch, one it keeps has its state and says the operator decides it", async () => {
  const { box } = await draw({ sub: `${CITY}/capabilities` });
  expect(texts(box, ".em-svcs li b")).toEqual([
    "AI",
    "云端行政助手",
    "语音转写",
    "ZuTalk 实时字幕与额度",
    "纪念章绘制",
    "回声多渠道检索",
    "链接预览",
    "网页截图",
    "地点提示",
    "社交发布",
    "Social Layer",
    "现场匿名通行",
  ]);
  const switched = [...box.querySelectorAll<HTMLElement>('.em-svcs [role="switch"]')].map((b) => [
    b.closest("li")?.dataset.svc,
    b.getAttribute("aria-checked"),
    b.getAttribute("aria-label"),
  ]);
  expect(switched).toEqual([
    ["ai", "true", "AI"],
    ["stt", "true", "语音转写"],
    ["art", "true", "纪念章绘制"],
    ["link", "true", "链接预览"],
    ["shot", "false", "网页截图"],
    ["geo", "true", "地点提示"],
    ["social", "false", "社交发布"],
  ]);
  const row = box.querySelector('[data-svc="sola"]');
  expect(row?.querySelector('[role="switch"]')).toBeNull();
  expect(row?.querySelector(".em-tag")?.textContent).toBe("未启用");
  expect(row?.querySelector("[data-fixed]")?.textContent).toBe("由服务器运营者决定");
  for (const id of ["shot", "social"]) expect(box.querySelector(`[data-svc="${id}"] [data-fixed]`)).toBeNull();
});

test("主机服务: 网页截图 turned on where the server has no browser says so plainly, and the switch stays off and can be pressed again", async () => {
  let refuse = true;
  const { box, asked, said } = await draw({
    sub: `${CITY}/foundations`,
    over: {
      setService: async (id: string, on: boolean) => {
        asked.push(`setService ${id} ${on}`);
        if (refuse)
          throw Object.assign(new Error("这台服务器上没有可用于网页截图的浏览器，需由服务器运营者安装后才能开启"), { word: "unready" });
      },
    },
  });
  const shot = () => box.querySelector<HTMLButtonElement>('[data-svc="shot"] [role="switch"]');
  await click(shot());
  await settle();
  expect(asked).toEqual(["setService shot true"]);
  expect(said).toEqual([["这台服务器上没有可用于网页截图的浏览器，需由服务器运营者安装后才能开启", true]]);
  expect(shot()?.getAttribute("aria-checked")).toBe("false");
  expect(shot()?.disabled).toBe(false);
  expect(document.querySelector(".ui-sheet")).toBeNull();
  refuse = false;
  await click(shot());
  expect(asked).toEqual(["setService shot true", "setService shot true"]);
});

test("主机服务: turning a service on is at once; turning one off asks first and says what stops", async () => {
  const { box, asked } = await draw({ sub: `${CITY}/foundations` });
  await click(box.querySelector('[data-svc="social"] [role="switch"]'));
  expect(document.querySelector(".ui-sheet")).toBeNull();
  expect(asked).toEqual(["setService social true"]);

  await click(box.querySelector('[data-svc="link"] [role="switch"]'));
  let open = await sheet();
  expect(open.querySelector("h2")?.textContent).toBe("停用链接预览？");
  expect(open.textContent).toContain("外部链接将不再显示标题、摘要和题图");
  await click(open.querySelector("[data-close]"));
  expect(asked).toEqual(["setService social true"]);

  await click(box.querySelector('[data-svc="link"] [role="switch"]'));
  open = await sheet();
  await click(open.querySelector("[data-yes]"));
  expect(asked).toEqual(["setService social true", "setService link false"]);
});

test("主机服务: a host that offers no switches shows every service's state, and a row being switched cannot be pressed again", async () => {
  const fixed = await draw({ sub: `${CITY}/capabilities`, switches: [] });
  expect(fixed.box.querySelector('.em-svcs [role="switch"]')).toBeNull();
  expect(texts(fixed.box, ".em-svcs [data-fixed]")).toHaveLength(12);
  expect(fixed.box.querySelector('[data-svc="ai"] .em-tag')?.textContent).toBe("已启用");
  expect(fixed.box.querySelector('[data-svc="demos"] .em-tag')?.textContent).toBe("尚未验证");
  expect(fixed.box.querySelector('[data-svc="social"] .em-tag')?.textContent).toBe("未启用");
  await unmount();

  const busy = await draw({ sub: `${CITY}/capabilities`, switching: new Set(["social"]) });
  expect((busy.box.querySelector('[data-svc="social"] [role="switch"]') as HTMLButtonElement).disabled).toBe(true);
  expect((busy.box.querySelector('[data-svc="ai"] [role="switch"]') as HTMLButtonElement).disabled).toBe(false);
});

test("in a closed city a coordinator sees every section as it stands and nothing that writes, but 重开本城, which reopens it", async () => {
  const closed = { city: data.closed };
  const home = await draw(closed);
  expect(home.box.querySelector(".em-todo")?.textContent).toContain("2 份入城申请");
  expect(home.box.querySelector(".em-head button, .em-todo a.em-b")).toBeNull();
  await unmount();

  const gate = await draw({ ...closed, sub: `${CITY}/gate` });
  expect(gate.box.querySelector(".em-admit")?.textContent).toBe("申请由协调者逐个审核。");
  expect(gate.box.querySelector(".em-head button, .em-admit button, .em-lane h2 a")).toBeNull();
  expect(texts(gate.box, ".em-k-acts button")).not.toContain("撤回");
  await unmount();

  let heard: (e: KeyboardEvent) => void = () => {};
  const review = await draw({
    ...closed,
    sub: `${CITY}/review`,
    over: {
      keys: (h: (e: KeyboardEvent) => void) => {
        heard = h;
        return () => {};
      },
    },
  });
  expect(review.box.querySelector(".em-who-big b")?.textContent).toBe("钮二");
  expect(review.box.querySelector(".em-rfoot .em-closed")?.textContent).toBe("这座城已关闭，不能再更改。");
  expect(texts(review.box, ".em-rfoot button").map((x) => x.replace(/[A-Z]$/, ""))).toEqual(["跳过"]);
  heard(new KeyboardEvent("keydown", { key: "a" }));
  await settle();
  expect(review.asked).toEqual([]);
  await unmount();

  const person = await draw({ ...closed, sub: `${CITY}/people/${data.EVE}` });
  expect(person.box.querySelector(".em-detail [contenteditable]")).toBeNull();
  expect(person.box.querySelector(".em-detail .em-actions")).toBeNull();
  expect(person.box.querySelector(".em-detail .em-closed")?.textContent).toBe("这座城已关闭，不能再更改。");
  await unmount();

  for (const section of ["grants", "council", "coords"]) {
    const { box } = await draw({ ...closed, sub: `${CITY}/${section}` });
    expect(box.querySelector(".em-body button")).toBeNull();
    await unmount();
  }

  const foundations = await draw({
    ...closed,
    sub: `${CITY}/capabilities`,
    switches: [{ id: "demos", on: true }],
    config: assistantConfig("missing", "missing"),
  });
  expect(foundations.box.querySelector('[data-svc="demos"] .em-inline-link')).toBeNull();
  expect(foundations.box.querySelector('[data-svc="demos"]')?.textContent).toContain("未配置");
  expect(foundations.box.querySelector("[data-switch]")).toBeNull();
  await unmount();
  const models = await draw({ ...closed, sub: "models", config: data.modelConfig() });
  expect(models.box.querySelectorAll("[data-model-slot]")).toHaveLength(10);
  expect(models.box.querySelector("[data-model-slot]:enabled")).toBeNull();
  await unmount();

  const providers = await draw({ ...closed, sub: `${CITY}/providers` });
  expect(providers.box.querySelector("[data-add-custom]")).toBeNull();
  expect(providers.box.querySelector("[data-config-provider], [data-probe], [data-edit-custom]")).toBeNull();
  await unmount();

  const inviter = await draw({ ...closed, me: data.CAL });
  expect(texts(inviter.box, ".em-body button")).not.toContain("新建邀请链接");
  expect(texts(inviter.box, ".em-body button")).not.toContain("撤回");
  await unmount();

  const profile = await draw({ ...closed, sub: `${CITY}/profile` });
  expect(profile.box.querySelector("[contenteditable], button.em-logo")).toBeNull();
  expect(texts(profile.box, ".em-body button")).toEqual(["重开本城"]);
  await click(button(profile.box, "button", "重开本城"));
  expect(profile.asked).toEqual(["setClosed false"]);
});

test("the city closing and opening again shows and hides the write entries on the page as it is, not drawn anew", async () => {
  const open: CityNow = { did: CITY, name: "祖城", loaded: true, resident: true, roles: [] };
  const city = cell<CityNow>({ ...open, closed: data.NOW });
  const { box } = await draw({ sub: `${CITY}/grants`, over: { useCity: hookOf(city) } });
  expect(box.querySelector(".em-body button")).toBeNull();
  act(() => city.set(open));
  expect(texts(box, ".em-grant button")).toContain("任命邀请人");
  act(() => city.set({ ...open, closed: data.NOW }));
  expect(box.querySelector(".em-body button")).toBeNull();
});

test("embassy routes omit redundant city DID and address residents by @handle or u-<tail>", async () => {
  const list = await draw({ sub: "people" });
  const hrefs = [...list.box.querySelectorAll<HTMLAnchorElement>(".em-tbody a.em-tr")].map((a) => a.getAttribute("href"));
  expect(hrefs.every((h) => h?.startsWith("/embassy/people/") && !h.includes("did:"))).toBe(true);
  expect(hrefs).toContain("/embassy/people/@ada");
  await unmount();

  const byHandle = await draw({ sub: "people/@ada" });
  expect(byHandle.box.querySelector(".em-detail .em-who-big")?.textContent).toContain("林安");
});

test("社交账号 binds the city's accounts to peer entities and sets who may post from each account, with no activity shown", async () => {
  const copied: string[] = [];
  const switches = data.SWITCHES.map((w) => (w.id === "social" ? { id: "social", on: true, by: data.ADA, at: data.NOW } : w));
  const grant = (platform: "x" | "ins", account: string, handle: string) => ({
    key: `g-${account}`,
    cid: `cid-${account}`,
    by: data.ADA,
    at: data.NOW,
    pending: false,
    platform,
    account,
    handle,
    shared: true,
    members: [data.EVE],
    roles: ["curator" as const],
  });
  const { box, asked, went } = await draw({
    sub: "social",
    services: [...data.SERVICES, "social"],
    switches,
    socialAccounts: [
      { platform: "x", id: "x-org-1", handle: "zuchiangmai", name: "ZuChiangMai Official", broken: false },
      { platform: "ins", id: "ins-org-1", handle: "zuchiangmai.city", name: "ZuChiangMai", broken: true },
      { platform: "x", id: "x-long-1", handle: "zu_longevity", name: "Zu Longevity", broken: false },
      { platform: "fb", id: "fb-org-1", handle: "zuchiangmai.page", name: "ZuChiangMai Page", broken: false },
    ],
    socialGrants: [grant("x", "x-org-1", "zuchiangmai"), grant("ins", "ins-org-1", "zuchiangmai.city")],
    socialEntities: [
      {
        key: "e-city",
        name: "ZuChiangMai",
        since: data.NOW - 1000,
        accounts: [
          { platform: "x", account: "x-org-1" },
          { platform: "ins", account: "ins-org-1" },
        ],
        by: data.ADA,
        at: data.NOW,
        pending: false,
      },
      {
        key: "e-long",
        name: "Longevity",
        since: data.NOW,
        accounts: [{ platform: "x", account: "x-long-1" }],
        by: data.ADA,
        at: data.NOW,
        pending: true,
      },
    ],
    over: {
      copy: async (text: string) => {
        copied.push(text);
        return true;
      },
    },
  });

  expect(box.querySelector(".em-head h2")?.textContent).toBe("社交账号");
  expect(box.querySelector('.em-rail a[href="/embassy/social"] .em-badge')?.textContent).toBe("1");
  const rows = [...box.querySelectorAll("[data-social-matrix] tbody tr")];
  expect(rows.map((r) => r.getAttribute("data-entity"))).toEqual(["e-city", "e-long", ""]);
  expect(rows[0]?.textContent).toContain("@zuchiangmai");
  expect(rows[0]?.textContent).toContain("需重连");
  expect(rows[1]?.textContent).toContain("@zu_longevity");
  expect(rows[1]?.querySelector(".unsent")).not.toBeNull();
  expect(rows[2]?.textContent).toContain("未归入主体");
  expect(rows[2]?.textContent).toContain("@zuchiangmai.page");
  expect(box.textContent).not.toContain("旗下");
  expect(box.textContent).not.toContain("最近");
  const cityGrant = box.querySelector('[data-entity-grant="e-city"]') as HTMLElement;
  expect(cityGrant.textContent).toContain("叶伊");
  expect(cityGrant.querySelectorAll("[data-account-grant]")).toHaveLength(2);
  expect(cityGrant.querySelector('[data-account-grant="x:x-org-1"]')?.textContent).toContain("协调者及 策展人和叶伊 可发帖");
  expect(box.querySelector('[data-entity-grant="e-long"] [data-account-grant="x:x-long-1"]')?.textContent).toContain("仅协调者可发帖");

  await click(box.querySelector("[data-social-add]"));
  let openSheet = await sheet();
  expect(openSheet.querySelector(".ui-sheet-title")?.textContent).toBe("绑定城邦社交账号");
  await click(openSheet.querySelector('[data-k="direct"]'));
  expect(asked).toContain("startSocialAuth x");
  expect(went).toContain("https://x.example/oauth");
  await click(openSheet.querySelector('[data-k="handoff"]'));
  await vi.waitFor(() => expect(document.querySelector(".ui-sheet [data-copy]")).not.toBeNull());
  openSheet = await sheet();
  expect(asked).toContain("createSocialConnectLink x");
  await click(openSheet.querySelector("[data-copy]"));
  expect(copied).toEqual([`${location.origin}/.well-known/pol-social/connect/x/st-x`]);
  await click(openSheet.querySelector(".ui-sheet-close"));

  await click(box.querySelector("[data-entity-new]"));
  openSheet = await sheet();
  const name = openSheet.querySelector("[data-entity-name]") as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(name, "Garden");
    name.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(openSheet.querySelector('[data-entity-option="x:x-org-1"] input')?.hasAttribute("disabled")).toBe(true);
  await click(openSheet.querySelector('[data-entity-option="fb:fb-org-1"] input'));
  await click(openSheet.querySelector("[data-yes]"));
  expect(asked).toContain(`saveSocialEntity ${JSON.stringify({ name: "Garden", accounts: [{ platform: "fb", account: "fb-org-1" }] })}`);

  await click(box.querySelector('[data-entity-grant="e-city"] [data-social-grant="x:x-org-1"]'));
  openSheet = await sheet();
  expect(openSheet.querySelector(".ui-sheet-title")?.textContent).toContain("@zuchiangmai");
  await click(openSheet.querySelector(`[data-member="${data.CAL}"] input`));
  await click(openSheet.querySelector("[data-yes]"));
  expect(asked).toContain(
    `setSocialGrant ${JSON.stringify({ platform: "x", account: "x-org-1", handle: "zuchiangmai", name: "ZuChiangMai Official", members: [data.EVE, data.CAL], roles: ["curator"] })}`,
  );
  expect(asked.filter((a) => a.startsWith("setSocialGrant"))).toHaveLength(1);

  await click(box.querySelector('[data-entity-edit="e-long"]'));
  openSheet = await sheet();
  await click(openSheet.querySelector("[data-entity-remove-ask]"));
  await click(openSheet.querySelector("[data-entity-remove]"));
  expect(asked).toContain("removeSocialEntity e-long");

  await click(box.querySelector('[data-social-account="fb:fb-org-1"]'));
  openSheet = await sheet();
  await click(openSheet.querySelector('[data-social-grant="fb:fb-org-1"]'));
  openSheet = await sheet();
  await click(openSheet.querySelector(`[data-member="${data.CAL}"] input`));
  await click(openSheet.querySelector("[data-yes]"));
  expect(asked).toContain(
    `setSocialGrant ${JSON.stringify({ platform: "fb", account: "fb-org-1", handle: "zuchiangmai.page", name: "ZuChiangMai Page", members: [data.CAL], roles: [] })}`,
  );

  await click(box.querySelector('[data-social-account="x:x-org-1"]'));
  openSheet = await sheet();
  expect(openSheet.querySelector('[data-social-grant="x:x-org-1"]')?.textContent).toBe("分配权限");
  await click(openSheet.querySelector('[data-social-out="x:x-org-1"]'));
  openSheet = await sheet();
  await click(openSheet.querySelector("[data-yes]"));
  expect(asked).toContain("disconnectSocialAccount x x-org-1");
});

test("社交账号: an entity's account on a platform not yet read says it is loading; only a read platform calls it unbound", async () => {
  const { box } = await draw({
    sub: "social",
    services: [...data.SERVICES, "social"],
    socialAccounts: [],
    socialRead: ["bsky"],
    socialEntities: [
      {
        key: "e-archive",
        name: "Archive",
        since: data.NOW,
        accounts: [
          { platform: "x", account: "x-org-1" },
          { platform: "bsky", account: "did:plc:zuchiangmai" },
        ],
        by: data.ADA,
        at: data.NOW,
        pending: false,
      },
    ],
  });
  const row = box.querySelector('[data-social-matrix] tr[data-entity="e-archive"]') as HTMLElement;
  const cells = [...row.querySelectorAll("td")].map((c) => c.textContent);
  expect(cells[0]).toBe("正在加载…");
  expect(cells[4]).toBe("已不在本城");
  const grants = box.querySelector('[data-entity-grant="e-archive"]') as HTMLElement;
  expect(grants.querySelector('[data-account-grant="x:x-org-1"]')?.textContent).toContain("正在加载…");
  expect(grants.querySelector('[data-account-grant="bsky:did:plc:zuchiangmai"]')?.textContent).toContain("已不在本城");
});

test("binding Instagram says it goes through Facebook, and to which Page and account, when Facebook's keys are the ones in use", async () => {
  const key = (name: string, set: boolean) => ({ name, set, from: set ? ("city" as const) : ("" as const) });
  const insOwn = (own: boolean) => [key("configId", false), key("appId", own), key("appSecret", own)];
  const fb = [key("appId", true), key("appSecret", true)];
  for (const [own, facebook] of [
    [false, true],
    [true, false],
  ] as const) {
    const { box } = await draw({ sub: "social", services: [...data.SERVICES, "social"], apps: { ins: insOwn(own), fb } });
    await click(box.querySelector("[data-social-add]"));
    const openSheet = await sheet();
    await click(openSheet.querySelector('[data-pl="ins"]'));
    const said = openSheet.textContent ?? "";
    expect(said.includes("选择主页及其 Instagram 账号")).toBe(facebook);
    expect(said.includes("在当前浏览器跳转到 Instagram 官方页面授权")).toBe(!facebook);
    await click(openSheet.querySelector(".ui-sheet-close"));
  }
});

test("外部通道 no longer lists the city's social accounts", async () => {
  const { box } = await draw({
    sub: "channels",
    services: [...data.SERVICES, "social"],
    socialAccounts: [{ platform: "x", id: "x-org-1", handle: "zuchiangmai", name: "ZuChiangMai Official", broken: false }],
  });
  expect(box.querySelector(".em-head h2")?.textContent).toBe("外部通道");
  expect(box.querySelector("[data-social-account]")).toBeNull();
  expect(box.textContent).not.toContain("@zuchiangmai");
});

test("居民列表 includes associated visitors, opens visitor detail with garden revocation, and deep-links quota people", async () => {
  const GUEST = "did:zu:hblpxlg6tulswmv624zrestl";
  const { box, asked, went } = await draw({
    sub: `${data.CITY}/people`,
    visitors: [{ id: GUEST, handle: "lye", garden: true, services: ["garden"], at: data.NOW }],
  });
  expect(box.textContent).toContain("@lye");
  const visitorChip = button(box, ".em-chip", "访客");
  expect(visitorChip?.textContent).toContain("2");
  await click(visitorChip);
  expect(box.querySelectorAll(".em-tbody .em-tr")).toHaveLength(2);

  await unmount();
  const detail = await draw({
    sub: `${data.CITY}/people/${encodeURIComponent(GUEST)}`,
    visitors: [{ id: GUEST, handle: "lye", garden: true, services: ["garden"], at: data.NOW }],
  });
  expect(detail.box.querySelector(".em-detail")?.textContent).toContain("访客（非居民）");
  await click(button(detail.box, ".em-detail .em-b", "下架花园"));
  const openSheet = await sheet();
  await click(openSheet.querySelector("[data-yes]"));
  expect(detail.asked.some((entry) => entry.startsWith(`revokeGarden ${GUEST}`))).toBe(true);
  await click(button(detail.box, ".em-detail .em-b", "在 who 中管理"));
  expect(detail.went).toContain(`/who/${encodeURIComponent(GUEST)}`);

  await unmount();
  const quotaView = await draw({
    sub: `${data.CITY}/quota/people/${encodeURIComponent("did:zu:k3x9visitor7qa")}`,
  });
  expect(quotaView.asked).toContain("readQuotaPerson did:zu:k3x9visitor7qa");
  const qVisitorChip = button(quotaView.box, ".em-chip", "访客");
  expect(qVisitorChip).toBeDefined();
  await click(qVisitorChip);
  expect(quotaView.box.querySelectorAll(".em-qpeople li")).toHaveLength(1);
  expect(asked).toEqual([]);
  expect(went).toEqual([]);
});

test("open did:seat:<cid> appears in Appoint/Nominate/SocialGrant pickers and is excluded from coordinator quorum", async () => {
  const SEAT = seatDid("bafyreibbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
  const seatCity = () => {
    const c = data.city();
    return {
      ...c,
      members: new Set([...c.members, SEAT]),
      coords: new Set([...c.coords, SEAT]),
    };
  };

  const council = await draw({
    sub: `${data.CITY}/council`,
    city: seatCity,
  });
  expect(council.box.querySelector(".em-head .em-sub")?.textContent).toBe("2 位协调者 · 新提议需 2 票");

  await unmount();
  const removeView = await draw({
    sub: `${data.CITY}/people/${encodeURIComponent(data.EVE)}`,
    city: seatCity,
  });
  await click(button(removeView.box, ".em-actions button", "移出本城"));
  const removeSheet = await sheet();
  expect(removeSheet.textContent).toContain("需 2 / 2 位协调者同意");

  await unmount();
  const nonCoordSeatCity = () => {
    const c = data.city();
    return {
      ...c,
      members: new Set([...c.members, SEAT]),
    };
  };
  const handles = { ...data.HANDLES, [SEAT]: "dr-lye" };

  const grantsView = await draw({
    sub: `${data.CITY}/grants`,
    city: nonCoordSeatCity,
    over: {
      useNames: hookOf({
        of: (did: string) => (did === SEAT ? "@dr-lye" : data.nameOf(did)),
        handle: (did: string) => handles[did],
      }),
    },
  });
  await click(button(grantsView.box, ".em-grant button", "任命策展人"));
  expect((await sheet()).querySelector(`[data-who="${SEAT}"]`)).not.toBeNull();

  await unmount();
  const coordsView = await draw({
    sub: `${data.CITY}/coords`,
    city: nonCoordSeatCity,
  });
  await click(button(coordsView.box, ".em-head button", "提名协调者"));
  expect((await sheet()).querySelector(`[data-who="${SEAT}"]`)).not.toBeNull();

  await unmount();
  const socialView = await draw({
    sub: `${data.CITY}/social`,
    city: nonCoordSeatCity,
    services: [...data.SERVICES, "social"],
    socialAccounts: [{ platform: "x", id: "x-org-1", handle: "zuchiangmai", name: "ZuChiangMai", broken: false }],
  });
  await click(socialView.box.querySelector('[data-social-account="x:x-org-1"]'));
  await click((await sheet()).querySelector('[data-social-grant="x:x-org-1"]'));
  expect((await sheet()).querySelector(`[data-member="${SEAT}"]`)).not.toBeNull();
});

test("sticky desktop detail pane scrolls independently within em-scroll and resets scroll position when switching people", async () => {
  const css = readFileSync(join(import.meta.dirname, "../src/client/embassy.css"), "utf8");
  const desktopAppBlock = css.match(/@container\s+app\s*\(min-width:\s*720px\)\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
  const desktopSplitBlock = css.match(/@container\s+emmain\s*\(min-width:\s*740px\)\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
  expect(desktopAppBlock).toMatch(/\.em-scroll\s*\{[^}]*container-type:\s*size\b/);
  expect(desktopSplitBlock).toMatch(/\.em-detail\s*\{[^}]*position:\s*sticky\b/);
  expect(desktopSplitBlock).toMatch(/\.em-detail\s*\{[^}]*max-height:\s*100cqb\b/);
  expect(desktopSplitBlock).toMatch(/\.em-detail\s*\{[^}]*overflow-y:\s*auto\b/);
  expect(desktopSplitBlock).toMatch(/\.em-detail\s*>\s*\*\s*\{[^}]*flex-shrink:\s*0\b/);

  const quotaView = await draw({ sub: `${data.CITY}/quota/people` });
  const rows = [...quotaView.box.querySelectorAll<HTMLButtonElement>(".em-qpeople button")];
  expect(rows.length).toBeGreaterThanOrEqual(2);
  await click(rows[0] ?? null);
  const firstDetail = quotaView.box.querySelector<HTMLElement>(".em-detail");
  expect(firstDetail).not.toBeNull();
  if (firstDetail) firstDetail.scrollTop = 240;
  await click(rows[1] ?? null);
  const secondDetail = quotaView.box.querySelector<HTMLElement>(".em-detail");
  expect(secondDetail?.scrollTop).toBe(0);
});
