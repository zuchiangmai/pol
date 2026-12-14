import { describe, expect, test } from "vitest";
import { liveEvents } from "../src/index.ts";

describe("liveEvents stream cancellation and abort handling", () => {
  test("cancels the underlying ReadableStream when iteration stops early", async () => {
    let streamCancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const line = `data: ${JSON.stringify({ cid: "bafy1", by: "did:zu:alice", type: "pol/note" })}\n\n`;
        controller.enqueue(new TextEncoder().encode(line));
      },
      cancel() {
        streamCancelled = true;
      },
    });
    const gen = liveEvents(
      "http://host.test/.well-known/zu-live",
      undefined,
      async () => new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } }),
    );
    const first = await gen.next();
    expect(first.done).toBe(false);
    expect(first.value).toMatchObject({ cid: "bafy1", by: "did:zu:alice", type: "pol/note" });
    await gen.return(undefined);
    expect(streamCancelled).toBe(true);
  });

  test("settles promptly and cancels the stream when signal aborts mid-read", async () => {
    let streamCancelled = false;
    const ctrl = new AbortController();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(": open\n\n"));
      },
      cancel() {
        streamCancelled = true;
      },
    });
    const gen = liveEvents(
      "http://host.test/.well-known/zu-live",
      ctrl.signal,
      async () => new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } }),
    );
    const pendingNext = gen.next();
    await new Promise((resolve) => setTimeout(resolve, 15));
    ctrl.abort();
    const outcome = await Promise.race([
      pendingNext.then((res) => (res.done ? "done" : "event")),
      new Promise<"hung">((resolve) => setTimeout(() => resolve("hung"), 100)),
    ]);
    expect(outcome).toBe("done");
    expect(streamCancelled).toBe(true);
  });

  test("propagates stream read errors without masking them during cleanup", async () => {
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new Error("boom"));
      },
    });
    const gen = liveEvents(
      "http://host.test/.well-known/zu-live",
      undefined,
      async () => new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } }),
    );
    await expect(gen.next()).rejects.toThrow("boom");
  });
});
