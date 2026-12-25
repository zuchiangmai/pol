import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CityWorkReceipt, CityWorkService } from "@pol/svc-city-mcp";
import { describe, expect, onTestFinished, test } from "vitest";
import { CityBoard } from "../src/board.ts";
import { workflowProvider } from "../src/index.ts";
import { openKernel } from "../src/kernel/index.ts";
import type { ServiceDriver } from "../src/services.ts";
import { RegistryStore } from "../src/store.ts";
import { AgentStore, agentDbPath } from "./work-fixture.ts";

const CITY = "city";
const LEAD = "lead";
const RESIDENT_A = "resident-a";
const NOW = 500_000_000;

async function createWorkflowProbeSetup() {
  const dir = mkdtempSync(join(tmpdir(), "workflow-redteam-"));
  let coordinatorList = [LEAD];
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
      return href === item.href && language === "th" ? { ...item, lang: language } : undefined;
    },
    async step() {
      return { kind: "done" };
    },
  };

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
    coordinators: () => coordinatorList,
    now: () => NOW,
  });
  const api = workflowProvider(
    CITY,
    (who) => coordinatorList.includes(who),
    (me, command) => (command ? board.act(me, command.requestId, command.input) : board.snapshot(me)),
    board.services,
    (who) => who === RESIDENT_A || who === LEAD,
    (me, requestId) => board.receipt(me, requestId),
  );
  onTestFinished(async () => {
    board.close();
    await agentStore.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    store,
    board,
    api,
    setCoordinators(next: string[]) {
      coordinatorList = next;
    },
  };
}

describe("svc-workflow red-team hardening", () => {
  test("rejects reusing the same requestId across workflow/commission and workflow/act in both directions without shadowing receipts", async () => {
    const setup = await createWorkflowProbeSetup();
    const leadCtx = { asker: LEAD, to: CITY };

    await setup.api.call(
      "act",
      {
        requestId: "cfg-1",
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
        requestId: "cfg-2",
        action: "enableService",
        id: "translation",
        revision: 1,
        confirmed: true,
      },
      leadCtx,
    );

    const comm = await setup.api.call(
      "commission",
      { requestId: "req-shared-coord", service: "translation", href: "/archive/b/demo", language: "th" },
      leadCtx,
    );
    expect(comm.receipt).toBeDefined();

    await expect(
      setup.api.call(
        "act",
        { requestId: "req-shared-coord", action: "addAgent", name: "Colliding Agent", duty: "Created with reused requestId" },
        leadCtx,
      ),
    ).rejects.toMatchObject({ word: "conflict" });

    expect(setup.board.snapshot(LEAD).agents.some((a) => a.name === "Colliding Agent")).toBe(false);

    const lookedUp = await setup.api.call("receipt", { requestId: "req-shared-coord" }, leadCtx);
    expect(lookedUp).toEqual({
      found: true,
      action: "commission",
      updatedAt: NOW,
      receipt: comm.receipt,
    });

    await expect(
      setup.api.call("commission", { requestId: "cfg-1", service: "translation", href: "/archive/b/demo", language: "th" }, leadCtx),
    ).rejects.toMatchObject({ word: "conflict" });

    const cfgReceipt = await setup.api.call("receipt", { requestId: "cfg-1" }, leadCtx);
    expect(cfgReceipt).toMatchObject({
      found: true,
      action: "saveService",
      updatedAt: NOW,
    });
  });

  test("accepts up to 256-char printable requestIds across act, commission, and receipt while returning found:false on invalid or overlong receipt lookups", async () => {
    const setup = await createWorkflowProbeSetup();
    const leadCtx = { asker: LEAD, to: CITY };
    const residentCtx = { asker: RESIDENT_A, to: CITY };

    const id200 = "r".repeat(200);
    const id256 = "q".repeat(256);
    const id257 = "x".repeat(257);

    expect(await setup.api.call("receipt", { requestId: id200 }, leadCtx)).toEqual({ found: false });
    expect(await setup.api.call("receipt", { requestId: id257 }, leadCtx)).toEqual({ found: false });
    expect(await setup.api.call("receipt", { requestId: "   " }, leadCtx)).toEqual({ found: false });
    expect(await setup.api.call("receipt", { requestId: "bad\u0000id" }, leadCtx)).toEqual({ found: false });

    await setup.api.call(
      "act",
      {
        requestId: id200,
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
        requestId: "cfg-enable-256",
        action: "enableService",
        id: "translation",
        revision: 1,
        confirmed: true,
      },
      leadCtx,
    );

    expect(await setup.api.call("receipt", { requestId: id200 }, leadCtx)).toMatchObject({
      found: true,
      action: "saveService",
      updatedAt: NOW,
    });

    const comm256 = await setup.api.call(
      "commission",
      { requestId: id256, service: "translation", href: "/archive/b/demo", language: "th" },
      residentCtx,
    );
    expect(await setup.api.call("receipt", { requestId: id256 }, residentCtx)).toEqual({
      found: true,
      action: "commission",
      updatedAt: NOW,
      receipt: comm256.receipt,
    });

    await expect(
      setup.api.call("act", { requestId: id257, action: "addAgent", name: "Too Long", duty: "Over 256 chars" }, leadCtx),
    ).rejects.toMatchObject({ word: "bad" });

    await expect(
      setup.api.call(
        "commission",
        { requestId: "bad\u0000id", service: "translation", href: "/archive/b/demo", language: "th" },
        residentCtx,
      ),
    ).rejects.toMatchObject({ word: "bad" });
  });
});
