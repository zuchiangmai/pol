import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { unwrapOutcome } from "@pol/app-kit";
import { NOTE_TYPE, type NotesModel, notesModel } from "@pol/app-notes";
import { boot, type Profile } from "@pol/boot";
import { field, fields } from "@pol/boot/config";
import { CITY_CARD_KEY, CITY_CARD_TYPE, cardOf } from "@pol/contract/city";
import { MemoryDirectory } from "@pol/devdir";
import { CORS, createHandler, DiffSets, endpoints, query as hostQuery, LiveBus, Storage } from "@pol/host";
import { NameService } from "@pol/names";
import { PlacesService } from "@pol/places";
import { PodService, type PodTableSpec } from "@pol/pod";
import {
  bodyCid,
  createGenesis,
  DidResolver,
  deriveInitialVault,
  deriveRecoveryAgeIdentity,
  encode,
  equalBytes,
  isValueMap,
  randomRotationSecret,
  randomSecretKey,
  rotationKey,
  secretKeySigner,
  signRecord,
  updateOperation,
} from "@pol/zu";
import type { Context } from "cordis";
import * as fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  deviceModules,
  FileService,
  type FilesConfig,
  identityOf,
  type LinkConfig,
  LinkError,
  LinkService,
  openFileDb,
  SEALED_TYPE,
  type SyncConfig,
  SyncService,
} from "../src/index.ts";
import { FakeIndexedDb, FakeKeyRange } from "./fake-idb.ts";
import { opfsWorld } from "./opfs-world.ts";

const ORIGIN_A = "http://city-a.test";
const ORIGIN_B = "http://city-b.test";
const DIR_URL = "http://dir.test";
const CARD_TYPE = "site/card";
const HANDLE_TYPE = "garden/name";
const POST_TYPE = "social/post";
const PORTABLE_TYPE = "portable/item";
const LARGE_BLOB_BYTES = 48 * 1024;
const RANGE_START = 1024;
const RANGE_END = 4095;
const SELF_TABLE_SPEC: PodTableSpec = { type: "chaos/self-row", reach: "self" };
const SEALED_SLOTS = ["prefs", "journal", "bookmarks"] as const;
const RESULTS_OUTPUT_PATH = process.env.POL_LAYER2_RESULTS_PATH;

const { boolean: b, integer: i, string: s, volatile: v } = field;

class FastLinkService extends LinkService {
  static override readonly Config = fields<LinkConfig>({
    origin: s("http://127.0.0.1:4100"),
    deadlineMs: v(i(1, 600_000, 600)),
    downAfterMs: v(i(0, 600_000, 60)),
    retryBaseMs: v(i(1, 600_000, 12)),
    retryMaxMs: v(i(1, 3_600_000, 40)),
    probe: s("/.well-known/zu-svc"),
  });
}

class FastSyncService extends SyncService {
  static override readonly Config = fields<SyncConfig>({
    firstReadMs: v(i(0, 600_000, 350)),
    settleMs: v(i(0, 600_000, 40)),
    page: v(i(1, 10_000, 100)),
    maxPages: v(i(1, 1_000_000, 1_000)),
    fetchLimit: v(i(0, 100_000, 64)),
    deliverLimit: v(i(1, 10_000, 100)),
    deliverBytes: v(i(1, 1_073_741_824, 512 * 1024)),
    live: v(b(true)),
    liveJitterMs: v(i(0, 60_000, 0)),
    liveQuietMs: v(i(100, 3_600_000, 45_000)),
    liveCarry: v(b(true)),
    liveRetryMs: v(i(1, 600_000, 15)),
    liveRetryMaxMs: v(i(1, 3_600_000, 45)),
    liveSpreadMs: v(i(0, 600_000, 0)),
    hiddenGraceMs: v(i(0, 600_000, 0)),
    keepSorted: v(i(0, 100_000_000, 200_000)),
    city: s(""),
    bootKickMs: i(0, 60_000, 0),
  });
}

class FakeDocument {
  visibilityState: "visible" | "hidden" = "visible";
  private readonly listeners = new Map<string, Set<() => void>>();

  addEventListener(type: string, fn: () => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: () => void): void {
    this.listeners.get(type)?.delete(fn);
  }

  emit(type: string): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn();
  }
}

type ChaosStep =
  | {
      readonly tag: "AliceWriteSelfOrSealed";
      readonly device: "phone" | "laptop";
      readonly switchPhoneTo: "none" | "A" | "B";
      readonly op: "table-put" | "table-remove" | "sealed-write" | "rotate-vault";
      readonly key: string;
      readonly slot: (typeof SEALED_SLOTS)[number];
      readonly val: string;
    }
  | {
      readonly tag: "AliceWriteNote";
      readonly device: "phone" | "laptop";
      readonly switchPhoneTo: "none" | "A" | "B";
      readonly op: "write" | "remove";
      readonly text: string;
      readonly pickIdx: number;
    }
  | {
      readonly tag: "PeerWriteCardOrPost";
      readonly actor: "alice-phone" | "alice-laptop" | "bob";
      readonly kind: "card" | "handle" | "post" | "portable";
      readonly key: string;
      readonly text: string;
    }
  | {
      readonly tag: "WriteAndRangeReadLargeBlob";
      readonly writer: "alice" | "bob";
      readonly seedByte: number;
    }
  | {
      readonly tag: "InjectHost502Burst";
      readonly city: "A" | "B";
      readonly burst: number;
    }
  | {
      readonly tag: "InjectCaptiveHtml";
      readonly mode: "captive-html" | "drop-sse";
      readonly city: "A" | "B";
      readonly count: number;
    }
  | {
      readonly tag: "TogglePageHidden";
      readonly stayHidden: boolean;
    }
  | {
      readonly tag: "ToggleDirectoryOffline";
      readonly mode: "offline-exchange" | "bob-append-zu3";
      readonly keepOffline: boolean;
    }
  | {
      readonly tag: "CloseOrKillCityA";
      readonly mode: "close-card" | "failover-and-kill";
    };

interface ChaosSeedPlan {
  readonly laptopKeyMode: "shared-handover" | "distinct-zu2";
  readonly steps: readonly ChaosStep[];
}

interface FaultCounters {
  host502Burst: number;
  host502ResponsesServed: number;
  captiveHtmlBursts: number;
  captiveHtmlResponsesServed: number;
  sseDrops: number;
  pageHiddenToggles: number;
  directoryOfflineExchanges: number;
  bobKeyAppends: number;
  cityAClosedCards: number;
  cityAKills: number;
  largeBlobsWritten: number;
  vaultRotations: number;
  phoneShownSwitches: number;
}

interface SeedFailureRecord {
  readonly seedIndex: number;
  readonly seed: number;
  readonly laptopKeyMode: string;
  readonly stepsExecuted: number;
  readonly stepSummary: readonly string[];
  readonly error: string;
  readonly location?: string;
  readonly diagnostics?: Record<string, unknown>;
}

const chaosStepArb: fc.Arbitrary<ChaosStep> = fc.oneof(
  {
    weight: 3,
    arbitrary: fc.record({
      tag: fc.constant("AliceWriteSelfOrSealed" as const),
      device: fc.constantFrom("phone" as const, "laptop" as const),
      switchPhoneTo: fc.constantFrom("none" as const, "A" as const, "B" as const),
      op: fc.constantFrom(
        "table-put" as const,
        "table-put" as const,
        "table-remove" as const,
        "sealed-write" as const,
        "rotate-vault" as const,
      ),
      key: fc.constantFrom("row-1", "row-2", "row-3", "row-4"),
      slot: fc.constantFrom(...SEALED_SLOTS),
      val: fc.constantFrom("alpha", "bravo", "charlie", "delta", "echo"),
    }),
  },
  {
    weight: 3,
    arbitrary: fc.record({
      tag: fc.constant("AliceWriteNote" as const),
      device: fc.constantFrom("phone" as const, "laptop" as const),
      switchPhoneTo: fc.constantFrom("none" as const, "A" as const, "B" as const),
      op: fc.constantFrom("write" as const, "write" as const, "remove" as const),
      text: fc.constantFrom("note-one", "note-two", "note-three", "note-four"),
      pickIdx: fc.integer({ min: 0, max: 7 }),
    }),
  },
  {
    weight: 3,
    arbitrary: fc.record({
      tag: fc.constant("PeerWriteCardOrPost" as const),
      actor: fc.constantFrom("alice-phone" as const, "alice-laptop" as const, "bob" as const),
      kind: fc.constantFrom("card" as const, "handle" as const, "post" as const, "portable" as const),
      key: fc.constantFrom("k1", "k2", "k3"),
      text: fc.constantFrom("hello-city", "nomad-update", "tea-gathering", "sunset-plaza"),
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      tag: fc.constant("WriteAndRangeReadLargeBlob" as const),
      writer: fc.constantFrom("alice" as const, "bob" as const),
      seedByte: fc.integer({ min: 1, max: 250 }),
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      tag: fc.constant("InjectHost502Burst" as const),
      city: fc.constantFrom("A" as const, "B" as const),
      burst: fc.integer({ min: 3, max: 7 }),
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      tag: fc.constant("InjectCaptiveHtml" as const),
      mode: fc.constantFrom("captive-html" as const, "drop-sse" as const),
      city: fc.constantFrom("A" as const, "B" as const),
      count: fc.integer({ min: 2, max: 5 }),
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      tag: fc.constant("TogglePageHidden" as const),
      stayHidden: fc.boolean(),
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      tag: fc.constant("ToggleDirectoryOffline" as const),
      mode: fc.constantFrom("offline-exchange" as const, "bob-append-zu3" as const),
      keepOffline: fc.boolean(),
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      tag: fc.constant("CloseOrKillCityA" as const),
      mode: fc.constantFrom("close-card" as const, "failover-and-kill" as const),
    }),
  },
);

