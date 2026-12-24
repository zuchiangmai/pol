import { start } from "@pol/app-kit/testing";
import type { ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import { projectChat } from "../src/chat.ts";
import * as demos from "../src/index.ts";
import type { DemosModel } from "../src/model.ts";
import { HISTORY_VERSION } from "../src/storage.ts";
import { adaptAgentView } from "./test-entries.ts";

const city = "did:zu:city";
const me = "did:zu:reader";
const other = "did:zu:other";
const empty = { ok: true, data: { items: [], nextCursor: null } };

function event(seq: number, kind: string, data: object) {
  return { kind, seq, at: 100 + seq, data: JSON.stringify(data) };
}

function task(job: string, extra: ValueMap = {}): ValueMap {
  return {
    job,
    cityDid: city,
    owner: me,
    historyVersion: HISTORY_VERSION,
    scope: "self",
    bot: "demos",
    role: "general",
    state: "done",
    ask: "Hidden summary",
    steps: 1,
    tokens: 10,
    createdAt: 100,
    updatedAt: 100,
    events: [event(1, "user", { text: "Find me", inChat: true })],
    ...extra,
  };
}

test("search returns small excerpts of visible messages with the same anchors as the chat, newest first and offline", async () => {
  const events = [
    event(1, "user", {
      text: "[Standing instructions: hidden]\n\nFind me [a+b].",
      attachments: ["hidden/plan.pdf", "hidden\\receipt.pdf", "local-hidden.json", "Selected-draft.md"],
      localContext: true,
    }),
    event(2, "tool_call", { tool: "read", input: { path: "hidden" } }),
    event(3, "tool_result", { tool: "read", result: { text: "hidden" } }),
    event(4, "checkpoint", { seq: 1, label: "hidden" }),
    event(5, "assistant", { text: "hidden", calls: 1 }),
    event(6, "assistant", { text: "hidden", entryId: "note" }),
    event(7, "assistant", { text: "See [Find me](https://example.test/hidden) today", entryId: "note" }),
    event(8, "user", { text: "hidden", resumeSeq: 1 }),
    event(9, "steer", { text: `${"早".repeat(150)}FIND ME，好的${"晚".repeat(150)}` }),
  ];
  const one = task("one", { events, text: "hidden" });
  const device = start(demos, {
    city,
    me,
    roles: ["coordinator"],
    services: {
      agent: adaptAgentView(async (call) => {
        if (call === "state") return { key: "ok" };
        if (call === "list") return { jobs: [one] };
        if (call === "get") return one;
        return {};
      }),
    },
  });
  try {
    await device.settle();
    device.serve("agent", undefined);
    device.online(false);
    const model = device.model<DemosModel>("demos");
    const { search } = model.commands;
    const state = model.sources.state.getSnapshot();
    const calls = device.calls.length;
    const { rows } = projectChat(state.libraryTasks[0], state.libraryTasks);
    const keys = rows.filter(({ turn }) => [1, 7, 9].includes(turn.seq)).map(({ key }) => key);
    expect(keys).toHaveLength(3);
    expect(search.effect).toBe("read");
    const first = await search.run({ query: " find me ", limit: 2 });
    expect(first).toEqual({
      ok: true,
      data: {
        items: [
          {
            key: keys[2],
            bot: "demos",
            botName: "Demos",
            sender: "user",
            at: 109,
            text: expect.stringMatching(/^…早{1,65}FIND ME，好的晚{1,65}…$/),
          },
          { key: keys[1], bot: "demos", botName: "Demos", sender: "assistant", at: 107, text: "See Find me today" },
        ],
        nextCursor: keys[1],
      },
    });
    if (!first.ok || !first.data.nextCursor) throw new Error("Missing next page");
    const last = {
      ok: true,
      data: {
        items: [{ key: keys[0], bot: "demos", botName: "Demos", sender: "user", at: 101, text: "Find me [a+b]." }],
        nextCursor: null,
      },
    };
    expect(await search.run({ query: "find me", cursor: first.data.nextCursor })).toEqual(last);
    expect(await search.run({ query: "[a+b]." })).toEqual(last);
    expect(await search.run({ query: "plan.pdf" })).toEqual({
      ok: true,
      data: { items: [{ key: keys[0], bot: "demos", botName: "Demos", sender: "user", at: 101, text: "plan.pdf" }], nextCursor: null },
    });
    expect(await search.run({ query: "receipt" })).toMatchObject({
      ok: true,
      data: { items: [{ key: keys[0], text: "receipt.pdf" }] },
    });
    expect(await search.run({ query: ".pdf" })).toMatchObject({ ok: true, data: { items: [{ key: keys[0] }] } });
    expect(await search.run({ query: "Selected-draft.md" })).toEqual(empty);
    expect(await search.run({ query: "hidden" })).toEqual(empty);
    expect(await search.run({ query: "  " })).toEqual(empty);
    expect(await search.run({ query: "find me", cursor: "missing" })).toEqual(empty);
    expect(model.sources.state.getSnapshot()).toBe(state);
    expect(device.calls).toHaveLength(calls);
  } finally {
    device.dispose();
  }
});

test("search respects the current city, account, coordinator access, private history and Bot visibility", async () => {
  const records: Record<string, ValueMap> = {
    mine: task("mine", { updatedAt: 200, events: [event(1, "user", { text: "Find me", inChat: true })] }),
    theirs: task("theirs", { owner: other }),
    shared: task("shared", { scope: "city", owner: city }),
    excluded: task("excluded", { events: [event(1, "user", { text: "Find me", inChat: false })] }),
    deleted: task("deleted", {}),
    retired: task("retired", { bot: "city-editor" }),
    another: task("another", { bot: "review", events: [event(1, "user", { text: "Find me", inChat: true })] }),
  };
  const device = start(demos, {
    city,
    me,
    roles: [],
    services: {
      agent: adaptAgentView(async (call, args) => {
        if (call === "state") return { key: "ok" };
        if (call === "list") {
          const who = String(args.owner ?? "");
          return { jobs: Object.values(records).filter((item) => item.owner === who) };
        }
        if (call === "get") return records[String(args.job)] ?? {};
        return {};
      }),
    },
  });
  try {
    const model = device.model<DemosModel>("demos");
    const { search, configure, saveBot, open, remove } = model.commands;
    const find = (bot?: string) => search.run({ query: "find", ...(bot ? { bot } : {}) });
    expect(await find()).toMatchObject({ ok: false, error: { code: "forbidden" } });
    device.as(me, ["coordinator"]);
    await device.settle();
    await open.run({ job: "deleted" });
    await remove.run({ job: "deleted" });
    await open.run({ job: "another" });
    await open.run({ job: "mine" });
    const mine = { key: "mine:user-1", bot: "demos", botName: "Demos", sender: "user", at: 101, text: "Find me" };
    const another = { ...mine, key: "another:user-1", bot: "review", botName: "Review" };
    const personal = { ok: true, data: { items: [mine], nextCursor: null } };
    expect(await find()).toEqual(personal);
    const { searchStatus } = model.sources;
    const beforeSave = searchStatus.getSnapshot().revision;
    expect((await saveBot.run({ id: "review", name: "Review" })).ok).toBe(true);
    expect(searchStatus.getSnapshot().revision).toBeGreaterThan(beforeSave);
    expect((await configure.run({ bot: "demos" })).ok).toBe(true);
    expect(await find("review")).toEqual({ ok: true, data: { items: [another], nextCursor: null } });
    expect(await find()).toEqual({ ok: true, data: { items: [another, mine], nextCursor: null } });
    expect(model.sources.state.getSnapshot().activeBot.id).toBe("demos");
    const beforeHide = searchStatus.getSnapshot().revision;
    expect((await configure.run({ hiddenBots: ["review"] })).ok).toBe(true);
    expect(searchStatus.getSnapshot().revision).toBeGreaterThan(beforeHide);
    expect(await find()).toEqual(personal);
    expect(await find("review")).toEqual(empty);
    expect((await configure.run({ hiddenBots: [] })).ok).toBe(true);
    expect((await saveBot.run({ id: "review", name: "Review", remove: true })).ok).toBe(true);
    expect(await find()).toEqual(personal);
    device.as(other, ["coordinator"]);
    await device.settle();
    expect(await find()).toMatchObject({ ok: true, data: { items: [{ key: "theirs:user-1" }] } });
    device.as(other, []);
    expect(await find()).toMatchObject({ ok: false, error: { code: "forbidden" } });
    device.as("", []);
    expect(await find()).toMatchObject({ ok: false, error: { code: "forbidden" } });
  } finally {
    device.dispose();
  }
});

test("search uses the selected personal chat, keeps visible older messages, and drops a request after account switch", async () => {
  const conversation = (job: string, updatedAt: number, inChat?: boolean) =>
    task(job, {
      updatedAt,
      events: [
        event(1, "user", { text: "Find me", ...(inChat !== undefined ? { inChat } : {}) }),
        event(2, "done", { verified: true, text: "Finished" }),
      ],
    });
  const records: Record<string, ValueMap> = {
    old: conversation("old", 10, undefined),
    new: conversation("new", 30, undefined),
    marked: task("marked", { updatedAt: 20 }),
  };
  const device = start(demos, {
    city,
    me,
    roles: ["coordinator"],
    services: {
      agent: adaptAgentView(async (call, args) => {
        if (call === "state") return { key: "ok" };
        if (call === "list") return { jobs: Object.values(records) };
        if (call === "get") return records[String(args.job)] ?? {};
        return {};
      }),
    },
  });
  try {
    await device.settle();
    const model = device.model<DemosModel>("demos");
    const { open, search } = model.commands;
    const find = () => search.run({ query: "find" });
    expect(await find()).toMatchObject({ ok: true, data: { items: [{ key: "marked:user-1" }, { key: "new:user-1" }] } });
    expect((await open.run({ job: "old" })).ok).toBe(true);
    expect(await find()).toMatchObject({ ok: true, data: { items: [{ key: "marked:user-1" }, { key: "old:user-1" }] } });
    const pending = find();
    device.as(other, ["coordinator"]);
    expect(await pending).toMatchObject({ ok: false, error: { code: "forbidden" } });
  } finally {
    device.dispose();
  }
});

function delayedHistory(count: number) {
  let release: () => void = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const jobs = Array.from({ length: count }, (_, i) => ({
    bot: "demos",
    state: "done",
    owner: me,
    job: String(i),
    role: "general",
    ask: "Ignored summary",
    steps: 1,
    tokens: 11,
    createdAt: 200 - i,
    updatedAt: 200 - i,
  }));
  const device = start(demos, {
    city,
    me,
    roles: ["coordinator"],
    services: {
      agent: adaptAgentView(async (call, args) => {
        if (call === "state") return { key: "ok" };
        if (call === "list") return { jobs };
        if (call === "get") {
          await pending;
          const job = String(args.job);
          return { ...jobs[Number(job)], text: "Reply", events: [event(1, "user", { text: `Needle ${job}`, inChat: true })] };
        }
        return { bots: [], passes: [], routines: [], memories: [] };
      }),
    },
  });
  const model = device.model<DemosModel>("demos");
  const search = () => model.commands.search.run({ query: "Needle" });
  return { device, model, release, search };
}

test("delayed history preloads top 4 chats with bounded concurrency 2 and hydrates older chats on open", async () => {
  const { device, model, release, search } = delayedHistory(16);
  try {
    await device.settle();
    await device.settle();
    expect(model.sources.state.getSnapshot().ready).toBe(true);
    expect(await search()).toEqual(empty);
    const { searchStatus } = model.sources;
    const initial = searchStatus.getSnapshot();
    expect(initial.syncing).toBe(true);
    expect(model.sources.state.getSnapshot().syncingHistory).toBe(true);
    const getCount = () => device.calls.filter(({ call }) => call === "view").length;
    expect(getCount()).toBeGreaterThan(0);
    expect(getCount()).toBeLessThanOrEqual(2);
    const changes: number[] = [];
    const stop = searchStatus.subscribe(() => changes.push(searchStatus.getSnapshot().revision));
    release();
    await device.settle();
    stop();
    expect(changes.at(-1)).toBeGreaterThan(initial.revision);
    expect(searchStatus.getSnapshot().syncing).toBe(false);
    expect(model.sources.state.getSnapshot().syncingHistory).toBe(false);
    const found = await search();
    expect(found.ok && found.data.items).toHaveLength(4);
    expect(getCount()).toBe(4);
    expect((await model.commands.open.run({ job: "15" })).ok).toBe(true);
    const afterOpen = await search();
    expect(afterOpen.ok && afterOpen.data.items).toHaveLength(5);
    expect(await device.ctx.data.read("demos/tasks")).toEqual([]);
  } finally {
    device.dispose();
  }
});

test("a late response cannot add messages after switching to a different account", async () => {
  const { device, model, release, search } = delayedHistory(1);
  try {
    await device.settle();
    expect(device.calls.some(({ call }) => call === "view")).toBe(true);
    device.as(other, ["coordinator"]);
    await device.settle();
    release();
    await device.settle();
    expect(model.sources.state.getSnapshot().libraryTasks).toEqual([]);
    expect(await search()).toEqual(empty);
  } finally {
    device.dispose();
  }
});

test("opening a cached summary returns promptly and a late detail cannot restore removed messages", async () => {
  const { device, model, release, search } = delayedHistory(1);
  try {
    await device.settle();
    const { open, remove } = model.commands;
    expect((await open.run({ job: "0" })).ok).toBe(true);
    expect((await remove.run({ job: "0" })).ok).toBe(true);
    release();
    await device.settle();
    expect(model.sources.state.getSnapshot().libraryTasks).toEqual([]);
    expect(await search()).toEqual(empty);
    expect(await device.ctx.data.read("demos/tasks")).toEqual([]);
    expect(await device.ctx.data.read("demos/deleted-tasks")).toEqual([]);
  } finally {
    device.dispose();
  }
});
