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
import { afterEach, expect, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
import * as demosApp from "../src/index.ts";
import type { DemosModel } from "../src/model.ts";
import { makeWireMessage } from "./test-entries.ts";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"]));
});

const NOW = Date.UTC(2026, 5, 15, 12, 0, 0);
const CITY = "did:zu:city";
const ADA = "did:zu:ada";

let root: Context | undefined;

afterEach(async () => {
  if (root) {
    await root.fiber.dispose();
    root = undefined;
  }
  document.body.replaceChildren();
});

test("lost mid-flight threads-send receipt keeps composer clean, renders Checking delivery… in thread, and recovers idempotently via threads-get without resending", async () => {
  await applyLanguages(["en"]);
  const job = "dm_composer_unknown_1";
  const sayRequestIds: string[] = [];
  const getProbes: { threadId: string; afterSeq?: number }[] = [];
  let turn2Accepted = false;
  let dropSayResponse = true;

  const device = start(demosApp, {
    me: ADA,
    city: CITY,
    roles: ["coordinator"],
    now: NOW,
    services: {
      demos: async (call, input): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok" };
        if (call === "bots-list") return { bots: [] };
        if (call === "bots-get") {
          const botId = String(input.bot ?? "demos");
          return {
            bot: {
              botId,
              ownerDid: ADA,
              agentDid: "did:zu:agent",
              memoryCount: 0,
              routineCount: 0,
              skillCount: 0,
              updatedAt: NOW,
            },
            soul: "",
            memoriesJson: "[]",
            skillsJson: "[]",
          };
        }
        if (call === "routines-list") return { routines: [] };
        if (call === "memory-list") return { memories: [] };
        if (call === "threads-list") {
          return {
            threads: [
              {
                threadId: job,
                botId: "demos",
                ownerDid: ADA,
                title: "Initial checklist",
                state: "idle",
                tokens: 30,
                artifactCount: 0,
                createdAt: NOW - 2_000,
                updatedAt: turn2Accepted ? NOW + 1_000 : NOW - 1_000,
              },
            ],
          };
        }
        if (call === "threads-get") {
          const threadId = String(input.threadId ?? job);
          const afterSeq = input.afterSeq !== undefined ? Number(input.afterSeq) : undefined;
          getProbes.push({ threadId, ...(afterSeq !== undefined ? { afterSeq } : {}) });
          const messages = [
            makeWireMessage({
              threadId,
              seq: 1,
              role: "user",
              at: NOW - 2_000,
              blocks: [{ kind: "text", text: "Initial checklist" }],
            }),
            makeWireMessage({
              threadId,
              seq: 2,
              role: "bot",
              at: NOW - 1_000,
              blocks: [{ kind: "text", text: "Checklist ready." }],
            }),
            ...(turn2Accepted
              ? [
                  makeWireMessage({
                    threadId,
                    seq: 3,
                    role: "user",
                    at: NOW + 500,
                    requestId: sayRequestIds[0] ?? "",
                    blocks: [{ kind: "text", text: "Verify backup battery" }],
                  }),
                  makeWireMessage({
                    threadId,
                    seq: 4,
                    role: "bot",
                    at: NOW + 900,
                    blocks: [{ kind: "text", text: "Backup battery verified." }],
                  }),
                ]
              : []),
          ];
          const filtered = afterSeq !== undefined ? messages.filter((m) => Number(m.seq) > afterSeq) : messages;
          return {
            thread: {
              threadId,
              botId: "demos",
              ownerDid: ADA,
              title: "Initial checklist",
              state: "idle",
              tokens: 30,
              artifactCount: 0,
              createdAt: NOW - 2_000,
              updatedAt: turn2Accepted ? NOW + 900 : NOW - 1_000,
            },
            messages: filtered,
            cursor: turn2Accepted ? 4 : 2,
            hasMoreBefore: false,
            queued: [],
          } as unknown as ValueMap;
        }
        if (call === "threads-send") {
          const reqId = String(input.requestId ?? "");
          sayRequestIds.push(reqId);
          turn2Accepted = true;
          if (dropSayResponse) {
            dropSayResponse = false;
            throw failure("timeout", "demos/threads-send: lost HTTP response", "demos", "threads-send");
          }
          return { threadId: job, state: "idle" };
        }
        return {};
      },
    },
  });

  device.seed(CITY, {
    type: "city/role",
    key: `coord-${ADA}`,
    to: CITY,
    at: NOW - 10_000,
    body: { who: ADA, kind: "coordinator", ok: true },
  });

  try {
    await device.settle();
    const model = device.model<DemosModel>("demos");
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

    await vi.waitFor(() => expect(box.textContent).toContain("Checklist ready."));
    const input = box.querySelector<HTMLTextAreaElement>(".dm-capsule-input");
    if (!input) throw new Error("Missing composer input");

    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(input, "Verify backup battery");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(input.value).toBe("Verify backup battery"));

    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));

    await vi.waitFor(() => expect(box.querySelector('[data-delivery="unknown"]')).not.toBeNull());
    expect(input.value).toBe("");
    expect(box.textContent).toContain("Checking delivery…");
    expect(box.textContent).not.toContain("Not connected");
    expect(box.querySelector(".dm-alert")).toBeNull();
    expect(sayRequestIds).toHaveLength(1);

    await applyLanguages(["zh-Hans"]);
    await vi.waitFor(() => expect(box.textContent).toContain("正在确认送达…"));
    await applyLanguages(["ko"]);
    await vi.waitFor(() => expect(box.textContent).toContain("전송 상태 확인 중…"));
    await applyLanguages(["en"]);
    await vi.waitFor(() => expect(box.textContent).toContain("Checking delivery…"));

    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(input, "Next topic draft");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(input.value).toBe("Next topic draft"));

    const retryBtn = box.querySelector<HTMLButtonElement>('[data-delivery="unknown"] button');
    if (!retryBtn) throw new Error("Missing idempotent Retry button");
    retryBtn.click();

    await vi.waitFor(() => expect(box.textContent).toContain("Backup battery verified."));
    expect(box.querySelector('[data-delivery="unknown"]')).toBeNull();
    expect(sayRequestIds).toHaveLength(1);
    expect(getProbes.some((probe) => probe.threadId === job && probe.afterSeq === 2)).toBe(true);
    expect(input.value).toBe("Next topic draft");
  } finally {
    device.dispose();
  }
});

