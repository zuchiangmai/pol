import { start } from "@pol/app-kit/testing";
import type { ValueMap } from "@pol/zu";
import { expect, onTestFinished, test, vi } from "vitest";
import * as demos from "../src/index.ts";
import type { DemosModel } from "../src/model.ts";
import { adaptAgentView } from "./test-entries.ts";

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
      demos: adaptAgentView(async (call): Promise<ValueMap> => {
        if (call === "state") return { key: "ok" };
        if (call === "start" || call === "say") return chat;
        if (call === "get") {
          return {
            ...chat,
            steps: 1,
            tokens: 5,
            events: [
              { seq: 1, at: 1, kind: "user", data: JSON.stringify({ text: ask, inChat: true }) },
              { seq: 2, at: 2, kind: "done", data: JSON.stringify({ text: "Ready.", verified: true }) },
            ],
          };
        }
        return { jobs: [], bots: [], memories: [], routines: [], channels: [] };
      }),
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
  const turns = () => device.calls.filter(({ call }) => call === "start" || call === "say");
  return { commands, device, turns, listApps, apps, invoke };
}

test("explicit delegation on start and say keeps the selected app on Demos only and expires after each turn", async () => {
  const { commands, turns, invoke } = await setup();
  expect((await commands.dispatch.run({ bot: "demos", ask, collaborators: [reader.id], selectedApps: ["events"] })).ok).toBe(true);
  const text = "Ask Review Bot to check the event description";
  expect((await commands.steer.run({ job: chat.job, text, collaborators: [reviewer.id], selectedApps: ["events"] })).ok).toBe(true);
  expect((await commands.steer.run({ job: chat.job, text: "他们回复了吗？" })).ok).toBe(true);
  expect(turns()).toMatchObject([
    { call: "start", input: { ask, bot: "demos", plugins: ["events"], selectedApps: ["events"] } },
    { call: "say", input: { text, job: chat.job, selectedApps: ["events"], botGrants: { bot: "demos", plugins: ["events"] } } },
    { call: "say", input: { job: chat.job, text: "他们回复了吗？" } },
  ]);
  expect(JSON.parse(String(turns()[0]?.input.collaborators))).toEqual([reader]);
  expect(JSON.parse(String(turns()[1]?.input.collaborators))).toEqual([reviewer]);
  expect(turns()[2]?.input.collaborators).toBeUndefined();
  expect(turns()[2]?.input.selectedApps).toBeUndefined();
  expect(invoke).not.toHaveBeenCalled();
});

test("explicit selections keep their order and override natural text without adding more recipients", async () => {
  const { commands, turns } = await setup();
  expect((await commands.dispatch.run({ bot: "demos", ask, collaborators: [reviewer.id, reader.id] })).ok).toBe(true);
  expect((await commands.steer.run({ job: chat.job, text: ask, collaborators: [reviewer.id] })).ok).toBe(true);
  expect(turns().map(({ input }) => JSON.parse(String(input.collaborators)))).toEqual([[reviewer, reader], [reviewer]]);
});

test("a mixed self or unknown addressee is rejected without partial delegation", async () => {
  const { commands, turns } = await setup();
  expect((await commands.dispatch.run({ bot: "demos", ask: "Check the form", collaborators: [reader.id, "demos"] })).ok).toBe(false);
  expect((await commands.steer.run({ job: chat.job, text: "Check the form", collaborators: [reader.id, "unknown"] })).ok).toBe(false);
  expect(turns()).toEqual([]);
});

test("a collaborator's connected app cannot extend Demos's access on start or say", async () => {
  const { commands, turns } = await setup();
  expect((await commands.dispatch.run({ bot: "demos", ask, collaborators: [reader.id], selectedApps: ["spaces"] })).ok).toBe(false);
  expect((await commands.dispatch.run({ bot: "demos", ask: "Hello" })).ok).toBe(true);
  expect((await commands.steer.run({ job: chat.job, text: ask, collaborators: [reader.id], selectedApps: ["spaces"] })).ok).toBe(false);
  expect(turns().map(({ input }) => input.ask)).toEqual(["Hello"]);
});

test("switching owners during the app lookup prevents the original start from leaving the device", async () => {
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
  expect(turns().map(({ call }) => call)).toEqual(["start"]);
});
