// The city's log (city-log.ts, zumind 0148): the originals of the city's
// public data in the order the host received them; queries and comparisons of
// that data answered from it, the same as from the person stores; whole again
// after a restart, a host that did not close it, or a new list of classes;
// and pol-log, the log as a stream.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { bodyCid, Cid, decode, encode, fromHex, type Header, recordCid, secretKeySigner, signRecord, type ValueMap } from "@pol/zu";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  type Answer,
  type CityLog,
  createHandler,
  deliver,
  diffSet,
  type HostOptions,
  PersonStore,
  polLog,
  type Query,
  query,
  Storage,
  staticKeys,
} from "../src/index.ts";

// RFC 8032 test key: public, never for real data. One key signs for everyone.
const signer = secretKeySigner(fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"));
const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const OTHER = "did:zu:otherotherotherotherothe";
const T = 1794528000000;
const person = (i: number) => `did:zu:${String.fromCharCode(97 + i).repeat(24)}`;
const PUBLIC = ["ev", "live", "pol"];

let root: string;
let storage: Storage;

const keysOf = () =>
  staticKeys(Object.fromEntries([CITY, OTHER, ...Array.from({ length: 8 }, (_, i) => person(i))].map((d) => [d, [signer.pub]])));
const opts = (): HostOptions => ({ storage, keys: keysOf() });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pol-city-log-"));
  storage = new Storage(root);
});

afterEach(() => {
  storage.close();
  rmSync(root, { recursive: true, force: true });
});

interface Signed {
  header: Header;
  body: ValueMap | null;
  cid: Cid;
}

interface Extra {
  /** The city the record is written to; null for none. Default CITY. */
  to?: string | null;
  prev?: Cid[];
}

async function sign(by: string, type: string, key: string, at: number, body: ValueMap | null, extra: Extra = {}): Promise<Signed> {
  const to = extra.to === undefined ? CITY : extra.to;
  const header = await signRecord(
    {
      by,
      type,
      key,
      at,
      body: body ? bodyCid(body) : null,
      ...(to === null ? {} : { to }),
      ...(extra.prev ? { prev: extra.prev } : {}),
    },
    signer,
  );
  return { header, body, cid: recordCid(header) };
}

/** Delivers as it goes over the wire, with the bodies unless told not to. */
async function send(records: Signed[], withBodies = true): Promise<Record<string, string>> {
  const blocks: ValueMap = {};
  if (withBodies) for (const r of records) if (r.body) blocks[bodyCid(r.body).toString()] = r.body;
  return deliver(opts(), decode(encode({ recs: records.map((r) => r.header), blocks })));
}

async function write(by: string, type: string, key: string, at: number, body: ValueMap | null, extra: Extra = {}): Promise<Signed> {
  const r = await sign(by, type, key, at, body, extra);
  const stat = await send([r]);
  expect(stat[r.cid.toString()]).toBe("ok");
  return r;
}

const id = (r: { cid: Uint8Array } | Signed) => (r.cid instanceof Cid ? r.cid : Cid.fromBytes(r.cid)).toString();
const all = (log: CityLog) => log.after(0n, 100_000);

