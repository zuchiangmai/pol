import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { diffRevisions } from "@earendil-works/chord/delta";
import { loadInCompartment, SandboxError } from "@pol/boot/sandbox";
import { description as ai } from "@pol/contract/svc/ai";
import { description as agent } from "@pol/contract/svc/demos";
import { SWITCH_TYPE } from "@pol/contract/svc/switch";
import { createHandler, type Provider, type Services, Storage, SvcFailure, SvcRegistry, staticKeys } from "@pol/host";
import { type Description, encode, type Header, ROLE_TYPE, readAuthorization } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { agentWatch, streamServiceWatch } from "../src/agent-watch.ts";
import { HostLink, KeyService, LinkService, type RegistrationState, ServiceError, ServiceTable } from "../src/index.ts";
import { ALICE, alice, bob, CITY, LINK } from "./rig.ts";

const ORIGIN = LINK.origin;

const description: Description = {
  $type: "svc",
  v: 1,
  name: "note",
  calls: {
    tidy: {
      args: { type: "map", req: ["text"], fields: { text: { type: "string" } } },
      ret: { type: "map", req: ["text", "who"], fields: { text: { type: "string" }, who: { type: "string" } } },
    },
    whisper: {
      anon: true,
      args: { type: "map", req: ["text"], fields: { text: { type: "string" } } },
      ret: { type: "map", req: ["text", "who"], fields: { text: { type: "string" }, who: { type: "string" } } },
    },
  },
};

let open: boolean;
const note: Provider = {
  description,
  allows: (asker) => open || asker === ALICE,
  async call(_call, input, ctx) {
    if (input.text === "spent") throw new SvcFailure("full", "the allowance for this period is used up; try again later");
    return { text: `· ${input.text}`, who: ctx.asker ?? "nobody" };
  },
};

let dir: string;
let services: Services;
let host: Context;
let device: Context;
let up: boolean;
let seen: (string | null)[];

beforeEach(async () => {
  open = false;
  up = true;
  seen = [];
  dir = mkdtempSync(join(tmpdir(), "pol-svc-call-"));
  host = new Context();
  await host.use(SvcRegistry);
  services = host.svc.services;
  services.load(CITY, note);
  const handler = createHandler({ storage: new Storage(dir), keys: staticKeys({ [ALICE]: [alice.pub] }), services });

  device = new Context();
  device.on("link/fetch", (request) => {
    if (!up) return Promise.reject(new TypeError("fetch failed"));
    if (new URL(request.url).pathname.startsWith("/.well-known/zu-svc")) seen.push(request.headers.get("authorization"));
    return handler(request);
  });
  await device.use(KeyService, { sensitive: [] });
  await device.use(LinkService, LINK);
  await device.use(ServiceTable);
  await device.use(HostLink, { origin: ORIGIN, city: CITY });
});

afterEach(async () => {
  await device.fiber.dispose();
  await host.fiber.dispose();
  rmSync(dir, { recursive: true, force: true });
});

function bundle(inject: string, apply: string): string {
  return `(require) => { const out = require("test-out"); return { inject: ${inject}, apply(ctx) { ${apply} } }; }`;
}

async function run(name: string, source: string): Promise<unknown[]> {
  const results: unknown[] = [];
  const plugin = loadInCompartment(name, source, { shared: { "test-out": (value: unknown) => results.push(value) } });
  await device.use(plugin);
  return results;
}

const signedIn = async (): Promise<void> => {
  device.keys.load({ did: ALICE, signer: alice });
  await vi.waitFor(() => expect(device.host.names).toEqual(["note"]));
  await device.services.settled();
};

test("an app that injects svc.note calls it from its compartment; the host knows it is the person", async () => {
  await signedIn();
  const app = await run(
    "minutes",
    bundle(
      '["svc.note"]',
      `const svc = ctx["svc.note"];
       svc.call("tidy", { text: "hi" }).then(out, (e) => out(String(e)));
       try { svc.description; } catch (e) { out(e.name + ": " + e.message); }`,
    ),
  );
  await vi.waitFor(() => expect(app).toHaveLength(2));
  expect(app).toContainEqual({ text: "· hi", who: ALICE });
  expect(app).toContainEqual("SandboxError: service svc.note does not offer description to apps");
});

