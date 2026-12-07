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

const ALICE_SECRET = fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60");
export const alice = secretKeySigner(ALICE_SECRET);
export const bob = secretKeySigner(fromHex("4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb"));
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
  readonly calls: string[];
  readonly urls: URL[];
  readonly tried: string[];
  readonly db: RecordDb;
  online(up: boolean): void;
  hostGets(...recs: Made[]): Promise<Record<string, string>>;
  granted<T>(types: readonly string[], fn: (store: RecordClient) => Promise<T>): Promise<T>;
  reopen(): Promise<Context>;
  another(): Promise<Context>;
  stop(): Promise<void>;
}

export interface RigOptions {
  readonly accepts?: (header: Header) => boolean;
  readonly check?: NonNullable<HandlerOptions["check"]>;
  readonly aheadMs?: number;
  readonly noBlocks?: boolean;
  readonly offline?: boolean;
  readonly storeOnly?: boolean;
  readonly city?: boolean;
  readonly freshMs?: number;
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
  const cut = new Set<() => void>();
  const streaming = new Set<Request>();
  const breakable = (res: Response, request: Request, sent: Request): Response => {
    if (!res.body || !res.headers.get("content-type")?.startsWith("text/event-stream")) return res;
    const signal = request.signal;
    const reader = res.body.getReader();
    streaming.add(request);
    streaming.add(sent);
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        const stop = (): void => {
          cut.delete(stop);
          void reader.cancel().catch(() => undefined);
          try {
            controller.error(new TypeError("network lost"));
          } catch {}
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
            stop();
          } finally {
            cut.delete(stop);
            streaming.delete(request);
            streaming.delete(sent);
          }
        })();
      },
      cancel() {
        void reader.cancel().catch(() => undefined);
      },
    });
    return new Response(body, { status: res.status, headers: res.headers });
  };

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
        .then((res) => breakable(res, request, sent))
        .then(dressed(request));
    });
    device.on("store/is-key", async (by, pub) => (KEYS[by] ?? []).includes(pub));
    device.on("store/db", () => kept);
    await device.use(KeyService, { sensitive: [] });
    device.keys.load({ did: ALICE, signer: alice, self: selfKey(ALICE_SECRET) });
    await device.use(LinkService, LINK);
    await device.use(RecordClient, STORE);
    await device.use(ProjectionService);
    if (options.city) await device.use(CityService, { city: CITY, label: "本城", freshMs: options.freshMs ?? 5_000 });
    if (!options.storeOnly) await device.use(SyncService, { ...SYNC, ...options.sync });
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
      await device.intercept("keys", { types }).use({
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
