import { hashCommandInput } from "@pol/app-kit";
import { type FakeService, failure, start } from "@pol/app-kit/testing";
import type { DemosThreadState } from "@pol/contract/svc/demos";
import type { ValueMap } from "@pol/zu";
import { expect, test, vi } from "vitest";
import * as demosApp from "../src/index.ts";
import type { DemosModel } from "../src/model.ts";
import { seedContent } from "./legacy-bot.ts";
import { makeWireMessage, wireStateFromTest } from "./test-entries.ts";

const CITY = "did:zu:city";
const ME = "did:zu:alex";

function deferred() {
  let send: (result: ValueMap) => void = () => {};
  const value = new Promise<ValueMap>((resolve) => {
    send = resolve;
  });
  return { send, value };
}

function botSummary(botId: string, extra: Record<string, unknown> = {}): ValueMap {
  return {
    botId,
    ownerDid: ME,
    agentDid: "did:zu:agent",
    memoryCount: 0,
    routineCount: 0,
    skillCount: 0,
    unread: 0,
    updatedAt: 500,
    ...extra,
  };
}

function botGetReply(botId: string, extra: Record<string, unknown> = {}): ValueMap {
  return {
    bot: botSummary(botId, extra),
    soul: "",
    memoriesJson: "[]",
    skillsJson: "[]",
  };
}

function finished(
  threadId: string,
  botId: string,
  opts: {
    readonly ownerDid?: string;
    readonly state?: DemosThreadState;
    readonly title?: string;
    readonly origin?: { readonly kind: "chat" | "routine" | "event"; readonly triggerJson?: string; readonly verified: boolean };
    readonly messages?: readonly ReturnType<typeof makeWireMessage>[];
    readonly createdAt?: number;
    readonly updatedAt?: number;
  } = {},
): ValueMap {
  const createdAt = opts.createdAt ?? 500;
  const updatedAt = opts.updatedAt ?? 500;
  const messages = opts.messages ?? [
    makeWireMessage({ threadId, seq: 1, role: "user", at: createdAt, blocks: [{ kind: "text", text: threadId }] }),
    makeWireMessage({ threadId, seq: 2, role: "bot", at: updatedAt, blocks: [{ kind: "text", text: threadId }] }),
  ];
  return {
    thread: {
      threadId,
      botId,
      ownerDid: opts.ownerDid ?? ME,
      title: opts.title ?? threadId,
      state: opts.state ?? "idle",
      tokens: 11,
      artifactCount: 0,
      ...(opts.origin ? { origin: opts.origin } : {}),
      createdAt,
      updatedAt,
    },
    messages,
    cursor: Number(messages.at(-1)?.eventSeq ?? 0),
    hasMoreBefore: false,
    queued: [],
  } as unknown as ValueMap;
}

function threadSummary(
  threadId: string,
  botId: string,
  extra: Partial<{
    ownerDid: string;
    title: string;
    state: DemosThreadState;
    tokens: number;
    artifactCount: number;
    createdAt: number;
    updatedAt: number;
  }> = {},
): ValueMap {
  return {
    threadId,
    botId,
    ownerDid: extra.ownerDid ?? ME,
    title: extra.title ?? threadId,
    state: extra.state ?? "idle",
    tokens: extra.tokens ?? 11,
    artifactCount: extra.artifactCount ?? 0,
    createdAt: extra.createdAt ?? 500,
    updatedAt: extra.updatedAt ?? 500,
  };
}