test("AI chat can finish after the standard link deadline", async () => {
  await signedIn();
  services.load(CITY, {
    description: ai,
    allows: (asker) => asker === ALICE,
    async call() {
      await new Promise((resolve) => setTimeout(resolve, LINK.deadlineMs + 100));
      return { text: "River Notes", model: "test", tokens: 3, cut: false };
    },
  });
  await device.host.refresh();
  await device.services.settled();
  const chat = device.get("svc.ai").call("chat", { messages: [{ role: "user", content: "Title?" }] });
  await expect(chat).resolves.toMatchObject({ text: "River Notes" });
  expect(device.link.state).toBe("up");
});

test("a resident-only service is listed and answers only with the statement; each call signs a new one", async () => {
  await device.host.refresh();
  expect(device.host.names).toEqual([]);
  await signedIn();

  seen = [];
  const bridge = device.get("svc.note");
  await expect(bridge.call("tidy", { text: "a" })).resolves.toMatchObject({ who: ALICE });
  await expect(bridge.call("tidy", { text: "b" })).resolves.toMatchObject({ who: ALICE });
  const statements = seen.map((header) => readAuthorization(header));
  expect(statements).toHaveLength(2);
  for (const s of statements) expect(s).toMatchObject({ by: ALICE, aud: ORIGIN, pub: alice.pub });
  expect(statements[0]?.nonce).not.toEqual(statements[1]?.nonce);
  expect(device.keys.signed()).toEqual([]);
});

test("with nobody signed in, a service that wants to know who asks fails with auth", async () => {
  open = true;
  await device.host.refresh();
  await device.services.settled();
  open = false;
  const err = await device
    .get("svc.note")
    .call("tidy", { text: "a" })
    .catch((e: unknown) => e);
  expect(err).toBeInstanceOf(ServiceError);
  expect(err).toMatchObject({
    word: "auth",
    err: "auth",
    step: "you",
    status: 401,
    message: "Sign in first.",
    service: "note",
    call: "tidy",
  });
  expect(seen.at(-1)).toBeNull();
});

test("offline, a call fails at once with offline; when the host is back the call goes through", async () => {
  await signedIn();
  const bridge = device.get("svc.note");
  up = false;
  const first = await bridge.call("tidy", { text: "a" }).catch((e: unknown) => e);
  expect(first).toMatchObject({ word: "offline", step: "wait", message: "You’re offline." });
  await vi.waitFor(() => expect(device.link.state).toBe("down"));
  const second = await bridge.call("tidy", { text: "a" }).catch((e: unknown) => e);
  expect(second).toMatchObject({ word: "offline", detail: expect.stringMatching(/cannot be reached now/) });

  up = true;
  await vi.waitFor(() => expect(device.link.state).toBe("up"));
  await expect(bridge.call("tidy", { text: "b" })).resolves.toMatchObject({ who: ALICE });
});

test("an app that did not inject the service cannot reach it", async () => {
  await signedIn();
  const app = await run("other", bundle("[]", `try { ctx["svc.note"]; out("reached"); } catch (e) { out(e.name + ": " + e.message); }`));
  expect(app).toEqual([`${SandboxError.name}: other did not inject svc.note`]);
});

test("an app that can do without the service starts without it, and finds it once the city has it", async () => {
  const app = await run(
    "archive",
    bundle(
      '{ required: [], optional: ["svc.note"] }',
      `out(ctx["svc.note"] === undefined ? "not here" : "here");
       out(() => ctx["svc.note"].call("tidy", { text: "c" }).then(out));`,
    ),
  );
  expect(app[0]).toBe("not here");
  await signedIn();
  expect(app).toHaveLength(2);
  await (app[1] as () => Promise<void>)();
  expect(app[2]).toEqual({ text: "· c", who: ALICE });
});

test("a call marked anon: true omits Authorization even while signed in", async () => {
  open = true;
  await signedIn();
  seen = [];
  const bridge = device.get("svc.note");
  await expect(bridge.call("whisper", { text: "secret" })).resolves.toEqual({ text: "· secret", who: "nobody" });
  expect(seen).toEqual([null]);
});

