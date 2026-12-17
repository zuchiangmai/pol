import { hashCommandInput } from "@pol/app-kit";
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

test("the personal history cutover clears local work once without touching another city or personal settings", async () => {
  const device = start(demosApp, { me: ME, city: CITY, roles: [] });
  try {
    const second = "did:zu:second";
    const elsewhere = "did:zu:elsewhere";
    const data = device.ctx.data;
    const rows: Record<string, ValueMap> = {
      mine: { owner: ME, scope: "self", cityDid: CITY },
      theirs: { owner: second },
      shared: { owner: CITY, scope: "city", cityDid: CITY },
      ownerless: {},
      legacy: { owner: CITY },
      otherCity: { owner: elsewhere, scope: "city", cityDid: elsewhere },
      wrongCity: { owner: ME, scope: "self", cityDid: elsewhere },
    };
    const stores = ["demos/tasks", "demos/routines", "demos/deleted-tasks"];
    const keys = async (type: string) => (await data.read(type)).map((row) => row.key).sort();
    for (const [key, value] of Object.entries(rows)) {
      await data.write("demos/tasks", key, {
        ...value,
        bot: "pol",
        ask: key,
        text: key,
        state: "waiting_approval",
        pending: { tool: "write", callId: key, input: key },
        deliverables: [{ id: key, body: key }],
        events: [{ kind: "user", seq: 1, data: JSON.stringify({ attachments: ["photo.jpg"] }) }],
      });
      await data.write("demos/routines", key, { ...value, bot: "pol", name: key, prompt: key });
      await data.write("demos/deleted-tasks", key, { ...value, job: key });
      await data.write("demos/memories", key, { ...value, bot: "pol", text: key });
      await data.write("demos/local-receipts", key, { job: key, by: ME, target: "plugin_command", title: key });
    }
    const library = (city: string, me: string) => `library:${hashCommandInput({ city, me, bot: "pol" })}`;
    const mine = JSON.stringify(["attachment", "mine", 1, 0]);
    const unknown = JSON.stringify(["attachment", "unrelated", 1, 0]);
    for (const key of [library(CITY, ME), library(elsewhere, ME), library(CITY, second)]) {
      await data.write("demos/connectors", key, { items: [mine, unknown] });
    }
    await data.write("demos/local-receipts", "start.old", { requestId: "old" });
    await data.write("demos/local-receipts", "operation.keep", { digest: "operation", confirmed: true });
    await device.settle();
    for (const type of stores) expect(await keys(type)).toEqual(Object.keys(rows).sort());
    const model = device.model<DemosModel>("demos");
    const state = () => model.sources.state.getSnapshot();
    device.as(ME, ["coordinator"]);
    await device.settle();
    for (const type of stores) expect(await keys(type)).toEqual(["otherCity", "wrongCity"]);
    expect(await keys("demos/memories")).toEqual(["mine", "otherCity", "ownerless", "theirs", "wrongCity"]);
    expect(await keys("demos/local-receipts")).toEqual(["operation.keep", "otherCity", "wrongCity"]);
    expect(state().libraryTasks).toEqual([]);
    expect(state().routines).toEqual([]);
    expect(state().starredItems).toEqual([unknown]);
    for (const row of await data.read("demos/connectors"))
      expect(row.value.items).toEqual(row.key === library(CITY, ME) ? [unknown] : [mine, unknown]);
    expect((await model.commands.saveBot.run({ id: "review", name: "Review" })).ok).toBe(true);
    expect((await model.commands.configure.run({ disabledPlugins: ["post"] })).ok).toBe(true);
    expect(
      (await model.commands.saveRoutine.run({ id: "daily", bot: "pol", name: "Daily", prompt: "Hello", schedule: "daily:08:00" })).ok,
    ).toBe(true);
    device.serve("agent", async (call) => (call === "get" ? finished("fresh", "pol") : { jobs: [] }));
    expect((await model.commands.open.run({ job: "fresh" })).ok).toBe(true);
    device.serve("agent", undefined);
    device.as(second, ["coordinator"]);
    await device.settle();
    expect(state().libraryTasks).toEqual([]);
    expect(state().routines).toEqual([]);
    device.as(ME, ["coordinator"]);
    await device.settle();
    expect(state().bots.map((b) => b.id)).toContain("review");
    expect(state().disabledPlugins).toEqual(["post"]);
    expect(state().libraryTasks.map((t) => t.job)).toEqual(["fresh"]);
    expect(state().routines.map((r) => r.id)).toEqual(["daily"]);
  } finally {
    device.dispose();
  }
});

