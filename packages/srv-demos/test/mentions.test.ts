import { describe, expect, it } from "vitest";
import { mentioned } from "../src/mentions.ts";
import { openServer, say } from "./support.ts";

const bots = [
  { id: "demos", names: ["demos", "小助手"] },
  { id: "writer", names: ["writer", "Night Writer"] },
  { id: "write", names: ["write"] },
  { id: "helper", names: ["小助"] },
];
const named = (text: string) => mentioned(text, bots).map(({ id }) => id);

describe("naming a Bot in a message", () => {
  it("knows it by its ID or its name, in any script", () => {
    expect(named("@writer please draft")).toEqual(["writer"]);
    expect(named("ask @Night Writer, then @demos.")).toEqual(["demos", "writer"]);
    expect(named("请@小助手看一下")).toEqual(["demos"]);
    expect(named("@小助 and @WRITE")).toEqual(["write", "helper"]);
    expect(named("@all good morning")).toEqual(["demos", "writer", "write", "helper"]);
  });

  it("does not take an address, a link or code for a name", () => {
    expect(named("mail alice@writer.example")).toEqual([]);
    expect(named("https://example.org/@demos")).toEqual([]);
    expect(named("run `@demos`")).toEqual([]);
    expect(named("no one here")).toEqual([]);
  });

  it("has only the named Bots answer in a shared thread, and its own Bot when none is named", async () => {
    const server = await openServer((seen) => say(seen.system.includes("I write") ? "writer here" : "demos here"));
    server.bots.update({ ownerId: "alice", botId: "writer", displayName: "小作家", soul: "I write." });
    const { threadId } = server.threads.create({
      ownerId: "alice",
      members: [{ memberKind: "bot", ownerId: "alice", botId: "writer" }],
    });
    const answers = async (text: string) => {
      const { cursor } = await server.threads.get({ threadId });
      await server.threads.send({ ownerId: "alice", threadId, text });
      await server.waitForThreadIdle(threadId);
      const { messages } = await server.threads.get({ threadId, afterSeq: cursor });
      return messages.filter((message) => message.role === "bot").map((message) => message.authorBotId);
    };
    expect(await answers("Hello.")).toEqual(["demos"]);
    expect(await answers("@writer your turn")).toEqual(["writer"]);
    expect(await answers("请@小作家来写")).toEqual(["writer"]);
    expect((await answers("@all report")).sort()).toEqual(["demos", "writer"]);
  });
});
