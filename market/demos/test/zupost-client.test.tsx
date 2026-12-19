// @vitest-environment happy-dom

import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { PaperCanvasPane } from "../src/client/paper-canvas.tsx";
import type { DemosTranslator } from "../src/client/shared.ts";
import { buildZuPostVerifyInput, type ZuPostVerifyInput } from "../src/client/zupost-client.ts";
import type { DemosDeliverable } from "../src/model.ts";

const t: DemosTranslator = (key) => key;

const articleDeliverable: DemosDeliverable = {
  id: "art-1",
  kind: "post_article",
  title: "Zero-Jump Publishing in Demos",
  summary: "Draft flow with ZuPost Side Panel",
  createdAt: 100,
  blobs: [],
  body: JSON.stringify({
    lead: "Keep manuscript editing and channel preparation side by side.",
    blocks: [{ kind: "paragraph", text: "Human clicks Publish after Agent checks the composer screenshot." }],
  }),
};

afterEach(() => {
  delete document.documentElement.dataset.zupostExtension;
  vi.restoreAllMocks();
});

test("PaperCanvasPane hides Open in ZuPost when extension is absent", () => {
  const box = document.createElement("div");
  const root = createRoot(box);
  flushSync(() =>
    root.render(
      <PaperCanvasPane
        job="job-1"
        deliverable={articleDeliverable}
        deliverables={[articleDeliverable]}
        receipts={[]}
        useFile={(cid) => `/file/${cid}`}
        canManageCity
        cityClosed={false}
        busy={false}
        adopt={vi.fn()}
        go={vi.fn()}
        toast={vi.fn()}
        onSelectDeliverable={vi.fn()}
        onClose={vi.fn()}
        t={t}
      />,
    ),
  );

  const labels = Array.from(box.querySelectorAll("button")).map((b) => b.textContent?.trim());
  expect(labels).toContain("Save Draft");
  expect(labels).not.toContain("Open in ZuPost");
  root.unmount();
});

