// @vitest-environment happy-dom

import { failure, start } from "@pol/app-kit/testing";
import { guarded } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { applyLanguages } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { hasMainEntry } from "@pol/ui/testing";
import { ViewService } from "@pol/views";
import type { ValueMap } from "@pol/zu";
import { Context } from "cordis";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
import { Markdown } from "../src/client/markdown.tsx";
import { readBrowserFileAttachment } from "../src/client/page.tsx";
import { PaperCanvasPane } from "../src/client/paper-canvas.tsx";
import * as demosApp from "../src/index.ts";
import { type DemosDeliverable, type DemosModel, deliverableToCleanArticleText, deliverableToMarkdown } from "../src/model.ts";
import { eventDraftRequest } from "../src/writing-skill.ts";
import { seedContent } from "./legacy-bot.ts";
import { createPeerCommandBus, type PeerBusServices } from "./peer-bus.ts";
import { makeWireMessage, threadSnapshotFromTest, wireStateFromTest } from "./test-entries.ts";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"]));
});

const NOW = Date.UTC(2026, 11, 10, 14, 0);

let root: Context | undefined;

afterEach(async () => {
  if (root) {
    await root.fiber.dispose();
    root = undefined;
  }
  document.body.replaceChildren();
});

async function typeRequest(box: HTMLElement, text: string): Promise<void> {
  await vi.waitFor(() => expect(box.querySelector(".dm-capsule-input")).not.toBeNull());
  const input = box.querySelector(".dm-capsule-input") as HTMLTextAreaElement;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(input, text);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await vi.waitFor(() => expect(box.querySelector<HTMLButtonElement>(".dm-send-btn")?.disabled).toBe(false));
}

function expectNoModelControls(box: HTMLElement): void {
  const labels = [...box.querySelectorAll("button, input, select, option, [role=combobox], [role=switch], [role=menuitem]")].map((el) =>
    [el.textContent, el.getAttribute("aria-label"), el.getAttribute("title"), el.getAttribute("name")].join(" "),
  );
  expect(labels.join("\n")).not.toMatch(/\b(model|provider|reasoning|thinking|deepseek)\b|模型|推理|思考|供应商/iu);
}

function seedCoordinatorRole(device: ReturnType<typeof start>, who = "did:zu:ada", city = "did:zu:city"): void {
  device.seed(city, {
    type: "city/role",
    key: `coord-${who}`,
    to: city,
    at: NOW - 10_000,
    body: { who, kind: "coordinator", ok: true },
  });
}

async function seedContentBot(device: ReturnType<typeof start>) {
  await seedContent(device);
}

test("a pending app request can be completed in chat and a failed resume can be retried there", async () => {
  await applyLanguages(["en"]);
  const approvals: ValueMap[] = [];
  const job = "draft";
  const callId = "inputs-draft";
  const question = { callId, prompt: "Read the recording and save a draft.", options: [] };
  const ready = { apps: ["archive", "post"], files: [] };
  const tool = "ask_owner";
  const args = { prompt: question.prompt, options: [], waitForApps: ready.apps, waitForFiles: [], uploads: {} };
  const answer = "Connected apps: archive, post. No action was approved.";
  const device = start(demosApp, {
    me: "did:zu:ada",
    city: "did:zu:city",
    roles: ["coordinator"],
    now: NOW,
    services: {
      demos: async (call, input): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok" };
        if (call === "threads-list") return { threads: [] };
        if (call === "threads-answer") {
          approvals.push(input);
          if (approvals.length === 1) throw new Error("offline");
          return { threadId: job, state: "running" };
        }
        if (call !== "threads-get") return {};
        const threadBase = {
          threadId: job,
          botId: "demos",
          ownerDid: "did:zu:ada",
          title: "Prepare draft",
          tokens: 30,
          artifactCount: 0,
          createdAt: NOW,
          updatedAt: NOW + 5,
        };
        if (approvals.length > 1) {
          return {
            thread: { ...threadBase, state: "idle" },
            messages: [
              makeWireMessage({ threadId: job, seq: 1, role: "user", at: NOW, blocks: [{ kind: "text", text: "Prepare draft" }] }),
              makeWireMessage({
                threadId: job,
                seq: 2,
                role: "bot",
                at: NOW + 3,
                blocks: [{ kind: "question", questionId: callId, prompt: question.prompt, options: [], status: "answered", answer }],
              }),
              makeWireMessage({ threadId: job, seq: 3, role: "bot", at: NOW + 5, blocks: [{ kind: "text", text: "Draft ready" }] }),
            ],
            cursor: 3,
            hasMoreBefore: false,
            queued: [],
          } as unknown as ValueMap;
        }
        return {
          thread: { ...threadBase, state: "waiting_input" },
          messages: [
            makeWireMessage({ threadId: job, seq: 1, role: "user", at: NOW, blocks: [{ kind: "text", text: "Prepare draft" }] }),
            makeWireMessage({
              threadId: job,
              seq: 2,
              role: "bot",
              at: NOW + 2,
              blocks: [
                {
                  kind: "device_work",
                  workId: callId,
                  connector: "device",
                  action: tool,
                  summary: question.prompt,
                  payloadJson: JSON.stringify(args),
                  status: "pending",
                },
              ],
            }),
          ],
          cursor: 2,
          hasMoreBefore: false,
          queued: [],
        } as unknown as ValueMap;
      },
    },
  });
  seedCoordinatorRole(device);
  try {
    await device.settle();
    const model = device.model<DemosModel>("demos");
    await model.commands.configure.run({ disabledPlugins: ["archive", "post", "spaces"] });
    await model.commands.open.run({ job });
    const activeRoot = new Context();
    root = activeRoot;
    await activeRoot.use(ViewService);
    await activeRoot.use(renderer);
    await activeRoot.use(locale);
    const frame = await framed(activeRoot);
    await activeRoot.use(client);
    await activeRoot.use(guarded({ apply: (c: Context) => void c.provide("model.demos", model) }, "demos"));
    await vi.waitFor(() => expect(hasMainEntry(activeRoot, "demos")).toBe(true));
    frame.open("demos");
    const { box } = frame;
    const card = () => box.querySelector('[data-control="access"]');
    const button = (app: string) => card()?.querySelector<HTMLButtonElement>(`[data-plugin-app="${app}"] button`);
    await vi.waitFor(() => expect(card()?.textContent).toContain("Read the recording and save a draft."));
    expect(card()?.textContent).toContain("2 remaining");
    expect(button("archive")?.getAttribute("aria-label")).toBe("Connect Archive");
    button("archive")?.click();
    await vi.waitFor(() => expect(card()?.textContent).toContain("1 remaining"));
    expect(card()?.textContent).toContain("Connected");
    expect(approvals).toHaveLength(0);
    await vi.waitFor(() => expect(button("post")?.disabled).toBe(false));
    button("post")?.click();
    await vi.waitFor(() => expect(card()?.querySelector('[role="alert"]')?.textContent).toContain("Couldn’t resume"));
    expect(approvals).toHaveLength(1);
    const retry = () => card()?.querySelector<HTMLButtonElement>('.dm-acts [data-variant="primary"]');
    await vi.waitFor(() => expect(retry()?.disabled).toBe(false));
    expect(retry()?.textContent).toBe("Retry");
    retry()?.click();
    await vi.waitFor(() => expect(box.textContent).toContain("Draft ready"));
    expect(approvals).toHaveLength(2);
    expect(approvals[1]).toMatchObject({ threadId: job, questionId: callId, answer: JSON.stringify({ accessReady: true }) });
    expect(model.sources.state.getSnapshot().disabledPlugins).toEqual(["spaces"]);
    expect(box.querySelectorAll('[data-control="access"], [data-control="ask"]')).toHaveLength(1);
    expect(card()?.matches('[data-generated="authorization"][data-state="ready"][data-committed="true"]')).toBe(true);
    expect(card()?.textContent).toContain("Task Resumed");
    expect(card()?.querySelectorAll('[role="status"]')).toHaveLength(2);
    expect(card()?.querySelector("button, input")).toBeNull();
    expect(box.textContent).not.toContain(answer);
  } finally {
    device.dispose();
  }
});

test("the composer recognizes presentation shortcuts and rejects unrelated key files instead of sending their contents", async () => {
  const file = new File([JSON.stringify({ doc_id: "deck-id", email: "discard" })], "talk.gslides", { type: "application/json" });
  expect(await readBrowserFileAttachment(file)).toEqual({
    ok: true,
    attachment: {
      name: "talk.gslides",
      mime: "application/vnd.google-apps.presentation",
      text: JSON.stringify({ url: "https://docs.google.com/presentation/d/deck-id/edit" }),
    },
  });
  expect(await readBrowserFileAttachment(new File(["not a presentation"], "unrelated.key", { type: "text/plain" }))).toMatchObject({
    ok: false,
  });
  expect(await readBrowserFileAttachment(new File(["{}"], "bad.gslides"))).toMatchObject({ ok: false });
  const legacy = new File([new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])], "legacy.ppt", {
    type: "application/octet-stream",
  });
  expect(await readBrowserFileAttachment(legacy)).toMatchObject({ ok: true, attachment: { mime: "application/vnd.ms-powerpoint" } });
});

test("converts browser File objects including .srt/.vtt transcripts, .m4a audio, and .pptx decks up to 10 MB and rejects oversized files", async () => {
  const mdFile = new File(["# Agenda\n\n1. Opening"], "agenda.md", { type: "text/markdown" });
  const mdRes = await readBrowserFileAttachment(mdFile);
  expect(mdRes.ok).toBe(true);
  if (mdRes.ok) {
    expect(mdRes.attachment).toEqual({
      name: "agenda.md",
      mime: "text/markdown",
      text: "# Agenda\n\n1. Opening",
    });
  }

  const srtFile = new File(["1\n00:00:01,000 --> 00:00:04,000\nWelcome to Zuzalu."], "talk.srt");
  const srtRes = await readBrowserFileAttachment(srtFile);
  expect(srtRes.ok).toBe(true);
  if (srtRes.ok) {
    expect(srtRes.attachment.name).toBe("talk.srt");
    expect(srtRes.attachment.text).toContain("Welcome to Zuzalu.");
  }

  const m4aFile = new File([new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70])], "talk.m4a");
  const m4aRes = await readBrowserFileAttachment(m4aFile);
  expect(m4aRes.ok).toBe(true);
  if (m4aRes.ok) {
    expect(m4aRes.attachment.mime).toBe("audio/mp4");
    expect(m4aRes.attachment.base64).toBeUndefined();
    expect(m4aRes.attachment.cid).toBeUndefined();
    expect(m4aRes.attachment.localId).toMatch(/^att_\d+_[a-z0-9]+$/);
    expect(m4aRes.attachment.size).toBe(8);
  }

  const pptxBytes = new Uint8Array(2 * 1024 * 1024);
  pptxBytes[0] = 0x50;
  pptxBytes[1] = 0x4b;
  const pptxFile = new File([pptxBytes], "slides.pptx");
  const pptxRes = await readBrowserFileAttachment(pptxFile);
  expect(pptxRes.ok).toBe(true);
  if (pptxRes.ok) {
    expect(pptxRes.attachment.mime).toBe("application/vnd.openxmlformats-officedocument.presentationml.presentation");
    expect(pptxRes.attachment.base64).toBeUndefined();
    expect(pptxRes.attachment.cid).toBeUndefined();
    expect(pptxRes.attachment.localId).toMatch(/^att_\d+_[a-z0-9]+$/);
    expect(pptxRes.attachment.size).toBe(2 * 1024 * 1024);
  }

  const hugeText = new File(["x".repeat(200_000)], "huge.txt", { type: "text/plain" });
  const hugeRes = await readBrowserFileAttachment(hugeText);
  expect(hugeRes).toEqual({ ok: false, fileName: "huge.txt" });
});

