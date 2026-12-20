// @vitest-environment happy-dom

import { applyLanguages, appWords } from "@pol/locale/words";
import { standardKit } from "@pol/ui/testing";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { WorkReader } from "../src/client/reader.tsx";
import type { PlazaWork, ShowcaseEvent } from "../src/model.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const base = { id: "item", blockId: "source", title: "Deck", at: 1000 };
const event: ShowcaseEvent = {
  id: "talk",
  title: "Reading circle",
  start: 1000,
  end: 2000,
  tz: "UTC",
  place: "",
  state: "ended",
  seriesKey: "",
  href: "",
  photos: [],
  realPhotos: 0,
  count: 1,
  people: 1,
  pinned: false,
  pinOrder: 0,
  explicit: "auto",
  shown: true,
};
const article: PlazaWork = {
  ...base,
  kind: "article",
  creator: [{ name: "Photographer" }],
  editions: [
    { key: "", lang: "en", title: "Shared conversations", creator: [{ name: "A", roleName: "Speaker" }] },
    { key: "zh-Hans", lang: "zh-Hans", title: "共同讨论", creator: [{ name: "B", roleName: "Writer" }] },
  ],
};
const useFile = vi.fn((cid: string) => (cid ? `blob:${cid}` : undefined));
const renderSlot = vi.fn((_name: string, owner: { readonly heading?: string }) => owner.heading ?? null);
const onEvent = vi.fn();
let root: Root;
let box: HTMLElement;
beforeEach(async () => {
  await applyLanguages(["en"]);
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
});
afterEach(() => {
  act(() => root.unmount());
  box.remove();
  vi.clearAllMocks();
});
function draw(work: PlazaWork, e?: ShowcaseEvent) {
  const page = { ...standardKit({ useFile }), t: appWords("plaza"), renderSlot };
  act(() => root.render(<WorkReader work={work} page={page} event={e} onEvent={onEvent} />));
}
function click(selector: string) {
  const button = box.querySelector<HTMLButtonElement>(selector);
  if (!button) throw new Error("Button not found");
  act(() => button.click());
}

test("uses interface language, sends the original Archive key and displays only edition credits", async () => {
  draw(article, event);
  expect(box.querySelector("h1")?.textContent).toBe("Shared conversations");
  expect(renderSlot).toHaveBeenLastCalledWith(
    "plaza.article",
    { blockId: "source", language: "", lang: "en" },
    expect.objectContaining({ entryKey: "archive" }),
  );
  expect(box.querySelector(".pz-credit")?.textContent).toBe("ASpeaker");
  expect(box.textContent).not.toContain("Photographer");
  click(".pz-related");
  expect(onEvent).toHaveBeenCalledOnce();
  await applyLanguages(["zh-Hans"]);
  draw(article);
  expect(box.querySelector("h1")?.textContent).toBe("共同讨论");
  expect(box.querySelector(".pz-credit b")?.textContent).toBe("B");
  expect(box.querySelector(".pz-related")).toBeNull();
  click('button[lang="en"]');
  expect(box.querySelector("h1")?.textContent).toBe("Shared conversations");
  draw({ ...article, id: "other" });
  expect(box.querySelector("h1")?.textContent).toBe("共同讨论");
  expect(useFile).not.toHaveBeenCalled();
});

test("photos expand, a broken image can be retried, and only the open video loads its file", () => {
  const cover = { cid: "picture", mime: "image/jpeg", w: 300, h: 200 };
  draw({ ...base, kind: "photo", cover });
  expect(box.querySelector(".pz-reader-meta small")?.textContent).toBe("Not credited");
  expect(box.querySelector("img")?.getAttribute("src")).toBe("blob:picture");
  click(".pz-enlarge");
  expect(box.querySelector("dialog[open] img")).not.toBeNull();
  click("dialog button");
  expect(box.querySelector("dialog[open]")).toBeNull();
  act(() => {
    box.querySelector("img")?.dispatchEvent(new Event("error"));
  });
  click(".pz-missing button");
  expect(box.querySelector(".pz-enlarge")).not.toBeNull();
  expect(useFile).not.toHaveBeenCalledWith("clip", "video/mp4");
  draw({ ...base, kind: "video", cover, video: { cid: "clip", mime: "video/mp4", durationMs: 6000 } });
  const node = box.querySelector("video");
  expect(node?.getAttribute("src")).toBe("blob:clip");
  expect(node?.getAttribute("poster")).toBe("blob:picture");
  expect(node?.hasAttribute("controls")).toBe(true);
  expect(node?.muted).toBe(true);
  expect(renderSlot).not.toHaveBeenCalled();
});

test("article titles lead into the text without a missing byline and link to the event afterwards", () => {
  draw({ ...article, editions: [{ key: "", lang: "en", title: "Shared conversations" }] }, event);
  expect(box.textContent).not.toContain("Not credited");
  expect(box.querySelector(".pz-reader-meta > :first-child")?.tagName).toBe("H1");
  expect(box.querySelector(".pz-paper + .pz-related")?.textContent).toContain(event.title);
  click(".pz-related");
  expect(onEvent).toHaveBeenCalledOnce();
});

