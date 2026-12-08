import type { LiveFields } from "@pol/boot/config";
import { blobRef, utf8 } from "@pol/zu";
import type { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import { FileError, FileService, type FilesConfig, MemoryFileDb } from "../src/index.ts";
import { BOB, bob, CITY, make, type Rig, rig, T } from "./rig.ts";

const PIC = "test/pic";
const FILES = {
  maxBytes: 1024,
  maxReadBytes: 4096,
  keep: "memory",
  name: "test-files",
  tickMs: 20,
  recheckMs: 60_000,
  uploadMs: 400,
} satisfies LiveFields<FilesConfig>;

let r: Rig;
afterEach(async () => {
  await r.stop();
});

async function withFiles(device: Context, db: MemoryFileDb, config: Partial<LiveFields<FilesConfig>> = {}): Promise<Context> {
  device.on("files/db", () => db);
  await device.use(FileService, { ...FILES, ...config });
  return device;
}

async function asApp<T>(device: Context, write: readonly string[] | undefined, fn: (ctx: Context) => Promise<T>): Promise<T> {
  let out!: Promise<T>;
  const row = write === undefined ? device : device.intercept("files", { write });
  await row.intercept("keys", { types: [PIC] }).use({
    name: "pictures",
    inject: ["files", "store"],
    apply(ctx: Context) {
      out = fn(ctx);
    },
  });
  return out;
}

async function onHost(cid: string): Promise<Uint8Array | undefined> {
  const res = await fetchHost(`/.well-known/rasl/${cid}`);
  return res.ok ? new Uint8Array(await res.arrayBuffer()) : undefined;
}

let fetchHost: (path: string, init?: RequestInit) => Promise<Response>;

async function start(options: Parameters<typeof rig>[0] = {}): Promise<MemoryFileDb> {
  r = await rig(options);
  const { createHandler } = await import("@pol/host");
  const handler = createHandler(r.opts);
  fetchHost = (path, init) => handler(new Request(`http://host.test${path}`, init));
  const db = new MemoryFileDb();
  await withFiles(r.device, db);
  return db;
}

const bytes = utf8("a small picture");

test("offline, a file is kept and read back at once; nothing goes to the host", async () => {
  await start({ offline: true });
  const kept = await asApp(r.device, ["image/*"], (ctx) => ctx.files.put(bytes, "image/png"));
  expect(kept.size).toBe(bytes.length);
  expect(kept.type).toBe("image/png");
  expect(kept.ref.ref.toString()).toBe(kept.cid);
  expect(kept.ref).toEqual(blobRef(bytes, "image/png"));
  expect(await r.device.files.read(kept.cid)).toEqual(bytes);
  expect(await r.device.files.state(kept.cid)).toBe("pending");
  expect(r.calls.filter((c) => c.includes("zu-blob"))).toEqual([]);
});

test("the file reaches the host once its record has, after the host comes back", async () => {
  await start({ offline: true });
  const seen: string[] = [];
  const kept = await asApp(r.device, ["image/png"], async (ctx) => {
    ctx.files.watch((cid) => void seen.push(cid));
    const file = await ctx.files.put(bytes, "image/png");
    await ctx.store.write({ type: PIC, key: "one", body: { picture: file.ref }, to: CITY });
    return file;
  });
  expect(await onHost(kept.cid)).toBeUndefined();

  r.online(true);
  await vi.waitFor(async () => expect(await r.device.files.state(kept.cid)).toBe("sent"), { timeout: 3_000 });
  expect(await onHost(kept.cid)).toEqual(bytes);
  expect(r.device.files.pending()).toEqual([]);
  expect(seen.filter((cid) => cid === kept.cid).length).toBeGreaterThanOrEqual(2);
});

test("a file kept before its record waits for the record, then goes", async () => {
  await start({ sync: { settleMs: 2_000 } });
  const kept = await asApp(r.device, ["image/png"], (ctx) => ctx.files.put(bytes, "image/png"));
  await vi.waitFor(() => expect(r.calls).toContain("PUT zu-blob"));
  expect(await r.device.files.state(kept.cid)).toBe("pending");

  await asApp(r.device, ["image/png"], (ctx) => ctx.store.write({ type: PIC, key: "one", body: { picture: kept.ref }, to: CITY }));
  await vi.waitFor(async () => expect(await r.device.files.state(kept.cid)).toBe("sent"), { timeout: 3_000 });
  expect(await onHost(kept.cid)).toEqual(bytes);
});

test("a page that closes before the upload loses nothing: the next visit sends it", async () => {
  const db = await start({ offline: true });
  const kept = await asApp(r.device, ["image/png"], async (ctx) => {
    const file = await ctx.files.put(bytes, "image/png");
    await ctx.store.write({ type: PIC, key: "one", body: { picture: file.ref }, to: CITY });
    return file;
  });

  const device = await withFiles(await r.reopen(), db);
  expect(await device.files.state(kept.cid)).toBe("pending");
  expect(await device.files.read(kept.cid)).toEqual(bytes);

  r.online(true);
  await vi.waitFor(async () => expect(await device.files.state(kept.cid)).toBe("sent"), { timeout: 3_000 });
  expect(await onHost(kept.cid)).toEqual(bytes);
});

test("no grant, a type not granted, too large, or not a media type: refused in the call, with its word", async () => {
  await start({ offline: true });
  const refusal = (write: readonly string[] | undefined, data: Uint8Array, type: string) =>
    asApp(r.device, write, (ctx) => ctx.files.put(data, type)).then(
      () => undefined,
      (err: unknown) => (err instanceof FileError ? err.word : String(err)),
    );
  expect(await refusal(undefined, bytes, "image/png")).toBe("deny");
  expect(await refusal(["audio/*"], bytes, "image/png")).toBe("deny");
  expect(await refusal(["image/jpeg"], bytes, "image/png")).toBe("deny");
  expect(await refusal(["image/*"], new Uint8Array(FILES.maxBytes + 1), "image/png")).toBe("big");
  expect(await refusal(["*/*"], bytes, "not a type")).toBe("bad");
  expect(await refusal(["image/*"], bytes, "image/png; charset=binary")).toBeUndefined();
  expect(r.device.files.pending()).toHaveLength(1);

  const big = await asApp(r.device, ["image/*"], (ctx) => ctx.files.put(new Uint8Array(FILES.maxBytes + 1), "image/png")).catch(
    (err: unknown) => err as FileError,
  );
  expect(big).toBeInstanceOf(FileError);
  expect((big as FileError).step).toBe("you");
  expect((big as FileError).message).toContain("MB");
});

test("read falls back to the host, checks the bytes, and keeps them for when the host is gone", async () => {
  await start();
  const theirs = utf8("bob's picture");
  const ref = blobRef(theirs, "image/png");
  const rec = await make(bob, { by: BOB, type: PIC, key: "b", at: T, to: CITY }, { picture: ref });
  await r.hostGets(rec);
  expect((await fetchHost(`/.well-known/zu-blob/${ref.ref}`, { method: "PUT", body: theirs.slice() })).status).toBe(201);
  const cid = ref.ref.toString();

  expect(await r.device.files.state(cid)).toBe("absent");
  expect(await asApp(r.device, undefined, (ctx) => ctx.files.read(cid))).toEqual(theirs);
  expect(await r.device.files.state(cid)).toBe("sent");

  r.online(false);
  expect(await r.device.files.read(cid)).toEqual(theirs);
  expect(await r.device.files.read(blobRef(utf8("nobody's")).ref.toString())).toBeUndefined();
  await expect(r.device.files.read("not a cid")).rejects.toBeInstanceOf(FileError);
});

test("the kernel shows a file at one shared address, revoked after the last release", async () => {
  await start({ offline: true });
  const kept = await asApp(r.device, ["image/png"], (ctx) => ctx.files.put(bytes, "image/png"));
  const revoked = vi.spyOn(URL, "revokeObjectURL");
  const a = await r.device.files.show(kept.cid, "image/png");
  const b = await r.device.files.show(kept.cid, "image/png");
  expect(a?.url).toMatch(/^blob:/);
  expect(b?.url).toBe(a?.url);
  a?.release();
  a?.release();
  expect(revoked).not.toHaveBeenCalled();
  b?.release();
  expect(revoked).toHaveBeenCalledWith(a?.url);
  revoked.mockRestore();
  expect(await r.device.files.show(blobRef(utf8("nowhere")).ref.toString())).toBeUndefined();
});

test("show and the queue are kernel only: an app's facade offers put, read, state and watch", async () => {
  await start({ offline: true });
  const { guarded } = await import("@pol/boot/sandbox");
  let offered: string[] = [];
  await r.device.intercept("files", { write: ["image/*"] }).use(
    guarded(
      {
        inject: ["files"],
        apply(ctx: Context) {
          offered = ["put", "read", "state", "watch", "show", "pending", "retry"].filter((name) => {
            try {
              return typeof (ctx.files as unknown as Record<string, unknown>)[name] === "function";
            } catch {
              return false;
            }
          });
        },
      },
      "pictures",
    ),
  );
  expect(offered).toEqual(["put", "read", "state", "watch"]);
});

test("PagedRecordDb settles waiting uploads via entryOf and multi-city places routes blob uploads and reads to the target city link", async () => {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { createHandler, deliver, Storage, staticKeys } = await import("@pol/host");
  const { bodyCid, decode, encode } = await import("@pol/zu");
  const { Context } = await import("cordis");
  const { KeyService, LinkService, RecordClient, SyncService } = await import("../src/index.ts");
  const { SqliteRecordDb } = await import("../src/sqlite-db.ts");
  const { ALICE, alice, LINK, STORE, SYNC } = await import("./rig.ts");

  const CITY_B = "did:zu:citybcitybcitybcitybcity";
  const dirB = mkdtempSync(join(tmpdir(), "pol-files-cityb-"));
  const storageB = new Storage(dirB);
  const optsB = {
    storage: storageB,
    keys: staticKeys({ [ALICE]: [alice.pub], [BOB]: [bob.pub] }),
  };
  const handlerB = createHandler(optsB);
  const callsB: string[] = [];
  const sqliteDb = new SqliteRecordDb(":memory:");

  const hostBFetch: typeof fetch = async (input, init) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    callsB.push(`${req.method} ${url.pathname.replace(/^\/\.well-known\//, "").split("/")[0]}`);
    return handlerB(req);
  };

  await start({ sync: { settleMs: 2_000 } });
  const devPaged = new Context();
  const ctxB = new Context();
  try {
    devPaged.on("link/fetch", (req) => fetchHost(new URL(req.url).pathname + new URL(req.url).search, req));
    devPaged.on("store/is-key", async (by, pub) => (by === ALICE ? pub === alice.pub : by === BOB ? pub === bob.pub : false));
    devPaged.on("store/db", () => sqliteDb);
    await devPaged.use(KeyService, { sensitive: [] });
    devPaged.keys.load({ did: ALICE, signer: alice });
    await devPaged.use(LinkService, LINK);
    await devPaged.use(RecordClient, STORE);
    await devPaged.use(SyncService, { ...SYNC, settleMs: 2_000 });
    await withFiles(devPaged, new MemoryFileDb());

    ctxB.provide("store", devPaged.store);
    ctxB.on("link/fetch", (req) => hostBFetch(req));
    ctxB.on("link/state", (s, w, o) => devPaged.emit("link/state", s, w, o));
    await ctxB.use(LinkService, { ...LINK, origin: "http://city-b.test" });
    await ctxB.use(SyncService, { ...SYNC, city: CITY_B, settleMs: 2_000 });

    const syncA = devPaged.sync;
    const syncB = ctxB.sync;
    devPaged.provide("places", {
      shown: CITY_B,
      own: CITY,
      anchor: CITY,
      carrier: (to: string | undefined) => to ?? CITY,
      syncOf: (did: string) => (did === CITY_B ? syncB : did === CITY ? syncA : undefined),
    });

    const earlyBytes = utf8("paged-early-picture");
    const early = await asApp(devPaged, ["image/png"], (ctx) => ctx.files.put(earlyBytes, "image/png"));
    await vi.waitFor(() => expect(callsB).toContain("PUT zu-blob"));
    expect(await devPaged.files.state(early.cid)).toBe("pending");

    const externalRec = await make(alice, { by: ALICE, type: PIC, key: "b-one", at: T + 10, to: CITY_B }, { picture: early.ref });
    if (!externalRec.body) throw new Error("expected externalRec body");
    const bodyHash = bodyCid(externalRec.body).toString();
    await deliver(optsB, decode(encode({ recs: [externalRec.header], blocks: { [bodyHash]: externalRec.body } })));
    await sqliteDb.putAll({
      records: [
        {
          cid: externalRec.id,
          header: encode(externalRec.header),
          by: externalRec.header.by,
          to: externalRec.header.to ?? "",
          type: externalRec.header.type,
          key: externalRec.header.key,
          at: externalRec.header.at,
          body: bodyHash,
        },
      ],
      bodies: [[bodyHash, encode(externalRec.body)]],
      dropped: [],
    });
    expect(devPaged.store.entry(externalRec.id)).toBeUndefined();
    devPaged.emit("store/changed", externalRec.header);

    await vi.waitFor(async () => expect(await devPaged.files.state(early.cid)).toBe("sent"), { timeout: 3_000 });
    expect(r.calls.filter((c) => c === "PUT zu-blob")).toEqual([]);
    const resB = await handlerB(new Request(`http://city-b.test/.well-known/rasl/${early.cid}`));
    expect(resB.status).toBe(200);
    expect(new Uint8Array(await resB.arrayBuffer())).toEqual(earlyBytes);

    const bobBytes = utf8("bob-city-b-only-blob");
    const bobRef = blobRef(bobBytes, "image/png");
    const bobRec = await make(bob, { by: BOB, type: PIC, key: "b-bob", at: T + 50, to: CITY_B }, { picture: bobRef });
    if (!bobRec.body) throw new Error("expected bobRec body");
    await deliver(optsB, decode(encode({ recs: [bobRec.header], blocks: { [bodyCid(bobRec.body).toString()]: bobRec.body } })));
    expect(
      (await handlerB(new Request(`http://city-b.test/.well-known/zu-blob/${bobRef.ref}`, { method: "PUT", body: bobBytes.slice() })))
        .status,
    ).toBe(201);

    expect(await asApp(devPaged, undefined, (ctx) => ctx.files.read(bobRef.ref.toString()))).toEqual(bobBytes);
  } finally {
    await ctxB.fiber.dispose().catch(() => undefined);
    await devPaged.fiber.dispose().catch(() => undefined);
    sqliteDb.close();
    storageB.close();
    rmSync(dirB, { recursive: true, force: true });
  }
});

