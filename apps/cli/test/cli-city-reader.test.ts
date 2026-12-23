import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { s } from "@pol/app-kit";
import { createHandler, DiffSets, Storage, staticKeys } from "@pol/host";
import { createPiToolResultHook } from "@pol/svc-agent/testing";
import {
  blobRef,
  bodyCid,
  type Cid,
  decode,
  encode,
  randomSecretKey,
  recordCid,
  secretKeySigner,
  signRecord,
  type ValueMap,
} from "@pol/zu";
import { expect, onTestFinished, test, vi } from "vitest";
import { runCommandCli } from "../src/command.ts";

async function startCity() {
  const root = mkdtempSync(join(tmpdir(), "pol-city-reader-"));
  const storage = new Storage(join(root, "host"));
  onTestFinished(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    storage.close();
    rmSync(root, { force: true, recursive: true });
  });
  const origin = "https://city.example.com";
  const city = "did:web:city.example.com";
  const resident = "did:web:resident.example.com";
  const signers = { [city]: secretKeySigner(randomSecretKey()), [resident]: secretKeySigner(randomSecretKey()) };
  const handler = createHandler({
    storage,
    keys: staticKeys({ [city]: [signers[city].pub], [resident]: [signers[resident].pub] }),
    diffSets: new DiffSets(storage, 1_000_000),
  });
  const now = Date.now();
  let at = now - 60_000;
  async function publish(by: keyof typeof signers, type: string, key: string, body: ValueMap, prev: Cid[] = []) {
    const cid = bodyCid(body);
    const header = await signRecord({ by, to: city, type, key, at: at++, body: cid, prev }, signers[by]);
    const response = await handler(
      new Request(`${origin}/.well-known/zu-recs`, {
        method: "POST",
        headers: { "content-type": "application/cbor" },
        body: encode({ recs: [header], blocks: { [cid.toString()]: body } }).slice(),
      }),
    );
    const id = recordCid(header);
    expect(decode(new Uint8Array(await response.arrayBuffer()))).toMatchObject({ stat: { [id.toString()]: "ok" } });
    return id;
  }

  let bridge: ReturnType<typeof createPiToolResultHook> | undefined;
  async function readIn(dir: string, args: string[], expectedStatus = 0) {
    const out: string[] = [];
    const err: string[] = [];
    const status = await runCommandCli([...args, "--json", "--dir", dir], {
      stdout: (line) => out.push(line),
      stderr: (line) => err.push(line),
      isTTY: false,
    });
    expect(status, err.join("\n")).toBe(expectedStatus);
    const text = out.join("");
    const result: unknown = JSON.parse(text);
    if (args[0] === "archive" && (args[1] === "index" || args[1] === "readRange")) {
      bridge ??= createPiToolResultHook(root);
      const handle = await bridge;
      const patch = await handle(
        {
          toolName: "bash",
          input: { command: `pol ${args.join(" ")} --json` },
          content: [{ type: "text", text }],
          isError: status !== 0,
        },
        { cwd: root },
      );
      expect(JSON.parse(patch?.content[0]?.text ?? text)).toEqual(result);
    }
    return result;
  }

  const read = (...args: string[]) => readIn(mkdtempSync(join(root, "reader-")), args);
  const reader = mkdtempSync(join(root, "paging-"));
  const readPage = (...args: string[]) => readIn(reader, args);
  const readError = (...args: string[]) => readIn(reader, args, 1);

  vi.stubEnv("POL_CITY", origin);
  vi.stubEnv("POL_LOCAL", "false");
  vi.stubEnv("POL_DAEMON", "false");
  const blobReads: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const req = input instanceof Request ? input : new Request(input, init);
    const url = new URL(req.url);
    if (req.method === "GET" && url.pathname.startsWith("/.well-known/rasl/bafk")) blobReads.push(url.pathname);
    if (url.pathname === "/.well-known/did.json") {
      const did = `did:web:${url.hostname}`;
      if (did === city || did === resident) {
        const publicKeyMultibase = signers[did].pub;
        return Response.json({ id: did, verificationMethod: [{ id: "#zu", type: "Multikey", controller: did, publicKeyMultibase }] });
      }
    }
    if (url.origin !== origin) throw new Error(`Unexpected origin: ${url.origin}`);
    if (url.pathname === "/.well-known/pol-city") return Response.json({ did: city, name: "Zuzalu" });
    return handler(req);
  });

  const role = { who: resident, kind: "resident", ok: true };
  const request = await publish(resident, "city/role", "join", role);
  const admission = await publish(city, "city/role", "admit", role, [request]);
  await publish(city, "city/role", "appoint", { ...role, kind: "coordinator" }, [admission]);
  await publish(resident, "ev/event", "demo", { title: "Demo", start: now - 120_000, end: now + 120_000, place: "Hall", about: "" });
  const event = `${resident}~demo`;
  return { read, readPage, readError, publish, resident, event, now, origin, blobReads } as const;
}

