import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import { chooseRecordDb, IndexedDb, KeyService, LinkService, RecordClient, type RecordDb, SyncService } from "../src/index.ts";
import { FakeKeyRange } from "./fake-idb.ts";
import { opfsWorld, Page, type World } from "./opfs-world.ts";
import { ALICE, alice, BOB, bob, CITY, LINK, type Made, make, STORE, SYNC, T } from "./rig.ts";

const NOTE = "pol/note";
const NAME = `pol-records:${ALICE}`;
const DAY = 86_400_000;
const arrivals = (recs: readonly Made[]) => recs.map((m) => (m.body ? { header: m.header, body: m.body } : { header: m.header }));

afterEach(() => {
  vi.unstubAllGlobals();
});

async function storeOn(db: RecordDb): Promise<Context> {
  const ctx = new Context();
  ctx.on("store/is-key", async () => true);
  ctx.on("store/db", () => db);
  await ctx.use(KeyService, { sensitive: [] });
  await ctx.use(RecordClient, { ...STORE, name: NAME });
  ctx.keys.load({ did: ALICE, signer: alice });
  await ctx.store.ready();
  return ctx;
}

const write = (ctx: Context, key: string, text: string, at: number) =>
  ctx.intercept("keys", { types: [NOTE] }).store.write({ type: NOTE, key, to: CITY, at, body: { text } });

const notes = async (ctx: Context) => (await ctx.store.localQuery({ to: CITY, type: NOTE })).map((r) => [r.header.key, r.pending ?? false]);

async function keptInIndexedDb(world: World, more = 0): Promise<void> {
  vi.stubGlobal("indexedDB", world.idb);
  vi.stubGlobal("IDBKeyRange", FakeKeyRange);
  const old = await storeOn(new IndexedDb(NAME));
  const given: Made[] = [await make(bob, { by: BOB, type: NOTE, key: "legacy-bob", at: T + 5, to: CITY }, { text: "from old idb" })];
  for (let i = 0; i < more; i++) given.push(await make(bob, { by: BOB, type: NOTE, key: `more-${i}`, at: T + 100 + i, to: CITY }, { i }));
  await old.store.acceptAll(arrivals(given));
  await write(old, "legacy-pending", "unsent in idb", T + 15);
  await old.store.markSynced({ id: `|${CITY}|pol/*`, to: CITY, type: "pol/*", syncedAt: 777_000 });
  await old.fiber.dispose();
}

const choose = (world: World, keep = "auto", page?: Page) =>
  chooseRecordDb(keep, NAME, { startMs: 1_500, keepIndexedDbDays: 30, opfs: world.env(page) });

test("a page whose workers have no createSyncAccessHandle keeps its records in IndexedDB, and says why", async () => {
  const world = await opfsWorld();
  vi.stubGlobal("indexedDB", world.idb);
  vi.stubGlobal("IDBKeyRange", FakeKeyRange);
  world.unsupported = true;
  try {
    const chosen = await choose(world);
    expect(chosen.backend).toBe("indexeddb");
    expect(chosen.fellBack).toMatch(/unsupported/);
    expect(world.open).toBe(0);
    expect(world.locks.held(`pol-opfs-lock:${NAME}`)).toBe(false);
    chosen.db.close();
    await expect(choose(world, "opfs")).rejects.toThrow(/OPFS/);
  } finally {
    world.dispose();
  }
});

test("a page whose workers can keep SQLite on OPFS keeps its records there, also with nothing to move", async () => {
  const world = await opfsWorld();
  try {
    const chosen = await choose(world);
    expect(chosen.backend).toBe("opfs");
    const ctx = await storeOn(chosen.db);
    expect(ctx.store.kept()).toEqual({ backend: "given" });
    await write(ctx, "n", "kept", T + 1);
    expect(await notes(ctx)).toEqual([["n", true]]);
    expect(
      world
        .file(NAME)
        ?.open()
        .waiting.map((r) => r.key),
    ).toEqual(["n"]);
    await ctx.fiber.dispose();
  } finally {
    world.dispose();
  }
});

