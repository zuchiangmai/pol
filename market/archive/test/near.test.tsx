// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import { hookOf } from "@pol/ui/testing";
import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { nearWatch } from "../src/client/lib/near.ts";
import { wallOf } from "../src/client/lib/wall.ts";
import { archiveOf } from "./screens/archive.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const { page, unmount } = await import("./screens/draw.tsx");

interface Seen {
  readonly root: Element | null | undefined;
  readonly margin: string | undefined;
  readonly watched: Set<Element>;
  readonly tell: (els: readonly Element[]) => void;
}

const observers: Seen[] = [];

const stubObserver = (): void => {
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      readonly watched = new Set<Element>();
      constructor(
        callback: (entries: { isIntersecting: boolean; target: Element }[]) => void,
        options?: { root?: Element | null; rootMargin?: string },
      ) {
        observers.push({
          root: options?.root,
          margin: options?.rootMargin,
          watched: this.watched,
          tell: (els) => callback(els.map((target) => ({ isIntersecting: true, target }))),
        });
      }
      observe(el: Element): void {
        this.watched.add(el);
      }
      unobserve(el: Element): void {
        this.watched.delete(el);
      }
      disconnect(): void {
        this.watched.clear();
      }
    },
  );
};

beforeEach(() => {
  observers.length = 0;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(data.NOW);
});

afterEach(async () => {
  await unmount();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

test("a wall asks for a cell's picture only once the cell comes near, and keeps it", async () => {
  stubObserver();
  const w = archiveOf({});
  const chan = w.chans.get(data.EVENT);
  if (!chan) throw new Error("missing event channel");
  const pics = wallOf(w, chan)
    .map((x) => x.b)
    .filter((b) => b.pic);
  expect(pics.length).toBeGreaterThan(1);
  const asked: string[] = [];
  const fileOf = (cid: string): string | undefined => {
    if (cid) asked.push(cid);
    return cid ? `blob:${cid}` : undefined;
  };
  const box = await page(`c/${data.EVENT}`, {}, undefined, [], { useArchive: hookOf(cell(w)), useFile: fileOf });
  const ofWall = (): string[] => [...new Set(asked.filter((cid) => pics.some((b) => b.pic === cid)))];
  expect(ofWall()).toEqual([]);
  expect(observers).toHaveLength(1);
  const io = observers[0];
  if (!io) throw new Error("no observer");
  expect(io.margin).toBe("150% 0px");
  expect(io.watched.size).toBe(box.querySelectorAll(".ar-wall > .ar-wc").length);

  const first = pics[0];
  const cellOf = (id: string): Element => {
    const el = box.querySelector(`.ar-wall > .ar-wc[data-block="${id}"]`);
    if (!el) throw new Error(`no cell ${id}`);
    return el;
  };
  if (!first) throw new Error("no picture");
  await act(async () => io.tell([cellOf(first.id)]));
  expect(ofWall()).toEqual([first.pic]);
  expect(cellOf(first.id).querySelector("img")?.getAttribute("src")).toBe(`blob:${first.pic}`);
  expect(io.watched.has(cellOf(first.id))).toBe(false);

  await act(async () => io.tell(pics.map((b) => cellOf(b.id))));
  expect(new Set(ofWall())).toEqual(new Set(pics.map((b) => b.pic)));
  await unmount();
  expect(io.watched.size).toBe(0);
});

test("the watcher is rooted at the box that scrolls, tells each element once, and without an observer tells at once", () => {
  stubObserver();
  const frame = document.createElement("div");
  frame.style.overflowY = "auto";
  const inner = document.createElement("div");
  const a = document.createElement("div");
  const b = document.createElement("div");
  inner.append(a, b);
  frame.append(inner);
  document.body.append(frame);
  const near = nearWatch();
  const told: string[] = [];
  near.track(a, () => told.push("a"));
  const stopB = near.track(b, () => told.push("b"));
  expect(observers).toHaveLength(1);
  expect(observers[0]?.root).toBe(frame);
  observers[0]?.tell([a, a]);
  expect(told).toEqual(["a"]);
  stopB();
  observers[0]?.tell([b]);
  expect(told).toEqual(["a"]);
  near.stop();
  expect(observers[0]?.watched.size).toBe(0);

  vi.stubGlobal("IntersectionObserver", undefined);
  const now: string[] = [];
  nearWatch().track(a, () => now.push("a"));
  expect(now).toEqual(["a"]);
});
