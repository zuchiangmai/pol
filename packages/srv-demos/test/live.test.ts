import { describe, expect, it } from "vitest";
import { createDemosHttpHandler, type DemosServer } from "../src/index.ts";
import { LiveThread, type PiMessage, type PiSessionView, stripSenderEnvelope } from "../src/live-client.ts";
import { call, openServer, say, until } from "./support.ts";

const texts = (messages: readonly PiMessage[]) =>
  messages.map((message) => stripSenderEnvelope(message.parts.map((part) => ("text" in part ? part.text : "")).join("")).trim());

function network(server: DemosServer) {
  const handler = createDemosHttpHandler(server, (req) => req.headers.get("who") ?? undefined);
  const state = { online: true, loseAnswers: 0, requests: [] as string[], cuts: new Set<AbortController>() };
  const send: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const { pathname, search } = new URL(request.url);
    state.requests.push(`${pathname.split("/").at(-1)}${search}`);
    if (!state.online) throw new TypeError("Failed to fetch");
    const response = await handler(request);
    if (request.method === "POST") {
      if (state.loseAnswers === 0) return response;
      state.loseAnswers -= 1;
      throw new TypeError("Failed to fetch");
    }
    if (!response.body) return response;
    const cut = new AbortController();
    state.cuts.add(cut);
    init?.signal?.addEventListener("abort", () => cut.abort());
    const reader = response.body.getReader();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        cut.signal.addEventListener("abort", () => {
          state.cuts.delete(cut);
          controller.error(new TypeError("network error"));
          void reader.cancel();
        });
      },
      async pull(controller) {
        const { done, value } = await reader.read();
        if (cut.signal.aborted) return;
        if (done) controller.close();
        else controller.enqueue(value);
      },
    });
    return new Response(body, response);
  };
  return {
    state,
    fetch: send,
    cut(): void {
      state.online = false;
      for (const each of [...state.cuts]) each.abort();
    },
  };
}

function open(net: ReturnType<typeof network>, threadId: string, who = "alice") {
  const views: PiSessionView[] = [];
  const thread = new LiveThread({
    baseUrl: "http://127.0.0.1/demos",
    threadId,
    headers: () => ({ who }),
    onChange: (view) => views.push(view),
    fetch: net.fetch,
  });
  return { thread, views };
}

