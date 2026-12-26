import { existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type BlobRef,
  BlobUploadError,
  blobRef,
  bodyCid,
  Cid,
  decode,
  encode,
  fromHex,
  type Header,
  RAW,
  type RecordInput,
  recordCid,
  type Signer,
  secretKeySigner,
  signRecord,
  uploadBlob,
  utf8,
  type ValueMap,
} from "@pol/zu";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  blobPath,
  createHandler,
  DEFAULT_MAX_BLOB_BYTES,
  DEFAULT_MAX_BLOB_TOTAL_BYTES,
  deliver,
  type HandlerOptions,
  listen,
  madeBlobs,
  Storage,
  staticKeys,
  usage,
} from "../src/index.ts";

const alice = secretKeySigner(fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"));
const bob = secretKeySigner(fromHex("4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb"));
const ALICE = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const BOB = "did:zu:bobbobbobbobbobbobbobbob";
const T = 1794528000000;
const HOST = "http://pol.test";

let root: string;
let storage: Storage;
let opts: HandlerOptions;
let handler: (req: Request) => Promise<Response>;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pol-blob-"));
  storage = new Storage(root);
  opts = { storage, keys: staticKeys({ [ALICE]: [alice.pub], [BOB]: [bob.pub] }) };
  handler = createHandler(opts);
});

afterEach(() => {
  storage.close();
  rmSync(root, { recursive: true, force: true });
});

interface Made {
  header: Header;
  body: ValueMap | null;
  id: string;
}

async function make(signer: Signer, input: Omit<RecordInput, "body">, body: ValueMap | null): Promise<Made> {
  const header = await signRecord({ ...input, body: body ? bodyCid(body) : null }, signer);
  return { header, body, id: recordCid(header).toString() };
}

async function send(recs: Made[], bodies: Made[] = recs) {
  const blocks: ValueMap = {};
  for (const m of bodies) if (m.body) blocks[bodyCid(m.body).toString()] = m.body;
  const request: ValueMap = { recs: recs.map((m) => m.header) };
  if (Object.keys(blocks).length > 0) request.blocks = blocks;
  return deliver(opts, decode(encode(request)));
}

async function put(bytes: Uint8Array, cid: Cid = Cid.of(RAW, bytes)): Promise<number> {
  const res = await handler(new Request(`${HOST}/.well-known/zu-blob/${cid}`, { method: "PUT", body: bytes.slice() }));
  return res.status;
}

const held = (bytes: Uint8Array) => existsSync(blobPath(root, Cid.of(RAW, bytes)));

const photo = utf8("the bytes of a photograph");
const photoRef = blobRef(photo, "image/jpeg");

const post = (key: string, body: ValueMap = { text: "看", image: photoRef }, extra: Partial<RecordInput> = {}) =>
  make(alice, { by: ALICE, type: "ev/post", key, at: T, ...extra }, body);

