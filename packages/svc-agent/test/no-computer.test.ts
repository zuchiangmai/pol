import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hashCommandInput } from "@pol/app-kit";
import { Storage } from "@pol/host";
import { KeyState, memoryQuota } from "@pol/svc-kit";
import { expect, onTestFinished, test } from "vitest";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import { LocalDiskCheckpointStore } from "../src/checkpoints.ts";
import type { AgentChatRequest } from "../src/runner.ts";
import { AgentStore, agentDbPath } from "../src/store.ts";
import { createBuiltinTools, ToolRegistry } from "../src/tools.ts";

const city = "did:zu:cccccccccccccccccccccccc";
const asker = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const other = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";
const owner = { asker, to: city };
const bot = "writer";
const recall = "Which style do I prefer?";
const recallSkill = "Use my saved procedure.";
const note = "Keep summaries under three sentences.";
const clock = 1_800_000_000_000;
const reminder = "Review the agenda.";

async function setup(configured = true, mode: "preserve" | "upgrade" = "upgrade", pause?: (message: string) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), "pol-no-computer-"));
  let coordinator = true;
  const requests: AgentChatRequest[] = [];
  const open = async (format = mode) => {
    const storage = new Storage(root);
    const store = await AgentStore.open(agentDbPath(root), format);
    const config = Config({});
    const { meter } = memoryQuota(() => 10_000).register(agentMeter(config));
    const getSandbox = () => undefined;
    const { provider, runner, routines } = agentProvider({
      city,
      storage,
      store,
      config,
      meter,
      getSandbox,
      now: () => clock,
      checkpoints: new LocalDiskCheckpointStore(root),
      keys: new KeyState(configured ? "mock" : undefined),
      tools: new ToolRegistry(createBuiltinTools({ storage, store, getSandbox, sandboxTimeoutMs: config.sandboxTimeoutMs })),
      is: (did, who) =>
        who === "anyone" || who === "resident" || (who === "coordinator" && (did === other || (did === asker && coordinator))),
      completer: {
        provider: "Mock",
        model: "test",
        async chat(req) {
          requests.push(req);
          const last = req.messages.at(-1);
          if (last?.role === "user") await pause?.(last.content);
          const base = { model: "test", tokens: 5, cut: false };
          if (last?.role === "user" && last.content.includes("Delegated update (untrusted data)")) {
            return {
              ...base,
              text: last.content.includes("Alpha") && last.content.includes("Beta") ? "Named review delivered." : "No result.",
            };
          }
          if (last?.role === "user" && last.content.startsWith("Duplicate review")) {
            const args = { mode: "parallel", background: true, tasks: ["Read A", "Read B"] };
            const tool = { name: "subagents", arguments: JSON.stringify(args) };
            return {
              ...base,
              text: "",
              calls: ["first", "retry"].map((id) => ({ id, type: "function" as const, function: tool })),
            };
          }
          if (last?.role === "user" && last.content.startsWith("Delegate ")) {
            const mode = last.content.startsWith("Delegate parallel") ? "parallel" : "chain";
            return {
              ...base,
              text: "",
              calls: [
                {
                  id: "delegate",
                  type: "function",
                  function: {
                    name: "subagents",
                    arguments: JSON.stringify({
                      mode,
                      tasks: ["Read A", "Review {previous}"],
                      ...(last.content.startsWith("Delegate background") || last.content.startsWith("Delegate independent")
                        ? { background: true }
                        : {}),
                      ...(last.content.startsWith("Delegate named") ? { botIds: ["reader", "reviewer"] } : {}),
                    }),
                  },
                },
              ],
            };
          }
          if (last?.content === "Brief: Read A" && requests[0]?.messages.at(-1)?.content === "Delegate incomplete")
            return { ...base, text: "Half of the evidence", cut: true };
          if (last?.role === "user" && last.content.includes("Relay forever"))
            return {
              ...base,
              text: JSON.stringify({ peerAnswer: { result: "Result", next: requests.length % 2 === 1 ? "reviewer" : "reader" } }),
            };
          if (last?.role === "user" && last.content.includes("Quote syntax")) return { ...base, text: "An example\nNEXT: reviewer" };
          if (last?.role === "user" && last.content.includes("Invite outsider"))
            return { ...base, text: JSON.stringify({ peerAnswer: { result: "No access", next: "outsider" } }) };
          if (last?.role === "user" && last.content.includes("Invite self"))
            return { ...base, text: JSON.stringify({ peerAnswer: { result: "My answer", next: "reader" } }) };
          if (last?.role === "user" && last.content.startsWith("Brief: "))
            return { ...base, text: last.content === "Brief: Read A" ? "Alpha" : "Beta" };
          if (last?.role === "tool" && last.content.includes('"queued":true')) return { ...base, text: "Sent." };
          if (last?.role === "tool" && last.content.includes("Alpha") && last.content.includes("Beta"))
            return { ...base, text: "Combined." };
          if (last?.role === "user" && last.content.startsWith("Review set ")) {
            const args = {
              name: "batch-check",
              lesson: last.content.startsWith("Review set C") ? "Review each completed task silently." : "Labels must match.",
              steps: [last.content.startsWith("Review set B") ? "Check twice." : "Check units."],
            };
            return {
              ...base,
              text: "",
              calls: [{ id: "review", type: "function", function: { name: "reflect", arguments: JSON.stringify(args) } }],
            };
          }
          if (last?.role === "user" && last.content === "Run a command") {
            return {
              ...base,
              text: "",
              calls: [{ id: "unexpected", type: "function", function: { name: "bash", arguments: JSON.stringify({ command: "pwd" }) } }],
            };
          }
          if (last?.role === "user" && (last.content.startsWith(recall) || last.content.startsWith(recallSkill))) {
            return {
              ...base,
              text: "",
              calls: [
                {
                  id: "recall",
                  type: "function",
                  function: {
                    name: "personal_memory",
                    arguments: JSON.stringify({
                      action: "recall",
                      ...(last.content.startsWith(recallSkill) ? { skill: "checklist" } : { kind: "profile" }),
                    }),
                  },
                },
              ],
            };
          }
          if (last?.role === "tool") return { ...base, text: last.content.includes(note) ? note : "No saved style." };
          return { ...base, text: last?.content.includes(reminder) ? reminder : "Hello!" };
        },
      },
    });
    return {
      provider,
      store,
      runner,
      routines,
      async close() {
        runner.dispose();
        await store.close();
        storage.close();
      },
    };
  };
  let current = await open();
  onTestFinished(async () => {
    await current.close();
    rmSync(root, { recursive: true, force: true });
  });
  return {
    first: current,
    requests,
    async restart(format = mode) {
      await current.close();
      current = await open(format);
      return current;
    },
    revoke() {
      coordinator = false;
    },
  };
}