test("a service whose allowance is used up says so, and does not say the person's storage is used up", async () => {
  open = true;
  await device.host.refresh();
  await device.services.settled();
  const err = await device
    .get("svc.note")
    .call("tidy", { text: "spent" })
    .catch((e: unknown) => e);
  expect(err).toBeInstanceOf(ServiceError);
  expect(err).toMatchObject({
    word: "full",
    status: 429,
    message: "This service has reached its usage limit. Try again later.",
    service: "note",
    call: "tidy",
  });
  expect((err as ServiceError).detail).toContain("the allowance for this period is used up");
});

const roleOrSwitchHeader = (by: string, to: string, type: string): Header => ({
  $type: "record",
  v: 1,
  by,
  to,
  type,
  key: "k",
  at: 1,
  prev: [],
  body: null,
  pub: "",
  sig: new Uint8Array(),
});

test("401 on zu-svc with a rejected key falls back to anonymous public services without retry loops until keys reload or registration transitions", async () => {
  const pubDesc: Description = {
    $type: "svc",
    v: 1,
    name: "pub",
    calls: {
      ping: {
        anon: true,
        ret: { type: "map", req: ["ok"], fields: { ok: { type: "boolean" } } },
      },
    },
  };
  services.load(CITY, {
    description: pubDesc,
    allows: () => true,
    async call() {
      return { ok: true };
    },
  });

  const handler = createHandler({ storage: new Storage(dir), keys: staticKeys({ [ALICE]: [alice.pub] }), services });
  const authHeaders: (string | null)[] = [];
  const sub = new Context();
  sub.on("link/fetch", (request) => {
    if (new URL(request.url).pathname === "/.well-known/zu-svc") {
      authHeaders.push(request.headers.get("authorization"));
    }
    return handler(request);
  });
  await sub.use(KeyService, { sensitive: [] });
  sub.keys.load({ did: ALICE, signer: bob });
  await sub.use(LinkService, LINK);
  await sub.use(ServiceTable);
  await sub.use(HostLink, { origin: ORIGIN, city: CITY, retryMs: [20, 40] });

  try {
    await vi.waitFor(() => expect(sub.host.names).toEqual(["pub"]));
    expect(authHeaders[0]).toMatch(/^Zu /);
    expect(authHeaders[1]).toBeNull();

    await new Promise((resolve) => setTimeout(resolve, 100));
    const settledAfterRevoke = authHeaders.length;
    expect(authHeaders.filter((h) => h !== null)).toHaveLength(3);
    expect(sub.identitySession.state).toBe("revoked");

    sub.emit("city/changed");
    sub.emit("link/state", "up", "down", ORIGIN);
    sub.emit("store/batch", [roleOrSwitchHeader(CITY, CITY, ROLE_TYPE)]);
    await sub.host.refresh();
    expect(sub.host.names).toEqual(["pub"]);
    expect(authHeaders.slice(settledAfterRevoke).every((h) => h === null)).toBe(true);

    let regState: RegistrationState = "registering";
    sub.provide("registration", { status: () => ({ state: regState }) });
    const countBeforeReg = authHeaders.length;
    sub.emit("registration/status");
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(authHeaders).toHaveLength(countBeforeReg);

    regState = "registered";
    sub.emit("registration/status");
    await new Promise((resolve) => setTimeout(resolve, 100));
    const countAfterRegRevoke = authHeaders.length;
    expect(authHeaders.slice(countBeforeReg).filter((h) => h !== null)).toHaveLength(3);
    expect(sub.identitySession.state).toBe("revoked");
    expect(sub.host.names).toEqual(["pub"]);

    sub.emit("registration/status");
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(authHeaders.length).toBe(countAfterRegRevoke);

    const beforeValidKey = authHeaders.length;
    sub.keys.load({ did: ALICE, signer: alice });
    await vi.waitFor(() => expect([...sub.host.names].sort()).toEqual(["note", "pub"]));
    expect(authHeaders.slice(beforeValidKey)).toHaveLength(1);
    expect(authHeaders[beforeValidKey]).toMatch(/^Zu /);
    expect(sub.identitySession.state).toBe("authenticated");
  } finally {
    await sub.fiber.dispose();
  }
});