describe("uploading a blob", () => {
  test("accepted only once a record the host holds refers to it", async () => {
    expect(await put(photo)).toBe(403);
    await send([await post("p1")]);
    expect(await put(photo)).toBe(201);
    expect(held(photo)).toBe(true);
  });

  test("a record whose body has not arrived gives no reason to keep the file", async () => {
    const p = await post("p1");
    expect(await send([p], [])).toEqual({ [p.id]: "want" });
    expect(await put(photo)).toBe(403);
    await send([], [p]);
    expect(await put(photo)).toBe(201);
  });

  test("the record must be the one its path refers to", async () => {
    const v1 = await post("p1");
    const v2 = await post("p1", { text: "no photo now" }, { at: T + 1, prev: [recordCid(v1.header)] });
    await send([v1, v2]);
    expect(await put(photo)).toBe(403);
  });

  test("bytes that are not the CID in the path: 400, and nothing kept", async () => {
    await send([await post("p1")]);
    expect(await put(utf8("the bytes of a photograpH"), photoRef.ref)).toBe(400);
    expect(held(photo)).toBe(false);
    expect(readdirSync(join(root, "blobs", "tmp"))).toEqual([]);
  });

  test("a path that is not a CID with the raw codec: 400", async () => {
    expect(await put(photo, bodyCid({ n: 1 }))).toBe(400);
    const res = await handler(new Request(`${HOST}/.well-known/zu-blob/not-a-cid`, { method: "PUT", body: photo.slice() }));
    expect(res.status).toBe(400);
  });

  test("uploading a blob already held succeeds and changes nothing", async () => {
    await send([await post("p1")]);
    expect(await put(photo)).toBe(201);
    expect(await put(photo)).toBe(204);
  });

  test("a malformed reference is ignored: the record is kept, the file is refused", async () => {
    const p = await post("p1", { image: { ...photoRef, mime: "" } });
    expect(await send([p])).toEqual({ [p.id]: "ok" });
    expect(await put(photo)).toBe(403);
  });

  test("references deep in a body count", async () => {
    await send([await post("p1", { pages: [{ figures: [{ image: photoRef }] }] })]);
    expect(await put(photo)).toBe(201);
  });

  test("agent marker cleanup leaves Pi storage and its journal untouched", () => {
    const made = madeBlobs(storage, "demos");
    const generated = made.put(utf8("old"), T);
    const files = ["durable.sqlite", "durable.sqlite-wal", "durable.sqlite-shm"].map((name) => join(root, "demos", name));
    for (const path of files) writeFileSync(path, new Uint8Array([83, 81, 76, 0]));
    made.sweep(Date.now() + 1000);
    expect(made.has(generated)).toBe(false);
    expect(files.filter((path) => existsSync(path))).toEqual(files);
  });

  test("stored and host-made blobs are immutable read-only files (0444) that still unlink on discard", async () => {
    const p = await post("p1");
    await send([p]);
    expect(await put(photo)).toBe(201);
    expect(statSync(blobPath(root, photoRef.ref)).mode & 0o777).toBe(0o444);

    const made = madeBlobs(storage, "marks");
    const generated = utf8("generated-picture");
    const madeCid = made.put(generated, T);
    expect(statSync(blobPath(root, madeCid)).mode & 0o777).toBe(0o444);
    made.sweep(T + 1);
    expect(existsSync(blobPath(root, madeCid))).toBe(false);

    await send([await make(alice, { by: ALICE, type: "ev/post", key: "p1", at: T + 1, prev: [recordCid(p.header)] }, null)]);
    expect(held(photo)).toBe(false);
  });
});

describe("limits", () => {
  test("a blob larger than the host accepts: 413", async () => {
    opts.maxBlobBytes = 16;
    await send([await post("p1")]);
    expect(await put(photo)).toBe(413);
    expect(held(photo)).toBe(false);
  });

  test("bytes past the size the record states: 413, even without a Content-Length", async () => {
    const short: BlobRef = { ...photoRef, size: photo.length - 1 };
    await send([await post("p1", { image: short })]);
    expect(await put(photo)).toBe(413);
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(photo.slice(0, 10));
        c.enqueue(photo.slice(10));
        c.close();
      },
    });
    const req = new Request(`${HOST}/.well-known/zu-blob/${photoRef.ref}`, { method: "PUT", body: stream, duplex: "half" } as RequestInit);
    expect((await handler(req)).status).toBe(413);
    expect(held(photo)).toBe(false);
  });

  test("default per-blob limit is 200 MiB and per-DID total blob quota is 50 GiB", () => {
    expect(DEFAULT_MAX_BLOB_BYTES).toBe(200 * 1024 * 1024);
    expect(DEFAULT_MAX_BLOB_TOTAL_BYTES).toBe(50 * 1024 * 1024 * 1024);
  });

  test("an individual's total: 413 once the allowance is used up, while another's is not", async () => {
    const one = utf8("x".repeat(60));
    const two = utf8("y".repeat(60));
    opts.maxBlobTotalBytes = 100;
    await send([await post("a1", { f: blobRef(one) }), await post("a2", { f: blobRef(two) })]);
    expect(await put(one)).toBe(201);
    expect(usage(storage, ALICE)).toBe(60);
    expect(await put(two)).toBe(413);
    const b = await make(bob, { by: BOB, type: "ev/post", key: "b1", at: T }, { f: blobRef(two) });
    await send([b]);
    expect(await put(two)).toBe(201);
    expect(usage(storage, BOB)).toBe(60);
    expect(usage(storage, ALICE)).toBe(120);
  });
});

