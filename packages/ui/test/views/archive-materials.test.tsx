// @vitest-environment happy-dom
//
// 档案馆's block on an event's page (archive.materials, the place
// events.materials), loaded as the shell loads it: the event's open, public
// materials as thumbnails with 全部 n, its links as lines of title and host;
// 添加素材 alone for someone who may add
// to an event with none; nothing for anyone else, or for an event the
// archive does not know. A change the api announces draws it again.

import type { ArcBlock, ArcChan, ArchiveApi, ArcWorld } from "@pol/app-kit/views/archive";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { standInOs } from "../../src/testing.ts";
import { views } from "../../src/views/archive/index.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const HOST = "did:zu:host";
const REF = `${HOST}~talk`;
const CHAN = "e".repeat(64);
const AT = Date.UTC(2026, 10, 18, 4);

let root: Root | undefined;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
});

const block = (id: string, kind: ArcBlock["kind"], over: Partial<ArcBlock> = {}): ArcBlock => ({
  id,
  ref: `${HOST}~${id.slice(0, 4)}`,
  by: HOST,
  at: AT,
  kind,
  title: `标题${id.slice(0, 1)}`,
  body: `正文${id.slice(0, 1)}`,
  url: "",
  pic: "",
  picType: "",
  desc: "",
  site: "",
  w: 0,
  h: 0,
  ups: 0,
  done: false,
  take: "",
  dur: 0,
  from: [],
  in: [],
  state: "open",
  private: false,
  sharer: { by: HOST },
  pending: false,
  ...over,
});

/** An archive with one event's channel holding `blocks`; `may` says whether the person may add to it. */
function archive(blocks: ArcBlock[], may: boolean) {
  const listeners = new Set<() => void>();
  let list = blocks;
  const world = (): ArcWorld => {
    const chan: ArcChan = {
      id: CHAN,
      ref: REF,
      kind: "event",
      by: HOST,
      at: AT,
      updated: AT,
      title: "夜谈",
      about: "",
      status: "event",
      city: "did:zu:city",
      list: list.map((b) => ({ chan: CHAN, block: b.id, by: HOST, at: AT, own: true })),
      in: [],
      pending: false,
    };
    return {
      chans: new Map([[CHAN, chan]]),
      blocks: new Map(list.map((b) => [b.id, b])),
      conns: new Map(),
      comments: new Map(),
      cities: new Map(),
      events: new Map(),
    };
  };
  const api = {
    world,
    canAdd: () => may,
    flipFor: () => null,
    watch(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  } as unknown as ArchiveApi;
  const change = (next: ArcBlock[]): void => {
    list = next;
    for (const l of [...listeners]) l();
  };
  return { api, change };
}

async function draw(api: ArchiveApi, sub = REF): Promise<HTMLElement> {
  const entry = views["archive.materials"];
  expect(entry?.slot).toBe("events.materials");
  expect(entry?.order).toBe(10);
  const View = (await entry?.load()) as unknown as (props: Record<string, unknown>) => null;
  const box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  await act(async () => root?.render(createElement(View, { os: standInOs(), api, sub, renderSlot: () => null })));
  return box;
}

test("an event with materials: up to six thumbnails, hidden and private ones left out, and 全部 n", async () => {
  const shown = ["1", "2", "3", "4", "5", "6", "7"].map((n) => block(n.repeat(64), "text"));
  const { api, change } = archive(
    [
      ...shown,
      block("8".repeat(64), "text", { state: "hide" }),
      block("9".repeat(64), "text", { private: true }),
      block("a".repeat(64), "link", { url: "https://example.org/talk" }),
    ],
    false,
  );
  const box = await draw(api);
  expect(box.querySelector(".arm-h h4")?.textContent).toBe("素材");
  const all = box.querySelector(".arm-h a");
  expect(all?.textContent).toBe("全部 8");
  expect(all?.getAttribute("href")).toBe(`/archive/c/${CHAN}`);
  const thumbs = [...box.querySelectorAll(".arm-g .arm-t")];
  expect(thumbs).toHaveLength(6);
  expect(thumbs[0]?.getAttribute("href")).toBe(`/archive/c/${CHAN}/b/${"1".repeat(64)}`);
  expect(thumbs[0]?.textContent).toBe("正文1");

  // A link is a line, its title and host, not a square thumbnail.
  await act(async () => change([block("a".repeat(64), "link", { url: "https://www.example.org/talk" })]));
  await vi.waitFor(() => expect(box.querySelector(".arm-h a")?.textContent).toBe("全部 1"));
  expect(box.querySelector(".arm-g")).toBeNull();
  const line = box.querySelector(".arm-lks .arm-lk");
  expect(line?.getAttribute("href")).toBe(`/archive/c/${CHAN}/b/${"a".repeat(64)}`);
  expect(line?.querySelector("b")?.textContent).toBe("标题a");
  expect(line?.querySelector("span")?.textContent).toBe("example.org");
});

test("an event with none: 添加素材 for someone who may add, nothing for anyone else or an unknown event", async () => {
  const may = await draw(archive([], true).api);
  expect(may.querySelector(".arm-h a")?.textContent).toBe("添加素材");
  expect(may.querySelector(".arm-g")).toBeNull();
  await act(async () => root?.unmount());

  const nobody = await draw(archive([block("8".repeat(64), "text", { state: "drop" })], false).api);
  expect(nobody.innerHTML).toBe("");
  await act(async () => root?.unmount());

  const unknown = await draw(archive([block("1".repeat(64), "text")], true).api, `${HOST}~other`);
  expect(unknown.innerHTML).toBe("");
});
