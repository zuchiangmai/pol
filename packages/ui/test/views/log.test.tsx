// @vitest-environment happy-dom
//
// 日志's page as the device draws it: V0.2's view, given what packages/app-log
// hands over, lists every record newest first, filters by type, opens one,
// marks the ones not sent or refused, and its actions reach the api.

import type { LogApi, LogRecord } from "@pol/app-kit/views/log";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { standInOs } from "../../src/testing.ts";
import { views } from "../../src/views/log/index.ts";

// The tests read V0.2's source words: the person here writes Simplified Chinese.
vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.replaceChildren();
});

const settle = async (): Promise<void> => {
  await act(async () => {
    for (let i = 0; i < 3; i++) await new Promise<void>((resolve) => setTimeout(resolve, 20));
  });
};

const ME = "did:zu:me";
const T = 1794528000000;
const cid = (n: number): string => `bafyreid${"a".repeat(40)}${String.fromCharCode(97 + n).repeat(8)}`;
const rec = (n: number, type: string, over: Partial<LogRecord> = {}): LogRecord => ({
  id: cid(n),
  type,
  key: `k${n}`,
  by: ME,
  to: undefined,
  at: T + n * 60_000,
  prev: [],
  removal: false,
  pending: false,
  refused: undefined,
  ...over,
});

const RECORDS = [
  rec(0, "note/text"),
  rec(1, "notice/post", { by: "did:zu:other" }),
  rec(2, "note/text", { prev: [cid(0)], pending: true }),
  rec(3, "notice/post", { refused: "deny" }),
];

function fakeApi(records = RECORDS): LogApi & { readonly calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    me: () => ME,
    kept: { type: "", limit: 200, list: 0, frame: 0 },
    list: () => records,
    get: (id) => records.find((r) => r.id === id),
    json: (id) => ({ cid: id, header: { type: records.find((r) => r.id === id)?.type } }),
    stats: () => ({ authors: 2, mine: 3, pending: 1, refused: 1 }),
    // 布告栏 signs notice/*, 录制 tape/*; nothing here signs note/*.
    signer: (type) =>
      type.startsWith("notice/") ? { title: "布告栏", name: "bulletin" } : type.startsWith("tape/") ? { title: "录制", name: "tape" } : undefined,
    check: async () => {
      calls.push("check");
      return { passed: 3, failed: [{ id: cid(3), type: "notice/post", why: "签名对不上。" }], unchecked: 0 };
    },
    exportText: async (kind) => {
      calls.push(`export ${kind}`);
      return "{}";
    },
    importText: async (text) => {
      calls.push(`import ${text}`);
      return { kept: 1, held: 0, refused: [] };
    },
    give: async () => {
      calls.push("give");
      throw new Error("当面传递要等设备之间的直连");
    },
    take: async () => {
      throw new Error("当面传递要等设备之间的直连");
    },
    watch: () => () => {},
  };
}

async function draw(api: LogApi, sub = "", os = standInOs()): Promise<HTMLElement> {
  const Page = await views.log?.load();
  if (!Page) throw new Error("no log view");
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  roots.push(root);
  act(() => root.render(<Page os={os} api={api as never} sub={sub} renderSlot={(() => null) as never} />));
  await settle();
  return box;
}

const rows = (box: HTMLElement): string[] => [...box.querySelectorAll(".lg-row .lg-t")].map((n) => n.textContent ?? "");

