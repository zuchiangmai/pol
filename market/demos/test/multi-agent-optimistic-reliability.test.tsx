// @vitest-environment happy-dom

import { failure, start } from "@pol/app-kit/testing";
import { guarded } from "@pol/boot/sandbox";
import type { DemosLiveStateWire, DemosThreadState } from "@pol/contract/svc/demos";
import * as locale from "@pol/locale";
import { applyLanguages } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { hasMainEntry } from "@pol/ui/testing";
import { ViewService } from "@pol/views";
import type { ValueMap } from "@pol/zu";
import { Context } from "cordis";
import { expect, onTestFinished, test, vi } from "vitest";
import { projectChat } from "../src/chat.ts";
import * as client from "../src/client/index.ts";
import * as demos from "../src/index.ts";
import type { DemosModel } from "../src/model.ts";
import type { RemoteThreadSubscribeSnapshot, WireMessageLike } from "../src/remote.ts";
import type { DemosCtx } from "../src/studio.ts";
import { projectHomeTurns } from "../src/turns.ts";
import { makeWireMessage } from "./test-entries.ts";

const CITY = "did:zu:cityaaaaaaaaaaaaaaaaaaaa";
const ADA = "did:zu:adaaaaaaaaaaaaaaaaaaaaaa";
const BOB = "did:zu:bobbbbbbbbbbbbbbbbbbbbbb";
const NOW = 1_710_000_000_000;

interface SubPush {
  readonly state: DemosThreadState;
  readonly cursor: number;
  readonly messages: readonly WireMessageLike[];
  readonly live?: DemosLiveStateWire;
}

interface WatchChannel {
  readonly threadId: string;
  readonly after: number;
  readonly next: (snap: SubPush) => Promise<void>;
  readonly end: (err?: Error) => void;
  closed: boolean;
}

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  let reject: (reason?: unknown) => void = () => {};
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 8; i++) await Promise.resolve();
}

function botSummary(botId: string, extra: Record<string, unknown> = {}): ValueMap {
  return {
    botId,
    ownerDid: ADA,
    agentDid: "did:zu:agent",
    memoryCount: 0,
    routineCount: 0,
    skillCount: 0,
    unread: 0,
    updatedAt: NOW,
    ...extra,
  };
}