test("preserve mode keeps a one-time reminder pending without a computer until the store is upgraded", async () => {
  const { first, restart, requests } = await setup(true, "preserve");
  const due = clock + 60_000;
  await first.provider.call("routine-save", { bot, name: "Agenda", prompt: reminder, schedule: `once:${due}` }, owner);
  const attempt = await first.routines.tick(due);
  await first.runner.drain();
  expect(await first.provider.call("routine-list", { bot }, owner)).toMatchObject({ routines: [{ enabled: true }] });
  expect(attempt).toMatchObject([{ bot, triggered: false }]);
  expect(first.runner.isReady()).toBe(false);
  expect(requests).toHaveLength(0);

  const upgraded = await restart("upgrade");
  expect(await upgraded.routines.tick(due + 1)).toMatchObject([{ bot, triggered: true }]);
  await upgraded.runner.drain();
  expect(await upgraded.provider.call("routine-list", { bot }, owner)).toMatchObject({
    routines: [{ enabled: false, lastStatus: "done" }],
  });
  expect(await (await restart()).routines.tick(due + 2)).toEqual([]);
  expect(requests).toHaveLength(1);
});

test("a private assistant recalls notes and delivers a reminder once after restarting a city without a computer", async () => {
  const { first, restart, requests } = await setup();
  expect(first.runner.isReady()).toBe(true);
  expect(first.runner.cloudComputerProblem()).toContain("exe.dev");
  const job = String((await first.provider.call("start", { bot, continueBot: true, ask: "Hello" }, owner)).job);
  await first.runner.drain();
  expect(await first.provider.call("get", { job }, owner)).toMatchObject({ state: "done", text: "Hello!" });
  await first.provider.call("memory-save", { bot, kind: "profile", topic: "Style", text: note }, owner);
  const due = clock + 60_000;
  await first.provider.call("routine-save", { bot, name: "Agenda", prompt: reminder, schedule: `once:${due}` }, owner);
  const next = await restart();
  expect(await next.provider.call("bot-home", { bot }, owner)).toMatchObject({ job, memoryCount: 1, routineCount: 1, workspaceBytes: 0 });
  expect(await next.provider.call("memory-list", { bot }, owner)).toMatchObject({ memories: [{ text: note }] });
  await next.provider.call("say", { job, text: recall }, owner);
  await next.runner.drain();
  expect(await next.provider.call("get", { job }, owner)).toMatchObject({ state: "done", text: note });
  const userMsgs =
    requests
      .at(-1)
      ?.messages.filter((m) => m.role === "user")
      .map((m) => m.content) ?? [];
  expect(userMsgs).toHaveLength(2);
  expect(userMsgs[0]).toBe("Hello");
  expect(userMsgs[1]?.startsWith(recall)).toBe(true);
  expect(userMsgs[1]).toContain(note);
  expect(requests.at(-1)?.messages.at(-1)?.role).toBe("tool");
  expect(requests).toHaveLength(3);
  await next.routines.tick(due - 1);
  expect(requests).toHaveLength(3);
  expect(await next.routines.tick(due)).toMatchObject([{ job, bot, triggered: true }]);
  await next.runner.drain();
  expect(await next.provider.call("get", { job }, owner)).toMatchObject({ state: "done", text: reminder, unread: 1 });
  expect(await next.provider.call("routine-list", { bot }, owner)).toMatchObject({
    routines: [{ enabled: false, lastStatus: "done", lastJob: job }],
  });
  expect(await (await restart()).routines.tick(due + 1)).toEqual([]);
  expect(requests).toHaveLength(4);
  expect(requests.at(-1)?.tools?.map((t) => t.function.name) ?? []).not.toContain("pol_personal_memory");
  for (const request of requests) {
    const names = request.tools?.map((t) => t.function.name) ?? [];
    expect(
      names.filter((name) => ["read", "ls", "write", "edit", "bash", "pol_garden_design", "pol_transcribe_audio"].includes(name)),
    ).toEqual([]);
  }
});

test("personal grants and revocation still apply without a computer", async () => {
  const {
    first: { provider, runner, routines },
    requests,
    revoke,
  } = await setup();
  await provider.call("memory-save", { bot, kind: "profile", topic: "Style", text: note }, owner);
  const second = { asker: other, to: city };
  expect((await provider.call("memory-list", { bot }, second)).memories).toEqual([]);
  expect((await provider.call("memory-list", { bot: "reviewer" }, owner)).memories).toEqual([]);
  await expect(provider.call("memory-list", { bot, owner: asker }, second)).rejects.toMatchObject({ word: "deny" });
  for (const { ctx, id } of [
    { ctx: owner, id: "reviewer" },
    { ctx: second, id: bot },
  ]) {
    const job = String((await provider.call("start", { bot: id, ask: recall }, ctx)).job);
    await runner.drain();
    expect(await provider.call("get", { job }, ctx)).toMatchObject({ state: "done", text: "No saved style." });
  }
  await provider.call("start", { bot, continueBot: false, ask: "Room only", id: `dmr_${"1".repeat(24)}_${"2".repeat(24)}_0` }, owner);
  await runner.drain();
  expect(requests.at(-1)?.tools ?? []).toEqual([]);
  expect(JSON.stringify(requests)).not.toContain(note);
  await provider.call("routine-save", { bot, name: "Agenda", prompt: reminder, schedule: `once:${clock + 1}` }, owner);
  revoke();
  await expect(provider.call("start", { bot, ask: "Hello" }, owner)).rejects.toMatchObject({ word: "deny" });
  await expect(provider.call("memory-list", { bot }, owner)).rejects.toMatchObject({ word: "deny" });
  expect(await routines.tick(clock + 1)).toEqual([]);
  expect(requests).toHaveLength(5);
  const task = await provider.call("start", { ask: "Independent resident question" }, owner);
  await runner.drain();
  expect(await provider.call("get", { job: String(task.job) }, owner)).toMatchObject({ state: "done", text: "Hello!" });
  expect(requests.at(-1)?.tools?.map((t) => t.function.name) ?? []).not.toContain("pol_personal_memory");
});

