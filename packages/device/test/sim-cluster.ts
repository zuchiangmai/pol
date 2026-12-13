import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { boot, type Profile } from "@pol/boot";
import { entriesOf, keyedUnit, type ProjectionSource } from "@pol/contract/projection";
import type { HeldRecord, RecordQuery } from "@pol/contract/records";
import { MemoryDirectory } from "@pol/devdir";
import { createHandler, DiffSets, query as hostQuery, LiveBus, Storage } from "@pol/host";
import { createGenesis, type Header, type Held, type Lookup, recordCid, resolvePath, rotationKey, secretKeySigner } from "@pol/zu";
import type { Context } from "cordis";
import { vi } from "vitest";
import { deviceModules, identityOf, LinkError } from "../src/index.ts";

export const SIM_PUBLIC_TYPE = "sim/board";
export const SIM_PERSONAL_TYPE = "sim/note";
export const SIM_DIR_ORIGIN = "http://dir.city.test";
export const SIM_BASE_AT_MS = 1_760_000_000_000;
export const SIM_KEYS = ["k1", "k2", "k3", "k4"] as const;

const MASK_64 = (1n << 64n) - 1n;
const MULT_64 = 0x2545f4914f6cdd1dn;

export class SimRng {
  private s: bigint;

  constructor(seed: number) {
    const raw = BigInt(Math.trunc(seed)) & MASK_64;
    let z = (raw + 0x9e3779b97f4a7c15n) & MASK_64;
    z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK_64;
    z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & MASK_64;
    z = (z ^ (z >> 31n)) & MASK_64;
    this.s = z === 0n ? 0x9e3779b97f4a7c15n : z;
  }

  next(): bigint {
    this.s ^= this.s >> 12n;
    this.s = (this.s ^ (this.s << 25n)) & MASK_64;
    this.s ^= this.s >> 27n;
    return (this.s * MULT_64) & MASK_64;
  }

  below(n: number): number {
    if (!Number.isInteger(n) || n <= 0) {
      throw new RangeError(`below(n) requires positive integer, got ${n}`);
    }
    return Number(this.next() % BigInt(n));
  }

  chance(num: number, den: number): boolean {
    if (den <= 0) {
      throw new RangeError(`chance(num, den) requires positive denominator, got ${den}`);
    }
    if (num <= 0) return false;
    if (num >= den) return true;
    return this.below(den) < num;
  }

  pick<T>(items: readonly T[]): T {
    if (items.length === 0) {
      throw new RangeError("pick(items) requires non-empty array");
    }
    const item = items[this.below(items.length)];
    if (item === undefined) {
      throw new RangeError("pick(items) selected undefined element");
    }
    return item;
  }

  shuffle<T>(items: readonly T[]): T[] {
    const out = [...items];
    for (let i = out.length - 1; i > 0; i--) {
      const j = this.below(i + 1);
      const a = out[i];
      const b = out[j];
      if (a !== undefined && b !== undefined) {
        out[i] = b;
        out[j] = a;
      }
    }
    return out;
  }
}

function mixSeed(seed: number, salt: number): number {
  const a = Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b);
  const b = Math.imul(salt ^ 0xc2b2ae35, 0x27d4eb2f);
  return (a ^ b) >>> 0;
}

function seededSecret32(rng: SimRng): Uint8Array {
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) {
    out[i] = rng.below(256);
  }
  out[0] = ((out[0] ?? 1) & 0x7f) | 0x01;
  return out;
}

async function yieldMicrotaskTicks(ticks: number): Promise<void> {
  for (let i = 0; i < ticks; i++) {
    await Promise.resolve();
  }
}

export function peerOriginOf(peerIdx: number): string {
  return `http://peer-${peerIdx}.city.test`;
}

export interface ChaosTelemetry {
  requests: number;
  offlineBlocks: number;
  injected502s: number;
  reorderedDeliveries: number;
}

interface PeerLinkControls {
  readonly peerIdx: number;
  readonly origin: string;
  readonly rng: SimRng;
  online: boolean;
  dropRate: number;
  jitterTicks: number;
  probeAllowed: boolean;
  readonly activeStreams: Set<() => void>;
  readonly inFlight: Set<Promise<unknown>>;
}

export interface ChaosTransportOptions {
  readonly seed: number;
  readonly peerCount: number;
  readonly directory: MemoryDirectory;
  readonly hostHandler: (req: Request) => Promise<Response>;
  readonly trace: string[];
}

export class ChaosTransport {
  readonly telemetry: ChaosTelemetry = {
    requests: 0,
    offlineBlocks: 0,
    injected502s: 0,
    reorderedDeliveries: 0,
  };
  readonly trace: string[];

  private readonly directory: MemoryDirectory;
  private readonly hostHandler: (req: Request) => Promise<Response>;
  private readonly peersByOrigin = new Map<string, PeerLinkControls>();
  private readonly peers: PeerLinkControls[] = [];
  private nextIssuedSeq = 0;
  private maxDeliveredIssuedSeq = 0;

  constructor(options: ChaosTransportOptions) {
    this.directory = options.directory;
    this.hostHandler = options.hostHandler;
    this.trace = options.trace;
    for (let i = 0; i < options.peerCount; i++) {
      const origin = peerOriginOf(i);
      const controls: PeerLinkControls = {
        peerIdx: i,
        origin,
        rng: new SimRng(mixSeed(options.seed, 1000 + i)),
        online: true,
        dropRate: 0,
        jitterTicks: 0,
        probeAllowed: false,
        activeStreams: new Set(),
        inFlight: new Set(),
      };
      this.peers.push(controls);
      this.peersByOrigin.set(origin, controls);
    }
  }

