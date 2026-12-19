import { deliver, LiveBus } from "@pol/host";
import { bodyCid, decode, encode, fromHex, ROLE_TYPE, recordCid } from "@pol/zu";
import { afterEach, expect, test, vi } from "vitest";
import { type RecordError, type RegistrationState, selfKey } from "../src/index.ts";
import { covers, idOf, mayHoldRecord, paramsOf, setOf, setsOverlap } from "../src/sync-set.ts";
import { ALICE, alice, BOB, bob, CITY, make, type Rig, rig, T } from "./rig.ts";

const POST = "ev/post";
let r: Rig;

afterEach(async () => {
  await r?.stop();
});

const texts = async (): Promise<string[]> => (await r.device.store.query({ type: POST, to: CITY })).map((h) => String(h.body?.text));
const count = (call: string): number => r.calls.filter((c) => c === call).length;
const SYNCED = { timeout: 10_000 };
vi.setConfig({ testTimeout: 30_000 });
const down = (): Promise<void> => vi.waitFor(() => expect(r.device.link.state).toBe("down"));
const up = (): Promise<void> => vi.waitFor(() => expect(r.device.link.state).toBe("up"));
const settled = (streams = 1): Promise<void> =>
  vi.waitFor(() => {
    expect(r.opts.live?.size).toBe(streams);
    expect(r.device.sync.status()).toMatchObject({ live: true, syncing: false });
  });
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const post = (key: string, at: number, text: string) => make(bob, { by: BOB, to: CITY, type: POST, key, at }, { text });

test("a set is read from the host once, in pages, and then answered from the device, host or no host", async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  r = await rig({
    intercept: async (call, url) => {
      if (call === "GET zu-recs" && url.searchParams.has("from")) await held;
      return undefined;
    },
  });
  await r.hostGets(
    await make(bob, { by: BOB, to: CITY, type: POST, key: "a", at: T }, { text: "one" }),
    await make(bob, { by: BOB, to: CITY, type: POST, key: "b", at: T + 1 }, { text: "two" }),
    await make(bob, { by: BOB, to: CITY, type: POST, key: "c", at: T + 2 }, { text: "three" }),
  );
  expect(await texts()).toEqual(["three", "two"]);
  release();
  await vi.waitFor(async () => expect(await texts()).toEqual(["three", "two", "one"]), SYNCED);
  await vi.waitFor(() => expect(r.device.sync.status().first).toBeUndefined());
  expect(count("GET zu-recs")).toBe(2);
  expect(await texts()).toEqual(["three", "two", "one"]);
  expect(count("GET zu-recs")).toBe(2);

  r.online(false);
  expect(await texts()).toEqual(["three", "two", "one"]);
  expect((await r.device.store.query({ by: BOB, to: CITY, type: POST, key: "b" })).map((h) => h.body?.text)).toEqual(["two"]);
  expect(count("GET zu-recs")).toBe(2);
});

test("while a set is read for the first time the status says how far the device is; with no network it says nothing", async () => {
  r = await rig();
  await r.hostGets(await make(bob, { by: BOB, to: CITY, type: POST, key: "a", at: T }, { text: "one" }));
  const seen: ReturnType<typeof r.device.sync.status>["first"][] = [];
  r.device.on("sync/status", () => void seen.push(r.device.sync.status().first));
  expect(await texts()).toEqual(["one"]);
  expect(seen.some((first) => first !== undefined && first.done < first.of)).toBe(true);
  expect(r.device.sync.status().first).toBeUndefined();

  r.online(false);
  await down();
  await r.device.store.query({ type: "ev/other", to: CITY });
  expect(r.device.sync.status().first).toBeUndefined();
});

test("a record written with no network is kept here, shown as pending, and delivered when the host is back", async () => {
  r = await rig({ offline: true });
  expect(await texts()).toEqual([]);
  await down();

  const header = await r.granted([POST], (store) =>
    store.write({ type: POST, key: "k", to: CITY, body: { text: "written offline" }, at: T }),
  );
  const [held] = await r.device.store.query({ type: POST, to: CITY });
  expect(held?.body?.text).toBe("written offline");
  expect(held?.pending).toBe(true);
  expect(r.device.sync.status()).toMatchObject({ link: "down", pending: 1 });
  expect(r.storage.existing(ALICE)).toBeUndefined();

  r.online(true);
  await vi.waitFor(() => expect(r.device.sync.status().pending).toBe(0));
  expect(
    r.storage
      .existing(ALICE)
      ?.atPath(POST, "k")
      .map((h) => h.header.sig),
  ).toEqual([header.sig]);
  expect((await r.device.store.query({ type: POST, to: CITY }))[0]?.pending).toBeUndefined();
  expect(r.device.link.state).toBe("up");
});

test("a record that reaches the host from someone else arrives by itself", async () => {
  r = await rig();
  expect(await texts()).toEqual([]);
  let changes = 0;
  r.device.store.watch({ type: POST, to: CITY }, () => {
    changes += 1;
  });
  await vi.waitFor(() => expect(r.device.sync.status().live).toBe(true));

  await r.hostGets(await make(bob, { by: BOB, to: CITY, type: POST, key: "hello", at: T }, { text: "from bob" }));
  await vi.waitFor(() => expect(changes).toBeGreaterThan(0));
  expect(await texts()).toEqual(["from bob"]);
  expect(count("GET zu-recs")).toBe(1);
  expect(count("GET rasl")).toBe(0);
});