test("signed-out visitor sees Sign in to use Assistant. and a resident must be promoted before opening personal Assistant and executes plugin actions", async () => {
  await applyLanguages(["en"]);
  const visitorDevice = start(demosApp, {
    me: "",
    city: "did:zu:city",
    residents: ["did:zu:bob"],
    now: NOW,
  });
  await visitorDevice.settle();
  const visitorModel = visitorDevice.model<DemosModel>("demos");

  const visitorRoot = new Context();
  root = visitorRoot;
  await visitorRoot.use(ViewService);
  await visitorRoot.use(renderer);
  await visitorRoot.use(locale);
  const visitorFrame = await framed(visitorRoot);
  await visitorRoot.use(client);
  const visitorApp = visitorRoot.use(guarded({ apply: (c: Context) => void c.provide("model.demos", visitorModel) }, "demos"));
  await visitorApp;
  await vi.waitFor(() => expect(hasMainEntry(visitorRoot, "demos")).toBe(true));

  const goSpy = vi.spyOn(visitorRoot.layout, "go");

  visitorFrame.open("demos");
  const { box: visitorBox } = visitorFrame;

  await vi.waitFor(() => expect(visitorBox.textContent).toContain("Sign in to use Assistant."));
  expect(visitorBox.querySelector(".dm-dock")).toBeNull();
  expect(visitorBox.querySelector(".dm-composer-wrap")).toBeNull();
  expect(visitorBox.querySelector(".dm-capsule-input")).toBeNull();

  const homeBtn = [...visitorBox.querySelectorAll(".dm-guard-wrap button")].find((b) => b.textContent === "Home") as
    | HTMLButtonElement
    | undefined;
  expect(homeBtn).toBeDefined();

  await applyLanguages(["zh-Hans"]);
  await vi.waitFor(() => expect(visitorBox.textContent).toContain("请先登录以使用助手。"));

  const zhHomeBtn = visitorBox.querySelector(".dm-guard-wrap button") as HTMLButtonElement | null;
  expect(zhHomeBtn).not.toBeNull();
  zhHomeBtn?.click();
  expect(goSpy).toHaveBeenCalledWith("/");

  await visitorApp.dispose();
  await visitorRoot.fiber.dispose();
  root = undefined;
  visitorDevice.dispose();

  await applyLanguages(["en"]);
  const observedOwners: unknown[] = [];
  const invokedActions: Array<{ readonly app: string; readonly command: string }> = [];
  let residentPromoted = false;
  const residentDevice = start(demosApp, {
    me: "did:zu:bob",
    city: "did:zu:city",
    residents: ["did:zu:bob"],
    now: NOW,
    commandBus: {
      async listApps() {
        return [
          {
            app: "spaces",
            title: "Spaces",
            summary: "Rooms",
            commands: {
              book: {
                doc: "Book room.",
                effect: "write" as const,
                confirm: true,
                args: {
                  type: "map" as const,
                  fields: { room: { type: "string" as const } },
                  interaction: {
                    action: "book" as const,
                    submitLabel: "Confirm Booking",
                    fields: { room: { control: "text" as const } },
                  },
                },
              },
            },
          },
        ];
      },
      async describeApp(app: string) {
        return (await this.listApps()).find((item) => item.app === app);
      },
      async invoke(app: string, command: string) {
        invokedActions.push({ app, command });
        return { ok: true as const, data: { bookingId: "bk_b" } };
      },
    },
    services: {
      demos: async (call, input): Promise<ValueMap> => {
        if (call === "settings-get") return residentPromoted ? { key: "ok" } : {};
        if (call === "bots-list") return { bots: [] };
        if (call === "memory-list") return { memories: [] };
        if (call === "routines-list") return { routines: [] };
        if (call === "threads-list") return { threads: [] };
        if (call === "threads-send") {
          observedOwners.push(input.owner);
          return { threadId: "dm_res_ui_1", state: "idle" };
        }
        if (call === "threads-get") {
          return threadSnapshotFromTest("dm_res_ui_1", {
            job: "dm_res_ui_1",
            bot: "demos",
            owner: "did:zu:bob",
            role: "general",
            state: "done",
            steps: 1,
            tokens: 20,
            deliverables: [
              {
                id: "d_res_act",
                kind: "plugin_actions",
                title: "Book Studio B",
                summary: "Ready to book Studio B",
                body: JSON.stringify({
                  actions: [{ app: "spaces", command: "book", label: "Book Studio B", args: { room: "Studio B" } }],
                }),
                createdAt: NOW,
                blobs: [],
              },
            ],
            events: [
              { seq: 1, kind: "user", at: NOW, data: '{"text":"Book Studio B"}' },
              { seq: 2, kind: "assistant", at: NOW + 4, data: '{"text":"Tap below to confirm your room booking."}' },
            ],
          }) as unknown as ValueMap;
        }
        return {};
      },
    },
  });
  await residentDevice.settle();
  const resModel = residentDevice.model<DemosModel>("demos");

  const activeRoot = new Context();
  root = activeRoot;
  await activeRoot.use(ViewService);
  await activeRoot.use(renderer);
  await activeRoot.use(locale);
  const frame = await framed(activeRoot);
  await activeRoot.use(client);
  const app = activeRoot.use(guarded({ apply: (c: Context) => void c.provide("model.demos", resModel) }, "demos"));
  await app;
  await vi.waitFor(() => expect(hasMainEntry(activeRoot, "demos")).toBe(true));

  frame.open("demos");
  const { box } = frame;
  await vi.waitFor(() => expect(box.textContent).toContain("Only coordinators can use Assistant."));
  expect(box.querySelector(".dm-capsule-input")).toBeNull();
  residentPromoted = true;
  residentDevice.as("did:zu:bob", ["coordinator"]);
  await residentDevice.settle();
  await vi.waitFor(() => expect(box.querySelector(".dm-capsule-input")).not.toBeNull());
  expect(box.querySelector(".dm-dock")).not.toBeNull();
  await typeRequest(box, "Private first draft");
  residentDevice.as("did:zu:writer", ["coordinator"]);
  await residentDevice.settle();
  await vi.waitFor(() => expect(box.querySelector<HTMLTextAreaElement>(".dm-capsule-input")?.value).toBe(""));
  residentDevice.as("did:zu:bob", ["coordinator"]);
  await residentDevice.settle();
  await vi.waitFor(() => expect(box.querySelector<HTMLTextAreaElement>(".dm-capsule-input")?.value).toBe(""));
  await typeRequest(box, "Book Studio B");
  (box.querySelector(".dm-send-btn") as HTMLButtonElement).click();

  await vi.waitFor(() => expect(box.textContent).toContain("Tap below to confirm your room booking."));
  expect(observedOwners).toEqual(["did:zu:bob"]);

  const runActionBtn = [...box.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Confirm Booking") as
    | HTMLButtonElement
    | undefined;
  expect(runActionBtn).toBeDefined();
  runActionBtn?.click();
  await vi.waitFor(() => expect(invokedActions).toEqual([{ app: "spaces", command: "book" }]));

  (box.querySelector(".dm-agent-capsule") as HTMLButtonElement).click();
  await vi.waitFor(() => expect(box.querySelector(".dm-drawer .dm-hero-avatar")).not.toBeNull());
  expect(box.querySelector(".dm-drawer-top button:first-child")?.getAttribute("aria-label")).toBe("Settings");
  (box.querySelector(".dm-drawer .dm-hero-avatar") as HTMLButtonElement).click();
  await vi.waitFor(() => expect(box.querySelector('[role="dialog"][aria-label="Edit"]')).not.toBeNull());
  expect(box.querySelector('[role="dialog"][aria-label="Edit"]')?.textContent).not.toContain("City Pass");

  await app.dispose();
  residentDevice.dispose();
});

test("refreshing Assistant holds the skeleton while local keys unlock or city roles finish loading instead of flashing sign-in or denied guards", async () => {
  await applyLanguages(["zh-Hans"]);
  const device = start(demosApp, {
    me: "",
    city: "did:zu:city",
    residents: ["did:zu:ada"],
    cityLoaded: false,
    now: NOW,
  });
  await device.settle();
  const model = device.model<DemosModel>("demos");

  let unlocking = true;
  const pageRoot = new Context();
  root = pageRoot;
  pageRoot.provide("uiIdentity");
  pageRoot.set("uiIdentity", { hydrating: () => unlocking } as never);
  await pageRoot.use(ViewService);
  await pageRoot.use(renderer);
  await pageRoot.use(locale);
  const frame = await framed(pageRoot, { city: "did:zu:city", label: "ZuChiangMai" });
  await pageRoot.use(client);
  const app = pageRoot.use(guarded({ apply: (c: Context) => void c.provide("model.demos", model) }, "demos"));
  await app;
  await vi.waitFor(() => expect(hasMainEntry(pageRoot, "demos")).toBe(true));

  frame.open("demos");
  const { box } = frame;
  await vi.waitFor(() => expect(box.querySelector(".dm-skeleton-wrap")).not.toBeNull());
  expect(box.querySelector(".dm-guard-wrap")).toBeNull();
  expect(box.textContent).not.toContain("请先登录以使用助手。");

  unlocking = false;
  device.as("did:zu:ada", []);
  pageRoot.emit("keys/loaded" as never, "did:zu:ada");
  await device.settle();
  expect(model.sources.state.getSnapshot().ready).toBe(false);
  expect(box.querySelector(".dm-skeleton-wrap")).not.toBeNull();
  expect(box.querySelector(".dm-guard-wrap")).toBeNull();
  expect(box.textContent).not.toContain("请先登录以使用助手。");
  expect(box.textContent).not.toContain("只有协调者能使用助手。");

  seedCoordinatorRole(device, "did:zu:ada");
  device.as("did:zu:ada", ["coordinator"]);
  await device.settle();
  await vi.waitFor(() => expect(box.querySelector(".dm-capsule-input")).not.toBeNull());
  expect(box.querySelector(".dm-guard-wrap")).toBeNull();

  await app.dispose();
  device.dispose();
});

test("coordinator opens one illustrated article without a fabricated second edition, saves it to Post drafts and changes language", async () => {
  await applyLanguages(["en"]);
  const copiedTexts: string[] = [];
  Object.defineProperty(globalThis.navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (txt: string) => {
        copiedTexts.push(txt);
      },
    },
  });

  const bookedCalls: Array<Readonly<Record<string, unknown>>> = [];
  const observedAgentOwners: Array<{ readonly call: string; readonly owner: unknown }> = [];
  let capturedStartInput: Readonly<Record<string, unknown>> | undefined;

  let canvasPeer: PeerBusServices | undefined;
  const device = start(demosApp, {
    me: "did:zu:ada",
    city: "did:zu:city",
    roles: ["coordinator"],
    residents: ["did:zu:ada"],
    now: NOW,
    commandBus: createPeerCommandBus(() => canvasPeer!, {
      fallback: {
        async listApps() {
          return [
            {
              app: "spaces",
              title: "Spaces",
              summary: "Public rooms and schedules",
              commands: {
                book: {
                  doc: "Book a community room.",
                  effect: "write",
                  confirm: true,
                  args: {
                    type: "map",
                    req: ["room", "hours"],
                    fields: {
                      room: { type: "string" },
                      hours: { type: "integer" },
                    },
                    interaction: {
                      action: "book",
                      submitLabel: "Confirm Booking",
                      fields: {
                        room: { control: "text" },
                        hours: { control: "stepper" },
                      },
                    },
                  },
                },
              },
            },
          ];
        },
        async describeApp(appName: string) {
          const list = await this.listApps!();
          return list.find((item) => item.app === appName);
        },
        async invoke(appName: string, command: string, args: Readonly<Record<string, unknown>> = {}) {
          if (appName === "spaces" && command === "book") {
            bookedCalls.push(args);
            return { ok: true, data: { booked: true, ...args } };
          }
          return { ok: false, error: { code: "not_found", retryable: false, messageKey: "Unknown command." } };
        },
      },
    }),
  });
  canvasPeer = device.ctx;
  seedCoordinatorRole(device);
  await seedContentBot(device);

  let phase: "question" | "done" = "question";
  let chosenAngle = "";
  let uploadSeq = 0;

  device.serve("demos", async (call, input): Promise<ValueMap> => {
    if (
      call === "threads-send" ||
      call === "threads-list" ||
      call === "bots-get" ||
      call === "bots-list" ||
      call === "memory-list" ||
      call === "routines-list"
    ) {
      observedAgentOwners.push({ call, owner: input.owner });
    }
    if (call === "settings-get") return { key: "ok", provider: "DeepSeek" };
    if (call === "threads-list") return { threads: [] };
    if (call === "artifacts-upload") {
      uploadSeq += 1;
      const bytes = input.bytes as Uint8Array;
      return {
        uploadId: `upl_${String(uploadSeq).padStart(32, "0")}`,
        artifactId: `art_${String(uploadSeq).padStart(32, "0")}`,
        size: bytes.byteLength,
        mime: String(input.mime),
        offset: bytes.byteLength,
        complete: true,
      };
    }
    if (call === "threads-send") {
      capturedStartInput = input;
      phase = "question";
      return { threadId: "dm_content_1", state: "running" };
    }
    if (call === "threads-get") {
      if (phase === "question") {
        return threadSnapshotFromTest("dm_content_1", {
          job: "dm_content_1",
          bot: "content",
          owner: "did:zu:ada",
          role: "editor",
          state: "waiting_approval",
          steps: 2,
          tokens: 340,
          question: {
            callId: "q_angle_1",
            prompt: "Detected 12 slides across 2 chapters and a 28-minute talk recording. Which editorial angle should we take?",
            options: ["Deep-Dive Civic Essay", "Concise Executive Recap"],
          },
          deliverables: [],
          events: [
            {
              seq: 1,
              kind: "user",
              at: NOW,
              data: JSON.stringify({
                text: "Synthesize this talk recording and slide deck into an illustrated article. Let’s align on the editorial angle first.",
                attachments: ["talk.m4a", "slides.pptx"],
              }),
            },
          ],
        }) as unknown as ValueMap;
      }
      return threadSnapshotFromTest("dm_content_1", {
        job: "dm_content_1",
        bot: "content",
        owner: "did:zu:ada",
        role: "editor",
        state: "done",
        steps: 4,
        tokens: 1280,
        text: "Synthesized the illustrated talk article and follow-up hall booking below.",
        deliverables: [
          {
            id: "deliv_talk_article",
            kind: "post_article",
            title: "Autonomous City Workflows in Zuzalu",
            summary: `Angle: ${chosenAngle}`,
            body: JSON.stringify({
              title: "Autonomous City Workflows in Zuzalu",
              lead: `Editorial angle: ${chosenAngle}`,
              blocks: [
                { kind: "heading", level: 2, text: "Chapter 1: City-Identity Operations" },
                {
                  kind: "image",
                  cid: "bafkreislide01svgcid",
                  mime: "image/svg+xml",
                  caption: "Slide 1: City DID Routine Architecture",
                  width: "wide",
                },
                {
                  kind: "paragraph",
                  text: "Coordinators delegate daily room checks and weekly notices to Pol under verifiable city identity.",
                },
                {
                  kind: "quote",
                  text: "Every public write is signed locally by an accountable coordinator device.",
                  cite: "Keynote Speaker",
                },
                { kind: "heading", level: 2, text: "Chapter 2: From Talk Recording to Manuscript" },
                {
                  kind: "image",
                  cid: "bafkreislide02pngcid",
                  mime: "image/png",
                  caption: "Slide 6: Timestamped Deck Synthesis",
                  width: "wide",
                },
                {
                  kind: "paragraph",
                  text: "Spoken filler disappears while authentic arguments align with their corresponding slide visuals.",
                },
              ],
            }),
            createdAt: NOW + 30,
            blobs: [],
          },
          {
            id: "deliv_ui_act",
            kind: "plugin_actions",
            title: "Salon Q&A Venue Booking",
            summary: "Confirm room and duration before signing on device.",
            body: JSON.stringify({
              actions: [
                {
                  id: "act_book_1",
                  app: "spaces",
                  command: "book",
                  label: "Book Salon Hall",
                  args: { room: "Courtyard", hours: 2 },
                },
              ],
            }),
            createdAt: NOW + 31,
            blobs: [],
          },
        ],
        events: [
          {
            seq: 1,
            kind: "user",
            at: NOW,
            data: JSON.stringify({
              text: "Synthesize this talk recording and slide deck into an illustrated article. Let’s align on the editorial angle first.",
              attachments: ["talk.m4a", "slides.pptx"],
            }),
          },
          {
            seq: 2,
            kind: "assistant",
            at: NOW + 30,
            data: '{"text":"Synthesized the illustrated talk article and follow-up hall booking below."}',
          },
        ],
      }) as unknown as ValueMap;
    }
    if (call === "threads-answer") {
      chosenAngle = String(input.answer ?? "");
      phase = "done";
      return { threadId: "dm_content_1", state: "running" };
    }
    return {};
  });

  await device.settle();
  const model = device.model<DemosModel>("demos");

  const activeRoot = new Context();
  root = activeRoot;
  await activeRoot.use(ViewService);
  await activeRoot.use(renderer);
  await activeRoot.use(locale);
  const frame = await framed(activeRoot);
  await activeRoot.use(client);
  const released: string[] = [];
  let available = false;
  activeRoot.provide("files", {
    show: async (cid: string, type: string) => (available ? { url: `blob:${cid}:${type}`, release: () => released.push(cid) } : undefined),
  });
  expect(hasMainEntry(activeRoot, "demos")).toBe(false);

  const app = activeRoot.use(guarded({ apply: (c: Context) => void c.provide("model.demos", model) }, "demos"));
  await app;
  await vi.waitFor(() => expect(hasMainEntry(activeRoot, "demos")).toBe(true));

  frame.open("demos");
  const { box } = frame;

  await vi.waitFor(() => expect(box.querySelector('[data-bot-id="demos"]')).not.toBeNull());
  const polTile = box.querySelector('[data-bot-id="demos"]') as HTMLButtonElement;
  const contentTile = box.querySelector('[data-bot-id="content"]') as HTMLButtonElement;
  expect(polTile.getAttribute("data-tone")).toBe("emerald");
  expect(polTile.getAttribute("aria-current")).toBe("true");
  expect(polTile.querySelector('[data-shape="tholos"]')).not.toBeNull();
  expect(contentTile.getAttribute("data-tone")).toBe("terracotta");
  expect(contentTile.querySelector('[data-shape="stylus"]')).not.toBeNull();
  expect(box.querySelector(".dm-welcome")).toBeNull();
  expect(box.textContent).not.toContain("Personal Agents");
  expect(box.querySelector(".dm-greeting")?.textContent).toBe("How can I help?");
  expectNoModelControls(box);
  expect(box.textContent).not.toContain("Sample Tasks");
  expect(box.querySelector(".dm-starter-chip")).toBeNull();

  const newBotBtn = box.querySelector('.dm-dock [aria-label="New Bot"]') as HTMLButtonElement;
  newBotBtn.click();
  await vi.waitFor(() => expect(box.querySelector('[role="dialog"][aria-label="New Bot"]')).not.toBeNull());
  const createModal = box.querySelector('[role="dialog"][aria-label="New Bot"]') as HTMLElement;
  expect(createModal.querySelectorAll("[data-create-step]")).toHaveLength(0);
  expect(createModal.querySelectorAll("[data-focus-choice]")).toHaveLength(0);
  expect(createModal.querySelector('select, textarea[aria-label="Instructions"], [role="switch"]')).toBeNull();
  expect(createModal.querySelector('.dm-creator-preview-svg[data-shape="seal"][data-tone="aegean"]')).not.toBeNull();
  expect(createModal.querySelectorAll("input")).toHaveLength(1);
  expect(createModal.querySelectorAll("[data-shape-choice]")).toHaveLength(12);
  expect(createModal.querySelectorAll("[data-tone-choice]")).toHaveLength(12);
  const createBtn = createModal.querySelector("[data-creator-create]") as HTMLButtonElement;
  expect(createBtn.disabled).toBe(true);
  const nameInput = createModal.querySelector('[aria-label="Bot name"]') as HTMLInputElement;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(nameInput, "City Herald");
  nameInput.dispatchEvent(new Event("input", { bubbles: true }));
  await vi.waitFor(() => expect(createBtn.disabled).toBe(false));
  (createModal.querySelector('[aria-label="Close"]') as HTMLButtonElement).click();
  await vi.waitFor(() => expect(box.querySelector('[role="dialog"][aria-label="New Bot"]')).toBeNull());

  contentTile.click();
  await vi.waitFor(() => expect(box.querySelector('[data-bot-id="content"]')?.getAttribute("aria-current")).toBe("true"));
  expect(box.textContent).not.toContain("Sample Tasks");
  expect(box.textContent).not.toContain("Attach Recording & PPT");
  expect(box.querySelector(".dm-greeting")?.textContent).toBe("How can I help?");
  expectNoModelControls(box);

  await model.commands.saveBot.run({
    id: "content",
    name: "Content",
    prompt: model.sources.state.getSnapshot().activeBot.prompt,
    plugins: ["post", "archive", "events", "bulletin", "who", "spaces"],
  });

  await typeRequest(
    box,
    "Synthesize this talk recording and slide deck into an illustrated article. Let’s align on the editorial angle first.",
  );

  const fileInput = box.querySelector("input.dm-file-input") as HTMLInputElement;
  expect(fileInput.getAttribute("accept")).toContain(".pptx");
  expect(fileInput.getAttribute("accept")).toContain(".ppt,");
  expect(fileInput.getAttribute("accept")).toContain(".key");
  expect(fileInput.getAttribute("accept")).toContain(".gslides");
  expect(fileInput.getAttribute("accept")).toContain(".m4a");
  const oversized = new File([], "lecture.pptx");
  Object.defineProperty(oversized, "size", { value: 600 * 1024 * 1024 });
  Object.defineProperty(fileInput, "files", { configurable: true, value: [oversized] });
  fileInput.dispatchEvent(new Event("change", { bubbles: true }));
  await vi.waitFor(() => expect(box.textContent).toContain("Add it to the event in Archive"));
  const m4aFile = new File([new Uint8Array([0x00, 0x00, 0x00, 0x18])], "talk.m4a", { type: "audio/mp4" });
  const pptxFile = new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], "slides.pptx", {
    type: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  });
  Object.defineProperty(fileInput, "files", {
    configurable: true,
    value: [m4aFile, pptxFile],
  });
  fileInput.dispatchEvent(new Event("change", { bubbles: true }));

  await vi.waitFor(() => expect(box.querySelectorAll(".dm-file-chip")).toHaveLength(2));
  expect(box.querySelector(".dm-files")?.textContent).toContain("Audio");
  expect(box.querySelector(".dm-files")?.textContent).toContain("talk.m4a");
  expect(box.querySelector(".dm-files")?.textContent).toContain("PPTX");
  expect(box.querySelector(".dm-files")?.textContent).toContain("slides.pptx");

  polTile.click();
  await vi.waitFor(() => expect(polTile.getAttribute("aria-current")).toBe("true"));
  expect(box.querySelectorAll(".dm-file-chip")).toHaveLength(0);
  expect(box.querySelector<HTMLTextAreaElement>(".dm-capsule-input")?.value).toBe("");
  contentTile.click();
  await vi.waitFor(() => expect(contentTile.getAttribute("aria-current")).toBe("true"));
  await vi.waitFor(() => expect(box.querySelectorAll(".dm-file-chip")).toHaveLength(2));
  expect(box.querySelectorAll(".dm-agent-capsule")).toHaveLength(1);
  expect(box.querySelector<HTMLTextAreaElement>(".dm-capsule-input")?.value).toContain("Synthesize this talk");

  (box.querySelector(".dm-send-btn") as HTMLButtonElement).click();

  await vi.waitFor(() => expect(box.querySelector('[aria-label="Needs Your Input"]')).not.toBeNull());
  expect(box.querySelectorAll(".dm-stage textarea")).toHaveLength(1);
  expect(capturedStartInput?.bot).toBe("content");
  expect(capturedStartInput?.uiLang).toBe("en");
  expect(capturedStartInput?.owner).toBe("did:zu:ada");
  expect(Array.isArray(capturedStartInput?.artifactIds) && capturedStartInput.artifactIds).toHaveLength(2);
  expect(box.textContent).toContain("Which editorial angle should we take?");
  expectNoModelControls(box);

  const angleOption = [...box.querySelectorAll("button")].find((b) =>
    b.textContent?.includes("Deep-Dive Civic Essay"),
  ) as HTMLButtonElement;
  angleOption.click();

  await vi.waitFor(() => expect(box.textContent).toContain("Autonomous City Workflows in Zuzalu"));
  const articleCard = box.querySelector("button.dm-article-card");
  expect(articleCard?.textContent).toContain("Autonomous City Workflows in Zuzalu");
  expect(articleCard?.textContent).not.toMatch(/Publish Post|Save Draft|2 slides|2 sections/);
  expect(articleCard?.getAttribute("aria-label")).toContain("Open Article");
  expect(box.querySelector(".dm-article-card img.dm-pair-cover")).toBeNull();
  expect(box.querySelector('.dm-article-card [role="img"]')?.getAttribute("aria-label")).toBe("Autonomous City Workflows in Zuzalu");
  available = true;
  activeRoot.emit("files/changed", "bafkreislide01svgcid");
  const svgUrl = "blob:bafkreislide01svgcid:image/svg+xml";
  await vi.waitFor(() => expect(box.querySelector(".dm-article-card img.dm-pair-cover")?.getAttribute("src")).toBe(svgUrl));

  const openArticleBtn = box.querySelector("button.dm-article-card") as HTMLButtonElement;
  expect(openArticleBtn).toBeDefined();
  openArticleBtn.click();

  await vi.waitFor(() => expect(box.querySelector('[data-drawer="canvas"]')).not.toBeNull());
  expect(box.querySelector(".dm-canvas-pane [data-edition]")).toBeNull();
  expect(box.querySelectorAll(".dm-paper-doc figure.dm-slide-figure")).toHaveLength(2);
  expect(box.querySelector(".dm-paper-doc")?.textContent).toContain("Editorial angle: Deep-Dive Civic Essay");
  expect(box.querySelectorAll(".dm-paper-doc .dm-article-h")).toHaveLength(2);
  expect(box.querySelector(".dm-canvas-foot")?.textContent).not.toContain("Publish Post");
  expect(box.querySelector(".dm-canvas-foot [data-variant=primary]")?.textContent).toBe("Save Draft");
  expect(box.querySelector(".dm-canvas-foot [aria-label=More]")).not.toBeNull();
  const slides = () => [...box.querySelectorAll(".dm-paper-doc img.dm-img")];
  await vi.waitFor(() => expect(slides().map((el) => el.getAttribute("src"))).toEqual([svgUrl, "blob:bafkreislide02pngcid:image/png"]));
  slides()[1]?.dispatchEvent(new Event("error"));
  await vi.waitFor(() =>
    expect(box.querySelector('.dm-paper-doc [role="img"]')?.getAttribute("aria-label")).toBe("Slide 6: Timestamped Deck Synthesis"),
  );

  expect(box.querySelector(".dm-paper-doc")?.textContent).toContain("Chapter 1: City-Identity Operations");
  expect(box.querySelector(".dm-paper-doc")?.textContent).toContain("Spoken filler disappears");

  const copyTextBtn = [...box.querySelectorAll(".dm-canvas-foot button")].find((b) => b.textContent === "Copy Text") as HTMLButtonElement;
  copyTextBtn.click();
  await vi.waitFor(() => expect(copiedTexts.length).toBe(1));
  expect(copiedTexts[0]).toContain("## Chapter 1: City-Identity Operations");
  expect(copiedTexts[0]).not.toContain("bafkreislide01svgcid");

  const saveDraftBtn = [...box.querySelectorAll(".dm-canvas-foot button")].find((b) => b.textContent === "Save Draft") as HTMLButtonElement;
  saveDraftBtn.click();
  await vi.waitFor(() => expect(box.textContent).toContain("Signed Off"));
  expect(box.textContent).toContain("Open in Post");
  expect(box.querySelector(".dm-canvas-foot [data-variant=primary]")?.textContent).toBe("Open in Post");
  expect(box.querySelector(".dm-canvas-foot")?.textContent).not.toContain("Save Draft");

  const savedDrafts = await device.ctx.data.read("post/draft");
  expect(savedDrafts).toHaveLength(1);
  expect(savedDrafts[0]?.value.format).toBe("article");
  const savedBlocks = savedDrafts[0]?.value.blocks;
  expect(Array.isArray(savedBlocks) && savedBlocks).toHaveLength(7);

  const roomInput = [...box.querySelectorAll(".dm-schema-field input")].find(
    (el) => (el as HTMLInputElement).value === "Courtyard",
  ) as HTMLInputElement;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(roomInput, "Garden Hall");
  roomInput.dispatchEvent(new Event("input", { bubbles: true }));

  const signAndRunBtn = [...box.querySelectorAll("button")].find((b) => b.textContent === "Confirm Booking") as HTMLButtonElement;
  signAndRunBtn.click();
  await vi.waitFor(() => expect(bookedCalls).toEqual([{ room: "Garden Hall", hours: 2 }]));
  await vi.waitFor(() => expect(box.querySelector('[data-control="actions"]')?.getAttribute("data-committed")).toBe("true"));
  expect(box.querySelector(".dm-committed-v")?.textContent).toContain("Garden Hall");

  expect(observedAgentOwners.every((entry) => entry.owner === "did:zu:ada")).toBe(true);

  await applyLanguages(["zh-Hans"]);
  await vi.waitFor(() => expect(box.textContent).toContain("文章草稿"));
  expect(box.textContent).not.toContain("文字稿");
  expect(box.textContent).toContain("助手");
  expect(box.querySelector(".dm-article-card")?.getAttribute("aria-label")).toContain("打开文章");
  expect(box.querySelector(".dm-canvas-foot")?.textContent).not.toContain("存入发布草稿");
  expect(box.textContent).toContain("在发布中打开");
  expect(box.querySelector(".dm-stage .dm-cp-strip")).toBeNull();
  expect(box.querySelector(".dm-stage")?.textContent).not.toMatch(/checkpoint|#1 ·|8 KB|branch/i);
  if (box.querySelector('[data-drawer="canvas"]')) (box.querySelector(".dm-agent-capsule") as HTMLButtonElement).click();
  await vi.waitFor(() => expect(box.querySelector('[data-drawer="canvas"]')).toBeNull());
  if (!box.querySelector('[data-drawer="open"]')) (box.querySelector(".dm-agent-capsule") as HTMLButtonElement).click();
  await vi.waitFor(() => expect(box.querySelector(".dm-drawer .dm-hero-avatar")).not.toBeNull());
  expect(box.querySelector(".dm-drawer .dm-versions")).toBeNull();
  (box.querySelector(".dm-agent-capsule") as HTMLButtonElement).click();

  expectNoModelControls(box);

  await app.dispose();
  await vi.waitFor(() => expect(hasMainEntry(activeRoot, "demos")).toBe(false));
  await activeRoot.fiber.dispose();
  root = undefined;
  expect(released.sort()).toEqual(["bafkreislide01svgcid", "bafkreislide02pngcid"]);
  device.dispose();
});

async function openApprovalChat(device: ReturnType<typeof start>, city = "") {
  seedCoordinatorRole(device);
  await device.settle();
  const model = device.model<DemosModel>("demos");
  const host = new Context();
  root = host;
  await host.use(ViewService);
  await host.use(renderer);
  await host.use(locale);
  const frame = await framed(host, { city, own: city, label: "Zuzalu" });
  await host.use(client);
  await host.use(guarded({ apply: (c: Context) => void c.provide("model.demos", model) }, "demos"));
  frame.open("demos");
  return { model, frame };
}

test.each([
  {
    label: "Save Memory",
    values: { kind: "profile", topic: "Replies", text: "Keep replies short." },
    visible: ["Personal preference", "Replies", "Keep replies short."],
    button: "Save",
  },
  {
    label: "Update Memory",
    values: { kind: "article", topic: "Article opening", previous: "Open with a question.", text: "Open with the main idea." },
    visible: ["Article opening", "Current", "Open with a question.", "Proposed", "Open with the main idea."],
    button: "Save",
  },
  {
    label: "Remove Memory",
    values: { action: "forget", kind: "project", topic: "Book", text: "Cite sources." },
    visible: ["Project", "Book", "Cite sources."],
    button: "Remove",
  },
  {
    label: "Update Memory",
    values: { kind: "profile", topic: "Length", previous: "One page.", text: "Two pages." },
    visible: ["One page.", "Two pages."],
    button: "Save",
    refusal: true,
  },
  {
    label: "Malformed opening",
    values: { kind: "article", topic: "Article opening", text: "Unrecognized choice" },
    visible: ["This action couldn’t be displayed."],
    button: "Cancel",
  },
])("chat reviews a personal memory without exposing internal fields ($label)", async ({ label, values, visible, button, refusal }) => {
  await applyLanguages(["en"]);
  const base = { job: "chat", bot: "demos", owner: "did:zu:ada", role: "general" };
  const approvals: Array<Readonly<Record<string, unknown>>> = [];
  const pending = {
    tool: "personal_memory",
    callId: "memory-call",
    input: JSON.stringify({ action: "save", id: "row-private", version: "hash-private", ...values }),
  };
  const device = start(demosApp, {
    me: base.owner,
    city: base.owner,
    roles: ["coordinator"],
    now: NOW,
    services: {
      demos: async (call, input): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok" };
        if (call === "threads-list") return { threads: [] };
        if (call === "threads-send") return { threadId: base.job, state: "running" };
        if (call === "devices-submit") {
          approvals.push(input);
          if (refusal) throw new Error("The city doesn’t accept this entry.");
          return {
            item: {
              workId: String(input.workId ?? pending.callId),
              threadId: base.job,
              botId: base.bot,
              connector: "device",
              action: pending.tool,
              summary: "Memory",
              payloadJson: pending.input,
              status: input.outcome === "approved" ? "submitted" : "declined",
              createdAt: NOW,
              updatedAt: NOW + 1,
            },
          };
        }
        if (call !== "threads-get") return {};
        return threadSnapshotFromTest(base.job, {
          ...base,
          steps: 1,
          tokens: 20,
          events: [
            { seq: 1, at: NOW, kind: "user", data: '{"text":"Change the preference."}' },
            ...(approvals.length ? [{ seq: 2, at: NOW + 1, kind: "assistant", data: '{"text":"Done."}' }] : []),
          ],
          ...(approvals.length ? { state: "done", text: "Done." } : { state: "waiting_approval", pending }),
        }) as unknown as ValueMap;
      },
    },
  });
  const { model, frame } = await openApprovalChat(device);
  await model.commands.dispatch.run({ ask: "Change the preference." });
  const card = await vi.waitFor(() => {
    const review = frame.box.querySelector(".dm-action-box[data-control=permission]");
    if (!review) throw new Error("Missing review");
    return review;
  });
  expect(card.textContent).not.toMatch(/row-private|hash-private|personal_memory|Unrecognized choice/);
  for (const text of visible) expect(card.textContent).toContain(text);
  const buttons = [...card.querySelectorAll("button")].filter((el) => !el.disabled);
  if (button !== "Cancel") expect(card.textContent).toContain(label);
  expect(buttons.map((el) => el.textContent)).toEqual(button === "Cancel" ? ["Cancel"] : [button, "Cancel"]);
  buttons[0]?.click();
  await vi.waitFor(() => expect(approvals).toHaveLength(1));
  expect(approvals[0]).toMatchObject({ workId: pending.callId, outcome: button !== "Cancel" ? "approved" : "declined" });
  expect(approvals[0]?.signedPayloadJson).toBeUndefined();
  if (refusal) {
    await vi.waitFor(() => expect(frame.box.querySelector(".dm-alert")?.textContent).toContain("check Memories"));
    expect(card.querySelector("button:last-child")?.textContent).toBe("Cancel");
  }
  device.dispose();
});

test("memory review displays the Shared indicator in English and Simplified Chinese when shared is true", async () => {
  await applyLanguages(["en"]);
  const base = { job: "shared-mem-chat", bot: "demos", owner: "did:zu:ada", role: "general" };
  const pending = {
    tool: "personal_memory",
    callId: "shared-memory-call",
    input: JSON.stringify({
      action: "save",
      shared: true,
      id: "mem_shared_1",
      version: "doc:0:abc",
      kind: "profile",
      topic: "Language",
      text: "Prefer concise bullet summaries.",
    }),
  };
  const device = start(demosApp, {
    me: base.owner,
    city: base.owner,
    roles: ["coordinator"],
    now: NOW,
    services: {
      demos: async (call): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok" };
        if (call === "threads-list") return { threads: [] };
        if (call === "threads-send") return { threadId: base.job, state: "running" };
        if (call !== "threads-get") return {};
        return threadSnapshotFromTest(base.job, {
          ...base,
          steps: 1,
          tokens: 12,
          events: [{ seq: 1, at: NOW, kind: "user", data: '{"text":"Remember across all bots."}' }],
          state: "waiting_approval",
          pending,
        }) as unknown as ValueMap;
      },
    },
  });
  try {
    const { model, frame } = await openApprovalChat(device);
    await model.commands.dispatch.run({ ask: "Remember across all bots." });
    const badgeText = () => frame.box.querySelector(".dm-action-box[data-control=permission] .dm-badge")?.textContent ?? "";
    await vi.waitFor(() => expect(badgeText()).toBe("Shared · Personal preference"));
    await applyLanguages(["zh-Hans"]);
    await vi.waitFor(() => expect(badgeText()).toBe("跨 Bot 共享 · 个人偏好"));
  } finally {
    await applyLanguages(["en"]);
    device.dispose();
  }
});

