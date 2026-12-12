import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHandler, DiffSets, Storage, staticKeys } from "@pol/host";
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

  async function read(...args: string[]) {
    const out: string[] = [];
    const err: string[] = [];
    const status = await runCommandCli([...args, "--json", "--dir", mkdtempSync(join(root, "reader-"))], {
      stdout: (line) => out.push(line),
      stderr: (line) => err.push(line),
      isTTY: false,
    });
    expect(status, err.join("\n")).toBe(0);
    return JSON.parse(out.join("")) as unknown;
  }

  vi.stubEnv("POL_CITY", origin);
  vi.stubEnv("POL_LOCAL", "false");
  vi.stubEnv("POL_DAEMON", "false");
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const req = input instanceof Request ? input : new Request(input, init);
    const url = new URL(req.url);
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
  return { read, publish, resident, event, now, origin } as const;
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

test("a fresh CLI reader can follow an Archive deck reference to the manuscript chapters and recording marks", async () => {
  const { read, publish, resident, event, now, origin } = await startCity();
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
  expect(await read("events", "list")).toMatchObject({
    ok: true,
    data: { total: 0 },
    sync: { settled: false, offline: true },
  });
  expect(await read("events", "list", "--local")).not.toHaveProperty("sync");
}, 30000);