describe("collecting", () => {
  test("records written to the city in its public classes, in the order the host received them", async () => {
    const log = storage.openCityLog(CITY, PUBLIC);
    expect(log.opened).toBe("filled");
    const late = await write(person(0), "ev/event", "e1", T + 500, { t: 1 });
    const early = await write(person(1), "ev/event", "e2", T + 100, { t: 2 });
    const idea = await write(person(2), "live/idea", "i", T + 300, { t: 3 });
    await write(person(0), "clock/run", "r", T, { t: 4 }); // not a public class
    await write(person(0), "ev/join", "far", T, { t: 5 }, { to: OTHER }); // another city
    await write(person(0), "ev/note", "n", T, { t: 6 }, { to: null }); // no city
    const card = await write(CITY, "pol/city", "card", T + 50, { name: "城" }); // the city's own, to itself

    const rows = all(log);
    expect(rows.map(id)).toEqual([late, early, idea, card].map(id));
    expect(rows.map((r) => r.seq)).toEqual([1n, 2n, 3n, 4n]);
    expect(log.head()).toBe(4n);
    // Byte for byte: the header as signed, and the body.
    expect(rows[0]?.header).toEqual(encode(late.header));
    expect(rows[0]?.body).toEqual(encode({ t: 1 }));
    expect(storage.logFor({ to: CITY, type: "clock/run" })).toBeUndefined();
    expect(storage.logFor({ to: CITY, type: "ev/*" })).toBe(log);
    expect(storage.logFor({ to: OTHER, type: "ev/event" })).toBeUndefined();
  });

  test("a body that arrives after its header is filled in", async () => {
    const log = storage.openCityLog(CITY, PUBLIC);
    const r = await sign(person(0), "ev/event", "e", T, { title: "读书会" });
    expect(await send([r], false)).toEqual({ [r.cid.toString()]: "want" });
    expect(all(log)[0]?.body).toBeNull();
    await deliver(opts(), { recs: [], blocks: { [bodyCid(r.body as ValueMap).toString()]: r.body as ValueMap } });
    expect(all(log)[0]?.body).toEqual(encode({ title: "读书会" }));
  });

  test("a removal is appended and discards the bodies of the records it follows; they are not taken again", async () => {
    const log = storage.openCityLog(CITY, PUBLIC);
    const v1 = await write(person(0), "ev/event", "e", T, { v: 1 });
    const v2 = await write(person(0), "ev/event", "e", T + 10, { v: 2 }, { prev: [v1.cid] });
    const rm = await write(person(0), "ev/event", "e", T + 20, null, { prev: [v2.cid] });
    const other = await write(person(0), "ev/event", "keep", T, { v: 1 }); // the same body as v1, still current
    expect(all(log).map((r) => [id(r), r.body === null])).toEqual([
      [id(v1), true],
      [id(v2), true],
      [id(rm), true],
      [id(other), false],
    ]);
    await send([v2]);
    await deliver(opts(), { recs: [], blocks: { [bodyCid({ v: 2 }).toString()]: { v: 2 } } });
    expect(all(log)[1]?.body).toBeNull();

    // A record that arrives after the removal that follows it: its body is not kept.
    const w1 = await sign(person(1), "ev/event", "w", T, { w: 1 });
    const wrm = await sign(person(1), "ev/event", "w", T + 5, null, { prev: [w1.cid] });
    await send([wrm]);
    await send([w1]);
    expect(
      all(log)
        .slice(-2)
        .map((r) => [id(r), r.body]),
    ).toEqual([
      [id(wrm), null],
      [id(w1), null],
    ]);
  });

  test("a removal written to no city still removes, though it is not in the log", async () => {
    const log = storage.openCityLog(CITY, PUBLIC);
    const v1 = await write(person(0), "ev/event", "e", T, { v: 1 });
    const rm = await write(person(0), "ev/event", "e", T + 20, null, { to: null, prev: [v1.cid] });
    expect(all(log).map(id)).toEqual([id(v1)]);
    expect(all(log)[0]?.body).toBeNull();
    expect(query(storage, { to: CITY, type: "ev/event" }).recs).toEqual([]);
    expect(query(storage, { to: CITY, type: "ev/event", all: true }).recs.map((h) => recordCid(h).toString())).toEqual([id(v1)]);
    expect(rm.header.to).toBeUndefined();
  });
});

/**
 * A small city with everything that makes paths hard: updates, removals with
 * and without `to`, records moved to another city, a record arriving after
 * its removal, bodies that never came, bodies shared between records, the same
 * `at` for many people, records to other cities and to none, private classes.
 */