test("what was written, replaced and removed while the device was away is found by comparing", async () => {
  r = await rig();
  const first = await make(bob, { by: BOB, to: CITY, type: POST, key: "a", at: T }, { text: "first" });
  const gone = await make(bob, { by: BOB, to: CITY, type: POST, key: "gone", at: T + 1 }, { text: "to be removed" });
  await r.hostGets(first, gone);
  expect(await texts()).toEqual(["to be removed", "first"]);
  const read = count("GET zu-recs");

  r.online(false);
  await down();
  const freshBus = new LiveBus();
  r.opts.live = freshBus;
  r.storage.bindLive(freshBus);
  await r.hostGets(
    await make(bob, { by: BOB, to: CITY, type: POST, key: "a", at: T + 5, prev: [recordCid(first.header)] }, { text: "second" }),
    await make(bob, { by: BOB, to: CITY, type: POST, key: "gone", at: T + 6 }, null),
    await make(bob, { by: BOB, to: CITY, type: POST, key: "new", at: T + 7 }, { text: "new" }),
  );
  expect(await texts()).toEqual(["to be removed", "first"]);

  r.online(true);
  await vi.waitFor(async () => expect(await texts()).toEqual(["new", "second"]), SYNCED);
  expect(count("POST zu-diff")).toBeGreaterThan(0);
  expect(count("GET zu-recs")).toBe(read);
});

test("a record the host refuses at once fails the write with the host's word, and nothing of it stays", async () => {
  r = await rig({ accepts: (h) => h.key !== "no" });
  expect(await texts()).toEqual([]);
  const refused = await r
    .granted([POST], (store) => store.write({ type: POST, key: "no", to: CITY, body: { text: "not welcome" }, at: T }))
    .then(
      () => undefined,
      (err: RecordError) => err,
    );
  expect(refused).toMatchObject({ word: "deny", step: "no" });
  expect(await texts()).toEqual([]);
  expect(r.device.sync.status()).toMatchObject({ pending: 0, refused: [] });
});

test("a record the host refuses later answers no query and is listed for the person, who lets it go", async () => {
  r = await rig({ accepts: (h) => h.key !== "no", offline: true });
  expect(await texts()).toEqual([]);
  await down();
  const header = await r.granted([POST], (store) => store.write({ type: POST, key: "no", to: CITY, body: { text: "not welcome" }, at: T }));
  expect(await texts()).toEqual(["not welcome"]);
  const said: string[] = [];
  r.device.on("sync/refused", (h, word) => void said.push(`${h.key}: ${word}`));

  r.online(true);
  await vi.waitFor(() => expect(r.device.sync.status().refused).toHaveLength(1));
  expect(r.device.sync.status().refused[0]).toMatchObject({ type: POST, key: "no", word: "deny", at: Number(header.at) });
  expect(said).toEqual(["no: deny"]);
  expect(await texts()).toEqual([]);

  await r.device.sync.forget(r.device.sync.status().refused[0]?.cid as string);
  expect(r.device.sync.status().refused).toEqual([]);
});

test("a locally refused record is settled and visible once the host confirms it holds that exact record", async () => {
  let allow = false;
  r = await rig({ accepts: (h) => h.key !== "no" || allow, offline: true });
  expect(await texts()).toEqual([]);
  await down();
  const header = await r.granted([POST], (store) =>
    store.write({ type: POST, key: "no", to: CITY, body: { text: "kept on host" }, at: T }),
  );
  expect(await texts()).toEqual(["kept on host"]);

  r.online(true);
  await vi.waitFor(() => expect(r.device.sync.status().refused).toHaveLength(1));
  expect(await texts()).toEqual([]);

  allow = true;
  const body = { text: "kept on host" };
  await r.hostGets({ id: recordCid(header).toString(), header, body });

  r.online(false);
  await down();
  r.online(true);
  await vi.waitFor(() => expect(r.device.sync.status().refused).toEqual([]), SYNCED);
  expect(await texts()).toEqual(["kept on host"]);
});

test("a city's governance record needs the host's word: with no network the write fails and nothing is kept", async () => {
  r = await rig({ offline: true });
  expect(await r.device.store.query({ type: ROLE_TYPE, to: CITY })).toEqual([]);
  await down();
  const failed = await r
    .granted([ROLE_TYPE], (store) =>
      store.write({ type: ROLE_TYPE, key: "join", to: CITY, body: { who: ALICE, kind: "resident", ok: true }, at: T }),
    )
    .then(
      () => undefined,
      (err: RecordError) => err,
    );
  expect(failed).toMatchObject({ word: "offline", step: "wait" });
  expect(await r.device.store.query({ type: ROLE_TYPE, to: CITY })).toEqual([]);
  expect(r.device.sync.status().pending).toBe(0);
});