test("direct Recap reader renders slide-less manuscripts with uncaptioned room photos, captioned figures, and Speaker/Editor roles without mounting plaza.article slot", async () => {
  const photoId = "a".repeat(64);
  const diagramId = "b".repeat(64);
  const slideLessRecap: PlazaWork = {
    id: "work:sleep-recap",
    blockId: "c".repeat(64),
    kind: "recap",
    title: "Fallback Title",
    at: 2000,
    photos: [
      { id: photoId, cid: "room-photo-cid", mime: "image/jpeg", w: 1600, h: 1066 },
      { id: diagramId, cid: "chart-photo-cid", mime: "image/png", w: 1200, h: 800 },
    ],
    editions: [
      {
        key: "en",
        lang: "en",
        cid: "recap-json-cid",
        title: "Card Title",
        creator: [
          { name: "Dr. Sid", roleName: "原讲者" },
          { name: "Editorial Desk", roleName: "Compiled by" },
        ],
      },
    ],
  };
  const readArticle = vi.fn(async () => ({
    title: "Why Cool Rooms Deepen Slow-Wave Sleep",
    lead: "Distal vasodilation governs sleep onset latency.",
    sections: [
      {
        t: 0,
        slide: 0,
        title: "Thermal Regulation",
        paragraphs: [
          { t: 5, text: "Core temperature drops before slow-wave sleep." },
          { t: 10, kind: "figure" as const, photo: photoId, text: "" },
          { t: 15, kind: "figure" as const, photo: diagramId, text: "Distal-proximal skin temperature gradient (N=24)." },
        ],
      },
    ],
  }));
  const page = { ...standardKit({ useFile }), t: appWords("plaza"), renderSlot, readArticle };
  await act(async () => {
    root.render(<WorkReader work={slideLessRecap} page={page} event={event} onEvent={onEvent} />);
  });
  expect(renderSlot).not.toHaveBeenCalled();
  expect(readArticle).toHaveBeenCalledWith("recap-json-cid", undefined);
  expect(box.querySelector("h1")?.textContent).toBe("Why Cool Rooms Deepen Slow-Wave Sleep");
  expect(box.querySelector(".lead")?.textContent).toBe("Distal vasodilation governs sleep onset latency.");
  const credits = [...box.querySelectorAll(".pz-credit")].map((el) => el.textContent);
  expect(credits).toEqual(["Dr. SidSpeaker", "Editorial DeskEditor"]);
  const figures = [...box.querySelectorAll(".pz-paper figure")];
  expect(figures).toHaveLength(2);
  expect(figures[0]?.querySelector("img")?.getAttribute("src")).toBe("blob:room-photo-cid");
  expect(figures[0]?.querySelector("figcaption")).toBeNull();
  expect(figures[1]?.querySelector("img")?.getAttribute("src")).toBe("blob:chart-photo-cid");
  expect(figures[1]?.querySelector("figcaption")?.textContent).toBe("Distal-proximal skin temperature gradient (N=24).");
});

test("RecapManuscript renders hero cover from work.cover without photos entry, falls back to RASL path, and skips duplicate cover when already inline", async () => {
  const coverCid = "bafkreiplazaherocover00000000000000000000000000000000000000";
  const recapWithCover: PlazaWork = {
    id: "work:hero-cover-recap",
    blockId: "d".repeat(64),
    kind: "recap",
    title: "Card Fallback Title",
    at: 3000,
    cover: { cid: coverCid, mime: "image/jpeg", w: 1600, h: 900 },
    editions: [{ key: "en", lang: "en", cid: "hero-recap-json", title: "Edition Title" }],
  };
  const coldUseFile = vi.fn(() => undefined);
  const readArticle = vi.fn(async () => ({
    title: "Hero Cover Recap",
    lead: "Cover renders above lead even with no arc/file photo list.",
    sections: [
      {
        t: 0,
        slide: 0,
        title: "Opening",
        paragraphs: [{ t: 1, text: "First chapter paragraph." }],
      },
    ],
  }));

  const page = { ...standardKit({ useFile: coldUseFile }), t: appWords("plaza"), renderSlot, readArticle };
  await act(async () => {
    root.render(<WorkReader work={recapWithCover} page={page} event={undefined} onEvent={onEvent} />);
  });

  const coverFigures = [...box.querySelectorAll('.pz-paper figure[data-cover="true"]')];
  expect(coverFigures).toHaveLength(1);
  expect(coverFigures[0]?.querySelector("img")?.getAttribute("src")).toBe(`/.well-known/rasl/${coverCid}`);
  expect(coverFigures[0]?.querySelector("figcaption")).toBeNull();

  const readInlineSameCover = vi.fn(async () => ({
    title: "Hero Cover Recap",
    lead: "Cover already appears inline.",
    sections: [
      {
        t: 0,
        slide: 0,
        title: "Opening",
        paragraphs: [
          { t: 1, kind: "figure" as const, cid: coverCid, text: "Inline hero image" },
          { t: 2, text: "First chapter paragraph." },
        ],
      },
    ],
  }));
  const dedupPage = { ...standardKit({ useFile }), t: appWords("plaza"), renderSlot, readArticle: readInlineSameCover };
  await act(async () => {
    root.render(
      <WorkReader work={{ ...recapWithCover, id: "work:hero-cover-dedup" }} page={dedupPage} event={undefined} onEvent={onEvent} />,
    );
  });

  expect(box.querySelectorAll('.pz-paper figure[data-cover="true"]')).toHaveLength(0);
  expect(box.querySelectorAll(".pz-paper figure")).toHaveLength(1);
});
