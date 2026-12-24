import { type FakeService, start } from "@pol/app-kit/testing";
import type { ValueMap } from "@pol/zu";
import { expect, test, vi } from "vitest";
import * as demos from "../src/index.ts";
import type { DemosModel } from "../src/model.ts";
import type { DemosCtx } from "../src/studio.ts";
import { seedContent } from "./legacy-bot.ts";
import { adaptAgentView } from "./test-entries.ts";

const city = "did:zu:city";
const me = "did:zu:coordinator";
const type = "demos/memories";

function deferred<T>() {
  let resolve: (result: T) => void = () => {};
  const promise = new Promise<T>((send) => {
    resolve = send;
  });
  return { promise, resolve };
}

function memory(bot: string, text: string, id = "style") {
  return { id, bot, topic: "Style", text, updatedAt: 1 };
}

function task(state: string, eventData = '{"tool":"write","memorySynced":true,"result":{"output":"ok"}}') {
  return {
    job: "job",
    bot: "demos",
    owner: me,
    role: "general",
    state,
    steps: 1,
    tokens: 1,
    events: [
      { seq: 1, kind: "user", at: 1, data: '{"text":"Use short headings"}' },
      { seq: 2, kind: "tool_result", at: 2, data: eventData },
    ],
  };
}

async function setup(service?: FakeService, owner = city) {
  const device = start(demos, {
    me,
    city: owner,
    roles: ["coordinator"],
    ...(service && { services: { agent: adaptAgentView(service) } }),
  });
  await device.settle();
  await seedContent(device);
  const model = device.model<DemosModel>("demos");
  await model.commands.status.run({});
  const state = () => model.sources.state.getSnapshot();
  return {
    device,
    commands: model.commands,
    rows: () => device.ctx.data.read(type),
    state,
    texts: () =>
      state()
        .memories.map((item) => item.text)
        .sort(),
  };
}

function agent(extra: FakeService): FakeService {
  return async (call, args) => {
    if (call === "state") return { key: "ok" };
    if (call === "list") return { jobs: [] };
    if (call === "bots-status") return { bots: [] };
    if (call === "routine-list") return { routines: [] };
    if (call === "pass-list") return { passes: [] };
    if (call === "memory-save") return { memory: memory(String(args.bot), String(args.text), String(args.id)) };
    if (call === "memory-delete") return { deleted: true };
    return extra(call, args);
  };
}

test("equal memory IDs stay separate across Bots, deletion, service disconnect and account switch, with zero ctx.data writes", async () => {
  const app = await setup(agent(async () => ({})));
  await app.commands.saveMemory.run({ bot: "demos", id: "style", text: "Short headings" });
  await app.commands.saveMemory.run({ bot: "content", id: "style", text: "Use full names" });
  expect(app.texts()).toEqual(["Short headings", "Use full names"]);
  expect(await app.rows()).toEqual([]);
  app.device.serve("agent", undefined);
  await app.device.settle();
  expect(app.texts()).toEqual(["Short headings", "Use full names"]);
  await app.commands.deleteMemory.run({ id: "style" });
  expect(app.texts()).toEqual(["Use full names"]);
  expect(await app.rows()).toEqual([]);
  app.device.as("did:zu:other", ["coordinator"]);
  await app.device.settle();
  expect(app.texts()).toEqual([]);
  app.device.dispose();
});

test("a background edit is visible on first open, reopening a finished chat and listing another Bot", async () => {
  let text = "Existing note";
  const app = await setup(
    agent(async (call, args) => {
      if (call === "memory-list") return { memories: [memory(String(args.bot), text)] };
      if (call === "get") return task("done");
      return {};
    }),
  );
  await vi.waitFor(() => expect(app.texts()).toEqual(["Existing note"]));
  for (const updated of ["First edit", "Second edit"]) {
    text = updated;
    expect((await app.commands.open.run({ job: "job" })).ok).toBe(true);
    await vi.waitFor(() => expect(app.texts()).toEqual([updated]));
  }
  text = "A second Bot";
  expect(await app.commands.memories.run({ bot: "content" })).toMatchObject({ data: { memories: [{ bot: "content", text }] } });
  expect(app.state().activeBot.id).toBe("demos");
  expect(app.texts()).toEqual(["A second Bot", "Second edit"]);
  expect(await app.rows()).toEqual([]);
  app.device.dispose();
});