test("when the page is opened again with no network, what the device held is there, and what waited is delivered later", async () => {
  r = await rig();
  await r.hostGets(await make(bob, { by: BOB, to: CITY, type: POST, key: "a", at: T }, { text: "from the host" }));
  expect(await texts()).toEqual(["from the host"]);
  r.online(false);
  await down();
  await r.granted([POST], (store) => store.write({ type: POST, key: "mine", to: CITY, body: { text: "mine" }, at: T + 1 }));

  await r.reopen();
  expect(await texts()).toEqual(["mine", "from the host"]);
  expect(r.device.sync.status().pending).toBe(1);
  expect(count("GET zu-recs")).toBe(1);

  r.online(true);
  await up();
  await vi.waitFor(() => expect(r.device.sync.status().pending).toBe(0));
  expect(r.storage.existing(ALICE)?.atPath(POST, "mine")).toHaveLength(1);
});

test("a removal follows the record it removes, so the host discards that record's body", async () => {
  r = await rig();
  expect(await texts()).toEqual([]);
  const post = await r.granted([POST], (store) => store.write({ type: POST, key: "k", to: CITY, body: { text: "to take back" } }));
  await vi.waitFor(() => expect(r.device.sync.status().pending).toBe(0));
  const body = post.body as NonNullable<typeof post.body>;
  expect(r.storage.existing(ALICE)?.hasBody(body)).toBe(true);

  await r.granted([POST], (store) => store.remove({ type: POST, key: "k", to: CITY }));
  await vi.waitFor(() => expect(r.device.sync.status().pending).toBe(0));
  expect(r.storage.existing(ALICE)?.hasBody(body)).toBe(false);
  expect(await texts()).toEqual([]);
});

test("when the host answers `stale`, the device reads the set again before the write fails, so signing again starts from what the host holds", async () => {
  let once = true;
  r = await rig({
    sync: { live: false },
    check: (header) => {
      if (header.key !== "late" || !once) return undefined;
      once = false;
      return "stale";
    },
  });
  expect(await texts()).toEqual([]);
  await r.hostGets(await make(bob, { by: BOB, to: CITY, type: POST, key: "first", at: T }, { text: "got there first" }));
  expect(await texts()).toEqual([]);

  const write = () => r.granted([POST], (store) => store.write({ type: POST, key: "late", to: CITY, body: { text: "late" } }));
  await expect(write()).rejects.toMatchObject({ word: "stale", step: "again" });
  expect(await texts()).toEqual(["got there first"]);
  await write();
  expect((await texts()).sort()).toEqual(["got there first", "late"]);
});

test("a host that sends no bodies along with its answers: the bodies are fetched by their CIDs", async () => {
  r = await rig({ noBlocks: true });
  await r.hostGets(
    await make(bob, { by: BOB, to: CITY, type: POST, key: "a", at: T }, { text: "one" }),
    await make(bob, { by: BOB, to: CITY, type: POST, key: "b", at: T + 1 }, { text: "two" }),
  );
  expect(await texts()).toEqual(["two", "one"]);
  expect(count("GET rasl")).toBe(2);
});

test("a city's governance record is signed at the later of the device's clock and the host's", async () => {
  r = await rig({ aheadMs: 40_000 });
  expect(await r.device.store.query({ type: ROLE_TYPE, to: CITY })).toEqual([]);
  const before = Date.now();
  const note = await r.granted([POST], (store) => store.write({ type: POST, key: "k", to: CITY, body: { text: "hi" } }));
  expect(Number(note.at)).toBeLessThan(before + 30_000);
  const header = await r.granted([ROLE_TYPE], (store) =>
    store.write({ type: ROLE_TYPE, key: "join", to: CITY, body: { who: ALICE, kind: "resident", ok: true } }),
  );
  expect(Number(header.at)).toBeGreaterThanOrEqual(before + 40_000 - 1_000);
  const next = await r.granted([POST], (store) => store.write({ type: POST, key: "k2", to: CITY, body: { text: "after" } }));
  expect(Number(next.at)).toBe(Number(header.at) + 1);
});

test("the person's own record is signed by the device, with its key", async () => {
  r = await rig();
  const header = await r.granted([POST], (store) => store.write({ type: POST, key: "k", to: CITY, body: { text: "hi" }, at: T }));
  expect(header.by).toBe(ALICE);
  expect(header.pub).toBe(alice.pub);
});

test("a record the stream tells of without carrying it is fetched by its CID alone: its set is not compared", async () => {
  r = await rig({ sync: { liveCarry: false } });
  expect(await texts()).toEqual([]);
  await settled();
  const diffs = count("POST zu-diff");
  const rasl = count("GET rasl");

  await r.hostGets(await post("hello", T, "from bob"));
  await vi.waitFor(async () => expect(await texts()).toEqual(["from bob"]), SYNCED);
  await sleep(100);
  expect(count("GET rasl") - rasl).toBe(2);
  expect(count("POST zu-diff")).toBe(diffs);
});

test("a record the stream tells of that the host does not give is looked for by comparing its set", async () => {
  r = await rig();
  expect(await texts()).toEqual([]);
  await settled();
  const diffs = count("POST zu-diff");
  const sums = count("GET pol-diff-sum");
  const rasl = count("GET rasl");

  const ghost = await post("ghost", T, "never kept");
  r.opts.live?.publish(recordCid(ghost.header), ghost.header);
  await vi.waitFor(() => expect(count("GET pol-diff-sum")).toBeGreaterThan(sums));
  await vi.waitFor(() => expect(r.device.sync.status().syncing).toBe(false));
  expect(count("POST zu-diff")).toBe(diffs);
  expect(count("GET rasl") - rasl).toBe(1);
  expect(await texts()).toEqual([]);
});

