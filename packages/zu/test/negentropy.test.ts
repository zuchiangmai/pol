import { createHash } from "node:crypto";
import { describe, expect, test } from "vitest";
import {
  bodyCid,
  type DiffFilter,
  DiffRequestError,
  diffWithHost,
  fromHex,
  NEGENTROPY_V1,
  Negentropy,
  NegentropyError,
  NegentropyIndex,
  type NegentropyItem,
  NegentropyStorage,
  type NegentropyView,
  recordCid,
  recordCidOfId,
  recordItem,
  secretKeySigner,
  signRecord,
  toHex,
} from "../src/index.ts";

function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomId(rand: () => number): Uint8Array {
  const id = new Uint8Array(32);
  for (let i = 0; i < 32; i++) id[i] = Math.floor(rand() * 256);
  return id;
}

interface Sets {
  client: NegentropyItem[];
  server: NegentropyItem[];
  onlyClient: Set<string>;
  onlyServer: Set<string>;
}

function sets(seed: number, shared: number, onlyClient: number, onlyServer: number, time: (rand: () => number) => bigint): Sets {
  const rand = random(seed);
  const item = (): NegentropyItem => ({ timestamp: time(rand), id: randomId(rand) });
  const both = Array.from({ length: shared }, item);
  const mine = Array.from({ length: onlyClient }, item);
  const theirs = Array.from({ length: onlyServer }, item);
  return {
    client: [...both, ...mine],
    server: [...both, ...theirs],
    onlyClient: new Set(mine.map((i) => toHex(i.id))),
    onlyServer: new Set(theirs.map((i) => toHex(i.id))),
  };
}

function reconcile(client: NegentropyItem[], server: NegentropyItem[], clientLimit = 0, serverLimit = 0) {
  const ne = new Negentropy(NegentropyStorage.of(client), clientLimit);
  const serverSet = NegentropyStorage.of(server);
  const have = new Set<string>();
  const need = new Set<string>();
  let reported = 0;
  let rounds = 0;
  let message: Uint8Array | null = ne.initiate();
  let largest = message.length;
  while (message !== null) {
    rounds++;
    const answer = new Negentropy(serverSet, serverLimit).respond(message);
    largest = Math.max(largest, answer.length);
    const step = ne.reconcile(answer);
    for (const id of step.have) have.add(toHex(id));
    for (const id of step.need) need.add(toHex(id));
    reported += step.have.length + step.need.length;
    message = step.output;
    if (message) largest = Math.max(largest, message.length);
    if (rounds > 1000) throw new Error("does not end");
  }
  return { have, need, rounds, reported, largest };
}

const MS_2026 = 1794528000000n;
const nowish = (rand: () => number) => MS_2026 + BigInt(Math.floor(rand() * 86_400_000));

