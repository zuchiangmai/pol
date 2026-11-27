import { cell, checkUnit, type Unit } from "@pol/app-kit";
import { boot, type Profile } from "@pol/boot";
import { onPodAccountPurge, podFsDbName, purgePodStorage } from "@pol/contract/pod";
import type { HeldRecord } from "@pol/contract/records";
import { type DataService, deviceModules, identityOf } from "@pol/device";
import { PlacesService } from "@pol/places";
import {
  blobRef,
  bodyCid,
  fromHex,
  keyMessage,
  type RecordInput,
  readKeyMessage,
  recordCid,
  signRecord,
  utf8,
  type ValueMap,
} from "@pol/zu";
import type { Context } from "cordis";
import { afterEach, describe, expect, it, vi } from "vitest";
import { foldPlacesVersions, PLACES_SLOT, type PodMirrorTargetSnapshot, PodService, parsePlacesVersion } from "../src/index.ts";

const ALICE_SEED = fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b3269197b3269131cae7f60".slice(0, 64));
const BOB_SEED = fromHex("4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb");
const ALICE = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const BOB = "did:zu:bobbobbobbobbobbobbobbob";
const CITY_A = "did:zu:cityaaaaaaaaaaaaaaaaaaaa";
const CITY_B = "did:zu:citybbbbbbbbbbbbbbbbbbbb";
const CITY_C = "did:zu:citycccccccccccccccccccc";
const NOWHERE = "http://127.0.0.1:9";
const T0 = 1_795_100_000_000;

const aliceId = identityOf(ALICE, ALICE_SEED);
const bobId = identityOf(BOB, BOB_SEED);

const running: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of running.splice(0)) await stop();
});

async function makeSigned(signer: typeof aliceId.signer, input: Omit<RecordInput, "body">, body: ValueMap | null) {
  const header = await signRecord({ ...input, body: body === null ? null : bodyCid(body) }, signer);
  return { header, body: body ?? undefined, id: recordCid(header).toString() };
}

const noteTitlesUnit: Unit<ReadonlyMap<string, string>, readonly string[]> = {
  key: "test/notes-titles",
  version: 1,
  reads: [{ type: "note/item" }],
  init: () => new Map(),
  apply: (state, rec: HeldRecord) => {
    const t = rec.body?.title;
    if (typeof t !== "string") return state;
    const next = new Map(state);
    next.set(rec.cid.toString(), t);
    return next;
  },
  view: (state) => [...state.values()].sort(),
};

function makeFakeDisk(diskFiles: Map<string, { bytes: Uint8Array; mtime: number }>) {
  const makeDir = (prefix: string) => ({
    kind: "directory" as const,
    name: prefix.split("/").pop() || "SyncRoot",
    queryPermission: async () => "granted" as const,
    requestPermission: async () => "granted" as const,
    async getDirectoryHandle(seg: string, opts?: { create?: boolean }) {
      const sub = prefix ? `${prefix}/${seg}` : seg;
      const exists = [...diskFiles.keys()].some((k) => k.startsWith(`${sub}/`));
      if (!exists && !opts?.create) throw new Error("NotFoundError");
      return makeDir(sub);
    },
    async getFileHandle(fileName: string, opts?: { create?: boolean }) {
      const full = prefix ? `${prefix}/${fileName}` : fileName;
      if (!diskFiles.has(full) && !opts?.create) throw new Error("NotFoundError");
      return {
        kind: "file" as const,
        name: fileName,
        async getFile() {
          const entry = diskFiles.get(full);
          if (!entry) throw new Error("NotFoundError");
          return {
            size: entry.bytes.length,
            lastModified: entry.mtime,
            text: async () => new TextDecoder().decode(entry.bytes),
            arrayBuffer: async () => entry.bytes.slice().buffer,
          } as File;
        },
        async createWritable() {
          let staged = new Uint8Array(0);
          return {
            async write(data: Uint8Array) {
              staged = data.slice();
            },
            async close() {
              diskFiles.set(full, { bytes: staged, mtime: Date.now() });
            },
          };
        },
      };
    },
    async *values() {
      const prefixSlash = prefix ? `${prefix}/` : "";
      const seen = new Set<string>();
      for (const [k, entry] of diskFiles.entries()) {
        if (!k.startsWith(prefixSlash)) continue;
        const rest = k.slice(prefixSlash.length);
        if (rest.includes("/") || seen.has(rest)) continue;
        seen.add(rest);
        yield {
          kind: "file" as const,
          name: rest,
          getFile: async () =>
            ({
              size: entry.bytes.length,
              lastModified: entry.mtime,
              text: async () => new TextDecoder().decode(entry.bytes),
              arrayBuffer: async () => entry.bytes.slice().buffer,
            }) as File,
          createWritable: async () => ({ write: async () => {}, close: async () => {} }),
        };
      }
    },
  });
  return makeDir("");
}