test("more records at once than fetchLimit, not carried: each set that holds them is compared once, not each record fetched", async () => {
  r = await rig({ sync: { fetchLimit: 2, liveJitterMs: 50, liveCarry: false } });
  await r.hostGets(await post("first", T, "first"));
  expect(await texts()).toEqual(["first"]);
  expect(await r.device.store.query({ by: BOB, type: POST })).toHaveLength(1);
  await settled(2);
  const before = r.calls.length;
  const random = vi.spyOn(Math, "random").mockReturnValue(1);
  try {
    await r.hostGets(...(await Promise.all([1, 2, 3, 4, 5, 6].map((i) => post(`k${i}`, T + i, `post ${i}`)))));
    await vi.waitFor(async () => expect(await texts()).toHaveLength(7), SYNCED);
    await settled(2);
  } finally {
    random.mockRestore();
  }
  const after = r.calls.slice(before);
  expect(after.filter((c) => c === "POST zu-diff")).toHaveLength(2);
  expect(after[0]).toBe("GET pol-diff-sum");
  expect(after.filter((c) => c === "GET rasl")).toHaveLength(0);
  expect(after.filter((c) => c === "GET zu-recs")).toHaveLength(0);
  expect(after.filter((c) => c === "POST zu-pack").length).toBeGreaterThan(0);
});

test("an event that carries no record is followed after a wait of its own, up to liveJitterMs", async () => {
  r = await rig({ sync: { liveJitterMs: 200, liveCarry: false } });
  expect(await texts()).toEqual([]);
  await settled();
  const rasl = count("GET rasl");
  const random = vi.spyOn(Math, "random").mockReturnValue(1);
  try {
    const sent = Date.now();
    await r.hostGets(await post("later", T, "later"));
    await sleep(100);
    expect(count("GET rasl")).toBe(rasl);
    await vi.waitFor(async () => expect(await texts()).toEqual(["later"]), SYNCED);
    expect(Date.now() - sent).toBeGreaterThanOrEqual(190);
  } finally {
    random.mockRestore();
  }
});

test("a record the stream told of just before the network was cut is found by comparing when the host is back", async () => {
  r = await rig({ sync: { liveJitterMs: 200, liveCarry: false } });
  expect(await texts()).toEqual([]);
  await settled();
  const random = vi.spyOn(Math, "random").mockReturnValue(1);
  try {
    await r.hostGets(await post("cut", T, "told before the cut"));
    await sleep(100);
    r.online(false);
    await down();
    await sleep(200);
    expect(await texts()).toEqual([]);
    const diffs = count("POST zu-diff");

    r.online(true);
    await vi.waitFor(async () => expect(await texts()).toEqual(["told before the cut"]), SYNCED);
    expect(count("POST zu-diff")).toBeGreaterThan(diffs);
  } finally {
    random.mockRestore();
  }
});

test("missing records uncovered by compare are fetched in zu-pack batches without GET zu-recs or GET rasl", async () => {
  r = await rig({ sync: { fetchLimit: 2, live: false } });
  await r.hostGets(await post("first", T, "first"));
  expect(await texts()).toEqual(["first"]);
  expect(await r.device.store.query({ type: "ev/other", to: CITY })).toEqual([]);
  const reads = count("GET zu-recs");
  const rasl = count("GET rasl");
  const packs = count("POST zu-pack");

  await r.hostGets(...(await Promise.all([1, 2].map((i) => post(`k${i}`, T + i, `post ${i}`)))));
  await r.device.sync.now({ type: POST, to: CITY });
  expect(await texts()).toHaveLength(3);
  expect(count("GET zu-recs")).toBe(reads);
  expect(count("GET rasl") - rasl).toBe(0);
  expect(count("POST zu-pack") - packs).toBe(1);

  const other = (key: string, at: number) => make(bob, { by: BOB, to: CITY, type: "ev/other", key, at }, { text: key });
  await r.hostGets(...(await Promise.all([1, 2, 3].map((i) => other(`o${i}`, T + i)))));
  await r.device.sync.now({ type: "ev/other", to: CITY });
  expect(await r.device.store.query({ type: "ev/other", to: CITY })).toHaveLength(3);
  expect(count("GET zu-recs")).toBe(reads);
  expect(count("GET rasl") - rasl).toBe(0);
  expect(count("POST zu-pack") - packs).toBe(3);
});

test("a set larger than maxPages pages is held in part and said so; each comparison fetches at most as many records", async () => {
  r = await rig({ sync: { maxPages: 1, live: false } });
  await r.hostGets(await post("a", T, "one"), await post("b", T + 1, "two"), await post("c", T + 2, "three"));
  expect(await texts()).toEqual(["three", "two"]);
  expect(r.device.sync.status().cut).toEqual([{ to: CITY, type: POST }]);
  expect(count("GET zu-recs")).toBe(1);

  await r.device.sync.now();
  expect(await texts()).toEqual(["three", "two", "one"]);
  expect(r.device.sync.status().cut).toEqual([]);

  await r.hostGets(await post("d", T + 3, "four"), await post("e", T + 4, "five"), await post("f", T + 5, "six"));
  await r.device.sync.now();
  expect(await texts()).toHaveLength(5);
  expect(r.device.sync.status().cut).toEqual([{ to: CITY, type: POST }]);
  await r.device.sync.now();
  expect(await texts()).toHaveLength(6);
  expect(r.device.sync.status().cut).toEqual([]);
  expect(count("GET zu-recs")).toBe(1);
});