test("the move copies records, the queue, bodies and sets, and leaves IndexedDB as it was", async () => {
  const world = await opfsWorld();
  try {
    await keptInIndexedDb(world);
    const chosen = await choose(world);
    expect(chosen.backend).toBe("opfs");
    const ctx = await storeOn(chosen.db);
    expect(ctx.store.pending().map((e) => e.key)).toEqual(["legacy-pending"]);
    expect(ctx.store.sets()).toMatchObject([{ id: `|${CITY}|pol/*`, to: CITY, type: "pol/*", syncedAt: 777_000 }]);
    const rows = await ctx.store.query({ to: CITY, type: NOTE });
    expect(rows.map((r) => [r.header.key, r.body?.text, r.pending ?? false])).toEqual([
      ["legacy-pending", "unsent in idb", true],
      ["legacy-bob", "from old idb", false],
    ]);
    expect(world.file(NAME)?.getMeta("idb_moved_at")).toBe(String(world.now));
    await ctx.fiber.dispose();
    const old = await storeOn(new IndexedDb(NAME));
    expect(await notes(old)).toEqual([
      ["legacy-pending", true],
      ["legacy-bob", false],
    ]);
    await old.fiber.dispose();
  } finally {
    world.dispose();
  }
});

test("a disk that fills during the move leaves the page on IndexedDB with nothing lost, and the move goes on later", async () => {
  const world = await opfsWorld();
  try {
    await keptInIndexedDb(world, 600);
    world.room = 2_000;
    const first = await choose(world);
    expect(first.backend).toBe("indexeddb");
    expect(first.fellBack).toMatch(/full/);
    expect(world.file(NAME)?.getMeta("idb_moved_at")).toBeUndefined();
    const upTo = world.file(NAME)?.getMeta("idb_moved_up_to");
    expect(upTo).toBeDefined();
    const fallback = await storeOn(first.db);
    expect(fallback.store.pending().map((e) => e.key)).toEqual(["legacy-pending"]);
    await write(fallback, "while-full", "written to IndexedDB", T + 2_000);
    await fallback.fiber.dispose();
    world.room = undefined;
    const second = await choose(world);
    expect(second.backend).toBe("opfs");
    const ctx = await storeOn(second.db);
    expect(
      ctx.store
        .pending()
        .map((e) => e.key)
        .sort(),
    ).toEqual(["legacy-pending", "while-full"]);
    expect((await ctx.store.localQuery({ to: CITY, type: NOTE })).length).toBe(603);
    await ctx.fiber.dispose();
  } finally {
    world.dispose();
  }
}, 30_000);

test("IndexedDB that cannot be read during the move is not marked moved: the page stays on IndexedDB", async () => {
  const world = await opfsWorld();
  try {
    await keptInIndexedDb(world);
    world.idb.failReads = 1;
    const chosen = await choose(world);
    expect(chosen.backend).toBe("indexeddb");
    expect(world.file(NAME)?.getMeta("idb_moved_at")).toBeUndefined();
    chosen.db.close();
    expect((await choose(world)).backend).toBe("opfs");
  } finally {
    world.dispose();
  }
});

test("after the move, a record an older page left waiting in IndexedDB is copied at the next start", async () => {
  const world = await opfsWorld();
  try {
    await keptInIndexedDb(world);
    const moved = await choose(world);
    expect(moved.backend).toBe("opfs");
    await (await storeOn(moved.db)).fiber.dispose();
    const old = await storeOn(new IndexedDb(NAME));
    await write(old, "old-tab", "written after the move", T + 50);
    await old.fiber.dispose();
    const next = await choose(world);
    const ctx = await storeOn(next.db);
    expect(
      ctx.store
        .pending()
        .map((e) => e.key)
        .sort(),
    ).toEqual(["legacy-pending", "old-tab"]);
    await ctx.fiber.dispose();
  } finally {
    world.dispose();
  }
});

test("IndexedDB goes only days after the move, and not while a page keeps its records there", async () => {
  const world = await opfsWorld();
  try {
    await keptInIndexedDb(world);
    const moved = await choose(world);
    moved.db.close();
    world.now += 31 * DAY;
    world.locks.request(`pol-idb:${NAME}`, {}, () => new Promise<void>((release) => setTimeout(release, 300)));
    (await choose(world)).db.close();
    expect(world.idb.has(NAME)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 350));
    (await choose(world)).db.close();
    expect(world.idb.has(NAME)).toBe(false);
  } finally {
    world.dispose();
  }
});

test("a page opened while another moves a large IndexedDB waits for it instead of giving up", async () => {
  const world = await opfsWorld();
  try {
    await keptInIndexedDb(world, 1_200);
    world.idb.slowMs = 450;
    const first = choose(world, "auto", new Page());
    await new Promise((resolve) => setTimeout(resolve, 30));
    const second = choose(world, "auto", new Page());
    const [a, b] = await Promise.all([first, second]);
    expect([a.backend, b.backend]).toEqual(["opfs", "opfs"]);
    world.idb.slowMs = 0;
    const tabA = await storeOn(a.db);
    const tabB = await storeOn(b.db);
    expect((await tabB.store.localQuery({ to: CITY, type: NOTE })).length).toBe(1_202);
    expect(world.open).toBe(1);
    await tabA.fiber.dispose();
    await tabB.fiber.dispose();
  } finally {
    world.dispose();
  }
}, 30_000);

