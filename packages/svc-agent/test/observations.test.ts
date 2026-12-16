import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, test } from "vitest";
import type { ObservationKind, PersonalFact, PersonalScope } from "../src/observations.ts";
import { AgentStore } from "../src/store.ts";

const city = "city";
const owner = "owner";
const bot = "editor";
const scope = { city, owner, bot, project: "" };
const project = { ...scope, project: "b".repeat(24) };
const habit: PersonalFact = { kind: "habit", text: "I review the agenda first." };
const goal: PersonalFact = { kind: "goal", text: "My goal is an open library." };
const close: (() => void)[] = [];

afterEach(() => {
  for (const fn of close.reverse()) fn();
  close.length = 0;
});

function open(path = ":memory:") {
  const store = new AgentStore(path);
  close.push(() => store.close());
  return store;
}

function request(store: AgentStore, s: PersonalScope = scope, delegated = false) {
  const job = store.createJob({
    city: s.city,
    asker: s.owner,
    bot: s.bot,
    ask: "A private message",
    slot: "main",
    think: false,
    now: 1,
    ...(s.project && { clientId: `dmp_${s.project}_${"c".repeat(64)}` }),
    ...(delegated && { holder: "delegate", cap: "grant" }),
  }).job.id;
  return { job, seq: 1, now: 2, facts: [habit], forget: [], revision: store.observations.revision(s) };
}

test("personal context stays separate from memory files, manual notes, projects and other people", () => {
  const store = open();
  const saved = store.observations;
  const task = request(store);
  const work = request(store, project);
  saved.record(scope, task);
  saved.record(project, { ...work, facts: [goal] });
  expect(saved.list(scope)).toMatchObject([
    { topic: "Work habits", id: expect.stringMatching(/^obs_/), origin: "agent", kind: "profile", text: habit.text },
  ]);
  expect(saved.list(project)).toMatchObject([{ topic: "Long-term goals", text: goal.text }]);
  expect(saved.all(city, owner, bot)).toHaveLength(2);
  for (const other of [
    { ...scope, bot: "other" },
    { ...scope, city: "other" },
    { ...scope, owner: "other" },
    { ...project, project: "a".repeat(24) },
  ]) {
    expect(saved.list(other)).toEqual([]);
  }
  expect(store.listMemories(city, owner, bot)).toEqual([]);
  expect(store.getMemoryMarkdown(city, owner, bot)).not.toContain(habit.text);
  expect(() => store.saveMemory({ city, owner, bot, id: saved.list(scope)[0]?.id ?? "", text: "Fake", now: 3 })).toThrow();
});

test("a repeated choice needs two distinct owner turns, and duplicate evidence stays private until then", () => {
  const store = open();
  const saved = store.observations;
  const f = { ...habit, repeated: true };
  const first = { ...request(store), facts: [f, f] };
  saved.record(scope, first);
  saved.record(scope, { ...first, revision: saved.revision(scope) });
  expect(saved.all(city, owner, bot)).toEqual([]);
  const seq = store.appendEvent(first.job, "user", { text: habit.text }, 3).seq;
  saved.record(scope, { ...first, revision: saved.revision(scope), seq, now: 4 });
  expect(saved.list(scope)).toMatchObject([{ text: habit.text }]);
  saved.record(scope, { ...request(store), facts: [habit, habit] });
  expect(saved.list(scope)).toHaveLength(1);
});

test("concurrent jobs can add independent facts, but delayed work cannot undo corrections or removals after restart", () => {
  const root = mkdtempSync(join(tmpdir(), "observations-"));
  close.push(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "data.sqlite");
  const store = open(path);
  const saved = store.observations;
  const first = request(store);
  const second = request(store);
  saved.record(scope, first);
  saved.record(scope, { ...second, facts: [goal] });
  const id = saved.list(scope).find((row) => row.text === habit.text)?.id;
  if (!id) throw new Error("Expected a learned habit");
  expect(saved.list(scope)).toHaveLength(2);
  const late = request(store);
  expect(saved.edit(city, owner, bot, id, "Review the outline first.", 5)).toMatchObject({ id, origin: "owner" });
  saved.record(scope, late);
  saved.record(scope, { ...request(store), facts: [{ ...habit, replaces: id }], forget: [id] });
  expect(saved.list(scope)).toHaveLength(2);
  expect(saved.list(scope)[0]?.text).toBe("Review the outline first.");
  const pending = request(store);
  expect(saved.remove(city, "other", bot, id)).toBe(false);
  expect(saved.remove(city, owner, bot, id)).toBe(true);
  store.close();
  const later = open(path).observations;
  later.record(scope, pending);
  later.record(scope, { ...first, revision: later.revision(scope) });
  expect(later.list(scope)).toMatchObject([{ text: goal.text }]);
});