  private peerAt(peerIdx: number): PeerLinkControls {
    const found = this.peers[peerIdx];
    if (!found) {
      throw new RangeError(`unknown peer index ${peerIdx}`);
    }
    return found;
  }

  isOnline(peerIdx: number): boolean {
    return this.peerAt(peerIdx).online;
  }

  getDropRate(peerIdx: number): number {
    return this.peerAt(peerIdx).dropRate;
  }

  getJitterTicks(peerIdx: number): number {
    return this.peerAt(peerIdx).jitterTicks;
  }

  setOnline(peerIdx: number, online: boolean): void {
    const peer = this.peerAt(peerIdx);
    peer.online = online;
    if (!online) {
      for (const cut of [...peer.activeStreams]) {
        cut();
      }
    }
    this.trace.push(`net:online peer=${peerIdx} online=${online}`);
  }

  setDropRate(peerIdx: number, pct: number): void {
    const peer = this.peerAt(peerIdx);
    const clamped = Math.max(0, Math.min(100, Math.trunc(pct)));
    peer.dropRate = clamped;
    this.trace.push(`net:drop peer=${peerIdx} pct=${clamped}`);
  }

  setJitterTicks(peerIdx: number, maxTicks: number): void {
    const peer = this.peerAt(peerIdx);
    const clamped = Math.max(0, Math.trunc(maxTicks));
    peer.jitterTicks = clamped;
    this.trace.push(`net:jitter peer=${peerIdx} ticks=${clamped}`);
  }

  setProbeAllowed(peerIdx: number, allowed: boolean): void {
    this.peerAt(peerIdx).probeAllowed = allowed;
  }

  async waitForPeerIdle(peerIdx: number): Promise<void> {
    const peer = this.peerAt(peerIdx);
    while (peer.inFlight.size > 0) {
      await Promise.allSettled([...peer.inFlight]);
    }
  }

  async waitForAllIdle(): Promise<void> {
    for (let i = 0; i < this.peers.length; i++) {
      await this.waitForPeerIdle(i);
    }
  }

  readonly fetch: typeof fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const req = input instanceof Request ? input : new Request(String(input), init);
    const url = new URL(req.url);
    if (url.origin === SIM_DIR_ORIGIN) {
      return this.directory.handler(req);
    }
    const peer = this.peersByOrigin.get(url.origin);
    if (!peer) {
      throw new LinkError("offline", 0, `unknown virtual origin ${url.origin}`);
    }
    const work = this.handlePeerRequest(peer, req, url);
    peer.inFlight.add(work);
    try {
      return await work;
    } finally {
      peer.inFlight.delete(work);
    }
  };

  private async handlePeerRequest(peer: PeerLinkControls, req: Request, url: URL): Promise<Response> {
    const isProbe = url.pathname === "/.well-known/zu-svc";
    if (isProbe) {
      if (!peer.online) {
        throw new TypeError("peer offline");
      }
      if (!peer.probeAllowed) {
        return new Response("probe gated", { status: 503 });
      }
      return this.hostHandler(req);
    }

    const issuedSeq = ++this.nextIssuedSeq;
    this.telemetry.requests += 1;

    const preTicks = peer.jitterTicks > 0 ? peer.rng.below(peer.jitterTicks + 1) : 0;
    const postTicks = peer.jitterTicks > 0 ? peer.rng.below(peer.jitterTicks + 1) : 0;

    if (preTicks > 0) {
      await yieldMicrotaskTicks(preTicks);
    }

    const finalizeOrder = (): void => {
      if (issuedSeq < this.maxDeliveredIssuedSeq) {
        this.telemetry.reorderedDeliveries += 1;
      } else {
        this.maxDeliveredIssuedSeq = issuedSeq;
      }
    };

    if (!peer.online) {
      this.telemetry.offlineBlocks += 1;
      finalizeOrder();
      throw new TypeError("peer offline");
    }

    if (peer.dropRate > 0 && peer.rng.chance(peer.dropRate, 100)) {
      this.telemetry.injected502s += 1;
      if (postTicks > 0) {
        await yieldMicrotaskTicks(postTicks);
      }
      finalizeOrder();
      return new Response("injected 502 bad gateway", { status: 502, statusText: "Bad Gateway" });
    }

    const rawRes = await this.hostHandler(req);
    if (postTicks > 0) {
      await yieldMicrotaskTicks(postTicks);
    }
    if (!peer.online) {
      this.telemetry.offlineBlocks += 1;
      finalizeOrder();
      throw new TypeError("peer offline");
    }
    finalizeOrder();
    return this.wrapBreakableStream(peer, req, rawRes);
  }

  private wrapBreakableStream(peer: PeerLinkControls, request: Request, res: Response): Response {
    if (!res.body || !res.headers.get("content-type")?.startsWith("text/event-stream")) {
      return res;
    }
    const reader = res.body.getReader();
    const signal = request.signal;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        const cut = (): void => {
          peer.activeStreams.delete(cut);
          void reader.cancel().catch(() => undefined);
          try {
            controller.error(new TypeError("peer offline"));
          } catch {}
        };
        peer.activeStreams.add(cut);
        if (signal.aborted) {
          cut();
          return;
        }
        signal.addEventListener("abort", cut, { once: true });
        void (async () => {
          try {
            for (;;) {
              const chunk = await reader.read();
              if (chunk.done) break;
              controller.enqueue(chunk.value);
            }
            controller.close();
          } catch {
            cut();
          } finally {
            peer.activeStreams.delete(cut);
          }
        })();
      },
      cancel() {
        void reader.cancel().catch(() => undefined);
      },
    });
    return new Response(body, { status: res.status, headers: res.headers });
  }
}