describe("reconciling two sets", { timeout: 120_000 }, () => {
  test("empty and empty: one round, no differences", () => {
    const r = reconcile([], []);
    expect(r).toMatchObject({ rounds: 1, have: new Set(), need: new Set() });
  });

  test("an empty client learns everything the server has; an empty server lacks everything the client has", () => {
    const s = sets(1, 0, 1000, 1000, nowish);
    const fromEmpty = reconcile([], s.server);
    expect(fromEmpty.need).toEqual(s.onlyServer);
    expect(fromEmpty.have.size).toBe(0);
    const toEmpty = reconcile(s.client, []);
    expect(toEmpty.have).toEqual(s.onlyClient);
    expect(toEmpty.need.size).toBe(0);
  });

  test("identical sets match at the first fingerprints", () => {
    const s = sets(2, 5000, 0, 0, nowish);
    expect(reconcile(s.client, s.server)).toMatchObject({ rounds: 1, have: new Set(), need: new Set() });
  });

  test.each([
    [1, 0, 1],
    [0, 1, 0],
    [31, 1, 1],
    [32, 0, 1],
    [33, 3, 0],
    [500, 17, 23],
    [2000, 1, 1],
  ])("%i shared, %i only on the client, %i only on the server", (shared, onlyClient, onlyServer) => {
    const s = sets(shared * 7 + onlyClient, shared, onlyClient, onlyServer, nowish);
    const r = reconcile(s.client, s.server);
    expect(r.have).toEqual(s.onlyClient);
    expect(r.need).toEqual(s.onlyServer);
  });

  test("large sets take several rounds and find exactly the symmetric difference", () => {
    const s = sets(3, 150_000, 300, 400, nowish);
    const r = reconcile(s.client, s.server);
    expect(r.have).toEqual(s.onlyClient);
    expect(r.need).toEqual(s.onlyServer);
    expect(r.rounds).toBeGreaterThanOrEqual(3);
    expect(r.reported).toBe(700);
  });

  test("large, mostly different sets with a frame size limit on both sides", () => {
    const s = sets(4, 6000, 4000, 5000, nowish);
    const r = reconcile(s.client, s.server, 4096, 4096);
    expect(r.have).toEqual(s.onlyClient);
    expect(r.need).toEqual(s.onlyServer);
    expect(r.largest).toBeLessThanOrEqual(4096 + 1100);
    expect(r.rounds).toBeGreaterThan(30);
  });

  test("a frame size limit on one side only", () => {
    const s = sets(5, 12_000, 2500, 50, nowish);
    for (const [c, sv] of [
      [4096, 0],
      [0, 4096],
      [60_000, 10_000],
    ] as const) {
      const r = reconcile(s.client, s.server, c, sv);
      expect(r.have).toEqual(s.onlyClient);
      expect(r.need).toEqual(s.onlyServer);
    }
  });

  test("many items with the same timestamp are told apart by ID prefixes", () => {
    const s = sets(6, 3000, 200, 150, (rand) => MS_2026 + BigInt(Math.floor(rand() * 3)));
    const r = reconcile(s.client, s.server, 4096, 4096);
    expect(r.have).toEqual(s.onlyClient);
    expect(r.need).toEqual(s.onlyServer);
  });

  test("IDs that share long prefixes", () => {
    const rand = random(7);
    const item = (): NegentropyItem => {
      const id = new Uint8Array(32).fill(0xab);
      id[30] = Math.floor(rand() * 256);
      id[31] = Math.floor(rand() * 256);
      return { timestamp: MS_2026, id };
    };
    const all = new Map<string, NegentropyItem>();
    while (all.size < 900) {
      const i = item();
      all.set(toHex(i.id), i);
    }
    const list = [...all.values()];
    const client = list.filter((_, i) => i % 3 !== 0);
    const server = list.filter((_, i) => i % 3 !== 1);
    const r = reconcile(client, server);
    expect(r.have).toEqual(new Set(list.filter((_, i) => i % 3 === 1).map((i) => toHex(i.id))));
    expect(r.need).toEqual(new Set(list.filter((_, i) => i % 3 === 0).map((i) => toHex(i.id))));
  });

  test("timestamps beyond 2^53, up to 2^64 - 2", () => {
    const top = 2n ** 64n - 2n;
    const spans: ((rand: () => number) => bigint)[] = [
      (rand) => 2n ** 53n + BigInt(Math.floor(rand() * 1000)),
      (rand) => 2n ** 60n + BigInt(Math.floor(rand() * 2 ** 40)) * 3n,
      (rand) => top - BigInt(Math.floor(rand() * 50)),
      (rand) => (rand() < 0.5 ? 0n : top - BigInt(Math.floor(rand() * 2 ** 50))),
    ];
    spans.forEach((time, n) => {
      const s = sets(100 + n, 3000, 40, 60, time);
      const r = reconcile(s.client, s.server, 4096, 0);
      expect(r.have).toEqual(s.onlyClient);
      expect(r.need).toEqual(s.onlyServer);
    });
  });

  test("items that differ only in a timestamp beyond 2^53 are different items", () => {
    const id = new Uint8Array(32).fill(1);
    const other = new Uint8Array(32).fill(2);
    const shared = Array.from({ length: 40 }, (_, i) => ({ timestamp: 2n ** 53n + BigInt(i) * 2n, id: new Uint8Array(32).fill(i + 10) }));
    const r = reconcile(
      [...shared, { timestamp: 2n ** 53n + 1n, id }],
      [...shared, { timestamp: 2n ** 53n + 1n, id }, { timestamp: 2n ** 53n + 3n, id: other }],
    );
    expect(r.need).toEqual(new Set([toHex(other)]));
    expect(r.have.size).toBe(0);
  });
});

