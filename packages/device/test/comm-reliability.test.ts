import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { description as agentDescription } from "@pol/contract/svc/demos";
import { createHandler, type Provider, type Services, Storage, SvcFailure, SvcRegistry } from "@pol/host";
import { type Description, ROLE_TYPE } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, describe, expect, test, vi } from "vitest";
import { HostLink, KeyService, LinkService, ServiceError, ServiceTable, type SvcBridge } from "../src/index.ts";
import { ALICE, alice, BOB, bob, CITY, LINK } from "./rig.ts";

const ORIGIN = LINK.origin;

const publicDescription: Description = {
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

function makePublicProvider(): Provider {
  return {
    description: publicDescription,
    allows: () => true,
    async call() {
      return { ok: true };
    },
  };
}

function makeAgentProvider(allows: (asker: string | undefined) => boolean = (asker) => asker === ALICE): Provider {
  return {
    description: agentDescription,
    allows,
    async call(call, input) {
      if (call === "settings-get") return { key: "ok", provider: "Mock" };
      if (call === "threads-list") return { threads: [] };
      if (call === "threads-get") {
        if (input.threadId === "missing") throw new SvcFailure("none", "thread not found");
        return {
          thread: {
            threadId: String(input.threadId),
            botId: "demos",
            ownerDid: ALICE,
            title: "Test",
            isHome: false,
            state: "idle",
            unread: 0,
            artifactCount: 0,
            updatedAt: 1,
          },
          messages: [],
          cursor: 0,
          hasMoreBefore: false,
          hasMoreAfter: false,
        };
      }
      throw new SvcFailure("none", `unsupported test call ${call}`);
    },
  };
}

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

async function setupStack(
  options: {
    readonly loadKeyBeforeHost?: boolean;
    readonly retryMs?: readonly number[];
    readonly link?: Partial<typeof LINK>;
    readonly keysTable?: () => Record<string, string[]>;
    readonly intercept?: (request: Request, next: (req: Request) => Promise<Response>) => Response | Promise<Response>;
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "pol-comm-rel-"));
  const storage = new Storage(dir);
  const host = new Context();
  await host.use(SvcRegistry);
  const services: Services = host.svc.services;
  services.load(CITY, makePublicProvider());
  const unloadAgent = services.load(CITY, makeAgentProvider());

  const dynamicKeys = {
    isKeyOf: (by: string, pub: string) => ((options.keysTable?.() ?? { [ALICE]: [alice.pub], [BOB]: [bob.pub] })[by] ?? []).includes(pub),
    isCurrentKey: (by: string, pub: string) =>
      ((options.keysTable?.() ?? { [ALICE]: [alice.pub], [BOB]: [bob.pub] })[by] ?? []).includes(pub),
  };
  const handler = createHandler({ storage, keys: dynamicKeys, services });

  let zuSvcListCount = 0;
  const zuSvcAuthHeaders: (string | null)[] = [];

  const device = new Context();
  device.on("link/fetch", (request) => {
    const pathname = new URL(request.url).pathname;
    if (pathname === "/.well-known/zu-svc") {
      zuSvcListCount += 1;
      zuSvcAuthHeaders.push(request.headers.get("authorization"));
    }
    if (options.intercept) return Promise.resolve(options.intercept(request, handler));
    return handler(request);
  });

  await device.use(KeyService, { sensitive: [] });
  if (options.loadKeyBeforeHost) {
    device.keys.load({ did: ALICE, signer: alice });
  }
  await device.use(LinkService, { ...LINK, ...options.link });
  await device.use(ServiceTable);
  await device.use(HostLink, {
    origin: ORIGIN,
    city: CITY,
    ...(options.retryMs ? { retryMs: options.retryMs } : {}),
  });

  cleanups.push(async () => {
    await device.fiber.dispose();
    await host.fiber.dispose();
    storage.close();
    rmSync(dir, { recursive: true, force: true });
  });

  return {
    host,
    device,
    services,
    handler,
    unloadAgent,
    getZuSvcListCount: () => zuSvcListCount,
    resetZuSvcListCount: () => {
      zuSvcListCount = 0;
    },
    zuSvcAuthHeaders,
  };
}

