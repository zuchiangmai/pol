// @vitest-environment happy-dom
//
// 在地传输's view: V0.2's local, drawn by V0.2's own code into the element
// the view gives it. With no nearby transport it says what V0.2 said when the
// service was not there; with one, it lists the people nearby, moves to a
// code, keeps what comes in and sends to a person; what came in, kept by the
// app, is listed under 已接收 and its words copied; a page with no identity
// offers the way to one.

import type { LocalApi, LocalEntry, LocalOpen, LocalSession } from "@pol/app-kit/views/local";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { ViewOs } from "../../src/os.ts";
import { standInOs } from "../../src/testing.ts";
import { VIEWS } from "../../src/views/index.ts";

// These tests read the source words: the person here writes Simplified Chinese.
vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ME = "did:zu:me000000000000";

const roots: Root[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.replaceChildren();
});

const shown = (box: HTMLElement, text: string): Promise<void> => vi.waitFor(() => expect(box.textContent).toContain(text), { timeout: 5000 });

const entry = (over: Partial<LocalEntry>): LocalEntry => ({
  id: "e1",
  dir: "in",
  at: Date.UTC(2026, 10, 18),
  who: "did:zu:bob000000000000",
  name: "Bob",
  kind: "text",
  file: "",
  type: "",
  size: 6,
  text: "你好",
  via: "direct",
  ...over,
});

/** An api as 在地传输 hands it over: a kept history, and `open` failing as pol's does. */
function app(history: LocalEntry[] = []) {
  const calls = { opened: 0 };
  const api: LocalApi = {
    history: () => history,
    note: async () => {
      throw new Error("not in this test");
    },
    subscribe: () => () => {},
    open: async () => {
      calls.opened++;
      throw new Error("a nearby transport is not given to apps yet");
    },
  };
  return { api, calls };
}

function shell(me = ME) {
  const went: string[] = [];
  const toasts: string[] = [];
  const os: ViewOs = standInOs({
    me: () => ({ id: me, name: "" }),
    title: () => "在地传输",
    name: (did, fallback) => fallback ?? did,
    go: (path) => void went.push(path),
    toast: (text) => void toasts.push(text),
  });
  return { os, went, toasts };
}

async function draw(api: LocalApi, os: ViewOs): Promise<HTMLElement> {
  const View = await (VIEWS.get("local") as NonNullable<ReturnType<typeof VIEWS.get>>).load();
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  roots.push(root);
  act(() => root.render(<View os={os} api={api as never} sub="" renderSlot={() => null} />));
  return box;
}

test("no nearby transport: the page asks the app once and says 同网服务未开启, as V0.2 did", async () => {
  const { api, calls } = app();
  const box = await draw(api, shell().os);
  await shown(box, "同网服务未开启");
  expect(calls.opened).toBe(1);
  expect(box.querySelector(".ld-top h1")?.textContent).toBe("在地传输");
  expect(box.querySelector("[data-code]")?.getAttribute("placeholder")).toBe("口令");
  expect(box.querySelector("[data-to]")?.textContent).toBe("同一网络中打开本应用的人可以看到你");
  expect(box.querySelector("[data-got]")?.textContent).toBe("");
});

test("what came in is listed under 已接收 from the app's history, and 复制 copies its words", async () => {
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  const { api } = app([
    entry({}),
    entry({ id: "e2", kind: "file", file: "a.pdf", type: "application/pdf", size: 2_500_000, text: "", via: "relay" }),
    entry({ id: "e3", dir: "out", text: "发出去的" }),
  ]);
  const { os, toasts } = shell();
  const box = await draw(api, os);
  await shown(box, "已接收");
  const rows = [...box.querySelectorAll(".ld-got")].map((r) => r.textContent ?? "");
  expect(rows).toHaveLength(2);
  expect(rows[0]).toContain("Bob");
  expect(rows[0]).toContain("你好");
  expect(rows[0]).toContain("直连");
  expect(rows[1]).toContain("a.pdf");
  expect(rows[1]).toContain("中转");
  await act(async () => (box.querySelector("[data-copy=e1]") as HTMLElement).click());
  await vi.waitFor(() => expect(toasts).toContain("已复制"));
  expect(writeText).toHaveBeenCalledWith("你好");
  // A file received by a page opened before: its bytes went with that page.
  await act(async () => (box.querySelector("[data-save=e2]") as HTMLElement).click());
  expect(toasts.at(-1)).toBe("文件只在收到它的那一页里，已经不在了");
});

