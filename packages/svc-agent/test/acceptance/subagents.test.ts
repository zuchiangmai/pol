import { expect, test, vi } from "vitest";
import type { AgentChatAnswer, AgentChatRequest } from "../../src/pi-models.ts";
import { subagentBatchId } from "../../src/subagents.ts";
import { CAROL, CITY, call, mountPhase2, say, toolResults } from "./phase2.ts";

const brief = (req: AgentChatRequest) => String(req.messages.at(-1)?.content ?? "");

test("a parallel batch interrupted after two helpers finish recovers both answers and aborts the third with no new helper calls", async () => {
  let batch = "";
  const h = mountPhase2({
    turns: [
      () => call("s1", "subagents", { mode: "parallel", briefs: ["Sum up garden day", "Sum up night market", "Sum up river clean-up"] }),
      () => call("s2", "subagents", { mode: "recover", batch }),
      () => say("Two summaries are back; the third was interrupted."),
    ],
    child: (req) =>
      brief(req).includes("river") ? new Promise<AgentChatAnswer>(() => {}) : say(`Summary: ${brief(req).replace("Sum up ", "")}.`),
  });
  const { job } = await h.client.call("start", { scope: "self", ask: "Summarize the three events side by side" });
  batch = subagentBatchId(job, "s1");
  await vi.waitFor(() => expect(h.agentDb.childJobs(job, batch).filter((child) => child.state === "done")).toHaveLength(2));
  expect(h.childSeen).toHaveLength(3);
  const children = h.agentDb.childJobs(job, batch);
  expect(children.map((child) => [child.parentJobId, child.batchId])).toEqual(Array.from({ length: 3 }, () => [job, batch]));
  expect(children.map((child) => child.state)).toEqual(["done", "done", "running"]);
  expect(h.agentDb.listJobs(CITY, CAROL, 10).map((row) => row.id)).toEqual([job]);
  expect(h.agentDb.jobsIn(["running"]).map((row) => row.id)).toEqual([job]);
  const helperSpend = h.spent(job);
  expect(helperSpend).toBeGreaterThan(0);

  await h.client.call("stop", { job });
  await h.engine.idle();
  expect(h.agentDb.childJobs(job, batch).map((child) => child.state)).toEqual(["done", "done", "stopped"]);
  const third = h.agentDb.getJob(`${batch}-3`);
  expect(third && h.agentDb.moveJob(third.id, ["stopped"], "running").ok).toBe(true);

  const before = await h.client.call("get", { job });
  const lastSeq = before.events.at(-1)?.seq ?? 0;
  await h.client.call("say", { job, text: "Pick up where you left off", mode: "followup" });
  await h.engine.idle();
  const got = await h.client.call("get", { job });
  expect(got.state).toBe("done");
  const [resumed, recovered] = toolResults(got.events);
  for (const result of [resumed, recovered]) {
    expect(result).toMatchObject({
      status: "ok",
      raw: {
        batch,
        children: [
          { id: `${batch}-1`, state: "done", text: "Summary: garden day." },
          { id: `${batch}-2`, state: "done", text: "Summary: night market." },
          { id: `${batch}-3`, state: "aborted" },
        ],
      },
    });
  }
  expect(resumed).toMatchObject({ callId: "s1", raw: { mode: "parallel" } });
  expect(recovered).toMatchObject({ callId: "s2", raw: { mode: "recover" } });
  expect(String(recovered?.output)).toContain("[3] aborted: interrupted before it finished; nothing was billed again.");
  expect(h.childSeen).toHaveLength(3);
  expect(h.agentDb.getJob(`${batch}-3`)?.state).toBe("stopped");
  const newSteps = got.events.filter((ev) => ev.kind === "step" && ev.seq > lastSeq).map((ev) => JSON.parse(ev.data).costMicros as number);
  expect(newSteps).toHaveLength(2);
  expect(h.spent(job) - helperSpend).toBe(newSteps.reduce((sum, cost) => sum + cost, 0));
});

test("a chain hands each helper the previous answer and bills helpers to the parent job", async () => {
  const h = mountPhase2({
    turns: [
      () =>
        call("c1", "subagents", {
          mode: "chain",
          briefs: ["List the facts: garden day is Sunday.", "Write one friendly line from the facts."],
        }),
      () => say("Done."),
    ],
    child: (req) => (brief(req).includes("previous helper") ? say("Join us for garden day on Sunday!") : say("Fact: Sunday.")),
  });
  const { job } = await h.client.call("start", { scope: "self", ask: "Draft a line" });
  await h.engine.idle();
  const got = await h.client.call("get", { job });
  expect(got.state).toBe("done");
  expect(h.childSeen.map(brief)).toEqual([
    "List the facts: garden day is Sunday.",
    "Write one friendly line from the facts.\n\nThe previous helper answered:\nFact: Sunday.",
  ]);
  expect(h.childSeen.every((req) => req.tools === undefined)).toBe(true);
  expect(toolResults(got.events)[0]).toMatchObject({
    tool: "subagents",
    status: "ok",
    raw: { mode: "chain", children: [{ state: "done" }, { state: "done", text: "Join us for garden day on Sunday!" }] },
  });
  const stepSpend = got.events.filter((ev) => ev.kind === "step").reduce((sum, ev) => sum + (JSON.parse(ev.data).costMicros as number), 0);
  expect(h.spent(job)).toBeGreaterThan(stepSpend);
  expect(got.trace?.costMicros).toBe(h.spent(job));
});

test("helpers stay off until the city turns them on, and recover only sees this job's batches", async () => {
  const off = mountPhase2({
    turns: [() => call("s1", "subagents", { mode: "parallel", briefs: ["x"] }), () => say("No.")],
    config: { subagents: false },
  });
  const { job } = await off.client.call("start", { scope: "self", ask: "Try" });
  await off.engine.idle();
  expect(off.seen[0]?.tools?.map((tool) => tool.function.name)).not.toContain("subagents");
  expect(toolResults((await off.client.call("get", { job })).events)[0]).toMatchObject({ status: "denied" });
  expect(off.childSeen).toHaveLength(0);

  const on = mountPhase2({
    turns: [() => call("s1", "subagents", { mode: "recover", batch: subagentBatchId("job_someone_else", "s1") }), () => say("Nothing.")],
  });
  const started = await on.client.call("start", { scope: "self", ask: "Recover" });
  await on.engine.idle();
  expect(toolResults((await on.client.call("get", { job: started.job })).events)[0]).toMatchObject({
    status: "denied",
    output: "This job has no batch with that id.",
  });
});
