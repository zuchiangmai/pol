import { describe, expect, test } from "vitest";
import {
  type AuditEntry,
  createGenesis,
  DidResolver,
  type DidStore,
  type KeptDid,
  operationCid,
  type PlcOperation,
  RESOLVER_DEFAULTS,
  ResolveError,
  randomRotationSecret,
  randomSecretKey,
  rotationKey,
  secretKeySigner,
  updateOperation,
} from "../src/index.ts";

const DIR = "https://dir.test";
const MIN = 60_000;
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

async function person(options: { noLast?: boolean } = {}) {
  const rotation = rotationKey("p256", randomRotationSecret("p256"));
  const first = secretKeySigner(randomSecretKey()).pub;
  const { did, op } = await createGenesis({ rotation, zuKeys: [first] });
  const log: AuditEntry[] = [];
  let clock = Date.parse("2026-11-01T00:00:00Z");
  const append = (operation: PlcOperation): void => {
    clock += 1_000;
    log.push({ did, operation, cid: operationCid(operation), nullified: false, createdAt: new Date(clock).toISOString() });
  };
  append(op);
  const asked: string[] = [];
  let answer: "up" | "down" | "hang" | 503 = "up";
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    asked.push(url.slice(DIR.length + did.length + 2) || url);
    if (answer === "down") throw new TypeError("fetch failed");
    if (answer === "hang")
      return new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
    if (answer === 503) return new Response("{}", { status: 503 });
    if (url === `${DIR}/${did}/log/audit`) return Response.json(log);
    if (url === `${DIR}/${did}/log/last` && !options.noLast) return Response.json(log[log.length - 1]?.operation);
    return Response.json({ message: "not found" }, { status: 404 });
  }) as typeof globalThis.fetch;
  return {
    did,
    first,
    asked,
    fetch,
    set: (next: typeof answer) => {
      answer = next;
    },
    async add(): Promise<string> {
      const pub = secretKeySigner(randomSecretKey()).pub;
      append(await updateOperation(log[log.length - 1]?.operation as PlcOperation, { zuKeys: [first, pub] }, rotation));
      return pub;
    },
    async replace(): Promise<{ pub: string; at: number }> {
      const pub = secretKeySigner(randomSecretKey()).pub;
      append(await updateOperation(log[log.length - 1]?.operation as PlcOperation, { zuKeys: [pub] }, rotation));
      return { pub, at: clock };
    },
  };
}

function memoryStore(): DidStore & { rows: Map<string, KeptDid> } {
  const rows = new Map<string, KeptDid>();
  return {
    rows,
    get: async (did) => rows.get(did),
    put: async (kept) => {
      rows.set(kept.did, structuredClone(kept));
    },
    delete: async (did) => {
      rows.delete(did);
    },
  };
}

