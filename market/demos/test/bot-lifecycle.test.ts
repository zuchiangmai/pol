import { hashCommandInput } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import type { ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import * as demos from "../src/index.ts";
import { libraryKey } from "../src/library.ts";
import type { DemosModel } from "../src/model.ts";
import { personalBotKey } from "../src/roster-sync.ts";
import type { DemosCtx } from "../src/studio.ts";
import { seedContent } from "./legacy-bot.ts";
import { makeWireMessage } from "./test-entries.ts";

const me = "did:zu:writer";
const other = "did:zu:editor";
const city = "did:zu:city";
const profile = {
  id: "city-reading",
  name: "Reading",
  role: "general",
  icon: "scrolls:teal",
  plugins: ["archive"],
  prompt: "Collect articles.",
} as const;

async function setup() {
  const dev = start(demos, { me, city, roles: ["coordinator"], offline: true });
  dev.office("coordinator", [me, other]);
  await dev.settle();
  const model = dev.model<DemosModel>("demos");
  await model.commands.bots.run({});
  const snapshot = () => model.sources.state.getSnapshot();
  const save = model.commands.saveBot.run;
  return { dev, snapshot, save, model };
}

test("a coordinator can remove and recover a custom Bot offline with its original ID and instructions", async () => {
  const { dev, snapshot, save } = await setup();
  expect((await save({ ...profile, plugins: [...profile.plugins] })).ok).toBe(true);
  await dev.settle();
  expect(snapshot().bots).toContainEqual(expect.objectContaining(profile));
  dev.tick(10);
  expect((await save({ id: profile.id, name: profile.name, remove: true })).ok).toBe(true);
  await dev.settle();
  expect(snapshot().bots.some((bot) => bot.id === profile.id)).toBe(false);
  expect(snapshot().deletedBots).toContainEqual(expect.objectContaining(profile));
  expect(snapshot().activeBot.id).not.toBe(profile.id);
  dev.tick(10);
  expect((await save({ id: profile.id, name: profile.name, restore: true })).ok).toBe(true);
  await dev.settle();
  expect(snapshot().bots).toContainEqual(expect.objectContaining(profile));
  expect(snapshot().deletedBots).toEqual([]);
  dev.dispose();
});

test("legacy shared profiles stay hidden and removing the built-in Bot is private to this account", async () => {
  const { dev, snapshot, save } = await setup();
  dev.seed(other, { type: "demos/bot", key: profile.id, to: city, body: { ...profile, plugins: [...profile.plugins] } });
  await dev.settle();
  const records = dev.records("demos/bot");
  expect(snapshot().bots.map((bot) => bot.id)).toEqual(["demos"]);
  for (const { id, name } of [{ id: "demos", name: "Demos" }]) {
    expect((await save({ id, name, remove: true })).ok).toBe(false);
    expect((await save({ id, name, remove: true, deviceOnly: true })).ok).toBe(true);
    expect(snapshot().bots.some((bot) => bot.id === id)).toBe(false);
  }
  expect(snapshot().deletedBots.map((bot) => bot.id)).toEqual(["demos"]);
  dev.as(other, ["coordinator"]);
  await dev.settle();
  expect(snapshot().deletedBots).toEqual([]);
  expect(snapshot().bots.some((bot) => bot.id === "demos")).toBe(true);
  dev.as(me, ["coordinator"]);
  await dev.settle();
  expect(snapshot().deletedBots.map((bot) => bot.id)).toEqual(["demos"]);
  expect((await save({ id: "demos", name: "Demos", restore: true, deviceOnly: true })).ok).toBe(true);
  expect(snapshot().bots.some((bot) => bot.id === "demos")).toBe(true);
  expect(dev.records("demos/bot")).toEqual(records);
  dev.dispose();
});

test("a local deletion survives device reload and restoration returns to the same conversation", async () => {
  const { dev, save } = await setup();
  const bot = { id: "demos", name: "Demos", deviceOnly: true };
  expect(await save({ ...bot, remove: true, dryRun: true })).toMatchObject({ ok: true, data: { dryRun: true } });
  expect(await dev.ctx.data.read("demos/bots")).toEqual([]);
  expect((await save({ ...bot, remove: true })).ok).toBe(true);
  const saved = await dev.ctx.data.read("demos/bots");
  dev.dispose();
  const reloaded = start(
    {
      ...demos,
      apply(ctx: DemosCtx) {
        for (const row of saved) void ctx.data.write("demos/bots", row.key, row.value);
        demos.apply(ctx);
      },
    },
    {
      me,
      city,
      roles: ["coordinator"],
      services: {
        demos: async (call, args): Promise<ValueMap> => {
          if (call === "settings-get") return { key: "ok" };
          if (call === "threads-list") {
            return {
              threads: [
                {
                  threadId: "reading-job",
                  ownerDid: me,
                  botId: bot.id,
                  title: "Create a reading list.",
                  state: "idle",
                  tokens: 10,
                  artifactCount: 0,
                  createdAt: 1,
                  updatedAt: 1,
                },
              ],
            };
          }
          if (call === "threads-get" && args.threadId === "reading-job") {
            return {
              thread: {
                threadId: "reading-job",
                ownerDid: me,
                botId: bot.id,
                title: "Create a reading list.",
                state: "idle",
                tokens: 10,
                artifactCount: 0,
                createdAt: 1,
                updatedAt: 2,
              },
              messages: [
                makeWireMessage({
                  threadId: "reading-job",
                  seq: 1,
                  role: "user",
                  at: 1,
                  blocks: [{ kind: "text", text: "Create a reading list." }],
                }),
                makeWireMessage({
                  threadId: "reading-job",
                  seq: 2,
                  role: "bot",
                  at: 2,
                  blocks: [{ kind: "text", text: "Here is the list." }],
                }),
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
    },
  );
  await reloaded.settle();
  const model = reloaded.model<DemosModel>("demos");
  const { bots, saveBot, configure } = model.commands;
  expect(await bots.run({ deleted: true })).toMatchObject({ ok: true, data: { total: 1, bots: [{ id: bot.id }] } });
  expect((await configure.run({ bot: bot.id })).ok).toBe(false);
  expect((await saveBot.run({ ...bot, restore: true })).ok).toBe(true);
  expect((await configure.run({ bot: bot.id })).ok).toBe(true);
  await reloaded.settle();
  expect(model.sources.state.getSnapshot().active?.text).toBe("Here is the list.");
  expect(await reloaded.ctx.data.read("demos/bots")).toEqual([]);
  reloaded.dispose();
});

test("independent devices create distinct identities for the same Bot name before syncing", async () => {
  const first = await setup();
  const second = await setup();
  try {
    const a = await first.save({ name: "Reader" });
    const b = await second.save({ name: "Reader" });
    if (!a.ok || !b.ok) throw new Error("Could not create the two Bots");
    expect(a.data.bot.id).not.toBe(b.data.bot.id);
    expect(a.data.bot.id).toMatch(/^self-[a-z0-9-]{1,59}$/);
    const renamed = await first.save({ id: a.data.bot.id, name: "Researcher" });
    expect(renamed).toMatchObject({ ok: true, data: { bot: { id: a.data.bot.id } } });
  } finally {
    first.dev.dispose();
    second.dev.dispose();
  }
});

test("same-name creation never overwrites a deleted Bot or inherits its history", async () => {
  const { dev, snapshot, save } = await setup();
  const name = "A".repeat(80);
  const first = await save({ name });
  if (!first.ok) throw new Error(first.error.messageKey);
  await dev.settle();
  const id = first.data.bot.id;
  expect(id.length).toBeGreaterThan(48);
  dev.tick(10);
  expect((await save({ id, name, remove: true })).ok).toBe(true);
  await dev.settle();
  dev.tick(10);
  const second = await save({ name });
  expect(second.ok && second.data.bot.id !== id).toBe(true);
  await dev.settle();
  expect(snapshot().deletedBots.map((bot) => bot.id)).toEqual([id]);
  expect((await save({ id, name })).ok).toBe(false);
  expect((await save({ id, name, restore: true })).ok).toBe(true);
  await dev.settle();
  expect(snapshot().bots.filter((bot) => bot.name === name)).toHaveLength(2);
  dev.dispose();
});

test("deleting a Bot never leaves an enabled routine or resumes a paused one", async () => {
  const { dev, snapshot, save, model } = await setup();
  const bot = { id: "demos", name: "Demos", deviceOnly: true };
  const routine = { bot: bot.id, id: "reading", name: "Reading", prompt: "Prepare a reading list", schedule: "daily:08:00" };
  expect((await model.commands.saveRoutine.run({ ...routine, enabled: true })).ok).toBe(true);
  expect((await save({ ...bot, remove: true })).ok).toBe(false);
  expect((await model.commands.saveRoutine.run({ ...routine, enabled: false })).ok).toBe(true);
  expect((await save({ ...bot, remove: true })).ok).toBe(true);
  expect((await save({ ...bot, restore: true })).ok).toBe(true);
  expect(snapshot().routines.map((r) => r.enabled)).toEqual([false]);
  dev.dispose();
});

test("disconnecting Archive or Post and removing the Bot also check for rules enabled on another device", async () => {
  const dev = start(demos, { me, city, roles: ["coordinator"] });
  const schedule = "draft-event:0:zh-Hans:-:1";
  const rule = {
    id: "rt_a",
    name: "Drafts",
    prompt: "*",
    botId: "demos",
    ownerDid: me,
    schedule,
    createdAt: 1,
    updatedAt: 1,
    enabled: false,
  };
  dev.serve("demos", async (call): Promise<ValueMap> => {
    if (call === "settings-get") return { key: "ok" };
    if (call === "routines-list") return { routines: [{ ...rule }] };
    if (call === "threads-list") return { threads: [] };
    if (call === "bots-list") return { bots: [] };
    if (call === "memory-list") return { memories: [] };
    return {};
  });
  await dev.settle();
  const model = dev.model<DemosModel>("demos");
  const { saveBot, configure } = model.commands;
  rule.enabled = true;
  expect((await configure.run({ disabledPlugins: ["archive"] })).ok).toBe(false);
  expect((await configure.run({ disabledPlugins: ["post"] })).ok).toBe(false);
  expect((await saveBot.run({ id: "demos", name: "Demos", plugins: ["archive"] })).ok).toBe(false);
  expect((await saveBot.run({ id: "demos", name: "Demos", remove: true, deviceOnly: true })).ok).toBe(false);
  rule.enabled = false;
  expect((await configure.run({ disabledPlugins: ["post"] })).ok).toBe(true);
  dev.dispose();
});

test.each(["running", "queued", "waiting_approval"])("a Bot with %s work cannot be removed", async (state) => {
  const wireState = state === "waiting_approval" ? "waiting_input" : state;
  const dev = start(demos, {
    me,
    city,
    roles: ["coordinator"],
    services: {
      demos: async (call): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok" };
        if (call === "threads-list") {
          return {
            threads: [
              {
                threadId: "draft",
                ownerDid: me,
                botId: "content",
                title: "Draft a note",
                state: wireState,
                tokens: 0,
                artifactCount: 0,
                createdAt: 1,
                updatedAt: 1,
              },
            ],
          };
        }
        if (call === "bots-list") return { bots: [] };
        if (call === "routines-list") return { routines: [] };
        if (call === "memory-list") return { memories: [] };
        return {};
      },
    },
  });
  const model = dev.model<DemosModel>("demos");
  await seedContent(dev);
  await dev.settle();
  expect((await model.commands.saveBot.run({ id: "content", name: "Content", remove: true })).ok).toBe(false);
  expect(model.sources.state.getSnapshot().deletedBots).toEqual([]);
  dev.dispose();
});

test("stale requests never start a job for a deleted Bot or silently fall back to another Bot", async () => {
  const dev = start(demos, { me, city, roles: ["coordinator"] });
  const starts: string[] = [];
  dev.serve("demos", async (call, input): Promise<ValueMap> => {
    if (call === "settings-get") return { key: "ok" };
    if (call === "threads-send") {
      starts.push(String(input.bot));
      throw new Error("Unexpected dispatch");
    }
    if (call === "threads-list") return { threads: [] };
    if (call === "bots-list") return { bots: [] };
    if (call === "routines-list") return { routines: [] };
    if (call === "memory-list") return { memories: [] };
    return {};
  });
  try {
    await dev.settle();
    const model = dev.model<DemosModel>("demos");
    await seedContent(dev);
    await dev.settle();
    const { saveBot, dispatch } = model.commands;
    expect((await saveBot.run({ id: "content", name: "Content", remove: true })).ok).toBe(true);
    expect((await dispatch.run({ bot: "content", ask: "Draft a note." })).ok).toBe(false);
    expect((await saveBot.run({ id: "demos", name: "Demos", deviceOnly: true, remove: true })).ok).toBe(true);
    expect(model.sources.state.getSnapshot().bots).toEqual([]);
    expect((await dispatch.run({ ask: "Draft a note." })).ok).toBe(false);
    expect(starts).toEqual([]);
  } finally {
    dev.dispose();
  }
});

test("a new city has one general assistant and a blank SOUL, with no specialist command", async () => {
  const { dev, snapshot, save, model } = await setup();
  try {
    expect(snapshot().bots.map(({ id, role, prompt }) => ({ id, role, prompt }))).toEqual([{ id: "demos", role: "general", prompt: "" }]);
    expect(Object.keys(model.commands)).not.toContain("roles");
    expect(await save({ name: "Reader", prompt: "Only use verified sources." })).toMatchObject({
      ok: true,
      data: { bot: { role: "general", prompt: "Only use verified sources." } },
    });
  } finally {
    dev.dispose();
  }
});

test("legacy public Bots cannot replace a private Bot with a matching identifier", async () => {
  const { dev, snapshot, save } = await setup();
  await save({ id: profile.id, name: "Private reader", prompt: "Keep private" });
  try {
    dev.seed(other, { type: "demos/bot", key: profile.id, to: city, body: { ...profile, role: "curator", plugins: [...profile.plugins] } });
    await dev.settle();
    expect(snapshot().bots).toContainEqual(
      expect.objectContaining({ id: profile.id, name: "Private reader", prompt: "Keep private", plugins: [] }),
    );
    expect(dev.records("demos/bot")).toHaveLength(1);
  } finally {
    dev.dispose();
  }
});

test("a never-used Bot and preferences reload for this account only, with no shared writes", async () => {
  const { dev, model, snapshot, save } = await setup();
  await save({ ...profile, plugins: [...profile.plugins] });
  await model.commands.configure.run({ pinnedBots: [profile.id], disabledPlugins: ["post"], webEnabled: false });
  expect(dev.records("demos/bot")).toEqual([]);
  dev.as(other, ["coordinator"]);
  expect(snapshot().bots.some((bot) => bot.id === profile.id)).toBe(false);
  await dev.settle();
  expect(snapshot()).toMatchObject({ webEnabled: true, disabledPlugins: [], pinnedBots: ["demos"] });
  await save({ id: profile.id, name: "Someone else" });
  dev.as(me, ["coordinator"]);
  await dev.settle();
  expect(snapshot().bots).toContainEqual(expect.objectContaining(profile));
  expect(snapshot()).toMatchObject({ webEnabled: false, disabledPlugins: ["post"], pinnedBots: [profile.id] });
  const rows = await dev.ctx.data.read("demos/bots");
  dev.dispose();
  const fresh = start(
    {
      ...demos,
      apply(ctx: DemosCtx) {
        for (const row of rows) void ctx.data.write("demos/bots", row.key, row.value);
        demos.apply(ctx);
      },
    },
    { me, city, roles: ["coordinator"], offline: true },
  );
  const next = fresh.model<DemosModel>("demos");
  expect((await next.commands.configure.run({ bot: profile.id })).ok).toBe(true);
  expect(next.sources.state.getSnapshot().activeBot).toMatchObject(profile);
  expect(next.sources.state.getSnapshot().tasks).toEqual([]);
  fresh.dispose();
});

test("revoking coordinator status invalidates cached write results and hides all personal details", async () => {
  const { dev, model, snapshot } = await setup();
  try {
    const request = { name: "Quiet reader", prompt: "Private instructions" };
    const env = { idempotencyKey: "same-write" };
    expect(await model.commands.saveBot.run(request, env)).toMatchObject({ ok: true });
    dev.office("coordinator", [other]);
    dev.as(me, []);
    expect(snapshot().bots).toEqual([]);
    expect(await model.commands.saveBot.run(request, env)).toMatchObject({ ok: false, error: { code: "forbidden" } });
    dev.as(other, ["coordinator"]);
    await dev.settle();
    expect(snapshot().bots.map((b) => b.id)).toEqual(["demos"]);
    expect(await model.commands.saveBot.run({ name: "Other reader" }, env)).toMatchObject({
      ok: true,
      data: { bot: { name: "Other reader" } },
    });
  } finally {
    dev.dispose();
  }
});

test("legacy device personalBotKey(pol), sidebar prefs, stars, short-texts, and roster prefs migrate losslessly to demos with zero Projects state", async () => {
  const legacyBotKey = personalBotKey(city, me, "pol");
  const demosBotKey = personalBotKey(city, me, "demos");
  const legacyShortKey = `short-texts.${hashCommandInput({ cityDid: city, me, bot: "pol" })}`;
  const demosShortKey = `short-texts.${hashCommandInput({ cityDid: city, me, bot: "demos" })}`;
  const prefs = `prefs.${hashCommandInput({ cityDid: city, me })}`;
  const rosterPrefs = `roster.${prefs}`;
  const approvals = `approvals.${hashCommandInput({ cityDid: city, me })}`;
  const legacyLib = libraryKey(city, me, "pol");
  const demosLib = libraryKey(city, me, "demos");

  const dev = start(
    {
      ...demos,
      apply(ctx: DemosCtx) {
        void ctx.data.write("demos/bots", legacyBotKey, {
          kind: "personal",
          cityDid: city,
          me,
          id: "pol",
          name: "Pol",
          icon: "tholos:emerald",
          role: "general",
          prompt: "Keep answers brief.",
          plugins: ["events"],
          preferredApps: ["events"],
          removed: false,
          updatedAt: 50,
        });
        void ctx.data.write("demos/bots", legacyShortKey, { bot: "pol" });
        void ctx.data.write("demos/connectors", prefs, {
          webEnabled: false,
          disabledPlugins: ["archive"],
          pinnedBots: ["pol"],
          hiddenBots: [],
          unreadBots: ["pol"],
          botOrder: ["pol"],
        });
        void ctx.data.write("demos/connectors", rosterPrefs, {
          main: "pol",
          groups: { pol: "Primary" },
        });
        void ctx.data.write("demos/connectors", legacyLib, { items: ["star-1"] });
        void ctx.data.write("demos/connectors", approvals, {
          items: [
            {
              id: "grant-1",
              kind: "app",
              target: "events",
              fingerprint: "fp-events",
              scope: "assistant",
              botId: "pol",
              createdAt: 55,
            },
          ],
        });
        demos.apply(ctx);
      },
    },
    {
      me,
      city,
      roles: ["coordinator"],
      services: {
        demos: async (method, args): Promise<ValueMap> => {
          if (method === "settings-get") {
            return {
              key: "ok",
              shortTexts: true,
              rosterRevision: "r1",
              rosterState: JSON.stringify({ main: "pol", groups: { pol: "Primary" }, bots: [] }),
            };
          }
          if (method === "settings-save") {
            return {
              key: "ok",
              rosterRevision: "r2",
              rosterState: String(args.rosterState ?? ""),
              conflict: false,
            };
          }
          if (method === "threads-list") return { threads: [] };
          if (method === "bots-list") return { bots: [] };
          if (method === "routines-list") return { routines: [] };
          if (method === "memory-list") return { memories: [] };
          return {};
        },
      },
    },
  );

  try {
    await dev.settle();
    const model = dev.model<DemosModel>("demos");
    await model.commands.bots.run({});
    await dev.settle();

    const snap = model.sources.state.getSnapshot();
    expect(snap.activeBot).toMatchObject({
      id: "demos",
      name: "Demos",
      prompt: "Keep answers brief.",
      plugins: ["events"],
      replyMode: "messages",
    });
    expect(snap.bots.map((b) => b.id)).toEqual(["demos"]);
    expect(snap.mainBot).toBe("demos");
    expect(snap.botGroups).toEqual({ demos: "Primary" });
    expect(snap.pinnedBots).toEqual(["demos"]);
    expect(snap.unreadBots).toEqual(["demos"]);
    expect(snap.botOrder).toEqual(["demos"]);
    expect(snap.starredItems).toEqual(["star-1"]);
    expect("projects" in snap).toBe(false);
    expect("activeProjectId" in snap).toBe(false);
    expect(Object.keys(model.commands).some((cmd) => /project|study|learn/i.test(cmd))).toBe(false);

    const botRows = await dev.ctx.data.read("demos/bots");
    expect(botRows.some((r) => r.key === legacyBotKey)).toBe(false);
    expect(botRows.find((r) => r.key === demosBotKey)?.value).toMatchObject({ id: "demos", name: "Demos", prompt: "Keep answers brief." });
    expect(botRows.some((r) => r.key === legacyShortKey)).toBe(false);
    expect(botRows.find((r) => r.key === demosShortKey)?.value).toEqual({ bot: "demos" });

    const connectorRows = await dev.ctx.data.read("demos/connectors");
    expect(connectorRows.some((r) => r.key === legacyLib)).toBe(false);
    expect(connectorRows.find((r) => r.key === demosLib)?.value).toEqual({ items: ["star-1"] });
    expect(connectorRows.find((r) => r.key === approvals)?.value).toMatchObject({ items: [{ botId: "demos" }] });
  } finally {
    dev.dispose();
  }
});
