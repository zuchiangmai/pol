// @vitest-environment happy-dom

import { start } from "@pol/app-kit/testing";
import { guarded } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { applyLanguages } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { hasMainEntry } from "@pol/ui/testing";
import { ViewService } from "@pol/views";
import type { ValueMap } from "@pol/zu";
import { Context } from "cordis";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import * as demosClient from "../src/client/index.ts";
import { PaperCanvasPane, resolveRecapEditionDraftId } from "../src/client/paper-canvas.tsx";
import type { DemosTranslator } from "../src/client/shared.ts";
import { buildZuPostVerifyInput, selectZuPostDraftStatus, type ZuPostVerifyInput } from "../src/client/zupost-client.ts";
import * as demosApp from "../src/index.ts";
import type { DemosDeliverable, DemosModel } from "../src/model.ts";
import { createPeerCommandBus, type PeerBusServices } from "./peer-bus.ts";
import { makeWireMessage } from "./test-entries.ts";

const t: DemosTranslator = (key) => key;

function toValueDeliverable(d: DemosDeliverable): ValueMap {
  return {
    id: d.id,
    kind: d.kind,
    title: d.title,
    summary: d.summary,
    createdAt: d.createdAt,
    blobs: d.blobs.map((b) => ({
      cid: b.cid,
      mime: b.mime,
      size: b.size,
      ...(b.path !== undefined ? { path: b.path } : {}),
      ...(b.alt !== undefined ? { alt: b.alt } : {}),
    })),
    body: d.body,
  };
}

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
                    { id: "acct-x-two", channel: "x-article", expectedHandle: "@bob" },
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
                  "acct-x-two": {
                    state: "stopped",
                    activeHandle: "@bob",
                    inspection: {
                      channel: "x-article",
                      screenshotDataUrl: "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==",
                      domAudit: { bodyChars: 12, imageCount: 0 },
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
  const rows = Array.from(box.querySelectorAll(".dm-zupost-chip"), (row) => row.textContent);
  expect(rows).toEqual(["X Article #1 · @alice · Needs review", "X Article #2 · @bob · Stopped"]);
  expect(box.querySelector(".dm-zupost-bar")?.textContent).not.toContain("acct-sub");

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
        name: "x-article-composer-1.jpg",
        mime: "image/jpeg",
        base64: "/9j/4AAQSkZJRgABAQ==",
      },
      {
        name: "x-article-composer-2.jpg",
        mime: "image/jpeg",
        base64: "/9j/4AAQSkZJRgABAQ==",
      },
    ],
    text: expect.stringContaining('warning="Cover crop ratio clipped"'),
  });
  expect(verifyCalls[0]?.text).toContain("X Article #1 (draft-ready)");
  expect(verifyCalls[0]?.text).toContain("X Article #2 (stopped)");
  expect(JSON.stringify(verifyCalls)).not.toMatch(/@alice|@bob|acct-x/);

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