const chaosPlanArb: fc.Arbitrary<ChaosSeedPlan> = fc.record({
  laptopKeyMode: fc.constantFrom("shared-handover" as const, "distinct-zu2" as const),
  steps: fc.array(chaosStepArb, { minLength: 26, maxLength: 34 }),
});

function deterministicLargeBlob(seedByte: number, stepSeq: number): Uint8Array {
  const out = new Uint8Array(LARGE_BLOB_BYTES);
  let x = ((seedByte & 0xff) * 131 + stepSeq * 17 + 7) >>> 0;
  for (let idx = 0; idx < out.length; idx++) {
    x = (x * 1664525 + 1013904223) >>> 0;
    out[idx] = (x >>> 16) & 0xff;
  }
  return out;
}

function summarizeStep(step: ChaosStep): string {
  switch (step.tag) {
    case "AliceWriteSelfOrSealed":
      return `${step.tag}(${step.device},sw=${step.switchPhoneTo},${step.op},${step.key}/${step.slot})`;
    case "AliceWriteNote":
      return `${step.tag}(${step.device},sw=${step.switchPhoneTo},${step.op},${step.text})`;
    case "PeerWriteCardOrPost":
      return `${step.tag}(${step.actor},${step.kind},${step.key})`;
    case "WriteAndRangeReadLargeBlob":
      return `${step.tag}(${step.writer},byte=${step.seedByte})`;
    case "InjectHost502Burst":
      return `${step.tag}(city=${step.city},n=${step.burst})`;
    case "InjectCaptiveHtml":
      return `${step.tag}(${step.mode},city=${step.city},n=${step.count})`;
    case "TogglePageHidden":
      return `${step.tag}(stay=${step.stayHidden})`;
    case "ToggleDirectoryOffline":
      return `${step.tag}(${step.mode},keepOff=${step.keepOffline})`;
    case "CloseOrKillCityA":
      return `${step.tag}(${step.mode})`;
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
});

interface BootedChaosDevice {
  readonly name: string;
  readonly booted: Awaited<ReturnType<typeof boot>>;
  readonly ctx: Context;
  readonly appCtx: Context;
  readonly fileDb: ReturnType<typeof openFileDb>;
  readonly notes: (NotesModel & { stop(): void }) | undefined;
  readonly unsubNotes: (() => void) | undefined;
  dispose(): Promise<void>;
}

