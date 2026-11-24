import { boot, type Profile } from "@pol/boot";
import { type DataService, deviceModules, identityOf } from "@pol/device";
import { blobRef, bodyCid, concatAll, fromHex, type RecordInput, recordCid, signRecord, utf8, type ValueMap } from "@pol/zu";
import type { Context } from "cordis";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as podPlugin from "../src/index.ts";
import type { PodModel } from "../src/model.ts";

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
    name: "test-pod-device",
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
                { id: "data-health", name: "@pol/device/data", config: { space: "health", keep: "memory" } },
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
              id: "personal-app",
              name: "test/personal-app",
              intercept: {
                keys: { types: ["me/box"] },
                data: { read: ["local/history"], write: ["local/history"] },
              },
            },
          },
          { op: "insert", row: { id: "app-pod", name: "@pol/app-pod" } },
        ],
      },
    ],
  };

  const app = await boot(profile, [], {
    modules: {
      ...deviceModules,
      "@pol/app-pod": async () => podPlugin,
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

  const model = app.ctx.get("model.pod") as PodModel;
  return {
    app,
    ctx: app.ctx,
    model,
    healthData: healthData!,
    personalData: personalData!,
    personalCtx: personalCtx!,
  };
}

async function makeSigned(signer: typeof aliceId.signer, input: Omit<RecordInput, "body">, body: ValueMap | null) {
  const header = await signRecord({ ...input, body: body === null ? null : bodyCid(body) }, signer);
  return { header, body: body ?? undefined, id: recordCid(header).toString() };
}

describe("@pol/app-pod model and CAR portability", () => {
  it("visualizes 3 privacy rings (device + decrypted me/box + public/orphan), exports .car with self-key, and selectively syncs on City B import", async () => {
    // 1. Device 1 in City A
    const devA = await makeDevice(CITY_A, "A城");
    const unsubA = devA.model.sources.pod.subscribe(() => {});

    // Write local data in BOTH `personal` and isolated `health` spaces
    await devA.personalData.write("local/history", "h1", { file: "slide.pdf", size: 1024 });
    await devA.healthData.write("health/secret", "vault", { key: Uint8Array.of(7, 8, 9, 10) });

    // Write a self-sealed `me/box` record via `apps` slot
    await devA.personalCtx.store.sealed("apps").write({ v: 1, apps: { [CITY_A]: { "app-1": { at: T0, on: true } } } });

    // Store a raw audio blob and an orphaned podcast record (`pod/show` in City A) + a record addressed to City B + a personal record with no `to`
    const audioBytes = utf8("opus-voice-note-payload");
    const audioRef = blobRef(audioBytes, "audio/ogg");
    await devA.ctx.files.accept(audioRef.ref.toString(), audioBytes, "audio/ogg", false);

    const recCityA = await makeSigned(
      aliceId.signer,
      { by: ALICE, to: CITY_A, type: "pod/show", key: "podcast", at: T0 + 10 },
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
      const snap = devA.model.sources.pod.getSnapshot();
      expect(snap.settled).toBe(true);
      expect(snap.rings.device.totalItems).toBe(2);
      expect(snap.rings.self.records).toBe(1);
      expect(snap.rings.public.mine).toBe(3);
    });

    const snapA = devA.model.sources.pod.getSnapshot();
    expect(snapA.rings.device.spaces.map((s) => s.space)).toEqual(["health", "personal"]);
    expect(snapA.rings.self.slots[0]?.name).toBe("apps");
    expect(snapA.rings.self.slots[0]?.preview).toContain("1 座城");
    // `pod/show` has no installed app -> marked orphaned ("数据比应用持久")
    const podDomain = snapA.domains.find((d) => d.type === "pod/show");
    expect(podDomain?.orphaned).toBe(true);
    expect(snapA.media.cachedCount).toBe(1);

    // Offline check: exporting `.car` and readable JSON works completely offline (link points to NOWHERE)
    const carChunks = await devA.model.exportCar({ scope: "mine" });
    const carBytes = concatAll(carChunks);
    expect(carBytes.length).toBeGreaterThan(200);

    const readable = JSON.parse(await devA.model.exportReadable("mine")) as {
      format: string;
      privateSlots: { slot: string }[];
      files: { cid: string }[];
    };
    expect(readable.format).toBe("pol/pod-readable");
    expect(readable.privateSlots.map((s) => s.slot)).toContain("apps");
    expect(readable.files[0]?.cid).toBe(audioRef.ref.toString());

    unsubA();

    // 2. Device 2 in City B: import `.car`!
    // Expect:
    // - ALL 4 of Alice's records (`me/box`, `pod/show` to City A, `ev/event` to City B, `site/card` with no `to`) are kept locally
    // - Audio blob is kept locally
    // - BOTH `personal` and `health` `ctx.data` spaces are restored automatically via Alice's `self-key`!
    // - ONLY `me/box` (no `to`), `site/card` (no `to`), and `ev/event` (`to: CITY_B`) are queued (`pending`) for City B's host!
    // - `pod/show` (`to: CITY_A`) stays local-only (`pending` does NOT include it)!
    const devB = await makeDevice(CITY_B, "B城");
    const result = await devB.model.importArchive(carBytes, { syncToCity: true });

    expect(result.format).toBe("car");
    expect(result.refused).toEqual([]);
    expect(result.recordsKept).toBe(4); // me/box + recCityA + recCityB + recPersonal
    expect(result.blobsKept).toBe(1);
    expect(result.localItemsRestored).toBe(2);
    expect(result.syncedRecords).toBe(3); // me/box + recPersonal + recCityB
    expect(result.localOnlyRecords).toBe(1); // recCityA (`to: CITY_A`)

    const pendingIds = new Set(devB.ctx.store.pending().map((e) => e.id));
    expect(pendingIds.has(recCityB.id)).toBe(true);
    expect(pendingIds.has(recPersonal.id)).toBe(true);
    expect(pendingIds.has(recCityA.id)).toBe(false); // City A record NOT queued to City B!

    // Verify `recCityA` IS present in local storage on Device B
    expect(devB.ctx.store.has(recCityA.id)).toBe(true);
    // Verify isolated `health` and `personal` `ctx.data` spaces were restored!
    expect(await devB.healthData.read("health/secret")).toEqual([{ key: "vault", value: { key: Uint8Array.of(7, 8, 9, 10) } }]);
    expect(await devB.personalData.read("local/history")).toEqual([{ key: "h1", value: { file: "slide.pdf", size: 1024 } }]);
  });

  it("supports optional passphrase encryption for ctx.data and rejects wrong passphrases cleanly", async () => {
    const dev1 = await makeDevice(CITY_A, "A城");
    await dev1.healthData.write("health/scratch", "draft", { json: '{"bpm":62}' });

    const carBytes = concatAll(await dev1.model.exportCar({ passphrase: "correct-horse-battery" }));

    const dev2 = await makeDevice(CITY_B, "B城");
    const noPass = await dev2.model.importArchive(carBytes);
    expect(noPass.needsPassphrase).toBe(true);
    expect(noPass.localItemsRestored).toBe(0);

    const wrongPass = await dev2.model.importArchive(carBytes, { passphrase: "wrong" });
    expect(wrongPass.needsPassphrase).toBe(true);
    expect(wrongPass.localItemsRestored).toBe(0);

    const rightPass = await dev2.model.importArchive(carBytes, { passphrase: "correct-horse-battery" });
    expect(rightPass.needsPassphrase).toBe(false);
    expect(rightPass.localItemsRestored).toBe(1);
    expect(await dev2.healthData.read("health/scratch")).toEqual([{ key: "draft", value: { json: '{"bpm":62}' } }]);
  });
});
