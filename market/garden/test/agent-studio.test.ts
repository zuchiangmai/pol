import { start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import * as garden from "../src/index.ts";
import type { GardenModel } from "../src/model.ts";

const settle = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) await new Promise<void>((r) => setTimeout(r, 0));
};

function botMsg(threadId: string, seq: number, text: string) {
  return {
    seq,
    eventSeq: seq,
    messageId: `msg_${threadId}_${seq}`,
    threadId,
    role: "bot",
    createdAt: seq,
    blocksJson: JSON.stringify([{ kind: "text", text }]),
  };
}

test("Garden reacts to services/changed and prefers async svc.demos over sync svc.ai for studio site generation", async () => {
  const device = start(garden, { me: "did:zu:ada" });
  await settle();
  const model = device.model<GardenModel>("garden");
  expect(model.sources.garden.getSnapshot().aiAvailable).toBe(false);

  const agentCalls: string[] = [];
  const getInputs: unknown[] = [];
  let pollCount = 0;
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
    if (call === "threads-send") return { threadId: "thr_garden_1", state: "running" };
    if (call === "threads-get") {
      getInputs.push(input);
      pollCount++;
      if (pollCount === 1) {
        return {
          thread: {
            threadId: "thr_garden_1",
            botId: "demos",
            ownerDid: "did:zu:ada",
            title: "Garden design",
            state: "running",
            tokens: 50,
            artifactCount: 0,
            createdAt: 1,
            updatedAt: 2,
          },
          messages: [],
          cursor: 1,
          hasMoreBefore: false,
          queued: [],
        };
      }
      return {
        thread: {
          threadId: "thr_garden_1",
          botId: "demos",
          ownerDid: "did:zu:ada",
          title: "Garden design",
          state: "idle",
          tokens: 200,
          artifactCount: 0,
          createdAt: 1,
          updatedAt: 3,
        },
        messages: [botMsg("thr_garden_1", 2, studioJson)],
        cursor: 2,
        hasMoreBefore: false,
        queued: [],
      };
    }
    return {};
  });

  await settle();
  expect(model.sources.garden.getSnapshot().aiAvailable).toBe(true);

  const outcome = await model.commands.generateStudio.run({ prompt: "Warm editorial garden" });
  expect(outcome.ok).toBe(true);
  await settle();

  expect(agentCalls[0]).toBe("threads-send");
  expect(agentCalls.filter((c) => c === "threads-get").length).toBeGreaterThanOrEqual(2);
  expect(agentCalls).not.toContain("view");
  expect(agentCalls).not.toContain("start");
  expect(getInputs).toEqual([
    { threadId: "thr_garden_1", limit: 1 },
    { threadId: "thr_garden_1", limit: 1 },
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
    if (call === "threads-send") {
      requests.push(JSON.stringify(input));
      return { threadId: "thr_style", state: "running" };
    }
    if (call === "threads-get") {
      if (requests.length === 2) await model.changeStudio((cur) => ({ ...cur, styleLabel: "Edited locally" }));
      const text =
        requests.length === 3 ? "Incomplete" : JSON.stringify({ homeTemplate: "<html><body><h1>First design</h1></body></html>" });
      return {
        thread: {
          threadId: "thr_style",
          botId: "demos",
          ownerDid: "did:zu:owner",
          title: "Garden design",
          state: "idle",
          tokens: 20,
          artifactCount: 0,
          createdAt: 1,
          updatedAt: 2,
        },
        messages: [botMsg("thr_style", requests.length, text)],
        cursor: requests.length,
        hasMoreBefore: false,
        queued: [],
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
