import { encode } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { type LinkError, LinkService, type LinkState, stepOf, wordOfStatus } from "../src/index.ts";

const CONFIG = {
  origin: "http://host.test",
  deadlineMs: 200,
  downAfterMs: 30,
  retryBaseMs: 5,
  retryMaxMs: 20,
  probe: "/.well-known/zu-svc",
};

let device: Context;
let answers: (() => Response | Promise<Response>)[];
let probe: () => Response | Promise<Response>;
let asked: string[];
let states: LinkState[];

const text = (status: number, body: string) => () =>
  new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8" } });
const lost = () => Promise.reject(new TypeError("fetch failed"));
const failure = (work: Promise<unknown>): Promise<LinkError> =>
  work.then(
    () => {
      throw new Error("the request succeeded");
    },
    (err: LinkError) => err,
  );

beforeEach(async () => {
  answers = [text(200, "ok")];
  probe = text(200, "ok");
  asked = [];
  states = [];
  device = new Context();
  device.on("link/fetch", (request) => {
    const path = new URL(request.url).pathname;
    asked.push(`${request.method} ${path}`);
    if (path === CONFIG.probe) return Promise.resolve(probe());
    const next = answers.length > 1 ? answers.shift() : answers[0];
    return Promise.resolve((next as () => Response | Promise<Response>)());
  });
  device.on("link/state", (state) => void states.push(state));
  await device.use(LinkService, CONFIG);
});

afterEach(async () => {
  await device.fiber.dispose();
  vi.useRealTimers();
});

test("each word has one next step, and a word that is not known is refused like deny", () => {
  expect(["busy", "offline", "timeout"].map(stepOf)).toEqual(["wait", "wait", "wait"]);
  expect(stepOf("stale")).toBe("again");
  expect(["full", "big", "auth"].map(stepOf)).toEqual(["you", "you", "you"]);
  expect(["deny", "bad", "none", "a-new-word"].map(stepOf)).toEqual(["no", "no", "no", "no"]);
  expect(stepOf("broken")).toBe("bug");
});

test("an answer without a word is read by its status; on an endpoint every host has, not found means not yet", () => {
  expect([500, 502, 503, 504, 429].map((s) => wordOfStatus(s))).toEqual(["busy", "busy", "busy", "busy", "busy"]);
  expect(wordOfStatus(0)).toBe("offline");
  expect(wordOfStatus(404)).toBe("none");
  expect(wordOfStatus(404, true)).toBe("busy");
  expect([400, 401, 403, 413].map((s) => wordOfStatus(s))).toEqual(["bad", "auth", "deny", "big"]);
});

test("the host's own word is in the body; a proxy's plain text is read by its status, whatever it says", async () => {
  answers = [() => new Response(encode({ err: "full", text: "the allowance is used up" }).slice(), { status: 429 })];
  const full = await failure(device.link.request("/.well-known/zu-svc/a/b", { method: "POST" }));
  expect(full).toMatchObject({ word: "full", step: "you", status: 429 });
  expect(full.message).toBe("You’ve used up your storage in this city.");
  expect(full.detail).toContain("the allowance is used up");

  answers = [text(500, "Internal server error\n")];
  const proxy = await failure(device.link.request("/.well-known/zu-recs", { method: "POST" }));
  expect(proxy).toMatchObject({ word: "busy", step: "wait", status: 500 });
  expect(proxy.detail).toContain("Internal server error");
});

test("a request that may be repeated is tried again while the failure is of the waiting kind, and nobody sees the gap", async () => {
  answers = [text(503, "starting"), lost, text(200, "there")];
  const res = await device.link.request("/.well-known/zu-recs?type=a/b");
  expect(await res.text()).toBe("there");
  expect(asked.filter((a) => a === "GET /.well-known/zu-recs")).toHaveLength(3);
  expect(device.link.state).toBe("up");
});

test("a request that changes something is sent once unless the caller says it may be repeated", async () => {
  answers = [text(503, "starting"), text(200, "there")];
  expect(await failure(device.link.request("/.well-known/zu-svc/a/b", { method: "POST" }))).toMatchObject({ word: "busy" });
  answers = [text(503, "starting"), text(200, "there")];
  expect((await device.link.request("/.well-known/zu-recs", { method: "POST" }, { retry: true })).status).toBe(200);
});

test("a failure that waiting will not mend is not tried again", async () => {
  answers = [text(400, "by is not a DID")];
  expect(await failure(device.link.request("/.well-known/zu-recs?by=x"))).toMatchObject({ word: "bad", step: "no" });
  expect(asked).toHaveLength(1);
});

