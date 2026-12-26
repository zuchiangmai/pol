import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { description } from "@pol/contract/svc/workflow";
import type { CityWorkReceipt, CityWorkService } from "@pol/svc-city-mcp";
import { retOf, valueProblem } from "@pol/zu";
import { describe, expect, onTestFinished, test } from "vitest";
import { CityBoard } from "../src/board.ts";
import { workflowProvider } from "../src/index.ts";
import { openKernel } from "../src/kernel/index.ts";
import { clean, hash } from "../src/rules.ts";
import type { ServiceDriver } from "../src/services.ts";
import { RegistryStore } from "../src/store.ts";
import { AgentStore, agentDbPath } from "./work-fixture.ts";

const CITY = "city";
const LEAD = "lead";
const RESIDENT_A = "resident-a";
const RESIDENT_B = "resident-b";
const NOW = 500_000_000;

async function createWorkflowReceiptSetup() {
  const dir = mkdtempSync(join(tmpdir(), "workflow-receipt-rpc-"));
  const saved = new Map<string, CityWorkReceipt>();
  const agents: CityWorkService = {
    persist: async () => {},
    primary: () => undefined,
    primaryBinding: () => undefined,
    get: (id) => saved.get(id),
    stop: (id) => saved.get(id),
    submit(input) {
      const r: CityWorkReceipt = {
        requestId: input.requestId,
        agentId: input.agentId,
        owner: CITY,
        payer: CITY,
        city: CITY,
        task: input.requestId,
        job: input.requestId,
        state: "running",
        text: "",
        spent: 0,
        held: 50,
        pending: 1,
        unresolved: 0,
        attempts: 1,
        tokens: 0,
      };
      saved.set(input.requestId, r);
      return r;
    },
  };
  const item = { href: "/archive/b/demo", lang: "th", title: "Talk", version: "v1", complete: false };
  const driver: ServiceDriver = {
    id: "translation",
    name: "Replay subtitles",
    manage: () => () => {},
    enable: () => {},
    async request(href, language) {
      return href === item.href && (language === "th" || language === "ja") ? { ...item, lang: language } : undefined;
    },
    async step() {
      return { kind: "done" };
    },
  };

  const openInstance = async () => {
    const agentStore = await AgentStore.open(agentDbPath(dir));
    const roster = agentStore.rosters.forCity(CITY);
    const store = new RegistryStore(join(dir, "board.db"), CITY);
    const board = new CityBoard({
      city: CITY,
      store,
      kernel: openKernel(join(dir, "workflow.db"), CITY),
      agents,
      roster,
      services: [driver],
      replay: {
        manage: () => () => {},
        scan: async () => [],
        attach: async () => {
          throw new Error("unused");
        },
      },
      coordinators: () => [LEAD],
      now: () => NOW,
    });
    const api = workflowProvider(
      CITY,
      (who) => who === LEAD,
      (me, command) => (command ? board.act(me, command.requestId, command.input) : board.snapshot(me)),
      board.services,
      (who) => who === RESIDENT_A || who === RESIDENT_B,
      (me, requestId) => board.receipt(me, requestId),
    );
    return { agentStore, store, board, api };
  };

  let current = await openInstance();
  onTestFinished(async () => {
    current.board.close();
    await current.agentStore.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    get store() {
      return current.store;
    },
    get board() {
      return current.board;
    },
    get api() {
      return current.api;
    },
    async restart() {
      current.board.close();
      await current.agentStore.close();
      current = await openInstance();
      return current;
    },
  };
}

describe("svc-workflow durable receipts, legacy compatibility, and conflict rejection", () => {
  test("records and looks up board act receipts, rejects conflicting requestId reuse with conflict, and supports legacy string receipts", async () => {
    const { store, board, api } = await createWorkflowReceiptSetup();
    const leadCtx = { asker: LEAD, to: CITY };
    const resCtx = { asker: RESIDENT_A, to: CITY };

    const unknown = await api.call("receipt", { requestId: "missing-req" }, leadCtx);
    expect(unknown).toEqual({ found: false });
    expect(valueProblem(retOf(description, "receipt"), unknown)).toBeUndefined();

    const saveArgs = {
      requestId: "req-board-save-1",
      action: "saveService",
      id: "translation",
      revision: 0,
      service: { agentId: "replay", budgetMicros: 500, monthlyMicros: 500 },
    };
    const first = await api.call("act", saveArgs, leadCtx);
    const retried = await api.call("act", saveArgs, leadCtx);
    expect(retried).toEqual(first);

    await expect(
      api.call(
        "act",
        {
          ...saveArgs,
          service: { agentId: "replay", budgetMicros: 600, monthlyMicros: 600 },
        },
        leadCtx,
      ),
    ).rejects.toMatchObject({ word: "conflict" });

    const foundBoard = await api.call("receipt", { requestId: "req-board-save-1" }, leadCtx);
    expect(valueProblem(retOf(description, "receipt"), foundBoard)).toBeUndefined();
    expect(foundBoard).toMatchObject({
      found: true,
      action: "saveService",
      updatedAt: NOW,
      board: { city: CITY, me: LEAD },
    });

    expect(await api.call("receipt", { requestId: "req-board-save-1" }, resCtx)).toEqual({ found: false });

    const legacyAction = {
      action: "share",
      name: "Legacy Method",
      steps: "Compare sources",
      checks: "Cite exact quote",
      exception: "Ask coordinator",
      confirmed: true,
    };
    const legacyKey = hash(LEAD, clean("req-legacy-string", 128));
    store.put("receipt", legacyKey, hash(legacyAction));

    const legacyReplay = board.act(LEAD, "req-legacy-string", legacyAction);
    expect(legacyReplay.city).toBe(CITY);
    await expect(
      api.call("act", { requestId: "req-legacy-string", ...legacyAction, name: "Changed Method" }, leadCtx),
    ).rejects.toMatchObject({ word: "conflict" });

    const legacyFound = await api.call("receipt", { requestId: "req-legacy-string" }, leadCtx);
    expect(valueProblem(retOf(description, "receipt"), legacyFound)).toBeUndefined();
    expect(legacyFound).toMatchObject({
      found: true,
      action: "",
      updatedAt: 0,
      board: { city: CITY, me: LEAD },
    });
  });

  test("deduplicates service commissions, rejects conflicting payloads with conflict, and isolates resident receipts", async () => {
    const setup = await createWorkflowReceiptSetup();
    const { api } = setup;
    const leadCtx = { asker: LEAD, to: CITY };
    const aliceCtx = { asker: RESIDENT_A, to: CITY };
    const bobCtx = { asker: RESIDENT_B, to: CITY };

    await api.call(
      "act",
      {
        requestId: "req-cfg",
        action: "saveService",
        id: "translation",
        revision: 0,
        service: { agentId: "replay", budgetMicros: 500, monthlyMicros: 500 },
      },
      leadCtx,
    );
    await api.call(
      "act",
      {
        requestId: "req-enable",
        action: "enableService",
        id: "translation",
        revision: 1,
        confirmed: true,
      },
      leadCtx,
    );

    const reqPayload = {
      requestId: "req-comm-1",
      service: "translation",
      href: "/archive/b/demo",
      language: "th",
    };
    const [commA, commB] = await Promise.all([api.call("commission", reqPayload, aliceCtx), api.call("commission", reqPayload, aliceCtx)]);
    expect(commA).toEqual(commB);

    await expect(api.call("commission", { ...reqPayload, language: "ja" }, aliceCtx)).rejects.toMatchObject({ word: "conflict" });
    expect(setup.store.serviceQueue("translation")).toHaveLength(1);

    const foundComm = await api.call("receipt", { requestId: "req-comm-1" }, aliceCtx);
    expect(valueProblem(retOf(description, "receipt"), foundComm)).toBeUndefined();
    expect(foundComm).toEqual({
      found: true,
      action: "commission",
      updatedAt: NOW,
      receipt: commA.receipt,
    });

    expect(await api.call("receipt", { requestId: "req-comm-1" }, bobCtx)).toEqual({ found: false });
  });

  test("executes parallel workflow/act once, preserves receipts and state across SQLite host restart, and interoperates with legacy callers omitting receipt lookup", async () => {
    const setup = await createWorkflowReceiptSetup();
    const leadCtx = { asker: LEAD, to: CITY };
    const aliceCtx = { asker: RESIDENT_A, to: CITY };

    const sharePayload = {
      requestId: "req-parallel-share-1",
      action: "share",
      name: "Parallel Method",
      steps: "Cross-check dual room feeds.",
      checks: "Confirm timestamps align.",
      exception: "Escalate drift over 200ms.",
      confirmed: true,
    };
    const [shareA, shareB] = await Promise.all([
      setup.api.call("act", sharePayload, leadCtx),
      setup.api.call("act", sharePayload, leadCtx),
    ]);
    expect(shareA).toEqual(shareB);
    expect(setup.board.snapshot(LEAD).methods.filter((m) => m.name === "Parallel Method")).toHaveLength(1);

    const addAgentPayload = {
      requestId: "req-parallel-agent-1",
      action: "addAgent",
      name: "Parallel Checker",
      duty: "Audit dual room feeds.",
    };
    const [agentA, agentB] = await Promise.all([
      setup.api.call("act", addAgentPayload, leadCtx),
      setup.api.call("act", addAgentPayload, leadCtx),
    ]);
    expect(agentA).toEqual(agentB);
    expect(setup.board.snapshot(LEAD).agents.filter((a) => a.name === "Parallel Checker")).toHaveLength(1);

    await setup.api.call(
      "act",
      {
        requestId: "req-restart-svc-cfg",
        action: "saveService",
        id: "translation",
        revision: 0,
        service: { agentId: "replay", budgetMicros: 500, monthlyMicros: 500 },
      },
      leadCtx,
    );
    await setup.api.call(
      "act",
      {
        requestId: "req-restart-svc-on",
        action: "enableService",
        id: "translation",
        revision: 1,
        confirmed: true,
      },
      leadCtx,
    );
    const commPayload = {
      requestId: "req-restart-comm-1",
      service: "translation",
      href: "/archive/b/demo",
      language: "th",
    };
    const commBeforeRestart = await setup.api.call("commission", commPayload, aliceCtx);
    expect(setup.store.serviceQueue("translation")).toHaveLength(1);

    await setup.restart();

    expect(await setup.api.call("receipt", { requestId: "req-parallel-share-1" }, leadCtx)).toMatchObject({
      found: true,
      action: "share",
      updatedAt: NOW,
    });
    expect(await setup.api.call("receipt", { requestId: "req-restart-comm-1" }, aliceCtx)).toEqual({
      found: true,
      action: "commission",
      updatedAt: NOW,
      receipt: commBeforeRestart.receipt,
    });

    await setup.api.call("act", sharePayload, leadCtx);
    await setup.api.call("act", addAgentPayload, leadCtx);
    const commAfterRestart = await setup.api.call("commission", commPayload, aliceCtx);
    expect(commAfterRestart).toEqual(commBeforeRestart);

    const postRestartSnap = setup.board.snapshot(LEAD);
    expect(postRestartSnap.methods.filter((m) => m.name === "Parallel Method")).toHaveLength(1);
    expect(postRestartSnap.agents.filter((a) => a.name === "Parallel Checker")).toHaveLength(1);
    expect(setup.store.serviceQueue("translation")).toHaveLength(1);

    const legacyDirectRetryArgs = {
      requestId: "req-old-client-direct-retry",
      action: "addAgent",
      name: "Legacy Caller Agent",
      duty: "Created by older client retrying act directly without calling receipt.",
    };
    await setup.api.call("act", legacyDirectRetryArgs, leadCtx);
    const legacyDirectReplay = await setup.api.call("act", legacyDirectRetryArgs, leadCtx);
    expect(legacyDirectReplay).toMatchObject({
      board: { city: CITY, me: LEAD },
    });
    expect(setup.board.snapshot(LEAD).agents.filter((a) => a.name === "Legacy Caller Agent")).toHaveLength(1);
  });
});
