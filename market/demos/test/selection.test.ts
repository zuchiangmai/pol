import { type FakeService, start } from "@pol/app-kit/testing";
import type { ValueMap } from "@pol/zu";
import { expect, test, vi } from "vitest";
import * as demosApp from "../src/index.ts";
import type { DemosModel } from "../src/model.ts";

const CITY = "did:zu:city";
const ME = "did:zu:alex";

function deferred() {
  let send: (result: ValueMap) => void = () => {};
  const value = new Promise<ValueMap>((resolve) => {
    send = resolve;
  });
  return { send, value };
}

function finished(job: string, bot: string): ValueMap {
  return {
    job,
    bot,
    owner: CITY,
    state: "done",
    role: bot === "pol" ? "general" : "editor",
    steps: 1,
    tokens: 11,
    text: job,
    events: [{ seq: 1, at: 500, kind: "user", data: JSON.stringify({ text: job }) }],
  };
}

async function session(agent: FakeService) {
  const device = start(demosApp, {
    me: ME,
    city: CITY,
    roles: ["coordinator"],
    services: {
      agent: async (method, args) => {
        if (method === "state") return { key: "ok" };
        if (method === "list") return { jobs: [] };
        if (method === "bots-status") return { bots: [] };
        if (method === "pass-list") return { passes: [] };
        if (method === "bot-home" && !args.markRead) return {};
        return agent(method, args);
      },
    },
  });
  device.seed(CITY, { type: "city/role", key: "coord", to: CITY, at: 1, body: { who: ME, kind: "coordinator", ok: true } });
  await device.settle();
  const model = device.model<DemosModel>("demos");
  await model.commands.configure.run({ refresh: true });
  return { device, state: () => model.sources.state.getSnapshot(), commands: model.commands };
}

test("a delayed Bot home cannot override a fresh visit to the same Bot", async () => {
  const old = deferred();
  let hits = 0;
  const { device, state, commands } = await session(async (method, args) => {
    if (method === "bot-home" && args.bot === "content") return ++hits === 1 ? old.value : { job: "latest" };
    if (method === "get") return finished(String(args.job), "content");
    return {};
  });
  await commands.configure.run({ bot: "content" });
  await commands.configure.run({ bot: "pol" });
  await commands.configure.run({ bot: "content" });
  await vi.waitFor(() => expect(state().active?.job).toBe("latest"));
  old.send({ job: "earlier" });
  await device.settle();
  expect(device.calls.some((call) => call.input.job === "earlier")).toBe(false);
  expect(state().active?.job).toBe("latest");
  device.dispose();
});

test("a delayed remote task cannot replace a newly sent message", async () => {
  const old = deferred();
  const { device, state, commands } = await session(async (method, args) => {
    if (method === "bot-home" && args.bot === "content") return { job: "earlier" };
    if (method === "get") return args.job === "earlier" ? old.value : finished("now", "content");
    if (method === "start") return { job: "now", state: "running", bot: "content", owner: CITY, role: "editor" };
    return {};
  });
  await commands.configure.run({ bot: "content" });
  await vi.waitFor(() => expect(device.calls.some((call) => call.input.job === "earlier")).toBe(true));
  expect((await commands.dispatch.run({ ask: "Do this now", bot: "content" })).ok).toBe(true);
  await vi.waitFor(() => expect(state().active?.text).toBe("now"));
  old.send(finished("earlier", "content"));
  await device.settle();
  expect(state().active?.job).toBe("now");
  expect(state().tasks.some((task) => task.job === "earlier")).toBe(false);
  device.dispose();
});
