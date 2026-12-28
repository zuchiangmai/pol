import { type FakeService, start } from "@pol/app-kit/testing";
import { expect, onTestFinished, test, vi } from "vitest";
import * as demos from "../src/index.ts";
import { type DemosModel, resolveBotConnectedPlugins } from "../src/model.ts";

const city = "did:zu:city";
const me = "did:zu:writer";
const other = "did:zu:editor";

function host(shortTexts = false) {
  let revision = "";
  let state = "";
  const writes: string[] = [];
  const call: FakeService = async (method, input) => {
    if (method === "settings-get") {
      return {
        key: "ok",
        ...(shortTexts ? { shortTexts: true } : {}),
        rosterRevision: revision,
        rosterState: state,
      };
    }
    if (method === "settings-save") {
      if (input.rosterBase !== revision) return { key: "ok", rosterRevision: revision, rosterState: state, conflict: true };
      state = String(input.rosterState ?? "");
      writes.push(state);
      revision = writes.length.toString(16).padStart(32, "0");
      return { key: "ok", rosterRevision: revision, rosterState: state, conflict: false };
    }
    if (method === "threads-list") return { threads: [] };
    if (method === "threads-send") return { threadId: "t1", state: "idle" };
    if (method === "threads-get") {
      return {
        thread: {
          threadId: String(input.threadId ?? "t1"),
          botId: "demos",
          ownerDid: me,
          title: "What changed?",
          state: "idle",
          tokens: 1,
          artifactCount: 0,
          createdAt: 1,
          updatedAt: 1,
        },
        messages: [],
        cursor: 0,
        hasMoreBefore: false,
        queued: [],
      };
    }
    if (method === "bots-list") return { bots: [] };
    if (method === "routines-list") return { routines: [] };
    if (method === "memory-list") return { memories: [] };
    return {};
  };
  return { call, writes, last: () => state };
}

async function session(call: FakeService) {
  const device = start(demos, { city, me, roles: ["coordinator"], services: { demos: call } });
  onTestFinished(() => device.dispose());
  await device.settle();
  const model = device.model<DemosModel>("demos");
  await model.commands.bots.run({});
  return { device, commands: model.commands, view: () => model.sources.state.getSnapshot() };
}

test("short texts stay on this device, with this account and Bot, without writing the roster", async () => {
  const server = host(true);
  const a = await session(server.call);
  await vi.waitFor(() => expect(a.view().activeBot.replyMode).toBe("chat"));
  const profile = { id: "demos", name: "Demos", replyMode: "messages" } as const;
  const writes = server.writes.length;
  const before = a.device.calls.length;
  expect(await a.commands.saveBot.run({ ...profile, dryRun: true })).toMatchObject({ ok: true, data: { bot: profile, dryRun: true } });
  expect(a.view().activeBot.replyMode).toBe("chat");
  expect(await a.commands.saveBot.run(profile)).toMatchObject({ ok: true, data: { bot: profile } });
  await a.device.settle();
  expect(a.view().activeBot).toMatchObject(profile);
  expect(a.device.calls.slice(before).map((item) => item.call)).toEqual([]);
  expect(server.writes).toHaveLength(writes);
  expect(await a.commands.saveBot.run({ id: "demos", name: "Reader" })).toMatchObject({ ok: true });
  await vi.waitFor(() => expect(server.last()).toContain("Reader"));
  expect(server.last()).not.toMatch(/replyMode|shortTexts/);
  expect(a.view().activeBot.replyMode).toBe("messages");
  const b = await session(server.call);
  await vi.waitFor(() => expect(b.view().activeBot.name).toBe("Reader"));
  expect(b.view().activeBot.replyMode).toBe("chat");
  expect(await a.commands.saveBot.run({ id: "helper", name: "Helper" })).toMatchObject({ ok: true, data: { bot: { replyMode: "chat" } } });
  expect(a.view().activeBot.replyMode).toBe("chat");
  a.device.office("coordinator", [me, other]);
  a.device.as(other, ["coordinator"]);
  await a.device.settle();
  await vi.waitFor(() => expect(a.view().bots.find((bot) => bot.id === "demos")?.replyMode).toBe("chat"));
  a.device.as(me, ["coordinator"]);
  await a.device.settle();
  await vi.waitFor(() => expect(a.view().bots.find((bot) => bot.id === "demos")?.replyMode).toBe("messages"));
  expect(await a.commands.saveBot.run({ id: "demos", name: "Reader", replyMode: "chat" })).toMatchObject({ ok: true });
  expect(a.view().activeBot.replyMode).toBe("chat");
});

test("hosts without short texts keep ordinary requests and cannot opt in", async () => {
  const server = host();
  const a = await session(server.call);
  expect(a.view().activeBot.replyMode).toBeUndefined();
  expect(await a.commands.saveBot.run({ id: "demos", name: "Demos", replyMode: "messages" })).toMatchObject({ ok: false });
  await a.commands.dispatch.run({ ask: "What changed?" });
  const request = a.device.calls.find((item) => item.call === "threads-send")?.input;
  expect(request).toBeDefined();
  expect(request).not.toHaveProperty("replyMode");
});

