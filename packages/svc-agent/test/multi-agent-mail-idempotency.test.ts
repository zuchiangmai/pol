import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KeyState, memoryLimits, Quota, QuotaLedger } from "@pol/svc-kit";
import { isValueMap, type ValueMap } from "@pol/zu";
import { describe, expect, onTestFinished, test, vi } from "vitest";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import type { AgentChatAnswer, AgentChatRequest } from "../src/runner.ts";
import { AgentStore, agentDbPath } from "../src/store.ts";
import { createBuiltinTools, ToolRegistry } from "../src/tools.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const ALICE = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const BOB = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";
const DELEGATE = "did:zu:dddddddddddddddddddddddd";

async function createMultiAgentRig() {
  const dir = mkdtempSync(join(tmpdir(), "pol-multi-mail-"));
  const store = await AgentStore.open(agentDbPath(dir));
  const quota = new Quota({
    ledger: new QuotaLedger(":memory:"),
    limits: memoryLimits(),
    ai: { city: CITY, roles: () => [], aliases: () => new Map() },
  });
  const ledger = quota.ai;
  if (!ledger) throw new Error("Missing quota AI ledger");
  const config = Config({});
  const { meter } = quota.register(agentMeter(config));
  const coordinators = new Set([ALICE, BOB]);

  const saveRoster = (owner: string) => {
    const key = { city: CITY, owner };
    store.rosters.save(
      key,
      store.rosters.read(key).revision,
      JSON.stringify({
        main: "demos",
        groups: {},
        bots: [
          { id: "ops", name: "Ops Specialist", prompt: "Inspect harbor voltage.", icon: "star", removed: false, updatedAt: 1 },
          { id: "legal", name: "Legal Specialist", prompt: "Check maritime bylaws.", icon: "book", removed: false, updatedAt: 1 },
        ],
      }),
    );
  };
  saveRoster(ALICE);
  saveRoster(BOB);

  const getSandbox = () => undefined;
  const specialistRuns: string[] = [];
  const chat = vi.fn(async (req: AgentChatRequest): Promise<AgentChatAnswer> => {
    const serialized = JSON.stringify(req);
    const firstMsg = req.messages[0]?.content ?? "";
    if (firstMsg.includes("independently reviewing")) {
      return { text: "{}", model: "test", tokens: 40, cut: false };
    }
    specialistRuns.push(serialized);
    return {
      text: serialized.includes("Ops Specialist") ? "Ops confirmed 231V steady." : "Bylaw section 4 applies.",
      model: "test",
      tokens: 90,
      cut: false,
    };
  });

  const active = agentProvider({
    store,
    city: CITY,
    config,
    ledger,
    meter,
    keys: new KeyState("mock"),
    tools: new ToolRegistry(createBuiltinTools({ getSandbox, sandboxTimeoutMs: config.sandboxTimeoutMs })),
    is: (did) => Boolean(did && coordinators.has(did)),
    getSandbox,
    completer: { provider: "Mock", model: "test", chat },
  });

  onTestFinished(async () => {
    active.runner.dispose();
    await active.runner.drain();
    await store.close();
    quota.ledger.close();
    rmSync(dir, { force: true, recursive: true });
  });

  return { store, provider: active.provider, runner: active.runner, mail: active.runner.mail, specialistRuns };
}

function itemOf(res: ValueMap): ValueMap {
  if (!isValueMap(res.item)) throw new Error("Expected mail item record");
  return res.item;
}