test.each([
  { action: "Approve", status: "Published", published: true },
  { action: "Deny", status: "Denied", published: false },
  { action: "Approve", status: "Not Confirmed", published: false },
])("chat retains the reviewed notice and the $status outcome", async ({ action, status, published }) => {
  await applyLanguages(["en"]);
  const city = "did:zu:city";
  const base = { job: "publish", owner: "did:zu:ada", role: "general", bot: "demos", steps: 1, tokens: 20 };
  const input = { title: "Workshop", text: "Doors open at noon." };
  const call = { callId: "p", tool: "publish_city_notice" };
  const reason = "Publication was not confirmed. Check the destination before trying again.";
  const choices: unknown[] = [];
  const device = start(demosApp, {
    me: base.owner,
    city,
    roles: ["coordinator"],
    now: NOW,
    services: {
      demos: async (method, args): Promise<ValueMap> => {
        if (method === "settings-get") return { key: "ok" };
        if (method === "threads-list") return { threads: [] };
        if (method === "threads-send") return { threadId: base.job, state: "running" };
        if (method === "devices-submit") {
          choices.push(args.outcome === "approved");
          return {
            item: {
              workId: String(args.workId ?? call.callId),
              threadId: base.job,
              botId: base.bot,
              connector: "device",
              action: call.tool,
              summary: input.title,
              payloadJson: JSON.stringify(input),
              status: args.outcome === "approved" ? "submitted" : "declined",
              createdAt: NOW,
              updatedAt: NOW + 1,
            },
          };
        }
        if (method !== "threads-get") return {};
        const pendingMsg = makeWireMessage({
          threadId: base.job,
          seq: 2,
          role: "bot",
          at: NOW + 1,
          blocks: [
            {
              kind: "device_work",
              workId: call.callId,
              connector: "device",
              action: call.tool,
              summary: input.title,
              payloadJson: JSON.stringify(input),
              status: "pending",
            },
          ],
        });
        if (!choices.length) {
          return {
            thread: {
              threadId: base.job,
              botId: base.bot,
              ownerDid: base.owner,
              title: "Publish this notice.",
              state: "waiting_input",
              tokens: 20,
              artifactCount: 0,
              createdAt: NOW,
              updatedAt: NOW + 1,
            },
            messages: [
              makeWireMessage({
                threadId: base.job,
                seq: 1,
                role: "user",
                at: NOW,
                blocks: [{ kind: "text", text: "Publish this notice." }],
              }),
              pendingMsg,
            ],
            cursor: 2,
            hasMoreBefore: false,
            queued: [],
          } as unknown as ValueMap;
        }
        const resolvedStatus = choices[0] ? "submitted" : "declined";
        const result = published
          ? { published: true, type: "notice/post", key: "workshop", cid: "bafy-workshop" }
          : choices[0]
            ? { published: false, error: "Publication was not confirmed." }
            : { published: false, denied: true, reason: "rejected by user" };
        return {
          thread: {
            threadId: base.job,
            botId: base.bot,
            ownerDid: base.owner,
            title: "Publish this notice.",
            state: published ? "idle" : "stopped",
            tokens: 20,
            artifactCount: 0,
            createdAt: NOW,
            updatedAt: NOW + 5,
          },
          messages: [
            makeWireMessage({
              threadId: base.job,
              seq: 1,
              role: "user",
              at: NOW,
              blocks: [{ kind: "text", text: "Publish this notice." }],
            }),
            pendingMsg,
            makeWireMessage({
              threadId: base.job,
              seq: 3,
              role: "bot",
              at: NOW + 2,
              blocks: [
                {
                  kind: "device_work",
                  workId: call.callId,
                  connector: "device",
                  action: call.tool,
                  summary: input.title,
                  payloadJson: JSON.stringify(input),
                  status: resolvedStatus,
                },
              ],
            }),
            makeWireMessage({
              threadId: base.job,
              seq: 4,
              role: "bot",
              at: NOW + 3,
              blocks: [
                {
                  kind: "tool",
                  callId: call.callId,
                  tool: call.tool,
                  status: published ? "done" : "error",
                  ...(published ? {} : { failed: true }),
                  detail: JSON.stringify(result),
                },
              ],
            }),
            ...(published
              ? [makeWireMessage({ threadId: base.job, seq: 5, role: "bot", at: NOW + 5, blocks: [{ kind: "text", text: "Published." }] })]
              : []),
          ],
          cursor: published ? 5 : 4,
          hasMoreBefore: false,
          queued: [],
        } as unknown as ValueMap;
      },
    },
  });
  const { model, frame } = await openApprovalChat(device, city);
  const card = () => frame.box.querySelector('[data-control="permission"]');
  await model.commands.dispatch.run({ ask: "Publish this notice." });
  await vi.waitFor(() => expect(card()?.textContent).toContain("Zuzalu"));
  expect(card()?.textContent).toContain(input.text);
  const button = [...(card()?.querySelectorAll("button") ?? [])].find((item) => item.textContent === action);
  button?.click();
  await vi.waitFor(() => expect(card()?.querySelector(".dm-badge")?.textContent).toContain(status));
  expect(choices).toEqual([action === "Approve"]);
  expect(frame.box.querySelectorAll('[data-control="permission"]')).toHaveLength(1);
  expect(card()?.textContent).toContain(input.title);
  expect(card()?.textContent).toContain(input.text);
  expect(card()?.textContent).toContain("Zuzalu");
  expect(card()?.querySelector("button")).toBeNull();
  expect(card()?.querySelector("a")?.getAttribute("href")).toBe(published ? "/bulletin?notice=did%3Azu%3Acity~workshop" : undefined);
  if (action === "Deny") expect(frame.box.textContent).not.toContain(reason);
  device.dispose();
});

test("publication review shows the destination and complete content and a partial sign-off keeps other actions available", async () => {
  await applyLanguages(["en"]);
  const approvals: Array<Readonly<Record<string, unknown>>> = [];
  const bookings: string[] = [];
  const job = "publication";
  const notice = { title: "Town hall", text: "Doors open at noon." };
  const base = { job, bot: "demos", owner: "did:zu:ada", role: "general" };
  const actions = ["North room", "East room"].map((room) => ({
    id: room === "East room" ? "constructor" : room,
    app: "spaces",
    command: "book",
    label: room,
    args: { room },
  }));
  const device = start(demosApp, {
    me: "did:zu:ada",
    city: base.owner,
    roles: ["coordinator"],
    now: NOW,
    commandBus: {
      async listApps() {
        return [
          {
            app: "spaces",
            title: "Spaces",
            summary: "Rooms",
            commands: {
              book: {
                doc: "Book a room.",
                effect: "write",
                confirm: true,
                args: { type: "map", req: ["room"], fields: { room: { type: "string" } } },
              },
            },
          },
        ];
      },
      async describeApp(app: string) {
        return (await this.listApps()).find((entry) => entry.app === app);
      },
      async invoke(_app: string, _name: string, args: Readonly<Record<string, unknown>> = {}) {
        bookings.push(String(args.room));
        return { ok: true, data: { booked: true } };
      },
    },
    services: {
      demos: async (call, input): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok" };
        if (call === "threads-list") return { threads: [] };
        if (call === "threads-send") return { threadId: job, state: "running" };
        if (call === "devices-submit") {
          approvals.push(input);
          return {
            item: {
              workId: String(input.workId ?? "notice-call"),
              threadId: job,
              botId: base.bot,
              connector: "device",
              action: "publish_city_notice",
              summary: notice.title,
              payloadJson: JSON.stringify(notice),
              status: "submitted",
              createdAt: NOW,
              updatedAt: NOW + 1,
            },
          };
        }
        if (call === "threads-get") {
          const common = {
            ...base,
            steps: 1,
            tokens: 20,
            events: [{ seq: 1, at: NOW, kind: "user", data: '{"text":"Publish this notice."}' }],
          };
          if (!approvals.length) {
            return threadSnapshotFromTest(job, {
              ...common,
              state: "waiting_approval",
              pending: { callId: "notice-call", tool: "publish_city_notice", input: JSON.stringify(notice) },
            }) as unknown as ValueMap;
          }
          return threadSnapshotFromTest(job, {
            ...common,
            state: "done",
            text: "Published.",
            events: [...common.events, { seq: 2, at: NOW + 1, kind: "assistant", data: '{"text":"Published."}' }],
            deliverables: [
              {
                kind: "plugin_actions",
                id: "rooms",
                title: "Room bookings",
                summary: "Rooms",
                body: JSON.stringify({ actions }),
                createdAt: NOW,
                blobs: [],
              },
              {
                kind: "plugin_actions",
                id: "ambiguous",
                title: "Conflicting actions",
                summary: "Rooms",
                body: JSON.stringify({ actions: actions.map((item) => ({ ...item, id: "duplicate" })) }),
                createdAt: NOW,
                blobs: [],
              },
            ],
          }) as unknown as ValueMap;
        }
        return {};
      },
    },
  });
  const { model, frame } = await openApprovalChat(device);
  const { box } = frame;
  const permission = () => box.querySelector('[data-control="permission"]');
  const committed = () => box.querySelector('[data-control="actions"]')?.getAttribute("data-committed");
  const click = (label: string) => {
    const button = [...box.querySelectorAll("button")].find((el) => el.textContent === label);
    if (!button || button.disabled) throw new Error(`Missing action ${label}`);
    button.click();
  };
  await model.commands.dispatch.run({ ask: "Publish this notice." });
  await vi.waitFor(() => expect(permission()).not.toBeNull());
  expect(permission()?.textContent).toContain("Notices");
  expect(permission()?.textContent).toContain(base.owner);
  expect(permission()?.textContent).toContain(notice.title);
  expect(permission()?.querySelector("pre")).toBeNull();
  expect(permission()?.textContent).not.toMatch(/publish_city_notice|\{"title"|Parameters/);
  expect(permission()?.textContent).toContain(notice.text);
  click("Approve");
  await vi.waitFor(() => expect(committed()).toBe("false"));
  expect(approvals).toHaveLength(1);
  expect(approvals[0]).toMatchObject({ workId: "notice-call", outcome: "approved" });
  expect(approvals[0]?.signedPayloadJson).toBeUndefined();
  const ambiguous = box.querySelector('[data-deliverable-id="ambiguous"]');
  expect(ambiguous?.textContent).toContain("Ask the Bot to prepare it again");
  expect(ambiguous?.querySelector("button")).toBeNull();
  const room = (id: string) => box.querySelector<HTMLInputElement>(`[data-action-id="${id}"] input[type="checkbox"]`);
  expect(room("North room")?.checked).toBe(true);
  expect(room("constructor")?.checked).toBe(true);
  const sign = () => [...box.querySelectorAll("button")].find((el) => el.textContent === "Confirm");
  expect(sign()?.disabled).toBe(false);
  room("constructor")?.click();
  await vi.waitFor(() => expect(room("constructor")?.checked).toBe(false));
  expect(box.textContent).toContain("1 selected");
  click("Confirm");
  await vi.waitFor(() => expect(bookings).toEqual(["North room"]));
  expect(committed()).toBe("false");
  expect(room("North room")?.disabled).toBe(true);
  expect(room("constructor")?.disabled).toBe(false);
  room("constructor")?.click();
  await vi.waitFor(() => expect(room("constructor")?.checked).toBe(true));
  click("Confirm");
  await vi.waitFor(() => expect(committed()).toBe("true"));
  expect(box.querySelector('[data-deliverable-id="rooms"]')?.classList.contains("dm-receipt-compact")).toBe(true);
  expect(box.querySelectorAll('[data-deliverable-id="rooms"] input[type="checkbox"]')).toHaveLength(0);
  expect(bookings).toEqual(["North room", "East room"]);
  expect(model.sources.state.getSnapshot().receipts.filter((item) => item.target === "plugin_command")).toHaveLength(2);
  device.dispose();
});

test("cohesive Garden card renders read-only result summary with Preview, skips redundant publish, and collapses to compact receipt", async () => {
  await applyLanguages(["en"]);
  const invoked: Array<{ readonly app: string; readonly name: string; readonly args: Readonly<Record<string, unknown>> }> = [];
  const job = "garden-deploy";
  const base = { job, bot: "demos", owner: "did:zu:ada", scope: "self" as const, role: "general" };
  const html = "<!doctype html><html><body><h1>Logan Garden</h1></body></html>";
  const htmlBase64 = Buffer.from(html, "utf8").toString("base64");
  const device = start(demosApp, {
    me: "did:zu:ada",
    city: base.owner,
    roles: ["coordinator"],
    now: NOW,
    commandBus: {
      async listApps() {
        return [
          {
            app: "garden",
            title: "Garden",
            summary: "Personal pages",
            commands: {
              setCard: {
                doc: "Update card.",
                effect: "write",
                confirm: true,
                args: {
                  type: "map",
                  req: [],
                  fields: {
                    handle: { type: "string" },
                    name: { type: "string" },
                    bio: { type: "string" },
                    links: { type: "list" },
                  },
                  interaction: {
                    action: "save",
                    submitLabel: "Save",
                    bundle: {
                      group: "garden-site",
                      role: "fields",
                      singleton: true,
                      handleFields: ["seat", "handle"],
                    },
                    fields: {
                      handle: { control: "hidden" },
                      name: { control: "text", maxLength: 40, label: "Name", visibility: "primary" },
                      bio: { control: "text", maxLength: 400, label: "Bio", visibility: "primary" },
                      links: { control: "links", maxItems: 8, label: "Link", addLabel: "Add Link", visibility: "addable" },
                    },
                  },
                },
              },
              import: {
                doc: "Import page.",
                effect: "write",
                confirm: true,
                args: {
                  type: "map",
                  req: ["format", "bytes"],
                  fields: {
                    handle: { type: "string" },
                    format: { type: "string" },
                    bytes: { type: "string" },
                    filename: { type: "string" },
                  },
                  interaction: {
                    action: "publish",
                    submitLabel: "Deploy",
                    bundle: {
                      group: "garden-site",
                      role: "artifact",
                      singleton: true,
                      submitLabel: "Deploy",
                      previewKind: "garden-site",
                      handleFields: ["seat", "handle"],
                      formatField: "format",
                      formatLabels: { markdown: "Markdown page" },
                      defaultFormatLabel: "Static page",
                      supersedes: { command: "publish", unlessFalseArg: "publish" },
                    },
                    fields: {
                      handle: { control: "hidden" },
                      format: { control: "hidden" },
                      bytes: { control: "hidden" },
                      filename: { control: "hidden" },
                    },
                  },
                },
              },
              publish: {
                doc: "Publish page.",
                effect: "write",
                confirm: true,
                args: {
                  type: "map",
                  req: [],
                  fields: { handle: { type: "string" } },
                  interaction: {
                    action: "publish",
                    submitLabel: "Deploy",
                    bundle: {
                      group: "garden-site",
                      role: "commit",
                      submitLabel: "Deploy",
                      previewKind: "garden-site",
                      handleFields: ["seat", "handle"],
                    },
                    fields: { handle: { control: "hidden" } },
                  },
                },
              },
            },
          },
        ];
      },
      async describeApp(app: string) {
        return (await this.listApps()).find((entry) => entry.app === app);
      },
      async invoke(app: string, name: string, args: Readonly<Record<string, unknown>> = {}) {
        if (app === "garden" && name === "previewStudio") {
          return { ok: true, data: { owner: "did:zu:ada", html, rev: 0 } };
        }
        invoked.push({ app, name, args });
        return { ok: true, data: { ok: true } };
      },
    },
    services: {
      demos: async (call): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok" };
        if (call === "threads-list") return { threads: [] };
        if (call === "threads-send") return { threadId: job, state: "running" };
        if (call === "threads-get") {
          return threadSnapshotFromTest(job, {
            ...base,
            state: "done",
            steps: 1,
            tokens: 20,
            text: "Prepared your page.",
            events: [
              { seq: 1, at: NOW, kind: "user", data: '{"text":"Deploy my personal page."}' },
              { seq: 2, at: NOW + 1, kind: "assistant", data: '{"text":"Prepared your page."}' },
            ],
            deliverables: [
              {
                kind: "plugin_actions",
                id: "garden-pair",
                title: "Deploy personal page",
                summary: "Garden",
                body: JSON.stringify({
                  actions: [
                    {
                      id: "card-1",
                      app: "garden",
                      command: "setCard",
                      label: "Update Card",
                      args: { handle: "logan", name: "L", bio: "爱好去中心化", links: [] },
                    },
                    {
                      id: "import-1",
                      app: "garden",
                      command: "import",
                      label: "Import Page",
                      args: { handle: "logan", format: "html", bytes: htmlBase64, filename: "index.html" },
                    },
                  ],
                }),
                createdAt: NOW,
                blobs: [],
              },
              {
                kind: "plugin_actions",
                id: "garden-triple",
                title: "Deploy personal page with publish",
                summary: "Garden",
                body: JSON.stringify({
                  actions: [
                    {
                      id: "import-2",
                      app: "garden",
                      command: "import",
                      label: "Import Page",
                      args: { handle: "logan", format: "html", bytes: htmlBase64, filename: "index.html" },
                    },
                    {
                      id: "publish-2",
                      app: "garden",
                      command: "publish",
                      label: "Publish",
                      args: { handle: "logan" },
                    },
                    {
                      id: "card-2",
                      app: "garden",
                      command: "setCard",
                      label: "Update Card",
                      args: { handle: "logan", name: "L", bio: "爱好去中心化", links: [] },
                    },
                  ],
                }),
                createdAt: NOW + 1,
                blobs: [],
              },
            ],
          }) as unknown as ValueMap;
        }
        return {};
      },
    },
  });
  const { model, frame } = await openApprovalChat(device);
  const { box } = frame;
  await model.commands.dispatch.run({ ask: "Deploy my personal page." });
  const pairCard = () => box.querySelector<HTMLElement>('[data-deliverable-id="garden-pair"]');
  const tripleCard = () => box.querySelector<HTMLElement>('[data-deliverable-id="garden-triple"]');
  await vi.waitFor(() => expect(pairCard()).not.toBeNull());
  expect(tripleCard()).not.toBeNull();
  for (const card of [pairCard(), tripleCard()]) {
    expect(card?.textContent).toContain("@logan Personal Page");
    expect(card?.textContent).toContain("Static page");
    expect(card?.textContent).toContain("L");
    expect(card?.textContent).toContain("爱好去中心化");
    expect(card?.querySelectorAll("input, textarea, select")).toHaveLength(0);
    expect(card?.textContent).not.toMatch(/Format|Bytes|Filename|File Name|Add Link/);
    expect([...(card?.querySelectorAll("button") ?? [])].some((b) => b.textContent === "Deploy")).toBe(true);
  }
  const previewBtn = [...(pairCard()?.querySelectorAll("button") ?? [])].find((b) => b.textContent === "Preview");
  expect(previewBtn).toBeDefined();
  previewBtn?.click();
  await vi.waitFor(() => expect(box.querySelector(".dm-canvas-pane iframe.dm-garden-frame")).not.toBeNull());
  expect(box.querySelector(".dm-canvas-pane .dm-canvas-foot")).toBeNull();
  expect(box.querySelector<HTMLIFrameElement>(".dm-canvas-pane iframe.dm-garden-frame")?.srcdoc).toContain("Logan Garden");

  const deployBtn = [...(tripleCard()?.querySelectorAll("button") ?? [])].find((b) => b.textContent === "Deploy");
  deployBtn?.click();
  await vi.waitFor(() => expect(tripleCard()?.getAttribute("data-committed")).toBe("true"));
  expect(tripleCard()?.classList.contains("dm-receipt-compact")).toBe(true);
  expect(invoked.map((entry) => `${entry.app}.${entry.name}`)).toEqual(["garden.import", "garden.setCard"]);
  expect(invoked.find((entry) => entry.name === "setCard")?.args).toMatchObject({
    handle: "logan",
    name: "L",
    bio: "爱好去中心化",
  });
  device.dispose();
});

test("cloud setup errors point to Embassy, while cloud computer failures keep the retry action", async () => {
  await applyLanguages(["en"]);
  let problem = "The assistant needs a cloud computer: this city has no exe.dev key.";
  let refusal: "busy" | "full" = "busy";
  const device = start(demosApp, {
    me: "did:zu:ada",
    city: "did:zu:city",
    roles: ["coordinator"],
    now: NOW,
    services: {
      demos: async (call, input): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok" };
        if (call === "threads-list") return { threads: [] };
        if (call === "threads-send")
          throw failure(refusal, `demos/threads-send answered ${refusal === "full" ? 429 : 503}: ${problem}`, "demos", "threads-send");
        if (call === "threads-get")
          return threadSnapshotFromTest(String(input.threadId), {
            job: String(input.threadId),
            bot: "demos",
            owner: "did:zu:ada",
            role: "general",
            state: "failed",
            steps: 0,
            tokens: 0,
            error: problem,
            events: [{ seq: 1, kind: "user", at: NOW, data: '{"text":"Help"}' }],
          }) as unknown as ValueMap;
        return {};
      },
    },
  });
  seedCoordinatorRole(device);
  await device.settle();
  const model = device.model<DemosModel>("demos");
  const host = new Context();
  root = host;
  await host.use(ViewService);
  await host.use(renderer);
  await host.use(locale);
  const frame = await framed(host);
  await host.use(client);
  await host.use(guarded({ apply: (c: Context) => void c.provide("model.demos", model) }, "demos"));
  frame.open("demos");
  const { box } = frame;
  const banner = () => box.querySelector(".dm-alert-banner");
  await model.commands.dispatch.run({ ask: "Hello" });
  await vi.waitFor(() => expect(banner()?.textContent).toContain("Add an exe.dev key in Embassy"));
  expect(banner()?.querySelector("button")?.textContent).toBe("Embassy");
  for (problem of [
    "The assistant needs a cloud computer: this city has no public site URL.",
    "The assistant needs a cloud computer: this city's site URL is not a public https address.",
  ]) {
    await model.commands.dispatch.run({ ask: "Again" });
    await vi.waitFor(() => expect(banner()?.textContent).toContain("Set a public HTTPS address for this city."));
  }
  problem = "private host diagnostics";
  await model.commands.dispatch.run({ ask: "Again" });
  await vi.waitFor(() => expect(banner()).toBeNull());
  expect(box.textContent).not.toContain(problem);
  expect(box.textContent).toContain(failure("busy").message);
  problem = "The assistant queue is full. Please try again later.";
  await applyLanguages(["zh-Hans"]);
  expect(await model.commands.dispatch.run({ ask: "Again" })).toMatchObject({ ok: false, error: { retryable: true } });
  await vi.waitFor(() => expect(box.querySelector(".dm-alert")?.textContent).toContain("助手队列已满，请稍后再试。"));
  expect(banner()).toBeNull();
  refusal = "full";
  problem = "Your daily assistant limit has been reached. Try again after midnight UTC.";
  await model.commands.dispatch.run({ ask: "Continue" });
  await vi.waitFor(() => expect(box.querySelector(".dm-alert")?.textContent).toContain("今日助手用量已达上限"));
  expect(banner()).toBeNull();
  await applyLanguages(["en"]);
  problem = "The assistant's cloud computer has no pi agent installed.";
  await model.commands.open.run({ job: "missing-pi" });
  const failed = () => [...box.querySelectorAll('[data-status="failed"]')].at(-1) ?? null;
  await vi.waitFor(() => expect(failed()?.textContent).toContain("The cloud computer needs pi. Contact a coordinator."));
  problem = "Couldn’t start the cloud computer. Try again.";
  await model.commands.open.run({ job: "failed-start" });
  await vi.waitFor(() => expect(failed()?.textContent).toContain(problem));
  expect(failed()?.querySelector("button")).not.toBeNull();
  problem = "sandbox timed out after 120000ms";
  await model.commands.open.run({ job: "old-timeout" });
  await vi.waitFor(() => expect(failed()?.textContent).toContain("The assistant took too long to connect. Try again."));
  expect(failed()?.textContent).not.toContain("sandbox");
  problem = "No cloud computer became available. Please try again later.";
  await applyLanguages(["zh-Hans"]);
  await model.commands.open.run({ job: "queue-expired" });
  await vi.waitFor(() => expect(failed()?.textContent).toContain("暂时没有可用的云电脑，请稍后再试。"));
  expect(failed()?.querySelector("button")?.textContent).toBe("重试");
  expect(box.querySelector(".dm-thinking-row")).toBeNull();
  await applyLanguages(["en"]);
  device.dispose();
});

test.each(["button", "继续", "Resume"])(
  "resume via %s respects the daily reset and carries the exact interrupted turn into the next answer",
  async (trigger) => {
    await applyLanguages(["en"]);
    let resumed = false;
    const day = 86_400_000;
    const at = Date.now();
    const midnight = at - (at % day) + day;
    const limitedJob = `limited-${trigger}`;
    const device = start(demosApp, {
      me: "did:zu:ada",
      city: "did:zu:city",
      roles: ["coordinator"],
      now: at,
      services: {
        demos: async (call, input): Promise<ValueMap> => {
          if (call === "settings-get") return { key: "ok" };
          if (call === "threads-list") return { threads: [] };
          if (call === "threads-send") {
            resumed = true;
            return { threadId: "draft", state: "running" };
          }
          if (call !== "threads-get") return {};
          const tid = String(input.threadId);
          const daily = tid === limitedJob;
          const reason = daily
            ? "Your daily assistant limit has been reached. Try again after midnight UTC."
            : "The AI service is busy. Try again later.";
          const allMsgs = [
            makeWireMessage({ threadId: tid, seq: 1, role: "user", at: at - 6000, blocks: [{ kind: "text", text: "Outline a talk." }] }),
            makeWireMessage({
              threadId: tid,
              seq: 2,
              role: "bot",
              at: at - 5000,
              blocks: [{ kind: "text", text: "The introduction is ready." }],
            }),
            makeWireMessage({
              threadId: tid,
              seq: 3,
              role: "bot",
              at,
              blocks: [{ kind: "error", summary: reason, errorKind: daily ? "daily" : "provider_busy" }],
            }),
            ...(resumed
              ? [
                  makeWireMessage({ threadId: tid, seq: 4, role: "user", at: at + 1, blocks: [{ kind: "text", text: "/resume 3" }] }),
                  makeWireMessage({ threadId: tid, seq: 5, role: "bot", at: at + 2, blocks: [{ kind: "text", text: "Talk finished." }] }),
                ]
              : []),
          ];
          const afterSeq = Number(input.afterSeq ?? 0);
          return {
            thread: {
              threadId: tid,
              botId: "demos",
              ownerDid: "did:zu:ada",
              title: "Outline a talk.",
              state: resumed ? "idle" : "failed",
              tokens: 80,
              artifactCount: 0,
              ...(resumed ? {} : { error: reason, errorKind: daily ? "daily" : "provider_busy" }),
              createdAt: at - 6000,
              updatedAt: resumed ? at + 2 : at,
            },
            messages: allMsgs.filter((m) => Number(m.seq) > afterSeq),
            cursor: allMsgs.length,
            hasMoreBefore: false,
            queued: [],
          } as unknown as ValueMap;
        },
      },
    });
    seedCoordinatorRole(device);
    await device.settle();
    const model = device.model<DemosModel>("demos");
    const host = new Context();
    root = host;
    await host.use(ViewService);
    await host.use(renderer);
    await host.use(locale);
    const frame = await framed(host);
    await host.use(client);
    await host.use(guarded({ apply: (c: Context) => void c.provide("model.demos", model) }, "demos"));
    frame.open("demos");
    const { box } = frame;
    await model.commands.open.run({ job: limitedJob });
    const action = () => box.querySelector<HTMLButtonElement>(".dm-status-card button");
    await vi.waitFor(() =>
      expect(box.querySelector(".dm-status-card time")?.getAttribute("datetime")).toBe(new Date(midnight).toISOString()),
    );
    expect(action()?.textContent).toBe("Resume");
    expect(action()?.disabled).toBe(true);
    action()?.click();
    expect(resumed).toBe(false);
    await model.commands.remove.run({ job: limitedJob });
    await model.commands.open.run({ job: "draft" });
    await vi.waitFor(() => expect(action()?.disabled).toBe(false));
    const composer = box.querySelector<HTMLTextAreaElement>(".dm-capsule-input");
    if (!composer) throw new Error("Missing composer");
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
      composer,
      trigger === "button" ? "A later topic" : trigger,
    );
    composer.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(composer.value).toBe(trigger === "button" ? "A later topic" : trigger));
    expect(action()?.textContent).toBe("Resume");
    if (trigger === "button") {
      action()?.click();
      action()?.click();
    } else {
      composer.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    }
    await vi.waitFor(() => expect(box.textContent).toContain("Talk finished."));
    expect(device.calls.filter(({ call }) => call === "threads-send").map(({ input }) => input)).toEqual([
      {
        requestId: expect.any(String),
        threadId: "draft",
        owner: "did:zu:ada",
        bot: "demos",
        text: "/resume 3",
        soul: "",
      },
    ]);
    expect(device.calls.some(({ call }) => ["threads-create", "threads-answer", "devices-submit"].includes(call))).toBe(false);
    expect(box.querySelector(".dm-status-card")).toBeNull();
    expect(box.textContent).not.toContain("/resume");
    expect(box.querySelector('[data-user-seq="4"]')?.textContent).toContain("Resume");
    expect(composer.value).toBe(trigger === "button" ? "A later topic" : "");
    device.dispose();
  },
);

