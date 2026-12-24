import { cell, type ServiceDirectorySnapshot } from "@pol/app-kit";
import { failure, start } from "@pol/app-kit/testing";
import type { ValueMap } from "@pol/zu";
import { describe, expect, test, vi } from "vitest";
import * as demosApp from "../src/index.ts";
import type { DemosModel } from "../src/model.ts";
import type { RemoteAgentGetPayload, RemoteAgentViewPayload } from "../src/remote.ts";
import { needsRemoteHydration } from "../src/storage.ts";
import type { DemosCtx } from "../src/studio.ts";
import { adaptAgentView, viewFromGet } from "./test-entries.ts";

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

describe("demos communication reliability and stream recovery", () => {
  test("offline before send performs zero remote calls, leaves zero pending local receipts, and distinguishes unsent offline errors from lost receipts", async () => {
    let remoteStarts = 0;
    let remoteSays = 0;
    let dropSayResponse = false;
    let blockGetReconcile = false;
    const existingJob = "dm_existing_1";

    const device = start(demosApp, {
      me: ADA,
      city: CITY,
      roles: ["coordinator"],
      now: NOW,
      services: {
        agent: adaptAgentView(async (call, input) => {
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
                  job: existingJob,
                  bot: "demos",
                  owner: ADA,
                  role: "general",
                  state: "done",
                  ask: "Initial venue checklist",
                  steps: 1,
                  tokens: 20,
                  createdAt: NOW - 2_000,
                  updatedAt: NOW - 1_000,
                },
              ],
            };
          }
          if (call === "get") {
            if (blockGetReconcile) throw failure("timeout", "agent/get: timed out", "agent", "get");
            return {
              job: String(input.job),
              bot: "demos",
              owner: ADA,
              role: "general",
              state: "done",
              steps: 1,
              tokens: 20,
              text: "Venue checklist ready.",
              events: [
                { seq: 1, kind: "user", at: NOW - 2_000, data: JSON.stringify({ text: "Initial venue checklist", inChat: true }) },
                { seq: 2, kind: "done", at: NOW - 1_000, data: JSON.stringify({ text: "Venue checklist ready.", verified: true }) },
              ],
            };
          }
          if (call === "start") {
            remoteStarts += 1;
            return { job: "dm_new_1", bot: "demos", owner: ADA, role: "general", state: "running" };
          }
          if (call === "say") {
            remoteSays += 1;
            if (dropSayResponse) throw failure("timeout", "agent/say: timed out", "agent", "say");
            return { job: String(input.job), state: "queued" };
          }
          return {};
        }),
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

      expect(remoteStarts).toBe(0);
      expect(remoteSays).toBe(0);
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
      expect(remoteSays).toBe(1);
      expect(lostReceipt.ok).toBe(false);
      if (lostReceipt.ok) throw new Error("Expected lost receipt error while get is unreachable");
      expect(lostReceipt.error.code).not.toBe(unsentSteer.error.code);
    } finally {
      device.dispose();
    }
  });

  test("lost response on follow-up say reconciles across retry and page reconnect without duplicating the turn or stranding connection in offline", async () => {
    const job = "dm_say_reconcile_1";
    const seenRequestIds = new Set<string>();
    let turn2Executions = 0;
    let turn2Committed = false;
    let dropFirstSayResponse = true;
    let failNextStateCheck = false;

    const agentService = async (call: string, input: ValueMap): Promise<ValueMap> => {
      if (call === "state") {
        if (failNextStateCheck) {
          failNextStateCheck = false;
          throw failure("offline", "agent/state: transient disconnect", "agent", "state");
        }
        return { key: "ok" };
      }
      if (call === "bots-status") {
        return {
          bots: [
            {
              bot: "demos",
              owner: ADA,
              job,
              state: "done",
              unread: 0,
              memoryCount: 0,
              routineCount: 0,
              updatedAt: turn2Committed ? NOW + 2_000 : NOW,
            },
          ],
        };
      }
      if (call === "bot-home") {
        return {
          bot: String(input.bot ?? "demos"),
          owner: ADA,
          job,
          state: "done",
          unread: 0,
          memoryCount: 0,
          routineCount: 0,
          updatedAt: turn2Committed ? NOW + 2_000 : NOW,
        };
      }
      if (call === "routine-list") return { routines: [] };
      if (call === "memory-list") return { memories: [] };
      if (call === "start") {
        return { job, bot: "demos", owner: ADA, role: "general", state: "done" };
      }
      if (call === "say") {
        const reqId = typeof input.requestId === "string" && input.requestId.trim() ? input.requestId.trim() : undefined;
        if (!reqId || !seenRequestIds.has(reqId)) {
          if (reqId) seenRequestIds.add(reqId);
          turn2Executions += 1;
          turn2Committed = true;
        }
        if (dropFirstSayResponse) {
          dropFirstSayResponse = false;
          throw failure("timeout", "agent/say: lost HTTP response", "agent", "say");
        }
        return { job, state: "done" };
      }
      if (call === "list") {
        return {
          jobs: [
            {
              job,
              bot: "demos",
              owner: ADA,
              role: "general",
              state: "done",
              ask: "Draft power audit",
              steps: turn2Committed ? 2 : 1,
              tokens: turn2Committed ? 90 : 40,
              deliverableCount: 0,
              checkpointCount: 0,
              createdAt: NOW,
              updatedAt: turn2Committed ? NOW + 2_000 : NOW,
            },
          ],
        };
      }
      if (call === "get") {
        const baseEvents = [
          { seq: 1, kind: "user", at: NOW, data: JSON.stringify({ text: "Draft power audit", inChat: true }) },
          { seq: 2, kind: "done", at: NOW + 500, data: JSON.stringify({ text: "Turn 1 audit complete.", verified: true }) },
        ];
        const turn2Events = [];
        for (let i = 0; i < turn2Executions; i += 1) {
          const baseSeq = 3 + i * 2;
          turn2Events.push(
            {
              seq: baseSeq,
              kind: "user",
              at: NOW + 1_000 + i * 500,
              data: JSON.stringify({ text: "Include backup generator fuel", inChat: true }),
            },
            {
              seq: baseSeq + 1,
              kind: "done",
              at: NOW + 1_200 + i * 500,
              data: JSON.stringify({ text: "Backup generator fuel included.", verified: true }),
            },
          );
        }
        const allEvents = [...baseEvents, ...turn2Events];
        const after = Number(input.after ?? 0);
        return {
          job,
          bot: "demos",
          owner: ADA,
          role: "general",
          state: "done",
          steps: 1 + turn2Executions,
          tokens: 40 + turn2Executions * 50,
          text: turn2Committed ? "Backup generator fuel included." : "Turn 1 audit complete.",
          events: allEvents.filter((e) => e.seq > after),
        };
      }
      return {};
    };

    const device1 = start(demosApp, {
      me: ADA,
      city: CITY,
      roles: ["coordinator"],
      now: NOW,
      services: { agent: adaptAgentView(agentService) },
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
        services: { agent: adaptAgentView(agentService) },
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
      kind: "report",
      title: "Water Quality Report",
      summary: "Verified readings",
      createdAt: NOW + 500,
      blobs: [],
      body: JSON.stringify({ markdown: "All reservoir readings within target bounds." }),
    };
    const ev1 = { seq: 1, kind: "user", at: NOW, data: JSON.stringify({ text: "Check reservoir sensors", inChat: true }) };
    const ev2 = { seq: 2, kind: "plan", at: NOW + 100, data: JSON.stringify({ steps: [{ title: "Read sensors", status: "done" }] }) };
    const ev5 = { seq: 5, kind: "deliverable", at: NOW + 500, data: JSON.stringify(deliverable) };
    const ev6 = {
      seq: 6,
      kind: "done",
      at: NOW + 600,
      data: JSON.stringify({ text: "Recovered across sequence gap.", verified: true }),
    };
    const fullEvents = [ev1, ev2, ev5, ev6];
    let watchConnections = 0;

    const customApp = {
      ...demosApp,
      apply(ctx: DemosCtx) {
        const baseAgent = ctx["svc.agent"];
        const wrappedCtx: DemosCtx = {
          ...ctx,
          ...(baseAgent
            ? {
                "svc.agent": {
                  ...baseAgent,
                  watch(...args) {
                    if (args[0] !== "view") throw new Error(`Unexpected watch call ${args[0]}`);
                    const [, input, onUpdate, onEnd] = args;
                    const push = (snap: RemoteAgentGetPayload) =>
                      (onUpdate as (v: RemoteAgentViewPayload) => void | Promise<void>)(viewFromGet(job, snap));
                    watchConnections += 1;
                    const connIndex = watchConnections;
                    let cancelled = false;
                    const after = Number(input.fromEntryId ?? 0);
                    queueMicrotask(async () => {
                      if (cancelled) return;
                      if (connIndex === 1) {
                        await push({
                          job,
                          bot: "demos",
                          owner: ADA,
                          role: "general",
                          state: "running",
                          steps: 1,
                          tokens: 15,
                          events: [ev2, ev1, ev2],
                        });
                        if (!cancelled) onEnd(failure("offline", "SSE stream dropped mid-run", "agent", "view"));
                        return;
                      }
                      if (connIndex === 2) {
                        await push({
                          job,
                          bot: "demos",
                          owner: ADA,
                          role: "general",
                          state: "done",
                          steps: 2,
                          tokens: 45,
                          text: "Recovered across sequence gap.",
                          deliverables: [deliverable],
                          events: [ev2, ev6, ev5],
                        });
                        if (!cancelled) onEnd();
                        return;
                      }
                      await push({
                        job,
                        bot: "demos",
                        owner: ADA,
                        role: "general",
                        state: "done",
                        steps: 2,
                        tokens: 45,
                        text: "Recovered across sequence gap.",
                        deliverables: [deliverable],
                        events: fullEvents.filter((ev) => ev.seq > after),
                      });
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
        agent: adaptAgentView(async (call, input) => {
          if (call === "state") return { key: "ok" };
          if (call === "list") return { jobs: [] };
          if (call === "bots-status") return { bots: [] };
          if (call === "bot-home") {
            return { bot: String(input.bot ?? "demos"), owner: ADA, unread: 0, memoryCount: 0, routineCount: 0, updatedAt: NOW };
          }
          if (call === "routine-list") return { routines: [] };
          if (call === "memory-list") return { memories: [] };
          if (call === "start") return { job, bot: "demos", owner: ADA, role: "general", state: "running" };
          if (call === "get") {
            const after = Number(input.after ?? 0);
            return {
              job,
              bot: "demos",
              owner: ADA,
              role: "general",
              state: "done",
              steps: 2,
              tokens: 45,
              text: "Recovered across sequence gap.",
              deliverables: [deliverable],
              events: fullEvents.filter((ev) => ev.seq > after),
            };
          }
          return {};
        }),
      },
    });
    seedCoordinator(device);

    try {
      await device.settle();
      const model = device.model<DemosModel>("demos");
      const dispatched = await model.commands.dispatch.run({ ask: "Check reservoir sensors", bot: "demos" });
      expect(dispatched.ok).toBe(true);

      await vi.waitFor(() => expect(model.sources.state.getSnapshot().active?.state).toBe("done"));
      const snap = model.sources.state.getSnapshot();
      expect(snap.error).toBeUndefined();
      expect(snap.active?.text).toBe("Recovered across sequence gap.");
      expect(snap.active?.deliverables).toHaveLength(1);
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
        agent: adaptAgentView(async (call, input) => {
          if (call === "state") return { key: "ok" };
          if (call === "list") return { jobs: [] };
          if (call === "bots-status") return { bots: [] };
          if (call === "bot-home") {
            return { bot: String(input.bot ?? "demos"), owner: ADA, unread: 0, memoryCount: 0, routineCount: 0, updatedAt: NOW };
          }
          if (call === "routine-list") return { routines: [] };
          if (call === "memory-list") return { memories: [] };
          if (call === "start") {
            startCalls += 1;
            return { job, bot: "demos", owner: ADA, role: "general", state: "done" };
          }
          if (call === "say") {
            sayCalls += 1;
            return { job, state: "done" };
          }
          if (call === "get") {
            const after = Number(input.after ?? 0);
            const events = [
              { seq: 1, kind: "user", at: NOW, data: JSON.stringify({ text: "Send despite full local disk", inChat: true }) },
              { seq: 2, kind: "done", at: NOW + 100, data: JSON.stringify({ text: "First turn done.", verified: true }) },
              ...(sayCalls > 0
                ? [
                    {
                      seq: 3,
                      kind: "user",
                      at: NOW + 200,
                      data: JSON.stringify({ text: "Follow up despite full local disk", inChat: true }),
                    },
                    {
                      seq: 4,
                      kind: "done",
                      at: NOW + 300,
                      data: JSON.stringify({ text: "Second turn done.", verified: true }),
                    },
                  ]
                : []),
            ];
            return {
              job,
              bot: "demos",
              owner: ADA,
              role: "general",
              state: "done",
              steps: sayCalls > 0 ? 2 : 1,
              tokens: sayCalls > 0 ? 40 : 20,
              text: sayCalls > 0 ? "Second turn done." : "First turn done.",
              events: events.filter((ev) => ev.seq > after),
            };
          }
          return {};
        }),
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

  test("normalizes mid-flight sending to unknown on page reload, settles via receipt with 1 job, and reloading after lost say response never opens a second job", async () => {
    const acceptedReceipts = new Map<string, { readonly operation: "start" | "say"; readonly job: string; readonly seq: number }>();
    let jobsCreated = 0;
    let turn2Executions = 0;
    let receiptLookups = 0;
    let holdStartWire = true;
    let markStartCommitted: (() => void) | undefined;
    const startCommitted = new Promise<void>((resolve) => {
      markStartCommitted = resolve;
    });
    let releaseStartWire: (() => void) | undefined;
    let dropSayResponse = false;
    const createdJob = "dm_reload_send_1";

    const agentService = async (call: string, input: ValueMap): Promise<ValueMap> => {
      if (call === "state") return { key: "ok" };
      if (call === "bots-status") {
        return jobsCreated > 0
          ? {
              bots: [
                {
                  bot: "demos",
                  owner: ADA,
                  job: createdJob,
                  state: "done",
                  unread: 0,
                  memoryCount: 0,
                  routineCount: 0,
                  updatedAt: turn2Executions > 0 ? NOW + 2_000 : NOW + 500,
                },
              ],
            }
          : { bots: [] };
      }
      if (call === "bot-home") {
        return {
          bot: String(input.bot ?? "demos"),
          owner: ADA,
          ...(jobsCreated > 0 ? { job: createdJob, state: "done" } : {}),
          unread: 0,
          memoryCount: 0,
          routineCount: 0,
          updatedAt: turn2Executions > 0 ? NOW + 2_000 : NOW + 500,
        };
      }
      if (call === "routine-list") return { routines: [] };
      if (call === "memory-list") return { memories: [] };
      if (call === "receipt") {
        receiptLookups += 1;
        const reqId = String(input.requestId ?? "");
        const hit = acceptedReceipts.get(reqId);
        if (!hit) return { found: false };
        return {
          found: true,
          operation: hit.operation,
          job: hit.job,
          state: "done",
          seq: hit.seq,
          createdAt: NOW,
        };
      }
      if (call === "start") {
        const reqId = String(input.requestId ?? input.id ?? "");
        if (!acceptedReceipts.has(reqId)) {
          jobsCreated += 1;
          acceptedReceipts.set(reqId, { operation: "start", job: createdJob, seq: 1 });
        }
        if (holdStartWire) {
          markStartCommitted?.();
          await new Promise<void>((resolve) => {
            releaseStartWire = resolve;
          });
        }
        return { job: createdJob, bot: "demos", owner: ADA, role: "general", state: "done" };
      }
      if (call === "say") {
        const reqId = String(input.requestId ?? "");
        if (!acceptedReceipts.has(reqId)) {
          turn2Executions += 1;
          acceptedReceipts.set(reqId, { operation: "say", job: createdJob, seq: 3 });
        }
        if (dropSayResponse) {
          dropSayResponse = false;
          throw failure("timeout", "agent/say: lost response after turn-2 accepted", "agent", "say");
        }
        return { job: createdJob, state: "done" };
      }
      if (call === "list") {
        return {
          jobs:
            jobsCreated > 0
              ? [
                  {
                    job: createdJob,
                    bot: "demos",
                    owner: ADA,
                    role: "general",
                    state: "done",
                    ask: "Audit backup inverter",
                    steps: turn2Executions > 0 ? 2 : 1,
                    tokens: turn2Executions > 0 ? 80 : 40,
                    deliverableCount: 0,
                    checkpointCount: 0,
                    createdAt: NOW,
                    updatedAt: turn2Executions > 0 ? NOW + 2_000 : NOW + 500,
                  },
                ]
              : [],
        };
      }
      if (call === "get") {
        const after = Number(input.after ?? 0);
        const startReqId = [...acceptedReceipts.entries()].find(([, v]) => v.operation === "start")?.[0] ?? "";
        const sayReqId = [...acceptedReceipts.entries()].find(([, v]) => v.operation === "say")?.[0] ?? "";
        const events = [
          {
            seq: 1,
            kind: "user",
            at: NOW,
            requestId: startReqId,
            data: JSON.stringify({ text: "Audit backup inverter", inChat: true }),
          },
          { seq: 2, kind: "done", at: NOW + 500, data: JSON.stringify({ text: "Turn 1 inverter audit ready.", verified: true }) },
          ...(turn2Executions > 0
            ? [
                {
                  seq: 3,
                  kind: "user",
                  at: NOW + 1_500,
                  requestId: sayReqId,
                  data: JSON.stringify({ text: "Append load-shedding thresholds", inChat: true }),
                },
                {
                  seq: 4,
                  kind: "done",
                  at: NOW + 2_000,
                  data: JSON.stringify({ text: "Load-shedding thresholds appended.", verified: true }),
                },
              ]
            : []),
        ];
        return {
          job: createdJob,
          bot: "demos",
          owner: ADA,
          role: "general",
          state: "done",
          steps: turn2Executions > 0 ? 2 : 1,
          tokens: turn2Executions > 0 ? 80 : 40,
          text: turn2Executions > 0 ? "Load-shedding thresholds appended." : "Turn 1 inverter audit ready.",
          events: events.filter((e) => e.seq > after),
        };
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
        services: { agent: adaptAgentView(agentService) },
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
      expect(persistedDuringSend.some((r) => r.value.operation === "agent.start" && r.value.delivery === "sending")).toBe(true);
      const journalAfterMidSend = new Map(page1.dev.kept);

      holdStartWire = false;
      page1.dev.dispose();
      releaseStartWire?.();
      await inFlightStart.catch(() => undefined);

      const page2 = await bootPage(journalAfterMidSend, NOW + 1_000);
      try {
        await vi.waitFor(() => expect(page2.model.sources.state.getSnapshot().active?.text).toBe("Turn 1 inverter audit ready."));
        const normalizedRows = await page2.dev.ctx.data.read("demos/local-receipts");
        expect(normalizedRows.some((r) => r.value.operation === "agent.start" && r.value.delivery === "accepted")).toBe(true);
        expect(receiptLookups).toBeGreaterThanOrEqual(1);
        expect(jobsCreated).toBe(1);

        dropSayResponse = true;
        const lostSay = await page2.model.commands.steer.run({ job: createdJob, text: "Append load-shedding thresholds" });
        expect(lostSay.ok).toBe(false);
        expect(turn2Executions).toBe(1);
        const persistedUnknownSay = await page2.dev.ctx.data.read("demos/local-receipts");
        expect(persistedUnknownSay.some((r) => r.value.operation === "agent.say" && r.value.delivery === "unknown")).toBe(true);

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
      services: ["agent"],
      active: { agent: "city" },
      updatedAt: NOW,
    });

    const seenSayIds: string[] = [];
    let jobStarted = false;
    let dropNextSay = true;
    let streamFinished = false;
    const watchSessions: {
      onUpdate: (snap: ValueMap) => void | Promise<void>;
      onEnd: (error?: Error) => void;
    }[] = [];

    const customApp = {
      ...demosApp,
      apply(ctx: DemosCtx) {
        ctx.provide("domain.services", directory);
        const baseAgent = ctx["svc.agent"];
        const wrappedCtx: DemosCtx = {
          ...ctx,
          ...(baseAgent
            ? {
                "svc.agent": {
                  ...baseAgent,
                  watch(_call, _input, onUpdate, onEnd) {
                    const session = {
                      onUpdate: (snap: ValueMap) =>
                        (onUpdate as (v: RemoteAgentViewPayload) => void | Promise<void>)(
                          viewFromGet(job, snap as unknown as RemoteAgentGetPayload),
                        ),
                      onEnd,
                    };
                    watchSessions.push(session);
                    queueMicrotask(async () => {
                      if (streamFinished) {
                        await session.onUpdate({
                          job,
                          bot: "demos",
                          owner: ADA,
                          role: "general",
                          state: "done",
                          steps: 1 + seenSayIds.length,
                          tokens: 60,
                          text: `Completed ${1 + seenSayIds.length} turns.`,
                          events: buildEvents(),
                        });
                        session.onEnd();
                      } else {
                        await session.onUpdate({
                          job,
                          bot: "demos",
                          owner: ADA,
                          role: "general",
                          state: "running",
                          steps: 1,
                          tokens: 15,
                          events: buildEvents(),
                        });
                      }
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

    const buildEvents = () => {
      const evs: { seq: number; kind: string; at: number; requestId?: string; data: string }[] = [
        { seq: 1, kind: "user", at: NOW, data: JSON.stringify({ text: "Monitor substation", inChat: true }) },
      ];
      let seq = 2;
      if (streamFinished) {
        evs.push({ seq: seq++, kind: "done", at: NOW + 300, data: JSON.stringify({ text: "Turn 1 complete.", verified: true }) });
      }
      for (const [i, reqId] of seenSayIds.entries()) {
        evs.push(
          {
            seq: seq++,
            kind: "user",
            at: NOW + 500 + i * 200,
            requestId: reqId,
            data: JSON.stringify({ text: "Run health check again", inChat: true }),
          },
          {
            seq: seq++,
            kind: "done",
            at: NOW + 600 + i * 200,
            data: JSON.stringify({ text: `Completed ${2 + i} turns.`, verified: true }),
          },
        );
      }
      return evs;
    };

    const device = start(customApp, {
      me: ADA,
      city: CITY,
      roles: ["coordinator"],
      now: NOW,
      services: {
        agent: adaptAgentView(async (call, input) => {
          if (call === "state") return { key: "ok" };
          if (call === "bots-status") return { bots: [] };
          if (call === "bot-home") {
            return { bot: String(input.bot ?? "demos"), owner: ADA, unread: 0, memoryCount: 0, routineCount: 0, updatedAt: NOW };
          }
          if (call === "routine-list") return { routines: [] };
          if (call === "memory-list") return { memories: [] };
          if (call === "list") {
            return {
              jobs: jobStarted
                ? [
                    {
                      job,
                      bot: "demos",
                      owner: ADA,
                      role: "general",
                      state: streamFinished ? "done" : "running",
                      ask: "Monitor substation",
                      steps: 1 + seenSayIds.length,
                      tokens: 60,
                      createdAt: NOW,
                      updatedAt: NOW + 1_000,
                    },
                  ]
                : [],
            };
          }
          if (call === "start") {
            jobStarted = true;
            return { job, bot: "demos", owner: ADA, role: "general", state: "running" };
          }
          if (call === "receipt") {
            const reqId = String(input.requestId ?? "");
            if (seenSayIds.includes(reqId)) {
              return { found: true, operation: "say", job, state: "done", seq: 3 };
            }
            return { found: false };
          }
          if (call === "say") {
            const reqId = String(input.requestId ?? "");
            if (!seenSayIds.includes(reqId)) seenSayIds.push(reqId);
            if (dropNextSay) {
              dropNextSay = false;
              throw failure("timeout", "agent/say: dropped before sleep", "agent", "say");
            }
            return { job, state: "done" };
          }
          if (call === "get") {
            const after = Number(input.after ?? 0);
            return {
              job,
              bot: "demos",
              owner: ADA,
              role: "general",
              state: streamFinished ? "done" : "running",
              steps: 1 + seenSayIds.length,
              tokens: 60,
              text: streamFinished ? `Completed ${1 + seenSayIds.length} turns.` : "",
              events: buildEvents().filter((e) => e.seq > after),
            };
          }
          return {};
        }),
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
      watchSessions[0]?.onEnd(failure("offline", "sleep disconnect", "agent", "get"));

      streamFinished = true;
      directory.set({
        ...directory.getSnapshot(),
        phase: "ready",
        active: { agent: "city" },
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

  test("fences late RPC and stream responses across Bot, account, and city switches, preserves unsaved unknown entry on quota error, and interoperates with legacy svc-agent lacking receipt RPC", async () => {
    let releaseLateAdaGet: ((val: ValueMap) => void) | undefined;
    let pushLateWatchFrame: ((snap: ValueMap) => void | Promise<void>) | undefined;
    let holdPolGet = false;
    let failDataWrites = false;
    let legacyReceiptErrorWord: "none" | "bad" = "none";
    let dropLegacyStart = true;
    let dropLegacySay = true;
    const legacyStartedIds = new Set<string>();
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
        const baseAgent = ctx["svc.agent"];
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
                "svc.agent": {
                  ...baseAgent,
                  watch(_call, input, onUpdate, onEnd) {
                    if (String(input.job) === "job_pol_late") {
                      pushLateWatchFrame = onUpdate as (snap: ValueMap) => void | Promise<void>;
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
        agent: adaptAgentView(async (call, input) => {
          const activeMe = cityCell.getSnapshot().me;
          if (call === "state") return { key: "ok" };
          if (call === "bots-status") return { bots: [] };
          if (call === "bot-home") {
            return { bot: String(input.bot ?? "demos"), owner: activeMe, unread: 0, memoryCount: 0, routineCount: 0, updatedAt: NOW };
          }
          if (call === "routine-list") return { routines: [] };
          if (call === "memory-list") return { memories: [] };
          if (call === "receipt") {
            throw failure(legacyReceiptErrorWord, `agent/receipt: ${legacyReceiptErrorWord}`, "agent", "receipt");
          }
          if (call === "list") {
            if (activeMe !== ADA) return { jobs: [] };
            return {
              jobs:
                legacyJobsCreated > 0
                  ? [
                      {
                        job: legacyJob,
                        bot: "ops",
                        owner: ADA,
                        role: "general",
                        state: "done",
                        ask: "Legacy server start",
                        steps: 1 + legacySayExecutions,
                        tokens: 30,
                        createdAt: NOW,
                        updatedAt: NOW + 500,
                      },
                    ]
                  : [],
            };
          }
          if (call === "start") {
            if (String(input.ask) === "Late pol task") {
              return { job: "job_pol_late", bot: "demos", owner: ADA, role: "general", state: "running" };
            }
            const reqId = String(input.requestId ?? input.id ?? "");
            if (!legacyStartedIds.has(reqId)) {
              legacyStartedIds.add(reqId);
              legacyJobsCreated += 1;
            }
            if (dropLegacyStart) {
              dropLegacyStart = false;
              throw failure("timeout", "agent/start: lost HTTP response", "agent", "start");
            }
            return { job: legacyJob, bot: String(input.bot ?? "ops"), owner: ADA, role: "general", state: "done" };
          }
          if (call === "say") {
            if (dropLegacySay) {
              dropLegacySay = false;
              legacySayExecutions += 1;
              throw failure("timeout", "agent/say: lost HTTP response", "agent", "say");
            }
            legacySayExecutions += 1;
            return { job: String(input.job), state: "done" };
          }
          if (call === "get") {
            if (String(input.job) === "job_pol_late" && holdPolGet) {
              return new Promise<ValueMap>((resolve) => {
                releaseLateAdaGet = resolve;
              });
            }
            const after = Number(input.after ?? 0);
            const evs = [
              { seq: 1, kind: "user", at: NOW, data: JSON.stringify({ text: "Legacy server start", inChat: true }) },
              { seq: 2, kind: "done", at: NOW + 100, data: JSON.stringify({ text: "Legacy turn 1 ok.", verified: true }) },
              ...(legacySayExecutions > 0
                ? [
                    {
                      seq: 3,
                      kind: "user",
                      at: NOW + 200,
                      data: JSON.stringify({ text: "Legacy follow-up under quota error", inChat: true }),
                    },
                    {
                      seq: 4,
                      kind: "done",
                      at: NOW + 300,
                      data: JSON.stringify({ text: "Legacy turn 2 ok.", verified: true }),
                    },
                  ]
                : []),
            ];
            return {
              job: legacyJob,
              bot: "ops",
              owner: ADA,
              role: "general",
              state: "done",
              steps: 1 + legacySayExecutions,
              tokens: 30,
              text: legacySayExecutions > 0 ? "Legacy turn 2 ok." : "Legacy turn 1 ok.",
              events: evs.filter((e) => e.seq > after),
            };
          }
          return {};
        }),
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
        job: "job_pol_late",
        bot: "demos",
        owner: ADA,
        role: "general",
        state: "running",
        steps: 1,
        tokens: 10,
        events: [{ seq: 1, kind: "user", at: NOW, data: JSON.stringify({ text: "Late pol task", inChat: true }) }],
      });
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
      legacyReceiptErrorWord = "bad";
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
        job: "job_pol_late",
        bot: "demos",
        owner: ADA,
        role: "general",
        state: "done",
        steps: 2,
        tokens: 20,
        text: "Leaked Ada output",
        events: [{ seq: 2, kind: "done", at: NOW + 900, data: JSON.stringify({ text: "Leaked Ada output" }) }],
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
    const ev1 = {
      seq: 1,
      kind: "user",
      at: NOW,
      data: JSON.stringify({ text: "Summarize harbor levels", inChat: true, replyMode: "messages" }),
    };
    const ev2 = {
      seq: 2,
      kind: "tool_result",
      at: NOW + 100,
      data: JSON.stringify({
        tool: "pol_message_user",
        callId: "msg-1",
        result: { ok: true },
        visibleMessage: "Reading harbor gauges.",
      }),
    };
    const ev5 = {
      seq: 5,
      kind: "assistant",
      at: NOW + 500,
      data: JSON.stringify({ text: "Harbor levels nominal.", replyMode: "messages", verified: true }),
    };
    const ev6 = {
      seq: 6,
      kind: "done",
      at: NOW + 600,
      data: JSON.stringify({ text: "Harbor levels nominal.", verified: true }),
    };

    let watchConnections = 0;
    let getCalls = 0;
    let completedOnServer = false;

    const customApp = {
      ...demosApp,
      apply(ctx: DemosCtx) {
        const baseAgent = ctx["svc.agent"];
        const wrappedCtx: DemosCtx = {
          ...ctx,
          ...(baseAgent
            ? {
                "svc.agent": {
                  ...baseAgent,
                  watch(...args) {
                    if (args[0] !== "view") throw new Error(`Unexpected watch call ${args[0]}`);
                    const [, input, onUpdate] = args;
                    watchConnections += 1;
                    const after = Number(input.fromEntryId ?? 0);
                    queueMicrotask(async () => {
                      const initialEvents = [ev1, ev2, ev5].filter((e) => e.seq > after);
                      await (onUpdate as (v: RemoteAgentViewPayload) => void | Promise<void>)(
                        viewFromGet(job, {
                          job,
                          bot: "demos",
                          owner: ADA,
                          role: "general",
                          state: "running",
                          steps: 1,
                          tokens: 20,
                          events: initialEvents,
                        }),
                      );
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
        agent: adaptAgentView(async (call, input) => {
          if (call === "state") return { key: "ok", shortTexts: true };
          if (call === "bots-status") return { bots: [] };
          if (call === "bot-home") {
            return {
              bot: String(input.bot ?? "demos"),
              owner: ADA,
              ...(input.bot === "demos" && completedOnServer ? { job, state: "done" } : {}),
              unread: 0,
              memoryCount: 0,
              routineCount: 0,
              updatedAt: NOW + 600,
            };
          }
          if (call === "routine-list") return { routines: [] };
          if (call === "memory-list") return { memories: [] };
          if (call === "list") {
            return {
              jobs: completedOnServer
                ? [
                    {
                      job,
                      bot: "demos",
                      owner: ADA,
                      role: "general",
                      state: "done",
                      ask: "Summarize harbor levels",
                      steps: 2,
                      tokens: 40,
                      deliverableCount: 0,
                      checkpointCount: 0,
                      createdAt: NOW,
                      updatedAt: NOW + 600,
                    },
                  ]
                : [],
            };
          }
          if (call === "start") {
            return { job, bot: "demos", owner: ADA, role: "general", state: "running" };
          }
          if (call === "get") {
            getCalls += 1;
            const after = Number(input.after ?? 0);
            const all = completedOnServer ? [ev1, ev2, ev5, ev6] : [ev1, ev2, ev5];
            return {
              job,
              bot: "demos",
              owner: ADA,
              role: "general",
              state: completedOnServer ? "done" : "running",
              steps: completedOnServer ? 2 : 1,
              tokens: completedOnServer ? 40 : 20,
              ...(completedOnServer ? { text: "Harbor levels nominal." } : {}),
              events: all.filter((e) => e.seq > after),
            };
          }
          return {};
        }),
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

  test("reconcilePendingOutbox transitions unreceived start and say entries to unsent on { found: false }, while retrySubmission replays exact stored wire args and attachments with original requestId and zero 409 conflicts", async () => {
    const job = "dm_retry_wire_exact_1";
    const startWireCalls: ValueMap[] = [];
    const sayWireCalls: ValueMap[] = [];
    const committedReceipts = new Map<string, { readonly job: string; readonly state: string }>();
    let failBeforeServerReach = true;

    const device = start(demosApp, {
      me: ADA,
      city: CITY,
      roles: ["coordinator"],
      now: NOW,
      services: {
        agent: adaptAgentView(async (call, input): Promise<ValueMap> => {
          if (call === "state") return { key: "ok" };
          if (call === "bots-status") return { bots: [] };
          if (call === "bot-home") {
            return { bot: String(input.bot ?? "demos"), owner: ADA, unread: 0, memoryCount: 0, routineCount: 0, updatedAt: NOW };
          }
          if (call === "routine-list") return { routines: [] };
          if (call === "memory-list") return { memories: [] };
          if (call === "list") return { jobs: [] };
          if (call === "receipt") {
            const reqId = String(input.requestId ?? "");
            const hit = committedReceipts.get(reqId);
            if (!hit) return { found: false };
            return { found: true, job: hit.job, state: hit.state };
          }
          if (call === "start") {
            if (failBeforeServerReach) {
              throw failure("timeout", "agent/start: packet lost before reaching server", "agent", "start");
            }
            startWireCalls.push(input);
            const reqId = String(input.requestId ?? input.id ?? "");
            committedReceipts.set(reqId, { job, state: "done" });
            return { job, bot: String(input.bot ?? "demos"), owner: ADA, role: "general", state: "done" };
          }
          if (call === "say") {
            if (failBeforeServerReach) {
              throw failure("timeout", "agent/say: packet lost before reaching server", "agent", "say");
            }
            sayWireCalls.push(input);
            const reqId = String(input.requestId ?? "");
            committedReceipts.set(reqId, { job, state: "done" });
            return { job, state: "done" };
          }
          if (call === "get") {
            const after = Number(input.after ?? 0);
            const events = [
              {
                seq: 1,
                kind: "user",
                at: NOW,
                ...(startWireCalls[0]?.requestId ? { requestId: String(startWireCalls[0].requestId) } : {}),
                data: JSON.stringify({ text: "Audit microgrid spec", inChat: true, attachments: ["grid-spec.md"] }),
              },
              { seq: 2, kind: "done", at: NOW + 200, data: JSON.stringify({ text: "Spec audited.", verified: true }) },
              ...(sayWireCalls.length > 0
                ? [
                    {
                      seq: 3,
                      kind: "user",
                      at: NOW + 500,
                      requestId: String(sayWireCalls[0]?.requestId ?? ""),
                      data: JSON.stringify({ text: "Compare inverter telemetry", inChat: true, attachments: ["inverter.csv"] }),
                    },
                    {
                      seq: 4,
                      kind: "done",
                      at: NOW + 700,
                      data: JSON.stringify({ text: "Telemetry compared.", verified: true }),
                    },
                  ]
                : []),
            ];
            return {
              job,
              bot: "demos",
              owner: ADA,
              role: "general",
              state: "done",
              steps: sayWireCalls.length > 0 ? 2 : 1,
              tokens: 50,
              text: sayWireCalls.length > 0 ? "Telemetry compared." : "Spec audited.",
              events: events.filter((e) => e.seq > after),
            };
          }
          return {};
        }),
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
      expect(startWireCalls[0]?.id).toBe(originalStartId);
      expect(startWireCalls[0]?.continueBot).toBe(false);
      expect(startWireCalls[0]?.attachments).toEqual([{ name: "grid-spec.md", mime: "text/markdown", text: "# Microgrid Spec" }]);
      await vi.waitFor(() => expect(model.sources.state.getSnapshot().active?.text).toBe("Spec audited."));

      failBeforeServerReach = true;
      const lostSay = await model.commands.steer.run({
        job,
        text: "Compare inverter telemetry",
        attachments: [{ name: "inverter.csv", mime: "text/csv", text: "ts,volts\n1,230" }],
      });
      expect(lostSay.ok).toBe(false);
      const pendingSayUnknown = model.sources.state.getSnapshot().pendingSubmissions?.find((s) => s.operation === "agent.say");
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
      expect(sayWireCalls[0]?.attachments).toEqual([{ name: "inverter.csv", mime: "text/csv", text: "ts,volts\n1,230" }]);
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
