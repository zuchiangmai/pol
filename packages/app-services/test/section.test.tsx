// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import { domain } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { Services, SourceKey } from "../src/model.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { ServicesSection } = await import("../src/client/section.tsx");

const roots: Root[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.replaceChildren();
});

const city = { id: "city", label: "127.0.0.1:8993", kind: "city" as const };
const own = { id: "ai-own", label: "自己的 AI", kind: "app" as const };
const secret: SourceKey = { name: "OWN_AI_KEY", secret: true, value: undefined, set: false, hosts: ["api.example.com"] };
const loose: SourceKey = { name: "OLD_TOKEN", secret: false, value: "abc", set: true, hosts: [] };

const TABLE: Services = {
  rows: [
    { name: "ai", sources: [city, own], active: "city", chosen: undefined },
    { name: "link", sources: [city], active: "city", chosen: undefined },
    { name: "stt", sources: [], active: undefined, chosen: undefined },
  ],
  cards: [
    { source: city, services: ["ai", "link"], keys: [] },
    { source: own, services: ["ai"], keys: [secret] },
  ],
  loose: [loose],
};

interface Drawn {
  readonly box: HTMLElement;
  readonly calls: string[];
  readonly toasts: string[];
}

function draw(owner: { section: string; place: string; home?: string }, table = cell(TABLE), importReturn = 2): Drawn {
  const calls: string[] = [];
  const toasts: string[] = [];
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  roots.push(root);
  const kit = standardKit({
    useCity: hookOf({ did: "did:zu:zutest", name: "zutest", loaded: true, resident: true, roles: [] }),
    toast: (msg) => void toasts.push(msg),
  });
  act(() =>
    root.render(
      <ServicesSection
        {...kit}
        {...owner}
        useServices={hookOf(table)}
        choose={async (service, source) => void calls.push(`choose ${service} ${source ?? "auto"}`)}
        setKey={async (key, value) => void calls.push(`set ${key} ${value}`)}
        deleteKey={async (key) => void calls.push(`delete ${key}`)}
        importEnv={async (text) => {
          calls.push(`import ${text}`);
          return importReturn;
        }}
        t={domain("pol-services")}
      />,
    ),
  );
  return { box, calls, toasts };
}

const setValue = (input: HTMLInputElement | HTMLTextAreaElement, value: string): void => {
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
};

const PANE = { section: "services", place: "pane", home: "/settings/hall" };

