import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unwrapOutcome } from "@pol/app-kit";
import type { WorkshopModel } from "@pol/app-workshop";
import type { AppsService } from "@pol/apps";
import { type App, boot, type Layer } from "@pol/boot";
import { deviceModules } from "@pol/bundle-device/modules";
import { appId, type FileService, LISTING_TYPE, parseListing, type RecordClient, readCity } from "@pol/device";
import { profiles } from "@pol/profiles";
import {
  createGenesis,
  isBlobRef,
  ROLE_TYPE,
  randomRotationSecret,
  randomSecretKey,
  rotationKey,
  secretKeySigner,
  submitOperation,
} from "@pol/zu";
import type { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import type { PushModel } from "../src/model.ts";

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (typeof address === "object" && address !== null ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}

async function createIdentity(directory: string) {
  const signer = secretKeySigner(randomSecretKey());
  const { did, op } = await createGenesis({ rotation: rotationKey("p256", randomRotationSecret("p256")), zuKeys: [signer.pub] });
  await submitOperation(directory, did, op);
  return { did, signer };
}

async function joinCity(device: App, city: string, did: string): Promise<void> {
  const store = device.ctx.get("store") as RecordClient;
  let out!: Promise<unknown>;
  await device.ctx.intercept("keys", { types: [ROLE_TYPE] }).use({
    name: "join-helper",
    inject: ["store"],
    apply(ctx: Context) {
      out = (async () => {
        const latest = (await readCity(ctx.store, city)).chain.at(-1)?.cid;
        return ctx.store.write({
          type: ROLE_TYPE,
          key: "join",
          to: city,
          body: { who: did, kind: "resident", ok: true },
          prev: latest ? [latest] : [],
        });
      })();
    },
  });
  await out;
  await vi.waitFor(async () => expect((await readCity(store, city)).state.residents.has(did)).toBe(true), { timeout: 5000 });
}

async function startDevice(origin: string, directory: string, city: string, dbTag: string): Promise<App> {
  const layer: Layer = {
    source: "test",
    patches: [
      { op: "config", id: "log", config: { level: 0 } },
      { op: "disabled", id: "host", disabled: true },
      { op: "disabled", id: "confirm", disabled: true },
      { op: "disabled", id: "app-passport", disabled: true },
      { op: "config", id: "link", config: { origin } },
      { op: "config", id: "store", config: { directory, dev: true, name: `pol-store-${dbTag}` } },
      { op: "config", id: "files", config: { name: `pol-files-${dbTag}`, tickMs: 25 } },
      { op: "config", id: "apps", config: { key: "" } },
      { op: "config", id: "app-push", config: { city, label: "ZuChiangMai" } },
      { op: "config", id: "app-workshop", config: { city, label: "ZuChiangMai" } },
    ],
  };
  return boot(profiles.device, [layer], {
    modules: {
      ...deviceModules,
      "@pol/app-push": () => import("../src/index.ts"),
      "@pol/app-workshop": () => import("@pol/app-workshop"),
      "@pol/app-services": () => import("@pol/app-services"),
      "@pol/garden/device": () => import("@pol/garden/device"),
    },
  });
}

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
});

