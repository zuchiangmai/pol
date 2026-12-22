import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cell } from "@pol/app-kit";
import { failure, start } from "@pol/app-kit/testing";
import type { BoardSnapshot } from "@pol/contract/svc/workflow";
import { AgentStore, agentDbPath } from "@pol/svc-agent";
import { workflowProvider } from "@pol/svc-workflow";
import { afterEach, describe, expect, test, vi } from "vitest";
import { CityBoard } from "../../../packages/svc-workflow/src/board.ts";
import { openKernel } from "../../../packages/svc-workflow/src/kernel/index.ts";
import { RegistryStore } from "../../../packages/svc-workflow/src/store.ts";
import * as boardApp from "../src/index.ts";
import { boardModel } from "../src/model.ts";

const CITY_A = "did:zu:cityaaaaaaaaaaaaaaaaaaaa";
const CITY_B = "did:zu:citybbbbbbbbbbbbbbbbbbbb";
const COORD_A = "did:zu:coordaaaaaaaaaaaaaaaaaaa";
const COORD_B = "did:zu:coordbbbbbbbbbbbbbbbbbbb";
const NOW = Date.UTC(2026, 5, 15, 9, 0, 0);

type LoadedBoardModel = ReturnType<typeof boardModel>;

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

async function createWorkflowHarness(city = CITY_A, coordinators: readonly string[] = [COORD_A, COORD_B]) {
  const dir = mkdtempSync(join(tmpdir(), "pol-board-rel-"));
  const agentStore = await AgentStore.open(agentDbPath(dir));
  const kernel = openKernel(join(dir, "workflow.sqlite"), city);
  const registry = new RegistryStore(join(dir, "board.sqlite"), city);
  const board = new CityBoard({
    city,
    kernel,
    store: registry,
    roster: agentStore.rosters.forCity(city),
    agents: {
      async persist() {},
      primary: () => "pol",
      primaryBinding: () => ({ bot: "pol", revision: "rev-1" }),
      submit: (input) => ({
        requestId: input.requestId,
        agentId: input.agentId,
        job: "job-1",
        task: "task-1",
        city,
        owner: city,
        payer: city,
        state: "queued",
        text: "",
        spent: 0,
        held: 0,
        pending: 0,
        unresolved: 0,
        attempts: 0,
        tokens: 0,
      }),
      get: () => undefined,
      stop: () => undefined,
    },
    replay: {
      scan: async () => [],
      attach: async () => ({ href: "/archive/replay", evidence: "ok" }),
      manage: () => () => {},
    },
    coordinators: () => [...coordinators],
    cityOpen: () => true,
    now: () => NOW,
  });

  const api = workflowProvider(
    city,
    (id) => coordinators.includes(id),
    (me, command) => (command ? board.act(me, command.requestId, command.input) : board.snapshot(me)),
    board.services,
    undefined,
    (me, requestId) => board.receipt(me, requestId),
  );

  cleanups.push(async () => {
    board.close();
    await agentStore.close();
    rmSync(dir, { recursive: true, force: true });
  });

  return { dir, board, api };
}

