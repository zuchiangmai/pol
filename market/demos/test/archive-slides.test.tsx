// @vitest-environment happy-dom

import type { OpenedDeckSlides } from "@pol/ui-kit/deck-slides";
import { openDeckSlides } from "@pol/ui-kit/deck-slides";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { PaperCanvasPane } from "../src/client/paper-canvas.tsx";
import { type DemosDeliverable, deliverableToMarkdown } from "../src/model.ts";

vi.mock("@pol/ui-kit/deck-slides", () => ({ openDeckSlides: vi.fn() }));
beforeEach(() => {
  vi.stubGlobal("IntersectionObserver", undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const markdown = [
  "# The workshop",
  "Opening",
  "## Moving together @71:10 #1",
  "[71:15] **Start** at 12:15.",
  "![One](slide:2)",
  "![Two](slide:43)",
  "- [71:17] First",
  "> [1:11:20] Quoted",
  "~~~",
  "![Example](slide:10)",
  "~~~",
  "[71:30] End.",
].join("\n");
const pdf = { path: "deck.pdf", mime: "application/pdf", cid: "deck", size: 30 };
const draft: DemosDeliverable = {
  id: "draft",
  kind: "archive_batch",
  title: "The workshop",
  summary: "",
  createdAt: 1,
  body: JSON.stringify({ markdown, lead: "Opening", lang: "en" }),
  blobs: [{ path: "draft.md", mime: "text/markdown", cid: "text", size: 200 }, pdf],
};
function fixture() {
  const box = document.createElement("div");
  const root = createRoot(box);
  const readDeck = vi.fn(async (): Promise<Uint8Array> => new Uint8Array([1, 2]));
  const draw = vi.fn<OpenedDeckSlides["drawToCanvas"]>().mockResolvedValue(undefined);
  const close = vi.fn();
  vi.mocked(openDeckSlides)
    .mockReset()
    .mockResolvedValue({ count: 44, ratio: 0.5625, slideTexts: new Map(), drawToCanvas: draw, renderSlideJpeg: vi.fn(), close });
  function open(deliverable: DemosDeliverable) {
    flushSync(() =>
      root.render(
        <PaperCanvasPane
          job="original"
          deliverable={deliverable}
          deliverables={[deliverable]}
          receipts={[]}
          readDeck={readDeck}
          useFile={() => undefined}
          canManageCity
          busy={false}
          cityClosed={false}
          adopt={vi.fn()}
          go={vi.fn()}
          toast={vi.fn()}
          onSelectDeliverable={vi.fn()}
          onClose={vi.fn()}
          t={(key) => key}
        />,
      ),
    );
  }
  return { box, open, draw, close, readDeck, unmount: () => root.unmount() };
}

test.each([{ markdown, lead: "Opening", lang: "en" }, { items: [{ kind: "text", title: draft.title, text: markdown }] }])(
  "opens a saved Archive manuscript with the original PDF and keeps source anchors when copied",
  async (body) => {
    const ui = fixture();
    const saved = { ...draft, body: JSON.stringify(body) };
    try {
      ui.open(saved);
      expect(ui.box.querySelectorAll("figure")).toHaveLength(2);
      await vi.waitFor(() => expect(ui.draw.mock.calls.map(([page]) => page)).toEqual([2, 43]));
      expect(ui.readDeck).toHaveBeenCalledExactlyOnceWith("original", "draft", "deck");
      expect(openDeckSlides).toHaveBeenCalledTimes(1);
      expect(ui.box.querySelector("strong")?.textContent).toBe("Start");
      expect(ui.box.textContent?.match(/The workshop/g)).toHaveLength(1);
      expect(ui.box.textContent).toContain("at 12:15.");
      expect(ui.box.textContent).toContain("![Example](slide:10)");
      expect(ui.box.textContent).not.toMatch(/@71:10|#1|\[71:|\[1:11:|!One/);
      expect(ui.box.textContent).toContain("End.");
      expect(deliverableToMarkdown(saved)).toBe(markdown);
    } finally {
      ui.unmount();
    }
    expect(ui.close).toHaveBeenCalledOnce();
  },
);

test("missing or ambiguous PDFs keep captions without borrowing other attachments", () => {
  const ui = fixture();
  try {
    for (const blobs of [[], [pdf, { ...pdf, cid: "second" }]]) {
      ui.open({ ...draft, blobs });
      expect([...ui.box.querySelectorAll("figcaption")].map((n) => n.textContent)).toEqual(["One", "Two"]);
      expect(ui.box.querySelector("canvas")).toBeNull();
      expect(ui.box.textContent).toContain("End.");
    }
    ui.open({ ...draft, body: JSON.stringify({ items: [{ kind: "text", text: "A note at [71:15]" }] }) });
    expect(ui.box.textContent).toContain("[71:15]");
    expect(ui.readDeck).not.toHaveBeenCalled();
  } finally {
    ui.unmount();
  }
});

test("an invalid page cannot show the last slide, and changing drafts closes the PDF", async () => {
  const ui = fixture();
  try {
    ui.open({ ...draft, body: JSON.stringify({ markdown: "![Good](slide:1)\n![Invalid](slide:45)" }) });
    await vi.waitFor(() => expect(ui.draw).toHaveBeenCalledOnce());
    expect(ui.draw.mock.calls[0]?.[0]).toBe(1);
    expect(ui.box.textContent).toContain("Invalid");
    ui.open({ ...draft, id: "different", blobs: [] });
    expect(ui.close).toHaveBeenCalledOnce();
    expect(ui.box.querySelector("canvas")).toBeNull();
  } finally {
    ui.unmount();
  }
});

test("retry recovers a temporarily unavailable file and drawing errors keep the caption", async () => {
  const ui = fixture();
  try {
    ui.readDeck.mockRejectedValueOnce(new Error("Offline"));
    ui.draw.mockRejectedValueOnce(new Error("Bad page"));
    ui.open(draft);
    const retry = await vi.waitFor(() => {
      const button = [...ui.box.querySelectorAll("button")].find((b) => b.textContent === "Retry");
      if (!button) throw new Error("Missing retry");
      return button;
    });
    retry.click();
    await vi.waitFor(() => expect(ui.draw).toHaveBeenCalledTimes(2));
    expect(ui.readDeck).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => expect(ui.box.querySelectorAll("canvas")).toHaveLength(1));
    expect(ui.box.querySelector("figcaption")?.textContent).toBe("One");
  } finally {
    ui.unmount();
  }
});

test("closing while the file loads cannot draw into the next draft", async () => {
  const ui = fixture();
  let finish: (bytes: Uint8Array) => void = () => {};
  const pending = new Promise<Uint8Array>((resolve) => {
    finish = resolve;
  });
  try {
    ui.readDeck.mockReturnValueOnce(pending);
    ui.open(draft);
    await vi.waitFor(() => expect(ui.readDeck).toHaveBeenCalledOnce());
    ui.open({ ...draft, id: "other", body: JSON.stringify({ markdown: "~~~\n![Example](slide:2)\n~~~" }) });
    finish(new Uint8Array([1]));
    await pending;
    expect(ui.readDeck).toHaveBeenCalledOnce();
    expect(openDeckSlides).not.toHaveBeenCalled();
    expect(ui.box.querySelector("canvas")).toBeNull();
  } finally {
    ui.unmount();
  }
});