test("POL_CITY lets a fresh unsigned CLI reader query public plugin data, including POAP linked to an event", async () => {
  const { read, publish, resident, event } = await startCity();
  await publish(resident, "poap/drop", "drop", { title: "Attendance", event, frame: "stamp", mode: "checkin", active: true });
  await publish(resident, "notice/post", "news", { text: "Doors open soon." });

  expect(await read("poap", "list")).toMatchObject({
    ok: true,
    data: { me: "", total: 1, drops: [{ title: "Attendance", event, eventTitle: "Demo", canManage: false }] },
  });
  expect(await read("events", "list")).toMatchObject({ ok: true, data: { total: 1, items: [{ id: event, title: "Demo" }] } });
  expect(await read("bulletin", "list")).toMatchObject({ ok: true, data: { canPost: false, notices: [{ text: "Doors open soon." }] } });
}, 30_000);

test("signed event links lead to the same Archive materials and recording even when titles match", async () => {
  const { readPage, publish, resident, event, now } = await startCity();
  await publish(resident, "ev/event", "other", { title: "Demo", start: now - 200_000, end: now + 80_000, place: "Hall", about: "" });
  for (const [key, ref] of [
    ["recording", event],
    ["other-recording", `${resident}~other`],
  ] as const) {
    await publish(resident, "tape/take", key, {
      event: ref,
      title: "Workshop recording",
      start: now - 120_000,
      end: now,
      marks: [{ at: 46_000, text: "First successful run" }],
    });
  }

  const events = await readPage("events", "list");
  const list = s.object({ data: s.object({ items: s.array(s.object({ id: s.text(), href: s.text() })) }) });
  if (!list.is(events)) throw new Error("Missing event links");
  expect(new Set(events.data.items.map((e) => e.href)).size).toBe(2);
  const selected = events.data.items.find((e) => e.id === event);
  if (!selected) throw new Error("Missing event");
  const slug = (href: string, prefix: string) => {
    expect(href.startsWith(prefix)).toBe(true);
    return href.slice(prefix.length);
  };
  expect(await readPage("events", "show", "--event", slug(selected.href, "/events/"))).toMatchObject({
    data: { id: event, href: selected.href },
  });

  const materials = await readPage("archive", "materials", "--event", selected.id);
  const page = s.object({ data: s.object({ href: s.text(), items: s.array(s.object({ href: s.text() })) }) });
  if (!page.is(materials) || !materials.data.items[0]) throw new Error("Missing Archive links");
  const take = `${resident}~recording`;
  expect(materials).toMatchObject({ data: { event, count: 1, items: [{ recording: take }] } });
  expect(await readPage("archive", "materials", "--event", slug(materials.data.href, "/archive/e/"))).toEqual(materials);
  const href = materials.data.items[0].href;
  expect(await readPage("archive", "recordings", "--channel", selected.id, "--only-channel")).toMatchObject({
    data: { count: 1, items: [{ takeId: take, href }] },
  });
  expect(await readPage("archive", "show", "--id", slug(href, "/archive/b/"))).toMatchObject({
    data: { block: { href } },
  });
}, 30_000);