test("offers Retry for a failed start and a follow-up for paid work, routes waiting_approval composer cleanly and filters system apps with zero scope toggle", async () => {
  await applyLanguages(["en"]);

  let modePhase: "failed" | "stopped" | "question" | "tool_pending" | "done" = "failed";
  const approvePayloads: Array<Readonly<Record<string, unknown>>> = [];
  const startPayloads: Array<Readonly<Record<string, unknown>>> = [];
  const sayPayloads: Array<Readonly<Record<string, unknown>>> = [];

  const device = start(demosApp, {
    me: "did:zu:ada",
    city: "did:zu:city",
    roles: ["coordinator"],
    residents: ["did:zu:ada"],
    now: NOW,
    commandBus: {
      async listApps() {
        return [
          { app: "bulletin", title: "Bulletin", summary: "City notices", commands: {} },
          { app: "spaces", title: "Spaces", summary: "Rooms", commands: {} },
          { app: "demos", title: "Assistant", summary: "Assistant", commands: {} },
          { app: "vault", title: "Vault", summary: "Vault", commands: {} },
          { app: "identity", title: "Identity", summary: "Identity", commands: {} },
          { app: "services", title: "Services", summary: "Services", commands: {} },
        ];
      },
      async describeApp(appName: string) {
        const list = await this.listApps();
        return list.find((item) => item.app === appName);
      },
      async invoke() {
        return { ok: true, data: {} };
      },
    },
    services: {
      demos: async (call, input): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok", provider: "DeepSeek" };
        if (call === "threads-list") return { threads: [] };
        if (call === "threads-send") {
          if (typeof input.threadId === "string" && input.threadId) {
            sayPayloads.push(input);
            if (modePhase !== "stopped") throw new Error("job is waiting for approval");
            modePhase = "question";
            return { threadId: input.threadId, state: "running" };
          }
          startPayloads.push(input);
          const nextJob = `dm_p0_${startPayloads.length}`;
          if (startPayloads.length === 2) modePhase = "stopped";
          return { threadId: nextJob, state: "running" };
        }
        if (call === "threads-get") {
          const jobId = String(input.threadId);
          if (modePhase === "failed") {
            return threadSnapshotFromTest(jobId, {
              job: jobId,
              bot: "demos",
              owner: "did:zu:ada",
              role: "general",
              state: "failed",
              steps: 0,
              tokens: 0,
              error: "This city’s AI allowance for this period is used up.",
              events: [{ seq: 1, kind: "user", at: NOW, data: '{"text":"Check operations"}' }],
            }) as unknown as ValueMap;
          }
          if (modePhase === "stopped") {
            return {
              thread: {
                threadId: jobId,
                botId: "demos",
                ownerDid: "did:zu:ada",
                title: "Check operations",
                state: "stopped",
                error: "step limit reached",
                tokens: 4000,
                artifactCount: 0,
                createdAt: NOW,
                updatedAt: NOW + 30,
              },
              messages: [
                makeWireMessage({ threadId: jobId, seq: 1, role: "user", at: NOW, blocks: [{ kind: "text", text: "Check operations" }] }),
                makeWireMessage({
                  threadId: jobId,
                  seq: 2,
                  role: "user",
                  at: NOW + 20,
                  blocks: [{ kind: "text", text: "Check the second item" }],
                }),
                makeWireMessage({
                  threadId: jobId,
                  seq: 3,
                  role: "system",
                  at: NOW + 30,
                  blocks: [{ kind: "text", text: "stopped" }],
                }),
              ],
              cursor: 3,
              hasMoreBefore: false,
              queued: [],
            } as unknown as ValueMap;
          }
          if (modePhase === "question") {
            return threadSnapshotFromTest(jobId, {
              job: jobId,
              bot: "demos",
              owner: "did:zu:ada",
              role: "general",
              state: "waiting_approval",
              steps: 1,
              tokens: 90,
              question: {
                callId: sayPayloads.length > 1 ? "q_comp_2" : "q_comp_1",
                prompt: "Preferred length?",
                options: ["Short", "Long"],
              },
              events: [{ seq: 1, kind: "user", at: NOW, data: '{"text":"Check operations"}' }],
            }) as unknown as ValueMap;
          }
          if (modePhase === "tool_pending") {
            return threadSnapshotFromTest(jobId, {
              job: jobId,
              bot: "demos",
              owner: "did:zu:ada",
              role: "general",
              state: "waiting_approval",
              steps: 2,
              tokens: 160,
              pending: {
                callId: "call_sbx_9",
                tool: "sandbox_exec",
                input: JSON.stringify({ language: "sh", code: "ls -la" }),
              },
              events: [{ seq: 1, kind: "user", at: NOW, data: '{"text":"Check operations"}' }],
            }) as unknown as ValueMap;
          }
          return threadSnapshotFromTest(jobId, {
            job: jobId,
            bot: "demos",
            owner: "did:zu:ada",
            role: "general",
            state: "done",
            steps: 3,
            tokens: 240,
            text: "Completed cleanly.",
            events: [
              { seq: 1, kind: "user", at: NOW, data: '{"text":"Check operations"}' },
              { seq: 2, kind: "assistant", at: NOW + 40, data: '{"text":"Completed cleanly."}' },
            ],
          }) as unknown as ValueMap;
        }
        if (call === "threads-answer") {
          approvePayloads.push(input);
          if (input.skip === true) {
            modePhase = "stopped";
            return { threadId: String(input.threadId), state: "stopped" };
          }
          modePhase = "tool_pending";
          return { threadId: String(input.threadId), state: "running" };
        }
        if (call === "devices-submit") {
          approvePayloads.push(input);
          modePhase = "done";
          return {
            item: {
              workId: String(input.workId ?? "call_sbx_9"),
              threadId: "dm_p0_2",
              botId: "demos",
              connector: "device",
              action: "sandbox_exec",
              summary: "Run a command",
              payloadJson: JSON.stringify({ language: "sh", code: "ls -la" }),
              status: "submitted",
              createdAt: NOW,
              updatedAt: NOW + 35,
            },
          };
        }
        return {};
      },
    },
  });
  seedCoordinatorRole(device);
  await device.settle();
  const model = device.model<DemosModel>("demos");

  const activeRoot = new Context();
  root = activeRoot;
  await activeRoot.use(ViewService);
  await activeRoot.use(renderer);
  await activeRoot.use(locale);
  const frame = await framed(activeRoot);
  await activeRoot.use(client);
  const app = activeRoot.use(guarded({ apply: (c: Context) => void c.provide("model.demos", model) }, "demos"));
  await app;
  await vi.waitFor(() => expect(hasMainEntry(activeRoot, "demos")).toBe(true));

  const goSpy = vi.spyOn(activeRoot.layout, "go");

  frame.open("demos");
  const { box } = frame;
  await vi.waitFor(() => expect(box.querySelector(".dm-capsule-input")).not.toBeNull());

  const plusBtn = box.querySelector(".dm-plus-btn") as HTMLButtonElement;
  plusBtn.click();
  await vi.waitFor(() => expect(box.querySelector(".dm-plus-popover")?.textContent).toContain("Attach Files"));
  expect(box.querySelectorAll(".dm-plus-popover button")).toHaveLength(3);
  expect(box.textContent).toContain("Include Local Plugin Data");
  expectNoModelControls(box);
  const localDataToggle = [...box.querySelectorAll("button")].find((b) =>
    b.textContent?.includes("Include Local Plugin Data"),
  ) as HTMLButtonElement;
  localDataToggle.click();
  await vi.waitFor(() => expect(box.querySelector(".dm-files")?.textContent).toContain("Local Plugin Data"));

  const setTextarea = (el: HTMLTextAreaElement, val: string) => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(el, val);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  };

  const composer = box.querySelector(".dm-capsule-input") as HTMLTextAreaElement;
  setTextarea(composer, "Check operations");
  composer.dispatchEvent(new Event("compositionstart", { bubbles: true }));
  composer.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  expect(startPayloads).toHaveLength(0);
  composer.dispatchEvent(new Event("compositionend", { bubbles: true }));
  composer.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true, cancelable: true }));
  expect(startPayloads).toHaveLength(0);

  composer.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey: false, bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(startPayloads).toHaveLength(1));
  expect(startPayloads[0]?.owner).toBe("did:zu:ada");
  await vi.waitFor(() => expect(box.querySelector(".dm-files")).toBeNull());

  await vi.waitFor(() => expect(box.querySelector('[data-status="failed"]')).not.toBeNull());
  expect(box.querySelector('[data-status="failed"]')?.getAttribute("aria-label")).toBe("Failed");
  expect(box.querySelector(".dm-status-card .dm-badge, .dm-status-card .dm-action-head")).toBeNull();
  expect(box.textContent).toContain("This city’s AI allowance for this period is used up.");
  const bannerButtons = [...box.querySelectorAll(".dm-alert-banner button")];
  expect(bannerButtons.map((b) => b.textContent)).toEqual(["Embassy"]);
  (bannerButtons[0] as HTMLButtonElement).click();
  expect(goSpy).toHaveBeenCalledWith("/embassy/capabilities");

  frame.open("demos");
  await vi.waitFor(() => expect(box.querySelector('[data-status="failed"] button')).not.toBeNull());

  const retryFailedBtn = box.querySelector('[data-status="failed"] button') as HTMLButtonElement;
  retryFailedBtn.click();

  await vi.waitFor(() => expect(box.querySelector('[data-status="stopped"]')).not.toBeNull());
  expect(box.querySelector('[data-status="stopped"]')?.getAttribute("aria-label")).toBe("Stopped");
  expect(box.textContent).not.toContain("step limit reached");
  expect(box.textContent).toContain("Your progress is saved. Resume when you’re ready.");

  const stoppedActions = [...box.querySelectorAll<HTMLButtonElement>('[data-status="stopped"] button')];
  expect(stoppedActions.map((b) => b.textContent)).toEqual(["Resume"]);
  const resumed = box.querySelector(".dm-capsule-input");
  if (!(resumed instanceof HTMLTextAreaElement)) throw new Error("Missing composer");
  resumed.focus();
  await vi.waitFor(() => expect(document.activeElement).toBe(resumed));
  expect(startPayloads).toHaveLength(2);
  await applyLanguages(["zh-Hant-HK"]);
  setTextarea(resumed, "Finish the second item");
  resumed.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(sayPayloads).toHaveLength(1));
  expect(sayPayloads[0]).toMatchObject({ threadId: "dm_p0_2", text: "Finish the second item", uiLang: "zh-Hant" });
  await applyLanguages(["en"]);
  expect(startPayloads).toHaveLength(2);

  await vi.waitFor(() => expect(box.textContent).toContain("Preferred length?"));
  expect(box.querySelectorAll(".dm-stage textarea")).toHaveLength(1);
  const composerWhileQuestion = box.querySelector(".dm-capsule-input") as HTMLTextAreaElement;
  expect(composerWhileQuestion.placeholder).toBe("Answer or skip…");
  const toggle = box.querySelector<HTMLButtonElement>(".dm-skip-question");
  toggle?.click();
  await vi.waitFor(() => expect(composerWhileQuestion.placeholder).toContain("Message Demos"));
  expect(box.querySelectorAll(".dm-prompt-card .dm-option-row")).toHaveLength(0);
  expect(approvePayloads).toHaveLength(0);
  setTextarea(composerWhileQuestion, "Start a new topic");
  composerWhileQuestion.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(sayPayloads).toHaveLength(2));
  expect(approvePayloads[0]).toMatchObject({ threadId: "dm_p0_2", questionId: "q_comp_1", answer: "", skip: true });
  expect(sayPayloads[1]).toMatchObject({ threadId: "dm_p0_2", text: "Start a new topic" });
  expect(startPayloads).toHaveLength(2);
  await vi.waitFor(() => expect(box.querySelectorAll(".dm-prompt-card .dm-option-row")).toHaveLength(2));
  setTextarea(composerWhileQuestion, "Detailed two-page brief");
  composerWhileQuestion.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(approvePayloads).toHaveLength(2));
  expect(sayPayloads).toHaveLength(2);
  expect(approvePayloads[1]).toMatchObject({
    threadId: "dm_p0_2",
    questionId: "q_comp_2",
    answer: "Detailed two-page brief",
  });

  await vi.waitFor(() => expect(box.querySelector('[data-control="permission"]')?.textContent).toContain("Run a command"));
  expect(box.textContent).not.toMatch(/sandbox_exec|\{"language"/);
  expect(box.querySelector('[data-control="permission"]')?.textContent).toContain("ls -la");
  const composerWhileTool = box.querySelector(".dm-capsule-input") as HTMLTextAreaElement;
  expect(composerWhileTool.disabled).toBe(false);
  expect(composerWhileTool.getAttribute("placeholder")).toBe("Add an instruction…");

  const approveToolBtn = [...box.querySelectorAll("button")].find((b) => b.textContent === "Approve") as HTMLButtonElement;
  approveToolBtn.click();
  await vi.waitFor(() => expect(approvePayloads).toHaveLength(3));
  expect(approvePayloads[2]).toMatchObject({ workId: "call_sbx_9", outcome: "approved" });
  expect(approvePayloads[2]?.signedPayloadJson).toBeUndefined();
  await vi.waitFor(() => expect(box.textContent).toContain("Completed cleanly."));

  (box.querySelector(".dm-agent-capsule") as HTMLButtonElement).click();
  await vi.waitFor(() => expect(box.querySelector('[data-drawer="open"]')).not.toBeNull());

  expect(box.querySelector(".dm-drawer-top button:first-child")?.getAttribute("aria-label")).toBe("Settings");
  (box.querySelector(".dm-bot-settings") as HTMLButtonElement).click();
  await vi.waitFor(() => expect(box.querySelector(".dm-manage-view")).not.toBeNull());
  (box.querySelector(".dm-manage-cover button:last-child") as HTMLButtonElement).click();
  await vi.waitFor(() => expect(box.querySelector('[role="dialog"][aria-label="Edit"]')).not.toBeNull());
  const settingsDialog = box.querySelector('[role="dialog"][aria-label="Edit"]') as HTMLElement;
  expect(settingsDialog.textContent).not.toContain("Personal Agents");
  expect(settingsDialog.textContent).not.toContain("Standing Instructions");
  expect(settingsDialog.querySelector('textarea[aria-label="Instructions"]')).not.toBeNull();
  expect(settingsDialog.querySelectorAll("input")).toHaveLength(1);
  expect(settingsDialog.querySelector('[aria-label="Description"], [data-shape-choice], [data-tone-choice]')).toBeNull();
  expect(settingsDialog.textContent).not.toContain("MCP");
  expect(settingsDialog.textContent).not.toContain("City Pass");
  expect(settingsDialog.querySelector(".dm-seg-bar, .dm-bot-connectors-box")).toBeNull();
  (settingsDialog.querySelector(".dm-creator-close") as HTMLButtonElement).click();
  await vi.waitFor(() => expect(box.querySelector(".dm-creator-sheet")).toBeNull());
  const management = box.querySelector(".dm-manage-view") as HTMLElement;
  expect(management.querySelector('.dm-plugin-toggle, [role="switch"], [data-im-platform]')).toBeNull();
  expect(management.textContent).not.toMatch(/Telegram|Web Search|App Permissions/);
  const openDirectory = management.querySelector<HTMLButtonElement>(".dm-manage-head button");
  expect(openDirectory?.textContent).toBe("Connect Apps");
  openDirectory?.click();
  await vi.waitFor(() => expect(box.querySelector('[role="dialog"][aria-label="Connect Apps"]')).not.toBeNull());
  const connectorsDialog = box.querySelector('[role="dialog"][aria-label="Connect Apps"]') as HTMLElement;
  expect(connectorsDialog.textContent).not.toMatch(/Auto-Ready|MCP|Capabilities & Services|Cloud Computer/);
  expect(connectorsDialog.querySelector('input:not([type="search"]), textarea, select')).toBeNull();
  expect(connectorsDialog.querySelector('input[type="search"]')).not.toBeNull();
  expect(connectorsDialog.querySelector(".dm-plugin-toggle .dm-drawer-glyph svg")).not.toBeNull();
  const pluginLabels = [...connectorsDialog.querySelectorAll(".dm-plugin-toggle .dm-work-title")].map((s) => s.textContent);
  expect(pluginLabels).toContain("Notices");
  expect(pluginLabels).toContain("Spaces");
  expect(pluginLabels).not.toContain("Bulletin");
  expect(pluginLabels).not.toContain("Vault");
  expect(pluginLabels).not.toContain("Identity");
  expect(pluginLabels).not.toContain("Services");

  const spacesSwitch = connectorsDialog.querySelector('.dm-plugin-toggle[data-plugin-app="spaces"] [role="switch"]') as HTMLButtonElement;
  expect(spacesSwitch.getAttribute("aria-checked")).toBe("true");
  spacesSwitch.click();
  await vi.waitFor(() => expect(model.sources.state.getSnapshot().disabledPlugins).toContain("spaces"));

  connectorsDialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await vi.waitFor(() => expect(box.querySelector('[role="dialog"]')).toBeNull());

  expect(box.querySelector(".dm-manage-view")).toBe(management);
  expect(document.activeElement).toBe(openDirectory);
  openDirectory?.click();
  await vi.waitFor(() => expect(box.querySelector('[role="dialog"][aria-label="Connect Apps"]')).not.toBeNull());
  (box.querySelector('[role="dialog"] [aria-label="Close"]') as HTMLButtonElement).click();
  await vi.waitFor(() => expect(box.querySelector('[role="dialog"]')).toBeNull());

  await app.dispose();
  device.dispose();
});

test("keeps a draft through service discovery and only opens setup for a confirmed configuration problem", async () => {
  await applyLanguages(["en"]);
  const device = start(demosApp, {
    me: "did:zu:ada",
    city: "did:zu:city",
    roles: ["coordinator"],
    residents: ["did:zu:ada"],
    now: NOW,
    offline: true,
  });
  seedCoordinatorRole(device);
  await device.settle();
  const model = device.model<DemosModel>("demos");

  const activeRoot = new Context();
  root = activeRoot;
  await activeRoot.use(ViewService);
  await activeRoot.use(renderer);
  await activeRoot.use(locale);
  const frame = await framed(activeRoot);
  await activeRoot.use(client);
  const app = activeRoot.use(guarded({ apply: (c: Context) => void c.provide("model.demos", model) }, "demos"));
  await app;
  await vi.waitFor(() => expect(hasMainEntry(activeRoot, "demos")).toBe(true));

  frame.open("demos");
  const { box } = frame;
  const connection = () => box.querySelector('.dm-composer-wrap [role="status"]');
  const send = () => box.querySelector<HTMLButtonElement>(".dm-send-btn");
  const draft = () => box.querySelector<HTMLTextAreaElement>(".dm-capsule-input");
  await vi.waitFor(() => expect(draft()).not.toBeNull());
  expect(box.querySelector(".dm-alert-banner")).toBeNull();
  expect(box.textContent).not.toContain("Embassy");
  expect(send()?.disabled).toBe(true);
  expect(connection()).toBeNull();
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(draft(), "Keep this draft");
  draft()?.dispatchEvent(new Event("input", { bubbles: true }));
  await vi.waitFor(() => expect(connection()?.textContent).toContain("Not connected"));

  await applyLanguages(["zh-Hans"]);
  await vi.waitFor(() => expect(connection()?.textContent).toBe("未连接"));
  await applyLanguages(["zh-Hant-HK"]);
  await vi.waitFor(() => expect(connection()?.textContent).toBe("未連接"));
  await applyLanguages(["en"]);
  device.serve("demos", async (call): Promise<ValueMap> => (call === "settings-get" ? { configured: true } : { threads: [] }));
  await device.settle();
  expect(send()?.disabled).toBe(true);
  expect(box.querySelector(".dm-alert-banner")).toBeNull();
  expect(box.querySelector(".dm-alert")).toBeNull();
  const retry = await vi.waitFor(() => {
    const button = [...box.querySelectorAll<HTMLButtonElement>(".dm-composer-wrap button")].find((item) => item.textContent === "Retry");
    if (!button) throw new Error("Missing retry after a failed connection.");
    return button;
  });
  device.online(true);
  retry.click();
  await vi.waitFor(() => expect(send()?.disabled).toBe(false));
  expect(connection()).toBeNull();
  expect(box.querySelector(".dm-alert-banner")).toBeNull();
  expect(draft()?.value).toBe("Keep this draft");

  device.serve("demos", async (call): Promise<ValueMap> => (call === "settings-get" ? { configured: false } : { threads: [] }));
  await vi.waitFor(() => expect(box.querySelector(".dm-alert-banner")).not.toBeNull());
  expect(send()?.disabled).toBe(true);
  expect(connection()).toBeNull();
  expect(box.textContent).toContain("Check the model and cloud computer in Embassy.");
  expect(box.textContent).toContain("Embassy");
  expect(box.textContent).not.toContain("AI Settings");

  device.serve("demos", undefined);
  await vi.waitFor(() => expect(box.querySelector(".dm-alert-banner")).toBeNull());
  expect(send()?.disabled).toBe(true);
  expect(draft()?.value).toBe("Keep this draft");
  expect(device.calls.some(({ call }) => call === "threads-send")).toBe(false);
  await app.dispose();
  device.dispose();
});

test("a paired bilingual canvas opens the other language edition and keeps its recording times through copy and review", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const drafts: DemosDeliverable[] = (["en", "zh-Hans"] as const).map((lang, i) => ({
    id: lang,
    kind: "post_article",
    title: lang,
    summary: "",
    createdAt: i + 1,
    blobs: [],
    body: JSON.stringify({
      lang,
      blocks: [{ kind: "paragraph", text: i ? "Talk sequence" : "Feature opening", ...(i ? { timeLabel: "77:16" } : {}) }],
    }),
  }));
  const go = vi.fn();
  function render(id: string) {
    const deliverable = drafts.find((d) => d.id === id);
    if (!deliverable) throw new Error("Unknown edition");
    root.render(
      <PaperCanvasPane
        canReceive
        pair="/post/recap/talk"
        useFile={vi.fn()}
        job="talk"
        deliverable={deliverable}
        deliverables={drafts}
        receipts={[]}
        canManageCity
        cityClosed={false}
        busy={false}
        adopt={vi.fn()}
        go={go}
        toast={vi.fn()}
        onSelectDeliverable={render}
        onClose={vi.fn()}
        t={(key) => key}
      />,
    );
  }
  try {
    render("en");
    await vi.waitFor(() => expect(host.textContent).toContain("Feature opening"));
    expect(host.querySelector(".dm-canvas-tabs")).toBeNull();
    host.querySelector<HTMLButtonElement>('[data-lang="zh-Hans"]')?.click();
    await vi.waitFor(() => expect(host.querySelector("article")?.textContent).toContain("Talk sequence"));
    expect(host.querySelector("article")?.textContent).not.toContain("Feature opening");
    expect(host.querySelector("time")?.textContent).toBe("77:16");
    const zh = drafts[1];
    if (!zh) throw new Error("Missing zh-Hans edition");
    expect(deliverableToMarkdown(zh)).toContain("[77:16]");
    expect(deliverableToCleanArticleText(zh)).toContain("[77:16]");
    expect(host.textContent).not.toMatch(/Save Draft|Publish/);
    [...host.querySelectorAll("button")].find((b) => b.textContent === "Receive in Post")?.click();
    expect(go).toHaveBeenCalledWith("/post/recap/talk/zh-Hans");
    host.querySelector<HTMLButtonElement>('[data-lang="en"]')?.click();
    await vi.waitFor(() => expect(host.textContent).toContain("Feature opening"));
  } finally {
    root.unmount();
    host.remove();
  }
});

