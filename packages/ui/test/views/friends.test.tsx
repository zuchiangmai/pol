// @vitest-environment happy-dom
//
// 友人's view: V0.2's friends, drawn from what the app hands over, the lists
// as V0.2 showed them, and the actions reaching the app's api. The shell's
// side (os) is a plain stand-in here; the view's way into the React layer is
// the same as every view's (test/ui.test.tsx).

import type { FriendPerson, FriendsApi, MeetCard } from "@pol/app-kit/views/friends";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import type { ViewOs } from "../../src/os.ts";
import { Friends, linkOf } from "../../src/views/friends/friends.tsx";
import type { ViewProps } from "../../src/views/types.ts";

// These tests read the source words: the person here writes Simplified Chinese.
vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const ME = "did:zu:me000000000000";
const OTHER = "did:zu:other0000000000";
const THIRD = "did:zu:third0000000000";
const CITY = { id: "did:zu:city", name: "测试城" };

// React's act() is told it runs in a test.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.replaceChildren();
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) await act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));
};
const drawn = (box: HTMLElement, selector: string): Promise<void> => vi.waitFor(() => expect(box.querySelector(selector)).not.toBeNull(), { timeout: 5000 });

/** The shell's side, as far as this view asks it: names, the city, moving, toasts and sheets. */
function shell() {
  const went: string[] = [];
  const toasts: string[] = [];
  const quiet = (): (() => void) => () => {};
  const os = {
    app: "friends",
    manifest: { id: "friends", name: "friends", reads: [], frame: "own" },
    me: () => ({ id: ME, name: "" }),
    name: (did: string, fallback?: string) => fallback ?? `…${did.slice(-6)}`,
    who: (did: string) => did,
    seat: () => null,
    file: async () => undefined,
    title: () => "友人",
    toast: (text: string) => void toasts.push(text),
    go: (path: string) => void went.push(path),
    sheet(html: string, onMount?: (sheet: HTMLElement, close: () => void) => unknown) {
      const wrap = document.createElement("div");
      wrap.innerHTML = `<div class="sheet">${html}</div>`;
      document.body.append(wrap);
      const close = (): void => wrap.remove();
      onMount?.(wrap.firstElementChild as HTMLElement, close);
      return close;
    },
    onBatch: quiet,
    versionOf: () => 0,
    city: { now: () => CITY, on: quiet, ready: () => true },
    circle: { on: quiet },
  } as unknown as ViewOs;
  return { os, went, toasts };
}

const person = (id: string, mine: boolean, theirs: boolean, where = ""): FriendPerson => ({
  id,
  mine,
  theirs,
  since: Date.UTC(2026, 10, 18),
  where,
  ev: "",
  half: mine ? "bafymine" : "",
  theirHalf: theirs ? "bafytheirs" : "",
  pending: false,
});