test("a clean device recovers assistant instructions, groups and the main assistant without app grants", async () => {
  const server = host();
  const a = await session(server.call);
  const created = await a.commands.saveBot.run({ name: "Reader", prompt: "Check the dates.", icon: "scrolls:teal", plugins: ["archive"] });
  if (!created.ok) throw new Error(created.error.messageKey);
  const id = created.data.bot.id;
  expect(await a.commands.configure.run({ mainBot: id, botGroup: { bot: id, name: "Workshop" } })).toMatchObject({ ok: true });
  await vi.waitFor(() => expect(server.last()).toContain("Workshop"));
  expect(JSON.parse(server.last()).bots[0].preferredApps).toEqual(["archive"]);
  expect(server.last()).not.toContain("plugins");
  const writes = server.writes.length;
  const b = await session(server.call);
  await vi.waitFor(() => expect(b.view().mainBot).toBe(id));
  expect(b.view().botGroups).toEqual({ [id]: "Workshop" });
  expect(b.view().activeBot).toMatchObject({ id, name: "Reader", icon: "scrolls:teal", prompt: "Check the dates." });
  expect(b.view().activeBot.preferredApps).toEqual(["archive"]);
  expect(b.view().activeBot.plugins).toEqual([]);
  expect(resolveBotConnectedPlugins(b.view().activeBot, [])).toEqual([]);
  expect(server.writes).toHaveLength(writes);
  expect(await b.commands.saveBot.run({ id, name: "Second edition" })).toMatchObject({ ok: true });
  await vi.waitFor(() => expect(server.last()).toContain("Second edition"));
  expect(resolveBotConnectedPlugins(b.view().activeBot, [])).toEqual([]);
  expect(JSON.parse(server.last()).bots[0].preferredApps).toEqual(["archive"]);
  expect(await b.commands.saveBot.run({ id, name: "Second edition", plugins: ["events"] })).toMatchObject({ ok: true });
  await vi.waitFor(() => expect(JSON.parse(server.last()).bots[0].preferredApps).toEqual(["archive", "events"]));
  expect(resolveBotConnectedPlugins(b.view().activeBot, [])).toEqual(["events"]);
  expect(await a.commands.configure.run({ botGroup: { bot: id, name: "Lab" } })).toMatchObject({ ok: true });
  await vi.waitFor(() => expect(server.last()).toContain("Lab"));
  expect(server.last()).toContain("Second edition");
  await vi.waitFor(() => expect(a.view().bots.find((bot) => bot.id === id)?.name).toBe("Second edition"));
  expect(a.view().bots.find((bot) => bot.id === id)?.plugins).toEqual(["archive"]);
  expect(a.view().bots.find((bot) => bot.id === id)?.preferredApps).toEqual(["archive", "events"]);
  expect(await b.commands.saveBot.run({ id, name: "Second edition", plugins: [] })).toMatchObject({ ok: true });
  await vi.waitFor(() => expect(JSON.parse(server.last()).bots[0].preferredApps).toEqual(["archive"]));
  expect(resolveBotConnectedPlugins(b.view().activeBot, [])).toEqual([]);
  expect(await b.commands.saveBot.run({ id, name: "Second edition", remove: true })).toMatchObject({ ok: true });
  await vi.waitFor(() => expect(server.last()).toContain('"removed":true'));
  const c = await session(server.call);
  await vi.waitFor(() => expect(c.view().deletedBots.some((bot) => bot.id === id)).toBe(true));
  expect(c.view().mainBot).toBe("demos");
});

test("a late private roster reply cannot reach a different account", async () => {
  const server = host();
  const a = await session(server.call);
  await a.commands.saveBot.run({ name: "Reader", prompt: "Personal instructions." });
  await vi.waitFor(() => expect(server.last()).toContain("Reader"));
  let release = () => {};
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  let settingsCalls = 0;
  let reading = false;
  const b = await session(async (name, input) => {
    if (name === "settings-get") {
      settingsCalls += 1;
      if (settingsCalls === 1) return { key: "ok" };
      if (!reading) {
        reading = true;
        await waiting;
        return server.call(name, input);
      }
      return { key: "ok", rosterRevision: "", rosterState: "" };
    }
    return server.call(name, input);
  });
  await vi.waitFor(() => expect(reading).toBe(true));
  b.device.as(other, ["coordinator"]);
  release();
  await b.device.settle();
  expect(b.view().me).toBe(other);
  expect(b.view().bots.map((bot) => bot.id)).toEqual(["demos"]);
});

test("the visible default primary reaches the host once before any assistant is customized", async () => {
  const server = host();
  const a = await session(server.call);
  expect(a.view().mainBot).toBe("demos");
  await vi.waitFor(() => expect(server.last()).toContain('"main":"demos"'));
  expect(JSON.parse(server.last())).toEqual({ bots: [], main: "demos", groups: {} });
  await a.commands.configure.run({ refresh: true });
  await a.device.settle();
  expect(server.writes).toHaveLength(1);
  const next = await session(server.call);
  expect(next.view().mainBot).toBe("demos");
  expect(server.writes).toHaveLength(1);
});