async function town(): Promise<void> {
  for (let p = 0; p < 6; p++) {
    const by = person(p);
    for (let e = 0; e < 4; e++) {
      const key = `e${e}`;
      const v1 = await write(by, "ev/event", key, T + e * 10, { title: `${p}-${e}` });
      if (e === 0) continue;
      const v2 = await write(by, "ev/event", key, T + 100 + e * 10 + p, { title: `${p}-${e}-2` }, { prev: [v1.cid] });
      if (e === 2) await write(by, "ev/event", key, T + 200 + p, null, { prev: [v2.cid] });
      if (e === 3 && p % 2 === 0) await write(by, "ev/event", key, T + 300 + p, { moved: true }, { to: OTHER, prev: [v2.cid] });
      if (e === 3 && p === 1) await write(by, "ev/event", key, T + 300 + p, null, { to: null, prev: [v2.cid] });
    }
    for (let j = 0; j < 5; j++) await write(by, "ev/join", `j${j}`, T + 50, { going: true });
    const bodyless = await sign(by, "ev/join", "late", T + 60, { going: p });
    await send([bodyless], false);
    await write(by, "live/idea", "i", T + 70 + p, { idea: p });
    await write(by, "ev/join", "far", T + 80, { going: true }, { to: OTHER });
    await write(by, "clock/run", "r", T + 90, { run: p });
    await write(by, "ev/note", "n", T + 95, { note: p }, { to: null });
  }
  // One sign-up taken back; the others keep the same body.
  const j0 = query(storage, { by: person(0), type: "ev/join", key: "j0" }).recs[0] as Header;
  await write(person(0), "ev/join", "j0", T + 400, null, { prev: [recordCid(j0)] });
  // A record that arrived after its removal.
  const late = await sign(person(2), "ev/event", "e9", T + 10, { title: "late" });
  await send([await sign(person(2), "ev/event", "e9", T + 20, null, { prev: [late.cid] })]);
  await send([late]);
  await write(CITY, "pol/city", "card", T + 5, { name: "城" });
}

/** Every page of a query, following `next`, each as it goes over the wire. */
function pages(q: Query): Uint8Array[] {
  const out: Uint8Array[] = [];
  let from: string | undefined;
  do {
    const a: Answer = query(storage, { ...q, ...(from ? { from } : {}) });
    out.push(encode(a));
    from = typeof a.next === "string" ? a.next : undefined;
  } while (from);
  return out;
}

const QUERIES: Query[] = [
  ...["ev/event", "ev/join", "ev/*", "live/idea", "live/*", "pol/city", "pol/*"].flatMap((type) =>
    [false, true].flatMap((every) => [1, 4, 100].map((n) => ({ to: CITY, type, n, ...(every ? { all: true } : {}) }))),
  ),
  { to: CITY, type: "ev/join", key: "j3" },
  { to: CITY, type: "ev/join", key: "j0", all: true, n: 1 },
  { to: CITY, type: "ev/event", key: "e3" },
  { to: CITY, type: "ev/event", key: "e3", all: true },
  { to: CITY, type: "ev/*", since: T + 55, until: T + 210, n: 3 },
  { to: CITY, type: "ev/*", since: T + 55, until: T + 210, n: 3, all: true },
];

describe("answering from the log", () => {
  test("queries, with and without all, by type and class, key, since and until, page by page: the same as from the person stores", async () => {
    storage.openCityLog(CITY, PUBLIC);
    await town();
    const select = vi.spyOn(PersonStore.prototype, "select");
    const getBody = vi.spyOn(PersonStore.prototype, "getBody");
    const fromLog = QUERIES.map(pages);
    // The log answers without asking any person store for records or bodies.
    expect(select).not.toHaveBeenCalled();
    expect(getBody).not.toHaveBeenCalled();
    vi.restoreAllMocks();

    storage.closeCityLog(CITY);
    expect(storage.logFor({ to: CITY, type: "ev/event" })).toBeUndefined();
    const fromStores = QUERIES.map(pages);
    expect(fromLog).toEqual(fromStores);

    // Not trivially equal: the city holds something of each, and pages were cut.
    const count = (q: Query) => pages(q).reduce((n, page) => n + (decode(page) as unknown as Answer).recs.length, 0);
    expect(count({ to: CITY, type: "ev/event" })).toBe(6 + 6 + 2); // e0 and e1 of everyone, e3 of those who neither moved nor removed it
    expect(count({ to: CITY, type: "ev/join" })).toBe(6 * 6 - 1);
    expect(pages({ to: CITY, type: "ev/*", n: 4 }).length).toBeGreaterThan(5);

    // Opened again after a clean close, the log answers the same.
    expect(storage.openCityLog(CITY, PUBLIC).opened).toBe("kept");
    expect(QUERIES.map(pages)).toEqual(fromStores);
  });

  test("comparisons: the same items as the catalog's, taken from the log", async () => {
    const log = storage.openCityLog(CITY, PUBLIC);
    await town();
    const sorted = (items: { timestamp: bigint; id: Uint8Array }[]) =>
      items.map((i) => `${i.timestamp}.${Buffer.from(i.id).toString("hex")}`).sort();
    for (const type of ["ev/event", "ev/join", "ev/*", "live/*", "pol/city"]) {
      expect(sorted(log.items({ type }))).toEqual(sorted(storage.catalog.items({ to: CITY, type })));
      const catalogItems = vi.spyOn(storage.catalog, "items");
      expect(diffSet(storage, { to: CITY, type }).size).toBe(log.items({ type }).length);
      expect(catalogItems).not.toHaveBeenCalled();
      vi.restoreAllMocks();
    }
    // Private classes and other cities are compared from the catalog.
    expect(diffSet(storage, { to: CITY, type: "clock/run" }).size).toBe(6);
    expect(diffSet(storage, { to: OTHER, type: "ev/*" }).size).toBe(6 + 3);
  });
});

