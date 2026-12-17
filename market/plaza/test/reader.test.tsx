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