test("copies from the host take at most cacheBytes, the one read longest ago going first; own and unsent files stay", async () => {
  r = await rig();
  const { createHandler } = await import("@pol/host");
  const handler = createHandler(r.opts);
  fetchHost = (path, init) => handler(new Request(`http://host.test${path}`, init));
  const db = new MemoryFileDb();
  await withFiles(r.device, db, { cacheBytes: 30 });
  const pause = () => new Promise((resolve) => setTimeout(resolve, 5));
  const cids: string[] = [];
  for (const name of ["A", "B", "C"]) {
    const theirs = utf8(`bob's photo ${name}`);
    const ref = blobRef(theirs, "image/png");
    await r.hostGets(await make(bob, { by: BOB, type: PIC, key: name, at: T, to: CITY }, { picture: ref }));
    expect((await fetchHost(`/.well-known/zu-blob/${ref.ref}`, { method: "PUT", body: theirs.slice() })).status).toBe(201);
    cids.push(ref.ref.toString());
  }
  const [a, b, c] = cids as [string, string, string];
  const own = await asApp(r.device, ["image/*"], (ctx) => ctx.files.put(utf8("my own picture, larger than the cap"), "image/png"));
  await r.device.files.read(a);
  await pause();
  await r.device.files.read(b);
  await pause();
  await r.device.files.read(a);
  await pause();
  await r.device.files.read(c);
  expect(await r.device.files.state(b)).toBe("absent");
  expect(await r.device.files.state(a)).toBe("sent");
  expect(await r.device.files.state(c)).toBe("sent");
  expect(await db.bytes(b)).toBeUndefined();
  expect(await r.device.files.state(own.cid)).toBe("pending");
  r.online(false);
  expect(await r.device.files.read(a)).toEqual(utf8("bob's photo A"));
  expect(await r.device.files.read(own.cid)).toEqual(utf8("my own picture, larger than the cap"));
  expect(await r.device.files.read(b)).toBeUndefined();
});

