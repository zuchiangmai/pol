// @vitest-environment happy-dom
//
// 设置's 服务 as the device draws it into hall.section: its row in the side
// list says whether anything is missing; the pane lists each service with
// its source, then each source on its own card with the keys it may use. A
// secret is never shown, only whether it is set and where it may go.

import type { ServicesApi, SourceCard, SourceKey } from "@pol/app-kit/views/services";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { standInOs } from "../../src/testing.ts";
import { views } from "../../src/views/services/index.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

function fakeApi(): ServicesApi & { readonly calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    list: () => [
      { name: "ai", sources: [city, own], active: "city", chosen: undefined },
      { name: "stt", sources: [], active: undefined, chosen: undefined },
    ],
    choose: (service, source) => void calls.push(`choose ${service} ${source ?? "auto"}`),
    cards: (): SourceCard[] => [
      { source: city, services: ["ai"], keys: [] },
      { source: own, services: ["ai"], keys: [secret] },
    ],
    loose: () => [loose],
    setKey: (key, value) => void calls.push(`set ${key} ${value}`),
    importEnv: (text) => {
      calls.push(`import ${text}`);
      return 2;
    },
    watch: () => () => {},
  };
}

async function draw(api: ServicesApi, owner: Record<string, string>): Promise<HTMLElement> {
  const View = await views["services.section"]?.load();
  if (!View) throw new Error("no services view");
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  roots.push(root);
  const os = standInOs({ city: { now: () => ({ name: "zutest" }) as never } });
  act(() => root.render(<View os={os} api={api as never} sub="" renderSlot={(() => null) as never} {...owner} />));
  return box;
}

const setValue = (input: HTMLInputElement | HTMLTextAreaElement, value: string): void => {
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
};

test("its row in the side list says how many services have no source", async () => {
  const box = await draw(fakeApi(), { section: "data", place: "nav", home: "/settings/hall" });
  const row = box.querySelector("a.hl-item") as HTMLAnchorElement;
  expect(row.getAttribute("href")).toBe("/settings/hall/services");
  expect(row.textContent).toContain("服务");
  expect(row.querySelector(".hl-peek")?.textContent).toBe("1 项不可用");
  expect(row.classList.contains("on")).toBe(false);
});

test("each service shows its source and can be pointed at another; one with none says so", async () => {
  const api = fakeApi();
  const box = await draw(api, { section: "services", place: "pane", home: "/settings/hall" });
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
  expect(api.calls).toEqual(["choose ai ai-own"]);
});

test("each source has its card with its keys; a secret says only whether it is set and where it may go", async () => {
  const api = fakeApi();
  const box = await draw(api, { section: "services", place: "pane", home: "/settings/hall" });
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
  expect(api.calls).toEqual(["set OWN_AI_KEY sk-test"]);
});

test("importing a .env sits under ⋯ and says how many variables it took", async () => {
  const api = fakeApi();
  const box = await draw(api, { section: "services", place: "pane", home: "/settings/hall" });
  expect(box.querySelector(".sv-import")).toBeNull();
  act(() => (box.querySelector(".sv-more") as HTMLElement).click());
  act(() => setValue(box.querySelector(".sv-import textarea") as HTMLTextAreaElement, "A=1\nB=2"));
  act(() => (box.querySelector(".sv-import .btn") as HTMLElement).click());
  expect(api.calls).toEqual(["import A=1\nB=2"]);
  expect(box.querySelector(".sv-import .meta")?.textContent).toBe("导入了 2 个变量");
});