test("SyncSet interval rules preserve legacy IDs and enforce [since, until) containment and overlap", () => {
  expect(idOf({ to: CITY, type: POST })).toBe(`|${CITY}|${POST}`);
  expect(idOf({ to: CITY, type: POST, since: 100, until: 200 })).toBe(`|${CITY}|${POST}|100|200`);

  expect(covers({ to: CITY, type: "ev/*" }, { to: CITY, type: POST, since: 100, until: 200 })).toBe(true);
  expect(covers({ to: CITY, type: "ev/*", since: 50, until: 300 }, { to: CITY, type: POST, since: 100, until: 200 })).toBe(true);
  expect(covers({ to: CITY, type: "ev/*", since: 100, until: 200 }, { to: CITY, type: POST })).toBe(false);
  expect(covers({ to: CITY, type: "ev/*", since: 100, until: 200 }, { to: CITY, type: POST, since: 50, until: 150 })).toBe(false);

  expect(setsOverlap({ to: CITY, type: POST, since: 100, until: 200 }, { to: CITY, type: POST, since: 150, until: 250 })).toBe(true);
  expect(setsOverlap({ to: CITY, type: POST, since: 100, until: 200 }, { to: CITY, type: POST, since: 200, until: 300 })).toBe(false);

  expect(mayHoldRecord({ to: CITY, type: "ev/*", since: 100, until: 200 }, { by: BOB, to: CITY, type: POST })).toBe(true);
  expect(mayHoldRecord({ to: CITY, type: "ev/*", since: 100, until: 200 }, { by: BOB, to: CITY, type: POST, at: 150 })).toBe(true);
  expect(mayHoldRecord({ to: CITY, type: "ev/*", since: 100, until: 200 }, { by: BOB, to: CITY, type: POST, at: 99 })).toBe(false);
  expect(mayHoldRecord({ to: CITY, type: "ev/*", since: 100, until: 200 }, { by: BOB, to: CITY, type: POST, at: 200 })).toBe(false);

  expect(setOf({ to: CITY, type: POST, since: 200, until: 100 })).toBeUndefined();
  expect(setOf({ to: CITY, type: POST, until: 0 })).toBeUndefined();
  expect(setOf({ to: CITY, type: POST, since: -5, until: 100 })).toEqual({ to: CITY, type: POST, since: 0, until: 100 });
  expect(paramsOf({ to: CITY, type: POST, since: 100, until: 200 }).toString()).toBe(
    `to=${encodeURIComponent(CITY)}&type=${encodeURIComponent(POST)}&since=100&until=200`,
  );
});

test("Willow-style [since, until) windowed sync fetches and reconciles only the requested time window", async () => {
  r = await rig();
  const oldHistory = await Promise.all(Array.from({ length: 30 }, (_, i) => post(`old-${i}`, T + i, `old-${i}`)));
  const w1 = await post("w1", T + 1000, "win-1");
  const w2 = await post("w2", T + 1100, "win-2");
  const w3 = await post("w3", T + 1200, "win-3");
  const future = await Promise.all(Array.from({ length: 4 }, (_, i) => post(`fut-${i}`, T + 2000 + i, `fut-${i}`)));
  await r.hostGets(...oldHistory, w1, w2, w3, ...future);

  const firstPage = await r.device.store.query({ to: CITY, type: POST, since: T + 1000, until: T + 1500 });
  expect(firstPage.map((h) => h.body?.text)).toEqual(["win-3", "win-2"]);
  await vi.waitFor(
    async () =>
      expect((await r.device.store.localQuery({ to: CITY, type: POST })).map((h) => h.body?.text)).toEqual(["win-3", "win-2", "win-1"]),
    SYNCED,
  );
  await vi.waitFor(() => expect(r.device.sync.status().syncing).toBe(false));

  r.online(false);
  await down();
  const freshBus = new LiveBus();
  r.opts.live = freshBus;
  r.storage.bindLive(freshBus);
  await r.hostGets(
    await post("old-extra", T + 50, "old-extra"),
    await make(bob, { by: BOB, to: CITY, type: POST, key: "w1", at: T + 1300, prev: [recordCid(w1.header)] }, { text: "win-1-edited" }),
    await make(bob, { by: BOB, to: CITY, type: POST, key: "w2", at: T + 1350 }, null),
    await post("w4", T + 1400, "win-4"),
  );

  const readsBefore = count("GET zu-recs");
  r.online(true);
  await vi.waitFor(
    async () =>
      expect((await r.device.store.query({ to: CITY, type: POST, since: T + 1000, until: T + 1500 })).map((h) => h.body?.text)).toEqual([
        "win-4",
        "win-1-edited",
        "win-3",
      ]),
    SYNCED,
  );
  expect(count("POST zu-diff")).toBeGreaterThan(0);
  expect(count("GET zu-recs")).toBe(readsBefore);
  expect((await r.device.store.localQuery({ to: CITY, type: POST })).map((h) => h.body?.text)).toEqual(["win-4", "win-1-edited", "win-3"]);

  await r.reopen();
  const olderFirstPage = await r.device.store.query({ to: CITY, type: POST, since: T + 10, until: T + 15 });
  expect(olderFirstPage.map((h) => h.body?.text)).toEqual(["old-14", "old-13"]);
  await vi.waitFor(
    async () =>
      expect((await r.device.store.localQuery({ to: CITY, type: POST, since: T + 10, until: T + 15 })).map((h) => h.body?.text)).toEqual([
        "old-14",
        "old-13",
        "old-12",
        "old-11",
        "old-10",
      ]),
    SYNCED,
  );
  expect(await r.device.store.localQuery({ to: CITY, type: POST })).toHaveLength(8);
});