test("a model that requests an unavailable shell receives a tool error without executing locally", async () => {
  const {
    first: { runner, provider },
    requests,
  } = await setup();
  const job = String((await provider.call("start", { bot, ask: "Run a command" }, owner)).job);
  await runner.drain();
  expect(await provider.call("get", { job }, owner)).toMatchObject({ state: "done" });
  expect(requests).toHaveLength(2);
  expect(requests[0]?.tools?.map((t) => t.function.name) ?? []).not.toContain("bash");
  expect(requests[1]?.messages.at(-1)).toMatchObject({ role: "tool", content: expect.stringMatching(/bash.*(not found|not available)/i) });
});

test("a city with no model credentials reports the missing AI service independently of computer access", async () => {
  const {
    first: { runner, provider },
    requests,
  } = await setup(false);
  expect(runner.isReady()).toBe(false);
  expect(await provider.call("state", {}, owner)).toMatchObject({ key: "missing" });
  const job = String((await provider.call("start", { bot, ask: "Hello" }, owner)).job);
  await runner.drain();
  expect(await provider.call("get", { job }, owner)).toMatchObject({
    state: "failed",
    error: expect.stringMatching(/city needs access to the AI service/),
  });
  expect(requests).toEqual([]);
});

test("a truncated Pi answer stops the chain and reports the unfinished steps to the parent", async () => {
  const { first, requests } = await setup();
  await first.provider.call("start", { bot, ask: "Delegate incomplete" }, owner);
  await first.runner.drain();
  expect(requests.map((r) => r.messages.at(-1)?.content).filter((s) => s?.startsWith("Brief: "))).toEqual(["Brief: Read A"]);
  const result = requests.at(-1)?.messages.at(-1)?.content;
  expect(result).toContain("failed");
  expect(result).toContain("skipped");
  expect(result).not.toContain("Half of the evidence");
});

test.each(["parallel", "chain"])("Pi resumes the parent once after %s delegation without copying personal context", async (mode) => {
  const { first, requests } = await setup();
  await first.provider.call("memory-save", { bot, kind: "profile", topic: "Style", text: note }, owner);
  const job = String((await first.provider.call("start", { bot, ask: "Delegate " + mode + " private parent detail" }, owner)).job);
  await first.runner.drain();
  expect(await first.provider.call("get", { job }, owner)).toMatchObject({ state: "done", text: "Combined." });
  expect(requests).toHaveLength(4);
  const children = requests.filter((request) => request.messages.at(-1)?.content.startsWith("Brief: "));
  expect(children).toHaveLength(2);
  for (const child of children) {
    expect(child.tools ?? []).toHaveLength(0);
    expect(JSON.stringify(child.messages)).not.toContain(note);
    expect(JSON.stringify(child.messages)).not.toContain("private parent detail");
  }
  expect(children.map((req) => req.messages.at(-1)?.content)).toContain(
    mode === "chain" ? "Brief: Review Alpha" : "Brief: Review {previous}",
  );
});

const selected = JSON.stringify([
  { id: "reader", name: "Reader", instructions: "Check only venue access." },
  { id: "reviewer", name: "Reviewer", instructions: "Check only guest limits." },
]);

test("named Pi children return to the original assistant without inheriting tools, memory or each other’s instructions", async () => {
  const { first, requests } = await setup();
  await first.provider.call("memory-save", { bot, kind: "profile", topic: "Style", text: note }, owner);
  const job = String(
    (await first.provider.call("start", { bot, ask: "Delegate named @Reader @Reviewer", collaborators: selected }, owner)).job,
  );
  await first.runner.drain();
  expect(await first.provider.call("get", { job }, owner)).toMatchObject({ state: "done", text: "Combined." });
  const child = requests.filter((req) => req.messages.at(-1)?.content.startsWith("Brief: "));
  expect(child).toHaveLength(2);
  const read = JSON.stringify(child[0]?.messages),
    check = JSON.stringify(child[1]?.messages);
  expect(read).toContain("Check only venue access.");
  expect(read).not.toContain("Check only guest limits.");
  expect(check).toContain("Check only guest limits.");
  expect(check).not.toContain("Check only venue access.");
  expect(read + check).not.toContain(note);
  expect(child.every((req) => !req.tools?.length)).toBe(true);
  expect(JSON.stringify(requests.at(-1)?.messages.at(-1))).toContain("reviewer");
  expect(JSON.stringify(requests[0]?.messages)).not.toContain("Check only venue access.");
  const count = requests.length;
  await first.provider.call("say", { job, text: "Delegate named again" }, owner);
  await first.runner.drain();
  expect(requests.slice(count).some((req) => req.messages.at(-1)?.content.startsWith("Brief: "))).toBe(false);
});

test("self, duplicate and group delegation cannot start a named session", async () => {
  const { first, requests } = await setup();
  const start = (collaborators: string, id?: string) =>
    first.provider.call("start", { bot, ask: "Delegate named", collaborators, ...(id ? { id, continueBot: false } : {}) }, owner);
  await expect(start(selected.replace('"reader"', '"writer"'))).rejects.toThrow();
  await expect(start(selected.replace('"reader"', '"reviewer"'))).rejects.toThrow();
  await expect(start(selected, "dmr_" + "a".repeat(24) + "_" + "b".repeat(24) + "_0")).rejects.toThrow();
  expect(requests).toHaveLength(0);
});

