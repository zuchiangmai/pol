import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { describe, expect, it } from "vitest";
import { call, openServer, say, until } from "./support.ts";

describe("a stopped thread", () => {
  it("takes back the question it was waiting on", async () => {
    const server = await openServer((seen) =>
      seen.last.text.includes("Start") ? call("ask_user", { question: "Which one?", options: ["A", "B"] }) : say("ok"),
    );
    const { threadId } = await server.threads.send({ ownerId: "alice", text: "Start." });
    const [question] = await until("the question", () => {
      const pending = server.engine.artifactsAndQuestions.listPendingQuestions(threadId);
      return pending.length > 0 && pending;
    });
    expect((await server.threads.stop({ threadId })).state).toBe("stopped");
    expect((await server.threads.get({ threadId })).thread.state).toBe("stopped");
    await expect(server.threads.answer({ threadId, questionId: question?.questionId ?? "", answer: "A" })).rejects.toThrow("was withdrawn");

    const run = await server.engine.inspectThreadRun(threadId);
    const result = run.entries.find((entry) => entry.kind === "tool_result");
    expect(result?.isError).toBeUndefined();
    expect(JSON.parse(result?.data ?? "{}")).toMatchObject({ status: "cancelled" });

    await server.threads.send({ ownerId: "alice", threadId, text: "Go on." });
    expect(await server.waitForThreadIdle(threadId)).toBe("idle");
  });
});

describe("a command's live output", () => {
  it("hides a key that arrives in two pieces", async () => {
    const server = await openServer(() => say("ok"), { localCommands: true });
    server.engine.vault.putSecret("alice", "demos", "API_KEY", "hunter2-secret-value");
    server.engine.vmPool.botWorkspaceDir("alice", "demos");
    const env = server.engine.vmPool.resolveEnv({ ownerId: "alice", botId: "demos" });
    const parts: string[] = [];
    const command = "printf 'key hunter2-'; sleep 0.2; printf 'secret-value end'; sleep 0.2; printf ' and hunter2-'";
    await env.exec(command, { onOutput: (text) => void parts.push(text) }, BACKGROUND_CONTEXT);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.join("")).toBe("key [redacted] end and hunter2-");
  });
});
