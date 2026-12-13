// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import { hookOf } from "@pol/ui/testing";
import { act } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { Deck } from "../src/client/lib/deck.ts";
import { archiveOf } from "./screens/archive.ts";
import { DOC } from "./screens/data.ts";
import { click, page, unmount } from "./screens/draw.tsx";

afterEach(async () => {
  await unmount();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

const open = (openDeck: () => Promise<Deck>, available = true, previews = false, reads: string[] = []) => {
  const w = archiveOf({});
  const file = w.blocks.get(DOC);
  if (!file) throw new Error("missing fixture");
  const blocks = new Map(w.blocks).set(DOC, {
    ...file,
    pages: 79,
    ...(previews ? { previewPages: [1, 2, 3].map((n) => ({ cid: `page${n}`, type: "image/webp", w: 1280, h: 720, size: 2000 })) } : {}),
    files: [
      {
        file: "slides",
        name: "slides.pptx",
        type: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        size: 25_000_000,
      },
    ],
  });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(640);
  return page(`b/${DOC}`, {}, undefined, [], {
    useArchive: hookOf(cell({ ...w, blocks })),
    useFile: (cid) => {
      if (cid) reads.push(cid);
      return cid && (available || cid !== "slides") ? `blob:${cid}` : undefined;
    },
    fileUrl: async (cid) => {
      reads.push(cid);
      return available ? { url: `blob:${cid}`, release: () => {} } : undefined;
    },
    openDeck,
  });
};

const deck = (draw: Deck["draw"]): Deck => ({
  kind: "pptx",
  count: 79,
  ratio: () => 9 / 16,
  draw,
  text: async () => "",
  cover: async () => null,
  close: vi.fn(),
});

test("cover survives the blank iframe load, then yields to page one once its content loads", async () => {
  let ready = () => {};
  const wait = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const source = deck(async (i, el) => {
    await wait;
    if ("srcdoc" in el) el.srcdoc = `<p>Slide ${i + 1}</p>`;
  });
  const box = await open(async () => source, false);
  const first = box.querySelector(".ar-dslide");
  const cover = () => first?.querySelector("img")?.getAttribute("src");
  expect(cover()).toBe("blob:bafy-cover");
  expect(first?.getAttribute("aria-busy")).toBe("true");
  expect(box.querySelector(".ar-ftop [download]")).toBeNull();
  const frame = first?.querySelector("iframe");
  if (!frame) throw new Error("missing first frame");
  await act(async () => {
    frame.dispatchEvent(new Event("load"));
  });
  expect(cover()).toBe("blob:bafy-cover");
  await act(async () => ready());
  expect(frame.srcdoc).toContain("Slide 1");
  await act(async () => {
    frame.dispatchEvent(new Event("load"));
  });
  expect(first?.getAttribute("aria-busy")).toBe("false");
  expect(cover()).toBeUndefined();
});

test("jumping to a distant page skips intermediate slides and releases offscreen frames", async () => {
  const draw = vi.fn<Deck["draw"]>();
  const source = deck(draw);
  const reads: string[] = [];
  const box = await open(async () => source, true, false, reads);
  expect(box.querySelectorAll(".ar-dslide iframe")).toHaveLength(3);
  expect(draw.mock.calls.map(([i]) => i)).toEqual([0, 1, 2]);
  expect(reads).not.toContain("slides");
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  await act(async () => click(box, ".ar-ftop button:last-child"));
  expect(reads).toContain("slides");
  const select = box.querySelector(".ar-ftop select");
  if (!(select instanceof HTMLSelectElement)) throw new Error("missing page picker");
  await act(async () => {
    select.selectedIndex = 49;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(box.querySelector(".ar-dslide iframe")?.closest(".ar-dslide")).not.toBe(box.querySelector(".ar-dslide"));
  expect(box.querySelectorAll(".ar-dslide iframe").length).toBeLessThan(7);
  expect(draw.mock.calls.map(([i]) => i)).toContain(49);
  expect(draw.mock.calls.map(([i]) => i)).not.toContain(30);
  await unmount();
  expect(source.close).toHaveBeenCalledTimes(1);
});

test("retry reopens an unavailable file without leaving the reader", async () => {
  const openDeck = vi
    .fn<() => Promise<Deck>>()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue(deck(() => {}));
  const box = await open(openDeck);
  expect(box.querySelector(".ar-fread button")).not.toBeNull();
  await act(async () => click(box, ".ar-fread .ar-fill-why button"));
  expect(openDeck).toHaveBeenCalledTimes(2);
  expect(box.querySelector(".ar-dslide iframe")).not.toBeNull();
});

test("scrolling renders the new viewport and drops the previous one before a late draw settles", async () => {
  let notify = (_slide: Element) => {};
  const watched = new Set<Element>();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: (entries: { target: Element; isIntersecting: boolean; intersectionRatio: number }[]) => void) {
        notify = (slide) =>
          callback(
            [...watched].map((target) => ({ target, isIntersecting: slide === target, intersectionRatio: slide === target ? 1 : 0 })),
          );
      }
      observe(el: Element) {
        watched.add(el);
      }
      disconnect() {
        watched.clear();
      }
    },
  );
  let fail = () => {};
  const pending = new Promise<void>((_, reject) => {
    fail = () => reject(new Error("late"));
  });
  const source = deck((i) => (i === 0 ? pending : undefined));
  const box = await open(async () => source);
  const slides = box.querySelectorAll(".ar-dslide");
  const target = slides[35];
  if (!target) throw new Error("missing slide");
  expect(watched.size).toBe(79);
  await act(async () => notify(target));
  expect(slides[0]?.querySelector("iframe")).toBeNull();
  expect(target.querySelector("iframe")).not.toBeNull();
  expect(box.querySelectorAll(".ar-dslide iframe")).toHaveLength(4);
  await act(async () => fail());
  expect(box.querySelector(".ar-dbad")).toBeNull();
  await unmount();
  expect(watched.size).toBe(0);
});

test("the opening previews do not read the original until a page beyond the images is requested", async () => {
  const load = vi.fn(async () => deck(vi.fn()));
  const reads: string[] = [];
  const box = await open(load, true, true, reads);
  expect(reads).not.toContain("slides");
  expect(load).not.toHaveBeenCalled();
  expect([...box.querySelectorAll(".ar-dslide img")].map((p) => p.getAttribute("src"))).toEqual(["blob:page1", "blob:page2", "blob:page3"]);
  const select = box.querySelector(".ar-ftop select");
  if (!(select instanceof HTMLSelectElement)) throw new Error("missing page picker");
  await act(async () => {
    select.selectedIndex = 49;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(load).toHaveBeenCalledTimes(1);
  expect(box.querySelectorAll(".ar-dslide")[49]?.querySelector("iframe")).not.toBeNull();
});

test("an unavailable preview falls back to the local original", async () => {
  const load = vi.fn(async () => deck(vi.fn()));
  const box = await open(load, false, true);
  expect(load).toHaveBeenCalledTimes(1);
  expect(box.querySelector(".ar-dslide iframe")).not.toBeNull();
});

test("jumping beyond the opening images keeps them readable and shows any retry on the failed page", async () => {
  const draw = vi.fn<Deck["draw"]>();
  const load = vi.fn<() => Promise<Deck>>().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(deck(draw));
  const box = await open(load, true, true);
  const select = box.querySelector(".ar-ftop select");
  if (!(select instanceof HTMLSelectElement)) throw new Error("missing page picker");
  await act(async () => {
    select.selectedIndex = 3;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const slides = box.querySelectorAll(".ar-dslide");
  expect(slides[2]?.querySelector("img")).not.toBeNull();
  expect(slides[3]?.querySelector(".ar-dbad button")).not.toBeNull();
  await act(async () => click(box, ".ar-dbad button"));
  expect(load).toHaveBeenCalledTimes(2);
  expect(draw.mock.calls.map(([i]) => i)).toEqual([3, 4, 5]);
  expect(slides[2]?.querySelector("img")).not.toBeNull();
});