test("only an exact source can change a matching automatic entry, never a different project or user", () => {
  const store = open();
  const saved = store.observations;
  const first = request(store);
  saved.record(scope, request(store, scope, true));
  saved.record(scope, request(store, project));
  saved.record(scope, request(store, { ...scope, owner: "another" }));
  saved.record(scope, { ...first, seq: store.appendEvent(first.job, "assistant", { text: goal.text }, 5).seq });
  saved.record(scope, { ...first, seq: 99 });
  expect(saved.list(scope)).toEqual([]);
  saved.record(scope, first);
  const id = saved.list(scope)[0]?.id ?? "";
  const corrected = { ...habit, text: "I now review the budget first.", replaces: id };
  saved.record(project, { ...request(store, project), facts: [corrected], forget: [id] });
  expect(saved.list(project)).toEqual([]);
  expect(() => saved.edit(city, owner, "other", id, "Unavailable", 4)).toThrow();
  saved.record(scope, { ...request(store), facts: [corrected] });
  expect(saved.list(scope)).toMatchObject([{ text: corrected.text }]);
  saved.record(scope, { ...request(store), facts: [], forget: [id] });
  expect(saved.list(scope)).toEqual([]);
});

test("limits, withdrawal and clearing history apply to the private store", () => {
  const root = mkdtempSync(join(tmpdir(), "observations-"));
  close.push(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "data.sqlite");
  const store = open(path);
  const saved = store.observations;
  saved.record(scope, { ...request(store), facts: [{ ...habit, text: "x".repeat(241) }] });
  expect(saved.list(scope)).toEqual([]);
  saved.record(project, request(store, project));
  const db = new DatabaseSync(path);
  close.push(() => db.close());
  db.prepare("insert into agent_studies values (?,?,?,?,?,?,?,?)").run(
    city,
    owner,
    bot,
    "rev",
    JSON.stringify({ book: { areas: [{ id: project.project }] } }),
    "[]",
    0,
    1,
  );
  db.prepare("update agent_studies set state=?").run(JSON.stringify({ book: { areas: [] } }));
  expect(saved.list(project)).toEqual([]);
  saved.record(scope, request(store));
  store.resetAgentHistory(city, () => {});
  expect(saved.all(city, owner, bot)).toEqual([]);
});

test("a simultaneous duplicate cannot revive a forgotten fact", () => {
  const store = open();
  const saved = store.observations;
  saved.record(scope, request(store));
  const id = saved.list(scope)[0]?.id ?? "";
  saved.record(scope, { ...request(store), facts: [habit], forget: [id] });
  expect(saved.list(scope)).toEqual([]);
});

test("short facts support free-form categories, preserve owner edits and stay bounded", () => {
  const store = open();
  const saved = store.observations;
  const topics: Record<ObservationKind, string> = {
    goal: "Long-term goals",
    person: "People",
    habit: "Work habits",
    preference: "Preferences",
    writing: "Writing style",
  };
  const facts: readonly PersonalFact[] = [
    goal,
    { kind: "person", text: "My coeditor organizes the monthly reading group." },
    habit,
    { kind: "preference", text: "Use examples from our fieldwork before the diagrams." },
  ];
  saved.record(scope, { ...request(store), facts });
  saved.record(scope, { ...request(store), facts: [{ kind: "writing", text: "I like articles with clear headings." }] });
  expect(
    saved
      .list(scope)
      .map((m) => m.topic)
      .sort(),
  ).toEqual(Object.values(topics).sort());
  const id = saved.list(scope)[0]?.id ?? "";
  saved.edit(city, owner, bot, id, "Prefer practical examples.", 3);
  const revision = saved.revision(scope);
  saved.edit(city, owner, bot, id, "Prefer local examples.", 4);
  expect(saved.revision(scope)).not.toBe(revision);
  for (let i = 0; i < 10; i++) {
    const batch = Array.from({ length: 9 }, (_, j) => ({ ...habit, text: `Reading list ${i} group ${j}.` }));
    saved.record(scope, { ...request(store), facts: batch, now: 5 + i });
  }
  const rows = saved.list(scope);
  expect(rows).toHaveLength(64);
  expect(rows.some((row) => row.id === id && row.origin === "owner")).toBe(true);
  expect(rows.some((row) => row.text.includes("group 8."))).toBe(false);
});
