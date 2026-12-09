import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { boot } from "@pol/boot";
import { deviceModules, identityOf, LinkError, MemoryDb } from "@pol/device";
import { createHandler, DiffSets, LiveBus, Storage, staticKeys } from "@pol/host";
import { PlacesService } from "@pol/places";
import { fromHex } from "@pol/zu";
import type { Context } from "cordis";
import { afterEach, describe, expect, it, vi } from "vitest";
import { foldPlacesVersions, PLACES_SLOT, PodService } from "../src/index.ts";

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const ALICE_SECRET = fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60");
const ALICE = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const CITY_A = "did:zu:cityaaaaaaaaaaaaaaaaaaaa";
const CITY_B = "did:zu:citybbbbbbbbbbbbbbbbbbbb";
const ORIGIN_A = "http://city-a.test";
const ORIGIN_B = "http://city-b.test";
const NOWHERE = "http://127.0.0.1:9";
const T0 = 1_795_100_000_000;
const aliceId = identityOf(ALICE, ALICE_SECRET);

describe("PodService formal counterexample regressions", () => {
  const stops: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    vi.unstubAllGlobals();
    for (const stop of stops.splice(0).reverse()) await stop();
  });

  it("B1 (I5_NoDeadAnchorTrap): returning device with warm RecordDb cache and fresh device with 35ms City B RTT both discover anchor failover when City A is dead", async () => {
    const rootA = mkdtempSync(join(tmpdir(), "pol-pod-b1-a-"));
    const rootB = mkdtempSync(join(tmpdir(), "pol-pod-b1-b-"));
    const storageA = new Storage(rootA);
    const storageB = new Storage(rootB);
    stops.push(() => {
      storageA.close();
      storageB.close();
      rmSync(rootA, { recursive: true, force: true });
      rmSync(rootB, { recursive: true, force: true });
    });

    const keysMap = staticKeys({ [ALICE]: [aliceId.signer.pub] });
    const hostA = createHandler({
      storage: storageA,
      keys: keysMap,
      live: new LiveBus(),
      diffSets: new DiffSets(storageA, 10_000),
      dev: true,
    });
    const hostB = createHandler({
      storage: storageB,
      keys: keysMap,
      live: new LiveBus(),
      diffSets: new DiffSets(storageB, 10_000),
      dev: true,
    });

    let onlineA = true;
    let offlineAFailLatencyMs = 0;
    let hostBLatencyMs = 0;

    const routeFetch = async (req: Request): Promise<Response> => {
      const origin = new URL(req.url).origin;
      if (origin === ORIGIN_A) {
        if (!onlineA) {
          if (offlineAFailLatencyMs > 0) await sleep(offlineAFailLatencyMs);
          throw new LinkError("offline", 0, "city A offline");
        }
        return hostA(req);
      }
      if (origin === ORIGIN_B) {
        if (hostBLatencyMs > 0) await sleep(hostBLatencyMs);
        return hostB(req);
      }
      throw new LinkError("offline", 0, `unreachable ${origin}`);
    };

    let activeFakeStorage = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      get length() {
        return activeFakeStorage.size;
      },
      key: (i: number) => [...activeFakeStorage.keys()][i] ?? null,
      getItem: (k: string) => activeFakeStorage.get(k) ?? null,
      setItem: (k: string, v: string) => {
        activeFakeStorage.set(k, v);
      },
      removeItem: (k: string) => {
        activeFakeStorage.delete(k);
      },
    });

    const bootPodDevice = async (
      name: string,
      homeCity: string,
      currentCity: string,
      savedAnchor: string,
      persistedDb?: MemoryDb,
      placesStorageKey = "",
    ) => {
      const origin = currentCity === CITY_A ? ORIGIN_A : ORIGIN_B;
      const profile = {
        name,
        kind: "device" as const,
        layers: [
          {
            source: "test",
            patches: [
              { op: "insert" as const, row: { id: "wire-env", name: "test/wire-env" } },
              { op: "insert" as const, row: { id: "keys", name: "@pol/device/keys", config: { sensitive: [] } } },
              {
                op: "insert" as const,
                row: {
                  id: "link",
                  name: "@pol/device/link",
                  config: { origin, deadlineMs: 400, downAfterMs: 30, retryBaseMs: 10, retryMaxMs: 25 },
                },
              },
              {
                op: "insert" as const,
                row: { id: "store", name: "@pol/device/store", config: { directory: NOWHERE, dev: true, keep: "memory" } },
              },
              { op: "insert" as const, row: { id: "files", name: "@pol/device/files", config: { keep: "memory" } } },
              {
                op: "insert" as const,
                row: {
                  id: "sync",
                  name: "@pol/device/sync",
                  config: { city: currentCity, firstReadMs: 150, settleMs: 40, live: true, liveJitterMs: 0, liveSpreadMs: 0 },
                },
              },
              { op: "insert" as const, row: { id: "city", name: "@pol/device/city", config: { city: currentCity, label: "City" } } },
              {
                op: "insert" as const,
                row: {
                  id: "places",
                  name: "@pol/places",
                  config: {
                    home: homeCity,
                    current: currentCity,
                    anchor: savedAnchor,
                    key: placesStorageKey,
                    background: true,
                    findMs: 0,
                    dev: true,
                  },
                },
              },
              {
                op: "insert" as const,
                row: { id: "pod", name: "@pol/pod", config: { anchor: savedAnchor }, intercept: { keys: { types: ["me/box"] } } },
              },
            ],
          },
        ],
      };

      const dev = await boot(profile, [], {
        modules: {
          ...deviceModules,
          "@pol/places": async () => PlacesService,
          "@pol/pod": async () => PodService,
          "test/wire-env": async () => ({
            name: "wire-env",
            apply(c: Context) {
              c.on("link/fetch", routeFetch);
              c.on("store/is-key", async (by, pub) => by === ALICE && pub === aliceId.signer.pub);
              if (persistedDb) c.on("store/db", () => persistedDb);
            },
          }),
        },
      });
      stops.push(() => dev.dispose());
      return dev;
    };

    const phoneStorage = new Map<string, string>();
    const laptopStorage = new Map<string, string>();
    activeFakeStorage = phoneStorage;

    const phone = await bootPodDevice("phone-b1", CITY_A, CITY_B, CITY_A);
    phone.ctx.places.note(CITY_A, { standing: "resident", host: ORIGIN_A });
    phone.ctx.places.note(CITY_B, { standing: "resident", host: ORIGIN_B });
    phone.ctx.keys.load(aliceId);
    await sleep(120);

    activeFakeStorage = laptopStorage;
    const returningLaptopDb = new MemoryDb();
    const returningPlacesKey = "pol.places:returning-laptop";
    const laptopPre = await bootPodDevice("laptop-pre", CITY_B, CITY_B, CITY_A, returningLaptopDb, returningPlacesKey);
    laptopPre.ctx.places.note(CITY_A, { standing: "resident", host: ORIGIN_A });
    laptopPre.ctx.places.note(CITY_B, { standing: "resident", host: ORIGIN_B });
    laptopPre.ctx.keys.load(aliceId);
    await sleep(180);
    await laptopPre.dispose();

    activeFakeStorage = phoneStorage;
    phone.ctx.places.note(CITY_A, { closed: T0 });
    await vi.waitFor(async () => {
      expect(phone.ctx.pod.anchor()).toBe(CITY_B);
      const versions = await phone.ctx.store.sealed(PLACES_SLOT).read();
      expect(foldPlacesVersions(versions).anchor).toBe(CITY_B);
    });
    await phone.ctx.sync.flushOutbox({ timeoutMs: 1_000 });
    await phone.dispose();

    activeFakeStorage = laptopStorage;
    onlineA = false;
    offlineAFailLatencyMs = 120;
    const returningLaptop = await bootPodDevice("laptop-returning", CITY_B, CITY_B, CITY_A, returningLaptopDb, returningPlacesKey);
    await sleep(20);
    returningLaptop.ctx.keys.load(aliceId);
    await vi.waitFor(() => expect(returningLaptop.ctx.pod.anchor()).toBe(CITY_B), { timeout: 1_500 });
    await returningLaptop.dispose();

    activeFakeStorage = new Map<string, string>();
    offlineAFailLatencyMs = 0;
    hostBLatencyMs = 35;
    const freshLaptop = await bootPodDevice("laptop-fresh-latency", CITY_B, CITY_B, CITY_A);
    freshLaptop.ctx.places.note(CITY_A, { standing: "resident", host: ORIGIN_A });
    freshLaptop.ctx.places.note(CITY_B, { standing: "resident", host: ORIGIN_B });
    freshLaptop.ctx.keys.load(aliceId);
    await vi.waitFor(() => expect(freshLaptop.ctx.pod.anchor()).toBe(CITY_B), { timeout: 1_500 });
    const freshVersions = await freshLaptop.ctx.store.sealed(PLACES_SLOT).read();
    expect(foldPlacesVersions(freshVersions).anchor).toBe(CITY_B);
  });

  it("B2 (I6_NoWriteAmplificationPingPong): differing initial standing across live devices converges without me/box(places) ping-pong", async () => {
    const rootB = mkdtempSync(join(tmpdir(), "pol-pod-b2-"));
    const storageB = new Storage(rootB);
    stops.push(() => {
      storageB.close();
      rmSync(rootB, { recursive: true, force: true });
    });

    const keysMap = staticKeys({ [ALICE]: [aliceId.signer.pub] });
    const hostB = createHandler({
      storage: storageB,
      keys: keysMap,
      live: new LiveBus(),
      diffSets: new DiffSets(storageB, 10_000),
      dev: true,
    });

    const routeFetch = async (req: Request): Promise<Response> => {
      if (new URL(req.url).origin === ORIGIN_B) return hostB(req);
      throw new LinkError("offline", 0, "unreachable");
    };

    const bootLiveDevice = async (name: string) => {
      const profile = {
        name,
        kind: "device" as const,
        layers: [
          {
            source: "test",
            patches: [
              { op: "insert" as const, row: { id: "keys", name: "@pol/device/keys", config: { sensitive: [] } } },
              {
                op: "insert" as const,
                row: {
                  id: "link",
                  name: "@pol/device/link",
                  config: { origin: ORIGIN_B, deadlineMs: 400, downAfterMs: 40, retryBaseMs: 10, retryMaxMs: 25 },
                },
              },
              {
                op: "insert" as const,
                row: { id: "store", name: "@pol/device/store", config: { directory: NOWHERE, dev: true, keep: "memory" } },
              },
              { op: "insert" as const, row: { id: "files", name: "@pol/device/files", config: { keep: "memory" } } },
              {
                op: "insert" as const,
                row: {
                  id: "sync",
                  name: "@pol/device/sync",
                  config: { city: CITY_B, firstReadMs: 150, settleMs: 40, live: true, liveJitterMs: 0, liveSpreadMs: 0 },
                },
              },
              { op: "insert" as const, row: { id: "city", name: "@pol/device/city", config: { city: CITY_B, label: "CityB" } } },
              {
                op: "insert" as const,
                row: {
                  id: "places",
                  name: "@pol/places",
                  config: { home: CITY_B, current: CITY_B, anchor: CITY_B, key: "", background: true, findMs: 0, dev: true },
                },
              },
              {
                op: "insert" as const,
                row: { id: "pod", name: "@pol/pod", config: { anchor: CITY_B }, intercept: { keys: { types: ["me/box"] } } },
              },
            ],
          },
        ],
      };

      const dev = await boot(profile, [], {
        modules: {
          ...deviceModules,
          "@pol/places": async () => PlacesService,
          "@pol/pod": async () => PodService,
        },
      });
      dev.ctx.on("link/fetch", routeFetch);
      dev.ctx.on("store/is-key", async (by, pub) => by === ALICE && pub === aliceId.signer.pub);
      stops.push(() => dev.dispose());
      return dev;
    };

    const phone = await bootLiveDevice("phone-b2");
    const laptop = await bootLiveDevice("laptop-b2");

    phone.ctx.places.note(CITY_B, { standing: "resident", host: ORIGIN_B, about: "Pop-up city" });
    laptop.ctx.places.note(CITY_B, { standing: "visitor", host: ORIGIN_B });

    phone.ctx.keys.load(aliceId);
    await sleep(80);
    laptop.ctx.keys.load(aliceId);

    await sleep(200);
    const countAt200ms = (await phone.ctx.store.localQuery({ by: ALICE, type: "me/box", all: true })).length;
    await sleep(200);
    const countAt400ms = (await phone.ctx.store.localQuery({ by: ALICE, type: "me/box", all: true })).length;

    expect(countAt400ms).toBe(countAt200ms);
    expect(countAt400ms).toBeLessThanOrEqual(3);
    expect(laptop.ctx.places.get(CITY_B)?.standing).toBe("resident");
    expect(laptop.ctx.places.get(CITY_B)?.about).toBe("Pop-up city");
  });
});