describe("the messages", () => {
  function parse(message: Uint8Array) {
    let pos = 1;
    const varint = () => {
      let n = 0n;
      for (;;) {
        const b = message[pos++] as number;
        n = (n << 7n) | BigInt(b & 0x7f);
        if (!(b & 0x80)) return n;
      }
    };
    const ranges: { timestamp: bigint; prefix: string; mode: number; ids?: string[]; fingerprint?: string }[] = [];
    let last = 0n;
    while (pos < message.length) {
      const encoded = varint();
      const timestamp = encoded === 0n ? 2n ** 64n - 1n : last + encoded - 1n;
      last = timestamp;
      const len = Number(varint());
      const prefix = toHex(message.subarray(pos, pos + len));
      pos += len;
      const mode = Number(varint());
      if (mode === 1) {
        ranges.push({ timestamp, prefix, mode, fingerprint: toHex(message.subarray(pos, pos + 16)) });
        pos += 16;
      } else if (mode === 2) {
        const n = Number(varint());
        const ids = Array.from({ length: n }, (_, i) => toHex(message.subarray(pos + i * 32, pos + i * 32 + 32)));
        pos += n * 32;
        ranges.push({ timestamp, prefix, mode, ids });
      } else {
        ranges.push({ timestamp, prefix, mode });
      }
    }
    return { version: message[0], ranges };
  }

  test("a small set is listed in one range up to infinity", () => {
    const a = new Uint8Array(32).fill(0xaa);
    const b = new Uint8Array(32).fill(0xbb);
    const message = new Negentropy(
      NegentropyStorage.of([
        { timestamp: 5, id: b },
        { timestamp: 5, id: a },
      ]),
    ).initiate();
    expect(toHex(message)).toBe(`6100000202${toHex(a)}${toHex(b)}`);
  });

  test("bounds carry exact timestamps beyond 2^53 and 2^63", () => {
    for (const base of [2n ** 53n + 1n, 2n ** 63n + 7n, 2n ** 64n - 200n]) {
      const items = Array.from({ length: 32 }, (_, i) => ({ timestamp: base + BigInt(i) * 3n, id: new Uint8Array(32).fill(i) }));
      const { version, ranges } = parse(new Negentropy(NegentropyStorage.of(items)).initiate());
      expect(version).toBe(NEGENTROPY_V1);
      expect(ranges.map((r) => r.timestamp)).toEqual([
        ...Array.from({ length: 15 }, (_, i) => base + BigInt(2 * (i + 1)) * 3n),
        2n ** 64n - 1n,
      ]);
      expect(ranges.every((r) => r.mode === 1 && r.prefix === "")).toBe(true);
    }
  });

  test("a bound between items with the same timestamp carries the shortest separating ID prefix", () => {
    const items = Array.from({ length: 32 }, (_, i) => {
      const id = new Uint8Array(32).fill(0x11);
      id[2] = i;
      return { timestamp: MS_2026, id };
    });
    const { ranges } = parse(new Negentropy(NegentropyStorage.of(items)).initiate());
    expect(ranges[0]).toMatchObject({ timestamp: MS_2026, prefix: "111102" });
  });

  test("the fingerprint is SHA-256 of the IDs summed mod 2^256, little-endian, and the count as a varint", () => {
    const rand = random(9);
    const ids = Array.from({ length: 200 }, () => randomId(rand));
    ids.push(new Uint8Array(32).fill(0xff), new Uint8Array(32).fill(0xff));
    const set = NegentropyStorage.of(ids.map((id, i) => ({ timestamp: i, id })));
    const le = (b: Uint8Array) => BigInt(`0x${toHex(b.slice().reverse())}`);
    const sum = ids.reduce((acc, id) => (acc + le(id)) % 2n ** 256n, 0n);
    const sumBytes = fromHex(sum.toString(16).padStart(64, "0")).reverse();
    const expected = createHash("sha256")
      .update(Buffer.concat([sumBytes, Buffer.from([0x81, 0x4a])]))
      .digest()
      .subarray(0, 16);
    expect(toHex(set.fingerprint(0, set.size))).toBe(toHex(expected));
    const empty = createHash("sha256").update(Buffer.alloc(33)).digest().subarray(0, 16);
    expect(toHex(set.fingerprint(5, 5))).toBe(toHex(empty));
  });

  test("a responder answers a version it does not know with one byte, its own version", () => {
    const set = NegentropyStorage.of([]);
    expect([...new Negentropy(set).respond(new Uint8Array([0x62, 0x00, 0x00, 0x00]))]).toEqual([NEGENTROPY_V1]);
    const ne = new Negentropy(set);
    ne.initiate();
    expect(() => ne.reconcile(new Uint8Array([0x62]))).toThrow(NegentropyError);
  });

  test("messages that cannot be parsed are errors", () => {
    const set = NegentropyStorage.of(sets(10, 100, 0, 0, nowish).server);
    const respond = (hex: string) => new Negentropy(set).respond(fromHex(hex));
    const bad = [
      "",
      "00",
      "70",
      "610000",
      "61000001aabb",
      "61000003",
      "61002100",
      "61ffffffffffffffffffff7f0000",
      "6100000205",
      `61000002ffffffffffffffff7f${"00".repeat(32)}`,
    ];
    for (const hex of bad) expect(() => respond(hex), hex).toThrow(NegentropyError);
    expect(respond("61").length).toBe(1);
  });

  test("items must have 32-byte IDs and timestamps below 2^64 - 1", () => {
    const id = new Uint8Array(32);
    expect(() => NegentropyStorage.of([{ timestamp: 2n ** 64n - 1n, id }])).toThrow(RangeError);
    expect(() => NegentropyStorage.of([{ timestamp: -1, id }])).toThrow(RangeError);
    expect(() => NegentropyStorage.of([{ timestamp: 2 ** 53, id }])).toThrow(RangeError);
    expect(() => NegentropyStorage.of([{ timestamp: 1, id: new Uint8Array(31) }])).toThrow(RangeError);
    expect(NegentropyStorage.of([{ timestamp: 2n ** 64n - 2n, id }]).size).toBe(1);
    expect(
      NegentropyStorage.of([
        { timestamp: 1, id },
        { timestamp: 1n, id: id.slice() },
      ]).size,
    ).toBe(1);
    expect(() => new Negentropy(NegentropyStorage.of([]), 1000)).toThrow(RangeError);
  });
});