export interface SimProjectionItem {
  readonly path: string;
  readonly by: string;
  readonly key: string;
  readonly cid: string;
  readonly at: number;
  readonly pending: boolean;
  readonly text: string;
}

export interface RecordedWrite {
  readonly seq: number;
  readonly peerIdx: number;
  readonly by: string;
  readonly to: string;
  readonly type: string;
  readonly key: string;
  readonly cid: string;
  readonly header: Header;
  readonly at: number;
  readonly prev: readonly string[];
  readonly tombstone: boolean;
  readonly text: string | null;
}

export interface SimPeer {
  readonly index: number;
  readonly label: string;
  readonly actorDid: string;
  readonly origin: string;
  readonly ctx: Context;
  readonly appCtx: Context;
  readonly publicBoard: ProjectionSource<readonly SimProjectionItem[]>;
  readonly personalNotes: ProjectionSource<readonly SimProjectionItem[]>;
  putPublic(key: string, text: string): Promise<RecordedWrite>;
  retractPublic(key: string): Promise<RecordedWrite>;
  putPersonal(key: string, text: string): Promise<RecordedWrite>;
  retractPersonal(key: string): Promise<RecordedWrite>;
  syncNow(): Promise<void>;
  allPublicCids(): Promise<readonly string[]>;
  allPersonalCids(): Promise<readonly string[]>;
}

export interface ConvergenceReport {
  readonly seed: number;
  readonly rounds: number;
  readonly cityDid: string;
  readonly aliceDid: string;
  readonly bobDid: string;
  readonly publicBoard: readonly SimProjectionItem[];
  readonly alicePersonalNotes: readonly SimProjectionItem[];
  readonly hostPublicCids: readonly string[];
  readonly telemetry: ChaosTelemetry;
  readonly trace: readonly string[];
  readonly stateDigest: string;
}

export interface SimCluster {
  readonly seed: number;
  readonly cityDid: string;
  readonly aliceDid: string;
  readonly bobDid: string;
  readonly peers: readonly SimPeer[];
  readonly transport: ChaosTransport;
  readonly storage: Storage;
  readonly directory: MemoryDirectory;
  readonly trace: string[];
  readonly acceptedWrites: readonly RecordedWrite[];
  healAndConverge(maxRounds?: number): Promise<ConvergenceReport>;
  stateDigest(): Promise<string>;
  dispose(): Promise<void>;
}

export interface CreateSimClusterOptions {
  readonly seed: number;
  readonly peerCount?: number;
}

export interface RunClusterSimulationOptions {
  readonly seed: number;
  readonly steps?: number;
  readonly peerCount?: number;
}

const activeClusterDisposers = new Set<() => Promise<void>>();

export async function disposeActiveSimClusters(): Promise<void> {
  const disposers = [...activeClusterDisposers].reverse();
  activeClusterDisposers.clear();
  for (const dispose of disposers) {
    await dispose();
  }
}

function decodeSimText(rec: HeldRecord): string | undefined {
  const text = rec.body?.text;
  return typeof text === "string" ? text : undefined;
}

function viewProjectionItems(
  paths: Parameters<Parameters<typeof keyedUnit<string, readonly SimProjectionItem[]>>[0]["view"]>[0],
): readonly SimProjectionItem[] {
  return entriesOf(paths)
    .map((e) => ({
      path: `${e.by}/${e.key}`,
      by: e.by,
      key: e.key,
      cid: e.cid,
      at: e.at,
      pending: e.pending,
      text: e.value,
    }))
    .sort((a, b) => a.path.localeCompare(b.path));
}

function formatTraceContext(seed: number, trace: readonly string[]): string {
  const tail = trace.length <= 40 ? trace : ["...", ...trace.slice(-40)];
  return `[seed=${seed}] trace(${trace.length}): ${tail.join(" | ")}`;
}

function assertWithSeed(condition: boolean, message: string, seed: number, trace: readonly string[]): void {
  if (!condition) {
    throw new Error(`${message} ${formatTraceContext(seed, trace)}`);
  }
}