test("optimistic repeated-text steer transitions cleanly through lost receipt to echoed replay while invalidating WeakMap turn projections across live watch and reconnect", async () => {
  await applyLanguages(["en"]);
  const job = "dm_opt_cache_1";
  const promptText = "Check voltage & draft handoff";
  const watches: WatchChannel[] = [];
  const sendGate = deferred<ValueMap>();
  let serverMessages: WireMessageLike[] = [
    makeWireMessage({
      threadId: job,
      seq: 1,
      role: "user",
      at: NOW - 2_000,
      requestId: "req_turn_1",
      blocks: [{ kind: "text", text: promptText }],
    }),
    makeWireMessage({
      threadId: job,
      seq: 2,
      role: "bot",
      at: NOW - 1_000,
      blocks: [{ kind: "text", text: "Initial baseline nominal." }],
    }),
  ];
  let serverState: DemosThreadState = "idle";
  let serverLive: DemosLiveStateWire | undefined;
  let serverCursor = 2;
  const capturedSendIds: string[] = [];

  const toSubSnap = (threadId: string, push: SubPush): RemoteThreadSubscribeSnapshot => ({
    threadId,
    state: push.state,
    cursor: push.cursor,
    messages: push.messages,
    events: [],
    ...(push.live ? { live: push.live } : {}),
    thread: {
      threadId,
      botId: "demos",
      ownerDid: ADA,
      title: promptText,
      state: push.state,
      tokens: 65,
      artifactCount: 0,
      createdAt: NOW - 2_000,
      updatedAt: NOW + 450,
    },
  });

  const appWithWatch = {
    ...demos,
    apply(ctx: DemosCtx) {
      const baseAgent = ctx["svc.demos"];
      if (!baseAgent) throw new Error("Missing svc.demos");
      demos.apply({
        ...ctx,
        "svc.demos": {
          ...baseAgent,
          watch(call, input, next, end) {
            expect(call).toBe("threads-subscribe");
            if (call !== "threads-subscribe") throw new Error(`Unexpected watch call ${call}`);
            const after = Number(input.afterEventSeq ?? input.afterSeq ?? 0);
            const push = async (snap: SubPush) => {
              (next as (view: RemoteThreadSubscribeSnapshot) => void | Promise<void>)(toSubSnap(String(input.threadId), snap));
              await flushMicrotasks();
            };
            const ch: WatchChannel = {
              threadId: String(input.threadId),
              after,
              next: push,
              end,
              closed: false,
            };
            watches.push(ch);
            if (watches.length > 1) {
              const catchup = serverMessages.filter((m) => Number(m.seq) > after);
              if (catchup.length > 0) {
                queueMicrotask(() => {
                  if (ch.closed) return;
                  void push({
                    state: serverState,
                    cursor: serverCursor,
                    messages: catchup,
                    ...(serverLive ? { live: serverLive } : {}),
                  });
                });
              }
            }
            return () => {
              ch.closed = true;
            };
          },
        },
      });
    },
  };

  const device = start(appWithWatch, {
    me: ADA,
    city: CITY,
    roles: ["coordinator"],
    now: NOW,
    services: {
      workflow: async () => ({
        board: {
          city: CITY,
          me: ADA,
          coordinators: [ADA, BOB],
          primary: "demos",
          consent: true,
          agents: [],
          tasks: [],
          editorial: [],
          rooms: [],
          methods: [],
        },
      }),
      demos: async (call, input): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok" };
        if (call === "bots-list") return { bots: [] };
        if (call === "bots-get") {
          return {
            bot: botSummary(String(input.bot ?? "demos"), { homeThreadId: job, homeState: serverState }),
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
                title: promptText,
                state: serverState,
                tokens: 40,
                artifactCount: 0,
                createdAt: NOW - 2_000,
                updatedAt: NOW,
              },
            ],
          };
        }
        if (call === "threads-get") {
          const afterSeq = Number(input.afterSeq ?? 0);
          return {
            thread: {
              threadId: job,
              botId: "demos",
              ownerDid: ADA,
              title: promptText,
              state: serverState,
              tokens: 40,
              artifactCount: 0,
              createdAt: NOW - 2_000,
              updatedAt: NOW,
            },
            messages: serverMessages.filter((m) => Number(m.seq) > afterSeq),
            cursor: serverCursor,
            hasMoreBefore: false,
            queued: [],
            ...(serverLive ? { live: serverLive } : {}),
          } as unknown as ValueMap;
        }
        if (call === "threads-send") {
          capturedSendIds.push(String(input.requestId ?? ""));
          return sendGate.promise;
        }
        return {};
      },
    },
  });

  const root = new Context();
  onTestFinished(async () => {
    await root.fiber.dispose();
    device.dispose();
  });

  await device.settle();
  const model = device.model<DemosModel>("demos");
  await model.commands.saveBot.run({ id: "ops", name: "Ops", prompt: "Verify electrical voltage." });
  await model.commands.configure.run({ bot: "demos" });
  await model.commands.open.run({ job });

  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  const frame = await framed(root);
  root.layout.page({ key: "demos", exact: ["/demos"], prefixes: ["/demos/"], title: () => undefined });
  await root.use(client);
  await root.use(guarded({ apply: (ctx: Context) => void ctx.provide("model.demos", model) }, "demos"));
  await vi.waitFor(() => expect(hasMainEntry(root, "demos")).toBe(true));
  root.layout.go("/demos");
  const { box } = frame;

  await vi.waitFor(() => expect(box.textContent).toContain("Initial baseline nominal."));

  const activeTurn1 = model.sources.state.getSnapshot().active;
  expect(activeTurn1).toBeDefined();
  const cachedTurns1A = projectHomeTurns(activeTurn1);
  const cachedTurns1B = projectHomeTurns(activeTurn1);
  expect(cachedTurns1A).toBe(cachedTurns1B);
  const cachedChat1A = projectChat(activeTurn1, model.sources.state.getSnapshot().libraryTasks, { owner: ADA, bot: "demos" });
  const cachedChat1B = projectChat(activeTurn1, model.sources.state.getSnapshot().libraryTasks, { owner: ADA, bot: "demos" });
  expect(cachedChat1A.turns).toBe(cachedChat1B.turns);
  expect(cachedChat1A.rows[0]).toBe(cachedChat1B.rows[0]);

  const input = box.querySelector<HTMLTextAreaElement>(".dm-capsule-input");
  if (!input) throw new Error("Missing composer input");
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(input, promptText);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await vi.waitFor(() => expect(input.value).toBe(promptText));
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));

  await vi.waitFor(() => expect(box.querySelector('[aria-busy="true"]')?.textContent).toContain(promptText));
  expect(model.sources.state.getSnapshot().busy).toBe(false);
  expect(box.querySelector('[data-delivery="unknown"]')).toBeNull();
  expect(capturedSendIds).toHaveLength(1);
  const lostReqId = capturedSendIds[0] ?? "";
  expect(lostReqId).not.toBe("");

  sendGate.reject(failure("timeout", "demos/threads-send: lost response after server accept", "demos", "threads-send"));
  await vi.waitFor(() => expect(box.querySelector('[data-delivery="unknown"]')).not.toBeNull());
  expect(box.querySelector('[aria-busy="true"]')).toBeNull();
  expect(box.querySelector('[data-delivery="unknown"]')?.textContent).toContain(promptText);
  expect(box.querySelector('[data-delivery="unknown"]')?.textContent).toContain("Checking delivery…");

  serverState = "running";
  serverLive = { phase: "tool", tools: [{ callId: "call_ops", name: "subagents", status: "running", participants: ["ops"] }] };
  serverCursor = 4;
  const ev3 = makeWireMessage({
    threadId: job,
    seq: 3,
    role: "user",
    at: NOW + 100,
    requestId: lostReqId,
    blocks: [{ kind: "text", text: promptText }],
  });
  const ev4 = makeWireMessage({
    threadId: job,
    seq: 4,
    role: "bot",
    at: NOW + 200,
    blocks: [{ kind: "tool", callId: "call_ops", tool: "subagents", summary: "Check substation voltage", status: "running" }],
  });
  serverMessages = [...serverMessages, ev3, ev4];

  await model.commands.open.run({ job });
  await vi.waitFor(() => expect(box.querySelector('[data-delivery="unknown"]')).toBeNull());

  const activeRunning = model.sources.state.getSnapshot().active;
  const turnsWhileRunning = projectHomeTurns(activeRunning);
  expect(turnsWhileRunning).not.toBe(cachedTurns1A);
  expect(activeRunning?.entries?.map((e) => e.entryId)).toEqual([1, 2, 3, 4]);

  await vi.waitFor(() => expect(watches.some((w) => !w.closed)).toBe(true));
  const liveWatch = watches.findLast((w) => !w.closed);
  if (!liveWatch) throw new Error("Missing active watch channel");

  serverState = "idle";
  serverLive = undefined;
  serverCursor = 5;
  const finalReply = "Voltage is 231V; drafted handoff for Bob.";
  const ev5 = makeWireMessage({
    threadId: job,
    seq: 5,
    role: "bot",
    at: NOW + 450,
    blocks: [{ kind: "text", text: finalReply }],
  });
  serverMessages = [...serverMessages, ev5];

  await liveWatch.next({
    state: "idle",
    cursor: 5,
    messages: [ev5],
  });
  await flushMicrotasks();

  await vi.waitFor(() => expect(model.sources.state.getSnapshot().active?.state).toBe("done"));
  await vi.waitFor(() => expect(box.textContent).toContain(finalReply));
  const activeDone = model.sources.state.getSnapshot().active;
  const turnsAfterSettled = projectHomeTurns(activeDone);
  expect(turnsAfterSettled).not.toBe(turnsWhileRunning);
  expect(turnsAfterSettled.filter((t) => t.kind === "user" && t.text === promptText)).toHaveLength(2);

  window.dispatchEvent(new Event("focus"));
  await flushMicrotasks();
  expect(device.calls.some((c) => c.call.startsWith("mail-"))).toBe(false);
});