test("a host that does not answer in time is a timeout, of the waiting kind", async () => {
  answers = [() => new Promise<Response>(() => {})];
  const late = await failure(device.link.request("/.well-known/zu-recs?type=a/b", {}, { deadlineMs: 30, retry: false }));
  expect(late).toMatchObject({ word: "timeout", step: "wait", status: 0 });
});

test("after failing for long enough the link is down: requests fail at once, one probe keeps asking, and the link comes back by itself", async () => {
  answers = [lost];
  probe = lost;
  await failure(device.link.request("/.well-known/zu-recs?type=a/b", {}, { deadlineMs: 20 }));
  expect(states[0]).toBe("retrying");
  await vi.waitFor(() => expect(device.link.state).toBe("down"));

  const before = asked.length;
  const refused = await failure(device.link.request("/.well-known/zu-recs?type=a/b"));
  expect(refused).toMatchObject({ word: "offline", step: "wait" });
  expect(asked.slice(before).every((a) => a === "GET /.well-known/zu-svc")).toBe(true);

  answers = [text(404, "not found")];
  probe = text(404, "not found");
  await vi.waitFor(() => expect(device.link.state).toBe("up"));
  expect(states).toEqual(["retrying", "down", "up"]);
  expect((await failure(device.link.request("/.well-known/zu-recs?by=x"))).word).toBe("none");
});

test("a successful request cancels a scheduled probe without disabling recovery on a later outage", async () => {
  vi.useFakeTimers();
  probe = text(503, "unavailable");
  device.link.lost();
  await device.link.request("/.well-known/zu-recs");
  await vi.advanceTimersByTimeAsync(CONFIG.downAfterMs + CONFIG.retryMaxMs);
  expect(asked).toEqual(["GET /.well-known/zu-recs"]);
  expect(states).toEqual(["retrying", "up"]);

  probe = text(200, "back");
  device.link.lost();
  await vi.advanceTimersByTimeAsync(CONFIG.retryBaseMs);
  expect(states).toEqual(["retrying", "up", "retrying", "up"]);
  expect(asked).toEqual(["GET /.well-known/zu-recs", "GET /.well-known/zu-svc"]);
});

test("an outstanding probe cannot mark a recovered host offline when its deadline expires", async () => {
  vi.useFakeTimers();
  probe = () => new Promise<Response>(() => {});
  device.link.lost();
  await vi.advanceTimersByTimeAsync(CONFIG.retryBaseMs);
  expect(asked).toEqual(["GET /.well-known/zu-svc"]);
  await device.link.request("/.well-known/zu-recs");
  await vi.advanceTimersByTimeAsync(CONFIG.deadlineMs + CONFIG.downAfterMs);
  expect(states).toEqual(["retrying", "up"]);
  expect(device.link.state).toBe("up");
});

test("a caller can still cancel its live response after the headers restored the link", async () => {
  vi.useFakeTimers();
  const controller = new AbortController();
  const cancelled = vi.fn();
  device.on(
    "link/fetch",
    (request) => {
      request.signal.addEventListener("abort", cancelled);
      return undefined;
    },
    true,
  );
  device.link.lost();
  await device.link.fetch("http://host.test/.well-known/zu-live", { signal: controller.signal });
  expect(cancelled).not.toHaveBeenCalled();
  controller.abort();
  expect(cancelled).toHaveBeenCalledOnce();
  expect(device.link.state).toBe("up");
});

test("live reads keep a transport signal independent of the temporary request, until cancellation or plugin unload", async () => {
  const ctx = new Context();
  const signals: (AbortSignal | null | undefined)[] = [];
  const transport = vi.spyOn(globalThis, "fetch").mockImplementation(async (_request, init) => {
    signals.push(init?.signal);
    return new Response();
  });
  try {
    const owner = ctx.use(LinkService, CONFIG);
    await owner;
    const url = new URL("/.well-known/zu-live", CONFIG.origin);
    const controller = new AbortController();
    await ctx.link.fetch(url, { signal: controller.signal });
    await ctx.link.fetch(url);
    expect(signals.map((s) => s?.aborted)).toEqual([false, false]);
    controller.abort();
    expect(signals.map((s) => s?.aborted)).toEqual([true, false]);
    await owner.dispose();
    expect(signals.map((s) => s?.aborted)).toEqual([true, true]);
  } finally {
    transport.mockRestore();
    await ctx.fiber.dispose();
  }
});

test("an input request retains its own cancellation signal", async () => {
  const controller = new AbortController();
  const request = new Request(new URL("/.well-known/zu-recs", CONFIG.origin), { signal: controller.signal });
  controller.abort();
  await expect(device.link.fetch(request)).rejects.toMatchObject({ name: "AbortError" });
  expect(asked).toEqual([]);
  expect(states).toEqual([]);
});