/** The circle as 友人 would hand it over, kept in memory. */
function circle() {
  const listeners = new Set<() => void>();
  let people: FriendPerson[] = [person(OTHER, true, true, "集市"), person(THIRD, false, true)];
  const calls: string[] = [];
  const say = (): void => {
    for (const listener of listeners) listener();
  };
  const api: FriendsApi = {
    me: ME,
    city: () => ({ id: "did:zu:city", name: "测试城" }),
    load: () => {},
    watch(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    people: () => people,
    groups: (list) => {
      const placed = list.filter((p) => p.where !== "");
      const rest = list.filter((p) => p.where === "");
      return [...(placed.length ? [{ label: "集市", at: 0, people: placed }] : []), ...(rest.length ? [{ label: "", at: 0, people: rest }] : [])];
    },
    inCity: (id) => id === OTHER,
    profile: () => ({}),
    myName: () => "",
    petOf: (id) => (id === OTHER ? "老友" : ""),
    relation: (id) => ({ cities: id === OTHER ? [{ id: "did:zu:city", name: "测试城" }] : [] }),
    waiting: () => false,
    onMet: () => () => {},
    card: (them) => ({ did: ME, city: "did:zu:city", ...(them ? { half: "bafymine" } : {}) }),
    async meet(card: MeetCard) {
      calls.push(`meet:${card.did}`);
      return { them: card.did };
    },
    async know(id) {
      calls.push(`know:${id}`);
      people = people.map((p) => (p.id === id ? { ...p, mine: true } : p));
      say();
      return true;
    },
    async forget(id) {
      calls.push(`forget:${id}`);
    },
    async pet(id, name) {
      calls.push(`pet:${id}:${name}`);
    },
    async where(id, text) {
      calls.push(`where:${id}:${text}`);
    },
    handOver: async () => {
      throw new Error("handing over is not carried yet");
    },
  };
  return { api, calls };
}

function draw(api: FriendsApi, sub = "") {
  const { os, went, toasts } = shell();
  const props = { os, api, sub, renderSlot: () => null } as unknown as ViewProps<FriendsApi>;
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  roots.push(root);
  act(() => root.render(<Friends {...props} />));
  return { box, went, toasts };
}

/** What the page wrote to the clipboard. */
function clipboard(): string[] {
  const copied: string[] = [];
  Object.defineProperty(globalThis.navigator, "clipboard", {
    value: { writeText: async (text: string) => void copied.push(text) },
    configurable: true,
  });
  return copied;
}

test("V0.2's friends draws the people around me, grouped by where we met, each with the halves signed", async () => {
  const { box, went } = draw(circle().api);
  await drawn(box, ".fr-top h1");

  expect(box.querySelector(".fr-top h1")?.textContent).toBe("友人");
  expect(box.querySelector(".fr-meetbtn")?.textContent).toContain("面对面");
  // The filters: all, the ones waiting on a half, the ones living in this city.
  expect([...box.querySelectorAll(".fr-chip")].map((c) => c.textContent)).toEqual(["全部2", "待确认1", "测试城1"]);
  // A group for the place, and the rest under 其他; the name I gave shows, and each row has its mark.
  expect([...box.querySelectorAll(".fr-h h3")].map((h) => h.textContent)).toEqual(["集市", "其他"]);
  expect([...box.querySelectorAll(".fr-row strong")].map((s) => s.textContent)).toHaveLength(2);
  expect([...box.querySelectorAll(".fr-row .fr-mark")].map((m) => m.getAttribute("aria-label"))).toEqual(["友人", "对方已确认"]);

  // One way in to scanning: 面对面. The top bar and my code have no 扫码 of their own.
  expect(box.querySelector('a[href="/passport/scan"]')).toBeNull();
  const scans = [...box.querySelectorAll("a, button")].filter((x) => x.textContent?.includes("扫码") || x.getAttribute("aria-label") === "扫码");
  expect(scans.map((x) => x.className)).toEqual(["fr-meetbtn"]);

  // V0.2's links lead within this app, by os.go.
  (box.querySelector(".fr-meetbtn") as HTMLElement).click();
  expect(went).toEqual(["friends/meet"]);
});

test("a filter that lists everyone is not drawn: with one city and everyone in it, no row of filters", async () => {
  const { api } = circle();
  const all = { ...api, people: () => [person(OTHER, true, true, "集市")] };
  const { box } = draw(all);
  await drawn(box, ".fr-row");
  expect(box.querySelector(".fr-chips")).toBeNull();
});

test("beside my code, 复制我的码 copies the code the QR carries, for someone with no camera", async () => {
  const copied = clipboard();
  // happy-dom never says the code is on screen; with no IntersectionObserver the view takes it as shown.
  vi.stubGlobal("IntersectionObserver", undefined);
  onTestFinished(() => void vi.unstubAllGlobals());
  const { box, toasts } = draw(circle().api);
  await vi.waitFor(() => expect(box.querySelector(".fr-mine .fr-code svg")).not.toBeNull(), { timeout: 5000 });
  const copy = box.querySelector(".fr-mycode") as HTMLElement;
  expect(copy.textContent).toBe("复制我的码");
  await act(async () => copy.click());
  await settle();
  expect(copied).toEqual([`pol:meet:${JSON.stringify({ d: ME, c: "did:zu:city" })}`]);
  expect(toasts).toEqual(["已复制"]);
});

test("a person's page signs my half through the app's api", async () => {
  const { api, calls } = circle();
  const { box } = draw(api, THIRD);
  await drawn(box, ".fr-card");
  expect(box.querySelector(".fr-st")?.textContent).toContain("对方已确认");

  const confirm = [...box.querySelectorAll(".fr-acts button")].find((b) => b.textContent === "确认认识") as HTMLElement;
  await act(async () => confirm.click());
  await settle();
  expect(calls).toEqual([`know:${THIRD}`]);
  // The app's answer changed: the view draws again, and with both halves there is nothing left to do.
  expect(box.querySelector(".fr-st")?.textContent).toBe("友人");
  expect(box.querySelector(".fr-acts")).toBeNull();
});

test("a friend's page shows the city we both live in; V0.2's links stay in this app", async () => {
  const { box } = draw(circle().api, OTHER);
  await drawn(box, ".fr-card");
  expect(box.querySelector(".fr-st")?.textContent).toContain("友人");
  expect(box.querySelector(".fr-city")?.textContent).toBe("测试城 · 居民");
  expect(box.querySelector(".fr-acts")).toBeNull();

  expect(linkOf("/friends/meet")).toBe("friends/meet");
  expect(linkOf(`/friends/${OTHER}`)).toBe(`friends/${OTHER}`);
  expect(linkOf("/friends")).toBe("friends");
  expect(linkOf("/passport/scan")).toBe("friends/meet");
  expect(linkOf("/events/abc")).toBeUndefined();
});

test("face to face shows my code and a camera; a pasted code reaches the app; my code copies as text", async () => {
  const copied = clipboard();
  const { api, calls } = circle();
  const { box } = draw(api, "meet");
  await drawn(box, ".fr-meet");
  await vi.waitFor(() => expect(box.querySelector(".fr-meet .fr-code svg")).not.toBeNull(), { timeout: 5000 });
  expect(box.querySelector(".fr-half.lens .cam")).not.toBeNull();

  await act(async () => (box.querySelector(".fr-copy") as HTMLElement).click());
  await settle();
  expect(copied).toEqual([`pol:meet:${JSON.stringify({ d: ME, c: "did:zu:city" })}`]);

  await act(async () => (box.querySelector(".fr-paste") as HTMLElement).click());
  await settle();
  const sheet = document.querySelector(".sheet") as HTMLElement;
  // The paste sheet is for text only: the camera is on the page it opens from.
  expect(sheet.querySelector(".cam")).toBeNull();
  expect(sheet.querySelector("h2")?.textContent).toBe("粘贴对方的码");
  const input = sheet.querySelector("input") as HTMLInputElement;
  input.value = `pol:meet:${JSON.stringify({ d: THIRD, c: "did:zu:city" })}`;
  await act(async () => (sheet.querySelector("[data-ok]") as HTMLElement).click());
  await settle();
  expect(calls).toEqual([`meet:${THIRD}`]);
});
