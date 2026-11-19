// Files for apps, `ctx.files` (files.ts): kept on the device at once, given to
// the host after the record that refers to them, kept between visits, read
// back from the host when the device does not hold them; limits and grants
// refused in the call itself.

import { blobRef, utf8 } from "@pol/zu";
import type { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import { FileError, FileService, type FilesConfig, MemoryFileDb } from "../src/index.ts";
import { BOB, bob, CITY, make, type Rig, rig, T } from "./rig.ts";

const PIC = "test/pic";
const FILES: FilesConfig = {
  maxBytes: 1024,
  maxReadBytes: 4096,
  keep: "memory",
  name: "test-files",
  tickMs: 20,
  recheckMs: 60_000,
  uploadMs: 400,
};

let r: Rig;
afterEach(async () => {
  await r.stop();
});

/** Adds the files service to the rig's device, on this database, as the page does. */
async function withFiles(device: Context, db: MemoryFileDb, config: Partial<FilesConfig> = {}): Promise<Context> {
  device.on("files/db", () => db);
  await device.plugin(FileService, { ...FILES, ...config });
  return device;
}

/** Runs `fn` as an app whose row grants it these media types and lets it sign `test/pic`. */
async function asApp<T>(device: Context, write: readonly string[] | undefined, fn: (ctx: Context) => Promise<T>): Promise<T> {
  let out!: Promise<T>;
  const row = write === undefined ? device : device.intercept("files", { write });
  await row.intercept("keys", { types: [PIC] }).plugin({
    name: "pictures",
    inject: ["files", "store"],
    apply(ctx: Context) {
      out = fn(ctx);
    },
  });
  return out;
}

/** What the host serves for a CID, or undefined. */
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
  // The host has no record that refers to it: 403, and the file waits.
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
  // Someone else's picture, already on the host.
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
  // What neither holds is undefined, not an error.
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
  await r.device.intercept("files", { write: ["image/*"] }).plugin(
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
