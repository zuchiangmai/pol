import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Services, Storage, svcCall } from "@pol/host";
import { asArray, asObject, KeyState, memoryLimits, Quota, QuotaLedger } from "@pol/svc-kit";
import { encode, NonceStore } from "@pol/zu";
import { describe, expect, test } from "vitest";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import type { AgentChatAnswer, AgentChatRequest } from "../src/runner.ts";
import { AgentStore, agentDbPath } from "../src/store.ts";
import { createPiVm } from "../src/testing.ts";
import { createBuiltinTools, ToolRegistry } from "../src/tools.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const ALICE = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const BOB = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";
const HOLDER_A = "did:key:z6MkhaXgBZDvotDkL5257faiztiGiC2QtKLGpbnnEGta2doK";
const HOLDER_B = "did:key:z6MkpTHR8VNsBxYAAWHut2Geadd9jSwuBV8xRoAnwWsdvktH";
const NOW = Date.UTC(2026, 5, 20, 10, 0, 0);

async function createProbeRig(
  initialScript: (req: AgentChatRequest, callIndex: number) => Promise<AgentChatAnswer> | AgentChatAnswer,
  opts?: {
    isCoordinator?: (asker: string | undefined) => boolean;
    who?: "anyone" | "resident" | "coordinator";
    microsPerMillionTokens?: number;
    maxPerPerson?: number;
  },
) {
  const dir = mkdtempSync(join(tmpdir(), "pol-redteam-agent-"));
  const vmRoot = mkdtempSync(join(tmpdir(), "pol-redteam-vm-"));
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
  const cfg = Config({
    ...(opts?.who ? { who: opts.who } : {}),
    ...(opts?.microsPerMillionTokens !== undefined ? { microsPerMillionTokens: opts.microsPerMillionTokens } : {}),
    ...(opts?.maxPerPerson !== undefined ? { maxPerPerson: opts.maxPerPerson } : {}),
  });
  const { meter } = quota.register(agentMeter(cfg));

  let script = initialScript;
  let modelCallCount = 0;
  let coordinatorPredicate = opts?.isCoordinator ?? ((asker: string | undefined) => asker === ALICE || asker === BOB);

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
      is: (asker, who) => {
        if (who === "anyone" || asker === CITY) return true;
        if (who === "resident") return asker === ALICE || asker === BOB;
        if (who === "coordinator") return coordinatorPredicate(asker);
        return false;
      },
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

  return {
    dir,
    storage,
    ledger,
    get store() {
      return current.store;
    },
    get provider() {
      return current.provider;
    },
    get runner() {
      return current.runner;
    },
    getModelCallCount: () => modelCallCount,
    setScript(next: typeof initialScript) {
      script = next;
    },
    setCoordinators(pred: (asker: string | undefined) => boolean) {
      coordinatorPredicate = pred;
    },
    async crashAndRestart() {
      current.runner.dispose();
      await current.runner.drain().catch(() => undefined);
      await current.store.close().catch(() => undefined);
      current = await openInstance();
      return current;
    },
    async cleanup() {
      current.runner.dispose();
      await current.runner.drain().catch(() => undefined);
      await current.store.close().catch(() => undefined);
      quota.ledger.close();
      storage.close();
      rmSync(dir, { recursive: true, force: true });
      rmSync(vmRoot, { recursive: true, force: true });
    },
  };
}

