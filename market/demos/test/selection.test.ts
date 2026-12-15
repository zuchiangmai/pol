import { type FakeService, start } from "@pol/app-kit/testing";
import type { ValueMap } from "@pol/zu";
import { expect, test, vi } from "vitest";
import * as demosApp from "../src/index.ts";
import type { DemosModel } from "../src/model.ts";
import { seedContent } from "./legacy-bot.ts";

const CITY = "did:zu:city";
const ME = "did:zu:alex";

function deferred() {
  let send: (result: ValueMap) => void = () => {};
  const value = new Promise<ValueMap>((resolve) => {
    send = resolve;
  });
  return { send, value };
}

test("only coordinators can connect and they always start in their own roster", async () => {
  const device = start(demosApp, {
    me: "",
    city: CITY,
    services: { agent: async (call) => (call === "state" ? { key: "ok" } : { jobs: [] }) },
  });
  try {
    await device.settle();
    const state = device.model<DemosModel>("demos").sources.state;
    expect(state.getSnapshot().me).toBe("");
    expect(state.getSnapshot().canManageCity).toBe(false);
    expect(device.calls.some(({ call }) => call === "state")).toBe(false);
    device.as(ME, []);
    await device.settle();
    expect(state.getSnapshot().canManageCity).toBe(false);
    expect(state.getSnapshot().scope).toBe("self");
    expect(state.getSnapshot().mode).toBe("none");
    expect(state.getSnapshot().bots).toHaveLength(0);
    expect(device.calls.filter(({ call }) => call === "state")).toHaveLength(0);
    device.as(ME, ["coordinator"]);
    await device.settle();
    expect(state.getSnapshot().canManageCity).toBe(true);
    expect(state.getSnapshot().scope).toBe("self");
    expect(state.getSnapshot().mode).toBe("agent");
    device.as(ME, []);
    await device.settle();
    expect(state.getSnapshot().bots).toHaveLength(0);
    expect(state.getSnapshot().mode).toBe("none");
    device.as("", []);
    await device.settle();
    expect(state.getSnapshot().mode).toBe("none");
  } finally {
    device.dispose();
  }
});

test("only tasks and routines explicitly owned by this city are removed on local hydration", async () => {
  const device = start(demosApp, { me: ME, city: CITY, roles: [], offline: true });
  try {
    const second = "did:zu:second";
    const elsewhere = "did:zu:elsewhere";
    const keep: Record<string, ValueMap> = {
      mine: { owner: ME, scope: "self", cityDid: CITY },
      theirs: { owner: second },
      unknown: {},
      ambiguous: { scope: "city", cityDid: CITY },
      conflicting: { owner: CITY, scope: "self" },
      otherCity: { owner: elsewhere, scope: "city", cityDid: elsewhere },
      wrongCity: { owner: CITY, scope: "city", cityDid: elsewhere },
    };
    const seeded = { ...keep, shared: { owner: CITY, scope: "city", cityDid: CITY }, legacy: { owner: CITY } };
    const stores = ["demos/tasks", "demos/routines"];
    const receipts = "demos/local-receipts";
    for (const [key, job, scope] of [
      ["old", "shared", "city"],
      ["mine", "mine", "self"],
      ["another", "otherCity", "city"],
      ["ambiguous", "shared", "self"],
    ] as const)
      await device.ctx.data.write(receipts, key, { job, scope, title: "Private title" });
    const keys = async (type: string) => (await device.ctx.data.read(type)).map((row) => row.key).sort();
    for (const [key, value] of Object.entries(seeded)) {
      await device.ctx.data.write("demos/tasks", key, { ...value, bot: "pol", ask: key, text: key });
      await device.ctx.data.write("demos/routines", key, { ...value, bot: "pol", name: key, prompt: key });
    }
    await device.settle();
    for (const type of stores) expect(await keys(type)).toEqual(Object.keys(seeded).sort());
    const state = device.model<DemosModel>("demos").sources.state;
    for (const [viewer, persisted] of [
      [ME, "mine"],
      [second, "theirs"],
      [ME, "mine"],
    ] as const) {
      device.as(viewer, ["coordinator"]);
      await device.settle();
      for (const type of stores) expect(await keys(type)).toEqual(Object.keys(keep).sort());
      expect(await keys(receipts)).toEqual(["ambiguous", "another", "mine"]);
      expect(state.getSnapshot().libraryTasks.map((t) => t.job)).toEqual([persisted]);
      expect(state.getSnapshot().routines.map((t) => t.id)).toEqual([persisted]);
    }
  } finally {
    device.dispose();
  }
});