describe("device host-link and link communication reliability", () => {
  test("recovers from initial cold-start 401 caused by +10m host Date clock skew and mounts authenticated svc.agent", async () => {
    const realNow = Date.now;
    const hostAheadMs = 10 * 60_000;

    const stack = await setupStack({
      loadKeyBeforeHost: true,
      retryMs: [15, 30],
      async intercept(request, next) {
        const spy = vi.spyOn(Date, "now").mockImplementation(() => realNow() + hostAheadMs);
        try {
          const res = await next(request);
          const headers = new Headers(res.headers);
          headers.set("date", new Date(realNow() + hostAheadMs).toUTCString());
          return new Response(res.body, { status: res.status, headers });
        } finally {
          spy.mockRestore();
        }
      },
    });

    await vi.waitFor(() => expect(stack.device.host.names).toContain("demos"));
    await stack.device.services.settled();
    const agentBridge = stack.device.get("svc.demos") as SvcBridge | undefined;
    expect(agentBridge).toBeDefined();
    if (!agentBridge) throw new Error("missing svc.agent");
    await expect(agentBridge.call("settings-get", {})).resolves.toEqual({ key: "ok", provider: "Mock" });
  });

  test("recovers from a transient initial 401 on zu-svc directory load once the server recovers and link/state or refresh fires", async () => {
    let failFirstAuthDirectory = true;

    const stack = await setupStack({
      loadKeyBeforeHost: true,
      retryMs: [15, 30],
      async intercept(request, next) {
        const pathname = new URL(request.url).pathname;
        if (pathname === "/.well-known/zu-svc" && request.headers.get("authorization") && failFirstAuthDirectory) {
          failFirstAuthDirectory = false;
          return new Response("warming key directory\n", {
            status: 401,
            headers: { "www-authenticate": "Zu", date: new Date().toUTCString() },
          });
        }
        return next(request);
      },
    });

    await vi.waitFor(() => expect(stack.device.host.names).toContain("pub"));
    stack.device.emit("link/state", "up", "down", ORIGIN);
    await stack.device.host.refresh();
    await stack.device.services.settled();

    expect(stack.device.host.names).toContain("demos");
    const agentBridge = stack.device.get("svc.demos") as SvcBridge | undefined;
    expect(agentBridge).toBeDefined();
    if (!agentBridge) throw new Error("missing svc.agent");
    await expect(agentBridge.call("threads-list", {})).resolves.toEqual({ threads: [] });
  });

  test("falls back from authenticated directory to anonymous on transient 401, unmounts svc.agent, and automatically remounts and executes agent call upon recovery", async () => {
    let failAuthDirectory = false;

    const stack = await setupStack({
      loadKeyBeforeHost: true,
      retryMs: [20, 40],
      async intercept(request, next) {
        const pathname = new URL(request.url).pathname;
        if (pathname === "/.well-known/zu-svc" && request.headers.get("authorization") && failAuthDirectory) {
          return new Response("temporary key store outage\n", {
            status: 401,
            headers: { "www-authenticate": "Zu", date: new Date().toUTCString() },
          });
        }
        const res = await next(request);
        const headers = new Headers(res.headers);
        headers.set("date", new Date().toUTCString());
        return new Response(res.body, { status: res.status, headers });
      },
    });

    await vi.waitFor(() => expect([...stack.device.host.names].sort()).toEqual(["demos", "pub"]));
    await stack.device.services.settled();
    expect(stack.device.services.readiness("demos")).toBe("ready");
    await expect((stack.device.get("svc.demos") as SvcBridge).call("settings-get", {})).resolves.toEqual({
      key: "ok",
      provider: "Mock",
    });

    failAuthDirectory = true;
    await stack.device.host.refresh();
    await stack.device.services.settled();

    expect(stack.device.host.names).toEqual(["pub"]);
    expect(stack.device.get("svc.demos")).toBeUndefined();
    expect(stack.device.services.directory().directoryMode).toBe("anonymous");
    await expect((stack.device.get("svc.pub") as SvcBridge).call("ping", {})).resolves.toEqual({ ok: true });

    failAuthDirectory = false;
    await vi.waitFor(() => expect(stack.device.host.names).toContain("demos"));
    await stack.device.services.settled();

    expect(stack.device.services.readiness("demos")).toBe("ready");
    expect(stack.device.services.directory().directoryMode).toBe("authenticated");
    await expect((stack.device.get("svc.demos") as SvcBridge).call("settings-get", {})).resolves.toEqual({
      key: "ok",
      provider: "Mock",
    });
  });

  test("drops authenticated services immediately and halts after bounded retries when an identity key is genuinely revoked", async () => {
    let activeKeys: Record<string, string[]> = { [ALICE]: [alice.pub] };
    const stack = await setupStack({
      loadKeyBeforeHost: true,
      retryMs: [15, 30],
      keysTable: () => activeKeys,
      async intercept(request, next) {
        const res = await next(request);
        const headers = new Headers(res.headers);
        headers.set("date", new Date().toUTCString());
        return new Response(res.body, { status: res.status, headers });
      },
    });

    await vi.waitFor(() => expect([...stack.device.host.names].sort()).toEqual(["demos", "pub"]));
    await stack.device.services.settled();
    expect(stack.device.get("svc.demos")).toBeDefined();

    activeKeys = {};
    const authAttemptsBeforeRevoke = stack.zuSvcAuthHeaders.filter((h) => h !== null).length;
    await stack.device.host.refresh();
    await stack.device.services.settled();

    expect(stack.device.host.names).toEqual(["pub"]);
    expect(stack.device.get("svc.demos")).toBeUndefined();

    await new Promise((resolve) => setTimeout(resolve, 120));
    const totalAuthAfterTerminal = stack.zuSvcAuthHeaders.filter((h) => h !== null).length;
    const authAttemptsAfterRevoke = totalAuthAfterTerminal - authAttemptsBeforeRevoke;
    expect(authAttemptsAfterRevoke).toBeGreaterThanOrEqual(1);
    expect(authAttemptsAfterRevoke).toBeLessThanOrEqual(4);

    stack.device.emit("link/state", "up", "down", ORIGIN);
    stack.device.emit("link/woken");
    await stack.device.host.refresh();
    await stack.device.services.settled();
    await new Promise((resolve) => setTimeout(resolve, 60));

    expect(stack.zuSvcAuthHeaders.filter((h) => h !== null).length - totalAuthAfterTerminal).toBe(0);
    expect(stack.device.get("svc.demos")).toBeUndefined();
    await expect((stack.device.get("svc.pub") as SvcBridge).call("ping", {})).resolves.toEqual({ ok: true });
  });

  test("does not re-fetch /.well-known/zu-svc when an active service call returns a business 404 SvcFailure('none')", async () => {
    const stack = await setupStack({ loadKeyBeforeHost: true });
    await vi.waitFor(() => expect(stack.device.host.names).toContain("demos"));
    await stack.device.services.settled();

    const listCountAfterMount = stack.getZuSvcListCount();
    expect(listCountAfterMount).toBe(1);

    const agentBridge = stack.device.get("svc.demos") as SvcBridge;
    const pubBridge = stack.device.get("svc.pub") as SvcBridge;
    const err = await agentBridge.call("threads-get", { threadId: "missing" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ServiceError);
    expect(err).toMatchObject({ word: "none", status: 404, service: "demos", call: "threads-get" });

    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(stack.getZuSvcListCount()).toBe(1);
    expect(stack.device.host.names).toContain("demos");
    await expect(pubBridge.call("ping", {})).resolves.toEqual({ ok: true });
    await expect(agentBridge.call("settings-get", {})).resolves.toEqual({ key: "ok", provider: "Mock" });
  });

  test("cleanly unmounts and remounts svc.agent when the service temporarily disappears from and re-registers in the host directory", async () => {
    const stack = await setupStack({ loadKeyBeforeHost: true });
    await vi.waitFor(() => expect(stack.device.host.names).toContain("demos"));
    await stack.device.services.settled();

    const lifecycle: string[] = [];
    await stack.device.use({
      name: "agent-consumer",
      inject: ["svc.demos"],
      apply(ctx: Context) {
        lifecycle.push("mounted");
        ctx.effect(() => () => lifecycle.push("unmounted"));
      },
    });
    await vi.waitFor(() => expect(lifecycle).toEqual(["mounted"]));

    stack.unloadAgent();
    await stack.device.host.refresh();
    await stack.device.services.settled();

    expect(stack.device.host.names).toEqual(["pub"]);
    expect(stack.device.get("svc.demos")).toBeUndefined();
    expect(stack.device.services.readiness("demos")).toBe("not_found");
    expect(lifecycle).toEqual(["mounted", "unmounted"]);

    stack.services.load(CITY, makeAgentProvider());
    await stack.device.host.refresh();
    await stack.device.services.settled();

    expect([...stack.device.host.names].sort()).toEqual(["demos", "pub"]);
    expect(stack.device.services.readiness("demos")).toBe("ready");
    expect(lifecycle).toEqual(["mounted", "unmounted", "mounted"]);
    await expect((stack.device.get("svc.demos") as SvcBridge).call("settings-get", {})).resolves.toEqual({ key: "ok", provider: "Mock" });
  });

  test("wakes LinkService and HostLink recovery on a >15s wall-clock sleep-wake jump or visibilitychange", async () => {
    const prevDocument = (globalThis as { document?: unknown }).document;
    const docTarget = new EventTarget();
    let visibility = "visible";
    Object.defineProperty(docTarget, "visibilityState", {
      get: () => visibility,
      configurable: true,
    });
    vi.stubGlobal("document", docTarget);

    try {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-06-01T00:00:00Z"));
      let hostUp = false;

      const stack = await setupStack({
        loadKeyBeforeHost: true,
        retryMs: [10, 20],
        link: {
          downAfterMs: 10,
          retryBaseMs: 30_000,
          retryMaxMs: 30_000,
          deadlineMs: 200,
        },
        async intercept(request, next) {
          if (!hostUp) throw new TypeError("fetch failed");
          return next(request);
        },
      });

      await vi.advanceTimersByTimeAsync(100);
      expect(stack.device.link.state).toBe("down");
      expect(stack.device.host.names).toEqual([]);

      hostUp = true;
      vi.setSystemTime(new Date(Date.now() + 60_000));
      await vi.advanceTimersByTimeAsync(5_000);

      expect(stack.device.link.state).toBe("up");
      expect(stack.device.host.names).toContain("demos");

      stack.unloadAgent();
      await stack.device.host.refresh();
      expect(stack.device.host.names).not.toContain("demos");

      stack.services.load(CITY, makeAgentProvider());
      visibility = "hidden";
      docTarget.dispatchEvent(new Event("visibilitychange"));
      visibility = "visible";
      docTarget.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(50);

      expect(stack.device.host.names).toContain("demos");
    } finally {
      if (prevDocument === undefined) Reflect.deleteProperty(globalThis, "document");
      else vi.stubGlobal("document", prevDocument);
    }
  });

  test("never mounts userA-only services under userB when switching identity while userA's slow zu-svc directory response is in flight", async () => {
    let releaseAliceDirectory: (() => void) | undefined;
    const aliceDirectoryGate = new Promise<void>((resolve) => {
      releaseAliceDirectory = resolve;
    });
    let markAliceInFlight: (() => void) | undefined;
    const aliceInFlight = new Promise<void>((resolve) => {
      markAliceInFlight = resolve;
    });
    let releaseBobDirectory: (() => void) | undefined;
    const bobDirectoryGate = new Promise<void>((resolve) => {
      releaseBobDirectory = resolve;
    });

    let directoryCallIndex = 0;
    const stack = await setupStack({
      loadKeyBeforeHost: false,
      async intercept(request, next) {
        const pathname = new URL(request.url).pathname;
        if (pathname === "/.well-known/zu-svc" && request.headers.get("authorization")) {
          directoryCallIndex += 1;
          if (directoryCallIndex === 1) {
            markAliceInFlight?.();
            await aliceDirectoryGate;
          } else if (directoryCallIndex === 2) {
            await bobDirectoryGate;
          }
        }
        return next(request);
      },
    });

    await vi.waitFor(() => expect(stack.device.host.names).toEqual(["pub"]));

    const mountedUnderDid: (string | undefined)[] = [];
    await stack.device.use({
      name: "identity-isolation-probe",
      inject: ["svc.demos"],
      apply() {
        mountedUnderDid.push(stack.device.keys.did());
      },
    });

    stack.device.keys.load({ did: ALICE, signer: alice });
    await aliceInFlight;

    stack.device.keys.load({ did: BOB, signer: bob });
    releaseAliceDirectory?.();
    await new Promise((resolve) => setTimeout(resolve, 40));

    expect(stack.device.keys.did()).toBe(BOB);
    expect(stack.device.host.names).not.toContain("demos");
    expect(mountedUnderDid).not.toContain(BOB);

    releaseBobDirectory?.();
    await new Promise((resolve) => setTimeout(resolve, 40));
    await stack.device.services.settled();

    expect(stack.device.host.names).toEqual(["pub"]);
    expect(stack.device.get("svc.demos")).toBeUndefined();
    expect(mountedUnderDid).toEqual([]);
    expect(ROLE_TYPE).toBe("city/role");
  });

  test("C1: reports offline while link is down despite mounted city offers and disposes authenticated offers when post-401 anonymous fallback fails", async () => {
    let failAuthWith401 = false;
    let failAnonWith502 = false;

    const stack = await setupStack({
      loadKeyBeforeHost: true,
      retryMs: [50, 100],
      async intercept(request, next) {
        const pathname = new URL(request.url).pathname;
        if (pathname === "/.well-known/zu-svc") {
          const hasAuth = Boolean(request.headers.get("authorization"));
          if (hasAuth && failAuthWith401) {
            return new Response("expired credential\n", {
              status: 401,
              headers: { "www-authenticate": "Zu", date: new Date().toUTCString() },
            });
          }
          if (!hasAuth && failAnonWith502) {
            return new Response("bad gateway\n", {
              status: 502,
              headers: { date: new Date().toUTCString() },
            });
          }
        }
        const res = await next(request);
        const headers = new Headers(res.headers);
        headers.set("date", new Date().toUTCString());
        return new Response(res.body, { status: res.status, headers });
      },
    });

    await vi.waitFor(() => expect([...stack.device.host.names].sort()).toEqual(["demos", "pub"]));
    await stack.device.services.settled();
    expect(stack.device.services.readiness("demos")).toBe("ready");

    stack.device.emit("link/state", "down", "up", ORIGIN);
    expect(stack.device.services.directory().active.demos).toBe("city");
    expect(stack.device.services.readiness("demos")).toBe("offline");

    stack.device.emit("link/state", "up", "down", ORIGIN);
    expect(stack.device.services.readiness("demos")).toBe("ready");

    failAuthWith401 = true;
    failAnonWith502 = true;
    await expect(stack.device.host.refresh()).rejects.toThrow();
    await stack.device.services.settled();

    expect(stack.device.host.names).toEqual(["pub"]);
    expect(stack.device.get("svc.demos")).toBeUndefined();
    expect(stack.device.services.readiness("demos", { requiresAuth: true })).toBe("auth_expired");
  });
});
