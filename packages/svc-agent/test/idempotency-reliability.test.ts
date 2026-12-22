import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Storage } from "@pol/host";
import { asArray, asObject, KeyState, memoryLimits, Quota, QuotaLedger } from "@pol/svc-kit";
import { describe, expect, test } from "vitest";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import type { AgentChatAnswer, AgentChatRequest } from "../src/runner.ts";
import { AgentStore, agentDbPath } from "../src/store.ts";
import { createPiVm } from "../src/testing.ts";
import { createBuiltinTools, ToolRegistry } from "../src/tools.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const ALICE = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const BOB = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";
const NOW = Date.UTC(2026, 5, 15, 12, 0, 0);
const MONTH = new Date(NOW).getUTCFullYear() * 12 + new Date(NOW).getUTCMonth();

async function createIdempotencyRig(
  initialScript: (req: AgentChatRequest, callIndex: number) => Promise<AgentChatAnswer> | AgentChatAnswer,
  options?: { readonly microsPerMillionTokens?: number },
) {
  const dir = mkdtempSync(join(tmpdir(), "pol-agent-idem-"));
  const vmRoot = mkdtempSync(join(tmpdir(), "pol-agent-idem-vm-"));
  const vm = createPiVm(vmRoot);
  const storage = new Storage(dir);
  const quota = new Quota({
    ledger: new QuotaLedger(":memory:"),
    limits: memoryLimits(),
    ai: { city: CITY, roles: () => ["coordinator"], aliases: () => new Map() },
    now: () => NOW,
  });
  const ledger = quota.ai;
  if (!ledger) throw new Error("Missing AiBudget ledger");
  const cfg = Config(options?.microsPerMillionTokens !== undefined ? { microsPerMillionTokens: options.microsPerMillionTokens } : {});
  const { meter } = quota.register(agentMeter(cfg));

  let script = initialScript;
  let modelCallCount = 0;

  const openInstance = async () => {
    const store = await AgentStore.open(agentDbPath(dir));
    const sandbox = vm.sandbox();
    const tools = new ToolRegistry(
      createBuiltinTools({
        storage,
        getSandbox: () => sandbox,
        sandboxTimeoutMs: cfg.sandboxTimeoutMs,
      }),
    );
    const active = agentProvider({
      config: cfg,
      city: CITY,
      store,
      storage,
      tools,
      keys: new KeyState("sk-test"),
      completer: {
        provider: "Mock",
        model: "deepseek-chat",
        chat: async (req) => {
          modelCallCount += 1;
          return script(req, modelCallCount);
        },
      },
      meter,
      ledger,
      getSandbox: () => sandbox,
      getPublicGateUrl: vm.getPublicGateUrl,
      is: (asker, who) => who === "anyone" || asker === ALICE || asker === BOB,
      now: () => NOW,
    });
    vm.attach(active.gate);
    return { store, ...active };
  };

  let current = await openInstance();

  const saveRoster = (owner: string) => {
    const scope = { city: CITY, owner };
    current.store.rosters.save(
      scope,
      current.store.rosters.read(scope).revision,
      JSON.stringify({
        main: "pol",
        groups: {},
        bots: [{ id: "pol", name: "Pol", prompt: "Assist clearly.", icon: "star", removed: false, updatedAt: 1 }],
      }),
    );
  };
  saveRoster(ALICE);
  saveRoster(BOB);

  const budgetAttempts = (): number => {
    const breakdown = ledger.reports().groups({ key: ALICE, month: MONTH, group: "service", limit: 10 });
    return breakdown.groups.reduce((sum, row) => sum + row.attempts, 0);
  };

  return {
    get store() {
      return current.store;
    },
    get provider() {
      return current.provider;
    },
    get runner() {
      return current.runner;
    },
    ledger,
    getModelCallCount: () => modelCallCount,
    budgetAttempts,
    setScript(next: typeof initialScript) {
      script = next;
    },
    async restart() {
      current.runner.dispose();
      await current.runner.drain();
      await current.store.close();
      current = await openInstance();
      return current;
    },
    async cleanup() {
      current.runner.dispose();
      await current.runner.drain();
      await current.store.close();
      quota.ledger.close();
      storage.close();
      rmSync(dir, { recursive: true, force: true });
      rmSync(vmRoot, { recursive: true, force: true });
    },
  };
}