test("a registered service must answer before sending, even when its first reply is slow", async () => {
  const slow = deferred();
  const device = start(demosApp, {
    me: ME,
    city: CITY,
    roles: ["coordinator"],
    hangHost: true,
    services: { agent: async (call) => (call === "state" ? slow.value : new Promise<ValueMap>(() => {})) },
  });
  try {
    await device.settle();
    const state = device.model<DemosModel>("demos").sources.state;
    expect(state.getSnapshot().ready).toBe(true);
    expect(state.getSnapshot().mode).toBe("none");
    slow.send({ key: "ok" });
    await device.settle();
    expect(state.getSnapshot().mode).toBe("agent");
    expect(device.calls.some(({ call }) => call === "start" || call === "say")).toBe(false);
  } finally {
    device.dispose();
  }
});

test("a late setup reply from a disconnected service cannot disable the current Bot", async () => {
  const device = start(demosApp, { me: ME, city: CITY, roles: ["coordinator"] });
  try {
    await device.settle();
    const state = device.model<DemosModel>("demos").sources.state;
    const late = deferred();
    device.serve("agent", async (call) => (call === "state" ? late.value : {}));
    device.serve("agent", undefined);
    device.serve("agent", async (call) => (call === "state" ? { key: "ok" } : {}));
    expect(device.calls.filter(({ call }) => call === "state")).toHaveLength(2);
    await Promise.resolve();
    late.send({ key: "missing" });
    await device.settle();
    expect(state.getSnapshot().mode).toBe("agent");
  } finally {
    device.dispose();
  }
});

function finished(job: string, bot: string): ValueMap {
  return {
    job,
    bot,
    owner: ME,
    state: "done",
    role: bot === "pol" ? "general" : "editor",
    steps: 1,
    tokens: 11,
    text: job,
    events: [{ seq: 1, at: 500, kind: "user", data: JSON.stringify({ text: job }) }],
  };
}

async function session(agent: FakeService, jobs: ValueMap[] = []) {
  const device = start(demosApp, {
    me: ME,
    city: CITY,
    roles: ["coordinator"],
    services: {
      agent: async (method, args) => {
        if (method === "state") return { key: "ok" };
        if (method === "list") return { jobs };
        if (method === "bots-status") return { bots: [] };
        if (method === "pass-list") return { passes: [] };
        if (method === "bot-home" && !args.markRead) return {};
        const result = await agent(method, args);
        return method === "bot-home" ? { owner: ME, bot: String(args.bot), ...result } : result;
      },
    },
  });
  device.seed(CITY, { type: "city/role", key: "coord", to: CITY, at: 1, body: { who: ME, kind: "coordinator", ok: true } });
  await device.settle();
  await seedContent(device);
  const model = device.model<DemosModel>("demos");
  await model.commands.configure.run({ refresh: true });
  return { device, state: () => model.sources.state.getSnapshot(), commands: model.commands };
}

test("a failed send on a replaced service cannot open setup on a healthy connection", async () => {
  const delayed = deferred();
  const { device, state, commands } = await session(async (method) => {
    if (method !== "start") return {};
    await delayed.value;
    throw new Error("no provider key is configured");
  });
  try {
    const attempt = commands.dispatch.run({ bot: "pol", ask: "Keep this draft" });
    await vi.waitFor(() => expect(device.calls.some(({ call }) => call === "start")).toBe(true));
    device.serve("agent", async (call) => (call === "state" ? { key: "ok" } : { jobs: [] }));
    await device.settle();
    delayed.send({});
    const result = await attempt;
    expect(result.ok).toBe(false);
    expect(state().connection).toBe("ready");
    expect(state().error).toBeUndefined();
    expect(state().busy).toBe(false);
    expect(!result.ok && result.error.messageKey).toBe("Couldn’t send message. Try again.");
    expect(device.calls.filter(({ call }) => call === "start")).toHaveLength(1);
  } finally {
    device.dispose();
  }
});

