// Host relay plugin `zutalk` (`@pol/svc-zutalk`): watches a city's person stores
// for coordinator-signed `talk/grant` records (and their removal tombstones)
// addressed to the operated city, and delivers `{ record, body? }` JSON payloads
// to `${config.server}/grants` (`zutalk-server`).
//
// Why a host row: browsers inside `pol` cannot `POST` cross-origin JSON to
// `zutalk-server` (which serves no CORS headers), and coordinators may sign
// grants while offline; syncing `talk/grant` to the city's `pol` host lets this
// row forward every current grant path server-to-server with retry and disk
// deduplication (`<data>/zutalk/<city>.json`, mode 0600).

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ConfigIssue, field, fields } from "@pol/boot/config";
import type { Storage } from "@pol/host";
import type {} from "@pol/host/cities";
import type {} from "@pol/host/records";
import { operatedCity } from "@pol/svc-kit";
import { Cid, decode, hasRole, heldAt, type Json, resolvePath, toJson, type Value, type ValueMap } from "@pol/zu";
import type { Context } from "cordis";

export const name = "zutalk";
export const inject = ["cities", "records"];

export const GRANT_TYPE = "talk/grant";

export interface Config {
  /** Origin or base URL of `zutalk-server` whose `/grants` route accepts `talk/grant` deliveries. */
  readonly server: string;
  /** Interval in milliseconds between background retry sweeps when a delivery fails. */
  readonly retryMs: number;
  /** Per-request HTTP timeout in milliseconds when posting to `/grants`. */
  readonly timeoutMs: number;
}

function serverField(fallback: string): (value: unknown) => string {
  const read = field.string(fallback);
  return (value) => {
    const raw = read(value).trim().replace(/\/+$/, "");
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      throw new ConfigIssue("must be an http(s) URL");
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new ConfigIssue("must use http or https");
    }
    return raw;
  };
}

export const Config = fields<Config>({
  server: serverField("https://zutalk.exe.xyz"),
  retryMs: field.integer(1_000, 3_600_000, 60_000),
  timeoutMs: field.integer(500, 60_000, 15_000),
});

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

export type SendOutcome = "delivered" | "rejected" | "retry";

export interface RelayOptions {
  readonly collect: () => readonly GrantDelivery[];
  readonly store: DeliveredStore;
  readonly send: (delivery: GrantDelivery) => Promise<SendOutcome>;
  readonly retryMs: number;
  readonly log?: (message: string) => void;
}

export interface GrantRelay {
  /** Runs one serialized delivery pass and resolves with the count of newly delivered records. */
  flush(): Promise<number>;
  /** Schedules an immediate background pass. */
  soon(): void;
  /** Starts the initial pass and background retry timer; returns a disposer. */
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

  const runOnce = async (): Promise<number> => {
    let delivered = 0;
    let needsRetry = false;
    const seen = options.store.read();
    for (const item of options.collect()) {
      if (closed) break;
      if (seen.has(item.cid)) continue;
      const outcome = await options.send(item);
      if (outcome === "delivered") {
        options.store.add(item.cid);
        delivered += 1;
      } else if (outcome === "rejected") {
        options.log?.(`zutalk server rejected malformed grant ${item.cid}`);
        options.store.add(item.cid);
      } else {
        needsRetry = true;
      }
    }
    if (needsRetry) scheduleRetry();
    return delivered;
  };

  const flush = (): Promise<number> => {
    if (closed) return Promise.resolve(0);
    if (running) {
      queued = true;
      return running;
    }
    const task = (async () => {
      let total = 0;
      do {
        queued = false;
        total += await runOnce();
      } while (queued && !closed);
      return total;
    })().finally(() => {
      running = undefined;
    });
    running = task;
    return task;
  };

  return {
    flush,
    soon() {
      if (!closed) void flush();
    },
    start() {
      closed = false;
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

export function apply(ctx: Context, config: Config): void {
  const city = operatedCity(ctx, name);
  const storage = ctx.records.storage;
  const logger = ctx.logger("zutalk");
  const store = fileDeliveredStore(join(storage.root, "zutalk"), city);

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

  const maySign = (by: string, at: number): boolean => {
    const state = ctx.cities.state(city);
    if (hasRole(state, by, "coordinator")) return true;
    return heldAt(ctx.cities.terms(city), by, "coordinator", at);
  };

  const relay = createGrantRelay({
    collect: () => collectGrantDeliveries(storage, city, maySign, coordinatorHolders()),
    store,
    send: (delivery) => postGrant(config.server, config.timeoutMs, delivery),
    retryMs: config.retryMs,
    log: (msg) => logger.warn(msg),
  });

  ctx.effect(() => relay.start(), "zutalk.relay");
  ctx.on("records/kept", (header) => {
    if (header.to === city && (header.type === GRANT_TYPE || header.type === "city/role")) {
      relay.soon();
    }
  });
}