describe("svc-agent red-team hardening", () => {
  test("PROBE 1A-i: recovers cleanly from transient pi.commit failure on start without unhandledRejection, without bricking JobControls for other users, and reconciles orphaned receipts across restart", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (err: unknown) => {
      unhandled.push(err);
    };
    process.on("unhandledRejection", onUnhandled);
    const rig = await createProbeRig(() => ({
      text: "Completed.",
      model: "deepseek-chat",
      tokens: 20,
      cut: false,
    }));
    const aliceCtx = { asker: ALICE, to: CITY };
    const bobCtx = { asker: BOB, to: CITY };
    try {
      const controls = (rig.store as unknown as { controls: { pi: { commit: (...args: unknown[]) => Promise<unknown> } } }).controls;
      const origCommit = controls.pi.commit.bind(controls.pi);
      let failOnce = true;
      controls.pi.commit = async (...args: unknown[]) => {
        if (failOnce) {
          failOnce = false;
          throw new Error("SQLITE_BUSY: durable.sqlite locked transiently");
        }
        return origCommit(...args);
      };

      await expect(rig.provider.call("start", { requestId: "req-split-start", ask: "Important task" }, aliceCtx)).rejects.toThrow(
        "SQLITE_BUSY",
      );

      await new Promise((r) => setTimeout(r, 20));
      expect(unhandled).toHaveLength(0);

      expect(await rig.provider.call("receipt", { requestId: "req-split-start" }, aliceCtx)).toEqual({ found: false });

      const bobStarted = await rig.provider.call("start", { requestId: "req-bob-unrelated", ask: "Bob task" }, bobCtx);
      await rig.runner.drain();
      const bobSnap = await rig.provider.call("get", { job: String(bobStarted.job), after: 0 }, bobCtx);
      expect(bobSnap.state).toBe("done");
      expect(rig.getModelCallCount()).toBe(1);

      await rig.crashAndRestart();

      expect(await rig.provider.call("receipt", { requestId: "req-split-start" }, aliceCtx)).toEqual({ found: false });

      const retried = await rig.provider.call("start", { requestId: "req-split-start", ask: "Important task" }, aliceCtx);
      await rig.runner.drain();
      const receipt = await rig.provider.call("receipt", { requestId: "req-split-start" }, aliceCtx);
      const aliceSnap = await rig.provider.call("get", { job: String(retried.job), after: 0 }, aliceCtx);

      expect(aliceSnap.state).toBe("done");
      expect(aliceSnap.text).toBe("Completed.");
      expect(receipt).toMatchObject({ found: true, operation: "start", job: retried.job, state: "done" });
      expect(rig.getModelCallCount()).toBe(2);
      expect(unhandled).toHaveLength(0);
    } finally {
      await rig.cleanup();
      process.off("unhandledRejection", onUnhandled);
    }
  });

  test("PROBE 1A-ii: reconciles orphaned split-commit receipts across say, restore, approve, and stop after crash before durable.sqlite commit", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (err: unknown) => {
      unhandled.push(err);
    };
    process.on("unhandledRejection", onUnhandled);
    let park = false;
    const rig = await createProbeRig(() => {
      if (park) {
        return {
          text: "",
          model: "deepseek-chat",
          tokens: 20,
          cut: false,
          calls: [
            {
              id: "call_park_1",
              type: "function",
              function: {
                name: "ask_owner",
                arguments: JSON.stringify({ prompt: "Confirm?", options: ["Yes", "No"] }),
              },
            },
          ],
        };
      }
      return { text: "Turn done.", model: "deepseek-chat", tokens: 20, cut: false };
    });
    const aliceCtx = { asker: ALICE, to: CITY };
    try {
      const started = await rig.provider.call("start", { requestId: "req-t1", ask: "Turn 1" }, aliceCtx);
      const job = String(started.job);
      await rig.runner.drain();
      expect(rig.getModelCallCount()).toBe(1);

      const controls = (rig.store as unknown as { controls: { pi: { commit: (...args: unknown[]) => Promise<unknown> } } }).controls;
      controls.pi.commit = async () => {
        throw new Error("crash before durable.sqlite commit");
      };

      await expect(
        rig.provider.call("say", { job, text: "Turn 2 important follow-up", requestId: "req-t2-lost" }, aliceCtx),
      ).rejects.toThrow("crash before durable.sqlite commit");
      await new Promise((r) => setTimeout(r, 20));

      await rig.crashAndRestart();

      expect(await rig.provider.call("receipt", { requestId: "req-t2-lost" }, aliceCtx)).toEqual({ found: false });
      const sayRetry = await rig.provider.call("say", { job, text: "Turn 2 important follow-up", requestId: "req-t2-lost" }, aliceCtx);
      expect(sayRetry).toEqual({ job, state: "queued" });
      await rig.runner.drain();
      const sayReceipt = await rig.provider.call("receipt", { requestId: "req-t2-lost" }, aliceCtx);
      const transcript = await rig.provider.call("get", { job, after: 0 }, aliceCtx);

      expect(sayReceipt).toMatchObject({ found: true, operation: "say", job, state: "done" });
      expect(Number(sayReceipt.seq)).toBeLessThanOrEqual(rig.store.maxEventSeq(job));
      expect(rig.getModelCallCount()).toBe(2);
      expect((transcript.events as Array<{ data: string }>).some((e) => e.data.includes("Turn 2 important follow-up"))).toBe(true);

      const ckptSnap = await rig.provider.call("get", { job, after: 0 }, aliceCtx);
      const firstCkptSeq = Number(((ckptSnap.checkpoints as Array<{ seq: number }>) ?? [])[0]?.seq ?? 1);
      const controlsRestore = (rig.store as unknown as { controls: { pi: { commit: (...args: unknown[]) => Promise<unknown> } } }).controls;
      controlsRestore.pi.commit = async () => {
        throw new Error("crash during restore before durable.sqlite commit");
      };
      await expect(
        rig.provider.call("restore", { job, seq: firstCkptSeq, ask: "Restored branch", requestId: "req-restore-lost" }, aliceCtx),
      ).rejects.toThrow("crash during restore");
      await new Promise((r) => setTimeout(r, 20));

      await rig.crashAndRestart();

      expect(await rig.provider.call("receipt", { requestId: "req-restore-lost" }, aliceCtx)).toEqual({ found: false });
      await rig.provider.call("restore", { job, seq: firstCkptSeq, ask: "Restored branch", requestId: "req-restore-lost" }, aliceCtx);
      await rig.runner.drain();
      const postRestoreTranscript = await rig.provider.call("get", { job, after: 0 }, aliceCtx);
      expect((postRestoreTranscript.events as Array<{ data: string }>).some((e) => e.data.includes("Restored branch"))).toBe(true);

      park = true;
      await rig.provider.call("say", { job, text: "Park for approval", requestId: "req-t3-park" }, aliceCtx);
      await rig.runner.drain();
      expect((await rig.provider.call("get", { job, after: 0 }, aliceCtx)).state).toBe("waiting_approval");

      const controls2 = (rig.store as unknown as { controls: { pi: { commit: (...args: unknown[]) => Promise<unknown> } } }).controls;
      controls2.pi.commit = async () => {
        throw new Error("crash during approve before durable.sqlite commit");
      };
      park = false;
      await expect(
        rig.provider.call(
          "approve",
          { job, callId: "call_park_1", allow: true, input: JSON.stringify({ answer: "Yes" }), requestId: "req-approve-lost" },
          aliceCtx,
        ),
      ).rejects.toThrow("crash during approve");
      await new Promise((r) => setTimeout(r, 20));

      await rig.crashAndRestart();

      expect(await rig.provider.call("receipt", { requestId: "req-approve-lost" }, aliceCtx)).toEqual({ found: false });
      const approveRetry = await rig.provider.call(
        "approve",
        { job, callId: "call_park_1", allow: true, input: JSON.stringify({ answer: "Yes" }), requestId: "req-approve-lost" },
        aliceCtx,
      );
      expect(approveRetry).toEqual({ job, state: "queued" });
      await rig.runner.drain();
      expect((await rig.provider.call("get", { job, after: 0 }, aliceCtx)).state).toBe("done");

      park = true;
      await rig.provider.call("say", { job, text: "Park again to stop", requestId: "req-t4-park" }, aliceCtx);
      await rig.runner.drain();
      expect((await rig.provider.call("get", { job, after: 0 }, aliceCtx)).state).toBe("waiting_approval");

      const controls3 = (rig.store as unknown as { controls: { pi: { commit: (...args: unknown[]) => Promise<unknown> } } }).controls;
      controls3.pi.commit = async () => {
        throw new Error("crash during stop before durable.sqlite commit");
      };
      await expect(rig.provider.call("stop", { job, requestId: "req-stop-lost" }, aliceCtx)).rejects.toThrow("crash during stop");
      await new Promise((r) => setTimeout(r, 20));

      await rig.crashAndRestart();

      expect(await rig.provider.call("receipt", { requestId: "req-stop-lost" }, aliceCtx)).toEqual({ found: false });
      const stopRetry = await rig.provider.call("stop", { job, requestId: "req-stop-lost" }, aliceCtx);
      expect(stopRetry).toEqual({ job, state: "stopped" });
      expect((await rig.provider.call("get", { job, after: 0 }, aliceCtx)).state).toBe("stopped");
      expect(unhandled).toHaveLength(0);
    } finally {
      await rig.cleanup();
      process.off("unhandledRejection", onUnhandled);
    }
  });

  test("PROBE 1B: recovers unadmitted turns and un-signaled approvals on retry after transient admitSubmission or tx.signal errors", async () => {
    let holdModel = false;
    let releaseModel: (() => void) | undefined;
    let modelEntered: (() => void) | undefined;
    let parkApproval = false;
    const rig = await createProbeRig(async () => {
      if (parkApproval) {
        parkApproval = false;
        return {
          text: "",
          model: "deepseek-chat",
          tokens: 15,
          cut: false,
          calls: [
            {
              id: "call_sig_1",
              type: "function",
              function: {
                name: "ask_owner",
                arguments: JSON.stringify({ prompt: "Proceed?", options: ["Yes", "No"] }),
              },
            },
          ],
        };
      }
      if (holdModel) {
        modelEntered?.();
        await new Promise<void>((r) => {
          releaseModel = r;
        });
      }
      return { text: "OK", model: "deepseek-chat", tokens: 15, cut: false };
    });
    const aliceCtx = { asker: ALICE, to: CITY };
    try {
      const runnerAny = rig.runner as unknown as {
        admitSubmission: (...args: unknown[]) => Promise<unknown>;
      };
      const origAdmit = runnerAny.admitSubmission.bind(rig.runner);
      let failAdmitOnce = true;
      runnerAny.admitSubmission = async (...args: unknown[]) => {
        if (failAdmitOnce) {
          failAdmitOnce = false;
          throw new Error("transient durable.sqlite admit error");
        }
        return origAdmit(...args);
      };

      const started = await rig.provider.call("start", { requestId: "req-admit-1", ask: "Hello" }, aliceCtx);
      expect(started.state).toBe("queued");
      await rig.runner.drain();

      const afterFail = await rig.provider.call("get", { job: String(started.job), after: 0 }, aliceCtx);
      expect(afterFail.state).toBe("failed");
      expect(rig.getModelCallCount()).toBe(0);

      const retryStart = await rig.provider.call("start", { requestId: "req-admit-1", ask: "Hello" }, aliceCtx);
      expect(retryStart.job).toBe(started.job);
      expect(retryStart.state).toBe("queued");
      await rig.runner.drain();

      const afterRetryStart = await rig.provider.call("get", { job: String(started.job), after: 0 }, aliceCtx);
      expect(afterRetryStart.state).toBe("done");
      expect(afterRetryStart.text).toBe("OK");
      expect(rig.getModelCallCount()).toBe(1);

      const idempotentAfterDone = await rig.provider.call("start", { requestId: "req-admit-1", ask: "Hello" }, aliceCtx);
      expect(idempotentAfterDone).toMatchObject({ job: started.job, state: "done" });
      expect(rig.getModelCallCount()).toBe(1);

      holdModel = true;
      const enteredPromise = new Promise<void>((r) => {
        modelEntered = r;
      });
      const s2 = await rig.provider.call("start", { requestId: "req-steer-job", ask: "Long task" }, aliceCtx);
      const job2 = String(s2.job);
      await enteredPromise;

      failAdmitOnce = true;
      const steerRes = await rig.provider.call("say", { job: job2, text: "Urgent steer", requestId: "req-steer-1" }, aliceCtx);
      expect(steerRes.state).toBe("running");
      releaseModel?.();
      holdModel = false;
      await rig.runner.drain();

      const afterSteerFail = await rig.provider.call("get", { job: job2, after: 0 }, aliceCtx);
      expect(afterSteerFail.state).toBe("failed");

      const retrySteer = await rig.provider.call("say", { job: job2, text: "Urgent steer", requestId: "req-steer-1" }, aliceCtx);
      expect(retrySteer).toEqual({ job: job2, state: "queued" });
      await rig.runner.drain();

      const afterSteerRecovered = await rig.provider.call("get", { job: job2, after: 0 }, aliceCtx);
      expect(afterSteerRecovered.state).toBe("done");
      expect(await rig.provider.call("say", { job: job2, text: "Urgent steer", requestId: "req-steer-1" }, aliceCtx)).toEqual({
        job: job2,
        state: "done",
      });

      parkApproval = true;
      const s3 = await rig.provider.call("start", { requestId: "req-sig-job", ask: "Ask approval" }, aliceCtx);
      const job3 = String(s3.job);
      await rig.runner.drain();
      expect((await rig.provider.call("get", { job: job3, after: 0 }, aliceCtx)).state).toBe("waiting_approval");

      const harness = rig.store.runtime.harness;
      const origConversation = harness.conversation.bind(harness);
      let failSignalCommitOnce = true;
      harness.conversation = (async (...cArgs: Parameters<typeof origConversation>) => {
        const conv = await origConversation(...cArgs);
        if (conv && failSignalCommitOnce) {
          const origCommit = conv.commit.bind(conv);
          conv.commit = (async (...mArgs: unknown[]) => {
            if (failSignalCommitOnce) {
              failSignalCommitOnce = false;
              throw new Error("transient durable.sqlite signal commit error");
            }
            return (origCommit as (...a: unknown[]) => Promise<unknown>)(...mArgs);
          }) as typeof conv.commit;
        }
        return conv;
      }) as typeof harness.conversation;

      const appRes = await rig.provider.call(
        "approve",
        { job: job3, callId: "call_sig_1", allow: true, input: JSON.stringify({ answer: "Yes" }), requestId: "req-sig-1" },
        aliceCtx,
      );
      expect(appRes.state).toBe("queued");
      await rig.runner.drain();

      const parkedAfterSignalFail = await rig.provider.call("get", { job: job3, after: 0 }, aliceCtx);
      expect(parkedAfterSignalFail.state).toBe("waiting_approval");
      expect(await rig.provider.call("receipt", { requestId: "req-sig-1" }, aliceCtx)).toEqual({ found: false });

      const retryAppSameId = await rig.provider.call(
        "approve",
        { job: job3, callId: "call_sig_1", allow: true, input: JSON.stringify({ answer: "Yes" }), requestId: "req-sig-1" },
        aliceCtx,
      );
      expect(retryAppSameId).toEqual({ job: job3, state: "queued" });
      await rig.runner.drain();

      expect((await rig.provider.call("get", { job: job3, after: 0 }, aliceCtx)).state).toBe("done");
      expect(await rig.provider.call("receipt", { requestId: "req-sig-1" }, aliceCtx)).toMatchObject({
        found: true,
        operation: "approve",
        job: job3,
        state: "done",
      });

      const retryAppNewId = await rig.provider.call(
        "approve",
        { job: job3, callId: "call_sig_1", allow: true, input: JSON.stringify({ answer: "Yes" }), requestId: "req-sig-2" },
        aliceCtx,
      );
      expect(retryAppNewId).toEqual({ job: job3, state: "done" });
    } finally {
      releaseModel?.();
      await rig.cleanup();
    }
  });

  test("PROBE 2A: enforces live caller authorization in agent/receipt after coordinator demotion across receipts, personal bots, mail-act, and legacy fallback", async () => {
    let holdCityJob = true;
    let releaseCityJob: (() => void) | undefined;
    const rig = await createProbeRig(
      async () => {
        if (holdCityJob) {
          holdCityJob = false;
          await new Promise<void>((r) => {
            releaseCityJob = r;
          });
        }
        return {
          text: "Secret city report.",
          model: "deepseek-chat",
          tokens: 20,
          cut: false,
        };
      },
      {
        who: "resident",
        isCoordinator: (asker) => asker === ALICE || asker === BOB,
      },
    );
    const aliceCtx = { asker: ALICE, to: CITY };
    const bobCtx = { asker: BOB, to: CITY };
    try {
      const cityStarted = await rig.provider.call("start", { requestId: "req-city-secret", owner: CITY, ask: "Run city audit" }, aliceCtx);
      const cityJob = String(cityStarted.job);

      const botStarted = await rig.provider.call(
        "start",
        { requestId: "req-alice-bot", bot: "pol", owner: ALICE, ask: "Personal bot task" },
        aliceCtx,
      );
      const botJob = String(botStarted.job);

      rig.store.createJob({
        city: CITY,
        asker: ALICE,
        owner: ALICE,
        bot: "pol",
        clientId: "req-legacy-bot",
        ask: "Legacy bot job",
        slot: "main",
        think: false,
        now: NOW,
      });

      await rig.provider.call(
        "mail-act",
        { action: "send", kind: "ask", to: BOB, text: "Coordinator note", requestId: "req-alice-mail" },
        aliceCtx,
      );

      rig.setCoordinators((asker) => asker === BOB);

      await rig.provider.call("stop", { job: cityJob }, bobCtx);
      releaseCityJob?.();
      await rig.runner.drain();

      await expect(rig.provider.call("get", { job: cityJob, after: 0 }, aliceCtx)).rejects.toMatchObject({ word: "none" });
      await expect(rig.provider.call("get", { job: botJob, after: 0 }, aliceCtx)).rejects.toMatchObject({ word: "deny" });
      await expect(
        rig.provider.call("start", { requestId: "req-city-secret", owner: CITY, ask: "Run city audit" }, aliceCtx),
      ).rejects.toMatchObject({ word: "deny" });

      expect(await rig.provider.call("receipt", { requestId: "req-city-secret" }, aliceCtx)).toEqual({ found: false });
      expect(await rig.provider.call("receipt", { requestId: "req-alice-bot" }, aliceCtx)).toEqual({ found: false });
      expect(await rig.provider.call("receipt", { requestId: "req-legacy-bot" }, aliceCtx)).toEqual({ found: false });
      expect(await rig.provider.call("receipt", { requestId: "req-alice-mail" }, aliceCtx)).toEqual({ found: false });
    } finally {
      releaseCityJob?.();
      await rig.cleanup();
    }
  });

  test("PROBE 2B: isolates delegated passes by holder and cap on agent_receipts, agent/start, and lossless v0.3.200 SQLite schema migration", async () => {
    const migDir = mkdtempSync(join(tmpdir(), "pol-receipt-mig-"));
    try {
      const dbPath = agentDbPath(migDir);
      const rawDb = new DatabaseSync(dbPath);
      rawDb.exec(`
        create table agent_receipts (
          city          text not null,
          asker         text not null,
          request_id    text not null,
          operation     text not null,
          payload_hash  text not null,
          job_id        text,
          event_seq     integer,
          restored_seq  integer,
          response_json text not null,
          created_at    integer not null,
          primary key (city, asker, request_id)
        ) strict;
      `);
      rawDb
        .prepare(
          `insert into agent_receipts (
            city, asker, request_id, operation, payload_hash, job_id, event_seq, restored_seq, response_json, created_at
          ) values (?, ?, ?, 'mail-act', 'h1', null, null, null, '{"item":{"id":"m1"}}', ?)`,
        )
        .run(CITY, ALICE, "legacy-3col-req", NOW);
      rawDb.close();

      const upgraded = await AgentStore.open(dbPath);
      expect(upgraded.getReceipt(CITY, ALICE, "legacy-3col-req")).toMatchObject({
        city: CITY,
        asker: ALICE,
        holder: "",
        cap: "",
        requestId: "legacy-3col-req",
        operation: "mail-act",
      });
      expect(upgraded.getReceipt(CITY, ALICE, "legacy-3col-req", { holder: HOLDER_A, cap: "cap-a" })).toBeUndefined();
      await upgraded.close();
    } finally {
      rmSync(migDir, { recursive: true, force: true });
    }

    const rig = await createProbeRig(() => ({
      text: "Pass turn done.",
      model: "deepseek-chat",
      tokens: 15,
      cut: false,
    }));
    const cityPassACtx = { asker: CITY, holder: HOLDER_A, cap: "cid-pass-a", to: CITY };
    const cityPassBCtx = { asker: CITY, holder: HOLDER_B, cap: "cid-pass-b", to: CITY };
    const aliceHumanCtx = { asker: ALICE, to: CITY };
    const alicePassCtx = { asker: ALICE, holder: HOLDER_A, cap: "cid-alice-narrow-pass", to: CITY };
    try {
      const jobA = await rig.provider.call("start", { requestId: "daily-digest", owner: CITY, ask: "Generate digest" }, cityPassACtx);
      await rig.runner.drain();

      const jobB = await rig.provider.call("start", { requestId: "daily-digest", owner: CITY, ask: "Generate digest" }, cityPassBCtx);
      await rig.runner.drain();

      expect(jobB.job).not.toBe(jobA.job);
      expect((await rig.provider.call("get", { job: String(jobA.job), after: 0 }, cityPassACtx)).state).toBe("done");
      expect((await rig.provider.call("get", { job: String(jobB.job), after: 0 }, cityPassBCtx)).state).toBe("done");
      await expect(rig.provider.call("get", { job: String(jobA.job), after: 0 }, cityPassBCtx)).rejects.toMatchObject({ word: "deny" });

      expect(await rig.provider.call("receipt", { requestId: "daily-digest" }, cityPassACtx)).toMatchObject({
        found: true,
        job: jobA.job,
      });
      expect(await rig.provider.call("receipt", { requestId: "daily-digest" }, cityPassBCtx)).toMatchObject({
        found: true,
        job: jobB.job,
      });

      const humanJob = await rig.provider.call(
        "start",
        { requestId: "alice-req-1", bot: "pol", ask: "Private diary summary" },
        aliceHumanCtx,
      );
      await rig.runner.drain();

      const passJob = await rig.provider.call(
        "start",
        { requestId: "alice-req-1", bot: "pol", ask: "Private diary summary" },
        alicePassCtx,
      );
      await rig.runner.drain();

      expect(passJob.job).not.toBe(humanJob.job);
      await expect(rig.provider.call("get", { job: String(humanJob.job), after: 0 }, alicePassCtx)).rejects.toMatchObject({
        word: "deny",
      });
      expect(asArray((await rig.provider.call("list", {}, alicePassCtx)).jobs)?.map((j) => asObject(j)?.job)).toEqual([passJob.job]);
    } finally {
      await rig.cleanup();
    }
  });

  test("PROBE 2C: includes all semantic and security-relevant parameters in payloadHash on start and say and rejects mutations with conflict", async () => {
    const rig = await createProbeRig(() => ({
      text: "Done.",
      model: "deepseek-chat",
      tokens: 10,
      cut: false,
    }));
    const aliceCtx = { asker: ALICE, to: CITY };
    try {
      const first = await rig.provider.call(
        "start",
        { requestId: "req-hash-omission", bot: "pol", ask: "Hello", plugins: ["post"], soul: "Persona A", replyMode: "chat" },
        aliceCtx,
      );
      const job = String(first.job);
      await rig.runner.drain();

      const exactReplay = await rig.provider.call(
        "start",
        { requestId: "req-hash-omission", bot: "pol", ask: "Hello", plugins: ["post"], soul: "Persona A", replyMode: "chat" },
        aliceCtx,
      );
      expect(exactReplay.job).toBe(job);

      await expect(
        rig.provider.call(
          "start",
          { requestId: "req-hash-omission", bot: "pol", ask: "Hello", plugins: ["garden"], soul: "Persona A", replyMode: "chat" },
          aliceCtx,
        ),
      ).rejects.toMatchObject({ word: "conflict" });

      await expect(
        rig.provider.call(
          "start",
          { requestId: "req-hash-omission", bot: "pol", ask: "Hello", plugins: ["post"], soul: "Persona B", replyMode: "chat" },
          aliceCtx,
        ),
      ).rejects.toMatchObject({ word: "conflict" });

      await expect(
        rig.provider.call(
          "start",
          { requestId: "req-hash-omission", bot: "pol", ask: "Hello", plugins: ["post"], soul: "Persona A", replyMode: "messages" },
          aliceCtx,
        ),
      ).rejects.toMatchObject({ word: "conflict" });

      await rig.provider.call(
        "say",
        {
          job,
          text: "Continue",
          requestId: "req-say-hash-omission",
          soul: "Persona C",
          botGrants: { bot: "pol", plugins: ["post"], uses: ["records"] },
        },
        aliceCtx,
      );
      await rig.runner.drain();

      await expect(
        rig.provider.call(
          "say",
          {
            job,
            text: "Continue",
            requestId: "req-say-hash-omission",
            soul: "Persona D",
            botGrants: { bot: "pol", plugins: ["post"], uses: ["records"] },
          },
          aliceCtx,
        ),
      ).rejects.toMatchObject({ word: "conflict" });

      await expect(
        rig.provider.call(
          "say",
          {
            job,
            text: "Continue",
            requestId: "req-say-hash-omission",
            soul: "Persona C",
            botGrants: { bot: "pol", plugins: ["garden"], uses: ["records"] },
          },
          aliceCtx,
        ),
      ).rejects.toMatchObject({ word: "conflict" });

      expect(rig.store.getJob(job)?.soul).toBe("Persona C");
      expect(rig.store.getJob(job)?.plugins).toEqual(["post"]);
    } finally {
      await rig.cleanup();
    }
  });

  test("PROBE 3A & 3B: cleans up withRequestLock Map entries synchronously and returns 401 without x-zu-svc-missing on unauthenticated SSE agent/get", async () => {
    const rig = await createProbeRig(
      () => ({
        text: "Done.",
        model: "deepseek-chat",
        tokens: 10,
        cut: false,
      }),
      { who: "anyone" },
    );
    const aliceCtx = { asker: ALICE, to: CITY };
    const bobCtx = { asker: BOB, to: CITY };
    try {
      for (let i = 0; i < 500; i++) {
        await rig.runner.withRequestLock(ALICE, `ok-${i}`, async () => i);
        await rig.runner
          .withRequestLock(ALICE, `err-${i}`, async () => {
            throw new Error("boom");
          })
          .catch(() => undefined);
      }
      const lockSize = (rig.runner as unknown as { requestLocks: Map<string, unknown> }).requestLocks.size;
      expect(lockSize).toBe(0);

      const services = new Services();
      services.load(CITY, rig.provider);
      const sseReq = new Request("http://127.0.0.1/.well-known/zu-svc/agent/get", {
        method: "POST",
        headers: {
          "content-type": "application/cbor",
          accept: "text/event-stream",
        },
        body: encode({ job: "ag_123" }).slice(),
      });
      const sseRes = await svcCall.handle(sseReq, "agent/get", {
        services,
        keys: { isCurrentKey: () => false, isKeyOf: () => false },
        nonces: new NonceStore(),
      });
      expect(sseRes.status).toBe(401);
      expect(sseRes.headers.get("www-authenticate")).toBe("Zu");
      expect(sseRes.headers.get("x-zu-svc-missing")).toBeNull();

      const sent = await rig.provider.call(
        "mail-act",
        { action: "send", kind: "ask", to: BOB, text: "Ping", requestId: "req-mail-valid" },
        aliceCtx,
      );
      const mailId = String(asObject(sent.item)?.id);
      const declinedEmptyReq = await rig.provider.call("mail-act", { action: "decline", id: mailId, requestId: "   " }, bobCtx);
      expect(asObject(declinedEmptyReq.item)?.state).toBe("declined");
    } finally {
      await rig.cleanup();
    }
  });

  test("PROBE 4 & 5A: leaves receipt clean on pre-commit transient failure and preserves per-turn and stop outcomes in agent/receipt after a later turn fails", async () => {
    let phase: "ok" | "hold" | "fail_turn4" = "ok";
    let releaseHold: (() => void) | undefined;
    let enteredHold: (() => void) | undefined;
    const rig = await createProbeRig(async (req) => {
      if (phase === "fail_turn4") {
        throw new Error("provider 503 outage in turn 4");
      }
      if (phase === "hold") {
        enteredHold?.();
        await new Promise<void>((resolve) => {
          releaseHold = resolve;
          req.signal?.addEventListener("abort", () => resolve(), { once: true });
        });
      }
      return { text: "Success.", model: "deepseek-chat", tokens: 100, cut: false };
    });
    const aliceCtx = { asker: ALICE, to: CITY };
    try {
      const rev0 = rig.ledger.revision();
      rig.ledger.configure({ by: CITY, key: ALICE, revision: rev0, amount: 0, reason: "pause budget" });

      await expect(
        rig.provider.call("start", { requestId: "req-transient-budget", ask: "Try while paused" }, aliceCtx),
      ).rejects.toMatchObject({ word: "full" });
      expect(await rig.provider.call("receipt", { requestId: "req-transient-budget" }, aliceCtx)).toEqual({ found: false });

      rig.ledger.configure({ by: CITY, key: ALICE, revision: rig.ledger.revision(), amount: 50_000, reason: "unpause" });
      const recoveredStart = await rig.provider.call("start", { requestId: "req-transient-budget", ask: "Try while paused" }, aliceCtx);
      const job = String(recoveredStart.job);
      await rig.runner.drain();

      await rig.provider.call("say", { job, text: "Turn 2 succeeds", requestId: "req-turn2-ok" }, aliceCtx);
      await rig.runner.drain();
      expect((await rig.provider.call("receipt", { requestId: "req-turn2-ok" }, aliceCtx)).state).toBe("done");

      phase = "hold";
      const holdEntered = new Promise<void>((resolve) => {
        enteredHold = resolve;
      });
      await rig.provider.call("say", { job, text: "Turn 3 stopped mid-run", requestId: "req-turn3-stopped" }, aliceCtx);
      await holdEntered;
      const stopRes = await rig.provider.call("stop", { job, requestId: "req-stop-active" }, aliceCtx);
      expect(stopRes).toEqual({ job, state: "stopped" });
      releaseHold?.();
      await rig.runner.drain();

      phase = "fail_turn4";
      await rig.provider.call("say", { job, text: "Turn 4 fails", requestId: "req-turn4-fail" }, aliceCtx);
      await rig.runner.drain();

      expect((await rig.provider.call("receipt", { requestId: "req-transient-budget" }, aliceCtx)).state).toBe("done");
      expect((await rig.provider.call("receipt", { requestId: "req-turn2-ok" }, aliceCtx)).state).toBe("done");
      expect((await rig.provider.call("receipt", { requestId: "req-turn3-stopped" }, aliceCtx)).state).toBe("stopped");
      expect((await rig.provider.call("receipt", { requestId: "req-stop-active" }, aliceCtx)).state).toBe("stopped");
      expect((await rig.provider.call("receipt", { requestId: "req-turn4-fail" }, aliceCtx)).state).toBe("failed");
    } finally {
      releaseHold?.();
      await rig.cleanup();
    }
  });
});