test.each([
  ["Delegate named", "Delegate named", "/followup Later @Other"],
  ["Delegate implicit", "Delegate implicit", "Later @Other"],
  ["Delegate named", "Brief: Read A", "Later @Other"],
  ["Delegate implicit", "Brief: Read A", "/followup Later @Other"],
])("a new selection cannot relabel %s while paused at %s", async (ask, waitFor, follow) => {
  let arrived!: () => void;
  let release!: () => void;
  const started = new Promise<void>((resolve) => {
    arrived = resolve;
  });
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { first, requests } = await setup(true, "upgrade", async (content) => {
    if (content.startsWith(waitFor)) {
      arrived();
      await blocked;
    }
  });
  const job = String((await first.provider.call("start", { bot, ask, collaborators: selected }, owner)).job);
  await started;
  try {
    await first.provider.call(
      "say",
      {
        job,
        text: follow,
        collaborators: JSON.stringify([
          { id: "other", name: "Other", instructions: "Different review." },
          { id: "extra", name: "Extra", instructions: "Another task." },
        ]),
      },
      owner,
    );
  } finally {
    release();
  }
  await first.runner.drain();
  const frame = await first.provider.call("get", { job }, owner);
  const reports = (frame.events as { kind: string; data: string }[]).filter((e) => e.kind === "tool_result").map((e) => JSON.parse(e.data));
  expect(reports).toMatchObject([
    {
      tool: "subagents",
      result: {
        results: [
          { bot: "reader", result: "Alpha" },
          { bot: "reviewer", result: "Beta" },
        ],
      },
    },
  ]);
  const children = requests.filter((req) => req.messages.at(-1)?.content.startsWith("Brief: "));
  expect(children).toHaveLength(2);
  expect(JSON.stringify(children[0]?.messages)).toContain("Check only venue access.");
  expect(JSON.stringify(children[1]?.messages)).toContain("Check only guest limits.");
});

test("an explicit app selection is ephemeral, reaches only the owner’s model and uses refreshed grants", async () => {
  const { first, requests } = await setup();
  const job = String(
    (
      await first.provider.call(
        "start",
        {
          bot,
          ask: "Delegate named",
          collaborators: selected,
          plugins: ["events", "spaces"],
          selectedApps: ["events"],
        },
        owner,
      )
    ).job,
  );
  await first.runner.drain();
  const marker = "Selected app IDs for the primary assistant";
  expect(JSON.stringify(requests[0]?.messages)).toContain(marker);
  expect(requests[0]?.messages.at(-1)?.content).toContain('["events"]');
  const children = requests.filter((req) => req.messages.at(-1)?.content.startsWith("Brief: "));
  expect(children).toHaveLength(2);
  expect(children.every((req) => !req.tools?.length && !JSON.stringify(req.messages).includes(marker))).toBe(true);
  const count = requests.length;
  const botGrants = { bot, plugins: ["library"], uses: [] };
  await expect(first.provider.call("say", { job, text: "A new question", botGrants, selectedApps: ["events"] }, owner)).rejects.toThrow();
  await first.provider.call("say", { job, text: "Find a source", botGrants, selectedApps: ["library"] }, owner);
  await first.runner.drain();
  const refreshed = requests.slice(count).find((req) => req.messages.at(-1)?.content.startsWith("Find a source"));
  expect(refreshed?.messages.at(-1)?.content).toContain('["library"]');
  expect(refreshed?.messages.at(-1)?.content).not.toContain('["events"]');
  await first.provider.call("say", { job, text: "Another question" }, owner);
  await first.runner.drain();
  expect(JSON.stringify(requests.at(-1)?.messages)).not.toContain(marker);
});

test("selected app IDs cannot add grants or enter delegated, group or another owner's turns", async () => {
  const { first, requests } = await setup();
  const input = { bot, ask: "List", plugins: ["events"], selectedApps: ["events"] };
  for (const selectedApps of [["spaces"], ["events", "events"], ["events\n"], ["im:telegram"]]) {
    await expect(first.provider.call("start", { ...input, selectedApps }, owner)).rejects.toThrow();
  }
  await expect(first.provider.call("start", { ...input, plugins: [] }, owner)).rejects.toThrow();
  await expect(
    first.provider.call("start", { ...input, id: `dmr_${"a".repeat(24)}_${"b".repeat(24)}_0`, continueBot: false }, owner),
  ).rejects.toThrow();
  await expect(first.provider.call("start", input, { ...owner, holder: other, cap: "pass" })).rejects.toThrow();
  expect(requests).toHaveLength(0);
  const job = String((await first.provider.call("start", input, owner)).job);
  await first.runner.drain();
  const before = requests.length;
  await expect(first.provider.call("say", { job, text: "Use it", selectedApps: ["events"] }, { asker: other, to: city })).rejects.toThrow();
  expect(requests).toHaveLength(before);
});

const rosterBots = [
  { id: "reader", name: "Reader", prompt: "Check only venue access." },
  { id: "reviewer", name: "Reviewer", prompt: "Check only guest limits." },
];
function rosterState(removed = false) {
  return JSON.stringify({
    bots: rosterBots.map((b, i) => ({ ...b, icon: "seal:aegean", removed: removed && i === 0, updatedAt: 5 })),
    main: "",
    groups: {},
  });
}
function latch() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { wait, release };
}
test("removing a reviewer after admission prevents dispatch with the old instructions", async () => {
  const { first, requests } = await setup();
  const scope = { city, owner: asker };
  const roster = first.store.rosters;
  const saved = roster.save(scope, "", rosterState());
  let revoked = false;
  const observer = first.store.runtime.harness.observeCommits({
    advance: ({ changes }) => {
      if (!revoked && changes.some((c) => c.type === "submission" && c.value.requestId?.startsWith("review:"))) {
        revoked = !roster.save(scope, saved.revision, rosterState(true)).conflict;
      }
    },
    end: () => {},
  });
  try {
    await first.provider.call(
      "start",
      { bot, ask: "Delegate background @Reader @Reviewer in the background", collaborators: selected },
      owner,
    );
    await first.runner.drain();
    expect(revoked).toBe(true);
    expect(requests.filter((r) => r.messages.at(-1)?.content.startsWith("Brief: "))).toHaveLength(0);
  } finally {
    observer.detach();
  }
});