test("a delayed Bot home cannot override a fresh visit to the same Bot", async () => {
  const old = deferred();
  let hits = 0;
  const { device, state, commands } = await session(async (method, args) => {
    if (method === "bot-home" && args.bot === "content") return ++hits === 1 ? old.value : { job: "latest" };
    if (method === "get") return finished(String(args.job), "content");
    return {};
  });
  await commands.configure.run({ bot: "content" });
  await commands.configure.run({ bot: "pol" });
  await commands.configure.run({ bot: "content" });
  await vi.waitFor(() => expect(state().active?.job).toBe("latest"));
  old.send({ job: "earlier" });
  await device.settle();
  expect(device.calls.some((call) => call.input.job === "earlier")).toBe(false);
  expect(state().active?.job).toBe("latest");
  device.dispose();
});

test("a delayed remote task cannot replace a newly sent message", async () => {
  const old = deferred();
  const { device, state, commands } = await session(async (method, args) => {
    if (method === "bot-home" && args.bot === "content") return { job: "earlier" };
    if (method === "get") return args.job === "earlier" ? old.value : finished("now", "content");
    if (method === "start") return { job: "now", state: "running", bot: "content", owner: ME, role: "editor" };
    return {};
  });
  await commands.configure.run({ bot: "content" });
  await vi.waitFor(() => expect(device.calls.some((call) => call.input.job === "earlier")).toBe(true));
  expect((await commands.dispatch.run({ ask: "Do this now", bot: "content" })).ok).toBe(true);
  await vi.waitFor(() => expect(state().active?.text).toBe("now"));
  old.send(finished("earlier", "content"));
  await device.settle();
  expect(state().active?.job).toBe("now");
  expect(state().tasks.some((task) => task.job === "earlier")).toBe(false);
  device.dispose();
});

test("a delayed handoff keeps the task but respects a later switch", async () => {
  const delayed = deferred();
  const { device, state, commands } = await session(async (method, args) => {
    if (method === "handoff") return delayed.value;
    if (method === "get") return finished(String(args.job), "content");
    return {};
  });
  const pending = commands.handoffBot.run({ fromBot: "pol", toBot: "content", ask: "Prepare a draft", summary: "Source details" });
  await vi.waitFor(() => expect(device.calls.some((call) => call.call === "handoff")).toBe(true));
  await commands.configure.run({ bot: "content" });
  await commands.configure.run({ bot: "pol" });
  delayed.send({ job: "delegated", state: "done", toBot: "content" });
  expect((await pending).ok).toBe(true);
  expect(state().activeBot.id).toBe("pol");
  expect(state().tasks.some((task) => task.job === "delegated")).toBe(true);
  device.dispose();
});

test("switching topics rejects a stale question, then sends only an explicit skip of the current question", async () => {
  const { device, state, commands } = await session(async (method, args) => {
    if (method === "bot-home" && args.bot === "content") return { job: "qa" };
    if (method === "get")
      return {
        ...finished("qa", "content"),
        state: "waiting_approval",
        question: { callId: "format", prompt: "Choose", options: ["A", "B"] },
      };
    if (method === "approve") return { job: "qa", state: "stopped" };
    return {};
  });
  await commands.configure.run({ bot: "content" });
  await vi.waitFor(() => expect(state().active?.question?.callId).toBe("format"));
  const skip = { job: "qa", callId: "format", allow: false, skip: true };
  expect((await commands.answer.run({ ...skip, callId: "earlier" })).ok).toBe(false);
  expect((await commands.answer.run({ ...skip, allow: true })).ok).toBe(false);
  expect((await commands.answer.run(skip)).ok).toBe(true);
  expect(device.calls.filter((call) => call.call === "approve").map((call) => call.input)).toEqual([
    { job: "qa", callId: "format", allow: false, input: JSON.stringify({ skip: true }) },
  ]);
  expect(state().active?.question).toBeUndefined();
  device.dispose();
});

