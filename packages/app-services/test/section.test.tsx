// @vitest-environment happy-dom
//
// 设置's 服务 section, given the table as a source and its actions: its row in
// the side list says whether anything is missing; the section summarizes overall
// readiness, shows each service with a @pol/ui-kit Select only when there are
// multiple sources to choose from, hides the redundant city-only source card,
// opens a Sheet to edit or delete any key, and offers a dedicated row to import
// .env variables via a Sheet.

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

// The city's host as the kernel labels it: its address. The page says the city's name instead.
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

test("its row in the side list says how many services have no source, and follows the table", () => {
  const table = cell(TABLE);
  const { box } = draw({ section: "data", place: "nav", home: "/settings/hall" }, table);
  const row = box.querySelector("a.hl-item") as HTMLAnchorElement;
  expect(row.getAttribute("href")).toBe("/settings/hall/services");
  expect(row.textContent).toContain("服务");
  expect(row.querySelector(".hl-peek")?.textContent).toBe("1 项不可用");
  expect(row.classList.contains("on")).toBe(false);
  // 语音转写 gets a source: the row says so with no action of its own.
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
  // Unavailable service sorts first, followed by AI and 链接预览.
  const rows = [...box.querySelectorAll(".sv-row")];
  expect(rows.map((r) => r.querySelector("b")?.textContent)).toEqual(["语音转写", "AI", "链接预览"]);
  // Unavailable row has badge, no select.
  expect(rows[0]?.querySelector(".sv-status.bad")?.textContent).toBe("不可用");
  expect(rows[0]?.querySelector(".sv-pick")).toBeNull();
  // Multi-source row uses @pol/ui-kit Select trigger showing the city's name, never its address.
  expect(rows[1]?.querySelector(".sv-pick")?.textContent).toBe("zutest");
  // Single-source row shows quiet text with no select.
  expect(rows[2]?.querySelector(".sv-source")?.textContent).toBe("zutest");
  expect(rows[2]?.querySelector(".sv-pick")).toBeNull();
  expect(box.textContent).not.toContain("127.0.0.1");
});

test("city-only source card with no keys is hidden; local/app cards and loose keys open a Sheet to edit or delete", async () => {
  const { box, calls, toasts } = draw(PANE);
  const cards = [...box.querySelectorAll(".sv-card")];
  // Only 自己的 AI and 未使用的密钥 are shown; the keyless city card is omitted.
  expect(cards.map((c) => c.querySelector(".sv-card-title b")?.textContent)).toEqual(["自己的 AI", "未使用的密钥"]);

  const secretRow = cards[0]?.querySelector(".sv-key") as HTMLButtonElement;
  expect(secretRow.textContent).toContain("OWN_AI_KEY");
  expect(secretRow.textContent).toContain("未设置");
  expect(secretRow.querySelector(".sv-where")?.textContent).toBe("只发往 api.example.com");
  expect(cards[1]?.textContent).toContain("abc");

  // Open KeySheet and save a new secret value.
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

  // Open KeySheet on loose key and delete with two-step confirmation.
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