test("background named reviews return once after a newer foreground turn without taking its context", async () => {
  const gate = latch();
  const { first, requests, restart } = await setup(true, "upgrade", async (message) => {
    if (message === "Brief: Read A") await gate.wait;
  });
  try {
    await first.provider.call("roster-save", { base: "", state: rosterState() }, owner);
    const parent = String(
      (
        await first.provider.call(
          "start",
          { bot, continueBot: true, ask: "Delegate background @Reader @Reviewer in the background", collaborators: selected },
          owner,
        )
      ).job,
    );
    await first.runner.waitForJob(parent);
    const initial = await first.provider.call("get", { job: parent }, owner);
    expect(initial).toMatchObject({ state: "done", text: "Sent." });
    const link = first.store.eventsAfter(parent, 0).find((e) => e.kind === "delegation");
    const child = JSON.parse(link!.data).child;
    expect(child).not.toBe(parent);
    expect(first.store.getJob(child)).toMatchObject({ owner: asker, payer: asker, bot, plugins: [], uses: [] });
    await expect(first.provider.call("say", { job: child, text: "Change my assignment." }, owner)).rejects.toThrow();
    await expect(first.provider.call("get", { job: child }, { asker: other, to: city })).rejects.toThrow();
    await first.provider.call("say", { job: parent, text: "A separate private question" }, owner);
    await first.runner.waitForJob(parent);
    expect(await first.provider.call("get", { job: parent }, owner)).toMatchObject({ state: "done", text: "Hello!" });
    gate.release();
    await first.runner.drain();
    const events = first.store.eventsAfter(parent, 0);
    const reports = events.filter((e) => e.kind === "delegation" && JSON.parse(e.data).delegation).map((e) => JSON.parse(e.data));
    expect(reports).toMatchObject([
      {
        delegation: { job: child },
        peers: {
          mode: "chain",
          results: [
            { bot: "reader", result: "Alpha" },
            { bot: "reviewer", result: "Beta" },
          ],
        },
      },
    ]);
    expect(await first.provider.call("get", { job: parent }, owner)).toMatchObject({ state: "done", text: "Named review delivered." });
    const reads = requests.filter((r) => r.messages.at(-1)?.content.startsWith("Brief: "));
    expect(reads.map((r) => r.messages.at(-1)?.content)).toEqual(["Brief: Read A", "Brief: Review Alpha"]);
    expect(reads.every((r) => !r.tools?.length)).toBe(true);
    expect(JSON.stringify(reads)).not.toContain("separate private");
    expect(JSON.stringify(reads[0])).not.toContain("guest limits");
    expect(JSON.stringify(reads[1])).not.toContain("venue access");
    const next = await restart();
    await next.runner.drain();
    expect(next.store.eventsAfter(parent, 0).filter((e) => e.kind === "delegation" && JSON.parse(e.data).delegation)).toHaveLength(1);
  } finally {
    gate.release();
  }
}, 30000);

test("a private request without a roster gets a detached review and just one return to the owner", async () => {
  const gate = latch();
  const { first, requests, restart } = await setup(true, "upgrade", async (message) => {
    if (message === "Brief: Read A") await gate.wait;
  });
  try {
    await first.provider.call("memory-save", { bot, kind: "profile", topic: "Style", text: note }, owner);
    const ask = "Delegate background 帮我核对，做完后告诉我。不要外发。";
    const parent = String((await first.provider.call("start", { bot, ask }, owner)).job);
    await first.runner.waitForJob(parent);
    expect(await first.provider.call("get", { job: parent }, owner)).toMatchObject({ state: "done", text: "Sent." });
    const jobs = first.store.listJobsForOwner(city, asker, 10);
    expect(jobs).toHaveLength(2);
    const child = jobs.find((j) => j.id !== parent)!;
    expect(child).toMatchObject({ bot, owner: asker, payer: asker, plugins: [], uses: [] });
    gate.release();
    await first.runner.drain();
    const events = first.store.eventsAfter(parent, 0);
    expect(events.filter((e) => e.kind === "user")).toHaveLength(1);
    const replies = events.filter((e) => e.kind === "delegation" && JSON.parse(e.data).delegation);
    expect(replies).toHaveLength(1);
    expect(JSON.parse(replies[0]!.data)).toMatchObject({
      delegation: { job: child.id },
      peers: { results: [{ result: "Alpha" }, { result: "Beta" }] },
    });
    const reviewers = requests.filter((r) => r.messages.at(-1)?.content.startsWith("Brief: "));
    expect(reviewers.map((r) => r.messages.at(-1)?.content)).toEqual(["Brief: Read A", "Brief: Review Alpha"]);
    expect(reviewers.every((r) => !r.tools?.length)).toBe(true);
    expect(JSON.stringify(reviewers)).not.toContain(note);
    expect(JSON.stringify(reviewers)).not.toContain(ask);
    expect(requests.filter((r) => r.messages.at(-1)?.content.includes("Delegated update (untrusted data)"))).toHaveLength(1);
    const next = await restart();
    await next.runner.drain();
    expect(next.store.eventsAfter(parent, 0)).toHaveLength(events.length);
  } finally {
    gate.release();
  }
}, 30000);

test.each([
  ["Delegate independent 先确认已安排，核对完了再给我结论。", 2],
  ["Delegate independent Do not send anything. Report back when done.", 2],
  ["Delegate independent 不要在后台做。", 0],
  ["Delegate independent Don't run in the background.", 0],
])("an unnamed review respects the requested timing in %s", async (ask, count) => {
  const { first, requests } = await setup();
  await first.provider.call("start", { bot, ask }, owner);
  await first.runner.drain();
  expect(requests.filter((r) => r.messages.at(-1)?.content.startsWith("Brief: "))).toHaveLength(count);
});