test("HostLink coalesces synchronous and in-flight again() bursts into at most one trailing zu-svc request", async () => {
  open = true;
  await device.host.refresh();
  await device.services.settled();

  let listCalls = 0;
  let holdFirst = false;
  let markInFlight: (() => void) | undefined;
  const inFlight = new Promise<void>((resolve) => {
    markInFlight = resolve;
  });
  let releaseGate: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => {
    releaseGate = resolve;
  });

  const handler = createHandler({ storage: new Storage(dir), keys: staticKeys({ [ALICE]: [alice.pub] }), services });
  const sub = new Context();
  sub.on("link/fetch", async (request) => {
    if (new URL(request.url).pathname === "/.well-known/zu-svc") {
      listCalls += 1;
      if (holdFirst) {
        holdFirst = false;
        markInFlight?.();
        await gate;
      }
    }
    return handler(request);
  });
  await sub.use(KeyService, { sensitive: [] });
  await sub.use(LinkService, LINK);
  await sub.use(ServiceTable);
  await sub.use(HostLink, { origin: ORIGIN, city: CITY });

  try {
    await sub.host.refresh();
    listCalls = 0;

    sub.emit("city/changed");
    sub.emit("link/state", "up", "retrying", ORIGIN);
    sub.emit("store/batch", [roleOrSwitchHeader(CITY, CITY, SWITCH_TYPE), roleOrSwitchHeader(CITY, CITY, ROLE_TYPE)]);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(listCalls).toBe(1);

    listCalls = 0;
    holdFirst = true;
    sub.emit("city/changed");
    await inFlight;

    sub.emit("city/changed");
    sub.emit("link/state", "up", "retrying", ORIGIN);
    sub.emit("store/batch", [roleOrSwitchHeader(CITY, CITY, SWITCH_TYPE)]);
    sub.emit("store/batch", [roleOrSwitchHeader(CITY, CITY, ROLE_TYPE)]);
    releaseGate?.();

    await vi.waitFor(() => expect(listCalls).toBe(2));
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(listCalls).toBe(2);
  } finally {
    await sub.fiber.dispose();
  }
});

function sampleSubscribe(
  threadId: string,
  state: string,
  extra: Partial<{
    cursor: number;
    messages: Array<{
      seq: number;
      eventSeq: number;
      messageId: string;
      threadId: string;
      role: string;
      blocksJson: string;
      createdAt: number;
    }>;
    live: { phase: string; text?: string };
  }> = {},
) {
  return {
    threadId,
    state,
    cursor: extra.cursor ?? 0,
    messages: extra.messages ?? [],
    events: [],
    ...(extra.live !== undefined ? { live: extra.live } : {}),
  };
}

async function offerWatch(subWatch: NonNullable<NonNullable<Provider["watches"]>["threads-subscribe"]>, allows = () => true) {
  await signedIn();
  host.svc.provide(CITY, {
    description: agent,
    allows: (asker) => asker === ALICE,
    wards: { "threads-subscribe": { allows } },
    call: async () => {
      throw new Error("watch must not repeat a one-shot call");
    },
    watches: { "threads-subscribe": subWatch },
  });
  await device.host.refresh();
  await device.services.settled();
  seen = [];
}