test("a memory result updates a running chat before the final reply", async () => {
  const finish = deferred<void>();
  let gets = 0;
  const app = await setup(
    agent(async (call) => {
      if (call === "memory-list") return { memories: gets ? [memory("demos", "Short headings")] : [] };
      if (call === "start") return { job: "job", bot: "demos", owner: me, role: "general", state: "running" };
      if (call === "get") {
        if (++gets === 1) return task("running");
        await finish.promise;
        return task("done");
      }
      return {};
    }),
  );
  try {
    expect((await app.commands.dispatch.run({ ask: "Use short headings" })).ok).toBe(true);
    await vi.waitFor(() => expect(app.texts()).toEqual(["Short headings"]));
    expect(app.state().active?.state).toBe("running");
  } finally {
    finish.resolve();
    app.device.dispose();
  }
});

test("in-session local-only offline memory survives the first successful sync and can still be forgotten", async () => {
  const app = await setup();
  await app.commands.saveMemory.run({ bot: "demos", id: "mem_0123456789", text: "Offline note" });
  expect(app.texts()).toEqual(["Offline note"]);
  expect(await app.rows()).toEqual([]);
  app.device.serve("agent", adaptAgentView(agent(async () => ({ memories: [] }))));
  await app.device.settle();
  await app.commands.memories.run({});
  expect(app.texts()).toEqual(["Offline note"]);
  await app.commands.deleteMemory.run({ id: "mem_0123456789" });
  expect(app.texts()).toEqual([]);
  expect(await app.rows()).toEqual([]);
  app.device.dispose();
});

test("remote deletion clears synced memory in session, while failed reads and local-only notes survive", async () => {
  const app = await setup();
  await app.commands.saveMemory.run({ bot: "demos", id: "local", text: "Offline note" });
  let remote: ValueMap[] | undefined = [memory("demos", "Updated note", "old")];
  app.device.serve(
    "agent",
    adaptAgentView(
      agent(async (call) => {
        if (call !== "memory-list") return {};
        if (!remote) throw new Error("Offline");
        return { memories: remote };
      }),
    ),
  );
  await app.device.settle();
  await app.commands.configure.run({ refresh: true });
  expect(app.texts()).toEqual(["Offline note", "Updated note"]);
  remote = undefined;
  await app.commands.configure.run({ refresh: true });
  expect(app.texts()).toEqual(["Offline note", "Updated note"]);
  remote = [];
  await app.commands.configure.run({ refresh: true });
  expect(app.texts()).toEqual(["Offline note"]);
  expect(await app.rows()).toEqual([]);
  app.device.dispose();
});

test.each(["save", "delete", "refresh"])("a delayed memory list cannot undo a newer %s", async (action) => {
  const stale = deferred<ValueMap>();
  let delay = false;
  let delayed = false;
  const app = await setup(
    agent(async (call) => {
      if (call !== "memory-list") return {};
      if (delay) {
        delayed = true;
        return stale.promise;
      }
      return { memories: [memory("demos", delayed ? "New" : "Before")] };
    }),
  );
  await vi.waitFor(() => expect(app.texts()).toEqual(["Before"]));
  delay = true;
  const pending = app.commands.configure.run({ refresh: true });
  await vi.waitFor(() => expect(delayed).toBe(true));
  delay = false;
  if (action === "save") await app.commands.saveMemory.run({ id: "style", text: "New" });
  if (action === "delete") await app.commands.deleteMemory.run({ id: "style" });
  if (action === "refresh") await app.commands.configure.run({ refresh: true });
  stale.resolve({ memories: [memory("demos", "Before")] });
  await pending;
  const expected = action === "delete" ? [] : ["New"];
  expect(app.texts()).toEqual(expected);
  expect(await app.rows()).toEqual([]);
  app.device.dispose();
});

