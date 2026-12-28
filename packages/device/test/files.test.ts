import { rmSync } from "node:fs";
import type { LiveFields } from "@pol/boot/config";
import { blobRef, utf8 } from "@pol/zu";
import type { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import { type FileDb, FileError, FileService, type FilesConfig, IndexedFileDb, MemoryFileDb } from "../src/index.ts";
import { FakeIndexedDb } from "./fake-idb.ts";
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

async function withFiles(device: Context, db: FileDb, config: Partial<LiveFields<FilesConfig>> = {}): Promise<Context> {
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

test("a record callback still reports an AbortError while files are running", async () => {
  await start({ storeOnly: true });
  const rec = await make(bob, { by: BOB, type: PIC, key: "pic", at: T, to: CITY }, { picture: blobRef(bytes, "image/png") });
  const error = new DOMException("Record lookup cancelled", "AbortError");
  const lookup = vi.spyOn(r.device.store, "entryOf").mockRejectedValueOnce(error);
  try {
    r.device.emit("store/written", rec.header);
    await vi.waitFor(() => expect(r.device.logger.buffer).toContainEqual(expect.objectContaining({ type: "error", args: [error] })));
  } finally {
    lookup.mockRestore();
  }
});

test("stopping cancels both write and delivery rechecks of a sent file without reporting errors or uploading again", async () => {
  const signals: AbortSignal[] = [];
  await start({
    intercept: (call, _, __, request) => {
      if (call !== "HEAD rasl") return;
      signals.push(request.signal);
      return new Promise<Response>((_, reject) => {
        request.signal.addEventListener("abort", () => reject(request.signal.reason), { once: true });
      });
    },
  });
  const file = await asApp(r.device, ["image/png"], async (ctx) => {
    const kept = await ctx.files.put(bytes, "image/png");
    await ctx.store.write({ type: PIC, key: "first", body: { picture: kept.ref }, to: CITY });
    return kept;
  });
  await vi.waitFor(async () => expect(await r.device.files.state(file.cid)).toBe("sent"));
  const uploads = () => r.calls.filter((c) => c === "PUT zu-blob").length;
  const sentOnce = uploads();
  const logs = r.device.logger.buffer;
  await asApp(r.device, ["image/png"], (ctx) => ctx.store.write({ type: PIC, key: "second", body: { picture: file.ref }, to: CITY }));
  await vi.waitFor(() => expect(signals).toHaveLength(2));
  expect(signals.every((signal) => !signal.aborted)).toBe(true);
  await r.device.fiber.dispose();
  expect(signals.map((signal) => signal.reason?.name)).toEqual(["AbortError", "AbortError"]);
  expect(logs.filter((message) => message.type === "error")).toEqual([]);
  expect(uploads()).toBe(sentOnce);
});

test("a sent file the host has since discarded goes up again when a new record refers to it", async () => {
  await start();
  const uploads = () => r.calls.filter((c) => c === "PUT zu-blob").length;
  const file = await asApp(r.device, ["image/png"], async (ctx) => {
    const kept = await ctx.files.put(bytes, "image/png");
    await ctx.store.write({ type: PIC, key: "first", body: { picture: kept.ref }, to: CITY });
    return kept;
  });
  await vi.waitFor(async () => expect(await onHost(file.cid)).toEqual(bytes), { timeout: 3_000 });
  await vi.waitFor(async () => expect(await r.device.files.state(file.cid)).toBe("sent"));
  const sentOnce = uploads();

  const { blobPath } = await import("@pol/host");
  rmSync(blobPath(r.opts.storage.root, file.ref.ref), { force: true });
  expect(await onHost(file.cid)).toBeUndefined();

  const again = await asApp(r.device, ["image/png"], async (ctx) => {
    const kept = await ctx.files.put(bytes, "image/png");
    await ctx.store.write({ type: PIC, key: "second", body: { picture: kept.ref }, to: CITY });
    return kept;
  });
  expect(again.cid).toBe(file.cid);
  await vi.waitFor(() => expect(uploads()).toBe(sentOnce + 1), { timeout: 3_000 });
  await vi.waitFor(async () => expect(await onHost(file.cid)).toEqual(bytes), { timeout: 3_000 });
  await vi.waitFor(async () => expect(await r.device.files.state(file.cid)).toBe("sent"));

  await asApp(r.device, ["image/png"], (ctx) => ctx.store.write({ type: PIC, key: "third", body: { picture: file.ref }, to: CITY }));
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(uploads()).toBe(sentOnce + 1);
});

test("end-to-end record deletion discards the host blob, and an offline re-write re-uploads it upon reconnect", async () => {
  await start();
  const uploads = () => r.calls.filter((c) => c === "PUT zu-blob").length;
  const first = await asApp(r.device, ["image/png"], async (ctx) => {
    const kept = await ctx.files.put(bytes, "image/png");
    await ctx.store.write({ type: PIC, key: "poster", body: { picture: kept.ref }, to: CITY });
    return kept;
  });
  await vi.waitFor(async () => expect(await onHost(first.cid)).toEqual(bytes), { timeout: 3_000 });
  await vi.waitFor(async () => expect(await r.device.files.state(first.cid)).toBe("sent"));
  const sentOnce = uploads();

  await asApp(r.device, ["image/png"], (ctx) => ctx.store.remove({ type: PIC, key: "poster", to: CITY }));
  await vi.waitFor(async () => expect(await onHost(first.cid)).toBeUndefined(), { timeout: 3_000 });

  r.online(false);
  await asApp(r.device, ["image/png"], async (ctx) => {
    const kept = await ctx.files.put(bytes, "image/png");
    await ctx.store.write({ type: PIC, key: "poster-reupload", body: { picture: kept.ref }, to: CITY });
  });
  expect(await onHost(first.cid)).toBeUndefined();

  r.online(true);
  await vi.waitFor(() => expect(uploads()).toBe(sentOnce + 1), { timeout: 3_000 });
  await vi.waitFor(async () => expect(await onHost(first.cid)).toEqual(bytes), { timeout: 3_000 });
  await vi.waitFor(async () => expect(await r.device.files.state(first.cid)).toBe("sent"));
});

test("viewing an authored file across a reload automatically heals a stranded missing blob on the host", async () => {
  const db = await start();
  const uploads = () => r.calls.filter((c) => c === "PUT zu-blob").length;
  const file = await asApp(r.device, ["image/png"], async (ctx) => {
    const kept = await ctx.files.put(bytes, "image/png");
    await ctx.store.write({ type: PIC, key: "stranded", body: { picture: kept.ref }, to: CITY });
    return kept;
  });
  await vi.waitFor(async () => expect(await onHost(file.cid)).toEqual(bytes), { timeout: 3_000 });
  await vi.waitFor(async () => expect(await r.device.files.state(file.cid)).toBe("sent"));
  const sentOnce = uploads();

  const { blobPath } = await import("@pol/host");
  rmSync(blobPath(r.opts.storage.root, file.ref.ref), { force: true });
  expect(await onHost(file.cid)).toBeUndefined();

  const reopened = await withFiles(await r.reopen(), db);
  expect(await reopened.files.read(file.cid)).toEqual(bytes);
  await vi.waitFor(() => expect(uploads()).toBe(sentOnce + 1), { timeout: 3_000 });
  await vi.waitFor(async () => expect(await onHost(file.cid)).toEqual(bytes), { timeout: 3_000 });

  const headsAfterHeal = r.calls.filter((c) => c === "HEAD rasl").length;
  expect(await reopened.files.read(file.cid)).toEqual(bytes);
  await new Promise((resolve) => setTimeout(resolve, 60));
  expect(r.calls.filter((c) => c === "HEAD rasl")).toHaveLength(headsAfterHeal);
  expect(uploads()).toBe(sentOnce + 1);
});

test("a 403 survives restarts with its deadline and exponent, and a delivered reference still wakes the upload", async () => {
  vi.useFakeTimers();
  try {
    const db = await start();
    const file = await asApp(r.device, ["image/png"], (ctx) => ctx.files.put(bytes, "image/png"));
    const uploads = () => r.calls.filter((c) => c === "PUT zu-blob").length;
    const reopen = async () => {
      await withFiles(await r.reopen(), db);
      await vi.advanceTimersByTimeAsync(0);
      expect(await r.device.files.state(file.cid)).toBe("pending");
      expect(await r.device.files.read(file.cid)).toEqual(bytes);
    };
    await vi.advanceTimersByTimeAsync(0);
    expect(uploads()).toBe(1);
    await reopen();
    await vi.advanceTimersByTimeAsync(FILES.recheckMs - 1);
    await reopen();
    expect(uploads()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(uploads()).toBe(2);
    await reopen();
    await vi.advanceTimersByTimeAsync(FILES.recheckMs);
    expect(uploads()).toBe(2);
    await asApp(r.device, ["image/png"], (ctx) => ctx.store.write({ type: PIC, key: "ready", body: { picture: file.ref }, to: CITY }));
    await vi.waitFor(async () => expect(await r.device.files.state(file.cid)).toBe("sent"));
    expect(await onHost(file.cid)).toEqual(bytes);
    expect((await db.file(file.cid))?.unreferenced).toBeUndefined();
    await withFiles(await r.reopen(), db);
    const sent = uploads();
    await vi.advanceTimersByTimeAsync(2 * FILES.recheckMs);
    expect(uploads()).toBe(sent);
  } finally {
    vi.useRealTimers();
  }
});

test("another tab and a reopened IndexedDB respect a queued blob's current 403 backoff", async () => {
  r = await rig();
  vi.stubGlobal("indexedDB", new FakeIndexedDb());
  try {
    const open = () => new IndexedFileDb("files-backoff");
    const primary = open();
    await withFiles(r.device, primary);
    const file = await asApp(r.device, ["image/png"], (ctx) => ctx.files.put(bytes, "image/png"));
    await vi.waitFor(async () => expect((await primary.file(file.cid))?.unreferenced).toHaveLength(1));
    const other = await withFiles(await r.another(), open());
    expect(await other.files.read(file.cid)).toEqual(bytes);
    const row = await primary.file(file.cid);
    const retry = row?.unreferenced?.[0];
    if (!row || !retry) throw new Error("Missing 403 deadline");
    const updated = { ...row, unreferenced: [{ ...retry, tries: 2, retryAtMs: retry.retryAtMs + FILES.recheckMs }] };
    await primary.update(updated);
    await vi.waitFor(() => expect(other.files.pending()).toEqual([updated]));
    const reopened = await withFiles(await r.reopen(), open());
    expect(await reopened.files.read(file.cid)).toEqual(bytes);
    expect(reopened.files.pending()[0]?.unreferenced).toEqual(updated.unreferenced);
    expect(r.calls.filter((c) => c === "PUT zu-blob")).toHaveLength(1);
  } finally {
    vi.unstubAllGlobals();
  }
});

const wakes = ["reference", "retry", "deadline", "new target"].flatMap((event) => [
  { event, locks: false },
  { event, locks: true },
]);

test.each(wakes)("five tabs upload once after a 403 on $event (Web Locks $locks)", async ({ event, locks }) => {
  const { Context } = await import("cordis");
  const { LinkService } = await import("../src/index.ts");
  const { LINK } = await import("./rig.ts");
  const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  const responses: number[] = [];
  const second = new Context();
  r = await rig({
    intercept: async (call, _, answer) => {
      if (call !== "PUT zu-blob") return;
      await pause(60);
      const res = await answer();
      responses.push(res.status);
      return res;
    },
  });
  vi.stubGlobal("indexedDB", new FakeIndexedDb());
  try {
    const open = () => new IndexedFileDb("files-five-tabs");
    const db = open();
    const tabs = [await withFiles(r.device, db)];
    const file = await asApp(r.device, ["image/png"], (ctx) => ctx.files.put(bytes, "image/png"));
    await vi.waitFor(async () => expect((await db.file(file.cid))?.unreferenced).toHaveLength(1));
    for (let i = 1; i < 5; i++) {
      const tab = await withFiles(await r.another(), open());
      tabs.push(tab);
      expect(await tab.files.state(file.cid)).toBe("pending");
      await pause(100);
    }
    expect(responses).toEqual([403]);
    if (!locks) vi.stubGlobal("navigator", {});
    else if (!navigator.locks) vi.stubGlobal("navigator", { locks: (await import("./opfs-world.ts")).fakeLocks() });
    if (event === "reference") {
      await asApp(r.device, ["image/png"], (ctx) => ctx.store.write({ type: PIC, key: "now", body: { picture: file.ref }, to: CITY }));
    } else if (event === "retry") {
      await r.device.files.retry(file.cid);
    } else if (event === "deadline") {
      const row = await db.file(file.cid);
      if (!row) throw new Error("Missing queued file");
      const updater = open();
      await updater.update({ ...row, unreferenced: [{ origin: LINK.origin, tries: 1, retryAtMs: Date.now() + 250 }] });
      updater.close();
    } else {
      const target = "http://other.test";
      second.on("link/fetch", async () => {
        await pause(60);
        responses.push(201);
        return new Response(null, { status: 201 });
      });
      await second.use(LinkService, { ...LINK, origin: target });
      for (const tab of tabs) tab.provide("places", { shown: CITY, carrier: () => CITY, syncOf: () => ({ link: second.link }) });
      await r.device.files.queueAll([file.cid], target);
    }
    await vi.waitFor(() => expect(responses.length).toBeGreaterThanOrEqual(2));
    await pause(150);
    expect(responses).toEqual([403, event === "retry" || event === "deadline" ? 403 : 201]);
    for (const tab of tabs) {
      expect(await tab.files.state(file.cid)).toBe(event === "reference" ? "sent" : "pending");
    }
  } finally {
    await second.fiber.dispose();
    vi.unstubAllGlobals();
  }
});

test("an abandoned IndexedDB upload can be reclaimed and the old owner cannot release its replacement", async () => {
  r = await rig();
  vi.stubGlobal("indexedDB", new FakeIndexedDb());
  vi.stubGlobal("navigator", {});
  const first = new IndexedFileDb("lease");
  const second = new IndexedFileDb("lease");
  const clock = vi.spyOn(Date, "now").mockReturnValue(1_000);
  let start!: () => void;
  let resume!: () => void;
  const begun = new Promise<void>((resolve) => {
    start = resolve;
  });
  const paused = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const upload = first.tryUpload("test", 100, async () => {
    start();
    await paused;
  });
  try {
    await begun;
    expect(await second.load()).toEqual([]);
    const never = async () => {
      throw new Error("Second sender entered before release");
    };
    expect(await second.tryUpload("test", 100, never)).toBe(false);
    clock.mockReturnValue(1_101);
    const replaced = await second.tryUpload("test", 100, async () => {
      resume();
      await upload;
      expect(await first.tryUpload("test", 100, never)).toBe(false);
    });
    expect(replaced).toBe(true);
    expect(await first.tryUpload("test", 100, async () => {})).toBe(true);
  } finally {
    resume();
    await upload;
    clock.mockRestore();
    first.close();
    second.close();
    vi.unstubAllGlobals();
  }
});

test("a 403 on one host does not delay a newly queued target or make the first host retry early", async () => {
  const { Context } = await import("cordis");
  const { LinkService } = await import("../src/index.ts");
  const { LINK } = await import("./rig.ts");
  const second = new Context();
  const target = "http://other.test";
  const uploaded: string[] = [];
  vi.useFakeTimers();
  try {
    const db = await start();
    const file = await asApp(r.device, ["image/png"], (ctx) => ctx.files.put(bytes, "image/png"));
    await vi.advanceTimersByTimeAsync(0);
    second.on("link/fetch", async (req) => {
      uploaded.push(req.method);
      return new Response(null, { status: 201 });
    });
    await second.use(LinkService, { ...LINK, origin: target });
    r.device.provide("places", {
      shown: CITY,
      carrier: () => CITY,
      syncOf: () => ({ link: second.link }),
    });
    await r.device.files.queueAll([file.cid], target);
    await vi.advanceTimersByTimeAsync(0);
    expect(uploaded).toEqual(["PUT"]);
    expect(r.calls.filter((c) => c === "PUT zu-blob")).toHaveLength(1);
    expect(await db.file(file.cid)).toMatchObject({ delivery: "pending", sentOrigins: [target], targetOrigins: [LINK.origin] });
    await withFiles(await r.reopen(), db);
    await vi.advanceTimersByTimeAsync(0);
    expect(r.calls.filter((c) => c === "PUT zu-blob")).toHaveLength(1);
  } finally {
    await second.fiber.dispose();
    vi.useRealTimers();
  }
});

test("a failed 403 metadata write keeps the local bytes and the in-memory retry", async () => {
  vi.useFakeTimers();
  try {
    const db = await start();
    vi.spyOn(db, "update").mockRejectedValueOnce(new Error("File metadata unavailable"));
    const file = await asApp(r.device, ["image/png"], (ctx) => ctx.files.put(bytes, "image/png"));
    await vi.advanceTimersByTimeAsync(FILES.recheckMs);
    expect(r.calls.filter((c) => c === "PUT zu-blob")).toHaveLength(2);
    expect((await db.file(file.cid))?.unreferenced?.[0]?.tries).toBe(2);
    expect(await db.bytes(file.cid)).toEqual(bytes);
  } finally {
    vi.useRealTimers();
  }
});

test("a shared file store resumes after an offline page closes and reopens with Web Locks", async () => {
  r = await rig({ offline: true });
  vi.stubGlobal("indexedDB", new FakeIndexedDb());
  if (!navigator.locks) vi.stubGlobal("navigator", { locks: (await import("./opfs-world.ts")).fakeLocks() });
  try {
    const open = () => new IndexedFileDb("files-offline-reopen");
    await withFiles(r.device, open());
    const file = await asApp(r.device, ["image/png"], async (ctx) => {
      const kept = await ctx.files.put(bytes, "image/png");
      await ctx.store.write({ type: PIC, key: "offline", body: { picture: kept.ref }, to: CITY });
      return kept;
    });
    const device = await withFiles(await r.reopen(), open());
    expect(await device.files.state(file.cid)).toBe("pending");
    expect(await device.files.read(file.cid)).toEqual(bytes);
    r.online(true);
    await vi.waitFor(async () => expect(await device.files.state(file.cid)).toBe("sent"), { timeout: 3_000 });
  } finally {
    vi.unstubAllGlobals();
  }
});

test("shared uploads keep a newer in-memory 403 backoff when the locked read finds an older row", async () => {
  r = await rig();
  vi.stubGlobal("indexedDB", new FakeIndexedDb());
  if (!navigator.locks) vi.stubGlobal("navigator", { locks: (await import("./opfs-world.ts")).fakeLocks() });
  const db = new IndexedFileDb("files-stale-retry");
  try {
    await withFiles(r.device, db, { recheckMs: 300 });
    vi.spyOn(db, "update").mockRejectedValueOnce(new Error("File metadata unavailable"));
    const file = await asApp(r.device, ["image/png"], (ctx) => ctx.files.put(bytes, "image/png"));
    await vi.waitFor(() => expect(r.device.files.pending()[0]?.unreferenced?.[0]?.tries).toBe(1));
    expect((await db.file(file.cid))?.unreferenced).toBeUndefined();
    await vi.waitFor(async () => expect((await db.file(file.cid))?.unreferenced).toHaveLength(1));
    expect(r.calls.filter((c) => c === "PUT zu-blob")).toHaveLength(2);
    expect((await db.file(file.cid))?.unreferenced?.[0]?.tries).toBe(2);
    expect(await db.bytes(file.cid)).toEqual(bytes);
  } finally {
    vi.unstubAllGlobals();
  }
});

test("explicit retry overrides the wait for a missing blob reference", async () => {
  vi.useFakeTimers();
  try {
    await start();
    const file = await asApp(r.device, ["image/png"], (ctx) => ctx.files.put(bytes, "image/png"));
    await vi.advanceTimersByTimeAsync(0);
    expect(r.calls.filter((c) => c === "PUT zu-blob")).toHaveLength(1);
    await r.device.files.retry(file.cid);
    await vi.advanceTimersByTimeAsync(0);
    expect(r.calls.filter((c) => c === "PUT zu-blob")).toHaveLength(2);
  } finally {
    vi.useRealTimers();
  }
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

test("FileService.show caps remote concurrency at 6, schedules queued fetches LIFO, aborts offscreen fetches cleanly, and serves local cache immediately", async () => {
  const { Context } = await import("cordis");
  const { LinkService } = await import("../src/index.ts");
  const { LINK } = await import("./rig.ts");

  r = await rig({ offline: true });
  const ctx = new Context();
  try {
    const blobs = new Map<string, Uint8Array>();
    const cids: string[] = [];
    for (let idx = 0; idx < 10; idx += 1) {
      const payload = utf8(`viewport-blob-${idx}`);
      const cid = blobRef(payload, "image/webp").ref.toString();
      blobs.set(cid, payload);
      cids.push(cid);
    }
    const localBytes = utf8("local-cached-blob");
    const localCid = blobRef(localBytes, "image/webp").ref.toString();

    const inFlight = new Set<string>();
    const startedOrder: string[] = [];
    const abortedCids: string[] = [];
    const gates = new Map<string, () => void>();
    let maxInFlight = 0;

    ctx.on("link/fetch", (req) => {
      const u = new URL(req.url);
      if (!u.pathname.startsWith("/.well-known/rasl/")) return Promise.resolve(new Response(null, { status: 404 }));
      const cid = u.pathname.slice("/.well-known/rasl/".length);
      inFlight.add(cid);
      maxInFlight = Math.max(maxInFlight, inFlight.size);
      startedOrder.push(cid);
      return new Promise<Response>((resolve, reject) => {
        const onAbort = (): void => {
          inFlight.delete(cid);
          gates.delete(cid);
          abortedCids.push(cid);
          reject(req.signal.reason ?? new DOMException("Aborted", "AbortError"));
        };
        if (req.signal.aborted) {
          onAbort();
          return;
        }
        req.signal.addEventListener("abort", onAbort, { once: true });
        gates.set(cid, () => {
          req.signal.removeEventListener("abort", onAbort);
          inFlight.delete(cid);
          gates.delete(cid);
          const payload = blobs.get(cid);
          resolve(
            payload
              ? new Response(payload.slice(), { status: 200, headers: { "content-length": String(payload.byteLength) } })
              : new Response(null, { status: 404 }),
          );
        });
      });
    });

    const linkTransitions: string[] = [];
    ctx.on("link/state", (state) => {
      linkTransitions.push(state);
    });

    await ctx.use(LinkService, { ...LINK, deadlineMs: 5_000 });
    await withFiles(ctx, new MemoryFileDb(), { uploadMs: 5_000 });
    expect(await ctx.files.accept(localCid, localBytes, "image/webp")).toBe("kept");

    const cidAt = (idx: number): string => cids[idx] ?? "";
    const preAborted = new AbortController();
    preAborted.abort();
    expect(await ctx.files.show(cidAt(9), "image/webp", { signal: preAborted.signal })).toBeUndefined();
    expect(startedOrder).toEqual([]);

    const controllers = Array.from({ length: 9 }, () => new AbortController());
    const pendingShows = controllers.map((ctrl, idx) => ctx.files.show(cidAt(idx), "image/webp", { signal: ctrl.signal }));

    await vi.waitFor(() => expect(inFlight.size).toBe(6));
    expect(maxInFlight).toBe(6);
    expect(startedOrder).toEqual(cids.slice(0, 6));

    const localShown = await ctx.files.show(localCid, "image/webp");
    expect(localShown?.url).toMatch(/^blob:/);
    localShown?.release();

    controllers[7]?.abort();
    expect(await pendingShows[7]).toBeUndefined();
    expect(startedOrder).not.toContain(cidAt(7));

    const sharedRead = ctx.files.read(cidAt(0));
    controllers[0]?.abort();
    expect(await pendingShows[0]).toBeUndefined();
    expect(abortedCids).not.toContain(cidAt(0));
    expect(inFlight.has(cidAt(0))).toBe(true);

    controllers[1]?.abort();
    expect(await pendingShows[1]).toBeUndefined();
    await vi.waitFor(() => expect(abortedCids).toContain(cidAt(1)));
    expect(ctx.link.state).toBe("up");
    expect(linkTransitions).toEqual([]);

    await vi.waitFor(() => expect(startedOrder).toContain(cidAt(8)));
    expect(startedOrder.indexOf(cidAt(8))).toBe(6);
    expect(startedOrder).not.toContain(cidAt(6));
    expect(startedOrder).not.toContain(cidAt(7));
    expect(maxInFlight).toBe(6);

    gates.get(cidAt(0))?.();
    expect(await sharedRead).toEqual(blobs.get(cidAt(0)));

    await vi.waitFor(() => expect(startedOrder).toContain(cidAt(6)));
    expect(startedOrder.indexOf(cidAt(8))).toBeLessThan(startedOrder.indexOf(cidAt(6)));
    expect(startedOrder).not.toContain(cidAt(7));
    expect(maxInFlight).toBe(6);

    for (const cid of [cidAt(2), cidAt(3), cidAt(4), cidAt(5), cidAt(8), cidAt(6)]) {
      gates.get(cid)?.();
    }
    const settled = await Promise.all([
      pendingShows[2],
      pendingShows[3],
      pendingShows[4],
      pendingShows[5],
      pendingShows[6],
      pendingShows[8],
    ]);
    for (const source of settled) {
      expect(source?.url).toMatch(/^blob:/);
      source?.release();
    }
    expect(ctx.link.state).toBe("up");
    expect(linkTransitions).toEqual([]);
    expect(startedOrder).not.toContain(cidAt(7));
    expect(startedOrder).not.toContain(cidAt(9));
  } finally {
    await ctx.fiber.dispose().catch(() => undefined);
  }
});

test("FileService reserves slots for visual show(), prioritizes visual covers ahead of data read() and video/* probes, and resolves show() before slow FileDb persistence finishes", async () => {
  const { Context } = await import("cordis");
  const { LinkService } = await import("../src/index.ts");
  const { LINK } = await import("./rig.ts");

  r = await rig({ offline: true });
  const ctx = new Context();
  try {
    const blobs = new Map<string, Uint8Array>();
    const makeCid = (label: string): string => {
      const payload = utf8(label);
      const cid = blobRef(payload).ref.toString();
      blobs.set(cid, payload);
      return cid;
    };
    const videoCids = [makeCid("video-0"), makeCid("video-1"), makeCid("video-2")];
    const readCids = [makeCid("article-0"), makeCid("article-1"), makeCid("article-2"), makeCid("article-3"), makeCid("article-4")];
    const coverCids = [makeCid("cover-0"), makeCid("cover-1"), makeCid("cover-2")];

    const inFlight = new Set<string>();
    const startedOrder: string[] = [];
    const gates = new Map<string, () => void>();

    ctx.on("link/fetch", (req) => {
      const u = new URL(req.url);
      if (!u.pathname.startsWith("/.well-known/rasl/")) return Promise.resolve(new Response(null, { status: 404 }));
      const cid = u.pathname.slice("/.well-known/rasl/".length);
      inFlight.add(cid);
      startedOrder.push(cid);
      return new Promise<Response>((resolve) => {
        gates.set(cid, () => {
          inFlight.delete(cid);
          gates.delete(cid);
          const payload = blobs.get(cid);
          resolve(
            payload
              ? new Response(payload.slice(), { status: 200, headers: { "content-length": String(payload.byteLength) } })
              : new Response(null, { status: 404 }),
          );
        });
      });
    });

    const baseDb = new MemoryFileDb();
    let releasePut: (() => void) | undefined;
    const slowPutGate = new Promise<void>((resolve) => {
      releasePut = resolve;
    });
    let putCalls = 0;
    const slowDb: FileDb = {
      load: () => baseDb.load(),
      put: async (file, data) => {
        putCalls += 1;
        await slowPutGate;
        await baseDb.put(file, data);
      },
      update: (file) => baseDb.update(file),
      file: (cid) => baseDb.file(cid),
      bytes: (cid) => baseDb.bytes(cid),
      remove: (cid) => baseDb.remove(cid),
      watch: () => baseDb.watch(),
      close: () => baseDb.close(),
    };

    await ctx.use(LinkService, { ...LINK, deadlineMs: 5_000 });
    await withFiles(ctx, slowDb, { uploadMs: 5_000 });

    const pendingVideos = videoCids.map((cid) => ctx.files.show(cid, "video/mp4"));
    await vi.waitFor(() => expect(inFlight.size).toBe(2));
    expect(startedOrder).toEqual([videoCids[0], videoCids[1]]);

    const pendingReads = readCids.map((cid) => ctx.files.read(cid));
    await vi.waitFor(() => expect(inFlight.size).toBe(6));
    expect(startedOrder.slice(2)).toEqual([readCids[0], readCids[1], readCids[2], readCids[3]]);

    const pendingCovers = coverCids.map((cid) => ctx.files.show(cid, "image/jpeg"));

    gates.get(readCids[0] ?? "")?.();
    await vi.waitFor(() => expect(gates.has(coverCids[2] ?? "")).toBe(true));
    expect(startedOrder).toContain(coverCids[2]);
    expect(startedOrder).not.toContain(readCids[4]);
    expect(startedOrder).not.toContain(videoCids[2]);

    gates.get(coverCids[2] ?? "")?.();
    const cover2 = await pendingCovers[2];
    expect(cover2?.url).toMatch(/^blob:/);
    expect(putCalls).toBe(1);
    expect(await baseDb.bytes(coverCids[2] ?? "")).toBeUndefined();
    expect(await ctx.files.bytesLocal(coverCids[2] ?? "")).toEqual(blobs.get(coverCids[2] ?? ""));
    cover2?.release();

    releasePut?.();
    await vi.waitFor(async () => expect(await baseDb.bytes(coverCids[2] ?? "")).toEqual(blobs.get(coverCids[2] ?? "")));

    for (let round = 0; round < 20 && gates.size > 0; round += 1) {
      for (const release of [...gates.values()]) release();
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const [settledVideos, settledReads, settledCovers] = await Promise.all([
      Promise.all(pendingVideos),
      Promise.all(pendingReads),
      Promise.all(pendingCovers),
    ]);
    for (const s of [...settledVideos, ...settledCovers]) s?.release();
    expect(settledReads.map((b) => b !== undefined)).toEqual([true, true, true, true, true]);
  } finally {
    await ctx.fiber.dispose().catch(() => undefined);
  }
});

test("FileService defaults to 200 MiB maxBytes/maxReadBytes and 300s uploadMs, and flush() waits for in-flight blob uploads", async () => {
  await start();
  const parsed = FileService.Config({});
  expect(parsed.maxBytes.get()).toBe(200 * 1024 * 1024);
  expect(parsed.maxReadBytes.get()).toBe(200 * 1024 * 1024);
  expect(parsed.uploadMs.get()).toBe(300_000);

  const payload = utf8("delayed-flush-blob-payload");
  const kept = await asApp(r.device, ["text/plain"], async (ctx) => {
    const f = await ctx.files.put(payload, "text/plain");
    await ctx.store.write({ type: PIC, key: "flush-k1", to: CITY, body: { file: f.ref } });
    return f;
  });
  await r.device.sync.flushOutbox({ timeoutMs: 5_000 });
  const remaining = await r.device.files.flush({ timeoutMs: 5_000 });
  expect(remaining).toBe(0);
  expect(await onHost(kept.cid)).toEqual(payload);
});
