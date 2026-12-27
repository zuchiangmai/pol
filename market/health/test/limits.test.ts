import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { keepAsking } from "../src/client/devices/station-flow.ts";
import { inTime, isLate, lockInTime, timedFetch, untilStopped } from "../src/client/lib/limits.ts";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const failure = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: unknown) => e,
  );

const deaf = (_: unknown, init?: RequestInit) =>
  new Promise<Response>((_ok, no) => init?.signal?.addEventListener("abort", () => no(init.signal?.reason)));

it("a request nobody answers fails after its limit", async () => {
  vi.stubGlobal("fetch", deaf);
  const usual = failure(timedFetch("https://x.test/"));
  const short = failure(timedFetch("https://x.test/", { limitMs: 1_000 }));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(isLate(await short)).toBe(true);
  await vi.advanceTimersByTimeAsync(59_000);
  expect(isLate(await usual)).toBe(true);
});

it("the limit still counts while the body is being read, and the caller can still stop it", async () => {
  let signal: AbortSignal | null | undefined;
  vi.stubGlobal("fetch", async (_: unknown, init?: RequestInit) => {
    signal = init?.signal;
    return new Response("");
  });
  await timedFetch("https://x.test/");
  await vi.advanceTimersByTimeAsync(60_000);
  expect(signal?.aborted).toBe(true);
  const stop = new AbortController();
  await timedFetch("https://x.test/", { signal: stop.signal });
  expect(signal?.aborted).toBe(false);
  stop.abort();
  expect(signal?.aborted).toBe(true);
});

it("work that never ends is given up, and work that ends in time is kept", async () => {
  const never = failure(inTime(new Promise(() => {}), 500));
  expect(await inTime(Promise.resolve(3), 500)).toBe(3);
  await vi.advanceTimersByTimeAsync(500);
  expect(isLate(await never)).toBe(true);
});

it("stopping ends work that does not listen, and work that ends by itself keeps its own result", async () => {
  const stop = new AbortController();
  const deafWork = untilStopped(new Promise<string>(() => {}), stop.signal, 3_000, () => "stopped");
  const polite = untilStopped(new Promise<string>((ok) => setTimeout(() => ok("said"), 1_000)), stop.signal, 3_000, () => "stopped");
  stop.abort();
  await vi.advanceTimersByTimeAsync(3_000);
  expect(await deafWork).toBe("stopped");
  expect(await polite).toBe("said");
});

it("a lock that is never given up is waited for only so long, and holding one has no limit", async () => {
  const request = (free: boolean) => ({
    request: (_: string, o: { signal: AbortSignal }, fn: () => Promise<unknown>) =>
      free ? fn() : new Promise((_ok, no) => o.signal.addEventListener("abort", () => no(o.signal.reason))),
  });
  const held = failure(lockInTime(request(false) as Partial<LockManager> as LockManager, "a", async () => 1, 2_000));
  const slow = lockInTime(
    request(true) as Partial<LockManager> as LockManager,
    "a",
    () => new Promise((ok) => setTimeout(() => ok("done"), 9_000)),
    2_000,
  );
  await vi.advanceTimersByTimeAsync(9_000);
  expect(isLate(await held)).toBe(true);
  expect(await slow).toBe("done");
});

it("a check for a result that throws is asked again", async () => {
  let asked = 0;
  const stop = keepAsking(
    async () => {
      if (++asked === 1) throw new Error("lost");
      return "got";
    },
    () => "stop",
    { visible: () => true, onVisible: () => () => {} },
  );
  await vi.advanceTimersByTimeAsync(120_000);
  expect(asked).toBe(2);
  stop();
});