test("bilingual Recap PaperCanvasPane aligns activeDraftId with the selected language edition tab", () => {
  document.documentElement.dataset.zupostExtension = "0.2.13";
  const baseId = `recap-${"ab".repeat(16)}`;
  expect(resolveRecapEditionDraftId(`${baseId}-zh-Hans`, "en")).toBe(`${baseId}-en`);
  expect(resolveRecapEditionDraftId(`${baseId}-zh-Hans`, "zh-Hans")).toBe(`${baseId}-zh-Hans`);
  expect(resolveRecapEditionDraftId("demos-custom", "en")).toBe("demos-custom");

  const zhDeliverable: DemosDeliverable = {
    id: "recap-zh",
    kind: "post_article",
    title: "清迈圆桌纪要",
    summary: "中文纪要",
    createdAt: 100,
    blobs: [],
    body: JSON.stringify({
      lang: "zh-Hans",
      lead: "中文导语内容。",
      blocks: [{ kind: "paragraph", text: "第一段中文纪要正文。" }],
    }),
  };
  const enDeliverable: DemosDeliverable = {
    id: "recap-en",
    kind: "post_article",
    title: "Chiang Mai Roundtable Recap",
    summary: "English recap",
    createdAt: 101,
    blobs: [],
    body: JSON.stringify({
      lang: "en",
      lead: "English lead paragraph.",
      blocks: [{ kind: "paragraph", text: "First English recap body paragraph." }],
    }),
  };

  const postedMessages: unknown[] = [];
  vi.spyOn(window, "postMessage").mockImplementation((data: unknown) => {
    postedMessages.push(data);
  });

  const box = document.createElement("div");
  const root = createRoot(box);
  const renderEdition = (active: DemosDeliverable) => {
    flushSync(() =>
      root.render(
        <PaperCanvasPane
          pair="/post/recap/job-recap"
          imported
          postDraftId={`${baseId}-zh-Hans`}
          job="job-recap"
          deliverable={active}
          deliverables={[zhDeliverable, enDeliverable]}
          receipts={[
            {
              key: "rcpt-stale",
              cid: "local:rcpt-stale",
              by: "did:zu:ada",
              at: 99,
              pending: false,
              job: "job-recap",
              deliverableId: "recap-en",
              role: "general",
              scope: "self",
              kind: "post_article",
              target: "post_draft",
              title: "Stale Receipt",
              targetKeys: ["demos-stale0000000000000000000000000000"],
            },
          ]}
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
  };

  renderEdition(zhDeliverable);
  Array.from(box.querySelectorAll("button"))
    .find((b) => b.textContent?.trim() === "Open in ZuPost")
    ?.click();
  expect(postedMessages.at(-1)).toEqual({
    channel: "zupost-city-bridge",
    direction: "from-city",
    type: "ZUPOST_OPEN_SIDEPANEL",
    draftId: `${baseId}-zh-Hans`,
  });

  renderEdition(enDeliverable);
  Array.from(box.querySelectorAll("button"))
    .find((b) => b.textContent?.trim() === "Open in ZuPost")
    ?.click();
  expect(postedMessages.at(-1)).toEqual({
    channel: "zupost-city-bridge",
    direction: "from-city",
    type: "ZUPOST_OPEN_SIDEPANEL",
    draftId: `${baseId}-en`,
  });

  root.unmount();
});

test("post_article adopt derives a stable (job, lang) demos-* draft key, overwrites revisions in place, and triggers post.syncRecaps", async () => {
  const NOW = Date.UTC(2026, 11, 10, 14, 0);
  const syncCalls: string[] = [];
  const dlvEnV1: DemosDeliverable = {
    id: "dlv-en-1",
    kind: "post_article",
    title: "Draft V1",
    summary: "Initial draft",
    createdAt: NOW,
    blobs: [],
    body: JSON.stringify({
      lang: "en",
      lead: "Initial English lead.",
      blocks: [{ kind: "paragraph", text: "Initial English paragraph." }],
    }),
  };
  const dlvEnV2: DemosDeliverable = {
    id: "dlv-en-2",
    kind: "post_article",
    title: "Draft V2 Revised",
    summary: "Revised draft",
    createdAt: NOW + 10,
    blobs: [],
    body: JSON.stringify({
      lang: "en",
      lead: "Revised English lead.",
      blocks: [{ kind: "paragraph", text: "Revised English paragraph with fixed cover." }],
    }),
  };
  const dlvZhV1: DemosDeliverable = {
    id: "dlv-zh-1",
    kind: "post_article",
    title: "中文初稿",
    summary: "中文摘要",
    createdAt: NOW + 20,
    blobs: [],
    body: JSON.stringify({
      lang: "zh-Hans",
      lead: "中文导语。",
      blocks: [{ kind: "paragraph", text: "中文第一段正文。" }],
    }),
  };

  let revisePeer: PeerBusServices | undefined;
  const device = start(demosApp, {
    me: "did:zu:ada",
    city: "did:zu:city",
    roles: ["coordinator"],
    now: NOW,
    commandBus: createPeerCommandBus(() => revisePeer!, {
      fallback: {
        async listApps() {
          return [{ app: "post", title: "Post", summary: "Post", commands: {} }];
        },
        async describeApp(app: string) {
          return app === "post" ? { app: "post", title: "Post", summary: "Post", commands: {} } : undefined;
        },
        async invoke(app: string, command: string) {
          syncCalls.push(`${app}.${command}`);
          return { ok: true as const, data: {} };
        },
      },
    }),
    services: {
      demos: async (call): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok" };
        if (call === "threads-list") return { threads: [] };
        if (call === "bots-list") return { bots: [] };
        if (call === "routines-list") return { routines: [] };
        if (call === "memory-list") return { memories: [] };
        if (call === "threads-get") {
          return {
            thread: {
              threadId: "job-revise",
              botId: "demos",
              ownerDid: "did:zu:ada",
              title: "Write and revise article",
              state: "idle",
              tokens: 100,
              artifactCount: 3,
              createdAt: NOW,
              updatedAt: NOW + 20,
            },
            messages: [
              makeWireMessage({
                threadId: "job-revise",
                seq: 1,
                role: "user",
                at: NOW,
                blocks: [{ kind: "text", text: "Write article" }],
              }),
            ],
            cursor: 1,
            hasMoreBefore: false,
            queued: [],
            deliverables: [dlvEnV1, dlvEnV2, dlvZhV1].map(toValueDeliverable),
          } as unknown as ValueMap;
        }
        return {};
      },
    },
  });
  device.seed("did:zu:city", {
    type: "city/role",
    key: "coord-ada",
    to: "did:zu:city",
    at: NOW - 1000,
    body: { who: "did:zu:ada", kind: "coordinator", ok: true },
  });
  revisePeer = device.ctx;

  try {
    await device.settle();
    const model = device.model<DemosModel>("demos");
    await model.commands.open.run({ job: "job-revise" });

    const first = await model.commands.adopt.run({ job: "job-revise", deliverableId: "dlv-en-1", target: "post_draft" });
    expect(first.ok).toBe(true);
    if (!first.ok) throw new Error("first adopt failed");
    const enKey = first.data.keys[0] ?? "";
    expect(enKey).toMatch(/^demos-[0-9a-f]{32}$/);
    expect(syncCalls).toEqual(["post.syncRecaps"]);

    const zh = await model.commands.adopt.run({ job: "job-revise", deliverableId: "dlv-zh-1", target: "post_draft" });
    expect(zh.ok).toBe(true);
    if (!zh.ok) throw new Error("zh adopt failed");
    const zhKey = zh.data.keys[0] ?? "";
    expect(zhKey).toMatch(/^demos-[0-9a-f]{32}$/);
    expect(zhKey).not.toBe(enKey);
    expect(syncCalls).toEqual(["post.syncRecaps", "post.syncRecaps"]);

    const second = await model.commands.adopt.run({ job: "job-revise", deliverableId: "dlv-en-2", target: "post_draft" });
    expect(second.ok).toBe(true);
    if (!second.ok) throw new Error("second adopt failed");
    expect(second.data.keys[0]).toBe(enKey);
    expect(syncCalls).toEqual(["post.syncRecaps", "post.syncRecaps", "post.syncRecaps"]);

    const stored = await device.ctx.data.read("post/draft");
    expect(stored).toHaveLength(2);
    const savedEn = stored.find((row) => row.key === enKey)?.value;
    expect(savedEn).toMatchObject({
      id: enKey,
      lang: "en",
      title: "Draft V2 Revised",
      lead: "Revised English lead.",
    });
    expect(Number(savedEn?.updatedAt)).toBeGreaterThan(NOW);
  } finally {
    device.dispose();
  }
});

test("DemosPage cold Verify Draft attaches Selected-draft.md and desktop PaperCanvasPane auto-advances on revised post_article", async () => {
  await applyLanguages(["en"]);
  document.documentElement.dataset.zupostExtension = "0.2.13";
  const NOW = Date.UTC(2026, 11, 10, 15, 0);

  const libDraft: DemosDeliverable = {
    id: "lib-art-1",
    kind: "post_article",
    title: "Library Manuscript",
    summary: "Stored library article",
    createdAt: NOW - 500,
    blobs: [],
    body: JSON.stringify({
      lang: "en",
      lead: "Library article lead.",
      blocks: [{ kind: "paragraph", text: "Library body text for cold verification." }],
    }),
  };

  const liveV1: DemosDeliverable = {
    id: "live-art-1",
    kind: "post_article",
    title: "Live Article V1",
    summary: "First version",
    createdAt: NOW,
    blobs: [],
    body: JSON.stringify({
      lang: "en",
      lead: "First version lead.",
      blocks: [{ kind: "paragraph", text: "First version body." }],
    }),
  };

  const liveV2: DemosDeliverable = {
    id: "live-art-2",
    kind: "post_article",
    title: "Live Article V2 Revised",
    summary: "Second version",
    createdAt: NOW + 50,
    blobs: [],
    body: JSON.stringify({
      lang: "en",
      lead: "Second version lead.",
      blocks: [{ kind: "paragraph", text: "Second version revised body." }],
    }),
  };

  const startInputs: Record<string, unknown>[] = [];
  let liveDeliverables: readonly DemosDeliverable[] = [liveV1];
  let liveUpdatedAt = NOW + 1;

  let livePeer: PeerBusServices | undefined;
  const device = start(demosApp, {
    me: "did:zu:ada",
    city: "did:zu:city",
    roles: ["coordinator"],
    now: NOW,
    commandBus: createPeerCommandBus(() => livePeer!),
    services: {
      demos: async (call, input): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok" };
        if (call === "bots-list") return { bots: [] };
        if (call === "memory-list") return { memories: [] };
        if (call === "routines-list") return { routines: [] };
        if (call === "threads-list") {
          return {
            threads: [
              {
                threadId: "job-lib",
                botId: "demos",
                ownerDid: "did:zu:ada",
                title: "Routine draft",
                state: "idle",
                tokens: 50,
                artifactCount: 1,
                origin: { kind: "routine", verified: false },
                createdAt: NOW - 500,
                updatedAt: NOW - 100,
              },
              ...(startInputs.length > 0
                ? [
                    {
                      threadId: "job-live",
                      botId: "demos",
                      ownerDid: "did:zu:ada",
                      title: "Verify draft",
                      state: "idle",
                      tokens: 60,
                      artifactCount: liveDeliverables.length,
                      createdAt: NOW,
                      updatedAt: liveUpdatedAt,
                    },
                  ]
                : []),
            ],
          };
        }
        if (call === "threads-send") {
          startInputs.push(input);
          return { threadId: "job-live", state: "idle" };
        }
        if (call === "threads-get") {
          if (input.threadId === "job-lib") {
            return {
              thread: {
                threadId: "job-lib",
                botId: "demos",
                ownerDid: "did:zu:ada",
                title: "Routine draft",
                state: "idle",
                tokens: 50,
                artifactCount: 1,
                origin: { kind: "routine", verified: false },
                createdAt: NOW - 500,
                updatedAt: NOW - 100,
              },
              messages: [
                makeWireMessage({
                  threadId: "job-lib",
                  seq: 1,
                  role: "user",
                  at: NOW - 500,
                  blocks: [{ kind: "text", text: "Routine draft" }],
                }),
              ],
              cursor: 1,
              hasMoreBefore: false,
              queued: [],
              deliverables: [toValueDeliverable(libDraft)],
            } as unknown as ValueMap;
          }
          if (input.threadId === "job-live") {
            return {
              thread: {
                threadId: "job-live",
                botId: "demos",
                ownerDid: "did:zu:ada",
                title: "Verify draft",
                state: "idle",
                tokens: 60,
                artifactCount: liveDeliverables.length,
                createdAt: NOW,
                updatedAt: liveUpdatedAt,
              },
              messages: [
                makeWireMessage({
                  threadId: "job-live",
                  seq: 1,
                  role: "user",
                  at: NOW,
                  blocks: [{ kind: "text", text: "Verify draft" }],
                }),
                makeWireMessage({
                  threadId: "job-live",
                  seq: 2,
                  role: "bot",
                  at: liveUpdatedAt,
                  blocks: [{ kind: "text", text: "Delivered" }],
                }),
              ],
              cursor: 2,
              hasMoreBefore: false,
              queued: [],
              deliverables: liveDeliverables.map(toValueDeliverable),
            } as unknown as ValueMap;
          }
        }
        return {};
      },
    },
  });
  device.seed("did:zu:city", {
    type: "city/role",
    key: "coord-ada",
    to: "did:zu:city",
    at: NOW - 1000,
    body: { who: "did:zu:ada", kind: "coordinator", ok: true },
  });

  const uiCtx = new Context();
  livePeer = device.ctx;
  try {
    await device.settle();
    const model = device.model<DemosModel>("demos");
    await model.commands.configure.run({ clearActive: true });

    await uiCtx.use(ViewService);
    await uiCtx.use(renderer);
    await uiCtx.use(locale);
    const frame = await framed(uiCtx);
    await uiCtx.use(demosClient);
    await uiCtx.use(guarded({ apply: (c: Context) => void c.provide("model.demos", model) }, "demos"));
    await vi.waitFor(() => expect(hasMainEntry(uiCtx, "demos")).toBe(true));

    frame.open("demos");
    const { box } = frame;
    await vi.waitFor(() => expect(box.querySelector(".dm-agent-capsule")).not.toBeNull());
    expect(model.sources.state.getSnapshot().active).toBeUndefined();

    (box.querySelector(".dm-agent-capsule") as HTMLButtonElement).click();
    await vi.waitFor(() => {
      const libTab = Array.from(box.querySelectorAll("button")).find((b) => b.textContent?.trim() === "Library");
      expect(libTab).toBeDefined();
      libTab?.click();
    });

    await vi.waitFor(() => {
      const card = Array.from(box.querySelectorAll("button")).find((b) => b.textContent?.includes("Library Manuscript"));
      expect(card).toBeDefined();
      card?.click();
    });

    await vi.waitFor(() => expect(box.querySelector(".dm-article-title")?.textContent).toBe("Library Manuscript"));

    const adoptedLib = await model.commands.adopt.run({ job: "job-lib", deliverableId: "lib-art-1", target: "post_draft" });
    if (!adoptedLib.ok) throw new Error("adopt lib failed");
    const libDraftKey = adoptedLib.data.keys[0] ?? "";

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
                startedAt: 600,
                receiptCount: 0,
                job: {
                  jobId: "run-lib",
                  draftId: libDraftKey,
                  targets: [{ id: "acct-x", channel: "x-article" }],
                },
                states: {
                  "acct-x": {
                    state: "draft-ready",
                    draftUrl: "https://x.com/compose/articles/edit/999",
                    inspection: {
                      channel: "x-article",
                      draftId: libDraftKey,
                      draftUrl: "https://x.com/compose/articles/edit/999",
                      capturedAt: 599,
                      screenshotDataUrl: "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==",
                      domAudit: {
                        titleText: "Library Manuscript",
                        bodyChars: 42,
                        imageCount: 0,
                        hasRichBlocks: true,
                      },
                    },
                  },
                },
              },
            ],
          },
        },
      }),
    );

    await vi.waitFor(() => {
      const verifyBtn = Array.from(box.querySelectorAll("button")).find((b) => b.textContent?.trim() === "Verify Draft");
      expect(verifyBtn).toBeDefined();
      verifyBtn?.click();
    });

    await vi.waitFor(() => expect(startInputs).toHaveLength(1));
    const sentAttachments = startInputs[0]?.inlineAttachments as readonly {
      readonly name: string;
      readonly mime: string;
      readonly text?: string;
    }[];
    expect(sentAttachments?.[0]).toMatchObject({
      name: "Selected-draft.md",
      mime: "text/markdown",
      text: expect.stringContaining("Library body text for cold verification."),
    });
    expect(sentAttachments?.[1]).toMatchObject({
      name: "x-article-composer.jpg",
      mime: "image/jpeg",
    });

    await model.commands.open.run({ job: "job-live" });
    await vi.waitFor(() => {
      const v1Card = Array.from(box.querySelectorAll("button")).find((b) => b.textContent?.includes("Live Article V1"));
      expect(v1Card).toBeDefined();
      v1Card?.click();
    });
    await vi.waitFor(() => expect(box.querySelector(".dm-article-title")?.textContent).toBe("Live Article V1"));

    liveDeliverables = [liveV1, liveV2];
    liveUpdatedAt = NOW + 100;
    await model.commands.configure.run({ refresh: true });

    await vi.waitFor(() => expect(box.querySelector(".dm-article-title")?.textContent).toBe("Live Article V2 Revised"));
  } finally {
    await uiCtx.fiber.dispose();
    device.dispose();
    document.body.replaceChildren();
  }
});