test("a fresh CLI reader can follow an Archive deck reference to the manuscript chapters and recording marks", async () => {
  const { read, readError, publish, resident, event, now, origin, blobReads } = await startCity();
  const take = `${resident}~recording`;
  const deck = `${resident}~slides`;
  await publish(resident, "tape/take", "recording", {
    event,
    title: "Workshop recording",
    start: now - 120_000,
    end: now,
    marks: [{ at: 46_000, text: "First successful run" }],
  });
  const encoder = new TextEncoder();
  const pdf = blobRef(encoder.encode("%PDF-1.7"), "application/pdf");
  const cover = blobRef(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), "image/png");
  await publish(resident, "arc/deck", "slides", {
    title: "Workshop",
    pages: 2,
    files: [{ cid: pdf.ref.toString(), type: pdf.mime, size: pdf.size, name: "workshop.pdf", blob: pdf }],
    cover: { cid: cover.ref.toString(), type: cover.mime, size: cover.size, w: 1280, h: 720, blob: cover },
    take,
  });
  const manuscript = encoder.encode(
    JSON.stringify({
      lang: "en",
      title: "Workshop notes",
      sections: [
        { slide: 1, t: 0, title: "Planning", paragraphs: [{ t: 0, text: "Start with a small prototype." }] },
        { slide: 2, t: 45_000, title: "Results", paragraphs: [{ t: 46_000, text: "The prototype worked." }] },
      ],
    }),
  );
  const blob = blobRef(manuscript, "application/json");
  await publish(resident, "arc/article", "notes", { deck, lang: "en", file: blob.ref.toString(), size: blob.size, blob });
  const uploaded = await fetch(`${origin}/.well-known/zu-blob/${blob.ref}`, { method: "PUT", body: manuscript });
  expect(uploaded.status).toBe(201);

  const other = blobRef(encoder.encode('{"lang":"es","sections":[]}'), "application/json");
  await publish(resident, "arc/article", "other", { deck, lang: "es", file: other.ref.toString(), size: other.size, blob: other });

  const index = await read("archive", "index", "--kind", "deck");
  if (!archivePage.is(index) || !index.data.items[0]) throw new Error("Missing deck");
  const { version } = index.data.items[0];
  expect(blobReads).toEqual([]);
  const selected = await read("archive", "readRange", "--ref", deck, "--lang", "en", "--page", "2", "--version", version);
  expect(selected).toMatchObject({
    ok: true,
    data: { ref: deck, version, page: 2, content: expect.stringContaining("The prototype worked.") },
  });
  expect(JSON.stringify(selected)).not.toContain("Start with a small prototype.");
  expect(blobReads).toEqual([`/.well-known/rasl/${blob.ref}`]);
  const chapter = await read("archive", "readRange", "--ref", deck, "--lang", "en", "--chapter", "1", "--version", version);
  expect(chapter).toMatchObject({ ok: true, data: { chapter: 1, content: expect.stringContaining("Start with a small prototype.") } });
  expect(JSON.stringify(chapter)).not.toContain("The prototype worked.");
  expect(await readError("archive", "readRange", "--ref", deck, "--lang", "en", "--page", "3")).toMatchObject({
    ok: false,
    error: { code: "not_found", field: "page" },
  });
  expect(await readError("archive", "readRange", "--ref", deck, "--lang", "es", "--page", "1")).toMatchObject({
    ok: false,
    error: { code: "unavailable", field: "part" },
  });

  expect(await read("archive", "list", "--kind", "deck")).toMatchObject({
    ok: true,
    data: { count: 1, blocks: [{ ref: deck, title: "Workshop" }] },
  });
  expect(await read("archive", "show", "--id", deck)).toMatchObject({
    ok: true,
    data: {
      block: { ref: deck, kind: "deck", pages: 2, pic: cover.ref.toString(), take },
      files: [{ file: pdf.ref.toString(), type: "application/pdf" }],
    },
  });
  expect(await read("post", "loadDeckChapters", "--itemId", deck)).toMatchObject({
    ok: true,
    data: {
      chapters: [
        { slide: 1, timeLabel: "00:00", heading: "Planning" },
        { slide: 2, timeLabel: "00:45", heading: "Results", paragraphs: ["The prototype worked."], quote: "First successful run" },
      ],
    },
  });
}, 30_000);