test("Open in ZuPost preserves synchronous Side Panel gesture, adopts post_draft, and forwards composer screenshot to Agent verify", async () => {
  document.documentElement.dataset.zupostExtension = "0.2.11";

  const postedMessages: unknown[] = [];
  const postSpy = vi.spyOn(window, "postMessage").mockImplementation((data: unknown) => {
    postedMessages.push(data);
  });

  let resolveAdopt:
    | ((res: {
        readonly ok: true;
        readonly data: {
          readonly adopted: true;
          readonly job: string;
          readonly deliverableId: string;
          readonly target: "post_draft";
          readonly keys: readonly string[];
        };
      }) => void)
    | undefined;

  const adopt = vi.fn(
    () =>
      new Promise<{
        readonly ok: true;
        readonly data: {
          readonly adopted: true;
          readonly job: string;
          readonly deliverableId: string;
          readonly target: "post_draft";
          readonly keys: readonly string[];
        };
      }>((resolve) => {
        resolveAdopt = resolve;
      }),
  );

  const verifyCalls: ZuPostVerifyInput[] = [];
  const onVerifyZuPost = vi.fn(async (input: ZuPostVerifyInput) => {
    verifyCalls.push(input);
    return true;
  });

  const box = document.createElement("div");
  const root = createRoot(box);
  flushSync(() =>
    root.render(
      <PaperCanvasPane
        job="job-1"
        deliverable={articleDeliverable}
        deliverables={[articleDeliverable]}
        receipts={[]}
        useFile={(cid) => `/file/${cid}`}
        canManageCity
        cityClosed={false}
        busy={false}
        adopt={adopt}
        onVerifyZuPost={onVerifyZuPost}
        go={vi.fn()}
        toast={vi.fn()}
        onSelectDeliverable={vi.fn()}
        onClose={vi.fn()}
        t={t}
      />,
    ),
  );

  const openBtn = Array.from(box.querySelectorAll("button")).find((b) => b.textContent?.trim() === "Open in ZuPost");
  expect(openBtn).toBeDefined();

  flushSync(() => {
    openBtn?.click();
  });

  expect(postedMessages).toEqual([
    {
      channel: "zupost-city-bridge",
      direction: "from-city",
      type: "ZUPOST_OPEN_SIDEPANEL",
    },
  ]);
  expect(adopt).toHaveBeenCalledWith({
    job: "job-1",
    deliverableId: "art-1",
    target: "post_draft",
  });

  await flushSync(async () => {
    resolveAdopt?.({
      ok: true,
      data: {
        adopted: true,
        job: "job-1",
        deliverableId: "art-1",
        target: "post_draft",
        keys: ["demos-draft-001"],
      },
    });
    await Promise.resolve();
  });

  expect(postedMessages).toHaveLength(2);
  expect(postedMessages[1]).toEqual({
    channel: "zupost-city-bridge",
    direction: "from-city",
    type: "ZUPOST_OPEN_SIDEPANEL",
    draftId: "demos-draft-001",
  });

  postSpy.mockRestore();

  flushSync(() => {
    window.dispatchEvent(
      new MessageEvent("message", {
        origin: window.location.origin,
        data: {
          channel: "zupost-city-bridge",
          direction: "from-extension",
          type: "ZUPOST_DELIVERY_STATUS",
          payload: {
            runs: [
              {
                startedAt: 500,
                receiptCount: 1,
                job: {
                  jobId: "run-42",
                  draftId: "demos-draft-001",
                  targets: [
                    { id: "acct-x", channel: "x-article", expectedHandle: "@alice" },
                    { id: "acct-sub", channel: "substack" },
                  ],
                },
                states: {
                  "acct-x": {
                    state: "draft-ready",
                    draftUrl: "https://x.com/compose/articles/edit/123",
                    activeHandle: "@alice",
                    inspection: {
                      channel: "x-article",
                      draftId: "demos-draft-001",
                      draftUrl: "https://x.com/compose/articles/edit/123",
                      capturedAt: 499,
                      screenshotDataUrl: "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==",
                      domAudit: {
                        titleText: "Zero-Jump Publishing in Demos",
                        bodyChars: 84,
                        imageCount: 1,
                        hasRichBlocks: true,
                        warningText: "Cover crop ratio clipped",
                      },
                    },
                  },
                  "acct-sub": {
                    state: "published",
                    publishedUrl: "https://example.substack.com/p/zero-jump",
                  },
                },
              },
            ],
          },
        },
      }),
    );
  });

  const thumb = box.querySelector<HTMLImageElement>("img.dm-zupost-thumb");
  expect(thumb?.getAttribute("src")).toBe("data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==");

  const pubLink = Array.from(box.querySelectorAll("a")).find((a) => a.textContent?.includes("Substack"));
  expect(pubLink?.getAttribute("href")).toBe("https://example.substack.com/p/zero-jump");

  const verifyBtn = Array.from(box.querySelectorAll("button")).find((b) => b.textContent?.trim() === "Verify Draft");
  expect(verifyBtn).toBeDefined();

  await flushSync(async () => {
    verifyBtn?.click();
    await Promise.resolve();
  });

  expect(onVerifyZuPost).toHaveBeenCalledTimes(1);
  expect(verifyCalls[0]).toEqual({
    draftRef: { job: "job-1", deliverableId: "art-1" },
    attachments: [
      {
        name: "x-article-composer.jpg",
        mime: "image/jpeg",
        base64: "/9j/4AAQSkZJRgABAQ==",
      },
    ],
    text: expect.stringContaining('warning="Cover crop ratio clipped"'),
  });

  const built = buildZuPostVerifyInput({
    job: "job-1",
    deliverableId: "art-1",
    title: "Zero-Jump Publishing in Demos",
    inspections: [
      {
        channel: "x-article",
        accountId: "acct-x",
        status: "draft-ready",
        capturedAt: 499,
        screenshotDataUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==",
        domAudit: {
          url: "https://x.com/compose/articles",
          titleText: "Zero-Jump Publishing in Demos",
          bodyChars: 84,
          imageCount: 1,
          hasRichBlocks: true,
        },
      },
    ],
  });
  expect(built.attachments).toEqual([
    {
      name: "x-article-composer.png",
      mime: "image/png",
      base64: "iVBORw0KGgoAAAANSUhEUg==",
    },
  ]);

  root.unmount();
});