describe("city board mutation idempotency and scope isolation", () => {
  test("retrying or reloading a board share or addAgent mutation after a lost response commits the row exactly once in svc-workflow", async () => {
    const wf = await createWorkflowHarness();
    let dropNextActResponse = false;

    const mountDevice = async (seedKept?: ReadonlyMap<string, Record<string, unknown>>) => {
      const dev = start(boardApp, {
        city: CITY_A,
        me: COORD_A,
        roles: ["coordinator"],
        now: NOW,
        services: {
          workflow: async (call, input) => {
            const out = await wf.api.call(call, input, { asker: COORD_A, to: CITY_A });
            if (call === "act" && dropNextActResponse) {
              dropNextActResponse = false;
              throw failure("offline", "workflow/act: lost response after commit", "workflow", "act");
            }
            return out;
          },
        },
      });
      if (seedKept) {
        for (const [compositeKey, value] of seedKept) {
          const sep = compositeKey.indexOf("\u0000");
          if (sep > 0) {
            await dev.ctx.data.write(compositeKey.slice(0, sep), compositeKey.slice(sep + 1), value as never);
          }
        }
      }
      await dev.settle();
      return { dev, model: dev.model<LoadedBoardModel>("board") };
    };

    const first = await mountDevice();
    try {
      const shareInput = {
        name: "Audio check",
        steps: "Inspect dual-track levels before publishing.",
        checks: "Confirm peak loudness stays below -3 dB.",
        exception: "Escalate missing room mic feeds to coordinator.",
        confirmed: true,
      };

      dropNextActResponse = true;
      const lostShare = await first.model.commands.share.run(shareInput);
      expect(lostShare.ok).toBe(false);
      expect(wf.board.snapshot(COORD_A).methods.filter((m) => m.name === "Audio check")).toHaveLength(1);

      const retriedShare = await first.model.commands.share.run(shareInput);
      expect(retriedShare.ok).toBe(true);
      if (!retriedShare.ok) throw new Error(retriedShare.error.messageKey);
      const sharedMethods = retriedShare.data.board.methods.filter((m) => m.contributor === COORD_A);
      expect(sharedMethods).toHaveLength(1);
      expect(sharedMethods[0]).toMatchObject({ name: "Audio check", version: 1 });

      const addAgentInput = {
        name: "Transcript checker",
        duty: "Verify speaker attributions across bilingual transcripts.",
      };
      dropNextActResponse = true;
      const lostAgent = await first.model.commands.addAgent.run(addAgentInput);
      expect(lostAgent.ok).toBe(false);
      expect(wf.board.snapshot(COORD_A).agents.filter((a) => a.name === "Transcript checker")).toHaveLength(1);

      const savedLocal = new Map(first.dev.kept);
      first.dev.dispose();

      const reloaded = await mountDevice(savedLocal);
      try {
        const retriedAgent = await reloaded.model.commands.addAgent.run(addAgentInput);
        expect(retriedAgent.ok).toBe(true);
        if (!retriedAgent.ok) throw new Error(retriedAgent.error.messageKey);
        expect(retriedAgent.data.board.agents.filter((a) => a.name === "Transcript checker")).toHaveLength(1);
      } finally {
        reloaded.dev.dispose();
      }
    } finally {
      first.dev.dispose();
    }
  });

  test("reusing the same idempotencyKey or requestId with a different payload conflicts without creating a second row", async () => {
    const wf = await createWorkflowHarness();
    const openBoard = () =>
      start(boardApp, {
        city: CITY_A,
        me: COORD_A,
        roles: ["coordinator"],
        now: NOW,
        services: {
          workflow: (call, input) => wf.api.call(call, input, { asker: COORD_A, to: CITY_A }),
        },
      });

    const dev1 = openBoard();
    const dev2 = openBoard();
    try {
      await dev1.settle();
      await dev2.settle();
      const model1 = dev1.model<LoadedBoardModel>("board");
      const model2 = dev2.model<LoadedBoardModel>("board");

      const created = await model1.commands.addAgent.run(
        { name: "Slide matcher", duty: "Match slides against room transcripts." },
        { idempotencyKey: "req-agent-fixed-1" },
      );
      expect(created.ok).toBe(true);

      const inMemoryConflict = await model1.commands.addAgent.run(
        { name: "Different agent", duty: "Mutated duty under reused key." },
        { idempotencyKey: "req-agent-fixed-1" },
      );
      expect(inMemoryConflict).toMatchObject({ ok: false, error: { code: "conflict" } });

      const backendConflict = await model2.commands.addAgent.run(
        { name: "Different agent", duty: "Mutated duty under reused key." },
        { idempotencyKey: "req-agent-fixed-1" },
      );
      expect(backendConflict).toMatchObject({ ok: false, error: { code: "conflict" } });

      const snap = wf.board.snapshot(COORD_A);
      expect(snap.agents.filter((a) => a.name === "Slide matcher")).toHaveLength(1);
      expect(snap.agents.filter((a) => a.name === "Different agent")).toHaveLength(0);
    } finally {
      dev1.dispose();
      dev2.dispose();
    }
  });

  test("switching coordinator account or city while snapshot or act responses are in flight discards late responses without leaking into the new scope", async () => {
    const wfA = await createWorkflowHarness(CITY_A, [COORD_A]);
    const wfB = await createWorkflowHarness(CITY_B, [COORD_B]);

    let resolveLateSnapshot: ((value: { board: BoardSnapshot }) => void) | undefined;
    let resolveLateAct: ((value: { board: BoardSnapshot }) => void) | undefined;
    let holdCityA = true;

    const cityView = cell({
      did: CITY_A,
      loaded: true,
      me: COORD_A,
      holders: { coordinator: [COORD_A] },
      closed: undefined as number | undefined,
    });

    const ctx = {
      city: {
        source: cityView,
        now: cityView.getSnapshot,
        refresh: async () => cityView.getSnapshot(),
      },
      random: { bytes: (n: number) => crypto.getRandomValues(new Uint8Array(n)) },
      "svc.workflow": {
        async call(callName: string, input: Record<string, unknown>) {
          const current = cityView.getSnapshot();
          if (current.did === CITY_A && holdCityA) {
            if (callName === "snapshot") {
              return new Promise<{ board: BoardSnapshot }>((resolve) => {
                resolveLateSnapshot = resolve;
              });
            }
            return new Promise<{ board: BoardSnapshot }>((resolve) => {
              resolveLateAct = resolve;
            });
          }
          const targetWf = current.did === CITY_A ? wfA : wfB;
          return targetWf.api.call(callName, input as never, { asker: current.me, to: current.did }) as Promise<{
            board: BoardSnapshot;
          }>;
        },
      },
      effect: (fn: () => void) => fn(),
    };

    const model = boardModel(ctx as never);
    const inFlightSnapshot = model.commands.snapshot.run({ cityId: CITY_A });
    const inFlightAct = model.commands.addAgent.run({ name: "City A Clerk", duty: "Handle City A queue" });

    cityView.set({
      did: CITY_B,
      loaded: true,
      me: COORD_B,
      holders: { coordinator: [COORD_B] },
      closed: undefined,
    });

    expect(model.sources.state.getSnapshot()).toEqual({ scope: `${CITY_B}/${COORD_B}` });

    const staleBoardA = wfA.board.snapshot(COORD_A);
    resolveLateSnapshot?.({ board: staleBoardA });
    resolveLateAct?.({ board: staleBoardA });

    const [snapOutcome, actOutcome] = await Promise.all([inFlightSnapshot, inFlightAct]);
    expect(snapOutcome).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(actOutcome).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(model.sources.state.getSnapshot().scope).toBe(`${CITY_B}/${COORD_B}`);
    expect(model.sources.state.getSnapshot().board).toBeUndefined();

    holdCityA = false;
    const cityBSnap = await model.commands.snapshot.run({ cityId: CITY_B });
    expect(cityBSnap.ok).toBe(true);
    expect(model.sources.state.getSnapshot().board?.city).toBe(CITY_B);
    expect(model.sources.state.getSnapshot().board?.me).toBe(COORD_B);
  });

  test("coalesces parallel double-submits, normalizes mid-flight sending to unknown on page reload to settle via receipt with 1 mutation, and falls back safely against legacy svc-workflow lacking receipt", async () => {
    const wf = await createWorkflowHarness();
    let actWireCalls = 0;
    let receiptWireCalls = 0;
    let holdInFlightAct = false;
    let notifyCommittedOnServer: (() => void) | undefined;
    const committedOnServer = new Promise<void>((resolve) => {
      notifyCommittedOnServer = resolve;
    });
    let releaseHungResponse: (() => void) | undefined;
    let simulateLegacyNoReceipt: "none" | "bad" | false = false;
    let dropLegacyActResponse = false;

    const mountBoard = async (seedKept?: ReadonlyMap<string, Record<string, unknown>>) => {
      const dev = start(boardApp, {
        city: CITY_A,
        me: COORD_A,
        roles: ["coordinator"],
        now: NOW,
        services: {
          workflow: async (call, input) => {
            if (call === "receipt") {
              receiptWireCalls += 1;
              if (simulateLegacyNoReceipt) {
                throw failure(simulateLegacyNoReceipt, `workflow/receipt: ${simulateLegacyNoReceipt}`, "workflow", "receipt");
              }
            }
            if (call === "act") {
              actWireCalls += 1;
            }
            const out = await wf.api.call(call, input, { asker: COORD_A, to: CITY_A });
            if (call === "act" && holdInFlightAct) {
              notifyCommittedOnServer?.();
              await new Promise<void>((resolve) => {
                releaseHungResponse = resolve;
              });
            }
            if (call === "act" && dropLegacyActResponse) {
              dropLegacyActResponse = false;
              throw failure("timeout", "workflow/act: response dropped", "workflow", "act");
            }
            return out;
          },
        },
      });
      if (seedKept) {
        for (const [compositeKey, value] of seedKept) {
          const sep = compositeKey.indexOf("\u0000");
          if (sep > 0) {
            await dev.ctx.data.write(compositeKey.slice(0, sep), compositeKey.slice(sep + 1), value as never);
          }
        }
      }
      await dev.settle();
      return { dev, model: dev.model<LoadedBoardModel>("board") };
    };

    const page1 = await mountBoard();
    try {
      const shareInput = {
        name: "Double click method",
        steps: "Check dual audio channels.",
        checks: "Verify zero clipping.",
        exception: "Notify sound lead.",
        confirmed: true,
      };
      const [dblA, dblB] = await Promise.all([page1.model.commands.share.run(shareInput), page1.model.commands.share.run(shareInput)]);
      expect(dblA.ok).toBe(true);
      expect(dblB.ok).toBe(true);
      expect(actWireCalls).toBe(1);
      expect(wf.board.snapshot(COORD_A).methods.filter((m) => m.name === "Double click method")).toHaveLength(1);

      holdInFlightAct = true;
      const inFlightAdd = page1.model.commands.addAgent.run({
        name: "Reloaded Clerk",
        duty: "Committed before browser refresh.",
      });
      await committedOnServer;

      const persistedRowsBeforeReload = await page1.dev.ctx.data.read("board/outbox");
      expect(persistedRowsBeforeReload.some((r) => r.value.delivery === "sending")).toBe(true);
      expect(actWireCalls).toBe(2);

      const savedJournal = new Map(page1.dev.kept);
      holdInFlightAct = false;
      page1.dev.dispose();
      releaseHungResponse?.();
      await inFlightAdd.catch(() => undefined);

      const page2 = await mountBoard(savedJournal);
      try {
        await vi.waitFor(async () => {
          const rows = await page2.dev.ctx.data.read("board/outbox");
          const clerkEntry = rows.find((r) =>
            String((r.value.meta as { actionJson?: string })?.actionJson ?? "").includes("Reloaded Clerk"),
          );
          expect(clerkEntry?.value.delivery).toBe("accepted");
        });
        expect(receiptWireCalls).toBeGreaterThanOrEqual(1);
        expect(actWireCalls).toBe(2);
        expect(wf.board.snapshot(COORD_A).agents.filter((a) => a.name === "Reloaded Clerk")).toHaveLength(1);
        expect(page2.model.sources.state.getSnapshot().board?.agents.filter((a) => a.name === "Reloaded Clerk")).toHaveLength(1);

        simulateLegacyNoReceipt = "none";
        dropLegacyActResponse = true;
        const legacyInput = {
          name: "Legacy Backend Agent",
          duty: "Reconciled against legacy svc-workflow without receipt RPC.",
        };
        const lostLegacy = await page2.model.commands.addAgent.run(legacyInput);
        expect(lostLegacy.ok).toBe(false);

        simulateLegacyNoReceipt = "bad";
        const recoveredLegacy = await page2.model.commands.addAgent.run(legacyInput);
        expect(recoveredLegacy.ok).toBe(true);
        expect(wf.board.snapshot(COORD_A).agents.filter((a) => a.name === "Legacy Backend Agent")).toHaveLength(1);
      } finally {
        page2.dev.dispose();
      }
    } finally {
      releaseHungResponse?.();
      page1.dev.dispose();
    }
  });

  test("toggling consent true -> false -> true or refreshing snapshot after boot recovery sends every subsequent mutation over the wire and never rolls state back to a stale boot snapshot", async () => {
    const wf = await createWorkflowHarness();
    let actWireCalls = 0;
    let dropNextActResponse = false;

    const mountBoard = async (seedKept?: ReadonlyMap<string, Record<string, unknown>>) => {
      const dev = start(boardApp, {
        city: CITY_A,
        me: COORD_A,
        roles: ["coordinator"],
        now: NOW,
        services: {
          workflow: async (call, input) => {
            if (call === "act") actWireCalls += 1;
            const out = await wf.api.call(call, input, { asker: COORD_A, to: CITY_A });
            if (call === "act" && dropNextActResponse) {
              dropNextActResponse = false;
              throw failure("timeout", "workflow/act: lost HTTP response after commit", "workflow", "act");
            }
            return out;
          },
        },
      });
      if (seedKept) {
        for (const [compositeKey, value] of seedKept) {
          const sep = compositeKey.indexOf("\u0000");
          if (sep > 0) {
            await dev.ctx.data.write(compositeKey.slice(0, sep), compositeKey.slice(sep + 1), value as never);
          }
        }
      }
      await dev.settle();
      return { dev, model: dev.model<LoadedBoardModel>("board") };
    };

    const page1 = await mountBoard();
    try {
      dropNextActResponse = true;
      const lostEnable = await page1.model.commands.consent.run({ id: "pol", enabled: true });
      expect(lostEnable.ok).toBe(false);
      expect(wf.board.snapshot(COORD_A).consent).toBe(true);
      expect(actWireCalls).toBe(1);

      const savedAfterCrash = new Map(page1.dev.kept);
      page1.dev.dispose();

      const page2 = await mountBoard(savedAfterCrash);
      try {
        await vi.waitFor(() => expect(page2.model.sources.state.getSnapshot().board?.consent).toBe(true));
        expect(actWireCalls).toBe(1);

        wf.board.act(COORD_B, "coord-b-add-agent", {
          action: "addAgent",
          name: "Post-Recovery Agent",
          duty: "Added after boot reconciliation.",
        });

        const disabled = await page2.model.commands.consent.run({ id: "pol", enabled: false });
        expect(disabled.ok).toBe(true);
        expect(actWireCalls).toBe(2);
        expect(wf.board.snapshot(COORD_A).consent).toBe(false);
        expect(page2.model.sources.state.getSnapshot().board?.agents.some((a) => a.name === "Post-Recovery Agent")).toBe(true);

        const reenabled = await page2.model.commands.consent.run({ id: "pol", enabled: true });
        expect(reenabled.ok).toBe(true);
        expect(actWireCalls).toBe(3);
        expect(wf.board.snapshot(COORD_A).consent).toBe(true);
        const boardAfterToggle = page2.model.sources.state.getSnapshot().board;
        expect(boardAfterToggle?.consent).toBe(true);
        expect(boardAfterToggle?.agents.some((a) => a.name === "Post-Recovery Agent")).toBe(true);

        dropNextActResponse = true;
        const lostEnableAgain = await page2.model.commands.consent.run({ id: "pol", enabled: true });
        expect(lostEnableAgain.ok).toBe(false);
        expect(actWireCalls).toBe(4);
        const savedSecondCrash = new Map(page2.dev.kept);
        page2.dev.dispose();

        const page3 = await mountBoard(savedSecondCrash);
        try {
          await vi.waitFor(() => expect(page3.model.sources.state.getSnapshot().board?.consent).toBe(true));
          wf.board.act(COORD_A, "external-disable-consent", { action: "consent", id: "pol", enabled: false });
          expect(wf.board.snapshot(COORD_A).consent).toBe(false);

          const refreshed = await page3.model.commands.snapshot.run({ cityId: CITY_A });
          expect(refreshed.ok).toBe(true);
          expect(page3.model.sources.state.getSnapshot().board?.consent).toBe(false);

          const callsBeforeReenable = actWireCalls;
          const reenabledAfterSnapshot = await page3.model.commands.consent.run({ id: "pol", enabled: true });
          expect(reenabledAfterSnapshot.ok).toBe(true);
          expect(actWireCalls).toBe(callsBeforeReenable + 1);
          expect(wf.board.snapshot(COORD_A).consent).toBe(true);
        } finally {
          page3.dev.dispose();
        }
      } finally {
        page2.dev.dispose();
      }
    } finally {
      page1.dev.dispose();
    }
  });

  test("dismisses unreceived stale-revision outbox entry when background reconcile resend fails with definite rejection so subsequent reloads perform zero stale act replays", async () => {
    const wf = await createWorkflowHarness();
    const created = wf.board.act(COORD_A, "seed-agent-rev-1", {
      action: "addAgent",
      name: "Revision Guarded Agent",
      duty: "Verify stale revision pruning on reload.",
    });
    const targetAgent = created.agents.find((a) => a.name === "Revision Guarded Agent");
    if (!targetAgent) throw new Error("Expected seeded agent");
    expect(targetAgent.revision).toBe(1);

    let actWireCalls = 0;
    let holdBeforeServerCommit = false;
    let notifySendingPersisted: (() => void) | undefined;
    const sendingPersisted = new Promise<void>((resolve) => {
      notifySendingPersisted = resolve;
    });
    let releaseBlockedSend: (() => void) | undefined;

    const mountBoard = async (seedKept?: ReadonlyMap<string, Record<string, unknown>>) => {
      const dev = start(boardApp, {
        city: CITY_A,
        me: COORD_A,
        roles: ["coordinator"],
        now: NOW,
        services: {
          workflow: async (call, input) => {
            if (call === "act") {
              actWireCalls += 1;
              if (holdBeforeServerCommit) {
                notifySendingPersisted?.();
                await new Promise<void>((resolve) => {
                  releaseBlockedSend = resolve;
                });
                throw failure("offline", "workflow/act: tab closed before server received request", "workflow", "act");
              }
            }
            return wf.api.call(call, input, { asker: COORD_A, to: CITY_A });
          },
        },
      });
      if (seedKept) {
        for (const [compositeKey, value] of seedKept) {
          const sep = compositeKey.indexOf("\u0000");
          if (sep > 0) {
            await dev.ctx.data.write(compositeKey.slice(0, sep), compositeKey.slice(sep + 1), value as never);
          }
        }
      }
      await dev.settle();
      return { dev, model: dev.model<LoadedBoardModel>("board") };
    };

    const page1 = await mountBoard();
    try {
      holdBeforeServerCommit = true;
      const inFlightPause = page1.model.commands.pauseAgent.run({ id: targetAgent.id, revision: 1 });
      await sendingPersisted;

      const outboxBeforeCrash = await page1.dev.ctx.data.read("board/outbox");
      expect(outboxBeforeCrash).toHaveLength(1);
      expect(outboxBeforeCrash[0]?.value.delivery).toBe("sending");

      const savedJournal = new Map(page1.dev.kept);
      holdBeforeServerCommit = false;
      page1.dev.dispose();
      releaseBlockedSend?.();
      await inFlightPause.catch(() => undefined);

      wf.board.act(COORD_B, "coord-b-pause-rev1", { action: "pauseAgent", id: targetAgent.id, revision: 1 });
      wf.board.act(COORD_B, "coord-b-resume-rev2", { action: "resumeAgent", id: targetAgent.id, revision: 2 });
      expect(wf.board.snapshot(COORD_A).agents.find((a) => a.id === targetAgent.id)?.revision).toBe(3);

      actWireCalls = 0;
      const page2 = await mountBoard(savedJournal);
      try {
        await vi.waitFor(async () => {
          const rows = await page2.dev.ctx.data.read("board/outbox");
          expect(rows).toHaveLength(0);
        });
        expect(actWireCalls).toBe(1);

        const savedAfterPrune = new Map(page2.dev.kept);
        page2.dev.dispose();

        const callsBeforePage3 = actWireCalls;
        const page3 = await mountBoard(savedAfterPrune);
        try {
          await page3.dev.settle();
          expect(actWireCalls).toBe(callsBeforePage3);
          expect(await page3.dev.ctx.data.read("board/outbox")).toHaveLength(0);
        } finally {
          page3.dev.dispose();
        }
      } finally {
        page2.dev.dispose();
      }
    } finally {
      releaseBlockedSend?.();
      page1.dev.dispose();
    }
  });
});
