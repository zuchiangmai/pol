// @vitest-environment happy-dom

import type { RecapSource } from "@pol/app-kit";
import type { ComponentProps } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { PaperCanvasPane } from "../src/client/paper-canvas.tsx";
import { type DemosDeliverable, deliverableToCleanArticleText, deliverableToMarkdown, previewDeliverable } from "../src/model.ts";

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

type Options = Partial<
  Pick<
    ComponentProps<typeof PaperCanvasPane>,
    "source" | "archiveRecap" | "cityClosed" | "canManageCity" | "busy" | "canReceive" | "imported"
  >
>;
type ArchiveRecap = NonNullable<Options["archiveRecap"]>;

function open(drafts: DemosDeliverable[], paired: boolean, options: Options = {}) {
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
          imported
          canReceive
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
          {...options}
        />,
      ),
    );
  }
  const button = (label: string) => [...box.querySelectorAll("button")].find((b) => b.textContent === label);
  return { box, button, select, go, toast, close: () => root.unmount() };
}

const storyZh: DemosDeliverable = {
  ...manuscript,
  id: "edited-zh",
  title: "社区一起分享种子",
  body: JSON.stringify({
    lang: "zh-Hans",
    lead: "一场从厨房餐桌开始的种子交换。",
    blocks: [
      { kind: "image", cid: "page-2", caption: "分享种子" },
      { kind: "paragraph", text: "花园最初是从一张厨房餐桌开始的。" },
    ],
  }),
};

test("a single illustrated draft keeps its images and offers no fabricated second edition", () => {
  const paper = open([story], false);
  try {
    paper.select(story.id);
    expect(paper.box.querySelector("figure")).not.toBeNull();
    expect(paper.box.querySelector("[data-lang]")).toBeNull();
    expect(paper.button("Save Draft")).toBeDefined();
  } finally {
    paper.close();
  }
});

test("previewDeliverable does not duplicate summary as both lead and body paragraph", () => {
  const emptyShell: DemosDeliverable = {
    id: "empty-shell",
    kind: "post_article",
    title: "Posture Notes",
    summary: "Single summary line",
    createdAt: 1,
    blobs: [],
    body: JSON.stringify({ title: "Posture Notes", blocks: [] }),
  };
  const preview = previewDeliverable(emptyShell);
  expect(preview.kind).toBe("post_article");
  if (preview.kind === "post_article") {
    expect(preview.lead).toBe("Single summary line");
    expect(preview.blocks).toEqual([]);
  }
});