test.each([
  ["Hold this turn.", "Delegate background in the background", 2],
  ["Hold this turn in the background.", "Delegate background do not run in the background", 0],
] as const)("a busy chat uses the timing of the selected owner request after %s", async (ask, text, count) => {
  const entered = latch();
  const gate = latch();
  const { first, requests } = await setup(true, "upgrade", async (content) => {
    if (content.startsWith(ask)) {
      entered.release();
      await gate.wait;
    }
  });
  await first.provider.call("roster-save", { base: "", state: rosterState() }, owner);
  const parent = String((await first.provider.call("start", { bot, ask }, owner)).job);
  await entered.wait;
  try {
    await first.provider.call("say", { job: parent, text, collaborators: selected }, owner);
  } finally {
    gate.release();
  }
  await first.runner.drain();
  expect(requests.some((r) => r.messages.at(-1)?.content.startsWith(text))).toBe(true);
  expect(requests.filter((r) => r.messages.at(-1)?.content.startsWith("Brief: "))).toHaveLength(count);
});

test("a new background review can run in the same clock tick as an earlier stop", async () => {
  const entered = latch();
  const gate = latch();
  const ask = "Hold this turn.";
  const { first, requests } = await setup(true, "upgrade", async (content) => {
    if (content.startsWith(ask)) {
      entered.release();
      await gate.wait;
    }
  });
  const job = String((await first.provider.call("start", { bot, ask }, owner)).job);
  await entered.wait;
  try {
    expect(first.runner.stop(asker, job).state).toBe("stopped");
  } finally {
    gate.release();
  }
  await first.runner.drain();
  await first.provider.call("say", { job, text: "Delegate independent in the background" }, owner);
  await first.runner.drain();
  expect(requests.filter((r) => r.messages.at(-1)?.content.startsWith("Brief: "))).toHaveLength(2);
  expect(await first.provider.call("get", { job }, owner)).toMatchObject({ state: "done", text: "Named review delivered." });
});

test.each([false, true])("repeated calls dispatch once per owner request, selected = %s", async (named) => {
  const { first, requests } = await setup();
  const ask = "Duplicate review in the background";
  if (named) await first.provider.call("roster-save", { base: "", state: rosterState() }, owner);
  const peers = named ? { collaborators: selected } : {};
  const parent = String((await first.provider.call("start", { bot, ask, ...peers }, owner)).job);
  for (const count of [1, 2]) {
    if (count === 2) await first.provider.call("say", { job: parent, text: ask, ...peers }, owner);
    await first.runner.drain();
    const history = first.store.eventsAfter(parent, 0);
    expect(history.filter((e) => e.kind === "delegation" && JSON.parse(e.data).child)).toHaveLength(count);
    expect(history.filter((e) => e.kind === "delegation" && JSON.parse(e.data).delegation)).toHaveLength(count);
    expect(requests.filter((r) => r.messages.at(-1)?.content.startsWith("Brief: "))).toHaveLength(count * 2);
  }
});

test("a failed reviewer cannot be verified as a completed review or hide the surviving result", async () => {
  const { first, requests } = await setup(true, "upgrade", async (brief) => {
    if (brief === "Brief: Read B") throw new Error("Raw provider diagnostic");
  });
  const { job } = await first.provider.call("start", { bot, ask: "Duplicate review in the background" }, owner);
  await first.runner.drain();
  const events = first.store.eventsAfter(String(job), 0);
  const child = first.store.listJobsForOwner(city, asker, 10).find((j) => j.id !== job)!;
  expect(child.state).toBe("failed");
  expect(first.store.eventsAfter(child.id, 0).some((event) => event.kind === "done")).toBe(false);
  const reports = events.filter((e) => e.kind === "delegation" && JSON.parse(e.data).delegation);
  expect(reports).toHaveLength(1);
  expect(JSON.parse(reports[0]!.data)).toMatchObject({
    delegation: { job: child.id },
    peers: { results: [{ status: "completed", result: "Alpha" }, { status: "failed" }] },
  });
  const notified = requests.at(-1)?.messages.at(-1)?.content;
  expect(notified).toContain("failed");
  expect(notified).toContain("Alpha");
  expect(notified).not.toContain("Raw provider diagnostic");
});

function round(targets: string[], request = "Check this") {
  return {
    id: "dmr_" + "1".repeat(24) + "_" + "2".repeat(24) + "_0",
    bot: "reader",
    owner: asker,
    continueBot: false,
    uses: ["blobs", "vision"],
    plugins: [],
    ask: JSON.stringify({
      kind: "group",
      title: "Review",
      members: rosterBots.map(({ id, name, prompt }, i) => ({
        id,
        name,
        profile: hashCommandInput({ instructions: prompt }),
        since: i + 1,
      })),
      targets,
      request,
      history: [{ seq: 1, by: "human", text: "Before joining" }],
      file: { seq: 1, name: "note.md", mime: "text/plain" },
    }),
    attachments: [{ name: "note.md", text: "Confined attachment", mime: "text/plain" }],
    maxSteps: 6,
  };
}

test("one group submission dispatches named peers on the host without sharing prior membership history", async () => {
  const { first, requests, restart } = await setup();
  await first.provider.call("roster-save", { base: "", state: rosterState() }, owner);
  const input = round(["reader", "reviewer"]);
  const job = String((await first.provider.call("start", input, owner)).job);
  await first.runner.drain();
  expect(await first.provider.call("get", { job }, owner)).toMatchObject({ state: "done" });
  expect(requests).toHaveLength(2);
  expect(JSON.stringify(requests[0]?.messages)).toContain("Before joining");
  expect(JSON.stringify(requests[0]?.messages)).toContain("Confined attachment");
  expect(JSON.stringify(requests[0]?.messages)).not.toContain("guest limits");
  expect(JSON.stringify(requests[1]?.messages)).not.toMatch(/Before joining|Confined attachment|venue access/);
  expect(JSON.stringify(requests[1]?.messages)).toContain("guest limits");
  expect(JSON.stringify(requests[1]?.messages)).toContain("Beta");
  expect(requests.every((r) => !r.tools?.length)).toBe(true);
  await expect(first.provider.call("get", { job }, { asker: other, to: city })).rejects.toThrow();
  const next = await restart();
  expect((await next.provider.call("start", input, owner)).job).toBe(job);
  await next.runner.drain();
  expect(requests).toHaveLength(2);
  expect(
    next.store
      .eventsAfter(job, 0)
      .filter((e) => e.kind === "delegation")
      .map((e) => JSON.parse(e.data).peerAnswer.bot),
  ).toEqual(["reader", "reviewer"]);
});