test("a new topic sent after a slow skip stays in the background when the coordinator changes Bots", async () => {
  const approval = deferred();
  const { device, state, commands } = await session(async (method, args) => {
    if (method === "bot-home" && args.bot === "content") return { job: "question" };
    if (method === "get")
      return args.job === "question"
        ? {
            ...finished("question", "content"),
            state: "waiting_approval",
            question: { callId: "which", prompt: "Choose", options: ["A", "B"] },
          }
        : finished("next", "content");
    if (method === "approve") return approval.value;
    if (method === "start") return { job: "next", bot: "content", role: "editor", owner: ME, state: "done" };
    return {};
  });
  await commands.configure.run({ bot: "content" });
  await vi.waitFor(() => expect(state().active?.question?.callId).toBe("which"));
  const skip = commands.answer.run({ job: "question", callId: "which", allow: false, skip: true });
  await vi.waitFor(() => expect(device.calls.some((call) => call.call === "approve")).toBe(true));
  await commands.configure.run({ bot: "pol" });
  approval.send({ job: "question", state: "stopped" });
  expect((await skip).ok).toBe(true);
  expect((await commands.dispatch.run({ ask: "New topic", bot: "content", continueBot: true, keepSelection: true })).ok).toBe(true);
  expect(state().activeBot.id).toBe("pol");
  expect(state().tasks.some((task) => task.job === "next" && task.bot === "content")).toBe(true);
  device.dispose();
});

test.each(["routine-run", "restore"])("late %s results stay with their original Bot", async (action) => {
  const delayed = deferred();
  const { device, state, commands } = await session(async (method, args) => {
    if (method === action) return delayed.value;
    if (method === "bot-home") return { job: `${String(args.bot)}-home` };
    if (method === "get") return finished(String(args.job), args.job === "pol-home" ? "pol" : "content");
    return {};
  });
  await commands.configure.run({ bot: "content" });
  await vi.waitFor(() => expect(state().active?.job).toBe("content-home"));
  const pending =
    action === "restore"
      ? commands.restore.run({ seq: 1, job: "content-home" })
      : commands.runRoutine.run({ id: "preview", bot: "content" });
  await vi.waitFor(() => expect(device.calls.some((call) => call.call === action)).toBe(true));
  await commands.configure.run({ bot: "pol" });
  await vi.waitFor(() => expect(state().active?.job).toBe("pol-home"));
  delayed.send({ job: "background", state: "done", restoredSeq: 1 });
  expect((await pending).ok).toBe(true);
  expect(state().activeBot.id).toBe("pol");
  expect(state().active?.job).toBe("pol-home");
  expect(state().tasks.some((task) => task.job === "background" && task.bot === "content")).toBe(true);
  device.dispose();
});

test("a pending home task on another device takes precedence over a completed local task, including during hydration", async () => {
  const fetched = deferred();
  const old = { ...finished("old", "content"), ask: "Earlier", createdAt: 100, updatedAt: 200 };
  const { device, state, commands } = await session(
    async (method, args) => {
      if (method === "bot-home" && args.bot === "content")
        return { bot: "content", owner: ME, job: "remote", state: "waiting_approval", updatedAt: 800 };
      if (method === "get") return args.job === "remote" ? fetched.value : old;
      return {};
    },
    [old],
  );
  await commands.configure.run({ bot: "content" });
  await vi.waitFor(() => expect(state().botStatuses.content?.job).toBe("remote"));
  expect(state().botStatuses.content?.state).toBe("waiting_approval");
  expect((await commands.saveBot.run({ id: "content", name: "Content", remove: true, deviceOnly: true, dryRun: true })).ok).toBe(false);
  fetched.send({
    ...finished("remote", "content"),
    state: "waiting_approval",
    question: { callId: "style", prompt: "Choose", options: ["Brief", "Full"] },
  });
  await vi.waitFor(() => expect(state().active?.job).toBe("remote"));
  expect(state().active?.question?.callId).toBe("style");
  device.dispose();
});