describe("a live thread", () => {
  it("shows a running tool and the answer as they happen, the same as someone who joins after", async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const server = await openServer(
      async (seen) => {
        if (seen.last.role !== "toolResult") return call("bash", { command: "echo hello" });
        await Promise.race([held, seen.hang()]);
        return say("It printed hello.");
      },
      { localCommands: true },
    );
    const { threadId } = server.threads.create({ ownerId: "alice" });
    const net = network(server);
    const { thread, views } = open(net, threadId);
    await thread.send("Run it.");
    const result = () => thread.view.messages.flatMap((message) => message.parts.filter((part) => part.type === "tool-result"))[0];
    const printed = await until("the tool's result", result);
    expect(printed).toMatchObject({ name: "bash", error: false });
    expect(JSON.stringify(printed)).toContain("hello");
    expect(thread.view.running).toBe(true);
    expect(views.some((view) => view.tools.some((tool) => tool.name === "bash" && !tool.parked))).toBe(true);
    release();
    await until("the answer", () => !thread.view.running && texts(thread.view.messages).includes("It printed hello."));

    const late = open(net, threadId);
    await until("the late joiner", () => late.thread.view.messages.length === thread.view.messages.length);
    expect(late.thread.view.messages).toEqual(thread.view.messages);
    thread.close();
    late.thread.close();
  });

  it("gets only what it missed after a dropped connection", async () => {
    const server = await openServer((seen) => say(`Re: ${stripSenderEnvelope(seen.last.text)}`));
    const { threadId } = server.threads.create({ ownerId: "alice" });
    const net = network(server);
    const { thread } = open(net, threadId);
    await thread.send("One.");
    await until("the first answer", () => texts(thread.view.messages).includes("Re: One."));

    net.cut();
    await server.threads.send({ ownerId: "alice", threadId, text: "Two, from the phone." });
    await server.waitForThreadIdle(threadId);
    expect(texts(thread.view.messages)).not.toContain("Two, from the phone.");
    net.state.online = true;
    thread.retryNow();
    await until("what it missed", () => texts(thread.view.messages).includes("Re: Two, from the phone."));
    expect(texts(thread.view.messages)).toEqual(["One.", "Re: One.", "Two, from the phone.", "Re: Two, from the phone."]);
    expect(net.state.requests.filter((request) => request.startsWith("live")).at(-1)).toMatch(/^live\?from=\d+$/);
    thread.close();
  });

  it("opens on the same conversation the first message starts, and leaves alone whom the Bot works for", async () => {
    const server = await openServer(() => say("Hello."));
    const { threadId } = server.threads.create({ ownerId: "alice" });
    server.threads.members({ threadId, add: [{ memberKind: "user", ownerId: "bob" }] });
    const [watched, sent] = await Promise.all([
      server.engine.threadConversation(threadId),
      server.engine.sendToThread({ ownerId: "bob", askerId: "bob", threadId, text: "Hi." }),
    ]);
    expect(Number(watched.id)).toBe(sent.conversationId);
    await server.engine.threadConversation(threadId);
    expect(server.engine.collab.getContext(threadId, "alice", "demos")?.askerId).toBe("bob");
    await server.waitForThreadIdle(threadId);
  });

  it("sends a message again when its answer was lost, and the Bot still hears it once", async () => {
    let heard = 0;
    const server = await openServer(() => {
      heard += 1;
      return say("Heard.");
    });
    const { threadId } = server.threads.create({ ownerId: "alice" });
    const net = network(server);
    const { thread } = open(net, threadId);
    await until("the connection", () => net.state.requests.length > 0);
    net.state.loseAnswers = 1;
    const sent = thread.send("Only once.");
    await sent;
    await server.waitForThreadIdle(threadId);
    await until("the answer", () => texts(thread.view.messages).includes("Heard."));
    expect(net.state.requests.filter((request) => request === "send")).toHaveLength(2);
    expect(heard).toBe(1);
    expect(texts(thread.view.messages)).toEqual(["Only once.", "Heard."]);
    thread.close();
  });

  it("keeps a message written offline until it is back, and tells when the server refuses one", async () => {
    const server = await openServer(() => say("Heard."));
    const { threadId } = server.threads.create({ ownerId: "alice" });
    const net = network(server);
    net.state.online = false;
    const { thread } = open(net, threadId);
    let taken = false;
    const sent = thread.send("Written on the train.").then(() => {
      taken = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(taken).toBe(false);
    net.state.online = true;
    thread.retryNow();
    await sent;
    await until("the answer", () => texts(thread.view.messages).includes("Heard."));
    thread.close();

    const stranger = open(net, threadId, "bob");
    await expect(stranger.thread.send("Let me in.")).rejects.toThrow("not found");
    stranger.thread.close();
  });

  it("loads earlier entries by page", async () => {
    const server = await openServer((seen) => say(`Re: ${stripSenderEnvelope(seen.last.text)}`));
    const { threadId } = server.threads.create({ ownerId: "alice" });
    for (let i = 1; i <= 70; i++) {
      await server.threads.send({ ownerId: "alice", threadId, text: `Message ${i}.` });
      await server.waitForThreadIdle(threadId);
    }
    const net = network(server);
    const { thread } = open(net, threadId);
    await until("the first view", () => texts(thread.view.messages).includes("Re: Message 70."));
    expect(texts(thread.view.messages)).not.toContain("Message 1.");
    while (thread.view.earlier) await thread.loadEarlier();
    const all = texts(thread.view.messages);
    expect(all).toHaveLength(140);
    expect(all.slice(0, 2)).toEqual(["Message 1.", "Re: Message 1."]);
    thread.close();
  });
});