test("pages share one worker; when the leader goes, a follower's unanswered request is answered by its own worker", async () => {
  const world = await opfsWorld();
  try {
    const pageA = new Page();
    const pageB = new Page();
    const a = await choose(world, "auto", pageA);
    const b = await choose(world, "auto", pageB);
    const tabA = await storeOn(a.db);
    const tabB = await storeOn(b.db);
    const heardInB: string[] = [];
    tabB.on("store/changed", (h) => heardInB.push(h.key));
    await write(tabA, "from-leader", "one", T + 10);
    await vi.waitFor(() => expect(heardInB).toContain("from-leader"));
    await write(tabB, "from-follower", "two", T + 20);
    expect(await notes(tabA)).toEqual([
      ["from-follower", true],
      ["from-leader", true],
    ]);
    const asked = write(tabB, "during-failover", "three", T + 30);
    pageA.hide(false);
    await asked;
    expect(await notes(tabB)).toEqual([
      ["during-failover", true],
      ["from-follower", true],
      ["from-leader", true],
    ]);
    expect(world.open).toBe(1);
    await tabA.fiber.dispose();
    await tabB.fiber.dispose();
  } finally {
    world.dispose();
  }
});

test("a page put in the back-forward cache lets the database go, and takes part again when it is shown", async () => {
  const world = await opfsWorld();
  try {
    const pageA = new Page();
    const tabA = await storeOn((await choose(world, "auto", pageA)).db);
    await write(tabA, "before", "a", T + 1);
    pageA.hide(true);
    await vi.waitFor(() => expect(world.locks.held(`pol-opfs-lock:${NAME}`)).toBe(false));
    const tabC = await storeOn((await choose(world, "auto", new Page())).db);
    await write(tabC, "while-hidden", "c", T + 2);
    pageA.show();
    expect(await notes(tabA)).toEqual([
      ["while-hidden", true],
      ["before", true],
    ]);
    await tabA.fiber.dispose();
    await tabC.fiber.dispose();
  } finally {
    world.dispose();
  }
});

test("a follower page hears of late bodies, discards and purged city copies the leader keeps (main #142)", async () => {
  const world = await opfsWorld();
  try {
    const tab1 = await storeOn((await choose(world, "auto", new Page())).db);
    const tab2 = await storeOn((await choose(world, "auto", new Page())).db);
    const heard: string[] = [];
    tab2.on("store/changed", (h) => heard.push(h.key));

    const bare = await make(bob, { by: BOB, type: NOTE, key: "late-body-note", at: T + 10, to: CITY }, { text: "arrived-later" });
    await tab1.store.acceptAll([{ header: bare.header }]);
    await vi.waitFor(() => expect(heard).toContain("late-body-note"));
    expect((await tab2.store.query({ to: CITY, type: NOTE }))[0]?.body).toBeUndefined();

    heard.length = 0;
    await tab1.store.keepBodies([{ header: bare.header, body: { text: "arrived-later" } }]);
    await vi.waitFor(async () => {
      expect(heard).toContain("late-body-note");
      expect((await tab2.store.query({ to: CITY, type: NOTE }))[0]?.body?.text).toBe("arrived-later");
    });

    heard.length = 0;
    expect(await tab1.store.purgeForeignCache(CITY, ALICE)).toBe(1);
    await vi.waitFor(async () => {
      expect(heard).toContain("late-body-note");
      expect(await tab2.store.query({ to: CITY, type: NOTE })).toEqual([]);
    });

    const temp = await make(bob, { by: BOB, type: NOTE, key: "discarded-note", at: T + 20, to: CITY }, { text: "temp" });
    await tab1.store.acceptAll(arrivals([temp]));
    await vi.waitFor(() => expect(heard).toContain("discarded-note"));
    heard.length = 0;
    await tab1.store.discard(temp.id);
    await vi.waitFor(async () => {
      expect(heard).toContain("discarded-note");
      expect(await tab2.store.query({ to: CITY, type: NOTE })).toEqual([]);
    });
    await tab1.fiber.dispose();
    await tab2.fiber.dispose();
  } finally {
    world.dispose();
  }
});

