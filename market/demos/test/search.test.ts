import { start } from "@pol/app-kit/testing";
import type { DemosThreadOrigin } from "@pol/contract/svc/demos";
import type { ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import { projectChat } from "../src/chat.ts";
import * as demos from "../src/index.ts";
import type { DemosModel } from "../src/model.ts";
import type { RemoteThreadSnapshot, WireMessageLike } from "../src/remote.ts";
import { makeWireMessage } from "./test-entries.ts";

const city = "did:zu:city";
const me = "did:zu:reader";
const other = "did:zu:other";
const empty = { ok: true, data: { items: [], nextCursor: null } };

function threadSnapshot(
  threadId: string,
  opts: {
    readonly ownerDid?: string;
    readonly botId?: string;
    readonly updatedAt?: number;
    readonly createdAt?: number;
    readonly origin?: DemosThreadOrigin;
    readonly messages?: readonly WireMessageLike[];
  } = {},
): RemoteThreadSnapshot {
  const messages = opts.messages ?? [
    makeWireMessage({ threadId, seq: 1, role: "user", at: 101, blocks: [{ kind: "text", text: "Find me" }] }),
  ];
  const cursor = Number(messages.at(-1)?.eventSeq ?? messages.at(-1)?.seq ?? 0);
  return {
    thread: {
      threadId,
      ownerDid: opts.ownerDid ?? me,
      botId: opts.botId ?? "demos",
      title: "Hidden summary",
      state: "idle",
      tokens: 10,
      artifactCount: 0,
      ...(opts.origin ? { origin: opts.origin } : {}),
      createdAt: opts.createdAt ?? 100,
      updatedAt: opts.updatedAt ?? 100,
    },
    messages,
    cursor,
    hasMoreBefore: false,
    queued: [],
  };
}

test("search returns small excerpts of visible messages with the same anchors as the chat, newest first and offline", async () => {
  const messages: WireMessageLike[] = [
    makeWireMessage({
      threadId: "one",
      seq: 1,
      role: "user",
      at: 101,
      blocks: [
        { kind: "text", text: "[Standing instructions: hidden]\n\nFind me [a+b]." },
        { kind: "file", name: "hidden/plan.pdf", mime: "application/pdf", sizeBytes: 10 },
        { kind: "file", name: "hidden\\receipt.pdf", mime: "application/pdf", sizeBytes: 10 },
        { kind: "file", name: "local-hidden.json", mime: "application/json", sizeBytes: 10 },
        { kind: "file", name: "Selected-draft.md", mime: "text/markdown", sizeBytes: 10 },
      ],
    }),
    makeWireMessage({
      threadId: "one",
      seq: 2,
      role: "bot",
      at: 102,
      blocks: [{ kind: "tool", callId: "c1", tool: "read", summary: "hidden", detail: "hidden", status: "done" }],
    }),
    makeWireMessage({
      threadId: "one",
      seq: 5,
      role: "bot",
      at: 105,
      blocks: [{ kind: "thinking", text: "hidden" }],
    }),
    makeWireMessage({
      threadId: "one",
      seq: 7,
      eventSeq: 6,
      role: "bot",
      at: 106,
      blocks: [{ kind: "text", text: "hidden" }],
    }),
    makeWireMessage({
      threadId: "one",
      seq: 7,
      eventSeq: 7,
      role: "bot",
      at: 107,
      blocks: [{ kind: "text", text: "See [Find me](https://example.test/hidden) today" }],
    }),
    makeWireMessage({
      threadId: "one",
      seq: 8,
      role: "user",
      at: 108,
      blocks: [{ kind: "text", text: "/resume 1" }],
    }),
    makeWireMessage({
      threadId: "one",
      seq: 9,
      role: "user",
      at: 109,
      blocks: [{ kind: "text", text: `${"早".repeat(150)}FIND ME，好的${"晚".repeat(150)}` }],
    }),
  ];
  const one = threadSnapshot("one", { messages });
  const device = start(demos, {
    city,
    me,
    roles: ["coordinator"],
    services: {
      demos: async (call): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok" };
        if (call === "threads-list") return { threads: [one.thread] } as unknown as ValueMap;
        if (call === "threads-get") return one as unknown as ValueMap;
        if (call === "bots-list") return { bots: [] };
        if (call === "routines-list") return { routines: [] };
        if (call === "memory-list") return { memories: [] };
        return {};
      },
    },
  });
  try {
    await device.settle();
    device.serve("demos", undefined);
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
  const records: Record<string, RemoteThreadSnapshot> = {
    mine: threadSnapshot("mine", { updatedAt: 200 }),
    theirs: threadSnapshot("theirs", { ownerDid: other }),
    shared: threadSnapshot("shared", { ownerDid: city }),
    excluded: threadSnapshot("excluded", { origin: { kind: "routine", routineId: "rt_bg", verified: true } }),
    deleted: threadSnapshot("deleted"),
    retired: threadSnapshot("retired", { botId: "city-editor" }),
    another: threadSnapshot("another", { botId: "review" }),
  };
  const device = start(demos, {
    city,
    me,
    now: 100,
    roles: [],
    services: {
      demos: async (call, args): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok" };
        if (call === "threads-list") {
          const who = String(args.owner ?? "");
          return {
            threads: Object.values(records)
              .map((r) => r.thread)
              .filter((t) => t.ownerDid === who),
          } as unknown as ValueMap;
        }
        if (call === "threads-get") return (records[String(args.threadId)] ?? {}) as unknown as ValueMap;
        if (call === "bots-list") return { bots: [] };
        if (call === "routines-list") return { routines: [] };
        if (call === "memory-list") return { memories: [] };
        return {};
      },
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
  const conversation = (threadId: string, updatedAt: number, background: boolean) =>
    threadSnapshot(threadId, {
      updatedAt,
      ...(background ? { origin: { kind: "routine", verified: true } } : {}),
      messages: [
        makeWireMessage({ threadId, seq: 1, role: "user", at: 101, blocks: [{ kind: "text", text: "Find me" }] }),
        makeWireMessage({ threadId, seq: 2, role: "bot", at: 102, blocks: [{ kind: "text", text: "Finished" }] }),
      ],
    });
  const records: Record<string, RemoteThreadSnapshot> = {
    old: conversation("old", 10, true),
    new: conversation("new", 30, true),
    marked: threadSnapshot("marked", { updatedAt: 20 }),
  };
  const device = start(demos, {
    city,
    me,
    roles: ["coordinator"],
    services: {
      demos: async (call, args): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok" };
        if (call === "threads-list") return { threads: Object.values(records).map((r) => r.thread) } as unknown as ValueMap;
        if (call === "threads-get") return (records[String(args.threadId)] ?? {}) as unknown as ValueMap;
        if (call === "bots-list") return { bots: [] };
        if (call === "routines-list") return { routines: [] };
        if (call === "memory-list") return { memories: [] };
        return {};
      },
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
  const threads = Array.from({ length: count }, (_, i) => ({
    threadId: String(i),
    botId: "demos",
    ownerDid: me,
    title: "Ignored summary",
    state: "idle" as const,
    tokens: 11,
    artifactCount: 0,
    createdAt: 200 - i,
    updatedAt: 200 - i,
  }));
  const device = start(demos, {
    city,
    me,
    roles: ["coordinator"],
    services: {
      demos: async (call, args): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok" };
        if (call === "threads-list") return { threads } as unknown as ValueMap;
        if (call === "threads-get") {
          await pending;
          const id = String(args.threadId);
          const summary = threads[Number(id)];
          return {
            thread: summary,
            messages: [
              makeWireMessage({ threadId: id, seq: 1, role: "user", at: 101, blocks: [{ kind: "text", text: `Needle ${id}` }] }),
              makeWireMessage({ threadId: id, seq: 2, role: "bot", at: 102, blocks: [{ kind: "text", text: "Reply" }] }),
            ],
            cursor: 2,
            hasMoreBefore: false,
            queued: [],
          } as unknown as ValueMap;
        }
        if (call === "bots-list") return { bots: [] };
        if (call === "routines-list") return { routines: [] };
        if (call === "memory-list") return { memories: [] };
        return {};
      },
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
    const getCount = () => device.calls.filter(({ call }) => call === "threads-get").length;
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
    expect(device.calls.some(({ call }) => call === "threads-get")).toBe(true);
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