export async function createSimCluster(options: CreateSimClusterOptions): Promise<SimCluster> {
  const seed = Math.trunc(options.seed);
  const peerCount = options.peerCount ?? 3;
  if (!Number.isInteger(peerCount) || peerCount < 3) {
    throw new RangeError(`createSimCluster requires peerCount >= 3, got ${peerCount}`);
  }

  const setupRng = new SimRng(mixSeed(seed, 0x51a7));
  const peers: SimPeer[] = [];
  let logicalAt = SIM_BASE_AT_MS;
  const nextTimestamp = (): number => {
    logicalAt += 100;
    for (const peer of peers) peer.ctx.clock.advanceTo(logicalAt);
    return logicalAt;
  };

  const directory = new MemoryDirectory(() => SIM_BASE_AT_MS - 3_600_000);

  const citySigner = secretKeySigner(seededSecret32(setupRng));
  const cityRot = rotationKey("p256", seededSecret32(setupRng));
  const cityGen = await createGenesis({
    rotation: cityRot,
    zuKeys: [citySigner.pub],
    services: { pol: { type: "city", endpoint: peerOriginOf(0) } },
  });
  const citySubmitErr = directory.submit(cityGen.did, cityGen.op);
  if (citySubmitErr !== undefined) {
    throw new Error(`failed to submit city genesis: ${citySubmitErr}`);
  }
  const cityDid = cityGen.did;

  const aliceSecret = seededSecret32(setupRng);
  const aliceSigner = secretKeySigner(aliceSecret);
  const aliceRot = rotationKey("p256", seededSecret32(setupRng));
  const aliceGen = await createGenesis({
    rotation: aliceRot,
    zuKeys: [aliceSigner.pub],
  });
  const aliceSubmitErr = directory.submit(aliceGen.did, aliceGen.op);
  if (aliceSubmitErr !== undefined) {
    throw new Error(`failed to submit alice genesis: ${aliceSubmitErr}`);
  }
  const aliceDid = aliceGen.did;

  const bobSecret = seededSecret32(setupRng);
  const bobSigner = secretKeySigner(bobSecret);
  const bobRot = rotationKey("p256", seededSecret32(setupRng));
  const bobGen = await createGenesis({
    rotation: bobRot,
    zuKeys: [bobSigner.pub],
  });
  const bobSubmitErr = directory.submit(bobGen.did, bobGen.op);
  if (bobSubmitErr !== undefined) {
    throw new Error(`failed to submit bob genesis: ${bobSubmitErr}`);
  }
  const bobDid = bobGen.did;

  const activeKeys = new Map<string, Set<string>>([
    [cityDid, new Set([citySigner.pub])],
    [aliceDid, new Set([aliceSigner.pub])],
    [bobDid, new Set([bobSigner.pub])],
  ]);

  interface ActorSpec {
    readonly label: string;
    readonly did: string;
    readonly secret: Uint8Array;
  }

  const actorSpecs: ActorSpec[] = [
    { label: "alice-dev-1", did: aliceDid, secret: aliceSecret },
    { label: "alice-dev-2", did: aliceDid, secret: aliceSecret },
    { label: "bob-dev-1", did: bobDid, secret: bobSecret },
  ];

  for (let i = 3; i < peerCount; i++) {
    const secret = seededSecret32(setupRng);
    const signer = secretKeySigner(secret);
    const rot = rotationKey("p256", seededSecret32(setupRng));
    const gen = await createGenesis({
      rotation: rot,
      zuKeys: [signer.pub],
    });
    const submitErr = directory.submit(gen.did, gen.op);
    if (submitErr !== undefined) {
      throw new Error(`failed to submit extra peer ${i} genesis: ${submitErr}`);
    }
    activeKeys.set(gen.did, new Set([signer.pub]));
    actorSpecs.push({ label: `resident-${i - 1}`, did: gen.did, secret });
  }

  const hostKeys = {
    isKeyOf: (by: string, pub: string): boolean => activeKeys.get(by)?.has(pub) === true,
    isCurrentKey: (by: string, pub: string): boolean => activeKeys.get(by)?.has(pub) === true,
  };

  const hostDir = mkdtempSync(join(tmpdir(), "pol-sim-cluster-"));
  const storage = new Storage(hostDir, { now: () => logicalAt + 1_000 });
  const hostHandler = createHandler({
    storage,
    keys: hostKeys,
    live: new LiveBus(),
    liveHeartbeatMs: 50,
    diffSets: new DiffSets(storage, 100_000),
    dev: true,
  });

  const trace: string[] = [];
  const acceptedWrites: RecordedWrite[] = [];
  let writeSeq = 0;

  const transport = new ChaosTransport({
    seed,
    peerCount,
    directory,
    hostHandler,
    trace,
  });

  vi.stubGlobal("fetch", transport.fetch);

  const stops: (() => Promise<void> | void)[] = [];
  let disposed = false;

  const dispose = async (): Promise<void> => {
    if (disposed) return;
    disposed = true;
    activeClusterDisposers.delete(dispose);
    for (const stop of stops.splice(0).reverse()) {
      await stop();
    }
    storage.close();
    rmSync(hostDir, { recursive: true, force: true });
    vi.unstubAllGlobals();
  };
  activeClusterDisposers.add(dispose);

  for (let peerIdx = 0; peerIdx < peerCount; peerIdx++) {
    const spec = actorSpecs[peerIdx];
    if (!spec) {
      throw new Error(`missing actor spec for peer ${peerIdx}`);
    }
    const origin = peerOriginOf(peerIdx);
    let capturedAppCtx: Context | undefined;

    const profile: Profile = {
      name: `sim-peer-${peerIdx}`,
      kind: "device",
      layers: [
        {
          source: "sim-cluster",
          patches: [
            { op: "insert", row: { id: "clock", name: "@pol/device/clock" } },
            { op: "insert", row: { id: "keys", name: "@pol/device/keys", config: { sensitive: [] } } },
            {
              op: "insert",
              row: {
                id: "link",
                name: "@pol/device/link",
                config: {
                  origin,
                  deadlineMs: 1_500,
                  downAfterMs: 0,
                  retryBaseMs: 4,
                  retryMaxMs: 12,
                },
              },
            },
            {
              op: "insert",
              row: {
                id: "store",
                name: "@pol/device/store",
                config: {
                  directory: SIM_DIR_ORIGIN,
                  dev: true,
                  keep: "memory",
                  name: `sim-records-${seed}-${peerIdx}`,
                  verifyWorkers: 0,
                },
              },
            },
            { op: "insert", row: { id: "projections", name: "@pol/device/projections", config: { settleMs: 0 } } },
            {
              op: "insert",
              row: {
                id: "sync",
                name: "@pol/device/sync",
                config: {
                  city: "",
                  firstReadMs: 600,
                  settleMs: 30,
                  page: 4,
                  live: false,
                  liveJitterMs: 0,
                  liveSpreadMs: 0,
                  liveRetryMs: 30_000,
                  liveRetryMaxMs: 30_000,
                },
              },
            },
            {
              op: "insert",
              row: {
                id: "city",
                name: "@pol/device/city",
                config: { city: cityDid, label: "Sim City" },
              },
            },
            {
              op: "insert",
              row: {
                id: "sim-app",
                name: "sim/peer-app",
                intercept: { keys: { types: [SIM_PUBLIC_TYPE, SIM_PERSONAL_TYPE] } },
              },
            },
          ],
        },
      ],
    };

    const booted = await boot(profile, [], {
      modules: {
        ...deviceModules,
        "sim/peer-app": async () => ({
          name: "sim-peer-app",
          inject: ["store"],
          apply(c: Context) {
            capturedAppCtx = c;
          },
        }),
      },
    });
    stops.push(() => booted.dispose());

    if (!capturedAppCtx) {
      throw new Error(`sim/peer-app failed to mount on peer ${peerIdx}`);
    }
    const appCtx = capturedAppCtx;
    const ctx = booted.ctx;
    ctx.clock.advanceTo(logicalAt);
    ctx.keys.load(identityOf(spec.did, spec.secret));

    const publicReads: readonly RecordQuery[] = [{ to: cityDid, type: SIM_PUBLIC_TYPE }];
    const personalReads: readonly RecordQuery[] = [{ by: spec.did, to: spec.did, type: SIM_PERSONAL_TYPE }];
    const watchedQueries: readonly RecordQuery[] = [...publicReads, ...personalReads];

    const publicBoard = ctx.projections.register(
      keyedUnit<string, readonly SimProjectionItem[]>({
        key: `sim.public.${peerIdx}`,
        reads: publicReads,
        settleMs: 0,
        decode: decodeSimText,
        view: viewProjectionItems,
      }),
    );
    const unsubPublic = publicBoard.subscribe(() => undefined);
    stops.push(unsubPublic);
    stops.push(() => publicBoard.dispose());

    const personalNotes = ctx.projections.register(
      keyedUnit<string, readonly SimProjectionItem[]>({
        key: `sim.personal.${peerIdx}`,
        reads: personalReads,
        settleMs: 0,
        decode: decodeSimText,
        view: viewProjectionItems,
      }),
    );
    const unsubPersonal = personalNotes.subscribe(() => undefined);
    stops.push(unsubPersonal);
    stops.push(() => personalNotes.dispose());

    await transport.waitForPeerIdle(peerIdx);
    await ctx.projections.drainPendingFolds();

    const settleAfterLocalMutation = async (): Promise<void> => {
      await transport.waitForPeerIdle(peerIdx);
      if (ctx.sync.status().syncing) {
        await ctx.sync.settleReads({ timeoutMs: 1_500 });
        await transport.waitForPeerIdle(peerIdx);
      }
      await ctx.projections.drainPendingFolds();
    };

    const recordAccepted = (header: Header, to: string, text: string | null): RecordedWrite => {
      const cid = recordCid(header).toString();
      const entry: RecordedWrite = {
        seq: ++writeSeq,
        peerIdx,
        by: header.by,
        to,
        type: header.type,
        key: header.key,
        cid,
        header,
        at: Number(header.at),
        prev: header.prev.map((c) => c.toString()),
        tombstone: header.body === null,
        text,
      };
      acceptedWrites.push(entry);
      return entry;
    };

    const syncNow = async (): Promise<void> => {
      trace.push(`op:sync peer=${peerIdx}`);
      if (ctx.link.state !== "up") {
        transport.setProbeAllowed(peerIdx, true);
        try {
          await ctx.link.fetch(new URL("/.well-known/zu-svc", origin), { cache: "no-store" }).catch(() => undefined);
        } finally {
          transport.setProbeAllowed(peerIdx, false);
        }
      }
      await ctx.sync.flushOutbox({ timeoutMs: 1_500 });
      await ctx.sync.settleReads({ timeoutMs: 1_500, queries: watchedQueries });
      await transport.waitForPeerIdle(peerIdx);
      if (ctx.link.state === "up" && (ctx.sync.status().pending > 0 || ctx.sync.status().syncing)) {
        await ctx.sync.flushOutbox({ timeoutMs: 1_500 });
        await ctx.sync.settleReads({ timeoutMs: 1_500, queries: watchedQueries });
        await transport.waitForPeerIdle(peerIdx);
      }
      await ctx.projections.drainPendingFolds();
    };

    const peer: SimPeer = {
      index: peerIdx,
      label: spec.label,
      actorDid: spec.did,
      origin,
      ctx,
      appCtx,
      publicBoard,
      personalNotes,
      async putPublic(key: string, text: string): Promise<RecordedWrite> {
        const at = nextTimestamp();
        const header = await appCtx.store.write({
          type: SIM_PUBLIC_TYPE,
          key,
          to: cityDid,
          body: { text },
          at,
        });
        await settleAfterLocalMutation();
        const rec = recordAccepted(header, cityDid, text);
        trace.push(`op:putPublic peer=${peerIdx} key=${key} text=${JSON.stringify(text)} cid=${rec.cid.slice(0, 12)}`);
        return rec;
      },
      async retractPublic(key: string): Promise<RecordedWrite> {
        const at = nextTimestamp();
        const header = await appCtx.store.remove({
          type: SIM_PUBLIC_TYPE,
          key,
          to: cityDid,
          at,
        });
        await settleAfterLocalMutation();
        const rec = recordAccepted(header, cityDid, null);
        trace.push(`op:retractPublic peer=${peerIdx} key=${key} cid=${rec.cid.slice(0, 12)}`);
        return rec;
      },
      async putPersonal(key: string, text: string): Promise<RecordedWrite> {
        const at = nextTimestamp();
        const header = await appCtx.store.write({
          type: SIM_PERSONAL_TYPE,
          key,
          to: spec.did,
          body: { text },
          at,
        });
        await settleAfterLocalMutation();
        const rec = recordAccepted(header, spec.did, text);
        trace.push(`op:putPersonal peer=${peerIdx} key=${key} text=${JSON.stringify(text)} cid=${rec.cid.slice(0, 12)}`);
        return rec;
      },
      async retractPersonal(key: string): Promise<RecordedWrite> {
        const at = nextTimestamp();
        const header = await appCtx.store.remove({
          type: SIM_PERSONAL_TYPE,
          key,
          to: spec.did,
          at,
        });
        await settleAfterLocalMutation();
        const rec = recordAccepted(header, spec.did, null);
        trace.push(`op:retractPersonal peer=${peerIdx} key=${key} cid=${rec.cid.slice(0, 12)}`);
        return rec;
      },
      syncNow,
      async allPublicCids(): Promise<readonly string[]> {
        const recs = await appCtx.store.localQuery({ to: cityDid, type: SIM_PUBLIC_TYPE, all: true });
        return recs.map((r) => r.cid.toString()).sort();
      },
      async allPersonalCids(): Promise<readonly string[]> {
        const recs = await appCtx.store.localQuery({ by: spec.did, to: spec.did, type: SIM_PERSONAL_TYPE, all: true });
        return recs.map((r) => r.cid.toString()).sort();
      },
    };
    peers.push(peer);
  }

  const computeExpectedWinners = (targetType: string, filterActorDid?: string): readonly SimProjectionItem[] => {
    const byCid = new Map<string, RecordedWrite>();
    const byPath = new Map<string, Held[]>();
    for (const w of acceptedWrites) {
      byCid.set(w.cid, w);
      if (w.type !== targetType) continue;
      if (filterActorDid !== undefined && w.by !== filterActorDid) continue;
      const pathKey = `${w.by}\u0000${w.type}\u0000${w.key}`;
      const list = byPath.get(pathKey);
      const held: Held = { cid: recordCid(w.header), header: w.header };
      if (list) list.push(held);
      else byPath.set(pathKey, [held]);
    }
    const lookup: Lookup = (id: string) => byCid.get(id)?.header;
    const expected: SimProjectionItem[] = [];
    for (const heldAtPath of byPath.values()) {
      const winner = resolvePath(heldAtPath, lookup).refersTo;
      if (!winner) continue;
      const winCid = winner.cid.toString();
      const recorded = byCid.get(winCid);
      if (!recorded || recorded.text === null) continue;
      expected.push({
        path: `${recorded.by}/${recorded.key}`,
        by: recorded.by,
        key: recorded.key,
        cid: winCid,
        at: recorded.at,
        pending: false,
        text: recorded.text,
      });
    }
    return expected.sort((a, b) => a.path.localeCompare(b.path));
  };

  const computeStateDigest = async (): Promise<string> => {
    const peerSummaries = await Promise.all(
      peers.map(async (p) => ({
        peer: p.index,
        actor: p.actorDid,
        pending: p.ctx.sync.status().pending,
        refused: p.ctx.sync.status().refused.length,
        publicBoard: p.publicBoard.getSnapshot(),
        personalNotes: p.personalNotes.getSnapshot(),
        allPublicCids: await p.allPublicCids(),
        allPersonalCids: await p.allPersonalCids(),
      })),
    );
    const hostPublicAll = hostQuery(storage, { to: cityDid, type: SIM_PUBLIC_TYPE, all: true, n: 10_000 }, { maxN: 10_000 })
      .recs.map((h) => recordCid(h).toString())
      .sort();
    const hostPublicCurrent = hostQuery(storage, { to: cityDid, type: SIM_PUBLIC_TYPE, n: 10_000 }, { maxN: 10_000 })
      .recs.map((h) => `${h.by}/${h.key}:${recordCid(h).toString()}`)
      .sort();
    return JSON.stringify({
      cityDid,
      aliceDid,
      bobDid,
      hostPublicCurrent,
      hostPublicAll,
      peers: peerSummaries,
    });
  };

  const healAndConverge = async (maxRounds = 8): Promise<ConvergenceReport> => {
    trace.push("op:heal:begin");
    await transport.waitForAllIdle();
    for (let i = 0; i < peers.length; i++) {
      transport.setOnline(i, true);
      transport.setDropRate(i, 0);
      transport.setJitterTicks(i, 0);
    }

    let rounds = 0;
    let converged = false;

    for (let round = 1; round <= maxRounds; round++) {
      rounds = round;
      for (const peer of peers) {
        await peer.syncNow();
      }
      const allClean = peers.every((p) => {
        const st = p.ctx.sync.status();
        return st.pending === 0 && !st.syncing && st.refused.length === 0;
      });
      if (!allClean) continue;

      const pubSnaps = peers.map((p) => JSON.stringify(p.publicBoard.getSnapshot()));
      const pubAllCids = await Promise.all(peers.map(async (p) => JSON.stringify(await p.allPublicCids())));
      const firstPubSnap = pubSnaps[0];
      const firstPubCids = pubAllCids[0];
      if (pubSnaps.some((s) => s !== firstPubSnap) || pubAllCids.some((c) => c !== firstPubCids)) {
        continue;
      }

      const alicePeers = peers.filter((p) => p.actorDid === aliceDid);
      const alicePersonalSnaps = alicePeers.map((p) => JSON.stringify(p.personalNotes.getSnapshot()));
      const alicePersonalCids = await Promise.all(alicePeers.map(async (p) => JSON.stringify(await p.allPersonalCids())));
      if (alicePersonalSnaps.some((s) => s !== alicePersonalSnaps[0]) || alicePersonalCids.some((c) => c !== alicePersonalCids[0])) {
        continue;
      }

      converged = true;
      break;
    }

    assertWithSeed(converged, `cluster failed to converge within ${maxRounds} rounds`, seed, trace);

    for (const peer of peers) {
      const st = peer.ctx.sync.status();
      assertWithSeed(st.pending === 0, `peer ${peer.index} still has ${st.pending} pending outbox entries`, seed, trace);
      assertWithSeed(st.refused.length === 0, `peer ${peer.index} had ${st.refused.length} refused records`, seed, trace);
    }

    const expectedPublic = computeExpectedWinners(SIM_PUBLIC_TYPE);
    const expectedPublicJson = JSON.stringify(expectedPublic);
    for (const peer of peers) {
      const actualPublic = peer.publicBoard.getSnapshot();
      assertWithSeed(
        JSON.stringify(actualPublic) === expectedPublicJson,
        `peer ${peer.index} public sim/board projection diverged: got=${JSON.stringify(actualPublic)} want=${expectedPublicJson}`,
        seed,
        trace,
      );
    }

    const hostPublicCurrentAnswer = hostQuery(storage, { to: cityDid, type: SIM_PUBLIC_TYPE, n: 10_000 }, { maxN: 10_000 });
    const hostPublicActiveMap = new Map<string, string>();
    for (const h of hostPublicCurrentAnswer.recs) {
      hostPublicActiveMap.set(`${h.by}/${h.key}`, recordCid(h).toString());
    }
    assertWithSeed(
      hostPublicActiveMap.size === expectedPublic.length,
      `host active sim/board count=${hostPublicActiveMap.size} !== expected=${expectedPublic.length}`,
      seed,
      trace,
    );
    for (const item of expectedPublic) {
      assertWithSeed(
        hostPublicActiveMap.get(item.path) === item.cid,
        `host active winner mismatch at ${item.path}: got=${hostPublicActiveMap.get(item.path)} want=${item.cid}`,
        seed,
        trace,
      );
    }

    const peersByActor = new Map<string, SimPeer[]>();
    for (const peer of peers) {
      const group = peersByActor.get(peer.actorDid);
      if (group) group.push(peer);
      else peersByActor.set(peer.actorDid, [peer]);
    }

    for (const [actorDid, group] of peersByActor) {
      const expectedPersonal = computeExpectedWinners(SIM_PERSONAL_TYPE, actorDid);
      const expectedPersonalJson = JSON.stringify(expectedPersonal);
      for (const peer of group) {
        const actualPersonal = peer.personalNotes.getSnapshot();
        assertWithSeed(
          JSON.stringify(actualPersonal) === expectedPersonalJson,
          `peer ${peer.index} (${actorDid}) personal sim/note projection diverged: got=${JSON.stringify(actualPersonal)} want=${expectedPersonalJson}`,
          seed,
          trace,
        );
        assertWithSeed(
          actualPersonal.every((item) => item.by === actorDid),
          `peer ${peer.index} personal projection leaked foreign records`,
          seed,
          trace,
        );
      }
    }

    const hostPublicAllSet = new Set(
      hostQuery(storage, { to: cityDid, type: SIM_PUBLIC_TYPE, all: true, n: 10_000 }, { maxN: 10_000 }).recs.map((h) =>
        recordCid(h).toString(),
      ),
    );
    const hostPersonalByActor = new Map<string, Set<string>>();
    for (const actorDid of peersByActor.keys()) {
      const set = new Set(
        hostQuery(storage, { by: actorDid, to: actorDid, type: SIM_PERSONAL_TYPE, all: true, n: 10_000 }, { maxN: 10_000 }).recs.map((h) =>
          recordCid(h).toString(),
        ),
      );
      hostPersonalByActor.set(actorDid, set);
    }

    const peerPublicCidSets = await Promise.all(peers.map(async (p) => new Set(await p.allPublicCids())));
    const peerPersonalCidSets = await Promise.all(peers.map(async (p) => new Set(await p.allPersonalCids())));

    for (const w of acceptedWrites) {
      if (w.type === SIM_PUBLIC_TYPE) {
        assertWithSeed(
          hostPublicAllSet.has(w.cid),
          `data loss: accepted public write cid=${w.cid} (peer=${w.peerIdx}, key=${w.key}) missing on host`,
          seed,
          trace,
        );
        for (let i = 0; i < peers.length; i++) {
          assertWithSeed(
            peerPublicCidSets[i]?.has(w.cid) === true,
            `data loss: accepted public write cid=${w.cid} (peer=${w.peerIdx}, key=${w.key}) missing on peer ${i}`,
            seed,
            trace,
          );
        }
      } else if (w.type === SIM_PERSONAL_TYPE) {
        assertWithSeed(
          hostPersonalByActor.get(w.by)?.has(w.cid) === true,
          `data loss: accepted personal write cid=${w.cid} (peer=${w.peerIdx}, key=${w.key}) missing on host`,
          seed,
          trace,
        );
        for (let i = 0; i < peers.length; i++) {
          const peer = peers[i];
          if (!peer) continue;
          const held = peerPersonalCidSets[i]?.has(w.cid) === true;
          if (peer.actorDid === w.by) {
            assertWithSeed(
              held,
              `data loss: accepted personal write cid=${w.cid} (peer=${w.peerIdx}, key=${w.key}) missing on same-DID peer ${i}`,
              seed,
              trace,
            );
          } else {
            assertWithSeed(
              !held,
              `privacy leak: personal write cid=${w.cid} of ${w.by} leaked onto peer ${i} (${peer.actorDid})`,
              seed,
              trace,
            );
          }
        }
      }
    }

    trace.push(`op:heal:converged rounds=${rounds}`);
    const firstPeer = peers[0];
    if (!firstPeer) {
      throw new Error("cluster has zero peers");
    }

    return {
      seed,
      rounds,
      cityDid,
      aliceDid,
      bobDid,
      publicBoard: firstPeer.publicBoard.getSnapshot(),
      alicePersonalNotes: firstPeer.personalNotes.getSnapshot(),
      hostPublicCids: [...hostPublicAllSet].sort(),
      telemetry: { ...transport.telemetry },
      trace: [...trace],
      stateDigest: await computeStateDigest(),
    };
  };

  return {
    seed,
    cityDid,
    aliceDid,
    bobDid,
    peers,
    transport,
    storage,
    directory,
    trace,
    acceptedWrites,
    healAndConverge,
    stateDigest: computeStateDigest,
    dispose,
  };
}

