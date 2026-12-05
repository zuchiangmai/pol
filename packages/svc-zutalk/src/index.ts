import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ConfigIssue, field, fields } from "@pol/boot/config";
import type { Storage } from "@pol/host";
import type {} from "@pol/host/cities";
import type {} from "@pol/host/quota";
import type {} from "@pol/host/records";
import { CityServiceHub, cityKeys, followKey, isWho, KeyState, operatedCity, readKey, whoField } from "@pol/svc-kit";
import { Cid, decode, hasRole, heldAt, type Json, resolvePath, toJson, type Value, type ValueMap } from "@pol/zu";
import type { Context } from "cordis";
import { description } from "./contract.ts";
import {
  type ActiveGrantPurse,
  type AsyncChargeReceipt,
  type BalanceReport,
  type CityOverviewReport,
  type GrantBalanceView,
  LedgerBook,
  nextUtcMidnightMs,
  nextUtcMonthMs,
  type RecipientUsageView,
} from "./ledger.ts";
import { moneySource, registerZutalkMeters, TALK_GRANT_TYPE } from "./meters.ts";
import {
  activeGrantMicrosFor,
  collectActiveGrants,
  type ZutalkMeters,
  type ZutalkProviderOptions,
  type ZutalkServiceConfig,
  zutalkLedger,
  zutalkProvider,
} from "./provider.ts";

export type {
  ActiveGrantPurse,
  AsyncChargeReceipt,
  BalanceReport,
  CityOverviewReport,
  GrantBalanceView,
  RecipientUsageView,
  ZutalkMeters,
  ZutalkProviderOptions,
  ZutalkServiceConfig,
};
export {
  activeGrantMicrosFor,
  collectActiveGrants,
  description,
  LedgerBook,
  moneySource,
  nextUtcMidnightMs,
  nextUtcMonthMs,
  registerZutalkMeters,
  zutalkLedger,
  zutalkProvider,
};

export const name = "zutalk";
export const inject = ["svc", "cities", "records", "quota"];

export const GRANT_TYPE = TALK_GRANT_TYPE;

/** Configuration schema for `@pol/svc-zutalk`. */
export type Config = ZutalkServiceConfig;

function optionalServerField(fallback: string): (value: unknown) => string {
  const read = field.string(fallback);
  return (value) => {
    const raw = read(value).trim().replace(/\/+$/, "");
    if (raw === "") return "";
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      throw new ConfigIssue("must be empty or an http(s) URL");
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new ConfigIssue("must use http or https");
    }
    return raw;
  };
}

export const Config = fields<Config>({
  server: optionalServerField(""),
  retryMs: field.integer(1_000, 3_600_000, 60_000),
  timeoutMs: field.integer(500, 120_000, 15_000),
  who: whoField("resident"),
  sonioxBase: field.string("https://api.soniox.com"),
  sonioxKeyEnv: field.string("SONIOX_API_KEY"),
  asyncModel: field.string("stt-async-v6"),
  aiBase: field.string("https://api.deepseek.com"),
  aiModel: field.string("deepseek-flash"),
  aiKeyEnv: field.string("DEEPSEEK_API_KEY"),
  microsPerSecond: field.integer(1, 10_000, 50),
  residentMonthlyMicros: field.integer(0, 500_000_000, 3_600_000),
  asyncMicrosPerSecond: field.integer(1, 10_000, 28),
  sonioxPerDay: field.integer(0, 100_000, 40),
  citySonioxPerDay: field.integer(0, 1_000_000, 400),
  aiPerDay: field.integer(0, 100_000, 60),
  cityAiPerDay: field.integer(0, 1_000_000, 600),
  maxOpenLanes: field.integer(1, 500, 32),
  maxMintConcurrency: field.integer(1, 64, 8),
  maxAsyncRunning: field.integer(1, 64, 4),
  maxAiRunning: field.integer(1, 64, 8),
  maxAudioBytes: field.integer(1_024, 2_000_000_000, 512 * 1024 * 1024),
  waitMs: field.integer(1_000, 86_400_000, 3_600_000),
  pollMs: field.integer(10, 60_000, 2_000),
  keepMs: field.integer(1_000, 7 * 86_400_000, 6 * 3_600_000),
});

/** Signed `talk/grant` delivery item for optional external relay. */
export interface GrantDelivery {
  readonly cid: string;
  readonly by: string;
  readonly key: string;
  readonly at: number;
  readonly payload: {
    readonly record: Json;
    readonly body?: Json;
  };
}

/** Deduplication store for delivered `talk/grant` CIDs. */
export interface DeliveredStore {
  read(): ReadonlySet<string>;
  add(cid: string): void;
}

