// @vitest-environment happy-dom

import { start } from "@pol/app-kit/testing";
import { guarded } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { applyLanguages } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { hasMainEntry } from "@pol/ui/testing";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
import { Markdown } from "../src/client/markdown.tsx";
import { readBrowserFileAttachment } from "../src/client/page.tsx";
import * as demosApp from "../src/index.ts";
import type { DemosModel } from "../src/model.ts";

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

test("converts browser File objects at the edge into plain text or base64 payloads and rejects oversized files", async () => {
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

  const binFile = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], "brief.pdf", { type: "application/pdf" });
  const binRes = await readBrowserFileAttachment(binFile);
  expect(binRes.ok).toBe(true);
  if (binRes.ok) {
    expect(binRes.attachment.name).toBe("brief.pdf");
    expect(binRes.attachment.base64).toBe("JVBERg==");
    expect(binRes.attachment.text).toBeUndefined();
  }

  const hugeText = new File(["x".repeat(200_000)], "huge.txt", { type: "text/plain" });
  const hugeRes = await readBrowserFileAttachment(hugeText);
  expect(hugeRes).toEqual({ ok: false, fileName: "huge.txt" });
});

test("regular resident sees only Personal Agents on the 60px avatar dock with starter prompts and zero City Agents section", async () => {
  await applyLanguages(["en"]);
  const device = start(demosApp, {
    me: "did:zu:bob",
    city: "did:zu:city",
    residents: ["did:zu:bob"],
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

  await vi.waitFor(() => expect(box.textContent).toContain("Personal Agents"));
  expect(box.textContent).toContain("Editorial Writer");
  expect(box.textContent).toContain("Personal Assistant");
  expect(box.textContent).toContain("Turn my latest talk notes into an illustrated article");
  expect(box.textContent).not.toContain("City Agents");
  expect(box.textContent).not.toContain("Events & Spaces Steward");
  expect(box.querySelector('[data-drawer="closed"]')).not.toBeNull();

  await app.dispose();
  device.dispose();
});

test("coordinator sees City Agents and Personal Agents in Grok Bot layout, answers inline choices, previews Canvas and signs off drafts, runs schema-driven plugin actions, opens Brain drawer from floating capsule, and localizes to Chinese", async () => {
  await applyLanguages(["en"]);
  const bookedCalls: Array<Readonly<Record<string, unknown>>> = [];

  const device = start(demosApp, {
    me: "did:zu:ada",
    city: "did:zu:city",
    roles: ["coordinator"],
    residents: ["did:zu:ada"],
    now: NOW,
    commandBus: {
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
                },
              },
            },
          },
        ];
      },
      async describeApp(app: string) {
        const list = await this.listApps();
        return list.find((item) => item.app === app);
      },
      async invoke(app: string, command: string, args: Readonly<Record<string, unknown>> = {}) {
        if (app === "spaces" && command === "book") {
          bookedCalls.push(args);
          return { ok: true, data: { booked: true, ...args } };
        }
        return { ok: false, error: { code: "not_found", retryable: false, messageKey: "Unknown command." } };
      },
    },
  });
  device.seed("did:zu:city", {
    type: "city/role",
    key: "coord-ada",
    to: "did:zu:city",
    at: NOW - 10_000,
    body: { who: "did:zu:ada", kind: "coordinator", ok: true },
  });

  let phase: "question" | "done" = "question";
  let chosenOption = "";
  let restoredSeq = 0;

  device.serve("agent", async (call, input) => {
    if (call === "list") return { jobs: [] };
    if (call === "start") {
      phase = "question";
      return {
        job: "dm_ui_1",
        bot: typeof input.bot === "string" ? input.bot : "city-editor",
        state: "queued",
        owner: typeof input.owner === "string" ? input.owner : "did:zu:city",
        role: typeof input.role === "string" ? input.role : "editor",
      };
    }
    if (call === "get") {
      if (phase === "question") {
        return {
          job: "dm_ui_1",
          bot: "city-editor",
          owner: "did:zu:city",
          role: "editor",
          state: "waiting_approval",
          steps: 1,
          tokens: 120,
          question: {
            callId: "q_1",
            prompt: "Choose the target audience:",
            options: ["All Residents", "Coordinators"],
          },
          plan: [
            { title: "Analyze notes", status: "done" },
            { title: "Draft illustrated sections", status: "in_progress" },
          ],
          checkpoints: [{ seq: 1, label: "Notes parsed", createdAt: NOW, bytes: 2048 }],
          deliverables: [],
          events: [{ seq: 1, kind: "user", at: NOW, data: '{"text":"Draft residency recap and book hall"}' }],
        };
      }
      return {
        job: "dm_ui_1",
        bot: "city-editor",
        owner: "did:zu:city",
        role: "editor",
        state: "done",
        steps: 3,
        tokens: 480,
        text: "Prepared the illustrated page and room booking card below.",
        plan: [
          { title: "Analyze notes", status: "done" },
          { title: "Draft illustrated sections", status: "done" },
        ],
        checkpoints: [
          { seq: 1, label: "Notes parsed", createdAt: NOW, bytes: 2048 },
          { seq: 2, label: "Article ready", createdAt: NOW + 20, bytes: 16_384 },
        ],
        deliverables: [
          {
            id: "deliv_ui_page",
            kind: "post_article",
            title: "Autumn Residency Illustrated Report",
            summary: `Prepared for ${chosenOption}`,
            body: JSON.stringify({
              title: "Autumn Residency Illustrated Report",
              lead: `Audience: ${chosenOption}`,
              blocks: [
                { kind: "heading", level: 2, text: "Highlights" },
                { kind: "paragraph", text: "Forty residents shipped twelve local-first tools." },
                { kind: "quote", text: "Sign locally, compute ephemerally.", cite: "Demo Day" },
                { kind: "image", cid: "bafkreiuiimagecid999", caption: "Demo Day Poster" },
              ],
            }),
            createdAt: NOW + 20,
            blobs: [{ path: "poster.png", cid: "bafkreiuiimagecid999", mime: "image/png", size: 14_000, alt: "Demo Day Poster" }],
          },
          {
            id: "deliv_ui_act",
            kind: "plugin_actions",
            title: "Demo Day Venue Booking",
            summary: "Confirm room and duration before signing on device.",
            body: JSON.stringify({
              actions: [
                {
                  id: "act_book_1",
                  app: "spaces",
                  command: "book",
                  label: "Book Demo Day Hall",
                  args: { room: "Courtyard", hours: 2 },
                },
              ],
            }),
            createdAt: NOW + 21,
          },
        ],
        events: [
          { seq: 1, kind: "user", at: NOW, data: '{"text":"Draft residency recap and book hall"}' },
          { seq: 2, kind: "done", at: NOW + 20, data: '{"text":"Done"}' },
        ],
      };
    }
    if (call === "approve") {
      const parsed = typeof input.input === "string" ? (JSON.parse(input.input) as { answer?: string }) : {};
      chosenOption = parsed.answer ?? "";
      phase = "done";
      return { job: "dm_ui_1", state: "queued" };
    }
    if (call === "restore") {
      restoredSeq = Number(input.seq);
      return { job: "dm_ui_1", state: "done", restoredSeq };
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
  expect(hasMainEntry(activeRoot, "demos")).toBe(false);

  const app = activeRoot.use(guarded({ apply: (c: Context) => void c.provide("model.demos", model) }, "demos"));
  await app;
  await vi.waitFor(() => expect(hasMainEntry(activeRoot, "demos")).toBe(true));

  frame.open("demos");
  const { box } = frame;

  await vi.waitFor(() => expect(box.querySelector('[data-bot-id="city-editor"]')).not.toBeNull());
  expect(box.textContent).toContain("City Agents");
  expect(box.textContent).toContain("Events & Spaces Steward");
  expect(box.textContent).toContain("City Editorial Lead");
  expect(box.textContent).toContain("Personal Agents");
  expect(box.textContent).toContain("Editorial Writer");
  expect(box.querySelector('[data-drawer="closed"]')).not.toBeNull();

  (box.querySelector('[data-bot-id="city-editor"]') as HTMLButtonElement).click();
  await vi.waitFor(() => expect(box.querySelector('[data-bot-id="city-editor"]')?.getAttribute("aria-current")).toBe("true"));

  await model.commands.saveBot.run({
    id: "city-editor",
    name: "City Editorial Lead",
    scope: "city",
    role: "editor",
    prompt: "Prepare official community articles, recaps, and illustrated pages.",
    plugins: ["post", "archive", "events", "spaces"],
  });

  const capsuleInput = box.querySelector(".dm-capsule-input") as HTMLTextAreaElement;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(capsuleInput, "Draft residency recap and book hall");
  capsuleInput.dispatchEvent(new Event("input", { bubbles: true }));

  const sendBtn = box.querySelector(".dm-send-btn") as HTMLButtonElement;
  sendBtn.click();

  await vi.waitFor(() => expect(box.textContent).toContain("Needs Your Input"));
  expect(box.textContent).toContain("Choose the target audience:");

  const optionBtn = [...box.querySelectorAll("button")].find((b) => b.textContent?.includes("All Residents")) as HTMLButtonElement;
  optionBtn.click();

  await vi.waitFor(() => expect(box.textContent).toContain("Autumn Residency Illustrated Report"));
  expect(box.textContent).toContain("Audience: All Residents");
  expect(box.textContent).toContain("Highlights");
  const img = box.querySelector("img.dm-img") as HTMLImageElement | null;
  expect(img?.getAttribute("src")).toBe("/.well-known/zu-blob/bafkreiuiimagecid999");

  const openCanvasBtn = [...box.querySelectorAll(".dm-att-card button")].find((b) => b.textContent === "Open Canvas") as HTMLButtonElement;
  openCanvasBtn.click();
  await vi.waitFor(() => expect(box.querySelector('[data-drawer="canvas"]')).not.toBeNull());
  expect(box.textContent).toContain("Forty residents shipped twelve local-first tools.");
  const closeCanvasBtn = box.querySelector('.dm-canvas-pane [aria-label="Close"]') as HTMLButtonElement;
  closeCanvasBtn.click();
  await vi.waitFor(() => expect(box.querySelector('[data-drawer="closed"]')).not.toBeNull());

  const signOffBtn = [...box.querySelectorAll(".dm-att-card button")].find((b) => b.textContent === "Save Draft") as HTMLButtonElement;
  signOffBtn.click();
  await vi.waitFor(() => expect(box.textContent).toContain("Signed Off"));
  expect(box.textContent).toContain("Open in Post");
  const savedDrafts = await device.ctx.data.read("post/draft");
  expect(savedDrafts).toHaveLength(1);

  const roomInput = [...box.querySelectorAll(".dm-schema-field input")].find(
    (el) => (el as HTMLInputElement).value === "Courtyard",
  ) as HTMLInputElement;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(roomInput, "Garden Hall");
  roomInput.dispatchEvent(new Event("input", { bubbles: true }));

  const signAndRunBtn = [...box.querySelectorAll("button")].find((b) => b.textContent === "Sign & Run") as HTMLButtonElement;
  signAndRunBtn.click();
  await vi.waitFor(() => expect(bookedCalls).toEqual([{ room: "Garden Hall", hours: 2 }]));

  const topCapsule = box.querySelector(".dm-agent-capsule") as HTMLButtonElement;
  topCapsule.click();
  await vi.waitFor(() => expect(box.querySelector('[data-drawer="open"]')).not.toBeNull());
  expect(box.querySelector(".dm-drawer")?.textContent).toContain("Activity");
  expect(box.querySelector(".dm-drawer")?.textContent).toContain("Library");

  const cpPill = box.querySelector('[data-checkpoint-seq="1"]') as HTMLButtonElement;
  cpPill.click();
  await vi.waitFor(() => expect([...box.querySelectorAll(".dm-cp-strip button")].some((b) => b.textContent === "Restore")).toBe(true));
  const restoreBtn = [...box.querySelectorAll(".dm-cp-strip button")].find((b) => b.textContent === "Restore") as HTMLButtonElement;
  restoreBtn.click();
  await vi.waitFor(() => expect(restoredSeq).toBe(1));

  await applyLanguages(["zh-Hans"]);
  await vi.waitFor(() => expect(box.textContent).toContain("城邦助理"));
  expect(box.textContent).toContain("个人助理");
  expect(box.textContent).toContain("资料库");
  expect(box.textContent).toContain("本机签名执行");
  expect(box.textContent).toContain("存入发布草稿");
  expect(box.textContent).toContain("在发布中打开");

  await app.dispose();
  await vi.waitFor(() => expect(hasMainEntry(activeRoot, "demos")).toBe(false));
  device.dispose();
});

test("renders Failed and Stopped status cards with Retry even with empty plan, routes waiting_approval composer cleanly, resets includeLocalContext, filters system apps, uses Notices label, and shows AI Settings readiness banner", async () => {
  await applyLanguages(["en"]);

  let modePhase: "failed" | "stopped" | "question" | "tool_pending" | "done" = "failed";
  const approvePayloads: Array<Readonly<Record<string, unknown>>> = [];
  const startPayloads: Array<Readonly<Record<string, unknown>>> = [];
  let sayCalled = false;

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
          { app: "demos", title: "Demos", summary: "Demos", commands: {} },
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
      agent: async (call, input) => {
        if (call === "state") return { key: "ok", provider: "DeepSeek" };
        if (call === "list") return { jobs: [] };
        if (call === "start") {
          startPayloads.push(input);
          const nextJob = `dm_p0_${startPayloads.length}`;
          if (startPayloads.length === 2) modePhase = "stopped";
          else if (startPayloads.length === 3) modePhase = "question";
          return {
            job: nextJob,
            bot: typeof input.bot === "string" ? input.bot : "my-writer",
            owner: typeof input.owner === "string" ? input.owner : "did:zu:ada",
            role: "editor",
            state: "queued",
          };
        }
        if (call === "get") {
          const jobId = String(input.job);
          if (modePhase === "failed") {
            return {
              job: jobId,
              bot: "my-writer",
              owner: "did:zu:ada",
              role: "editor",
              state: "failed",
              steps: 0,
              tokens: 0,
              error: "This city’s AI allowance for this period is used up.",
              events: [{ seq: 1, kind: "user", at: NOW, data: '{"text":"Summarize notes"}' }],
            };
          }
          if (modePhase === "stopped") {
            return {
              job: jobId,
              bot: "my-writer",
              owner: "did:zu:ada",
              role: "editor",
              state: "stopped",
              steps: 12,
              tokens: 4000,
              checkpoints: [{ seq: 2, label: "Drafted outline", createdAt: NOW, bytes: 4096 }],
              events: [
                { seq: 1, kind: "user", at: NOW, data: '{"text":"Summarize notes"}' },
                { seq: 2, kind: "stopped", at: NOW + 30, data: JSON.stringify({ reason: "step limit reached" }) },
              ],
            };
          }
          if (modePhase === "question") {
            return {
              job: jobId,
              bot: "my-writer",
              owner: "did:zu:ada",
              role: "editor",
              state: "waiting_approval",
              steps: 1,
              tokens: 90,
              question: {
                callId: "q_comp_1",
                prompt: "Preferred length?",
                options: ["Short", "Long"],
              },
              events: [{ seq: 1, kind: "user", at: NOW, data: '{"text":"Summarize notes"}' }],
            };
          }
          if (modePhase === "tool_pending") {
            return {
              job: jobId,
              bot: "my-writer",
              owner: "did:zu:ada",
              role: "editor",
              state: "waiting_approval",
              steps: 2,
              tokens: 160,
              pending: {
                callId: "call_sbx_9",
                tool: "sandbox_exec",
                input: JSON.stringify({ language: "sh", code: "ls -la" }),
              },
              events: [{ seq: 1, kind: "user", at: NOW, data: '{"text":"Summarize notes"}' }],
            };
          }
          return {
            job: jobId,
            bot: "my-writer",
            owner: "did:zu:ada",
            role: "editor",
            state: "done",
            steps: 3,
            tokens: 240,
            text: "Completed cleanly.",
            events: [{ seq: 1, kind: "user", at: NOW, data: '{"text":"Summarize notes"}' }],
          };
        }
        if (call === "approve") {
          approvePayloads.push(input);
          modePhase = modePhase === "question" ? "tool_pending" : "done";
          return { job: String(input.job), state: "queued" };
        }
        if (call === "say") {
          sayCalled = true;
          throw new Error("job is waiting for approval");
        }
        return {};
      },
    },
  });
  device.seed("did:zu:city", {
    type: "city/role",
    key: "coord-ada",
    to: "did:zu:city",
    at: NOW - 10_000,
    body: { who: "did:zu:ada", kind: "coordinator", ok: true },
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
  await vi.waitFor(() => expect(box.querySelector(".dm-capsule-input")).not.toBeNull());

  const plusBtn = box.querySelector(".dm-plus-btn") as HTMLButtonElement;
  plusBtn.click();
  await vi.waitFor(() => expect(box.textContent).toContain("Include Local Plugin Data"));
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
  setTextarea(composer, "Summarize notes");
  composer.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true, cancelable: true }));
  expect(startPayloads).toHaveLength(0);

  composer.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey: false, bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(startPayloads).toHaveLength(1));
  await vi.waitFor(() => expect(box.querySelector(".dm-files")).toBeNull());

  await vi.waitFor(() => expect(box.querySelector('[data-status="failed"]')).not.toBeNull());
  expect(box.textContent).toContain("Failed");
  expect(box.textContent).toContain("This city’s AI allowance for this period is used up.");
  expect([...box.querySelectorAll(".dm-alert-banner button")].map((b) => b.textContent)).toEqual(["AI Settings", "Embassy"]);

  const retryFailedBtn = box.querySelector('[data-status="failed"] button') as HTMLButtonElement;
  retryFailedBtn.click();

  await vi.waitFor(() => expect(box.querySelector('[data-status="stopped"]')).not.toBeNull());
  expect(box.textContent).toContain("Stopped");
  expect(box.textContent).toContain("step limit reached");

  const retryStoppedBtn = box.querySelector('[data-status="stopped"] button') as HTMLButtonElement;
  retryStoppedBtn.click();
  await vi.waitFor(() => expect(startPayloads).toHaveLength(3));
  expect(startPayloads[2]?.fromCheckpoint).toBe(2);

  await vi.waitFor(() => expect(box.textContent).toContain("Preferred length?"));
  const composerWhileQuestion = box.querySelector(".dm-capsule-input") as HTMLTextAreaElement;
  setTextarea(composerWhileQuestion, "Detailed two-page brief");
  composerWhileQuestion.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(approvePayloads).toHaveLength(1));
  expect(sayCalled).toBe(false);
  expect(approvePayloads[0]?.input).toBe(JSON.stringify({ answer: "Detailed two-page brief" }));

  await vi.waitFor(() => expect(box.textContent).toContain("sandbox_exec"));
  const composerWhileTool = box.querySelector(".dm-capsule-input") as HTMLTextAreaElement;
  expect(composerWhileTool.disabled).toBe(true);
  expect(composerWhileTool.getAttribute("placeholder")).toBe("Approve or deny the pending action above…");

  const approveToolBtn = [...box.querySelectorAll("button")].find((b) => b.textContent === "Approve") as HTMLButtonElement;
  approveToolBtn.click();
  await vi.waitFor(() => expect(approvePayloads).toHaveLength(2));
  expect(approvePayloads[1]?.allow).toBe(true);
  expect(approvePayloads[1]?.input).toBeUndefined();
  await vi.waitFor(() => expect(box.textContent).toContain("Completed cleanly."));

  (box.querySelector(".dm-agent-capsule") as HTMLButtonElement).click();
  await vi.waitFor(() => expect(box.querySelector('[data-drawer="open"]')).not.toBeNull());

  const settingsBtn = box.querySelector('.dm-drawer [aria-label="Settings"]') as HTMLButtonElement;
  settingsBtn.click();
  await vi.waitFor(() => expect(box.querySelector('[role="dialog"]')).not.toBeNull());
  const pluginLabels = [...box.querySelectorAll(".dm-plugin-toggle span")].map((s) => s.textContent);
  expect(pluginLabels).toContain("Notices");
  expect(pluginLabels).toContain("Spaces");
  expect(pluginLabels).not.toContain("Bulletin");
  expect(pluginLabels.some((l) => l?.includes("("))).toBe(false);
  expect(pluginLabels).not.toContain("Vault");
  expect(pluginLabels).not.toContain("Identity");
  expect(pluginLabels).not.toContain("Services");

  const dialog = box.querySelector('[role="dialog"]') as HTMLElement;
  dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await vi.waitFor(() => expect(box.querySelector('[role="dialog"]')).toBeNull());

  settingsBtn.click();
  await vi.waitFor(() => expect(box.querySelector('[role="dialog"]')).not.toBeNull());
  (box.querySelector(".dm-backdrop-close") as HTMLButtonElement).click();
  await vi.waitFor(() => expect(box.querySelector('[role="dialog"]')).toBeNull());

  await app.dispose();
  device.dispose();

  const offlineDevice = start(demosApp, {
    me: "did:zu:bob",
    city: "did:zu:city",
    residents: ["did:zu:bob"],
    now: NOW,
    offline: true,
  });
  await offlineDevice.settle();
  const offlineModel = offlineDevice.model<DemosModel>("demos");

  const offlineRoot = new Context();
  root = offlineRoot;
  await offlineRoot.use(ViewService);
  await offlineRoot.use(renderer);
  await offlineRoot.use(locale);
  const offlineFrame = await framed(offlineRoot);
  await offlineRoot.use(client);
  const offlineApp = offlineRoot.use(guarded({ apply: (c: Context) => void c.provide("model.demos", offlineModel) }, "demos"));
  await offlineApp;
  await vi.waitFor(() => expect(hasMainEntry(offlineRoot, "demos")).toBe(true));

  offlineFrame.open("demos");
  await vi.waitFor(() => expect(offlineFrame.box.querySelector(".dm-alert-banner")).not.toBeNull());
  expect(offlineFrame.box.textContent).toContain("AI Settings");
  expect(offlineFrame.box.textContent).not.toContain("Offline");

  await offlineApp.dispose();
  offlineDevice.dispose();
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