describe("records as items", () => {
  test("a record's item is its at and the hash its CID carries; the ID gives the CID back", async () => {
    const signer = secretKeySigner(fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"));
    const header = await signRecord(
      { by: "did:zu:ewvi7nxzyoun6zhxrhs64oiz", type: "ev/event", key: "k1", at: 1794528000000, body: bodyCid({ n: 1 }) },
      signer,
    );
    const item = recordItem(header);
    expect(item.timestamp).toBe(1794528000000);
    expect(toHex(item.id)).toBe(toHex(recordCid(header).digest));
    expect(recordCidOfId(item.id).equals(recordCid(header))).toBe(true);
  });
});

describe("diffWithHost", () => {
  function host(setFor: (filter: DiffFilter) => NegentropyItem[], seen: string[]): typeof fetch {
    return (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      seen.push(`${init?.method} ${url.pathname}?${url.searchParams} ${new Headers(init?.headers).get("content-type")}`);
      const filter: DiffFilter = {};
      for (const name of ["by", "to", "type"] as const) {
        const v = url.searchParams.get(name);
        if (v !== null) filter[name] = v;
      }
      const body = new Uint8Array(await new Response(init?.body).arrayBuffer());
      const answer = new Negentropy(NegentropyStorage.of(setFor(filter)), 4096).respond(body);
      return new Response(answer, { status: 200 });
    }) as typeof fetch;
  }

  test("sends the filter with every message and returns what each side lacks", async () => {
    const s = sets(11, 5000, 120, 80, nowish);
    const seen: string[] = [];
    const filter = { by: "did:zu:ewvi7nxzyoun6zhxrhs64oiz", type: "ev/*" };
    const diff = await diffWithHost("https://city.example/.well-known/zu-diff?type=ignored", filter, s.client, {
      fetch: host((f) => (f.type === "ev/*" ? s.server : []), seen),
      frameSizeLimit: 4096,
    });
    expect(new Set(diff.have.map(toHex))).toEqual(s.onlyClient);
    expect(new Set(diff.need.map(toHex))).toEqual(s.onlyServer);
    expect(diff.have.length + diff.need.length).toBe(200);
    expect(diff.rounds).toBe(seen.length);
    expect(diff.rounds).toBeGreaterThanOrEqual(3);
    expect(new Set(seen)).toEqual(
      new Set(["POST /.well-known/zu-diff?by=did%3Azu%3Aewvi7nxzyoun6zhxrhs64oiz&type=ev%2F* application/octet-stream"]),
    );
  });

  test("an answer other than 200 is an error that carries the status", async () => {
    const refusing = (async () => new Response("give by or type\n", { status: 400 })) as typeof fetch;
    const err = await diffWithHost("https://city.example/.well-known/zu-diff", {}, [], { fetch: refusing }).catch((e) => e);
    expect(err).toBeInstanceOf(DiffRequestError);
    expect(err.status).toBe(400);
    expect(err.message).toContain("give by or type");
  });
});

