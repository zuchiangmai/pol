import { expect, test } from "vitest";
import { deviceCards } from "../src/device-cards.ts";
import { type CardSnapshot, interactionQueue } from "../src/interaction-loop.ts";

const scope = { city: "city", owner: "owner", bot: "demos", job: "conversation" };
const snapshot: CardSnapshot = {
  city: scope.city,
  me: scope.owner,
  canManageCity: true,
  activeBot: { id: scope.bot, scope: "self", plugins: [] },
  active: { ...scope, scope: "self", deliverables: [] },
  plugins: [],
  disabledPlugins: [],
};
const action = { job: scope.job, app: "events", command: "create", deliverableId: "event-card", actionId: "publish" };
const receiptKey = "conversation~event-card~plugin_command~publish";

test("replaying a device receipt preserves the original event result and never sends a second success", async () => {
  const queue = interactionQueue();
  const result = { code: "reading", unfinished: ["hosts"] };
  let created = false;
  const device = deviceCards(
    queue,
    () => snapshot,
    undefined,
    async () => {
      const resultJson = JSON.stringify(created ? { receiptKey } : result);
      created = true;
      return { ok: true, data: { ...action, executed: true, receiptKey, resultJson } };
    },
  );
  const phases: string[] = [];
  const off = device.watch(scope.job, (entry) => phases.push(entry.phase));
  await device.submit(action);
  const replay = await device.submit(action);
  expect(replay).toMatchObject({ ok: true, data: { receiptKey, executed: true } });
  const first = queue.peek(scope, ["events"]);
  expect(first.entries).toMatchObject([{ phase: "succeeded", result: { code: "reading", status: "partial" } }]);
  first.ack();
  await device.submit(action);
  expect(device.pending(scope.bot, scope.job, ["events"])).toBeUndefined();
  expect(phases).toEqual(["succeeded"]);
  off();
});

test("a plugin result containing its own receipt is still reported", async () => {
  const queue = interactionQueue();
  const device = deviceCards(
    queue,
    () => snapshot,
    undefined,
    async () => ({
      ok: true,
      data: { ...action, executed: true, receiptKey, resultJson: JSON.stringify({ receiptKey, code: "reading" }) },
    }),
  );
  await device.submit(action);
  expect(queue.peek(scope, ["events"]).entries).toMatchObject([{ phase: "succeeded", result: { code: "reading" } }]);
});