test("Markdown renders headings, lists, tables, code copy button, and [1] citations while rejecting XSS script tags and javascript: URLs", async () => {
  const copiedTexts: string[] = [];
  Object.defineProperty(globalThis.navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (txt: string) => {
        copiedTexts.push(txt);
      },
    },
  });

  const host = document.createElement("div");
  document.body.append(host);
  const reactRoot = createRoot(host);

  const sample = [
    "## Solar Overview",
    "### Array Status",
    "#### Inverter Detail",
    "Peak output hit **42 kW** with *clean* `sinusoidal` wave [1].",
    "Safe [Grid Link](https://zuzalu.org/grid) vs [Bad](javascript:alert(1)).",
    "<script>window.__xss = true</script>",
    "- North roof\n- South roof",
    "1. Inspect meter\n2. Sign log",
    "> Local-first resilience",
    "| Metric | Value |\n| --- | --- |\n| Output | 42 kW |",
    "```ts\nconst kw = 42;\n```",
  ].join("\n\n");

  reactRoot.render(
    <Markdown
      text={sample}
      citations={[
        {
          index: 1,
          url: "https://zuzalu.org/grid",
          site: "zuzalu.org",
          title: "Civic Grid Report",
        },
      ]}
    />,
  );

  await vi.waitFor(() => expect(host.querySelector("h2.dm-md-h2")?.textContent).toBe("Solar Overview"));
  expect(host.querySelector("h3.dm-md-h3")?.textContent).toBe("Array Status");
  expect(host.querySelector("h4.dm-md-h4")?.textContent).toBe("Inverter Detail");
  expect(host.querySelectorAll("ul.dm-md-list li")).toHaveLength(2);
  expect(host.querySelectorAll("ol.dm-md-list li")).toHaveLength(2);
  expect(host.querySelector("blockquote.dm-md-quote")?.textContent).toContain("Local-first resilience");
  expect(host.querySelector("table.dm-md-table td")?.textContent).toBe("Output");

  expect(host.querySelectorAll("script")).toHaveLength(0);
  const links = [...host.querySelectorAll("a")];
  expect(links.some((a) => a.getAttribute("href")?.startsWith("javascript:"))).toBe(false);
  expect(links.some((a) => a.getAttribute("href") === "https://zuzalu.org/grid")).toBe(true);

  const citeBadge = host.querySelector("a.dm-cite-badge") as HTMLAnchorElement;
  expect(citeBadge.textContent).toBe("1");
  expect(citeBadge.getAttribute("href")).toBe("https://zuzalu.org/grid");
  expect(citeBadge.getAttribute("title")).toBe("zuzalu.org · Civic Grid Report");

  const copyBtn = host.querySelector(".dm-md-copybtn") as HTMLButtonElement;
  expect(copyBtn.textContent).toBe("Copy");
  copyBtn.click();
  await vi.waitFor(() => expect(copyBtn.textContent).toBe("Copied"));
  expect(copiedTexts).toEqual(["const kw = 42;"]);

  reactRoot.unmount();
});

test("The drawer keeps background learning out of files, manages routines, and renders Paper Canvas with Open in Post navigation", async () => {
  await applyLanguages(["en"]);

  const memories: Array<{ id: string; bot: string; topic: string; text: string; updatedAt: number }> = [];
  const routines: Array<{
    id: string;
    botId: string;
    ownerDid: string;
    name: string;
    prompt: string;
    enabled: boolean;
    schedule?: string;
    eventType?: string;
    createdAt: number;
    updatedAt: number;
  }> = [];
  let routineRunCount = 0;

  let drawerPeer: PeerBusServices | undefined;
  const device = start(demosApp, {
    me: "did:zu:ada",
    city: "did:zu:city",
    roles: ["coordinator"],
    residents: ["did:zu:ada"],
    now: NOW,
    commandBus: createPeerCommandBus(() => drawerPeer!),
    services: {
      demos: async (call, input): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok", provider: "DeepSeek" };
        if (call === "threads-list") return { threads: [] };
        if (call === "bots-list") {
          return {
            bots: [
              {
                botId: "demos",
                ownerDid: "did:zu:ada",
                agentDid: "did:zu:agent-demos",
                homeThreadId: "job_brain_1",
                homeState: "idle",
                unread: 0,
                memoryCount: memories.length,
                routineCount: routines.length,
                skillCount: 0,
                updatedAt: NOW,
              },
            ],
          };
        }
        if (call === "memory-list") {
          return { memories: memories.filter((m) => m.bot === String(input.bot)) };
        }
        if (call === "memory-save") {
          const item = {
            id: `mem_${memories.length + 1}`,
            bot: String(input.bot),
            topic: String(input.topic ?? "General"),
            text: String(input.text),
            updatedAt: NOW + 5,
          };
          memories.push(item);
          return { memory: item };
        }
        if (call === "memory-remove") {
          const idx = memories.findIndex((m) => m.id === String(input.id));
          if (idx >= 0) memories.splice(idx, 1);
          return { removed: true };
        }
        if (call === "routines-list") {
          return { routines: routines.filter((r) => !input.bot || r.botId === String(input.bot)) };
        }
        if (call === "routines-save") {
          const existingIdx = typeof input.id === "string" ? routines.findIndex((r) => r.id === input.id) : -1;
          const item = {
            id: typeof input.id === "string" ? input.id : `rt_${routines.length + 1}`,
            botId: String(input.bot),
            ownerDid: String(input.owner),
            name: String(input.name),
            prompt: String(input.prompt),
            enabled: input.enabled !== false,
            ...(typeof input.schedule === "string" ? { schedule: input.schedule } : {}),
            ...(typeof input.eventType === "string" ? { eventType: input.eventType } : {}),
            createdAt: NOW,
            updatedAt: NOW + 10,
          };
          if (existingIdx >= 0) routines[existingIdx] = item;
          else routines.push(item);
          return { routine: item };
        }
        if (call === "routines-run") {
          routineRunCount += 1;
          return { threadId: "job_brain_1", state: "idle" };
        }
        if (call === "routines-remove") {
          const idx = routines.findIndex((r) => r.id === String(input.id));
          if (idx >= 0) routines.splice(idx, 1);
          return { removed: true };
        }
        if (call === "threads-send") {
          return { threadId: "job_brain_1", state: "idle" };
        }
        if (call === "threads-get") {
          return threadSnapshotFromTest("job_brain_1", {
            job: "job_brain_1",
            bot: "demos",
            owner: "did:zu:ada",
            role: "general",
            state: "done",
            steps: 2,
            tokens: 300,
            text: "Synthesized grid brief [1].",
            deliverables: [
              {
                id: "deliv_canvas_1",
                kind: "post_article",
                title: "Microgrid Synthesis",
                summary: "Clean solar synthesis",
                body: JSON.stringify({
                  title: "Microgrid Synthesis",
                  lead: "Clean solar synthesis",
                  blocks: [
                    {
                      kind: "paragraph",
                      html: "<p>Verified <strong>42 kW</strong> array<script>alert(9)</script></p><ul><li><em>Battery</em> nominal</li></ul>",
                    },
                  ],
                }),
                createdAt: NOW + 20,
                blobs: [],
              },
            ],
            events: [
              { seq: 1, kind: "user", at: NOW, data: '{"text":"Synthesize solar brief"}' },
              {
                seq: 2,
                kind: "tool_call",
                at: NOW + 5,
                data: JSON.stringify({ callId: "tc_1", tool: "web_search", input: { query: "zuzalu solar" } }),
              },
              {
                seq: 3,
                kind: "tool_result",
                at: NOW + 8,
                data: JSON.stringify({
                  callId: "tc_1",
                  tool: "web_search",
                  ok: true,
                  output: JSON.stringify({
                    provider: "brave",
                    results: [{ url: "https://zuzalu.org/solar", site: "zuzalu.org", title: "Solar Notes" }],
                  }),
                }),
              },
              {
                seq: 4,
                kind: "assistant",
                at: NOW + 12,
                data: JSON.stringify({ text: "Synthesized grid brief [1]." }),
              },
              {
                seq: 5,
                kind: "deliverable",
                at: NOW + 20,
                data: JSON.stringify({ id: "deliv_canvas_1" }),
              },
            ],
          }) as unknown as ValueMap;
        }
        return {};
      },
    },
  });
  drawerPeer = device.ctx;
  seedCoordinatorRole(device);
  await seedContentBot(device);
  await device.settle();
  const model = device.model<DemosModel>("demos");

  const activeRoot = new Context();
  root = activeRoot;
  await activeRoot.use(ViewService);
  await activeRoot.use(renderer);
  await activeRoot.use(locale);
  const frame = await framed(activeRoot);
  await activeRoot.use(client);
  const app = activeRoot.use(guarded({ apply: (c: Context) => void c.provide("model.demos", model) }, "demos"));
  await app;
  await vi.waitFor(() => expect(hasMainEntry(activeRoot, "demos")).toBe(true));

  const goSpy = vi.spyOn(activeRoot.layout, "go");

  frame.open("demos");
  const { box } = frame;
  await typeRequest(box, "Summarize the microgrid talk.");
  box.querySelector<HTMLButtonElement>(".dm-send-btn")?.click();

  await vi.waitFor(() => expect(box.textContent).toContain("Microgrid Synthesis"));
  expect(box.querySelector(".dm-source-card")?.textContent).toContain("Solar Notes");
  expect(box.querySelector(".dm-stage .dm-thinking-row")).toBeNull();
  expect(box.textContent).not.toContain("web_search");
  (box.querySelector(".dm-agent-capsule") as HTMLButtonElement).click();
  await vi.waitFor(() => expect(box.querySelector(".dm-drawer")?.textContent).toContain("Microgrid Synthesis"));
  expect(box.textContent).not.toMatch(/Activity ·|Searching the web|web_search/);
  expect(box.querySelector(".dm-activity-toggle, .dm-activity-log")).toBeNull();
  (box.querySelector(".dm-agent-capsule") as HTMLButtonElement).click();
  await vi.waitFor(() => expect(box.querySelector(".dm-drawer")).toBeNull());

  const plusBtn = box.querySelector(".dm-plus-btn") as HTMLButtonElement;
  plusBtn.click();
  await vi.waitFor(() => expect(box.textContent).toContain("Web Search"));
  expect(box.textContent).not.toContain("Web Locked");
  const webMenuBtn = [...box.querySelectorAll(".dm-plus-popover button")].find((b) =>
    b.textContent?.includes("Web Search"),
  ) as HTMLButtonElement;
  expect(webMenuBtn.disabled).toBe(false);
  expect(webMenuBtn.getAttribute("aria-pressed")).toBe("true");

  const openCanvasBtn = box.querySelector("button.dm-article-card") as HTMLButtonElement;
  openCanvasBtn.click();
  await vi.waitFor(() => expect(box.querySelector('[data-drawer="canvas"]')).not.toBeNull());
  expect(box.querySelector(".dm-paper-doc")?.textContent).toContain("42 kW");
  expect(box.querySelector(".dm-paper-doc")?.textContent).toContain("Battery nominal");
  expect(box.querySelectorAll(".dm-paper-doc script")).toHaveLength(0);

  const canvasSaveDraft = [...box.querySelectorAll(".dm-canvas-foot button")].find(
    (b) => b.textContent === "Save Draft",
  ) as HTMLButtonElement;
  canvasSaveDraft.click();
  await vi.waitFor(() =>
    expect([...box.querySelectorAll(".dm-canvas-foot button")].some((b) => b.textContent === "Open in Post")).toBe(true),
  );
  const openInPostBtn = [...box.querySelectorAll(".dm-canvas-foot button")].find(
    (b) => b.textContent === "Open in Post",
  ) as HTMLButtonElement;
  openInPostBtn.click();
  expect(goSpy).toHaveBeenCalledWith("/post");

  frame.open("demos");
  await vi.waitFor(() => expect(box.querySelector(".dm-agent-capsule")).not.toBeNull());
  if (!box.querySelector('[data-drawer="open"]')) {
    const backBtn = [...box.querySelectorAll(".dm-canvas-pane button")].find((b) => b.textContent?.includes("Profile"));
    if (backBtn) (backBtn as HTMLButtonElement).click();
    else (box.querySelector(".dm-agent-capsule") as HTMLButtonElement).click();
  }
  await vi.waitFor(() => expect(box.querySelector('[data-drawer="open"]')).not.toBeNull());
  expect(box.querySelector(".dm-drawer")?.textContent).not.toContain("Bot’s Computer");
  expect(box.querySelector(".dm-drawer")?.textContent).not.toContain("Task Status");
  expect(box.querySelector(".dm-drawer")?.textContent).not.toContain("Sleeping");
  expect(box.querySelector(".dm-drawer")?.textContent).not.toContain("Private · Web Locked");
  expect(box.querySelector(".dm-drawer")?.textContent).not.toContain("Recent Work");
  expect(box.querySelector(".dm-drawer")?.textContent).not.toContain("New Chat");

  expect(box.querySelector(".dm-routine-suggestion")?.textContent).toContain("Create Routine");
  expect(box.querySelector(".dm-drawer")?.textContent).not.toMatch(/Connect to Events|Synthesize Recording & Slides/);
  const unsentRequest = "Check solar output every Friday morning.";
  await typeRequest(box, unsentRequest);

  await model.commands.saveRoutine.run({
    bot: "demos",
    name: "Morning Solar Check",
    prompt: "Check solar grid metrics.",
    schedule: "weekly:5:09:00",
    enabled: true,
  });
  await vi.waitFor(() => expect(box.querySelector("[data-routine-id]")).not.toBeNull());
  expect(box.querySelector(".dm-routine-suggestion")).toBeNull();

  const switchToggle = box.querySelector('.dm-drawer [role="switch"]') as HTMLButtonElement;
  expect(switchToggle.getAttribute("aria-checked")).toBe("true");
  switchToggle.click();
  await vi.waitFor(() =>
    expect((box.querySelector('.dm-drawer [role="switch"]') as HTMLButtonElement).getAttribute("aria-checked")).toBe("false"),
  );

  const runRes = await model.commands.runRoutine.run({ id: routines[0]?.id ?? "rt_1", bot: "demos" });
  expect(runRes.ok).toBe(true);
  expect(routineRunCount).toBe(1);
  expect(box.querySelector("[data-event-recap]")).toBeNull();
  const retired = await model.commands.saveRoutine.run({
    bot: "demos",
    name: "Event Recaps",
    prompt: "Prepare event drafts.",
    schedule: "after-event:30",
    enabled: true,
  });
  expect(retired.ok).toBe(false);
  expect(box.querySelector("[data-event-recap]")).toBeNull();
  const libraryTabBtn = [...box.querySelectorAll(".dm-drawer .dm-seg-btn")].find((b) => b.textContent === "Library") as HTMLButtonElement;
  memories.push({ id: "review", bot: "demos", text: "Verify sources.", topic: "Skill: Review", updatedAt: NOW - 1 });
  memories.push({ id: "later", bot: "demos", text: "Prefer short headings.", topic: "Style", updatedAt: NOW });
  libraryTabBtn.click();
  await vi.waitFor(() => expect(box.querySelector('.dm-drawer input[placeholder="Search"]')).not.toBeNull());
  await model.commands.saveMemory.run({ bot: "demos", topic: "Units", text: "Always quote kW and kWh." });
  const filterMenu = box.querySelector<HTMLButtonElement>('.dm-drawer button[aria-label="Sort and Filter"]');
  filterMenu?.click();
  await vi.waitFor(() => expect(filterMenu?.getAttribute("aria-expanded")).toBe("true"));
  expect(box.querySelector(".dm-drawer .dm-lib-filters")).toBeNull();
  expect(box.querySelectorAll(".dm-drawer .dm-library-entry")).toHaveLength(1);
  filterMenu?.click();
  expect(box.querySelector(".dm-drawer")?.textContent).toContain("Microgrid Synthesis");
  expect(box.querySelector(".dm-drawer")?.textContent).not.toMatch(/kWh|Verify sources|Prefer short headings|Skill|Memory|Forget/);

  const searchInput = box.querySelector('.dm-drawer input[placeholder="Search"]') as HTMLInputElement;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(searchInput, "kWh");
  searchInput.dispatchEvent(new Event("input", { bubbles: true }));
  await vi.waitFor(() => expect(box.querySelector(".dm-drawer")?.textContent).not.toContain("Microgrid Synthesis"));
  expect(box.querySelector("[data-memory-id]")).toBeNull();

  const attachment = box.querySelector("input.dm-file-input") as HTMLInputElement;
  Object.defineProperty(attachment, "files", { value: [new File(["My draft"], "unsent.md", { type: "text/markdown" })] });
  attachment.dispatchEvent(new Event("change", { bubbles: true }));
  await vi.waitFor(() => expect(box.querySelector(".dm-files")?.textContent).toContain("unsent.md"));
  expect(box.querySelector<HTMLTextAreaElement>(".dm-capsule-input")?.value).toBe(unsentRequest);

  await app.dispose();
  device.dispose();
});

test("chat shows questions, connectors, routines and deliverables and leaves reusable steps in the background", async () => {
  await applyLanguages(["en"]);
  let routineEnabled = true;

  const device = start(demosApp, {
    me: "did:zu:ada",
    city: "did:zu:city",
    roles: ["coordinator"],
    residents: ["did:zu:ada"],
    now: NOW,
    services: {
      demos: async (call, input): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok", provider: "DeepSeek" };
        if (call === "threads-list") return { threads: [] };
        if (call === "bots-list") return { bots: [] };
        if (call === "memory-list") {
          return {
            memories: [
              {
                id: "sk_mem_1",
                bot: "demos",
                topic: "Skill: Morning Conflict Brief",
                text: "Check today’s events and rooms | 1. Query events · 2. Flag room overlaps",
                updatedAt: NOW,
              },
            ],
          };
        }
        if (call === "routines-list") {
          return {
            routines: [
              {
                id: "rtn_stream_1",
                botId: "demos",
                ownerDid: "did:zu:ada",
                name: "Daily Venue Check",
                prompt: "Check venue overlaps",
                enabled: routineEnabled,
                schedule: "daily:08:00",
                createdAt: NOW,
                updatedAt: NOW,
              },
            ],
          };
        }
        if (call === "routines-save") {
          routineEnabled = input.enabled !== false;
          return {
            routine: {
              id: "rtn_stream_1",
              botId: "demos",
              ownerDid: "did:zu:ada",
              name: "Daily Venue Check",
              prompt: "Check venue overlaps",
              enabled: routineEnabled,
              schedule: "daily:08:00",
              createdAt: NOW,
              updatedAt: NOW + 10,
            },
          };
        }
        if (call === "threads-send") {
          return { threadId: "job_5controls", state: "idle" };
        }
        if (call === "threads-get") {
          return {
            thread: {
              threadId: "job_5controls",
              botId: "demos",
              ownerDid: "did:zu:ada",
              title: "Set up our daily venue check",
              state: "idle",
              tokens: 240,
              artifactCount: 0,
              createdAt: NOW,
              updatedAt: NOW + 12,
            },
            messages: [
              makeWireMessage({
                threadId: "job_5controls",
                seq: 1,
                role: "user",
                at: NOW,
                blocks: [{ kind: "text", text: "Set up our daily venue check" }],
              }),
              makeWireMessage({
                threadId: "job_5controls",
                seq: 2,
                role: "bot",
                at: NOW + 4,
                blocks: [
                  {
                    kind: "question",
                    questionId: "ask_1",
                    prompt: "Preferred run time?",
                    options: ["08:00 Daily", "09:00 Weekdays"],
                    status: "answered",
                    answer: "08:00 Daily",
                  },
                ],
              }),
              makeWireMessage({
                threadId: "job_5controls",
                seq: 3,
                role: "bot",
                at: NOW + 7,
                blocks: [
                  {
                    kind: "tool",
                    callId: "conn_1",
                    tool: "query_plugin",
                    summary: "plugin spaces is not granted to this Demos bot",
                    status: "error",
                    failed: true,
                    detail: JSON.stringify({ blocked: true, error: "plugin spaces is not granted to this Demos bot" }),
                  },
                ],
              }),
              makeWireMessage({
                threadId: "job_5controls",
                seq: 4,
                role: "bot",
                at: NOW + 9,
                blocks: [
                  {
                    kind: "tool",
                    callId: "rt_1",
                    tool: "routine_save",
                    summary: "Daily Venue Check",
                    status: "done",
                    detail: JSON.stringify({
                      ok: true,
                      widget: "routine",
                      routine: {
                        id: "rtn_stream_1",
                        bot: "demos",
                        name: "Daily Venue Check",
                        prompt: "Check venue overlaps",
                        enabled: true,
                        triggerKind: "schedule",
                        schedule: "daily:08:00",
                      },
                    }),
                  },
                ],
              }),
              makeWireMessage({
                threadId: "job_5controls",
                seq: 5,
                role: "bot",
                at: NOW + 12,
                blocks: [{ kind: "text", text: "Configured your skill and daily routine." }],
              }),
            ],
            cursor: 5,
            hasMoreBefore: false,
            queued: [],
          } as unknown as ValueMap;
        }
        return {};
      },
    },
  });
  seedCoordinatorRole(device);
  await device.settle();
  const model = device.model<DemosModel>("demos");
  await model.commands.configure.run({ disabledPlugins: ["spaces"] });

  const activeRoot = new Context();
  root = activeRoot;
  await activeRoot.use(ViewService);
  await activeRoot.use(renderer);
  await activeRoot.use(locale);
  const frame = await framed(activeRoot);
  await activeRoot.use(client);
  const app = activeRoot.use(guarded({ apply: (c: Context) => void c.provide("model.demos", model) }, "demos"));
  await app;
  await vi.waitFor(() => expect(hasMainEntry(activeRoot, "demos")).toBe(true));

  frame.open("demos");
  const { box } = frame;
  await typeRequest(box, "Set up a daily briefing using Events.");
  (box.querySelector(".dm-send-btn") as HTMLButtonElement).click();

  await vi.waitFor(() => expect(box.querySelector('[data-control="ask"][data-committed="true"]')).not.toBeNull());
  expect(box.querySelector('[data-control="ask"] [data-chosen="true"]')?.textContent).toContain("08:00 Daily");

  const connectorCard = box.querySelector('[data-control="connector"]') as HTMLElement;
  expect(connectorCard).not.toBeNull();
  expect(connectorCard.getAttribute("data-committed")).toBe("false");
  const enableBtn = [...connectorCard.querySelectorAll("button")].find((b) => b.textContent === "Connect") as HTMLButtonElement;
  enableBtn.click();
  await vi.waitFor(() => expect(box.querySelector('[data-control="connector"]')?.getAttribute("data-committed")).toBe("true"));
  expect(box.querySelector('[data-control="connector"]')?.textContent).toContain("Connected");

  const routineCard = box.querySelector('[data-control="routine"]') as HTMLElement;
  expect(routineCard).not.toBeNull();
  const routineSwitch = routineCard.querySelector('[role="switch"]') as HTMLButtonElement;
  expect(routineSwitch.getAttribute("aria-checked")).toBe("true");
  routineSwitch.click();
  await vi.waitFor(() =>
    expect((box.querySelector('[data-control="routine"] [role="switch"]') as HTMLButtonElement).getAttribute("aria-checked")).toBe("false"),
  );

  expect(box.querySelector('[data-control="skill"]')).toBeNull();
  expect(box.textContent).not.toMatch(/SKILL[.]md|View Skill|Use Skill|Download Skill|sk_mem_1|1[.] Query events/);

  await app.dispose();
  device.dispose();
});