test("legacy ctx.data memory rows are ignored on startup without moving into an individual account", async () => {
  const device = start(
    {
      ...demos,
      apply(ctx: DemosCtx) {
        void ctx.data.write(type, "old", memory("demos", "Legacy note", "old"));
        void ctx.data.write(type, "shared", { ...memory("demos", "Shared", "shared"), owner: city });
        demos.apply(ctx);
      },
    },
    { me, city, roles: ["coordinator"] },
  );
  await device.settle();
  const model = device.model<DemosModel>("demos");
  expect(model.sources.state.getSnapshot().memories).toEqual([]);
  device.dispose();
});

test("memory provenance updates on reclassification even without a change to the text or timestamp", async () => {
  let record = { ...memory("demos", "Use short headings"), kind: "general", origin: "agent" };
  const app = await setup(agent(async (call) => (call === "memory-list" ? { memories: [record] } : {})));
  try {
    expect(await app.commands.memories.run({})).toMatchObject({ data: { memories: [record] } });
    record = { ...record, kind: "profile", origin: "owner" };
    expect(await app.commands.memories.run({})).toMatchObject({ data: { memories: [record] } });
    expect(app.state().memories).toEqual([record]);
    expect(await app.rows()).toEqual([]);
  } finally {
    app.device.dispose();
  }
});

test("the caller selects a category while the server decides the source", async () => {
  const saves: ValueMap[] = [];
  const app = await setup(async (call, args) => {
    if (call === "memory-save") {
      saves.push(args);
      return { memory: { ...memory("demos", "Check sources"), kind: "project", origin: "owner" } };
    }
    return agent(async () => ({}))(call, args);
  });
  try {
    const result = await app.commands.saveMemory.run({ bot: "demos", kind: "project", text: "Check sources" });
    expect(result).toMatchObject({ ok: true, data: { memory: { kind: "project", origin: "owner" } } });
    expect(saves).toMatchObject([{ owner: me, bot: "demos", kind: "project", text: "Check sources" }]);
    expect(saves[0]).not.toHaveProperty("origin");
  } finally {
    app.device.dispose();
  }
});

test("only a confirmed article opening can replace a matching Bot's previous choice", async () => {
  const first = { ...memory("demos", "Open with the main idea.", "first"), topic: "Article opening", kind: "article", origin: "owner" };
  const { device, commands, state, rows } = await setup(async (call, args) => {
    if (call === "memory-list") return { memories: [{ ...first, bot: String(args.bot) }] };
    if (call === "memory-save")
      return { memory: { ...first, id: "second", bot: String(args.bot), text: String(args.text), kind: String(args.kind) } };
    return agent(async () => ({}))(call, args);
  });
  try {
    await commands.memories.run({ bot: "content" });
    await commands.memories.run({ bot: "demos" });
    const invalid = await commands.saveMemory.run({ bot: "demos", kind: "article", text: "Choose an unrelated opening." });
    expect(invalid).toMatchObject({ ok: false, error: { field: "text", code: "invalid" } });
    const result = await commands.saveMemory.run({ bot: "demos", kind: "article", text: "Open with a question." });
    expect(result).toMatchObject({ ok: true, data: { memory: { id: "second", kind: "article", origin: "owner" } } });
    expect(
      state()
        .memories.map((row) => row.id)
        .sort(),
    ).toEqual(["first", "second"]);
    device.serve("agent", undefined);
    await device.settle();
    expect((await commands.deleteMemory.run({ bot: "demos", id: "second" })).ok).toBe(false);
    expect((await commands.saveMemory.run({ bot: "demos", kind: "article", text: first.text })).ok).toBe(false);
    expect((await commands.saveMemory.run({ bot: "demos", id: " second ", text: "An offline edit." })).ok).toBe(false);
    expect(state().memories).toContainEqual({ ...first, id: "second", text: "Open with a question." });
    expect(state().memories).toContainEqual({ ...first, bot: "content" });
    expect(await rows()).toEqual([]);
  } finally {
    device.dispose();
  }
});

test("a legacy save response cannot confirm a personal article opening", async () => {
  const app = await setup(agent(async () => ({})));
  try {
    const output = await app.commands.saveMemory.run({ kind: "article", text: "Open with a question." });
    expect(output.ok).toBe(false);
    expect(app.state().memories).toEqual([]);
  } finally {
    app.device.dispose();
  }
});

