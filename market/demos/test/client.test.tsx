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
import { afterEach, expect, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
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

test("regular resident sees only My Demos on the left rail with zero City Demos section or scope toggle", async () => {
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

  await vi.waitFor(() => expect(box.textContent).toContain("My Demos"));
  expect(box.textContent).toContain("Editorial Writer");
  expect(box.textContent).toContain("Personal Assistant");
  expect(box.textContent).not.toContain("City Demos");
  expect(box.textContent).not.toContain("Events & Spaces Steward");
  expect(box.querySelector('[data-drawer="closed"]')).not.toBeNull();

  await app.dispose();
  device.dispose();
});

test("coordinator sees City Demos and My Demos in Grok Bot single-stream layout, answers inline choices, previews and signs off pages, runs schema-driven plugin actions, toggles Library drawer, and localizes to Chinese", async () => {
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
  expect(box.textContent).toContain("City Demos");
  expect(box.textContent).toContain("Events & Spaces Steward");
  expect(box.textContent).toContain("City Editorial Lead");
  expect(box.textContent).toContain("My Demos");
  expect(box.textContent).toContain("Editorial Writer");
  expect(box.querySelector('[data-drawer="closed"]')).not.toBeNull();

  (box.querySelector('[data-bot-id="city-editor"]') as HTMLButtonElement).click();
  await vi.waitFor(() => expect(box.querySelector('[data-bot-id="city-editor"]')?.getAttribute("aria-current")).toBe("true"));

  const capsuleInput = box.querySelector(".dm-capsule-input") as HTMLInputElement;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(capsuleInput, "Draft residency recap and book hall");
  capsuleInput.dispatchEvent(new Event("input", { bubbles: true }));

  const sendBtn = box.querySelector(".dm-send-btn") as HTMLButtonElement;
  sendBtn.click();

  await vi.waitFor(() => expect(box.textContent).toContain("Needs Your Input"));
  expect(box.textContent).toContain("Choose the target audience:");

  const optionBtn = [...box.querySelectorAll("button")].find((b) => b.textContent?.includes("All Residents")) as HTMLButtonElement;
  optionBtn.click();

  await vi.waitFor(() => expect(box.textContent).toContain("Autumn Residency Illustrated Report"));
  expect(box.textContent).toContain("Audience: All Residents");
  expect(box.textContent).toContain("On This Page");
  expect(box.textContent).toContain("Highlights");
  const img = box.querySelector("img.dm-img") as HTMLImageElement | null;
  expect(img?.getAttribute("src")).toBe("/.well-known/zu-blob/bafkreiuiimagecid999");

  const readPageBtn = [...box.querySelectorAll("button")].find((b) => b.textContent === "Read Page") as HTMLButtonElement;
  readPageBtn.click();
  await vi.waitFor(() => expect(box.textContent).toContain("Forty residents shipped twelve local-first tools."));
  const closeReaderBtn = [...box.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent === "Close") as HTMLButtonElement;
  closeReaderBtn.click();

  const signOffBtn = [...box.querySelectorAll("button")].find((b) => b.textContent === "Save to Post Drafts") as HTMLButtonElement;
  signOffBtn.click();
  await vi.waitFor(() => expect(box.textContent).toContain("Signed Off"));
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

  const libBtn = [...box.querySelectorAll("button")].find((b) => b.textContent === "Library") as HTMLButtonElement;
  libBtn.click();
  await vi.waitFor(() => expect(box.querySelector('[data-drawer="open"]')).not.toBeNull());

  const cpPill = box.querySelector('[data-checkpoint-seq="1"]') as HTMLButtonElement;
  cpPill.click();
  await vi.waitFor(() => expect([...box.querySelectorAll("button")].some((b) => b.textContent === "Restore")).toBe(true));
  const restoreBtn = [...box.querySelectorAll(".dm-cp-strip button")].find((b) => b.textContent === "Restore") as HTMLButtonElement;
  restoreBtn.click();
  await vi.waitFor(() => expect(restoredSeq).toBe(1));

  await applyLanguages(["zh-Hans"]);
  await vi.waitFor(() => expect(box.textContent).toContain("城邦 Demos"));
  expect(box.textContent).toContain("我的 Demos");
  expect(box.textContent).toContain("资料库");
  expect(box.textContent).toContain("本机签名执行");
  expect(box.textContent).toContain("一键存入发布草稿");

  await app.dispose();
  await vi.waitFor(() => expect(hasMainEntry(activeRoot, "demos")).toBe(false));
  device.dispose();
});
