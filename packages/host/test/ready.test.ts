import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PolLoader } from "@pol/boot";
import { Context, Service } from "cordis";
import { afterEach, expect, test } from "vitest";
import AuthService from "../src/plugins/auth.ts";
import BlobsService from "../src/plugins/blobs.ts";
import CitiesService from "../src/plugins/cities.ts";
import DidService from "../src/plugins/did.ts";
import HttpService from "../src/plugins/http.ts";
import RecordsService from "../src/plugins/records.ts";
import SvcService from "../src/plugins/registry.ts";
import SyncService from "../src/plugins/sync.ts";

let dir = "";
let root: Context | undefined;

afterEach(async () => {
  await root?.fiber.dispose();
  root = undefined;
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = "";
});

function deferred(): { readonly promise: Promise<void>; readonly resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

test("/.well-known/pol-ready returns 503 with pending core services while zu-svc is already 200, then flips to 200 once active", async () => {
  dir = mkdtempSync(join(tmpdir(), "pol-ready-"));
  root = new Context();

  const recordsGate = deferred();
  const gardenGate = deferred();

  class SlowRecordsService extends RecordsService {
    async *[Service.init](): AsyncGenerator<() => void, void, unknown> {
      await recordsGate.promise;
      yield () => {};
    }
  }

  const slowGarden = {
    name: "garden",
    inject: ["http", "records", "cities"],
    async apply() {
      await gardenGate.promise;
    },
  };

  await root.use(PolLoader, {
    modules: {
      "@pol/host/http": async () => HttpService,
      "@pol/host/did": async () => DidService,
      "@pol/host/auth": async () => AuthService,
      "@pol/host/records": async () => SlowRecordsService,
      "@pol/host/sync": async () => SyncService,
      "@pol/host/blobs": async () => BlobsService,
      "@pol/host/cities": async () => CitiesService,
      "@pol/host/registry": async () => SvcService,
      "@pol/garden/host": async () => slowGarden,
      "@pol/optional/disabled": async () => ({
        name: "optional-disabled",
        apply() {
          throw new Error("should not run");
        },
      }),
    },
  });

  const loader = root.get("loader") as PolLoader;
  try {
    const setting = loader.setRows([
      { id: "http", name: "@pol/host/http", config: { port: 0, hostname: "127.0.0.1", origins: [] } },
      { id: "did", name: "@pol/host/did", config: { data: dir, directory: "http://127.0.0.1:1", dev: true } },
      { id: "auth", name: "@pol/host/auth", config: {} },
      { id: "records", name: "@pol/host/records", config: { data: dir } },
      { id: "sync", name: "@pol/host/sync" },
      { id: "blobs", name: "@pol/host/blobs" },
      { id: "cities", name: "@pol/host/cities" },
      { id: "svc", name: "@pol/host/registry" },
      { id: "garden", name: "@pol/garden/host" },
      { id: "off", name: "@pol/optional/disabled", disabled: true },
    ]);

    const waitUntil = async (fn: () => Promise<boolean>): Promise<void> => {
      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline) {
        if (await fn()) return;
        await new Promise((r) => setTimeout(r, 15));
      }
      throw new Error("timed out waiting for condition");
    };

    let origin = "";
    await waitUntil(async () => {
      const http = root?.get("http");
      if (!http || http.port === 0) return false;
      origin = `http://127.0.0.1:${http.port}`;
      try {
        const res = await fetch(`${origin}/.well-known/zu-svc`);
        return res.status === 200;
      } catch {
        return false;
      }
    });

    const whileRecordsPending = await fetch(`${origin}/.well-known/pol-ready`);
    expect(whileRecordsPending.status).toBe(503);
    expect(whileRecordsPending.headers.get("cache-control")).toBe("no-store");
    expect(whileRecordsPending.headers.get("access-control-allow-origin")).toBe("*");
    const body1 = (await whileRecordsPending.json()) as { ready: boolean; pending?: string[] };
    expect(body1.ready).toBe(false);
    expect(body1.pending).toEqual(expect.arrayContaining(["records", "cities", "garden"]));
    expect(body1.pending).not.toContain("off");

    const head503 = await fetch(`${origin}/.well-known/pol-ready`, { method: "HEAD" });
    expect(head503.status).toBe(503);
    expect(await head503.text()).toBe("");

    const preflight = await fetch(`${origin}/.well-known/pol-ready`, { method: "OPTIONS" });
    expect(preflight.status).toBe(204);

    recordsGate.resolve();
    await waitUntil(async () => {
      const res = await fetch(`${origin}/.well-known/pol-ready`);
      const body = (await res.json()) as { ready: boolean; pending?: string[] };
      return res.status === 503 && body.ready === false && !body.pending?.includes("records") && body.pending?.includes("garden") === true;
    });

    gardenGate.resolve();
    await setting;
    await loader.await();

    const readyRes = await fetch(`${origin}/.well-known/pol-ready`);
    expect(readyRes.status).toBe(200);
    expect(readyRes.headers.get("cache-control")).toBe("no-store");
    expect(await readyRes.json()).toEqual({ ready: true });

    const head200 = await fetch(`${origin}/.well-known/pol-ready`, { method: "HEAD" });
    expect(head200.status).toBe(200);
    expect(await head200.text()).toBe("");

    expect(root.get("http")?.paths()).not.toContain("pol-ready");
    expect((await fetch(`${origin}/.well-known/zu-svc`)).status).toBe(200);
  } finally {
    recordsGate.resolve();
    gardenGate.resolve();
  }
});