test("only authorized members can connect and they always start in their own roster", async () => {
  let authorized = false;
  const device = start(demosApp, {
    me: "",
    city: CITY,
    services: {
      demos: async (call): Promise<ValueMap> => {
        if (call === "settings-get") {
          if (!authorized) throw failure("deny");
          return { key: "ok" };
        }
        if (call === "threads-list") return { threads: [] };
        if (call === "bots-list") return { bots: [] };
        if (call === "routines-list") return { routines: [] };
        return {};
      },
    },
  });
  try {
    await device.settle();
    const state = device.model<DemosModel>("demos").sources.state;
    expect(state.getSnapshot().me).toBe("");
    expect(state.getSnapshot().canManageCity).toBe(false);
    expect(device.calls.some(({ call }) => call === "settings-get")).toBe(false);
    device.as(ME, []);
    await device.settle();
    expect(state.getSnapshot().canManageCity).toBe(false);
    expect(state.getSnapshot().scope).toBe("self");
    expect(state.getSnapshot().mode).toBe("none");
    expect(state.getSnapshot().bots).toHaveLength(0);
    authorized = true;
    device.as(ME, ["coordinator"]);
    await device.settle();
    expect(state.getSnapshot().canManageCity).toBe(true);
    expect(state.getSnapshot().scope).toBe("self");
    expect(state.getSnapshot().mode).toBe("agent");
    authorized = false;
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

test("personal bots, stars, and prefs reload across account switches without writing chat stores to ctx.data", async () => {
  const device = start(demosApp, { me: ME, city: CITY, roles: [] });
  try {
    const second = "did:zu:second";
    const elsewhere = "did:zu:elsewhere";
    const data = device.ctx.data;
    const keys = async (type: string) => (await data.read(type)).map((row) => row.key).sort();
    const library = (city: string, me: string) => `library:${hashCommandInput({ city, me, bot: "demos" })}`;
    const unknown = JSON.stringify(["attachment", "unrelated", 1, 0]);
    for (const key of [library(CITY, ME), library(elsewhere, ME), library(CITY, second)]) {
      await data.write("demos/connectors", key, { items: [unknown] });
    }

    const model = device.model<DemosModel>("demos");
    const state = () => model.sources.state.getSnapshot();
    device.as(ME, ["coordinator"]);
    await device.settle();
    expect(state().libraryTasks).toEqual([]);
    expect(state().routines).toEqual([]);
    expect(state().starredItems).toEqual([unknown]);
    expect((await model.commands.saveBot.run({ id: "review", name: "Review" })).ok).toBe(true);
    expect((await model.commands.configure.run({ disabledPlugins: ["post"] })).ok).toBe(true);
    expect(
      (await model.commands.saveRoutine.run({ id: "daily", bot: "demos", name: "Daily", prompt: "Hello", schedule: "daily:08:00" })).ok,
    ).toBe(true);
    device.serve("demos", async (call): Promise<ValueMap> => {
      if (call === "settings-get") return { key: "ok" };
      if (call === "threads-get") return finished("fresh", "demos");
      if (call === "threads-list") return { threads: [threadSummary("fresh", "demos", { title: "fresh" })] };
      if (call === "bots-list") return { bots: [] };
      if (call === "routines-list") {
        return {
          routines: [
            {
              id: "daily",
              botId: "demos",
              ownerDid: ME,
              name: "Daily",
              prompt: "Hello",
              schedule: "daily:08:00",
              enabled: true,
              createdAt: 1,
              updatedAt: 1,
            },
          ],
        };
      }
      return {};
    });
    expect((await model.commands.open.run({ job: "fresh" })).ok).toBe(true);
    for (const type of ["demos/tasks", "demos/routines", "demos/deleted-tasks", "demos/memories"]) {
      expect(await keys(type)).toEqual([]);
    }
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

test("a registered service must answer before sending, even when its first reply is slow", async () => {
  const slow = deferred();
  const device = start(demosApp, {
    me: ME,
    city: CITY,
    roles: ["coordinator"],
    hangHost: true,
    services: {
      demos: async (call) => (call === "settings-get" ? slow.value : new Promise<ValueMap>(() => {})),
    },
  });
  try {
    await device.settle();
    const state = device.model<DemosModel>("demos").sources.state;
    expect(state.getSnapshot().ready).toBe(true);
    expect(state.getSnapshot().mode).toBe("none");
    slow.send({ key: "ok" });
    await device.settle();
    expect(state.getSnapshot().mode).toBe("agent");
    expect(device.calls.some(({ call }) => call === "threads-send")).toBe(false);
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
    device.serve("demos", async (call) => (call === "settings-get" ? late.value : {}));
    device.serve("demos", undefined);
    device.serve("demos", async (call) => (call === "settings-get" ? { key: "ok" } : {}));
    expect(device.calls.filter(({ call }) => call === "settings-get")).toHaveLength(2);
    await Promise.resolve();
    late.send({ key: "missing" });
    await device.settle();
    expect(state.getSnapshot().mode).toBe("agent");
  } finally {
    device.dispose();
  }
});

async function session(agent: FakeService, threads: ValueMap[] = []) {
  const device = start(demosApp, {
    me: ME,
    city: CITY,
    roles: ["coordinator"],
    services: {
      demos: async (method, args): Promise<ValueMap> => {
        if (method === "settings-get") return { key: "ok" };
        if (method === "threads-list") return { threads };
        if (method === "bots-list") return { bots: [] };
        if (method === "routines-list") return { routines: [] };
        if (method === "memory-list") return { memories: [] };
        if (method === "bots-get" && !args.markRead) return botGetReply(String(args.bot ?? "demos"));
        return agent(method, args);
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
    const threadId = String(args.threadId ?? "");
    if (method === "threads-answer") {
      awake = true;
      return { threadId, state: "running" };
    }
    if (method !== "threads-get") return {};
    if (awake) return finished(threadId, "demos");
    const callId = threadId === "normal" ? "other" : `inputs-${threadId}`;
    return finished(threadId, "demos", {
      state: "waiting_input",
      ...(threadId === "routine" ? { origin: { kind: "routine", verified: false } } : {}),
      messages: [
        makeWireMessage({ threadId, seq: 1, role: "user", at: 300, blocks: [{ kind: "text", text: "Draft" }] }),
        makeWireMessage({
          threadId,
          seq: 2,
          role: "bot",
          at: 301,
          blocks: [
            {
              kind: "device_work",
              workId: callId,
              connector: "device",
              action: threadId === "publish" ? "publish" : "ask_owner",
              summary: "Connect Archive and Post",
              payloadJson: JSON.stringify({ prompt: "Connect Archive and Post", waitForApps: ["archive", "post"] }),
              status: "pending",
            },
          ],
        }),
      ],
    });
  });
  const signals = () => device.calls.filter((c) => c.call === "threads-answer");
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
      threadId: "mine",
      questionId: "inputs-mine",
      answer: JSON.stringify({ accessReady: true }),
    });
  } finally {
    device.dispose();
  }
});

test("inline connections only change the scope shown on the current request", async () => {
  let connected = false;
  const { device, commands, state } = await session(async (method) => {
    if (method === "threads-answer") {
      connected = true;
      return { threadId: "chat", state: "running" };
    }
    if (method !== "threads-get") return {};
    if (connected) return finished("chat", "demos");
    return finished("chat", "demos", {
      state: "waiting_input",
      messages: [
        makeWireMessage({ threadId: "chat", seq: 1, role: "user", at: 300, blocks: [{ kind: "text", text: "chat" }] }),
        makeWireMessage({
          threadId: "chat",
          seq: 2,
          role: "bot",
          at: 301,
          blocks: [
            {
              kind: "device_work",
              workId: "inputs-apps",
              connector: "device",
              action: "ask_owner",
              summary: "Connect apps",
              payloadJson: JSON.stringify({ waitForApps: ["archive", "post", "unknown"] }),
              status: "pending",
            },
          ],
        }),
      ],
    });
  });
  try {
    await commands.configure.run({ disabledPlugins: ["post", "spaces"] });
    await commands.saveBot.run({ id: "demos", name: "Demos", plugins: ["events", "post"] });
    await commands.open.run({ job: "chat" });
    const connect = (app: string, isDevice: boolean, callId = "inputs-apps") =>
      commands.configure.run({ connectApp: { job: "chat", callId, app, device: isDevice } });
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
  const writing = finished("article", "demos", {
    title: "Write from this recording",
    createdAt: 300,
    updatedAt: 500,
    messages: [
      makeWireMessage({
        threadId: "article",
        seq: 1,
        role: "user",
        at: 300,
        blocks: [{ kind: "text", text: "Write from this recording" }],
      }),
    ],
  });
  const home = finished("home", "demos", {
    state: "waiting_input",
    title: "Hello",
    createdAt: 100,
    updatedAt: 200,
    messages: [
      makeWireMessage({ threadId: "home", seq: 1, role: "user", at: 100, blocks: [{ kind: "text", text: "Hello" }] }),
      makeWireMessage({
        threadId: "home",
        seq: 2,
        role: "bot",
        at: 200,
        blocks: [{ kind: "question", questionId: "q_home", prompt: "Continue?", options: ["Yes"], status: "pending" }],
      }),
    ],
  });
  const { device, commands, state } = await session(
    async (method, args) => {
      if (method === "bots-get")
        return botGetReply(String(args.bot ?? "demos"), { homeThreadId: "home", homeState: "waiting_input", updatedAt: 200 });
      if (method === "threads-get")
        return args.threadId === "article" ? writing : args.threadId === "home" ? home : finished("fresh", "demos");
      if (method === "threads-send") return { threadId: String(args.threadId ?? "fresh"), state: "idle" };
      return {};
    },
    [
      threadSummary("article", "demos", { title: "Write from this recording", createdAt: 300, updatedAt: 500 }),
      threadSummary("home", "demos", { state: "waiting_input", title: "Hello", createdAt: 100, updatedAt: 200 }),
    ],
  );
  try {
    await commands.configure.run({ bot: "demos" });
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
    const requests = device.calls.filter((c) => c.call === "threads-send");
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      call: "threads-send",
      input: {
        threadId: "article",
        bot: "demos",
        owner: ME,
        text,
        inlineAttachments: [{ name: "brief.md", mime: "text/plain", text: "Notes" }],
      },
    });
    expect(state().active?.job).toBe("article");
    expect(state().libraryTasks.find((t) => t.job === "home")?.state).toBe("waiting_approval");
  } finally {
    device.dispose();
  }
});

test.each(["running", "waiting_approval"] as const)(
  "a %s writing task receives current Bot context during a follow-up",
  async (taskState) => {
    const wireState = wireStateFromTest(taskState);
    const { device, commands } = await session(async (method) => {
      if (method === "threads-get") {
        return finished("article", "demos", {
          state: wireState,
          messages: [makeWireMessage({ threadId: "article", seq: 1, role: "user", at: 300, blocks: [{ kind: "text", text: "Draft" }] })],
        });
      }
      if (method === "threads-send") return { threadId: "article", state: wireState };
      return {};
    });
    try {
      expect((await commands.open.run({ job: "article" })).ok).toBe(true);
      expect((await commands.steer.run({ job: "article", text: "Check the title" })).ok).toBe(true);
      expect(device.calls.filter((c) => c.call === "threads-send")).toMatchObject([
        {
          call: "threads-send",
          input: {
            threadId: "article",
            bot: "demos",
            owner: ME,
            text: "Check the title",
          },
        },
      ]);
    } finally {
      device.dispose();
    }
  },
);

test.each(["routine", "mixed"] as const)(
  "a %s in Bot history keeps background work separate from the owner's next message",
  async (kind) => {
    const { device, commands } = await session(async (method, args) => {
      if (method === "threads-create") return { thread: threadSummary("fresh", "demos") };
      if (method === "threads-send") return { threadId: String(args.threadId ?? "fresh"), state: "idle" };
      if (method !== "threads-get") return {};
      if (args.threadId !== "prior") return finished("fresh", "demos");
      return finished("prior", "demos", {
        ...(kind === "routine" ? { origin: { kind: "routine", triggerJson: "{}", verified: false } } : {}),
        messages: [
          makeWireMessage({ threadId: "prior", seq: 1, role: "user", at: 100, blocks: [{ kind: "text", text: "Draft" }] }),
          makeWireMessage({ threadId: "prior", seq: 2, role: "bot", at: 400, blocks: [{ kind: "text", text: "Done" }] }),
        ],
      });
    });
    try {
      expect((await commands.open.run({ job: "prior" })).ok).toBe(true);
      expect((await commands.steer.run({ job: "prior", text: "Check the event" })).ok).toBe(true);
      const sends = device.calls.filter((c) => c.call === "threads-create" || c.call === "threads-send");
      expect(sends).toMatchObject(
        kind === "mixed"
          ? [{ call: "threads-send", input: { threadId: "prior", bot: "demos", owner: ME } }]
          : [
              { call: "threads-create", input: { bot: "demos", owner: ME, isHome: false } },
              { call: "threads-send", input: { threadId: "fresh", bot: "demos", owner: ME } },
            ],
      );
    } finally {
      device.dispose();
    }
  },
);

test("a failed send on a replaced service cannot open setup on a healthy connection", async () => {
  const delayed = deferred();
  const { device, state, commands } = await session(async (method) => {
    if (method !== "threads-send") return {};
    await delayed.value;
    throw new Error("no provider key is configured");
  });
  try {
    const attempt = commands.dispatch.run({ bot: "demos", ask: "Keep this draft" });
    await vi.waitFor(() => expect(device.calls.some(({ call }) => call === "threads-send")).toBe(true));
    device.serve("demos", async (call) => (call === "settings-get" ? { key: "ok" } : { threads: [] }));
    await device.settle();
    delayed.send({});
    const result = await attempt;
    expect(result.ok).toBe(false);
    expect(state().connection).toBe("ready");
    expect(state().error).toBeUndefined();
    expect(state().busy).toBe(false);
    expect(!result.ok && result.error.messageKey).toBe("Couldn’t send message. Try again.");
    expect(device.calls.filter(({ call }) => call === "threads-send")).toHaveLength(1);
  } finally {
    device.dispose();
  }
});

test("a delayed Bot home cannot override a fresh visit to the same Bot", async () => {
  const old = deferred();
  let hits = 0;
  const { device, state, commands } = await session(async (method, args) => {
    if (method === "bots-get" && args.bot === "content") {
      return ++hits === 1 ? old.value : botGetReply("content", { homeThreadId: "latest" });
    }
    if (method === "threads-get") return finished(String(args.threadId), "content");
    return {};
  });
  await commands.configure.run({ bot: "content" });
  await commands.configure.run({ bot: "demos" });
  await commands.configure.run({ bot: "content" });
  await vi.waitFor(() => expect(state().active?.job).toBe("latest"));
  old.send(botGetReply("content", { homeThreadId: "earlier" }));
  await device.settle();
  expect(device.calls.some((call) => call.input.threadId === "earlier")).toBe(false);
  expect(state().active?.job).toBe("latest");
  device.dispose();
});

test("a delayed remote task cannot replace a newly sent message", async () => {
  const old = deferred();
  const { device, state, commands } = await session(async (method, args) => {
    if (method === "bots-get" && args.bot === "content") return botGetReply("content", { homeThreadId: "earlier" });
    if (method === "threads-get") return args.threadId === "earlier" ? old.value : finished("now", "content");
    if (method === "threads-send") return { threadId: "now", state: "running" };
    return {};
  });
  await commands.configure.run({ bot: "content" });
  await vi.waitFor(() => expect(device.calls.some((call) => call.input.threadId === "earlier")).toBe(true));
  expect((await commands.dispatch.run({ ask: "Do this now", bot: "content" })).ok).toBe(true);
  await vi.waitFor(() => expect(state().active?.text).toBe("now"));
  old.send(finished("earlier", "content"));
  await device.settle();
  expect(state().active?.job).toBe("now");
  expect(state().tasks.some((task) => task.job === "earlier")).toBe(false);
  device.dispose();
});

test("switching topics rejects a stale question, then sends only an explicit skip of the current question", async () => {
  const { device, state, commands } = await session(async (method, args) => {
    if (method === "bots-get" && args.bot === "content") return botGetReply("content", { homeThreadId: "qa" });
    if (method === "threads-get") {
      return finished("qa", "content", {
        state: "waiting_input",
        messages: [
          makeWireMessage({ threadId: "qa", seq: 1, role: "user", at: 500, blocks: [{ kind: "text", text: "qa" }] }),
          makeWireMessage({
            threadId: "qa",
            seq: 2,
            role: "bot",
            at: 501,
            blocks: [{ kind: "question", questionId: "format", prompt: "Choose", options: ["A", "B"], status: "pending" }],
          }),
        ],
      });
    }
    if (method === "threads-answer") return { threadId: "qa", state: "stopped" };
    return {};
  });
  await commands.configure.run({ bot: "content" });
  await vi.waitFor(() => expect(state().active?.question?.callId).toBe("format"));
  const skip = { job: "qa", callId: "format", allow: false, skip: true };
  expect((await commands.answer.run({ ...skip, callId: "earlier" })).ok).toBe(false);
  expect((await commands.answer.run({ ...skip, allow: true })).ok).toBe(false);
  expect((await commands.answer.run(skip)).ok).toBe(true);
  expect(device.calls.filter((call) => call.call === "threads-answer").map((call) => call.input)).toEqual([
    { requestId: expect.any(String), threadId: "qa", questionId: "format", answer: "", skip: true },
  ]);
  expect(state().active?.question).toBeUndefined();
  device.dispose();
});

test("a new topic sent after a slow skip stays in the background when the coordinator changes Bots", async () => {
  const approval = deferred();
  const { device, state, commands } = await session(async (method, args) => {
    if (method === "bots-get" && args.bot === "content") return botGetReply("content", { homeThreadId: "question" });
    if (method === "threads-get") {
      return args.threadId === "question"
        ? finished("question", "content", {
            state: "waiting_input",
            messages: [
              makeWireMessage({ threadId: "question", seq: 1, role: "user", at: 500, blocks: [{ kind: "text", text: "question" }] }),
              makeWireMessage({
                threadId: "question",
                seq: 2,
                role: "bot",
                at: 501,
                blocks: [{ kind: "question", questionId: "which", prompt: "Choose", options: ["A", "B"], status: "pending" }],
              }),
            ],
          })
        : finished("next", "content");
    }
    if (method === "threads-answer") return approval.value;
    if (method === "threads-send") return { threadId: "next", state: "idle" };
    return {};
  });
  await commands.configure.run({ bot: "content" });
  await vi.waitFor(() => expect(state().active?.question?.callId).toBe("which"));
  const skip = commands.answer.run({ job: "question", callId: "which", allow: false, skip: true });
  await vi.waitFor(() => expect(device.calls.some((call) => call.call === "threads-answer")).toBe(true));
  await commands.configure.run({ bot: "demos" });
  approval.send({ threadId: "question", state: "stopped" });
  expect((await skip).ok).toBe(true);
  expect((await commands.dispatch.run({ ask: "New topic", bot: "content", continueBot: true, keepSelection: true })).ok).toBe(true);
  expect(state().activeBot.id).toBe("demos");
  expect(state().tasks.some((task) => task.job === "next" && task.bot === "content")).toBe(true);
  device.dispose();
});

test("late routines-run results stay with their original Bot and retired restore returns unavailable", async () => {
  const delayed = deferred();
  const { device, state, commands } = await session(async (method, args) => {
    if (method === "routines-run") return delayed.value;
    if (method === "bots-get") return botGetReply(String(args.bot), { homeThreadId: `${String(args.bot)}-home` });
    if (method === "threads-get") return finished(String(args.threadId), args.threadId === "demos-home" ? "demos" : "content");
    return {};
  });
  await commands.configure.run({ bot: "content" });
  await vi.waitFor(() => expect(state().active?.job).toBe("content-home"));
  const pending = commands.runRoutine.run({ id: "preview", bot: "content" });
  await vi.waitFor(() => expect(device.calls.some((call) => call.call === "routines-run")).toBe(true));
  await commands.configure.run({ bot: "demos" });
  await vi.waitFor(() => expect(state().active?.job).toBe("demos-home"));
  delayed.send({ threadId: "background", state: "idle" });
  expect((await pending).ok).toBe(true);
  expect(state().activeBot.id).toBe("demos");
  expect(state().active?.job).toBe("demos-home");
  expect(state().tasks.some((task) => task.job === "background" && task.bot === "content")).toBe(true);
  expect(await commands.restore.run({ seq: 1, job: "demos-home" })).toMatchObject({ ok: false, error: { code: "unavailable" } });
  device.dispose();
});

test("a pending home task on another device takes precedence over a completed local task, including during hydration", async () => {
  const fetched = deferred();
  const oldSummary = threadSummary("old", "content", { title: "Earlier", createdAt: 100, updatedAt: 200 });
  const old = finished("old", "content", { title: "Earlier", createdAt: 100, updatedAt: 200 });
  const { device, state, commands } = await session(
    async (method, args) => {
      if (method === "bots-get" && args.bot === "content") {
        return botGetReply("content", { homeThreadId: "remote", homeState: "waiting_input", updatedAt: 800 });
      }
      if (method === "threads-get") return args.threadId === "remote" ? fetched.value : old;
      return {};
    },
    [oldSummary],
  );
  await commands.configure.run({ bot: "content" });
  await vi.waitFor(() => expect(state().botStatuses.content?.job).toBe("remote"));
  expect(state().botStatuses.content?.state).toBe("waiting_approval");
  expect((await commands.saveBot.run({ id: "content", name: "Content", remove: true, deviceOnly: true, dryRun: true })).ok).toBe(false);
  fetched.send(
    finished("remote", "content", {
      state: "waiting_input",
      messages: [
        makeWireMessage({ threadId: "remote", seq: 1, role: "user", at: 800, blocks: [{ kind: "text", text: "remote" }] }),
        makeWireMessage({
          threadId: "remote",
          seq: 2,
          role: "bot",
          at: 801,
          blocks: [{ kind: "question", questionId: "style", prompt: "Choose", options: ["Brief", "Full"], status: "pending" }],
        }),
      ],
    }),
  );
  await vi.waitFor(() => expect(state().active?.job).toBe("remote"));
  expect(state().active?.question?.callId).toBe("style");
  device.dispose();
});

test("a second device can reopen a finished home session with a question on the same job", async () => {
  let resumed = false;
  const { device, state, commands } = await session(async (method, args) => {
    if (method === "bots-get" && args.bot === "content") {
      return botGetReply("content", { homeThreadId: "permanent", updatedAt: 800, homeState: resumed ? "waiting_input" : "idle" });
    }
    if (method === "threads-get" && args.threadId === "permanent") {
      return resumed
        ? finished("permanent", "content", {
            state: "waiting_input",
            messages: [
              makeWireMessage({ threadId: "permanent", seq: 1, role: "user", at: 500, blocks: [{ kind: "text", text: "permanent" }] }),
              makeWireMessage({
                threadId: "permanent",
                seq: 2,
                role: "bot",
                at: 801,
                blocks: [{ kind: "question", questionId: "second", prompt: "Choose", options: ["Brief", "Full"], status: "pending" }],
              }),
            ],
          })
        : finished("permanent", "content");
    }
    return {};
  });
  await commands.configure.run({ bot: "content" });
  await vi.waitFor(() => expect(state().active?.state).toBe("done"));
  await commands.configure.run({ bot: "demos" });
  resumed = true;
  await commands.configure.run({ bot: "content" });
  await vi.waitFor(() => expect(state().active?.question?.callId).toBe("second"));
  expect(state().active?.state).toBe("waiting_approval");
  device.dispose();
});

test("stopping again replaces a previous interruption and preserves stop confirmation", async () => {
  let stopped = false;
  const reading = deferred();
  const baseMessages = [
    makeWireMessage({ threadId: "source", seq: 1, role: "user", at: 10, blocks: [{ kind: "text", text: "Draft" }] }),
    makeWireMessage({ threadId: "source", seq: 2, role: "system", at: 20, blocks: [{ kind: "text", text: "step limit reached" }] }),
    makeWireMessage({ threadId: "source", seq: 3, role: "user", at: 30, blocks: [{ kind: "text", text: "Finish it" }] }),
  ];
  const { device, state, commands } = await session(async (method, args) => {
    if (method === "bots-get") return botGetReply(String(args.bot), { homeThreadId: "source" });
    if (method === "threads-stop") {
      stopped = true;
      return { threadId: "source", state: "stopped" };
    }
    if (method !== "threads-get") return {};
    const afterSeq = Number(args.afterSeq ?? 0);
    if (afterSeq > 0 && !stopped) return reading.value;
    const last = makeWireMessage({
      threadId: "source",
      seq: 4,
      role: "system",
      at: 40,
      blocks: [{ kind: "text", text: "stopped by user" }],
    });
    const all = stopped ? [...baseMessages, last] : baseMessages;
    return finished("source", "demos", {
      state: stopped ? "stopped" : "running",
      messages: all.filter((m) => Number(m.seq) > afterSeq),
    });
  });
  try {
    await commands.configure.run({ bot: "demos" });
    await vi.waitFor(() => expect(state().active?.state).toBe("running"));
    expect((await commands.stop.run({ job: "source" })).ok).toBe(true);
    await vi.waitFor(() => expect(state().active?.entries?.at(-1)).toMatchObject({ entryId: 4, kind: "status", text: "stopped by user" }));
    expect(state().active?.stopReason).toBe("stopped by user");
  } finally {
    device.dispose();
    reading.send(finished("source", "demos"));
  }
});

test("city list entries do not become chat messages while the selected Bot waits for details", async () => {
  const threads = Array.from({ length: 40 }, (_, index) =>
    threadSummary(`shared-${index}`, index === 39 ? "demos" : "content", {
      state: "stopped",
      title: "Someone else's task",
      createdAt: index + 1,
      updatedAt: 100 - index,
    }),
  );
  const { device, state, commands } = await session(async (method, args) => {
    if (method !== "threads-get") return {};
    const threadId = String(args.threadId);
    if (threadId === "shared-39") throw new Error("unavailable");
    return finished(threadId, "content", {
      title: "Private",
      origin: { kind: "routine", verified: false },
      messages: [makeWireMessage({ threadId, seq: 1, role: "user", at: 10, blocks: [{ kind: "text", text: "Private" }] })],
    });
  }, threads);
  try {
    await commands.configure.run({ refresh: true });
    expect(state().active?.ask).toBeUndefined();
    expect(state().tasks.some((task) => task.ask === "Someone else's task")).toBe(false);
    expect(state().botStatuses.demos?.lastSummary).toBeUndefined();
  } finally {
    device.dispose();
  }
});

test("grouping and choosing the main Bot sync only the private roster and never start or reload work", async () => {
  let rosterRev = 0;
  let rosterState = "";
  const device = start(demosApp, {
    me: ME,
    city: CITY,
    roles: ["coordinator"],
    services: {
      demos: async (call, input): Promise<ValueMap> => {
        if (call === "settings-get") {
          return { key: "ok", rosterRevision: rosterRev ? `rev-${rosterRev}` : "", rosterState };
        }
        if (call === "settings-save") {
          rosterRev += 1;
          rosterState = String(input.rosterState ?? "");
          return { key: "ok", rosterRevision: `rev-${rosterRev}`, rosterState, conflict: false };
        }
        if (call === "threads-list") return { threads: [] };
        if (call === "bots-list") return { bots: [] };
        if (call === "routines-list") return { routines: [] };
        return {};
      },
    },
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
    expect(device.calls.slice(before).every(({ call }) => call === "settings-get" || call === "settings-save")).toBe(true);
    expect(state().mainBot).toBe("author");
    expect(state().botGroups).toEqual({ author: "Editorial", reviewer: "Editorial" });
    expect(state().bots.find((b) => b.id === "reviewer")?.prompt).toBe("Edit.");
    device.serve("demos", undefined);
    device.as("did:zu:other", ["coordinator"]);
    await device.settle();
    expect(state().mainBot).toBe("demos");
    expect(state().botGroups).toEqual({});
    device.as(ME, ["coordinator"]);
    await device.settle();
    expect(state().activeBot.id).toBe("author");
    expect(state().botGroups).toEqual({ author: "Editorial", reviewer: "Editorial" });
    expect((await configure.run({ botGroup: { bot: "author", name: "" } })).ok).toBe(true);
    expect(state().botGroups).toEqual({ reviewer: "Editorial" });
    expect((await saveBot.run({ id: "author", name: "Writer", remove: true })).ok).toBe(true);
    expect(state().mainBot).toBe("demos");
  } finally {
    device.dispose();
  }
});

test.each(["approved", "denied", "opposite", "stale", "foreign", "pending", "unknown"] as const)(
  "a lost approval reply is checked without replay: %s",
  async (scenario) => {
    const job = "notice";
    const tool = "publish_city_notice";
    const callId = "publish";
    const allow = scenario !== "denied";
    const payloadJson = JSON.stringify({ text: "Workshop" });
    const pendingMsg = makeWireMessage({
      threadId: job,
      seq: 2,
      eventSeq: 2,
      role: "bot",
      at: 602,
      blocks: [{ kind: "device_work", workId: callId, connector: "device", action: tool, summary: tool, payloadJson, status: "pending" }],
    });
    const resolvedStatus =
      scenario === "stale"
        ? ("expired" as const)
        : scenario === "opposite"
          ? allow
            ? ("declined" as const)
            : ("submitted" as const)
          : allow
            ? ("submitted" as const)
            : ("declined" as const);
    const resolvedMsg = makeWireMessage({
      threadId: job,
      seq: 2,
      eventSeq: 3,
      role: "bot",
      at: 603,
      blocks: [
        { kind: "device_work", workId: callId, connector: "device", action: tool, summary: tool, payloadJson, status: resolvedStatus },
      ],
    });
    let sent = 0;
    let reads = 0;
    const { device, state, commands } = await session(async (method) => {
      if (method === "devices-submit") {
        sent++;
        throw new Error("Reply lost");
      }
      if (method !== "threads-get") return {};
      if (!sent || scenario === "pending") {
        return finished(job, "demos", { state: "waiting_input", messages: [pendingMsg] });
      }
      if (scenario === "unknown") throw new Error("Offline");
      const ownerDid = scenario === "foreign" ? "did:zu:other" : ME;
      if (scenario === "approved" && !reads++) {
        return finished(job, "demos", { ownerDid, state: "running", messages: [resolvedMsg] });
      }
      return finished(job, "demos", { ownerDid, state: allow ? "idle" : "stopped", messages: [resolvedMsg] });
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
