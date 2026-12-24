import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ConversationId } from "@earendil-works/pi-durable";
import { description } from "@pol/contract/svc/agent";
import { Storage } from "@pol/host";
import { asArray, asObject, KeyState, memoryLimits, Quota, QuotaLedger } from "@pol/svc-kit";
import { retOf, valueProblem } from "@pol/zu";
import { describe, expect, test } from "vitest";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import { clientSubmissionKey } from "../src/pi-extensions.ts";
import type { AgentChatAnswer, AgentChatRequest } from "../src/runner.ts";
import { AgentStore, agentDbPath } from "../src/store.ts";
import { createPiVm } from "../src/testing.ts";
import { createBuiltinTools, ToolRegistry } from "../src/tools.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const ALICE = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const BOB = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";
const NOW = Date.UTC(2026, 5, 20, 10, 0, 0);

async function createReceiptRig(initialScript: (req: AgentChatRequest, callIndex: number) => Promise<AgentChatAnswer> | AgentChatAnswer) {
  const dir = mkdtempSync(join(tmpdir(), "pol-agent-receipts-"));
  const vmRoot = mkdtempSync(join(tmpdir(), "pol-agent-receipts-vm-"));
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
  const cfg = Config({});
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
        bots: [
          { id: "pol", name: "Pol", prompt: "Assist clearly.", icon: "star", removed: false, updatedAt: 1 },
          { id: "review", name: "Reviewer", prompt: "Review notes.", icon: "star", removed: false, updatedAt: 1 },
        ],
      }),
    );
  };
  saveRoster(ALICE);
  saveRoster(BOB);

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
    getModelCallCount: () => modelCallCount,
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