test("the bilingual reader switches between English and Chinese and hands the selected language to Post", () => {
  const paper = open([story, storyZh], true);
  const { box, go, button } = paper;
  try {
    paper.select(story.id);
    expect([...box.querySelectorAll("[data-lang]")].map((el) => el.textContent)).toEqual(["English", "简体中文"]);
    expect(button("English")?.getAttribute("aria-pressed")).toBe("true");
    expect(box.textContent).toContain("The garden began at one kitchen table.");
    expect(box.querySelectorAll("figure")).toHaveLength(1);
    button("Open in Post")?.click();
    expect(go).toHaveBeenLastCalledWith("/post/recap/garden/en");
    button("简体中文")?.click();
    expect(box.textContent).toContain("花园最初是从一张厨房餐桌开始的。");
    expect(box.textContent).not.toContain("The garden began at one kitchen table.");
    button("Open in Post")?.click();
    expect(go).toHaveBeenLastCalledWith("/post/recap/garden/zh-Hans");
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

const recorded = { ...source, from: [ref, "did:zu:host~audio"], audio: "recording" };
const archived = {
  id: "garden",
  code: "garden",
  channelId: "recording",
  href: "/archive/b/garden?article=zh-Hans",
  created: true,
  articleCreated: true,
  pending: false,
  delivery: { state: "verified" as const, body: "garden", total: 1, images: [], waiting: [], failed: [] },
  sections: 2,
  lang: "zh-Hans",
};
const dialog = () => document.querySelector('[role="dialog"]');
const action = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((b) => b.textContent === label);

test("Archive accepts both slide-paired and slide-less recorded Recaps while rejecting unrecorded or closed sessions", () => {
  const archiveRecap = vi.fn<ArchiveRecap>();
  for (const options of [
    { source: recorded },
    { archiveRecap, source },
    { archiveRecap, source: { ...recorded, from: [] } },
    { archiveRecap, source: { ...source, from: recorded.from } },
    { archiveRecap, source: recorded, cityClosed: true },
    { archiveRecap, source: recorded, canManageCity: false },
  ]) {
    const paper = open([story, manuscript], true, options);
    try {
      paper.select(story.id);
      expect(paper.button("Add to Archive")).toBeUndefined();
      expect(paper.button("Open in Post")).toBeDefined();
    } finally {
      paper.close();
    }
  }
  const slidelessStory: DemosDeliverable = {
    ...story,
    body: JSON.stringify({
      edition: "story",
      blocks: [{ kind: "paragraph", text: "The garden began at one kitchen table." }],
    }),
  };
  const slideless = open([slidelessStory], true, {
    archiveRecap,
    source: { ...recorded, from: ["did:zu:host~audio"], pictures: [], slideCount: 0 },
  });
  const busy = open([story, manuscript], true, { archiveRecap, source: recorded, busy: true });
  const unpaired = open([story], false, { archiveRecap, source: recorded });
  try {
    slideless.select(slidelessStory.id);
    expect(slideless.button("Add to Archive")?.disabled).toBe(false);
    expect(slideless.box.querySelector(".dm-paper-kind")?.textContent).toBe("Recap");
    busy.select(story.id);
    expect(busy.button("Add to Archive")?.disabled).toBe(true);
    unpaired.select(story.id);
    expect(unpaired.button("Add to Archive")).toBeUndefined();
    expect(unpaired.box.querySelector(".dm-paper-kind")?.textContent).toBe("Article");
  } finally {
    slideless.close();
    busy.close();
    unpaired.close();
  }
  expect(archiveRecap).not.toHaveBeenCalled();
});

test("on-site event room photos omit visible figcaption while slide figures render captions", () => {
  const roomRef = "did:zu:host~room";
  const mixedSource: RecapSource = {
    ...recorded,
    from: ["did:zu:host~audio", ref, roomRef],
    pictures: [
      { cid: "page-2", mime: "image/png", size: 42, ref, slide: 2 },
      { cid: "room-1", mime: "image/jpeg", size: 84, ref: roomRef },
    ],
  };
  const mixedDraft: DemosDeliverable = {
    ...story,
    body: JSON.stringify({
      lang: "en",
      lead: "A neighborhood shares its seeds.",
      blocks: [
        { kind: "image", cid: "room-1", caption: "Should stay hidden on room photo" },
        { kind: "paragraph", text: "The garden began at one kitchen table." },
        { kind: "image", cid: "page-2", slide: 2, caption: "Seed germination rate across cohorts" },
      ],
    }),
  };
  const paper = open([mixedDraft], true, { source: mixedSource });
  try {
    paper.select(mixedDraft.id);
    const captions = [...paper.box.querySelectorAll("figcaption")].map((el) => el.textContent);
    expect(captions).toEqual(["Seed germination rate across cohorts"]);
  } finally {
    paper.close();
  }
});

test("only the story offers public addition, confirms its language, submits once and opens that Archive article", async () => {
  let finish = () => {};
  const archiveRecap = vi.fn<ArchiveRecap>().mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ ok: true, data: archived });
      }),
  );
  const paper = open([story, manuscript], true, { archiveRecap, source: recorded });
  try {
    paper.select(manuscript.id);
    expect(paper.button("Add to Archive")).toBeUndefined();
    paper.select(story.id);
    expect(paper.button("Add to Archive")).toBeDefined();
    paper.button("Add to Archive")?.click();
    await vi.waitFor(() => expect(dialog()?.textContent).toContain(story.title));
    expect(dialog()?.textContent).toContain(
      "The Recap and linked sources will be public, including the assistant’s model and operator when known.",
    );
    expect(dialog()?.textContent).toContain("Credit me publicly for editing with Demos");
    const editor = dialog()?.querySelector<HTMLButtonElement>('[role="switch"]');
    expect(editor?.getAttribute("aria-checked")).toBe("false");
    editor?.click();
    await vi.waitFor(() => expect(editor?.getAttribute("aria-checked")).toBe("true"));
    expect(dialog()?.querySelector("select")?.value).toBe("en");
    action("Cancel")?.click();
    await vi.waitFor(() => expect(dialog()).toBeNull());
    expect(archiveRecap).not.toHaveBeenCalled();
    paper.button("Add to Archive")?.click();
    await vi.waitFor(() => expect(dialog()).not.toBeNull());
    expect(dialog()?.querySelector('[role="switch"]')?.getAttribute("aria-checked")).toBe("false");
    const language = dialog()?.querySelector("select");
    if (!language) throw new Error("Missing language choice");
    language.value = "zh-Hans";
    language.dispatchEvent(new Event("change", { bubbles: true }));
    const publish = action("Publish");
    publish?.click();
    publish?.click();
    await vi.waitFor(() => expect(action("Adding…")?.disabled).toBe(true));
    expect(archiveRecap).toHaveBeenCalledTimes(1);
    expect(archiveRecap).toHaveBeenCalledWith({ job: "garden", deliverableId: story.id, lang: "zh-Hans" });
    expect(paper.button("Open Archive")).toBeUndefined();
    finish();
    await vi.waitFor(() => expect(paper.button("Open Archive")).toBeDefined());
    expect(dialog()).toBeNull();
    expect(paper.button("Add to Archive")).toBeUndefined();
    paper.button("Open Archive")?.click();
    expect(paper.go).toHaveBeenLastCalledWith(archived.href);
    paper.button("Open in Post")?.click();
    expect(paper.go).toHaveBeenLastCalledWith("/post/recap/garden");
  } finally {
    paper.close();
  }
});