test("offline before send performs 0 wire calls, creates 0 server jobs or turns, writes 0 unknown receipts, and preserves composer draft", async () => {
  await applyLanguages(["en"]);
  const job = "dm_composer_offline_1";
  let sendWireCalls = 0;
  let createWireCalls = 0;
  let failWireOffline = false;

  const device = start(demosApp, {
    me: ADA,
    city: CITY,
    roles: ["coordinator"],
    now: NOW,
    services: {
      demos: async (call, input): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok" };
        if (call === "bots-list") return { bots: [] };
        if (call === "bots-get") {
          const botId = String(input.bot ?? "demos");
          return {
            bot: {
              botId,
              ownerDid: ADA,
              agentDid: "did:zu:agent",
              memoryCount: 0,
              routineCount: 0,
              skillCount: 0,
              updatedAt: NOW,
            },
            soul: "",
            memoriesJson: "[]",
            skillsJson: "[]",
          };
        }
        if (call === "routines-list") return { routines: [] };
        if (call === "memory-list") return { memories: [] };
        if (call === "threads-list") {
          return {
            threads: [
              {
                threadId: job,
                botId: "demos",
                ownerDid: ADA,
                title: "Initial checklist",
                state: "idle",
                tokens: 20,
                artifactCount: 0,
                createdAt: NOW - 2_000,
                updatedAt: NOW - 1_000,
              },
            ],
          };
        }
        if (call === "threads-get") {
          return {
            thread: {
              threadId: job,
              botId: "demos",
              ownerDid: ADA,
              title: "Initial checklist",
              state: "idle",
              tokens: 20,
              artifactCount: 0,
              createdAt: NOW - 2_000,
              updatedAt: NOW - 1_000,
            },
            messages: [
              makeWireMessage({
                threadId: job,
                seq: 1,
                role: "user",
                at: NOW - 2_000,
                blocks: [{ kind: "text", text: "Initial checklist" }],
              }),
              makeWireMessage({
                threadId: job,
                seq: 2,
                role: "bot",
                at: NOW - 1_000,
                blocks: [{ kind: "text", text: "Checklist ready." }],
              }),
            ],
            cursor: 2,
            hasMoreBefore: false,
            queued: [],
          } as unknown as ValueMap;
        }
        if (call === "threads-create") {
          if (failWireOffline) throw failure("offline", "demos/threads-create: the host cannot be reached now", "demos", "threads-create");
          createWireCalls += 1;
          return {
            thread: {
              threadId: "dm_unexpected",
              botId: "demos",
              ownerDid: ADA,
              title: "",
              state: "idle",
              tokens: 0,
              artifactCount: 0,
              createdAt: NOW,
              updatedAt: NOW,
            },
          };
        }
        if (call === "threads-send") {
          if (failWireOffline) throw failure("offline", "demos/threads-send: the host cannot be reached now", "demos", "threads-send");
          sendWireCalls += 1;
          return { threadId: job, state: "idle" };
        }
        return {};
      },
    },
  });

  device.seed(CITY, {
    type: "city/role",
    key: `coord-${ADA}`,
    to: CITY,
    at: NOW - 10_000,
    body: { who: ADA, kind: "coordinator", ok: true },
  });

  try {
    await device.settle();
    const model = device.model<DemosModel>("demos");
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

    await vi.waitFor(() => expect(box.textContent).toContain("Checklist ready."));
    const input = box.querySelector<HTMLTextAreaElement>(".dm-capsule-input");
    if (!input) throw new Error("Missing composer input");

    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(input, "Preserve my offline draft");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(input.value).toBe("Preserve my offline draft"));

    device.online(false);
    failWireOffline = true;
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await device.settle();

    expect(createWireCalls).toBe(0);
    expect(sendWireCalls).toBe(0);
    expect(box.querySelector('[data-delivery="unknown"]')).toBeNull();
    expect(await device.ctx.data.read("demos/local-receipts")).toHaveLength(0);
    await vi.waitFor(() => expect(input.value).toBe("Preserve my offline draft"));
  } finally {
    device.dispose();
  }
});