test("left-rail dock supports pinned divider & star badge, per-bot unsent draft hover preview card, and right-click context menu (Unpin, Mark as Unread, New Window, Copy Bot Link, Hide from Sidebar, Replace with Another Bot)", async () => {
  await applyLanguages(["en"]);
  const copiedTexts: string[] = [];
  Object.defineProperty(globalThis.navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (txt: string) => {
        copiedTexts.push(txt);
      },
    },
  });
  const openedUrls: string[] = [];
  const origOpen = globalThis.open;
  globalThis.open = ((url?: string | URL) => {
    openedUrls.push(String(url ?? ""));
    return null;
  }) as typeof globalThis.open;

  try {
    const device = start(demosApp, {
      me: "did:zu:ada",
      city: "did:zu:city",
      roles: ["coordinator"],
      residents: ["did:zu:ada"],
      now: NOW,
    });
    seedCoordinatorRole(device);
    await seedContentBot(device);
    device.serve("demos", async (call, input): Promise<ValueMap> => {
      if (call === "settings-get") return { key: "ok", provider: "DeepSeek" };
      if (call === "threads-list") {
        return {
          threads: [
            {
              threadId: "dm_pol_conv_99",
              botId: "demos",
              ownerDid: "did:zu:ada",
              title: "Check venue schedule",
              state: "idle",
              tokens: 120,
              artifactCount: 0,
              createdAt: NOW - 1000,
              updatedAt: NOW,
            },
          ],
        };
      }
      if (call === "threads-get") {
        return threadSnapshotFromTest("dm_pol_conv_99", {
          job: "dm_pol_conv_99",
          bot: "demos",
          owner: "did:zu:ada",
          role: "general",
          state: "done",
          text: "All rooms clear today.",
          steps: 1,
          tokens: 120,
          events: [
            { seq: 1, kind: "user", at: NOW - 1000, data: '{"text":"Check venue schedule"}' },
            { seq: 2, kind: "assistant", at: NOW, data: '{"text":"All rooms clear today."}' },
          ],
        }) as unknown as ValueMap;
      }
      if (call === "bots-list") return { bots: [] };
      if (call === "bots-get") {
        const botId = String(input.bot ?? "demos");
        return {
          bot: {
            botId,
            ownerDid: "did:zu:ada",
            agentDid: `did:zu:agent-${botId}`,
            ...(botId === "demos" ? { homeThreadId: "dm_pol_conv_99", homeState: "idle" } : {}),
            memoryCount: 0,
            routineCount: 0,
            skillCount: 0,
            unread: 0,
            updatedAt: NOW,
          },
          soul: "",
          memoriesJson: "[]",
          skillsJson: "[]",
        };
      }
      if (call === "memory-list") return { memories: [] };
      if (call === "routines-list") return { routines: [] };
      return {};
    });
    await device.settle();
    const model = device.model<DemosModel>("demos");
    await model.commands.saveBot.run({
      id: "zu",
      name: "Zu",
      icon: "amphora:crimson",
      prompt: "Personal routine helper",
    });
    await model.commands.configure.run({ bot: "demos" });

    const activeRoot = new Context();
    root = activeRoot;
    await activeRoot.use(ViewService);
    await activeRoot.use(renderer);
    await activeRoot.use(locale);
    const frame = await framed(activeRoot);
    await activeRoot.use(client);
    const app = activeRoot.use(guarded({ apply: (c: Context) => void c.provide("model.demos", model) }, "demos"));
    await app;
    await vi.waitFor(() => expect(hasMainEntry(activeRoot, "demos")).toBe(true));

    frame.open("demos");
    const { box } = frame;
    await vi.waitFor(() => expect(box.querySelector('[data-bot-id="demos"]')).not.toBeNull());

    const polTile = box.querySelector('[data-bot-id="demos"]') as HTMLButtonElement;
    expect(polTile.getAttribute("data-pinned")).toBe("true");
    expect(polTile.querySelector('[data-pinned-badge="true"]')).not.toBeNull();
    expect(box.querySelector(".dm-dock-sep")).not.toBeNull();

    const zuTile = box.querySelector('[data-bot-id="zu"]') as HTMLButtonElement;
    zuTile.click();
    await vi.waitFor(() => expect(model.sources.state.getSnapshot().activeBot.id).toBe("zu"));

    const composer = box.querySelector(".dm-capsule-input") as HTMLTextAreaElement;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
      composer,
      "Help me set up a routine. Ask me what it should do and when to run.",
    );
    composer.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(composer.value).toContain("Help me set up a routine."));

    (box.querySelector('[data-bot-id="demos"]') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(model.sources.state.getSnapshot().activeBot.id).toBe("demos"));
    await vi.waitFor(() => expect((box.querySelector(".dm-capsule-input") as HTMLTextAreaElement).value).toBe(""));

    const zuTileAfterSwitch = box.querySelector('[data-bot-id="zu"]') as HTMLButtonElement;
    zuTileAfterSwitch.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    await vi.waitFor(() => expect(box.querySelector('[data-dock-preview="zu"]')).not.toBeNull());
    expect(box.querySelector('[data-dock-preview="zu"]')?.textContent).not.toContain("Draft:");
    expect(box.querySelector('[data-dock-preview="zu"]')?.textContent).not.toContain("Help me set up a routine.");

    const polTileActive = box.querySelector('[data-bot-id="demos"]') as HTMLButtonElement;
    polTileActive.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(box.querySelector('[data-dock-menu="demos"]')).not.toBeNull());
    expect(box.querySelector('[data-dock-preview="zu"]')).toBeNull();

    const menuText = box.querySelector('[data-dock-menu="demos"]')?.textContent ?? "";
    expect(menuText).toContain("Unpin");
    expect(menuText).toContain("Mark as Unread");
    expect(menuText).toContain("New Window");
    expect(menuText).toContain("Copy Bot Link");
    expect(menuText).not.toMatch(/conversation id|task id|session/i);
    expect(menuText).toContain("Hide from Sidebar");
    expect(menuText).toContain("Replace with Another Bot");

    (box.querySelector('[data-menu-action="unread"]') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(box.querySelector('[data-bot-id="demos"] [data-unread-dot="true"]')).not.toBeNull());

    (box.querySelector('[data-bot-id="demos"]') as HTMLButtonElement).dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    );
    await vi.waitFor(() => expect(box.querySelector('[data-menu-action="copy-link"]')).not.toBeNull());
    (box.querySelector('[data-menu-action="copy-link"]') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(copiedTexts.at(-1)).toMatch(/\?bot=demos$/));
    expect(copiedTexts.join(" ")).not.toContain("dm_pol_conv_99");

    (box.querySelector('[data-bot-id="demos"]') as HTMLButtonElement).dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    );
    await vi.waitFor(() => expect(box.querySelector('[data-menu-action="new-window"]')).not.toBeNull());
    (box.querySelector('[data-menu-action="new-window"]') as HTMLButtonElement).click();
    expect(openedUrls.some((u) => u.includes("?bot=demos"))).toBe(true);

    (box.querySelector('[data-bot-id="content"]') as HTMLButtonElement).dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    );
    await vi.waitFor(() => expect(box.querySelector('[data-dock-menu="content"] [data-menu-action="hide"]')).not.toBeNull());
    (box.querySelector('[data-menu-action="hide"]') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(box.querySelector('[data-bot-id="content"]')).toBeNull());
    expect(box.querySelector('[data-dock-action="all-bots"]')).not.toBeNull();

    (box.querySelector('[data-bot-id="zu"]') as HTMLButtonElement).dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    );
    await vi.waitFor(() => expect(box.querySelector('[data-dock-menu="zu"] [data-menu-action="replace"]')).not.toBeNull());
    (box.querySelector('[data-menu-action="replace"]') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(box.querySelector('[data-replace-target="content"]')).not.toBeNull());
    (box.querySelector('[data-replace-target="content"]') as HTMLButtonElement).click();

    await vi.waitFor(() => expect(model.sources.state.getSnapshot().activeBot.id).toBe("content"));
    await vi.waitFor(() => expect(box.querySelector('[data-bot-id="content"]')).not.toBeNull());
    expect(box.querySelector('[data-bot-id="zu"]')).toBeNull();

    (box.querySelector('[data-dock-action="all-bots"]') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(box.querySelector('[data-unhide-bot="zu"]')).not.toBeNull());
    (box.querySelector('[data-unhide-bot="zu"]') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(box.querySelector('[data-bot-id="zu"]')).not.toBeNull());

    await app.dispose();
    device.dispose();
  } finally {
    globalThis.open = origOpen;
  }
});

test("waiting status is a single noninteractive line that clears when work stops or finishes", async () => {
  await applyLanguages(["en"]);
  const device = start(demosApp, {
    me: "did:zu:ada",
    city: "did:zu:city",
    roles: ["coordinator"],
    residents: ["did:zu:ada"],
    now: NOW,
  });
  seedCoordinatorRole(device);

  const waiting = "Waiting for a cloud computer. This task will start automatically.";
  const retrying = "All cloud computers are busy. This task will retry automatically.";
  let phase: "queued" | "retrying" | "thinking" | "tool" | "plan" | "stopped" | "done" = "queued";
  let cursorSeq = 0;
  const nextCursor = (min = 1) => {
    cursorSeq = Math.max(cursorSeq + 1, min);
    return cursorSeq;
  };
  device.serve("demos", async (call, input): Promise<ValueMap> => {
    if (call === "settings-get") return { key: "ok", provider: "DeepSeek" };
    if (call === "threads-list") return { threads: [] };
    if (call === "threads-send") {
      return { threadId: "dm_shimmer_1", state: "running" };
    }
    if (call === "threads-stop") return { threadId: "dm_shimmer_1", state: "stopped" };
    if (call === "threads-get") {
      if (phase === "queued" || phase === "retrying" || phase === "thinking") {
        return {
          thread: {
            threadId: "dm_shimmer_1",
            botId: "demos",
            ownerDid: "did:zu:ada",
            title: "Research the Zu protocol",
            state: "running",
            ...(phase === "thinking" ? {} : { error: phase === "retrying" ? retrying : waiting }),
            tokens: 0,
            artifactCount: 0,
            createdAt: Date.now() - 10_000,
            updatedAt: Date.now(),
          },
          messages: [
            makeWireMessage({
              threadId: "dm_shimmer_1",
              seq: 1,
              role: "user",
              at: Date.now() - 10_000,
              blocks: [{ kind: "text", text: "Research the Zu protocol" }],
            }),
          ],
          cursor: nextCursor(1),
          hasMoreBefore: false,
          queued: [],
          live: { phase: phase === "thinking" ? "thinking" : "queued" },
        } as unknown as ValueMap;
      }
      if (phase === "tool") {
        return {
          thread: {
            threadId: "dm_shimmer_1",
            botId: "demos",
            ownerDid: "did:zu:ada",
            title: "Transcribe this recording",
            state: "running",
            tokens: 40,
            artifactCount: 0,
            createdAt: Date.now() - 190_000,
            updatedAt: Date.now(),
          },
          messages: [
            makeWireMessage({
              threadId: "dm_shimmer_1",
              seq: 1,
              role: "user",
              at: Date.now() - 190_000,
              blocks: [{ kind: "text", text: "Transcribe this recording" }],
            }),
            makeWireMessage({
              threadId: "dm_shimmer_1",
              seq: 2,
              role: "bot",
              at: Date.now() - 189_000,
              blocks: [{ kind: "tool", callId: "c0", tool: "web_search", status: "error", failed: true }],
            }),
            makeWireMessage({
              threadId: "dm_shimmer_1",
              seq: 3,
              role: "bot",
              at: Date.now() - 5_000,
              blocks: [{ kind: "tool", callId: "c1", tool: "transcribe_audio", status: "running" }],
            }),
          ],
          cursor: nextCursor(3),
          hasMoreBefore: false,
          queued: [],
          live: { phase: "tool", tools: [{ callId: "c1", name: "transcribe_audio", status: "running" }] },
        } as unknown as ValueMap;
      }
      if (phase === "stopped") {
        return {
          thread: {
            threadId: "dm_shimmer_1",
            botId: "demos",
            ownerDid: "did:zu:ada",
            title: "Check connections",
            state: "stopped",
            tokens: 128,
            artifactCount: 0,
            createdAt: NOW,
            updatedAt: NOW + 40,
          },
          messages: [
            makeWireMessage({
              threadId: "dm_shimmer_1",
              seq: 1,
              role: "user",
              at: NOW,
              blocks: [{ kind: "text", text: "Check connections" }],
            }),
            ...Array.from({ length: 10 }, (_, i) =>
              makeWireMessage({
                threadId: "dm_shimmer_1",
                seq: 2 + i,
                role: "bot",
                at: NOW + 2 + i,
                blocks: [{ kind: "tool", callId: String(i), tool: "bash", summary: "pol events list", status: "done" }],
              }),
            ),
          ],
          cursor: nextCursor(11),
          hasMoreBefore: false,
          queued: [],
        } as unknown as ValueMap;
      }
      if (phase === "plan") {
        return {
          thread: {
            threadId: "dm_shimmer_1",
            botId: "demos",
            ownerDid: "did:zu:ada",
            title: "Research motion design",
            state: "running",
            tokens: 80,
            artifactCount: 0,
            createdAt: Date.now() - 125_000,
            updatedAt: Date.now(),
          },
          messages: [
            makeWireMessage({
              threadId: "dm_shimmer_1",
              seq: 1,
              role: "user",
              at: Date.now() - 125_000,
              blocks: [{ kind: "text", text: "Research motion design" }],
            }),
            makeWireMessage({
              threadId: "dm_shimmer_1",
              seq: 3,
              role: "bot",
              at: Date.now() - 121_000,
              blocks: [{ kind: "tool", callId: "c1", tool: "transcribe_audio", status: "done", detail: "{}" }],
            }),
            makeWireMessage({
              threadId: "dm_shimmer_1",
              seq: 4,
              role: "system",
              at: Date.now() - 120_000,
              blocks: [
                {
                  kind: "card_feedback",
                  action: "plan",
                  payloadJson: '{"steps":[{"title":"Researching motion design","status":"in_progress"}]}',
                },
              ],
            }),
          ],
          cursor: nextCursor(4),
          hasMoreBefore: false,
          queued: [],
          live: { phase: "thinking" },
        } as unknown as ValueMap;
      }
      return {
        ...threadSnapshotFromTest("dm_shimmer_1", {
          job: "dm_shimmer_1",
          bot: "demos",
          owner: "did:zu:ada",
          role: "general",
          state: "done",
          steps: 2,
          tokens: 180,
          text: "All clear.",
          events: [
            { seq: 1, kind: "user", at: NOW - 20_000, data: '{"text":"Check connections"}' },
            { seq: 12, kind: "assistant", at: NOW, data: '{"text":"All clear."}' },
          ],
        }),
        cursor: nextCursor(12),
      } as unknown as ValueMap;
    }
    if (call === "bots-list") return { bots: [] };
    if (call === "bots-get") {
      return {
        bot: {
          botId: String(input.bot ?? "demos"),
          ownerDid: "did:zu:ada",
          agentDid: "did:zu:agent-demos",
          memoryCount: 0,
          routineCount: 0,
          skillCount: 0,
          unread: 0,
          updatedAt: NOW,
        },
        soul: "",
        memoriesJson: "[]",
        skillsJson: "[]",
      };
    }
    if (call === "memory-list") return { memories: [] };
    if (call === "routines-list") return { routines: [] };
    return {};
  });

  await device.settle();
  const model = device.model<DemosModel>("demos");

  const activeRoot = new Context();
  root = activeRoot;
  await activeRoot.use(ViewService);
  await activeRoot.use(renderer);
  await activeRoot.use(locale);
  const frame = await framed(activeRoot);
  await activeRoot.use(client);
  const app = activeRoot.use(guarded({ apply: (c: Context) => void c.provide("model.demos", model) }, "demos"));
  await app;
  await vi.waitFor(() => expect(hasMainEntry(activeRoot, "demos")).toBe(true));

  frame.open("demos");
  const { box } = frame;
  await typeRequest(box, "Check this week’s room bookings.");
  (box.querySelector(".dm-send-btn") as HTMLButtonElement).click();

  const progress = () => box.querySelector(".dm-thinking-row .dm-shimmer-text")?.textContent;
  await vi.waitFor(() => expect(progress()).toBe(waiting));
  expect(box.querySelector('[role="alert"], .dm-status-card')).toBeNull();
  expect(box.querySelector<HTMLButtonElement>(".dm-stop-pill")?.disabled).toBe(false);
  phase = "retrying";
  await model.commands.open.run({ job: "dm_shimmer_1" });
  await vi.waitFor(() => expect(progress()).toBe(retrying));
  expect(box.querySelector('[role="alert"], .dm-status-card')).toBeNull();
  await applyLanguages(["zh-Hans"]);
  await vi.waitFor(() => expect(progress()).toBe("云电脑目前都在使用中，任务将自动重试。"));
  await applyLanguages(["zh-Hant"]);
  await vi.waitFor(() => expect(progress()).toBe("雲電腦目前都在使用中，任務將自動重試。"));
  await applyLanguages(["en"]);
  phase = "thinking";
  await model.commands.open.run({ job: "dm_shimmer_1" });
  await vi.waitFor(() => expect(progress()).toBe("Thinking carefully"));
  expect(box.querySelector(".dm-thinking-row")?.getAttribute("data-visual")).toBe("dots");
  expect(box.querySelector('[role="alert"], .dm-status-card')).toBeNull();

  phase = "tool";
  await model.commands.open.run({ job: "dm_shimmer_1" });
  await vi.waitFor(() => expect(box.querySelector(".dm-thinking-row")?.getAttribute("data-visual")).toBe("bot"));
  expect(progress()).toBe("Transcribing audio");
  expect(box.querySelector(".dm-thinking-elapsed")).toBeNull();
  expect(box.querySelectorAll(".dm-thinking-row")).toHaveLength(1);
  expect(box.querySelector(".dm-thinking-row")?.closest('button, [role="button"], [aria-expanded], details')).toBeNull();
  expect(box.querySelector(".dm-activity-toggle, .dm-activity-log")).toBeNull();
  expect(box.textContent).not.toMatch(/Searching the web|web_search|transcribe_audio/);

  phase = "plan";
  await model.commands.open.run({ job: "dm_shimmer_1" });
  await vi.waitFor(() => expect(box.querySelector(".dm-thinking-row .dm-shimmer-text")?.textContent).toBe("Researching motion design"));

  phase = "stopped";
  await model.commands.open.run({ job: "dm_shimmer_1" });
  await vi.waitFor(() => expect(box.querySelector("[data-status=stopped]")).not.toBeNull());
  expect(box.querySelector(".dm-activity-toggle, .dm-activity-log")).toBeNull();
  expect(box.textContent).not.toMatch(/Activity ·|bash|Checking item|pol events|Evidence/);
  expect(box.querySelector(".dm-thinking-row")).toBeNull();

  const history = box.querySelector(".dm-chat-scroll") as HTMLElement;
  Object.defineProperties(history, { clientHeight: { value: 300 }, scrollHeight: { value: 900 } });
  history.scrollTop = 100;
  history.dispatchEvent(new Event("scroll"));
  await vi.waitFor(() => expect(box.querySelector(".dm-jump")).not.toBeNull());
  expect(box.querySelector(".dm-jump-count")).toBeNull();
  phase = "done";
  await model.commands.open.run({ job: "dm_shimmer_1" });
  await vi.waitFor(() => expect(box.textContent).toContain("All clear."));
  expect(box.querySelector(".dm-jump-count")?.textContent).toBe("1");
  expect(history.scrollTop).toBe(100);
  box.querySelector<HTMLButtonElement>(".dm-jump")?.click();
  await vi.waitFor(() => expect(box.querySelector(".dm-jump")).toBeNull());
  expect(box.querySelector(".dm-thinking-row")).toBeNull();

  phase = "retrying";
  await model.commands.open.run({ job: "dm_shimmer_1" });
  await vi.waitFor(() => expect(progress()).toBe(retrying));
  box.querySelector<HTMLButtonElement>(".dm-stop-pill")?.click();
  await vi.waitFor(() => expect(box.querySelector('[data-status="stopped"] button')?.textContent).toBe("Follow Up"));
  expect(model.sources.state.getSnapshot().active?.error).toBeUndefined();
  expect(box.textContent).not.toContain(retrying);
  expect(box.querySelector('[role="alert"], .dm-thinking-row')).toBeNull();

  await app.dispose();
  device.dispose();
});

test.each([false, true])("renders optimistic input, restores errors and times visible replies, short texts %s", async (short) => {
  await applyLanguages(["en"]);
  const measurements = vi.spyOn(performance, "measure");
  const stage = (name: string) => measurements.mock.calls.find(([key]) => key === `pol:agent:${name}`)?.[1];
  let releaseStart: (() => void) | undefined;
  let rejectSay: ((err: Error) => void) | undefined;
  let phase: "running_verify" | "done" = "running_verify";
  let finalCursor: number | undefined;
  const firstBatch = [
    makeWireMessage({ threadId: "dm_opt_1", seq: 1, role: "user", at: NOW - 2, blocks: [{ kind: "text", text: "Last week" }] }),
    makeWireMessage({ threadId: "dm_opt_1", seq: 2, role: "system", at: NOW - 1, blocks: [{ kind: "text", text: "done" }] }),
    makeWireMessage({ threadId: "dm_opt_1", seq: 3, role: "user", at: NOW, blocks: [{ kind: "text", text: "Draft today’s schedule" }] }),
    makeWireMessage({ threadId: "dm_opt_1", seq: 4, role: "user", at: NOW + 1, blocks: [{ kind: "text", text: "Keep it brief" }] }),
  ];

  const device = start(demosApp, {
    me: "did:zu:bob",
    city: "did:zu:city",
    residents: ["did:zu:bob"],
    roles: ["coordinator"],
    now: NOW,
    services: {
      demos: async (call, args): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok" };
        if (call === "bots-list") return { bots: [] };
        if (call === "memory-list") return { memories: [] };
        if (call === "routines-list") return { routines: [] };
        if (call === "threads-list") return { threads: [] };
        if (call === "threads-send") {
          if (typeof args.threadId === "string" && args.threadId) {
            if (args.text === "Add times") {
              phase = "done";
              return { threadId: "dm_opt_1", state: "running" };
            }
            return await new Promise<never>((_resolve, reject) => {
              rejectSay = reject;
            });
          }
          await new Promise<void>((resolve) => {
            releaseStart = resolve;
          });
          return { threadId: "dm_opt_1", state: "running" };
        }
        if (call === "threads-get") {
          if (phase === "running_verify") {
            return {
              thread: {
                threadId: "dm_opt_1",
                botId: "demos",
                ownerDid: "did:zu:bob",
                title: "Draft today’s schedule",
                state: "running",
                tokens: 90,
                artifactCount: 0,
                createdAt: NOW - 2,
                updatedAt: NOW + 5,
              },
              messages: short
                ? [
                    ...firstBatch,
                    makeWireMessage({
                      threadId: "dm_opt_1",
                      seq: 5,
                      role: "bot",
                      at: NOW + 5,
                      blocks: [{ kind: "text", text: "I’m checking the times.", interim: true }],
                    }),
                  ]
                : firstBatch,
              cursor: short ? 5 : 4,
              hasMoreBefore: false,
              queued: [],
              ...(short ? {} : { live: { phase: "streaming", text: "Today’s schedule is ready.\n\nDrafting details" } }),
            } as unknown as ValueMap;
          }
          finalCursor = Number(args.afterSeq ?? 0);
          return {
            thread: {
              threadId: "dm_opt_1",
              botId: "demos",
              ownerDid: "did:zu:bob",
              title: "Draft today’s schedule",
              state: "idle",
              tokens: 90,
              artifactCount: 0,
              createdAt: NOW - 2,
              updatedAt: NOW + 8,
            },
            messages: [
              makeWireMessage({ threadId: "dm_opt_1", seq: 6, role: "user", at: NOW + 6, blocks: [{ kind: "text", text: "Add times" }] }),
              makeWireMessage({
                threadId: "dm_opt_1",
                seq: 7,
                role: "bot",
                at: NOW + 7,
                blocks: [{ kind: "text", text: "It starts at noon." }],
              }),
            ],
            cursor: 7,
            hasMoreBefore: false,
            queued: [],
          } as unknown as ValueMap;
        }
        return {};
      },
    },
  });
  try {
    await device.settle();
    const model = device.model<DemosModel>("demos");

    const activeRoot = new Context();
    root = activeRoot;
    await activeRoot.use(ViewService);
    await activeRoot.use(renderer);
    await activeRoot.use(locale);
    const frame = await framed(activeRoot);
    await activeRoot.use(client);
    const app = activeRoot.use(guarded({ apply: (c: Context) => void c.provide("model.demos", model) }, "demos"));
    await app;
    await vi.waitFor(() => expect(hasMainEntry(activeRoot, "demos")).toBe(true));

    frame.open("demos");
    const { box } = frame;

    await typeRequest(box, "Draft today’s schedule");
    const input = box.querySelector(".dm-capsule-input") as HTMLTextAreaElement;
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));

    await vi.waitFor(() => expect(input.value).toBe(""));
    expect(box.querySelector(".dm-user-pill")?.textContent).toContain("Draft today’s schedule");
    expect(releaseStart).toBeDefined();
    expect(model.sources.state.getSnapshot().tasks).toHaveLength(0);
    expect(model.sources.state.getSnapshot().active).toBeUndefined();

    expect(stage("frame")).toBeUndefined();
    releaseStart?.();
    await vi.waitFor(() => expect(box.textContent).toContain(short ? "I’m checking the times." : "Today’s schedule is ready."));
    expect([...box.querySelectorAll(".dm-user-pill")].filter((node) => node.textContent === "Draft today’s schedule")).toHaveLength(1);
    expect(box.querySelectorAll(".dm-thinking-row")).toHaveLength(1);
    if (!short) expect(box.querySelector(".dm-thinking-row")?.textContent).toBe("Replying");
    expect(box.textContent).not.toContain("Thinking carefully");

    await vi.waitFor(() => expect(stage("frame")).toMatchObject({ detail: { turn: expect.stringMatching(/^[a-f0-9]{16}$/) } }));
    const timing = model.sources.state.getSnapshot().active?.timing;
    expect(timing?.seq).toBe(3);
    expect(stage("frame")).toMatchObject({ detail: { turn: timing?.turn, streaming: !short } });
    if (short) expect(stage("frame")).toMatchObject({ detail: { phase: "interim" } });
    expect(stage("final-frame")).toBeUndefined();
    expect(JSON.stringify(stage("frame"))).not.toMatch(/bob|schedule|dm_opt_1/);
    expect(stage("end")).toBeUndefined();
    await typeRequest(box, "Add times");
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(model.sources.state.getSnapshot().active?.state).toBe("done"));

    expect(finalCursor).toBe(short ? 5 : 4);
    expect(model.sources.state.getSnapshot().active?.timing?.seq).toBe(3);
    await vi.waitFor(() => expect(stage("end")).toMatchObject({ detail: { turn: timing?.turn, outcome: "done" } }));
    if (short) await vi.waitFor(() => expect(stage("final-frame")).toMatchObject({ detail: { turn: timing?.turn, phase: "final" } }));
    expect(measurements.mock.calls.filter(([name]) => name === "pol:agent:frame")).toHaveLength(1);
    measurements.mockRestore();
    await typeRequest(box, "Add lunch details");
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));

    await vi.waitFor(() => expect(input.value).toBe(""));
    expect(box.textContent).toContain("Add lunch details");
    expect(model.sources.state.getSnapshot().active?.entries?.at(-1)?.entryId).toBe(7);
    await vi.waitFor(() => expect(rejectSay).toBeDefined());

    rejectSay?.(new Error("Temporary network error"));
    await vi.waitFor(() => expect(input.value).toBe("Add lunch details"));
    await vi.waitFor(() => expect(box.querySelector('.dm-user-wrap[aria-busy="true"]')).toBeNull());
    expect(box.textContent).toContain("Temporary network error");

    await app.dispose();
  } finally {
    measurements.mockRestore();
    device.dispose();
  }
});