test("a fresh reader reports failed sync separately from an empty city", async () => {
  const { read } = await startCity();
  vi.mocked(globalThis.fetch).mockRejectedValue(new TypeError("offline"));
  const dir = mkdtempSync(join(tmpdir(), "pol-offline-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const warnings: string[] = [];
  const [asJson, asText] = await Promise.all([
    read("events", "list"),
    runCommandCli(["events", "list", "--dir", dir], { stdout: () => {}, stderr: (line) => warnings.push(line) }),
  ]);
  expect(asJson).toMatchObject({
    ok: true,
    data: { total: 0 },
    sync: { settled: false, offline: true },
  });
  expect(await read("events", "list", "--local")).not.toHaveProperty("sync");
  expect(asText).toBe(0);
  expect(warnings.join(" ")).toContain("Offline");
}, 30000);

const archivePage = s.object({
  ok: s.boolean(),
  data: s.object({
    items: s.array(s.object({ id: s.text(), ref: s.text(), version: s.text(), kind: s.text(), title: s.text() })),
    count: s.int(),
    hasMore: s.boolean(),
    snapshot: s.text(),
    nextCursor: s.optional(s.text()),
  }),
});

test("Archive index has a bounded eight-item response while list still returns the full notes", async () => {
  const { publish, readPage, resident } = await startCity();
  const text = "UNSELECTED".repeat(1080);
  for (let i = 0; i < 8; i++) {
    await publish(resident, "arc/item", `note0${i}`, { kind: "note", title: `Archive material 0${i}`, text });
  }
  const legacy = await readPage("archive", "list");
  expect(Buffer.byteLength(JSON.stringify(legacy)) + 1).toBe(89_754);
  const result = await readPage("archive", "index", "--local");
  if (!archivePage.is(result)) throw new Error("Invalid index response");
  expect(result.data.count).toBe(8);
  expect(result.data.hasMore).toBe(false);
  expect(JSON.stringify(result)).not.toContain("UNSELECTED");
  expect(Buffer.byteLength(JSON.stringify(result)) + 1).toBeLessThan(8 * 1024);
}, 30_000);

test("Pi receives archive conflicts after a signed item changes between pages", async () => {
  const { publish, readPage, readError, resident } = await startCity();
  await publish(resident, "arc/item", "first", { kind: "note", title: "First", text: "Unselected" });
  const previous = await publish(resident, "arc/item", "second", { kind: "note", title: "Second", text: "Original" });
  const result = await readPage("archive", "index", "--limit", "1");
  if (!archivePage.is(result)) throw new Error("Invalid index response");
  const { items, nextCursor } = result.data;
  const row = items[0];
  if (!nextCursor || !row) throw new Error("Missing the first page");
  expect(row.ref).toBe(`${resident}~second`);
  await publish(resident, "arc/item", "second", { kind: "note", title: "Revised", text: "Changed" }, [previous]);
  expect(await readError("archive", "index", "--cursor", nextCursor)).toMatchObject({
    ok: false,
    error: { code: "conflict", field: "cursor" },
  });
  expect(await readError("archive", "readRange", "--ref", row.ref, "--version", row.version, "--local")).toMatchObject({
    ok: false,
    error: { code: "conflict", field: "version" },
  });
}, 30_000);

test("Archive CLI can walk every reference across 50 and 500 signed materials and follow a long cursor", async () => {
  const { publish, readPage, readError, resident } = await startCity();
  const refs: string[] = [];
  const longKey = "x".repeat(512);
  const text = "UNSELECTED🚲中";
  await publish(resident, "arc/item", "private", { kind: "note", title: "Restricted", text, private: true });
  for (let i = 0; i < 500; i++) {
    const key = i === 30 ? longKey : `record-${i}`;
    if (i % 2) await publish(resident, "arc/item", key, { kind: "link", title: `Link ${i}`, url: "https://example.org/", about: text });
    else await publish(resident, "arc/item", key, { kind: "note", title: `Note ${i}`, text });
    refs.push(`${resident}~${key}`);
    if (refs.length !== 50 && refs.length !== 500) continue;
    const seen: string[] = [];
    let cursor: string | undefined;
    let snapshot: string | undefined;
    do {
      const result = await readPage("archive", "index", ...(cursor ? ["--local", "--cursor", cursor] : []));
      if (!archivePage.is(result)) throw new Error("Invalid index response");
      const { data } = result;
      expect(result.ok).toBe(true);
      expect(data.count).toBe(Math.min(20, refs.length - seen.length));
      expect(data.count).toBe(data.items.length);
      expect(data.hasMore).toBe(Boolean(data.nextCursor));
      expect(JSON.stringify(result)).not.toContain("UNSELECTED");
      expect(Buffer.byteLength(JSON.stringify(result)) + 1).toBeLessThan(16 * 1024);
      snapshot ??= data.snapshot;
      expect(data.snapshot).toBe(snapshot);
      seen.push(...data.items.map((row) => row.ref));
      expect(seen.length).toBeLessThanOrEqual(refs.length);
      cursor = data.nextCursor;
      if (refs.length === 50 && seen.length === 20) {
        const row = data.items.at(-1);
        if (!row) throw new Error("Missing long reference");
        expect(row.ref).toBe(`${resident}~${longKey}`);
        expect(cursor).toContain(row.ref);
        expect(
          await readPage("archive", "readRange", "--ref", row.ref, "--version", row.version, "--offset", "10", "--limit", "1", "--local"),
        ).toMatchObject({ ok: true, data: { id: row.id, ref: row.ref, version: row.version, content: "🚲", nextOffset: 11 } });
      }
    } while (cursor);
    expect(seen).toEqual([...refs].reverse());
  }
  expect(await readError("archive", "readRange", "--local", "--ref", `${resident}~private`)).toMatchObject({
    ok: false,
    error: { code: "forbidden", field: "ref" },
  });
}, 120_000);
