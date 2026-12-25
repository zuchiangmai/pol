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
  const viewInputs: unknown[] = [];
  let viewCount = 0;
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

  device.serve("demos", async (call, input) => {
    agentCalls.push(call);
    if (call === "start") return { job: "ag_garden_1", state: "queued" };
    if (call === "view") {
      viewInputs.push(input);
      viewCount++;
      if (viewCount === 1) {
        return {
          job: "ag_garden_1",
          revision: 1,
          meta: {
            state: "running",
            owner: "did:zu:ada",
            role: "assistant",
            steps: 1,
            tokens: 50,
            createdAt: 1,
            updatedAt: 2,
          },
          entries: [],
          hasMoreBefore: false,
        };
      }
      return {
        job: "ag_garden_1",
        revision: 2,
        meta: {
          state: "done",
          owner: "did:zu:ada",
          role: "assistant",
          steps: 2,
          tokens: 200,
          text: studioJson,
          createdAt: 1,
          updatedAt: 3,
        },
        entries: [],
        hasMoreBefore: false,
      };
    }
    return {};
  });

  await settle();
  expect(model.sources.garden.getSnapshot().aiAvailable).toBe(true);

  const outcome = await model.commands.generateStudio.run({ prompt: "Warm editorial garden" });
  expect(outcome.ok).toBe(true);
  await settle();

  expect(agentCalls[0]).toBe("start");
  expect(agentCalls.filter((c) => c === "view").length).toBeGreaterThanOrEqual(2);
  expect(agentCalls).not.toContain("get");
  expect(viewInputs).toEqual([
    { job: "ag_garden_1", limit: 1 },
    { job: "ag_garden_1", limit: 1 },
  ]);
  const studio = model.sources.studio.getSnapshot();
  expect(studio.styleLabel).toBe("Cloud Editorial");
  expect(studio.turns.at(-1)?.text).toBe("Generated via async cloud agent.");
});

test("template generation uses the previous home and preserves local edits when a response is stale or incomplete", async () => {
  const device = start(garden, { me: "did:zu:owner" });
  const model = device.model<GardenModel>("garden");
  const requests: string[] = [];
  device.serve("demos", async (call, input) => {
    if (call === "start") {
      requests.push(JSON.stringify(input));
      return { job: "style", state: "queued" };
    }
    if (call === "view") {
      if (requests.length === 2) await model.changeStudio((cur) => ({ ...cur, styleLabel: "Edited locally" }));
      const text =
        requests.length === 3 ? "Incomplete" : JSON.stringify({ homeTemplate: "<html><body><h1>First design</h1></body></html>" });
      return {
        job: "style",
        revision: requests.length,
        meta: {
          state: "done",
          owner: "did:zu:owner",
          role: "assistant",
          steps: 1,
          tokens: 20,
          text,
          createdAt: 1,
          updatedAt: 2,
        },
        entries: [],
        hasMoreBefore: false,
      };
    }
    return {};
  });
  await settle();
  const generate = () => model.commands.generateStudio.run({ prompt: "Try a different accent color" });
  expect((await generate()).ok).toBe(true);
  expect(await generate()).toMatchObject({ ok: false, error: { code: "conflict" } });
  expect(requests[1]).toContain("First design");
  expect((await generate()).ok).toBe(false);
  expect(model.sources.studio.getSnapshot()).toMatchObject({ styleLabel: "Edited locally", rev: 2 });
  device.dispose();
});