async function executeChaosPlan(
  plan: ChaosSeedPlan,
  counters: FaultCounters,
  progress: { stepsExecuted: number; currentStep?: string; diagnostics?: Record<string, unknown> },
): Promise<void> {
  const cleanups: (() => Promise<void> | void)[] = [];
  const unhandledErrors: string[] = [];
  const onUnhandledRejection = (reason: unknown): void => {
    unhandledErrors.push(`unhandledRejection: ${reason instanceof Error ? `${reason.name}: ${reason.message}` : String(reason)}`);
  };
  const onUncaughtException = (err: Error): void => {
    unhandledErrors.push(`uncaughtException: ${err.name}: ${err.message}`);
  };
  process.on("unhandledRejection", onUnhandledRejection);
  process.on("uncaughtException", onUncaughtException);
  cleanups.push(() => {
    process.off("unhandledRejection", onUnhandledRejection);
    process.off("uncaughtException", onUncaughtException);
  });

  const fakeDoc = new FakeDocument();
  const globalListeners = new Map<string, Set<() => void>>();
  const addGlobalListener = (type: string, fn: () => void): void => {
    let set = globalListeners.get(type);
    if (!set) {
      set = new Set();
      globalListeners.set(type, set);
    }
    set.add(fn);
  };
  const removeGlobalListener = (type: string, fn: () => void): void => {
    globalListeners.get(type)?.delete(fn);
  };
  const emitGlobal = (type: string): void => {
    for (const fn of [...(globalListeners.get(type) ?? [])]) fn();
  };

  const phoneIdb = new FakeIndexedDb();
  vi.stubGlobal("localStorage", undefined);
  vi.stubGlobal("indexedDB", phoneIdb);
  vi.stubGlobal("IDBKeyRange", FakeKeyRange);
  vi.stubGlobal("document", fakeDoc);
  vi.stubGlobal("addEventListener", addGlobalListener);
  vi.stubGlobal("removeEventListener", removeGlobalListener);

  const phoneOpfs = await opfsWorld();
  const laptopOpfs = await opfsWorld();
  const bobOpfs = await opfsWorld();
  cleanups.push(() => {
    phoneOpfs.dispose();
    laptopOpfs.dispose();
    bobOpfs.dispose();
  });

  const baseNow = Date.now() - 120_000;
  const directory = new MemoryDirectory(() => baseNow - 3_600_000);

  const cityASigner = secretKeySigner(randomSecretKey());
  const cityARot = rotationKey("p256", randomRotationSecret("p256"));
  const cityAGen = await createGenesis({
    rotation: cityARot,
    zuKeys: [cityASigner.pub],
    services: { pol: { type: "city", endpoint: ORIGIN_A } },
  });
  expect(directory.submit(cityAGen.did, cityAGen.op)).toBeUndefined();
  const CITY_A = cityAGen.did;

  const cityBSigner = secretKeySigner(randomSecretKey());
  const cityBRot = rotationKey("p256", randomRotationSecret("p256"));
  const cityBGen = await createGenesis({
    rotation: cityBRot,
    zuKeys: [cityBSigner.pub],
    services: { pol: { type: "city", endpoint: ORIGIN_B } },
  });
  expect(directory.submit(cityBGen.did, cityBGen.op)).toBeUndefined();
  const CITY_B = cityBGen.did;

  const aliceSecret1 = randomSecretKey();
  const aliceSigner1 = secretKeySigner(aliceSecret1);
  const aliceRotSecret = randomRotationSecret("p256");
  const aliceRot = rotationKey("p256", aliceRotSecret);
  const aliceGen = await createGenesis({
    rotation: aliceRot,
    zuKeys: [aliceSigner1.pub],
  });
  expect(directory.submit(aliceGen.did, aliceGen.op)).toBeUndefined();
  const ALICE = aliceGen.did;
  const aliceVault = await deriveInitialVault(ALICE, aliceRotSecret);
  const aliceRecoveryAge = deriveRecoveryAgeIdentity(ALICE, aliceRotSecret);

  let aliceLatestOp = aliceGen.op;
  const alicePubs = [aliceSigner1.pub];
  const aliceSecret2 = randomSecretKey();
  const aliceSigner2 = secretKeySigner(aliceSecret2);
  if (plan.laptopKeyMode === "distinct-zu2") {
    alicePubs.push(aliceSigner2.pub);
    aliceLatestOp = await updateOperation(aliceLatestOp, { zuKeys: [...alicePubs] }, aliceRot);
    expect(directory.submit(ALICE, aliceLatestOp)).toBeUndefined();
  }

  const bobSecret1 = randomSecretKey();
  const bobSigner1 = secretKeySigner(bobSecret1);
  const bobRotSecret = randomRotationSecret("p256");
  const bobRot = rotationKey("p256", bobRotSecret);
  const bobGen = await createGenesis({
    rotation: bobRot,
    zuKeys: [bobSigner1.pub],
  });
  expect(directory.submit(bobGen.did, bobGen.op)).toBeUndefined();
  const BOB = bobGen.did;
  let bobLatestOp = bobGen.op;
  const bobPubs = [bobSigner1.pub];

  const dirA = mkdtempSync(join(tmpdir(), "pol-chaos-a-"));
  const dirB = mkdtempSync(join(tmpdir(), "pol-chaos-b-"));
  const storageA = new Storage(dirA);
  const storageB = new Storage(dirB);
  cleanups.push(() => {
    storageA.close();
    storageB.close();
    rmSync(dirA, { recursive: true, force: true });
    rmSync(dirB, { recursive: true, force: true });
  });

  let dirOnline = true;
  let cityAKilled = false;
  let cityAClosedAt: number | undefined;
  const burst502 = { A: 0, B: 0 };
  const captiveHtml = { A: 0, B: 0 };
  const sseStreamsA = new Set<TransformStreamDefaultController<Uint8Array>>();
  const sseStreamsB = new Set<TransformStreamDefaultController<Uint8Array>>();

  const directoryFetch: typeof fetch = async (input, init) => {
    const req = input instanceof Request ? input : new Request(String(input), init);
    if (!dirOnline) throw new TypeError("PLC directory unreachable");
    return directory.handler(req);
  };

  const hostResolverA = new DidResolver({
    directory: DIR_URL,
    dev: true,
    fetch: directoryFetch,
    refreshMs: 0,
    retryMs: 50,
    ttlMs: 5,
    maxStaleMs: 86_400_000,
    maxStaleAuthMs: 86_400_000,
    timeoutMs: 300,
  });
  const hostResolverB = new DidResolver({
    directory: DIR_URL,
    dev: true,
    fetch: directoryFetch,
    refreshMs: 0,
    retryMs: 50,
    ttlMs: 5,
    maxStaleMs: 86_400_000,
    maxStaleAuthMs: 86_400_000,
    timeoutMs: 300,
  });

  const makePolCityEndpoint = (cityDid: string, cityStorage: Storage, defaultName: string) => ({
    path: "pol-city",
    methods: ["GET"] as const,
    async handle() {
      const ans = hostQuery(cityStorage, { by: cityDid, to: cityDid, type: CITY_CARD_TYPE, key: CITY_CARD_KEY });
      const top = ans.recs[0];
      const blocks = isValueMap(ans.blocks) ? ans.blocks : undefined;
      const rawBody = top && top.body !== null ? blocks?.[top.body.toString()] : undefined;
      const card = cardOf(rawBody as never);
      const payload = {
        did: cityDid,
        name: card?.name ?? defaultName,
        listed: card?.listed !== false,
        ...(card?.closed !== undefined ? { closed: card.closed } : {}),
      };
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "content-type": "application/json", ...CORS },
      });
    },
  });

  const diffSetsA = new DiffSets(storageA, 100_000);
  const hostA = createHandler(
    {
      storage: storageA,
      keys: {
        isKeyOf: (by, pub, at) => hostResolverA.isKeyOf(by, pub, at),
        isCurrentKey: (by, pub) => hostResolverA.isCurrentKey(by, pub),
      },
      live: new LiveBus(),
      liveHeartbeatMs: 60,
      diffSets: diffSetsA,
      dev: true,
    },
    [...endpoints, makePolCityEndpoint(CITY_A, storageA, "City A")],
  );

  const hostB = createHandler(
    {
      storage: storageB,
      keys: {
        isKeyOf: (by, pub, at) => hostResolverB.isKeyOf(by, pub, at),
        isCurrentKey: (by, pub) => hostResolverB.isCurrentKey(by, pub),
      },
      live: new LiveBus(),
      liveHeartbeatMs: 60,
      diffSets: new DiffSets(storageB, 100_000),
      dev: true,
    },
    [...endpoints, makePolCityEndpoint(CITY_B, storageB, "City B")],
  );

  const dropSseFor = (city: "A" | "B"): number => {
    const pool = city === "A" ? sseStreamsA : sseStreamsB;
    let dropped = 0;
    for (const ctrl of [...pool]) {
      pool.delete(ctrl);
      dropped += 1;
      try {
        ctrl.error(new TypeError("SSE stream dropped mid-flight"));
      } catch {}
    }
    return dropped;
  };

  const wrapHostResponse = async (city: "A" | "B", req: Request, handler: (r: Request) => Promise<Response>): Promise<Response> => {
    if (city === "A" && cityAKilled) {
      throw new TypeError("City A permanently down");
    }
    if (burst502[city] > 0) {
      burst502[city] -= 1;
      counters.host502ResponsesServed += 1;
      return new Response("Bad Gateway", { status: 502, statusText: "Bad Gateway" });
    }
    if (captiveHtml[city] > 0) {
      captiveHtml[city] -= 1;
      counters.captiveHtmlResponsesServed += 1;
      return new Response("<html><body>Hotel Captive Portal</body></html>", {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }
    const res = await handler(req);
    const url = new URL(req.url);
    if (url.pathname === "/.well-known/zu-live" && res.ok && res.body) {
      const pool = city === "A" ? sseStreamsA : sseStreamsB;
      let capturedCtrl: TransformStreamDefaultController<Uint8Array> | undefined;
      const proxy = new TransformStream<Uint8Array, Uint8Array>({
        start(controller) {
          capturedCtrl = controller;
          pool.add(controller);
        },
        transform(chunk, controller) {
          controller.enqueue(chunk);
        },
        flush() {
          if (capturedCtrl) pool.delete(capturedCtrl);
        },
      });
      req.signal.addEventListener(
        "abort",
        () => {
          if (capturedCtrl) pool.delete(capturedCtrl);
        },
        { once: true },
      );
      return new Response(res.body.pipeThrough(proxy), { status: res.status, headers: res.headers });
    }
    return res;
  };

  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(String(input), init);
    const url = new URL(req.url);
    if (url.origin === DIR_URL) return directoryFetch(req);
    if (url.origin === ORIGIN_A) return wrapHostResponse("A", req, hostA);
    if (url.origin === ORIGIN_B) return wrapHostResponse("B", req, hostB);
    throw new LinkError("offline", 0, `unknown origin ${url.origin}`);
  });

  const bootChaosDevice = async (opts: {
    readonly name: string;
    readonly homeCity: string;
    readonly currentCity: string;
    readonly anchor: string;
    readonly keepRecords: "indexeddb" | "memory";
    readonly opfs: Awaited<ReturnType<typeof opfsWorld>>;
    readonly attachNotes: boolean;
  }): Promise<BootedChaosDevice> => {
    let appCtx: Context | undefined;
    const origin = opts.currentCity === CITY_A ? ORIGIN_A : ORIGIN_B;
    const fileDbName = `files-${opts.name}`;
    const fileDb = openFileDb("opfs", fileDbName, { opfs: opts.opfs.auxEnv() });
    const profile: Profile = {
      name: opts.name,
      kind: "device",
      layers: [
        {
          source: "chaos",
          patches: [
            { op: "insert", row: { id: "keys", name: "@pol/device/keys", config: { sensitive: [] } } },
            {
              op: "insert",
              row: {
                id: "link",
                name: "@pol/device/link",
                config: { origin, deadlineMs: 600, downAfterMs: 60, retryBaseMs: 12, retryMaxMs: 40 },
              },
            },
            {
              op: "insert",
              row: {
                id: "store",
                name: "@pol/device/store",
                config: {
                  directory: DIR_URL,
                  dev: true,
                  keep: opts.keepRecords,
                  name: `records-${opts.name}`,
                  did: { ttlMs: 5, maxStaleMs: 86_400_000, maxStaleAuthMs: 86_400_000, timeoutMs: 300 },
                },
              },
            },
            {
              op: "insert",
              row: {
                id: "files",
                name: "@pol/device/files",
                config: { keep: "opfs", name: fileDbName, tickMs: 25, recheckMs: 35, uploadMs: 1_500 },
              },
            },
            { op: "insert", row: { id: "projections", name: "@pol/device/projections", config: { settleMs: 0 } } },
            {
              op: "insert",
              row: {
                id: "sync",
                name: "@pol/device/sync",
                config: {
                  city: opts.currentCity,
                  firstReadMs: 350,
                  settleMs: 40,
                  live: true,
                  liveJitterMs: 0,
                  liveSpreadMs: 0,
                  hiddenGraceMs: 0,
                  liveRetryMs: 15,
                  liveRetryMaxMs: 45,
                },
              },
            },
            {
              op: "insert",
              row: { id: "city", name: "@pol/device/city", config: { city: opts.currentCity, label: "Active City" } },
            },
            {
              op: "insert",
              row: {
                id: "places",
                name: "@pol/places",
                config: {
                  home: opts.homeCity,
                  current: opts.currentCity,
                  anchor: opts.anchor,
                  key: "",
                  directory: `${DIR_URL}/`,
                  background: true,
                  findMs: 0,
                  lostMs: 40,
                  dev: true,
                },
              },
            },
            {
              op: "insert",
              row: {
                id: "pod",
                name: "@pol/pod",
                config: { anchor: opts.anchor },
                intercept: { keys: { types: [SEALED_TYPE] }, files: { write: ["application/octet-stream"] } },
              },
            },
            { op: "insert", row: { id: "names", name: "@pol/names" } },
            {
              op: "insert",
              row: {
                id: "chaos-app",
                name: "test/chaos-app",
                intercept: {
                  keys: { types: [SEALED_TYPE, NOTE_TYPE, CARD_TYPE, HANDLE_TYPE, POST_TYPE, PORTABLE_TYPE] },
                  data: { read: [SELF_TABLE_SPEC.type], write: [SELF_TABLE_SPEC.type] },
                  files: { write: ["application/octet-stream", "image/*"] },
                },
              },
            },
          ],
        },
      ],
    };

    class BoundFileService extends FileService {
      constructor(c: Context, cfg: ConstructorParameters<typeof FileService>[1]) {
        c.on("files/db", () => fileDb);
        super(c, cfg);
      }
    }

    const booted = await boot(profile, [], {
      modules: {
        ...deviceModules,
        "@pol/device/files": async () => BoundFileService,
        "@pol/device/link": async () => FastLinkService,
        "@pol/device/sync": async () => FastSyncService,
        "@pol/places": async () => PlacesService,
        "@pol/pod": async () => PodService,
        "@pol/names": async () => NameService,
        "test/chaos-app": async () => ({
          name: "chaos-app",
          inject: ["store", "pod", "files"],
          apply(c: Context) {
            appCtx = c;
          },
        }),
      },
    });
    await booted.ctx.files.ready();

    let notes: (NotesModel & { stop(): void }) | undefined;
    let unsubNotes: (() => void) | undefined;
    if (opts.attachNotes) {
      notes = notesModel({
        store: (appCtx as Context).store,
        projections: booted.ctx.projections,
        onIdentity: (fn) => booted.ctx.on("keys/loaded", fn),
        city: () => booted.ctx.pod.activeCity(),
        who: () => booted.ctx.keys.did(),
      });
      unsubNotes = notes.sources.notes.subscribe(() => undefined);
    }

    let disposed = false;
    return {
      name: opts.name,
      booted,
      ctx: booted.ctx,
      appCtx: appCtx as Context,
      fileDb,
      notes,
      unsubNotes,
      async dispose() {
        if (disposed) return;
        disposed = true;
        unsubNotes?.();
        notes?.stop();
        await booted.dispose();
        await fileDb.closeAsync();
      },
    };
  };

  let phoneShownCity = CITY_A;
  let phone!: BootedChaosDevice;
  let laptop!: BootedChaosDevice;
  let bob!: BootedChaosDevice;
  const expectedBlobs: {
    readonly cid: string;
    readonly bytes: Uint8Array;
    readonly writer: "alice" | "bob";
  }[] = [];

  try {
    const phoneCurrentSecret = aliceSecret1;
    phone = await bootChaosDevice({
      name: "alice-phone",
      homeCity: CITY_A,
      currentCity: CITY_A,
      anchor: CITY_A,
      keepRecords: "indexeddb",
      opfs: phoneOpfs,
      attachNotes: true,
    });
    phone.ctx.places.note(CITY_A, { standing: "resident", host: ORIGIN_A });
    phone.ctx.places.add({ did: CITY_B, standing: "resident", host: ORIGIN_B });
    phone.ctx.keys.load(identityOf(ALICE, phoneCurrentSecret, aliceVault));
    await phone.ctx.pod.syncKeychain();

    laptop = await bootChaosDevice({
      name: "alice-laptop",
      homeCity: CITY_B,
      currentCity: CITY_B,
      anchor: CITY_A,
      keepRecords: "memory",
      opfs: laptopOpfs,
      attachNotes: true,
    });
    laptop.ctx.places.add({ did: CITY_A, standing: "resident", host: ORIGIN_A });
    laptop.ctx.places.note(CITY_B, { standing: "resident", host: ORIGIN_B });
    if (plan.laptopKeyMode === "shared-handover") {
      laptop.ctx.keys.load(identityOf(ALICE, aliceSecret1, aliceVault));
    } else {
      laptop.ctx.keys.load(identityOf(ALICE, aliceSecret2, undefined, aliceRecoveryAge));
    }

    let bobCurrentSecret = bobSecret1;
    bob = await bootChaosDevice({
      name: "bob-phone",
      homeCity: CITY_B,
      currentCity: CITY_B,
      anchor: CITY_B,
      keepRecords: "memory",
      opfs: bobOpfs,
      attachNotes: false,
    });
    bob.ctx.places.note(CITY_B, { standing: "resident", host: ORIGIN_B });
    bob.ctx.keys.load(identityOf(BOB, bobCurrentSecret));

    cleanups.push(async () => {
      await phone.dispose();
      await laptop.dispose();
      await bob.dispose();
    });

    await vi.waitFor(
      () => {
        expect(phone.ctx.places.syncOf(CITY_B)).toBeDefined();
        expect(laptop.ctx.places.syncOf(CITY_A)).toBeDefined();
      },
      { timeout: 3_000 },
    );

    if (plan.laptopKeyMode === "distinct-zu2") {
      await phone.ctx.places.syncOf(CITY_A)?.flushOutbox({ timeoutMs: 2_000 });
      await laptop.ctx.pod.syncKeychain();
      await vi.waitFor(
        () => {
          expect(laptop.ctx.keys.seals()).toBe(true);
        },
        { timeout: 3_000 },
      );
    }

    await Promise.all([
      hostResolverA.identity(ALICE),
      hostResolverA.identity(BOB),
      hostResolverA.identity(CITY_A),
      hostResolverB.identity(ALICE),
      hostResolverB.identity(BOB),
      hostResolverB.identity(CITY_B),
      phone.ctx.store.resolver.identity(ALICE),
      phone.ctx.store.resolver.identity(BOB),
      phone.ctx.store.resolver.identity(CITY_A),
      phone.ctx.store.resolver.identity(CITY_B),
      laptop.ctx.store.resolver.identity(ALICE),
      laptop.ctx.store.resolver.identity(BOB),
      laptop.ctx.store.resolver.identity(CITY_A),
      laptop.ctx.store.resolver.identity(CITY_B),
      bob.ctx.store.resolver.identity(ALICE),
      bob.ctx.store.resolver.identity(BOB),
      bob.ctx.store.resolver.identity(CITY_B),
    ]);

    const switchPhoneShown = async (nextCity: string): Promise<void> => {
      if (phoneShownCity === nextCity) return;
      if (nextCity === CITY_A && (cityAKilled || cityAClosedAt !== undefined)) return;
      const savedRing = phone.ctx.keys.vaultKeyring();
      const savedVault = savedRing ? await deriveInitialVault(ALICE, aliceRotSecret) : aliceVault;
      const savedAnchor = phone.ctx.pod.anchor() || CITY_A;
      const homeCity = cityAKilled ? CITY_B : CITY_A;
      await phone.dispose();
      phoneShownCity = nextCity;
      counters.phoneShownSwitches += 1;
      phone = await bootChaosDevice({
        name: "alice-phone",
        homeCity,
        currentCity: nextCity,
        anchor: savedAnchor,
        keepRecords: "indexeddb",
        opfs: phoneOpfs,
        attachNotes: true,
      });
      if (!cityAKilled) {
        phone.ctx.places.add({
          did: CITY_A,
          standing: "resident",
          host: ORIGIN_A,
          ...(cityAClosedAt === undefined ? {} : { closed: cityAClosedAt }),
        });
      }
      phone.ctx.places.add({ did: CITY_B, standing: "resident", host: ORIGIN_B });
      phone.ctx.keys.load(identityOf(ALICE, phoneCurrentSecret, savedVault));
      if (savedRing && savedRing.currentKv > 1) {
        phone.ctx.keys.adoptKeyring(savedRing);
      }
      if (phone.notes) await unwrapOutcome(phone.notes.commands.list.run({}));
    };

    const allDeviceSyncs = (): SyncService[] => {
      const out = new Set<SyncService>();
      for (const dev of [phone, laptop, bob]) {
        out.add(dev.ctx.sync);
        const sA = dev.ctx.places.syncOf(CITY_A);
        const sB = dev.ctx.places.syncOf(CITY_B);
        if (sA) out.add(sA);
        if (sB) out.add(sB);
      }
      return [...out];
    };

    const assertHiddenStreamsZero = (): void => {
      if (fakeDoc.visibilityState !== "hidden") return;
      for (const sync of allDeviceSyncs()) {
        expect(sync.inspect().openStreams).toBe(0);
      }
    };

    const touchedSealedSlots = new Set<(typeof SEALED_SLOTS)[number]>();
    let aliceCardWrittenInB = false;
    let bobCardWrittenInB = false;
    let aliceHandleWrittenInB = false;
    let bobHandleWrittenInB = false;
    let cityAClosedOrKilled = false;
    let stepsExecuted = 0;

    for (const [idx, step] of plan.steps.entries()) {
      progress.stepsExecuted += 1;
      progress.currentStep = `#${idx + 1} ${summarizeStep(step)}`;
      stepsExecuted += 1;
      const tagSeq = idx + 1;

      switch (step.tag) {
        case "AliceWriteSelfOrSealed": {
          if (step.switchPhoneTo === "A") await switchPhoneShown(CITY_A);
          else if (step.switchPhoneTo === "B") await switchPhoneShown(CITY_B);
          const target = step.device === "phone" ? phone : laptop;
          if (step.op === "table-put") {
            await target.appCtx.pod.put(SELF_TABLE_SPEC, {
              key: step.key,
              body: { val: `${step.val}-${tagSeq}`, step: tagSeq },
            });
          } else if (step.op === "table-remove") {
            await target.appCtx.pod.remove(SELF_TABLE_SPEC, { key: step.key });
          } else if (step.op === "sealed-write") {
            touchedSealedSlots.add(step.slot);
            await target.appCtx.store.sealed(step.slot).write({
              val: `${step.val}-${tagSeq}`,
              step: tagSeq,
            });
          } else if (plan.laptopKeyMode === "distinct-zu2" && target.ctx.keys.seals()) {
            await target.ctx.pod.rotateVault();
            counters.vaultRotations += 1;
          } else {
            touchedSealedSlots.add(step.slot);
            await target.appCtx.store.sealed(step.slot).write({
              val: `${step.val}-${tagSeq}`,
              step: tagSeq,
            });
          }
          break;
        }

        case "AliceWriteNote": {
          if (step.switchPhoneTo === "A") await switchPhoneShown(CITY_A);
          else if (step.switchPhoneTo === "B") await switchPhoneShown(CITY_B);
          if (phoneShownCity === CITY_A && (cityAKilled || cityAClosedAt !== undefined)) {
            await switchPhoneShown(CITY_B);
          }
          const target = step.device === "phone" ? phone : laptop;
          const model = target.notes!;
          if (step.op === "write") {
            await unwrapOutcome(model.commands.write.run({ text: `${step.text}-${tagSeq}` }));
          } else {
            const { notes: current } = await unwrapOutcome(model.commands.list.run({}));
            if (current.length > 0) {
              const victim = current[step.pickIdx % current.length];
              if (victim) await unwrapOutcome(model.commands.remove.run({ key: victim.key }));
            } else {
              await unwrapOutcome(model.commands.write.run({ text: `${step.text}-${tagSeq}` }));
            }
          }
          break;
        }

        case "PeerWriteCardOrPost": {
          if (step.actor === "alice-phone" && phoneShownCity !== CITY_B) {
            await switchPhoneShown(CITY_B);
          }
          const writer = step.actor === "bob" ? bob : step.actor === "alice-phone" ? phone : laptop;
          const isBob = step.actor === "bob";
          if (step.kind === "card") {
            const displayName = isBob ? `Bob-${tagSeq}` : `Alice-${tagSeq}`;
            await writer.appCtx.store.write({
              type: CARD_TYPE,
              key: "card",
              to: CITY_B,
              body: {
                name: displayName,
                bio: `${step.text}-${tagSeq}`,
                links: [],
                avatar: { style: "notionists", seed: `${isBob ? "Bob" : "Alice"}${tagSeq}` },
              },
            });
            if (isBob) bobCardWrittenInB = true;
            else aliceCardWrittenInB = true;
          } else if (step.kind === "handle") {
            const handle = isBob ? `bobhandle${(tagSeq % 3) + 1}` : `alicehandle${(tagSeq % 3) + 1}`;
            await writer.appCtx.store.write({
              type: HANDLE_TYPE,
              key: handle,
              to: CITY_B,
              body: {},
            });
            if (isBob) bobHandleWrittenInB = true;
            else aliceHandleWrittenInB = true;
          } else if (step.kind === "post") {
            await writer.appCtx.store.write({
              type: POST_TYPE,
              key: `post-${step.key}`,
              to: CITY_B,
              body: { text: `${step.text}-${tagSeq}` },
            });
          } else {
            await writer.appCtx.store.write({
              type: PORTABLE_TYPE,
              key: `port-${step.key}`,
              body: { title: `${step.text}-${tagSeq}`, step: tagSeq },
            });
          }
          break;
        }

        case "WriteAndRangeReadLargeBlob": {
          const writerDev = step.writer === "bob" ? bob : laptop;
          const peerDev = step.writer === "bob" ? laptop : bob;
          const payload = deterministicLargeBlob(step.seedByte, tagSeq);
          const kept = await writerDev.appCtx.files.put(payload, "application/octet-stream");
          const writerOpfs = step.writer === "bob" ? bobOpfs : laptopOpfs;
          const writerDbName = `files-${writerDev.name}`;
          expect(writerOpfs.auxBlobFiles(writerDbName).get(kept.cid)?.byteLength).toBe(LARGE_BLOB_BYTES);

          await writerDev.appCtx.store.write({
            type: POST_TYPE,
            key: `blob-post-${tagSeq}`,
            to: CITY_B,
            body: {
              text: `blob-${tagSeq}`,
              file: kept.ref,
            },
          });
          expectedBlobs.push({ cid: kept.cid, bytes: payload, writer: step.writer });
          counters.largeBlobsWritten += 1;

          if (burst502.B === 0 && captiveHtml.B === 0 && fakeDoc.visibilityState === "visible") {
            const readNow = await peerDev.appCtx.files.read(kept.cid).catch(() => undefined);
            if (readNow) {
              expect(equalBytes(readNow, payload)).toBe(true);
              const rangeRes = await fetch(`${ORIGIN_B}/.well-known/rasl/${kept.cid}`, {
                headers: { range: `bytes=${RANGE_START}-${RANGE_END}` },
              }).catch(() => undefined);
              if (rangeRes && rangeRes.status === 206) {
                const slice = new Uint8Array(await rangeRes.arrayBuffer());
                expect(slice.byteLength).toBe(RANGE_END - RANGE_START + 1);
                expect(equalBytes(slice, payload.subarray(RANGE_START, RANGE_END + 1))).toBe(true);
              }
            }
          }
          break;
        }

        case "InjectHost502Burst": {
          if (step.city === "A" && cityAKilled) {
            burst502.B = Math.max(burst502.B, step.burst);
            dropSseFor("B");
            counters.host502Burst += 1;
            const t0 = performance.now();
            await bob.appCtx.store.write({
              type: POST_TYPE,
              key: `fast-b-${tagSeq}`,
              to: CITY_B,
              body: { text: `under-502-${tagSeq}` },
            });
            expect(performance.now() - t0).toBeLessThan(800);
          } else if (step.city === "A") {
            burst502.A = Math.max(burst502.A, step.burst);
            dropSseFor("A");
            counters.host502Burst += 1;
            touchedSealedSlots.add("prefs");
            const t0 = performance.now();
            await phone.appCtx.store.sealed("prefs").write({ fastUnder502: tagSeq });
            expect(performance.now() - t0).toBeLessThan(800);
          } else {
            burst502.B = Math.max(burst502.B, step.burst);
            dropSseFor("B");
            counters.host502Burst += 1;
            const t0 = performance.now();
            await bob.appCtx.store.write({
              type: POST_TYPE,
              key: `fast-b-${tagSeq}`,
              to: CITY_B,
              body: { text: `under-502-${tagSeq}` },
            });
            expect(performance.now() - t0).toBeLessThan(800);
          }
          break;
        }

        case "InjectCaptiveHtml": {
          const targetCity = step.city === "A" && cityAKilled ? "B" : step.city;
          if (step.mode === "captive-html") {
            captiveHtml[targetCity] = Math.max(captiveHtml[targetCity], step.count);
            counters.captiveHtmlBursts += 1;
          } else {
            dropSseFor(targetCity);
            counters.sseDrops += 1;
            await bob.appCtx.store.write({
              type: POST_TYPE,
              key: `after-sse-drop-${tagSeq}`,
              to: CITY_B,
              body: { text: `sse-drop-${tagSeq}` },
            });
          }
          break;
        }

        case "TogglePageHidden": {
          counters.pageHiddenToggles += 1;
          if (fakeDoc.visibilityState === "visible") {
            fakeDoc.visibilityState = "hidden";
            fakeDoc.emit("visibilitychange");
            emitGlobal("visibilitychange");
            assertHiddenStreamsZero();

            await bob.appCtx.store.write({
              type: POST_TYPE,
              key: `while-hidden-${tagSeq}`,
              to: CITY_B,
              body: { text: `hidden-peer-write-${tagSeq}` },
            });
            touchedSealedSlots.add("journal");
            await laptop.appCtx.store.sealed("journal").write({ hiddenWrite: tagSeq });
            assertHiddenStreamsZero();

            if (!step.stayHidden) {
              fakeDoc.visibilityState = "visible";
              fakeDoc.emit("visibilitychange");
              emitGlobal("visibilitychange");
            }
          } else {
            fakeDoc.visibilityState = "visible";
            fakeDoc.emit("visibilitychange");
            emitGlobal("visibilitychange");
          }
          break;
        }

        case "ToggleDirectoryOffline": {
          if (step.mode === "offline-exchange") {
            counters.directoryOfflineExchanges += 1;
            dirOnline = false;
            await new Promise((r) => setTimeout(r, 12));
            await bob.appCtx.store.write({
              type: POST_TYPE,
              key: `dir-offline-bob-${tagSeq}`,
              to: CITY_B,
              body: { text: `cached-did-${tagSeq}` },
            });
            await laptop.appCtx.store.write({
              type: POST_TYPE,
              key: `dir-offline-alice-${tagSeq}`,
              to: CITY_B,
              body: { text: `cached-alice-${tagSeq}` },
            });
            if (!step.keepOffline) {
              dirOnline = true;
            }
          } else {
            counters.bobKeyAppends += 1;
            dirOnline = true;
            const nextBobSecret = randomSecretKey();
            const nextBobSigner = secretKeySigner(nextBobSecret);
            bobPubs.push(nextBobSigner.pub);
            bobLatestOp = await updateOperation(bobLatestOp, { zuKeys: [...bobPubs] }, bobRot);
            expect(directory.submit(BOB, bobLatestOp)).toBeUndefined();
            bobCurrentSecret = nextBobSecret;
            bob.ctx.keys.load(identityOf(BOB, bobCurrentSecret));
            await bob.appCtx.store.write({
              type: POST_TYPE,
              key: `bob-newkey-${tagSeq}`,
              to: CITY_B,
              body: { text: `signed-with-key-${bobPubs.length}-at-${tagSeq}` },
            });
          }
          break;
        }

        case "CloseOrKillCityA": {
          if (cityAClosedOrKilled) break;
          cityAClosedOrKilled = true;
          if (step.mode === "close-card") {
            counters.cityAClosedCards += 1;
            const maxHeldAtA = [ALICE, BOB, CITY_A]
              .flatMap((by) => hostQuery(storageA, { by, includePrivate: true } as never).recs)
              .reduce((m, h) => Math.max(m, Number(h.at)), Date.now());
            const closedAt = Math.max(Date.now(), maxHeldAtA) + 1;
            cityAClosedAt = closedAt;
            const cardBody = { name: "City A", closed: closedAt };
            const cardHeader = await signRecord(
              {
                by: CITY_A,
                to: CITY_A,
                type: CITY_CARD_TYPE,
                key: CITY_CARD_KEY,
                at: closedAt,
                body: bodyCid(cardBody),
              },
              cityASigner,
            );
            const postCardRes = await hostA(
              new Request(`${ORIGIN_A}/.well-known/zu-recs`, {
                method: "POST",
                headers: { "content-type": "application/cbor" },
                body: encode({ recs: [cardHeader], blocks: { [cardHeader.body!.toString()]: cardBody } }).slice(),
              }),
            );
            expect(postCardRes.ok).toBe(true);
            const prevDir: boolean = dirOnline;
            const prev502A = burst502.A;
            const prevCapA = captiveHtml.A;
            dirOnline = true;
            burst502.A = 0;
            captiveHtml.A = 0;
            await phone.ctx.places.find(CITY_A).catch(() => undefined);
            await laptop.ctx.places.find(CITY_A).catch(() => undefined);
            dirOnline = prevDir;
            burst502.A = prev502A;
            captiveHtml.A = prevCapA;
            await switchPhoneShown(CITY_B);
            touchedSealedSlots.add("bookmarks");
            await phone.appCtx.store.sealed("bookmarks").write({ afterCityAClosed: tagSeq });
            if (phone.notes) await unwrapOutcome(phone.notes.commands.write.run({ text: `after-close-${tagSeq}` }));
          } else {
            counters.cityAKills += 1;
            const prevDir: boolean = dirOnline;
            dirOnline = true;
            burst502.A = 0;
            burst502.B = 0;
            captiveHtml.A = 0;
            captiveHtml.B = 0;
            await phone.ctx.places.syncOf(CITY_A)?.flushOutbox({ timeoutMs: 2_000 });
            await laptop.ctx.places.syncOf(CITY_A)?.flushOutbox({ timeoutMs: 2_000 });
            await phone.ctx.places
              .syncOf(CITY_A)
              ?.now()
              .catch(() => undefined);
            await laptop.ctx.places
              .syncOf(CITY_A)
              ?.now()
              .catch(() => undefined);
            await phone.ctx.pod.setAnchor(CITY_B);
            await switchPhoneShown(CITY_B);
            await phone.ctx.places.syncOf(CITY_B)?.flushOutbox({ timeoutMs: 2_000 });
            cityAKilled = true;
            dropSseFor("A");
            dirOnline = prevDir;
            touchedSealedSlots.add("bookmarks");
            await phone.appCtx.store.sealed("bookmarks").write({ afterCityAKilled: tagSeq });
            if (phone.notes) await unwrapOutcome(phone.notes.commands.write.run({ text: `after-kill-${tagSeq}` }));
          }
          break;
        }
      }

      assertHiddenStreamsZero();
      expect(unhandledErrors).toEqual([]);
    }

    dirOnline = true;
    burst502.A = 0;
    burst502.B = 0;
    captiveHtml.A = 0;
    captiveHtml.B = 0;
    if (fakeDoc.visibilityState !== "visible") {
      fakeDoc.visibilityState = "visible";
      fakeDoc.emit("visibilitychange");
      emitGlobal("visibilitychange");
    }
    emitGlobal("online");

    progress.currentStep = "post-chaos:switchPhoneShown";
    if (phoneShownCity !== CITY_B) {
      await switchPhoneShown(CITY_B);
    }

    progress.currentStep = "post-chaos:places.find(CITY_A)";
    if (cityAClosedAt !== undefined && !cityAKilled) {
      await phone.ctx.places.find(CITY_A).catch(() => undefined);
      await laptop.ctx.places.find(CITY_A).catch(() => undefined);
    }

    const settleLiveSyncs = async (): Promise<void> => {
      const syncs: SyncService[] = [];
      for (const dev of [phone, laptop, bob]) {
        const sB = dev.ctx.places.syncOf(CITY_B) ?? dev.ctx.sync;
        syncs.push(sB);
        if (!cityAKilled && cityAClosedAt === undefined) {
          const sA = dev.ctx.places.syncOf(CITY_A);
          if (sA && sA !== sB) syncs.push(sA);
        }
      }
      for (const sSync of syncs) {
        await sSync.flushOutbox({ timeoutMs: 1_500 }).catch(() => undefined);
      }
      for (const sSync of syncs) {
        await sSync.now().catch(() => undefined);
      }
    };

    progress.currentStep = "post-chaos:settleLiveSyncs";
    await settleLiveSyncs();

    progress.currentStep = "post-chaos:waitForConvergence";
    await vi.waitFor(
      async () => {
        await settleLiveSyncs();

        expect(phone.ctx.pod.anchor()).toBe(laptop.ctx.pod.anchor());
        if (cityAClosedOrKilled) {
          expect(phone.ctx.pod.anchor()).toBe(CITY_B);
          expect(laptop.ctx.pod.anchor()).toBe(CITY_B);
        }

        expect(phone.ctx.keys.kv()).toBe(laptop.ctx.keys.kv());

        const phoneRows = await phone.appCtx.pod.query(SELF_TABLE_SPEC);
        const laptopRows = await laptop.appCtx.pod.query(SELF_TABLE_SPEC);
        const phoneRowMap = new Map(phoneRows.map((r) => [r.key, r.body]));
        const laptopRowMap = new Map(laptopRows.map((r) => [r.key, r.body]));
        expect(laptopRowMap).toEqual(phoneRowMap);

        for (const slot of touchedSealedSlots) {
          const [phoneTop] = await phone.appCtx.store.sealed(slot).read();
          const [laptopTop] = await laptop.appCtx.store.sealed(slot).read();
          expect(laptopTop).toEqual(phoneTop);
        }

        const phoneNoteList = (await unwrapOutcome(phone.notes!.commands.list.run({}))).notes.map((n) => ({
          key: n.key,
          text: n.text,
        }));
        const laptopNoteList = (await unwrapOutcome(laptop.notes!.commands.list.run({}))).notes.map((n) => ({
          key: n.key,
          text: n.text,
        }));
        const sortByKey = <T extends { readonly key: string }>(arr: readonly T[]): T[] =>
          [...arr].sort((a, b) => a.key.localeCompare(b.key));
        expect(sortByKey(laptopNoteList)).toEqual(sortByKey(phoneNoteList));

        if (!cityAClosedOrKilled) {
          const leakedSealedOnB = hostQuery(storageB, { by: ALICE, type: SEALED_TYPE, includePrivate: true });
          expect(leakedSealedOnB.recs).toHaveLength(0);
        }

        if (bobCardWrittenInB) {
          expect(bob.ctx.names.of(BOB)).toBeDefined();
          expect(phone.ctx.names.of(BOB)).toBe(bob.ctx.names.of(BOB));
          expect(laptop.ctx.names.of(BOB)).toBe(bob.ctx.names.of(BOB));
        }
        if (aliceCardWrittenInB) {
          expect(phone.ctx.names.of(ALICE)).toBeDefined();
          expect(bob.ctx.names.of(ALICE)).toBe(phone.ctx.names.of(ALICE));
          expect(laptop.ctx.names.of(ALICE)).toBe(phone.ctx.names.of(ALICE));
        }
        if (bobHandleWrittenInB) {
          expect(bob.ctx.names.handle(BOB)).toBeDefined();
          expect(phone.ctx.names.handle(BOB)).toBe(bob.ctx.names.handle(BOB));
          expect(laptop.ctx.names.handle(BOB)).toBe(bob.ctx.names.handle(BOB));
        }
        if (aliceHandleWrittenInB) {
          expect(phone.ctx.names.handle(ALICE)).toBeDefined();
          expect(bob.ctx.names.handle(ALICE)).toBe(phone.ctx.names.handle(ALICE));
          expect(laptop.ctx.names.handle(ALICE)).toBe(phone.ctx.names.handle(ALICE));
        }

        const postsOnPhone = await phone.appCtx.store.query({ to: CITY_B, type: POST_TYPE });
        const postsOnLaptop = await laptop.appCtx.store.query({ to: CITY_B, type: POST_TYPE });
        const postsOnBob = await bob.appCtx.store.query({ to: CITY_B, type: POST_TYPE });
        const mapRecords = (recs: typeof postsOnPhone) => new Map(recs.map((r) => [`${r.header.by}:${r.header.key}`, r.body?.text]));
        expect(mapRecords(postsOnPhone)).toEqual(mapRecords(postsOnBob));
        expect(mapRecords(postsOnLaptop)).toEqual(mapRecords(postsOnBob));

        const bobPortableOnBob = await bob.appCtx.store.query({ by: BOB, type: PORTABLE_TYPE });
        const bobPortableOnAlice = await phone.appCtx.store.query({ by: BOB, type: PORTABLE_TYPE });
        const mapPortable = (recs: typeof bobPortableOnBob) => new Map(recs.map((r) => [`${r.header.by}:${r.header.key}`, r.body?.title]));
        expect(mapPortable(bobPortableOnAlice)).toEqual(mapPortable(bobPortableOnBob));

        const alicePortableOnLaptop = await laptop.appCtx.store.query({ by: ALICE, type: PORTABLE_TYPE });
        const alicePortableOnPhone = await phone.appCtx.store.query({ by: ALICE, type: PORTABLE_TYPE });
        const alicePortableOnBob = await bob.appCtx.store.query({ by: ALICE, type: PORTABLE_TYPE });
        expect(mapPortable(alicePortableOnPhone)).toEqual(mapPortable(alicePortableOnLaptop));
        expect(mapPortable(alicePortableOnBob)).toEqual(mapPortable(alicePortableOnLaptop));

        for (const item of expectedBlobs) {
          const peerReader = item.writer === "bob" ? phone : bob;
          const fullBytes = await peerReader.appCtx.files.read(item.cid);
          expect(fullBytes).toBeDefined();
          expect(fullBytes?.byteLength).toBe(LARGE_BLOB_BYTES);
          expect(equalBytes(fullBytes!, item.bytes)).toBe(true);

          const rangeRes = await fetch(`${ORIGIN_B}/.well-known/rasl/${item.cid}`, {
            headers: { range: `bytes=${RANGE_START}-${RANGE_END}` },
          });
          expect(rangeRes.status).toBe(206);
          expect(rangeRes.headers.get("content-range")).toBe(`bytes ${RANGE_START}-${RANGE_END}/${LARGE_BLOB_BYTES}`);
          const slice = new Uint8Array(await rangeRes.arrayBuffer());
          expect(slice.byteLength).toBe(RANGE_END - RANGE_START + 1);
          expect(equalBytes(slice, item.bytes.subarray(RANGE_START, RANGE_END + 1))).toBe(true);
        }

        for (const dev of [phone, laptop, bob]) {
          const syncB = dev.ctx.places.syncOf(CITY_B) ?? dev.ctx.sync;
          expect(syncB.status().pending).toBe(0);
          expect(syncB.status().refused).toEqual([]);
          expect(dev.ctx.files.refused()).toEqual([]);
          if (!cityAKilled && cityAClosedAt === undefined && dev !== bob) {
            const syncA = dev.ctx.places.syncOf(CITY_A);
            if (syncA) {
              expect(syncA.status().pending).toBe(0);
              expect(syncA.status().refused).toEqual([]);
            }
          }
        }
      },
      { timeout: 4_500, interval: 60 },
    );

    expect(unhandledErrors).toEqual([]);
  } catch (err) {
    try {
      const syncDiag = (dev: BootedChaosDevice, cityDid: string) => {
        const sSync = dev.ctx.places.syncOf(cityDid);
        if (!sSync) return null;
        const st = sSync.status();
        return { link: sSync.link.state, pending: st.pending, refused: st.refused.length };
      };
      const phoneRawNotes = await phone.ctx.store.localQuery({ by: ALICE, type: NOTE_TYPE });
      const laptopRawNotes = await laptop.ctx.store.localQuery({ by: ALICE, type: NOTE_TYPE });
      const phoneNotesSnap = phone.notes ? (await unwrapOutcome(phone.notes.commands.list.run({}))).notes : [];
      const laptopNotesSnap = laptop.notes ? (await unwrapOutcome(laptop.notes.commands.list.run({}))).notes : [];
      const phoneRows = await phone.appCtx.pod.query(SELF_TABLE_SPEC);
      const laptopRows = await laptop.appCtx.pod.query(SELF_TABLE_SPEC);
      const postsOnPhone = await phone.appCtx.store.query({ to: CITY_B, type: POST_TYPE });
      const postsOnLaptop = await laptop.appCtx.store.query({ to: CITY_B, type: POST_TYPE });
      const postsOnBob = await bob.appCtx.store.query({ to: CITY_B, type: POST_TYPE });
      const phonePostKeys = new Set(postsOnPhone.map((r) => `${r.header.by.slice(-6)}:${r.header.key}`));
      const laptopPostKeys = new Set(postsOnLaptop.map((r) => `${r.header.by.slice(-6)}:${r.header.key}`));
      const bobPostKeys = new Set(postsOnBob.map((r) => `${r.header.by.slice(-6)}:${r.header.key}`));
      progress.diagnostics = {
        cityA: CITY_A,
        cityB: CITY_B,
        cityAKilled,
        cityAClosedAt,
        phoneShownCity,
        anchors: {
          phonePod: phone.ctx.pod.anchor(),
          laptopPod: laptop.ctx.pod.anchor(),
          phonePlaces: phone.ctx.places.anchor,
          laptopPlaces: laptop.ctx.places.anchor,
        },
        kv: { phone: phone.ctx.keys.kv(), laptop: laptop.ctx.keys.kv() },
        syncs: {
          phoneA: syncDiag(phone, CITY_A),
          phoneB: syncDiag(phone, CITY_B),
          laptopA: syncDiag(laptop, CITY_A),
          laptopB: syncDiag(laptop, CITY_B),
          bobB: syncDiag(bob, CITY_B),
        },
        selfRows: {
          phone: phoneRows.map((r) => [r.key, r.body]),
          laptop: laptopRows.map((r) => [r.key, r.body]),
        },
        notes: {
          phoneCmd: phoneNotesSnap.map((n) => ({ key: n.key, text: n.text })),
          laptopCmd: laptopNotesSnap.map((n) => ({ key: n.key, text: n.text })),
          phoneRaw: phoneRawNotes.map((r) => ({
            key: r.header.key,
            to: r.header.to === CITY_A ? "A" : r.header.to === CITY_B ? "B" : String(r.header.to),
            text: r.body?.text,
            pending: r.pending === true,
          })),
          laptopRaw: laptopRawNotes.map((r) => ({
            key: r.header.key,
            to: r.header.to === CITY_A ? "A" : r.header.to === CITY_B ? "B" : String(r.header.to),
            text: r.body?.text,
            pending: r.pending === true,
          })),
          hostA: hostQuery(storageA, { by: ALICE, type: NOTE_TYPE }).recs.map((h) => ({ key: h.key, del: h.body === null })),
          hostB: hostQuery(storageB, { by: ALICE, type: NOTE_TYPE }).recs.map((h) => ({ key: h.key, del: h.body === null })),
        },
        postsB: {
          counts: {
            phone: postsOnPhone.length,
            laptop: postsOnLaptop.length,
            bob: postsOnBob.length,
            hostB: hostQuery(storageB, { to: CITY_B, type: POST_TYPE }).recs.length,
          },
          missingOnPhoneVsBob: [...bobPostKeys].filter((k) => !phonePostKeys.has(k)),
          missingOnBobVsPhone: [...phonePostKeys].filter((k) => !bobPostKeys.has(k)),
          missingOnLaptopVsBob: [...bobPostKeys].filter((k) => !laptopPostKeys.has(k)),
        },
        names: {
          bobName: { bob: bob.ctx.names.of(BOB), phone: phone.ctx.names.of(BOB), laptop: laptop.ctx.names.of(BOB) },
          bobHandle: { bob: bob.ctx.names.handle(BOB), phone: phone.ctx.names.handle(BOB), laptop: laptop.ctx.names.handle(BOB) },
          aliceName: { bob: bob.ctx.names.of(ALICE), phone: phone.ctx.names.of(ALICE), laptop: laptop.ctx.names.of(ALICE) },
          aliceHandle: { bob: bob.ctx.names.handle(ALICE), phone: phone.ctx.names.handle(ALICE), laptop: laptop.ctx.names.handle(ALICE) },
          bobCardsLocal: {
            bob: (await bob.ctx.store.localQuery({ by: BOB, to: CITY_B, type: CARD_TYPE })).length,
            phone: (await phone.ctx.store.localQuery({ by: BOB, to: CITY_B, type: CARD_TYPE })).length,
            laptop: (await laptop.ctx.store.localQuery({ by: BOB, to: CITY_B, type: CARD_TYPE })).length,
            hostB: hostQuery(storageB, { by: BOB, to: CITY_B, type: CARD_TYPE }).recs.length,
          },
          bobPubsCount: bobPubs.length,
        },
        placesSealed: {
          phone: (await phone.ctx.store.sealed("places").read()).map((v) => v.anchor),
          laptop: (await laptop.ctx.store.sealed("places").read()).map((v) => v.anchor),
          hostASealedCount: hostQuery(storageA, { by: ALICE, type: SEALED_TYPE, includePrivate: true } as never).recs.length,
          hostASealedKeys: hostQuery(storageA, { by: ALICE, type: SEALED_TYPE, includePrivate: true } as never).recs.map((h) => ({
            key: h.key,
            at: Number(h.at),
          })),
          phoneLocalSealed: (await phone.ctx.store.localQuery({ by: ALICE, type: SEALED_TYPE, all: true })).map((r) => ({
            key: r.header.key,
            cid: r.cid.toString().slice(-8),
            hasBody: r.body !== undefined,
            pending: r.pending === true,
          })),
          laptopLocalSealed: (await laptop.ctx.store.localQuery({ by: ALICE, type: SEALED_TYPE, all: true })).map((r) => ({
            key: r.header.key,
            cid: r.cid.toString().slice(-8),
            hasBody: r.body !== undefined,
            pending: r.pending === true,
          })),
          phoneAInspect: phone.ctx.places.syncOf(CITY_A)?.inspect(),
          laptopAInspect: laptop.ctx.places.syncOf(CITY_A)?.inspect(),
          phoneRejected: phone.ctx.store.rejected,
          catalogAFrontierIds: storageA.catalog
            .frontierItems({ by: ALICE, type: SEALED_TYPE, includePrivate: true })
            .map((i) => Buffer.from(i.id).toString("hex").slice(-8)),
          phoneStoreFrontierIds: (await phone.ctx.store.frontierItems({ by: ALICE, type: SEALED_TYPE })).map((i) =>
            Buffer.from(i.id).toString("hex").slice(-8),
          ),
          phoneAStatus: phone.ctx.places.syncOf(CITY_A)?.status(),
          hostBSealedCount: hostQuery(storageB, { by: ALICE, type: SEALED_TYPE, includePrivate: true } as never).recs.length,
        },
        blobs: await Promise.all(
          expectedBlobs.map(async (bItem) => ({
            cid: bItem.cid.slice(-10),
            writer: bItem.writer,
            laptopState: await laptop.ctx.files.state(bItem.cid),
            bobState: await bob.ctx.files.state(bItem.cid),
            phoneState: await phone.ctx.files.state(bItem.cid),
            onHostB: (await hostB(new Request(`${ORIGIN_B}/.well-known/rasl/${bItem.cid}`, { method: "HEAD" }))).status,
            onHostA: (await hostA(new Request(`${ORIGIN_A}/.well-known/rasl/${bItem.cid}`, { method: "HEAD" }))).status,
          })),
        ),
      };
    } catch (diagErr) {
      progress.diagnostics = { diagError: String(diagErr) };
    }
    throw err;
  } finally {
    for (const fn of cleanups.splice(0).reverse()) {
      await fn();
    }
  }
}