describe("@pol/pod unified kernel service", () => {
  it("validates noteTitlesUnit order invariance", async () => {
    const rec = await makeSigned(aliceId.signer, { by: ALICE, to: CITY_A, type: "note/item", key: "n1", at: T0 }, { title: "One" });
    expect(checkUnit(noteTitlesUnit, [{ cid: recordCid(rec.header), header: rec.header, body: rec.body }])).toEqual(["One"]);
  });

  it("enforces middle-layer city boundaries on @app/* queries, writes, projections, and personal ctx.data", async () => {
    let appCtxInCityB: Context | undefined;
    let appCtxInCityA: Context | undefined;

    const bootCityDevice = async (shownCity: string) => {
      let capturedAppCtx: Context | undefined;
      const profile: Profile = {
        name: `test-pod-middle-${shownCity}`,
        kind: "device",
        layers: [
          {
            source: "test",
            patches: [
              { op: "insert", row: { id: "keys", name: "@pol/device/keys", config: { sensitive: [] } } },
              { op: "insert", row: { id: "link", name: "@pol/device/link", config: { origin: NOWHERE } } },
              { op: "insert", row: { id: "data", name: "@pol/device/data", config: { space: "personal", keep: "memory" } } },
              { op: "insert", row: { id: "store", name: "@pol/device/store", config: { directory: NOWHERE, dev: true, keep: "memory" } } },
              { op: "insert", row: { id: "files", name: "@pol/device/files", config: { keep: "memory" } } },
              { op: "insert", row: { id: "projections", name: "@pol/device/projections" } },
              { op: "insert", row: { id: "city", name: "@pol/device/city", config: { city: shownCity, label: shownCity } } },
              {
                op: "insert",
                row: {
                  id: "places",
                  name: "@pol/places",
                  config: { home: CITY_A, current: shownCity, anchor: CITY_A, key: "", background: false, dev: true },
                },
              },
              {
                op: "insert",
                row: { id: "pod", name: "@pol/pod", config: { anchor: CITY_A }, intercept: { keys: { types: ["me/box"] } } },
              },
              {
                op: "insert",
                row: {
                  id: "app-notes",
                  name: "test/app-notes",
                  intercept: {
                    keys: { types: ["note/item"] },
                    data: { read: ["local/draft"], write: ["local/draft"] },
                  },
                },
              },
            ],
          },
        ],
      };

      const app = await boot(profile, [], {
        modules: {
          ...deviceModules,
          "@pol/places": async () => PlacesService,
          "@pol/pod": async () => PodService,
          "test/app-notes": async () => ({
            name: "@app/notes",
            inject: ["store", "projections", "data"],
            apply(ctx: Context) {
              capturedAppCtx = ctx;
            },
          }),
        },
      });
      running.push(() => app.dispose());
      app.ctx.on("store/is-key", async (by, pub) => {
        if (by === ALICE) return pub === aliceId.signer.pub;
        if (by === BOB) return pub === bobId.signer.pub;
        return false;
      });
      app.ctx.keys.load(aliceId);
      if (!capturedAppCtx) throw new Error("missing @app/notes context");
      return { app, ctx: app.ctx, appCtx: capturedAppCtx };
    };

    const devB = await bootCityDevice(CITY_B);
    appCtxInCityB = devB.appCtx;

    // Accept records in City A, City B, and self-sealed me/box into the same Pod store.
    const recA = await makeSigned(
      aliceId.signer,
      { by: ALICE, to: CITY_A, type: "note/item", key: "a1", at: T0 + 1 },
      { title: "Chiang Mai Note" },
    );
    const recB = await makeSigned(
      aliceId.signer,
      { by: ALICE, to: CITY_B, type: "note/item", key: "b1", at: T0 + 2 },
      { title: "Montenegro Note" },
    );
    await devB.ctx.store.accept(recA.header, recA.body);
    await devB.ctx.store.accept(recB.header, recB.body);
    // Wait for PodService's self-sealed `me/box` ("places" slot) to exist in the local store so we prove @app/* cannot read `me/box`.
    await vi.waitFor(async () => {
      const allMeBox = await devB.ctx.store.localQuery({ type: "me/box" });
      expect(allMeBox.length).toBeGreaterThan(0);
    });

    // 1. Unscoped @app/* query locks strictly to activeCity (CITY_B).
    const seenByApp = await appCtxInCityB.store.localQuery({ type: "note/item" });
    expect(seenByApp.map((r) => r.body?.title)).toEqual(["Montenegro Note"]);

    // 2. Explicit foreign-city query and `me/box` query by @app/* both return empty!
    expect(await appCtxInCityB.store.localQuery({ to: CITY_A, type: "note/item" })).toEqual([]);
    expect(await appCtxInCityB.store.localQuery({ type: "me/box" })).toEqual([]);

    // 3. Cross-city write from @app/* to CITY_A while viewing CITY_B is rejected at signing!
    await expect(
      appCtxInCityB.store.write({ to: CITY_A, type: "note/item", key: "forged", body: { title: "Cross-city leak" } }),
    ).rejects.toThrow("应用只能写给它所在的城。");

    // 4. Projection unit registered by @app/* folds ONLY CITY_B records even when CITY_A records arrive later.
    const projSrc = appCtxInCityB.projections.register(noteTitlesUnit);
    await vi.waitFor(() => {
      expect(projSrc.getSnapshot()).toEqual(["Montenegro Note"]);
    });
    const recA2 = await makeSigned(
      bobId.signer,
      { by: BOB, to: CITY_A, type: "note/item", key: "a2", at: T0 + 20 },
      { title: "Foreign Arrival" },
    );
    await devB.ctx.store.accept(recA2.header, recA2.body);
    expect(projSrc.getSnapshot()).toEqual(["Montenegro Note"]);
    projSrc.dispose();

    // 5. `ctx.data` (`personal` space) partitions keys + AAD per city for @app/* callers.
    await appCtxInCityB.data.write("local/draft", "shared-key", { text: "Draft in City B" });
    expect(await appCtxInCityB.data.read("local/draft")).toEqual([{ key: "shared-key", value: { text: "Draft in City B" } }]);

    // Switch the active city on the SAME device/DataDb via `places` to prove AAD/key isolation on the same underlying DB!
    const devA = await bootCityDevice(CITY_A);
    appCtxInCityA = devA.appCtx;
    await appCtxInCityA.data.write("local/draft", "shared-key", { text: "Draft in City A" });
    const exportedFromA = await devA.ctx.pod.dataSpaces()[0]!.exportItems(devA.ctx);
    const exportedFromB = await devB.ctx.pod.dataSpaces()[0]!.exportItems(devB.ctx);
    expect(exportedFromA[0]?.key).not.toBe(exportedFromB[0]?.key);
    expect(exportedFromB[0]?.key).toContain(CITY_B);
  });

  it("propagates first-city sync anchor (homeCity) via QR keyMessage and synchronizes kept cities via me/box ('places')", async () => {
    // 1. Protocol login envelope carries optional `home` (`homeCity` DID) while staying backwards-compatible when omitted.
    const withHome = keyMessage(ALICE, ALICE_SEED, CITY_A);
    expect(readKeyMessage(withHome)).toEqual({ $type: "key", v: 1, did: ALICE, key: ALICE_SEED, home: CITY_A });
    const legacy = keyMessage(ALICE, ALICE_SEED);
    expect(readKeyMessage(legacy)).toEqual({ $type: "key", v: 1, did: ALICE, key: ALICE_SEED });

    // 2. Boot device viewing foreign CITY_B while anchored to first city CITY_A.
    const profile: Profile = {
      name: "test-pod-anchor-roaming",
      kind: "device",
      layers: [
        {
          source: "test",
          patches: [
            { op: "insert", row: { id: "keys", name: "@pol/device/keys", config: { sensitive: [] } } },
            { op: "insert", row: { id: "link", name: "@pol/device/link", config: { origin: NOWHERE } } },
            { op: "insert", row: { id: "store", name: "@pol/device/store", config: { directory: NOWHERE, dev: true, keep: "memory" } } },
            { op: "insert", row: { id: "city", name: "@pol/device/city", config: { city: CITY_B, label: "B城" } } },
            {
              op: "insert",
              row: {
                id: "places",
                name: "@pol/places",
                config: { home: CITY_B, current: CITY_B, anchor: CITY_A, key: "", background: false, dev: true },
              },
            },
            { op: "insert", row: { id: "pod", name: "@pol/pod", config: { anchor: CITY_A }, intercept: { keys: { types: ["me/box"] } } } },
          ],
        },
      ],
    };

    const app = await boot(profile, [], {
      modules: {
        ...deviceModules,
        "@pol/places": async () => PlacesService,
        "@pol/pod": async () => PodService,
      },
    });
    running.push(() => app.dispose());
    app.ctx.on("store/is-key", async (by, pub) => by === ALICE && pub === aliceId.signer.pub);
    app.ctx.keys.load(aliceId);

    expect(app.ctx.pod.anchor()).toBe(CITY_A);
    // Anchor city cannot be accidentally dropped from kept places!
    expect(app.ctx.places.remove(CITY_A)).toBe(false);

    // Adding a third city seals the CRDT choice into `me/box` ("places" slot) with `to === undefined`!
    app.ctx.places.add({ did: CITY_C, name: "C城", host: "https://c.example", standing: "resident", since: T0 });
    await vi.waitFor(async () => {
      const versions = await app.ctx.store.sealed(PLACES_SLOT).read();
      expect(versions.length).toBeGreaterThan(0);
      const folded = foldPlacesVersions(versions);
      expect(folded.anchor).toBe(CITY_A);
      expect(folded.cities[CITY_C]?.on).toBe(true);
      expect(folded.cities[CITY_C]?.name).toBe("C城");
    });

    // Removing C城 records a CRDT tombstone (`on: false`) in `me/box` ("places") so other devices converge!
    expect(app.ctx.places.remove(CITY_C)).toBe(true);
    await vi.waitFor(async () => {
      const versions = await app.ctx.store.sealed(PLACES_SLOT).read();
      const newest = versions[0] ? parsePlacesVersion(versions[0]) : undefined;
      expect(newest?.cities[CITY_C]?.on).toBe(false);
    });
  });

  it("does not sign new me/box ('places') records on passive reloads when anchor and kept cities are unchanged", async () => {
    const bootReload = async (priorRecords: readonly HeldRecord[]) => {
      const profile: Profile = {
        name: "test-pod-passive-reload",
        kind: "device",
        layers: [
          {
            source: "test",
            patches: [
              { op: "insert", row: { id: "keys", name: "@pol/device/keys", config: { sensitive: [] } } },
              { op: "insert", row: { id: "link", name: "@pol/device/link", config: { origin: NOWHERE } } },
              { op: "insert", row: { id: "store", name: "@pol/device/store", config: { directory: NOWHERE, dev: true, keep: "memory" } } },
              { op: "insert", row: { id: "city", name: "@pol/device/city", config: { city: CITY_A, label: "A城" } } },
              {
                op: "insert",
                row: {
                  id: "places",
                  name: "@pol/places",
                  config: { home: CITY_A, current: CITY_A, anchor: CITY_A, key: "", background: false, dev: true },
                },
              },
              {
                op: "insert",
                row: { id: "pod", name: "@pol/pod", config: { anchor: CITY_A }, intercept: { keys: { types: ["me/box"] } } },
              },
            ],
          },
        ],
      };
      const booted = await boot(profile, [], {
        modules: {
          ...deviceModules,
          "@pol/places": async () => PlacesService,
          "@pol/pod": async () => PodService,
        },
      });
      running.push(() => booted.dispose());
      booted.ctx.on("store/is-key", async (by, pub) => by === ALICE && pub === aliceId.signer.pub);
      for (const r of priorRecords) {
        await booted.ctx.store.accept(r.header, r.body);
      }
      booted.ctx.keys.load(aliceId);
      await new Promise((r) => setTimeout(r, 35));
      return booted.ctx.store.localQuery({ by: ALICE, type: "me/box", all: true });
    };

    const firstBoot = await bootReload([]);
    expect(firstBoot).toHaveLength(1);

    let carried = firstBoot;
    for (let reload = 0; reload < 5; reload++) {
      carried = await bootReload(carried);
      expect(carried).toHaveLength(1);
    }
  });

  it("safely severs disk handles on local account purge without deleting OS disk files, and restores via Pull-Before-Push on reconnect", async () => {
    const diskFiles = new Map<string, { bytes: Uint8Array; mtime: number }>();
    const fakeRootDir = makeFakeDisk(diskFiles);

    // Boot Device 1 for Alice (with standalone Health explicitly detached from Pod).
    let healthData1: DataService | undefined;
    let personalData1: DataService | undefined;

    const makePodBoot = async () => {
      let hData: DataService | undefined;
      let pData: DataService | undefined;
      const profile: Profile = {
        name: "test-pod-disk-purge",
        kind: "device",
        layers: [
          {
            source: "test",
            patches: [
              { op: "insert", row: { id: "keys", name: "@pol/device/keys", config: { sensitive: [] } } },
              { op: "insert", row: { id: "link", name: "@pol/device/link", config: { origin: NOWHERE } } },
              { op: "insert", row: { id: "data", name: "@pol/device/data", config: { space: "personal", keep: "memory" } } },
              {
                op: "insert",
                row: {
                  id: "health",
                  name: "group",
                  group: true,
                  isolate: { data: "health" },
                  config: [
                    {
                      id: "data-health",
                      name: "@pol/device/data",
                      config: { space: "health", keep: "memory", attachToPod: false },
                    },
                    {
                      id: "health-app",
                      name: "test/health-app",
                      intercept: { data: { read: ["health/secret"], write: ["health/secret"] } },
                    },
                  ],
                },
              },
              { op: "insert", row: { id: "store", name: "@pol/device/store", config: { directory: NOWHERE, dev: true, keep: "memory" } } },
              { op: "insert", row: { id: "files", name: "@pol/device/files", config: { keep: "memory" } } },
              { op: "insert", row: { id: "city", name: "@pol/device/city", config: { city: CITY_A, label: "A城" } } },
              {
                op: "insert",
                row: { id: "pod", name: "@pol/pod", config: { anchor: CITY_A }, intercept: { keys: { types: ["me/box"] } } },
              },
              {
                op: "insert",
                row: {
                  id: "personal-app",
                  name: "test/personal-app",
                  intercept: { data: { read: ["local/history"], write: ["local/history"] } },
                },
              },
            ],
          },
        ],
      };
      const booted = await boot(profile, [], {
        modules: {
          ...deviceModules,
          "@pol/pod": async () => PodService,
          "test/health-app": async () => ({
            name: "health-app",
            inject: ["data"],
            apply(ctx: Context) {
              hData = ctx.data;
            },
          }),
          "test/personal-app": async () => ({
            name: "personal-app",
            inject: ["data"],
            apply(ctx: Context) {
              pData = ctx.data;
            },
          }),
        },
      });
      running.push(() => booted.dispose());
      booted.ctx.on("store/is-key", async (by, pub) => by === ALICE && pub === aliceId.signer.pub);
      booted.ctx.keys.load(aliceId);
      return { booted, ctx: booted.ctx, healthData: hData!, personalData: pData! };
    };

    const dev1 = await makePodBoot();
    healthData1 = dev1.healthData;
    personalData1 = dev1.personalData;

    await healthData1.write("health/secret", "k1", { secret: "stay-outside-pod" });
    await personalData1.write("local/history", "h1", { title: "Local Draft 1" });

    const blobBytes = utf8("hello-disk-blob");
    const ref = blobRef(blobBytes, "text/plain");
    await dev1.ctx.files.accept(ref.ref.toString(), blobBytes, "text/plain", false);
    const rec1 = await makeSigned(
      aliceId.signer,
      { by: ALICE, to: CITY_A, type: "garden/page", key: "home", at: T0 + 50 },
      { title: "Alice Home Page", file: ref },
    );
    await dev1.ctx.store.accept(rec1.header, rec1.body);

    vi.stubGlobal(
      "showDirectoryPicker",
      vi.fn(async () => fakeRootDir),
    );

    const targetSource1 = cell<PodMirrorTargetSnapshot>({
      revision: 1,
      me: ALICE,
      knownRecordCids: [rec1.id],
      localMediaCids: [ref.ref.toString()],
    });
    const folder1 = dev1.ctx.pod.createFolderController({
      source: targetSource1,
      buildMirrorFiles: () => dev1.ctx.pod.buildMirrorFiles({ scope: "mine" }),
      importDiskBlocks: (input) => dev1.ctx.pod.importDiskBlocks(input),
      importLegacyArchive: (bytes) => dev1.ctx.pod.importArchive(bytes, { syncToCity: true }),
    });

    await folder1.connect();
    expect(folder1.source.getSnapshot().status).toBe("active");

    const didPrefix = "did_zu_ewvi7nxzyoun6zhxrhs64oiz";
    expect(diskFiles.has(`${didPrefix}/did.json`)).toBe(true);
    expect(diskFiles.has(`${didPrefix}/garden/page/home.json`)).toBe(true);
    expect(diskFiles.has(`${didPrefix}/.zu/headers/${rec1.id}.cbor`)).toBe(true);
    expect(diskFiles.has(`${didPrefix}/.zu/local/personal.seal`)).toBe(true);
    expect(diskFiles.has(`${didPrefix}/.zu/local/health.seal`)).toBe(false);

    const fileCountBeforePurge = diskFiles.size;
    let purgeNotified = false;
    const offPurge = onPodAccountPurge(ALICE, () => {
      purgeNotified = true;
    });

    const deletedDbs: string[] = [];
    const fakeIdb = {
      databases: async () => [{ name: podFsDbName(ALICE) }, { name: podFsDbName(BOB) }, { name: `pol-records:${ALICE}` }],
      deleteDatabase: (name: string) => {
        deletedDbs.push(name);
        const r = { onsuccess: null as (() => void) | null, onerror: null, onblocked: null };
        queueMicrotask(() => r.onsuccess?.());
        return r as unknown as IDBOpenDBRequest;
      },
    } as unknown as IDBFactory;

    // Purge Alice locally ("从本机移除账号"):
    await purgePodStorage(ALICE, { idb: fakeIdb });
    offPurge();

    // 1. Live disk mirror handle is severed synchronously; Alice's `pod-fs:<did>` DB is deleted; Bob's is untouched.
    expect(purgeNotified).toBe(true);
    expect(folder1.source.getSnapshot().status).toBe("idle");
    expect(deletedDbs).toContain(podFsDbName(ALICE));
    expect(deletedDbs).not.toContain(podFsDbName(BOB));

    // 2. OS disk files in `did_zu_ewvi7nxzyoun6zhxrhs64oiz/` remain 100% untouched!
    expect(diskFiles.size).toBe(fileCountBeforePurge);
    expect(diskFiles.has(`${didPrefix}/garden/page/home.json`)).toBe(true);

    // 3. Boot a brand-new empty Pod for Alice and connect the same folder -> Pull-Before-Push restores everything!
    const dev2 = await makePodBoot();
    expect(dev2.ctx.store.has(rec1.id)).toBe(false);

    const targetSource2 = cell<PodMirrorTargetSnapshot>({
      revision: 0,
      me: ALICE,
      knownRecordCids: [],
      localMediaCids: [],
    });
    const folder2 = dev2.ctx.pod.createFolderController({
      source: targetSource2,
      buildMirrorFiles: () => dev2.ctx.pod.buildMirrorFiles({ scope: "mine" }),
      importDiskBlocks: async (input) => dev2.ctx.pod.importDiskBlocks(input),
      importLegacyArchive: async (bytes) => dev2.ctx.pod.importArchive(bytes, { syncToCity: true }),
    });

    await folder2.connect();
    expect(folder2.source.getSnapshot().status).toBe("active");
    expect(dev2.ctx.store.has(rec1.id)).toBe(true);
    expect(await dev2.ctx.files.bytesLocal(ref.ref.toString())).toEqual(blobBytes);
    expect(await dev2.personalData.read("local/history")).toEqual([{ key: "h1", value: { title: "Local Draft 1" } }]);

    folder2.dispose();
    vi.unstubAllGlobals();
  });

  it("keeps mirror target source unsubscribed while idle and includes blobs referenced inside me/box and ctx.data in .car exports", async () => {
    let personalData!: DataService;
    const profile: Profile = {
      name: "test-pod-lazy-folder-and-sealed-blobs",
      kind: "device",
      layers: [
        {
          source: "test",
          patches: [
            { op: "insert", row: { id: "keys", name: "@pol/device/keys", config: { sensitive: [] } } },
            { op: "insert", row: { id: "link", name: "@pol/device/link", config: { origin: NOWHERE } } },
            { op: "insert", row: { id: "data", name: "@pol/device/data", config: { space: "personal", keep: "memory" } } },
            { op: "insert", row: { id: "store", name: "@pol/device/store", config: { directory: NOWHERE, dev: true, keep: "memory" } } },
            { op: "insert", row: { id: "files", name: "@pol/device/files", config: { keep: "memory" } } },
            { op: "insert", row: { id: "city", name: "@pol/device/city", config: { city: CITY_A, label: "A城" } } },
            {
              op: "insert",
              row: { id: "pod", name: "@pol/pod", config: { anchor: CITY_A }, intercept: { keys: { types: ["me/box"] } } },
            },
            {
              op: "insert",
              row: {
                id: "personal-app",
                name: "test/personal-app",
                intercept: {
                  keys: { types: ["me/box"] },
                  data: { read: ["local/draft"], write: ["local/draft"] },
                },
              },
            },
          ],
        },
      ],
    };
    let appCtx!: Context;
    const booted = await boot(profile, [], {
      modules: {
        ...deviceModules,
        "@pol/pod": async () => PodService,
        "test/personal-app": async () => ({
          name: "personal-app",
          inject: ["data", "store"],
          apply(ctx: Context) {
            personalData = ctx.data;
            appCtx = ctx;
          },
        }),
      },
    });
    running.push(() => booted.dispose());
    booted.ctx.on("store/is-key", async (by, pub) => by === ALICE && pub === aliceId.signer.pub);
    booted.ctx.keys.load(aliceId);

    vi.stubGlobal(
      "showDirectoryPicker",
      vi.fn(async () => makeFakeDisk(new Map())),
    );
    let targetSubs = 0;
    const baseCell = cell<PodMirrorTargetSnapshot>({
      revision: 1,
      me: ALICE,
      knownRecordCids: [],
      localMediaCids: [],
    });
    const folder = booted.ctx.pod.createFolderController({
      source: {
        getSnapshot: () => baseCell.getSnapshot(),
        subscribe: (fn) => {
          targetSubs += 1;
          const off = baseCell.subscribe(fn);
          return () => {
            targetSubs -= 1;
            off();
          };
        },
      },
      buildMirrorFiles: () => booted.ctx.pod.buildMirrorFiles({ scope: "mine" }),
      importDiskBlocks: (input) => booted.ctx.pod.importDiskBlocks(input),
      importLegacyArchive: (bytes) => booted.ctx.pod.importArchive(bytes, { syncToCity: true }),
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(folder.source.getSnapshot().status).toBe("idle");
    expect(targetSubs).toBe(0);
    await folder.connect();
    expect(folder.source.getSnapshot().status).toBe("active");
    expect(targetSubs).toBe(1);
    await folder.disconnect();
    expect(targetSubs).toBe(0);
    folder.dispose();
    vi.unstubAllGlobals();

    const meBoxBlobBytes = utf8("private-mebox-attachment");
    const meBoxRef = blobRef(meBoxBlobBytes, "text/plain");
    await booted.ctx.files.accept(meBoxRef.ref.toString(), meBoxBlobBytes, "text/plain", false);
    await appCtx.store.sealed("notes-private").write({ v: 1, attachment: meBoxRef });

    const localDataBlobBytes = utf8("local-draft-attachment");
    const localDataRef = blobRef(localDataBlobBytes, "text/plain");
    await booted.ctx.files.accept(localDataRef.ref.toString(), localDataBlobBytes, "text/plain", false);
    await personalData.write("local/draft", "d1", { title: "Draft", file: localDataRef });

    const chunks = await booted.ctx.pod.exportCar({ scope: "mine" });
    const totalLen = chunks.reduce((s, c) => s + c.byteLength, 0);
    const carBytes = new Uint8Array(totalLen);
    let offset = 0;
    for (const c of chunks) {
      carBytes.set(c, offset);
      offset += c.byteLength;
    }

    const freshBoot = await boot({ ...profile, name: "test-pod-import-sealed-blobs" }, [], {
      modules: {
        ...deviceModules,
        "@pol/pod": async () => PodService,
        "test/personal-app": async () => ({ name: "personal-app", inject: ["data"], apply() {} }),
      },
    });
    running.push(() => freshBoot.dispose());
    freshBoot.ctx.on("store/is-key", async (by, pub) => by === ALICE && pub === aliceId.signer.pub);
    freshBoot.ctx.keys.load(aliceId);

    await freshBoot.ctx.pod.importArchive(carBytes, { syncToCity: false });
    expect(await freshBoot.ctx.files.bytesLocal(meBoxRef.ref.toString())).toEqual(meBoxBlobBytes);
    expect(await freshBoot.ctx.files.bytesLocal(localDataRef.ref.toString())).toEqual(localDataBlobBytes);
  });

  it("switches Sync anchor without reverting to old me/box anchor, re-queues personal records + blobs, and enters unanchored state when closed with no open resident city", async () => {
    let appCtx: Context | undefined;
    const profile: Profile = {
      name: "test-pod-anchor-switch",
      kind: "device",
      layers: [
        {
          source: "test",
          patches: [
            { op: "insert", row: { id: "keys", name: "@pol/device/keys", config: { sensitive: [] } } },
            { op: "insert", row: { id: "link", name: "@pol/device/link", config: { origin: NOWHERE } } },
            { op: "insert", row: { id: "store", name: "@pol/device/store", config: { directory: NOWHERE, dev: true, keep: "memory" } } },
            { op: "insert", row: { id: "files", name: "@pol/device/files", config: { keep: "memory" } } },
            { op: "insert", row: { id: "city", name: "@pol/device/city", config: { city: CITY_A, label: "City A" } } },
            {
              op: "insert",
              row: {
                id: "places",
                name: "@pol/places",
                config: { home: CITY_A, current: CITY_A, anchor: CITY_A, key: "", background: false, findMs: 0, dev: true },
              },
            },
            { op: "insert", row: { id: "pod", name: "@pol/pod", config: { anchor: CITY_A }, intercept: { keys: { types: ["me/box"] } } } },
            {
              op: "insert",
              row: {
                id: "app-desk",
                name: "test/app-desk",
                intercept: { keys: { types: ["me/box"] } },
              },
            },
          ],
        },
      ],
    };

    const app = await boot(profile, [], {
      modules: {
        ...deviceModules,
        "@pol/places": async () => PlacesService,
        "@pol/pod": async () => PodService,
        "test/app-desk": async () => ({
          name: "app-desk",
          inject: ["store"],
          apply(ctx: Context) {
            appCtx = ctx;
          },
        }),
      },
    });
    running.push(() => app.dispose());
    app.ctx.on("store/is-key", async (by, pub) => by === ALICE && pub === aliceId.signer.pub);
    const anchoredEvents: string[] = [];
    app.ctx.on("pod/anchor", (a) => anchoredEvents.push(a));
    app.ctx.keys.load(aliceId);
    if (!appCtx) throw new Error("missing app-desk");

    app.ctx.places.note(CITY_A, { standing: "resident" });
    app.ctx.places.add({ did: CITY_B, standing: "resident" });
    app.ctx.places.add({ did: CITY_C, standing: "visitor" });

    await vi.waitFor(async () => {
      const versions = await app.ctx.store.sealed(PLACES_SLOT).read();
      expect(foldPlacesVersions(versions).anchor).toBe(CITY_A);
    });

    const blobBytes = utf8("desk-icon-bytes");
    const ref = blobRef(blobBytes, "application/octet-stream");
    await app.ctx.files.accept(ref.ref.toString(), blobBytes, "application/octet-stream", false);
    await appCtx.store.sealed("desk").write({ v: 1, icon: ref });

    const queueRecordsSpy = vi.spyOn(app.ctx.store, "queueAll");
    const queueFilesSpy = vi.spyOn(app.ctx.files, "queueAll");

    await app.ctx.pod.setAnchor(CITY_B);
    expect(app.ctx.pod.anchor()).toBe(CITY_B);
    expect(app.ctx.places.anchor).toBe(CITY_B);
    expect(anchoredEvents).toContain(CITY_B);
    const afterSwitch = await app.ctx.store.sealed(PLACES_SLOT).read();
    expect(foldPlacesVersions(afterSwitch).anchor).toBe(CITY_B);
    expect(queueRecordsSpy).toHaveBeenCalled();
    expect(queueFilesSpy).toHaveBeenCalledWith([ref.ref.toString()]);

    app.ctx.places.note(CITY_A, { closed: T0 });
    app.ctx.places.note(CITY_B, { closed: T0 + 100 });
    await vi.waitFor(async () => {
      expect(app.ctx.pod.anchor()).toBe("");
      expect(app.ctx.places.anchor).toBe("");
      const afterUnanchor = await app.ctx.store.sealed(PLACES_SLOT).read();
      expect(foldPlacesVersions(afterUnanchor).anchor).toBe("");
    });

    const CITY_D = "did:zu:citydddddddddddddddddddd";
    app.ctx.places.add({ did: CITY_D, standing: "resident" });
    await vi.waitFor(() => {
      expect(app.ctx.pod.anchor()).toBe(CITY_D);
      expect(app.ctx.places.anchor).toBe(CITY_D);
    });
  });
});