test("unconfirmed pending writes stay out of compare diff and do not double-deliver when compare races delivery", async () => {
  let armGates = false;
  let releaseDeliver!: () => void;
  const deliverGate = new Promise<void>((resolve) => {
    releaseDeliver = resolve;
  });
  let gatedFirstDeliver = false;
  let releaseDiff!: () => void;
  const diffGate = new Promise<void>((resolve) => {
    releaseDiff = resolve;
  });
  let sawDiffRequest = false;

  r = await rig({
    sync: { settleMs: 10 },
    intercept: async (call) => {
      if (call === "GET pol-diff-sum") return new Response("not found", { status: 404 });
      if (!armGates) return undefined;
      if (call === "POST zu-recs" && !gatedFirstDeliver) {
        gatedFirstDeliver = true;
        await deliverGate;
      }
      if (call === "POST zu-diff" && !sawDiffRequest) {
        sawDiffRequest = true;
        await diffGate;
      }
      return undefined;
    },
  });

  const seeded = await post("seeded", T + 1, "already-on-host");
  await r.hostGets(seeded);
  expect((await r.device.store.query({ to: CITY, type: POST })).map((h) => h.body?.text)).toEqual(["already-on-host"]);
  await settled();

  r.online(false);
  await down();
  await r.granted([POST], (s) => s.write({ type: POST, key: "local-pending", to: CITY, at: T + 2, body: { text: "in-flight" } }));
  expect(r.device.store.pending()).toHaveLength(1);

  const postsBefore = count("POST zu-recs");
  const diffsBefore = count("POST zu-diff");
  armGates = true;
  r.online(true);
  await up();
  const cmpPromise = r.device.sync.now({ to: CITY, type: POST });
  await vi.waitFor(() => expect(sawDiffRequest).toBe(true));

  releaseDeliver();
  await vi.waitFor(() => expect(r.device.store.pending()).toEqual([]));

  releaseDiff();
  await cmpPromise;
  await sleep(60);

  expect(count("POST zu-recs") - postsBefore).toBe(1);
  expect(count("POST zu-diff") - diffsBefore).toBeGreaterThanOrEqual(1);
});

test("status().syncedAt ignores declined sets instead of pinning the watermark at an old timestamp or undefined", async () => {
  let refuseLegacy = false;
  r = await rig({
    intercept: async (call, url) => {
      if (refuseLegacy && (call === "GET zu-recs" || call === "POST zu-diff") && url.searchParams.get("type") === "ev/legacy") {
        return new Response("denied", { status: 403 });
      }
      return undefined;
    },
  });
  await r.hostGets(await post("p1", T + 1, "one"));
  await r.device.store.query({ to: CITY, type: POST });
  await vi.waitFor(() => expect(r.device.sync.status().syncedAt).toBeDefined());
  const firstSyncedAt = r.device.sync.status().syncedAt as number;

  refuseLegacy = true;
  await r.device.store.query({ to: CITY, type: "ev/legacy" });
  await sleep(50);

  expect(r.device.sync.status().syncedAt).toBeGreaterThanOrEqual(firstSyncedAt);
});

test("compare catches up 64 missing records and bodies in 1 POST zu-pack request instead of 128 GET rasl requests, and authenticates private me/box packs", async () => {
  r = await rig({ sync: { live: false, fetchLimit: 64 } });
  await r.hostGets(
    await post("seed", T, "seed"),
    await make(alice, { by: ALICE, type: "me/box", key: "slot-0", at: T }, { v: 1, box: new Uint8Array([1]) }),
  );
  expect(await texts()).toEqual(["seed"]);
  expect(await r.device.store.query({ by: ALICE, type: "me/box" })).toHaveLength(1);

  const missingPublic = await Promise.all(Array.from({ length: 64 }, (_, i) => post(`m${i}`, T + 10 + i, `msg ${i}`)));
  const missingPrivate = await Promise.all(
    Array.from({ length: 5 }, (_, i) =>
      make(alice, { by: ALICE, type: "me/box", key: `slot-${i + 1}`, at: T + 100 + i }, { v: 1, box: new Uint8Array([i + 2]) }),
    ),
  );
  await r.hostGets(...missingPublic, ...missingPrivate);

  const beforeCalls = r.calls.length;
  await r.device.sync.now({ to: CITY, type: POST });
  expect(await texts()).toHaveLength(65);
  const publicCalls = r.calls.slice(beforeCalls);
  expect(publicCalls.filter((c) => c === "POST zu-pack")).toHaveLength(1);
  expect(publicCalls.filter((c) => c === "GET rasl")).toHaveLength(0);
  expect(publicCalls.filter((c) => c === "GET zu-recs")).toHaveLength(0);

  const beforePrivate = r.calls.length;
  await r.device.sync.now({ by: ALICE, type: "me/box" });
  const privateHeld = await r.device.store.query({ by: ALICE, type: "me/box" });
  expect(privateHeld).toHaveLength(6);
  expect(privateHeld.every((h) => h.body !== undefined)).toBe(true);
  const privateCalls = r.calls.slice(beforePrivate);
  expect(privateCalls.filter((c) => c === "POST zu-pack")).toHaveLength(1);
  expect(privateCalls.filter((c) => c === "GET rasl")).toHaveLength(0);
});

