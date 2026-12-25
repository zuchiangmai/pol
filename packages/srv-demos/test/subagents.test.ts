import { describe, expect, it } from "vitest";
import { call, closeServer, failed, makeDataDir, openServer, type Script, say, shownTexts, until } from "./support.ts";

const isSubagent = (system: string) => system.includes("You are the subagent");

describe("subagents", () => {
  it("gives the answer of a subagent the Bot waits for, and hides the exchange from the thread", async () => {
    const systems: string[] = [];
    const server = await openServer((seen) => {
      if (isSubagent(seen.system)) {
        systems.push(seen.system);
        return say("Seven sources.");
      }
      if (seen.last.role === "toolResult") return say(`It says: ${seen.last.text}`);
      return call("subagent", { action: "run", name: "reader", task: "Count the sources." });
    });
    const { threadId } = await server.threads.send({ ownerId: "alice", text: "How many?", soul: "Always cite." });
    expect(await server.waitForThreadIdle(threadId)).toBe("idle");
    const texts = await shownTexts(server, threadId);
    expect(texts.at(-1)?.trim()).toBe("It says: Seven sources.");
    expect(texts).not.toContain("Count the sources.");
    expect(systems[0]).toContain("Always cite.");
    expect(systems[0]).toContain('You are the subagent "reader"');
  });

  it("reports back later when the Bot does not wait", async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const server = await openServer(async (seen) => {
      if (isSubagent(seen.system)) {
        await held;
        return say("Draft ready.");
      }
      if (seen.last.text.includes('kind="subagent"')) return say(`Heard: ${seen.last.text.split("\n").at(-1)}`);
      if (seen.last.role === "toolResult") return say("Started.");
      return call("subagent", { action: "run", name: "writer", task: "Write it.", wait: false });
    });
    const { threadId } = await server.threads.send({ ownerId: "alice", text: "Write it in the background." });
    await until("the first answer", async () => (await shownTexts(server, threadId)).includes("Started."));
    release();
    await until("the report", async () => (await shownTexts(server, threadId)).includes("Heard: Draft ready."));
    const run = await server.engine.inspectThreadRun(threadId);
    expect(run.entries.filter((entry) => entry.kind === "user").map((entry) => entry.text)).toEqual(["Write it in the background."]);
    expect(server.engine.history.search({ ownerId: "alice", botId: "demos", threadId, query: "subagent writer answered" })).toEqual([]);
  });

  it("tells the Bot when a subagent ends without an answer or does not exist", async () => {
    const server = await openServer((seen) => {
      if (isSubagent(seen.system)) return failed("invalid api key");
      if (seen.last.role === "toolResult") return say(`${seen.last.isError ? "failed" : "worked"}: ${seen.last.text}`);
      return seen.last.text.includes("Stop")
        ? call("subagent", { action: "stop", name: "nobody" })
        : call("subagent", { action: "run", name: "reader", task: "Read." });
    });
    const { threadId } = await server.threads.send({ ownerId: "alice", text: "Read it." });
    await server.waitForThreadIdle(threadId);
    expect((await shownTexts(server, threadId)).at(-1)).toContain("failed: Subagent reader ended without an answer:");
    await server.threads.send({ ownerId: "alice", threadId, text: "Stop it." });
    await server.waitForThreadIdle(threadId);
    expect((await shownTexts(server, threadId)).at(-1)).toContain("failed: No subagent named nobody.");
  });

  it("goes on after a restart while a subagent works, still in its owner's workspace", async () => {
    const dataDir = makeDataDir();
    let working = 0;
    let finish = false;
    const script: Script = async (seen) => {
      if (isSubagent(seen.system)) {
        working += 1;
        if (!finish) return await seen.hang();
        if (seen.last.role === "toolResult") return say(`Wrote ${seen.last.isError ? "nothing" : "it"}.`);
        return call("bash", { command: "pwd" });
      }
      if (seen.last.role === "toolResult") return say(`Result: ${seen.last.text}`);
      return call("subagent", { action: "run", name: "worker", task: "Do it." });
    };
    const first = await openServer(script, { dataDir });
    const { threadId } = await first.threads.send({ ownerId: "alice", text: "Go." });
    await until("the subagent to start", () => working > 0);
    await closeServer(first);

    finish = true;
    const second = await openServer(script, { dataDir, localCommands: true });
    await until("the answer after the restart", async () =>
      (await shownTexts(second, threadId)).some((text) => text.startsWith("Result:")),
    );
    expect((await shownTexts(second, threadId)).at(-1)?.trim()).toBe("Result: Wrote it.");
  });
});