function countUserEventsWithText(events: unknown, text: string): number {
  return (asArray(events) ?? [])
    .map(asObject)
    .filter((ev) => (ev?.kind === "user" || ev?.kind === "steer") && asObject(JSON.parse(String(ev?.data ?? "{}")))?.text === text).length;
}

describe("svc-agent mutation idempotency and conflict safety", () => {
  test("retrying agent/say after a lost response or double-submitting say and approve with the same requestId executes the turn and charges AiBudget exactly once", async () => {
    let phase: "turn1" | "turn2" | "turn3_park" | "turn3_finish" = "turn1";
    const rig = await createIdempotencyRig(() => {
      if (phase === "turn1") {
        return { text: "Turn 1 complete.", model: "deepseek-chat", tokens: 40, cut: false };
      }
      if (phase === "turn2") {
        return {
          text: "Turn 2 summary delivered.",
          model: "deepseek-chat",
          tokens: 60,
          cut: false,
        };
      }
      if (phase === "turn3_park") {
        phase = "turn3_finish";
        return {
          text: "",
          model: "deepseek-chat",
          tokens: 55,
          cut: false,
          calls: [
            {
              id: "call_deliver_1",
              type: "function",
              function: {
                name: "deliver_draft",
                arguments: JSON.stringify({
                  kind: "report",
                  title: "Grid Report",
                  summary: "One verified deliverable",
                  body: { markdown: "Verified microgrid numbers." },
                }),
              },
            },
            {
              id: "call_ask_1",
              type: "function",
              function: {
                name: "ask_owner",
                arguments: JSON.stringify({
                  prompt: "Publish this report?",
                  options: ["Yes", "No"],
                }),
              },
            },
          ],
        };
      }
      return { text: "Approved report finalized.", model: "deepseek-chat", tokens: 45, cut: false };
    });

    const ctx = { asker: ALICE, to: CITY };
    try {
      const startPayload = { requestId: "req-start-1", ask: "Prepare energy briefing" };
      const [startedA, startedB] = await Promise.all([
        rig.provider.call("start", startPayload, ctx),
        rig.provider.call("start", startPayload, ctx),
      ]);
      expect(startedA.job).toBe(startedB.job);
      const job = String(startedA.job);
      await rig.runner.drain();

      const listedAfterStart = await rig.provider.call("list", { owner: ALICE }, ctx);
      expect(asArray(listedAfterStart.jobs)).toHaveLength(1);

      const callsAfterTurn1 = rig.getModelCallCount();
      const chargesAfterTurn1 = rig.budgetAttempts();
      expect(callsAfterTurn1).toBe(1);
      expect(chargesAfterTurn1).toBe(1);

      phase = "turn2";
      const turn2Payload = { job, text: "Add microgrid reserve figures", requestId: "req-say-turn-2" };
      await rig.provider.call("say", turn2Payload, ctx);
      await rig.runner.drain();

      const retriedSay = await rig.provider.call("say", turn2Payload, ctx);
      expect(retriedSay.job).toBe(job);
      await rig.runner.drain();

      const snapAfterRetry = await rig.provider.call("get", { job, after: 0 }, ctx);
      expect(countUserEventsWithText(snapAfterRetry.events, "Add microgrid reserve figures")).toBe(1);
      expect(rig.getModelCallCount() - callsAfterTurn1).toBe(1);
      expect(rig.budgetAttempts() - chargesAfterTurn1).toBe(1);

      phase = "turn3_park";
      const callsBeforeTurn3 = rig.getModelCallCount();
      const chargesBeforeTurn3 = rig.budgetAttempts();
      const turn3SayPayload = { job, text: "Package the report and ask before finalizing", requestId: "req-say-turn-3" };
      const [sayA, sayB] = await Promise.all([
        rig.provider.call("say", turn3SayPayload, ctx),
        rig.provider.call("say", turn3SayPayload, ctx),
      ]);
      expect(sayA.job).toBe(job);
      expect(sayB.job).toBe(job);
      await rig.runner.drain();

      const parked = await rig.provider.call("get", { job, after: 0 }, ctx);
      expect(parked.state).toBe("waiting_approval");
      expect(countUserEventsWithText(parked.events, "Package the report and ask before finalizing")).toBe(1);
      expect(asArray(parked.deliverables)).toHaveLength(1);
      const pendingCallId = String(asObject(parked.pending)?.callId ?? asObject(parked.question)?.callId);

      const callsBeforeApprove = rig.getModelCallCount();
      const chargesBeforeApprove = rig.budgetAttempts();
      const approvePayload = {
        job,
        callId: pendingCallId,
        allow: true,
        input: JSON.stringify({ answer: "Yes" }),
        requestId: "req-approve-turn-3",
      };
      const [appA, appB] = await Promise.all([
        rig.provider.call("approve", approvePayload, ctx),
        rig.provider.call("approve", approvePayload, ctx),
      ]);
      expect(appA.job).toBe(job);
      expect(appB.job).toBe(job);
      await rig.runner.drain();

      const retriedApprove = await rig.provider.call("approve", approvePayload, ctx);
      expect(retriedApprove.job).toBe(job);
      await rig.runner.drain();

      const finalSnap = await rig.provider.call("get", { job, after: 0 }, ctx);
      expect(finalSnap.state).toBe("done");
      expect(asArray(finalSnap.deliverables)).toHaveLength(1);
      expect(rig.getModelCallCount() - callsBeforeApprove).toBe(1);
      expect(rig.budgetAttempts() - chargesBeforeApprove).toBe(1);
      expect(rig.getModelCallCount() - callsBeforeTurn3).toBe(2);
      expect(rig.budgetAttempts() - chargesBeforeTurn3).toBe(2);
    } finally {
      await rig.cleanup();
    }
  });

  test("retrying start and say with the same requestId after an AgentStore restart on the same SQLite directory returns existing state with zero duplicate jobs or turns", async () => {
    const rig = await createIdempotencyRig((_req, callIndex) => ({
      text: `Completed turn ${callIndex}.`,
      model: "deepseek-chat",
      tokens: 30,
      cut: false,
    }));
    const ctx = { asker: ALICE, to: CITY };
    try {
      const startPayload = {
        requestId: "req-durable-start-1",
        bot: "pol",
        owner: ALICE,
        ask: "Create launch checklist",
      };
      const started = await rig.provider.call("start", startPayload, ctx);
      const job = String(started.job);
      await rig.runner.drain();

      const sayPayload = {
        job,
        text: "Add power redundancy milestones",
        requestId: "req-durable-say-1",
      };
      await rig.provider.call("say", sayPayload, ctx);
      await rig.runner.drain();

      expect(rig.getModelCallCount()).toBe(2);

      await rig.restart();

      const retriedStart = await rig.provider.call("start", startPayload, ctx);
      expect(retriedStart.job).toBe(job);

      const retriedSay = await rig.provider.call("say", sayPayload, ctx);
      expect(retriedSay.job).toBe(job);
      await rig.runner.drain();

      const listed = await rig.provider.call("list", { owner: ALICE }, ctx);
      expect(asArray(listed.jobs)).toHaveLength(1);

      const detail = await rig.provider.call("get", { job, after: 0 }, ctx);
      expect(countUserEventsWithText(detail.events, "Create launch checklist")).toBe(1);
      expect(countUserEventsWithText(detail.events, "Add power redundancy milestones")).toBe(1);
      expect(rig.getModelCallCount()).toBe(2);
    } finally {
      await rig.cleanup();
    }
  });

  test("reusing a requestId with different arguments on start, say, or mail-act is rejected with conflict and zero extra side effects", async () => {
    const rig = await createIdempotencyRig(() => ({
      text: "Steady reply.",
      model: "deepseek-chat",
      tokens: 25,
      cut: false,
    }));
    const ctx = { asker: ALICE, to: CITY };
    try {
      const started = await rig.provider.call("start", { requestId: "req-conflict-start", ask: "Original task prompt" }, ctx);
      const job = String(started.job);
      await rig.runner.drain();

      await expect(
        rig.provider.call("start", { requestId: "req-conflict-start", ask: "Different task prompt" }, ctx),
      ).rejects.toMatchObject({ word: "conflict" });

      await rig.provider.call("say", { job, requestId: "req-conflict-say", text: "Original follow-up" }, ctx);
      await rig.runner.drain();
      const callsBeforeConflict = rig.getModelCallCount();
      const chargesBeforeConflict = rig.budgetAttempts();

      await expect(rig.provider.call("say", { job, requestId: "req-conflict-say", text: "Mutated follow-up" }, ctx)).rejects.toMatchObject({
        word: "conflict",
      });

      await rig.provider.call(
        "mail-act",
        { action: "send", kind: "handoff", to: BOB, requestId: "req-conflict-mail", text: "Review stage layout" },
        ctx,
      );
      await expect(
        rig.provider.call(
          "mail-act",
          { action: "send", kind: "handoff", to: BOB, requestId: "req-conflict-mail", text: "Different mail body" },
          ctx,
        ),
      ).rejects.toMatchObject({ word: "conflict" });

      await rig.runner.drain();
      expect(rig.getModelCallCount()).toBe(callsBeforeConflict);
      expect(rig.budgetAttempts()).toBe(chargesBeforeConflict);
      const listed = await rig.provider.call("list", { owner: ALICE }, ctx);
      expect(asArray(listed.jobs)).toHaveLength(1);
      const mails = await rig.provider.call("mail-list", {}, ctx);
      expect(asArray(mails.items)).toHaveLength(1);
    } finally {
      await rig.cleanup();
    }
  });

  test("submitting two say calls with identical text and distinct requestIds executes both turns", async () => {
    const rig = await createIdempotencyRig((_req, callIndex) => ({
      text: `Health check run ${callIndex}.`,
      model: "deepseek-chat",
      tokens: 20,
      cut: false,
    }));
    const ctx = { asker: ALICE, to: CITY };
    try {
      const started = await rig.provider.call("start", { requestId: "req-distinct-0", ask: "Run initial check" }, ctx);
      const job = String(started.job);
      await rig.runner.drain();

      await rig.provider.call("say", { job, text: "Run health check again", requestId: "req-distinct-1" }, ctx);
      await rig.runner.drain();

      await rig.provider.call("say", { job, text: "Run health check again", requestId: "req-distinct-2" }, ctx);
      await rig.runner.drain();

      const detail = await rig.provider.call("get", { job, after: 0 }, ctx);
      expect(countUserEventsWithText(detail.events, "Run health check again")).toBe(2);
      expect(rig.getModelCallCount()).toBe(3);
      expect(rig.budgetAttempts()).toBe(3);
    } finally {
      await rig.cleanup();
    }
  });

  test("legacy callers omitting requestId on start, say, approve, and stop interoperate seamlessly alongside callers passing requestId", async () => {
    let releaseHold: (() => void) | undefined;
    const holdGate = new Promise<void>((resolve) => {
      releaseHold = resolve;
    });
    let step = 0;

    const rig = await createIdempotencyRig(async (req) => {
      step += 1;
      if (step === 1) {
        return { text: "Legacy start ok.", model: "deepseek-chat", tokens: 20, cut: false };
      }
      if (step === 2) {
        return {
          text: "Proposing notice.",
          model: "deepseek-chat",
          tokens: 30,
          cut: false,
          calls: [
            {
              id: "c_legacy_draft",
              type: "function",
              function: {
                name: "ask_owner",
                arguments: JSON.stringify({
                  prompt: "Publish gate schedule?",
                  options: ["Yes", "No"],
                }),
              },
            },
          ],
        };
      }
      if (step === 3) {
        return { text: "Legacy approve ok.", model: "deepseek-chat", tokens: 20, cut: false };
      }
      await Promise.race([
        holdGate,
        new Promise<void>((resolve) => req.signal?.addEventListener("abort", () => resolve(), { once: true })),
      ]);
      return { text: "Stopped turn.", model: "deepseek-chat", tokens: 10, cut: false };
    });

    const ctx = { asker: ALICE, to: CITY };
    try {
      const started = await rig.provider.call("start", { ask: "Legacy start without requestId" }, ctx);
      const job = String(started.job);
      await rig.runner.drain();

      await rig.provider.call("say", { job, text: "Draft schedule with requestId", requestId: "req-interop-say" }, ctx);
      await rig.runner.drain();

      const paused = await rig.provider.call("get", { job, after: 0 }, ctx);
      expect(paused.state).toBe("waiting_approval");

      await rig.provider.call("approve", { job, callId: "c_legacy_draft", allow: true }, ctx);
      await rig.runner.drain();

      const afterApprove = await rig.provider.call("get", { job, after: 0 }, ctx);
      expect(afterApprove.state).toBe("done");
      expect(afterApprove.text).toBe("Legacy approve ok.");

      await rig.provider.call("say", { job, text: "Long running legacy follow-up" }, ctx);
      const stopped = await rig.provider.call("stop", { job }, ctx);
      expect(stopped.state).toBe("stopped");
      releaseHold?.();
      await rig.runner.drain();
    } finally {
      releaseHold?.();
      await rig.cleanup();
    }
  });

  test("reconciles jobs, turns, model invocations, deliverables, and exact AiBudget microdollar spend with zero leaked holds or double-charges across lost responses, retries, and double-submits", async () => {
    let turnPhase: "turn1_park" | "turn2_finish" = "turn1_park";
    const rig = await createIdempotencyRig(
      () => {
        if (turnPhase === "turn1_park") {
          turnPhase = "turn2_finish";
          return {
            text: "",
            model: "deepseek-chat",
            tokens: 400,
            cut: false,
            calls: [
              {
                id: "call_audit_deliv_1",
                type: "function",
                function: {
                  name: "deliver_draft",
                  arguments: JSON.stringify({
                    kind: "report",
                    title: "Microgrid Balance Report",
                    summary: "Exact two-turn verified deliverable",
                    body: { markdown: "Substation load balanced with zero duplicate billing." },
                  }),
                },
              },
              {
                id: "call_audit_ask_1",
                type: "function",
                function: {
                  name: "ask_owner",
                  arguments: JSON.stringify({
                    prompt: "Finalize microgrid balance report?",
                    options: ["Yes", "No"],
                  }),
                },
              },
            ],
          };
        }
        return { text: "Finalized verified microgrid report.", model: "deepseek-chat", tokens: 600, cut: false };
      },
      { microsPerMillionTokens: 1_000_000 },
    );

    const ctx = { asker: ALICE, to: CITY };
    try {
      const startPayload = {
        id: "req-e2e-audit-start",
        requestId: "req-e2e-audit-start",
        ask: "Prepare and verify microgrid balance report",
      };
      const [s1, s2] = await Promise.all([rig.provider.call("start", startPayload, ctx), rig.provider.call("start", startPayload, ctx)]);
      expect(s1.job).toBe(s2.job);
      const job = String(s1.job);
      await rig.runner.drain();

      const startReceipt = await rig.provider.call("receipt", { requestId: "req-e2e-audit-start" }, ctx);
      expect(startReceipt).toMatchObject({ found: true, operation: "start", job, state: "waiting_approval" });
      const retriedStart = await rig.provider.call("start", startPayload, ctx);
      expect(retriedStart.job).toBe(job);

      expect(rig.ledger.totals(ALICE, MONTH)).toEqual({
        spent: 400,
        held: 0,
        pending: 0,
        used: 400,
      });

      const approvePayload = {
        job,
        callId: "call_audit_ask_1",
        allow: true,
        input: JSON.stringify({ answer: "Yes" }),
        requestId: "req-e2e-audit-approve",
      };
      const [app1, app2] = await Promise.all([
        rig.provider.call("approve", approvePayload, ctx),
        rig.provider.call("approve", approvePayload, ctx),
      ]);
      expect(app1.job).toBe(job);
      expect(app2.job).toBe(job);
      await rig.runner.drain();

      const approveReceipt = await rig.provider.call("receipt", { requestId: "req-e2e-audit-approve" }, ctx);
      expect(approveReceipt).toMatchObject({ found: true, operation: "approve", job, state: "done" });
      const retriedApprove = await rig.provider.call("approve", approvePayload, ctx);
      expect(retriedApprove.job).toBe(job);
      await rig.runner.drain();

      const listed = await rig.provider.call("list", { owner: ALICE }, ctx);
      const jobsCreated = (asArray(listed.jobs) ?? []).length;
      expect(jobsCreated).toBe(1);

      const finalDetail = await rig.provider.call("get", { job, after: 0 }, ctx);
      const turnsExecuted = Number(finalDetail.steps);
      const modelInvocations = rig.getModelCallCount();
      const deliverables = asArray(finalDetail.deliverables) ?? [];

      expect(finalDetail.state).toBe("done");
      expect(turnsExecuted).toBe(2);
      expect(modelInvocations).toBe(2);
      expect(deliverables).toHaveLength(1);
      expect(asObject(deliverables[0])).toMatchObject({
        kind: "report",
        title: "Microgrid Balance Report",
      });

      const totals = rig.ledger.totals(ALICE, MONTH);
      expect(totals.held).toBe(0);
      expect(totals.pending).toBe(0);
      expect(totals.spent).toBe(400 + 600);
      expect(totals.used).toBe(1_000);
      expect(rig.budgetAttempts()).toBe(2);
    } finally {
      await rig.cleanup();
    }
  });
});