test("an unreferred 403 blob backs off exponentially, ignores unrelated record syncs, and wakes immediately when its referencing record lands", async () => {
  r = await rig({ sync: { settleMs: 2_000 } });
  const { createHandler } = await import("@pol/host");
  const handler = createHandler(r.opts);
  fetchHost = (path, init) => handler(new Request(`http://host.test${path}`, init));
  const db = new MemoryFileDb();
  await withFiles(r.device, db, { tickMs: 15, recheckMs: 80 });

  const orphan = await asApp(r.device, ["image/png"], (ctx) => ctx.files.put(bytes, "image/png"));
  await vi.waitFor(() => expect(r.calls.filter((c) => c === "PUT zu-blob")).toHaveLength(1));

  await asApp(r.device, ["image/png"], (ctx) => ctx.store.write({ type: PIC, key: "unrelated", body: { text: "no blob" }, to: CITY }));
  await new Promise((resolve) => setTimeout(resolve, 40));
  expect(r.calls.filter((c) => c === "PUT zu-blob")).toHaveLength(1);

  await vi.waitFor(() => expect(r.calls.filter((c) => c === "PUT zu-blob")).toHaveLength(2), { timeout: 1_000 });
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(r.calls.filter((c) => c === "PUT zu-blob")).toHaveLength(2);

  await asApp(r.device, ["image/png"], (ctx) => ctx.store.write({ type: PIC, key: "with-blob", body: { picture: orphan.ref }, to: CITY }));
  await vi.waitFor(async () => expect(await r.device.files.state(orphan.cid)).toBe("sent"), { timeout: 3_000 });
  expect(await onHost(orphan.cid)).toEqual(bytes);
});