function isValueMap(value: Value | undefined): value is ValueMap {
  return typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Uint8Array) && !Cid.isCid(value);
}

function isGrantShape(body: ValueMap): boolean {
  const { to, cents, until } = body;
  return (
    typeof to === "string" &&
    to.startsWith("did:") &&
    typeof cents === "number" &&
    Number.isSafeInteger(cents) &&
    cents > 0 &&
    typeof until === "number" &&
    Number.isSafeInteger(until) &&
    until > 0
  );
}

/**
 * Collects the current winning `talk/grant` record (live grant or removal tombstone)
 * at each `(by, "talk/grant", key)` path addressed to `city` and signed by an
 * authorized coordinator, ordered oldest `at` first.
 */
export function collectGrantDeliveries(
  storage: Storage,
  city: string,
  maySign: (by: string, at: number) => boolean,
  extraHolders: Iterable<string> = [],
): GrantDelivery[] {
  const stores = new Map<string, ReturnType<Storage["existing"]>>();
  for (const store of storage.holders({ type: GRANT_TYPE, to: city })) {
    stores.set(store.did, store);
  }
  for (const did of extraHolders) {
    if (!stores.has(did)) stores.set(did, storage.existing(did));
  }

  const out: GrantDelivery[] = [];
  for (const [did, store] of stores) {
    if (!store) continue;
    const keys = new Set<string>();
    for (const { header } of store.select({ type: GRANT_TYPE, to: city })) {
      keys.add(header.key);
    }
    for (const key of keys) {
      const top = resolvePath(store.atPath(GRANT_TYPE, key), storage.lookup).current[0];
      if (!top || top.header.to !== city) continue;
      const at = Number(top.header.at);
      if (!Number.isSafeInteger(at) || !maySign(did, at)) continue;

      if (top.header.body === null) {
        out.push({
          cid: top.cid.toString(),
          by: did,
          key,
          at,
          payload: { record: toJson(top.header) },
        });
        continue;
      }

      const bytes = store.getBody(top.header.body);
      if (!bytes) continue;
      let decoded: Value;
      try {
        decoded = decode(bytes);
      } catch {
        continue;
      }
      if (!isValueMap(decoded) || !isGrantShape(decoded)) continue;
      out.push({
        cid: top.cid.toString(),
        by: did,
        key,
        at,
        payload: { record: toJson(top.header), body: toJson(decoded) },
      });
    }
  }

  return out.sort((a, b) => a.at - b.at || (a.cid < b.cid ? -1 : a.cid > b.cid ? 1 : 0));
}

function safeFileKey(city: string): string {
  return encodeURIComponent(city);
}