const SAMPLE_VALUES = ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"] as const;

export async function runClusterSimulation(options: RunClusterSimulationOptions): Promise<ConvergenceReport> {
  const seed = Math.trunc(options.seed);
  const steps = options.steps ?? 20;
  const peerCount = options.peerCount ?? 3;
  const rng = new SimRng(mixSeed(seed, 0x77aa));
  const cluster = await createSimCluster({ seed, peerCount });

  try {
    for (let step = 0; step < steps; step++) {
      const peerIdx = rng.below(peerCount);
      const peer = cluster.peers[peerIdx];
      if (!peer) {
        throw new Error(`missing peer ${peerIdx}`);
      }
      const action = rng.below(10);

      if (action === 0) {
        const nextOnline = !cluster.transport.isOnline(peerIdx);
        cluster.transport.setOnline(peerIdx, nextOnline);
      } else if (action === 1) {
        const pct = rng.pick([0, 25, 45, 65]);
        cluster.transport.setDropRate(peerIdx, pct);
        const ticks = rng.below(5);
        cluster.transport.setJitterTicks(peerIdx, ticks);
      } else if (action <= 4) {
        const key = rng.pick(SIM_KEYS);
        const word = rng.pick(SAMPLE_VALUES);
        await peer.putPublic(key, `${word}-s${step}-p${peerIdx}`);
      } else if (action === 5) {
        const key = rng.pick(SIM_KEYS);
        await peer.retractPublic(key);
      } else if (action <= 7) {
        const targetIdx = peer.actorDid === cluster.aliceDid ? peerIdx : rng.below(2);
        const alicePeer = cluster.peers[targetIdx];
        if (!alicePeer) {
          throw new Error(`missing alice peer ${targetIdx}`);
        }
        const key = rng.pick(SIM_KEYS);
        const word = rng.pick(SAMPLE_VALUES);
        await alicePeer.putPersonal(key, `note-${word}-s${step}-p${targetIdx}`);
      } else if (action === 8) {
        const targetIdx = rng.below(2);
        const alicePeer = cluster.peers[targetIdx];
        if (!alicePeer) {
          throw new Error(`missing alice peer ${targetIdx}`);
        }
        const key = rng.pick(SIM_KEYS);
        await alicePeer.retractPersonal(key);
      } else {
        const order = rng.shuffle(cluster.peers.map((p) => p.index));
        const subset = order.slice(0, 2 + rng.below(Math.max(1, peerCount - 1)));
        for (const idx of subset) {
          if (cluster.transport.getJitterTicks(idx) === 0) {
            cluster.transport.setJitterTicks(idx, 1 + rng.below(4));
          }
        }
        await Promise.all(
          subset.map(async (idx) => {
            const p = cluster.peers[idx];
            if (p) await p.syncNow();
          }),
        );
      }
    }

    return await cluster.healAndConverge();
  } finally {
    await cluster.dispose();
  }
}