describe("one copy per CID", () => {
  test("two records, of two people, referring to the same file: stored once", async () => {
    const a = await post("p1");
    const b = await make(bob, { by: BOB, type: "ev/post", key: "b1", at: T }, { repost: photoRef });
    await send([a, b]);
    expect(await put(photo)).toBe(201);
    expect(await put(photo)).toBe(204);
    const files = readdirSync(join(root, "blobs"), { recursive: true, withFileTypes: true }).filter((e) => e.isFile());
    expect(files.map((e) => e.name)).toEqual([photoRef.ref.toString()]);
  });
});

describe("keeping and discarding", () => {
  const remove = (of: Made, at: number) =>
    make(alice, { by: ALICE, type: of.header.type, key: of.header.key, at, prev: [recordCid(of.header)] }, null);

  test("discarded once the records that referred to it are removed, and not accepted again", async () => {
    const p1 = await post("p1");
    const p2 = await post("p2");
    await send([p1, p2]);
    expect(await put(photo)).toBe(201);
    await send([await remove(p1, T + 1)]);
    expect(held(photo)).toBe(true);
    await send([await remove(p2, T + 1)]);
    expect(held(photo)).toBe(false);
    expect(await put(photo)).toBe(403);
    expect(usage(storage, ALICE)).toBe(0);
  });

  test("another person's current record keeps it", async () => {
    const p1 = await post("p1");
    const b = await make(bob, { by: BOB, type: "ev/post", key: "b1", at: T }, { repost: photoRef });
    await send([p1, b]);
    expect(await put(photo)).toBe(201);
    await send([await remove(p1, T + 1)]);
    expect(held(photo)).toBe(true);
  });

  test("replacing without removing keeps it, as the replaced body is kept; it is no longer accepted anew", async () => {
    const v1 = await post("p1");
    await send([v1]);
    expect(await put(photo)).toBe(201);
    const v2 = await post("p1", { text: "no photo now" }, { at: T + 1, prev: [recordCid(v1.header)] });
    await send([v2]);
    expect(held(photo)).toBe(true);
    expect(usage(storage, ALICE)).toBe(photo.length);
    await send([await remove(v2, T + 2)]);
    expect(held(photo)).toBe(false);
  });

  test("a record that arrives after the removal that follows it brings no file back", async () => {
    const v1 = await post("p1");
    const gone = await remove(v1, T + 1);
    await send([gone]);
    expect(await send([v1])).toEqual({ [v1.id]: "ok" });
    expect(await put(photo)).toBe(403);
  });
});

