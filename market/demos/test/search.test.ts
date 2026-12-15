import { start } from "@pol/app-kit/testing";
import type { ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import { projectChat } from "../src/chat.ts";
import * as demos from "../src/index.ts";
import type { DemosModel } from "../src/model.ts";
import { HISTORY_VERSION } from "../src/storage.ts";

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
    bot: "pol",
    state: "done",
    ask: "Hidden summary",
    events: [event(1, "user", { text: "Find me", inChat: true })],
    ...extra,
  };
}

test("search returns small excerpts of visible messages with the same anchors as the chat, newest first and offline", async () => {
  const device = start(demos, { city, me, roles: [], offline: true, hangHost: true });
  try {
    const model = device.model<DemosModel>("demos");
    const { search } = model.commands;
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
    await device.ctx.data.write("demos/tasks", "one", task("one", { events, text: "hidden" }));
    device.as(me, ["coordinator"]);
    await device.settle();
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
            bot: "pol",
            botName: "Pol",
            sender: "user",
            at: 109,
            text: expect.stringMatching(/^…早{1,65}FIND ME，好的晚{1,65}…$/),
          },
          { key: keys[1], bot: "pol", botName: "Pol", sender: "assistant", at: 107, text: "See Find me today" },
        ],
        nextCursor: keys[1],
      },
    });
    if (!first.ok || !first.data.nextCursor) throw new Error("Missing next page");
    const last = {
      ok: true,
      data: { items: [{ key: keys[0], bot: "pol", botName: "Pol", sender: "user", at: 101, text: "Find me [a+b]." }], nextCursor: null },
    };
    expect(await search.run({ query: "find me", cursor: first.data.nextCursor })).toEqual(last);
    expect(await search.run({ query: "[a+b]." })).toEqual(last);
    expect(await search.run({ query: "plan.pdf" })).toEqual({
      ok: true,
      data: { items: [{ key: keys[0], bot: "pol", botName: "Pol", sender: "user", at: 101, text: "plan.pdf" }], nextCursor: null },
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
  const device = start(demos, { city, me, roles: [], offline: true });
  try {
    const { data } = device.ctx;
    const model = device.model<DemosModel>("demos");
    const { search, configure, saveBot } = model.commands;
    const tasks: Record<string, ValueMap> = {
      mine: { updatedAt: 200, events: [event(1, "user", { text: "Find me" })] },
      theirs: { owner: other },
      elsewhere: { cityDid: "did:zu:elsewhere" },
      shared: { scope: "city", owner: city },
      sharedByMe: { scope: "city" },
      unverified: { events: [event(1, "user", { text: "Find me" })] },
      excluded: { events: [event(1, "user", { text: "Find me", inChat: false })] },
      restricted: { tainted: true },
      deleted: {},
      summary: { summaryOnly: true },
      retired: { bot: "city-editor" },
      another: { bot: "review", events: [event(1, "user", { text: "Find me" })] },
    };
    for (const [key, value] of Object.entries(tasks)) await data.write("demos/tasks", key, task(key, value));
    await data.write("demos/deleted-tasks", "deleted", { job: "deleted", cityDid: city, historyVersion: HISTORY_VERSION });
    const find = (bot?: string) => search.run({ query: "find", ...(bot ? { bot } : {}) });
    expect(await find()).toMatchObject({ ok: false, error: { code: "forbidden" } });
    device.as(me, ["coordinator"]);
    const mine = { key: "mine:user-1-0", bot: "pol", botName: "Pol", sender: "user", at: 101, text: "Find me" };
    const another = { ...mine, key: "another:user-1-0", bot: "review", botName: "Review" };
    const personal = { ok: true, data: { items: [mine], nextCursor: null } };
    expect(await find()).toEqual(personal);
    expect((await saveBot.run({ id: "review", name: "Review" })).ok).toBe(true);
    expect((await configure.run({ bot: "pol" })).ok).toBe(true);
    expect(await find("review")).toEqual({ ok: true, data: { items: [another], nextCursor: null } });
    expect(await find()).toEqual({ ok: true, data: { items: [another, mine], nextCursor: null } });
    expect(model.sources.state.getSnapshot().activeBot.id).toBe("pol");
    expect((await configure.run({ hiddenBots: ["review"] })).ok).toBe(true);
    expect(await find()).toEqual(personal);
    expect(await find("review")).toEqual(empty);
    expect((await configure.run({ hiddenBots: [] })).ok).toBe(true);
    expect((await saveBot.run({ id: "review", name: "Review", remove: true })).ok).toBe(true);
    expect(await find()).toEqual(personal);
    device.as(other, ["coordinator"]);
    expect(await find()).toMatchObject({ ok: true, data: { items: [{ key: "theirs:user-1-0" }] } });
    device.as(other, []);
    expect(await find()).toMatchObject({ ok: false, error: { code: "forbidden" } });
    device.as("", []);
    expect(await find()).toMatchObject({ ok: false, error: { code: "forbidden" } });
  } finally {
    device.dispose();
  }
});

test("search uses the selected personal chat, keeps visible older messages, and drops a request after account switch", async () => {
  const device = start(demos, { city, me, roles: [], offline: true });
  try {
    const model = device.model<DemosModel>("demos");
    const { data } = device.ctx;
    const { open, search } = model.commands;
    const conversation = (job: string, updatedAt: number) =>
      task(job, { updatedAt, events: [event(1, "user", { text: "Find me" }), event(2, "done", { verified: true, text: "Finished" })] });
    await data.write("demos/tasks", "old", conversation("old", 10));
    await data.write("demos/tasks", "new", conversation("new", 30));
    await data.write("demos/tasks", "marked", task("marked", { updatedAt: 20 }));
    device.as(me, ["coordinator"]);
    const find = () => search.run({ query: "find" });
    expect(await find()).toMatchObject({ ok: true, data: { items: [{ key: "marked:user-1-0" }, { key: "new:user-1-0" }] } });
    expect((await open.run({ job: "old" })).ok).toBe(true);
    expect(await find()).toMatchObject({ ok: true, data: { items: [{ key: "marked:user-1-0" }, { key: "old:user-1-0" }] } });
    const pending = find();
    device.as(other, ["coordinator"]);
    expect(await pending).toMatchObject({ ok: false, error: { code: "forbidden" } });
  } finally {
    device.dispose();
  }
});