test("every record, newest first, its kind in people's words; one not sent and one refused say so", async () => {
  const box = await draw(fakeApi());
  // Its own title: 日志 is the notes app.
  expect(box.querySelector(".lg-bar h1")?.textContent).toBe("签名记录");
  expect(box.querySelector(".lg-sum")?.textContent).toBe("4 条");
  // A kind is said by the app here that signs it; one no app signs is 其他. No type, no fingerprint in the list.
  expect(rows(box).map((t) => t.split(" ")[0])).toEqual(["布告栏", "其他", "布告栏", "其他"]);
  expect(box.querySelector(".lg-row .lg-id")).toBeNull();
  expect(box.querySelector(".lg-list")?.textContent).not.toMatch(/note\/|notice\//);
  expect(box.querySelector(".lg-list")?.textContent).not.toContain("dddddddd");
  expect(box.querySelector(".lg-head")?.textContent).not.toContain("指纹");
  expect(box.querySelectorAll(".lg-row .unsent")).toHaveLength(1);
  expect(box.querySelector(".lg-row .unkept")?.getAttribute("title")).toBe("deny");
  expect(box.querySelector(".lg-row")?.getAttribute("href")).toBe(`/settings/log/${cid(3)}`);
  // With no record open, the side shows the counts.
  expect([...box.querySelectorAll(".lg-stats b")].map((b) => b.textContent)).toEqual(["4", "2", "3", "1", "1"]);
});

test("the kinds filter the list, with a count for each", async () => {
  const box = await draw(fakeApi());
  const types = [...box.querySelectorAll(".lg-type")];
  expect(types.map((b) => b.textContent)).toEqual(["全部4", ...["其他2", "布告栏2"].sort((a, b) => a.localeCompare(b))]);
  const other = types.find((b) => b.textContent === "其他2") as HTMLElement;
  act(() => other.click());
  expect(rows(box).map((t) => t.split(" ")[0])).toEqual(["其他", "其他"]);
  act(() => (box.querySelector(".lg-type") as HTMLElement).click());
  expect(rows(box)).toHaveLength(4);
});

test("what the city keeps from V0.2 (a reading, v02-ev/event) is listed as the type it stands for, marked 旧版, and filtered by it", async () => {
  const CITY = "did:zu:city";
  const box = await draw(
    fakeApi([
      ...RECORDS,
      rec(4, "v02-ev/event", { by: CITY, stands: "ev/event" }),
      rec(5, "v02-tape/part", { by: CITY, stands: "tape/part" }),
      rec(6, "v02-tape/part", { by: CITY, stands: "tape/part" }),
    ]),
  );
  expect(rows(box).slice(0, 3)).toEqual(["录制 旧版 ", "录制 旧版 ", "活动 旧版 "]);
  const types = [...box.querySelectorAll(".lg-type")].map((b) => b.textContent);
  expect(types).toHaveLength(5);
  expect(types).toEqual(expect.arrayContaining(["全部7", "其他2", "布告栏2", "活动 旧版1", "录制 旧版2"]));
  act(() => ([...box.querySelectorAll(".lg-type")].find((b) => b.textContent === "录制 旧版2") as HTMLElement).click());
  expect(rows(box)).toEqual(["录制 旧版 ", "录制 旧版 "]);
});

test("a record opened: its type, CID, what it follows, and its data (the detail behind the list)", async () => {
  const box = await draw(fakeApi(), cid(2));
  expect(box.querySelector(".lg")?.getAttribute("data-at")).toBe(cid(2));
  expect(box.querySelector(".lg-rhead b")?.textContent).toBe("note/text");
  expect(box.querySelector(".lg-kv dd")?.textContent).toBe(cid(2));
  expect(box.querySelector(".lg-kv a")?.getAttribute("href")).toBe(`/settings/log/${cid(0)}`);
  expect(box.querySelector(".lg-json")?.textContent).toContain('"type": "note/text"');
});

test("重新逐条验证 reaches the api and says what failed; the sheet's 导出全部 and 当面发送 reach it too", async () => {
  const said: [string, boolean | undefined][] = [];
  const sheets: HTMLElement[] = [];
  const os = standInOs({
    toast: (text, bad) => void said.push([text, bad]),
    sheet: (html, onMount) => {
      const el = document.createElement("div");
      el.innerHTML = html;
      document.body.append(el);
      sheets.push(el);
      onMount?.(el, () => el.remove());
      return () => el.remove();
    },
  });
  const api = fakeApi();
  const box = await draw(api, "", os);
  await act(async () => (box.querySelector(".lg-check") as HTMLElement).click());
  await settle();
  expect(api.calls).toContain("check");
  expect(said[0]).toEqual(["1 条未通过验证", true]);
  expect(sheets.at(-1)?.textContent).toContain("签名对不上。");

  act(() => (box.querySelector(".lg-more") as HTMLElement).click());
  const menu = sheets.at(-1) as HTMLElement;
  expect([...menu.querySelectorAll("[data-m]")].map((b) => b.textContent)).toEqual(["导出本人签名的记录", "导出全部", "粘贴导入", "当面发送", "当面接收"]);
  globalThis.URL.createObjectURL = () => "blob:x";
  globalThis.URL.revokeObjectURL = () => {};
  await act(async () => (menu.querySelector('[data-m="all"]') as HTMLElement).click());
  await settle();
  expect(api.calls).toContain("export all");

  act(() => (box.querySelector(".lg-more") as HTMLElement).click());
  await act(async () => ((sheets.at(-1) as HTMLElement).querySelector('[data-m="give"]') as HTMLElement).click());
  await settle();
  expect(api.calls).toContain("give");
  expect(said.at(-1)).toEqual(["当面传递要等设备之间的直连", true]);
});

test("粘贴导入 hands the text to the api and says how many were taken", async () => {
  const said: string[] = [];
  const sheets: HTMLElement[] = [];
  const os = standInOs({
    toast: (text) => void said.push(text),
    sheet: (html, onMount) => {
      const el = document.createElement("div");
      el.innerHTML = html;
      document.body.append(el);
      sheets.push(el);
      onMount?.(el, () => el.remove());
      return () => el.remove();
    },
  });
  const api = fakeApi();
  const box = await draw(api, "", os);
  act(() => (box.querySelector(".lg-more") as HTMLElement).click());
  await act(async () => ((sheets.at(-1) as HTMLElement).querySelector('[data-m="paste"]') as HTMLElement).click());
  const paste = sheets.at(-1) as HTMLElement;
  (paste.querySelector("#lgIn") as HTMLTextAreaElement).value = '{"format":"pol/records"}';
  await act(async () => (paste.querySelector("[data-yes]") as HTMLElement).click());
  await settle();
  expect(api.calls).toContain('import {"format":"pol/records"}');
  expect(said.at(-1)).toBe("已接收 1 条");
});