test("repeated-text follow-up renders pending bubble in thread, transitions to Message not sent on { found: false } across newer turns, and UI Retry replays exact requestId and attachments while Dismiss clears", async () => {
  await applyLanguages(["en"]);
  const job = "dm_composer_c11_c12_c13";
  const startedJobs = new Map<string, ValueMap>();
  const committedSayCalls: ValueMap[] = [];
  const committedTurns: { readonly seq: number; readonly requestId: string; readonly text: string; readonly reply: string }[] = [];
  let nextSeq = 3;
  let dropBeforeServer = false;

  const device = start(demosApp, {
    me: ADA,
    city: CITY,
    roles: ["coordinator"],
    now: NOW,
    services: {
      demos: async (call, input): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok" };
        if (call === "bots-list") return { bots: [] };
        if (call === "bots-get") {
          const botId = String(input.bot ?? "demos");
          return {
            bot: {
              botId,
              ownerDid: ADA,
              agentDid: "did:zu:agent",
              memoryCount: 0,
              routineCount: 0,
              skillCount: 0,
              updatedAt: NOW,
            },
            soul: "",
            memoriesJson: "[]",
            skillsJson: "[]",
          };
        }
        if (call === "routines-list") return { routines: [] };
        if (call === "memory-list") return { memories: [] };
        if (call === "threads-list") {
          return {
            threads: [
              {
                threadId: job,
                botId: "demos",
                ownerDid: ADA,
                title: "Status?",
                state: "idle",
                tokens: 30,
                artifactCount: 0,
                createdAt: NOW - 2_000,
                updatedAt: NOW + committedTurns.length * 500,
              },
              ...[...startedJobs.entries()].map(([reqId, startPayload]) => ({
                threadId: `job_${reqId}`,
                botId: String(startPayload.bot ?? "ops"),
                ownerDid: ADA,
                title: String(startPayload.text ?? "Ops check"),
                state: "idle",
                tokens: 20,
                artifactCount: 0,
                createdAt: NOW + 3_000,
                updatedAt: NOW + 3_200,
              })),
            ],
          };
        }
        if (call === "threads-send") {
          if (dropBeforeServer) {
            throw failure("timeout", "demos/threads-send: dropped before server", "demos", "threads-send");
          }
          const reqId = String(input.requestId ?? "");
          const targetThreadId = typeof input.threadId === "string" && input.threadId ? input.threadId : undefined;
          if (!targetThreadId) {
            startedJobs.set(reqId, input);
            return { threadId: `job_${reqId}`, state: "idle" };
          }
          committedSayCalls.push(input);
          const text = String(input.text ?? "");
          if (!committedTurns.some((t) => t.requestId === reqId)) {
            const seq = nextSeq;
            nextSeq += 2;
            committedTurns.push({ seq, requestId: reqId, text, reply: `Ack: ${text}` });
          }
          return { threadId: targetThreadId, state: "idle" };
        }
        if (call === "threads-get") {
          const targetJob = String(input.threadId ?? job);
          const afterSeq = Number(input.afterSeq ?? 0);
          if (targetJob !== job) {
            const reqId = targetJob.replace(/^job_/, "");
            const startPayload = startedJobs.get(reqId);
            const askText = String(startPayload?.text ?? "Ops check");
            const messages = [
              makeWireMessage({
                threadId: targetJob,
                seq: 1,
                role: "user",
                at: NOW + 3_000,
                requestId: reqId,
                blocks: [{ kind: "text", text: askText }],
              }),
              makeWireMessage({
                threadId: targetJob,
                seq: 2,
                role: "bot",
                at: NOW + 3_200,
                blocks: [{ kind: "text", text: `Started: ${askText}` }],
              }),
            ];
            return {
              thread: {
                threadId: targetJob,
                botId: String(startPayload?.bot ?? "ops"),
                ownerDid: ADA,
                title: askText,
                state: "idle",
                tokens: 20,
                artifactCount: 0,
                createdAt: NOW + 3_000,
                updatedAt: NOW + 3_200,
              },
              messages: messages.filter((m) => Number(m.seq) > afterSeq),
              cursor: 2,
              hasMoreBefore: false,
              queued: [],
            } as unknown as ValueMap;
          }
          const messages = [
            makeWireMessage({
              threadId: job,
              seq: 1,
              role: "user",
              at: NOW - 2_000,
              requestId: "req_turn_1",
              blocks: [{ kind: "text", text: "Status?" }],
            }),
            makeWireMessage({
              threadId: job,
              seq: 2,
              role: "bot",
              at: NOW - 1_000,
              blocks: [{ kind: "text", text: "All green." }],
            }),
            ...committedTurns.flatMap((turn) => [
              makeWireMessage({
                threadId: job,
                seq: turn.seq,
                role: "user",
                at: NOW + turn.seq * 100,
                requestId: turn.requestId,
                blocks: [{ kind: "text", text: turn.text }],
              }),
              makeWireMessage({
                threadId: job,
                seq: turn.seq + 1,
                role: "bot",
                at: NOW + turn.seq * 100 + 50,
                blocks: [{ kind: "text", text: turn.reply }],
              }),
            ]),
          ];
          return {
            thread: {
              threadId: job,
              botId: "demos",
              ownerDid: ADA,
              title: "Status?",
              state: "idle",
              tokens: 30,
              artifactCount: 0,
              createdAt: NOW - 2_000,
              updatedAt: NOW + committedTurns.length * 500,
            },
            messages: messages.filter((m) => Number(m.seq) > afterSeq),
            cursor: Number(messages.at(-1)?.seq ?? 2),
            hasMoreBefore: false,
            queued: [],
          } as unknown as ValueMap;
        }
        return {};
      },
    },
  });

  device.seed(CITY, {
    type: "city/role",
    key: `coord-${ADA}`,
    to: CITY,
    at: NOW - 10_000,
    body: { who: ADA, kind: "coordinator", ok: true },
  });

  try {
    await device.settle();
    const model = device.model<DemosModel>("demos");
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

    await vi.waitFor(() => expect(box.textContent).toContain("All green."));
    const getInput = () => {
      const el = box.querySelector<HTMLTextAreaElement>(".dm-capsule-input");
      if (!el) throw new Error("Missing composer input");
      return el;
    };

    dropBeforeServer = true;
    const input1 = getInput();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(input1, "Status?");
    input1.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(input1.value).toBe("Status?"));
    input1.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));

    await vi.waitFor(() => expect(box.querySelector('[data-delivery="unknown"]')).not.toBeNull());
    expect(input1.value).toBe("");
    const unknownBubble = box.querySelector('[data-delivery="unknown"]');
    expect(unknownBubble?.textContent).toContain("Status?");
    expect(unknownBubble?.textContent).toContain("Checking delivery…");

    model.wake();
    await vi.waitFor(() => expect(box.querySelector('[data-delivery="unsent"]')).not.toBeNull());
    expect(box.querySelector('[data-delivery="unknown"]')).toBeNull();
    expect(box.querySelector('[data-delivery="unsent"]')?.textContent).toContain("Message not sent");

    await applyLanguages(["zh-Hans"]);
    await vi.waitFor(() => expect(box.querySelector('[data-delivery="unsent"]')?.textContent).toContain("消息未发送"));
    await applyLanguages(["en"]);
    await vi.waitFor(() => expect(box.querySelector('[data-delivery="unsent"]')?.textContent).toContain("Message not sent"));

    dropBeforeServer = false;
    const input2 = getInput();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(input2, "Check voltage");
    input2.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(input2.value).toBe("Check voltage"));
    input2.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));

    await vi.waitFor(() => expect(box.textContent).toContain("Ack: Check voltage"));
    expect(box.querySelector('[data-delivery="unsent"]')?.textContent).toContain("Status?");
    expect(box.querySelector('[data-delivery="unsent"]')?.textContent).toContain("Message not sent");

    const unsentButtons = [...box.querySelectorAll<HTMLButtonElement>('[data-delivery="unsent"] button')];
    const dismissBtn = unsentButtons.find((b) => b.textContent?.trim() === "Dismiss");
    if (!dismissBtn) throw new Error("Missing Dismiss button on unsent bubble");
    dismissBtn.click();
    await vi.waitFor(() => expect(box.querySelector('[data-delivery="unsent"]')).toBeNull());

    dropBeforeServer = true;
    await model.commands.steer.run({
      job,
      text: "Inspect attached telemetry",
      attachments: [{ name: "telemetry.json", mime: "application/json", text: '{"kw":42}' }],
    });
    const pendingWithAtt = model.sources.state.getSnapshot().pendingSubmissions?.find((s) => s.text === "Inspect attached telemetry");
    const expectedSayId = pendingWithAtt?.requestId ?? "";
    expect(expectedSayId).not.toBe("");

    model.wake();
    await vi.waitFor(() => expect(box.querySelector('[data-delivery="unsent"]')).not.toBeNull());
    expect(box.querySelector('[data-delivery="unsent"]')?.textContent).toContain("telemetry.json");

    dropBeforeServer = false;
    const retrySayBtn = [...box.querySelectorAll<HTMLButtonElement>('[data-delivery="unsent"] button')].find(
      (b) => b.textContent?.trim() === "Retry",
    );
    if (!retrySayBtn) throw new Error("Missing Retry button on unsent attachment bubble");
    retrySayBtn.click();

    await vi.waitFor(() => expect(box.textContent).toContain("Ack: Inspect attached telemetry"));
    expect(box.querySelector('[data-delivery="unsent"]')).toBeNull();
    const replayedSay = committedSayCalls.find((c) => c.requestId === expectedSayId);
    expect(replayedSay).toBeDefined();
    expect(replayedSay?.inlineAttachments).toEqual([{ name: "telemetry.json", mime: "application/json", text: '{"kw":42}' }]);

    await model.commands.saveBot.run({ id: "ops", name: "Ops", prompt: "Ops assistant." });
    await model.commands.configure.run({ bot: "ops", clearActive: true, webEnabled: false });
    await vi.waitFor(() => expect(model.sources.state.getSnapshot().activeBot.id).toBe("ops"));

    dropBeforeServer = true;
    const opsInput = getInput();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(opsInput, "Launch ops check");
    opsInput.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(opsInput.value).toBe("Launch ops check"));
    opsInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));

    await vi.waitFor(() => expect(box.querySelector('[data-delivery="unknown"]')).not.toBeNull());
    const pendingOpsStart = model.sources.state
      .getSnapshot()
      .pendingSubmissions?.find((s) => s.operation === "demos.send" && s.text === "Launch ops check");
    const expectedStartId = pendingOpsStart?.requestId ?? "";
    expect(expectedStartId).not.toBe("");

    dropBeforeServer = false;
    const retryStartBtn = box.querySelector<HTMLButtonElement>('[data-delivery="unknown"] button');
    if (!retryStartBtn) throw new Error("Missing Retry button on unknown start bubble");
    retryStartBtn.click();

    await vi.waitFor(() => expect(box.textContent).toContain("Started: Launch ops check"));
    expect(box.querySelector('[data-delivery="unknown"]')).toBeNull();
    expect(startedJobs.has(expectedStartId)).toBe(true);
  } finally {
    device.dispose();
  }
});
