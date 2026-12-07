import { unwrapOutcome } from "@pol/app-kit";
import { boot, type Profile } from "@pol/boot";
import { type DataService, deviceModules, identityOf } from "@pol/device";
import * as localePlugin from "@pol/locale";
import { applyLanguages } from "@pol/locale/words";
import { didDirName, PodService } from "@pol/pod";
import {
  blobRef,
  bodyCid,
  decodeVaultKeyring,
  deriveInitialVault,
  fromHex,
  type RecordInput,
  recordCid,
  signRecord,
  utf8,
  type ValueMap,
} from "@pol/zu";
import type { Context } from "cordis";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as vaultPlugin from "../src/index.ts";
import type { VaultModel } from "../src/model.ts";

const ALICE_SEED = fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b3269197b3269131cae7f60".slice(0, 64));
const BOB_SEED = fromHex("4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb");
const ALICE = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const BOB = "did:zu:bobbobbobbobbobbobbobbob";
const CITY_A = "did:zu:cityaaaaaaaaaaaaaaaaaaaa";
const CITY_B = "did:zu:citybbbbbbbbbbbbbbbbbbbb";
const NOWHERE = "http://127.0.0.1:9";
const T0 = 1_795_000_000_000;

const aliceId = identityOf(ALICE, ALICE_SEED);
const bobId = identityOf(BOB, BOB_SEED);

const running: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of running.splice(0)) await stop();
});