describe("over HTTP", () => {
  let server: Server;
  let base: string;

  beforeEach(async () => {
    server = await listen(handler, 0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(() => new Promise<void>((resolve) => server.close(() => resolve())));

  test("upload with the client, then fetch by CID over RASL with the safe headers", async () => {
    await expect(uploadBlob(base, photo)).rejects.toMatchObject({ status: 403 });
    await send([await post("p1")]);
    expect((await uploadBlob(base, photo)).equals(photoRef.ref)).toBe(true);

    const got = await fetch(`${base}/.well-known/rasl/${photoRef.ref}`);
    expect(got.status).toBe(200);
    expect(got.headers.get("content-type")).toBe("application/octet-stream");
    expect(got.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(got.headers.get("x-content-type-options")).toBe("nosniff");
    expect(got.headers.get("access-control-allow-origin")).toBe("*");
    expect(got.headers.get("accept-ranges")).toBe("bytes");
    expect(got.headers.get("content-length")).toBe(String(photo.length));
    const bytes = new Uint8Array(await got.arrayBuffer());
    expect(photoRef.ref.matches(bytes)).toBe(true);

    const head = await fetch(`${base}/.well-known/rasl/${photoRef.ref}`, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("accept-ranges")).toBe("bytes");
    expect(head.headers.get("content-length")).toBe(String(photo.length));
    expect((await head.arrayBuffer()).byteLength).toBe(0);
  });

  test("RASL serves HTTP Range 206 Partial Content and 416 Range Not Satisfiable for raw blobs and DRISL blocks", async () => {
    const empty = new Uint8Array(0);
    const emptyRef = blobRef(empty, "application/octet-stream");
    const p = await post("p-range", { text: "range-test", image: photoRef, empty: emptyRef });
    await send([p]);
    await uploadBlob(base, photo);
    await uploadBlob(base, empty);

    const url = `${base}/.well-known/rasl/${photoRef.ref}`;
    const total = photo.length;

    const mid = await fetch(url, { headers: { range: "bytes=4-8" } });
    expect(mid.status).toBe(206);
    expect(mid.headers.get("accept-ranges")).toBe("bytes");
    expect(mid.headers.get("content-range")).toBe(`bytes 4-8/${total}`);
    expect(mid.headers.get("content-length")).toBe("5");
    expect(mid.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(mid.headers.get("access-control-allow-origin")).toBe("*");
    expect(new Uint8Array(await mid.arrayBuffer())).toEqual(photo.slice(4, 9));

    const openEnd = await fetch(url, { headers: { range: "bytes=15-" } });
    expect(openEnd.status).toBe(206);
    expect(openEnd.headers.get("content-range")).toBe(`bytes 15-${total - 1}/${total}`);
    expect(openEnd.headers.get("content-length")).toBe(String(total - 15));
    expect(new Uint8Array(await openEnd.arrayBuffer())).toEqual(photo.slice(15));

    const clamped = await fetch(url, { headers: { range: "bytes=20-9999" } });
    expect(clamped.status).toBe(206);
    expect(clamped.headers.get("content-range")).toBe(`bytes 20-${total - 1}/${total}`);
    expect(new Uint8Array(await clamped.arrayBuffer())).toEqual(photo.slice(20));

    const suffix = await fetch(url, { headers: { range: "bytes=-10" } });
    expect(suffix.status).toBe(206);
    expect(suffix.headers.get("content-range")).toBe(`bytes ${total - 10}-${total - 1}/${total}`);
    expect(suffix.headers.get("content-length")).toBe("10");
    expect(new Uint8Array(await suffix.arrayBuffer())).toEqual(photo.slice(total - 10));

    const fullSuffix = await fetch(url, { headers: { range: "bytes=-999" } });
    expect(fullSuffix.status).toBe(206);
    expect(fullSuffix.headers.get("content-range")).toBe(`bytes 0-${total - 1}/${total}`);
    expect(new Uint8Array(await fullSuffix.arrayBuffer())).toEqual(photo);

    const unknownUnit = await fetch(url, { headers: { range: "items=0-3" } });
    expect(unknownUnit.status).toBe(200);
    expect(new Uint8Array(await unknownUnit.arrayBuffer())).toEqual(photo);

    const multi = await fetch(url, { headers: { range: "bytes=0-1, 4-5" } });
    expect(multi.status).toBe(200);
    expect(new Uint8Array(await multi.arrayBuffer())).toEqual(photo);

    for (const badRange of [`bytes=${total}-${total + 5}`, "bytes=10-4", "bytes=-0", "bytes=-", "bytes=0-1, nope"]) {
      const bad = await fetch(url, { headers: { range: badRange } });
      expect(bad.status).toBe(416);
      expect(bad.headers.get("content-range")).toBe(`bytes */${total}`);
      expect(bad.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
      expect(bad.headers.get("access-control-allow-origin")).toBe("*");
      expect(bad.headers.get("cache-control")).toBeNull();
      expect((await bad.arrayBuffer()).byteLength).toBe(0);
    }

    const emptyRes = await fetch(`${base}/.well-known/rasl/${emptyRef.ref}`, { headers: { range: "bytes=0-0" } });
    expect(emptyRes.status).toBe(416);
    expect(emptyRes.headers.get("content-range")).toBe("bytes */0");
    const emptySuffix = await fetch(`${base}/.well-known/rasl/${emptyRef.ref}`, { headers: { range: "bytes=-1" } });
    expect(emptySuffix.status).toBe(416);
    expect(emptySuffix.headers.get("content-range")).toBe("bytes */0");

    const canceled = await fetch(url, { headers: { range: "bytes=0-12" } });
    expect(canceled.status).toBe(206);
    await canceled.body?.cancel();

    const drislCid = bodyCid(p.body as ValueMap);
    const drislBytes = encode(p.body as ValueMap);
    const drislUrl = `${base}/.well-known/rasl/${drislCid}`;
    const drislHead = await fetch(drislUrl, { method: "HEAD" });
    expect(drislHead.status).toBe(200);
    expect(drislHead.headers.get("accept-ranges")).toBe("bytes");
    expect(drislHead.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");

    const drislMid = await fetch(drislUrl, { headers: { range: "bytes=2-7" } });
    expect(drislMid.status).toBe(206);
    expect(drislMid.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(drislMid.headers.get("content-range")).toBe(`bytes 2-7/${drislBytes.length}`);
    expect(new Uint8Array(await drislMid.arrayBuffer())).toEqual(drislBytes.slice(2, 8));

    const drislSuffix = await fetch(drislUrl, { headers: { range: "bytes=-5" } });
    expect(drislSuffix.status).toBe(206);
    expect(new Uint8Array(await drislSuffix.arrayBuffer())).toEqual(drislBytes.slice(drislBytes.length - 5));

    const drisl416 = await fetch(drislUrl, { headers: { range: `bytes=${drislBytes.length}-` } });
    expect(drisl416.status).toBe(416);
    expect(drisl416.headers.get("content-range")).toBe(`bytes */${drislBytes.length}`);
  });

  test("RASL: 404 for what the host does not hold, 400 for what is not a CID, 405 for PUT", async () => {
    const p = await post("p1");
    const missingDrisl = await fetch(`${base}/.well-known/rasl/${bodyCid(p.body as ValueMap)}`);
    expect(missingDrisl.status).toBe(404);
    expect(missingDrisl.headers.get("cache-control")).toBeNull();
    await send([p]);
    const missingRaw = await fetch(`${base}/.well-known/rasl/${photoRef.ref}`);
    expect(missingRaw.status).toBe(404);
    expect(missingRaw.headers.get("cache-control")).toBeNull();
    const badCid = await fetch(`${base}/.well-known/rasl/nope`);
    expect(badCid.status).toBe(400);
    expect(badCid.headers.get("cache-control")).toBeNull();
    expect((await fetch(`${base}/.well-known/rasl/${photoRef.ref}`, { method: "PUT", body: photo.slice() })).status).toBe(405);
  });

  test("RASL gives a held record's header by the record's CID and its body by the body's, as bytes that hash to the CID", async () => {
    const p = await post("p1");
    await send([p]);
    const body = bodyCid(p.body as ValueMap);
    const gotBody = await fetch(`${base}/.well-known/rasl/${body}`);
    expect(gotBody.status).toBe(200);
    expect(gotBody.headers.get("content-type")).toBe("application/octet-stream");
    expect(body.matches(new Uint8Array(await gotBody.arrayBuffer()))).toBe(true);
    const record = recordCid(p.header);
    const gotHeader = await fetch(`${base}/.well-known/rasl/${record}`);
    expect(gotHeader.status).toBe(200);
    expect(record.matches(new Uint8Array(await gotHeader.arrayBuffer()))).toBe(true);
    const head = await fetch(`${base}/.well-known/rasl/${record}`, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect((await head.arrayBuffer()).byteLength).toBe(0);
  });

  test("a removed record's file is no longer served", async () => {
    const p = await post("p1");
    await send([p]);
    await uploadBlob(base, photo);
    await send([await make(alice, { by: ALICE, type: "ev/post", key: "p1", at: T + 1, prev: [recordCid(p.header)] }, null)]);
    expect((await fetch(`${base}/.well-known/rasl/${photoRef.ref}`)).status).toBe(404);
  });

  test("413 reaches the client when a large upload is refused, before and while reading", async () => {
    const big = new Uint8Array(4 * 1024 * 1024).fill(7);
    opts.maxBlobBytes = 1024 * 1024;
    await send([await post("p1", { f: blobRef(big) })]);
    const err = await uploadBlob(base, big).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BlobUploadError);
    expect((err as BlobUploadError).status).toBe(413);
    const chunks = Array.from({ length: 16 }, () => new Uint8Array(256 * 1024).fill(7));
    const stream = new ReadableStream<Uint8Array>({
      pull(c) {
        const next = chunks.shift();
        if (next) c.enqueue(next);
        else c.close();
      },
    });
    const res = await fetch(`${base}/.well-known/zu-blob/${Cid.of(RAW, big)}`, {
      method: "PUT",
      body: stream,
      duplex: "half",
    } as RequestInit);
    expect(res.status).toBe(413);
  });
});