test("Agent Brain manages Memory and Routines, executes Bot Handoff, renders Paper Canvas with Open in Post navigation, and locks Web Search when tainted", async () => {
  await applyLanguages(["en"]);

  const memories: Array<{ id: string; bot: string; topic: string; text: string; tainted: boolean; updatedAt: number }> = [];
  const routines: Array<{
    id: string;
    bot: string;
    owner: string;
    role: string;
    name: string;
    prompt: string;
    enabled: boolean;
    triggerKind: string;
    schedule?: string;
    eventType?: string;
    createdAt: number;
    updatedAt: number;
  }> = [];
  let routineRunCount = 0;
  let handoffPayload: Readonly<Record<string, unknown>> | undefined;
  let taintedSession = false;

  const device = start(demosApp, {
    me: "did:zu:ada",
    city: "did:zu:city",
    residents: ["did:zu:ada"],
    now: NOW,
    services: {
      agent: async (call, input) => {
        if (call === "state") return { key: "ok", provider: "DeepSeek" };
        if (call === "list") return { jobs: [] };
        if (call === "bots-status") {
          return {
            bots: [
              {
                bot: "my-writer",
                owner: "did:zu:ada",
                job: "job_brain_1",
                state: "done",
                unread: 0,
                memoryCount: memories.length,
                routineCount: routines.length,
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
            tainted: false,
            updatedAt: NOW + 5,
          };
          memories.push(item);
          return { memory: item };
        }
        if (call === "memory-delete") {
          const idx = memories.findIndex((m) => m.id === String(input.id));
          if (idx >= 0) memories.splice(idx, 1);
          return { deleted: true };
        }
        if (call === "routine-list") {
          return { routines: routines.filter((r) => !input.bot || r.bot === String(input.bot)) };
        }
        if (call === "routine-save") {
          const existingIdx = typeof input.id === "string" ? routines.findIndex((r) => r.id === input.id) : -1;
          const item = {
            id: typeof input.id === "string" ? input.id : `rt_${routines.length + 1}`,
            bot: String(input.bot),
            owner: "did:zu:ada",
            role: "editor",
            name: String(input.name),
            prompt: String(input.prompt),
            enabled: input.enabled !== false,
            triggerKind: typeof input.eventType === "string" ? "event" : "schedule",
            ...(typeof input.schedule === "string" ? { schedule: input.schedule } : {}),
            ...(typeof input.eventType === "string" ? { eventType: input.eventType } : {}),
            createdAt: NOW,
            updatedAt: NOW + 10,
          };
          if (existingIdx >= 0) routines[existingIdx] = item;
          else routines.push(item);
          return { routine: item };
        }
        if (call === "routine-run") {
          routineRunCount += 1;
          return { job: "job_brain_1", state: "done" };
        }
        if (call === "routine-delete") {
          const idx = routines.findIndex((r) => r.id === String(input.id));
          if (idx >= 0) routines.splice(idx, 1);
          return { deleted: true };
        }
        if (call === "handoff") {
          handoffPayload = input;
          return { job: "job_handoff_ui", state: "done", toBot: String(input.toBot) };
        }
        if (call === "start") {
          return {
            job: "job_brain_1",
            bot: "my-writer",
            owner: "did:zu:ada",
            role: "editor",
            state: "done",
          };
        }
        if (call === "get") {
          const jobId = String(input.job);
          if (jobId === "job_handoff_ui") {
            return {
              job: "job_handoff_ui",
              bot: "my-assistant",
              owner: "did:zu:ada",
              role: "general",
              state: "done",
              steps: 1,
              tokens: 120,
              text: "Scheduled Friday review room.",
              events: [
                {
                  seq: 1,
                  kind: "handoff",
                  at: NOW + 30,
                  data: JSON.stringify({
                    fromBot: "my-writer",
                    toBot: "my-assistant",
                    summary: "Article draft ready",
                    ask: "Book Friday review room",
                  }),
                },
                {
                  seq: 2,
                  kind: "assistant",
                  at: NOW + 35,
                  data: JSON.stringify({ text: "Scheduled Friday review room." }),
                },
              ],
            };
          }
          return {
            job: "job_brain_1",
            bot: "my-writer",
            owner: "did:zu:ada",
            role: "editor",
            state: "done",
            steps: 2,
            tokens: 300,
            tainted: taintedSession,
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

  const goSpy = vi.spyOn(activeRoot.layout, "go");

  frame.open("demos");
  const { box } = frame;
  await vi.waitFor(() => expect(box.querySelector(".dm-starter-chip")).not.toBeNull());

  taintedSession = true;
  (box.querySelector(".dm-starter-chip") as HTMLButtonElement).click();

  await vi.waitFor(() => expect(box.textContent).toContain("Microgrid Synthesis"));
  expect(box.querySelector(".dm-source-card")?.textContent).toContain("Solar Notes");
  expect(box.querySelector("details.dm-trace-details")?.textContent).toContain("web_search");

  const plusBtn = box.querySelector(".dm-plus-btn") as HTMLButtonElement;
  plusBtn.click();
  await vi.waitFor(() => expect(box.textContent).toContain("Web Locked"));
  const webMenuBtn = [...box.querySelectorAll(".dm-plus-popover button")].find((b) =>
    b.textContent?.includes("Web Locked"),
  ) as HTMLButtonElement;
  expect(webMenuBtn.disabled).toBe(true);

  const openCanvasBtn = [...box.querySelectorAll(".dm-att-card button")].find((b) => b.textContent === "Open Canvas") as HTMLButtonElement;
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
  expect(box.querySelector(".dm-drawer")?.textContent).toContain("Private · Web Locked");

  const newRoutineBtn = [...box.querySelectorAll(".dm-drawer button")].find((b) =>
    b.textContent?.includes("New Routine"),
  ) as HTMLButtonElement;
  newRoutineBtn.click();
  await vi.waitFor(() => expect(box.querySelector('.dm-drawer input[placeholder="Routine name…"]')).not.toBeNull());

  const rtNameInput = box.querySelector('.dm-drawer input[placeholder="Routine name…"]') as HTMLInputElement;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(rtNameInput, "Morning Solar Check");
  rtNameInput.dispatchEvent(new Event("input", { bubbles: true }));

  const rtTriggerSelect = box.querySelector('.dm-drawer select[aria-label="Trigger"]') as HTMLSelectElement;
  rtTriggerSelect.value = "weekly_fri_09";
  rtTriggerSelect.dispatchEvent(new Event("change", { bubbles: true }));

  const rtPromptInput = box.querySelector(".dm-drawer textarea") as HTMLTextAreaElement;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(rtPromptInput, "Check solar grid metrics.");
  rtPromptInput.dispatchEvent(new Event("input", { bubbles: true }));

  const saveRoutineBtn = [...box.querySelectorAll(".dm-drawer button")].find((b) => b.textContent === "Save Routine") as HTMLButtonElement;
  saveRoutineBtn.click();
  await vi.waitFor(() => expect(box.querySelector("[data-routine-id]")).not.toBeNull());

  const switchToggle = box.querySelector('.dm-drawer [role="switch"]') as HTMLButtonElement;
  expect(switchToggle.getAttribute("aria-checked")).toBe("true");
  switchToggle.click();
  await vi.waitFor(() =>
    expect((box.querySelector('.dm-drawer [role="switch"]') as HTMLButtonElement).getAttribute("aria-checked")).toBe("false"),
  );

  const runNowBtn = [...box.querySelectorAll(".dm-drawer button")].find((b) => b.textContent === "Run Now") as HTMLButtonElement;
  runNowBtn.click();
  await vi.waitFor(() => expect(routineRunCount).toBe(1));

  const deleteRtBtn = [...box.querySelectorAll(".dm-drawer button")].find((b) => b.textContent === "Delete") as HTMLButtonElement;
  deleteRtBtn.click();
  await vi.waitFor(() => expect(box.querySelector("[data-routine-id]")).toBeNull());

  const libraryTabBtn = [...box.querySelectorAll(".dm-drawer .dm-seg-btn")].find((b) => b.textContent === "Library") as HTMLButtonElement;
  libraryTabBtn.click();
  await vi.waitFor(() => expect(box.querySelector(".dm-drawer")?.textContent).toContain("No saved memories yet."));

  const addMemBtn = [...box.querySelectorAll(".dm-drawer button")].find((b) => b.textContent?.includes("Add Memory")) as HTMLButtonElement;
  addMemBtn.click();
  await vi.waitFor(() => expect(box.querySelector('.dm-drawer input[placeholder="Topic"]')).not.toBeNull());

  const memTopicInput = box.querySelector('.dm-drawer input[placeholder="Topic"]') as HTMLInputElement;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(memTopicInput, "Units");
  memTopicInput.dispatchEvent(new Event("input", { bubbles: true }));

  const memTextInput = box.querySelector(".dm-drawer textarea") as HTMLTextAreaElement;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(memTextInput, "Always quote kW and kWh.");
  memTextInput.dispatchEvent(new Event("input", { bubbles: true }));

  const saveMemBtn = [...box.querySelectorAll(".dm-drawer button")].find((b) => b.textContent === "Save Memory") as HTMLButtonElement;
  saveMemBtn.click();
  await vi.waitFor(() => expect(box.querySelector("[data-memory-id]")?.textContent).toContain("Always quote kW and kWh."));

  const forgetBtn = [...box.querySelectorAll(".dm-drawer button")].find((b) => b.textContent === "Forget") as HTMLButtonElement;
  forgetBtn.click();
  await vi.waitFor(() => expect(box.querySelector("[data-memory-id]")).toBeNull());

  if (!box.querySelector(".dm-plus-popover")) {
    (box.querySelector(".dm-plus-btn") as HTMLButtonElement).click();
  }
  await vi.waitFor(() => expect(box.querySelector(".dm-plus-popover")?.textContent).toContain("Handoff to Agent…"));
  const handoffMenuBtn = [...box.querySelectorAll(".dm-plus-popover button")].find((b) =>
    b.textContent?.includes("Handoff to Agent…"),
  ) as HTMLButtonElement;
  handoffMenuBtn.click();

  await vi.waitFor(() => expect(box.textContent).toContain("Send Handoff"));
  const handoffTextarea = box.querySelector(".dm-handoff-popover textarea") as HTMLTextAreaElement;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(handoffTextarea, "Book Friday review room");
  handoffTextarea.dispatchEvent(new Event("input", { bubbles: true }));

  const sendHandoffBtn = [...box.querySelectorAll(".dm-handoff-popover button")].find(
    (b) => b.textContent === "Send Handoff",
  ) as HTMLButtonElement;
  sendHandoffBtn.click();

  await vi.waitFor(() => expect(handoffPayload?.toBot).toBe("my-assistant"));
  await vi.waitFor(() => expect(box.textContent).toContain("Handoff from"));
  expect(box.textContent).toContain("Scheduled Friday review room.");

  await app.dispose();
  device.dispose();
});