test("only the selected edition reaches the verification card, including its inspections and screenshots", () => {
  const audit = (id: string) => ({
    state: "draft-ready",
    activeHandle: id,
    inspection: {
      draftId: id,
      draftUrl: "https://example.org/edit",
      screenshotDataUrl: `data:image/png;base64,${id}`,
      domAudit: { url: "https://example.org/edit", titleText: id, bodyChars: 250, imageCount: 1, hasRichBlocks: true },
    },
  });
  const runs = [
    {
      job: {
        jobId: "batch",
        draftId: "zh",
        targets: [
          { id: "one", channel: "x-article", edition: { draftId: "zh" } },
          { id: "two", channel: "x-article", edition: { draftId: "en" } },
          { id: "mismatch", channel: "x-article", edition: { draftId: "zh" } },
        ],
      },
      states: { one: audit("zh"), two: audit("en"), mismatch: audit("en"), unknown: { state: "draft-ready" } },
    },
  ];
  for (const id of ["en", "zh"]) {
    const selected = selectZuPostDraftStatus(runs, id);
    expect(selected.readyCount).toBe(1);
    expect(selected.inspections).toHaveLength(1);
    expect(selected.inspections[0]).toMatchObject({ domAudit: { titleText: id }, screenshotDataUrl: `data:image/png;base64,${id}` });
  }
  expect(selectZuPostDraftStatus(runs, "other").readyCount).toBe(0);
  const legacy = [{ job: { draftId: "zh" }, states: { x: { state: "draft-ready" } } }];
  expect(selectZuPostDraftStatus(legacy, "zh").readyCount).toBe(1);
  expect(selectZuPostDraftStatus(legacy, "en").readyCount).toBe(0);
});

test("a bilingual quick job sharing a draft ID sends only the current language to the reviewer", () => {
  const runs = [
    {
      job: {
        draftId: "shared",
        targets: ["en", "zh-Hans"].map((lang) => ({ id: lang, channel: "x-article", edition: { draftId: "shared", lang, revision: 1 } })),
      },
      states: Object.fromEntries(
        ["en", "zh-Hans"].map((lang) => [
          lang,
          {
            state: "draft-ready",
            activeHandle: lang,
            inspection: { draftId: "shared", draftUrl: "https://example.org/edit", domAudit: { titleText: lang, bodyChars: 80 } },
          },
        ]),
      ),
    },
  ];
  for (const lang of ["en", "zh-Hans"]) {
    const status = selectZuPostDraftStatus(runs, "shared", lang);
    expect(status.readyCount).toBe(1);
    expect(status.inspections.map((i) => i.domAudit.titleText)).toEqual([lang]);
  }
  expect(selectZuPostDraftStatus(runs, "shared").readyCount).toBe(0);
  expect(selectZuPostDraftStatus(runs, "shared", "fr").readyCount).toBe(0);
});
