import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
const note = "Keep summaries under three sentences.";
const clock = 1_800_000_000_000;
const reminder = "Review the agenda.";

async function setup(configured = true, mode: "preserve" | "upgrade" = "upgrade") {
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
          const base = { model: "test", tokens: 5, cut: false };
          if (last?.role === "user" && last.content.startsWith("Delegate ")) {
            const mode = last.content.startsWith("Delegate parallel") ? "parallel" : "chain";
            return {
              ...base,
              text: "",
              calls: [
                {
                  id: "delegate",
                  type: "function",
                  function: { name: "subagents", arguments: JSON.stringify({ mode, tasks: ["Read A", "Review {previous}"] }) },
                },
              ],
            };
          }
          if (last?.content === "Brief: Read A" && requests[0]?.messages.at(-1)?.content === "Delegate incomplete")
            return { ...base, text: "Half of the evidence", cut: true };
          if (last?.role === "user" && last.content.startsWith("Brief: "))
            return { ...base, text: last.content === "Brief: Read A" ? "Alpha" : "Beta" };
          if (last?.role === "tool" && last.content.includes("Alpha") && last.content.includes("Beta"))
            return { ...base, text: "Combined." };
          if (last?.role === "user" && last.content === "Run a command") {
            return {
              ...base,
              text: "",
              calls: [{ id: "unexpected", type: "function", function: { name: "bash", arguments: JSON.stringify({ command: "pwd" }) } }],
            };
          }
          if (last?.role === "user" && last.content.startsWith(recall)) {
            return {
              ...base,
              text: "",
              calls: [
                {
                  id: "recall",
                  type: "function",
                  function: { name: "personal_memory", arguments: JSON.stringify({ action: "recall", kind: "profile" }) },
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
