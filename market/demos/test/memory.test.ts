import { type FakeService, start } from "@pol/app-kit/testing";
import type { ValueMap } from "@pol/zu";
import { expect, test, vi } from "vitest";
import * as demos from "../src/index.ts";
import type { DemosModel } from "../src/model.ts";
import type { DemosCtx } from "../src/studio.ts";
import { seedContent } from "./legacy-bot.ts";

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
  return { id, bot, topic: "Style", text, updatedAt: 1, tainted: false };
}

function task(state: string, eventData = '{"tool":"write","memorySynced":true,"result":{"output":"ok"}}') {
  return {
    job: "job",
    bot: "pol",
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

async function setup(service?: FakeService, saved: readonly { key: string; value: ValueMap }[] = [], owner = city) {
  const device = start(
    {
      ...demos,
      apply(ctx: DemosCtx) {
        for (const row of saved) void ctx.data.write(type, row.key, row.value);
        demos.apply(ctx);
      },
    },
    { me, city: owner, roles: ["coordinator"], ...(service && { services: { agent: service } }) },
  );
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

test("equal memory IDs stay separate across Bots, deletion, offline restart and cities", async () => {
  const app = await setup(agent(async () => ({})));
  await app.commands.saveMemory.run({ bot: "pol", id: "style", text: "Short headings" });
  await app.commands.saveMemory.run({ bot: "content", id: "style", text: "Use full names" });
  expect(app.texts()).toEqual(["Short headings", "Use full names"]);
  const saved = await app.rows();
  app.device.dispose();
  const offline = await setup(undefined, saved);
  expect(offline.texts()).toEqual(["Short headings", "Use full names"]);
  await offline.commands.deleteMemory.run({ id: "style" });
  expect(offline.texts()).toEqual(["Use full names"]);
  const after = await setup(undefined, await offline.rows());
  expect(after.texts()).toEqual(["Use full names"]);
  const other = await setup(undefined, saved, "did:zu:other-city");
  expect(other.texts()).toEqual([]);
  offline.device.dispose();
  other.device.dispose();
  after.device.dispose();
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
  expect(app.state().activeBot.id).toBe("pol");
  expect(app.texts()).toEqual(["A second Bot", "Second edit"]);
  app.device.dispose();
});

test("a memory result updates a running chat before the final reply", async () => {
  const finish = deferred<void>();
  let gets = 0;
  const app = await setup(
    agent(async (call) => {
      if (call === "memory-list") return { memories: gets ? [memory("pol", "Short headings")] : [] };
      if (call === "start") return { job: "job", bot: "pol", owner: me, role: "general", state: "running" };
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

test("a server snapshot hides an unmatched legacy memory without erasing a possible offline edit", async () => {
  const saved = [{ key: "style", value: { ...memory("pol", "Old note"), owner: me } }];
  const app = await setup(
    agent(async () => ({ memories: [] })),
    saved,
  );
  await app.commands.memories.run({});
  expect(app.texts()).toEqual([]);
  const offline = await setup(undefined, await app.rows());
  expect(offline.texts()).toEqual(["Old note"]);
  await offline.commands.deleteMemory.run({ id: "style" });
  expect(await offline.rows()).toEqual([]);
  offline.device.dispose();
  app.device.dispose();
});

test("legacy offline memory survives the first successful sync and can still be forgotten", async () => {
  const id = "mem_0123456789";
  const app = await setup(
    agent(async () => ({ memories: [] })),
    [{ key: id, value: { ...memory("pol", "Offline note", id), owner: me } }],
  );
  await app.commands.memories.run({});
  expect(app.texts()).toEqual(["Offline note"]);
  await app.commands.deleteMemory.run({ id });
  expect(await app.rows()).toEqual([]);
  app.device.dispose();
});

test("remote deletion clears the offline copy, while failed reads and local-only notes survive", async () => {
  const offline = await setup(undefined, [{ key: "old", value: { ...memory("pol", "Legacy note", "old"), owner: me } }]);
  expect(offline.texts()).toEqual(["Legacy note"]);
  await offline.commands.saveMemory.run({ bot: "pol", id: "local", text: "Offline note" });
  const stored = await offline.rows();
  offline.device.dispose();
  let remote: ValueMap[] | undefined = [memory("pol", "Updated note", "old")];
  const app = await setup(
    agent(async (call) => {
      if (call !== "memory-list") return {};
      if (!remote) throw new Error("Offline");
      return { memories: remote };
    }),
    stored,
  );
  await app.commands.configure.run({ refresh: true });
  expect(app.texts()).toEqual(["Offline note", "Updated note"]);
  remote = undefined;
  await app.commands.configure.run({ refresh: true });
  expect(app.texts()).toEqual(["Offline note", "Updated note"]);
  remote = [];
  await app.commands.configure.run({ refresh: true });
  expect(app.texts()).toEqual(["Offline note"]);
  const reopened = await setup(undefined, await app.rows());
  expect(reopened.texts()).toEqual(["Offline note"]);
  app.device.dispose();
  reopened.device.dispose();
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
      return { memories: [memory("pol", delayed ? "New" : "Before")] };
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
  stale.resolve({ memories: [memory("pol", "Before")] });
  await pending;
  const expected = action === "delete" ? [] : ["New"];
  expect(app.texts()).toEqual(expected);
  const reopened = await setup(undefined, await app.rows());
  expect(reopened.texts()).toEqual(expected);
  app.device.dispose();
  reopened.device.dispose();
});

test("ownerless and public memories never move into an individual account", async () => {
  const app = await setup(undefined, [
    { key: "old", value: memory("pol", "Legacy note", "old") },
    { key: "shared", value: { ...memory("pol", "Shared", "shared"), owner: city } },
  ]);
  expect(app.texts()).toEqual([]);
  expect((await app.rows()).map((row) => row.key)).toEqual(["old"]);
  app.device.dispose();
});

test("memory provenance survives reload and reclassification even without a change to the text or timestamp", async () => {
  let record = { ...memory("pol", "Use short headings"), kind: "general", origin: "agent" };
  const app = await setup(agent(async (call) => (call === "memory-list" ? { memories: [record] } : {})));
  try {
    expect(await app.commands.memories.run({})).toMatchObject({ data: { memories: [record] } });
    record = { ...record, kind: "profile", origin: "owner" };
    expect(await app.commands.memories.run({})).toMatchObject({ data: { memories: [record] } });
    const offline = await setup(undefined, await app.rows());
    try {
      expect(offline.state().memories).toEqual([record]);
    } finally {
      offline.device.dispose();
    }
  } finally {
    app.device.dispose();
  }
});

test("the caller selects a category while the server decides the source", async () => {
  const saves: ValueMap[] = [];
  const app = await setup(async (call, args) => {
    if (call === "memory-save") {
      saves.push(args);
      return { memory: { ...memory("pol", "Check sources"), kind: "project", origin: "owner" } };
    }
    return agent(async () => ({}))(call, args);
  });
  try {
    const result = await app.commands.saveMemory.run({ bot: "pol", kind: "project", text: "Check sources" });
    expect(result).toMatchObject({ ok: true, data: { memory: { kind: "project", origin: "owner" } } });
    expect(saves).toMatchObject([{ owner: me, bot: "pol", kind: "project", text: "Check sources" }]);
    expect(saves[0]).not.toHaveProperty("origin");
  } finally {
    app.device.dispose();
  }
});

test("only a confirmed article opening can replace a matching Bot's previous choice", async () => {
  const first = { ...memory("pol", "Open with the main idea.", "first"), topic: "Article opening", kind: "article", origin: "owner" };
  const { device, commands, state, rows } = await setup(async (call, args) => {
    if (call === "memory-list") return { memories: [{ ...first, bot: String(args.bot) }] };
    if (call === "memory-save")
      return { memory: { ...first, id: "second", bot: String(args.bot), text: String(args.text), kind: String(args.kind) } };
    return agent(async () => ({}))(call, args);
  });
  try {
    await commands.memories.run({ bot: "content" });
    await commands.memories.run({ bot: "pol" });
    const invalid = await commands.saveMemory.run({ bot: "pol", kind: "article", text: "Choose an unrelated opening." });
    expect(invalid).toMatchObject({ ok: false, error: { field: "text", code: "invalid" } });
    const result = await commands.saveMemory.run({ bot: "pol", kind: "article", text: "Open with a question." });
    expect(result).toMatchObject({ ok: true, data: { memory: { id: "second", kind: "article", origin: "owner" } } });
    expect(
      state()
        .memories.map((row) => row.id)
        .sort(),
    ).toEqual(["first", "second"]);
    const offline = await setup(undefined, await rows());
    try {
      expect((await offline.commands.deleteMemory.run({ bot: "pol", id: "second" })).ok).toBe(false);
      expect((await offline.commands.saveMemory.run({ bot: "pol", kind: "article", text: first.text })).ok).toBe(false);
      expect((await offline.commands.saveMemory.run({ bot: "pol", id: " second ", text: "An offline edit." })).ok).toBe(false);
      expect(offline.state().memories).toContainEqual({ ...first, id: "second", text: "Open with a question." });
      expect(offline.state().memories).toContainEqual({ ...first, bot: "content" });
    } finally {
      offline.device.dispose();
    }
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
      ...memory("pol", "Reviews in the morning", "obs_abc"),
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
      expect(await app.commands.saveMemory.run({ bot: "pol", id: item.id, text })).toMatchObject({
        ok: true,
        data: { memory: { id: item.id, origin: "owner", text } },
      });
      expect((await app.commands.deleteMemory.run({ bot: "pol", id: item.id })).ok).toBe(false);
      expect(app.texts()).toEqual([text]);
      expect(await app.rows()).toEqual([]);
    } finally {
      app.device.dispose();
    }
    const offline = await setup(undefined, [{ key: item.id, value: { ...item, owner: me } }]);
    try {
      expect(offline.texts()).toEqual([]);
      expect((await offline.commands.saveMemory.run({ bot: "pol", id: " obs_abc ", text: "Offline edit" })).ok).toBe(false);
      expect((await offline.commands.deleteMemory.run({ bot: "pol", id: item.id })).ok).toBe(false);
      expect(offline.texts()).toEqual([]);
    } finally {
      offline.device.dispose();
    }
  },
);
