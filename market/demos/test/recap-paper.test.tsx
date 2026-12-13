// @vitest-environment happy-dom

import { type RecapSource, recapSlidesHref } from "@pol/app-kit";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { PaperCanvasPane } from "../src/client/paper-canvas.tsx";
import { type DemosDeliverable, deliverableToCleanArticleText, deliverableToMarkdown } from "../src/model.ts";

const ref = "did:zu:host~slides";
const source: RecapSource = {
  id: "a9".repeat(16),
  from: [ref],
  event: "did:zu:host~talk",
  slideCount: 150,
  pictures: [1, 2].map((slide) => ({ cid: `page-${slide}`, mime: "image/png", size: 42, ref, slide })),
};
const manuscript: DemosDeliverable = {
  id: "source",
  kind: "post_article",
  title: "A public garden",
  summary: "Editorial summary",
  createdAt: 1,
  blobs: [],
  body: JSON.stringify({
    edition: "manuscript",
    verbatim: true,
    slideCount: 150,
    blocks: [
      { kind: "image", cid: "page-1", slide: 1, timeLabel: "0:01" },
      { kind: "paragraph", timeLabel: "0:04", text: "[0:04] A · **Hello**\n[0:09] B · We brought seeds." },
      { kind: "image", cid: "page-2", slide: 2 },
      { kind: "paragraph", timeLabel: "1:02", text: "[1:02] A · Thank you." },
    ],
  }),
};
const story: DemosDeliverable = {
  ...manuscript,
  id: "edited",
  title: "A neighborhood shares its seeds",
  body: JSON.stringify({
    edition: "story",
    blocks: [
      { kind: "image", cid: "page-2", caption: "Sharing seeds" },
      { kind: "paragraph", text: "The garden began at one kitchen table." },
    ],
  }),
};

function open(drafts: DemosDeliverable[], paired: boolean) {
  const box = document.createElement("div");
  const root = createRoot(box);
  const go = vi.fn();
  const toast = vi.fn();
  function select(id: string) {
    const deliverable = drafts.find((d) => d.id === id);
    if (!deliverable) throw new Error("Missing edition");
    flushSync(() =>
      root.render(
        <PaperCanvasPane
          job="garden"
          pair={paired ? "/post/recap/garden" : undefined}
          source={paired ? source : undefined}
          deliverable={deliverable}
          deliverables={drafts}
          receipts={[]}
          useFile={(cid) => `/file/${cid}`}
          canManageCity
          busy={false}
          cityClosed={false}
          adopt={vi.fn()}
          go={go}
          toast={toast}
          onSelectDeliverable={select}
          onClose={vi.fn()}
          t={(key, data) => key.replace("{count}", String(data?.count))}
        />,
      ),
    );
  }
  const button = (label: string) => [...box.querySelectorAll("button")].find((b) => b.textContent === label);
  return { box, button, select, go, toast, close: () => root.unmount() };
}

test("a single illustrated draft keeps its images and offers no fabricated second edition", () => {
  const paper = open([story], false);
  try {
    paper.select(story.id);
    expect(paper.box.querySelector("figure")).not.toBeNull();
    expect(paper.box.querySelector("[data-edition]")).toBeNull();
    expect(paper.button("Save Draft")).toBeDefined();
  } finally {
    paper.close();
  }
});

test("the paired reader shows original lines, opens the full deck and hands the selected edition to Post", () => {
  const paper = open([story, manuscript], true);
  const { box, go, button } = paper;
  try {
    paper.select(manuscript.id);
    expect([...box.querySelectorAll("[data-edition]")].map((el) => el.textContent)).toEqual(["Slides + Transcript", "Edited Article"]);
    expect(button("Slides + Transcript")?.getAttribute("aria-pressed")).toBe("true");
    expect([...box.querySelectorAll("figure img")].map((el) => el.getAttribute("src"))).toEqual(["/file/page-1", "/file/page-2"]);
    expect([...box.querySelectorAll("time")].map((el) => el.textContent)).toEqual(["0:01", "0:04", "0:09", "1:02"]);
    expect(box.querySelectorAll("figcaption time")).toHaveLength(1);
    expect(box.textContent).toContain("A · **Hello**");
    expect(box.textContent).not.toContain("Editorial summary");
    expect(box.querySelector("a")?.getAttribute("href")).toBe(recapSlidesHref(ref));
    expect(box.querySelector("a")?.textContent).toContain("150");
    button("Open in Post")?.click();
    expect(go).toHaveBeenLastCalledWith("/post/recap/garden/manuscript");
    button("Edited Article")?.click();
    expect(box.textContent).toContain("The garden began at one kitchen table.");
    expect(box.textContent).not.toContain("A · **Hello**");
    expect(box.querySelectorAll("figure")).toHaveLength(1);
    expect(box.querySelector("a")).toBeNull();
    button("Open in Post")?.click();
    expect(go).toHaveBeenLastCalledWith("/post/recap/garden/story");
  } finally {
    paper.close();
  }
});

test("both copy formats preserve every source timestamp exactly once", () => {
  for (const text of [deliverableToCleanArticleText(manuscript), deliverableToMarkdown(manuscript)]) {
    expect(text.match(/\[\d+:\d+\]/g)).toEqual(["[0:04]", "[0:09]", "[1:02]"]);
    expect(text).not.toContain("Editorial summary");
  }
});

test("the reader only confirms copying when clipboard access succeeds", async () => {
  const paper = open([story], false);
  const write = vi.spyOn(navigator.clipboard, "writeText").mockRejectedValueOnce(new Error("Unavailable"));
  try {
    paper.select(story.id);
    paper.button("Copy Text")?.click();
    await vi.waitFor(() => expect(paper.toast).toHaveBeenCalledWith("Couldn’t copy.", true));
    expect(paper.button("Copied")).toBeUndefined();
    write.mockResolvedValueOnce();
    paper.button("Copy Text")?.click();
    await vi.waitFor(() => expect(paper.button("Copied")).toBeDefined());
  } finally {
    write.mockRestore();
    paper.close();
  }
});
