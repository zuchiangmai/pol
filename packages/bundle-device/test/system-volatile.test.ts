import { PolLoader } from "@pol/boot";
import { isVolatile } from "@pol/boot/config";
import {
  CityService,
  FileService,
  KeyService,
  LinkService,
  MemoryDb,
  MemoryFileDb,
  ProjectionService,
  RecordClient,
  RegistrationService,
  SyncService,
} from "@pol/device";
import { NearService } from "@pol/near/device";
import { PlacesService } from "@pol/places";
import { UpgradeService } from "@pol/upgrade/device";
import { Context } from "cordis";
import { expect, test } from "vitest";

test("device system plugin Config schemas wrap runtime limits and intervals in Volatile while keeping storage and origin plain", () => {
  const cityCfg = CityService.Config({});
  expect([isVolatile(cityCfg.city), isVolatile(cityCfg.label), isVolatile(cityCfg.freshMs)]).toEqual([false, false, true]);

  const filesCfg = FileService.Config({});
  expect([isVolatile(filesCfg.keep), isVolatile(filesCfg.name)]).toEqual([false, false]);
  expect([
    isVolatile(filesCfg.maxBytes),
    isVolatile(filesCfg.maxReadBytes),
    isVolatile(filesCfg.tickMs),
    isVolatile(filesCfg.recheckMs),
    isVolatile(filesCfg.uploadMs),
    isVolatile(filesCfg.cacheBytes),
    isVolatile(filesCfg.publicCacheDays),
  ]).toEqual([true, true, true, true, true, true, true]);

  const keysCfg = KeyService.Config({});
  expect(isVolatile(keysCfg.sensitive)).toBe(true);

  const linkCfg = LinkService.Config({});
  expect([isVolatile(linkCfg.origin), isVolatile(linkCfg.probe)]).toEqual([false, false]);
  expect([
    isVolatile(linkCfg.deadlineMs),
    isVolatile(linkCfg.downAfterMs),
    isVolatile(linkCfg.retryBaseMs),
    isVolatile(linkCfg.retryMaxMs),
  ]).toEqual([true, true, true, true]);

  const projCfg = ProjectionService.Config({});
  expect([isVolatile(projCfg.settleMs), isVolatile(projCfg.snapshotDebounceMs), isVolatile(projCfg.evictAfterMs)]).toEqual([
    true,
    true,
    true,
  ]);

  const storeCfg = RecordClient.Config({});
  expect([
    isVolatile(storeCfg.directory),
    isVolatile(storeCfg.dev),
    isVolatile(storeCfg.keep),
    isVolatile(storeCfg.name),
    isVolatile(storeCfg.opfsStartMs),
    isVolatile(storeCfg.keepIndexedDbDays),
    isVolatile(storeCfg.verifyWorkers),
  ]).toEqual([false, false, false, false, false, false, false]);
  expect([
    isVolatile(storeCfg.did),
    isVolatile(storeCfg.bodiesHeld),
    isVolatile(storeCfg.idleSetDays),
    isVolatile(storeCfg.publicCacheDays),
  ]).toEqual([true, true, true, true]);

  const regCfg = RegistrationService.Config({});
  expect(isVolatile(regCfg.recheckMs)).toBe(true);

  const syncCfg = SyncService.Config({});
  expect([isVolatile(syncCfg.city), isVolatile(syncCfg.bootKickMs)]).toEqual([false, false]);
  expect([
    isVolatile(syncCfg.firstReadMs),
    isVolatile(syncCfg.settleMs),
    isVolatile(syncCfg.staleMs),
    isVolatile(syncCfg.tickMs),
    isVolatile(syncCfg.page),
    isVolatile(syncCfg.maxPages),
    isVolatile(syncCfg.fetchLimit),
    isVolatile(syncCfg.deliverLimit),
    isVolatile(syncCfg.deliverBytes),
    isVolatile(syncCfg.live),
    isVolatile(syncCfg.keepSorted),
  ]).toEqual([true, true, true, true, true, true, true, true, true, true, true]);

  const nearCfg = NearService.Config({});
  expect([isVolatile(nearCfg.module), isVolatile(nearCfg.directMs), isVolatile(nearCfg.retryMs), isVolatile(nearCfg.pollMs)]).toEqual([
    false,
    true,
    true,
    true,
  ]);

  const placesCfg = PlacesService.Config({});
  expect([isVolatile(placesCfg.home), isVolatile(placesCfg.current), isVolatile(placesCfg.key), isVolatile(placesCfg.directory)]).toEqual([
    false,
    false,
    false,
    false,
  ]);
  expect([isVolatile(placesCfg.background), isVolatile(placesCfg.findMs), isVolatile(placesCfg.lostMs)]).toEqual([true, true, true]);

  const upCfg = UpgradeService.Config({});
  expect([isVolatile(upCfg.v02City), isVolatile(upCfg.recarryMs)]).toEqual([false, true]);
});

