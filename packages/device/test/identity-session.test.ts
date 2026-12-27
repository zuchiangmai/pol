import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadInCompartment } from "@pol/boot/sandbox";
import { description as agentDescription } from "@pol/contract/svc/demos";
import { createHandler, type Provider, type Services, Storage, SvcFailure, SvcRegistry } from "@pol/host";
import type { Description } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  HostLink,
  IdentitySession,
  KeyService,
  LinkService,
  type RegistrationState,
  ServiceError,
  ServiceTable,
  type SvcBridge,
} from "../src/index.ts";
import { ALICE, alice, BOB, bob, CITY, LINK } from "./rig.ts";

const ORIGIN = LINK.origin;
const OTHER_CITY = "did:zu:citybbbbbbbbbbbbbbbbbbbb";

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

function makePublicProvider(): Provider {
  return {
    description: pubDesc,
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
      throw new SvcFailure("none", `unsupported ${call}`);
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

describe("IdentitySession, LinkService wake-gap probe, and domain.services readiness", () => {
  test("tracks ownerEpoch and credentialGeneration monotonically across DID, city, vault, and registration changes", async () => {
    const ctx = new Context();
    cleanups.push(() => ctx.fiber.dispose());
    let currentCity = CITY;
    let regState: RegistrationState = "unknown";
    ctx.provide("city", {
      now: () => ({ did: currentCity }),
    });
    ctx.provide("registration", {
      status: () => ({ state: regState }),
    });

    await ctx.use(KeyService, { sensitive: [] });
    await ctx.use(IdentitySession, { retryMs: [20, 40, 80] });

    const s0 = ctx.identitySession.snapshot();
    expect(s0).toMatchObject({
      state: "anonymous",
      did: undefined,
      city: CITY,
      ownerEpoch: 0,
      credentialGeneration: 0,
    });

    const sig0 = ctx.identitySession.ownerSignal();
    ctx.keys.load({ did: ALICE, signer: alice });
    expect(sig0.aborted).toBe(true);
    expect(sig0.reason).toBe("auth");

    const s1 = ctx.identitySession.snapshot();
    expect(s1).toMatchObject({
      state: "authenticating",
      did: ALICE,
      pub: alice.pub,
      ownerEpoch: 1,
      credentialGeneration: 1,
    });

    const sig1 = ctx.identitySession.ownerSignal();
    const watch1 = ctx.identitySession.watchSignal();
    ctx.keys.load({ did: ALICE, signer: alice });
    expect(sig1.aborted).toBe(false);
    expect(watch1.aborted).toBe(true);
    expect(watch1.reason).toBe("stale");
    expect(ctx.identitySession.ownerEpoch).toBe(1);
    expect(ctx.identitySession.credentialGeneration).toBe(2);

    ctx.emit("keys/vault", ALICE, new Uint8Array([1]));
    expect(ctx.identitySession.ownerEpoch).toBe(1);
    expect(ctx.identitySession.credentialGeneration).toBe(3);

    ctx.emit("city/changed");
    expect(ctx.identitySession.ownerEpoch).toBe(1);
    expect(ctx.identitySession.credentialGeneration).toBe(3);

    currentCity = OTHER_CITY;
    ctx.emit("city/changed");
    expect(sig1.aborted).toBe(true);
    expect(sig1.reason).toBe("auth");
    expect(ctx.identitySession.snapshot()).toMatchObject({
      city: OTHER_CITY,
      ownerEpoch: 2,
      credentialGeneration: 4,
    });

    regState = "unregistered";
    ctx.emit("registration/status");
    expect(ctx.identitySession.state).toBe("unregistered");
    expect((await ctx.identitySession.authorize(ORIGIN)).header).toBeUndefined();

    regState = "registered";
    ctx.emit("registration/status");
    expect(ctx.identitySession.state).toBe("authenticating");
    expect(ctx.identitySession.credentialGeneration).toBe(5);
    expect((await ctx.identitySession.authorize(ORIGIN)).header).toMatch(/^Zu /);

    const sig2 = ctx.identitySession.ownerSignal();
    ctx.keys.load({ did: BOB, signer: bob });
    expect(sig2.aborted).toBe(true);
    expect(ctx.identitySession.snapshot()).toMatchObject({
      did: BOB,
      ownerEpoch: 3,
      credentialGeneration: 6,
      state: "authenticating",
    });

    ctx.keys.unload();
    expect(ctx.identitySession.snapshot()).toMatchObject({
      did: undefined,
      ownerEpoch: 4,
      credentialGeneration: 7,
      state: "anonymous",
    });
  });

  test("suppresses background authorize calls while auth_failed and caps recovery at 3 probes before terminal revoked", async () => {
    vi.useFakeTimers();
    const ctx = new Context();
    cleanups.push(() => ctx.fiber.dispose());
    let hostClock: number | undefined = Date.now();
    ctx.provide("link", {
      origin: ORIGIN,
      hostNow: () => hostClock,
    });
    await ctx.use(KeyService, { sensitive: [] });
    await ctx.use(IdentitySession, { retryMs: [100, 200, 400] });
    ctx.keys.load({ did: ALICE, signer: alice });

    let probes = 0;
    ctx.on("identity/probe", () => {
      probes += 1;
    });

    const a1 = await ctx.identitySession.authorize(ORIGIN, { allowRecoveryProbe: true });
    expect(a1.header).toMatch(/^Zu /);
    expect(ctx.identitySession.reportUnauthorized(a1)).toBe("scheduled");
    expect(ctx.identitySession.state).toBe("auth_failed");
    expect(ctx.identitySession.snapshot().retryAt).toBeDefined();

    const suppressed = await ctx.identitySession.authorize(ORIGIN);
    expect(suppressed.header).toBeUndefined();

    await vi.advanceTimersByTimeAsync(100);
    expect(probes).toBe(1);
    const a2 = await ctx.identitySession.authorize(ORIGIN, { allowRecoveryProbe: true });
    expect(a2.header).toMatch(/^Zu /);
    expect(ctx.identitySession.reportUnauthorized(a2)).toBe("scheduled");

    await vi.advanceTimersByTimeAsync(200);
    expect(probes).toBe(2);
    const a3 = await ctx.identitySession.authorize(ORIGIN, { allowRecoveryProbe: true });
    expect(a3.header).toMatch(/^Zu /);
    expect(ctx.identitySession.reportUnauthorized(a3)).toBe("scheduled");

    await vi.advanceTimersByTimeAsync(400);
    expect(probes).toBe(3);
    const a4 = await ctx.identitySession.authorize(ORIGIN, { allowRecoveryProbe: true });
    expect(a4.header).toMatch(/^Zu /);
    expect(ctx.identitySession.reportUnauthorized(a4)).toBe("terminal");
    expect(ctx.identitySession.state).toBe("revoked");
    expect(ctx.identitySession.snapshot().retryAt).toBeUndefined();

    ctx.emit("link/state", "up", "down", ORIGIN);
    ctx.emit("link/woken");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(probes).toBe(3);
    expect((await ctx.identitySession.authorize(ORIGIN, { allowRecoveryProbe: true })).header).toBeUndefined();

    hostClock = undefined;
    expect(hostClock).toBeUndefined();
  });

  test("probes on >15s wall-clock sleep-wake jump even while LinkService state is up, detecting dead post-sleep link", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-01T00:00:00Z"));
    let hostReachable = true;
    let probeHits = 0;
    let wokenCount = 0;

    const ctx = new Context();
    cleanups.push(() => ctx.fiber.dispose());
    ctx.on("link/woken", () => {
      wokenCount += 1;
    });
    ctx.on("link/fetch", async (req) => {
      if (new URL(req.url).pathname === "/.well-known/zu-svc") probeHits += 1;
      if (!hostReachable) throw new TypeError("network unreachable after sleep");
      return new Response("ok", { status: 200, headers: { date: new Date().toUTCString() } });
    });

    await ctx.use(LinkService, {
      origin: ORIGIN,
      deadlineMs: 100,
      downAfterMs: 20,
      retryBaseMs: 5_000,
      retryMaxMs: 30_000,
      probe: "/.well-known/zu-svc",
    });
    expect(ctx.link.state).toBe("up");
    expect(probeHits).toBe(0);

    hostReachable = false;
    vi.setSystemTime(new Date(Date.now() + 25_000));
    await vi.advanceTimersByTimeAsync(5_000);

    expect(wokenCount).toBe(1);
    expect(probeHits).toBeGreaterThanOrEqual(1);
    await vi.advanceTimersByTimeAsync(50);
    expect(ctx.link.state).toBe("down");
  });

  test("exposes frozen read-only domain.services to sandboxed plugins, drops auth services on keys/unloaded, and refreshes on missing-endpoint 404", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pol-id-sess-"));
    const storage = new Storage(dir);
    const host = new Context();
    await host.use(SvcRegistry);
    const services: Services = host.svc.services;
    services.load(CITY, makePublicProvider());
    const unloadAgent = services.load(CITY, makeAgentProvider());

    const activeKeys: Record<string, string[]> = { [ALICE]: [alice.pub] };
    const handler = createHandler({
      storage,
      keys: {
        isKeyOf: (by, pub) => (activeKeys[by] ?? []).includes(pub),
        isCurrentKey: (by, pub) => (activeKeys[by] ?? []).includes(pub),
      },
      services,
    });

    let listCalls = 0;
    const device = new Context();
    device.on("link/fetch", (req) => {
      if (new URL(req.url).pathname === "/.well-known/zu-svc") listCalls += 1;
      return handler(req);
    });

    await device.use(KeyService, { sensitive: [] });
    device.keys.load({ did: ALICE, signer: alice });
    await device.use(LinkService, LINK);
    await device.use(IdentitySession, { city: CITY, retryMs: [20, 40] });
    await device.use(ServiceTable);
    await device.use(HostLink, { origin: ORIGIN, city: CITY });

    cleanups.push(async () => {
      await device.fiber.dispose();
      await host.fiber.dispose();
      storage.close();
      rmSync(dir, { recursive: true, force: true });
    });

    await vi.waitFor(() => expect(device.host.names.sort()).toEqual(["demos", "pub"]));
    await device.services.settled();

    expect("set" in device.services.directorySource).toBe(false);
    expect(Object.isFrozen(device.services.directorySource)).toBe(true);
    expect(device.services.readiness("demos")).toBe("ready");
    expect(device.services.readiness("workflow")).toBe("not_found");
    expect(device.services.directory()).toMatchObject({
      phase: "ready",
      directoryMode: "authenticated",
      authState: "authenticated",
      did: ALICE,
      active: { demos: "city", pub: "city" },
    });

    const compartmentSnapshots: unknown[] = [];
    const plugin = loadInCompartment(
      "directory-reader",
      `(require) => {
        const record = require("test-record");
        return {
          inject: ["domain.services"],
          apply(ctx) {
            const src = ctx["domain.services"];
            record({ hasSet: "set" in src, snap: src.getSnapshot() });
            const stop = src.subscribe(() => record({ snap: src.getSnapshot() }));
            ctx.effect(() => stop);
          },
        };
      }`,
      { shared: { "test-record": (v: unknown) => compartmentSnapshots.push(v) } },
    );
    await device.use(plugin);
    expect(compartmentSnapshots[0]).toMatchObject({
      hasSet: false,
      snap: { phase: "ready", directoryMode: "authenticated", authState: "authenticated" },
    });

    const agentBridge = device.get("svc.demos") as SvcBridge;
    unloadAgent();
    const listBeforeMissingCall = listCalls;
    const err = await agentBridge.call("settings-get", {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ServiceError);
    expect(err).toMatchObject({ word: "none", status: 404 });

    await vi.waitFor(() => expect(device.get("svc.demos")).toBeUndefined());
    expect(listCalls).toBeGreaterThan(listBeforeMissingCall);
    expect(device.services.readiness("demos")).toBe("not_found");

    services.load(CITY, makeAgentProvider());
    await device.host.refresh();
    await device.services.settled();
    expect(device.services.readiness("demos")).toBe("ready");
    await expect((device.get("svc.demos") as SvcBridge).call("settings-get", {})).resolves.toEqual({
      key: "ok",
      provider: "Mock",
    });

    device.keys.unload();
    await vi.waitFor(() => expect(device.get("svc.demos")).toBeUndefined());
    await device.services.settled();
    expect(device.services.directory()).toMatchObject({
      phase: "ready",
      directoryMode: "anonymous",
      authState: "anonymous",
      did: undefined,
    });
    expect(device.services.readiness("demos", { requiresAuth: true })).toBe("auth_expired");
  });

  test("C2 & C4: fences late pre-rotation 401s by credentialGeneration and ignores pre-401 authorized responses by outcomeSeq", async () => {
    vi.useFakeTimers();
    const ctx = new Context();
    cleanups.push(() => ctx.fiber.dispose());
    ctx.provide("link", {
      origin: ORIGIN,
      hostNow: () => Date.now(),
    });
    await ctx.use(KeyService, { sensitive: [] });
    await ctx.use(IdentitySession, { city: CITY, retryMs: [100, 200, 400] });
    ctx.keys.load({ did: ALICE, signer: alice });

    const preRotationAttempt = await ctx.identitySession.authorize(ORIGIN);
    expect(preRotationAttempt.credentialGeneration).toBe(1);

    ctx.keys.load({ did: ALICE, signer: alice });
    expect(ctx.identitySession.credentialGeneration).toBe(2);
    const postRotationAttempt = await ctx.identitySession.authorize(ORIGIN);
    ctx.identitySession.reportAuthorized(postRotationAttempt);
    expect(ctx.identitySession.state).toBe("authenticated");

    expect(ctx.identitySession.reportUnauthorized(preRotationAttempt)).toBe("stale");
    expect(ctx.identitySession.state).toBe("authenticated");
    expect(ctx.identitySession.snapshot().retryAt).toBeUndefined();

    const olderInFlight = await ctx.identitySession.authorize(ORIGIN);
    const failingCall = await ctx.identitySession.authorize(ORIGIN);
    expect(olderInFlight.outcomeSeq).toBe(failingCall.outcomeSeq);

    expect(ctx.identitySession.reportUnauthorized(failingCall)).toBe("scheduled");
    expect(ctx.identitySession.state).toBe("auth_failed");

    ctx.identitySession.reportAuthorized(olderInFlight);
    expect(ctx.identitySession.state).toBe("auth_failed");
    expect(ctx.identitySession.snapshot().retryAt).toBeDefined();

    const freshRecoveryProbe = await ctx.identitySession.authorize(ORIGIN, { allowRecoveryProbe: true });
    expect(freshRecoveryProbe.outcomeSeq).toBeGreaterThan(olderInFlight.outcomeSeq);
    ctx.identitySession.reportAuthorized(freshRecoveryProbe);
    expect(ctx.identitySession.state).toBe("authenticated");
    expect(ctx.identitySession.snapshot().retryAt).toBeUndefined();
  });

  test("C3: configure({ city }) publishes initial undefined -> city immediately and resets session state on city switch", async () => {
    vi.useFakeTimers();
    const ctx = new Context();
    cleanups.push(() => ctx.fiber.dispose());
    ctx.provide("link", {
      origin: ORIGIN,
      hostNow: () => Date.now(),
    });
    await ctx.use(KeyService, { sensitive: [] });
    ctx.keys.load({ did: ALICE, signer: alice });
    await ctx.use(IdentitySession, { retryMs: [100, 200, 400] });
    await ctx.use(ServiceTable);

    expect(ctx.identitySession.snapshot().city).toBeUndefined();
    expect(ctx.services.directory().city).toBeUndefined();
    const epochBeforeInitialCity = ctx.identitySession.ownerEpoch;

    ctx.identitySession.configure({ city: CITY });
    expect(ctx.identitySession.ownerEpoch).toBe(epochBeforeInitialCity);
    expect(ctx.identitySession.snapshot().city).toBe(CITY);
    expect(ctx.services.directory().city).toBe(CITY);

    const a1 = await ctx.identitySession.authorize(ORIGIN);
    ctx.identitySession.reportAuthorized(a1);
    expect(ctx.identitySession.state).toBe("authenticated");

    const a2 = await ctx.identitySession.authorize(ORIGIN);
    expect(ctx.identitySession.reportUnauthorized(a2)).toBe("scheduled");
    expect(ctx.identitySession.state).toBe("auth_failed");
    expect(ctx.identitySession.snapshot().retryAt).toBeDefined();

    const ownerSig = ctx.identitySession.ownerSignal();
    let staleProbes = 0;
    ctx.on("identity/probe", () => {
      staleProbes += 1;
    });

    ctx.identitySession.configure({ city: OTHER_CITY });
    expect(ownerSig.aborted).toBe(true);
    expect(ctx.identitySession.ownerEpoch).toBe(epochBeforeInitialCity + 1);
    expect(ctx.identitySession.state).toBe("authenticating");
    expect(ctx.identitySession.snapshot().city).toBe(OTHER_CITY);
    expect(ctx.identitySession.snapshot().retryAt).toBeUndefined();
    expect(ctx.services.directory().city).toBe(OTHER_CITY);

    await vi.advanceTimersByTimeAsync(500);
    expect(staleProbes).toBe(0);
  });

  test("Z3 CHECK-1F, CHECK-1G, CHECK-1H: deduplicates concurrent cold-start clock-skew retries, prevents revoked resurrection, resets authFailures on registering, and rejects headerless reportUnauthorized", async () => {
    vi.useFakeTimers();
    const ctx = new Context();
    cleanups.push(() => ctx.fiber.dispose());
    let hostClock: number | undefined;
    let regState: RegistrationState = "unknown";
    ctx.provide("link", {
      origin: ORIGIN,
      hostNow: () => hostClock,
    });
    ctx.provide("registration", {
      status: () => ({ state: regState }),
    });
    await ctx.use(KeyService, { sensitive: [] });
    await ctx.use(IdentitySession, { city: CITY, retryMs: [50, 100, 200] });
    ctx.keys.load({ did: ALICE, signer: alice });

    const anonAttempt = await ctx.identitySession.authorize(ORIGIN);
    const headerlessAttempt = { ...anonAttempt, header: undefined };
    expect(ctx.identitySession.reportUnauthorized(headerlessAttempt)).toBe("stale");
    expect(ctx.identitySession.state).toBe("authenticating");

    const coldA = await ctx.identitySession.authorize(ORIGIN);
    const coldB = await ctx.identitySession.authorize(ORIGIN);
    expect(coldA.hadHostClock).toBe(false);
    expect(coldB.hadHostClock).toBe(false);
    expect(coldA.credentialGeneration).toBe(1);
    expect(coldB.credentialGeneration).toBe(1);

    hostClock = Date.now() + 600_000;
    expect(ctx.identitySession.reportUnauthorized(coldA)).toBe("retry_now");
    expect(ctx.identitySession.credentialGeneration).toBe(2);
    expect(ctx.identitySession.reportUnauthorized(coldB)).toBe("stale");
    expect(ctx.identitySession.credentialGeneration).toBe(2);

    for (let i = 0; i < 3; i += 1) {
      const probe = await ctx.identitySession.authorize(ORIGIN, { allowRecoveryProbe: true });
      expect(ctx.identitySession.reportUnauthorized(probe)).toBe("scheduled");
    }
    expect(ctx.identitySession.state).toBe("auth_failed");

    regState = "unregistered";
    ctx.emit("registration/status");
    expect(ctx.identitySession.state).toBe("unregistered");

    regState = "registering";
    ctx.emit("registration/status");
    expect(ctx.identitySession.state).toBe("authenticating");

    const duringRegistering = await ctx.identitySession.authorize(ORIGIN, { allowRecoveryProbe: true });
    expect(ctx.identitySession.reportUnauthorized(duringRegistering)).toBe("scheduled");
    expect(ctx.identitySession.state).toBe("auth_failed");

    for (let i = 0; i < 2; i += 1) {
      const probe = await ctx.identitySession.authorize(ORIGIN, { allowRecoveryProbe: true });
      expect(ctx.identitySession.reportUnauthorized(probe)).toBe("scheduled");
    }
    const terminalProbe = await ctx.identitySession.authorize(ORIGIN, { allowRecoveryProbe: true });
    expect(ctx.identitySession.reportUnauthorized(terminalProbe)).toBe("terminal");
    expect(ctx.identitySession.state).toBe("revoked");

    const syntheticColdAtRevoked = {
      ...terminalProbe,
      credentialGeneration: ctx.identitySession.credentialGeneration,
      hadHostClock: false,
    };
    expect(ctx.identitySession.reportUnauthorized(syntheticColdAtRevoked)).toBe("terminal");
    expect(ctx.identitySession.state).toBe("revoked");
  });

  test("enforces link origin filtering, wake timer cancellation, empty cityHint normalization, unregistered initial state, and stopped guards", async () => {
    vi.useFakeTimers();
    const ctx = new Context();
    cleanups.push(() => ctx.fiber.dispose());
    let regState: RegistrationState = "unregistered";
    ctx.provide("link", {
      origin: ORIGIN,
      hostNow: () => Date.now(),
    });
    ctx.provide("registration", {
      status: () => ({ state: regState }),
    });
    await ctx.use(KeyService, { sensitive: [] });
    ctx.keys.load({ did: ALICE, signer: alice });
    await ctx.use(IdentitySession, { city: "", retryMs: [100, 200, 400] });

    expect(ctx.identitySession.snapshot().city).toBeUndefined();
    expect(ctx.identitySession.state).toBe("unregistered");

    let changedCount = 0;
    let probeCount = 0;
    ctx.on("identity/changed", () => {
      changedCount += 1;
    });
    ctx.on("identity/probe", () => {
      probeCount += 1;
    });

    regState = "registering";
    ctx.emit("registration/status");
    expect(ctx.identitySession.state).toBe("authenticating");
    expect(changedCount).toBe(1);

    ctx.emit("registration/status");
    expect(changedCount).toBe(1);

    ctx.emit("link/woken");
    expect(probeCount).toBe(0);

    const a1 = await ctx.identitySession.authorize(ORIGIN);
    expect(ctx.identitySession.reportUnauthorized(a1)).toBe("scheduled");
    expect(ctx.identitySession.state).toBe("auth_failed");
    expect(ctx.identitySession.snapshot().retryAt).toBeDefined();

    ctx.emit("link/state", "up", "down", "https://foreign.example");
    expect(probeCount).toBe(0);

    await vi.advanceTimersByTimeAsync(20);
    ctx.emit("link/state", "up", "down", ORIGIN);
    expect(probeCount).toBe(1);

    await vi.advanceTimersByTimeAsync(120);
    expect(probeCount).toBe(1);

    const a2 = await ctx.identitySession.authorize(ORIGIN, { allowRecoveryProbe: true });
    expect(ctx.identitySession.reportUnauthorized(a2)).toBe("scheduled");
    expect(ctx.identitySession.snapshot().retryAt).toBeDefined();
    const beforeRegClear = changedCount;
    regState = "registering";
    ctx.emit("registration/status");
    expect(ctx.identitySession.snapshot().retryAt).toBeUndefined();
    expect(changedCount).toBe(beforeRegClear + 1);

    const validAttempt = await ctx.identitySession.authorize(ORIGIN, { allowRecoveryProbe: true });
    ctx.identitySession.reportAuthorized({ ...validAttempt, header: undefined });
    ctx.identitySession.reportAuthorized({ ...validAttempt, ownerEpoch: validAttempt.ownerEpoch + 99 });
    ctx.identitySession.reportAuthorized({ ...validAttempt, credentialGeneration: validAttempt.credentialGeneration + 99 });
    expect(ctx.identitySession.state).toBe("auth_failed");

    ctx.identitySession.reportAuthorized(validAttempt);
    expect(ctx.identitySession.state).toBe("authenticated");

    ctx.keys.unload();
    const epochAfterFirstUnload = ctx.identitySession.ownerEpoch;
    ctx.emit("keys/unloaded", ALICE);
    expect(ctx.identitySession.ownerEpoch).toBe(epochAfterFirstUnload);

    ctx.keys.load({ did: ALICE, signer: alice });
    const stoppedSession = ctx.identitySession;
    const preStopAttempt = await stoppedSession.authorize(ORIGIN);
    await ctx.fiber.dispose();
    stoppedSession.reportAuthorized(preStopAttempt);
    expect(stoppedSession.reportUnauthorized(preStopAttempt)).toBe("stale");
  });
});
