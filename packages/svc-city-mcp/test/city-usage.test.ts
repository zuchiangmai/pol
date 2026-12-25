import type { AiBudget } from "@pol/svc-kit";
import { describe, expect, it } from "vitest";
import { say, shownTexts, until } from "../../srv-demos/test/support.ts";
import type { AgentHostService } from "../src/index.ts";
import { ALICE, BOB, CITY, makeRoot, openCity } from "./support.ts";

type City = Awaited<ReturnType<typeof openCity>>;
const used = (city: City, who: string) => city.quota.get("agent.tokens")?.used(who) ?? Number.NaN;
const workOf = (city: City) => (city.ctx.get("agent") as AgentHostService).work;

describe("the allowance of a resident", () => {
  it("counts what their Bot uses, and stops the next message with the reason before anything is sent", async () => {
    let asked = 0;
    const script = () => {
      asked += 1;
      return say("Hello, Alice.");
    };
    const city = await openCity(makeRoot(), script, { tokensPerDay: 50 });
    const alice = city.as(ALICE, "agent");
    const { job } = (await alice("start", { ask: "Hello, please say hello to me and to everyone else in the city." })) as unknown as {
      job: string;
    };
    expect(await city.demos.waitForThreadIdle(job)).toBe("idle");
    expect(used(city, ALICE)).toBeGreaterThan(50);
    expect(used(city, BOB)).toBe(0);
    expect(asked).toBe(1);
    const full = { word: "full", message: "the allowance for this period is used up; try again later" };
    await expect(alice("say", { job, text: "Again" })).rejects.toMatchObject(full);
    await expect(alice("start", { ask: "Again", continueBot: false })).rejects.toMatchObject(full);
    await expect(city.as(ALICE)("threads-send", { threadId: job, text: "Again" })).rejects.toMatchObject(full);
    expect(asked).toBe(1);
    expect(await shownTexts(city.demos, job)).not.toContain("Again");
  });
});

describe("work that the city gives its assistants", () => {
  it("ends with the answer and what it cost the city, also after a restart", async () => {
    const root = makeRoot();
    const first = await openCity(root, () => say("Slide 3 matches."));
    const work = workOf(first);
    const given = work.submit({ requestId: "match-1", agentId: "recap", prompt: "Which slide matches?" });
    expect(given).toMatchObject({ requestId: "match-1", agentId: "recap", state: "running", owner: CITY, payer: CITY });
    work.submit({ requestId: "match-2", agentId: "recap", prompt: "And this one?" });
    const done = await until("the answer", () => {
      const receipt = work.get("match-1");
      return receipt?.state === "done" ? receipt : undefined;
    });
    expect(done).toMatchObject({ text: "Slide 3 matches.", attempts: 1, held: 0, pending: 0, unresolved: 0 });
    expect(done.spent).toBeGreaterThan(0);
    expect(done.job).not.toBe(work.get("match-2")?.job);
    expect(used(first, CITY)).toBeGreaterThan(0);
    await until("the other answer", () => work.get("match-2")?.state === "done");
    await first.close();
    const again = workOf(await openCity(root));
    expect(again.get("match-1")).toEqual(done);
    expect(again.get("match-3")).toBeUndefined();
  });

  it("stays within the money it was given, also after a restart", async () => {
    const root = makeRoot();
    const first = await openCity(root, () => say("Done."));
    (first.quota.ai as AiBudget).configure({ by: "test", key: CITY, revision: 0, amount: 1_000_000 });
    const { job } = workOf(first).submit({ requestId: "cheap", agentId: "recap", prompt: "Write a book.", budgetMicros: 1 });
    await until("the refusal", () => workOf(first).get("cheap")?.state === "failed");
    expect(workOf(first).get("cheap")).toMatchObject({ spent: 0, text: "" });
    await first.close();

    const second = await openCity(root, () => say("Done."));
    await second.demos.threads.send({ ownerId: CITY, askerId: CITY, botId: "recap", threadId: job, text: "Go on." });
    expect(await second.demos.waitForThreadIdle(job)).toBe("failed");
    expect(workOf(second).get("cheap")).toMatchObject({ spent: 0, text: "" });
  });
});
