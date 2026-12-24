import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BoardAction, BoardTask, PublicReplay, RuleInput } from "@pol/contract/svc/workflow";
import { AgentStore, type CityWorkInput, type CityWorkReceipt, type CityWorkService } from "@pol/svc-agent";
import { beforeEach, expect, onTestFinished, test } from "vitest";
import { CityBoard } from "../src/board.ts";
import { openKernel } from "../src/kernel/index.ts";
import { required } from "../src/rules.ts";
import { RegistryStore } from "../src/store.ts";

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
  let editor = () => 0;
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
    editor: () => editor(),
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
  expect(h.task()).toMatchObject({ status: "completed", spent: 1000, href: "/archive/b/replay" });
  expect(h.jobs.size).toBe(2);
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
  expect(h.task()).toMatchObject({ status: "waiting_review", spent: 2000, held: 0, pending: 0 });
  expect(h.jobs.size).toBe(4);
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

test("the monthly total tracks each billable call, even for a task opened in the previous month", async () => {
  const h = scenario();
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
      await h.tick(3);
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
      spent: reply ? 1600 : 600,
      held: 0,
      pending: 0,
    });
    expect(h.current().rules[0]).toMatchObject({ spent: reply ? 1600 : 600, held: 0 });
    expect(submitted).toHaveLength(2);
    expect(submitted[1]?.budgetMicros).toBe(reply ? 900 : 1900);
  },
);

test("a work reply awaiting billing verification cannot choose a deck or resume the task", async () => {
  const h = scenario({}, false, "Ask which source to use.");
  await h.start();
  await h.tick(3);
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
  await h.tick(4);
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
  expect(roster.get("assigning-editor")?.status).toBe("active");
  expect(roster.get(revoked.id)).toEqual(revoked);
  expect(roster.get(agent.id)).toEqual(agent);
  expect(board.db.prepare("SELECT 1 FROM board WHERE kind='agent'").get()).toBeUndefined();
  roster.setStatus(agent.id, agent.revision, "active");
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
  expect(reopened.rosters.forCity(city).get(agent.id)).toEqual({ ...agent, status: "active", revision: 5 });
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

test("the city assigning editor has separate controls and never acts as the slide matcher", () => {
  const h = scenario();
  const id = "assigning-editor";
  const actor = () => required(h.current().agents.find((a) => a.id === id));
  const change = (action: string) => h.act({ action, id, confirmed: true, revision: actor().revision });
  expect(actor().name).toBe("Assigning editor");
  expect(h.editor()).toBe(1);
  expect(() => h.act({ action: "save", rule: { ...rule, agentId: id } })).toThrow();
  expect(() => h.act({ action: "save", rule: { ...rule, reviewerId: id } })).toThrow();
  change("pauseAgent");
  expect(h.editor()).toBe(0);
  h.restart();
  expect(h.editor()).toBe(0);
  change("resumeAgent");
  expect(h.editor()).toBe(3);
  change("revokeAgent");
  h.restart();
  expect(h.editor()).toBe(-1);
  expect(() => change("resumeAgent")).toThrow();
  expect(h.jobs.size).toBe(0);
});

test("pausing a roster member blocks further work and revocation ends the existing task", async () => {
  const h = scenario();
  await h.start();
  await h.tick();
  expect(h.jobs.size).toBe(1);
  h.act({ action: "pauseAgent", id: "pairing", revision: 1 });
  h.restart();
  await h.tick(3);
  expect(h.jobs.size).toBe(1);
  h.act({ action: "revokeAgent", id: "pairing", revision: 2, confirmed: true });
  await h.tick(3);
  expect(h.task().status).toBe("terminated");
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
  expect(roster.list().filter((a) => a.id === old.id)).toEqual([old]);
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
  if (room) await h.tick(3);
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
    expect(before.charges).toHaveLength(room ? 2 : 0);
    h.decide("stop", before);
  } finally {
    resume.resolve();
    await advancing;
  }
  expect(h.task().status).toBe("terminated");
  h.restart();
  expect(h.task().status).toBe("terminated");
});

test("updateAgent updates a public agent name and duty with revision checks and protects assigning-editor", () => {
  const h = scenario();
  const updated = h.act({
    action: "updateAgent",
    id: "materials",
    revision: 1,
    name: "Materials Curator",
    duty: "Check public recordings, transcripts, and slides.",
  });
  const agent = updated.agents.find((a) => a.id === "materials");
  expect(agent).toEqual({
    id: "materials",
    name: "Materials Curator",
    duty: "Check public recordings, transcripts, and slides.",
    status: "active",
    revision: 2,
  });
  expect(() => h.act({ action: "updateAgent", id: "materials", revision: 1, name: "Stale", duty: "Stale duty." })).toThrow();
  expect(() =>
    h.act({ action: "updateAgent", id: "assigning-editor", revision: 1, name: "Renamed Editor", duty: "Changed duty." }),
  ).toThrow();
  expect(() => h.act({ action: "updateAgent", id: "materials", revision: 2, name: "   ", duty: "Valid duty." })).toThrow();
  h.act({ action: "revokeAgent", id: "materials", revision: 2, confirmed: true });
  expect(() => h.act({ action: "updateAgent", id: "materials", revision: 3, name: "Revoked", duty: "Cannot update." })).toThrow();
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