test("composer supersedes pending tool approval naturally on Enter, keeps drawer and global settings memory-free, and manages Bot Knowledge", async () => {
  await applyLanguages(["en"]);
  const approvePayloads: Array<Readonly<Record<string, unknown>>> = [];
  const sayPayloads: Array<Readonly<Record<string, unknown>>> = [];
  const deletePayloads: Array<Readonly<Record<string, unknown>>> = [];
  let memories: Array<{ id: string; bot: string; topic?: string; text: string; updatedAt: number }> = [
    { id: "mem_note_1", bot: "demos", topic: "Notes", text: "Private draft note", updatedAt: NOW - 5 },
    { id: "mem_shared_1", bot: "shared", topic: "Communication", text: "Prefers concise English replies.", updatedAt: NOW - 4 },
  ];
  const skills = [
    {
      slug: "weekly-recap",
      name: "Weekly Recap",
      summary: "Draft a concise weekly summary from recent notes.",
      steps: ["Read recent notes", "Write a 3-bullet summary"],
      revision: "rev_1",
      learned: false,
      canRestore: false,
    },
  ];
  let phase: "pending_tool" | "done" = "pending_tool";

  const device = start(demosApp, {
    me: "did:zu:bob",
    city: "did:zu:city",
    residents: ["did:zu:bob"],
    roles: ["coordinator"],
    now: NOW,
    services: {
      demos: async (call, input): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok" };
        if (call === "bots-list") return { bots: [] };
        if (call === "routines-list") return { routines: [] };
        if (call === "skills-list") return { skills };
        if (call === "memory-list") return { memories: memories.filter((item) => item.bot === String(input.bot)) };
        if (call === "memory-save") {
          const item = {
            id: `mem_${memories.length + 1}`,
            bot: String(input.bot),
            ...(input.kind === "article" ? { kind: input.kind, origin: "owner" } : {}),
            ...(typeof input.topic === "string" && input.topic ? { topic: input.topic } : {}),
            text: String(input.text),
            updatedAt: NOW,
          };
          memories = [...memories, item];
          return { memory: item };
        }
        if (call === "memory-remove") {
          deletePayloads.push(input);
          memories = memories.filter((item) => !(item.id === String(input.id) && item.bot === String(input.bot)));
          return { removed: true };
        }
        if (call === "threads-list") {
          return {
            threads: [
              {
                threadId: "dm_wait_1",
                botId: "demos",
                ownerDid: "did:zu:bob",
                title: "Check workspace",
                state: phase === "pending_tool" ? "waiting_input" : "idle",
                tokens: 40,
                artifactCount: 0,
                createdAt: NOW,
                updatedAt: NOW,
              },
            ],
          };
        }
        if (call === "threads-get") {
          if (phase === "pending_tool") {
            return threadSnapshotFromTest("dm_wait_1", {
              job: "dm_wait_1",
              bot: "demos",
              owner: "did:zu:bob",
              role: "general",
              state: "waiting_approval",
              steps: 1,
              tokens: 40,
              pending: { callId: "call_tool_1", tool: "sandbox_exec", input: JSON.stringify({ command: "ls -la" }) },
              events: [{ seq: 1, kind: "user", at: NOW, data: '{"text":"Check workspace"}' }],
            }) as unknown as ValueMap;
          }
          return threadSnapshotFromTest("dm_wait_1", {
            job: "dm_wait_1",
            bot: "demos",
            owner: "did:zu:bob",
            role: "general",
            state: "done",
            steps: 2,
            tokens: 60,
            text: "Summarized without running the command.",
            events: [
              { seq: 1, kind: "user", at: NOW, data: '{"text":"Check workspace"}' },
              { seq: 2, kind: "user", at: NOW + 5, data: '{"text":"Skip the command and summarize"}' },
              { seq: 3, kind: "assistant", at: NOW + 6, data: '{"text":"Summarized without running the command."}' },
            ],
          }) as unknown as ValueMap;
        }
        if (call === "devices-submit") {
          approvePayloads.push(input);
          return {
            item: {
              workId: String(input.workId ?? "call_tool_1"),
              threadId: "dm_wait_1",
              botId: "demos",
              connector: "device",
              action: "sandbox_exec",
              summary: "Check workspace",
              payloadJson: JSON.stringify({ command: "ls -la" }),
              status: "declined",
              createdAt: NOW,
              updatedAt: NOW + 4,
            },
          };
        }
        if (call === "threads-send") {
          sayPayloads.push(input);
          phase = "done";
          return { threadId: "dm_wait_1", state: "idle" };
        }
        return {};
      },
    },
  });
  await device.settle();
  const model = device.model<DemosModel>("demos");

  const activeRoot = new Context();
  root = activeRoot;
  await activeRoot.use(ViewService);
  await activeRoot.use(renderer);
  await activeRoot.use(locale);
  const frame = await framed(activeRoot);
  await activeRoot.use(client);
  const app = activeRoot.use(guarded({ apply: (c: Context) => void c.provide("model.demos", model) }, "demos"));
  await app;
  await vi.waitFor(() => expect(hasMainEntry(activeRoot, "demos")).toBe(true));

  frame.open("demos");
  const { box } = frame;

  await vi.waitFor(() => expect(box.querySelector('[data-control="permission"]')).not.toBeNull());
  const composer = box.querySelector(".dm-capsule-input") as HTMLTextAreaElement;
  expect(composer.disabled).toBe(false);
  await typeRequest(box, "Skip the command and summarize");
  composer.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));

  await vi.waitFor(() => expect(sayPayloads).toHaveLength(1));
  expect(approvePayloads).toEqual([]);
  expect(sayPayloads[0]).toMatchObject({ threadId: "dm_wait_1", text: "Skip the command and summarize" });
  await vi.waitFor(() => expect(box.textContent).toContain("Summarized without running the command."));

  (box.querySelector(".dm-roster-toggle") as HTMLButtonElement).click();
  await vi.waitFor(() => expect(box.querySelector('.dm-palette-backdrop [data-palette-setting="settings-general"]')).not.toBeNull());
  (box.querySelector('.dm-palette-backdrop [data-palette-setting="settings-general"]') as HTMLButtonElement).click();
  await vi.waitFor(() => expect(box.querySelector(".dm-settings-sheet")).not.toBeNull());
  const settingsTabLabels = [...box.querySelectorAll(".dm-settings-sheet [data-settings-tab]")].map((el) => el.textContent?.trim());
  expect(settingsTabLabels).toEqual(["General", "Account", "Usage"]);
  expect(box.querySelector(".dm-settings-sheet")?.textContent).not.toMatch(/Memories|Knowledge|Private draft note/);
  expect(box.querySelector(".dm-settings-sheet [data-memory-id]")).toBeNull();
  (box.querySelector('.dm-settings-sheet button[aria-label="Close"]') as HTMLButtonElement).click();
  await vi.waitFor(() => expect(box.querySelector(".dm-settings-sheet")).toBeNull());

  (box.querySelector(".dm-agent-capsule") as HTMLButtonElement).click();
  await vi.waitFor(() => expect(box.querySelector('[data-drawer="open"]')).not.toBeNull());
  expect(box.querySelector(".dm-drawer")?.textContent).not.toMatch(/Memories|Learning|Knowledge|Private draft note/);
  expect(box.querySelector(".dm-drawer [data-memory-id]")).toBeNull();
  const entries = await model.commands.memories.run({ bot: "demos" });
  expect(entries).toMatchObject({ ok: true, data: { memories: [{ id: "mem_note_1", text: "Private draft note" }] } });
  const saved = await model.commands.saveMemory.run({ bot: "demos", topic: "Style", text: "Keep replies under 3 bullets." });
  expect(saved.ok).toBe(true);
  const opening = await model.commands.saveMemory.run({ bot: "demos", kind: "article", text: "Open with a question." });
  expect(opening).toMatchObject({ ok: true, data: { memory: { origin: "owner", kind: "article", text: "Open with a question." } } });
  expect(box.querySelector(".dm-drawer")?.textContent).not.toMatch(/Keep replies|Open with a question/);

  expect(box.querySelector(".dm-drawer-top button:first-child")?.getAttribute("aria-label")).toBe("Settings");
  (box.querySelector(".dm-bot-settings") as HTMLButtonElement).click();
  await vi.waitFor(() => expect(box.querySelector(".dm-manage-view")).not.toBeNull());
  const manageTabs = [...box.querySelectorAll<HTMLButtonElement>('.dm-manage-tabs [role="tab"]')];
  expect(manageTabs.map((el) => el.textContent?.trim())).toEqual(["Settings", "Knowledge"]);
  expect(manageTabs[0]?.getAttribute("aria-selected")).toBe("true");
  expect(manageTabs[1]?.getAttribute("aria-selected")).toBe("false");
  expect(box.querySelector(".dm-bot-knowledge")).toBeNull();

  manageTabs[1]?.click();
  await vi.waitFor(() => expect(box.querySelector(".dm-bot-knowledge")).not.toBeNull());
  const knowledge = box.querySelector(".dm-bot-knowledge") as HTMLElement;
  expect(knowledge.querySelectorAll("textarea")).toHaveLength(0);
  expect(knowledge.querySelectorAll("input")).toHaveLength(0);
  expect(knowledge.textContent).not.toMatch(/Add Memory|Add Rule|Edit Memory/);

  await vi.waitFor(() => {
    expect(knowledge.querySelector('[data-knowledge-section="skills"]')?.textContent).toContain("Weekly Recap");
    expect(knowledge.querySelector('[data-knowledge-section="rules"]')?.textContent).toContain("Keep replies under 3 bullets.");
    expect(knowledge.querySelector('[data-knowledge-section="about-you"]')?.textContent).toContain("Prefers concise English replies.");
  });

  const manageSkillsBtn = knowledge.querySelector('[data-knowledge-section="skills"] .dm-manage-head button') as HTMLButtonElement;
  expect(manageSkillsBtn.textContent?.trim()).toBe("Manage");
  manageSkillsBtn.click();
  await vi.waitFor(() => expect(document.body.querySelector(".dm-work-sheet")).not.toBeNull());
  expect((box.querySelector(".dm-manage-view") as HTMLElement).inert).toBe(true);
  (document.body.querySelector('.dm-work-sheet button[aria-label="Close"]') as HTMLButtonElement).click();
  await vi.waitFor(() => expect(document.body.querySelector(".dm-work-sheet")).toBeNull());
  expect(box.querySelector(".dm-manage-view")).not.toBeNull();
  expect((box.querySelector(".dm-manage-view") as HTMLElement).inert).toBe(false);

  const profileBtn = knowledge.querySelector(".dm-knowledge-profile") as HTMLButtonElement;
  expect(profileBtn.textContent).toContain("No instructions yet.");
  profileBtn.click();
  await vi.waitFor(() => expect(box.querySelector(".dm-creator-sheet")).not.toBeNull());
  expect(box.querySelector(".dm-creator-sheet .dm-seg-bar")).toBeNull();
  const promptArea = box.querySelector('[role="dialog"][aria-label="Edit"] textarea[aria-label="Instructions"]') as HTMLTextAreaElement;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(promptArea, "Reply concisely in haiku.");
  promptArea.dispatchEvent(new Event("input", { bubbles: true }));
  (box.querySelector(".dm-creator-submit") as HTMLButtonElement).click();
  await vi.waitFor(() => expect(model.sources.state.getSnapshot().activeBot.prompt).toBe("Reply concisely in haiku."));
  await vi.waitFor(() => expect(box.querySelector(".dm-knowledge-profile")?.textContent).toContain("Reply concisely in haiku."));

  const botRuleRow = box.querySelector('[data-memory-id="mem_note_1"][data-memory-bot="demos"]') as HTMLElement;
  expect(botRuleRow).not.toBeNull();
  (botRuleRow.querySelector(".dm-knowledge-remove") as HTMLButtonElement).click();
  await vi.waitFor(() => expect(botRuleRow.querySelector(".dm-knowledge-confirm-btn")).not.toBeNull());
  (botRuleRow.querySelector(".dm-knowledge-confirm-btn") as HTMLButtonElement).click();
  await vi.waitFor(() => expect(box.querySelector('[data-memory-id="mem_note_1"]')).toBeNull());

  const sharedRow = box.querySelector('[data-memory-id="mem_shared_1"][data-memory-bot="shared"]') as HTMLElement;
  expect(sharedRow).not.toBeNull();
  (sharedRow.querySelector(".dm-knowledge-remove") as HTMLButtonElement).click();
  await vi.waitFor(() => expect(sharedRow.querySelector(".dm-knowledge-confirm-btn")).not.toBeNull());
  (sharedRow.querySelector(".dm-knowledge-confirm-btn") as HTMLButtonElement).click();
  await vi.waitFor(() => expect(box.querySelector('[data-memory-id="mem_shared_1"]')).toBeNull());
  expect(box.querySelector('[data-knowledge-section="about-you"]')?.textContent).toContain("Nothing shared yet.");
  expect(deletePayloads).toEqual([
    { bot: "demos", owner: "did:zu:bob", id: "mem_note_1" },
    { bot: "shared", owner: "did:zu:bob", id: "mem_shared_1" },
  ]);

  await app.dispose();
  device.dispose();
});

test("offline notes remain accessible in Knowledge and stay out of the personal drawer", async () => {
  await applyLanguages(["en"]);
  const device = start(demosApp, {
    me: "did:zu:resident_offline",
    city: "did:zu:city",
    residents: ["did:zu:resident_offline"],
    roles: ["coordinator"],
    now: NOW,
  });
  await device.settle();
  const model = device.model<DemosModel>("demos");

  const activeRoot = new Context();
  root = activeRoot;
  await activeRoot.use(ViewService);
  await activeRoot.use(renderer);
  await activeRoot.use(locale);
  const frame = await framed(activeRoot);
  await activeRoot.use(client);
  const app = activeRoot.use(guarded({ apply: (c: Context) => void c.provide("model.demos", model) }, "demos"));
  await app;
  await vi.waitFor(() => expect(hasMainEntry(activeRoot, "demos")).toBe(true));

  frame.open("demos");
  const { box } = frame;

  await vi.waitFor(() => expect(box.querySelector(".dm-agent-capsule")).not.toBeNull());
  expect(model.sources.state.getSnapshot().mode).toBe("none");

  (box.querySelector(".dm-agent-capsule") as HTMLButtonElement).click();
  await vi.waitFor(() => expect(box.querySelector('[data-drawer="open"]')).not.toBeNull());
  const saved = await model.commands.saveMemory.run({ bot: "demos", topic: "Local", text: "Save drafts locally first." });
  if (!saved.ok) throw new Error("Expected offline memory");
  expect(saved.data.memory.text).toBe("Save drafts locally first.");
  expect(box.querySelector(".dm-drawer")?.textContent).not.toMatch(/Memories|Learning|Save drafts locally first/);
  expect(box.querySelector(".dm-drawer [data-memory-id]")).toBeNull();

  (box.querySelector(".dm-bot-settings") as HTMLButtonElement).click();
  await vi.waitFor(() => expect(box.querySelector(".dm-manage-view")).not.toBeNull());
  (box.querySelector('[data-manage-tab="knowledge"]') as HTMLButtonElement).click();
  await vi.waitFor(() =>
    expect(box.querySelector('[data-knowledge-section="rules"]')?.textContent).toContain("Save drafts locally first."),
  );

  expect((await model.commands.deleteMemory.run({ id: saved.data.memory.id, bot: "demos" })).ok).toBe(true);
  expect(await model.commands.memories.run({ bot: "demos" })).toMatchObject({ ok: true, data: { total: 0 } });

  await app.dispose();
  device.dispose();
});

test("approving a personal_memory card in chat refreshes Knowledge cards automatically", async () => {
  await applyLanguages(["en"]);
  let sharedMemories: Array<{ id: string; bot: string; topic: string; text: string; updatedAt: number }> = [];
  let approved = false;

  const device = start(demosApp, {
    me: "did:zu:bob",
    city: "did:zu:city",
    residents: ["did:zu:bob"],
    roles: ["coordinator"],
    now: NOW,
    services: {
      demos: async (call, input): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok" };
        if (call === "bots-list") return { bots: [] };
        if (call === "routines-list") return { routines: [] };
        if (call === "skills-list") return { skills: [] };
        if (call === "memory-list") return { memories: input.bot === "shared" ? sharedMemories : [] };
        if (call === "threads-list") {
          return {
            threads: [
              {
                threadId: "dm_mem_approve_1",
                botId: "demos",
                ownerDid: "did:zu:bob",
                title: "Remember I prefer concise replies",
                state: approved ? "idle" : "waiting_input",
                tokens: 30,
                artifactCount: 0,
                createdAt: NOW,
                updatedAt: NOW,
              },
            ],
          };
        }
        if (call === "threads-get") {
          if (!approved) {
            return threadSnapshotFromTest("dm_mem_approve_1", {
              job: "dm_mem_approve_1",
              bot: "demos",
              owner: "did:zu:bob",
              role: "general",
              state: "waiting_approval",
              steps: 1,
              tokens: 30,
              pending: {
                callId: "call_mem_1",
                tool: "personal_memory",
                input: JSON.stringify({
                  kind: "profile",
                  action: "save",
                  id: "mem_shared_live",
                  version: "doc:1",
                  topic: "Communication",
                  text: "Prefers concise replies.",
                  shared: true,
                }),
              },
              events: [{ seq: 1, kind: "user", at: NOW, data: '{"text":"Remember I prefer concise replies"}' }],
            }) as unknown as ValueMap;
          }
          return threadSnapshotFromTest("dm_mem_approve_1", {
            job: "dm_mem_approve_1",
            bot: "demos",
            owner: "did:zu:bob",
            role: "general",
            state: "done",
            steps: 2,
            tokens: 50,
            text: "Saved to your shared profile.",
            events: [
              { seq: 1, kind: "user", at: NOW, data: '{"text":"Remember I prefer concise replies"}' },
              { seq: 2, kind: "assistant", at: NOW + 3, data: '{"text":"Saved to your shared profile."}' },
            ],
          }) as unknown as ValueMap;
        }
        if (call === "devices-submit") {
          approved = true;
          sharedMemories = [
            {
              id: "mem_shared_live",
              bot: "shared",
              topic: "Communication",
              text: "Prefers concise replies.",
              updatedAt: NOW + 2,
            },
          ];
          return {
            item: {
              workId: String(input.workId ?? "call_mem_1"),
              threadId: "dm_mem_approve_1",
              botId: "demos",
              connector: "device",
              action: "personal_memory",
              summary: "Save Memory",
              payloadJson: "{}",
              status: "submitted",
              createdAt: NOW,
              updatedAt: NOW + 2,
            },
          };
        }
        return {};
      },
    },
  });
  await device.settle();
  const model = device.model<DemosModel>("demos");

  const activeRoot = new Context();
  root = activeRoot;
  await activeRoot.use(ViewService);
  await activeRoot.use(renderer);
  await activeRoot.use(locale);
  const frame = await framed(activeRoot);
  await activeRoot.use(client);
  const app = activeRoot.use(guarded({ apply: (c: Context) => void c.provide("model.demos", model) }, "demos"));
  await app;
  await vi.waitFor(() => expect(hasMainEntry(activeRoot, "demos")).toBe(true));

  frame.open("demos");
  const { box } = frame;

  await vi.waitFor(() => expect(box.querySelector('[data-control="permission"]')).not.toBeNull());
  const saveBtn = [...box.querySelectorAll<HTMLButtonElement>('[data-control="permission"] button')].find(
    (b) => b.textContent?.trim() === "Save",
  );
  expect(saveBtn).toBeDefined();
  saveBtn?.click();

  await vi.waitFor(() =>
    expect(model.sources.state.getSnapshot().sharedMemories?.map((m) => m.text)).toEqual(["Prefers concise replies."]),
  );

  (box.querySelector(".dm-agent-capsule") as HTMLButtonElement).click();
  await vi.waitFor(() => expect(box.querySelector('[data-drawer="open"]')).not.toBeNull());
  (box.querySelector(".dm-bot-settings") as HTMLButtonElement).click();
  await vi.waitFor(() => expect(box.querySelector(".dm-manage-view")).not.toBeNull());
  (box.querySelector('[data-manage-tab="knowledge"]') as HTMLButtonElement).click();
  await vi.waitFor(() =>
    expect(box.querySelector('[data-knowledge-section="about-you"]')?.textContent).toContain("Prefers concise replies."),
  );

  await app.dispose();
  device.dispose();
});

test("event drafts require a direct request, never a quote, a question, a denial, or a compound instruction", () => {
  expect(eventDraftRequest("請你開啟活動自動成稿。")).toBe(true);
  expect(eventDraftRequest("请恢复活动自动成稿")).toBe(true);
  expect(eventDraftRequest("Please pause automatic event drafts.")).toBe(false);
  expect(eventDraftRequest("暫停活動自動成稿")).toBe(false);
  for (const message of [
    "别开启活动自动成稿",
    "不要暂停活动自动成稿",
    "“暂停活动自动成稿”",
    "怎么开启活动自动成稿？",
    "开启活动自动成稿，然后发布",
    "Do not resume automatic event drafts.",
    "Pause automatic event drafts?",
  ]) {
    expect(eventDraftRequest(message)).toBeUndefined();
  }
});