test("HttpService.holdReady keeps /.well-known/pol-ready at 503 until released or the holding fiber unloads", async () => {
  root = new Context();
  await root.use(HttpService, { port: 0, hostname: "127.0.0.1", origins: [] });
  const http = root.get("http") as HttpService;
  const origin = `http://127.0.0.1:${http.port}`;

  expect((await fetch(`${origin}/.well-known/pol-ready`)).status).toBe(200);

  let releaseHead!: () => void;
  const fiber = root.use({
    name: "holder",
    inject: ["http"],
    apply(ctx) {
      releaseHead = ctx.http.holdReady("head");
    },
  });
  await fiber;

  const held = await fetch(`${origin}/.well-known/pol-ready`);
  expect(held.status).toBe(503);
  expect(await held.json()).toEqual({ ready: false, pending: ["head"] });

  releaseHead();
  releaseHead();
  expect((await fetch(`${origin}/.well-known/pol-ready`)).status).toBe(200);

  const leakFiber = root.use({
    name: "auto-release-holder",
    inject: ["http"],
    apply(ctx) {
      ctx.http.holdReady("warmup");
    },
  });
  await leakFiber;
  expect((await fetch(`${origin}/.well-known/pol-ready`)).status).toBe(503);
  await leakFiber.dispose();
  expect((await fetch(`${origin}/.well-known/pol-ready`)).status).toBe(200);
});

test("/.well-known/pol-ready reports a failed core row as pending while ignoring a failed non-core optional row", async () => {
  dir = mkdtempSync(join(tmpdir(), "pol-ready-fail-"));
  root = new Context();

  await root.use(PolLoader, {
    modules: {
      "@pol/host/http": async () => HttpService,
      "@pol/city-head": async () => ({
        name: "city-head",
        inject: ["http"],
        apply() {
          throw new Error("missing index.html");
        },
      }),
      "@pol/svc-optional": async () => ({
        name: "svc-optional",
        inject: ["http"],
        apply() {
          throw new Error("optional api key unset");
        },
      }),
    },
  });

  const loader = root.get("loader") as PolLoader;
  await loader.setRows([
    { id: "http", name: "@pol/host/http", config: { port: 0, hostname: "127.0.0.1", origins: [] } },
    { id: "head", name: "@pol/city-head" },
    { id: "optional", name: "@pol/svc-optional" },
  ]);
  await loader.await();

  const http = root.get("http") as HttpService;
  const origin = `http://127.0.0.1:${http.port}`;

  const failedCore = await fetch(`${origin}/.well-known/pol-ready`);
  expect(failedCore.status).toBe(503);
  expect(await failedCore.json()).toEqual({ ready: false, pending: ["head"] });

  await loader.update("head", { disabled: true });
  await loader.await();

  const onlyOptionalFailed = await fetch(`${origin}/.well-known/pol-ready`);
  expect(onlyOptionalFailed.status).toBe(200);
  expect(await onlyOptionalFailed.json()).toEqual({ ready: true });
});

test("/.well-known/pol-ready does not deadlock at 503 when non-core rows stay PENDING on a disabled or failed optional provider", async () => {
  dir = mkdtempSync(join(tmpdir(), "pol-ready-optional-pending-"));
  root = new Context();

  await root.use(PolLoader, {
    modules: {
      "@pol/host/http": async () => HttpService,
      "@pol/svc-provider": async () => ({
        name: "svc-provider",
        apply() {
          throw new Error("optional provider disabled or failed");
        },
      }),
      "@pol/svc-consumer-inner": async () => ({
        name: "svc-consumer-inner",
        inject: ["optionalProvider"],
        apply() {},
      }),
      "@pol/svc-consumer-outer": async () => ({
        name: "svc-consumer-outer",
        apply() {},
      }),
      "@pol/city-head": async () => ({
        name: "city-head",
        inject: ["missingCoreDep"],
        apply() {},
      }),
    },
  });

  const loader = root.get("loader") as PolLoader;
  await loader.setRows([
    { id: "http", name: "@pol/host/http", config: { port: 0, hostname: "127.0.0.1", origins: [] } },
    { id: "optional-provider", name: "@pol/svc-provider" },
    { id: "optional-consumer-inner", name: "@pol/svc-consumer-inner" },
    { id: "optional-consumer-outer", name: "@pol/svc-consumer-outer", inject: ["optionalProvider"] },
    { id: "head", name: "@pol/city-head" },
  ]);
  await loader.await();

  const http = root.get("http") as HttpService;
  const origin = `http://127.0.0.1:${http.port}`;

  const corePending = await fetch(`${origin}/.well-known/pol-ready`);
  expect(corePending.status).toBe(503);
  expect(await corePending.json()).toEqual({ ready: false, pending: ["head"] });

  await loader.update("head", { disabled: true });
  await loader.await();

  const nonCoreOnlyPending = await fetch(`${origin}/.well-known/pol-ready`);
  expect(nonCoreOnlyPending.status).toBe(200);
  expect(await nonCoreOnlyPending.json()).toEqual({ ready: true });

  await loader.update("optional-provider", { disabled: true });
  await loader.await();

  const afterDisableProvider = await fetch(`${origin}/.well-known/pol-ready`);
  expect(afterDisableProvider.status).toBe(200);
  expect(await afterDisableProvider.json()).toEqual({ ready: true });
});
