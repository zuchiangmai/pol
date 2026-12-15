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