test("only an explicit private request opens the event draft skill, and every activation needs a matching preview", async () => {
  await applyLanguages(["en"]);
  let rule: ValueMap | undefined;
  const steps: string[] = [];
  const calls: string[] = [];
  const device = start(demosApp, {
    me: "did:zu:ada",
    city: "did:zu:city",
    roles: ["coordinator"],
    residents: ["did:zu:ada"],
    now: NOW,
    services: {
      demos: async (call, input): Promise<ValueMap> => {
        calls.push(call);
        if (call === "settings-get") return { key: "ok" };
        if (call === "bots-list") return { bots: [] };
        if (call === "threads-list") return { threads: [] };
        if (call === "memory-list") return { memories: [] };
        if (call === "routines-list") return { routines: rule ? [rule] : [] };
        if (call === "routines-save") {
          steps.push(input.enabled ? "enable" : "pause");
          rule = {
            id: "event-rule",
            botId: String(input.bot),
            ownerDid: String(input.owner),
            name: String(input.name),
            prompt: String(input.prompt),
            enabled: input.enabled !== false,
            ...(typeof input.schedule === "string" ? { schedule: input.schedule } : {}),
            createdAt: NOW,
            updatedAt: NOW + steps.length,
          };
          return { routine: rule };
        }
        if (call === "routines-run") {
          steps.push("preview");
          return { skipped: true, state: "idle", reason: "waiting" };
        }
        return {};
      },
    },
  });
  seedCoordinatorRole(device);
  await device.settle();
  const model = device.model<DemosModel>("demos");
  const ctx = new Context();
  root = ctx;
  await ctx.use(ViewService);
  await ctx.use(renderer);
  await ctx.use(locale);
  const frame = await framed(ctx);
  await ctx.use(client);
  await ctx.use(guarded({ apply: (c: Context) => void c.provide("model.demos", model) }, "demos"));
  await vi.waitFor(() => expect(hasMainEntry(ctx, "demos")).toBe(true));
  frame.open("demos");
  const { box } = frame;
  const drawer = () => box.querySelector<HTMLButtonElement>(".dm-agent-capsule")?.click();
  const enter = async (text: string) => {
    await typeRequest(box, text);
    box.querySelector<HTMLButtonElement>(".dm-send-btn")?.click();
  };
  const action = (label: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((button) => button.textContent === label);
  const toggle = () => box.querySelector<HTMLButtonElement>('[data-routine-id="event-rule"] [role="switch"]');
  await vi.waitFor(() => expect(box.querySelector(".dm-agent-capsule")).not.toBeNull());
  drawer();
  await vi.waitFor(() => expect(box.querySelector(".dm-drawer")).not.toBeNull());
  expect(box.querySelector(".dm-drawer")?.textContent).not.toContain("Event Drafts");
  expect(box.querySelector("[data-event-drafts]")).toBeNull();
  drawer();
  await enter("开启活动自动成稿");
  await vi.waitFor(() => expect(action("Preview")).toBeDefined());
  expect(steps).toEqual([]);
  expect(action("Enable")).toBeUndefined();
  action("Preview")?.click();
  await vi.waitFor(() => expect(action("Enable")).toBeDefined());
  expect(steps).toEqual(["pause", "preview"]);
  expect(rule).toMatchObject({ enabled: false, botId: "demos" });
  expect(model.sources.state.getSnapshot().routines[0]?.plugins).toEqual(["archive", "post"]);
  const title = document.querySelector<HTMLInputElement>('[aria-label="Event title contains"]');
  if (!title) throw new Error("Expected a title filter");
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(title, "Workshop");
  title.dispatchEvent(new Event("input", { bubbles: true }));
  await vi.waitFor(() => expect(action("Enable")).toBeUndefined());
  action("Preview")?.click();
  await vi.waitFor(() => expect(action("Enable")).toBeDefined());
  action("Enable")?.click();
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
  expect(steps).toEqual(["pause", "preview", "pause", "preview", "enable"]);
  expect(rule).toMatchObject({ enabled: true, prompt: "Workshop", schedule: "draft-event:30:zh-Hans:-:1" });
  drawer();
  await vi.waitFor(() => expect(toggle()?.getAttribute("aria-checked")).toBe("true"));
  expect(box.querySelector(".dm-drawer")?.textContent).not.toContain("draft-event:");
  toggle()?.click();
  await vi.waitFor(() => expect(toggle()?.getAttribute("aria-checked")).toBe("false"));
  expect(rule).toMatchObject({ enabled: false, prompt: "Workshop", schedule: "draft-event:30:zh-Hans:-:1" });
  drawer();
  await enter("Resume automatic event drafts.");
  await vi.waitFor(() => expect(action("Preview")).toBeDefined());
  expect(action("Enable")).toBeUndefined();
  action("Preview")?.click();
  await vi.waitFor(() => expect(action("Enable")).toBeDefined());
  action("Enable")?.click();
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
  await enter("暂停活动自动成稿");
  await vi.waitFor(() => expect(rule?.enabled).toBe(false));
  expect(steps.slice(-5)).toEqual(["pause", "pause", "preview", "enable", "pause"]);
  expect(calls).not.toContain("threads-send");
  device.dispose();
}, 20000);

test("chat accepts rapid pastes and dropped files, preserves text and sends only after confirmation", async () => {
  await applyLanguages(["en"]);
  const starts: unknown[] = [];
  const device = start(demosApp, {
    me: "did:zu:writer",
    city: "did:zu:city",
    roles: ["coordinator"],
    residents: ["did:zu:writer"],
    now: NOW,
    services: {
      demos: async (call, input): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok" };
        if (call === "threads-list") return { threads: [] };
        if (call === "artifacts-upload") {
          const size = (input.bytes as Uint8Array).byteLength;
          return {
            uploadId: "upl_00000000000000000000000000000001",
            artifactId: "art_00000000000000000000000000000001",
            size,
            mime: String(input.mime),
            offset: size,
            complete: true,
          };
        }
        if (call === "threads-send") {
          starts.push(input);
          throw new Error("Offline");
        }
        return {};
      },
    },
  });
  try {
    seedCoordinatorRole(device, "did:zu:writer");
    await device.settle();
    const model = device.model<DemosModel>("demos");
    const ctx = new Context();
    root = ctx;
    await ctx.use(ViewService);
    await ctx.use(renderer);
    await ctx.use(locale);
    const frame = await framed(ctx);
    await ctx.use(client);
    await ctx.use(guarded({ apply: (c: Context) => void c.provide("model.demos", model) }, "demos"));
    await vi.waitFor(() => expect(hasMainEntry(ctx, "demos")).toBe(true));
    frame.open("demos");
    const { box } = frame;
    await typeRequest(box, "Keep me");
    const input = box.querySelector<HTMLTextAreaElement>(".dm-capsule-input");
    const stage = box.querySelector(".dm-chat-scroll");
    if (!input || !stage) throw new Error("Missing chat");
    const transfer = (type: string, files: File[], itemsOnly = false) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      const paste = type === "paste";
      Object.defineProperty(event, paste ? "clipboardData" : "dataTransfer", {
        value: {
          types: files.length ? ["Files"] : ["text/plain"],
          files: itemsOnly ? [] : files,
          items: files.map((file) => ({ kind: "file", getAsFile: () => file })),
        },
      });
      (paste ? input : stage).dispatchEvent(event);
      return event.defaultPrevented;
    };
    const image = (byte: number) => new File([new Uint8Array([byte])], "image.png", { type: "image/png" });
    expect(transfer("paste", [])).toBe(false);
    expect(transfer("dragover", [])).toBe(false);
    const alert = () => box.querySelector('.dm-composer-wrap [role="alert"]')?.textContent;
    expect(transfer("paste", [new File([`123456:${"x".repeat(35)}`], "secret.txt", { type: "text/plain" })])).toBe(true);
    await vi.waitFor(() => expect(alert()).toContain("Connect Apps"));
    expect(box.querySelector(".dm-files")?.textContent ?? "").not.toContain("secret.txt");
    expect(input.value).toBe("Keep me");
    expect(transfer("paste", [new File([], "empty.pdf")])).toBe(true);
    await vi.waitFor(() => expect(alert()).toContain("empty.pdf is empty"));
    expect(
      transfer(
        "paste",
        Array.from({ length: 21 }, () => image(1)),
      ),
    ).toBe(true);
    await vi.waitFor(() => expect(alert()).toContain("20 files"));
    const big = new File(["data"], "large.bin");
    Object.defineProperty(big, "size", { value: 400 * 1024 * 1024 });
    expect(transfer("drop", [big, big, big])).toBe(true);
    await vi.waitFor(() => expect(alert()).toContain("1024 MB"));
    expect(box.querySelectorAll(".dm-file-chip")).toHaveLength(0);
    expect(transfer("paste", [image(1)])).toBe(true);
    expect(transfer("paste", [image(2)], true)).toBe(true);
    await vi.waitFor(() => expect(box.querySelectorAll(".dm-file-chip img")).toHaveLength(2));
    expect(alert()).toBeUndefined();
    const note = new File(["hello"], "note.txt", { type: "text/plain" });
    expect(transfer("dragover", [note])).toBe(true);
    expect(transfer("drop", [note])).toBe(true);
    await vi.waitFor(() => expect(box.querySelectorAll(".dm-file-chip")).toHaveLength(3));
    expect(input.value).toBe("Keep me");
    expect(starts).toHaveLength(0);
    box.querySelector<HTMLButtonElement>(".dm-file-rm")?.click();
    await vi.waitFor(() => expect(box.querySelectorAll(".dm-file-chip")).toHaveLength(2));
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(input, "");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(input.value).toBe(""));
    const send = box.querySelector<HTMLButtonElement>(".dm-send-btn");
    expect(send?.disabled).toBe(false);
    expect(send?.hidden).toBe(false);
    send?.click();
    await vi.waitFor(() =>
      expect(starts).toMatchObject([
        {
          text: expect.stringMatching(/\S/),
          artifactIds: ["art_00000000000000000000000000000001"],
          inlineAttachments: [{ name: "note.txt", text: "hello" }],
        },
      ]),
    );
    await vi.waitFor(() => expect(box.querySelectorAll(".dm-file-chip")).toHaveLength(2));
  } finally {
    device.dispose();
  }
});

test("HomeChatStage renders live background child Recap writing activity while parent chat is done", async () => {
  await applyLanguages(["en"]);
  const parentJob = "chat-parent";
  const childJob = "recap-child";
  let childState = "queued";
  let childEvents: Array<{ seq: number; at: number; kind: string; data: string }> = [
    { seq: 1, at: NOW + 2, kind: "user", data: JSON.stringify({ text: "Prepare private recap" }) },
    {
      seq: 2,
      at: NOW + 2,
      kind: "routine",
      data: JSON.stringify({
        parentJob,
        manual: true,
        followUp: true,
        recap: { id: "ab".repeat(16), event: "did:zu:city~ev", from: ["did:zu:city~take"], pictures: [] },
        article: { language: "en", subtitleLanguages: [] },
      }),
    },
  ];
  const parentSnap = {
    job: parentJob,
    bot: "demos",
    owner: "did:zu:ada",
    role: "general",
    profile: "assistant",
    state: "done",
    steps: 1,
    tokens: 20,
    events: [
      { seq: 1, at: NOW, kind: "user", data: JSON.stringify({ text: "Write a Recap for the workshop", inChat: true }) },
      { seq: 2, at: NOW + 1, kind: "delegation", data: JSON.stringify({ child: childJob }) },
      { seq: 3, at: NOW + 2, kind: "done", data: JSON.stringify({ verified: true, text: "Drafting your Recap in the background." }) },
    ],
  };
  const device = start(demosApp, {
    me: "did:zu:ada",
    city: "did:zu:city",
    roles: ["coordinator"],
    residents: ["did:zu:ada"],
    now: NOW,
    services: {
      demos: async (call, input): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok" };
        if (call === "threads-list") return { threads: [] };
        if (call === "threads-get") {
          if (input.threadId === parentJob) return threadSnapshotFromTest(parentJob, parentSnap) as unknown as ValueMap;
          if (input.threadId === childJob) {
            return {
              thread: {
                threadId: childJob,
                botId: "demos",
                ownerDid: "did:zu:ada",
                title: "Prepare private recap",
                state: wireStateFromTest(childState),
                tokens: 50,
                artifactCount: 0,
                origin: {
                  kind: "routine",
                  triggerJson: childEvents[1]?.data,
                  verified: false,
                },
                createdAt: NOW + 2,
                updatedAt: NOW + 10,
              },
              messages: [
                makeWireMessage({
                  threadId: childJob,
                  seq: 1,
                  role: "user",
                  at: NOW + 2,
                  blocks: [{ kind: "text", text: "Prepare private recap" }],
                }),
              ],
              cursor: childEvents.length,
              hasMoreBefore: false,
              queued: [],
              ...(childState === "queued"
                ? { live: { phase: "queued" } }
                : {
                    live: {
                      phase: "tool",
                      tools: childEvents
                        .filter((e) => e.kind === "tool_call")
                        .map((e) => {
                          const p = JSON.parse(e.data) as { callId: string; tool: string };
                          const done = childEvents.some(
                            (r) => r.kind === "tool_result" && (JSON.parse(r.data) as { callId?: string }).callId === p.callId,
                          );
                          return { callId: p.callId, name: p.tool, status: done ? "done" : "running" };
                        }),
                    },
                  }),
            } as unknown as ValueMap;
          }
        }
        return {};
      },
    },
  });
  seedCoordinatorRole(device);
  try {
    await device.settle();
    const model = device.model<DemosModel>("demos");
    await model.commands.open.run({ job: parentJob });
    await device.settle();

    const activeRoot = new Context();
    root = activeRoot;
    await activeRoot.use(ViewService);
    await activeRoot.use(renderer);
    await activeRoot.use(locale);
    const frame = await framed(activeRoot);
    await activeRoot.use(client);
    await activeRoot.use(guarded({ apply: (c: Context) => void c.provide("model.demos", model) }, "demos"));
    await vi.waitFor(() => expect(hasMainEntry(activeRoot, "demos")).toBe(true));
    frame.open("demos");
    const { box } = frame;

    const row = () => box.querySelector(".dm-thinking-row");
    await vi.waitFor(() => expect(row()?.textContent).toContain("Task queued"));
    expect(row()?.getAttribute("data-state")).toBe("queued");

    childState = "running";
    childEvents = [
      ...childEvents,
      { seq: 3, at: NOW + 3, kind: "tool_call", data: JSON.stringify({ callId: "c1", tool: "inspect_deck" }) },
    ];
    await model.commands.open.run({ job: childJob });
    await model.commands.open.run({ job: parentJob });
    await vi.waitFor(() => expect(row()?.textContent).toContain("Reading slide deck"));
    expect(row()?.getAttribute("data-state")).toBe("running");

    childEvents = [
      ...childEvents,
      { seq: 4, at: NOW + 4, kind: "tool_result", data: JSON.stringify({ callId: "c1", tool: "inspect_deck", result: {} }) },
      { seq: 5, at: NOW + 5, kind: "tool_call", data: JSON.stringify({ callId: "c2", tool: "transcribe_audio" }) },
    ];
    await model.commands.open.run({ job: childJob });
    await model.commands.open.run({ job: parentJob });
    await vi.waitFor(() => expect(row()?.textContent).toContain("Transcribing audio"));

    childEvents = [
      ...childEvents,
      { seq: 6, at: NOW + 6, kind: "tool_result", data: JSON.stringify({ callId: "c2", tool: "transcribe_audio", result: {} }) },
      { seq: 7, at: NOW + 7, kind: "tool_call", data: JSON.stringify({ callId: "c3", tool: "deliver_draft" }) },
    ];
    await model.commands.open.run({ job: childJob });
    await model.commands.open.run({ job: parentJob });
    await vi.waitFor(() => expect(row()?.textContent).toContain("Preparing draft"));
  } finally {
    device.dispose();
  }
});

test("composer keeps draft and shows server refusal when multi-card conflict rejects revision without double-writing devices-submit", async () => {
  const approvePayloads: ValueMap[] = [];
  const sayPayloads: ValueMap[] = [];
  let blockedByMultiCard = true;
  let phase: "pending_fri" | "pending_sat" | "done" = "pending_fri";

  const device = start(demosApp, {
    me: "did:zu:bob",
    city: "did:zu:city",
    residents: ["did:zu:bob"],
    now: NOW,
    services: {
      demos: async (call, input): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok", provider: "DeepSeek" };
        if (call === "threads-list") {
          return {
            threads: [
              {
                threadId: "dm_f8_ui",
                botId: "demos",
                ownerDid: "did:zu:bob",
                title: "发周五活动通知",
                state: phase === "done" ? "idle" : "waiting_input",
                tokens: 50,
                artifactCount: 0,
                createdAt: NOW,
                updatedAt: NOW,
              },
            ],
          };
        }
        if (call === "threads-get") {
          if (phase === "pending_fri") {
            return threadSnapshotFromTest("dm_f8_ui", {
              job: "dm_f8_ui",
              bot: "demos",
              owner: "did:zu:bob",
              role: "general",
              state: "waiting_approval",
              steps: 1,
              tokens: 50,
              pending: { callId: "dw_ui_fri", tool: "service_call", input: JSON.stringify({ day: "周五" }) },
              events: [{ seq: 1, kind: "user", at: NOW, data: '{"text":"发周五活动通知"}' }],
            }) as unknown as ValueMap;
          }
          if (phase === "pending_sat") {
            return threadSnapshotFromTest("dm_f8_ui", {
              job: "dm_f8_ui",
              bot: "demos",
              owner: "did:zu:bob",
              role: "general",
              state: "waiting_approval",
              steps: 2,
              tokens: 80,
              pending: { callId: "dw_ui_sat", tool: "service_call", input: JSON.stringify({ day: "周六" }) },
              events: [
                { seq: 1, kind: "user", at: NOW, data: '{"text":"发周五活动通知"}' },
                { seq: 2, kind: "user", at: NOW + 5, data: '{"text":"改成周六"}' },
              ],
            }) as unknown as ValueMap;
          }
          return threadSnapshotFromTest("dm_f8_ui", {
            job: "dm_f8_ui",
            bot: "demos",
            owner: "did:zu:bob",
            role: "general",
            state: "done",
            steps: 3,
            tokens: 100,
            text: "Published Saturday notice.",
            events: [
              { seq: 1, kind: "user", at: NOW, data: '{"text":"发周五活动通知"}' },
              { seq: 2, kind: "user", at: NOW + 5, data: '{"text":"改成周六"}' },
              { seq: 3, kind: "assistant", at: NOW + 10, data: '{"text":"Published Saturday notice."}' },
            ],
          }) as unknown as ValueMap;
        }
        if (call === "devices-submit") {
          approvePayloads.push(input);
          phase = "done";
          return {
            item: {
              workId: String(input.workId),
              threadId: "dm_f8_ui",
              botId: "demos",
              connector: "pol",
              action: "service_call",
              summary: "Publish Saturday",
              payloadJson: JSON.stringify({ day: "周六" }),
              status: input.outcome === "approved" ? "submitted" : "declined",
              createdAt: NOW,
              updatedAt: NOW + 10,
            },
          };
        }
        if (call === "threads-send") {
          sayPayloads.push(input);
          if (blockedByMultiCard) {
            const msg =
              "There are multiple pending approvals for this assistant in this thread. Handle the other pending approvals first, then try again.";
            throw Object.assign(new Error("Idempotency key already used with different input."), {
              word: "conflict",
              status: 400,
              service: "demos",
              call: "threads-send",
              detail: `demos/threads-send answered 400: ${msg}`,
            });
          }
          phase = "pending_sat";
          return { threadId: "dm_f8_ui", state: "idle" };
        }
        return {};
      },
    },
  });

  await device.settle();
  const model = device.model<DemosModel>("demos");

  const activeRoot = new Context();
  root = activeRoot;
  await activeRoot.use(ViewService);
  await activeRoot.use(renderer);
  await activeRoot.use(locale);
  const frame = await framed(activeRoot);
  await activeRoot.use(client);
  const app = activeRoot.use(guarded({ apply: (c: Context) => void c.provide("model.demos", model) }, "demos"));
  await app;
  await vi.waitFor(() => expect(hasMainEntry(activeRoot, "demos")).toBe(true));

  frame.open("demos");
  const { box } = frame;

  await vi.waitFor(() => expect(box.querySelector('[data-control="permission"]')).not.toBeNull());
  const composer = box.querySelector(".dm-capsule-input") as HTMLTextAreaElement;
  await typeRequest(box, "改成周六");
  composer.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));

  await vi.waitFor(() => expect(sayPayloads).toHaveLength(1));
  expect(approvePayloads).toEqual([]);
  await vi.waitFor(() => expect(composer.value).toBe("改成周六"));
  expect(box.textContent).toContain("multiple pending approvals");
  expect(box.querySelector('[data-control="permission"]')).not.toBeNull();

  blockedByMultiCard = false;
  composer.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(sayPayloads).toHaveLength(2));
  expect(approvePayloads).toEqual([]);
  await vi.waitFor(() => expect(model.sources.state.getSnapshot().active?.pending?.callId).toBe("dw_ui_sat"));

  await app.dispose();
  device.dispose();
});

test("original chat page shows declined old card and clickable new card under strict afterSeq polling and approves Saturday once", async () => {
  await applyLanguages(["en"]);
  const approvePayloads: ValueMap[] = [];
  const sayPayloads: ValueMap[] = [];
  const getProbes: Array<number | undefined> = [];
  const executedDays: string[] = [];
  let stage: "initial" | "steer_1" | "steer_2" | "steer_final" | "approved" = "initial";

  const makeMessages = () => {
    const msgs = [
      makeWireMessage({
        threadId: "dm_f8_poll_dom",
        seq: 1,
        eventSeq: 1,
        role: "user",
        at: NOW,
        blocks: [{ kind: "text", text: "发周五活动通知" }],
      }),
      makeWireMessage({
        threadId: "dm_f8_poll_dom",
        seq: 2,
        eventSeq: stage === "initial" ? 2 : 4,
        role: "bot",
        at: NOW + 1,
        blocks: [
          {
            kind: "device_work",
            workId: "dw_dom_fri",
            connector: "pol",
            action: "service_call",
            summary: "Publish Friday notice",
            payloadJson: JSON.stringify({ service: "notice", call: "publish", arguments: { day: "周五" } }),
            status: stage === "initial" ? "pending" : "declined",
          },
        ],
      }),
      makeWireMessage({
        threadId: "dm_f8_poll_dom",
        seq: 3,
        eventSeq: 3,
        role: "bot",
        at: NOW + 2,
        blocks: [{ kind: "text", text: "Confirm Friday notice below." }],
      }),
    ];
    if (stage !== "initial") {
      msgs.push(
        makeWireMessage({
          threadId: "dm_f8_poll_dom",
          seq: 4,
          eventSeq: 5,
          role: "user",
          at: NOW + 5,
          blocks: [{ kind: "text", text: "改成周六" }],
        }),
      );
    }
    if (stage === "steer_2" || stage === "steer_final" || stage === "approved") {
      msgs.push(
        makeWireMessage({
          threadId: "dm_f8_poll_dom",
          seq: 5,
          eventSeq: stage === "approved" ? 8 : 6,
          role: "bot",
          at: NOW + 6,
          blocks: [
            {
              kind: "device_work",
              workId: "dw_dom_sat",
              connector: "pol",
              action: "service_call",
              summary: "Publish Saturday notice",
              payloadJson: JSON.stringify({ service: "notice", call: "publish", arguments: { day: "周六" } }),
              status: stage === "approved" ? "submitted" : "pending",
            },
          ],
        }),
      );
    }
    if (stage === "steer_final" || stage === "approved") {
      msgs.push(
        makeWireMessage({
          threadId: "dm_f8_poll_dom",
          seq: 6,
          eventSeq: 7,
          role: "bot",
          at: NOW + 7,
          blocks: [{ kind: "text", text: "Updated to Saturday. Confirm below." }],
        }),
      );
    }
    if (stage === "approved") {
      msgs.push(
        makeWireMessage({
          threadId: "dm_f8_poll_dom",
          seq: 7,
          eventSeq: 9,
          role: "bot",
          at: NOW + 8,
          blocks: [{ kind: "text", text: "Saturday notice published." }],
        }),
      );
    }
    return msgs;
  };

  const device = start(demosApp, {
    me: "did:zu:bob",
    city: "did:zu:city",
    residents: ["did:zu:bob"],
    now: NOW,
    services: {
      demos: async (call, input): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok", provider: "DeepSeek" };
        if (call === "threads-list") {
          return {
            threads: [
              {
                threadId: "dm_f8_poll_dom",
                botId: "demos",
                ownerDid: "did:zu:bob",
                title: "发周五活动通知",
                state: "idle",
                tokens: 50,
                artifactCount: 0,
                createdAt: NOW,
                updatedAt: NOW + 2,
              },
            ],
          };
        }
        if (call === "threads-send") {
          sayPayloads.push(input);
          stage = "steer_1";
          return { threadId: "dm_f8_poll_dom", state: "running" };
        }
        if (call === "threads-get") {
          const afterSeq = input.afterSeq !== undefined ? Number(input.afterSeq) : undefined;
          getProbes.push(afterSeq);
          const allMsgs = makeMessages();
          const running = stage === "steer_1" || stage === "steer_2";
          const filtered = afterSeq !== undefined && afterSeq > 0 ? allMsgs.filter((m) => Number(m.seq) > afterSeq) : allMsgs;
          const cursor = Math.max(0, ...allMsgs.map((m) => Number(m.eventSeq ?? m.seq)));
          if (stage === "steer_1") stage = "steer_2";
          else if (stage === "steer_2") stage = "steer_final";
          return {
            thread: {
              threadId: "dm_f8_poll_dom",
              botId: "demos",
              ownerDid: "did:zu:bob",
              title: "发周五活动通知",
              state: running ? "running" : "idle",
              tokens: 90,
              artifactCount: 0,
              createdAt: NOW,
              updatedAt: NOW + 10,
            },
            messages: filtered,
            cursor,
            hasMoreBefore: false,
            queued: [],
          } as unknown as ValueMap;
        }
        if (call === "devices-submit") {
          approvePayloads.push(input);
          if (input.workId === "dw_dom_sat" && input.outcome === "approved") {
            executedDays.push("周六");
            stage = "approved";
          }
          return {
            item: {
              workId: String(input.workId),
              threadId: "dm_f8_poll_dom",
              botId: "demos",
              connector: "pol",
              action: "service_call",
              summary: "Publish Saturday notice",
              payloadJson: JSON.stringify({ day: "周六" }),
              status: "submitted",
              createdAt: NOW,
              updatedAt: NOW + 10,
            },
          };
        }
        return {};
      },
    },
  });
  (device.ctx.clock as { pause: (ms?: number) => Promise<void> }).pause = (ms = 0) =>
    new Promise<void>((resolve) => setTimeout(resolve, Math.min(ms, 10)));

  await device.settle();
  const model = device.model<DemosModel>("demos");

  const activeRoot = new Context();
  root = activeRoot;
  await activeRoot.use(ViewService);
  await activeRoot.use(renderer);
  await activeRoot.use(locale);
  const frame = await framed(activeRoot);
  await activeRoot.use(client);
  const app = activeRoot.use(guarded({ apply: (c: Context) => void c.provide("model.demos", model) }, "demos"));
  await app;
  await vi.waitFor(() => expect(hasMainEntry(activeRoot, "demos")).toBe(true));

  frame.open("demos");
  const { box } = frame;

  await vi.waitFor(() => expect(box.querySelector('[data-control="permission"]:not([data-committed="true"]) button')).not.toBeNull());
  expect(model.sources.state.getSnapshot().active?.pending?.callId).toBe("dw_dom_fri");

  const composer = box.querySelector(".dm-capsule-input") as HTMLTextAreaElement;
  await typeRequest(box, "改成周六");
  composer.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));

  await vi.waitFor(() => expect(sayPayloads).toHaveLength(1));
  expect(approvePayloads).toEqual([]);

  await vi.waitFor(() => {
    const active = model.sources.state.getSnapshot().active;
    expect(active?.state).toBe("waiting_approval");
    expect(active?.pending?.callId).toBe("dw_dom_sat");
    expect(box.querySelector('[data-control="permission"][data-status="denied"]')).not.toBeNull();
    expect(box.querySelector('[data-control="permission"]:not([data-committed="true"]) button')).not.toBeNull();
  });
  expect(getProbes.some((p) => p === 5)).toBe(true);
  expect(approvePayloads).toEqual([]);

  const satApproveBtn = box.querySelector<HTMLButtonElement>('[data-control="permission"]:not([data-committed="true"]) button');
  expect(satApproveBtn).not.toBeNull();
  satApproveBtn?.click();

  await vi.waitFor(() => expect(approvePayloads).toHaveLength(1));
  expect(approvePayloads[0]).toMatchObject({ workId: "dw_dom_sat", outcome: "approved" });
  expect(executedDays).toEqual(["周六"]);

  await vi.waitFor(() => {
    const active = model.sources.state.getSnapshot().active;
    expect(active?.state).toBe("done");
    expect(active?.pending).toBeUndefined();
    expect(box.querySelector('[data-control="permission"][data-status="denied"]')).not.toBeNull();
    expect(box.querySelector('[data-control="permission"][data-status="approved"]')).not.toBeNull();
  });

  await app.dispose();
  device.dispose();
});
