import { cell } from "@pol/app-kit";
import { checkCommandSchemas, checkCommandsOffline } from "@pol/app-kit/testing";
import { expect, test, vi } from "vitest";
import { boardModel } from "../src/model.ts";
import { board, city, me } from "./data.ts";

function setup() {
  const view = cell({ did: city, loaded: true, me, holders: { coordinator: [me] }, closed: undefined as number | undefined });
  const call = vi.fn(async (_method: string, _params: unknown) => ({ board }));
  const ctx = {
    city: { source: view, now: view.getSnapshot },
    random: { bytes: () => new Uint8Array(16) },
    "svc.workflow": { call },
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
  const input = { ...target, service: { agentId: "pairing", budgetMicros: 250000, monthlyMicros: 1500000 } };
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
