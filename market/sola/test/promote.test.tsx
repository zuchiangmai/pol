// @vitest-environment happy-dom

import type { FunctionComponent } from "react";
import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { SolaStatus } from "../src/model.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

const { answered, draw, faceOf, settle, unmount } = await import("./screens/draw.tsx");
type Shape = import("./screens/draw.tsx").Shape;
const { EventOut, EventPromote } = await import("../src/client/promote.tsx");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(data.NOW);
  vi.stubGlobal("fetch", vi.fn(answered));
});
afterEach(async () => {
  await unmount();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

const C = <P,>(c: FunctionComponent<P>): FunctionComponent<never> => c as unknown as FunctionComponent<never>;
const texts = (box: ParentNode, selector: string): string[] => [...box.querySelectorAll(selector)].map((x) => x.textContent ?? "");
const promote = (sub: string, shape: Shape = {}, props: Record<string, unknown> = {}, asked: unknown[][] = []) =>
  draw(C(EventPromote), faceOf(shape, undefined, asked), { sub, surface: "prepare", ...props });
const SENT: SolaStatus = {
  ...data.STATUS,
  events: { [data.TALK]: { state: "sent", id: "6", url: "https://sola.day/event/detail/6", at: data.NOW - 60_000 } },
};

test("its host's row in 宣发与分享: the city's group, queued, the switch on, sent as the city's account; turning it off reaches the model", async () => {
  const asked: unknown[][] = [];
  const box = await promote(data.TALK, {}, {}, asked);
  expect(box.querySelector(".sl-promote .sl-name span")?.textContent).toBe("Our City");
  expect(box.querySelector(".sl-state .ev-tag")?.textContent).toBe("排队中");
  expect(box.querySelector('[role="switch"]')?.getAttribute("aria-checked")).toBe("true");
  expect(box.querySelector(".sl-as")?.textContent).toBe("以 city-account 的名义发送");
  await act(async () => (box.querySelector('[role="switch"]') as HTMLElement).click());
  await settle();
  expect(asked).toEqual([["pick", data.EVENTS[0], false]]);
});

test("the row is the sheet's alone: on any other surface, or with no surface, it draws nothing", async () => {
  expect((await promote(data.TALK, {}, { surface: "public" })).innerHTML).toBe("");
  expect((await draw(C(EventPromote), faceOf(), { sub: data.TALK })).innerHTML).toBe("");
});

test("a switch the device has not synced says 待同步, and is not sent twice by being shown", async () => {
  const box = await promote(data.TALK, { picks: { host: false, pending: true } });
  expect(box.querySelector('[role="switch"]')?.getAttribute("aria-checked")).toBe("false");
  expect(box.querySelector(".sl-state .ev-tag")?.textContent).toBe("发起人不发送");
  expect(box.querySelector(".sl-unsent")?.textContent).toBe("待同步");
  await unmount();
  const synced = await promote(data.TALK, { picks: { host: false } });
  expect(synced.querySelector(".sl-unsent")).toBeNull();
});

test("sent: 已发送, how long ago and the link; while Social Layer reviews it, it says so", async () => {
  const box = await promote(data.TALK, { status: SENT });
  expect(box.querySelector(".sl-state .ev-tag")?.textContent).toBe("已发送");
  expect(box.querySelector(".sl-state .ev-small")?.textContent).toBe("1 分钟前");
  expect(box.querySelector(".sl-acts a")?.getAttribute("href")).toBe("https://sola.day/event/detail/6");
  await unmount();
  const held: SolaStatus = {
    ...data.STATUS,
    events: { [data.TALK]: { state: "pending", id: "6", url: "https://sola.day/event/detail/6" } },
  };
  const review = await promote(data.TALK, { status: held });
  expect(review.querySelector(".sl-state .ev-tag")?.textContent).toBe("Social Layer 审核中");
});

test("a failed send says why; a reviewer may retry it, the host who is not one is told who will", async () => {
  const asked: unknown[][] = [];
  const said: string[] = [];
  const ada = await draw(C(EventPromote), faceOf({ me: data.ADA }, undefined, asked), { sub: data.WALK, surface: "prepare" }, (x) =>
    said.push(x),
  );
  expect(ada.querySelector(".sl-state .ev-tag")?.textContent).toBe("发送失败");
  expect(ada.querySelector(".sl-state .ev-small")?.textContent).toBe("venue is closed");
  expect(ada.querySelector('[role="switch"]')).toBeNull();
  const retry = [...ada.querySelectorAll<HTMLElement>(".sl-acts button")].find((x) => x.textContent === "立即重试");
  await act(async () => retry?.click());
  await settle();
  expect(asked).toEqual([["retry", data.EVENTS[1]]]);
  expect(said).toEqual(["已重新提交"]);
  await unmount();
  const bob = await promote(data.WALK, { me: data.BOB });
  expect(bob.querySelector(".sl-state .ev-small")?.textContent).toBe("venue is closed");
  expect(texts(bob, ".sl-acts button")).toEqual([]);
  expect(bob.querySelector(".sl-acts .ev-small")?.textContent).toBe("策展人或协调者会重新发送");
});

test("D6: a managed space not yet approved holds it with the reason; a declined one says the officer's words", async () => {
  const waiting = await promote(data.TALK, { events: { [data.TALK]: { space: { name: "Hall A", standing: "wait", why: "" } } } });
  expect(waiting.querySelector(".sl-state .ev-tag")?.textContent).toBe("待空间审批通过");
  expect(waiting.querySelector(".sl-state .ev-small")?.textContent).toBe("等待「Hall A」的空间审批");
  await unmount();
  const both = await promote(data.TALK, {
    events: { [data.TALK]: { review: "", space: { name: "Hall A", standing: "no", why: "那天在维修" } } },
  });
  expect(both.querySelector(".sl-state .ev-tag")?.textContent).toBe("待审核通过");
  expect(both.querySelector(".sl-state .ev-small")?.textContent).toBe("等待活动审核 · 「Hall A」的空间审批未通过：那天在维修");
  await unmount();
  const declined = await promote(data.TALK, { events: { [data.TALK]: { review: "no" } } });
  expect(declined.querySelector(".sl-state .ev-small")?.textContent).toBe("活动审核未通过");
  await unmount();
  const ok = await promote(data.TALK, { events: { [data.TALK]: { space: { name: "Hall A", standing: "ok", why: "" } } } });
  expect(ok.querySelector(".sl-state .ev-tag")?.textContent).toBe("排队中");
});

test("the city's account is its host's to see: a co-host and a curator read the row without it, a resident not hosting sees nothing", async () => {
  const cohost = await promote(data.TALK, { me: data.BOB, status: SENT }, { role: "host" });
  expect(cohost.querySelector(".sl-state .ev-tag")?.textContent).toBe("已发送");
  expect(cohost.querySelector('[role="switch"]')).toBeNull();
  expect(cohost.textContent).not.toContain("city-account");
  await unmount();
  const ada = await promote(data.TALK, { me: data.ADA, status: SENT });
  expect(ada.querySelector(".sl-promote")).not.toBeNull();
  expect(ada.textContent).not.toContain("city-account");
  await unmount();
  expect((await promote(data.TALK, { me: data.BOB, status: SENT }, { role: "attendee" })).innerHTML).toBe("");
});

test("where the city has no Social Layer, nobody is signed in, or the event does not go out, residents see nothing", async () => {
  expect((await promote(data.TALK, { bound: false })).innerHTML).toBe("");
  expect((await promote(data.TALK, { served: false, status: null })).innerHTML).toBe("");
  expect((await promote(data.TALK, { me: "" })).innerHTML).toBe("");
  expect((await promote(data.TALK, { events: { [data.TALK]: { scope: "polis" } } })).innerHTML).toBe("");
  expect((await promote(data.TAKEN)).innerHTML).toBe("");
});

test("a broken login: a host who cannot mend it sees nothing; a reviewer reads 连接已断开", async () => {
  const broken: SolaStatus = { ...data.STATUS, broken: true };
  expect((await promote(data.WALK, { me: data.BOB, status: broken })).innerHTML).toBe("");
  const ada = await promote(data.WALK, { me: data.ADA, status: broken });
  expect(ada.querySelector(".sl-state .ev-small")?.textContent).toBe("连接已断开");
});

test("the public page's foot keeps only the read-only link, and only once it is on Social Layer; never the account", async () => {
  const out = await draw(C(EventOut), faceOf({ status: SENT }), { sub: data.TALK });
  expect(out.querySelector("a.sl-also")?.getAttribute("href")).toBe("https://sola.day/event/detail/6");
  expect(out.querySelector('button, [role="switch"], .sl-state')).toBeNull();
  expect(out.textContent).not.toContain("city-account");
  await unmount();
  expect((await draw(C(EventOut), faceOf(), { sub: data.TALK })).innerHTML).toBe("");
  expect((await draw(C(EventOut), faceOf({ status: SENT, me: "" }), { sub: data.TALK })).querySelector("a.sl-also")).not.toBeNull();
});

test("with Social Layer off for the event, the sheet has no row for it, while a link it already has stays on the public page", async () => {
  expect((await promote(data.TALK, { events: { [data.TALK]: { enabled: false } } })).innerHTML).toBe("");
  const out = await draw(C(EventOut), faceOf({ status: SENT, events: { [data.TALK]: { enabled: false } } }), { sub: data.TALK });
  expect(out.querySelector("a.sl-also")?.getAttribute("href")).toBe("https://sola.day/event/detail/6");
});