test("concurrent workflow actions coalesce to 1 wire act RPC with receipt recovery while retired team mail stays safe with zero legacy mail-* RPCs", async () => {
  await applyLanguages(["en"]);
  const workflowActCalls: ValueMap[] = [];
  const committedBoards = new Map<string, ValueMap>();
  const threadSendCalls: ValueMap[] = [];
  const committedSendIds = new Set<string>();
  let actGate: { promise: Promise<void>; resolve: () => void } | undefined = deferred<void>();
  let dropNextActResponse = false;
  let dropNextSendResponse = false;
  let sendExecutions = 0;
  let taskRevision = 1;
  const job = "dm_coalesce_1";

  const makeBoard = (messages: readonly ValueMap[]): ValueMap => ({
    city: CITY,
    me: ADA,
    coordinators: [ADA, BOB],
    primary: "demos",
    consent: true,
    agents: [{ id: "demos", name: "Demos", role: "general" }],
    tasks: [
      {
        id: "task_harbor_1",
        title: "Harbor berth clearance",
        summary: "Confirm berth 4 clearance window",
        revision: taskRevision,
        agentId: "demos",
        event: "",
        href: "/archive/b/harbor",
        stage: "review",
        status: "waiting_review",
        updatedAt: NOW,
        owner: ADA,
        roomId: "room_harbor_1",
        canReturn: false,
      },
    ],
    editorial: [],
    rooms: [
      {
        id: "room_harbor_1",
        taskId: "task_harbor_1",
        owner: ADA,
        bot: "demos",
        state: "human",
        messages: [...messages],
      },
    ],
    methods: [],
  });
  let currentMessages: ValueMap[] = [{ author: "demos", role: "agent", text: "Confirm berth 4 clearance?", at: NOW }];

  const device = start(demos, {
    me: ADA,
    city: CITY,
    roles: ["coordinator"],
    now: NOW,
    services: {
      workflow: async (call, input): Promise<ValueMap> => {
        if (call === "snapshot") return { board: makeBoard(currentMessages) };
        if (call === "receipt") {
          const reqId = String(input.requestId ?? "");
          const hit = committedBoards.get(reqId);
          return hit ? { found: true, board: hit } : { found: false };
        }
        if (call === "act") {
          workflowActCalls.push(input);
          const reqId = String(input.requestId ?? "");
          const existing = committedBoards.get(reqId);
          if (existing) return { board: existing };
          if (actGate) {
            const gate = actGate;
            actGate = undefined;
            await gate.promise;
          }
          taskRevision += 1;
          currentMessages = [...currentMessages, { author: ADA, role: "human", text: String(input.text ?? ""), at: NOW + 100 }];
          const board = makeBoard(currentMessages);
          if (reqId) committedBoards.set(reqId, board);
          if (dropNextActResponse) {
            dropNextActResponse = false;
            throw failure("timeout", "workflow/act: lost HTTP response after commit", "workflow", "act");
          }
          return { board };
        }
        return {};
      },
      demos: async (call, input): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok" };
        if (call === "bots-list") return { bots: [] };
        if (call === "bots-get") return { bot: botSummary(String(input.bot ?? "demos")), soul: "", memoriesJson: "[]", skillsJson: "[]" };
        if (call === "routines-list") return { routines: [] };
        if (call === "memory-list") return { memories: [] };
        if (call === "threads-list") return { threads: [] };
        if (call === "threads-get") {
          const sentReqId = [...committedSendIds].at(-1);
          return {
            thread: {
              threadId: job,
              botId: "demos",
              ownerDid: ADA,
              title: "Harbor ops",
              state: "idle",
              tokens: 20,
              artifactCount: 0,
              createdAt: NOW,
              updatedAt: NOW + 200,
            },
            messages: [
              makeWireMessage({ threadId: job, seq: 1, role: "user", at: NOW, blocks: [{ kind: "text", text: "Harbor ops" }] }),
              ...(sentReqId
                ? [
                    makeWireMessage({
                      threadId: job,
                      seq: 2,
                      role: "user",
                      at: NOW + 100,
                      requestId: sentReqId,
                      blocks: [{ kind: "text", text: "Run pump diagnostics" }],
                    }),
                    makeWireMessage({
                      threadId: job,
                      seq: 3,
                      role: "bot",
                      at: NOW + 200,
                      blocks: [{ kind: "text", text: "Pump diagnostics nominal." }],
                    }),
                  ]
                : []),
            ],
            cursor: sentReqId ? 3 : 1,
            hasMoreBefore: false,
            queued: [],
          } as unknown as ValueMap;
        }
        if (call === "threads-send") {
          threadSendCalls.push(input);
          const reqId = String(input.requestId ?? "");
          if (reqId && !committedSendIds.has(reqId)) {
            committedSendIds.add(reqId);
            sendExecutions += 1;
          }
          if (dropNextSendResponse) {
            dropNextSendResponse = false;
            throw failure("timeout", "demos/threads-send: lost HTTP response after commit", "demos", "threads-send");
          }
          return { threadId: job, state: "idle" };
        }
        return {};
      },
    },
  });

  onTestFinished(() => {
    actGate?.resolve();
    device.dispose();
  });

  await device.settle();
  const model = device.model<DemosModel>("demos");

  const inboxRes = await model.commands.teamInbox.run({ cityId: CITY, owner: ADA });
  expect(inboxRes).toMatchObject({ ok: true, data: { items: [] } });
  const retiredMailAction = await model.commands.teamAction.run({
    cityId: CITY,
    owner: ADA,
    action: "send",
    confirmed: true,
    to: BOB,
    kind: "ask",
    text: "Confirm berth 4 clearance?",
  });
  expect(retiredMailAction).toMatchObject({ ok: false, error: { code: "unavailable" } });
  expect(device.calls.some((c) => c.call.startsWith("mail-"))).toBe(false);

  const gateToRelease = actGate;
  const replyInput = {
    action: "reply" as const,
    id: "task_harbor_1",
    revision: 1,
    text: "Berth 4 cleared.",
    confirmed: true,
  };
  const replyA = model.commands.workDecision.run(replyInput);
  const replyB = model.commands.workDecision.run(replyInput);
  await vi.waitFor(() => expect(workflowActCalls).toHaveLength(1));
  gateToRelease?.resolve();
  const [resA, resB] = await Promise.all([replyA, replyB]);
  expect(resA.ok).toBe(true);
  expect(resB.ok).toBe(true);
  expect(workflowActCalls).toHaveLength(1);

  dropNextActResponse = true;
  const followUpInput = {
    action: "reply" as const,
    id: "task_harbor_1",
    revision: 2,
    text: "Schedule tugboat.",
    confirmed: true,
  };
  const lostAct = await model.commands.workDecision.run(followUpInput);
  expect(lostAct.ok).toBe(false);
  expect(workflowActCalls).toHaveLength(2);
  const recoveredAct = await model.commands.workDecision.run(followUpInput);
  expect(recoveredAct.ok).toBe(true);
  expect(workflowActCalls).toHaveLength(2);

  await model.commands.open.run({ job });
  dropNextSendResponse = true;
  const lostSend = await model.commands.steer.run({ job, text: "Run pump diagnostics" });
  expect(lostSend.ok).toBe(false);
  expect(sendExecutions).toBe(1);
  expect(threadSendCalls).toHaveLength(1);

  const recoveredSend = await model.commands.steer.run({ job, text: "Run pump diagnostics" });
  expect(recoveredSend.ok).toBe(true);
  expect(sendExecutions).toBe(1);
  expect(threadSendCalls).toHaveLength(1);
});
