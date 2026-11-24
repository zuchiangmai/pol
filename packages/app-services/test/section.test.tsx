// @vitest-environment happy-dom
//
// 设置's 服务 section, given the table as a source and its actions: its row in
// the side list says whether anything is missing; the section lists each
// service with its source, then each source on its own card with the keys it
// may use. A secret is never shown, only whether it is set and where it may
// go. A change to the table is drawn as it comes, with no action of the
// section's own.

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
    { name: "stt", sources: [], active: undefined, chosen: undefined },
  ],
  cards: [
    { source: city, services: ["ai"], keys: [] },
    { source: own, services: ["ai"], keys: [secret] },
  ],
  loose: [loose],
};

interface Drawn {
  readonly box: HTMLElement;
  readonly calls: string[];
}

function draw(owner: { section: string; place: string; home?: string }, table = cell(TABLE)): Drawn {
  const calls: string[] = [];
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  roots.push(root);
  const kit = standardKit({ useCity: hookOf({ did: "did:zu:zutest", name: "zutest", loaded: true, resident: true, roles: [] }) });
  act(() =>
    root.render(
      <ServicesSection
        {...kit}
        {...owner}
        useServices={hookOf(table)}
        choose={async (service, source) => void calls.push(`choose ${service} ${source ?? "auto"}`)}
        setKey={async (key, value) => void calls.push(`set ${key} ${value}`)}
        importEnv={async (text) => {
          calls.push(`import ${text}`);
          return 2;
        }}
        t={domain("pol-services")}
      />,
    ),
  );
  return { box, calls };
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
  act(() => table.set({ ...TABLE, rows: [TABLE.rows[0] as Services["rows"][number], stt] }));
  expect(box.querySelector(".hl-peek")?.textContent).toBe("一切正常");
});

test("in the section shown it is the row that is on; elsewhere in 设置 the section draws nothing", () => {
  expect(draw({ section: "services", place: "nav" }).box.querySelector("a.hl-item.on")?.getAttribute("aria-current")).toBe("page");
  expect(draw({ section: "data", place: "pane" }).box.innerHTML).toBe("");
});

test("each service shows its source and can be pointed at another; one with none says so", () => {
  const { box, calls } = draw(PANE);
  expect(box.querySelector(".sv-lead")?.textContent).toBe("为应用选择服务来源。未选择的，使用 zutest 的。");
  const rows = [...box.querySelectorAll(".sv-row")];
  expect(rows.map((r) => r.querySelector("b")?.textContent)).toEqual(["AI", "语音转写"]);
  expect(rows[1]?.querySelector(".sv-bad")?.textContent).toBe("没有来源，用到它的应用用不了");
  const pick = rows[0]?.querySelector("select") as HTMLSelectElement;
  expect([...pick.options].map((o) => o.textContent)).toEqual(["自动（zutest）", "zutest", "自己的 AI"]);
  expect(box.textContent).not.toContain("127.0.0.1");
  act(() => {
    pick.value = "ai-own";
    pick.dispatchEvent(new Event("change", { bubbles: true }));
  });
  act(() => {
    pick.value = "";
    pick.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(calls).toEqual(["choose ai ai-own", "choose ai auto"]);
});

test("each source has its card with its keys; a secret says only whether it is set and where it may go", async () => {
  const { box, calls } = draw(PANE);
  const cards = [...box.querySelectorAll(".sv-card")];
  expect(cards.map((c) => c.querySelector("header b")?.textContent)).toEqual(["zutest", "自己的 AI", "其他密钥"]);
  const key = cards[1]?.querySelector(".sv-key") as HTMLElement;
  expect(key.textContent).toContain("OWN_AI_KEY");
  expect(key.textContent).toContain("未设置");
  expect(key.querySelector(".sv-where")?.textContent).toBe("只发往 api.example.com");
  expect(cards[2]?.textContent).toContain("abc");

  act(() => (key.querySelector("button") as HTMLElement).click());
  const field = cards[1]?.querySelector("input") as HTMLInputElement;
  expect(field.type).toBe("password");
  act(() => setValue(field, "sk-test"));
  const form = cards[1]?.querySelector("form") as HTMLFormElement;
  await act(async () => form.requestSubmit());
  expect(calls).toEqual(["set OWN_AI_KEY sk-test"]);
  // Saved, the key is shown again as it was, its value not.
  expect(cards[1]?.querySelector("form")).toBeNull();
  expect(box.textContent).not.toContain("sk-test");
});

test("importing a .env sits under ⋯ and says how many variables it took", async () => {
  const { box, calls } = draw(PANE);
  expect(box.querySelector(".sv-import")).toBeNull();
  act(() => (box.querySelector(".sv-more") as HTMLElement).click());
  act(() => setValue(box.querySelector(".sv-import textarea") as HTMLTextAreaElement, "A=1\nB=2"));
  await act(async () => (box.querySelector(".sv-import .btn") as HTMLElement).click());
  expect(calls).toEqual(["import A=1\nB=2"]);
  expect(box.querySelector(".sv-import .meta")?.textContent).toBe("导入了 2 个变量");
  expect((box.querySelector(".sv-import textarea") as HTMLTextAreaElement).value).toBe("");
});