test("old direct handoffs delete only matching unsent Post drafts and retry a failed removal", async () => {
  let fail = true;
  const app: typeof demosApp = {
    ...demosApp,
    apply(ctx) {
      demosApp.apply({
        ...ctx,
        data: {
          ...ctx.data,
          async remove(type, key) {
            if (type === "post/draft" && key === "retry" && fail) throw new Error("Unavailable");
            await ctx.data.remove(type, key);
          },
        },
      });
    },
  };
  const device = start(app, { me: ME, city: CITY, roles: [], offline: true });
  try {
    const data = device.ctx.data;
    const drafts: Record<string, ValueMap> = {
      edited: { title: "Updated by hand" },
      scheduled: { scheduledAt: 5000, submitted: false },
      submitted: { submitted: true },
      delivered: { state: "sent" },
      sent: { outcomes: [{ state: "failed", sent: 1 }] },
      partial: { outcomes: [{ state: "partial" }] },
      manual: {},
      current: {},
      "recap-paired": {},
      foreign: {},
      other: {},
      mismatch: { id: "different" },
      archive: {},
      retry: {},
    };
    const kept = Object.keys(drafts)
      .filter((k) => !["edited", "scheduled", "retry"].includes(k))
      .sort();
    const keys = async (type: string) => (await data.read(type)).map((row) => row.key).sort();
    for (const [key, draft] of Object.entries(drafts)) {
      await data.write("post/draft", key, { id: key, ...draft });
      if (key === "manual") continue;
      await data.write("demos/local-receipts", key, {
        key,
        job: key,
        by: key === "other" ? "did:zu:other" : ME,
        scope: "self",
        deliverableId: "article",
        target: key === "archive" ? "archive_item" : "post_draft",
        targetKeys: [key],
        ...(key === "current" ? { historyVersion: 1, cityDid: CITY } : {}),
        ...(key === "foreign" ? { cityDid: "did:zu:elsewhere" } : {}),
      });
    }
    device.as(ME, ["coordinator"]);
    await device.settle();
    expect(await keys("post/draft")).toEqual([...kept, "retry"].sort());
    expect(await keys("demos/local-receipts")).toEqual(["current", "foreign", "other", "retry"]);
    expect(
      device
        .model<DemosModel>("demos")
        .sources.state.getSnapshot()
        .receipts.map((r) => r.key),
    ).toEqual(["current"]);
    fail = false;
    device.as(ME, []);
    await device.settle();
    device.as(ME, ["coordinator"]);
    await device.settle();
    expect(await keys("post/draft")).toEqual(kept);
    expect(await keys("demos/local-receipts")).toEqual(["current", "foreign", "other"]);
    expect(device.records("arc/item")).toEqual([]);
    expect(device.records("post/note")).toEqual([]);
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

test("connecting the last requested app resumes just the matching private question once", async () => {
  let awake = false;
  const { device, commands } = await session(async (method, args) => {
    const job = String(args.job);
    if (method === "approve") {
      awake = true;
      return { job, state: "running" };
    }
    if (method !== "get") return {};
    if (awake) return finished(job, "pol");
    const callId = job === "normal" ? "other" : `inputs-${job}`;
    return {
      ...finished(job, "pol"),
      state: "waiting_approval",
      pending: { tool: job === "publish" ? "publish" : "ask_owner", callId, input: JSON.stringify({ waitForApps: ["archive", "post"] }) },
      question: { callId, prompt: "Connect Archive and Post", options: [] },
      events: [{ seq: 1, at: 300, kind: job === "routine" ? "routine" : "user", data: JSON.stringify({ text: "Draft", inChat: true }) }],
    };
  });
  const signals = () => device.calls.filter((c) => c.call === "approve");
  try {
    await commands.configure.run({ disabledPlugins: ["archive", "post"] });
    for (const job of ["normal", "publish", "routine", "mine"]) expect((await commands.open.run({ job })).ok).toBe(true);
    await commands.configure.run({ disabledPlugins: ["post"] });
    await device.settle();
    expect(signals()).toHaveLength(0);
    await commands.configure.run({ disabledPlugins: [] });
    await commands.configure.run({ disabledPlugins: [] });
    await vi.waitFor(() => expect(signals()).toHaveLength(1));
    expect(signals()[0]?.input).toMatchObject({
      job: "mine",
      callId: "inputs-mine",
      input: JSON.stringify({ accessReady: true }),
      botGrants: { bot: "pol", plugins: expect.arrayContaining(["archive", "post"]) },
    });
  } finally {
    device.dispose();
  }
});

test("inline connections only change the scope shown on the current request", async () => {
  let connected = false;
  const { device, commands, state } = await session(async (method) => {
    if (method === "approve") {
      connected = true;
      return { job: "chat", state: "running" };
    }
    if (method !== "get") return {};
    if (connected) return finished("chat", "pol");
    return {
      ...finished("chat", "pol"),
      state: "waiting_approval",
      pending: { tool: "ask_owner", callId: "inputs-apps", input: JSON.stringify({ waitForApps: ["archive", "post", "unknown"] }) },
    };
  });
  try {
    await commands.configure.run({ disabledPlugins: ["post", "spaces"] });
    await commands.saveBot.run({ id: "pol", name: "Pol", plugins: ["events", "post"] });
    await commands.open.run({ job: "chat" });
    const connect = (app: string, device: boolean, callId = "inputs-apps") =>
      commands.configure.run({ connectApp: { job: "chat", callId, app, device } });
    expect((await connect("unknown", false)).ok).toBe(false);
    expect((await connect("spaces", true)).ok).toBe(false);
    expect((await connect("post", false)).ok).toBe(false);
    expect((await connect("archive", false, "inputs-stale")).ok).toBe(false);
    expect(state().activeBot.plugins).toEqual(["events", "post"]);
    expect((await connect("archive", false)).ok).toBe(true);
    expect(state().activeBot.plugins).toEqual(["events", "post", "archive"]);
    expect((await connect("post", true)).ok).toBe(true);
    expect(state().disabledPlugins).toEqual(["spaces"]);
    expect(connected).toBe(false);
  } finally {
    device.dispose();
  }
});

test("a restored writing task without a checkpoint never redirects attachments into a pending home session", async () => {
  const writing = {
    ...finished("article", "pol"),
    role: "editor",
    profile: "writing",
    ask: "Write from this recording",
    createdAt: 300,
    updatedAt: 500,
    events: [{ seq: 1, at: 300, kind: "user", data: JSON.stringify({ text: "Write from this recording", inChat: true }) }],
  };
  const home = { ...finished("home", "pol"), state: "waiting_approval", ask: "Hello", createdAt: 100, updatedAt: 200 };
  const { device, commands, state } = await session(
    async (method, args) => {
      if (method === "bot-home") return { job: "home", state: "waiting_approval", updatedAt: 200 };
      if (method === "get") return args.job === "article" ? writing : args.job === "home" ? home : finished("fresh", "pol");
      if (method === "start") return finished("fresh", "pol");
      if (method === "say") return { job: String(args.job), state: "done" };
      return {};
    },
    [writing, home],
  );
  try {
    await commands.configure.run({ bot: "pol" });
    await device.settle();
    expect((await commands.open.run({ job: "article" })).ok).toBe(true);
    const text = "Find the next event in Archive";
    const result = await commands.steer.run({
      job: "article",
      text,
      includeLocalPluginContext: true,
      attachments: [{ name: "brief.md", mime: "text/plain", text: "Notes" }],
    });
    expect(result).toMatchObject({ ok: true, data: { job: "article" } });
    const requests = device.calls.filter((c) => c.call === "start" || c.call === "say");
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      call: "say",
      input: {
        job: "article",
        text,
        botGrants: {
          bot: "pol",
          plugins: expect.arrayContaining(["archive", "events"]),
          uses: expect.arrayContaining(["records", "blobs"]),
        },
        attachments: [{ name: "brief.md", text: "Notes" }],
      },
    });
    expect(requests[0]?.input.botGrants).not.toMatchObject({ uses: expect.arrayContaining(["web"]) });
    expect(state().active?.job).toBe("article");
    expect(state().libraryTasks.find((t) => t.job === "home")?.state).toBe("waiting_approval");
  } finally {
    device.dispose();
  }
});

test.each(["queued", "running", "waiting_approval"])(
  "a %s writing task receives current Bot permissions during a follow-up",
  async (state) => {
    const { device, commands } = await session(async (method) => {
      if (method === "get")
        return {
          ...finished("article", "pol"),
          role: "editor",
          state,
          events: [{ seq: 1, at: 300, kind: "user", data: JSON.stringify({ text: "Draft", inChat: true }) }],
        };
      if (method === "say") return { job: "article", state };
      return {};
    });
    try {
      expect((await commands.open.run({ job: "article" })).ok).toBe(true);
      expect((await commands.steer.run({ job: "article", text: "Check the title" })).ok).toBe(true);
      expect(device.calls.filter((c) => c.call === "start" || c.call === "say")).toMatchObject([
        {
          call: "say",
          input: {
            job: "article",
            botGrants: { bot: "pol", plugins: expect.arrayContaining(["archive"]), uses: expect.arrayContaining(["records"]) },
          },
        },
      ]);
    } finally {
      device.dispose();
    }
  },
);

test.each(["handoff", "routine", "mixed"])(
  "a %s in Bot history keeps background work separate from the owner's next message",
  async (kind) => {
    const prior = finished("prior", "pol");
    const { device, commands } = await session(async (method, args) => {
      if (method === "start") return finished("fresh", "pol");
      if (method === "say") return { job: "prior", state: "done" };
      if (method !== "get") return {};
      if (args.job !== "prior") return finished("fresh", "pol");
      return {
        ...prior,
        events: [
          { seq: 1, at: 100, kind: "user", data: '{"text":"Draft"}' },
          ...(kind === "mixed" ? [{ seq: 2, at: 200, kind: "done", data: "{}" }] : []),
          {
            seq: 3,
            at: 300,
            kind: kind === "handoff" ? kind : "routine",
            data: kind === "handoff" ? '{"fromBot":"content","toBot":"pol"}' : "{}",
          },
          { seq: 4, at: 400, kind: "done", data: "{}" },
        ],
      };
    });
    try {
      expect((await commands.open.run({ job: "prior" })).ok).toBe(true);
      expect((await commands.steer.run({ job: "prior", text: "Check the event" })).ok).toBe(true);
      const sends = device.calls.filter((c) => c.call === "start" || c.call === "say");
      const grants = { bot: "pol", plugins: expect.arrayContaining(["archive"]), uses: expect.arrayContaining(["records"]) };
      expect(sends).toMatchObject(
        kind === "mixed"
          ? [{ call: "say", input: { job: "prior", botGrants: grants } }]
          : [{ call: "start", input: { ...grants, continueBot: false } }],
      );
    } finally {
      device.dispose();
    }
  },
);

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

test("grouping and choosing the main Bot sync only the private roster and never start or reload work", async () => {
  const device = start(demosApp, {
    me: ME,
    city: CITY,
    roles: ["coordinator"],
    services: { agent: async (call) => (call === "state" ? { key: "ok" } : { jobs: [] }) },
  });
  try {
    await device.settle();
    const model = device.model<DemosModel>("demos");
    const state = () => model.sources.state.getSnapshot();
    const { saveBot, configure } = model.commands;
    expect((await saveBot.run({ id: "author", name: "Writer", prompt: "Write." })).ok).toBe(true);
    expect((await saveBot.run({ id: "reviewer", name: "Editor", prompt: "Edit." })).ok).toBe(true);
    await device.settle();
    const before = device.calls.length;
    for (let i = 0; i < 10; i++) {
      const bot = i % 2 ? "author" : "reviewer";
      expect((await configure.run({ mainBot: bot, botGroup: { bot, name: i < 5 ? "Drafts" : "Editorial" } })).ok).toBe(true);
    }
    expect((await configure.run({ mainBot: "missing" })).ok).toBe(false);
    expect((await configure.run({ botGroup: { bot: "missing", name: "Test" } })).ok).toBe(false);
    await device.settle();
    expect(device.calls.slice(before).every(({ call }) => call === "roster-read" || call === "roster-save")).toBe(true);
    expect(state().mainBot).toBe("author");
    expect(state().botGroups).toEqual({ author: "Editorial", reviewer: "Editorial" });
    expect(state().bots.find((b) => b.id === "reviewer")?.prompt).toBe("Edit.");
    device.serve("agent", undefined);
    device.as("did:zu:other", ["coordinator"]);
    await device.settle();
    expect(state().mainBot).toBe("pol");
    expect(state().botGroups).toEqual({});
    device.as(ME, ["coordinator"]);
    await device.settle();
    expect(state().activeBot.id).toBe("author");
    expect(state().botGroups).toEqual({ author: "Editorial", reviewer: "Editorial" });
    expect((await configure.run({ botGroup: { bot: "author", name: "" } })).ok).toBe(true);
    expect(state().botGroups).toEqual({ reviewer: "Editorial" });
    expect((await saveBot.run({ id: "author", name: "Writer", remove: true })).ok).toBe(true);
    expect(state().mainBot).toBe("pol");
  } finally {
    device.dispose();
  }
});

test.each(["approved", "denied", "opposite", "stale", "foreign", "pending", "unknown"])(
  "a lost approval reply is checked without replay: %s",
  async (scenario) => {
    const job = "notice";
    const tool = "publish_city_notice";
    const callId = "publish";
    const allow = scenario !== "denied";
    const pending = { tool, callId, input: JSON.stringify({ text: "Workshop" }) };
    const receipt = {
      seq: scenario === "stale" ? 1 : 3,
      at: 603,
      kind: "approval_res",
      data: JSON.stringify({
        tool,
        callId,
        allow: scenario === "opposite" ? !allow : allow,
        approver: scenario === "foreign" ? "did:zu:other" : ME,
      }),
    };
    const request = { seq: 2, at: 602, kind: "approval_req", data: JSON.stringify(pending) };
    let sent = 0;
    let reads = 0;
    const { device, state, commands } = await session(async (method) => {
      if (method === "approve") {
        sent++;
        throw new Error("Reply lost");
      }
      if (method !== "get") return {};
      const base = finished(job, "pol");
      if (!sent || scenario === "pending") return { ...base, state: "waiting_approval", pending, events: [request] };
      if (scenario === "unknown") throw new Error("Offline");
      if (scenario === "approved" && !reads++) return { ...base, state: "running", events: [request, receipt] };
      return { ...base, state: allow ? "done" : "stopped", events: [request, receipt] };
    });
    try {
      expect((await commands.open.run({ job })).ok).toBe(true);
      const result = await commands.answer.run({ job, callId, allow });
      const confirmed = scenario === "approved" || scenario === "denied";
      expect(result.ok).toBe(confirmed);
      if (confirmed) {
        await vi.waitFor(() => expect(state().active?.state).toBe(allow ? "done" : "stopped"));
        expect(state().active?.pending).toBeUndefined();
        expect(state().error).toBeUndefined();
      }
      if (!confirmed) expect(state().active?.pending?.callId).toBe(callId);
      expect(sent).toBe(1);
    } finally {
      device.dispose();
    }
  },
);