test("a page with no identity offers V0.2's two ways in, and both lead to the identity page", async () => {
  const { api, calls } = app();
  const { os, went } = shell("");
  const box = await draw(api, os);
  await shown(box, "欢迎");
  expect(calls.opened).toBe(0);
  await act(async () => (box.querySelector("[data-login]") as HTMLElement).click());
  expect(went).toEqual(["identity"]);
});

/** V0.2's framing of one thing handed over: the length of a JSON head, the head, then the bytes. */
function packed(head: object, body: Uint8Array): Uint8Array {
  const h = new TextEncoder().encode(JSON.stringify(head));
  const out = new Uint8Array(4 + h.length + body.length);
  new DataView(out.buffer).setUint32(0, h.length);
  out.set(h, 4);
  out.set(body, 4 + h.length);
  return out;
}

test("with a nearby transport: the people nearby are listed, a code moves the page, what comes in is kept, a file goes to a person", async () => {
  const noted: Omit<LocalEntry, "id" | "at">[] = [];
  const placed: { code: string; cell: string }[] = [];
  const sent: { endpoint: string; data: Uint8Array }[] = [];
  let how: LocalOpen | undefined;
  const session: LocalSession = {
    place: async (where) => void placed.push({ ...where }),
    send: async (endpoint, data) => {
      sent.push({ endpoint, data });
      return "direct";
    },
    close: () => {},
  };
  const history: LocalEntry[] = [];
  const listeners = new Set<() => void>();
  const api: LocalApi = {
    history: () => history,
    note: async (given) => {
      noted.push(given);
      const kept = entry({ ...given, id: `n${noted.length}` });
      history.unshift(kept);
      for (const l of listeners) l();
      return kept;
    },
    subscribe: (l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    open: async (given) => {
      how = given;
      return session;
    },
  };
  const box = await draw(api, shell().os);
  await shown(box, "同一网络中暂无他人");
  expect(how?.topic).toBe("local");
  expect(placed).toEqual([{ code: "", cell: "" }]);

  const bob = "bb".repeat(32);
  act(() => how?.onPeers([{ who: "did:zu:bob000000000000", name: "Bob", endpoint: bob, how: "geo" }]));
  await shown(box, "Bob");
  expect(box.querySelector(`[data-file="${bob}"]`)).not.toBeNull();
  expect(box.querySelector("[data-people]")?.textContent).toContain("附近");

  const code = box.querySelector("[data-code]") as HTMLInputElement;
  code.value = "1234";
  act(() => code.dispatchEvent(new Event("input")));
  expect(placed.at(-1)?.code).toBe("1234");

  await act(async () =>
    how?.onGot({ who: "did:zu:bob000000000000", name: "Bob", data: packed({ kind: "text" }, new TextEncoder().encode("你好")), via: "relay" }),
  );
  await vi.waitFor(() => expect(noted).toHaveLength(1));
  expect(noted[0]).toMatchObject({ dir: "in", who: "did:zu:bob000000000000", kind: "text", text: "你好", via: "relay" });
  await shown(box, "已接收");

  // A file picked for Bob is packed as V0.2 packed it and handed to the session.
  (box.querySelector(`[data-file="${bob}"]`) as HTMLElement).click();
  const pick = box.querySelector("[data-pick]") as HTMLInputElement;
  const file = new File([new Uint8Array([1, 2, 3])], "a.bin", { type: "application/octet-stream" });
  Object.defineProperty(pick, "files", { value: [file], configurable: true });
  await act(async () => pick.dispatchEvent(new Event("change")));
  await vi.waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]?.endpoint).toBe(bob);
  expect([...(sent[0]?.data.slice(-3) ?? [])]).toEqual([1, 2, 3]);
  await vi.waitFor(() => expect(noted).toHaveLength(2));
  expect(noted[1]).toMatchObject({ dir: "out", who: "did:zu:bob000000000000", kind: "file", file: "a.bin", size: 3, via: "direct" });
});