/** Persists delivered `talk/grant` CIDs under `<folder>/<city>.json` with `0600` mode. */
export function fileDeliveredStore(folder: string, city: string): DeliveredStore {
  const file = join(folder, `${safeFileKey(city)}.json`);
  let cache: Set<string> | undefined;

  const load = (): Set<string> => {
    if (cache) return cache;
    if (!existsSync(file)) {
      cache = new Set();
      return cache;
    }
    try {
      const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
      const cids = Array.isArray((parsed as { cids?: unknown } | null)?.cids)
        ? (parsed as { cids: unknown[] }).cids.filter((x): x is string => typeof x === "string")
        : [];
      cache = new Set(cids);
    } catch {
      cache = new Set();
    }
    return cache;
  };

  const save = (set: Set<string>): void => {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ cids: [...set] })}\n`, { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, file);
  };

  return {
    read: () => load(),
    add(cid) {
      const set = load();
      if (set.has(cid)) return;
      set.add(cid);
      save(set);
    },
  };
}

/** Delivery outcome of posting one `talk/grant` record. */
export type SendOutcome = "delivered" | "rejected" | "retry";

/** Options for `createGrantRelay`. */
export interface RelayOptions {
  readonly collect: () => readonly GrantDelivery[];
  readonly store: DeliveredStore;
  readonly send: (delivery: GrantDelivery) => Promise<SendOutcome>;
  readonly retryMs: number;
  readonly log?: (message: string) => void;
}

/** Background `talk/grant` relay controller. */
export interface GrantRelay {
  flush(): Promise<number>;
  soon(): void;
  start(): () => void;
}

/** Posts one `GrantDelivery` to `${server}/grants`. */
export async function postGrant(server: string, timeoutMs: number, delivery: GrantDelivery): Promise<SendOutcome> {
  try {
    const res = await fetch(`${server.replace(/\/+$/, "")}/grants`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(delivery.payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.ok) return "delivered";
    if (res.status === 400) return "rejected";
    return "retry";
  } catch {
    return "retry";
  }
}

/** Creates a serialized `talk/grant` relay with disk deduplication and retry timer. */
export function createGrantRelay(options: RelayOptions): GrantRelay {
  let closed = false;
  let running: Promise<number> | undefined;
  let queued = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const scheduleRetry = (): void => {
    if (closed || timer !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      if (!closed) void flush();
    }, options.retryMs);
    timer.unref?.();
  };

  const pass = async (): Promise<number> => {
    const delivered = options.store.read();
    const items = options.collect();
    let count = 0;
    let needsRetry = false;

    for (const item of items) {
      if (closed) break;
      if (delivered.has(item.cid)) continue;
      const outcome = await options.send(item);
      if (outcome === "delivered") {
        options.store.add(item.cid);
        count += 1;
      } else if (outcome === "rejected") {
        options.log?.(`zutalk server rejected malformed grant ${item.cid}`);
        options.store.add(item.cid);
      } else {
        needsRetry = true;
      }
    }

    if (needsRetry) scheduleRetry();
    return count;
  };

  const flush = (): Promise<number> => {
    if (closed) return Promise.resolve(0);
    if (running) {
      queued = true;
      return running;
    }
    const run = async (): Promise<number> => {
      let total = 0;
      do {
        queued = false;
        total += await pass();
      } while (queued && !closed);
      return total;
    };
    running = run().finally(() => {
      running = undefined;
    });
    return running;
  };

  return {
    flush,
    soon() {
      if (!closed) void flush();
    },
    start() {
      void flush();
      return () => {
        closed = true;
        if (timer !== undefined) {
          clearTimeout(timer);
          timer = undefined;
        }
      };
    },
  };
}

function bindCityKey(ctx: Context, store: ReturnType<typeof cityKeys>, keyName: string, keyEnv: string): KeyState {
  const keys = new KeyState(readKey(keyEnv));
  keys.setOwn(store.read(keyName));
  followKey(ctx, keyName, keys, store);
  return keys;
}

/** Registers the `zutalk` service on `ctx.svc` and optionally relays `talk/grant` records when `config.server` is set. */
export function apply(ctx: Context, config: Config): void {
  const city = operatedCity(ctx, name);
  const { storage } = ctx.records;
  const root = storage.root;
  const logger = ctx.logger(name);

  const store = cityKeys(root, city);
  const sttKeys = bindCityKey(ctx, store, "stt", config.sonioxKeyEnv);
  const aiKeys = bindCityKey(ctx, store, "ai", config.aiKeyEnv);
  const hub = new CityServiceHub({ root, city, timeoutMs: Math.max(config.timeoutMs, 60_000), warn: (msg) => logger.warn(msg) });
  hub.bindContext(ctx);

  const coordinatorHolders = (): string[] => {
    const state = ctx.cities.state(city);
    const terms = ctx.cities.terms(city);
    const dids = new Set<string>();
    for (const [who, roles] of state.roles) {
      if (roles.has("coordinator")) dids.add(who);
    }
    for (const term of terms) {
      if (term.role === "coordinator") dids.add(term.who);
    }
    return [...dids];
  };

  const maySignGrant = (by: string, at: number): boolean => {
    const state = ctx.cities.state(city);
    if (hasRole(state, by, "coordinator")) return true;
    return heldAt(ctx.cities.terms(city), by, "coordinator", at);
  };

  const ledger = zutalkLedger(storage, city, config, Date.now, (msg) => logger.warn(msg));
  const meters = registerZutalkMeters(ctx.quota, config, ledger, (now) => collectActiveGrants(storage, city, maySignGrant, now));

  ctx.svc.provide(
    city,
    zutalkProvider({
      config,
      storage,
      city,
      sttKeys,
      aiKeys,
      hub,
      ledger,
      meters,
      is: (asker, who) => isWho(ctx, city, asker, who),
      maySignGrant,
      warn: (msg) => logger.warn(msg),
    }),
  );

  if (config.server !== "") {
    const deliveredStore = fileDeliveredStore(join(root, "zutalk"), city);
    const relay = createGrantRelay({
      collect: () => collectGrantDeliveries(storage, city, maySignGrant, coordinatorHolders()),
      store: deliveredStore,
      send: (delivery) => postGrant(config.server, config.timeoutMs, delivery),
      retryMs: config.retryMs,
      log: (msg) => logger.warn(msg),
    });

    ctx.on("records/kept", (header) => {
      if (header.to === city && (header.type === GRANT_TYPE || header.type === "city/role")) {
        relay.soon();
      }
    });
    ctx.effect(() => relay.start(), "zutalk.relay");
  }
}