describe("whole again", () => {
  test("after a clean close the log is kept as it was; what came while it was closed is added in the order it came", async () => {
    let log = storage.openCityLog(CITY, PUBLIC);
    const a = await write(person(0), "ev/event", "a", T + 900, { a: 1 });
    const waiting = await sign(person(1), "ev/event", "w", T, { w: 1 });
    await send([waiting], false);
    const doomed = await write(person(2), "ev/event", "d", T, { d: 1 });
    storage.close();

    storage = new Storage(root);
    log = storage.openCityLog(CITY, PUBLIC);
    expect(log.opened).toBe("kept");
    expect(all(log).map((r) => [r.seq, id(r)])).toEqual([
      [1n, id(a)],
      [2n, id(waiting)],
      [3n, id(doomed)],
    ]);

    storage.closeCityLog(CITY);
    const b = await write(person(3), "ev/event", "b", T + 1, { b: 1 }); // older `at`, received later
    const c = await write(person(4), "live/idea", "c", T, { c: 1 });
    await deliver(opts(), { recs: [], blocks: { [bodyCid({ w: 1 }).toString()]: { w: 1 } } });
    const rm = await write(person(2), "ev/event", "d", T + 5, null, { prev: [doomed.cid] });
    await write(person(5), "clock/run", "r", T, { r: 1 });
    log = storage.openCityLog(CITY, PUBLIC);
    expect(log.opened).toBe("kept");
    expect(all(log).map((r) => [r.seq, id(r), r.body !== null])).toEqual([
      [1n, id(a), true],
      [2n, id(waiting), true],
      [3n, id(doomed), false],
      [4n, id(b), true],
      [5n, id(c), true],
      [6n, id(rm), false],
    ]);
  });

  test("after a host that did not close it, what it lacks is added in the order of at, and bodies are brought in line", async () => {
    const first = storage;
    first.openCityLog(CITY, PUBLIC);
    const a = await write(person(0), "ev/event", "a", T + 900, { a: 1 });
    const waiting = await sign(person(1), "ev/event", "w", T, { w: 1 });
    await send([waiting], false);
    const doomed = await write(person(2), "ev/event", "d", T, { d: 1 });

    // The host stops without closing; the next one keeps records before it opens the log.
    storage = new Storage(root);
    const later = await write(person(3), "ev/event", "l", T + 2, { l: 1 });
    const earlier = await write(person(4), "ev/event", "e", T + 1, { e: 1 });
    await deliver(opts(), { recs: [], blocks: { [bodyCid({ w: 1 }).toString()]: { w: 1 } } });
    await write(person(2), "ev/event", "d", T + 5, null, { prev: [doomed.cid] });
    const log = storage.openCityLog(CITY, PUBLIC);
    first.close();
    expect(log.opened).toBe("repaired");
    const rows = all(log);
    expect(rows.slice(0, 3).map(id)).toEqual([a, waiting, doomed].map(id));
    // Added oldest first: `at`, then the CID. The removal's `at` is the latest.
    expect(rows.slice(3, 5).map(id)).toEqual([earlier, later].map(id));
    expect(rows.find((r) => id(r) === id(waiting))?.body).toEqual(encode({ w: 1 }));
    expect(rows.find((r) => id(r) === id(doomed))?.body).toBeNull();
    expect(rows).toHaveLength(6);
  });

  test("a new list of classes, or a new layout, fills the log again, numbered after the old head", async () => {
    let log = storage.openCityLog(CITY, PUBLIC);
    await write(person(0), "ev/event", "a", T, { a: 1 });
    await write(person(1), "live/idea", "i", T + 1, { i: 1 });
    await write(person(2), "ev/join", "j", T + 2, { j: 1 });
    expect(log.head()).toBe(3n);
    storage.closeCityLog(CITY);

    log = storage.openCityLog(CITY, ["ev"]);
    expect(log.opened).toBe("filled");
    expect(log.classes).toEqual(["ev"]);
    expect(all(log).map((r) => [r.seq, r.type])).toEqual([
      [4n, "ev/event"],
      [5n, "ev/join"],
    ]);
    expect(storage.logFor({ to: CITY, type: "live/idea" })).toBeUndefined();
    storage.closeCityLog(CITY);

    // The same classes in another order, repeated: the same list.
    expect(storage.openCityLog(CITY, ["ev", "ev"]).opened).toBe("kept");
    storage.closeCityLog(CITY);

    const file = new DatabaseSync(join(root, "cities", CITY, "log.sqlite"));
    file.prepare("update meta set v = '0' where k = 'layout'").run();
    file.close();
    log = storage.openCityLog(CITY, ["ev", "live"]);
    expect(log.opened).toBe("filled");
    expect(all(log).map((r) => [r.seq, r.type])).toEqual([
      [6n, "ev/event"],
      [7n, "live/idea"],
      [8n, "ev/join"],
    ]);
  });

  test("a class that is not one is refused, and a log is opened once", () => {
    expect(() => storage.openCityLog(CITY, ["ev/"])).toThrow(/not a class/);
    storage.openCityLog(CITY, PUBLIC);
    expect(() => storage.openCityLog(CITY, PUBLIC)).toThrow(/open already/);
  });
});