test("PolLoader hot-updates device files, projections, link, and store limits in place without remounting, and remounts when link.origin changes", async () => {
  const root = new Context();
  const fileDb = new MemoryFileDb();
  const recDb = new MemoryDb();
  let fileDbCloses = 0;
  let recDbCloses = 0;
  const origFileClose = fileDb.close.bind(fileDb);
  fileDb.close = () => {
    fileDbCloses += 1;
    origFileClose();
  };
  const origRecClose = recDb.close.bind(recDb);
  recDb.close = () => {
    recDbCloses += 1;
    origRecClose();
  };
  root.on("files/db", () => fileDb);
  root.on("store/db", () => recDb);
  root.on("link/fetch", async () => new Response(null, { status: 204 }));

  let volatileUpdates = 0;

  await root.use(PolLoader, {
    modules: {
      "@pol/device/link": async () => LinkService,
      "@pol/device/store": async () => RecordClient,
      "@pol/device/projections": async () => ProjectionService,
      "@pol/device/files": async () => FileService,
    },
  });
  const loader = root.loader;
  await loader.create({ id: "link", name: "@pol/device/link", config: { origin: "http://127.0.0.1:4100", deadlineMs: 5_000 } });
  await loader.create({ id: "store", name: "@pol/device/store", config: { keep: "memory", name: "vol-store", bodiesHeld: 128 } });
  await loader.create({ id: "projections", name: "@pol/device/projections", config: { settleMs: 120, evictAfterMs: 10_000 } });
  await loader.create({ id: "files", name: "@pol/device/files", config: { keep: "memory", name: "vol-files", maxBytes: 10 } });
  await loader.await();

  for (const id of ["link", "store", "projections", "files"]) {
    loader.resolve(id).innerFiber?.ctx.on("loader/volatile-update", () => {
      volatileUpdates += 1;
    });
  }

  try {
    expect(root.get("projections")?.inspect().settleMs).toBe(120);
    expect(root.get("projections")?.inspect().evictAfterMs).toBe(10_000);

    const putFile = (bytes: Uint8Array) =>
      new Promise<{ readonly cid: string; readonly size: number; readonly type: string }>((resolve, reject) => {
        void root.intercept("files", { write: ["*/*"] }).use({
          name: "probe-app",
          inject: ["files"],
          apply(ctx) {
            ctx.files.put(bytes, "application/octet-stream").then(resolve, reject);
          },
        });
      });

    await expect(putFile(new Uint8Array(20))).rejects.toMatchObject({ word: "big" });

    await loader.update("projections", { config: { settleMs: 25, evictAfterMs: 2_000 } });
    await loader.update("files", { config: { keep: "memory", name: "vol-files", maxBytes: 64 } });
    await loader.update("link", { config: { origin: "http://127.0.0.1:4100", deadlineMs: 1_500 } });
    await loader.update("store", { config: { keep: "memory", name: "vol-store", bodiesHeld: 32 } });

    expect(volatileUpdates).toBe(4);
    expect(fileDbCloses).toBe(0);
    expect(recDbCloses).toBe(0);

    expect(root.get("projections")?.inspect().settleMs).toBe(25);
    expect(root.get("projections")?.inspect().evictAfterMs).toBe(2_000);
    await expect(putFile(new Uint8Array(20))).resolves.toMatchObject({ size: 20 });

    await loader.update("link", { config: { origin: "http://127.0.0.1:4200", deadlineMs: 1_500 } });
    expect(volatileUpdates).toBe(4);
    expect(root.get("link")?.origin).toBe("http://127.0.0.1:4200");
  } finally {
    await root.fiber.dispose();
  }
});