describe("svc-agent durable receipts, event requestId stamping, and legacy fallback", () => {
  test("records durable receipts and event requestIds across start, say, approve, restore, and stop, and survives store restart", async () => {
    let phase: "start" | "park" | "after_approve" | "after_restore" | "hold" = "start";
    let releaseHold: (() => void) | undefined;
    const holdGate = new Promise<void>((resolve) => {
      releaseHold = resolve;
    });
    const rig = await createReceiptRig(async (req) => {
      if (phase === "start") {
        return { text: "Initial turn done.", model: "deepseek-chat", tokens: 20, cut: false };
      }
      if (phase === "park") {
        phase = "after_approve";
        return {
          text: "",
          model: "deepseek-chat",
          tokens: 30,
          cut: false,
          calls: [
            {
              id: "call_q_1",
              type: "function",
              function: {
                name: "ask_owner",
                arguments: JSON.stringify({ prompt: "Approve schedule?", options: ["Approve", "Reject"] }),
              },
            },
          ],
        };
      }
      if (phase === "after_approve") {
        return { text: "Schedule approved.", model: "deepseek-chat", tokens: 25, cut: false };
      }
      if (phase === "after_restore") {
        return { text: "Restored branch complete.", model: "deepseek-chat", tokens: 25, cut: false };
      }
      await Promise.race([
        holdGate,
        new Promise<void>((resolve) => req.signal?.addEventListener("abort", () => resolve(), { once: true })),
      ]);
      return { text: "Aborted.", model: "deepseek-chat", tokens: 10, cut: false };
    });

    const aliceCtx = { asker: ALICE, to: CITY };
    const bobCtx = { asker: BOB, to: CITY };
    try {
      const missing = await rig.provider.call("receipt", { requestId: "req-never-seen" }, aliceCtx);
      expect(missing).toEqual({ found: false });
      expect(valueProblem(retOf(description, "receipt"), missing)).toBeUndefined();

      await expect(rig.provider.call("start", { id: "id-a", requestId: "id-b", ask: "Mismatched ids" }, aliceCtx)).rejects.toMatchObject({
        word: "bad",
      });

      const started = await rig.provider.call(
        "start",
        { id: "req-start-full", requestId: "req-start-full", ask: "Draft schedule" },
        aliceCtx,
      );
      const job = String(started.job);
      await rig.runner.drain();

      await expect(
        rig.provider.call("start", { requestId: "req-start-full", ask: "Draft schedule", role: "editor" }, aliceCtx),
      ).rejects.toMatchObject({ word: "conflict" });
      await expect(
        rig.provider.call(
          "start",
          {
            requestId: "req-start-full",
            ask: "Draft schedule",
            attachments: [{ name: "extra.txt", mime: "text/plain", text: "added" }],
          },
          aliceCtx,
        ),
      ).rejects.toMatchObject({ word: "conflict" });

      const durableStorage = await rig.store.openDurableStorage();
      const jobRow = rig.store.getJob(job);
      if (!jobRow?.conversationId) throw new Error("Missing conversationId");
      const piSubStart = await durableStorage.submissionByRequest(
        jobRow.conversationId as ConversationId,
        clientSubmissionKey(ALICE, "req-start-full"),
        BACKGROUND_CONTEXT,
      );
      expect(piSubStart?.requestId).toBe(clientSubmissionKey(ALICE, "req-start-full"));
      const startEntryId = piSubStart?.type === "input" && piSubStart.entry !== undefined ? Number(piSubStart.entry) : undefined;
      expect(typeof startEntryId).toBe("number");

      const startReceipt = await rig.provider.call("receipt", { requestId: "req-start-full" }, aliceCtx);
      expect(valueProblem(retOf(description, "receipt"), startReceipt)).toBeUndefined();
      expect(startReceipt).toEqual({
        found: true,
        operation: "start",
        job,
        state: "done",
        seq: 1,
        entryId: startEntryId,
        createdAt: NOW,
      });
      expect(await rig.provider.call("receipt", { requestId: "req-start-full" }, bobCtx)).toEqual({ found: false });

      phase = "park";
      await rig.provider.call("say", { job, text: "Ask before publishing", requestId: "req-say-full" }, aliceCtx);
      await rig.runner.drain();

      await rig.restart();

      const approveArgs = {
        job,
        callId: "call_q_1",
        allow: true,
        input: JSON.stringify({ answer: "Approve" }),
        requestId: "req-approve-full",
      };
      await rig.provider.call("approve", approveArgs, aliceCtx);
      await rig.runner.drain();

      const idempotentByRequestId = await rig.provider.call("approve", approveArgs, aliceCtx);
      expect(idempotentByRequestId).toEqual({ job, state: "done" });

      const idempotentByPriorResolutionWithNewReqId = await rig.provider.call(
        "approve",
        {
          ...approveArgs,
          requestId: "req-approve-followup-probe",
        },
        aliceCtx,
      );
      expect(idempotentByPriorResolutionWithNewReqId).toEqual({ job, state: "done" });

      await expect(
        rig.provider.call(
          "approve",
          {
            job,
            callId: "call_q_1",
            allow: true,
            input: JSON.stringify({ answer: "Approve" }),
          },
          aliceCtx,
        ),
      ).rejects.toMatchObject({ word: "bad" });

      const callsBeforeApproveConflicts = rig.getModelCallCount();
      await expect(
        rig.provider.call(
          "approve",
          {
            job,
            callId: "call_q_1",
            allow: false,
          },
          aliceCtx,
        ),
      ).rejects.toMatchObject({ word: "conflict" });

      await expect(
        rig.provider.call(
          "approve",
          {
            ...approveArgs,
            allow: false,
          },
          aliceCtx,
        ),
      ).rejects.toMatchObject({ word: "conflict" });
      expect(rig.getModelCallCount()).toBe(callsBeforeApproveConflicts);

      const sayReceipt = await rig.provider.call("receipt", { requestId: "req-say-full" }, aliceCtx);
      expect(valueProblem(retOf(description, "receipt"), sayReceipt)).toBeUndefined();
      expect(sayReceipt).toMatchObject({ found: true, operation: "say", job, state: "done" });
      expect(typeof sayReceipt.seq).toBe("number");

      const approveReceipt = await rig.provider.call("receipt", { requestId: "req-approve-full" }, aliceCtx);
      expect(valueProblem(retOf(description, "receipt"), approveReceipt)).toBeUndefined();
      expect(approveReceipt).toMatchObject({ found: true, operation: "approve", job, state: "done" });
      expect(typeof approveReceipt.seq).toBe("number");

      await rig.restart();

      const snapAfterRestart = await rig.provider.call("get", { job, after: 0 }, aliceCtx);
      const events = (asArray(snapAfterRestart.events) ?? []).map(asObject);
      expect(events.some((ev) => ev?.kind === "user" && ev.requestId === "req-start-full")).toBe(true);
      expect(events.some((ev) => ev?.kind === "user" && ev.requestId === "req-say-full")).toBe(true);
      expect(events.some((ev) => ev?.kind === "approval_res" && ev.requestId === "req-approve-full")).toBe(true);

      const ckpts = asArray(snapAfterRestart.checkpoints) ?? [];
      const firstCkptSeq = Number(asObject(ckpts[0])?.seq ?? 1);
      phase = "after_restore";
      const restorePayload = {
        job,
        seq: firstCkptSeq,
        ask: "Branch from first checkpoint",
        requestId: "req-restore-full",
      };
      const [restA, restB] = await Promise.all([
        rig.provider.call("restore", restorePayload, aliceCtx),
        rig.provider.call("restore", restorePayload, aliceCtx),
      ]);
      expect(restA).toEqual(restB);
      await rig.runner.drain();

      await expect(rig.provider.call("restore", { ...restorePayload, ask: "Mutated restore prompt" }, aliceCtx)).rejects.toMatchObject({
        word: "conflict",
      });

      const restoreReceipt = await rig.provider.call("receipt", { requestId: "req-restore-full" }, aliceCtx);
      expect(valueProblem(retOf(description, "receipt"), restoreReceipt)).toBeUndefined();
      expect(restoreReceipt).toMatchObject({
        found: true,
        operation: "restore",
        job,
        state: "done",
        restoredSeq: firstCkptSeq,
      });

      phase = "hold";
      await rig.provider.call("say", { job, text: "Hold open", requestId: "req-say-hold" }, aliceCtx);
      const [stopA, stopB] = await Promise.all([
        rig.provider.call("stop", { job, requestId: "req-stop-full" }, aliceCtx),
        rig.provider.call("stop", { job, requestId: "req-stop-full" }, aliceCtx),
      ]);
      expect(stopA).toEqual({ job, state: "stopped" });
      expect(stopB).toEqual({ job, state: "stopped" });
      releaseHold?.();
      await rig.runner.drain();

      const retriedStop = await rig.provider.call("stop", { job, requestId: "req-stop-full" }, aliceCtx);
      expect(retriedStop).toEqual({ job, state: "stopped" });
      await expect(rig.provider.call("stop", { job: "ag_different", requestId: "req-stop-full" }, aliceCtx)).rejects.toMatchObject({
        word: "conflict",
      });

      const stopReceipt = await rig.provider.call("receipt", { requestId: "req-stop-full" }, aliceCtx);
      expect(valueProblem(retOf(description, "receipt"), stopReceipt)).toBeUndefined();
      expect(stopReceipt).toEqual({
        found: true,
        operation: "stop",
        job,
        state: "stopped",
        createdAt: NOW,
      });
    } finally {
      releaseHold?.();
      await rig.cleanup();
    }
  });

  test("extends durable receipts and conflict checks across all mail-act actions and supports pre-upgrade legacy clientId fallback", async () => {
    const rig = await createReceiptRig(() => ({
      text: "Private specialist analysis.",
      model: "deepseek-chat",
      tokens: 30,
      cut: false,
    }));
    const aliceCtx = { asker: ALICE, to: CITY };
    const bobCtx = { asker: BOB, to: CITY };
    try {
      const legacy = rig.store.createJob({
        city: CITY,
        asker: ALICE,
        clientId: "legacy-pre-upgrade-id",
        ask: "Pre-upgrade task",
        slot: "main",
        think: false,
        now: NOW - 1000,
      });
      rig.store.finishJob(legacy.job.id, { state: "done", steps: 1, tokens: 10, verified: true }, NOW - 500, {
        text: "Legacy done",
      });

      const legacyReceipt = await rig.provider.call("receipt", { requestId: "legacy-pre-upgrade-id" }, aliceCtx);
      expect(valueProblem(retOf(description, "receipt"), legacyReceipt)).toBeUndefined();
      expect(legacyReceipt).toEqual({
        found: true,
        operation: "start",
        job: legacy.job.id,
        state: "done",
        createdAt: NOW - 1000,
      });

      const sent = await rig.provider.call(
        "mail-act",
        { action: "send", kind: "ask", to: BOB, text: "Check transformer load", requestId: "req-mail-send-1" },
        aliceCtx,
      );
      const mailId = String(asObject(sent.item)?.id);

      const acceptPayload = { action: "accept", id: mailId, bot: "review", requestId: "req-mail-accept-1" };
      const [accA, accB] = await Promise.all([
        rig.provider.call("mail-act", acceptPayload, bobCtx),
        rig.provider.call("mail-act", acceptPayload, bobCtx),
      ]);
      expect(accA).toEqual(accB);
      await expect(rig.provider.call("mail-act", { ...acceptPayload, bot: "pol" }, bobCtx)).rejects.toMatchObject({ word: "conflict" });
      await rig.runner.drain();
      expect(rig.getModelCallCount()).toBe(1);

      const replyPayload = { action: "reply", id: mailId, text: "Load is within spec.", requestId: "req-mail-reply-1" };
      await rig.provider.call("mail-act", replyPayload, bobCtx);
      await expect(rig.provider.call("mail-act", { ...replyPayload, text: "Mutated reply" }, bobCtx)).rejects.toMatchObject({
        word: "conflict",
      });

      const mailSendReceipt = await rig.provider.call("receipt", { requestId: "req-mail-send-1" }, aliceCtx);
      expect(valueProblem(retOf(description, "receipt"), mailSendReceipt)).toBeUndefined();
      expect(mailSendReceipt).toMatchObject({
        found: true,
        operation: "mail-act",
        item: { id: mailId, state: "replied", reply: "Load is within spec.", job: "", answer: "" },
        createdAt: NOW,
      });

      const mailAcceptReceipt = await rig.provider.call("receipt", { requestId: "req-mail-accept-1" }, bobCtx);
      expect(valueProblem(retOf(description, "receipt"), mailAcceptReceipt)).toBeUndefined();
      expect(mailAcceptReceipt).toMatchObject({
        found: true,
        operation: "mail-act",
        item: { id: mailId, state: "replied", answer: "Private specialist analysis." },
        createdAt: NOW,
      });
    } finally {
      await rig.cleanup();
    }
  });
});
