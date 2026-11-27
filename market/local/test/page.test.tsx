// @vitest-environment happy-dom
//
// 在地传输's page, given made-up sources and actions as its registration
// would give them: it follows the channel and what this device kept without
// being told; a person with no identity is offered the two ways in, both to
// the identity page; four digits typed reach setCode; 文件 hands each file
// picked to sendFile for that person, 文字 opens a sheet whose words reach
// sendText; 复制 and 保存 reach their actions, and what went wrong is said at
// the foot of the page.

import { cell } from "@pol/app-kit";
import { domain } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { LocalEntry } from "../src/model.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const { LocalPage } = await import("../src/client/page.tsx");
type Nearby = import("../src/client/nearby.ts").Nearby;
type Sent = import("../src/client/nearby.ts").Sent;

afterEach(() => document.body.replaceChildren());

const ME = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const BOB = "did:zu:q4cm5j2xk7hvn3oaz6t2wbob";
const BOB_AT = "bb".repeat(32);

const OPEN: Nearby = { state: "open", peers: [], busy: {}, code: "", spot: "", thumbs: {} };
const WITH_BOB: Nearby = { ...OPEN, peers: [{ who: BOB, name: "Bob", endpoint: BOB_AT }] };

const entry = (over: Partial<LocalEntry>): LocalEntry => ({
  id: "e1",
  dir: "in",
  at: Date.UTC(2026, 10, 18),
  who: BOB,
  name: "Bob",
  kind: "text",
  file: "",
  type: "",
  size: 6,
  text: "你好",
  via: "direct",
  ...over,
});

/** The page over the two sources, with actions that say what they were asked and answer as `answers` says. */
function draw(
  nearby: ReturnType<typeof cell<Nearby>>,
  history: ReturnType<typeof cell<readonly LocalEntry[]>> = cell<readonly LocalEntry[]>([]),
  { guest = false, sent = "sent" as Sent, saved = true, copied = true } = {},
) {
  const calls = {
    code: [] as string[],
    file: [] as [string, string][],
    text: [] as [string, string][],
    save: [] as string[],
    copy: [] as string[],
    went: [] as string[],
    said: [] as [string, boolean | undefined][],
  };
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  act(() =>
    root.render(
      <LocalPage
        {...standardKit({
          useMe: hookOf({ did: guest ? undefined : ME }),
          useApps: hookOf([{ id: "l", name: "local", title: "在地传输", publisher: "pol", enabled: true }]),
          go: (path) => void calls.went.push(path),
          toast: (text, bad) => void calls.said.push([text, bad]),
        })}
        sub=""
        useHistory={hookOf(history)}
        useNearby={hookOf(nearby)}
        setCode={(code) => void calls.code.push(code)}
        sendFile={async (endpoint, file) => {
          calls.file.push([endpoint, file.name]);
          return sent;
        }}
        sendText={async (endpoint, text) => {
          calls.text.push([endpoint, text]);
          return sent;
        }}
        save={(id) => {
          calls.save.push(id);
          return saved;
        }}
        copy={async (text) => {
          calls.copy.push(text);
          return copied;
        }}
        t={domain("local")}
      />,
    ),
  );
  return { box, calls, root };
}

const people = (box: HTMLElement): string => box.querySelector("[data-people]")?.textContent ?? "";

test("the page follows the channel: being opened, none on this device, nobody else, someone nearby, nobody with the code", () => {
  const nearby = cell<Nearby>({ ...OPEN, state: "opening" });
  const { box } = draw(nearby);
  expect(box.querySelector(".ld-top h1")?.textContent).toBe("在地传输");
  expect(box.querySelector("[data-code]")?.getAttribute("placeholder")).toBe("口令");
  expect(people(box)).toBe("…");
  act(() => nearby.set({ ...OPEN, state: "none" }));
  expect(people(box)).toBe("同网服务未开启");
  act(() => nearby.set({ ...OPEN, state: "crowded" }));
  expect(people(box)).toBe("这个网络上打开在地传输的人太多了，请稍后再试");
  act(() => nearby.set(OPEN));
  expect(people(box)).toBe("同一网络中暂无他人");
  expect(box.querySelector("[data-to]")?.textContent).toBe("同一网络中打开本应用的人可以看到你");
  act(() => nearby.set({ ...WITH_BOB, peers: [{ who: BOB, name: "Bob", endpoint: BOB_AT, how: "geo" }], busy: { [BOB_AT]: "relay" } }));
  expect(people(box)).toBe("Bob附近中转文件文字");
  act(() => nearby.set({ ...OPEN, code: "1234", spot: "wait" }));
  expect(people(box)).toBe("暂无人输入此口令");
  expect(box.querySelector("[data-to]")?.textContent).toBe("输入相同口令且在同一网络的人可以看到你 正在定位");
});