test("compare falls back to GET rasl when a legacy host responds 404 or 405 to POST zu-pack", async () => {
  let packStatus = 404;
  r = await rig({
    sync: { live: false },
    intercept: (call) => (call === "POST zu-pack" ? new Response("not found", { status: packStatus }) : undefined),
  });
  await r.hostGets(await post("seed", T, "seed"));
  expect(await texts()).toEqual(["seed"]);

  await r.hostGets(await post("p1", T + 1, "one"), await post("p2", T + 2, "two"));
  let raslBefore = count("GET rasl");
  await r.device.sync.now({ to: CITY, type: POST });
  expect(await texts()).toEqual(["two", "one", "seed"]);
  expect(count("GET rasl") - raslBefore).toBe(4);

  packStatus = 405;
  await r.hostGets(await post("p3", T + 3, "three"));
  raslBefore = count("GET rasl");
  await r.device.sync.now({ to: CITY, type: POST });
  expect(await texts()).toEqual(["three", "two", "one", "seed"]);
  expect(count("GET rasl") - raslBefore).toBe(2);
});

test("replays a live-watched set after HTTP 502 during Negentropy diff once link probe recovers", async () => {
  let failNextDiff502 = false;
  r = await rig({
    intercept(call) {
      if (call === "POST zu-diff" && failNextDiff502) {
        failNextDiff502 = false;
        return new Response("Bad Gateway", { status: 502, headers: { "content-type": "text/plain" } });
      }
      return undefined;
    },
    sync: { live: true, liveRetryMs: 15, liveRetryMaxMs: 40, liveSpreadMs: 0 },
  });

  const n1 = await make(alice, { by: ALICE, to: CITY, type: "pol/note", key: "n1", at: T - 2_000 }, { text: "first" });
  await r.hostGets(n1);

  const initial = await r.device.store.query({ to: CITY, type: "pol/note" });
  expect(initial.map((x) => x.header.key)).toEqual(["n1"]);
  await vi.waitFor(() => expect(r.device.sync.status().live).toBe(true));

  const n2Body = { text: "second" };
  const n2 = await make(alice, { by: ALICE, to: CITY, type: "pol/note", key: "n2", at: T - 1_000 }, n2Body);
  await deliver(
    { storage: r.storage, keys: r.opts.keys },
    decode(encode({ recs: [n2.header], blocks: { [bodyCid(n2Body).toString()]: n2Body } })),
  );

  failNextDiff502 = true;
  await r.device.sync.now({ to: CITY, type: "pol/note" });

  await up();
  await vi.waitFor(async () => {
    const held = await r.device.store.localQuery({ to: CITY, type: "pol/note" });
    expect(held.map((x) => x.header.key).sort()).toEqual(["n1", "n2"]);
  }, SYNCED);
});

test("replays a live-watched set after HTTP 502 during zu-pack fetch once link probe recovers", async () => {
  let failNextPack502 = false;
  r = await rig({
    intercept(call) {
      if (call === "POST zu-pack" && failNextPack502) {
        failNextPack502 = false;
        return new Response("Bad Gateway", { status: 502, headers: { "content-type": "text/plain" } });
      }
      return undefined;
    },
    sync: { live: true, liveRetryMs: 15, liveRetryMaxMs: 40, liveSpreadMs: 0 },
  });

  const n1 = await make(alice, { by: ALICE, to: CITY, type: "pol/note", key: "n1", at: T - 2_000 }, { text: "first" });
  await r.hostGets(n1);

  expect((await r.device.store.query({ to: CITY, type: "pol/note" })).map((x) => x.header.key)).toEqual(["n1"]);
  await settled();

  const n2Body = { text: "second" };
  const n2 = await make(alice, { by: ALICE, to: CITY, type: "pol/note", key: "n2", at: T - 1_000 }, n2Body);
  await deliver(
    { storage: r.storage, keys: r.opts.keys },
    decode(encode({ recs: [n2.header], blocks: { [bodyCid(n2Body).toString()]: n2Body } })),
  );

  failNextPack502 = true;
  await r.device.sync.now({ to: CITY, type: "pol/note" });

  await up();
  await vi.waitFor(async () => {
    const held = await r.device.store.localQuery({ to: CITY, type: "pol/note" });
    expect(held.map((x) => x.header.key).sort()).toEqual(["n1", "n2"]);
  }, SYNCED);
});

