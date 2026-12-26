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
import { adaptAgentView } from "./test-entries.ts";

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

test("lost mid-flight say receipt keeps composer clean, renders Checking delivery… in thread, and retries idempotently with original requestId", async () => {
  await applyLanguages(["en"]);
  const job = "dm_composer_unknown_1";
  const sayRequestIds: string[] = [];
  const receiptProbes: string[] = [];
  let turn2Accepted = false;
  let dropSayResponse = true;

  const device = start(demosApp, {
    me: ADA,
    city: CITY,
    roles: ["coordinator"],
    now: NOW,
    services: {
      demos: adaptAgentView(async (call, input): Promise<ValueMap> => {
        if (call === "state") return { key: "ok" };
        if (call === "bots-status") return { bots: [] };
        if (call === "bot-home") {
          return { bot: String(input.bot ?? "demos"), owner: ADA, unread: 0, memoryCount: 0, routineCount: 0, updatedAt: NOW };
        }
        if (call === "routine-list") return { routines: [] };
        if (call === "memory-list") return { memories: [] };
        if (call === "list") {
          return {
            jobs: [
              {
                job,
                bot: "demos",
                owner: ADA,
                role: "general",
                state: "done",
                ask: "Initial checklist",
                steps: turn2Accepted ? 2 : 1,
                tokens: 30,
                createdAt: NOW - 2_000,
                updatedAt: turn2Accepted ? NOW + 1_000 : NOW - 1_000,
              },
            ],
          };
        }
        if (call === "receipt") {
          const reqId = String(input.requestId ?? "");
          receiptProbes.push(reqId);
          if (turn2Accepted && sayRequestIds.includes(reqId)) {
            return { found: true, job, state: "done", seq: 3 };
          }
          return { found: false };
        }
        if (call === "get") {
          const events = [
            { seq: 1, kind: "user", at: NOW - 2_000, data: JSON.stringify({ text: "Initial checklist", inChat: true }) },
            { seq: 2, kind: "done", at: NOW - 1_000, data: JSON.stringify({ text: "Checklist ready.", verified: true }) },
            ...(turn2Accepted
              ? [
                  {
                    seq: 3,
                    kind: "user",
                    at: NOW + 500,
                    requestId: sayRequestIds[0] ?? "",
                    data: JSON.stringify({ text: "Verify backup battery", inChat: true }),
                  },
                  {
                    seq: 4,
                    kind: "done",
                    at: NOW + 900,
                    data: JSON.stringify({ text: "Backup battery verified.", verified: true }),
                  },
                ]
              : []),
          ];
          const after = Number(input.after ?? 0);
          return {
            job,
            bot: "demos",
            owner: ADA,
            role: "general",
            state: "done",
            steps: turn2Accepted ? 2 : 1,
            tokens: 30,
            text: turn2Accepted ? "Backup battery verified." : "Checklist ready.",
            events: events.filter((e) => e.seq > after),
          };
        }
        if (call === "say") {
          const reqId = String(input.requestId ?? "");
          sayRequestIds.push(reqId);
          turn2Accepted = true;
          if (dropSayResponse) {
            dropSayResponse = false;
            throw failure("timeout", "agent/say: lost HTTP response", "agent", "say");
          }
          return { job, state: "done" };
        }
        return {};
      }),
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
    expect(receiptProbes).toEqual([sayRequestIds[0]]);
    expect(input.value).toBe("Next topic draft");
  } finally {
    device.dispose();
  }
});

test("offline before send performs 0 wire calls, creates 0 server jobs or turns, writes 0 unknown receipts, and preserves composer draft", async () => {
  await applyLanguages(["en"]);
  const job = "dm_composer_offline_1";
  let startWireCalls = 0;
  let sayWireCalls = 0;
  let failWireOffline = false;

  const device = start(demosApp, {
    me: ADA,
    city: CITY,
    roles: ["coordinator"],
    now: NOW,
    services: {
      demos: adaptAgentView(async (call, input): Promise<ValueMap> => {
        if (call === "state") return { key: "ok" };
        if (call === "bots-status") return { bots: [] };
        if (call === "bot-home") {
          return { bot: String(input.bot ?? "demos"), owner: ADA, unread: 0, memoryCount: 0, routineCount: 0, updatedAt: NOW };
        }
        if (call === "routine-list") return { routines: [] };
        if (call === "memory-list") return { memories: [] };
        if (call === "list") {
          return {
            jobs: [
              {
                job,
                bot: "demos",
                owner: ADA,
                role: "general",
                state: "done",
                ask: "Initial checklist",
                steps: 1,
                tokens: 20,
                createdAt: NOW - 2_000,
                updatedAt: NOW - 1_000,
              },
            ],
          };
        }
        if (call === "get") {
          return {
            job,
            bot: "demos",
            owner: ADA,
            role: "general",
            state: "done",
            steps: 1,
            tokens: 20,
            text: "Checklist ready.",
            events: [
              { seq: 1, kind: "user", at: NOW - 2_000, data: JSON.stringify({ text: "Initial checklist", inChat: true }) },
              { seq: 2, kind: "done", at: NOW - 1_000, data: JSON.stringify({ text: "Checklist ready.", verified: true }) },
            ],
          };
        }
        if (call === "start") {
          if (failWireOffline) throw failure("offline", "agent/start: the host cannot be reached now", "agent", "start");
          startWireCalls += 1;
          return { job: "dm_unexpected", bot: "demos", owner: ADA, role: "general", state: "done" };
        }
        if (call === "say") {
          if (failWireOffline) throw failure("offline", "agent/say: the host cannot be reached now", "agent", "say");
          sayWireCalls += 1;
          return { job, state: "done" };
        }
        return {};
      }),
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

    expect(startWireCalls).toBe(0);
    expect(sayWireCalls).toBe(0);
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
      demos: adaptAgentView(async (call, input): Promise<ValueMap> => {
        if (call === "state") return { key: "ok" };
        if (call === "bots-status") return { bots: [] };
        if (call === "bot-home") {
          return { bot: String(input.bot ?? "demos"), owner: ADA, unread: 0, memoryCount: 0, routineCount: 0, updatedAt: NOW };
        }
        if (call === "routine-list") return { routines: [] };
        if (call === "memory-list") return { memories: [] };
        if (call === "list") {
          return {
            jobs: [
              {
                job,
                bot: "demos",
                owner: ADA,
                role: "general",
                state: "done",
                ask: "Status?",
                steps: 1 + committedTurns.length,
                tokens: 30,
                createdAt: NOW - 2_000,
                updatedAt: NOW + committedTurns.length * 500,
              },
            ],
          };
        }
        if (call === "receipt") {
          const reqId = String(input.requestId ?? "");
          if (startedJobs.has(reqId)) {
            return { found: true, job: `job_${reqId}`, state: "done", seq: 1 };
          }
          const matchedSay = committedTurns.find((t) => t.requestId === reqId);
          if (matchedSay) {
            return { found: true, job, state: "done", seq: matchedSay.seq };
          }
          return { found: false };
        }
        if (call === "start") {
          if (dropBeforeServer) {
            throw failure("timeout", "agent/start: dropped before server", "agent", "start");
          }
          const reqId = String(input.requestId ?? input.id ?? "");
          startedJobs.set(reqId, input);
          return { job: `job_${reqId}`, bot: String(input.bot ?? "ops"), owner: ADA, role: "general", state: "done" };
        }
        if (call === "say") {
          if (dropBeforeServer) {
            throw failure("timeout", "agent/say: dropped before server", "agent", "say");
          }
          committedSayCalls.push(input);
          const reqId = String(input.requestId ?? "");
          const text = String(input.text ?? "");
          if (!committedTurns.some((t) => t.requestId === reqId)) {
            const seq = nextSeq;
            nextSeq += 2;
            committedTurns.push({ seq, requestId: reqId, text, reply: `Ack: ${text}` });
          }
          return { job, state: "done" };
        }
        if (call === "get") {
          const targetJob = String(input.job ?? job);
          const after = Number(input.after ?? 0);
          if (targetJob !== job) {
            const reqId = targetJob.replace(/^job_/, "");
            const startPayload = startedJobs.get(reqId);
            const askText = String(startPayload?.ask ?? "Ops check");
            const evs = [
              { seq: 1, kind: "user", at: NOW + 3_000, requestId: reqId, data: JSON.stringify({ text: askText, inChat: true }) },
              { seq: 2, kind: "done", at: NOW + 3_200, data: JSON.stringify({ text: `Started: ${askText}`, verified: true }) },
            ];
            return {
              job: targetJob,
              bot: String(startPayload?.bot ?? "ops"),
              owner: ADA,
              role: "general",
              state: "done",
              steps: 1,
              tokens: 20,
              text: `Started: ${askText}`,
              events: evs.filter((e) => e.seq > after),
            };
          }
          const events = [
            { seq: 1, kind: "user", at: NOW - 2_000, requestId: "req_turn_1", data: JSON.stringify({ text: "Status?", inChat: true }) },
            { seq: 2, kind: "done", at: NOW - 1_000, data: JSON.stringify({ text: "All green.", verified: true }) },
            ...committedTurns.flatMap((turn) => [
              {
                seq: turn.seq,
                kind: "user",
                at: NOW + turn.seq * 100,
                requestId: turn.requestId,
                data: JSON.stringify({ text: turn.text, inChat: true }),
              },
              {
                seq: turn.seq + 1,
                kind: "done",
                at: NOW + turn.seq * 100 + 50,
                data: JSON.stringify({ text: turn.reply, verified: true }),
              },
            ]),
          ];
          const latestReply = committedTurns.at(-1)?.reply ?? "All green.";
          return {
            job,
            bot: "demos",
            owner: ADA,
            role: "general",
            state: "done",
            steps: 1 + committedTurns.length,
            tokens: 30,
            text: latestReply,
            events: events.filter((e) => e.seq > after),
          };
        }
        return {};
      }),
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
    expect(replayedSay?.attachments).toEqual([{ name: "telemetry.json", mime: "application/json", text: '{"kw":42}' }]);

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
    const pendingOpsStart = model.sources.state.getSnapshot().pendingSubmissions?.find((s) => s.operation === "agent.start");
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
