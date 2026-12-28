import { start } from "@pol/app-kit/testing";
import type { ValueMap } from "@pol/zu";
import { expect, onTestFinished, test, vi } from "vitest";
import * as demos from "../src/index.ts";
import type { DemosModel } from "../src/model.ts";
import { makeWireMessage } from "./test-entries.ts";

const owner = "did:zu:member";
const other = "did:zu:other";
const chat = { job: "chat", owner, bot: "demos", state: "done", role: "general" };
const reader = { id: "reader", name: "阅读助手", instructions: "Read the brief." };
const reviewer = { id: "reviewer", name: "Review Bot", instructions: "Check the wording." };
const ask = "请让阅读助手在后台帮我写一句简介，写好后告诉我";

async function setup() {
  const apps = ["events", "spaces"].map((app) => ({
    app,
    title: app,
    summary: app,
    commands: { list: { doc: "List available items.", effect: "read" as const, args: { type: "map" as const, fields: {} } } },
  }));
  const listApps = vi.fn(async () => apps);
  const invoke = vi.fn(async () => ({ ok: true as const, data: {} }));
  const device = start(demos, {
    city: "did:zu:city",
    me: owner,
    roles: ["coordinator"],
    commandBus: {
      listApps,
      async describeApp(app) {
        return apps.find((item) => item.app === app);
      },
      invoke,
    },
    services: {
      demos: async (call): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok" };
        if (call === "threads-send") return { threadId: chat.job, state: "idle" };
        if (call === "threads-get") {
          return {
            thread: {
              threadId: chat.job,
              ownerDid: owner,
              botId: "demos",
              title: ask,
              state: "idle",
              tokens: 5,
              artifactCount: 0,
              createdAt: 1,
              updatedAt: 2,
            },
            messages: [
              makeWireMessage({ threadId: chat.job, seq: 1, role: "user", at: 1, blocks: [{ kind: "text", text: ask }] }),
              makeWireMessage({ threadId: chat.job, seq: 2, role: "bot", at: 2, blocks: [{ kind: "text", text: "Ready." }] }),
            ],
            cursor: 2,
            hasMoreBefore: false,
            queued: [],
          } as unknown as ValueMap;
        }
        if (call === "threads-list") return { threads: [] };
        if (call === "bots-list") return { bots: [] };
        if (call === "routines-list") return { routines: [] };
        if (call === "memory-list") return { memories: [] };
        return {};
      },
    },
  });
  onTestFinished(() => device.dispose());
  device.office("coordinator", [owner, other]);
  await device.settle();
  const { commands } = device.model<DemosModel>("demos");
  expect((await commands.plugins.run({})).ok).toBe(true);
  for (const { id, name, instructions } of [reader, reviewer]) {
    expect((await commands.saveBot.run({ id, name, prompt: instructions, plugins: ["spaces"] })).ok).toBe(true);
  }
  expect((await commands.saveBot.run({ id: "demos", name: "Demos", plugins: ["events"] })).ok).toBe(true);
  expect((await commands.configure.run({ bot: "demos" })).ok).toBe(true);
  await device.settle();
  const turns = () => device.calls.filter(({ call }) => call === "threads-send");
  return { commands, device, turns, listApps, apps, invoke };
}

test("explicit delegation on dispatch and steer validates selected apps on Demos only and sends clean threads-send payloads", async () => {
  const { commands, turns, invoke } = await setup();
  expect((await commands.dispatch.run({ bot: "demos", ask, collaborators: [reader.id], selectedApps: ["events"] })).ok).toBe(true);
  const text = "Ask Review Bot to check the event description";
  expect((await commands.steer.run({ job: chat.job, text, collaborators: [reviewer.id], selectedApps: ["events"] })).ok).toBe(true);
  expect((await commands.steer.run({ job: chat.job, text: "他们回复了吗？" })).ok).toBe(true);
  expect(turns()).toMatchObject([
    { call: "threads-send", input: { text: ask, bot: "demos", owner } },
    { call: "threads-send", input: { text, threadId: chat.job, bot: "demos", owner } },
    { call: "threads-send", input: { threadId: chat.job, text: "他们回复了吗？", bot: "demos", owner } },
  ]);
  for (const turn of turns()) {
    expect(turn.input).not.toHaveProperty("collaborators");
    expect(turn.input).not.toHaveProperty("selectedApps");
    expect(turn.input).not.toHaveProperty("plugins");
    expect(turn.input).not.toHaveProperty("botGrants");
  }
  expect(invoke).not.toHaveBeenCalled();
});

test("explicit selections validate authorized collaborators on dispatch and steer without leaking wire fields", async () => {
  const { commands, turns } = await setup();
  expect((await commands.dispatch.run({ bot: "demos", ask, collaborators: [reviewer.id, reader.id] })).ok).toBe(true);
  expect((await commands.steer.run({ job: chat.job, text: ask, collaborators: [reviewer.id] })).ok).toBe(true);
  expect(turns()).toMatchObject([
    { call: "threads-send", input: { text: ask, bot: "demos", owner } },
    { call: "threads-send", input: { threadId: chat.job, text: ask, bot: "demos", owner } },
  ]);
  for (const turn of turns()) {
    expect(turn.input).not.toHaveProperty("collaborators");
  }
});

test("a mixed self or unknown addressee is rejected without partial delegation", async () => {
  const { commands, turns } = await setup();
  expect((await commands.dispatch.run({ bot: "demos", ask: "Check the form", collaborators: [reader.id, "demos"] })).ok).toBe(false);
  expect((await commands.steer.run({ job: chat.job, text: "Check the form", collaborators: [reader.id, "unknown"] })).ok).toBe(false);
  expect(turns()).toEqual([]);
});

test("a collaborator's connected app cannot extend Demos's access on dispatch or steer", async () => {
  const { commands, turns } = await setup();
  expect((await commands.dispatch.run({ bot: "demos", ask, collaborators: [reader.id], selectedApps: ["spaces"] })).ok).toBe(false);
  expect((await commands.dispatch.run({ bot: "demos", ask: "Hello" })).ok).toBe(true);
  expect((await commands.steer.run({ job: chat.job, text: ask, collaborators: [reader.id], selectedApps: ["spaces"] })).ok).toBe(false);
  expect(turns().map(({ input }) => input.text)).toEqual(["Hello"]);
});

test("switching owners during the app lookup prevents the original send from leaving the device", async () => {
  const { device, commands, turns, listApps, apps } = await setup();
  listApps.mockImplementationOnce(async () => {
    device.as(other, ["coordinator"]);
    return apps;
  });
  expect((await commands.dispatch.run({ bot: "demos", ask, collaborators: [reader.id], selectedApps: ["events"] })).ok).toBe(false);
  expect(turns()).toEqual([]);
});

test("losing coordinator access during the app lookup cancels a follow-up", async () => {
  const { device, commands, turns, listApps, apps } = await setup();
  expect((await commands.dispatch.run({ bot: "demos", ask: "Hello" })).ok).toBe(true);
  listApps.mockImplementationOnce(async () => {
    device.office("coordinator", [other]);
    device.as(owner, []);
    return apps;
  });
  expect((await commands.steer.run({ job: chat.job, text: ask, collaborators: [reader.id], selectedApps: ["events"] })).ok).toBe(false);
  expect(turns().map(({ call }) => call)).toEqual(["threads-send"]);
});