test("reconciles the affected set after HTTP 502 on a zu-live hinted RASL fetch once link recovers", async () => {
  let failNextRasl502 = false;
  r = await rig({
    intercept(call) {
      if (call === "GET rasl" && failNextRasl502) {
        failNextRasl502 = false;
        return new Response("Bad Gateway", { status: 502, headers: { "content-type": "text/plain" } });
      }
      return undefined;
    },
    sync: { live: true, liveCarry: false, liveJitterMs: 1, liveRetryMs: 15, liveRetryMaxMs: 40, liveSpreadMs: 0 },
  });

  const n1 = await make(alice, { by: ALICE, to: CITY, type: "pol/note", key: "n1", at: T - 2_000 }, { text: "seed" });
  await r.hostGets(n1);

  expect((await r.device.store.query({ to: CITY, type: "pol/note" })).map((x) => x.header.key)).toEqual(["n1"]);
  await vi.waitFor(() => expect(r.device.sync.status().live).toBe(true));

  failNextRasl502 = true;
  const n2 = await make(alice, { by: ALICE, to: CITY, type: "pol/note", key: "n2", at: T - 1_000 }, { text: "live-hint" });
  await r.hostGets(n2);
  r.opts.live?.publish(recordCid(n2.header), n2.header);

  await vi.waitFor(() => expect(failNextRasl502).toBe(false), SYNCED);
  await up();
  await vi.waitFor(async () => {
    const held = await r.device.store.localQuery({ to: CITY, type: "pol/note" });
    expect(held.map((x) => x.header.key).sort()).toEqual(["n1", "n2"]);
  }, SYNCED);
});

test("401 and 403 on private sync runs and zu-live streams stop retrying without dropping link, and resume on registration transition or keys/loaded", async () => {
  let authStatus: 200 | 401 | 403 = 401;
  let privateReads = 0;
  let privateDiffs = 0;
  let privateLives = 0;
  r = await rig({
    intercept(call, url, _answer, req) {
      const isPrivate =
        url.searchParams.get("by") === ALICE || url.searchParams.get("type") === "me/box" || req.headers.has("authorization");
      if (!isPrivate) return undefined;
      if (call === "GET zu-recs") privateReads += 1;
      if (call === "POST zu-diff" || call === "GET pol-diff-sum") privateDiffs += 1;
      if (call === "GET zu-live") privateLives += 1;
      if (
        authStatus !== 200 &&
        (call === "GET zu-recs" || call === "POST zu-diff" || call === "GET pol-diff-sum" || call === "GET zu-live")
      ) {
        return new Response("auth rejected", { status: authStatus });
      }
      return undefined;
    },
    sync: { live: true, liveRetryMs: 15, liveRetryMaxMs: 30, liveSpreadMs: 0 },
  });

  let linkDrops = 0;
  r.device.on("link/state", (state) => {
    if (state !== "up") linkDrops += 1;
  });

  await r.hostGets(
    await post("pub1", T, "public"),
    await make(alice, { by: ALICE, type: "me/box", key: "slot-0", at: T }, { v: 1, box: new Uint8Array([1]) }),
  );

  expect(await texts()).toEqual(["public"]);
  expect(await r.device.store.query({ by: ALICE, type: "me/box" })).toEqual([]);
  await settled(1);
  await vi.waitFor(() => {
    expect(privateReads).toBe(1);
    expect(privateLives).toBe(1);
  });

  r.device.emit("sync/go");
  r.device.emit("link/state", "up", "retrying", r.device.link.origin);
  await sleep(90);

  expect(privateReads).toBe(1);
  expect(privateDiffs).toBe(0);
  expect(privateLives).toBe(1);
  expect(linkDrops).toBe(0);
  expect(r.device.link.state).toBe("up");

  let regState: RegistrationState = "registering";
  r.device.provide("registration", { status: () => ({ state: regState }) });
  r.device.emit("registration/status");
  await sleep(40);
  expect(privateReads).toBe(1);
  expect(privateLives).toBe(1);

  authStatus = 403;
  regState = "registered";
  r.device.emit("registration/status");
  await vi.waitFor(() => {
    expect(privateReads).toBe(2);
    expect(privateLives).toBe(2);
  });

  r.device.emit("registration/status");
  r.device.emit("sync/go");
  await sleep(90);
  expect(privateReads).toBe(2);
  expect(privateLives).toBe(2);
  expect(linkDrops).toBe(0);

  authStatus = 200;
  regState = "unregistered";
  r.device.emit("registration/status");
  regState = "registered";
  r.device.emit("registration/status");

  await vi.waitFor(async () => {
    expect(await r.device.store.localQuery({ by: ALICE, type: "me/box" })).toHaveLength(1);
  }, SYNCED);
  await settled(2);

  authStatus = 401;
  await r.device.sync.now({ by: ALICE, type: "me/box" });
  const diffsAfter401 = privateDiffs;
  expect(diffsAfter401).toBeGreaterThanOrEqual(1);
  r.device.emit("sync/go");
  r.device.emit("link/state", "up", "retrying", r.device.link.origin);
  await sleep(80);
  expect(privateDiffs).toBe(diffsAfter401);
  expect(linkDrops).toBe(0);

  authStatus = 200;
  await r.hostGets(await make(alice, { by: ALICE, type: "me/box", key: "slot-1", at: T + 10 }, { v: 1, box: new Uint8Array([2]) }));
  const aliceSecret = fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60");
  r.device.keys.load({ did: ALICE, signer: alice, self: selfKey(aliceSecret) });

  await vi.waitFor(async () => {
    expect(await r.device.store.localQuery({ by: ALICE, type: "me/box" })).toHaveLength(2);
  }, SYNCED);
  await settled(2);
  expect(linkDrops).toBe(0);
});
