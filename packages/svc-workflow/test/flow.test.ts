import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BoardAction, BoardTask, PublicReplay, RuleInput } from "@pol/contract/svc/workflow";
import type { CityWorkReceipt, CityWorkService } from "@pol/svc-agent";
import { expect, onTestFinished, test } from "vitest";
import { CityBoard } from "../src/board.ts";
import { openKernel } from "../src/kernel/index.ts";
import { required } from "../src/rules.ts";
import { RegistryStore } from "../src/store.ts";

const city = "city",
  me = "lead",
  backup = "backup",
  quote = "The river sensors record hourly readings.";
const rule: RuleInput = {
  name: "Slides",
  methodId: "replay",
  agentId: "materials",
  reviewerId: "pairing",
  coordinator: me,
  backup,
  time: "09:00",
  timeZone: "UTC",
  days: 7,
  trigger: "both",
  budgetMicros: 10000,
  monthlyMicros: 20000,
  requireReview: false,
  autoAttach: true,
};
function scenario(overrides: Partial<RuleInput> = {}, conflict = false, response = `MATCH: ${quote}`) {
  const dir = mkdtempSync(join(tmpdir(), "board-"));
  let clock = Date.UTC(2026, 0, 2, 8, 59, 50);
  const source: PublicReplay = {
    id: "tape",
    at: clock - 1000,
    href: "/archive/b/public",
    title: "River",
    version: "1",
    slides: conflict ? ["A", "B"] : ["A"],
    evidence: JSON.stringify({ transcript: [{ text: quote }], candidates: [{ pages: [{ text: quote }] }] }),
    state: conflict ? "conflict" : "ready",
  };
  const jobs = new Map<string, CityWorkReceipt>();
  const writes: string[] = [];
  const people = [me, backup];
  const agents: CityWorkService = {
    primary: (id) => `${id}-bot`,
    primaryBinding: (id) => ({ bot: `${id}-bot`, revision: "1" }),
    get: (id) => jobs.get(id),
    stop: (id) => jobs.get(id),
    submit(input) {
      const { requestId, agentId } = input;
      expect(jobs.has(requestId)).toBe(false);
      const receipt: CityWorkReceipt = {
        requestId,
        agentId,
        city,
        owner: city,
        payer: city,
        task: requestId,
        job: `job${requestId}`,
        state: "done",
        text: conflict ? "Which source?" : response,
        tokens: 12,
        attempts: 1,
        spent: 500,
        pending: 0,
        held: 0,
        unresolved: 0,
        ...(input.replyTo ? { bot: input.replyTo.bot } : {}),
      };
      jobs.set(requestId, receipt);
      return receipt;
    },
  };
  const replay = {
    scan: async () => [source],
    attach: async (id: string, version: string, allowed: () => boolean) => {
      expect(allowed()).toBe(true);
      expect(version).toBe(source.version);
      writes.push(id);
      return { href: "/archive/b/replay", evidence: quote };
    },
    manage: () => () => {},
  };
  const open = () =>
    new CityBoard({
      city,
      store: new RegistryStore(join(dir, "registry.db"), city),
      kernel: openKernel(join(dir, "workflow.db"), city),
      agents,
      replay,
      coordinators: () => people,
      now: () => clock,
    });
  let board = open();
  onTestFinished(() => {
    board.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const act = (input: BoardAction, actor = me, key = randomUUID()) => board.act(actor, key, input);
  const current = () => board.snapshot(me);
  const tick = async (count = 1) => {
    for (let i = 0; i < count; i++) await board.tick();
  };
  function change(action: string) {
    const r = required(current().rules[0]);
    return act({ action, id: r.id, revision: r.revision, confirmed: true });
  }
  async function start() {
    await tick();
    act({ action: "consent", id: "lead-bot", enabled: true });
    act({ action: "save", rule: { ...rule, ...overrides } });
    change("preview");
    expect(jobs.size).toBe(0);
    expect(writes.length).toBe(0);
    change("enable");
  }
  const task = () => required(current().tasks[0]);
  const decide = (action: string, t: BoardTask = task(), actor = me) =>
    act({ action, id: t.id, revision: t.revision, text: "Check the source", confirmed: true }, actor);
  return {
    source,
    start,
    current,
    task,
    tick,
    decide,
    change,
    act,
    people,
    jobs,
    writes,
    advance: (ms: number) => {
      clock += ms;
    },
    restart() {
      board.close();
      board = open();
    },
    update: () => board.changed(),
  };
}
test("the same paid action occurs once across a daily trigger, repeated event and restart", async () => {
  const h = scenario();
  await h.start();
  await h.tick(2);
  h.restart();
  h.advance(10000);
  h.update();
  await h.tick(4);
  expect(h.current().tasks).toHaveLength(1);
  expect(h.task()).toMatchObject({ status: "completed", spent: 1000, href: "/archive/b/replay" });
  expect(h.jobs.size).toBe(2);
  expect(h.writes).toEqual(["tape"]);
});
test("a work group is created without a client, persisted, private, and can only resume once", async () => {
  const h = scenario({}, true);
  await h.start();
  await h.tick(4);
  h.restart();
  await h.tick(5);
  const t = h.task();
  expect(t.status).toBe("waiting_review");
  expect(h.current().rooms).toHaveLength(1);
  expect(h.current().rooms[0]?.messages.map((m) => m.role)).toEqual(["agent", "bot", "agent", "bot", "agent"]);
  expect(h.act({ action: "consent", id: "backup-bot", enabled: true }, backup).rooms).toHaveLength(0);
  expect(() => h.decide("approve", t, backup)).toThrow();
  h.decide("approve", t);
  expect(() => h.decide("approve", t)).toThrow();
  await h.tick(2);
  expect(h.task().status).toBe("completed");
  expect(h.writes).toHaveLength(0);
  h.advance(31 * 86400000);
  await h.tick();
  expect(h.current().rooms[0]?.messages).toHaveLength(0);
});
test("explicit review returns one stage and stops on revocation", async () => {
  const h = scenario({ requireReview: true });
  await h.start();
  await h.tick(3);
  const t = h.task();
  expect(t.status).toBe("waiting_review");
  h.decide("return");
  await h.tick(2);
  expect(h.jobs.size).toBe(3);
  expect(() => h.decide("approve", t)).toThrow();
  h.change("pause");
  expect(() => h.decide("approve")).toThrow();
  h.change("resume");
  h.decide("approve");
  h.change("revoke");
  await h.tick(2);
  expect(h.task().status).toBe("terminated");
  expect(h.writes).toEqual([]);
});
test("a changed source invalidates the decision and re-routes only the new work", async () => {
  const h = scenario({ requireReview: true });
  await h.start();
  await h.tick(3);
  const t = h.task();
  h.source.version = "2";
  h.update();
  await h.tick(4);
  expect(() => h.decide("approve", t)).toThrow();
  expect(h.current().tasks).toHaveLength(2);
  expect(h.writes).toEqual([]);
});
test("a method share is an immutable copy, not a permission and request conflicts are rejected", () => {
  const h = scenario();
  const key = randomUUID();
  const v = { action: "share", name: "Compare", steps: "Listen", checks: "Match a quote", exception: "Ask", confirmed: true };
  h.act(v, me, key);
  expect(h.act(v, me, key).methods).toHaveLength(2);
  expect(() => h.act({ ...v, name: "Updated" }, me, key)).toThrow();
  expect(h.current().methods[0]?.contributor).toEqual(me);
  expect(h.current().rules).toHaveLength(0);
});

test.each([
  [
    `The recording and slide deck share an exact quote: "${quote}" (Source: River readings). No conflict exists, and no additional information is needed.`,
    true,
  ],
  [`MATCH: “${quote}”`, true],
  [`There is a conflict. MATCH: ${quote}`, false],
  [`The sources do not share an exact quote: "${quote}"`, false],
  ["MATCH: There is a fabricated citation.", false],
] as const)("checks exact source text before trusting a model response %s", async (response, matched) => {
  const h = scenario({}, false, response);
  await h.start();
  await h.tick(7);
  expect(h.writes).toHaveLength(matched ? 1 : 0);
});
