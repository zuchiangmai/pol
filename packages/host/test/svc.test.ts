import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { description as agent } from "@pol/contract/svc/demos";
import {
  authorize,
  Cid,
  callService,
  type Description,
  decode,
  encode,
  fromHex,
  fromJson,
  listServices,
  SvcError,
  secretKeySigner,
  service,
} from "@pol/zu";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { vector } from "../../zu/test/vectors.ts";
import { createHandler, listen, type Provider, provider, Services, Storage, SvcFailure, staticKeys } from "../src/index.ts";

const alice = secretKeySigner(fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"));
const bob = secretKeySigner(fromHex("4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb"));
const ALICE = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const BOB = "did:zu:bobbobbobbobbobbobbobbob";
const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const OTHER_CITY = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const stt = fromJson(vector("svc.json").valid[0].description) as Description;

function sttProvider(allows?: (asker: string | undefined) => boolean): Provider {
  const jobs = new Map<string, number>();
  return {
    description: stt,
    ...(allows ? { allows } : {}),
    async call(call, input) {
      if (call === "start") {
        const job = `j${jobs.size + 1}`;
        jobs.set(job, 0);
        return { job };
      }
      const n = jobs.get(input.job as string);
      if (n === undefined) throw new SvcFailure("gone");
      jobs.set(input.job as string, n + 1);
      return n >= 1 ? { done: true, text: "大家好" } : { done: false };
    },
  };
}

let root: string;
let storage: Storage;
let server: Server;
let host: string;
let services: Services;

async function start(maxRequestBytes?: number) {
  server = await listen(
    createHandler({
      storage,
      keys: staticKeys({ [ALICE]: [alice.pub], [BOB]: [bob.pub] }),
      services,
      ...(maxRequestBytes !== undefined ? { maxRequestBytes } : {}),
    }),
    0,
  );
  host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pol-svc-"));
  storage = new Storage(root);
  services = new Services();
});

afterEach(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  storage.close();
  rmSync(root, { recursive: true, force: true });
});

const ref = { $link: "bafkreibm6jg3ux5qumhcn2b3flc3tyu6dmlb4xa7u5bf44yegnrjhc4yeq" };

test("list what is loaded, with descriptions that check against their CIDs, then call", async () => {
  services.load(CITY, sttProvider());
  await start();
  const { svcs, blocks } = await listServices(host);
  expect(Object.keys(svcs)).toEqual(["stt"]);
  expect(blocks[svcs.stt?.toString() as string]).toEqual(stt);
  const { job } = await callService(host, "stt", "start", fromJson({ ref, lang: "zh" }) as never);
  expect(await callService(host, "stt", "get", { job: job as string })).toEqual({ done: false });
  expect(await callService(host, "stt", "get", { job: job as string })).toEqual({ done: true, text: "大家好" });
});

test("failures carry svc.md's words and statuses", async () => {
  services.load(CITY, sttProvider());
  await start(1024);
  const fails = (p: Promise<unknown>) =>
    p.then(
      () => "ok",
      (e: unknown) => (e instanceof SvcError ? `${e.err} ${e.status}` : String(e)),
    );
  expect(await fails(callService(host, "stt", "start", { lang: "zh" }))).toBe("bad 400");
  expect(await fails(callService(host, "stt", "get", { job: "nope" }))).toBe("gone 400");
  expect(await fails(callService(host, "stt", "cancel", {}))).toBe("none 404");
  expect(await fails(callService(host, "tts", "start", {}))).toBe("none 404");
  expect(await fails(callService(host, "stt", "start", { ref: fromJson(ref) as never, pad: "x".repeat(2000) }))).toBe("big 413");
});

