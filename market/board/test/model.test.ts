import { cell } from "@pol/app-kit";
import { checkCommandSchemas, checkCommandsOffline } from "@pol/app-kit/testing";
import { expect, test, vi } from "vitest";
import { boardModel } from "../src/model.ts";
import { board, city, me } from "./data.ts";

function setup(agentCall?: ReturnType<typeof vi.fn>) {
  const view = cell({ did: city, loaded: true, me, holders: { coordinator: [me] }, closed: undefined as number | undefined });
  const call = vi.fn(async (_method: string, _params: unknown) => ({ board }));
  const ctx = {
    city: { source: view, now: view.getSnapshot },
    random: { bytes: () => new Uint8Array(16) },
    "svc.workflow": { call },
    ...(agentCall ? { "svc.demos": { call: agentCall } } : {}),
    effect: (fn: () => void) => fn(),
  };
  const model = boardModel(ctx as never);
  return { view, call, model, commands: model.commands, state: model.sources.state.getSnapshot };
}
test("board commands validate every request, bind the city and confirm the reviewed revision", async () => {
  const { commands, call } = setup();
  expect(checkCommandSchemas("board", commands)).toEqual([]);
  expect(await checkCommandsOffline("board", commands)).toEqual([]);
  expect((await commands.snapshot.run({ cityId: "other" })).ok).toBe(false);
  expect((await commands.approve.run({ id: "job", revision: 4, confirmed: false })).ok).toBe(false);
  expect(call).not.toHaveBeenCalled();
  expect(await commands.snapshot.run({ cityId: city })).toMatchObject({ ok: true, data: { board } });
  expect(call).toHaveBeenCalledWith("snapshot", {});
  const approval = { id: "job", revision: 4, confirmed: true };
  expect((await commands.approve.run(approval, { idempotencyKey: "ref" })).ok).toBe(true);
  expect(call).toHaveBeenLastCalledWith("act", { ...approval, action: "approve", requestId: "ref" });
});
test("loss of office clears group messages, including in-flight reads and retries", async () => {
  const { commands, view, call, state } = setup();
  const input = { id: "guide", enabled: true };
  await commands.consent.run(input, { idempotencyKey: "ref" });
  expect(state().board?.rooms).toHaveLength(1);
  const outstanding = commands.snapshot.run({ cityId: city });
  view.set({ ...view.getSnapshot(), holders: { coordinator: [] } });
  expect((await outstanding).ok).toBe(false);
  expect((await commands.consent.run(input, { idempotencyKey: "ref" })).ok).toBe(false);
  expect(state()).toEqual({ scope: "" });
  expect(call).toHaveBeenCalledTimes(2);
});
test("closed cities stay readable and failures or connection loss clear sensitive snapshots", async () => {
  const { commands, view, model, state, call } = setup();
  view.set({ ...view.getSnapshot(), closed: 100 });
  expect((await commands.snapshot.run({ cityId: city })).ok).toBe(true);
  expect((await commands.addAgent.run({ name: "New", duty: "Check" })).ok).toBe(false);
  model.disconnect();
  expect(state().board).toBeUndefined();
  await commands.snapshot.run({ cityId: city });
  call.mockRejectedValueOnce(new Error("offline"));
  await commands.snapshot.run({ cityId: city });
  expect(state().board).toBeUndefined();
});
test("service limits and task controls bind the board revision and require explicit approval", async () => {
  const { commands, call } = setup();
  const target = { id: "translation", revision: 1 };
  const input = { ...target, service: { agentId: "replay", budgetMicros: 250000, monthlyMicros: 1500000 } };
  expect((await commands.saveService.run(input, { idempotencyKey: "setup" })).ok).toBe(true);
  expect(call).toHaveBeenCalledWith("act", { ...input, requestId: "setup", action: "saveService" });
  for (const action of ["enableService", "resumeService", "revokeService", "cancelServiceTask"] as const) {
    const command = commands[action];
    expect(command.confirm).toBe(true);
    expect((await command.run({ ...target, confirmed: false })).ok).toBe(false);
    expect((await command.run({ ...target, confirmed: true }, { idempotencyKey: action })).ok).toBe(true);
    expect(call).toHaveBeenLastCalledWith("act", { ...target, confirmed: true, action, requestId: action });
  }
  expect(call).toHaveBeenCalledTimes(5);
});
test("outbox reconciles unknown actions on reconnect via workflow/receipt without resending act", async () => {
  const view = cell({ did: city, loaded: true, me, holders: { coordinator: [me] }, closed: undefined as number | undefined });
  const listeners = new Set<(name: string) => void>();
  let failActOnce = true;
  let online = true;
  let actCalls = 0;
  let receiptCalls = 0;
  const service = {
    call: vi.fn(async (method: string, params: Record<string, unknown>) => {
      if (method === "act") {
        actCalls++;
        if (failActOnce) {
          failActOnce = false;
          throw Object.assign(new Error("offline"), { word: "offline" });
        }
        return { board };
      }
      if (method === "receipt") {
        receiptCalls++;
        return { found: true, action: "addAgent", updatedAt: 100, board, requestId: params.requestId };
      }
      return { board };
    }),
  };
  const ctx = {
    city: { source: view, now: view.getSnapshot },
    random: { bytes: () => new Uint8Array(16).fill(7) },
    get "svc.workflow"() {
      return online ? service : undefined;
    },
    on: (_event: string, fn: (name: string) => void) => {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    effect: (fn: () => () => void) => fn(),
  };
  const model = boardModel(ctx as never);
  const first = await model.commands.addAgent.run({ name: "Reviewer", duty: "Check slides" });
  expect(first.ok).toBe(false);
  expect(actCalls).toBe(1);

  online = false;
  for (const fn of listeners) fn("workflow");
  expect(model.sources.state.getSnapshot().readiness).toBe("unavailable");

  online = true;
  for (const fn of listeners) fn("workflow");
  await new Promise<void>((resolve) => setTimeout(resolve, 10));

  expect(receiptCalls).toBe(1);
  expect(actCalls).toBe(1);
  expect(model.sources.state.getSnapshot().board).toEqual(board);
});

test("updateAgent and city agent svc.agent commands enforce coordinator scope, confirmation and graceful unavailability", async () => {
  const offlineSetup = setup();
  expect((await offlineSetup.commands.listSkills.run({ bot: "replay" })).ok).toBe(false);
  expect((await offlineSetup.commands.listMemories.run({ bot: "replay" })).ok).toBe(false);
  expect((await offlineSetup.commands.listPasses.run({ cityId: city })).ok).toBe(false);

  const agentCall = vi.fn(async (method: string, params: Record<string, unknown>) => {
    if (method === "skills-list" || method === "skills-save" || method === "skills-remove") {
      return {
        skills: [
          {
            slug: "verify",
            revision: "rev-1",
            name: "Verify",
            summary: "Check slides",
            steps: ["Compare quotes"],
            learned: false,
            canRestore: false,
          },
        ],
      };
    }
    if (method === "memory-list") {
      return {
        memories: [
          { id: "m1", bot: String(params.bot), topic: "Style", text: "Cite page numbers.", updatedAt: 10 },
          { id: "m2", bot: String(params.bot), topic: "Tone", text: "Keep it short.", updatedAt: 11 },
        ],
      };
    }
    if (method === "memory-save") {
      return { memory: { id: "m1", bot: String(params.bot), topic: "Style", text: String(params.text), updatedAt: 20 } };
    }
    if (method === "memory-remove") {
      return { removed: true };
    }
    if (method === "devices-grants") {
      return {
        grants: [
          {
            grantId: `cap:${city}:demos-bot-replay`,
            botId: "replay",
            ownerDid: city,
            agentDid: "did:key:z6MkTest",
            source: "cap_grant",
            key: "demos-bot-replay",
            cap: "bafycap",
            can: ["ai/*", "stt/*"],
            active: true,
            createdAt: 1,
            updatedAt: 2,
          },
        ],
      };
    }
    if (method === "bots-save") {
      return {
        bot: {
          botId: String(params.bot),
          ownerDid: city,
          agentDid: "did:key:z6MkTest",
          memoryCount: 0,
          routineCount: 0,
          skillCount: 0,
          updatedAt: 3,
        },
        grantedScopes: params.grantedScopes,
        grant: {
          grantId: `cap:${city}:demos-bot-${String(params.bot)}`,
          botId: String(params.bot),
          ownerDid: city,
          agentDid: "did:key:z6MkTest",
          source: "cap_grant",
          key: `demos-bot-${String(params.bot)}`,
          cap: "bafycap2",
          can: params.grantedScopes,
          active: true,
          createdAt: 1,
          updatedAt: 3,
        },
      };
    }
    if (method === "devices-revoke") {
      return { revoked: true };
    }
    return {};
  });

  const { commands, call, view } = setup(agentCall);
  const updated = await commands.updateAgent.run(
    { id: "replay", revision: 1, name: "Replay Producer", duty: "Check recordings and slides." },
    { idempotencyKey: "upd-1" },
  );
  expect(updated.ok).toBe(true);
  expect(call).toHaveBeenLastCalledWith("act", {
    id: "replay",
    revision: 1,
    name: "Replay Producer",
    duty: "Check recordings and slides.",
    action: "updateAgent",
    requestId: "upd-1",
  });

  expect((await commands.listSkills.run({ bot: "replay" })).ok).toBe(true);
  expect(agentCall).toHaveBeenLastCalledWith("skills-list", { bot: "replay", owner: city });

  expect(
    (
      await commands.changeSkill.run({
        bot: "replay",
        slug: "",
        revision: "",
        action: "save",
        name: "Verify",
        summary: "Check slides",
        steps: ["Compare quotes"],
        confirmed: false,
      })
    ).ok,
  ).toBe(false);
  expect(
    (
      await commands.changeSkill.run({
        bot: "replay",
        slug: "",
        revision: "",
        action: "save",
        name: "Verify",
        summary: "Check slides",
        steps: ["Compare quotes"],
        confirmed: true,
      })
    ).ok,
  ).toBe(true);
  expect(agentCall).toHaveBeenLastCalledWith("skills-save", {
    bot: "replay",
    owner: city,
    slug: "",
    revision: "",
    name: "Verify",
    summary: "Check slides",
    steps: ["Compare quotes"],
  });

  expect((await commands.listMemories.run({ bot: "replay" })).ok).toBe(true);
  expect(agentCall).toHaveBeenLastCalledWith("memory-list", { bot: "replay", owner: city, notesOnly: true });
  const firstPage = await commands.listMemories.run({ bot: "replay", limit: 1 });
  expect(firstPage.ok && firstPage.data.memories.map((m) => m.id)).toEqual(["m1"]);
  const cursor = firstPage.ok ? (firstPage.data.nextCursor ?? "") : "";
  expect(cursor).not.toBe("");
  const lastPage = await commands.listMemories.run({ bot: "replay", limit: 1, cursor });
  expect(lastPage.ok && lastPage.data.memories.map((m) => m.id)).toEqual(["m2"]);
  expect(lastPage.ok && lastPage.data.nextCursor).toBeUndefined();

  expect((await commands.saveMemory.run({ bot: "replay", topic: "Style", text: "Cite page numbers." })).ok).toBe(true);
  expect(agentCall).toHaveBeenLastCalledWith("memory-save", {
    bot: "replay",
    owner: city,
    topic: "Style",
    text: "Cite page numbers.",
  });

  expect((await commands.deleteMemory.run({ bot: "replay", id: "m1", expectedUpdatedAt: 20, confirmed: true })).ok).toBe(true);
  expect(agentCall).toHaveBeenLastCalledWith("memory-remove", {
    bot: "replay",
    owner: city,
    id: "m1",
    expectedUpdatedAt: 20,
  });

  expect((await commands.listPasses.run({ cityId: city, bot: "replay" })).ok).toBe(true);
  expect(agentCall).toHaveBeenLastCalledWith("devices-grants", { owner: city, bot: "replay" });

  expect((await commands.grantPass.run({ bot: "replay", can: ["ai/*", "stt/*"], confirmed: true })).ok).toBe(true);
  expect(agentCall).toHaveBeenLastCalledWith("bots-save", { owner: city, bot: "replay", grantedScopes: ["ai/*", "stt/*"] });

  expect((await commands.revokePass.run({ bot: "replay", confirmed: true })).ok).toBe(true);
  expect(agentCall).toHaveBeenLastCalledWith("devices-revoke", { owner: city, bot: "replay" });

  view.set({ ...view.getSnapshot(), closed: 100 });
  expect((await commands.listSkills.run({ bot: "replay" })).ok).toBe(true);
  expect((await commands.saveMemory.run({ bot: "replay", text: "Blocked" })).ok).toBe(false);
  expect((await commands.grantPass.run({ bot: "replay", can: ["ai/*"], confirmed: true })).ok).toBe(false);
});