describe("pol-log", () => {
  const handler = () => createHandler({ storage, keys: keysOf() }, [polLog]);
  async function get(params: string): Promise<{ status: number; body: ValueMap | string; cors: string | null }> {
    const res = await handler()(new Request(`http://host.test/.well-known/pol-log?${params}`));
    const bytes = new Uint8Array(await res.arrayBuffer());
    const body = res.status === 200 ? (decode(bytes) as ValueMap) : new TextDecoder().decode(bytes);
    return { status: res.status, body, cors: res.headers.get("access-control-allow-origin") };
  }

  test("from a number on, in the order received, with bodies, the head, the classes, and next while more remain", async () => {
    storage.openCityLog(CITY, PUBLIC);
    await town();
    const log = storage.cityLog(CITY) as CityLog;
    const head = log.head();
    const seen: string[] = [];
    let after = "0";
    let calls = 0;
    for (;;) {
      const { status, body, cors } = await get(`to=${CITY}&after=${after}&n=7`);
      expect(status).toBe(200);
      expect(cors).toBe("*");
      const page = body as ValueMap;
      expect(page.head).toBe(String(head));
      expect(page.classes).toEqual(["ev", "live", "pol"]);
      const recs = page.recs as unknown as Header[];
      const blocks = page.blocks as ValueMap;
      for (const h of recs) {
        seen.push(recordCid(h).toString());
        const row = log.after(0n, 100_000).find((r) => id(r) === recordCid(h).toString());
        if (row?.body) expect(encode(blocks[(h.body as Cid).toString()] as ValueMap)).toEqual(row.body);
      }
      calls++;
      if (page.next === undefined) {
        expect(recs.length).toBeLessThanOrEqual(7);
        break;
      }
      expect(recs).toHaveLength(7);
      after = page.next as string;
    }
    expect(seen).toEqual(all(log).map(id));
    expect(calls).toBe(Math.ceil(Number(head) / 7));

    // Nothing after the head.
    expect(((await get(`to=${CITY}&after=${head}`)).body as ValueMap).recs).toEqual([]);
  });

  test("beside each record, its number and when the host received it; unknown for records filled from the catalog", async () => {
    let log = storage.openCityLog(CITY, PUBLIC);
    const before = Date.now();
    await write(person(0), "ev/event", "a", T, { a: 1 });
    await write(person(1), "ev/join", "j", T + 1, { j: 1 });
    const after = Date.now();
    const page = (await get(`to=${CITY}`)).body as ValueMap;
    expect(page.seqs).toEqual(all(log).map((r) => String(r.seq)));
    const got = page.got as unknown as number[];
    expect(got).toHaveLength(2);
    for (const t of got) expect(t >= before && t <= after).toBe(true);

    // Filled again from the catalog: when the host received them is not known.
    storage.closeCityLog(CITY);
    log = storage.openCityLog(CITY, ["ev", "live"]);
    expect(log.opened).toBe("filled");
    expect(((await get(`to=${CITY}`)).body as ValueMap).got).toEqual([null, null]);
    await write(person(2), "live/idea", "i", T + 2, { i: 1 });
    const last = all(log).at(-1);
    expect(typeof last?.got).toBe("number");
  });

  test("of one type or one class", async () => {
    storage.openCityLog(CITY, PUBLIC);
    await town();
    const log = storage.cityLog(CITY) as CityLog;
    const types = async (params: string) =>
      (((await get(params)).body as ValueMap).recs as unknown as Header[]).map((h) => recordCid(h).toString());
    expect(await types(`to=${CITY}&type=live/idea&n=1000`)).toEqual(
      all(log)
        .filter((r) => r.type === "live/idea")
        .map(id),
    );
    expect(await types(`to=${CITY}&type=ev/*&n=1000`)).toEqual(
      all(log)
        .filter((r) => r.type.startsWith("ev/"))
        .map(id),
    );
    const firstJoin = all(log).find((r) => r.type === "ev/join") as { seq: bigint };
    const page = (await get(`to=${CITY}&type=ev/join&n=1&after=${firstJoin.seq}`)).body as ValueMap;
    expect(page.next).toBe(String(all(log).filter((r) => r.type === "ev/join")[1]?.seq));
  });

  test("400 for a city without a log, a type outside its public classes, and numbers that are not", async () => {
    storage.openCityLog(CITY, PUBLIC);
    for (const params of [
      "",
      "to=nobody",
      `to=${OTHER}`,
      `to=${CITY}&type=clock/run`,
      `to=${CITY}&type=clock/*`,
      `to=${CITY}&type=ev`,
      `to=${CITY}&after=-1`,
      `to=${CITY}&after=x`,
      `to=${CITY}&after=1&after=2`,
      `to=${CITY}&n=0`,
      `to=${CITY}&n=1.5`,
    ]) {
      const { status, cors } = await get(params);
      expect([params, status]).toEqual([params, 400]);
      expect(cors).toBe("*");
    }
    const empty = (await get(`to=${CITY}&n=5000`)).body as ValueMap;
    expect(empty).toEqual({ recs: [], blocks: {}, seqs: [], got: [], head: "0", classes: ["ev", "live", "pol"] });
  });

  test("an answer stops early past its size, with next", async () => {
    storage.openCityLog(CITY, PUBLIC);
    for (let i = 0; i < 5; i++) await write(person(i), "ev/event", "e", T + i, { text: "x".repeat(1000) });
    const res = await createHandler({ storage, keys: keysOf(), maxLogBytes: 2000 }, [polLog])(
      new Request(`http://host.test/.well-known/pol-log?to=${CITY}`),
    );
    const page = decode(new Uint8Array(await res.arrayBuffer())) as ValueMap;
    expect((page.recs as unknown[]).length).toBe(2);
    expect(page.next).toBe("2");
  });
});