test("marks missing service or call endpoints with x-zu-svc-missing while business SvcFailure('none') omits it", async () => {
  services.load(CITY, {
    description: stt,
    async call() {
      throw new SvcFailure("none", "job missing");
    },
  });
  await start();

  const missingSvc = await fetch(`${host}/.well-known/zu-svc/tts/start`, {
    method: "POST",
    headers: { "content-type": "application/cbor" },
    body: encode({}).slice(),
  });
  expect(missingSvc.status).toBe(404);
  expect(missingSvc.headers.get("x-zu-svc-missing")).toBe("1");
  expect(missingSvc.headers.get("access-control-expose-headers")).toContain("x-zu-svc-missing");

  const missingCall = await fetch(`${host}/.well-known/zu-svc/stt/nonexistent`, {
    method: "POST",
    headers: { "content-type": "application/cbor" },
    body: encode({}).slice(),
  });
  expect(missingCall.status).toBe(404);
  expect(missingCall.headers.get("x-zu-svc-missing")).toBe("1");

  const businessNone = await fetch(`${host}/.well-known/zu-svc/stt/get`, {
    method: "POST",
    headers: { "content-type": "application/cbor" },
    body: encode({ job: "j-missing" }).slice(),
  });
  expect(businessNone.status).toBe(404);
  expect(businessNone.headers.get("x-zu-svc-missing")).toBeNull();
  expect(businessNone.headers.get("access-control-expose-headers")).toContain("x-zu-svc-missing");
});

test("a service only some may call: 401 without a statement, deny for others, and listed only for them", async () => {
  services.load(
    CITY,
    sttProvider((asker) => asker === ALICE),
  );
  await start();
  const input = fromJson({ ref }) as never;
  await expect(callService(host, "stt", "start", input)).rejects.toMatchObject({ status: 401 });
  const asBob = await authorize(BOB, host, bob);
  await expect(callService(host, "stt", "start", input, { authorization: asBob })).rejects.toMatchObject({ err: "deny", status: 403 });
  expect(await callService(host, "stt", "start", input, { authorization: await authorize(ALICE, host, alice) })).toHaveProperty("job");
  expect(Object.keys((await listServices(host)).svcs)).toEqual([]);
  expect(Object.keys((await listServices(host, { authorization: await authorize(ALICE, host, alice) })).svcs)).toEqual(["stt"]);
});

test("a host with several cities needs to", async () => {
  services.load(CITY, sttProvider());
  services.load(OTHER_CITY, sttProvider());
  await start();
  await expect(listServices(host)).rejects.toMatchObject({ status: 400 });
  expect(Object.keys((await listServices(host, { to: OTHER_CITY })).svcs)).toEqual(["stt"]);
});

test("per-call wards return 403 deny with reason for disallowed callers and allow permitted callers", async () => {
  const base = sttProvider();
  services.load(CITY, {
    ...base,
    wards: {
      start: {
        roles: ["coordinator"],
        allows: (asker) => asker === ALICE,
        reason: "only coordinators may start",
      },
    },
  });
  await start();
  const input = fromJson({ ref }) as never;
  await expect(callService(host, "stt", "start", input)).rejects.toMatchObject({
    err: "deny",
    status: 403,
    message: "only coordinators may start",
  });
  const asBob = await authorize(BOB, host, bob);
  await expect(callService(host, "stt", "start", input, { authorization: asBob })).rejects.toMatchObject({
    err: "deny",
    status: 403,
    message: "only coordinators may start",
  });
  const asAlice = await authorize(ALICE, host, alice);
  expect(await callService(host, "stt", "start", input, { authorization: asAlice })).toHaveProperty("job");
});

test("default request limit allows 48 MB payloads on agent and stt while capping other services at 8 MB", async () => {
  services.load(CITY, sttProvider());
  services.load(CITY, {
    ...sttProvider(),
    description: { ...stt, name: "echo" },
  });
  await start();

  const nineMb = "x".repeat(9 * 1024 * 1024);
  const sttRes = await callService(host, "stt", "start", { ref: Cid.parse(ref.$link), pad: nineMb });
  expect(sttRes).toHaveProperty("job");
  await expect(callService(host, "echo", "start", { ref: Cid.parse(ref.$link), pad: nineMb })).rejects.toMatchObject({
    err: "big",
    status: 413,
  });
});

