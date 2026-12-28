import { cell, type ServiceDirectorySnapshot } from "@pol/app-kit";
import { failure, start } from "@pol/app-kit/testing";
import type { DemosThreadState } from "@pol/contract/svc/demos";
import type { ValueMap } from "@pol/zu";
import { describe, expect, test, vi } from "vitest";
import * as demosApp from "../src/index.ts";
import type { DemosModel } from "../src/model.ts";
import type { RemoteThreadSubscribeSnapshot, WireMessageLike } from "../src/remote.ts";
import { needsRemoteHydration } from "../src/storage.ts";
import type { DemosCtx } from "../src/studio.ts";
import { makeWireMessage } from "./test-entries.ts";

const CITY = "did:zu:city";
const CITY_B = "did:zu:city-b";
const ADA = "did:zu:ada";
const BOB = "did:zu:bob";
const NOW = Date.UTC(2026, 5, 15, 10, 0, 0);

function seedCoordinator(device: ReturnType<typeof start>): void {
  device.seed(CITY, {
    type: "city/role",
    key: `coord-${ADA}`,
    to: CITY,
    at: NOW - 10_000,
    body: { who: ADA, kind: "coordinator", ok: true },
  });
}

function botSummary(botId: string, ownerDid: string, updatedAt: number, extra: Record<string, unknown> = {}): ValueMap {
  return {
    botId,
    ownerDid,
    agentDid: "did:zu:agent",
    memoryCount: 0,
    routineCount: 0,
    skillCount: 0,
    unread: 0,
    updatedAt,
    ...extra,
  };
}

function botGetReply(botId: string, ownerDid: string, updatedAt: number, extra: Record<string, unknown> = {}): ValueMap {
  return {
    bot: botSummary(botId, ownerDid, updatedAt, extra),
    soul: "",
    memoriesJson: "[]",
    skillsJson: "[]",
  };
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 8; i++) await Promise.resolve();
}

