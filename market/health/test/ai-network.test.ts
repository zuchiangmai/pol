import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { complete } from "../src/client/lib/ai/call.ts";
import { type Channel, establish } from "../src/client/lib/ai/channel.ts";

vi.mock("aci-verifier", async (real) => ({
  ...(await real<typeof import("aci-verifier")>()),
  createE2eeFetch: (o: { fetch: typeof fetch }) => o.fetch,
}));

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const CHANNEL = { model: "m", pinned: [], digest: "" } as Partial<Channel> as Channel;
const REQ = { messages: [{ role: "user" as const, content: "hello" }] };
const LINE = `data: ${JSON.stringify({ choices: [{ delta: { content: "Hi" }, finish_reason: "stop" }] })}\n\n`;
const hang = () => new Promise<Response>(() => {});
const reply = (body: BodyInit) => new Response(body, { headers: { "x-receipt-id": "r-1", "content-type": "text/event-stream" } });
const codeOf = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: { code?: string }) => e.code,
  );

describe("a network that stops answering", () => {
  it("ends the verification of the AI service as a network error instead of waiting for ever", async () => {
    const code = codeOf(establish({ fetch: hang }));
    await vi.advanceTimersByTimeAsync(90_000);
    expect(await code).toBe("network");
  });

  it("ends the wait for a receipt as a network error, and gives no answer without one", async () => {
    const code = codeOf(complete(CHANNEL, "k", REQ, { fetch: async (u) => (u.includes("/receipts/") ? hang() : reply(LINE)) }));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await code).toBe("network");
  });

  it("ends an answer that never starts, or stops half way, as a network error", async () => {
    const halfway = new ReadableStream<Uint8Array>({ start: (c) => c.enqueue(new TextEncoder().encode(LINE)) });
    const never = codeOf(complete(CHANNEL, "k", REQ, { fetch: hang }));
    const stopped = codeOf(complete(CHANNEL, "k", REQ, { fetch: async () => reply(halfway) }));
    await vi.advanceTimersByTimeAsync(121_000);
    expect(await never).toBe("network");
    expect(await stopped).toBe("network");
  });

  it("a receipt that can't be reached is a network error", async () => {
    const fetch = async (u: string) => (u.includes("/receipts/") ? Promise.reject(new TypeError("Failed to fetch")) : reply(LINE));
    expect(await codeOf(complete(CHANNEL, "k", REQ, { fetch }))).toBe("network");
  });

  it("a connection dropped in the middle of the answer is a network error, and a malformed answer is not", async () => {
    let n = 0;
    const dropped = new ReadableStream<Uint8Array>({
      pull(c) {
        if (n++) c.error(new TypeError("network error"));
        else c.enqueue(new TextEncoder().encode(LINE));
      },
    });
    expect(await codeOf(complete(CHANNEL, "k", REQ, { fetch: async () => reply(dropped) }))).toBe("network");
    expect(await codeOf(complete(CHANNEL, "k", REQ, { fetch: async () => reply("data: {broken\n\n") }))).toBe("e2ee");
  });

  it("a refused receipt still fails the answer's verification", async () => {
    const fetch = async (u: string) => (u.includes("/receipts/") ? new Response("", { status: 500 }) : reply(LINE));
    expect((await complete(CHANNEL, "k", REQ, { fetch })).receipt.ok).toBe(false);
  });
});