test("agent/view negotiates authorized Chord deltas and aborts an idle producer on TCP disconnect", async () => {
  const released = vi.fn();
  const baseView = {
    job: "j",
    revision: 1,
    meta: { state: "running", owner: ALICE, role: "general", steps: 0, tokens: 0, createdAt: 1, updatedAt: 1 },
    entries: [],
    hasMoreBefore: false,
  };
  services.load(CITY, {
    description: agent,
    allows: (asker) => asker === ALICE,
    call: async () => baseView,
    watches: {
      async *view(_args, _ctx, signal) {
        try {
          yield { ...baseView, live: { phase: "streaming", text: "Talk" } };
          yield { ...baseView, live: { phase: "streaming", text: "Talk" } };
          yield { ...baseView, live: { phase: "streaming", text: "Talk 一" } };
          if (!signal.aborted) await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
        } finally {
          released();
        }
      },
    },
  });
  await start();
  const controller = new AbortController();
  const watch = (authorization: string) =>
    fetch(new URL("/.well-known/zu-svc/demos/view", host), {
      method: "POST",
      headers: { accept: "text/event-stream", "content-type": "application/cbor", authorization },
      body: encode({ job: "j" }).slice(),
      signal: controller.signal,
    });
  try {
    expect(await callService(host, "demos", "view", { job: "j" }, { authorization: await authorize(ALICE, host, alice) })).toEqual(
      baseView,
    );
    expect((await watch(await authorize(BOB, host, bob))).status).toBe(403);
    const unauthWatch = await fetch(new URL("/.well-known/zu-svc/demos/view", host), {
      method: "POST",
      headers: { accept: "text/event-stream", "content-type": "application/cbor" },
      body: encode({ job: "j" }).slice(),
    });
    expect(unauthWatch.status).toBe(401);
    expect(unauthWatch.headers.get("www-authenticate")).toBe("Zu");
    expect(unauthWatch.headers.get("x-zu-svc-missing")).toBeNull();
    const res = await watch(await authorize(ALICE, host, alice));
    expect(res.headers.get("content-type")).toBe("text/event-stream");
    if (!res.body) throw new Error("no stream");
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let data = "";
    while (!data.includes("一")) {
      const chunk = await reader.read();
      if (chunk.done) throw new Error("stream ended before its second delta");
      data += chunk.value;
    }
    expect(data).toContain('data: [["a",["live","text"]," 一"]]');
    expect(data.match(/Talk/g)).toHaveLength(1);
  } finally {
    controller.abort();
  }
  await vi.waitFor(() => expect(released).toHaveBeenCalledOnce());
});