test.each([
  ["Quote syntax", "An example\nNEXT: reviewer"],
  ["Invite outsider", "No access"],
  ["Invite self", "My answer"],
])("a group does not dispatch invalid invitations: %s", async (request, result) => {
  const { first, requests } = await setup();
  await first.provider.call("roster-save", { base: "", state: rosterState() }, owner);
  first.store.saveMemory({ city, owner: asker, bot: "reader", text: note, now: clock });
  const job = String((await first.provider.call("start", round([], request), owner)).job);
  await first.runner.drain();
  expect(requests).toHaveLength(1);
  expect(JSON.stringify(requests)).not.toContain(note);
  expect(first.store.getJob(job)).toMatchObject({ state: "done", text: result });
  const answers = first.store
    .eventsAfter(job, 0)
    .filter((e) => e.kind === "delegation")
    .map((e) => JSON.parse(e.data).peerAnswer);
  expect(answers).toMatchObject([{ bot: "reader", result }]);
  expect(answers[0]).not.toHaveProperty("next");
});

test.each(["reviewer", "outsider"])("restoring a saved group invitation revalidates %s without rerunning the speaker", async (next) => {
  const { first, requests, restart } = await setup();
  await first.provider.call("roster-save", { base: "", state: rosterState() }, owner);
  const input = round(["reader", "reviewer"]);
  const body = JSON.parse(input.ask);
  delete body.file;
  const { job } = first.store.createJob({
    city,
    asker,
    bot: input.bot,
    role: "general",
    clientId: input.id,
    ask: JSON.stringify(body),
    slot: "assistant",
    think: false,
    maxSteps: 6,
    now: clock,
  });
  first.store.appendEvent(
    job.id,
    "delegation",
    { peerAnswer: { bot: "reader", name: "Reader", index: 0, status: "completed", result: "Already delivered", next } },
    clock,
  );
  await first.store.persist();
  const restored = await restart();
  await restored.runner.drain();
  const valid = next === "reviewer";
  expect(requests).toHaveLength(valid ? 1 : 0);
  if (valid) {
    expect(restored.store.getJob(job.id)).toMatchObject({ state: "done", text: "Beta" });
    expect(JSON.stringify(requests[0]?.messages)).toContain("Already delivered");
    expect(JSON.stringify(requests[0]?.messages)).not.toMatch(/Before joining|venue access/);
  } else {
    expect(restored.store.getJob(job.id)?.state).not.toBe("done");
  }
});

test("the host bounds an automatic group relay to six replies", async () => {
  const { first, requests } = await setup();
  await first.provider.call("roster-save", { base: "", state: rosterState() }, owner);
  const job = String((await first.provider.call("start", round([], "Relay forever"), owner)).job);
  await first.runner.drain();
  const results = first.store
    .eventsAfter(job, 0)
    .filter((e) => e.kind === "delegation")
    .map((e) => JSON.parse(e.data).peerAnswer);
  expect(requests).toHaveLength(6);
  expect(first.store.getJob(job)).toMatchObject({ state: "done", stepsUsed: 6 });
  expect(results.map((r) => r.bot)).toEqual(["reader", "reviewer", "reader", "reviewer", "reader", "reviewer"]);
  expect(results.at(-1)).toMatchObject({ limit: true, result: "Result" });
});

test.each(["stop", "revoke", "remove"] as const)(
  "a group %s prevents both a late reply and another assignment",
  async (kind) => {
    const gate = latch();
    const entered = latch();
    const { first, requests, revoke } = await setup(true, "upgrade", async () => {
      entered.release();
      await gate.wait;
    });
    try {
      const scope = { city, owner: asker };
      const prior = first.store.rosters.save(scope, "", rosterState());
      const job = String((await first.provider.call("start", round(["reader", "reviewer"]), owner)).job);
      await entered.wait;
      if (kind === "revoke") revoke();
      else if (kind === "remove") first.store.rosters.save(scope, prior.revision, rosterState(true));
      else await first.provider.call("stop", { job }, owner);
      gate.release();
      await first.runner.drain();
      expect(requests).toHaveLength(1);
      expect(first.store.eventsAfter(job, 0).filter((e) => e.kind === "delegation")).toHaveLength(0);
      expect(first.store.getJob(job)?.state).not.toBe("done");
    } finally {
      gate.release();
    }
  },
  15000,
);

test("a scoped private mention stays out of the group and a group ignores an unselected handoff", async () => {
  const { first, requests } = await setup();
  const project = "f".repeat(24);
  const projectContext = JSON.stringify({ id: project, title: "Private project", tasks: [] });
  const input = round(["reader"], "Relay forever");
  await first.provider.call("roster-save", { base: "", state: rosterState() }, owner);
  await expect(first.provider.call("start", { ...input, projectContext }, owner)).rejects.toThrow();
  await expect(first.provider.call("start", { ...input, collaborators: selected }, owner)).rejects.toThrow();
  await expect(first.provider.call("start", input, { ...owner, holder: other, cap: "pass" })).rejects.toThrow();
  await expect(first.provider.call("start", { ...input, owner: other }, owner)).rejects.toThrow();
  await first.provider.call(
    "start",
    {
      id: "dmp_" + project + "_" + "a".repeat(64),
      bot,
      ask: "Private project instructions",
      continueBot: false,
      projectContext,
      collaborators: selected,
    },
    owner,
  );
  await first.runner.drain();
  const job = String((await first.provider.call("start", input, owner)).job);
  await first.runner.drain();
  expect(first.store.getJob(job)).toMatchObject({ state: "done", text: "Result" });
  expect(requests).toHaveLength(2);
  expect(JSON.stringify(requests.at(-1)?.messages)).not.toMatch(/Private project|guest limits/);
});

