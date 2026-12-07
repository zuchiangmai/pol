import { start } from "@pol/app-kit/testing";
import type { ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import * as agentApp from "../src/index.ts";
import type { AgentModel } from "../src/model.ts";

const settle = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) await new Promise<void>((r) => setTimeout(r, 0));
};

test("assistant works offline with cached history, reacts to svc.agent availability, and drives start/approve/say/stop", async () => {
  const device = start(agentApp, { me: "did:zu:ada" });
  await settle();
  const model = device.model<AgentModel>("agent");
  expect(model.sources.state.getSnapshot().mode).toBe("none");

  let jobState = "running";
  let approved = false;
  let steered = false;
  const calls: Array<readonly [string, ValueMap]> = [];

  device.serve("agent", async (call, input) => {
    calls.push([call, input]);
    if (call === "list") return { jobs: [] };
    if (call === "start") {
      jobState = "waiting_approval";
      return { job: "ag_test1", state: "queued" };
    }
    if (call === "get") {
      if (jobState === "waiting_approval") {
        return {
          job: "ag_test1",
          state: "waiting_approval",
          steps: 1,
          tokens: 100,
          pending: { callId: "c1", tool: "propose_draft", input: '{"summary":"Draft"}' },
          events: [
            { seq: 1, kind: "user", at: 100, data: '{"text":"Draft an update"}' },
            { seq: 2, kind: "approval_req", at: 101, data: '{"callId":"c1","tool":"propose_draft","input":"{}"}' },
          ],
        };
      }
      return {
        job: "ag_test1",
        state: jobState,
        steps: 2,
        tokens: 180,
        text: steered ? "Updated after steer" : "Published draft",
        events: [
          { seq: 1, kind: "user", at: 100, data: '{"text":"Draft an update"}' },
          { seq: 3, kind: "done", at: 105, data: JSON.stringify({ text: steered ? "Updated after steer" : "Published draft" }) },
        ],
      };
    }
    if (call === "approve") {
      approved = input.allow === true;
      jobState = "done";
      return { job: "ag_test1", state: "queued" };
    }
    if (call === "say") {
      steered = true;
      jobState = "done";
      return { job: "ag_test1", state: "queued" };
    }
    if (call === "stop") {
      jobState = "stopped";
      return { job: "ag_test1", state: "stopped" };
    }
    return {};
  });

  await settle();
  expect(model.sources.state.getSnapshot().mode).toBe("agent");

  const jobId = await model.start("Draft an update", { sandbox: true });
  expect(jobId).toBe("ag_test1");
  await settle();

  const waiting = model.sources.state.getSnapshot();
  expect(waiting.active?.state).toBe("waiting_approval");
  expect(waiting.active?.pending?.callId).toBe("c1");

  await model.approve("c1", true);
  await settle();
  expect(approved).toBe(true);
  expect(model.sources.state.getSnapshot().active?.state).toBe("done");
  expect(model.sources.state.getSnapshot().active?.text).toBe("Published draft");

  await model.say("Add date");
  await settle();
  expect(steered).toBe(true);
  expect(model.sources.state.getSnapshot().active?.text).toBe("Updated after steer");

  await model.stop();
  await settle();
  expect(calls.some(([c]) => c === "stop")).toBe(true);
});

test("assistant falls back cleanly to single-turn svc.ai when svc.agent is absent", async () => {
  const device = start(agentApp, { me: "did:zu:ada" });
  device.serve("ai", async (call) => {
    if (call === "chat") return { text: "Single-turn answer", model: "deepseek-flash", tokens: 42, cut: false };
    return {};
  });
  await settle();
  const model = device.model<AgentModel>("agent");
  expect(model.sources.state.getSnapshot().mode).toBe("ai");

  await model.start("Quick question");
  await settle();
  const snap = model.sources.state.getSnapshot();
  expect(snap.active?.state).toBe("done");
  expect(snap.active?.text).toBe("Single-turn answer");

  const status = await model.commands.status.run({});
  expect(status.ok).toBe(true);
  if (status.ok) {
    expect(status.data.mode).toBe("ai");
    expect(status.data.totalJobs).toBe(1);
  }
  const listed = await model.commands.list.run({ limit: 5 });
  expect(listed.ok).toBe(true);
  if (listed.ok) expect(listed.data.jobs).toHaveLength(1);
});