describe("demos communication reliability and stream recovery", () => {
  test("offline before send performs zero remote calls, leaves zero pending local receipts, and distinguishes unsent offline errors from lost receipts", async () => {
    let remoteSends = 0;
    let dropSayResponse = false;
    let blockGetReconcile = false;
    const existingJob = "dm_existing_1";

    const device = start(demosApp, {
      me: ADA,
      city: CITY,
      roles: ["coordinator"],
      now: NOW,
      services: {
        demos: async (call, input): Promise<ValueMap> => {
          if (call === "settings-get") return { key: "ok" };
          if (call === "bots-list") return { bots: [] };
          if (call === "bots-get") return botGetReply(String(input.bot ?? "demos"), ADA, NOW);
          if (call === "routines-list") return { routines: [] };
          if (call === "memory-list") return { memories: [] };
          if (call === "threads-list") {
            return {
              threads: [
                {
                  threadId: existingJob,
                  botId: "demos",
                  ownerDid: ADA,
                  title: "Initial venue checklist",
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
            if (blockGetReconcile) throw failure("timeout", "demos/threads-get: timed out", "demos", "threads-get");
            const id = String(input.threadId);
            return {
              thread: {
                threadId: id,
                botId: "demos",
                ownerDid: ADA,
                title: "Initial venue checklist",
                state: "idle",
                tokens: 20,
                artifactCount: 0,
                createdAt: NOW - 2_000,
                updatedAt: NOW - 1_000,
              },
              messages: [
                makeWireMessage({
                  threadId: id,
                  seq: 1,
                  role: "user",
                  at: NOW - 2_000,
                  blocks: [{ kind: "text", text: "Initial venue checklist" }],
                }),
                makeWireMessage({
                  threadId: id,
                  seq: 2,
                  role: "bot",
                  at: NOW - 1_000,
                  blocks: [{ kind: "text", text: "Venue checklist ready." }],
                }),
              ],
              cursor: 2,
              hasMoreBefore: false,
              queued: [],
            } as unknown as ValueMap;
          }
          if (call === "threads-send") {
            remoteSends += 1;
            if (dropSayResponse) throw failure("timeout", "demos/threads-send: timed out", "demos", "threads-send");
            return { threadId: String(input.threadId ?? "dm_new_1"), state: "running" };
          }
          return {};
        },
      },
    });
    seedCoordinator(device);

    try {
      await device.settle();
      const model = device.model<DemosModel>("demos");
      await model.commands.open.run({ job: existingJob });
      await vi.waitFor(() => expect(model.sources.state.getSnapshot().active?.job).toBe(existingJob));

      device.online(false);

      const unsentStart = await model.commands.dispatch.run({ ask: "Check solar battery logs", bot: "demos" });
      const unsentSteer = await model.commands.steer.run({ job: existingJob, text: "Add inverter telemetry" });

      expect(remoteSends).toBe(0);
      expect(unsentStart.ok).toBe(false);
      expect(unsentSteer.ok).toBe(false);
      if (unsentStart.ok || unsentSteer.ok) throw new Error("Expected offline failures");
      expect(unsentStart.error.code).toBe("offline");
      expect(unsentSteer.error.code).toBe("offline");
      expect(await device.ctx.data.read("demos/local-receipts")).toHaveLength(0);

      device.online(true);
      dropSayResponse = true;
      blockGetReconcile = true;
      const lostReceipt = await model.commands.steer.run({ job: existingJob, text: "Add inverter telemetry" });
      expect(remoteSends).toBe(1);
      expect(lostReceipt.ok).toBe(false);
      if (lostReceipt.ok) throw new Error("Expected lost receipt error while threads-get is unreachable");
      expect(lostReceipt.error.code).not.toBe(unsentSteer.error.code);
    } finally {
      device.dispose();
    }
  });

  test("lost response on follow-up threads-send reconciles across retry and page reconnect without duplicating the turn or stranding connection in offline", async () => {
    const job = "dm_say_reconcile_1";
    const seenRequestIds: string[] = [];
    let turn2Executions = 0;
    let turn2Committed = false;
    let dropFirstSayResponse = true;
    let failNextStateCheck = false;

    const demosService = async (call: string, input: ValueMap): Promise<ValueMap> => {
      if (call === "settings-get") {
        if (failNextStateCheck) {
          failNextStateCheck = false;
          throw failure("offline", "demos/settings-get: transient disconnect", "demos", "settings-get");
        }
        return { key: "ok" };
      }
      if (call === "bots-list") {
        return {
          bots: [
            botSummary("demos", ADA, turn2Committed ? NOW + 2_000 : NOW, {
              homeThreadId: job,
              homeState: "idle",
            }),
          ],
        };
      }
      if (call === "bots-get") {
        return botGetReply(String(input.bot ?? "demos"), ADA, turn2Committed ? NOW + 2_000 : NOW, {
          homeThreadId: job,
          homeState: "idle",
        });
      }
      if (call === "routines-list") return { routines: [] };
      if (call === "memory-list") return { memories: [] };
      if (call === "threads-send") {
        if (!input.threadId) {
          return { threadId: job, state: "idle" };
        }
        const reqId = typeof input.requestId === "string" && input.requestId.trim() ? input.requestId.trim() : undefined;
        if (!reqId || !seenRequestIds.includes(reqId)) {
          if (reqId) seenRequestIds.push(reqId);
          turn2Executions += 1;
          turn2Committed = true;
        }
        if (dropFirstSayResponse) {
          dropFirstSayResponse = false;
          throw failure("timeout", "demos/threads-send: lost HTTP response", "demos", "threads-send");
        }
        return { threadId: job, state: "idle" };
      }
      if (call === "threads-list") {
        return {
          threads: [
            {
              threadId: job,
              botId: "demos",
              ownerDid: ADA,
              title: "Draft power audit",
              state: "idle",
              tokens: turn2Committed ? 90 : 40,
              artifactCount: 0,
              createdAt: NOW,
              updatedAt: turn2Committed ? NOW + 2_000 : NOW,
            },
          ],
        };
      }
      if (call === "threads-get") {
        const baseMessages: WireMessageLike[] = [
          makeWireMessage({ threadId: job, seq: 1, role: "user", at: NOW, blocks: [{ kind: "text", text: "Draft power audit" }] }),
          makeWireMessage({
            threadId: job,
            seq: 2,
            role: "bot",
            at: NOW + 500,
            blocks: [{ kind: "text", text: "Turn 1 audit complete." }],
          }),
        ];
        const turn2Messages: WireMessageLike[] = [];
        for (let i = 0; i < turn2Executions; i += 1) {
          const baseSeq = 3 + i * 2;
          const reqId = seenRequestIds[i];
          turn2Messages.push(
            makeWireMessage({
              threadId: job,
              seq: baseSeq,
              role: "user",
              at: NOW + 1_000 + i * 500,
              ...(reqId ? { requestId: reqId } : {}),
              blocks: [{ kind: "text", text: "Include backup generator fuel" }],
            }),
            makeWireMessage({
              threadId: job,
              seq: baseSeq + 1,
              role: "bot",
              at: NOW + 1_200 + i * 500,
              blocks: [{ kind: "text", text: "Backup generator fuel included." }],
            }),
          );
        }
        const allMessages = [...baseMessages, ...turn2Messages];
        const afterSeq = Number(input.afterSeq ?? 0);
        return {
          thread: {
            threadId: job,
            botId: "demos",
            ownerDid: ADA,
            title: "Draft power audit",
            state: "idle",
            tokens: 40 + turn2Executions * 50,
            artifactCount: 0,
            createdAt: NOW,
            updatedAt: turn2Committed ? NOW + 2_000 : NOW,
          },
          messages: allMessages.filter((m) => Number(m.seq) > afterSeq),
          cursor: Number(allMessages.at(-1)?.eventSeq ?? 0),
          hasMoreBefore: false,
          queued: [],
        } as unknown as ValueMap;
      }
      return {};
    };

    const device1 = start(demosApp, {
      me: ADA,
      city: CITY,
      roles: ["coordinator"],
      now: NOW,
      services: { demos: demosService },
    });
    seedCoordinator(device1);

    try {
      await device1.settle();
      const model1 = device1.model<DemosModel>("demos");
      const started = await model1.commands.dispatch.run({ ask: "Draft power audit", bot: "demos" });
      expect(started.ok).toBe(true);
      await vi.waitFor(() => expect(model1.sources.state.getSnapshot().active?.text).toBe("Turn 1 audit complete."));

      await model1.commands.steer.run({ job, text: "Include backup generator fuel" });
      const retried = await model1.commands.steer.run({ job, text: "Include backup generator fuel" });
      expect(retried.ok).toBe(true);
      expect(turn2Executions).toBe(1);

      const savedLocal = new Map(device1.kept);
      device1.dispose();

      failNextStateCheck = true;
      const device2 = start(demosApp, {
        me: ADA,
        city: CITY,
        roles: ["coordinator"],
        now: NOW + 3_000,
        services: { demos: demosService },
      });
      seedCoordinator(device2);
      for (const [compositeKey, value] of savedLocal) {
        const sep = compositeKey.indexOf("\u0000");
        if (sep > 0) {
          await device2.ctx.data.write(compositeKey.slice(0, sep), compositeKey.slice(sep + 1), value);
        }
      }
      try {
        await device2.settle();
        const model2 = device2.model<DemosModel>("demos");
        model2.wake();
        await vi.waitFor(() => expect(model2.sources.state.getSnapshot().connection).toBe("ready"));
        await vi.waitFor(() => expect(model2.sources.state.getSnapshot().active?.text).toBe("Backup generator fuel included."));

        const snap = model2.sources.state.getSnapshot();
        expect(snap.mode).toBe("agent");
        expect(snap.error).toBeUndefined();
        expect(turn2Executions).toBe(1);
        const followUps = (snap.active?.entries ?? []).filter(
          (ev) =>
            ev.kind === "user" &&
            (ev.text?.includes("Include backup generator fuel") || ev.data?.includes("Include backup generator fuel")),
        );
        expect(followUps).toHaveLength(1);
      } finally {
        device2.dispose();
      }
    } finally {
      device1.dispose();
    }
  });

  test("taskSubscriptions recovers across duplicate, out-of-order, gapped event sequences, and mid-stream SSE disconnect without failing with unavailable conversation", async () => {
    const job = "dm_stream_gap_1";
    const deliverable = {
      id: "rep-gap",
      kind: "report" as const,
      title: "Water Quality Report",
      summary: "Verified readings",
      createdAt: NOW + 500,
      blobs: [],
      body: JSON.stringify({ markdown: "All reservoir readings within target bounds." }),
    };
    const msg1 = makeWireMessage({
      threadId: job,
      seq: 1,
      role: "user",
      at: NOW,
      blocks: [{ kind: "text", text: "Check reservoir sensors" }],
    });
    const msg2 = makeWireMessage({
      threadId: job,
      seq: 2,
      role: "bot",
      at: NOW + 100,
      blocks: [{ kind: "tool", callId: "c_sensors", tool: "read_file", status: "done" }],
    });
    const msg5 = makeWireMessage({
      threadId: job,
      seq: 5,
      role: "bot",
      at: NOW + 500,
      blocks: [
        {
          kind: "artifact",
          artifactId: deliverable.id,
          name: deliverable.title,
          version: 1,
          mime: "application/json",
          artifactKind: deliverable.kind,
          description: deliverable.summary,
          sizeBytes: deliverable.body.length,
        },
      ],
    });
    const msg6 = makeWireMessage({
      threadId: job,
      seq: 6,
      role: "bot",
      at: NOW + 600,
      blocks: [{ kind: "text", text: "Recovered across sequence gap." }],
    });
    const fullMessages = [msg1, msg2, msg5, msg6];
    let watchConnections = 0;

    const toSub = (state: DemosThreadState, messages: readonly WireMessageLike[], cursor: number): RemoteThreadSubscribeSnapshot => ({
      threadId: job,
      state,
      cursor,
      messages,
      events: [],
      thread: {
        threadId: job,
        botId: "demos",
        ownerDid: ADA,
        title: "Check reservoir sensors",
        state,
        tokens: state === "idle" ? 45 : 15,
        artifactCount: state === "idle" ? 1 : 0,
        createdAt: NOW,
        updatedAt: NOW + 600,
      },
    });

    const customApp = {
      ...demosApp,
      apply(ctx: DemosCtx) {
        const baseAgent = ctx["svc.demos"];
        const wrappedCtx: DemosCtx = {
          ...ctx,
          ...(baseAgent
            ? {
                "svc.demos": {
                  ...baseAgent,
                  watch(...args) {
                    if (args[0] !== "threads-subscribe") throw new Error(`Unexpected watch call ${args[0]}`);
                    const [, input, onUpdate, onEnd] = args;
                    const push = async (snap: RemoteThreadSubscribeSnapshot) => {
                      (onUpdate as (v: RemoteThreadSubscribeSnapshot) => void | Promise<void>)(snap);
                      await flushMicrotasks();
                    };
                    watchConnections += 1;
                    const connIndex = watchConnections;
                    let cancelled = false;
                    const after = Number(input.afterEventSeq ?? input.afterSeq ?? 0);
                    queueMicrotask(async () => {
                      if (cancelled) return;
                      if (connIndex === 1) {
                        await push(toSub("running", [msg2, msg1, msg2], 2));
                        if (!cancelled) onEnd(failure("offline", "SSE stream dropped mid-run", "demos", "threads-subscribe"));
                        return;
                      }
                      if (connIndex === 2) {
                        await push(toSub("idle", [msg2, msg6, msg5], 6));
                        if (!cancelled) onEnd();
                        return;
                      }
                      await push(
                        toSub(
                          "idle",
                          fullMessages.filter((m) => Number(m.seq) > after),
                          6,
                        ),
                      );
                      if (!cancelled) onEnd();
                    });
                    return () => {
                      cancelled = true;
                    };
                  },
                },
              }
            : {}),
        };
        demosApp.apply(wrappedCtx);
      },
    };

    const device = start(customApp, {
      me: ADA,
      city: CITY,
      roles: ["coordinator"],
      now: NOW,
      services: {
        demos: async (call, input): Promise<ValueMap> => {
          if (call === "settings-get") return { key: "ok" };
          if (call === "threads-list") return { threads: [] };
          if (call === "bots-list") return { bots: [] };
          if (call === "bots-get") return botGetReply(String(input.bot ?? "demos"), ADA, NOW);
          if (call === "routines-list") return { routines: [] };
          if (call === "memory-list") return { memories: [] };
          if (call === "threads-send") return { threadId: job, state: "running" };
          if (call === "threads-get") {
            const afterSeq = Number(input.afterSeq ?? 0);
            return {
              thread: {
                threadId: job,
                botId: "demos",
                ownerDid: ADA,
                title: "Check reservoir sensors",
                state: "idle",
                tokens: 45,
                artifactCount: 1,
                createdAt: NOW,
                updatedAt: NOW + 600,
              },
              messages: fullMessages.filter((m) => Number(m.seq) > afterSeq),
              cursor: 6,
              hasMoreBefore: false,
              queued: [],
              deliverables: [deliverable],
            } as unknown as ValueMap;
          }
          return {};
        },
      },
    });
    seedCoordinator(device);

    try {
      await device.settle();
      const model = device.model<DemosModel>("demos");
      const dispatched = await model.commands.dispatch.run({ ask: "Check reservoir sensors", bot: "demos" });
      expect(dispatched.ok).toBe(true);

      await vi.waitFor(() => expect(model.sources.state.getSnapshot().active?.state).toBe("done"));
      await vi.waitFor(() => expect(model.sources.state.getSnapshot().active?.deliverables).toHaveLength(1));
      const snap = model.sources.state.getSnapshot();
      expect(snap.error).toBeUndefined();
      expect(snap.active?.text).toBe("Recovered across sequence gap.");
      expect(snap.active?.entries?.map((e) => e.entryId)).toEqual([1, 2, 5, 6]);
    } finally {
      device.dispose();
    }
  });

  test("storage quota failure on ctx.data.write during dispatch and steer degrades safely without crashing or double-submitting", async () => {
    const job = "dm_quota_1";
    let startCalls = 0;
    let sayCalls = 0;
    let failWrites = false;

    const customApp = {
      ...demosApp,
      apply(ctx: DemosCtx) {
        const wrappedCtx: DemosCtx = {
          ...ctx,
          data: {
            ...ctx.data,
            async write(type, key, value) {
              if (failWrites) {
                const quotaErr = new Error("QuotaExceededError");
                quotaErr.name = "QuotaExceededError";
                throw quotaErr;
              }
              return ctx.data.write(type, key, value);
            },
          },
        };
        demosApp.apply(wrappedCtx);
      },
    };

    const device = start(customApp, {
      me: ADA,
      city: CITY,
      roles: ["coordinator"],
      now: NOW,
      services: {
        demos: async (call, input): Promise<ValueMap> => {
          if (call === "settings-get") return { key: "ok" };
          if (call === "threads-list") return { threads: [] };
          if (call === "bots-list") return { bots: [] };
          if (call === "bots-get") return botGetReply(String(input.bot ?? "demos"), ADA, NOW);
          if (call === "routines-list") return { routines: [] };
          if (call === "memory-list") return { memories: [] };
          if (call === "threads-send") {
            if (!input.threadId) {
              startCalls += 1;
              return { threadId: job, state: "idle" };
            }
            sayCalls += 1;
            return { threadId: job, state: "idle" };
          }
          if (call === "threads-get") {
            const afterSeq = Number(input.afterSeq ?? 0);
            const messages: WireMessageLike[] = [
              makeWireMessage({
                threadId: job,
                seq: 1,
                role: "user",
                at: NOW,
                blocks: [{ kind: "text", text: "Send despite full local disk" }],
              }),
              makeWireMessage({ threadId: job, seq: 2, role: "bot", at: NOW + 100, blocks: [{ kind: "text", text: "First turn done." }] }),
              ...(sayCalls > 0
                ? [
                    makeWireMessage({
                      threadId: job,
                      seq: 3,
                      role: "user",
                      at: NOW + 200,
                      blocks: [{ kind: "text", text: "Follow up despite full local disk" }],
                    }),
                    makeWireMessage({
                      threadId: job,
                      seq: 4,
                      role: "bot",
                      at: NOW + 300,
                      blocks: [{ kind: "text", text: "Second turn done." }],
                    }),
                  ]
                : []),
            ];
            return {
              thread: {
                threadId: job,
                botId: "demos",
                ownerDid: ADA,
                title: "Send despite full local disk",
                state: "idle",
                tokens: sayCalls > 0 ? 40 : 20,
                artifactCount: 0,
                createdAt: NOW,
                updatedAt: sayCalls > 0 ? NOW + 300 : NOW + 100,
              },
              messages: messages.filter((m) => Number(m.seq) > afterSeq),
              cursor: Number(messages.at(-1)?.eventSeq ?? 0),
              hasMoreBefore: false,
              queued: [],
            } as unknown as ValueMap;
          }
          return {};
        },
      },
    });
    seedCoordinator(device);

    try {
      await device.settle();
      const model = device.model<DemosModel>("demos");

      failWrites = true;
      const first = await model.commands.dispatch.run({ ask: "Send despite full local disk", bot: "demos" });
      expect(first.ok).toBe(true);
      expect(startCalls).toBe(1);
      await vi.waitFor(() => expect(model.sources.state.getSnapshot().active?.text).toBe("First turn done."));

      const second = await model.commands.steer.run({ job, text: "Follow up despite full local disk" });
      expect(second.ok).toBe(true);
      expect(sayCalls).toBe(1);
      await vi.waitFor(() => expect(model.sources.state.getSnapshot().active?.text).toBe("Second turn done."));
      expect(model.sources.state.getSnapshot().error).toBeUndefined();
    } finally {
      device.dispose();
    }
  });

  test("normalizes mid-flight sending to unknown on page reload, settles via threads-list/threads-get with 1 job, and reloading after lost send response never opens a second job", async () => {
    const acceptedReceipts = new Map<string, { readonly kind: "start" | "say"; readonly threadId: string; readonly seq: number }>();
    let jobsCreated = 0;
    let turn2Executions = 0;
    let threadGetLookups = 0;
    let holdStartWire = true;
    let markStartCommitted: (() => void) | undefined;
    const startCommitted = new Promise<void>((resolve) => {
      markStartCommitted = resolve;
    });
    let releaseStartWire: (() => void) | undefined;
    let dropSayResponse = false;
    const createdJob = "dm_reload_send_1";

    const demosService = async (call: string, input: ValueMap): Promise<ValueMap> => {
      if (call === "settings-get") return { key: "ok" };
      if (call === "bots-list") {
        return jobsCreated > 0
          ? {
              bots: [
                botSummary("demos", ADA, turn2Executions > 0 ? NOW + 2_000 : NOW + 500, {
                  homeThreadId: createdJob,
                  homeState: "idle",
                }),
              ],
            }
          : { bots: [] };
      }
      if (call === "bots-get") {
        return botGetReply(String(input.bot ?? "demos"), ADA, turn2Executions > 0 ? NOW + 2_000 : NOW + 500, {
          ...(jobsCreated > 0 ? { homeThreadId: createdJob, homeState: "idle" } : {}),
        });
      }
      if (call === "routines-list") return { routines: [] };
      if (call === "memory-list") return { memories: [] };
      if (call === "threads-send") {
        const reqId = String(input.requestId ?? "");
        if (!input.threadId) {
          if (!acceptedReceipts.has(reqId)) {
            jobsCreated += 1;
            acceptedReceipts.set(reqId, { kind: "start", threadId: createdJob, seq: 1 });
          }
          if (holdStartWire) {
            markStartCommitted?.();
            await new Promise<void>((resolve) => {
              releaseStartWire = resolve;
            });
          }
          return { threadId: createdJob, state: "idle" };
        }
        if (!acceptedReceipts.has(reqId)) {
          turn2Executions += 1;
          acceptedReceipts.set(reqId, { kind: "say", threadId: createdJob, seq: 3 });
        }
        if (dropSayResponse) {
          dropSayResponse = false;
          throw failure("timeout", "demos/threads-send: lost response after turn-2 accepted", "demos", "threads-send");
        }
        return { threadId: createdJob, state: "idle" };
      }
      if (call === "threads-list") {
        return {
          threads:
            jobsCreated > 0
              ? [
                  {
                    threadId: createdJob,
                    botId: "demos",
                    ownerDid: ADA,
                    title: "Audit backup inverter",
                    state: "idle",
                    tokens: turn2Executions > 0 ? 80 : 40,
                    artifactCount: 0,
                    createdAt: NOW,
                    updatedAt: turn2Executions > 0 ? NOW + 2_000 : NOW + 500,
                  },
                ]
              : [],
        };
      }
      if (call === "threads-get") {
        threadGetLookups += 1;
        const afterSeq = Number(input.afterSeq ?? 0);
        const startReqId = [...acceptedReceipts.entries()].find(([, v]) => v.kind === "start")?.[0] ?? "";
        const sayReqId = [...acceptedReceipts.entries()].find(([, v]) => v.kind === "say")?.[0] ?? "";
        const messages: WireMessageLike[] = [
          makeWireMessage({
            threadId: createdJob,
            seq: 1,
            role: "user",
            at: NOW,
            requestId: startReqId,
            blocks: [{ kind: "text", text: "Audit backup inverter" }],
          }),
          makeWireMessage({
            threadId: createdJob,
            seq: 2,
            role: "bot",
            at: NOW + 500,
            blocks: [{ kind: "text", text: "Turn 1 inverter audit ready." }],
          }),
          ...(turn2Executions > 0
            ? [
                makeWireMessage({
                  threadId: createdJob,
                  seq: 3,
                  role: "user",
                  at: NOW + 1_500,
                  requestId: sayReqId,
                  blocks: [{ kind: "text", text: "Append load-shedding thresholds" }],
                }),
                makeWireMessage({
                  threadId: createdJob,
                  seq: 4,
                  role: "bot",
                  at: NOW + 2_000,
                  blocks: [{ kind: "text", text: "Load-shedding thresholds appended." }],
                }),
              ]
            : []),
        ];
        return {
          thread: {
            threadId: createdJob,
            botId: "demos",
            ownerDid: ADA,
            title: "Audit backup inverter",
            state: "idle",
            tokens: turn2Executions > 0 ? 80 : 40,
            artifactCount: 0,
            createdAt: NOW,
            updatedAt: turn2Executions > 0 ? NOW + 2_000 : NOW + 500,
          },
          messages: messages.filter((m) => Number(m.seq) > afterSeq),
          cursor: Number(messages.at(-1)?.eventSeq ?? 0),
          hasMoreBefore: false,
          queued: [],
        } as unknown as ValueMap;
      }
      return {};
    };

    const bootPage = async (seedKept?: ReadonlyMap<string, ValueMap>, at = NOW) => {
      const seedEntries = seedKept ? [...seedKept.entries()] : [];
      const seededApp = {
        ...demosApp,
        apply(ctx: DemosCtx) {
          const initWrites =
            seedEntries.length > 0
              ? Promise.all(
                  seedEntries.map(([compositeKey, value]) => {
                    const sep = compositeKey.indexOf("\u0000");
                    return sep > 0 ? ctx.data.write(compositeKey.slice(0, sep), compositeKey.slice(sep + 1), value) : Promise.resolve();
                  }),
                )
              : Promise.resolve();
          const wrappedCtx: DemosCtx = {
            ...ctx,
            data: {
              async read(type) {
                await initWrites;
                return ctx.data.read(type);
              },
              async write(type, key, value) {
                await initWrites;
                return ctx.data.write(type, key, value);
              },
              async remove(type, key) {
                await initWrites;
                return ctx.data.remove(type, key);
              },
            },
          };
          demosApp.apply(wrappedCtx);
        },
      };
      const dev = start(seededApp, {
        me: ADA,
        city: CITY,
        roles: ["coordinator"],
        now: at,
        services: { demos: demosService },
      });
      seedCoordinator(dev);
      await dev.settle();
      return { dev, model: dev.model<DemosModel>("demos") };
    };

    const page1 = await bootPage();
    try {
      await vi.waitFor(() => expect(page1.model.sources.state.getSnapshot().connection).toBe("ready"));
      const inFlightStart = page1.model.commands.dispatch.run({ ask: "Audit backup inverter", bot: "demos" });
      await startCommitted;

      const persistedDuringSend = await page1.dev.ctx.data.read("demos/local-receipts");
      expect(persistedDuringSend.some((r) => r.value.operation === "demos.send" && r.value.delivery === "sending")).toBe(true);
      const journalAfterMidSend = new Map(page1.dev.kept);

      holdStartWire = false;
      page1.dev.dispose();
      releaseStartWire?.();
      await inFlightStart.catch(() => undefined);

      const page2 = await bootPage(journalAfterMidSend, NOW + 1_000);
      try {
        await vi.waitFor(() => expect(page2.model.sources.state.getSnapshot().active?.text).toBe("Turn 1 inverter audit ready."));
        const normalizedRows = await page2.dev.ctx.data.read("demos/local-receipts");
        expect(normalizedRows.some((r) => r.value.operation === "demos.send" && r.value.delivery === "accepted")).toBe(true);
        expect(threadGetLookups).toBeGreaterThanOrEqual(1);
        expect(jobsCreated).toBe(1);

        dropSayResponse = true;
        const lostSay = await page2.model.commands.steer.run({ job: createdJob, text: "Append load-shedding thresholds" });
        expect(lostSay.ok).toBe(false);
        expect(turn2Executions).toBe(1);
        const persistedUnknownSay = await page2.dev.ctx.data.read("demos/local-receipts");
        expect(persistedUnknownSay.some((r) => r.value.operation === "demos.send" && r.value.delivery === "unknown")).toBe(true);

        const journalBeforeTurn2Reload = new Map(page2.dev.kept);
        page2.dev.dispose();

        const page3 = await bootPage(journalBeforeTurn2Reload, NOW + 3_000);
        try {
          await vi.waitFor(() => expect(page3.model.sources.state.getSnapshot().active?.text).toBe("Load-shedding thresholds appended."));
          const snap3 = page3.model.sources.state.getSnapshot();
          expect(jobsCreated).toBe(1);
          expect(turn2Executions).toBe(1);
          expect(snap3.tasks).toHaveLength(1);
          expect(snap3.pendingSubmissions?.filter((s) => s.delivery === "unknown") ?? []).toHaveLength(0);
          const userTurns = (snap3.active?.entries ?? []).filter((e) => e.kind === "user");
          expect(userTurns).toHaveLength(2);
        } finally {
          page3.dev.dispose();
        }
      } finally {
        page2.dev.dispose();
      }
    } finally {
      releaseStartWire?.();
      page1.dev.dispose();
    }
  });

  test("waking after sleep resumes active stream and reconciles unknown outbox entries, while two identical messages with distinct requestIds execute 2 distinct turns", async () => {
    const job = "dm_wake_and_dup_1";
    const directory = cell<ServiceDirectorySnapshot>({
      phase: "ready",
      directoryMode: "authenticated",
      authState: "authenticated",
      did: ADA,
      city: CITY,
      ownerEpoch: 1,
      credentialGeneration: 1,
      services: ["demos"],
      active: { demos: "city" },
      updatedAt: NOW,
    });

    const seenSayIds: string[] = [];
    let jobStarted = false;
    let dropNextSay = true;
    let streamFinished = false;
    const watchSessions: {
      onUpdate: (snap: RemoteThreadSubscribeSnapshot) => Promise<void>;
      onEnd: (error?: Error) => void;
    }[] = [];

    const buildMessages = (): WireMessageLike[] => {
      const msgs: WireMessageLike[] = [
        makeWireMessage({ threadId: job, seq: 1, role: "user", at: NOW, blocks: [{ kind: "text", text: "Monitor substation" }] }),
      ];
      let seq = 2;
      if (streamFinished) {
        msgs.push(
          makeWireMessage({
            threadId: job,
            seq: seq++,
            role: "bot",
            at: NOW + 300,
            blocks: [{ kind: "text", text: "Turn 1 complete." }],
          }),
        );
      }
      for (const [i, reqId] of seenSayIds.entries()) {
        msgs.push(
          makeWireMessage({
            threadId: job,
            seq: seq++,
            role: "user",
            at: NOW + 500 + i * 200,
            requestId: reqId,
            blocks: [{ kind: "text", text: "Run health check again" }],
          }),
          makeWireMessage({
            threadId: job,
            seq: seq++,
            role: "bot",
            at: NOW + 600 + i * 200,
            blocks: [{ kind: "text", text: `Completed ${2 + i} turns.` }],
          }),
        );
      }
      return msgs;
    };

    const customApp = {
      ...demosApp,
      apply(ctx: DemosCtx) {
        ctx.provide("domain.services", directory);
        const baseAgent = ctx["svc.demos"];
        const wrappedCtx: DemosCtx = {
          ...ctx,
          ...(baseAgent
            ? {
                "svc.demos": {
                  ...baseAgent,
                  watch(_call, _input, onUpdate, onEnd) {
                    const session = {
                      onUpdate: async (snap: RemoteThreadSubscribeSnapshot) => {
                        (onUpdate as (v: RemoteThreadSubscribeSnapshot) => void | Promise<void>)(snap);
                        await flushMicrotasks();
                      },
                      onEnd,
                    };
                    watchSessions.push(session);
                    queueMicrotask(async () => {
                      const messages = buildMessages();
                      const state: DemosThreadState = streamFinished ? "idle" : "running";
                      const cursor = Number(messages.at(-1)?.eventSeq ?? 0);
                      await session.onUpdate({
                        threadId: job,
                        state,
                        cursor,
                        messages,
                        events: [],
                        thread: {
                          threadId: job,
                          botId: "demos",
                          ownerDid: ADA,
                          title: "Monitor substation",
                          state,
                          tokens: 60,
                          artifactCount: 0,
                          createdAt: NOW,
                          updatedAt: NOW + 1_000,
                        },
                      });
                      if (streamFinished) session.onEnd();
                    });
                    return () => {};
                  },
                },
              }
            : {}),
        };
        demosApp.apply(wrappedCtx);
      },
    };

    const device = start(customApp, {
      me: ADA,
      city: CITY,
      roles: ["coordinator"],
      now: NOW,
      services: {
        demos: async (call, input): Promise<ValueMap> => {
          if (call === "settings-get") return { key: "ok" };
          if (call === "bots-list") return { bots: [] };
          if (call === "bots-get") return botGetReply(String(input.bot ?? "demos"), ADA, NOW);
          if (call === "routines-list") return { routines: [] };
          if (call === "memory-list") return { memories: [] };
          if (call === "threads-list") {
            return {
              threads: jobStarted
                ? [
                    {
                      threadId: job,
                      botId: "demos",
                      ownerDid: ADA,
                      title: "Monitor substation",
                      state: streamFinished ? "idle" : "running",
                      tokens: 60,
                      artifactCount: 0,
                      createdAt: NOW,
                      updatedAt: NOW + 1_000,
                    },
                  ]
                : [],
            };
          }
          if (call === "threads-send") {
            if (!input.threadId) {
              jobStarted = true;
              return { threadId: job, state: "running" };
            }
            const reqId = String(input.requestId ?? "");
            if (!seenSayIds.includes(reqId)) seenSayIds.push(reqId);
            if (dropNextSay) {
              dropNextSay = false;
              throw failure("timeout", "demos/threads-send: dropped before sleep", "demos", "threads-send");
            }
            return { threadId: job, state: "idle" };
          }
          if (call === "threads-get") {
            const afterSeq = Number(input.afterSeq ?? 0);
            const msgs = buildMessages();
            return {
              thread: {
                threadId: job,
                botId: "demos",
                ownerDid: ADA,
                title: "Monitor substation",
                state: streamFinished ? "idle" : "running",
                tokens: 60,
                artifactCount: 0,
                createdAt: NOW,
                updatedAt: NOW + 1_000,
              },
              messages: msgs.filter((m) => Number(m.seq) > afterSeq),
              cursor: Number(msgs.at(-1)?.eventSeq ?? 0),
              hasMoreBefore: false,
              queued: [],
            } as unknown as ValueMap;
          }
          return {};
        },
      },
    });
    seedCoordinator(device);

    try {
      await device.settle();
      const model = device.model<DemosModel>("demos");
      await vi.waitFor(() => expect(model.sources.state.getSnapshot().connection).toBe("ready"));

      const started = await model.commands.dispatch.run({ ask: "Monitor substation", bot: "demos" });
      expect(started.ok).toBe(true);
      await vi.waitFor(() => expect(watchSessions.length).toBeGreaterThanOrEqual(1));
      await vi.waitFor(() => expect(model.sources.state.getSnapshot().active?.entries).toHaveLength(1));

      const lostBeforeSleep = await model.commands.steer.run({ job, text: "Run health check again" });
      expect(lostBeforeSleep.ok).toBe(false);
      expect(seenSayIds).toHaveLength(1);
      expect(model.sources.state.getSnapshot().pendingSubmissions?.some((s) => s.delivery === "unknown")).toBe(true);

      directory.set({
        ...directory.getSnapshot(),
        phase: "offline",
        active: {},
        updatedAt: NOW + 500,
      });
      watchSessions[0]?.onEnd(failure("offline", "sleep disconnect", "demos", "threads-subscribe"));

      streamFinished = true;
      directory.set({
        ...directory.getSnapshot(),
        phase: "ready",
        active: { demos: "city" },
        updatedAt: NOW + 20_000,
      });

      await vi.waitFor(() => expect(model.sources.state.getSnapshot().active?.state).toBe("done"));
      await vi.waitFor(() =>
        expect(model.sources.state.getSnapshot().pendingSubmissions?.filter((s) => s.delivery === "unknown") ?? []).toHaveLength(0),
      );
      expect(seenSayIds).toHaveLength(1);

      const secondIdentical = await model.commands.steer.run({ job, text: "Run health check again" });
      expect(secondIdentical.ok).toBe(true);
      expect(seenSayIds).toHaveLength(2);
      expect(seenSayIds[0]).not.toBe(seenSayIds[1]);

      await vi.waitFor(() => expect(model.sources.state.getSnapshot().active?.text).toBe("Completed 3 turns."));
      const repeatedUserTurns = (model.sources.state.getSnapshot().active?.entries ?? []).filter(
        (ev) => ev.kind === "user" && (ev.text?.includes("Run health check again") || ev.data?.includes("Run health check again")),
      );
      expect(repeatedUserTurns).toHaveLength(2);
    } finally {
      device.dispose();
    }
  });

  test("fences late RPC and stream responses across Bot, account, and city switches, preserves unsaved unknown entry on quota error, and reconciles via threads-list/threads-get", async () => {
    let releaseLateAdaGet: ((val: ValueMap) => void) | undefined;
    let pushLateWatchFrame: ((snap: RemoteThreadSubscribeSnapshot) => void | Promise<void>) | undefined;
    let holdPolGet = false;
    let failDataWrites = false;
    let dropLegacyStart = true;
    let dropLegacySay = true;
    const legacyStartedIds: string[] = [];
    const legacySayIds: string[] = [];
    let legacyJobsCreated = 0;
    let legacySayExecutions = 0;
    const legacyJob = "dm_legacy_srv_1";

    const cityCell = cell({
      did: CITY,
      label: "City A",
      loaded: true,
      me: ADA,
      resident: true,
      residents: [ADA],
      holders: { coordinator: [ADA], builder: [], keeper: [] },
      closed: undefined as number | undefined,
    });

    const customApp = {
      ...demosApp,
      apply(ctx: DemosCtx) {
        const baseAgent = ctx["svc.demos"];
        const wrappedCtx: DemosCtx = {
          ...ctx,
          city: {
            ...ctx.city,
            source: cityCell as never,
            now: () => cityCell.getSnapshot() as never,
          },
          data: {
            ...ctx.data,
            async write(type, key, value) {
              if (failDataWrites) {
                throw new Error("QuotaExceededError");
              }
              return ctx.data.write(type, key, value);
            },
          },
          ...(baseAgent
            ? {
                "svc.demos": {
                  ...baseAgent,
                  watch(_call, input, onUpdate, onEnd) {
                    if (String(input.threadId) === "job_pol_late") {
                      pushLateWatchFrame = async (snap: RemoteThreadSubscribeSnapshot) => {
                        (onUpdate as (s: RemoteThreadSubscribeSnapshot) => void | Promise<void>)(snap);
                        await flushMicrotasks();
                      };
                      return () => {};
                    }
                    queueMicrotask(() => onEnd());
                    return () => {};
                  },
                },
              }
            : {}),
        };
        demosApp.apply(wrappedCtx);
      },
    };

    const device = start(customApp, {
      me: ADA,
      city: CITY,
      roles: ["coordinator"],
      now: NOW,
      services: {
        demos: async (call, input): Promise<ValueMap> => {
          const activeMe = cityCell.getSnapshot().me;
          if (call === "settings-get") return { key: "ok" };
          if (call === "bots-list") return { bots: [] };
          if (call === "bots-get") return botGetReply(String(input.bot ?? "demos"), activeMe, NOW);
          if (call === "routines-list") return { routines: [] };
          if (call === "memory-list") return { memories: [] };
          if (call === "threads-list") {
            if (activeMe !== ADA) return { threads: [] };
            return {
              threads:
                legacyJobsCreated > 0
                  ? [
                      {
                        threadId: legacyJob,
                        botId: "ops",
                        ownerDid: ADA,
                        title: "Legacy server start",
                        state: "idle",
                        tokens: 30,
                        artifactCount: 0,
                        createdAt: NOW,
                        updatedAt: NOW + 500,
                      },
                    ]
                  : [],
            };
          }
          if (call === "threads-send") {
            if (!input.threadId) {
              if (String(input.text) === "Late pol task") {
                return { threadId: "job_pol_late", state: "running" };
              }
              const reqId = String(input.requestId ?? "");
              if (reqId && !legacyStartedIds.includes(reqId)) {
                legacyStartedIds.push(reqId);
                legacyJobsCreated += 1;
              }
              if (dropLegacyStart) {
                dropLegacyStart = false;
                throw failure("timeout", "demos/threads-send: lost HTTP response", "demos", "threads-send");
              }
              return { threadId: legacyJob, state: "idle" };
            }
            const reqId = String(input.requestId ?? "");
            if (reqId && !legacySayIds.includes(reqId)) {
              legacySayIds.push(reqId);
              legacySayExecutions += 1;
            }
            if (dropLegacySay) {
              dropLegacySay = false;
              throw failure("timeout", "demos/threads-send: lost HTTP response", "demos", "threads-send");
            }
            return { threadId: String(input.threadId), state: "idle" };
          }
          if (call === "threads-get") {
            if (String(input.threadId) === "job_pol_late" && holdPolGet) {
              return new Promise<ValueMap>((resolve) => {
                releaseLateAdaGet = resolve;
              });
            }
            const afterSeq = Number(input.afterSeq ?? 0);
            const startReqId = legacyStartedIds[0];
            const sayReqId = legacySayIds[0];
            const msgs: WireMessageLike[] = [
              makeWireMessage({
                threadId: legacyJob,
                seq: 1,
                role: "user",
                at: NOW,
                ...(startReqId ? { requestId: startReqId } : {}),
                blocks: [{ kind: "text", text: "Legacy server start" }],
              }),
              makeWireMessage({
                threadId: legacyJob,
                seq: 2,
                role: "bot",
                at: NOW + 100,
                blocks: [{ kind: "text", text: "Legacy turn 1 ok." }],
              }),
              ...(legacySayExecutions > 0
                ? [
                    makeWireMessage({
                      threadId: legacyJob,
                      seq: 3,
                      role: "user",
                      at: NOW + 200,
                      ...(sayReqId ? { requestId: sayReqId } : {}),
                      blocks: [{ kind: "text", text: "Legacy follow-up under quota error" }],
                    }),
                    makeWireMessage({
                      threadId: legacyJob,
                      seq: 4,
                      role: "bot",
                      at: NOW + 300,
                      blocks: [{ kind: "text", text: "Legacy turn 2 ok." }],
                    }),
                  ]
                : []),
            ];
            return {
              thread: {
                threadId: legacyJob,
                botId: "ops",
                ownerDid: ADA,
                title: "Legacy server start",
                state: "idle",
                tokens: 30,
                artifactCount: 0,
                createdAt: NOW,
                updatedAt: NOW + 300,
              },
              messages: msgs.filter((m) => Number(m.seq) > afterSeq),
              cursor: Number(msgs.at(-1)?.eventSeq ?? 0),
              hasMoreBefore: false,
              queued: [],
            } as unknown as ValueMap;
          }
          return {};
        },
      },
    });
    seedCoordinator(device);

    try {
      await device.settle();
      const model = device.model<DemosModel>("demos");
      await vi.waitFor(() => expect(model.sources.state.getSnapshot().connection).toBe("ready"));

      const savedOps = await model.commands.saveBot.run({ id: "ops", name: "Ops", prompt: "Handle operations." });
      expect(savedOps.ok).toBe(true);
      await model.commands.configure.run({ bot: "demos" });

      const startedLatePol = await model.commands.dispatch.run({ ask: "Late pol task", bot: "demos" });
      expect(startedLatePol.ok).toBe(true);
      holdPolGet = true;
      const inFlightPolOpen = model.commands.open.run({ job: "job_pol_late" });

      await model.commands.configure.run({ bot: "ops", clearActive: true });
      expect(model.sources.state.getSnapshot().activeBot.id).toBe("ops");

      releaseLateAdaGet?.({
        thread: {
          threadId: "job_pol_late",
          botId: "demos",
          ownerDid: ADA,
          title: "Late pol task",
          state: "running",
          tokens: 10,
          artifactCount: 0,
          createdAt: NOW,
          updatedAt: NOW,
        },
        messages: [
          makeWireMessage({
            threadId: "job_pol_late",
            seq: 1,
            role: "user",
            at: NOW,
            blocks: [{ kind: "text", text: "Late pol task" }],
          }),
        ],
        cursor: 1,
        hasMoreBefore: false,
        queued: [],
      } as unknown as ValueMap);
      await inFlightPolOpen;
      expect(model.sources.state.getSnapshot().activeBot.id).toBe("ops");
      expect(model.sources.state.getSnapshot().active).toBeUndefined();

      const lostStart = await model.commands.dispatch.run({ ask: "Legacy server start", bot: "ops" });
      expect(lostStart.ok).toBe(false);
      expect(legacyJobsCreated).toBe(1);

      const retriedStart = await model.commands.dispatch.run({ ask: "Legacy server start", bot: "ops" });
      expect(retriedStart.ok).toBe(true);
      expect(legacyJobsCreated).toBe(1);
      await vi.waitFor(() => expect(model.sources.state.getSnapshot().active?.text).toBe("Legacy turn 1 ok."));

      failDataWrites = true;
      const lostQuotaSay = await model.commands.steer.run({
        job: legacyJob,
        text: "Legacy follow-up under quota error",
      });
      expect(lostQuotaSay.ok).toBe(false);
      expect(legacySayExecutions).toBe(1);

      const unsavedUnknown = model.sources.state
        .getSnapshot()
        .pendingSubmissions?.find((s) => s.delivery === "unknown" && s.text === "Legacy follow-up under quota error");
      expect(unsavedUnknown?.unsaved).toBe(true);

      const recoveredQuotaSay = await model.commands.steer.run({
        job: legacyJob,
        text: "Legacy follow-up under quota error",
      });
      expect(recoveredQuotaSay.ok).toBe(true);
      expect(legacySayExecutions).toBe(1);
      await vi.waitFor(() => expect(model.sources.state.getSnapshot().active?.text).toBe("Legacy turn 2 ok."));

      cityCell.set({
        did: CITY_B,
        label: "City B",
        loaded: true,
        me: BOB,
        resident: true,
        residents: [BOB],
        holders: { coordinator: [BOB], builder: [], keeper: [] },
        closed: undefined,
      });
      await pushLateWatchFrame?.({
        threadId: "job_pol_late",
        state: "idle",
        cursor: 2,
        messages: [
          makeWireMessage({
            threadId: "job_pol_late",
            seq: 2,
            role: "bot",
            at: NOW + 900,
            blocks: [{ kind: "text", text: "Leaked Ada output" }],
          }),
        ],
        events: [],
        thread: {
          threadId: "job_pol_late",
          botId: "demos",
          ownerDid: ADA,
          title: "Late pol task",
          state: "idle",
          tokens: 20,
          artifactCount: 0,
          createdAt: NOW,
          updatedAt: NOW + 900,
        },
      });
      await vi.waitFor(() => expect(model.sources.state.getSnapshot().me).toBe(BOB));
      const bobSnap = model.sources.state.getSnapshot();
      expect(bobSnap.city).toBe(CITY_B);
      expect(bobSnap.tasks.some((t) => t.owner === ADA)).toBe(false);
      expect(bobSnap.active).toBeUndefined();
      expect(bobSnap.pendingSubmissions ?? []).toHaveLength(0);
    } finally {
      device.dispose();
    }
  });

  test("non-contiguous authoritative event sequences [1, 2, 5, 6] settle initial watch in 1 connection, apply done snapshots in refreshTask, and trigger 0 redundant get RPCs across bot switches", async () => {
    const job = "dm_non_contiguous_seq_1";
    const msg1 = makeWireMessage({
      threadId: job,
      seq: 1,
      role: "user",
      at: NOW,
      blocks: [{ kind: "text", text: "Summarize harbor levels" }],
    });
    const msg2 = makeWireMessage({
      threadId: job,
      seq: 2,
      role: "bot",
      at: NOW + 100,
      blocks: [{ kind: "text", text: "Reading harbor gauges.", interim: true }],
    });
    const msg5 = makeWireMessage({
      threadId: job,
      seq: 5,
      role: "bot",
      at: NOW + 500,
      blocks: [{ kind: "text", text: "Harbor levels nominal." }],
    });
    const msg6 = makeWireMessage({
      threadId: job,
      seq: 6,
      role: "bot",
      at: NOW + 600,
      blocks: [{ kind: "text", text: "Harbor levels nominal." }],
    });

    let watchConnections = 0;
    let getCalls = 0;
    let completedOnServer = false;

    const customApp = {
      ...demosApp,
      apply(ctx: DemosCtx) {
        const baseAgent = ctx["svc.demos"];
        const wrappedCtx: DemosCtx = {
          ...ctx,
          ...(baseAgent
            ? {
                "svc.demos": {
                  ...baseAgent,
                  watch(...args) {
                    if (args[0] !== "threads-subscribe") throw new Error(`Unexpected watch call ${args[0]}`);
                    const [, input, onUpdate] = args;
                    watchConnections += 1;
                    const after = Number(input.afterEventSeq ?? input.afterSeq ?? 0);
                    queueMicrotask(async () => {
                      const initialMsgs = [msg1, msg2, msg5].filter((m) => Number(m.seq) > after);
                      (onUpdate as (v: RemoteThreadSubscribeSnapshot) => void | Promise<void>)({
                        threadId: job,
                        state: "running",
                        cursor: 5,
                        messages: initialMsgs,
                        events: [],
                        thread: {
                          threadId: job,
                          botId: "demos",
                          ownerDid: ADA,
                          title: "Summarize harbor levels",
                          state: "running",
                          tokens: 20,
                          artifactCount: 0,
                          createdAt: NOW,
                          updatedAt: NOW + 500,
                        },
                      });
                    });
                    return () => {};
                  },
                },
              }
            : {}),
        };
        demosApp.apply(wrappedCtx);
      },
    };

    const device = start(customApp, {
      me: ADA,
      city: CITY,
      roles: ["coordinator"],
      now: NOW,
      services: {
        demos: async (call, input): Promise<ValueMap> => {
          if (call === "settings-get") return { key: "ok", shortTexts: true };
          if (call === "bots-list") return { bots: [] };
          if (call === "bots-get") {
            return botGetReply(String(input.bot ?? "demos"), ADA, NOW + 600, {
              ...(input.bot === "demos" && completedOnServer ? { homeThreadId: job, homeState: "idle" } : {}),
            });
          }
          if (call === "routines-list") return { routines: [] };
          if (call === "memory-list") return { memories: [] };
          if (call === "threads-list") {
            return {
              threads: completedOnServer
                ? [
                    {
                      threadId: job,
                      botId: "demos",
                      ownerDid: ADA,
                      title: "Summarize harbor levels",
                      state: "idle",
                      tokens: 40,
                      artifactCount: 0,
                      createdAt: NOW,
                      updatedAt: NOW + 600,
                    },
                  ]
                : [],
            };
          }
          if (call === "threads-send") {
            return { threadId: job, state: "running" };
          }
          if (call === "threads-get") {
            getCalls += 1;
            const afterSeq = Number(input.afterSeq ?? 0);
            const all = completedOnServer ? [msg1, msg2, msg5, msg6] : [msg1, msg2, msg5];
            return {
              thread: {
                threadId: job,
                botId: "demos",
                ownerDid: ADA,
                title: "Summarize harbor levels",
                state: completedOnServer ? "idle" : "running",
                tokens: completedOnServer ? 40 : 20,
                artifactCount: 0,
                createdAt: NOW,
                updatedAt: NOW + 600,
              },
              messages: all.filter((m) => Number(m.seq) > afterSeq),
              cursor: completedOnServer ? 6 : 5,
              hasMoreBefore: false,
              queued: [],
            } as unknown as ValueMap;
          }
          return {};
        },
      },
    });
    seedCoordinator(device);

    try {
      await device.settle();
      const model = device.model<DemosModel>("demos");
      await vi.waitFor(() => expect(model.sources.state.getSnapshot().connection).toBe("ready"));

      const started = await model.commands.dispatch.run({ ask: "Summarize harbor levels", bot: "demos" });
      expect(started.ok).toBe(true);
      await vi.waitFor(() => expect(model.sources.state.getSnapshot().active?.entries?.map((e) => e.entryId)).toEqual([1, 2, 5]));
      expect(watchConnections).toBe(1);
      expect(getCalls).toBe(0);

      completedOnServer = true;
      const opened = await model.commands.open.run({ job });
      expect(opened.ok).toBe(true);
      await vi.waitFor(() => expect(model.sources.state.getSnapshot().active?.state).toBe("done"));
      const activeDone = model.sources.state.getSnapshot().active;
      expect(activeDone?.text).toBe("Harbor levels nominal.");
      expect(activeDone?.entries?.map((e) => e.entryId)).toEqual([1, 2, 5, 6]);
      if (!activeDone) throw new Error("Expected active completed task");
      expect(needsRemoteHydration(activeDone)).toBe(false);

      await model.commands.saveBot.run({ id: "ops", name: "Ops", prompt: "Handle ops." });
      await device.settle();
      const getCallsBeforeBotSwitch = getCalls;

      await model.commands.configure.run({ bot: "ops" });
      await device.settle();
      await model.commands.configure.run({ bot: "demos" });
      await device.settle();

      expect(model.sources.state.getSnapshot().active?.job).toBe(job);
      expect(getCalls).toBe(getCallsBeforeBotSwitch);
    } finally {
      device.dispose();
    }
  });

  test("reconcilePendingOutbox transitions unreceived start and say entries to unsent when absent on host, while retrySubmission replays exact stored wire args and inlineAttachments with original requestId and zero 409 conflicts", async () => {
    const job = "dm_retry_wire_exact_1";
    const startWireCalls: ValueMap[] = [];
    const sayWireCalls: ValueMap[] = [];
    let failBeforeServerReach = true;

    const device = start(demosApp, {
      me: ADA,
      city: CITY,
      roles: ["coordinator"],
      now: NOW,
      services: {
        demos: async (call, input): Promise<ValueMap> => {
          if (call === "settings-get") return { key: "ok" };
          if (call === "bots-list") return { bots: [] };
          if (call === "bots-get") return botGetReply(String(input.bot ?? "demos"), ADA, NOW);
          if (call === "routines-list") return { routines: [] };
          if (call === "memory-list") return { memories: [] };
          if (call === "threads-list") return { threads: [] };
          if (call === "threads-create") {
            return {
              thread: {
                threadId: job,
                botId: String(input.bot ?? "demos"),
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
            if (failBeforeServerReach) {
              throw failure("timeout", "demos/threads-send: packet lost before reaching server", "demos", "threads-send");
            }
            if (startWireCalls.length === 0) {
              startWireCalls.push(input);
            } else {
              sayWireCalls.push(input);
            }
            return { threadId: job, state: "idle" };
          }
          if (call === "threads-get") {
            const afterSeq = Number(input.afterSeq ?? 0);
            const messages: WireMessageLike[] = [
              ...(startWireCalls.length > 0
                ? [
                    makeWireMessage({
                      threadId: job,
                      seq: 1,
                      role: "user",
                      at: NOW,
                      ...(startWireCalls[0]?.requestId ? { requestId: String(startWireCalls[0].requestId) } : {}),
                      blocks: [
                        { kind: "text", text: "Audit microgrid spec" },
                        { kind: "file", name: "grid-spec.md", mime: "text/markdown", sizeBytes: 16 },
                      ],
                    }),
                    makeWireMessage({
                      threadId: job,
                      seq: 2,
                      role: "bot",
                      at: NOW + 200,
                      blocks: [{ kind: "text", text: "Spec audited." }],
                    }),
                  ]
                : []),
              ...(sayWireCalls.length > 0
                ? [
                    makeWireMessage({
                      threadId: job,
                      seq: 3,
                      role: "user",
                      at: NOW + 500,
                      requestId: String(sayWireCalls[0]?.requestId ?? ""),
                      blocks: [
                        { kind: "text", text: "Compare inverter telemetry" },
                        { kind: "file", name: "inverter.csv", mime: "text/csv", sizeBytes: 14 },
                      ],
                    }),
                    makeWireMessage({
                      threadId: job,
                      seq: 4,
                      role: "bot",
                      at: NOW + 700,
                      blocks: [{ kind: "text", text: "Telemetry compared." }],
                    }),
                  ]
                : []),
            ];
            return {
              thread: {
                threadId: job,
                botId: "demos",
                ownerDid: ADA,
                title: "Audit microgrid spec",
                state: "idle",
                tokens: 50,
                artifactCount: 0,
                createdAt: NOW,
                updatedAt: sayWireCalls.length > 0 ? NOW + 700 : NOW + 200,
              },
              messages: messages.filter((m) => Number(m.seq) > afterSeq),
              cursor: Number(messages.at(-1)?.eventSeq ?? 0),
              hasMoreBefore: false,
              queued: [],
            } as unknown as ValueMap;
          }
          return {};
        },
      },
    });
    seedCoordinator(device);

    try {
      await device.settle();
      const model = device.model<DemosModel>("demos");
      await vi.waitFor(() => expect(model.sources.state.getSnapshot().connection).toBe("ready"));

      const lostStart = await model.commands.dispatch.run({
        ask: "Audit microgrid spec",
        bot: "demos",
        continueBot: false,
        web: false,
        attachments: [{ name: "grid-spec.md", mime: "text/markdown", text: "# Microgrid Spec" }],
      });
      expect(lostStart.ok).toBe(false);
      if (lostStart.ok) throw new Error("Expected timeout");
      expect(lostStart.error.code).toBe("outcome_unknown");

      const pendingStartUnknown = model.sources.state.getSnapshot().pendingSubmissions?.[0];
      expect(pendingStartUnknown?.delivery).toBe("unknown");
      const originalStartId = pendingStartUnknown?.requestId ?? "";
      expect(originalStartId).not.toBe("");

      model.wake();
      await vi.waitFor(() =>
        expect(model.sources.state.getSnapshot().pendingSubmissions?.find((s) => s.requestId === originalStartId)?.delivery).toBe("unsent"),
      );
      expect(model.sources.state.getSnapshot().pendingSubmissions?.find((s) => s.requestId === originalStartId)?.errorMessage).toBe(
        "Message not sent",
      );

      failBeforeServerReach = false;
      const retriedStart = await model.retrySubmission?.(originalStartId);
      expect(retriedStart?.ok).toBe(true);
      expect(startWireCalls).toHaveLength(1);
      expect(startWireCalls[0]?.requestId).toBe(originalStartId);
      expect(startWireCalls[0]?.threadId).toBe(job);
      expect(startWireCalls[0]?.inlineAttachments).toEqual([{ name: "grid-spec.md", mime: "text/markdown", text: "# Microgrid Spec" }]);
      await vi.waitFor(() => expect(model.sources.state.getSnapshot().active?.text).toBe("Spec audited."));

      failBeforeServerReach = true;
      const lostSay = await model.commands.steer.run({
        job,
        text: "Compare inverter telemetry",
        attachments: [{ name: "inverter.csv", mime: "text/csv", text: "ts,volts\n1,230" }],
      });
      expect(lostSay.ok).toBe(false);
      const pendingSayUnknown = model.sources.state
        .getSnapshot()
        .pendingSubmissions?.find((s) => s.operation === "demos.send" && s.text === "Compare inverter telemetry");
      expect(pendingSayUnknown?.delivery).toBe("unknown");
      const originalSayId = pendingSayUnknown?.requestId ?? "";
      expect(originalSayId).not.toBe("");

      model.wake();
      await vi.waitFor(() =>
        expect(model.sources.state.getSnapshot().pendingSubmissions?.find((s) => s.requestId === originalSayId)?.delivery).toBe("unsent"),
      );

      failBeforeServerReach = false;
      const retriedSay = await model.retrySubmission?.(originalSayId);
      expect(retriedSay?.ok).toBe(true);
      expect(sayWireCalls).toHaveLength(1);
      expect(sayWireCalls[0]?.requestId).toBe(originalSayId);
      expect(sayWireCalls[0]?.inlineAttachments).toEqual([{ name: "inverter.csv", mime: "text/csv", text: "ts,volts\n1,230" }]);
      await vi.waitFor(() => expect(model.sources.state.getSnapshot().active?.text).toBe("Telemetry compared."));
      expect(model.sources.state.getSnapshot().pendingSubmissions ?? []).toHaveLength(0);

      failBeforeServerReach = true;
      await model.commands.steer.run({ job, text: "Discardable follow-up" });
      const toDismiss = model.sources.state.getSnapshot().pendingSubmissions?.find((s) => s.text === "Discardable follow-up");
      expect(toDismiss).toBeDefined();
      model.wake();
      await vi.waitFor(() =>
        expect(model.sources.state.getSnapshot().pendingSubmissions?.find((s) => s.requestId === toDismiss?.requestId)?.delivery).toBe(
          "unsent",
        ),
      );
      const dismissed = await model.dismissSubmission?.(toDismiss?.requestId ?? "");
      expect(dismissed).toEqual({ ok: true, data: { dismissed: true } });
      expect(model.sources.state.getSnapshot().pendingSubmissions ?? []).toHaveLength(0);
    } finally {
      device.dispose();
    }
  });
});