test("FileService runs without a background setInterval, probes HEAD rasl before > 64 KiB uploads, and uses uploadMs deadline for remote rasl fetches", async () => {
  const { Context } = await import("cordis");
  const { createHandler } = await import("@pol/host");
  const { LinkService } = await import("../src/index.ts");
  const { LINK } = await import("./rig.ts");

  r = await rig({ offline: true });
  const handler = createHandler(r.opts);
  fetchHost = (path, init) => handler(new Request(`http://host.test${path}`, init));

  const intervalSpy = vi.spyOn(globalThis, "setInterval");
  let filesIntervals = 0;
  try {
    const beforeCount = intervalSpy.mock.calls.length;
    const db = new MemoryFileDb();
    await withFiles(r.device, db, { maxBytes: 512 * 1024, maxReadBytes: 512 * 1024, uploadMs: 1_500 });
    filesIntervals = intervalSpy.mock.calls.length - beforeCount;
  } finally {
    intervalSpy.mockRestore();
  }
  expect(filesIntervals).toBe(0);

  const alreadyHeld = new Uint8Array(80 * 1024).fill(0x61);
  const alreadyRef = blobRef(alreadyHeld, "image/jpeg");
  const bobRec = await make(bob, { by: BOB, type: PIC, key: "held-big", at: T, to: CITY }, { picture: alreadyRef });
  await r.hostGets(bobRec);
  expect((await fetchHost(`/.well-known/zu-blob/${alreadyRef.ref}`, { method: "PUT", body: alreadyHeld.slice() })).status).toBe(201);

  r.online(true);
  r.calls.length = 0;
  const keptExisting = await asApp(r.device, ["image/*"], (ctx) => ctx.files.put(alreadyHeld, "image/jpeg"));
  await vi.waitFor(async () => expect(await r.device.files.state(keptExisting.cid)).toBe("sent"), { timeout: 3_000 });
  expect(r.calls).toContain("HEAD rasl");
  expect(r.calls.filter((c) => c === "PUT zu-blob")).toEqual([]);

  const freshBig = new Uint8Array(72 * 1024).fill(0x62);
  r.calls.length = 0;
  const keptFresh = await asApp(r.device, ["image/*"], async (ctx) => {
    const file = await ctx.files.put(freshBig, "image/jpeg");
    await ctx.store.write({ type: PIC, key: "fresh-big", body: { picture: file.ref }, to: CITY });
    return file;
  });
  await vi.waitFor(async () => expect(await r.device.files.state(keptFresh.cid)).toBe("sent"), { timeout: 3_000 });
  expect(r.calls).toContain("HEAD rasl");
  expect(r.calls).toContain("PUT zu-blob");
  expect(await onHost(keptFresh.cid)).toEqual(freshBig);

  const slowDownload = new Uint8Array(96 * 1024).fill(0x63);
  const slowRef = blobRef(slowDownload, "video/mp4");
  const slowCtx = new Context();
  try {
    slowCtx.on("link/fetch", async (req) => {
      const u = new URL(req.url);
      if (u.pathname.startsWith("/.well-known/rasl/")) {
        await new Promise((resolve) => setTimeout(resolve, 60));
        return new Response(slowDownload.slice(), {
          status: 200,
          headers: { "content-length": String(slowDownload.byteLength) },
        });
      }
      return new Response(null, { status: 404 });
    });
    await slowCtx.use(LinkService, { ...LINK, deadlineMs: 20 });
    await withFiles(slowCtx, new MemoryFileDb(), { maxBytes: 512 * 1024, maxReadBytes: 512 * 1024, uploadMs: 1_000 });
    expect(await slowCtx.files.read(slowRef.ref.toString())).toEqual(slowDownload);
  } finally {
    await slowCtx.fiber.dispose().catch(() => undefined);
  }
});