test("any service call with a watch handler streams Chord deltas over SSE while non-watchable calls still answer in CBOR", async () => {
  const ticker = service({
    $type: "svc",
    v: 1,
    name: "ticker",
    calls: {
      ping: {
        args: { type: "map", req: ["id"], fields: { id: { type: "string" } } },
        ret: { type: "map", req: ["ok"], fields: { ok: { type: "boolean" } } },
      },
      view: {
        args: { type: "map", req: ["job"], fields: { job: { type: "string" } } },
        ret: {
          type: "map",
          req: ["job", "state", "seq"],
          fields: {
            job: { type: "string" },
            state: { type: "string" },
            seq: { type: "integer" },
            draftText: { type: "string" },
          },
        },
      },
    },
  });
  const released = vi.fn();
  services.load(
    CITY,
    provider(
      ticker,
      {
        async ping() {
          return { ok: true };
        },
        async view(input) {
          return { job: input.job, state: "done", seq: 2, draftText: "Hello world" };
        },
      },
      (asker) => asker === ALICE,
      undefined,
      {
        async *view(input, _ctx, signal) {
          try {
            yield { job: input.job, state: "running", seq: 1, draftText: "Hello" };
            yield { job: input.job, state: "running", seq: 1, draftText: "Hello world" };
            if (!signal.aborted) await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
          } finally {
            released();
          }
        },
      },
    ),
  );
  await start();
  const controller = new AbortController();
  try {
    const asAlice = await authorize(ALICE, host, alice);
    const nonWatchRes = await fetch(new URL("/.well-known/zu-svc/ticker/ping", host), {
      method: "POST",
      headers: { accept: "text/event-stream", "content-type": "application/cbor", authorization: asAlice },
      body: encode({ id: "p1" }).slice(),
    });
    expect(nonWatchRes.status).toBe(200);
    expect(nonWatchRes.headers.get("content-type")).toBe("application/cbor");

    const unauth = await fetch(new URL("/.well-known/zu-svc/ticker/view", host), {
      method: "POST",
      headers: { accept: "text/event-stream", "content-type": "application/cbor" },
      body: encode({ job: "j1" }).slice(),
    });
    expect(unauth.status).toBe(401);

    const streamRes = await fetch(new URL("/.well-known/zu-svc/ticker/view", host), {
      method: "POST",
      headers: {
        accept: "text/event-stream",
        "content-type": "application/cbor",
        authorization: await authorize(ALICE, host, alice),
      },
      body: encode({ job: "j1" }).slice(),
      signal: controller.signal,
    });
    expect(streamRes.status).toBe(200);
    expect(streamRes.headers.get("content-type")).toBe("text/event-stream");
    if (!streamRes.body) throw new Error("no stream");
    const reader = streamRes.body.pipeThrough(new TextDecoderStream()).getReader();
    let data = "";
    while (!data.includes("world")) {
      const chunk = await reader.read();
      if (chunk.done) throw new Error("stream ended before delta frame");
      data += chunk.value;
    }
    expect(data).toContain('data: [["a",["draftText"]," world"]]');
    expect(data.match(/Hello/g)).toHaveLength(1);
  } finally {
    controller.abort();
  }
  await vi.waitFor(() => expect(released).toHaveBeenCalledOnce());
});

test("watch-enabled agent provider only negotiates SSE on agent/view and falls through to CBOR on agent/start", async () => {
  const watchSpy = vi.fn();
  const callSpy = vi.fn(async (call: string) => {
    if (call === "start") return { job: "j-start", state: "queued" };
    return {
      job: "j-start",
      revision: 0,
      meta: { state: "running", owner: ALICE, role: "general", steps: 0, tokens: 0, createdAt: 1, updatedAt: 1 },
      entries: [],
      hasMoreBefore: false,
    };
  });
  services.load(CITY, {
    description: agent,
    allows: (asker) => asker === ALICE,
    call: callSpy,
    watches: {
      async *view(args, ctx, signal) {
        watchSpy("view", args, ctx);
        if (signal.aborted) return;
        yield {
          job: "j-start",
          revision: 1,
          meta: { state: "done", owner: ALICE, role: "general", steps: 1, tokens: 0, createdAt: 1, updatedAt: 2 },
          entries: [],
          hasMoreBefore: false,
        };
      },
    },
  });
  await start();

  const startRes = await fetch(new URL("/.well-known/zu-svc/demos/start", host), {
    method: "POST",
    headers: {
      accept: "text/event-stream",
      "content-type": "application/cbor",
      authorization: await authorize(ALICE, host, alice),
    },
    body: encode({ ask: "hello" }).slice(),
  });
  expect(startRes.status).toBe(200);
  expect(startRes.headers.get("content-type")).toBe("application/cbor");
  expect(decode(new Uint8Array(await startRes.arrayBuffer()))).toEqual({ job: "j-start", state: "queued" });
  expect(callSpy).toHaveBeenCalledOnce();
  expect(callSpy.mock.calls[0]?.[0]).toBe("start");
  expect(watchSpy).not.toHaveBeenCalled();

  const viewRes = await fetch(new URL("/.well-known/zu-svc/demos/view", host), {
    method: "POST",
    headers: {
      accept: "text/event-stream",
      "content-type": "application/cbor",
      authorization: await authorize(ALICE, host, alice),
    },
    body: encode({ job: "j-start" }).slice(),
  });
  expect(viewRes.status).toBe(200);
  expect(viewRes.headers.get("content-type")).toBe("text/event-stream");
  await viewRes.text();
  expect(watchSpy).toHaveBeenCalledOnce();
  expect(watchSpy.mock.calls[0]?.[0]).toBe("view");
});

