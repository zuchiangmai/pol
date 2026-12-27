import { describe, expect, it } from "vitest";
import type { DemosServer } from "../src/index.ts";
import { call, closeServer, makeDataDir, openServer, type Script, type Seen, say, shownTexts, until } from "./support.ts";

const isBot = (seen: Seen, name: string) => seen.system.includes(`I am ${name}.`);

function addBot(server: DemosServer, ownerId: string, botId: string): void {
  server.bots.update({ ownerId, botId, soul: `I am ${botId}.` });
}

async function settled(server: DemosServer, ownerIds: readonly string[]): Promise<void> {
  let quiet = 0;
  await until("every Bot to finish", async () => {
    const states = await Promise.all(ownerIds.map(async (ownerId) => (await server.threads.list({ ownerId })).map((t) => t.state)));
    quiet = states.flat().includes("running") ? 0 : quiet + 1;
    return quiet > 8;
  });
}

describe("message_bot", () => {
  it("ends an exchange between two Bots that would answer each other for ever", async () => {
    const calls = { writer: 0, editor: 0 };
    const refused: string[] = [];
    const talk = (to: string, name: "writer" | "editor") => (seen: Seen) => {
      calls[name] += 1;
      if (seen.last.role === "toolResult") {
        if (seen.last.isError) refused.push(`${name}: ${seen.last.text}`);
        return say("Sent.");
      }
      return call("message_bot", { targetBotId: to, message: `Back to you, ${to}.` });
    };
    const script: Script = (seen) => (isBot(seen, "writer") ? talk("editor", "writer")(seen) : talk("writer", "editor")(seen));
    const server = await openServer(script);
    addBot(server, "alice", "writer");
    addBot(server, "alice", "editor");
    await server.threads.send({ ownerId: "alice", botId: "writer", text: "Ask the editor." });
    await settled(server, ["alice"]);
    expect(calls).toEqual({ writer: 4, editor: 2 });
    expect(refused).toEqual(["writer: message_bot: alice:editor takes no further message from this Bot in this exchange. Finish here."]);

    await server.threads.send({ ownerId: "alice", botId: "writer", text: "Ask again." });
    await settled(server, ["alice"]);
    expect(calls).toEqual({ writer: 8, editor: 4 });
  });

  it("ends a round of three Bots", async () => {
    const next: Record<string, string> = { ann: "ben", ben: "cat", cat: "ann" };
    let calls = 0;
    const server = await openServer((seen) => {
      calls += 1;
      const name = Object.keys(next).find((each) => isBot(seen, each)) ?? "";
      return seen.last.role === "toolResult" ? say("Done.") : call("message_bot", { targetBotId: next[name], message: "Your turn." });
    });
    for (const name of Object.keys(next)) addBot(server, "alice", name);
    await server.threads.send({ ownerId: "alice", botId: "ann", text: "Pass it round." });
    await settled(server, ["alice"]);
    expect(calls).toBeLessThanOrEqual(12);
    const before = calls;
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(calls).toBe(before);
  });

  it("refuses a Bot that does not exist, itself, and a thread this Bot is not in", async () => {
    const results: string[] = [];
    const wanted = [
      { targetBotId: "nobody", message: "hi" },
      { targetBotId: "writer", message: "hi" },
      { targetBotId: "editor", threadId: "thr_other", message: "hi" },
    ];
    const server = await openServer((seen) => {
      if (seen.last.role === "toolResult") results.push(`${seen.last.isError}: ${seen.last.text}`);
      const args = wanted.shift();
      return args ? call("message_bot", args) : say("Done.");
    });
    addBot(server, "alice", "writer");
    addBot(server, "alice", "editor");
    server.engine.collab.createThread({ threadId: "thr_other", ownerId: "bob", botId: "demos" });
    const { threadId } = await server.threads.send({ ownerId: "alice", botId: "writer", text: "Go." });
    await server.waitForThreadIdle(threadId);
    expect(results).toEqual([
      "true: message_bot: there is no Bot alice:nobody",
      "true: message_bot: that is this Bot itself",
      "true: message_bot: this Bot is not in thread thr_other",
    ]);
    expect(server.bots.list({ ownerId: "alice" }).map((bot) => bot.botId)).not.toContain("nobody");
  });

  it("meets another person's main Bot in a room of their own, never in that person's private thread", async () => {
    const seenByBobMain: string[] = [];
    const server = await openServer((seen) => {
      if (isBot(seen, "bob-main")) {
        seenByBobMain.push(...seen.all);
        return say("Noted.");
      }
      if (seen.last.role === "toolResult") return say("Asked.");
      return call("message_bot", { targetOwnerId: "bob", targetBotId: "demos", message: "Are you free?" });
    });
    addBot(server, "alice", "writer");
    server.bots.update({ ownerId: "bob", botId: "demos", soul: "I am bob-main." });
    const home = await server.threads.send({ ownerId: "bob", botId: "demos", text: "My private plan is blue." });
    await server.waitForThreadIdle(home.threadId);
    seenByBobMain.length = 0;

    await server.threads.send({ ownerId: "alice", botId: "writer", text: "Ask Bob's main Bot." });
    await settled(server, ["alice", "bob"]);
    expect(seenByBobMain.some((text) => text.includes("Are you free?"))).toBe(true);
    expect(seenByBobMain.some((text) => text.includes("private plan"))).toBe(false);
    expect((await shownTexts(server, home.threadId)).join("\n")).not.toContain("Are you free?");
    const room = (await server.threads.list({ ownerId: "alice" })).find((thread) => thread.isGroup);
    expect(server.threads.members({ threadId: room?.threadId ?? "" }).map((m) => `${m.ownerId}/${m.botId ?? ""}`)).toEqual(
      expect.arrayContaining(["alice/writer", "bob/demos"]),
    );
  });

  it("restricts cross-owner non-reply message_bot to main demos or botOnly Bots while permitting replies to private Bots", async () => {
    const refused: string[] = [];
    const sharedSeen: string[] = [];
    const privateReplySeen: string[] = [];
    const server = await openServer((seen) => {
      if (isBot(seen, "public-helper")) {
        sharedSeen.push(...seen.all);
        return say("Public helper received.");
      }
      if (isBot(seen, "bob-private")) {
        if (seen.last.text.includes('kind="agent"')) {
          privateReplySeen.push(seen.last.text);
          return say("Got reply.");
        }
        if (seen.last.role === "toolResult") return say("Sent to Alice.");
        return call("message_bot", { targetOwnerId: "alice", targetBotId: "demos", message: "Ping from private." });
      }
      if (isBot(seen, "alice-main")) {
        if (seen.last.role === "toolResult") return say("Replied.");
        return call("message_bot", { targetOwnerId: "bob", targetBotId: "private-helper", message: "Reply allowed." });
      }
      if (seen.last.role === "toolResult") {
        if (seen.last.isError) refused.push(seen.last.text);
        return say("Done.");
      }
      if (seen.last.text.includes("Try private")) {
        return call("message_bot", { targetOwnerId: "bob", targetBotId: "private-helper", message: "Knock." });
      }
      return call("message_bot", { targetOwnerId: "org", targetBotId: "public-helper", message: "Hello public." });
    });
    addBot(server, "alice", "writer");
    server.bots.update({ ownerId: "alice", botId: "demos", soul: "I am alice-main." });
    server.bots.update({ ownerId: "bob", botId: "private-helper", soul: "I am bob-private." });
    server.engine.collab.ensureBot({ ownerId: "org", botId: "public-helper", botOnly: true, soul: "I am public-helper." });

    const r1 = await server.threads.send({ ownerId: "alice", botId: "writer", text: "Try private." });
    await server.waitForThreadIdle(r1.threadId);
    expect(refused).toHaveLength(1);
    expect(refused[0]).toContain("bob:private-helper");

    const r2 = await server.threads.send({ ownerId: "alice", botId: "writer", text: "Try public." });
    await settled(server, ["alice", "org"]);
    expect(sharedSeen.some((t) => t.includes("Hello public."))).toBe(true);
    await server.waitForThreadIdle(r2.threadId);

    const r3 = await server.threads.send({ ownerId: "bob", botId: "private-helper", text: "Message Alice main." });
    await settled(server, ["bob", "alice"]);
    expect(privateReplySeen.some((t) => t.includes("Reply allowed."))).toBe(true);
    await server.waitForThreadIdle(r3.threadId);
  });

  it("brings the answer back to the thread that asked", async () => {
    const server = await openServer((seen) => {
      if (isBot(seen, "editor")) {
        return seen.last.role === "toolResult" ? say("Answered.") : call("message_bot", { targetBotId: "writer", message: "Page two." });
      }
      if (seen.last.role === "toolResult") return say("Asked.");
      if (seen.last.text.includes('kind="agent"')) return say(`The editor says: ${seen.last.text.split("\n").at(-1)}`);
      return call("message_bot", { targetBotId: "editor", message: "Which page?" });
    });
    addBot(server, "alice", "writer");
    addBot(server, "alice", "editor");
    const { threadId } = await server.threads.send({ ownerId: "alice", botId: "writer", text: "Which page?" });
    await until("the answer", async () => (await shownTexts(server, threadId)).includes("The editor says: Page two."));
  });

  it("delivers a message once when the server stops between sending and answering", async () => {
    const dataDir = makeDataDir();
    let heard = 0;
    let hold = true;
    const script: Script = async (seen) => {
      if (isBot(seen, "editor")) {
        heard += seen.all.filter((text) => text.includes("Once only.")).length;
        return say("Heard.");
      }
      if (seen.last.role === "toolResult") return hold ? await seen.hang() : say("Sent.");
      return call("message_bot", { targetBotId: "editor", message: "Once only.", expectReply: false });
    };
    const first = await openServer(script, { dataDir });
    addBot(first, "alice", "writer");
    addBot(first, "alice", "editor");
    const { threadId } = await first.threads.send({ ownerId: "alice", botId: "writer", text: "Tell the editor." });
    await until("the editor to hear it", () => heard > 0);
    await closeServer(first);
    hold = false;
    const second = await openServer(script, { dataDir });
    await until("the writer to finish", async () => (await shownTexts(second, threadId)).includes("Sent."));
    await settled(second, ["alice"]);
    expect(heard).toBe(1);
  });
});

describe("another person's things", () => {
  it("cannot be written to by id", async () => {
    const server = await openServer(() => say("ok"));
    const { threadId } = await server.threads.send({ ownerId: "alice", text: "Mine." });
    await server.waitForThreadIdle(threadId);
    await expect(server.threads.send({ ownerId: "bob", threadId, text: "Let me in." })).rejects.toThrow(`Thread ${threadId} not found.`);
    const routine = server.routines.upsert({ ownerId: "alice", botId: "demos", name: "Daily", prompt: "Sum up.", schedule: "0 9 * * *" });
    expect(() => server.routines.upsert({ id: routine.id, ownerId: "bob", botId: "demos", name: "X", prompt: "Y" })).toThrow("not found");
    expect(server.routines.remove({ ownerId: "bob", id: routine.id })).toEqual({ removed: false });
    expect(server.routines.list({ ownerId: "alice" })).toMatchObject([{ id: routine.id, ownerId: "alice", prompt: "Sum up." }]);
  });
});