test("a personal AI bill separates pending money and opens only the selected task within the billing month", async () => {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  roots.push(root);
  const rows = [...TABLE.rows, { name: "quota", sources: [city], active: "city", chosen: undefined }];
  const kit = standardKit({
    useMe: hookOf({ did: "did:zu:resident" }),
    useCity: hookOf({ did: "did:zu:city", name: "Zuzalu", loaded: true, resident: true, roles: [] }),
  });
  const waiting = {
    at: Date.UTC(2000, 1, 29, 23, 59),
    service: "agent",
    task: "article-1",
    step: "1",
    purpose: "write",
    failed: false,
    estimated: false,
  };
  const imported = {
    at: Date.UTC(2000, 1, 29, 23, 59),
    service: "zutalk",
    task: "",
    step: "",
    reason: "migration",
    estimated: false,
    failed: false,
  };
  const queries: object[] = [];
  await act(async () => {
    root.render(
      <ServicesSection
        {...kit}
        {...PANE}
        useServices={hookOf({ ...TABLE, rows })}
        choose={async () => {}}
        setKey={async () => {}}
        deleteKey={async () => {}}
        importEnv={async () => 0}
        t={domain("pol-services")}
        aiUsage={async (input) => {
          queries.push(input);
          return {
            now: 1,
            renews: 2,
            month: input.month ?? 24_001,
            monthSpent: 160_000,
            ...(input.task ? { taskTotal: { spent: 212_345, held: 0, pending: 0, unresolved: 1, attempts: 4 } } : {}),
            balance: { spent: 160_000, limit: 1_000_000, available: 440_000, held: 200_000, pending: 200_000, cityFull: true },
            groups: [
              {
                key: input.group === "task" ? "article-1" : "zutalk",
                spent: 160_000,
                attempts: 4,
                pending: 200_000,
                held: 200_000,
                failed: 20_000,
              },
            ],
            entries:
              input.group === "detail"
                ? [
                    {
                      id: "one",
                      at: Date.UTC(2000, 1, 29, 23, 59),
                      service: "agent",
                      task: "article-1",
                      taskRef: "abc123def456",
                      bot: "content",
                      requestBytes: 850,
                      messageBytes: 231,
                      resultBytes: 18,
                      imageBytes: 5,
                      definitionBytes: 92,
                      step: "draft",
                      purpose: "write",
                      state: "settled",
                      cost: 31,
                      ceiling: 60,
                      failed: false,
                      estimated: false,
                    },
                    { ...waiting, id: "free", state: "void", ceiling: 500, cost: 0, failed: true },
                    { ...waiting, id: "missing", state: "pending", ceiling: 0 },
                    ...(!input.task
                      ? [
                          { ...imported, id: "old", purpose: "transcription", state: "pending", ceiling: 100_800, units: 3600 },
                          { ...imported, id: "unknown", purpose: "live", state: "pending", ceiling: 0, units: 60 },
                          { ...imported, id: "translation", purpose: "ai", state: "settled", ceiling: 550, cost: 550, units: 12 },
                        ]
                      : []),
                  ]
                : input.group === "service"
                  ? [{ ...imported, id: "old", purpose: "transcription", state: "pending", ceiling: 100_800, units: 3600 }]
                  : [],
          };
        }}
      />,
    );
  });
  const pane = box.querySelector(".sv-ai-usage");
  expect(pane?.textContent).toContain("0.44");
  expect(pane?.textContent).toContain(
    domain("pol-services")("Unconfirmed amounts count toward this month’s budget but are excluded from spending. No action needed."),
  );
  expect(pane?.querySelector('[role="status"]')).not.toBeNull();
  expect(pane?.textContent).toContain("0.20");
  const firstPage = pane?.querySelector(".sv-ai-items")?.textContent;
  expect(firstPage).toContain("0.1008");
  expect(firstPage).toContain("0.0992");
  expect(firstPage).toContain(domain("pol-services")("{h} hr {m} min {s} sec", { h: 1, m: 0, s: 0 }));
  expect(queries).toHaveLength(1);
  const pick = pane?.querySelector("select");
  if (!pick) throw new Error("No AI breakdown");
  await act(async () => {
    pick.value = "task";
    pick.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const task = pane?.querySelector<HTMLButtonElement>("[data-usage-task]");
  if (!task) throw new Error("No task charge");
  await act(async () => task.click());
  expect(queries.at(-1)).toMatchObject({ group: "detail", task: "article-1", month: 24_001 });
  expect(pane?.textContent).toContain("0.000031");
  expect(pane?.textContent).toContain("abc123def456");
  const t = domain("pol-services");
  const summaries = pane?.querySelectorAll(".sv-ai-items > li > details > summary");
  expect(summaries?.[1]?.textContent).toContain(t("No Charge"));
  expect(summaries?.[2]?.textContent).toContain(t("Amount unknown"));
  expect(summaries?.[2]?.textContent).not.toContain("$0.00");
  expect(summaries).toHaveLength(3);
  expect(pane?.textContent).toContain("content");
  expect(pane?.textContent).toContain("850");
  expect(pane?.textContent).toContain("18");
  expect(pick.querySelector('option[value="bot"]')).not.toBeNull();
  expect(pane?.textContent).toContain("0.212345");
  expect(pane?.querySelector(".sv-ai-month")?.textContent).toContain("UTC");
  expect(pane?.querySelector(".sv-ai-items summary")?.textContent).toContain("29");
  const refresh = pane?.querySelector<HTMLButtonElement>(".sv-ai-head button");
  if (!refresh) throw new Error("No refresh");
  await act(async () => refresh.click());
  expect(queries.at(-1)).toEqual({ group: "detail", task: "article-1", month: 24_001 });
  const previous = pane?.querySelector<HTMLButtonElement>(".sv-ai-month button");
  if (!previous) throw new Error("No previous month");
  await act(async () => previous.click());
  expect(queries.at(-1)).toEqual({ group: "detail", task: "article-1", month: 24_000 });
  expect(pane?.textContent).toContain("0.212345");
  const breakdown = pane?.querySelector("select");
  if (!breakdown) throw new Error("No monthly breakdown");
  await act(async () => {
    breakdown.value = "detail";
    breakdown.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(queries.at(-1)).toEqual({ group: "detail", month: 24_000 });
  const entries = pane?.querySelectorAll(".sv-ai-items > li > details");
  const heading = entries?.[3]?.querySelector("summary")?.textContent;
  expect(heading).toContain(t("Imported Usage"));
  expect(heading).not.toContain("23:59");
  expect(heading).toContain("ZuTalk");
  const note = t("This earlier amount is unconfirmed and excluded from spending.");
  expect(entries?.[3]?.textContent).toContain(note);
  expect(entries?.[4]?.textContent).toContain(t("Amount unknown"));
  expect(entries?.[4]?.textContent).not.toContain(note);
  expect(entries?.[5]?.textContent).toContain(t("Requests · {n}", { n: 12 }));
});

test("its row in the side list says how many services have no source, and follows the table", () => {
  const table = cell(TABLE);
  const { box } = draw({ section: "data", place: "nav", home: "/settings/hall" }, table);
  const row = box.querySelector("a.hl-item") as HTMLAnchorElement;
  expect(row.getAttribute("href")).toBe("/settings/hall/services");
  expect(row.textContent).toContain("服务");
  expect(row.querySelector(".hl-peek")?.textContent).toBe("1 项不可用");
  expect(row.classList.contains("on")).toBe(false);
  const stt = { name: "stt", sources: [own], active: "ai-own", chosen: undefined };
  act(() => table.set({ ...TABLE, rows: [TABLE.rows[0] as Services["rows"][number], TABLE.rows[1] as Services["rows"][number], stt] }));
  expect(box.querySelector(".hl-peek")?.textContent).toBe("一切正常");
});

test("in the section shown it is the row that is on; elsewhere in 设置 the section draws nothing", () => {
  expect(draw({ section: "services", place: "nav" }).box.querySelector("a.hl-item.on")?.getAttribute("aria-current")).toBe("page");
  expect(draw({ section: "data", place: "pane" }).box.innerHTML).toBe("");
});

test("summary card and service rows show a Select only when switchable, quiet text for single source, and badge when unavailable", () => {
  const { box } = draw(PANE);
  expect(box.querySelector(".sv-summary")?.textContent).toContain("2 项可用，1 项不可用");
  const rows = [...box.querySelectorAll(".sv-row")];
  expect(rows.map((r) => r.querySelector("b")?.textContent)).toEqual(["语音转写", "AI", "链接预览"]);
  expect(rows[0]?.querySelector(".sv-status.bad")?.textContent).toBe("不可用");
  expect(rows[0]?.querySelector(".sv-pick")).toBeNull();
  expect(rows[1]?.querySelector(".sv-pick")?.textContent).toBe("zutest");
  expect(rows[2]?.querySelector(".sv-source")?.textContent).toBe("zutest");
  expect(rows[2]?.querySelector(".sv-pick")).toBeNull();
  expect(box.textContent).not.toContain("127.0.0.1");
});

test("city-only source card with no keys is hidden; local/app cards and loose keys open a Sheet to edit or delete", async () => {
  const { box, calls, toasts } = draw(PANE);
  const cards = [...box.querySelectorAll(".sv-card")];
  expect(cards.map((c) => c.querySelector(".sv-card-title b")?.textContent)).toEqual(["自己的 AI", "未使用的密钥"]);

  const secretRow = cards[0]?.querySelector(".sv-key") as HTMLButtonElement;
  expect(secretRow.textContent).toContain("OWN_AI_KEY");
  expect(secretRow.textContent).toContain("未设置");
  expect(secretRow.querySelector(".sv-where")?.textContent).toBe("只发往 api.example.com");
  expect(cards[1]?.textContent).toContain("abc");

  act(() => secretRow.click());
  const sheet = document.querySelector(".ui-sheet") as HTMLElement;
  expect(sheet.querySelector(".ui-sheet-title")?.textContent).toBe("OWN_AI_KEY");
  const input = sheet.querySelector("input") as HTMLInputElement;
  expect(input.type).toBe("password");
  act(() => setValue(input, "sk-test"));
  const form = sheet.querySelector("form") as HTMLFormElement;
  await act(async () => form.requestSubmit());
  expect(calls).toEqual(["set OWN_AI_KEY sk-test"]);
  expect(toasts).toEqual(["已更新 OWN_AI_KEY"]);
  expect(document.querySelector(".ui-sheet")).toBeNull();
  expect(box.textContent).not.toContain("sk-test");

  const looseRow = cards[1]?.querySelector(".sv-key") as HTMLButtonElement;
  act(() => looseRow.click());
  const sheet2 = document.querySelector(".ui-sheet") as HTMLElement;
  const delBtn = sheet2.querySelector('button[data-variant="danger"]') as HTMLButtonElement;
  expect(delBtn.textContent).toBe("删除");
  act(() => delBtn.click());
  expect(delBtn.textContent).toBe("再点一次确认删除");
  expect(calls).toEqual(["set OWN_AI_KEY sk-test"]);
  await act(async () => delBtn.click());
  expect(calls).toEqual(["set OWN_AI_KEY sk-test", "delete OLD_TOKEN"]);
  expect(toasts).toEqual(["已更新 OWN_AI_KEY", "已删除 OLD_TOKEN"]);
  expect(document.querySelector(".ui-sheet")).toBeNull();
});

test("dedicated .env import row opens a Sheet, validates empty parse, and reports imported count", async () => {
  const { box, calls, toasts } = draw(PANE);
  expect(document.querySelector(".ui-sheet")).toBeNull();
  act(() => (box.querySelector(".sv-action") as HTMLButtonElement).click());
  const sheet = document.querySelector(".ui-sheet") as HTMLElement;
  expect(sheet.querySelector(".ui-sheet-title")?.textContent).toBe("导入环境变量");
  const textarea = sheet.querySelector("textarea") as HTMLTextAreaElement;
  act(() => setValue(textarea, "A=1\nB=2"));
  const submit = sheet.querySelector('button[data-variant="primary"]') as HTMLButtonElement;
  await act(async () => submit.click());
  expect(calls).toEqual(["import A=1\nB=2"]);
  expect(toasts).toEqual(["导入了 2 个变量"]);
  expect(document.querySelector(".ui-sheet")).toBeNull();
});

test("importing text with zero valid variables keeps the Sheet open with an inline error", async () => {
  const { box, calls } = draw(PANE, cell(TABLE), 0);
  act(() => (box.querySelector(".sv-action") as HTMLButtonElement).click());
  const sheet = document.querySelector(".ui-sheet") as HTMLElement;
  act(() => setValue(sheet.querySelector("textarea") as HTMLTextAreaElement, "# comment only"));
  await act(async () => (sheet.querySelector('button[data-variant="primary"]') as HTMLButtonElement).click());
  expect(calls).toEqual(["import # comment only"]);
  expect(document.querySelector(".ui-sheet .ui-sheet-error")?.textContent).toBe("没有识别到有效的环境变量，请按 KEY=VALUE 格式填写");
});

test("personal AI BYOK sheet saves device-local endpoint and shows domain badges", async () => {
  const calls: string[] = [];
  const table = cell(TABLE);
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  roots.push(root);
  const kit = standardKit({
    useCity: hookOf({ did: "did:zu:zutest", name: "zutest", loaded: true, resident: true, roles: [] }),
    toast: () => {},
  });
  act(() =>
    root.render(
      <ServicesSection
        {...kit}
        {...PANE}
        useServices={hookOf(table)}
        choose={async () => {}}
        setKey={async () => {}}
        deleteKey={async () => {}}
        importEnv={async () => 0}
        configurePersonalAi={async (input) => void calls.push(JSON.stringify(input))}
        clearPersonalAi={async () => void calls.push("clear")}
        t={domain("pol-services")}
      />,
    ),
  );
  expect([...box.querySelectorAll(".sv-cat-pill")].map((n) => n.textContent)).toEqual(["语音与音频", "AI 与推理", "搜索与网页"]);
  act(() => (box.querySelector("[data-personal-ai]") as HTMLButtonElement).click());
  const sheet = document.querySelector(".ui-sheet") as HTMLElement;
  expect(sheet.querySelector(".ui-sheet-title")?.textContent).toBe("个人或本机 AI 来源");
  const form = sheet.querySelector("form") as HTMLFormElement;
  await act(async () => form.requestSubmit());
  expect(calls).toHaveLength(1);
  expect(calls[0]).toContain("http://127.0.0.1:11434/v1");
  const personalAi = { label: "Device sample", model: "test-model", baseUrl: "https://provider.invalid/v1", hasKey: true };
  act(() => table.set({ ...TABLE, personalAi }));
  act(() => (box.querySelector("[data-personal-ai]") as HTMLButtonElement).click());
  const values = () => [...document.querySelectorAll<HTMLInputElement>(".sv-byok-form input")].map((input) => input.value);
  expect(values().slice(0, 4)).toEqual([personalAi.label, personalAi.baseUrl, personalAi.model, ""]);
  act(() => table.set(TABLE));
  expect(values()).not.toContain(personalAi.baseUrl);
});
