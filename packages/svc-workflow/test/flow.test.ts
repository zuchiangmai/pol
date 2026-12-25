import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BoardAction, BoardTask, PublicReplay, RuleInput } from "@pol/contract/svc/workflow";
import type { CityWorkInput, CityWorkReceipt, CityWorkService } from "@pol/svc-city-mcp";
import { memoryLimits, Quota, QuotaLedger } from "@pol/svc-kit";
import { beforeEach, expect, onTestFinished, test } from "vitest";
import { CityBoard } from "../src/board.ts";
import { openKernel } from "../src/kernel/index.ts";
import { hash, required } from "../src/rules.ts";
import { RegistryStore } from "../src/store.ts";
import { AgentStore, createCityWork } from "./work-fixture.ts";

let service: AgentStore;
beforeEach(async () => {
  service = await AgentStore.open(":memory:");
  return () => service.close();
});

const city = "city",
  me = "lead",
  backup = "backup",
  quote = "The river sensors record hourly readings.";
const rule: RuleInput = {
  name: "Slides",
  methodId: "replay",
  agentId: "replay",
  reviewerId: "replay",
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
  let closed = false;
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
    persist: async () => {},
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
  const sources = [source];
  const replay = {
    editorial: () => [{ event: "public-event", title: source.title, href: source.href, replay: "ready" as const, updatedAt: clock }],
    scan: async () => sources,
    attach: async (id: string, version: string, allowed: () => boolean) => {
      expect(allowed()).toBe(true);
      expect(version).toBe(source.version);
      writes.push(id);
      return { href: "/archive/b/replay", evidence: quote };
    },
    manage: () => () => {},
  };
  let editor: (agentId?: string) => number = () => 0;
  const open = () =>
    new CityBoard({
      city,
      store: new RegistryStore(join(dir, "registry.db"), city),
      kernel: openKernel(join(dir, "workflow.db"), city),
      agents,
      roster: service.rosters.forCity(city),
      assigningEditor: {
        progress: (cityId, who, at, read) => {
          expect(cityId).toBe(city);
          return read(at - 1000).map((row) => ({ ...row, owner: me, assignment: "review", canOpen: who === me }));
        },
        manage(owner, read) {
          expect(owner).toBe(city);
          editor = read;
          return () => {
            editor = () => 0;
          };
        },
      },
      replay,
      cityOpen: () => !closed,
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
    if (current().rules[0]?.grantRequired) change("grant");
    change("enable");
  }
  const task = () => required(current().tasks[0]);
  const decide = (action: string, t: BoardTask = task(), actor = me) =>
    act({ action, id: t.id, revision: t.revision, text: "Check the source", confirmed: true }, actor);
  return {
    source,
    sources,
    agents,
    start,
    current,
    snapshot: (who: string) => board.snapshot(who),
    editor: (agentId?: string) => editor(agentId),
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
    suspend: () => {
      closed = true;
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
  expect(h.task()).toMatchObject({ status: "completed", spent: 500, href: "/archive/b/replay" });
  expect(h.jobs.size).toBe(1);
  expect(h.writes).toEqual(["tape"]);
});
function groupReplies(h: ReturnType<typeof scenario>, reply: (turn: number) => string) {
  const prompts: string[] = [];
  const submit = h.agents.submit;
  h.agents.submit = (input) => {
    const result = submit(input);
    if (!input.groupMessage) return result;
    prompts.push(input.prompt);
    const receipt = { ...result, text: reply(prompts.length) };
    h.jobs.set(input.requestId, receipt);
    return receipt;
  };
  return prompts;
}
test("long public evidence keeps the opening question and latest reply in every work group turn", async () => {
  const h = scenario({}, true);
  h.source.evidence = JSON.stringify({
    transcript: [{ text: `Opening remarks${"🌲".repeat(6500)}` }],
    candidates: [{ pages: [{ text: "Closing remarks" }] }],
  });
  const prompts = groupReplies(h, (turn) => `${"y".repeat(2900)}Question ${turn}?`);
  await h.start();
  await h.tick(9);
  expect(prompts).toHaveLength(4);
  for (const [turn, prompt] of prompts.entries()) {
    expect(prompt.length).toBeLessThanOrEqual(12500);
    expect(Buffer.from(prompt).toString() === prompt).toBe(true);
    for (const text of ["Which one belongs to this recording?", "A / B", h.source.href, "Opening remarks", "Closing remarks"]) {
      expect(prompt.includes(text), text).toBe(true);
    }
    if (turn) expect(prompt.includes(`Question ${turn}?`)).toBe(true);
  }
  expect(h.task().status).toBe("waiting_review");
  expect(h.writes).toEqual([]);
});
test.each([
  { conflict: false, requireReview: false, citation: quote, attach: true },
  { conflict: false, requireReview: true, citation: quote, attach: false },
  { conflict: false, requireReview: false, citation: "A different quote.", attach: false },
  { conflict: true, requireReview: false, citation: quote, attach: false },
])("work group citation guidance preserves source and review checks %j", async ({ conflict, requireReview, citation, attach }) => {
  const h = scenario({ requireReview }, conflict, "Check the source.");
  const prompts = groupReplies(h, () => `MATCH: ${citation}`);
  await h.start();
  await h.tick(9);
  expect(prompts.length).toBeGreaterThan(0);
  for (const prompt of prompts) expect(prompt.includes("MATCH:") && prompt.includes("verbatim")).toBe(!conflict);
  expect(h.writes).toEqual(attach ? ["tape"] : []);
  expect(h.task().status).toBe(attach ? "completed" : "waiting_review");
});
test("a repeated reply stops paid follow-ups and keeps the original message and both charges across a restart", async () => {
  const h = scenario({}, true);
  await h.start();
  await h.tick(8);
  h.restart();
  await h.tick(4);
  expect(h.current().rooms[0]?.messages.map((m) => m.role)).toEqual(["agent", "bot"]);
  expect(h.task()).toMatchObject({ status: "waiting_review", spent: 1500, held: 0, pending: 0 });
  expect(h.jobs.size).toBe(3);
  expect(h.writes).toEqual([]);
});
test("a work group is created without a client, persisted, private, and can only resume once", async () => {
  const h = scenario({}, true);
  const submit = h.agents.submit;
  h.agents.submit = (input) => {
    const result = submit(input);
    if (!input.groupMessage) return result;
    const receipt = { ...result, text: input.replyTo ? "Check the second page." : "Can you confirm the date?" };
    h.jobs.set(input.requestId, receipt);
    return receipt;
  };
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
  expect(h.jobs.size).toBe(2);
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

test("the monthly total tracks each billable call, even for a task opened in the previous month", async () => {
  const h = scenario({}, true);
  const shift = Date.UTC(2026, 0, 31, 23, 59, 50) - Date.UTC(2026, 0, 2, 8, 59, 50);
  h.advance(shift);
  h.source.at += shift;
  await h.start();
  await h.tick();
  expect(h.current().rules[0]?.spent).toBe(500);
  h.advance(20_000);
  await h.tick(2);
  expect(h.task().spent).toBe(1000);
  expect(h.current().rules[0]?.spent).toBe(500);
});

test.each([true, false])(
  "an outstanding paid call including a room reply (%s) protects the rule budget through cancellation and restart",
  async (reply) => {
    const h = scenario({ budgetMicros: 2000, monthlyMicros: 2500 }, reply);
    const submitted: CityWorkInput[] = [];
    const submit = h.agents.submit;
    const enqueue = (input: CityWorkInput) => {
      submitted.push(input);
      const done = submit(input);
      const queued = { ...done, spent: 0, attempts: 0, state: "queued" as const };
      h.jobs.set(input.requestId, queued);
      return queued;
    };
    h.agents.stop = (id) => {
      const receipt = required(h.jobs.get(id));
      const held = { ...receipt, unresolved: 1, attempts: 1, held: 700, state: "stopped" as const };
      h.jobs.set(id, held);
      return held;
    };
    await h.start();
    if (reply) {
      await h.tick(2);
      expect(h.task().status).toBe("consulting");
    }
    h.agents.submit = enqueue;
    await h.tick();
    const first = h.task();
    const request = required(submitted[0]);
    expect(!!request.replyTo).toBe(reply);
    h.sources.push({ ...h.source, id: "fresh" });
    h.update();
    await h.tick();
    expect(submitted).toHaveLength(1);
    h.decide("stop", first);
    expect(h.current().rules[0]?.held).toBe(700);
    h.restart();
    const stopped = required(h.jobs.get(request.requestId));
    h.jobs.set(request.requestId, { ...stopped, held: 0, pending: 700 });
    await h.tick();
    expect(submitted).toHaveLength(1);
    expect(h.current().tasks.find((t) => t.id === first.id)).toMatchObject({ status: "terminated", held: 0, pending: 700 });
    h.jobs.delete(request.requestId);
    await h.tick();
    expect(submitted).toHaveLength(1);
    h.jobs.set(request.requestId, { ...stopped, held: 0, spent: 600, unresolved: 0 });
    await h.tick(2);
    expect(h.current().tasks.find((t) => t.id === first.id)).toMatchObject({
      status: "terminated",
      spent: reply ? 1100 : 600,
      held: 0,
      pending: 0,
    });
    expect(h.current().rules[0]).toMatchObject({ spent: reply ? 1100 : 600, held: 0 });
    expect(submitted).toHaveLength(2);
    expect(submitted[1]?.budgetMicros).toBe(reply ? 1400 : 1900);
  },
);

test("a work reply awaiting billing verification cannot choose a deck or resume the task", async () => {
  const h = scenario({}, false, "Ask which source to use.");
  await h.start();
  await h.tick(2);
  const submit = h.agents.submit;
  h.agents.submit = (input) => {
    const pending = { ...submit(input), text: `MATCH: ${quote}`, spent: 0, pending: 250, unresolved: 1 };
    h.jobs.set(input.requestId, pending);
    return pending;
  };
  await h.tick(3);
  expect(h.writes).toEqual([]);
  expect(h.task()).toMatchObject({ status: "waiting_review", pending: 250 });
  expect(h.current().rooms[0]?.messages.map((m) => m.role)).toEqual(["agent"]);
});

test("more spending, new write rights and rollback each need a distinct confirmation on the current version", async () => {
  const h = scenario({ autoAttach: false });
  await h.start();
  const revise = (input: RuleInput) => {
    const latest = required(h.current().rules[0]);
    h.act({ action: "save", rule: input, id: latest.id, revision: latest.revision });
    h.change("preview");
  };
  revise({ ...rule, budgetMicros: 15000 });
  expect(() => h.change("enable")).toThrow();
  h.change("grant");
  expect(h.current().rules[0]?.liveVersion).toBe(1);
  h.change("enable");
  revise({ ...rule, autoAttach: false });
  h.change("enable");
  expect(() => h.change("rollback")).toThrow();
  h.change("grantRollback");
  h.change("rollback");
  expect(h.current().rules[0]?.liveVersion).toBe(2);
});

test("the decision cites the actual conflicting decks even when the agent claims success", async () => {
  const h = scenario();
  h.source.slides = ["Original", "Revision"];
  h.source.state = "conflict";
  await h.start();
  await h.tick(9);
  expect(h.task().summary).toContain("Original");
  expect(h.task().summary).toContain("Revision");
  expect(h.task().summary).not.toContain("MATCH:");
  expect(h.writes).toHaveLength(0);
});

test("a new coordinator can take over after the first coordinator leaves and old links stop working", async () => {
  const h = scenario({}, true);
  await h.start();
  h.act({ action: "consent", enabled: true, id: "backup-bot" }, backup);
  await h.tick(3);
  const before = h.task();
  h.people.shift();
  await h.tick(6);
  expect(() => h.current()).toThrow();
  const recovered = h.act({ action: "consent", enabled: true, id: "backup-bot" }, backup);
  expect(recovered.tasks[0]?.owner).toBe(backup);
  expect(recovered.rooms.map((r) => r.bot)).toEqual(["backup-bot"]);
  expect(() => h.decide("approve", before)).toThrow();
  h.decide("approve", required(recovered.tasks[0]), backup);
  await h.tick(2);
  expect(h.act({ action: "consent", enabled: true, id: "backup-bot" }, backup).tasks[0]?.status).toEqual("completed");
  expect(h.writes).toHaveLength(0);
});

test("a closed city stops both work and changes without hiding the existing record", async () => {
  const h = scenario();
  await h.start();
  h.suspend();
  expect(() => h.change("pause")).toThrow();
  await h.tick(6);
  expect(h.current().rules).toHaveLength(1);
  expect(h.jobs.size).toBe(0);
  expect(h.writes).toEqual([]);
});

test("the board joins public Replay and Recap status without sharing the private handoff or running a rule", () => {
  const h = scenario();
  const row = { event: "public-event", replay: "ready", assignment: "review", owner: me };
  expect(h.snapshot(me).editorial).toMatchObject([{ ...row, canOpen: true }]);
  expect(h.snapshot(backup).editorial).toMatchObject([{ ...row, canOpen: false }]);
  expect(() => h.snapshot("guest")).toThrow();
  expect(h.jobs.size).toBe(0);
  expect(h.writes).toEqual([]);
});
test("an old board imports every managed assistant once, preserving roles and inactive states across restarts", async () => {
  const dir = mkdtempSync(join(tmpdir(), "board-upgrade-"));
  onTestFinished(() => rmSync(dir, { force: true, recursive: true }));
  const path = join(dir, "registry.sqlite");
  const old = new RegistryStore(path, city);
  const agent = { id: "materials", name: "Check", duty: "Check public sources.", revision: 4, status: "paused" };
  const revoked = { ...agent, id: "custom", status: "revoked", revision: 11 };
  const insert = old.db.prepare("INSERT INTO board VALUES('agent', ?, ?)");
  for (const item of [agent, revoked]) insert.run(item.id, JSON.stringify(item));
  old.close();
  const db = join(dir, "agents", "agent.sqlite");
  const host = await AgentStore.open(db);
  const board = new RegistryStore(path, city);
  const roster = host.rosters.forCity(city);
  expect(() => board.bindRoster(host.rosters.forCity("wrong"))).toThrow();
  board.bindRoster(roster);
  expect(roster.get("recap")?.status).toBe("active");
  expect(roster.get("feed")?.status).toBe("active");
  expect(roster.get(revoked.id)).toEqual(revoked);
  expect(roster.get("replay")).toMatchObject({ id: "replay", name: "Replay", status: "paused", revision: 4 });
  expect(roster.get("materials")).toBeUndefined();
  expect(board.db.prepare("SELECT 1 FROM board WHERE kind='agent'").get()).toBeUndefined();
  roster.setStatus("replay", 4, "active");
  board.close();
  await host.close();
  const reopened = await AgentStore.open(db);
  const resumed = new RegistryStore(path, city);
  onTestFinished(async () => {
    resumed.close();
    await reopened.close();
  });
  expect(() => resumed.bindRoster(service.rosters.forCity(city))).toThrow();
  resumed.bindRoster(reopened.rosters.forCity(city));
  expect(reopened.rosters.forCity(city).get(revoked.id)).toEqual(revoked);
  expect(reopened.rosters.forCity(city).get("replay")).toMatchObject({ id: "replay", status: "active", revision: 5 });
});

test("the board reads and edits the city-owned roster with revision, confirmation and membership checks", () => {
  const h = scenario();
  const roster = service.rosters.forCity(city);
  const request = { action: "addAgent", name: "Public reader", duty: "Verify slides." };
  expect(() => h.act(request, "guest")).toThrow();
  const key = randomUUID();
  const reader = required(h.act(request, me, key).agents[0]);
  expect(roster.get(reader.id)).toEqual(reader);
  h.act(request, me, key);
  expect(roster.list().filter((agent) => agent.name === request.name)).toHaveLength(1);
  expect(() => h.act({ ...request, name: "Other" }, me, key)).toThrow();
  expect(() => h.act({ action: "revokeAgent", id: reader.id, revision: 1 })).toThrow();
  h.act({ action: "pauseAgent", id: reader.id, revision: reader.revision });
  expect(roster.get(reader.id)).toEqual({ ...reader, status: "paused", revision: 2 });
  expect(() => h.act({ action: "resumeAgent", id: reader.id, revision: 1 })).toThrow();
  h.people.shift();
  expect(() => h.act({ action: "resumeAgent", id: reader.id, revision: 2 })).toThrow();
  h.act({ action: "revokeAgent", id: reader.id, revision: 2, confirmed: true }, backup);
  expect(roster.get(reader.id)).toEqual({ ...reader, status: "revoked", revision: 3 });
  expect(h.snapshot(backup).agents).toEqual(roster.list());
});

test("recap and feed have independent controls and never act as Replay slide matchers", () => {
  const h = scenario();
  for (const id of ["recap", "feed"] as const) {
    const actor = () => required(h.current().agents.find((a) => a.id === id));
    const change = (action: string) => h.act({ action, id, confirmed: true, revision: actor().revision });
    expect(actor().name).toBe(id === "recap" ? "Recap" : "Feed");
    expect(h.editor(id)).toBe(1);
    expect(() => h.act({ action: "save", rule: { ...rule, agentId: id } })).toThrow(/Choose a Replay agent/);
    expect(() => h.act({ action: "save", rule: { ...rule, reviewerId: id } })).toThrow(/Choose a Replay agent/);
    change("pauseAgent");
    expect(h.editor(id)).toBe(0);
    expect(h.editor("replay")).toBe(1);
    h.restart();
    expect(h.editor(id)).toBe(0);
    change("resumeAgent");
    expect(h.editor(id)).toBe(3);
    change("revokeAgent");
    h.restart();
    expect(h.editor(id)).toBe(-1);
    expect(() => change("resumeAgent")).toThrow();
  }
  expect(h.editor("replay")).toBe(1);
  h.act({ action: "pauseAgent", id: "replay", revision: 1 });
  expect(h.editor("replay")).toBe(0);
  expect(h.jobs.size).toBe(0);
});

test("pausing a roster member blocks further work and revocation ends the existing task", async () => {
  const h = scenario({ requireReview: true });
  await h.start();
  await h.tick(2);
  expect(h.jobs.size).toBe(1);
  expect(h.task().status).toBe("waiting_review");
  h.act({ action: "pauseAgent", id: "replay", revision: 1 });
  h.sources.push({ ...h.source, id: "tape-2" });
  h.update();
  h.restart();
  await h.tick(3);
  expect(h.jobs.size).toBe(1);
  h.act({ action: "revokeAgent", id: "replay", revision: 2, confirmed: true });
  await h.tick(3);
  expect(h.current().tasks.every((t) => t.status === "terminated")).toBe(true);
  expect(h.writes).toEqual([]);
});

test("a failed board migration leaves the old rows recoverable and repeated binding keeps the original roster", () => {
  const board = new RegistryStore(":memory:", city);
  onTestFinished(() => board.close());
  const roster = service.rosters.forCity(city);
  const old = { id: "materials", name: "Sources", duty: "Review.", revision: 3, status: "revoked" };
  board.db.prepare("INSERT INTO board VALUES('agent', ?, ?)").run(old.id, JSON.stringify(old));
  board.db.exec("CREATE TRIGGER interrupted BEFORE DELETE ON board WHEN OLD.kind='agent' BEGIN SELECT RAISE(ABORT,'interrupted'); END;");
  expect(() => board.bindRoster(roster)).toThrow("interrupted");
  expect(board.db.prepare("SELECT id FROM board WHERE kind='agent'").get()?.id).toBe(old.id);
  expect(roster.get(old.id)).toEqual(old);
  board.db.exec("DROP TRIGGER interrupted");
  board.bindRoster(roster);
  expect(roster.get("replay")).toMatchObject({ id: "replay", status: "revoked", revision: 3 });
  expect(roster.get(old.id)).toBeUndefined();
  expect(board.db.prepare("SELECT id FROM board WHERE kind='agent'").get()).toBeUndefined();
});

test("contradictory agent records fail closed without replacing the registry or discarding the old record", () => {
  const board = new RegistryStore(":memory:", city);
  onTestFinished(() => board.close());
  const roster = service.rosters.forCity(city);
  const old = { id: "materials", name: "Sources", duty: "Review.", revision: 3, status: "active" };
  const current = { ...old, revision: 4, status: "revoked" };
  roster.initialize([current]);
  board.db.prepare("INSERT INTO board VALUES('agent', ?, ?)").run(old.id, JSON.stringify(old));
  expect(() => board.bindRoster(roster)).toThrow();
  expect(roster.get(old.id)).toEqual(current);
  expect(board.db.prepare("SELECT body FROM board WHERE kind='agent'").get()?.body).toEqual(JSON.stringify(old));
  expect(board.get("receipt", "agent-roster")).toBeUndefined();
});

test.each([false, true])("billing waits for durable acceptance and cannot overwrite a concurrent stop (room %s)", async (room) => {
  const h = scenario({}, room);
  await h.start();
  if (room) await h.tick(2);
  function gate() {
    let resolve = () => {};
    const promise = new Promise<void>((done) => {
      resolve = done;
    });
    return { resolve, promise };
  }
  const saving = gate();
  const resume = gate();
  h.agents.persist = () => {
    saving.resolve();
    return resume.promise;
  };
  const advancing = h.tick();
  await saving.promise;
  try {
    const before = h.task();
    expect(before.charges).toHaveLength(room ? 1 : 0);
    h.decide("stop", before);
  } finally {
    resume.resolve();
    await advancing;
  }
  expect(h.task().status).toBe("terminated");
  h.restart();
  expect(h.task().status).toBe("terminated");
});

test("updateAgent updates replay or custom agent name and duty with revision checks while protecting recap and feed", () => {
  const h = scenario();
  const updated = h.act({
    action: "updateAgent",
    id: "replay",
    revision: 1,
    name: "Replay Producer",
    duty: "Check public recordings, transcripts, and slides.",
  });
  const agent = updated.agents.find((a) => a.id === "replay");
  expect(agent).toEqual({
    id: "replay",
    name: "Replay Producer",
    duty: "Check public recordings, transcripts, and slides.",
    status: "active",
    revision: 2,
  });
  expect(() => h.act({ action: "updateAgent", id: "replay", revision: 1, name: "Stale", duty: "Stale duty." })).toThrow();
  expect(() => h.act({ action: "updateAgent", id: "recap", revision: 1, name: "Renamed Recap", duty: "Changed duty." })).toThrow();
  expect(() => h.act({ action: "updateAgent", id: "feed", revision: 1, name: "Renamed Feed", duty: "Changed duty." })).toThrow();
  expect(() => h.act({ action: "updateAgent", id: "replay", revision: 2, name: "   ", duty: "Valid duty." })).toThrow();
  h.act({ action: "revokeAgent", id: "replay", revision: 2, confirmed: true });
  expect(() => h.act({ action: "updateAgent", id: "replay", revision: 3, name: "Revoked", duty: "Cannot update." })).toThrow();
});

test("reopening RegistryStore losslessly migrates legacy pol primary consent and consulting rooms to demos", () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-workflow-demos-migrate-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "board.sqlite");
  const old = new RegistryStore(path, city);
  old.put("consent", me, { bot: "pol", revision: "rev-0001" });
  old.put("room", "room-1", {
    id: "room-1",
    owner: me,
    taskId: "task-1",
    bot: "pol",
    state: "open",
    deadline: 999999,
    messages: [
      { author: "materials", role: "agent", text: "Check quote.", at: 1 },
      { author: "pol", role: "bot", text: "Verified.", at: 2 },
    ],
  });
  old.close();

  const upgraded = new RegistryStore(path, city);
  onTestFinished(() => upgraded.close());
  expect(upgraded.get("consent", me)).toEqual({ bot: "demos", revision: "rev-0001" });
  expect(upgraded.get("room", "room-1")).toEqual({
    id: "room-1",
    owner: me,
    taskId: "task-1",
    bot: "demos",
    state: "open",
    deadline: 999999,
    messages: [
      { author: "materials", role: "agent", text: "Check quote.", at: 1 },
      { author: "demos", role: "bot", text: "Verified.", at: 2 },
    ],
  });
});

test("upgrading a v0.3.221 SQLite board and roster migrates materials, pairing, and assigning-editor rows atomically and idempotently", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-board-v2-migrate-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const boardPath = join(dir, "board.sqlite");
  const agentPath = join(dir, "agent.sqlite");

  const agentStore = await AgentStore.open(agentPath);
  onTestFinished(() => agentStore.close());
  const roster = agentStore.rosters.forCity(city);
  roster.initialize([
    { id: "custom-checker", name: "Custom Checker", duty: "Audit bilingual cues.", status: "active", revision: 2 },
    { id: "assigning-editor", name: "Assigning editor", duty: "Legacy recap duty.", status: "paused", revision: 3 },
    { id: "pairing", name: "Slides", duty: "Legacy slides duty.", status: "paused", revision: 5 },
    { id: "materials", name: "Materials", duty: "Legacy materials duty.", status: "active", revision: 2 },
  ]);

  const legacyStore = new RegistryStore(boardPath, city);
  legacyStore.put("receipt", "agent-roster", city);
  legacyStore.put("service", "translation", {
    owner: me,
    managed: true,
    service: {
      id: "translation",
      name: "Replay subtitles",
      revision: 2,
      status: "active",
      agentId: "materials",
      budgetMicros: 500,
      monthlyMicros: 5000,
      spent: 100,
      held: 0,
    },
  });
  const sampleTask: BoardTask = {
    id: "task-legacy",
    ruleId: "rule-legacy",
    version: 1,
    revision: 2,
    title: "Legacy Replay",
    status: "waiting_review",
    stage: "Slides",
    agentId: "pairing",
    owner: me,
    materialId: "tape-1",
    summary: "Check slide 2",
    href: "/archive/b/tape-1",
    roomId: "room-legacy",
    createdAt: 1000,
    updatedAt: 2000,
    spent: 1000,
    held: 0,
    pending: 0,
    charges: [
      { agentId: "materials", job: "j1", spent: 500, held: 0, pending: 0, tokens: 10 },
      { agentId: "pairing", job: "j2", spent: 500, held: 0, pending: 0, tokens: 12 },
    ],
    history: ["Materials · materials", "Slides · pairing"],
    canReturn: true,
    canRetry: false,
  };
  const legacyRelease = {
    workflowId: "wf-1",
    versionId: "ver-1",
    fingerprint: "fp-1",
    rule: {
      ...rule,
      id: "rule-legacy",
      revision: 3,
      version: 1,
      status: "active",
      liveVersion: 1,
      liveStatus: "active",
      grantRequired: false,
      rollbackGrantRequired: false,
      liveSummary: "",
      rollbackSummary: "",
      creator: me,
      preview: "",
      nextAt: 0,
      spent: 1000,
      held: 0,
      approvedBy: me,
      agentId: "materials",
      reviewerId: "pairing",
    },
  };
  legacyStore.put("rule", "rule-legacy", legacyRelease);
  legacyStore.put("live", "rule-legacy", legacyRelease);
  legacyStore.put("history", "rule-legacy", legacyRelease);
  legacyStore.put("serviceWork", "sw-legacy", {
    task: { ...sampleTask, id: "sw-legacy", ruleId: "translation", agentId: "materials" },
    item: { href: "/archive/b/tape-1", lang: "th", title: "Legacy Replay", version: "v1", complete: false },
    accepted: 1,
    chargedMonth: 0,
  });
  legacyStore.put("work", "task-legacy", {
    key: "k-1",
    task: sampleTask,
    release: legacyRelease,
    source: "v1",
    selected: "",
    question: "Which deck?",
    rounds: 1,
    binding: "rev-1",
    pendingReply: "",
    pendingBill: { requestId: "req-bill", job: "j2", agentId: "pairing" },
    reviews: [
      { agentId: "materials", sourceIds: ["a1"] },
      { agentId: "pairing", sourceIds: ["a2"] },
    ],
    pausedByHuman: false,
    reviewed: false,
    revoked: false,
    completedWrite: false,
  });
  legacyStore.put("room", "room-legacy", {
    id: "room-legacy",
    taskId: "task-legacy",
    owner: me,
    bot: "demos",
    state: "open",
    deadline: 999999,
    messages: [
      { author: "materials", role: "agent", text: "Opening question", at: 10 },
      { author: "demos", role: "bot", text: "Coordinator answer", at: 20 },
      { author: "pairing", role: "agent", text: "Follow-up", at: 30 },
    ],
  });
  legacyStore.close();

  const upgraded = new RegistryStore(boardPath, city);
  onTestFinished(() => upgraded.close());
  upgraded.bindRoster(roster);

  expect(upgraded.get("receipt", "agent-roster-v2")).toBe(city);
  expect(roster.list().map((a) => [a.id, a.status, a.revision])).toEqual([
    ["replay", "active", 5],
    ["recap", "paused", 3],
    ["feed", "active", 1],
    ["custom-checker", "active", 2],
  ]);
  expect(upgraded.get("service", "translation")?.service.agentId).toBe("replay");
  expect(upgraded.get("serviceWork", "sw-legacy")?.task.agentId).toBe("replay");
  expect(upgraded.get("serviceWork", "sw-legacy")?.task.charges.map((c) => c.agentId)).toEqual(["replay", "replay"]);
  for (const kind of ["rule", "live", "history"] as const) {
    expect(upgraded.get(kind, "rule-legacy")?.rule).toMatchObject({ agentId: "replay", reviewerId: "replay" });
  }
  const migratedWork = upgraded.get("work", "task-legacy");
  expect(migratedWork?.task.agentId).toBe("replay");
  expect(migratedWork?.task.charges.map((c) => c.agentId)).toEqual(["replay", "replay"]);
  expect(migratedWork?.release.rule).toMatchObject({ agentId: "replay", reviewerId: "replay" });
  expect(migratedWork?.pendingBill?.agentId).toBe("replay");
  expect(migratedWork?.reviews).toEqual([{ agentId: "replay", sourceIds: ["a1", "a2"] }]);
  expect(upgraded.get("room", "room-legacy")?.messages).toEqual([
    { author: "replay", role: "agent", text: "Opening question", at: 10 },
    { author: "demos", role: "bot", text: "Coordinator answer", at: 20 },
    { author: "replay", role: "agent", text: "Follow-up", at: 30 },
  ]);

  upgraded.bindRoster(roster);
  expect(roster.list().map((a) => a.id)).toEqual(["replay", "recap", "feed", "custom-checker"]);
});

test("explicit two-agent rules with a custom reviewer still execute both agent stages", async () => {
  const h = scenario();
  const created = h.act({ action: "addAgent", name: "Second Reviewer", duty: "Cross-check slide quotes." });
  const custom = required(created.agents.find((a) => a.name === "Second Reviewer"));
  await h.tick();
  h.act({ action: "save", rule: { ...rule, agentId: "replay", reviewerId: custom.id } });
  h.change("preview");
  h.change("grant");
  h.change("enable");
  await h.tick(3);
  expect(h.task()).toMatchObject({ status: "completed", spent: 1000 });
  expect(h.jobs.size).toBe(2);
  expect(h.task().charges.map((c) => c.agentId)).toEqual(["replay", custom.id]);
});

test("in-flight v0.3.221 two-stage kernel tasks, unsettled pendingBills, and open consulting rooms complete cleanly after v2 upgrade", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-board-inflight-v2-"));
  const agentStore = await AgentStore.open(":memory:");
  const quota = new Quota({
    ledger: new QuotaLedger(":memory:"),
    limits: memoryLimits(),
    ai: { city, roles: () => [], aliases: () => new Map() },
  });
  onTestFinished(async () => {
    await agentStore.close();
    quota.ledger.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const clock = Date.UTC(2026, 0, 2, 9, 0, 0);
  const roster = agentStore.rosters.forCity(city);
  roster.initialize([
    { id: "assigning-editor", name: "Assigning editor", duty: "Legacy editor", status: "active", revision: 1 },
    { id: "pairing", name: "Slides", duty: "Legacy slides", status: "active", revision: 1 },
    { id: "materials", name: "Materials", duty: "Legacy materials", status: "active", revision: 1 },
  ]);
  agentStore.rosters.save(
    { city, owner: me },
    "",
    JSON.stringify({
      main: "demos",
      groups: {},
      bots: [{ id: "demos", name: "Demos", icon: "bird", prompt: "", removed: false, updatedAt: 1 }],
    }),
  );
  const binding = agentStore.rosters.read({ city, owner: me }).revision;

  const realWork = createCityWork({
    store: agentStore,
    city,
    ledger: quota.ai,
    now: () => clock,
    isCoordinator: (who) => who === me,
    maxChars: () => 32_000,
    check: () => {},
    submit: (job) => {
      const text =
        job.dispatch?.kind === "evidence" && job.dispatch.practice ? JSON.stringify({ report: `MATCH: ${quote}` }) : `MATCH: ${quote}`;
      agentStore.updateJob(job.id, { state: "done", text, tokensUsed: 25, updatedAt: clock });
    },
    stop: () => {},
  });

  const kernelPath = join(dir, "workflow.db");
  const boardPath = join(dir, "board.db");
  const preKernel = openKernel(kernelPath, city);
  const published = preKernel.publish({
    actor: me,
    name: "Legacy Two Stage",
    requestId: "pub-legacy",
    stages: [
      { kind: "agent", id: "materials", title: "Materials", prompt: "Check sources." },
      { kind: "agent", id: "match", title: "Slides", prompt: "Match slides." },
      { kind: "agent", id: "deliver", title: "Delivery", prompt: "Verify the public result." },
    ],
  });

  const kTask2 = preKernel.create({
    workflowId: published.workflowId,
    versionId: published.versionId,
    requestId: "work-legacy-2",
    title: "In-flight Consulting Room",
    input: "tape-room",
    config: { ruleId: "rule-legacy", version: 1, agentId: "materials", reviewerId: "pairing", methodId: "replay", source: "1" },
  });
  const a2m = preKernel.prepare(kTask2.id, kTask2.revision, "Stage 1");
  const after2m = preKernel.finish({ taskId: kTask2.id, attemptId: a2m.id, jobId: a2m.jobId, outcome: "succeeded", output: "Need source" });
  const a2p = preKernel.prepare(kTask2.id, after2m.revision, "Stage 2");
  preKernel.finish({ taskId: kTask2.id, attemptId: a2p.id, jobId: a2p.jobId, outcome: "succeeded", output: "Ask room" });

  const kTask1 = preKernel.create({
    workflowId: published.workflowId,
    versionId: published.versionId,
    requestId: "work-legacy-1",
    title: "In-flight Stage 1",
    input: "tape-stage1",
    config: { ruleId: "rule-legacy", version: 1, agentId: "materials", reviewerId: "pairing", methodId: "replay", source: "1" },
  });
  const attempt1 = preKernel.prepare(kTask1.id, kTask1.revision, "Stage 1 prompt");
  const receipt1 = realWork.submit({
    requestId: attempt1.jobId,
    agentId: "materials",
    practice: "report",
    prompt: "Stage 1 prompt",
    budgetMicros: 5000,
  });
  preKernel.close();

  const roomReplyReq = hash("room-inflight", 0);
  realWork.submit({
    requestId: roomReplyReq,
    agentId: "pairing",
    prompt: "Room question",
    budgetMicros: 5000,
    groupMessage: true,
    replyTo: { coordinator: me, bot: "demos", revision: binding },
  });

  const legacyRelease = {
    workflowId: published.workflowId,
    versionId: published.versionId,
    fingerprint: "fp-legacy",
    rule: {
      ...rule,
      id: "rule-legacy",
      revision: 2,
      version: 1,
      status: "active",
      liveVersion: 1,
      liveStatus: "active",
      grantRequired: false,
      rollbackGrantRequired: false,
      liveSummary: "",
      rollbackSummary: "",
      creator: me,
      approvedBy: me,
      preview: "",
      nextAt: 0,
      spent: 0,
      held: 0,
      agentId: "materials",
      reviewerId: "pairing",
    },
  };

  const preStore = new RegistryStore(boardPath, city);
  preStore.put("receipt", "agent-roster", city);
  preStore.put("consent", me, { bot: "demos", revision: binding });
  preStore.put("rule", "rule-legacy", legacyRelease);
  preStore.put("live", "rule-legacy", legacyRelease);
  preStore.put("dispatch", hash(city, "replay", "tape-stage1", "1", true), kTask1.id);
  preStore.put("dispatch", hash(city, "replay", "tape-room", "1", true), kTask2.id);
  preStore.put("work", kTask1.id, {
    key: "k-stage1",
    release: legacyRelease,
    source: "1",
    selected: "",
    question: "",
    rounds: 0,
    binding: "",
    pendingReply: "",
    pendingBill: { requestId: attempt1.jobId, job: receipt1.job, agentId: "materials" },
    pausedByHuman: false,
    reviewed: false,
    revoked: false,
    completedWrite: false,
    task: {
      id: kTask1.id,
      ruleId: "rule-legacy",
      version: 1,
      revision: 2,
      title: "In-flight Stage 1",
      status: "running",
      stage: "Materials",
      agentId: "materials",
      owner: me,
      materialId: "tape-stage1",
      summary: "",
      href: "/archive/b/stage1",
      roomId: "",
      createdAt: clock - 1000,
      updatedAt: clock - 500,
      spent: 0,
      held: 100,
      pending: 0,
      charges: [{ agentId: "materials", job: receipt1.job, spent: 0, held: 100, pending: 0, tokens: 0 }],
      history: ["Materials · materials"],
      canReturn: false,
      canRetry: false,
    },
  });
  preStore.put("room", "room-inflight", {
    id: "room-inflight",
    taskId: kTask2.id,
    owner: me,
    bot: "demos",
    state: "open",
    deadline: clock + 900_000,
    messages: [{ author: "pairing", role: "agent", text: "Can you verify the slide quote?", at: clock - 400 }],
  });
  preStore.put("work", kTask2.id, {
    key: "k-room",
    release: legacyRelease,
    source: "1",
    selected: "",
    question: "Can you verify the slide quote?",
    rounds: 0,
    binding,
    pendingReply: roomReplyReq,
    pausedByHuman: false,
    reviewed: false,
    revoked: false,
    completedWrite: false,
    task: {
      id: kTask2.id,
      ruleId: "rule-legacy",
      version: 1,
      revision: 3,
      title: "In-flight Consulting Room",
      status: "consulting",
      stage: "Delivery",
      agentId: "pairing",
      owner: me,
      materialId: "tape-room",
      summary: "Asked for evidence",
      href: "/archive/b/room",
      roomId: "room-inflight",
      createdAt: clock - 1000,
      updatedAt: clock - 400,
      spent: 0,
      held: 0,
      pending: 0,
      charges: [],
      history: ["Asked for evidence"],
      canReturn: false,
      canRetry: false,
    },
  });
  preStore.close();

  const attached: string[] = [];
  const materials: PublicReplay[] = [
    {
      id: "tape-stage1",
      at: clock - 2000,
      href: "/archive/b/stage1",
      title: "In-flight Stage 1",
      version: "1",
      slides: ["Deck 1"],
      evidence: JSON.stringify({ transcript: [{ text: quote }], candidates: [{ pages: [{ text: quote }] }] }),
      state: "ready",
    },
    {
      id: "tape-room",
      at: clock - 2000,
      href: "/archive/b/room",
      title: "In-flight Consulting Room",
      version: "1",
      slides: ["Deck 2"],
      evidence: JSON.stringify({ transcript: [{ text: quote }], candidates: [{ pages: [{ text: quote }] }] }),
      state: "ready",
    },
  ];

  const board = new CityBoard({
    city,
    store: new RegistryStore(boardPath, city),
    kernel: openKernel(kernelPath, city),
    agents: realWork,
    roster,
    replay: {
      scan: async () => materials,
      attach: async (id) => {
        attached.push(id);
        return { href: `/archive/b/${id}-attached`, evidence: quote };
      },
      manage: () => () => {},
    },
    coordinators: () => [me],
    now: () => clock,
  });
  onTestFinished(() => board.close());

  for (let i = 0; i < 6; i++) await board.tick();

  const snap = board.snapshot(me);
  const done1 = snap.tasks.find((t) => t.id === kTask1.id);
  const done2 = snap.tasks.find((t) => t.id === kTask2.id);
  expect(done1).toMatchObject({ status: "completed", agentId: "replay", href: "/archive/b/tape-stage1-attached" });
  expect(done2).toMatchObject({ status: "completed", agentId: "replay", href: "/archive/b/tape-room-attached" });
  expect(attached.sort()).toEqual(["tape-room", "tape-stage1"]);
  expect(snap.rooms.find((r) => r.id === "room-inflight")?.state).toBe("closed");
});

test.each(["paused", "revoked"] as const)(
  "upgrading from v0.3.221 pauses an active 2-agent Replay rule and holds its queued task when legacy pairing was %s",
  async (pairingStatus) => {
    const dir = mkdtempSync(join(tmpdir(), `board-halted-rule-${pairingStatus}-`));
    const agentStore = await AgentStore.open(":memory:");
    const quota = new Quota({
      ledger: new QuotaLedger(":memory:"),
      limits: memoryLimits(),
      ai: { city, roles: () => [], aliases: () => new Map() },
    });
    onTestFinished(async () => {
      await agentStore.close();
      quota.ledger.close();
      rmSync(dir, { recursive: true, force: true });
    });

    const clock = Date.UTC(2026, 0, 2, 9, 0, 0);
    const roster = agentStore.rosters.forCity(city);
    roster.initialize([
      { id: "assigning-editor", name: "Assigning editor", duty: "Legacy editor", status: "active", revision: 1 },
      { id: "pairing", name: "Slides", duty: "Legacy slides", status: pairingStatus, revision: 2 },
      { id: "materials", name: "Materials", duty: "Legacy materials", status: "active", revision: 1 },
    ]);

    const submitted: string[] = [];
    const realWork = createCityWork({
      store: agentStore,
      city,
      ledger: quota.ai,
      now: () => clock,
      isCoordinator: (who) => who === me,
      maxChars: () => 32_000,
      check: () => {},
      submit: (job) => {
        submitted.push(job.id);
        agentStore.updateJob(job.id, {
          state: "done",
          text: JSON.stringify({ report: `MATCH: ${quote}` }),
          tokensUsed: 25,
          updatedAt: clock,
        });
      },
      stop: () => {},
    });

    const kernelPath = join(dir, "workflow.db");
    const boardPath = join(dir, "board.db");
    const preKernel = openKernel(kernelPath, city);
    const published = preKernel.publish({
      actor: me,
      name: "Halted Two Stage",
      requestId: "pub-halted",
      stages: [
        { kind: "agent", id: "materials", title: "Materials", prompt: "Check sources." },
        { kind: "agent", id: "match", title: "Slides", prompt: "Match slides." },
        { kind: "agent", id: "deliver", title: "Delivery", prompt: "Verify the public result." },
      ],
    });
    const heldTask = preKernel.create({
      workflowId: published.workflowId,
      versionId: published.versionId,
      requestId: "work-held",
      title: "Held Recording",
      input: "tape-held",
      config: { ruleId: "rule-halted", version: 1, agentId: "materials", reviewerId: "pairing", methodId: "replay", source: "1" },
    });
    preKernel.close();

    const legacyRelease = {
      workflowId: published.workflowId,
      versionId: published.versionId,
      fingerprint: "fp-halted",
      rule: {
        ...rule,
        id: "rule-halted",
        revision: 3,
        version: 1,
        status: "active",
        liveVersion: 1,
        liveStatus: "active",
        grantRequired: false,
        rollbackGrantRequired: false,
        liveSummary: "",
        rollbackSummary: "",
        creator: me,
        coordinator: me,
        backup: "",
        approvedBy: me,
        preview: "",
        nextAt: clock + 60_000,
        spent: 0,
        held: 0,
        agentId: "materials",
        reviewerId: "pairing",
      },
    };

    const preStore = new RegistryStore(boardPath, city);
    preStore.put("receipt", "agent-roster", city);
    preStore.put("rule", "rule-halted", legacyRelease);
    preStore.put("live", "rule-halted", legacyRelease);
    preStore.put("dispatch", hash(city, "replay", "tape-held", "1", true), heldTask.id);
    preStore.put("work", heldTask.id, {
      key: "k-held",
      release: legacyRelease,
      source: "1",
      selected: "",
      question: "",
      rounds: 0,
      binding: "",
      pendingReply: "",
      pausedByHuman: false,
      reviewed: false,
      revoked: false,
      completedWrite: false,
      task: {
        id: heldTask.id,
        ruleId: "rule-halted",
        version: 1,
        revision: 1,
        title: "Held Recording",
        status: "queued",
        stage: "Materials",
        agentId: "materials",
        owner: me,
        materialId: "tape-held",
        summary: "",
        href: "/archive/b/held",
        roomId: "",
        createdAt: clock - 1000,
        updatedAt: clock - 500,
        spent: 0,
        held: 0,
        pending: 0,
        charges: [],
        history: ["Held before upgrade"],
        canReturn: false,
        canRetry: false,
      },
    });
    preStore.close();

    const attached: string[] = [];
    const materials: PublicReplay[] = [
      {
        id: "tape-held",
        at: clock - 2000,
        href: "/archive/b/held",
        title: "Held Recording",
        version: "1",
        slides: ["Deck 1"],
        evidence: JSON.stringify({ transcript: [{ text: quote }], candidates: [{ pages: [{ text: quote }] }] }),
        state: "ready",
      },
      {
        id: "tape-new",
        at: clock - 1500,
        href: "/archive/b/new",
        title: "New Recording",
        version: "1",
        slides: ["Deck 2"],
        evidence: JSON.stringify({ transcript: [{ text: quote }], candidates: [{ pages: [{ text: quote }] }] }),
        state: "ready",
      },
    ];

    const board = new CityBoard({
      city,
      store: new RegistryStore(boardPath, city),
      kernel: openKernel(kernelPath, city),
      agents: realWork,
      roster,
      replay: {
        scan: async () => materials,
        attach: async (id) => {
          attached.push(id);
          return { href: `/archive/b/${id}-attached`, evidence: quote };
        },
        manage: () => () => {},
      },
      coordinators: () => [me],
      now: () => clock,
    });
    onTestFinished(() => board.close());

    expect(roster.get("replay")?.status).toBe("active");
    const migratedRule = board.snapshot(me).rules.find((r) => r.id === "rule-halted");
    expect(migratedRule).toMatchObject({
      agentId: "replay",
      reviewerId: "replay",
      status: "paused",
      liveStatus: "paused",
      nextAt: 0,
    });

    await board.tick();
    await board.tick();

    expect(submitted).toEqual([]);
    expect(attached).toEqual([]);
    expect(board.snapshot(me).tasks.map((t) => [t.id, t.status, t.agentId])).toEqual([[heldTask.id, "queued", "replay"]]);

    const resumed = board.act(me, "resume-halted-rule", {
      action: "resume",
      id: "rule-halted",
      revision: migratedRule?.revision ?? 0,
      confirmed: true,
    });
    expect(resumed.rules.find((r) => r.id === "rule-halted")).toMatchObject({ status: "active", liveStatus: "active" });

    board.changed();
    for (let i = 0; i < 10; i++) await board.tick();
    expect(submitted.length).toBeGreaterThan(0);
    expect(attached.sort()).toEqual(["tape-held", "tape-new"]);
  },
);
