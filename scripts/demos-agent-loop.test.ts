import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { start } from "@pol/app-kit/testing";
import { type BoardAction, CITY_REPLAY_AGENT, type PublicReplay } from "@pol/contract/svc/workflow";
import { Storage } from "@pol/host";
import {
  type AgentChatRequest,
  AgentStore,
  agentDbPath,
  agentMeter,
  agentProvider,
  Config,
  createBuiltinTools,
  ToolRegistry,
} from "@pol/svc-agent";
import { KeyState, memoryLimits, Quota, QuotaLedger } from "@pol/svc-kit";
import type { ValueMap } from "@pol/zu";
import { expect, onTestFinished, test, vi } from "vitest";
import { projectChat } from "../market/demos/src/chat.ts";
import * as demos from "../market/demos/src/index.ts";
import type { DemosModel } from "../market/demos/src/model.ts";
import { CityBoard } from "../packages/svc-workflow/src/board.ts";
import { workflowProvider } from "../packages/svc-workflow/src/index.ts";
import { openKernel } from "../packages/svc-workflow/src/kernel/index.ts";
import { RegistryStore } from "../packages/svc-workflow/src/store.ts";

import { collectImportedBindings, memberPropName, parseModule, staticStringValue, walkAst } from "./ast.ts";

test("the shared runner delegates product decisions to the host and tool policies", () => {
  const path = join(import.meta.dirname, "../packages/svc-agent/src/runner.ts");
  const program = parseModule(readFileSync(path, "utf8"), path);
  const direct = new Set<string>();
  for (const binding of collectImportedBindings(program).values()) {
    if (
      !binding.typeOnly &&
      /^\.\/(?:recap-|article-|city-(?:work|editorial|publication)|garden-|editorial-|event-editors|writing-skill)/.test(binding.source)
    )
      direct.add(binding.source);
  }
  const commands = new Set([
    "event_materials",
    "garden_design",
    "publish_city_notice",
    "publish_city_archive",
    "post_article",
    "notice/post",
    "arc/item",
    "city-recap-",
  ]);
  walkAst(program, (node) => {
    const field = memberPropName(node);
    if (field && /^(?:recap[A-Z]|recap$|supersededRecapCheckpoint|cityEditorial|styledArticle)/.test(field)) direct.add(field);
    const literal = staticStringValue(node);
    if (literal && commands.has(literal)) direct.add(literal);
  });
  expect([...direct]).toEqual([]);
});

const city = "did:zu:cccccccccccccccccccccccc";
const owner = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const backup = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";
const actor = { asker: owner, to: city };