test("a second device can reopen a finished home session with a question on the same job", async () => {
  let resumed = false;
  const { device, state, commands } = await session(async (method, args) => {
    if (method === "bot-home" && args.bot === "content")
      return { job: "permanent", bot: "content", owner: ME, updatedAt: 800, state: resumed ? "waiting_approval" : "done" };
    if (method === "get" && args.job === "permanent")
      return resumed
        ? {
            ...finished("permanent", "content"),
            state: "waiting_approval",
            question: { callId: "second", prompt: "Choose", options: ["Brief", "Full"] },
          }
        : finished("permanent", "content");
    return {};
  });
  await commands.configure.run({ bot: "content" });
  await vi.waitFor(() => expect(state().active?.state).toBe("done"));
  await commands.configure.run({ bot: "pol" });
  resumed = true;
  await commands.configure.run({ bot: "content" });
  await vi.waitFor(() => expect(state().active?.question?.callId).toBe("second"));
  expect(state().active?.state).toBe("waiting_approval");
  device.dispose();
});

const delivery = { fromJob: "source", fromBot: "pol", toBot: "content", toJob: "target" };
const notice = (seq: number, data: ValueMap) => ({ seq, at: 500 + seq, kind: "handoff", data: JSON.stringify({ ...delivery, ...data }) });
const sent = notice(2, { phase: "sent", state: "running", ask: "Outline", summary: "Notes" });
const received = notice(3, { phase: "result", handoffSeq: 2, state: "done", summary: "Outline complete", deliverableIds: [] });

