// @vitest-environment happy-dom
//
// 回声's block on an event's page (echo.event, the place events.echo),
// loaded as the shell loads it: after the event, a coordinator of its city
// sees the small theatre, 网上未统计 or the mentions, the check-ins and what
// waits to be confirmed, linking to the event in 回声. Before the event ends,
// for anyone else, or for an event the app does not know, nothing.

import type { EchoApi, EchoEvent, EchoModel } from "@pol/app-kit/views/echo";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { standInOs } from "../../src/testing.ts";
import { views } from "../../src/views/echo/index.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const REF = `${HOST}~talk`;
const HOUR = 3_600_000;

let root: Root | undefined;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
});

const event = (start: number): EchoEvent => ({
  id: REF,
  polis: CITY,
  host: HOST,
  title: "夜谈",
  start,
  end: start + HOUR,
  tz: "UTC",
  place: "大厅",
  about: "",
  scope: "",
  cover: "",
  state: "",
});

const model = (e: EchoEvent, came: number, unsure: number, heard = false): EchoModel =>
  ({
    e,
    seats: { n: 4, fill: came, all: 4, came, walk: 0, scan: 0, manual: came, registered: 4, rate: came / 4, absent: 4 - came },
    pts: [],
    sum: { items: 3, eng: 120, unsure },
    heard,
    cat: "",
  }) as unknown as EchoModel;

/** The app's api as far as the block asks: the event, who is a coordinator, its theatre. */
function echoApi(e: EchoEvent | null, steward: boolean, m?: EchoModel) {
  const loads: string[] = [];
  const api = {
    here: () => null,
    find: (id: string) => (e && id === e.id ? e : null),
    steward: (city: string) => steward && city === CITY,
    model: (x: EchoEvent) => m ?? model(x, 0, 0),
    async loadCity(city: string) {
      loads.push(city);
    },
    onChange: () => () => {},
  } as unknown as EchoApi;
  return { api, loads };
}

async function draw(api: EchoApi, sub = REF): Promise<HTMLElement> {
  const entry = views["echo.event"];
  expect(entry?.slot).toBe("events.echo");
  expect(entry?.order).toBe(10);
  const View = (await entry?.load()) as unknown as (props: Record<string, unknown>) => null;
  const box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  await act(async () => root?.render(createElement(View, { os: standInOs(), api, sub, renderSlot: () => null })));
  return box;
}

test("after the event, a coordinator sees its theatre, check-ins and what waits to be confirmed", async () => {
  const e = event(Date.now() - 3 * 86_400_000);
  const { api, loads } = echoApi(e, true, model(e, 3, 2));
  const box = await draw(api);
  expect(loads).toHaveLength(1);
  expect(box.querySelector(".ec-slot h4.ev-sec")?.textContent).toBe("回声");
  const card = box.querySelector("a.ec-card");
  expect(card?.getAttribute("href")).toBe(`/echo/e/${REF}`);
  expect(card?.querySelector(".ec-card-th .ec-th")).not.toBeNull();
  expect(card?.querySelector(".ec-card-t b")?.textContent).toBe("网上未统计");
  expect(card?.querySelector(".ec-card-t span")?.textContent).toBe("签到人数 3");
  expect(card?.querySelector(".ec-tag.warn")?.textContent).toBe("待确认 2");
  expect(card?.querySelector(":scope > svg")).not.toBeNull();
  await act(async () => root?.unmount());

  const heard = await draw(echoApi(e, true, model(e, 0, 0, true)).api);
  expect(heard.querySelector(".ec-card-t b")?.textContent).toBe("提及 3 · 互动 120");
  expect(heard.querySelector(".ec-card-t span")?.textContent).not.toBe("");
  expect(heard.querySelector(".ec-tag")).toBeNull();
});

test("nothing before the event ends, for someone who is not a coordinator, or for an event the app does not know", async () => {
  const soon = await draw(echoApi(event(Date.now() - 10 * 60_000), true).api);
  expect(soon.innerHTML).toBe("");
  await act(async () => root?.unmount());

  const past = event(Date.now() - 3 * 86_400_000);
  const resident = await draw(echoApi(past, false).api);
  expect(resident.innerHTML).toBe("");
  await act(async () => root?.unmount());

  const unknown = await draw(echoApi(past, true).api, `${HOST}~other`);
  expect(unknown.innerHTML).toBe("");
  await act(async () => root?.unmount());

  const cancelled = await draw(echoApi({ ...past, state: "cancelled" }, true).api);
  expect(cancelled.innerHTML).toBe("");
});