test("one signed threads-subscribe streams cursor messages and live deltas to a compartment in order", async () => {
  await offerWatch(async function* (input, ctx) {
    expect([input, ctx]).toEqual([
      { threadId: "thr_1", afterSeq: 2 },
      { asker: ALICE, to: CITY },
    ]);
    yield sampleSubscribe("thr_1", "running", {
      cursor: 3,
      live: { phase: "streaming", text: "Talk" },
      messages: [
        {
          seq: 3,
          eventSeq: 3,
          messageId: "m3",
          threadId: "thr_1",
          role: "user",
          blocksJson: JSON.stringify([{ kind: "text", text: "Hi" }]),
          createdAt: 3,
        },
      ],
    });
    yield sampleSubscribe("thr_1", "running", {
      cursor: 3,
      live: { phase: "streaming", text: "Talk 一" },
    });
    yield sampleSubscribe("thr_1", "running", {
      cursor: 3,
      live: { phase: "streaming", text: "Revised" },
    });
    yield sampleSubscribe("thr_1", "idle", {
      cursor: 4,
      messages: [
        {
          seq: 4,
          eventSeq: 4,
          messageId: "m4",
          threadId: "thr_1",
          role: "bot",
          blocksJson: JSON.stringify([{ kind: "text", text: "Revised" }]),
          createdAt: 4,
        },
      ],
    });
  });
  const app = await run(
    "studio",
    bundle(
      '["svc.demos"]',
      `const stop = ctx["svc.demos"].watch("threads-subscribe", {threadId:"thr_1", afterSeq:2},
         async value => { await Promise.resolve(); out(value); },
         err => out(err ? err.word : "complete"));
       ctx.effect(() => stop);`,
    ),
  );
  await vi.waitFor(() => expect(app.at(-1)).toBe("complete"));
  expect(app).toMatchObject([
    { live: { text: "Talk" }, messages: [{ seq: 3 }] },
    { live: { text: "Talk 一" }, messages: [] },
    { live: { text: "Revised" } },
    { state: "idle", messages: [{ seq: 4 }] },
    "complete",
  ]);
  expect(app[3]).not.toHaveProperty("live");
  expect(seen).toHaveLength(1);
  expect(readAuthorization(seen[0] ?? null)).toMatchObject({ by: ALICE });
});

test("loss of the call ward stops a live answer before the next frame", async () => {
  let allowed = true;
  await offerWatch(
    async function* () {
      yield sampleSubscribe("thr_1", "running");
      allowed = false;
      yield sampleSubscribe("thr_1", "running", { live: { phase: "streaming", text: "not visible" } });
    },
    () => allowed,
  );
  const seenFrames: unknown[] = [];
  const done = new Promise((resolve) =>
    device.get("svc.demos").watch(
      "threads-subscribe",
      { threadId: "thr_1" },
      (snap: unknown) => {
        seenFrames.push(snap);
      },
      resolve,
    ),
  );
  await expect(done).resolves.toMatchObject({ word: "deny", status: 403 });
  expect(seenFrames).toHaveLength(1);
});

test.each(["cancel", "unload", "reload"])("%s aborts an idle subscription and releases its provider", async (mode) => {
  const released = vi.fn();
  const end = vi.fn();
  const next = vi.fn();
  await offerWatch(async function* (_input, _ctx, signal) {
    try {
      yield sampleSubscribe("thr_1", "running", { cursor: 1 });
      await new Promise<void>((resolve) => {
        if (signal.aborted) resolve();
        else signal.addEventListener("abort", () => resolve(), { once: true });
      });
    } finally {
      released();
    }
  });
  const stop = device.get("svc.demos").watch("threads-subscribe", { threadId: "thr_1" }, next, end);
  await vi.waitFor(() => expect(next).toHaveBeenCalledOnce());
  if (mode === "cancel") stop();
  else if (mode === "reload") device.keys.load({ did: ALICE, signer: alice });
  else device.keys.unload();
  await vi.waitFor(() => expect(released).toHaveBeenCalledOnce());
  if (mode === "cancel") expect(end).not.toHaveBeenCalled();
  else expect(end).toHaveBeenCalledWith(expect.objectContaining({ word: mode === "reload" ? "stale" : "auth" }));
});

test("an older host can answer the negotiated threads-subscribe once in CBOR", async () => {
  const state = sampleSubscribe("thr_1", "running", { cursor: 2 });
  const next = vi.fn();
  const fetch = vi.fn(async () => new Response(encode(state).slice(), { headers: { "content-type": "application/cbor" } }));
  const watch = agentWatch(() => ({ origin: ORIGIN, statement: async () => "signed", lifetime: new AbortController().signal, fetch }));
  await expect(new Promise((end) => watch("threads-subscribe", { threadId: "thr_1" }, next, end))).resolves.toBeUndefined();
  expect(next).toHaveBeenCalledWith(state);
  expect(fetch).toHaveBeenCalledOnce();
  expect(fetch.mock.contexts[0]).toBeUndefined();
});