async function host(answer?: (request: AgentChatRequest) => string) {
  const dir = mkdtempSync(join(tmpdir(), "pol-demos-loop-"));
  const quota = new Quota({
    ledger: new QuotaLedger(":memory:"),
    limits: memoryLimits(),
    ai: { city, roles: () => [], aliases: () => new Map() },
  });
  const ledger = quota.ai;
  if (!ledger) throw new Error("Missing ledger");
  const config = Config({});
  const { meter } = quota.register(agentMeter(config));
  const storage = new Storage(dir);
  const store = await AgentStore.open(agentDbPath(dir));
  const getSandbox = () => undefined;
  const chat = vi.fn(async (req: AgentChatRequest) => ({
    text: answer
      ? answer(req)
      : JSON.stringify(req.messages).includes("primary assistant responding")
        ? "The records disagree. Please confirm the edition."
        : "Which slide deck belongs to this talk?",
    cut: false,
    model: "test",
    tokens: 300,
  }));
  const { runner, provider } = agentProvider({
    city,
    storage,
    store,
    ledger,
    config,
    meter,
    getSandbox,
    keys: new KeyState("mock"),
    tools: new ToolRegistry(createBuiltinTools({ storage, store, getSandbox, sandboxTimeoutMs: config.sandboxTimeoutMs })),
    is: (id) => id === owner || id === backup,
    completer: { provider: "Mock", model: "test", chat },
  });
  const scope = { city, owner };
  store.rosters.save(
    scope,
    store.rosters.read(scope).revision,
    JSON.stringify({
      main: "primary",
      groups: {},
      bots: [{ id: "primary", name: "Personal", icon: "bird", prompt: "Private instruction", removed: false, updatedAt: 1 }],
    }),
  );
  const source: PublicReplay = {
    id: "replay",
    at: Date.now() - 1000,
    href: "/archive/b/replay",
    title: "Public talk",
    version: "1",
    slides: ["A", "B"],
    evidence: "Two public decks",
    state: "conflict",
  };
  const attach = vi.fn(async () => ({ href: source.href, evidence: "" }));
  const board = new CityBoard({
    city,
    agents: runner.work,
    roster: store.rosters.forCity(city),
    kernel: openKernel(join(dir, "workflow.sqlite"), city),
    store: new RegistryStore(join(dir, "board.sqlite"), city),
    coordinators: () => [owner, backup],
    now: Date.now,
    replay: { scan: async () => [source], attach, editorial: () => [], manage: () => () => {} },
  });
  const workflow = workflowProvider(
    city,
    (id) => id === owner || id === backup,
    (me, command) => (command ? board.act(me, command.requestId, command.input) : board.snapshot(me)),
  );
  const device = start(demos, {
    me: owner,
    city,
    roles: ["coordinator"],
    services: {
      agent: async (call, input) => (await provider.call(call, input, actor)) as unknown as ValueMap,
      workflow: (call, input) => workflow.call(call, input, actor),
    },
  });
  onTestFinished(async () => {
    device.dispose();
    board.close();
    runner.dispose();
    await runner.drain();
    await store.close();
    storage.close();
    quota.ledger.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await device.settle();
  return { model: device.model<DemosModel>("demos"), board, workflow, runner, provider, chat, attach, device };
}

test("a public conflict reaches only the designated Demos work chat and a human reply never approves a write", async () => {
  const { model, board, workflow, runner, chat, attach } = await host();
  const { workInbox, workDecision } = model.commands;
  const act = (input: BoardAction) => board.act(owner, randomUUID(), input);
  const inbox = async () => {
    const result = await workInbox.run({ cityId: city });
    if (!result.ok) throw Error(JSON.stringify(result.error));
    return result.data;
  };
  await board.tick();
  expect(await inbox()).toMatchObject({ primary: "primary", consent: false, items: [] });
  expect((await workDecision.run({ action: "consent", confirmed: true, id: "primary", enabled: true })).ok).toBe(true);
  act({
    action: "save",
    rule: {
      name: "Check slides",
      methodId: "replay",
      agentId: CITY_REPLAY_AGENT,
      reviewerId: CITY_REPLAY_AGENT,
      coordinator: owner,
      backup,
      time: "09:00",
      timeZone: "UTC",
      days: 7,
      trigger: "both",
      budgetMicros: 500000,
      monthlyMicros: 5000000,
      requireReview: false,
      autoAttach: true,
    },
  });
  for (const action of ["preview", "grant", "enable"]) {
    const rule = board.snapshot(owner).rules[0];
    if (!rule) throw Error("Missing rule");
    if (action !== "grant" || rule.grantRequired) act({ action, id: rule.id, revision: rule.revision, confirmed: true });
  }
  for (let n = 0; n < 20 && board.snapshot(owner).tasks[0]?.status !== "waiting_review"; n++) {
    await board.tick();
    await runner.drain();
  }
  const pending = await inbox();
  expect(pending.tasks).toMatchObject([{ mine: true, status: "waiting_review" }]);
  expect(pending.items).toHaveLength(1);
  const room = pending.items[0];
  if (!room) throw Error("Missing work chat");
  expect(room.bot).toBe("primary");
  expect(room.messages.map((m) => m.role)).toEqual(["agent", "bot", "agent", "bot", "agent"]);
  expect(room.messages[1]?.text).toContain("confirm the edition");
  expect(JSON.stringify(chat.mock.calls)).not.toContain("Private instruction");
  expect(board.snapshot(owner).tasks[0]?.spent).toBeGreaterThan(0);
  expect(board.snapshot(backup).rooms).toEqual([]);
  const reply = { action: "reply" as const, confirmed: true, id: room.taskId, revision: room.revision, text: "I will check both decks." };
  await expect(workflow.call("act", { ...reply, requestId: randomUUID() }, { asker: backup, to: city })).rejects.toThrow();
  expect((await workDecision.run(reply)).ok).toBe(true);
  expect((await workDecision.run({ ...reply, action: "approve" })).ok).toBe(false);
  await board.tick();
  const updated = await inbox();
  expect(updated.items[0]?.messages.at(-1)).toMatchObject({ role: "human", text: reply.text });
  expect(updated.tasks[0]?.status).toBe("waiting_review");
  expect(attach).not.toHaveBeenCalled();
  expect(model.sources.state.getSnapshot().libraryTasks).toHaveLength(0);
});

test("a late background result returns through Pi to the original Demos chat without taking over the next one", async () => {
  const request = "Compare the venue with our limit of 100.";
  const internal = "Room 2 costs 80. Internal reference 3434.";
  const result = "Room 2 is within budget by 20.";
  const { model, runner, provider, chat, device } = await host(({ messages }) => {
    const context = JSON.stringify(messages);
    if (context.includes(internal)) return result;
    return context.includes("Price Room 2") ? internal : "Checking.";
  });
  const snapshot = () => model.sources.state.getSnapshot();
  const startChat = async (ask: string) => {
    const sent = await model.commands.dispatch.run({ ask, bot: "demos", continueBot: false });
    if (!sent.ok) throw Error(JSON.stringify(sent.error));
    await runner.drain();
    model.wake?.();
    await device.settle();
    await vi.waitFor(() => expect(snapshot().active?.state).toBe("done"));
    const job = snapshot().active?.job;
    if (!job) throw Error("Missing active chat");
    return job;
  };
  const parent = await startChat(request);
  const current = await startChat("A different topic.");
  expect(current).not.toBe(parent);
  const child = runner.start(
    owner,
    { bot: "demos", ask: "Price Room 2", continueBot: false },
    { kind: "routine", eventPayload: { parentJob: parent, manual: true } },
  );
  await runner.drain();
  expect((await provider.call("view", { job: child.job }, actor)).meta.state).toBe("done");
  expect(JSON.stringify(chat.mock.calls.at(-1))).toContain(request);
  expect((await provider.call("view", { job: parent }, actor)).meta.text).toBe(result);
  const turns = () =>
    projectChat(snapshot().active, snapshot().libraryTasks)
      .rows.filter(({ task }) => task.job === parent)
      .map(({ turn }) => turn);
  for (let n = 0; n < 2; n++) {
    model.wake?.();
    await device.settle();
    await vi.waitFor(() =>
      expect(turns()).toMatchObject([
        { kind: "user", text: request },
        { kind: "assistant", text: "Checking." },
        { kind: "assistant", text: result },
      ]),
    );
    expect(snapshot().active?.job).toBe(current);
    expect(JSON.stringify(turns())).not.toContain(internal);
  }
});