describe("a set that grows (NegentropyIndex)", { timeout: 120_000 }, () => {
  const listed = (v: NegentropyView): string[] => Array.from({ length: v.size }, (_, i) => `${v.timestamp(i)}:${toHex(v.id(i))}`);

  function same(index: NegentropyView, built: NegentropyView, rand: () => number): void {
    expect(index.size).toBe(built.size);
    expect(listed(index)).toEqual(listed(built));
    const n = built.size;
    expect(toHex(index.fingerprint(0, n))).toBe(toHex(built.fingerprint(0, n)));
    for (let k = 0; k < 40; k++) {
      const a = Math.floor(rand() * (n + 1));
      const b = a + Math.floor(rand() * (n + 1 - a));
      expect(toHex(index.fingerprint(a, b))).toBe(toHex(built.fingerprint(a, b)));
    }
  }

  test("items added in any order, again and again, give the set built at once from them", () => {
    const rand = random(41);
    const item = (): NegentropyItem => ({ timestamp: MS_2026 + BigInt(Math.floor(rand() * 50)), id: randomId(rand) });
    const all: NegentropyItem[] = Array.from({ length: 300 }, item);
    const index = NegentropyIndex.of(all.slice(0, 100));
    const held = all.slice(0, 100);
    for (let round = 0; round < 20; round++) {
      const more = [...Array.from({ length: 10 }, item), held[Math.floor(rand() * held.length)] as NegentropyItem];
      for (const it of more) {
        const fresh = !held.some((h) => BigInt(h.timestamp) === BigInt(it.timestamp) && toHex(h.id) === toHex(it.id));
        expect(index.insert(it)).toBe(fresh);
        if (fresh) held.push(it);
      }
      same(index, NegentropyStorage.of(held), rand);
    }
  });

  test("a window by time is the set of the items in it", () => {
    const rand = random(42);
    const items = Array.from(
      { length: 2000 },
      (): NegentropyItem => ({ timestamp: MS_2026 + BigInt(Math.floor(rand() * 1000)), id: randomId(rand) }),
    );
    const index = NegentropyIndex.of(items);
    for (const [since, until] of [
      [MS_2026 + 100n, MS_2026 + 700n],
      [undefined, MS_2026 + 1n],
      [MS_2026 + 999n, undefined],
      [MS_2026 + 2000n, undefined],
      [undefined, undefined],
    ] as const) {
      const inside = items.filter(
        (it) => (since === undefined || BigInt(it.timestamp) >= since) && (until === undefined || BigInt(it.timestamp) < until),
      );
      same(index.window(since, until), NegentropyStorage.of(inside), rand);
    }
  });

  test("a comparison answered from a grown set finds what one answered from a set built at once finds", () => {
    const s = sets(43, 20_000, 30, 40, nowish);
    const index = NegentropyIndex.of(s.server.slice(0, 15_000));
    for (const it of s.server.slice(15_000)) index.insert(it);
    const ne = new Negentropy(NegentropyStorage.of(s.client), 4096);
    const have = new Set<string>();
    const need = new Set<string>();
    let message: Uint8Array | null = ne.initiate();
    while (message !== null) {
      const step = ne.reconcile(new Negentropy(index, 4096).respond(message));
      for (const id of step.have) have.add(toHex(id));
      for (const id of step.need) need.add(toHex(id));
      message = step.output;
    }
    expect(have).toEqual(s.onlyClient);
    expect(need).toEqual(s.onlyServer);
  });

  test("each ID the initiator lacks comes with the least timestamp it can have", async () => {
    const s = sets(44, 30_000, 0, 500, nowish);
    const at = new Map(s.server.map((it) => [toHex(it.id), BigInt(it.timestamp)]));
    const server = NegentropyIndex.of(s.server);
    const answering = (async (_input: RequestInfo | URL, init?: RequestInit) =>
      new Response(new Negentropy(server, 4096).respond(new Uint8Array(await new Response(init?.body).arrayBuffer())), {
        status: 200,
      })) as typeof fetch;
    const diff = await diffWithHost("https://city.example/.well-known/zu-diff", { type: "ev/*" }, s.client, { fetch: answering });
    expect(new Set(diff.need.map(toHex))).toEqual(s.onlyServer);
    expect(diff.needSince).toHaveLength(diff.need.length);
    for (const [i, id] of diff.need.entries()) expect(diff.needSince[i] as bigint).toBeLessThanOrEqual(at.get(toHex(id)) as bigint);
    const close = diff.need.filter((id, i) => (at.get(toHex(id)) as bigint) - (diff.needSince[i] as bigint) < 86_400_000n / 100n);
    expect(close.length).toBeGreaterThan(diff.need.length / 2);
  });

  test("interleaved inserts and removals match NegentropyIndex.of fingerprints and wire reconciliation", () => {
    const rand = random(45);
    const makeItem = (): NegentropyItem => ({ timestamp: MS_2026 + BigInt(Math.floor(rand() * 35)), id: randomId(rand) });
    const initial = Array.from({ length: 80 }, makeItem);
    const index = NegentropyIndex.of(initial);
    const held = new Map<string, NegentropyItem>();
    const keyOf = (it: NegentropyItem): string => `${BigInt(it.timestamp)}:${toHex(it.id)}`;
    for (const it of initial) held.set(keyOf(it), it);

    expect(() => index.remove({ timestamp: 0n, id: new Uint8Array(31) })).toThrow(RangeError);
    expect(index.remove(makeItem())).toBe(false);

    for (let round = 0; round < 40; round++) {
      const current = [...held.values()];
      if (current.length > 0) {
        const dropCount = round === 19 ? current.length : Math.min(current.length, 1 + Math.floor(rand() * 12));
        for (let i = 0; i < dropCount; i++) {
          const entries = [...held.values()];
          const pickIdx = i === 0 ? 0 : i === 1 ? entries.length - 1 : Math.floor(rand() * entries.length);
          const victim = entries[pickIdx] as NegentropyItem;
          expect(index.remove(victim)).toBe(true);
          expect(index.remove(victim)).toBe(false);
          held.delete(keyOf(victim));
          if (index.size > 0) index.fingerprint(0, index.size);
        }
      }
      const addCount = 1 + Math.floor(rand() * 14);
      for (let i = 0; i < addCount; i++) {
        const fresh = makeItem();
        const k = keyOf(fresh);
        expect(index.insert(fresh)).toBe(!held.has(k));
        held.set(k, fresh);
        index.fingerprint(0, index.size);
      }
      const scratch = NegentropyIndex.of(held.values());
      same(index, scratch, rand);
    }

    const clientItems = [...held.values()].filter((_, idx) => idx % 3 !== 0).concat(Array.from({ length: 25 }, makeItem));
    const runReconcile = (serverView: NegentropyView) => {
      const ne = new Negentropy(NegentropyStorage.of(clientItems), 4096);
      const wire: string[] = [];
      const have: string[] = [];
      const need: string[] = [];
      let msg: Uint8Array | null = ne.initiate();
      while (msg !== null) {
        const reply = new Negentropy(serverView, 4096).respond(msg);
        wire.push(toHex(reply));
        const step = ne.reconcile(reply);
        for (const id of step.have) have.push(toHex(id));
        for (const id of step.need) need.push(toHex(id));
        msg = step.output;
      }
      return { wire, have: have.sort(), need: need.sort() };
    };

    const fromMutated = runReconcile(index);
    const fromScratch = runReconcile(NegentropyIndex.of(held.values()));
    expect(fromMutated).toEqual(fromScratch);
  });
});