test("an answer for another thread never reaches the app", async () => {
  await offerWatch(async function* () {
    yield sampleSubscribe("other", "running", { cursor: 2 });
  });
  const next = vi.fn();
  const done = new Promise((end) => device.get("svc.demos").watch("threads-subscribe", { threadId: "thr_1" }, next, end));
  await expect(done).resolves.toMatchObject({ word: "bad" });
  expect(next).not.toHaveBeenCalled();
});

test.each(["queued", "running", "waiting_input", "waiting_approval", "empty"] as const)(
  "SSE event: end while %s emits offline so clients reconnect",
  async (mode) => {
    const state = mode === "empty" ? undefined : sampleSubscribe("thr_1", mode);
    const fetch = vi.fn(async () => {
      const body = [...(state ? [`data: ${JSON.stringify([["r", state]])}\n\n`] : []), "event: end\n\n"].join("");
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    });
    const next = vi.fn();
    const watch = agentWatch(() => ({ origin: ORIGIN, statement: async () => "signed", lifetime: new AbortController().signal, fetch }));
    await expect(new Promise((end) => watch("threads-subscribe", { threadId: "thr_1" }, next, end))).resolves.toMatchObject({
      word: "offline",
    });
  },
);

test("streamServiceWatch and agentWatch stream non-get watchable calls using retOf(description, call)", async () => {
  await signedIn();
  const extendedAgent: Description = {
    ...agent,
    calls: {
      ...agent.calls,
      "custom-stream": {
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
  };
  host.svc.provide(CITY, {
    description: extendedAgent,
    allows: (asker) => asker === ALICE,
    call: async () => ({ job: "j", state: "done", seq: 2 }),
    watches: {
      async *"custom-stream"(input) {
        const job = String(input.job);
        yield { job, state: "running", seq: 1, draftText: "Draft" };
        yield { job, state: "running", seq: 1, draftText: "Draft update" };
        yield { job, state: "done", seq: 2, draftText: "Draft update" };
      },
    },
  });
  await device.host.refresh();
  await device.services.settled();

  const frames: unknown[] = [];
  const done = new Promise<Error | undefined>((resolve) =>
    device.get("svc.demos").watch(
      "custom-stream",
      { job: "j" },
      (snap: unknown) => {
        frames.push(snap);
      },
      resolve,
    ),
  );
  await expect(done).resolves.toBeUndefined();
  expect(frames).toEqual([
    { job: "j", state: "running", seq: 1, draftText: "Draft" },
    { job: "j", state: "running", seq: 1, draftText: "Draft update" },
    { job: "j", state: "done", seq: 2, draftText: "Draft update" },
  ]);

  const directFrames: unknown[] = [];
  const customDesc: Description = {
    $type: "svc",
    v: 1,
    name: "meter",
    calls: {
      status: {
        args: { type: "map", req: ["id"], fields: { id: { type: "string" } } },
        ret: { type: "map", req: ["count"], fields: { count: { type: "integer" } } },
      },
    },
  };
  const customFetch = vi.fn(async () => {
    const body = [
      `data: ${JSON.stringify([["r", { count: 1 }]])}\n\n`,
      `data: ${JSON.stringify(diffRevisions({ count: 1 }, { count: 2 }))}\n\n`,
      "event: end\n\n",
    ].join("");
    return new Response(body, { headers: { "content-type": "text/event-stream" } });
  });
  const finalSnap = await streamServiceWatch(
    {
      origin: ORIGIN,
      service: "meter",
      description: customDesc,
      statement: async () => "signed",
      lifetime: new AbortController().signal,
      fetch: customFetch,
    },
    "status",
    { id: "m1" },
    (snap) => {
      directFrames.push(snap);
    },
  );
  expect(finalSnap).toEqual({ count: 2 });
  expect(directFrames).toEqual([{ count: 1 }, { count: 2 }]);
});
