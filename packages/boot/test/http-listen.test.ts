import { get, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { listen } from "@pol/boot/http";
import { afterEach, expect, test } from "vitest";

const servers: Server[] = [];
const uncaught: unknown[] = [];
const onUncaught = (err: unknown): void => {
  uncaught.push(err);
};

afterEach(async () => {
  process.off("uncaughtException", onUncaught);
  uncaught.length = 0;
  await Promise.all(
    servers.splice(0).map(
      (s) =>
        new Promise<void>((resolve) => {
          s.close(() => resolve());
          s.closeAllConnections();
        }),
    ),
  );
});

async function serve(handler: (req: Request) => Promise<Response>): Promise<string> {
  process.on("uncaughtException", onUncaught);
  const server = await listen(async (req) => {
    if (new URL(req.url).pathname === "/ok") return new Response("ok");
    return handler(req);
  }, 0);
  servers.push(server);
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 100));
}

test("a response body stream that errors mid-body does not crash the server", async () => {
  const origin = await serve(
    async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("first"));
            setTimeout(() => controller.error(new DOMException("The operation was aborted", "AbortError")), 20);
          },
        }),
      ),
  );
  const outcome = await fetch(`${origin}/broken`, { signal: AbortSignal.timeout(2_000) })
    .then((r) => r.text())
    .catch((err: unknown) => err);
  expect(outcome).toBeInstanceOf(Error);
  expect((outcome as Error).name).not.toBe("TimeoutError");
  await settle();
  expect(uncaught).toEqual([]);
  expect(await (await fetch(`${origin}/ok`)).text()).toBe("ok");
});

function streamUntilAborted(signal: AbortSignal): ReadableStream<Uint8Array> {
  const source = new Readable({ read() {} });
  source.push(Buffer.from("first"));
  if (signal.aborted) source.destroy();
  else signal.addEventListener("abort", () => source.destroy(), { once: true });
  return Readable.toWeb(source) as ReadableStream<Uint8Array>;
}

test("a client that aborts mid-body does not crash the server", async () => {
  const origin = await serve(async (req) => new Response(streamUntilAborted(req.signal)));
  await new Promise<void>((resolve) => {
    const req = get(`${origin}/slow`, (res) => {
      res.once("data", () => req.destroy());
    });
    req.on("close", () => resolve());
    req.on("error", () => undefined);
  });
  await settle();
  expect(uncaught).toEqual([]);
  expect(await (await fetch(`${origin}/ok`)).text()).toBe("ok");
});

test("a client that aborts before the handler answers does not crash the server", async () => {
  let arrived: () => void = () => undefined;
  const reached = new Promise<void>((resolve) => {
    arrived = resolve;
  });
  const origin = await serve(async (req) => {
    const response = new Response(streamUntilAborted(req.signal));
    arrived();
    await new Promise((resolve) => req.signal.addEventListener("abort", resolve, { once: true }));
    return response;
  });
  await new Promise<void>((resolve) => {
    const req = get(`${origin}/late`);
    req.on("error", () => undefined);
    req.on("close", () => resolve());
    void reached.then(() => req.destroy());
  });
  await settle();
  expect(uncaught).toEqual([]);
  expect(await (await fetch(`${origin}/ok`)).text()).toBe("ok");
});