describe("DidResolver: the cache", () => {
  test("requests for the same DID at the same time are one request", async () => {
    const p = await person();
    const r = new DidResolver({ directory: DIR, fetch: p.fetch });
    const answers = await Promise.all(Array.from({ length: 50 }, () => r.isKeyOf(p.did, p.first, 0)));
    expect(answers.every(Boolean)).toBe(true);
    expect(p.asked).toEqual(["log/audit"]);
  });

  test("an answer is used for ttlMs; then /log/last says whether the log changed, and only a change reads it again", async () => {
    let now = 0;
    const p = await person();
    const r = new DidResolver({ directory: DIR, fetch: p.fetch, now: () => now });
    expect(await r.isCurrentKey(p.did, p.first)).toBe(true);
    now = RESOLVER_DEFAULTS.ttlMs - 1;
    expect(await r.isCurrentKey(p.did, p.first)).toBe(true);
    expect(p.asked).toEqual(["log/audit"]);
    now = RESOLVER_DEFAULTS.ttlMs;
    expect(await r.isCurrentKey(p.did, p.first)).toBe(true);
    expect(p.asked).toEqual(["log/audit", "log/last"]);
    now += RESOLVER_DEFAULTS.ttlMs - 1;
    await r.identity(p.did);
    expect(p.asked).toHaveLength(2);
  });

  test("a key replaced is seen once ttlMs has passed: it no longer authenticates, nor signs records after the removal", async () => {
    let now = 0;
    const p = await person();
    const r = new DidResolver({ directory: DIR, fetch: p.fetch, now: () => now });
    expect(await r.isCurrentKey(p.did, p.first)).toBe(true);
    const { pub, at } = await p.replace();
    expect(await r.isCurrentKey(p.did, p.first)).toBe(true);
    now = RESOLVER_DEFAULTS.ttlMs;
    expect(await r.isCurrentKey(p.did, p.first)).toBe(false);
    expect(await r.isCurrentKey(p.did, pub)).toBe(true);
    expect(await r.isKeyOf(p.did, p.first, at)).toBe(true);
    expect(await r.isKeyOf(p.did, p.first, at + 1)).toBe(false);
    expect(p.asked).toEqual(["log/audit", "log/last", "log/audit"]);
  });

  test("identity with `check` asks within ttlMs too (a city that may have moved), and uses what is held when it cannot", async () => {
    const p = await person();
    const r = new DidResolver({ directory: DIR, fetch: p.fetch });
    await r.identity(p.did);
    await r.identity(p.did, { check: true });
    expect(p.asked).toEqual(["log/audit", "log/last"]);
    p.set("down");
    expect((await r.identity(p.did, { check: true })).keys).toEqual([p.first]);
  });

  test("a key not in the answer held is looked for at once: one request, no /log/last", async () => {
    const p = await person();
    const r = new DidResolver({ directory: DIR, fetch: p.fetch, refreshMs: 0 });
    await r.identity(p.did);
    const pub = await p.add();
    expect(await r.isKeyOf(p.did, pub, 0)).toBe(true);
    expect(p.asked).toEqual(["log/audit", "log/audit"]);
  });

  test("with default refreshMs, a newly added key is found right after a positive hit while bogus keys are throttled", async () => {
    let now = 0;
    const p = await person();
    const r = new DidResolver({ directory: DIR, fetch: p.fetch, now: () => now });
    expect(await r.isCurrentKey(p.did, p.first)).toBe(true);
    expect(p.asked).toEqual(["log/audit"]);

    now = 500;
    const added = await p.add();
    expect(await r.isCurrentKey(p.did, added)).toBe(true);
    expect(await r.isKeyOf(p.did, added, 0)).toBe(true);
    expect(p.asked).toEqual(["log/audit", "log/audit"]);

    now = 600;
    const bogusA = secretKeySigner(randomSecretKey()).pub;
    const bogusB = secretKeySigner(randomSecretKey()).pub;
    expect(await r.isCurrentKey(p.did, bogusA)).toBe(false);
    expect(await r.isCurrentKey(p.did, bogusB)).toBe(false);
    expect(await r.isKeyOf(p.did, bogusB, 0)).toBe(false);
    expect(p.asked).toEqual(["log/audit", "log/audit", "log/audit"]);

    now = 600 + RESOLVER_DEFAULTS.refreshMs - 1;
    expect(await r.isCurrentKey(p.did, bogusB)).toBe(false);
    expect(p.asked).toHaveLength(3);

    now = 600 + RESOLVER_DEFAULTS.refreshMs;
    expect(await r.isCurrentKey(p.did, bogusB)).toBe(false);
    expect(p.asked).toHaveLength(4);

    let coldNow = 0;
    const coldPerson = await person();
    const coldResolver = new DidResolver({ directory: DIR, fetch: coldPerson.fetch, now: () => coldNow });
    expect(await coldResolver.isCurrentKey(coldPerson.did, bogusA)).toBe(false);
    coldNow = RESOLVER_DEFAULTS.refreshMs - 1;
    expect(await coldResolver.isCurrentKey(coldPerson.did, bogusB)).toBe(false);
    expect(coldPerson.asked).toEqual(["log/audit"]);
  });

  test("a directory that cannot be reached: an answer younger than maxStaleMs is used, an older one is not", async () => {
    let now = 0;
    const p = await person();
    const r = new DidResolver({ directory: DIR, fetch: p.fetch, now: () => now, maxStaleMs: 60 * MIN, retryMs: 0 });
    await r.identity(p.did);
    p.set("down");
    now = 59 * MIN;
    expect(await r.isKeyOf(p.did, p.first, 0)).toBe(true);
    p.set(503);
    expect(await r.isKeyOf(p.did, p.first, 0)).toBe(true);
    now = 60 * MIN;
    await expect(r.isKeyOf(p.did, p.first, 0)).rejects.toMatchObject({ failure: "unavailable" });
    p.set("up");
    expect(await r.isKeyOf(p.did, p.first, 0)).toBe(true);
  });

  test("a key that must be current (signed calls, logins) takes a stale answer for 1 hour; a record's key for 24 hours", async () => {
    let now = 0;
    const p = await person();
    const r = new DidResolver({ directory: DIR, fetch: p.fetch, now: () => now, retryMs: 0 });
    await r.identity(p.did);
    p.set("down");
    now = RESOLVER_DEFAULTS.maxStaleAuthMs - 1;
    expect(await r.isCurrentKey(p.did, p.first)).toBe(true);
    now = RESOLVER_DEFAULTS.maxStaleAuthMs;
    await expect(r.isCurrentKey(p.did, p.first)).rejects.toMatchObject({ failure: "unavailable" });
    expect(await r.isKeyOf(p.did, p.first, 0)).toBe(true);
    now = RESOLVER_DEFAULTS.maxStaleMs;
    await expect(r.isKeyOf(p.did, p.first, 0)).rejects.toMatchObject({ failure: "unavailable" });
  });

  test("a key not in a stale answer is not taken as absent: the check fails as unavailable, to be made again later", async () => {
    let now = 0;
    const p = await person();
    const r = new DidResolver({ directory: DIR, fetch: p.fetch, now: () => now, refreshMs: 0 });
    await r.identity(p.did);
    const pub = await p.add();
    p.set("down");
    now = RESOLVER_DEFAULTS.ttlMs;
    await expect(r.isKeyOf(p.did, pub, 0)).rejects.toBeInstanceOf(ResolveError);
    await expect(r.isCurrentKey(p.did, pub)).rejects.toMatchObject({ failure: "unavailable" });
  });

  test("a directory that does not answer in timeoutMs: the request is given up, and an answer held is used", async () => {
    const p = await person();
    const r = new DidResolver({ directory: DIR, fetch: p.fetch, timeoutMs: 30, ttlMs: 0 });
    await r.identity(p.did);
    p.set("hang");
    const started = Date.now();
    expect(await r.isCurrentKey(p.did, p.first)).toBe(true);
    expect(Date.now() - started).toBeLessThan(1_000);
    const other = new DidResolver({ directory: DIR, fetch: p.fetch, timeoutMs: 30 });
    await expect(other.identity(p.did)).rejects.toMatchObject({ failure: "unavailable", message: /within 30 ms/ });
  });

  test("a fetch that does not heed the abort signal is not waited for either", async () => {
    const p = await person();
    const never = (() => new Promise<Response>(() => undefined)) as typeof globalThis.fetch;
    const r = new DidResolver({ directory: DIR, fetch: never, timeoutMs: 20 });
    await expect(r.identity(p.did)).rejects.toMatchObject({ failure: "unavailable" });
  });

  test("after the directory could not be reached it is not asked for retryMs: held answers are used, others fail at once", async () => {
    let now = 0;
    const a = await person();
    const b = await person();
    const fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
      String(input).includes(a.did) ? a.fetch(input, init) : b.fetch(input, init)) as typeof globalThis.fetch;
    const r = new DidResolver({ directory: DIR, fetch, now: () => now, retryMs: 10_000 });
    await r.identity(a.did);
    a.set("down");
    b.set("down");
    now = RESOLVER_DEFAULTS.ttlMs;
    expect(await r.isCurrentKey(a.did, a.first)).toBe(true);
    await expect(r.identity(b.did)).rejects.toMatchObject({ failure: "unavailable" });
    expect([a.asked.length, b.asked.length]).toEqual([2, 0]);
    a.set("up");
    b.set("up");
    now += 9_999;
    await expect(r.identity(b.did)).rejects.toMatchObject({ failure: "unavailable", message: /a moment ago/ });
    now += 1;
    expect(await r.isCurrentKey(b.did, b.first)).toBe(true);
  });

  test("what was read is kept in the store: a resolver started later answers from it, with no request in ttlMs", async () => {
    let now = 0;
    const p = await person();
    const store = memoryStore();
    await new DidResolver({ directory: DIR, fetch: p.fetch, now: () => now, store }).identity(p.did);
    await settled();
    expect(store.rows.get(p.did)).toMatchObject({ v: 1, did: p.did, directory: DIR, keys: [p.first] });
    const again = new DidResolver({ directory: DIR, fetch: p.fetch, now: () => now, store });
    expect(await again.isCurrentKey(p.did, p.first)).toBe(true);
    expect(p.asked).toEqual(["log/audit"]);
    p.set("down");
    now = 2 * RESOLVER_DEFAULTS.ttlMs;
    const offline = new DidResolver({ directory: DIR, fetch: p.fetch, now: () => now, store });
    expect(await offline.isKeyOf(p.did, p.first, 0)).toBe(true);
  });

  test("what the store keeps of another directory, or in another shape, is not used", async () => {
    const p = await person();
    const kept = (x: unknown): DidStore => ({ get: async () => x, put: async () => undefined, delete: async () => undefined });
    const theirs = {
      v: 1,
      did: p.did,
      directory: "https://other.test",
      fetchedAt: 0,
      keys: [],
      handles: [],
      services: {},
      active: true,
      removedAt: [],
    };
    const r = new DidResolver({ directory: DIR, fetch: p.fetch, now: () => 0, store: kept(theirs) });
    expect(await r.isCurrentKey(p.did, p.first)).toBe(true);
    const damaged = kept({ ...theirs, directory: DIR, keys: "z" });
    expect((await new DidResolver({ directory: DIR, fetch: p.fetch, now: () => 0, store: damaged }).identity(p.did)).keys).toEqual([
      p.first,
    ]);
    expect(p.asked).toEqual(["log/audit", "log/audit"]);
  });

  test("a store that fails is read as empty, and the resolver goes on", async () => {
    const p = await person();
    const broken: DidStore = {
      get: () => Promise.reject(new Error("no storage")),
      put: () => {
        throw new Error("full");
      },
      delete: () => Promise.reject(new Error("no storage")),
    };
    const r = new DidResolver({ directory: DIR, fetch: p.fetch, store: broken });
    expect(await r.isCurrentKey(p.did, p.first)).toBe(true);
  });

  test("a DID the directory no longer has is forgotten, here and in the store", async () => {
    let now = 0;
    const p = await person();
    const store = memoryStore();
    const r = new DidResolver({ directory: DIR, fetch: p.fetch, now: () => now, store });
    await r.identity(p.did);
    await settled();
    expect(store.rows.has(p.did)).toBe(true);
    const gone = new DidResolver({ directory: DIR, fetch: (async () => new Response("{}", { status: 404 })) as typeof fetch, store });
    now = RESOLVER_DEFAULTS.ttlMs;
    expect(await gone.isCurrentKey(p.did, p.first)).toBe(false);
    await settled();
    expect(store.rows.has(p.did)).toBe(false);
  });

  test("a directory that does not answer /log/last: the log is read whole, and /log/last is not asked again", async () => {
    let now = 0;
    const p = await person({ noLast: true });
    const r = new DidResolver({ directory: DIR, fetch: p.fetch, now: () => now, ttlMs: 10 });
    await r.identity(p.did);
    now = 10;
    await r.identity(p.did);
    now = 20;
    await r.identity(p.did);
    expect(p.asked).toEqual(["log/audit", "log/last", "log/audit", "log/audit"]);
  });

  test("memory holds `held` answers; the store the others", async () => {
    const a = await person();
    const b = await person();
    const fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
      String(input).includes(a.did) ? a.fetch(input, init) : b.fetch(input, init)) as typeof globalThis.fetch;
    const store = memoryStore();
    const r = new DidResolver({ directory: DIR, fetch, store, held: 1 });
    await r.identity(a.did);
    await r.identity(b.did);
    await settled();
    expect(await r.isCurrentKey(a.did, a.first)).toBe(true);
    expect([a.asked.length, b.asked.length]).toEqual([1, 1]);
  });
});