test("a finished source receives a late handoff once and stops polling without moving to the other Bot", async () => {
  let reads = 0;
  const { device, state, commands } = await session(async (method, args) => {
    if (method === "bot-home" && args.bot === "pol") return { job: "source" };
    if (method !== "get") return {};
    const after = Number(args.after);
    if (after > 0) reads++;
    const events = [{ seq: 1, at: 500, kind: "user", data: JSON.stringify({ text: "Start" }) }, sent, ...(reads >= 2 ? [received] : [])];
    return { ...finished("source", "pol"), events: events.filter((e) => e.seq > after) };
  });
  try {
    await commands.configure.run({ bot: "pol" });
    await vi.waitFor(() => expect(state().active?.events.at(-1)?.data).toContain("Outline complete"));
    await device.settle();
    expect(state().activeBot.id).toBe("pol");
    expect(state().active?.events.map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(reads).toBe(2);
    expect(device.calls.filter((c) => c.call === "bot-home" && c.input.bot === "pol" && c.input.markRead)).toHaveLength(3);
  } finally {
    device.dispose();
  }
});

test("a delayed handoff finds the original Bot after leaving the chat", async () => {
  const delayed = deferred();
  const { device, state, commands } = await session(async (method, args) => {
    if (method === "bot-home") return { job: args.bot === "pol" ? "source" : "other" };
    if (method !== "get") return {};
    if (args.job !== "source") return finished("other", "content");
    if (Number(args.after) > 0) return delayed.value;
    return { ...finished("source", "pol"), events: [sent] };
  });
  try {
    await commands.configure.run({ bot: "pol" });
    await vi.waitFor(() => expect(state().active?.job).toBe("source"));
    await commands.configure.run({ bot: "content" });
    await vi.waitFor(() => expect(state().active?.job).toBe("other"));
    delayed.send({ ...finished("source", "pol"), events: [received] });
    await vi.waitFor(() =>
      expect(device.calls.some((c) => c.call === "get" && c.input.job === "source" && c.input.after === 2)).toBe(true),
    );
    await device.settle();
    expect(state().activeBot.id).toBe("content");
    expect(state().active?.job).toBe("other");
    expect(device.calls.filter((c) => c.call === "bot-home" && c.input.bot === "pol" && c.input.markRead)).toHaveLength(2);
  } finally {
    device.dispose();
  }
});

test("handoff follows the source from its last event even if a full cached reload is delayed", async () => {
  const stalled = deferred();
  let handed = false;
  const { device, state, commands } = await session(async (method, args) => {
    if (method === "bot-home") return { job: "source" };
    if (method === "handoff") {
      handed = true;
      return { job: "target", toBot: "content", state: "running" };
    }
    if (method !== "get") return {};
    if (args.job === "target") return finished("target", "content");
    if (!handed) return finished("source", "pol");
    if (Number(args.after) === 0) return stalled.value;
    return { ...finished("source", "pol"), events: [sent, received].filter((event) => event.seq > Number(args.after)) };
  });
  try {
    await commands.configure.run({ bot: "pol" });
    await vi.waitFor(() => expect(state().active?.job).toBe("source"));
    const res = await commands.handoffBot.run({ fromJob: "source", fromBot: "pol", toBot: "content", ask: "Outline", summary: "Notes" });
    expect(res.ok).toBe(true);
    await vi.waitFor(() => expect(state().active?.events.at(-1)?.data).toContain("Outline complete"));
    expect(state().activeBot.id).toBe("pol");
  } finally {
    device.dispose();
    stalled.send(finished("source", "pol"));
  }
});

test("stopping again replaces a previous interruption and immediately enables resuming the actual stop", async () => {
  let stopped = false;
  const reading = deferred();
  const events = [
    { seq: 1, kind: "user", at: 10, data: '{"text":"Draft"}' },
    { seq: 2, kind: "stopped", at: 20, data: '{"reason":"step limit reached"}' },
    { seq: 3, kind: "user", at: 30, data: '{"text":"Finish it"}' },
  ];
  const { device, state, commands } = await session(async (method, args) => {
    if (method === "bot-home") return { job: "source" };
    if (method === "stop") {
      stopped = true;
      return { job: "source", state: "stopped" };
    }
    if (method !== "get") return {};
    const after = Number(args.after);
    if (after > 0 && !stopped) return reading.value;
    const last = { seq: 4, kind: "stopped", at: 40, data: '{"reason":"stopped by user"}' };
    return {
      ...finished("source", "pol"),
      state: stopped ? "stopped" : "running",
      ...(stopped ? { stopReason: "stopped by user" } : {}),
      events: (stopped ? [...events, last] : events).filter((event) => event.seq > after),
    };
  });
  try {
    await commands.configure.run({ bot: "pol" });
    await vi.waitFor(() => expect(state().active?.state).toBe("running"));
    expect((await commands.stop.run({ job: "source" })).ok).toBe(true);
    await vi.waitFor(() => expect(state().active?.events.at(-1)).toMatchObject({ seq: 4, kind: "stopped" }));
    expect(state().active?.stopReason).toBe("stopped by user");
  } finally {
    device.dispose();
    reading.send(finished("source", "pol"));
  }
});

test.each(["stopped", "waiting_approval"])(
  "a %s handoff previews the request in the Bot roster without the generated prompt",
  async (status) => {
    const envelope = "[Handoff from pol]\nSummary: Brief\n\nTask: Choose a theme";
    const { device, state, commands } = await session(async (method) => {
      if (method === "bot-home") return { job: "target" };
      if (method !== "get") return {};
      return {
        ...finished("target", "content"),
        text: "",
        state: status,
        events: [
          {
            seq: 1,
            at: 501,
            kind: "handoff",
            data: JSON.stringify({ fromJob: "origin", fromBot: "pol", toBot: "content", summary: "Brief", ask: "Choose a theme" }),
          },
          { seq: 2, at: 502, kind: "user", data: JSON.stringify({ text: envelope, inChat: true }) },
        ],
      };
    });
    try {
      await commands.configure.run({ bot: "content" });
      await vi.waitFor(() => expect(state().active?.job).toBe("target"));
      expect(state().botStatuses.content?.lastSummary).toBe("Choose a theme");
      expect(state().tasks.find((task) => task.job === "target")?.ask).toBe("Choose a theme");
    } finally {
      device.dispose();
    }
  },
);

test("city list entries do not become chat messages while the selected Bot waits for details", async () => {
  const jobs = Array.from({ length: 40 }, (_, index) => ({
    ...finished(`shared-${index}`, index === 39 ? "pol" : "content"),
    state: "stopped",
    ask: "Someone else's task",
    createdAt: index + 1,
    updatedAt: 100 - index,
  }));
  const { device, state, commands } = await session(async (method, args) => {
    if (method !== "get") return {};
    const job = String(args.job);
    if (job === "shared-39") throw new Error("unavailable");
    return {
      ...finished(job, "content"),
      events: [{ seq: 1, at: 10, kind: "user", data: JSON.stringify({ text: "Private", inChat: false }) }],
    };
  }, jobs);
  try {
    await commands.configure.run({ refresh: true });
    expect(state().active?.ask).toBeUndefined();
    expect(state().tasks.some((task) => task.ask === "Someone else's task")).toBe(false);
    expect(state().botStatuses.pol?.lastSummary).toBeUndefined();
  } finally {
    device.dispose();
  }
});
