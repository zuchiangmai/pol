// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import { hookOf } from "@pol/ui/testing";
import { act } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { Deck } from "../src/client/lib/deck.ts";
import { openingPages } from "../src/client/lib/opening-pages.ts";
import type { ArchiveFace } from "../src/client/store.ts";
import { archiveOf } from "./screens/archive.ts";
import { DOC } from "./screens/data.ts";
import { click, page, unmount } from "./screens/draw.tsx";

afterEach(async () => {
  await unmount();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

const open = (
  openDeck: ArchiveFace["openDeck"],
  available = true,
  previews = false,
  reads: string[] = [],
  openings?: ArchiveFace["openings"],
  priv = false,
) => {
  const w = archiveOf({});
  const file = w.blocks.get(DOC);
  if (!file) throw new Error("missing fixture");
  const blocks = new Map(w.blocks).set(DOC, {
    ...file,
    private: priv,
    ...(openings ? { pic: "" } : {}),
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
    ...(openings ? { openings } : {}),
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

const cached = () => ({
  read: vi.fn(async () => [1, 2, 3].map((i) => ({ src: `data:image/webp;base64,AAA${i}`, w: 1280, h: 720 }))),
  save: vi.fn(async () => {}),
});

test("reopening a public legacy file shows local pages offline and reads its original only beyond them", async () => {
  const load = vi.fn(async () => deck(vi.fn()));
  const images = cached();
  const box = await open(load, false, false, [], images);
  expect(images.read).toHaveBeenCalledWith("slides");
  expect(load).not.toHaveBeenCalled();
  expect(box.querySelector(".ar-dslide img")?.getAttribute("src")).toBe("data:image/webp;base64,AAA1");
  const picker = box.querySelector(".ar-ftop select") as HTMLSelectElement;
  await act(async () => {
    picker.selectedIndex = 49;
    picker.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(load).toHaveBeenCalledTimes(1);
  expect(box.querySelectorAll(".ar-dslide")[49]?.querySelector("iframe")).not.toBeNull();
});

test("a broken local image falls through to the verified file", async () => {
  const load = vi.fn(async () => deck(vi.fn()));
  const box = await open(load, false, false, [], cached());
  expect(load).not.toHaveBeenCalled();
  await act(async () => {
    box.querySelector(".ar-dslide img")?.dispatchEvent(new Event("error"));
  });
  expect(load).toHaveBeenCalledTimes(1);
  expect(box.querySelector(".ar-dslide iframe")).not.toBeNull();
});

test("a legacy slide names the file while waiting and warms local pages only after a real draw", async () => {
  const images = cached();
  images.read.mockResolvedValue([]);
  let finish = () => {};
  const draw = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const file = deck(async (_i, el) => {
    await draw;
    if ("srcdoc" in el) el.srcdoc = "<p>first</p>";
  });
  let resolveFile = (_d: Deck) => {};
  const pending = new Promise<Deck>((resolve) => {
    resolveFile = resolve;
  });
  const box = await open(() => pending, false, false, [], images);
  const first = box.querySelector(".ar-dslide");
  expect(first?.textContent).toContain("讲稿");
  expect(first?.textContent).toContain("MB");
  expect(images.save).not.toHaveBeenCalled();
  await act(async () => resolveFile(file));
  expect(images.save).not.toHaveBeenCalled();
  await act(async () => finish());
  await act(async () => {
    first?.querySelector("iframe")?.dispatchEvent(new Event("load"));
  });
  expect(images.save).toHaveBeenCalledWith("slides", file);
  expect(first?.textContent).not.toContain("讲稿");
});

test.each([
  [true, false],
  [false, true],
])("private files and signed previews skip local derivatives (private %s, signed %s)", async (priv, signed) => {
  const images = cached();
  const file = deck((_i, el) => {
    if ("srcdoc" in el) el.srcdoc = "<p>first</p>";
  });
  const box = await open(async () => file, true, signed, [], images, priv);
  await act(async () => {
    box.querySelector(".ar-dslide iframe")?.dispatchEvent(new Event("load"));
  });
  expect(images.read).not.toHaveBeenCalled();
  expect(images.save).not.toHaveBeenCalled();
});

function slowPreview() {
  const src = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ncfoAAAAASUVORK5CYII=";
  let release = () => {};
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.stubGlobal("caches", {
    open: async () => ({
      match: async () => {
        await ready;
        return new Response(JSON.stringify([{ src, w: 1280, h: 720 }]));
      },
    }),
  });
  const delay = globalThis.setTimeout;
  let expired: (() => void) | undefined;
  vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number, ...args: unknown[]) => {
    if (ms !== 120) return delay(fn, ms, ...args);
    expired = fn;
    return delay(fn, 60_000);
  }) as typeof setTimeout);
  return {
    release,
    src,
    expire: () => {
      if (!expired) throw new Error("Missing 120 ms fallback");
      expired();
    },
  };
}

test("a blocked cache starts the file after 120 ms but can still show its image first", async () => {
  const { release, src, expire } = slowPreview();
  let finish = (_d: Deck) => {};
  const load = vi.fn(
    () =>
      new Promise<Deck>((resolve) => {
        finish = resolve;
      }),
  );
  const box = await open(load, false, false, [], openingPages());
  expect(load).not.toHaveBeenCalled();
  await act(async () => expire());
  expect(load).toHaveBeenCalledTimes(1);
  await act(async () => release());
  expect(box.querySelector(".ar-dslide img")?.getAttribute("src")).toBe(src);
  const file = deck(vi.fn());
  await act(async () => finish(file));
  const picker = box.querySelector(".ar-ftop select") as HTMLSelectElement;
  await act(async () => {
    picker.selectedIndex = 49;
    picker.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(box.querySelectorAll(".ar-dslide")[49]?.querySelector("iframe")).not.toBeNull();
  expect(load).toHaveBeenCalledTimes(1);
});

test("late cached images never replace a slide already rendered from the original", async () => {
  const { release, expire } = slowPreview();
  const file = deck((_i, el) => {
    if ("srcdoc" in el) el.srcdoc = "<p>first</p>";
  });
  const box = await open(async () => file, false, false, [], openingPages());
  await act(async () => expire());
  const frame = box.querySelector(".ar-dslide iframe");
  expect(frame).not.toBeNull();
  await act(async () => {
    frame?.dispatchEvent(new Event("load"));
  });
  await act(async () => release());
  expect(box.querySelector(".ar-dslide iframe")).toBe(frame);
  expect(box.querySelector(".ar-dslide img")).toBeNull();
});
