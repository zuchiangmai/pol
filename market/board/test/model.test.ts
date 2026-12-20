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