test("cross-tab OPFS reread clears settled pending entries from m.waiting instead of leaving stale Entry references", async () => {
  const world = await opfsWorld();
  try {
    const tab1 = await storeOn((await choose(world, "auto", new Page())).db);
    const tab2 = await storeOn((await choose(world, "auto", new Page())).db);

    const h1 = await write(tab1, "p1", "first", T + 30);
    const h2 = await write(tab1, "p2", "second", T + 31);
    expect(tab1.store.pending()).toHaveLength(2);
    await vi.waitFor(() => expect(tab2.store.pending()).toHaveLength(2));

    const ids = tab1.store.pending().map((e) => e.id);
    await tab1.store.settleAll(ids.map((id) => [id, "ok"] as const));
    expect(tab1.store.pending()).toEqual([]);
    await vi.waitFor(() => expect(tab2.store.pending()).toEqual([]));

    const h3 = await write(tab1, "p3", "third", T + 32);
    await vi.waitFor(() => expect(tab2.store.pending()).toHaveLength(1));
    const [p3] = tab1.store.pending();
    if (!p3) throw new Error("expected pending p3");
    expect(p3.header).toEqual(h3);
    await tab2.store.settleAll([[p3.id, "deny"]]);
    expect(tab2.store.pending()).toEqual([]);
    expect(tab2.store.refused().map((r) => r.word)).toEqual(["deny"]);
    await vi.waitFor(() => {
      expect(tab1.store.pending()).toEqual([]);
      expect(tab1.store.refused().map((r) => r.word)).toEqual(["deny"]);
    });
    expect(h1.key).toBe("p1");
    expect(h2.key).toBe("p2");

    await tab1.fiber.dispose();
    await tab2.fiber.dispose();
  } finally {
    world.dispose();
  }
});

test("an account removed from this device closes its database on every page, so that its files can go", async () => {
  const world = await opfsWorld();
  try {
    const a = await choose(world, "auto", new Page());
    const b = await choose(world, "auto", new Page());
    expect(world.open).toBe(1);
    const say = world.env().createChannel?.("pol:account");
    say?.postMessage({ activeDid: null, purgedDid: BOB });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(world.open).toBe(1);
    say?.postMessage({ activeDid: null, purgedDid: ALICE });
    await vi.waitFor(() => expect(world.locks.held(`pol-opfs-lock:${NAME}`)).toBe(false));
    expect(world.open).toBe(0);
    await expect(a.db.open()).rejects.toThrow(/closed/);
    await expect(b.db.open()).rejects.toThrow(/closed/);
  } finally {
    world.dispose();
  }
});

test("hidden tab that misses BroadcastChannel settle deltas heals m.waiting and emits sync/status to 0 on foreground", async () => {
  const world = await opfsWorld();
  try {
    const page1 = new Page();
    const page2 = new Page();
    const tab1 = await storeOn((await choose(world, "auto", page1)).db);
    const tab2 = await storeOn((await choose(world, "auto", page2)).db);

    for (const tab of [tab1, tab2]) {
      tab.on("link/fetch", async () => new Response(new Uint8Array([0xa0]), { status: 200 }));
      await tab.use(LinkService, LINK);
      await tab.use(SyncService, { ...SYNC, live: false });
    }
    await vi.waitFor(() => {
      expect(tab1.sync.inspect().leader).toBe(true);
      expect(tab2.sync.inspect().leader).toBe(false);
    });

    let followerShownPending = tab2.sync.status().pending;
    tab2.on("sync/status", () => {
      followerShownPending = tab2.sync.status().pending;
    });

    for (let i = 0; i < 18; i++) {
      await write(tab1, `item-${i}`, `Item ${i}`, T + 100 + i);
    }
    await vi.waitFor(() => {
      expect(tab2.store.pending()).toHaveLength(18);
      expect(followerShownPending).toBe(18);
    });

    page2.background();
    const ids = tab1.store.pending().map((e) => e.id);
    await tab1.store.settleAll(ids.map((id) => [id, "ok"] as const));
    expect(tab1.store.pending()).toEqual([]);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(tab2.store.pending()).toHaveLength(18);

    page2.foreground();
    await vi.waitFor(() => {
      expect(tab2.sync.inspect().leader).toBe(false);
      expect(tab2.store.pending()).toEqual([]);
      expect(followerShownPending).toBe(0);
    });

    await tab1.fiber.dispose();
    await tab2.fiber.dispose();
  } finally {
    world.dispose();
  }
});