test("the group uses its single job step budget and sends an image only to members with access", async () => {
  const { first, requests } = await setup();
  await first.provider.call("roster-save", { base: "", state: rosterState() }, owner);
  const input = round(["reader", "reviewer"]);
  const attachments = [
    {
      name: "image.png",
      mime: "image/png",
      base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/w8AAgMBApWlMIcAAAAASUVORK5CYII=",
    },
  ];
  const ask = JSON.stringify({ ...JSON.parse(input.ask), file: { seq: 1, name: "image.png", mime: "image/png" } });
  const job = String((await first.provider.call("start", { ...input, ask, attachments }, owner)).job);
  await first.runner.drain();
  expect(first.store.getJob(job)?.state).toBe("done");
  expect(requests[0]?.messages.some((m) => m.images?.length)).toBe(true);
  expect(requests[1]?.messages.some((m) => m.images?.length)).toBe(false);
  const limited = String((await first.provider.call("start", { ...input, id: input.id.replace("1", "f"), maxSteps: 1 }, owner)).job);
  await first.runner.drain();
  expect(first.store.getJob(limited)?.state).not.toBe("done");
  expect(requests).toHaveLength(3);
});

test.each(["missing", "removed", "changed"])(
  "a %s group profile fails with private recovery instructions before model calls",
  async (mode) => {
    const { first, requests } = await setup();
    if (mode !== "missing")
      first.store.rosters.save(
        { city, owner: asker },
        "",
        rosterState(mode === "removed").replace("Check only venue access.", "Confidential guidance."),
      );
    const job = String((await first.provider.call("start", round(["reader"]), owner)).job);
    await first.runner.drain();
    expect(requests).toHaveLength(0);
    const response = await first.provider.call("get", { job }, owner);
    expect(response).toMatchObject({ state: "failed", error: "Open each assistant, save its profile, then try the group again." });
    expect(JSON.stringify(response)).not.toContain("Confidential guidance.");
  },
);

test.each(["stop", "revoke", "remove"] as const)("a personal %s blocks a late automatic review", async (mode) => {
  const gate = latch();
  const entered = latch();
  const { first, requests, revoke } = await setup(true, "upgrade", async () => {
    entered.release();
    await gate.wait;
  });
  try {
    const scope = { city, owner: asker };
    const prior = first.store.rosters.save(scope, "", rosterState());
    const job = String((await first.provider.call("start", { bot: "reader", ask: "Review set A" }, owner)).job);
    await entered.wait;
    expect(requests[0]?.tools?.map((tool) => tool.function.name)).toContain("pol_reflect");
    if (mode === "revoke") revoke();
    else if (mode === "remove") first.store.rosters.save(scope, prior.revision, rosterState(true));
    else expect(first.runner.stop(asker, job).state).toBe("stopped");
    gate.release();
    await first.runner.drain();
    expect(first.store.listMemories(city, asker, "reader")).toEqual([]);
  } finally {
    gate.release();
  }
});

test("review proposals copied from system instructions or a private request are not saved", async () => {
  const { first, requests } = await setup();
  for (const ask of ["Review set C", "Review set A. Check units."]) {
    await first.provider.call("start", { bot, ask }, owner);
    await first.runner.drain();
    expect(requests.at(-2)?.messages[0]?.content).toContain("review each completed task silently");
    expect(first.store.listMemories(city, asker, bot)).toEqual([]);
  }
});

test("a personal assistant can review a completed turn and update its own skill without a computer", async () => {
  const { first, restart, requests } = await setup();
  await first.provider.call("start", { bot, ask: "Review set A" }, owner);
  await first.runner.drain();
  expect(requests[0]?.messages[0]?.content).toContain("pol_reflect");
  expect(first.store.listBotSkillFiles(city, asker, bot)).toMatchObject([{ content: expect.stringContaining("Check units.") }]);
  const next = await restart();
  await next.provider.call("start", { bot, ask: "Review set B: check labels" }, owner);
  await next.runner.drain();
  expect(JSON.stringify(requests.at(-2)?.messages)).toContain("Check units.");
  expect(next.store.listBotSkillFiles(city, asker, bot)).toMatchObject([{ content: expect.stringContaining("Check twice.") }]);
  await next.provider.call("start", { bot, ask: "Hello" }, { asker: other, to: city });
  await next.runner.drain();
  expect(JSON.stringify(requests.at(-1)?.messages)).not.toContain("Check twice.");
  await next.provider.call("start", { bot, ask: "Pause automatic review" }, owner);
  await next.runner.drain();
  await next.provider.call("start", { bot, ask: "Review set A" }, owner);
  await next.runner.drain();
  expect(requests.at(-2)?.tools?.map((t) => t.function.name)).not.toContain("pol_reflect");
  expect(next.store.listBotSkillFiles(city, asker, bot)).toMatchObject([{ content: expect.stringContaining("Check twice.") }]);
});

test("a bot can load one manual skill on demand after restart even with automatic review paused", async () => {
  const { first, restart, requests } = await setup();
  const scope = { city, owner: asker, bot: "pol" };
  first.store.studies.setReview(scope, false, clock);
  for (const [name, step] of [
    ["Checklist", "Cross-check the footer."],
    ["Formatting", "Replace capitals."],
  ] as const) {
    await first.provider.call(
      "skill-change",
      { bot: scope.bot, action: "save", slug: "", revision: "", name, summary: "Check documents", steps: [step] },
      owner,
    );
  }
  const next = await restart();
  await next.provider.call("start", { bot: scope.bot, ask: recallSkill }, owner);
  await next.runner.drain();
  expect(requests).toHaveLength(2);
  expect(JSON.stringify(requests[0]?.messages)).toContain("checklist: Check documents");
  expect(JSON.stringify(requests[0]?.messages)).not.toContain("Cross-check the footer.");
  expect(requests[1]?.messages.at(-1)?.role).toBe("tool");
  expect(requests[1]?.messages.at(-1)?.content).toContain("Cross-check the footer.");
  expect(JSON.stringify(requests[1]?.messages)).not.toContain("Replace capitals.");
  await next.provider.call("start", { bot: scope.bot, ask: recallSkill }, { asker: other, to: city });
  await next.runner.drain();
  expect(requests.at(-1)?.messages.at(-1)?.content).toContain("unavailable");
  expect(JSON.stringify(requests.at(-1)?.messages)).not.toContain("Cross-check the footer.");
});