describe("Layer 2: dual-city 3-device randomized chaos campaign", () => {
  const FULL_SWEEP = process.env.POL_DEEP_CHAOS_FULL === "1";
  const BASE_SEED = 20261209;
  const allRunIndices = FULL_SWEEP ? Array.from({ length: 44 }, (_, i) => i) : [0, 2, 3, 4, 6, 11, 15, 22, 28, 36, 39, 43];
  const shardSpec = /^(\d+)\/(\d+)$/.exec(process.env.POL_CHAOS_SHARD ?? "");
  const runIndices = shardSpec ? allRunIndices.filter((_, idx) => idx % Number(shardSpec[2]) === Number(shardSpec[1]) - 1) : allRunIndices;
  const counters: FaultCounters = {
    host502Burst: 0,
    host502ResponsesServed: 0,
    captiveHtmlBursts: 0,
    captiveHtmlResponsesServed: 0,
    sseDrops: 0,
    pageHiddenToggles: 0,
    directoryOfflineExchanges: 0,
    bobKeyAppends: 0,
    cityAClosedCards: 0,
    cityAKills: 0,
    largeBlobsWritten: 0,
    vaultRotations: 0,
    phoneShownSwitches: 0,
  };
  const failures: SeedFailureRecord[] = [];
  let totalStepsExecuted = 0;
  const startedAt = Date.now();

  for (const runIdx of runIndices) {
    const seed = BASE_SEED + runIdx * 7919;
    it(`converges seed #${runIdx} (${seed})`, async () => {
      const [plan] = fc.sample(chaosPlanArb, { seed, numRuns: 1 });
      expect(plan).toBeDefined();
      const progress: { stepsExecuted: number; currentStep?: string; diagnostics?: Record<string, unknown> } = { stepsExecuted: 0 };
      let watchdog: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          executeChaosPlan(plan!, counters, progress),
          new Promise<never>((_, reject) => {
            watchdog = setTimeout(() => {
              reject(new Error(`seed #${runIdx} (${seed}) timed out after 15000ms at ${progress.currentStep ?? "boot"}`));
            }, 15_000);
          }),
        ]);
        totalStepsExecuted += progress.stepsExecuted;
      } catch (err) {
        totalStepsExecuted += progress.stepsExecuted;
        const stackMatch = err instanceof Error ? /deep-chaos-campaign\.test\.ts:\d+:\d+/.exec(err.stack ?? "") : null;
        failures.push({
          seedIndex: runIdx,
          seed,
          laptopKeyMode: plan!.laptopKeyMode,
          stepsExecuted: progress.stepsExecuted,
          stepSummary: plan!.steps.map(summarizeStep),
          error: (err instanceof Error ? `${err.name}: ${err.message}` : String(err)).replace(/ \/\/ Object\.is equality$/u, ""),
          ...(stackMatch ? { location: stackMatch[0] } : {}),
          ...(progress.diagnostics ? { diagnostics: progress.diagnostics } : {}),
        });
        throw err;
      } finally {
        if (watchdog !== undefined) clearTimeout(watchdog);
        vi.unstubAllGlobals();
      }
    }, 25_000);
  }

  it("records aggregate chaos summary", () => {
    const durationMs = Date.now() - startedAt;
    if (RESULTS_OUTPUT_PATH) {
      const summaryPayload = {
        layer: 2,
        suite: "packages/device/test/deep-chaos-campaign.test.ts",
        baseSeed: BASE_SEED,
        numRuns: runIndices.length,
        passedRuns: runIndices.length - failures.length,
        failedRuns: failures.length,
        totalChaosStepsExecuted: totalStepsExecuted,
        durationMs,
        pass: failures.length === 0,
        faultsInjectedByType: counters,
        failures,
      };
      mkdirSync(dirname(RESULTS_OUTPUT_PATH), { recursive: true });
      writeFileSync(RESULTS_OUTPUT_PATH, `${JSON.stringify(summaryPayload, null, 2)}\n`, "utf8");
    }
    expect(failures).toEqual([]);
    expect(totalStepsExecuted).toBeGreaterThanOrEqual(runIndices.length * 20);
  });
});