test("stopping the link cancels pending reads without scheduling a retry or declaring an outage", async () => {
  vi.useFakeTimers();
  answers = [() => new Promise<Response>(() => {})];
  const link = device.link;
  const read = failure(link.request("/.well-known/zu-recs"));
  await device.fiber.dispose();
  await vi.advanceTimersByTimeAsync(CONFIG.deadlineMs * 2);
  expect(await read).toMatchObject({ name: "AbortError" });
  expect(asked).toEqual(["GET /.well-known/zu-recs"]);
  expect(states).toEqual([]);
});

test("aborting a request during backoff cancels its retry without another network call", async () => {
  vi.useFakeTimers();
  answers = [text(429, "busy")];
  const controller = new AbortController();
  const outcome = failure(device.link.request("/.well-known/zu-recs", { signal: controller.signal }));
  await vi.advanceTimersByTimeAsync(0);
  expect(asked).toHaveLength(1);
  controller.abort();
  expect(await outcome).toMatchObject({ name: "AbortError" });
  await vi.advanceTimersByTimeAsync(CONFIG.deadlineMs);
  expect(asked).toHaveLength(1);
});

test("the link says it is down when the time is up, even while its probe is waiting to ask again", async () => {
  answers = [lost];
  probe = () => new Promise<Response>(() => {});
  const started = Date.now();
  await failure(device.link.request("/.well-known/zu-recs?type=a/b", {}, { deadlineMs: 5, retry: false }));
  expect(device.link.state).toBe("retrying");
  await vi.waitFor(() => expect(device.link.state).toBe("down"));
  expect(Date.now() - started).toBeLessThan(CONFIG.downAfterMs + 150);
});

test("the host's clock is read from the Date of its latest answer", async () => {
  expect(device.link.hostNow()).toBeUndefined();
  const ahead = new Date(Date.now() + 3_600_000).toUTCString();
  answers = [() => new Response("ok", { status: 200, headers: { date: ahead } })];
  await device.link.request("/.well-known/zu-recs?type=a/b");
  const said = device.link.hostNow() as number;
  expect(Math.abs(said - (Date.now() + 3_600_000))).toBeLessThan(2_000);
});

test("`fetch` through the link gives the answer as it is and still tells the link what happened", async () => {
  answers = [text(503, "starting")];
  expect((await device.link.fetch("http://host.test/.well-known/zu-diff", { method: "POST" })).status).toBe(503);
  expect(states).toEqual(["retrying"]);
  await vi.waitFor(() => expect(device.link.state).toBe("up"));
});

test("probe recovers even when navigator.onLine falsely reports false and wakes immediately on visibilitychange", async () => {
  const prevNavigator = globalThis.navigator;
  const prevDocument = (globalThis as { document?: unknown }).document;
  const docTarget = new EventTarget();
  let visibility = "hidden";
  Object.defineProperty(docTarget, "visibilityState", {
    get: () => visibility,
    configurable: true,
  });
  vi.stubGlobal("navigator", { onLine: false });
  vi.stubGlobal("document", docTarget);

  const ctx = new Context();
  try {
    let probeOk = false;
    ctx.on("link/fetch", async () => {
      if (!probeOk) throw new TypeError("fetch failed");
      return new Response("ok", { status: 200 });
    });
    await ctx.use(LinkService, {
      origin: "http://host.test",
      deadlineMs: 200,
      downAfterMs: 10,
      retryBaseMs: 10,
      retryMaxMs: 30_000,
      probe: "/.well-known/zu-svc",
    });
    expect(ctx.link.state).toBe("down");

    probeOk = true;
    await vi.waitFor(() => expect(ctx.link.state).toBe("up"), { timeout: 500 });

    probeOk = false;
    await failure(ctx.link.request("/.well-known/zu-recs", {}, { deadlineMs: 20, retry: false }));
    await vi.waitFor(() => expect(ctx.link.state).toBe("down"));
    await new Promise((r) => setTimeout(r, 80));

    probeOk = true;
    const t0 = Date.now();
    visibility = "visible";
    docTarget.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(ctx.link.state).toBe("up"), { timeout: 250 });
    expect(Date.now() - t0).toBeLessThan(200);
  } finally {
    await ctx.fiber.dispose();
    vi.stubGlobal("navigator", prevNavigator);
    if (prevDocument === undefined) Reflect.deleteProperty(globalThis, "document");
    else vi.stubGlobal("document", prevDocument);
  }
});
