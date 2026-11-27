// A device and a host in one process, for the tests of the link, the store
// and the sync: the host is the real handler over a real storage, the device
// is the real services, and what lies between them is a function the test can
// cut and mend, as a network is cut and mended.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHandler, DiffSets, deliver, type HandlerOptions, LiveBus, Storage, staticKeys } from "@pol/host";
import {
  bodyCid,
  decode,
  encode,
  fromHex,
  type Header,
  type RecordInput,
  recordCid,
  type Signer,
  secretKeySigner,
  signRecord,
  type ValueMap,
} from "@pol/zu";
import { Context } from "cordis";
import {
  CityService,
  KeyService,
  LinkService,
  MemoryDb,
  ProjectionService,
  RecordClient,
  type RecordDb,
  SyncService,
  selfKey,
} from "../src/index.ts";

// RFC 8032 test keys: public, never for real data.
const ALICE_SECRET = fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60");
export const alice = secretKeySigner(ALICE_SECRET);
export const bob = secretKeySigner(fromHex("4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb"));
/** The city signs as a user like anyone (zumind 0158). */
export const city = secretKeySigner(fromHex("c5aa8df43f9f837bedb7442f31dcb7b166d38535076f094b85ce3a2e0b4458f7"));
export const ALICE = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
export const BOB = "did:zu:bobbobbobbobbobbobbobbob";
export const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
export const T = 1794528000000;
const KEYS: Record<string, string[]> = { [ALICE]: [alice.pub], [BOB]: [bob.pub], [CITY]: [city.pub] };

export const LINK = {
  origin: "http://host.test",
  deadlineMs: 400,
  downAfterMs: 30,
  retryBaseMs: 5,
  retryMaxMs: 20,
  probe: "/.well-known/zu-svc",
};
export const SYNC = {
  firstReadMs: 400,
  settleMs: 200,
  staleMs: 60_000,
  tickMs: 20,
  page: 2,
  maxPages: 1_000,
  fetchLimit: 64,
  deliverLimit: 100,
  deliverBytes: 512 * 1024,
  live: true,
  liveJitterMs: 0,
  liveQuietMs: 2_000,
  liveCarry: true,
  liveRetryMs: 500,
  liveRetryMaxMs: 30_000,
  liveSpreadMs: 0,
  liveResumeMs: 2_000,
  keepSorted: 200_000,
  city: "",
};
export const STORE = { directory: "http://directory.test", dev: false, keep: "memory", name: "test" };

export interface Made {
  readonly header: Header;
  readonly body: ValueMap | null;
  readonly id: string;
}

export async function make(signer: Signer, input: Omit<RecordInput, "body">, body: ValueMap | null): Promise<Made> {
  const header = await signRecord({ ...input, body: body ? bodyCid(body) : null }, signer);
  return { header, body, id: recordCid(header).toString() };
}

export interface Rig {
  readonly device: Context;
  readonly storage: Storage;
  readonly opts: HandlerOptions;
  /** The requests that reached the host, as "GET zu-recs". */
  readonly calls: string[];
  /** The addresses of those requests, query included. */
  readonly urls: URL[];
  /** The requests the device tried while the network was cut, as "GET zu-recs". */
  readonly tried: string[];
  /** The device's database, to open a second device on what the first one kept. */
  readonly db: RecordDb;
  /** Cuts the network, or mends it. */
  online(up: boolean): void;
  /** Gives records to the host as someone else would, without the device. */
  hostGets(...recs: Made[]): Promise<Record<string, string>>;
  /** Runs `fn` as a plugin whose row lets it sign these types. */
  granted<T>(types: readonly string[], fn: (store: RecordClient) => Promise<T>): Promise<T>;
  /** Starts another device on the same database and the same host, as the page opened again; the first is stopped. */
  reopen(): Promise<Context>;
  /** Starts one more device of the same person on the same host, with a database of its own; the first goes on running. */
  another(): Promise<Context>;
  stop(): Promise<void>;
}

export interface RigOptions {
  /** Which records the host accepts; all, by default. */
  readonly accepts?: (header: Header) => boolean;
  /** The host's word for a record just before it is kept; undefined keeps it. */
  readonly check?: NonNullable<HandlerOptions["check"]>;
  /** The host's clock is this far ahead of the device's; its answers say so in their Date. */
  readonly aheadMs?: number;
  /** The host sends no bodies along with the answers to queries. */
  readonly noBlocks?: boolean;
  /** Start with the network cut. */
  readonly offline?: boolean;
  /** No sync service: the store alone. */
  readonly storeOnly?: boolean;
  /** The device is in CITY: ctx.city is there. */
  readonly city?: boolean;
  /** How long ctx.city takes its chain for in line with the host (CityConfig.freshMs); 5 seconds when left out. */
  readonly freshMs?: number;
  /**
   * Runs as a request reaches the host, which `answer` lets answer: a response
   * given back is the answer, undefined lets the host answer as usual. `request`
   * is a copy of what was sent, to read its body from.
   */
  readonly intercept?: (
    call: string,
    url: URL,
    answer: () => Promise<Response>,
    request: Request,
  ) => Response | undefined | Promise<Response | undefined>;
  readonly sync?: Partial<typeof SYNC>;
}