test.each(["profile", "project"])(
  "learned %s observations stay out of offline storage and require the owner’s server for changes",
  async (kind) => {
    const item = {
      ...memory("demos", "Reviews in the morning", "obs_abc"),
      topic: kind === "profile" ? "Work habits" : "Book club",
      kind,
      origin: "agent",
    };
    const app = await setup(async (call, args) => {
      if (call === "memory-list") return { memories: [item] };
      if (call === "memory-save") return { memory: { ...item, text: String(args.text), origin: "owner" } };
      if (call === "memory-delete") return { deleted: false };
      return agent(async () => ({}))(call, args);
    });
    try {
      await app.commands.memories.run({});
      expect(app.texts()).toEqual([item.text]);
      const text = "Reviews in the evening";
      expect(await app.commands.saveMemory.run({ bot: "demos", id: item.id, text })).toMatchObject({
        ok: true,
        data: { memory: { id: item.id, origin: "owner", text } },
      });
      expect((await app.commands.deleteMemory.run({ bot: "demos", id: item.id })).ok).toBe(false);
      expect(app.texts()).toEqual([text]);
      expect(await app.rows()).toEqual([]);
    } finally {
      app.device.dispose();
    }
    const offline = await setup();
    try {
      expect(offline.texts()).toEqual([]);
      expect((await offline.commands.saveMemory.run({ bot: "demos", id: " obs_abc ", text: "Offline edit" })).ok).toBe(false);
      expect((await offline.commands.deleteMemory.run({ bot: "demos", id: item.id })).ok).toBe(false);
      expect(offline.texts()).toEqual([]);
    } finally {
      offline.device.dispose();
    }
  },
);

test("shared cross-Bot memories sync alongside Bot memories, support optimistic delete with rollback, and clear on account switch", async () => {
  let failDelete = false;
  let botItems = [memory("demos", "Keep replies under 3 bullets.", "rule_1")];
  let sharedItems = [memory("shared", "Prefers concise English replies.", "shared_1")];
  const deleteCalls: Array<Readonly<Record<string, unknown>>> = [];
  const app = await setup(async (call, args) => {
    if (call === "memory-list") {
      if (args.owner !== me) return { memories: [] };
      return { memories: args.bot === "shared" ? sharedItems : botItems };
    }
    if (call === "memory-delete") {
      deleteCalls.push(args);
      if (failDelete) throw new Error("Network failure");
      if (args.bot === "shared") sharedItems = sharedItems.filter((item) => item.id !== String(args.id));
      else botItems = botItems.filter((item) => item.id !== String(args.id));
      return { deleted: true };
    }
    return agent(async () => ({}))(call, args);
  });
  try {
    await vi.waitFor(() => {
      expect(app.texts()).toEqual(["Keep replies under 3 bullets."]);
      expect(app.state().sharedMemories?.map((m) => m.text)).toEqual(["Prefers concise English replies."]);
    });
    expect(await app.commands.memories.run({ bot: "shared" })).toMatchObject({
      ok: true,
      data: { total: 1, memories: [{ id: "shared_1", bot: "shared", text: "Prefers concise English replies." }] },
    });

    failDelete = true;
    const failed = await app.commands.deleteMemory.run({ bot: "shared", id: "shared_1" });
    expect(failed.ok).toBe(false);
    expect(app.state().sharedMemories?.map((m) => m.id)).toEqual(["shared_1"]);

    failDelete = false;
    const removed = await app.commands.deleteMemory.run({ bot: "shared", id: "shared_1" });
    expect(removed).toMatchObject({ ok: true, data: { deleted: true, id: "shared_1" } });
    expect(app.state().sharedMemories).toEqual([]);
    expect(deleteCalls.at(-1)).toMatchObject({ bot: "shared", owner: me, id: "shared_1" });

    sharedItems = [memory("shared", "Lives in Chiang Mai.", "shared_2")];
    await app.commands.memories.run({ bot: "shared" });
    expect(app.state().sharedMemories?.map((m) => m.id)).toEqual(["shared_2"]);

    app.device.as("did:zu:other", ["coordinator"]);
    await app.device.settle();
    expect(app.state().sharedMemories).toEqual([]);
  } finally {
    app.device.dispose();
  }
});