async function makeDevice(cityDid: string, cityLabel: string) {
  let healthData: DataService | undefined;
  let personalData: DataService | undefined;
  let personalCtx: Context | undefined;

  const profile: Profile = {
    name: "test-vault-device",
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
                  intercept: { data: { read: ["health/secret", "health/scratch"], write: ["health/secret", "health/scratch"] } },
                },
              ],
            },
          },
          { op: "insert", row: { id: "store", name: "@pol/device/store", config: { directory: NOWHERE, dev: true, keep: "memory" } } },
          { op: "insert", row: { id: "files", name: "@pol/device/files", config: { keep: "memory" } } },
          { op: "insert", row: { id: "projections", name: "@pol/device/projections" } },
          { op: "insert", row: { id: "city", name: "@pol/device/city", config: { city: cityDid, label: cityLabel } } },
          { op: "insert", row: { id: "clock", name: "@pol/device/clock" } },
          {
            op: "insert",
            row: {
              id: "pod",
              name: "@pol/pod",
              intercept: { keys: { types: ["me/box"] }, files: { write: ["application/octet-stream"] } },
            },
          },
          {
            op: "insert",
            row: {
              id: "personal-app",
              name: "test/personal-app",
              intercept: {
                keys: { types: ["me/box"] },
                data: {
                  read: ["local/history", "upgrade/steps", "habit/pref"],
                  write: ["local/history", "upgrade/steps", "habit/pref"],
                },
              },
            },
          },
          { op: "insert", row: { id: "app-vault", name: "@pol/app-vault" } },
        ],
      },
    ],
  };

  const app = await boot(profile, [], {
    modules: {
      ...deviceModules,
      "@pol/pod": async () => PodService,
      "@pol/app-vault": async () => vaultPlugin,
      "test/health-app": async () => ({
        name: "health-app",
        inject: ["data"],
        apply(ctx: Context) {
          healthData = ctx.data;
        },
      }),
      "test/personal-app": async () => ({
        name: "personal-app",
        inject: ["data", "store"],
        apply(ctx: Context) {
          personalData = ctx.data;
          personalCtx = ctx;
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

  const model = app.ctx.get("model.vault") as VaultModel;
  if (!healthData || !personalData || !personalCtx) throw new Error("missing test services");
  return {
    app,
    ctx: app.ctx,
    model,
    healthData,
    personalData,
    personalCtx,
  };
}

async function makeSigned(signer: typeof aliceId.signer, input: Omit<RecordInput, "body">, body: ValueMap | null) {
  const header = await signRecord({ ...input, body: body === null ? null : bodyCid(body) }, signer);
  return { header, body: body ?? undefined, id: recordCid(header).toString() };
}

describe("@pol/app-vault model, .car portability, Health isolation, and DID-rooted .zu/ disk layout", () => {
  it("isolates health outside Pod/Vault, groups Pod entries, previews & imports .car selectively in City B, and round-trips .zu/ disk blocks", async () => {
    const devA = await makeDevice(CITY_A, "A城");
    const unsubA = devA.model.sources.vault.subscribe(() => {});

    await devA.personalData.write("local/history", "h1", { file: "slide.pdf", size: 1024 });
    await devA.healthData.write("health/secret", "vault", { key: Uint8Array.of(7, 8, 9, 10) });

    await devA.personalCtx.store.sealed("apps").write({ v: 1, apps: { [CITY_A]: { "app-1": { at: T0, on: true } } } });

    const audioBytes = utf8("opus-voice-note-payload");
    const audioRef = blobRef(audioBytes, "audio/ogg");
    await devA.ctx.files.accept(audioRef.ref.toString(), audioBytes, "audio/ogg", false);

    const recCityA = await makeSigned(
      aliceId.signer,
      { by: ALICE, to: CITY_A, type: "tape/note", key: "note1", at: T0 + 10 },
      { title: "清迈漫谈", audio: audioRef },
    );
    const recCityB = await makeSigned(
      aliceId.signer,
      { by: ALICE, to: CITY_B, type: "ev/event", key: "ev1", at: T0 + 20 },
      { title: "B城聚会" },
    );
    const recPersonal = await makeSigned(aliceId.signer, { by: ALICE, type: "site/card", key: "card", at: T0 + 30 }, { name: "Alice" });
    const recBob = await makeSigned(
      bobId.signer,
      { by: BOB, to: CITY_A, type: "notice/post", key: "n1", at: T0 + 40 },
      { text: "Bob notice" },
    );

    await devA.ctx.store.accept(recCityA.header, recCityA.body);
    await devA.ctx.store.accept(recCityB.header, recCityB.body);
    await devA.ctx.store.accept(recPersonal.header, recPersonal.body);
    await devA.ctx.store.accept(recBob.header, recBob.body);

    await vi.waitFor(() => {
      const snap = devA.model.sources.vault.getSnapshot();
      expect(snap.settled).toBe(true);
      expect(snap.rings.device.spaces.map((s) => s.space)).toEqual(["personal"]);
      expect(snap.rings.device.totalItems).toBe(1);
      expect(snap.rings.self.records).toBe(1);
      expect(snap.rings.public.mine).toBe(3);
      expect(snap.rings.public.others).toBe(1);
      expect(snap.entries.length).toBe(5);
    });

    const snapA = devA.model.sources.vault.getSnapshot();
    expect(didDirName(ALICE)).toBe("did_zu_ewvi7nxzyoun6zhxrhs64oiz");
    expect(snapA.groups.some((g) => g.id === "type:tape" && g.badge === "uninstalled")).toBe(true);
    expect(snapA.groups.some((g) => g.id === "space:personal" && g.badge === "device")).toBe(true);
    expect(snapA.groups.some((g) => g.id === "space:health")).toBe(false);
    expect(snapA.groups.some((g) => g.id === "self:box" && g.badge === "encrypted")).toBe(true);
    expect(snapA.entries.find((e) => e.id === `rec:${recCityA.id}`)?.badge).toBe("");
    expect(snapA.entries.find((e) => e.id === `rec:${recCityB.id}`)?.badge).toBe("foreign");

    const recDetail = (await unwrapOutcome(devA.model.commands.inspect.run({ id: `rec:${recCityA.id}` }))).entry;
    expect(recDetail?.title).toBe("清迈漫谈");
    expect(await devA.model.commands.inspect.run({ id: "data:health:health%2Fsecret:vault" })).toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });
    const personalEntry = snapA.entries.find((e) => e.groupId === "space:personal");
    if (!personalEntry) throw new Error("missing personal entry");
    const personalDetail = (await unwrapOutcome(devA.model.commands.inspect.run({ id: personalEntry.id }))).entry;
    expect(personalDetail?.json).toContain("slide.pdf");
    const boxEntry = snapA.entries.find((e) => e.groupId === "self:box");
    if (!boxEntry) throw new Error("missing box entry");
    const boxDetail = (await unwrapOutcome(devA.model.commands.inspect.run({ id: boxEntry.id }))).entry;
    expect(boxDetail?.json).toContain("app-1");

    expect(snapA.cities.find((c) => c.did === CITY_A)?.cachedOthers).toBe(1);
    expect((await unwrapOutcome(devA.model.commands.clear.run({ cityDid: CITY_A }))).removed).toBe(1);
    expect(devA.model.sources.vault.getSnapshot().cities.find((c) => c.did === CITY_A)?.cachedOthers).toBeUndefined();
    expect(devA.ctx.store.has(recBob.id)).toBe(false);
    expect(devA.ctx.store.has(recCityA.id)).toBe(true);

    const carBytes = (await unwrapOutcome(devA.model.commands.exportCar.run({ scope: "mine" }))).bytes;
    expect(carBytes.length).toBeGreaterThan(200);

    const mirrorFiles = await devA.model.buildMirrorFiles({ scope: "mine" });
    const mirrorMap = new Map(mirrorFiles.map((f) => [f.path, f]));
    expect(mirrorMap.has("did.json")).toBe(true);
    expect(mirrorMap.has("tape/note/note1.json")).toBe(true);
    expect(mirrorMap.has(`blobs/${audioRef.ref.toString()}.ogg`)).toBe(true);
    expect(mirrorMap.get(`.zu/headers/${recCityA.id}.cbor`)?.immutable).toBe(true);
    expect(mirrorMap.has(".zu/local/health.seal")).toBe(false);
    expect(mirrorMap.has(".zu/local/personal.seal")).toBe(true);
    expect(mirrorMap.has("vault.car")).toBe(false);

    unsubA();

    const devB = await makeDevice(CITY_B, "B城");
    const preview = await unwrapOutcome(devB.model.commands.previewArchive.run({ bytes: carBytes }));
    expect(preview.cityName).toBe("B城");
    expect(preview.syncCount).toBe(3);
    expect(preview.localOnlyCount).toBe(2);
    expect(preview.needsPassphrase).toBe(false);

    const result = await unwrapOutcome(devB.model.commands.importCar.run({ bytes: carBytes, syncToCity: true }));
    expect(result.format).toBe("car");
    expect(result.refused).toEqual([]);
    expect(result.recordsKept).toBe(4);
    expect(result.blobsKept).toBe(1);
    expect(result.localItemsRestored).toBe(1);
    expect(result.syncedRecords).toBe(3);
    expect(result.localOnlyRecords).toBe(1);

    const pendingIds = new Set(devB.ctx.store.pending().map((e) => e.id));
    expect(pendingIds.has(recCityB.id)).toBe(true);
    expect(pendingIds.has(recPersonal.id)).toBe(true);
    expect(pendingIds.has(recCityA.id)).toBe(false);
    expect(devB.ctx.store.has(recCityA.id)).toBe(true);
    expect(await devB.healthData.read("health/secret")).toEqual([]);
    expect(await devB.personalData.read("local/history")).toEqual([{ key: "h1", value: { file: "slide.pdf", size: 1024 } }]);

    const devC = await makeDevice(CITY_B, "B城");
    const headers: Uint8Array[] = [];
    const bodies = new Map<string, Uint8Array>();
    const localSeals: Uint8Array[] = [];
    for (const f of mirrorFiles) {
      if (f.path.startsWith(".zu/headers/")) headers.push(f.bytes);
      else if (f.path.startsWith(".zu/bodies/")) bodies.set(f.path.slice(".zu/bodies/".length, -5), f.bytes);
      else if (f.path.startsWith(".zu/local/")) localSeals.push(f.bytes);
    }
    const diskRes = await devC.model.importDiskBlocks({
      exporterDid: ALICE,
      headers,
      bodies,
      blobs: [{ cid: audioRef.ref.toString(), mime: "audio/ogg", bytes: audioBytes }],
      localSeals,
    });
    expect(diskRes.format).toBe("disk");
    expect(diskRes.recordsKept).toBe(4);
    expect(diskRes.blobsKept).toBe(1);
    expect(diskRes.localItemsRestored).toBe(1);
    expect(diskRes.syncedRecords).toBe(3);
    expect(diskRes.localOnlyRecords).toBe(1);
  });

  it("supports optional passphrase encryption for Pod-attached ctx.data and flags needsPassphrase in preview", async () => {
    const dev1 = await makeDevice(CITY_A, "A城");
    await dev1.personalData.write("local/history", "draft", { file: "notes.md", size: 62 });

    const carBytes = (await unwrapOutcome(dev1.model.commands.exportCar.run({ passphrase: "correct-horse-battery" }))).bytes;

    const dev2 = await makeDevice(CITY_B, "B城");
    const prev = await unwrapOutcome(dev2.model.commands.previewArchive.run({ bytes: carBytes }));
    expect(prev.needsPassphrase).toBe(true);
    expect(prev.localOnlyCount).toBe(1);

    const noPass = await unwrapOutcome(dev2.model.commands.importCar.run({ bytes: carBytes }));
    expect(noPass.needsPassphrase).toBe(true);
    expect(noPass.localItemsRestored).toBe(0);

    const wrongPass = await unwrapOutcome(dev2.model.commands.importCar.run({ bytes: carBytes, passphrase: "wrong" }));
    expect(wrongPass.needsPassphrase).toBe(true);
    expect(wrongPass.localItemsRestored).toBe(0);

    const rightPass = await unwrapOutcome(dev2.model.commands.importCar.run({ bytes: carBytes, passphrase: "correct-horse-battery" }));
    expect(rightPass.needsPassphrase).toBe(false);
    expect(rightPass.localItemsRestored).toBe(1);
    expect(await dev2.personalData.read("local/history")).toEqual([{ key: "draft", value: { file: "notes.md", size: 62 } }]);
  });

  it("surfaces active materialized Pod tables and pod.table:* me/box slot summaries", async () => {
    const dev = await makeDevice(CITY_A, "A城");
    const unsub = dev.model.sources.vault.subscribe(() => {});
    await dev.ctx.pod.put(
      { type: "notes/draft", reach: "self", indexes: { rank: { field: "rank", kind: "number" } } },
      { key: "d1", body: { title: "Draft", rank: 1 } },
    );
    await vi.waitFor(() => {
      const snap = dev.model.sources.vault.getSnapshot();
      expect(snap.tables).toContainEqual({ type: "notes/draft", reach: "self", city: "", rows: 1, indexes: ["rank"] });
      expect(snap.rings.self.slots).toContainEqual(
        expect.objectContaining({
          name: "pod.table:notes/draft",
          label: "同步表 · notes/draft",
          preview: "1 行有效数据",
        }),
      );
    });
    const settledSnap = dev.model.sources.vault.getSnapshot();
    let used = 4096;
    dev.ctx.provide("garden", { mine: async () => ({ used, quota: 1_048_576 }) });
    await unwrapOutcome(dev.model.commands.sync.run({ action: "hostSpace" }));
    await vi.waitFor(() => expect(dev.model.sources.vault.getSnapshot().hostSpace?.used).toBe(4096));
    const afterSpace = dev.model.sources.vault.getSnapshot();
    expect(afterSpace.entries).toBe(settledSnap.entries);
    expect(afterSpace.groups).toBe(settledSnap.groups);
    expect(afterSpace.domains).toBe(settledSnap.domains);
    expect(afterSpace.rings).toBe(settledSnap.rings);
    expect(afterSpace.media).toBe(settledSnap.media);
    used = 4096;
    await unwrapOutcome(dev.model.commands.sync.run({ action: "hostSpace" }));
    expect(dev.model.sources.vault.getSnapshot()).toBe(afterSpace);
    unsub();
  });

  it("hides tombstoned legacy me/box slots and decrypts un-migrated legacy me/box slots after VaultKeyring adoption", async () => {
    const dev = await makeDevice(CITY_A, "A城");
    const unsub = dev.model.sources.vault.subscribe(() => {});

    await dev.personalCtx.store.sealed("apps").write({ v: 1, apps: { [CITY_A]: { "app-legacy": { at: T0, on: true } } } });
    await dev.personalCtx.store.sealed("places").write({ v: 1, cities: { [CITY_A]: { at: T0, on: true, name: "A城" } } });
    const legacyAppsKey = await dev.ctx.keys.slotOf("apps");
    const legacyPlacesKey = await dev.ctx.keys.slotOf("places");

    const vaultBytes = await deriveInitialVault(ALICE, BOB_SEED);
    const ring = decodeVaultKeyring(vaultBytes);
    if (!ring) throw new Error("expected vault keyring");
    dev.ctx.keys.adoptKeyring(ring);

    await dev.personalCtx.store.sealed("apps").write({ v: 1, apps: { [CITY_A]: { "app-migrated": { at: T0 + 10, on: true } } } });

    await vi.waitFor(() => {
      const snap = dev.model.sources.vault.getSnapshot();
      expect(snap.rings.self.slots.map((s) => s.key)).not.toContain(legacyAppsKey);
      expect(snap.entries.map((e) => e.id)).not.toContain(`box:${legacyAppsKey}`);
      expect(snap.rings.self.slots).toContainEqual(
        expect.objectContaining({
          name: "places",
          label: "漫游城邦",
          key: legacyPlacesKey,
          preview: "1 座已存城邦",
        }),
      );
      expect(snap.rings.self.slots).toContainEqual(
        expect.objectContaining({
          name: "apps",
          label: "已装应用",
          preview: "1 座城 · 1 项应用选择（migrated）",
        }),
      );
    });

    const placesDetail = (await unwrapOutcome(dev.model.commands.inspect.run({ id: `box:${legacyPlacesKey}` }))).entry;
    expect(placesDetail?.title).toBe("漫游城邦");
    expect(placesDetail?.json).toContain("A城");
    expect(await dev.model.commands.inspect.run({ id: `box:${legacyAppsKey}` })).toMatchObject({ ok: false, error: { code: "not_found" } });
    unsub();
  });

  it("groups core identity records under 身份与名片 without garden installed, and auto-categorizes future Workshop apps across public, self, and device tiers", async () => {
    const dev = await makeDevice(CITY_A, "A城");
    const unsub = dev.model.sources.vault.subscribe(() => {});

    const handleRec = await makeSigned(aliceId.signer, { by: ALICE, to: CITY_A, type: "garden/name", key: "lin", at: T0 + 1 }, {});
    const cardRec = await makeSigned(
      aliceId.signer,
      { by: ALICE, to: CITY_A, type: "site/card", key: "card", at: T0 + 2 },
      { name: "林夏", bio: "", links: [] },
    );
    const joinRec = await makeSigned(
      aliceId.signer,
      { by: ALICE, to: CITY_A, type: "city/role", key: "join-1764000001", at: T0 + 3 },
      { who: ALICE, kind: "resident", ok: true },
    );
    await dev.ctx.store.accept(handleRec.header, handleRec.body);
    await dev.ctx.store.accept(cardRec.header, cardRec.body);
    await dev.ctx.store.accept(joinRec.header, joinRec.body);
    await dev.personalData.write("upgrade/steps", CITY_A, { state: "done" });

    let habitEnabled = true;
    let habitListed = true;
    const habitAppId = "apphabitcustom000000000001";
    const habitTypes = [
      { type: "habit/checkin", word: "打卡记录", reach: "public" as const, growth: "event" as const },
      { type: "habit/secret", word: "私密日记", reach: "self" as const, growth: "state" as const },
      { type: "habit/pref", word: "打卡提醒", reach: "device" as const, growth: "state" as const },
    ];
    dev.ctx.provide("apps", {
      list: () =>
        habitListed
          ? [
              {
                id: habitAppId,
                city: CITY_A,
                publisher: BOB,
                name: "habit",
                title: "习惯打卡",
                version: "0.1.0",
                byDefault: false,
                icon: "a-cal",
                color: "green",
                for: [],
                desk: true,
                enabled: habitEnabled,
                grants: {
                  keys: { types: ["habit/checkin"] },
                  data: { read: ["habit/secret", "habit/pref"], write: ["habit/secret", "habit/pref"] },
                },
                services: [],
                code: "",
                listing: "bafyreihabit",
                error: undefined,
                waiting: undefined,
                client: false,
              },
            ]
          : [],
      shipped: () => [],
      types: () => (habitListed ? new Map(habitTypes.map((t) => [t.type, { ...t, appId: habitAppId, appTitle: "习惯打卡" }])) : new Map()),
    });
    dev.ctx.emit("apps/changed");

    const checkinRec = await makeSigned(
      aliceId.signer,
      { by: ALICE, to: CITY_A, type: "habit/checkin", key: "c1", at: T0 + 10 },
      { title: "晨跑 5 公里" },
    );
    await dev.ctx.store.accept(checkinRec.header, checkinRec.body);
    await dev.ctx.pod.put({ type: "habit/secret", reach: "self" }, { key: "s1", body: { title: "静心复盘" } });
    await dev.personalData.write("habit/pref", "alarm", { title: "早 7 点提醒" });
    const sealedFile = await dev.ctx.pod.sealPrivateFile({
      slot: "file:habit-voice",
      name: "morning-note.ogg",
      mime: "audio/ogg",
      bytes: utf8("encrypted-audio"),
    });

    await vi.waitFor(() => {
      const snap = dev.model.sources.vault.getSnapshot();
      const idGroup = snap.groups.find((g) => g.id === "sys:identity");
      expect(idGroup).toMatchObject({ name: "身份与名片", badge: "", count: 4 });
      expect(snap.groups.some((g) => g.name === "设计助手")).toBe(false);
      expect(snap.entries.find((e) => e.id === `rec:${joinRec.id}`)?.title).toBe("加入城邦");

      const habitGroup = snap.groups.find((g) => g.id === `app:${habitAppId}`);
      expect(habitGroup).toMatchObject({ name: "习惯打卡", icon: "cal", badge: "", count: 3 });
      const habitEntries = snap.entries.filter((e) => e.groupId === `app:${habitAppId}`);
      expect(habitEntries.map((e) => e.badge).sort()).toEqual(["", "device", "encrypted"]);
      expect(habitEntries.find((e) => e.badge === "encrypted")?.title).toBe("私密日记");

      const accountGroup = snap.groups.find((g) => g.id === "self:box");
      expect(accountGroup?.name).toBe("账号与偏好");
      expect(snap.media.items.some((m) => m.cid === sealedFile.cid)).toBe(true);
    });

    habitEnabled = false;
    dev.ctx.emit("apps/changed");
    await vi.waitFor(() => {
      const snap = dev.model.sources.vault.getSnapshot();
      expect(snap.groups.find((g) => g.id === `app:${habitAppId}`)).toMatchObject({
        name: "习惯打卡",
        badge: "uninstalled",
        count: 3,
      });
    });

    const listingRec = await makeSigned(
      bobId.signer,
      { by: BOB, to: CITY_A, type: "app/listing", key: "habit", at: T0 + 20 },
      {
        name: "habit",
        title: "习惯打卡",
        summary: "每日习惯",
        version: "0.1.0",
        code: "() => ({})",
        grants: {
          keys: { types: ["habit/checkin"] },
          data: { read: ["habit/secret", "habit/pref"], write: ["habit/secret", "habit/pref"] },
        },
        services: [],
        category: "活动",
        icon: "a-cal",
        color: "green",
      },
    );
    await dev.ctx.store.accept(listingRec.header, listingRec.body);
    habitListed = false;
    dev.ctx.emit("apps/changed");
    await vi.waitFor(() => {
      const snap = dev.model.sources.vault.getSnapshot();
      const listingGroup = snap.groups.find((g) => g.name === "习惯打卡");
      expect(listingGroup).toMatchObject({
        icon: "cal",
        badge: "uninstalled",
        count: 3,
      });
    });

    unsub();
  });

  it("localizes groups, slot labels, previews, record words, and personal city row in English and updates on locale/change", async () => {
    try {
      const dev = await makeDevice(CITY_A, "Chiang Mai");
      dev.ctx.provide("slots", { installLocale: () => {} });
      await dev.ctx.use(localePlugin);
      const unsub = dev.model.sources.vault.subscribe(() => {});

      await dev.personalData.write("local/history", "h1", { file: "slide.pdf", size: 1024 });
      await dev.personalCtx.store.sealed("apps").write({ v: 1, apps: { [CITY_A]: { "app-1": { at: T0, on: true } } } });
      await dev.personalCtx.store.sealed("places").write({ v: 1, cities: { [CITY_A]: { at: T0, on: true, name: "Chiang Mai" } } });
      const placesKey = await dev.ctx.keys.slotOf("places");
      const audioBytes = utf8("voice");
      const audioRef = blobRef(audioBytes, "audio/ogg");
      const rec = await makeSigned(
        aliceId.signer,
        { by: ALICE, to: CITY_A, type: "poap/drop", key: "drop1", at: T0 + 10 },
        { title: "Founder Badge", audio: audioRef },
      );
      const tomb = await makeSigned(aliceId.signer, { by: ALICE, to: CITY_A, type: "poap/drop", key: "drop2", at: T0 + 20 }, null);
      await dev.ctx.store.accept(rec.header, rec.body);
      await dev.ctx.store.accept(tomb.header, tomb.body);

      await vi.waitFor(() => expect(dev.model.sources.vault.getSnapshot().settled).toBe(true));

      await applyLanguages(["en"]);
      const HAN = /[㐀-鿿豈-﫿]/;
      await vi.waitFor(() => {
        const snap = dev.model.sources.vault.getSnapshot();
        const personalCity = snap.cities.find((c) => c.personal);
        expect(personalCity?.name).toBeDefined();
        expect(personalCity?.name).not.toMatch(HAN);
        for (const g of snap.groups) expect(g.name).not.toMatch(HAN);
        for (const s of snap.rings.self.slots) {
          expect(s.label).not.toMatch(HAN);
          expect(s.preview).not.toMatch(HAN);
        }
        for (const d of snap.domains) {
          expect(d.word).not.toMatch(HAN);
          for (const sample of d.samples) expect(sample.title).not.toMatch(HAN);
        }
        for (const e of snap.entries) {
          expect(e.title).not.toMatch(HAN);
          expect(e.sub).not.toMatch(HAN);
        }
      });

      const detail = (await unwrapOutcome(dev.model.commands.inspect.run({ id: `box:${placesKey}` }))).entry;
      expect(detail?.title).not.toMatch(HAN);
      unsub();
    } finally {
      await applyLanguages(["zh-Hans"]);
    }
  });
});