test("watch lookup rejects Object.prototype keys in provider().watch and SSE dispatch", async () => {
  const viewSvc = service({
    $type: "svc",
    v: 1,
    name: "proto",
    calls: {
      ping: {
        args: { type: "map" },
        ret: { type: "map", req: ["ok"], fields: { ok: { type: "boolean" } } },
      },
      view: {
        args: { type: "map", req: ["id"], fields: { id: { type: "string" } } },
        ret: { type: "map", req: ["id"], fields: { id: { type: "string" } } },
      },
    },
  });
  const built = provider(
    viewSvc,
    {
      ping: async () => ({ ok: true }),
      view: async (input) => ({ id: input.id }),
    },
    (asker) => asker === ALICE,
    undefined,
    {
      async *view(input) {
        yield { id: input.id };
      },
    },
  );
  const { signal } = new AbortController();
  const watchError = (call: string) => {
    try {
      built.watch?.(call, {}, { asker: ALICE, to: CITY }, signal);
      return undefined;
    } catch (err) {
      return err;
    }
  };
  const ctorErr = watchError("constructor");
  expect(ctorErr instanceof SvcFailure && ctorErr.word).toBe("none");
  const toStringErr = watchError("toString");
  expect(toStringErr instanceof SvcFailure && toStringErr.word).toBe("none");
  expect(Object.getPrototypeOf(built.watches)).toBeNull();
  expect(built.watches?.["constructor"]).toBeUndefined();
  expect(built.watches?.["toString"]).toBeUndefined();

  const ctorSvc = service({
    $type: "svc",
    v: 1,
    name: "plain",
    calls: {
      constructor: {
        args: { type: "map" },
        ret: { type: "map", req: ["ok"], fields: { ok: { type: "boolean" } } },
      },
      view: {
        args: { type: "map", req: ["id"], fields: { id: { type: "string" } } },
        ret: { type: "map", req: ["id"], fields: { id: { type: "string" } } },
      },
    },
  });
  const callSpy = vi.fn(async (call: string, input: Record<string, unknown>) =>
    call === "constructor" ? { ok: true } : { id: String(input.id) },
  );
  services.load(CITY, built);
  services.load(CITY, {
    description: ctorSvc,
    allows: (asker) => asker === ALICE,
    call: callSpy,
    watches: {
      async *view(input) {
        yield { id: String(input.id) };
      },
    },
  });
  await start();

  const plainRes = await fetch(new URL("/.well-known/zu-svc/plain/constructor", host), {
    method: "POST",
    headers: {
      accept: "text/event-stream",
      "content-type": "application/cbor",
      authorization: await authorize(ALICE, host, alice),
    },
    body: encode({}).slice(),
  });
  expect(plainRes.status).toBe(200);
  expect(plainRes.headers.get("content-type")).toBe("application/cbor");
  expect(decode(new Uint8Array(await plainRes.arrayBuffer()))).toEqual({ ok: true });
  expect(callSpy).toHaveBeenCalledOnce();
  expect(callSpy.mock.calls[0]?.[0]).toBe("constructor");

  const missingRes = await fetch(new URL("/.well-known/zu-svc/proto/constructor", host), {
    method: "POST",
    headers: {
      accept: "text/event-stream",
      "content-type": "application/cbor",
      authorization: await authorize(ALICE, host, alice),
    },
    body: encode({}).slice(),
  });
  expect(missingRes.status).toBe(404);
  expect(missingRes.headers.get("x-zu-svc-missing")).toBe("1");
});