test("resident publishes multi-chunk RASL blob app and another device installs, runs, and uses it offline", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-chunked-"));
  const [hostPort, dirPort] = [await freePort(), await freePort()];
  const origin = `http://127.0.0.1:${hostPort}`;
  const directory = `http://127.0.0.1:${dirPort}`;

  let host: App | undefined;
  let publisherDevice: App | undefined;
  let readerDevice: App | undefined;
  cleanup = async () => {
    await readerDevice?.dispose();
    await publisherDevice?.dispose();
    await host?.dispose();
    rmSync(dir, { recursive: true, force: true });
  };

  host = await boot(profiles.dev, [
    {
      source: "test",
      patches: [
        { op: "config", id: "log", config: { level: 0 } },
        { op: "config", id: "devdir", config: { port: dirPort, hostname: "127.0.0.1" } },
        { op: "config", id: "http", config: { port: hostPort, hostname: "127.0.0.1", origins: [] } },
        { op: "config", id: "did", config: { data: dir, directory, dev: true } },
        { op: "config", id: "records", config: { data: dir } },
        { op: "config", id: "cities", config: { keyFile: join(dir, "city.json"), create: true, endpoint: origin, admit: "open" } },
      ],
    },
  ]);
  const city = host.ctx.get("cities")?.city() as string;

  publisherDevice = await startDevice(origin, directory, city, "pub");
  readerDevice = await startDevice(origin, directory, city, "reader");

  const pubUser = await createIdentity(directory);
  const readerUser = await createIdentity(directory);
  publisherDevice.ctx.get("keys")?.load(pubUser);
  readerDevice.ctx.get("keys")?.load(readerUser);
  await joinCity(publisherDevice, city, pubUser.did);
  await joinCity(readerDevice, city, readerUser.did);

  const sharedChunk = `() => ({ prefix: "CHUNK_SHARED", tag: (x) => "CHUNK_SHARED:" + String(x) })`;
  const viewChunk = `(require) => {
    const { v } = require("@pol/view");
    const shared = require("./shared-chunk.js");
    return {
      render(label) {
        return v("div", { class: "boardnotes-view" }, shared.tag(label));
      },
      summary(label) {
        return shared.tag("ASYNC:" + label);
      },
    };
  }`;
  const entryCode = `(require) => {
    const { defineCommands, s } = require("@pol/app-kit");
    const shared = require("./shared-chunk.js");
    let loadedView;
    return {
      inject: { required: ["views"], optional: ["svc.llm"] },
      grants: {},
      types: [{ type: "boardnotes/card", word: "Board Notes", reach: "public", growth: "state" }],
      async apply(ctx) {
        loadedView = await require.async("./view-chunk.js");
        ctx.views.fill("app.page", loadedView.render("ready"));
        ctx.commands.register(
          defineCommands({
            ping: {
              doc: "Return output produced by sync and async chunks.",
              effect: "read",
              args: s.object({ label: s.string() }),
              ret: s.object({ sync: s.string(), async: s.string() }),
              async run({ label }) {
                const mod = loadedView ?? (await require.async("./view-chunk.js"));
                return { ok: true, data: { sync: shared.tag(label), async: mod.summary(label) } };
              },
            },
          }),
        );
      },
    };
  }`;

  const pushModel = publisherDevice.ctx.get("model.push") as PushModel;
  const published = await unwrapOutcome(
    pushModel.commands.publish.run({
      name: "boardnotes",
      title: "Board Notes",
      summary: "Chunked resident notes",
      version: "1.0.0",
      code: entryCode,
      chunks: {
        "./shared-chunk.js": sharedChunk,
        "./view-chunk.js": viewChunk,
      },
    }),
  );

  const id = appId(pubUser.did, "boardnotes");
  expect(published.id).toBe(id);

  const pubStore = publisherDevice.ctx.get("store") as RecordClient;
  const pubFiles = publisherDevice.ctx.get("files") as FileService;
  const [record] = await pubStore.query({ to: city, type: LISTING_TYPE, key: "boardnotes" });
  expect(record).toBeDefined();
  expect(record?.body?.code).toBe("");
  expect(isBlobRef(record?.body?.bundle as never)).toBe(true);
  const rawChunks = record?.body?.chunks as Record<string, unknown> | undefined;
  expect(rawChunks && isBlobRef(rawChunks["./shared-chunk.js"] as never)).toBe(true);
  expect(rawChunks && isBlobRef(rawChunks["./view-chunk.js"] as never)).toBe(true);

  const parsed = parseListing(record as never);
  expect(parsed).toBeDefined();
  expect(parsed?.bundleCid).toBeDefined();
  expect(parsed?.chunkCids?.["./shared-chunk.js"]).toBeDefined();
  expect(parsed?.chunkCids?.["./view-chunk.js"]).toBeDefined();
  expect(parsed?.optional).toEqual(["llm"]);
  expect(parsed?.types).toEqual([{ type: "boardnotes/card", word: "Board Notes", reach: "public", growth: "state" }]);

  const allCids = [parsed?.bundleCid as string, ...Object.values(parsed?.chunkCids ?? {})];
  await vi.waitFor(
    async () => {
      for (const cid of allCids) expect(await pubFiles.state(cid)).toBe("sent");
    },
    { timeout: 10_000 },
  );

  const readerWorkshop = readerDevice.ctx.get("model.workshop") as WorkshopModel;
  const readerFiles = readerDevice.ctx.get("files") as FileService;
  const readerApps = readerDevice.ctx.get("apps") as AppsService;

  await vi.waitFor(
    async () => {
      await readerWorkshop.open();
      expect(readerWorkshop.sources.market.getSnapshot().listings.some((l) => l.id === id)).toBe(true);
    },
    { timeout: 10_000 },
  );

  const readerMarket = readerWorkshop.sources.market.getSnapshot();
  const listed = readerMarket.listings.find((l) => l.id === id);
  expect(listed?.services).toEqual(["llm"]);
  expect(listed?.optional).toEqual(["llm"]);
  expect(readerMarket.optional.get(listed?.cid ?? "")).toEqual(["llm"]);
  expect(await readerFiles.state(parsed?.bundleCid as string)).toBe("absent");

  await unwrapOutcome(readerWorkshop.commands.install.run({ app: id }));
  expect(readerApps.installed(id)).toMatchObject({ version: "1.0.0", error: undefined, downloadable: true });

  const workerCmds = readerApps.workerCommandsOf(id);
  expect(workerCmds).toBeDefined();
  const firstRun = await workerCmds?.invokeCommand("ping", { label: "hello" });
  expect(firstRun).toEqual({
    ok: true,
    data: { sync: "CHUNK_SHARED:hello", async: "CHUNK_SHARED:ASYNC:hello" },
  });

  const views = readerDevice.ctx.get("views") as { draw(slot: string): readonly unknown[] } | undefined;
  const pageViews = views?.draw("app.page") ?? [];
  expect(JSON.stringify(pageViews)).toContain("CHUNK_SHARED:ready");

  await unwrapOutcome(
    pushModel.commands.release.run({
      app: id,
      title: "Board Notes Renamed",
      summary: "Updated metadata only",
      version: "1.0.0",
    }),
  );
  const [afterMeta] = await pubStore.query({ to: city, type: LISTING_TYPE, key: "boardnotes" });
  const parsedMeta = parseListing(afterMeta as never);
  expect(parsedMeta?.title).toBe("Board Notes Renamed");
  expect(parsedMeta?.code).toBe("");
  expect(parsedMeta?.bundleCid).toBe(parsed?.bundleCid);
  expect(parsedMeta?.chunkCids).toEqual(parsed?.chunkCids);
  expect(parsedMeta?.optional).toEqual(["llm"]);

  const sharedChunkV2 = `() => ({ prefix: "CHUNK_V2", tag: (x) => "CHUNK_V2:" + String(x) })`;
  await unwrapOutcome(
    pushModel.commands.release.run({
      app: id,
      title: "Board Notes Renamed",
      summary: "Updated chunk only",
      version: "1.1.0",
      chunks: {
        "./shared-chunk.js": sharedChunkV2,
        "./view-chunk.js": viewChunk,
      },
    }),
  );
  const [afterChunkUpdate] = await pubStore.query({ to: city, type: LISTING_TYPE, key: "boardnotes" });
  const parsedChunkUpdate = parseListing(afterChunkUpdate as never);
  expect(parsedChunkUpdate?.version).toBe("1.1.0");
  expect(parsedChunkUpdate?.bundleCid).toBe(parsed?.bundleCid);
  const newSharedCid = parsedChunkUpdate?.chunkCids?.["./shared-chunk.js"] as string;
  expect(newSharedCid).not.toBe(parsed?.chunkCids?.["./shared-chunk.js"]);

  await vi.waitFor(async () => expect(await pubFiles.state(newSharedCid)).toBe("sent"), { timeout: 10_000 });
  await vi.waitFor(
    async () => {
      await readerWorkshop.open();
      expect(readerApps.installed(id)?.version).toBe("1.1.0");
    },
    { timeout: 10_000 },
  );

  const badChunkOutcome = await pushModel.commands.publish.run({
    name: "badchunk",
    title: "Bad Chunk",
    summary: "Should fail",
    version: "1.0.0",
    code: entryCode,
    chunks: { "../escape.js": sharedChunk },
  });
  expect(badChunkOutcome.ok).toBe(false);

  const largePadding = "a".repeat(17_000);
  const largeSingleCode = `(require) => ({ inject: ["views"], grants: {}, apply(ctx) { const p = "${largePadding}"; return p.length; } })`;
  await unwrapOutcome(
    pushModel.commands.publish.run({
      name: "largeapp",
      title: "Large Single App",
      summary: "Over inline threshold",
      version: "1.0.0",
      code: largeSingleCode,
    }),
  );
  const [largeRecord] = await pubStore.query({ to: city, type: LISTING_TYPE, key: "largeapp" });
  expect(largeRecord?.body?.code).toBe("");
  expect(isBlobRef(largeRecord?.body?.bundle as never)).toBe(true);

  await host.dispose();
  host = undefined;

  await readerApps.setEnabled(id, false);
  await readerApps.setEnabled(id, true);
  expect(readerApps.installed(id)?.error).toBeUndefined();
  const offlineRun = await readerApps.workerCommandsOf(id)?.invokeCommand("ping", { label: "offline" });
  expect(offlineRun).toEqual({
    ok: true,
    data: { sync: "CHUNK_V2:offline", async: "CHUNK_V2:ASYNC:offline" },
  });
}, 30_000);