test("what came in is listed under 已接收, not what went out; 复制 copies its words and 保存 saves a file, or says it is gone", async () => {
  const history = cell<readonly LocalEntry[]>([
    entry({ id: "e3", dir: "out", text: "发出去的" }),
    entry({}),
    entry({ id: "e2", kind: "file", file: "a.pdf", type: "application/pdf", size: 2_500_000, text: "", via: "relay" }),
  ]);
  const { box, calls } = draw(cell(OPEN), history, { saved: false });
  expect(box.querySelector("[data-got] .ld-h")?.textContent).toBe("已接收");
  expect([...box.querySelectorAll(".ld-got")].map((r) => r.textContent)).toEqual(["Bob你好直连复制", "Boba.pdf · 2.5 MB中转保存"]);
  await act(async () => (box.querySelector("[data-copy=e1]") as HTMLElement).click());
  expect(calls.copy).toEqual(["你好"]);
  expect(calls.said).toEqual([["已复制", undefined]]);
  // A file received by a page opened before: its bytes went with that page.
  await act(async () => (box.querySelector("[data-save=e2]") as HTMLElement).click());
  expect(calls.save).toEqual(["e2"]);
  expect(calls.said.at(-1)).toEqual(["文件只在收到它的那一页里，已经不在了", true]);
});

test("a copy the browser would not make is said", async () => {
  const { box, calls } = draw(cell(OPEN), cell<readonly LocalEntry[]>([entry({})]), { copied: false });
  await act(async () => (box.querySelector("[data-copy=e1]") as HTMLElement).click());
  expect(calls.said).toEqual([["复制失败", true]]);
});

test("a page with no identity offers the two ways in, to 注册 and 登录, and lists nothing kept", async () => {
  const { box, calls } = draw(cell(OPEN), cell<readonly LocalEntry[]>([entry({})]), { guest: true });
  expect(box.querySelector(".ld-fork")?.textContent).toBe("欢迎注册登录");
  expect(box.querySelector("[data-to]")?.textContent).toBe("");
  expect(box.querySelector("[data-got]")?.textContent).toBe("");
  await act(async () => (box.querySelector("[data-join]") as HTMLElement).click());
  await act(async () => (box.querySelector("[data-login]") as HTMLElement).click());
  expect(calls.went).toEqual(["/new", "/receive"]);
});

test("a code reaches setCode once four digits are typed; what is not a digit is dropped; one taken away goes back to none", async () => {
  const { box, calls } = draw(cell(OPEN));
  const input = box.querySelector("[data-code]") as HTMLInputElement;
  const type = (value: string): void =>
    act(() => {
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  type("12a");
  expect(input.value).toBe("12");
  type("1234");
  type("123");
  expect(calls.code).toEqual(["", "1234", ""]);
});

test("文件 hands each file picked to sendFile for that person, and says one too big and one that failed", async () => {
  const { box, calls } = draw(cell(WITH_BOB), undefined, { sent: "big" });
  await act(async () => (box.querySelector(`[data-file="${BOB_AT}"]`) as HTMLElement).click());
  const pick = box.querySelector("[data-pick]") as HTMLInputElement;
  const files = [new File([new Uint8Array([1])], "a.bin"), new File([new Uint8Array([2])], "b.bin")];
  Object.defineProperty(pick, "files", { value: files, configurable: true });
  await act(async () => void pick.dispatchEvent(new Event("change", { bubbles: true })));
  expect(calls.file).toEqual([
    [BOB_AT, "a.bin"],
    [BOB_AT, "b.bin"],
  ]);
  expect(calls.said).toEqual([
    ["「a.bin」过大，单次最多 60 MB", true],
    ["「b.bin」过大，单次最多 60 MB", true],
  ]);

  const failing = draw(cell(WITH_BOB), undefined, { sent: "failed" });
  await act(async () => (failing.box.querySelector(`[data-text="${BOB_AT}"]`) as HTMLElement).click());
  const area = document.querySelector(".ui-sheet textarea") as HTMLTextAreaElement;
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  await act(async () => {
    setValue?.call(area, "你好");
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => (document.querySelector(".ui-sheet [data-yes]") as HTMLElement).click());
  expect(failing.calls.said).toEqual([["发送失败", true]]);
});

test("文字 opens a sheet to the person: 发送 with nothing written does nothing; with words it reaches sendText and closes", async () => {
  const { box, calls } = draw(cell(WITH_BOB));
  await act(async () => (box.querySelector(`[data-text="${BOB_AT}"]`) as HTMLElement).click());
  const sheet = document.querySelector(".ui-sheet") as HTMLElement;
  expect(sheet.querySelector(".ui-sheet-title")?.textContent).toBe("向 Bob 发送文字");
  await act(async () => (sheet.querySelector("[data-yes]") as HTMLElement).click());
  expect(calls.text).toEqual([]);
  expect(document.querySelector(".ui-sheet")).not.toBeNull();
  const area = sheet.querySelector("textarea") as HTMLTextAreaElement;
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  await act(async () => {
    setValue?.call(area, "一会儿见");
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => (sheet.querySelector("[data-yes]") as HTMLElement).click());
  expect(calls.text).toEqual([[BOB_AT, "一会儿见"]]);
  expect(document.querySelector(".ui-sheet")).toBeNull();
  expect(calls.said).toEqual([]);
});