export async function rig(options: RigOptions = {}): Promise<Rig> {
  const root = mkdtempSync(join(tmpdir(), "pol-sync-"));
  const storage = new Storage(root);
  const opts: HandlerOptions = {
    storage,
    keys: staticKeys(KEYS),
    live: new LiveBus(),
    liveHeartbeatMs: 50,
    // The host keeps the sets it compares, as a host run by its plugins does (host-sync).
    diffSets: new DiffSets(storage, 1_000_000),
    ...(options.accepts ? { accepts: options.accepts } : {}),
    ...(options.check ? { check: options.check } : {}),
  };
  const handler = createHandler(opts);
  const calls: string[] = [];
  const urls: URL[] = [];
  const tried: string[] = [];
  const db = new MemoryDb();
  let up = !options.offline;
  // A stream the host is still writing breaks when the network is cut, or when the device stops the request, as it
  // would on a real one.
  const cut = new Set<() => void>();
  const breakable = (res: Response, signal: AbortSignal): Response => {
    if (!res.body || !res.headers.get("content-type")?.startsWith("text/event-stream")) return res;
    const reader = res.body.getReader();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        const stop = (): void => {
          cut.delete(stop);
          void reader.cancel().catch(() => undefined);
          try {
            controller.error(new TypeError("network lost"));
          } catch {
            // closed already
          }
        };
        cut.add(stop);
        if (signal.aborted) stop();
        else signal.addEventListener("abort", stop, { once: true });
        void (async () => {
          try {
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              controller.enqueue(value);
            }
            controller.close();
          } catch {
            // the reader was cancelled, or what it read broke off: so does the stream
            stop();
          } finally {
            cut.delete(stop);
          }
        })();
      },
      cancel() {
        void reader.cancel().catch(() => undefined);
      },
    });
    return new Response(body, { status: res.status, headers: res.headers });
  };

  // What a test asks of the host's answers: a clock that is ahead, or queries answered without bodies.
  const dressed =
    (request: Request) =>
    async (res: Response): Promise<Response> => {
      let out = res;
      if (options.noBlocks && request.method === "GET" && new URL(request.url).pathname.endsWith("/zu-recs") && res.ok) {
        const answer = decode(new Uint8Array(await res.arrayBuffer())) as ValueMap;
        delete answer.blocks;
        out = new Response(encode(answer).slice(), { status: res.status, headers: res.headers });
      }
      if (options.aheadMs === undefined) return out;
      const headers = new Headers(out.headers);
      headers.set("date", new Date(Date.now() + options.aheadMs).toUTCString());
      return new Response(out.body, { status: out.status, headers });
    };

  const others: Context[] = [];
  const start = async (kept: RecordDb = db): Promise<Context> => {
    const device = new Context();
    device.on("link/fetch", (request) => {
      const url = new URL(request.url);
      const call = `${request.method} ${url.pathname.replace("/.well-known/", "").split("/")[0]}`;
      if (!up) {
        tried.push(call);
        return Promise.reject(new TypeError("fetch failed"));
      }
      calls.push(call);
      urls.push(url);
      const answer = (): Promise<Response> => handler(request);
      const sent = options.intercept ? request.clone() : request;
      return (async () => (await options.intercept?.(call, url, answer, sent)) ?? answer())()
        .then((res) => breakable(res, request.signal))
        .then(dressed(request));
    });
    device.on("store/is-key", async (by, pub) => (KEYS[by] ?? []).includes(pub));
    device.on("store/db", () => kept);
    await device.plugin(KeyService, { sensitive: [] });
    // Each device derives the key that seals from the same signing key, as the person's devices do.
    device.keys.load({ did: ALICE, signer: alice, self: selfKey(ALICE_SECRET) });
    await device.plugin(LinkService, LINK);
    await device.plugin(RecordClient, STORE);
    await device.plugin(ProjectionService);
    if (options.city) await device.plugin(CityService, { city: CITY, label: "本城", freshMs: options.freshMs ?? 5_000 });
    if (!options.storeOnly) await device.plugin(SyncService, { ...SYNC, ...options.sync });
    return device;
  };

  let device = await start();
  const self: Rig = {
    get device() {
      return device;
    },
    storage,
    opts,
    calls,
    urls,
    tried,
    db,
    online(next) {
      up = next;
      if (!next) for (const stop of [...cut]) stop();
    },
    async hostGets(...recs) {
      const blocks: ValueMap = {};
      for (const m of recs) if (m.body) blocks[bodyCid(m.body).toString()] = m.body;
      return deliver(opts, decode(encode({ recs: recs.map((m) => m.header), blocks })));
    },
    async granted(types, fn) {
      let out!: ReturnType<typeof fn>;
      await device.intercept("keys", { types }).plugin({
        name: "tester",
        inject: ["store"],
        apply(ctx: Context) {
          out = fn(ctx.store);
        },
      });
      return out;
    },
    async reopen() {
      await device.fiber.dispose();
      device = await start();
      return device;
    },
    async another() {
      const other = await start(new MemoryDb());
      others.push(other);
      return other;
    },
    async stop() {
      for (const other of others) await other.fiber.dispose();
      await device.fiber.dispose();
      storage.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
  return self;
}
