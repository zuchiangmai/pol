import { unwrapOutcome } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import * as garden from "../src/index.ts";
import type { GardenModel } from "../src/model.ts";

const settle = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) await new Promise<void>((r) => setTimeout(r, 0));
};

test("Garden reacts to services/changed and prefers async svc.agent over sync svc.ai for studio site generation", async () => {
  const device = start(garden, { me: "did:zu:ada" });
  await settle();
  const model = device.model<GardenModel>("garden");
  expect(model.sources.garden.getSnapshot().aiAvailable).toBe(false);

  const agentCalls: string[] = [];
  let getCount = 0;
  const studioJson = JSON.stringify({
    styleLabel: "Cloud Editorial",
    styleDna: "Warm serif editorial layout",
    bg: "#faf7f2",
    ink: "#1c1917",
    accent: "#b45309",
    homeTemplate: "<!doctype html><html><body><h1>{{profile.name}}</h1></body></html>",
    postTemplate: "<!doctype html><html><body><article>{{{post.html}}}</article></body></html>",
    summaryReply: "Generated via async cloud agent.",
  });

  device.serve("agent", async (call) => {
    agentCalls.push(call);
    if (call === "start") return { job: "ag_garden_1", state: "queued" };
    if (call === "get") {
      getCount++;
      if (getCount === 1) {
        return { job: "ag_garden_1", state: "running", steps: 1, tokens: 50, events: [] };
      }
      return {
        job: "ag_garden_1",
        state: "done",
        steps: 2,
        tokens: 200,
        text: studioJson,
        events: [{ seq: 1, kind: "done", at: 100, data: "{}" }],
      };
    }
    return {};
  });

  await settle();
  expect(model.sources.garden.getSnapshot().aiAvailable).toBe(true);

  const res = await unwrapOutcome(model.commands.generateStudio.run({ prompt: "Warm editorial garden" }));
  expect(res).toEqual({ generated: true });
  await settle();

  expect(agentCalls[0]).toBe("start");
  expect(agentCalls.filter((c) => c === "get").length).toBeGreaterThanOrEqual(2);
  const studio = model.sources.studio.getSnapshot();
  expect(studio.styleLabel).toBe("Cloud Editorial");
  expect(studio.turns.at(-1)?.text).toBe("Generated via async cloud agent.");
});