test("a saved Recap opens publicly only after the current body and every image appear on the guest page", async () => {
  const result = {
    ...archived,
    pending: true,
    lang: "en",
    href: "/archive/b/garden?article=en",
    delivery: { state: "uploading" as const, body: "new", images: ["cover", "photo"], total: 3, waiting: ["photo"], failed: [] },
  };
  const archiveRecap = vi.fn<ArchiveRecap>().mockResolvedValue({ ok: true, data: result });
  const read = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(
      new Response('<article data-archive-body="old" lang="en"></article>', { headers: { "content-type": "text/html" } }),
    )
    .mockResolvedValueOnce(
      new Response(
        '<article data-archive-body="new" lang="en"><img src="/.well-known/rasl/cover"><img src="/.well-known/rasl/photo"></article>',
        { headers: { "content-type": "text/html" } },
      ),
    );
  const paper = open([story, manuscript], true, { archiveRecap, source: recorded });
  try {
    paper.select(story.id);
    paper.button("Add to Archive")?.click();
    await vi.waitFor(() => expect(action("Publish")).not.toBeNull());
    action("Publish")?.click();
    await vi.waitFor(() => expect(paper.button("View on this device")).toBeDefined());
    expect(paper.button("Open Archive")).toBeUndefined();
    expect(paper.box.textContent).toContain("Syncing… · 2/3");
    expect(read).toHaveBeenCalledWith(
      result.href,
      expect.objectContaining({ mode: "same-origin", cache: "no-store", credentials: "omit" }),
    );
    await vi.waitFor(() => expect(paper.button("Open Archive")).toBeDefined(), { timeout: 3000 });
    expect(archiveRecap).toHaveBeenCalledTimes(1);
  } finally {
    paper.close();
    read.mockRestore();
  }
});