describe("multi-agent specialist mail-act, pass isolation, and cross-owner inline handoff idempotency", () => {
  test("same-owner specialist mail-act deduplicates concurrent and retried requestId to 1 specialist job, updates live replied state in receipt, and enforces (holder, cap) pass scope isolation", async () => {
    const rig = await createMultiAgentRig();
    const aliceCtx = { asker: ALICE, to: CITY };

    const [first, duplicate] = await Promise.all([
      rig.provider.call(
        "mail-act",
        {
          action: "send",
          requestId: "req-same-owner-ops-1",
          to: ALICE,
          bot: "ops",
          kind: "ask",
          text: "Verify pier 2 voltage",
        },
        aliceCtx,
      ),
      rig.provider.call(
        "mail-act",
        {
          action: "send",
          requestId: "req-same-owner-ops-1",
          to: ALICE,
          bot: "ops",
          kind: "ask",
          text: "Verify pier 2 voltage",
        },
        aliceCtx,
      ),
    ]);

    const firstItem = itemOf(first);
    const duplicateItem = itemOf(duplicate);
    expect(firstItem.id).toBe(duplicateItem.id);
    await rig.runner.drain();

    expect(rig.specialistRuns).toHaveLength(1);
    const aliceListed = await rig.provider.call("list", { owner: ALICE, limit: 20 }, aliceCtx);
    expect(aliceListed.jobs).toEqual([]);
    const opsJob = rig.store.getOwnedJob(CITY, ALICE, String(firstItem.job));
    expect(opsJob?.bot).toBe("ops");
    expect(opsJob?.state).toBe("done");

    const replayAfterSettle = await rig.provider.call(
      "mail-act",
      {
        action: "send",
        requestId: "req-same-owner-ops-1",
        to: ALICE,
        bot: "ops",
        kind: "ask",
        text: "Verify pier 2 voltage",
      },
      aliceCtx,
    );
    expect(replayAfterSettle.item).toMatchObject({
      id: firstItem.id,
      state: "replied",
      reply: "Ops confirmed 231V steady.",
    });
    expect(rig.specialistRuns).toHaveLength(1);

    const directReceipt = await rig.provider.call("receipt", { requestId: "req-same-owner-ops-1" }, aliceCtx);
    expect(directReceipt).toMatchObject({
      found: true,
      item: { id: firstItem.id },
    });

    await expect(
      rig.provider.call(
        "mail-act",
        {
          action: "send",
          requestId: "req-same-owner-ops-1",
          to: ALICE,
          bot: "legal",
          kind: "ask",
          text: "Verify pier 2 voltage",
        },
        aliceCtx,
      ),
    ).rejects.toMatchObject({ word: "conflict" });

    await expect(
      rig.provider.call(
        "mail-act",
        {
          action: "send",
          requestId: "req-same-owner-ops-1",
          to: ALICE,
          bot: "ops",
          kind: "ask",
          text: "Verify pier 2 voltage",
        },
        { asker: ALICE, holder: DELEGATE, cap: "cap-alpha", to: CITY },
      ),
    ).rejects.toMatchObject({ word: "deny" });

    const passAlphaReceipt = await rig.provider.call(
      "receipt",
      { requestId: "req-same-owner-ops-1" },
      { asker: ALICE, holder: DELEGATE, cap: "cap-alpha", to: CITY },
    );
    expect(passAlphaReceipt).toEqual({ found: false });

    expect(() =>
      rig.mail.act(
        ALICE,
        {
          action: "send",
          requestId: "req-same-owner-ops-1",
          to: BOB,
          kind: "notice",
          text: "Colliding requestId across pass",
        },
        { holder: DELEGATE, cap: "cap-alpha" },
      ),
    ).toThrow();

    const passScopedItem = rig.mail.act(
      ALICE,
      {
        action: "send",
        requestId: "req-pass-scoped-notice-1",
        to: BOB,
        kind: "notice",
        text: "Pass-scoped notice",
      },
      { holder: DELEGATE, cap: "cap-alpha" },
    );
    expect(passScopedItem.state).toBe("sent");

    const passAlphaLookup = rig.store.getReceipt(CITY, ALICE, "req-pass-scoped-notice-1", {
      holder: DELEGATE,
      cap: "cap-alpha",
    });
    const passBetaLookup = rig.store.getReceipt(CITY, ALICE, "req-pass-scoped-notice-1", {
      holder: DELEGATE,
      cap: "cap-beta",
    });
    const directForPassId = rig.store.getReceipt(CITY, ALICE, "req-pass-scoped-notice-1");
    const directLookup = rig.store.getReceipt(CITY, ALICE, "req-same-owner-ops-1");
    expect(passAlphaLookup?.responseJson).toContain(passScopedItem.id);
    expect(passBetaLookup).toBeUndefined();
    expect(directForPassId).toBeUndefined();
    expect(directLookup?.responseJson).toContain(String(firstItem.id));
  });

  test("cross-owner assistant_mail draft approval and recipient accept remain strictly idempotent across duplicate clicks and distinct retry requestIds", async () => {
    const rig = await createMultiAgentRig();
    const aliceCtx = { asker: ALICE, to: CITY };
    const bobCtx = { asker: BOB, to: CITY };

    const { job: parentJob } = rig.store.createJob({
      city: CITY,
      owner: ALICE,
      asker: ALICE,
      payer: ALICE,
      bot: "demos",
      slot: "assistant",
      think: false,
      ask: "Coordinate with Bob",
      now: 100,
    });
    rig.store.updateJob(parentJob.id, { state: "running", updatedAt: 101 });
    const liveParent = rig.store.getJob(parentJob.id);
    if (!liveParent) throw new Error("Missing parent job");

    const draftA = rig.mail.tool(liveParent, "call_handoff_1", {
      action: "draft",
      to: BOB,
      kind: "handoff",
      text: "Inspect south breakwater sensors.",
    });
    const draftB = rig.mail.tool(liveParent, "call_handoff_1", {
      action: "draft",
      to: BOB,
      kind: "handoff",
      text: "Inspect south breakwater sensors.",
    });
    expect(draftA).toEqual(draftB);
    if (Array.isArray(draftA) || !("state" in draftA)) throw new Error("Expected draft mail result");
    expect(draftA.state).toBe("draft");
    expect(rig.mail.list(BOB)).toEqual([]);

    const [approve1, approve2, approveDistinctReq] = await Promise.all([
      rig.provider.call("mail-act", { action: "approve", id: draftA.id, requestId: "req-approve-click-1" }, aliceCtx),
      rig.provider.call("mail-act", { action: "approve", id: draftA.id, requestId: "req-approve-click-1" }, aliceCtx),
      rig.provider.call("mail-act", { action: "approve", id: draftA.id, requestId: "req-approve-click-2" }, aliceCtx),
    ]);
    expect(itemOf(approve1).state).toBe("pending");
    expect(itemOf(approve2).id).toBe(draftA.id);
    expect(itemOf(approveDistinctReq).id).toBe(draftA.id);

    const bobInbox = await rig.provider.call("mail-list", {}, bobCtx);
    const bobItems = Array.isArray(bobInbox.items) ? bobInbox.items : [];
    expect(bobItems).toHaveLength(1);
    expect(isValueMap(bobItems[0]) ? bobItems[0].id : "").toBe(draftA.id);

    const [accept1, accept2, acceptDistinctReq] = await Promise.all([
      rig.provider.call("mail-act", { action: "accept", id: draftA.id, bot: "ops", requestId: "req-bob-accept-1" }, bobCtx),
      rig.provider.call("mail-act", { action: "accept", id: draftA.id, bot: "ops", requestId: "req-bob-accept-1" }, bobCtx),
      rig.provider.call("mail-act", { action: "accept", id: draftA.id, bot: "ops", requestId: "req-bob-accept-2" }, bobCtx),
    ]);
    const acceptedItem1 = itemOf(accept1);
    expect(acceptedItem1.job).not.toBe("");
    expect(itemOf(accept2).job).toBe(acceptedItem1.job);
    expect(itemOf(acceptDistinctReq).job).toBe(acceptedItem1.job);

    await rig.runner.drain();
    expect(rig.specialistRuns).toHaveLength(1);
    const bobListed = await rig.provider.call("list", { owner: BOB, limit: 20 }, bobCtx);
    expect(bobListed.jobs).toEqual([]);
    const acceptedJob = rig.store.getOwnedJob(CITY, BOB, String(acceptedItem1.job));
    expect(acceptedJob?.bot).toBe("ops");
    expect(acceptedJob?.state).toBe("done");
  });
});