test("body language wins over the English title, and a failed or interrupted addition can be retried", async () => {
  const zh = { ...story, body: story.body.replace("The garden began at one kitchen table.", "最早，大家围坐在一张餐桌旁交换种子。") };
  const error = "Check the recording in Archive and try again.";
  const archiveRecap = vi
    .fn<ArchiveRecap>()
    .mockResolvedValueOnce({ ok: false, error: { code: "unavailable", retryable: true, messageKey: error } })
    .mockRejectedValueOnce(new Error("Interrupted"))
    .mockResolvedValueOnce({ ok: true, data: { ...archived, href: "https://example.org" } })
    .mockResolvedValueOnce({ ok: true, data: { ...archived, href: "/archive/b/garden?article=en" } })
    .mockResolvedValueOnce({ ok: true, data: { ...archived, created: false, articleCreated: false } });
  const paper = open([zh, manuscript], true, { archiveRecap, source: { ...source, from: recorded.from, transcript: "transcript" } });
  try {
    paper.select(zh.id);
    expect(paper.button("Add to Archive")).toBeDefined();
    paper.button("Add to Archive")?.click();
    await vi.waitFor(() => expect(dialog()?.querySelector("select")?.value).toBe("zh-Hans"));
    dialog()?.querySelector<HTMLButtonElement>('[role="switch"]')?.click();
    await vi.waitFor(() => expect(dialog()?.querySelector('[role="switch"]')?.getAttribute("aria-checked")).toBe("true"));
    const fallback = "Couldn’t add to Archive. Try again.";
    for (const [index, message] of [error, fallback, fallback, fallback].entries()) {
      flushSync(() => action("Publish")?.click());
      expect(archiveRecap).toHaveBeenCalledTimes(index + 1);
      expect(archiveRecap).toHaveBeenLastCalledWith({ job: "garden", deliverableId: zh.id, lang: "zh-Hans", editedWithAgent: true });
      expect(dialog()?.querySelector('[role="alert"]')).toBeNull();
      await vi.waitFor(() => expect(dialog()?.querySelector('[role="alert"]')?.textContent).toBe(message));
      expect(paper.button("Open Archive")).toBeUndefined();
      expect(paper.go).not.toHaveBeenCalled();
    }
    action("Publish")?.click();
    await vi.waitFor(() => expect(paper.button("Open Archive")).toBeDefined());
    expect(archiveRecap).toHaveBeenCalledTimes(5);
  } finally {
    paper.close();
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

test("a single received language opens its personal Post receipt and disabled Post blocks navigation", () => {
  const confirmed = open([storyZh], true);
  const pending = open([storyZh], true, { imported: false, canReceive: false });
  try {
    confirmed.select(storyZh.id);
    expect(confirmed.box.querySelector("[data-lang]")).toBeNull();
    expect(confirmed.box.querySelector("figure")).not.toBeNull();
    confirmed.button("Open in Post")?.click();
    expect(confirmed.go).toHaveBeenCalledWith("/post/recap/garden");
    pending.select(storyZh.id);
    expect(pending.button("Open in Post")).toBeUndefined();
    expect(pending.button("Receive in Post")?.disabled).toBe(true);
    pending.button("Receive in Post")?.click();
    expect(pending.go).not.toHaveBeenCalled();
  } finally {
    confirmed.close();
    pending.close();
  }
});

test("Recap reader omits legacy subtitle cue drawer while preserving quote recording timestamp links", () => {
  const article = {
    ...storyZh,
    body: JSON.stringify({
      lang: "zh-Hans",
      blocks: [
        { kind: "paragraph", text: "花园从一张餐桌开始。" },
        { kind: "quote", text: "带上种子来。", timeLabel: "0:14" },
        { kind: "image", cid: "page-2", slide: 2 },
      ],
      captions: [{ t: 14000, d: 3000, text: "带上种子来。" }],
      captionTracks: [
        { lang: "en", lines: ["Bring seeds."] },
        { lang: "th", lines: ["นำเมล็ดพันธุ์มา"] },
      ],
    }),
  };
  const panel = open([article], true, {
    source: { ...source, reviewOnly: true, recording: "did:zu:host~tape-talk", from: ["did:zu:host~talk", ref] },
  });
  try {
    panel.select(article.id);
    expect(panel.box.querySelector(".dm-article-cues")).toBeNull();
    expect(panel.box.textContent).not.toContain("Subtitles");
    expect(panel.box.querySelector(".dm-quote a")?.getAttribute("href")).toMatch(/^\/archive\/b\/.+\?t=14$/);
    expect(panel.box.querySelectorAll(".dm-article-title")).toHaveLength(1);
  } finally {
    panel.close();
  }
});
