import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { hashCommandInput, recapArticles, recapSource, transcriptBytes } from "@pol/app-kit";
import { deliver, Storage as HostStorage, staticKeys } from "@pol/host";
import { asArray, asObject, KeyState, memoryQuota } from "@pol/svc-kit";
import {
  blobRef,
  bodyCid,
  Cid,
  createGenesis,
  encode,
  nextAt,
  RAW,
  randomRotationSecret,
  randomSecretKey,
  recordCid,
  resolvePath,
  rotationKey,
  secretKeySigner,
  signRecord,
  sortPrev,
  toHex,
  type ValueMap,
} from "@pol/zu";
import { expect, onTestFinished, test, vi } from "vitest";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import { LocalDiskCheckpointStore } from "../src/checkpoints.ts";
import { HostAttachmentStore } from "../src/deck-audio.ts";
import { editorialBatch, editorialEvents, primaryEditor } from "../src/event-editors.ts";
import { eventMaterials, nextRecap, recapStillPublic } from "../src/recap-sources.ts";
import type { AgentChatRequest, AgentCompleter } from "../src/runner.ts";
import { AgentStore, agentDbPath } from "../src/store.ts";
import { createPiVm } from "../src/testing.ts";
import { createBuiltinTools, ToolRegistry } from "../src/tools.ts";
import { SAMPLE_M4A, SAMPLE_PNG } from "./fixtures/event-media.ts";

const GIF_1X1 = Uint8Array.from(Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64"));
const PNG_1X1 = Uint8Array.from(
  Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"),
);
const SAMPLE_SLIDES_PDF_4P = new TextEncoder().encode(
  [
    "%PDF-1.4",
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
    "2 0 obj << /Type /Pages /MediaBox [0 0 960 540] /Kids [3 0 R 4 0 R 5 0 R 6 0 R] /Count 4 >> endobj",
    "3 0 obj << /Type /Page /Parent 2 0 R >> endobj",
    "4 0 obj << /Type /Page /Parent 2 0 R >> endobj",
    "5 0 obj << /Type /Page /Parent 2 0 R >> endobj",
    "6 0 obj << /Type /Page /Parent 2 0 R >> endobj",
    "%%EOF",
  ].join("\n"),
);

function writeRawBlob(root: string, bytes: Uint8Array): { readonly cid: string; readonly size: number } {
  const cid = Cid.of(RAW, bytes);
  const target = join(root, "blobs", toHex(cid.digest.subarray(0, 1)), cid.toString());
  mkdirSync(dirname(target), { recursive: true });
  const tmp = `${target}.tmp`;
  writeFileSync(tmp, bytes);
  renameSync(tmp, target);
  return { cid: cid.toString(), size: bytes.byteLength };
}

async function setupSignedCity() {
  const dir = mkdtempSync(join(tmpdir(), "pol-recap-indep-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  let nowMs = 1_797_050_000_000;
  const storage = new HostStorage(dir, { now: () => nowMs });
  onTestFinished(() => storage.close());
  const store = await AgentStore.open(agentDbPath(dir));
  onTestFinished(() => store.close());

  const citySigner = secretKeySigner(randomSecretKey());
  const hostSigner = secretKeySigner(randomSecretKey());
  const { did: CITY } = await createGenesis({
    rotation: rotationKey("p256", randomRotationSecret("p256")),
    zuKeys: [citySigner.pub],
  });
  const { did: HOST } = await createGenesis({
    rotation: rotationKey("p256", randomRotationSecret("p256")),
    zuKeys: [hostSigner.pub],
  });
  const resolver = staticKeys({ [CITY]: [citySigner.pub], [HOST]: [hostSigner.pub] });

  const put = async (by: string, signer: ReturnType<typeof secretKeySigner>, type: string, key: string, body: ValueMap) => {
    const held = storage.existing(by)?.atPath(type, key) ?? [];
    const { current } = resolvePath(held, storage.lookup);
    const prev = sortPrev(current.map((r) => r.cid));
    const last = held.reduce((m, r) => Math.max(m, Number(r.header.at)), Number.NEGATIVE_INFINITY);
    const bCid = bodyCid(body);
    nowMs += 10;
    const signed = await signRecord(
      {
        by,
        to: CITY,
        type,
        key,
        at: nextAt(
          nowMs,
          current.map((r) => r.header.at),
          Number.isFinite(last) ? last : undefined,
        ),
        ...(prev.length > 0 ? { prev } : {}),
        body: bCid,
      },
      signer,
    );
    const cid = recordCid(signed);
    const res = await deliver(
      { storage, keys: resolver },
      {
        recs: [signed],
        blocks: { [bCid.toString()]: body },
      },
    );
    expect(res[cid.toString()]).toBe("ok");
  };

  const is = (_did: string | undefined, who: import("@pol/svc-kit").Who) => who === "resident" || who === "coordinator" || who === "anyone";

  return { dir, now: () => nowMs, storage, store, CITY, HOST, citySigner, hostSigner, put, is };
}

test("city editorial selects only the current responsible coordinator after a public event, including empty sessions", async () => {
  const { storage, CITY, HOST, hostSigner, put, is, now } = await setupSignedCity();
  const end = now();
  const since = end - 2_000;
  const event = `${HOST}~public`;
  const body = { title: "Open workshop", about: "", place: "Hall", start: end - 3_600_000, end };
  await put(HOST, hostSigner, "ev/event", "public", body);
  await put(HOST, hostSigner, "ev/event", "earlier", { ...body, end: since });
  await put(HOST, hostSigner, "ev/event", "later", { ...body, end: end + 60_000 });
  await put(HOST, hostSigner, "ev/event", "private", { ...body, scope: "polis" });
  await put(HOST, hostSigner, "ev/event", "link", { ...body, scope: "link" });
  await put(HOST, hostSigner, "ev/event", "removed", { ...body, state: "removed" });
  await put(HOST, hostSigner, "ev/event", "cancelled", { ...body, cancelled: true });
  await put(HOST, hostSigner, "ev/event", "live", { ...body, state: "live" });
  const query = () => ({ storage, city: CITY, now: now(), since, is });
  expect(await editorialEvents(query())).toMatchObject([
    { event, owner: HOST, end, title: body.title, items: [{ ref: event, ready: false, status: "missing_recording" }] },
  ]);
  expect(await editorialEvents({ ...query(), event: `${HOST}~earlier` })).toEqual([]);
  expect((await editorialEvents({ ...query(), event }))[0]?.owner).toBe(HOST);
  const second = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";
  await put(HOST, hostSigner, "ev/hosts", event, { hosts: ["Organizers", second] });
  expect((await editorialEvents(query()))[0]?.owner).toBe(second);
  await put(HOST, hostSigner, "ev/hosts", event, { hosts: [second, HOST] });
  expect((await editorialEvents(query()))[0]?.owner).toBeUndefined();
  await put(HOST, hostSigner, "ev/hosts", event, { hosts: ["Organizers"] });
  expect((await editorialEvents(query()))[0]?.owner).toBeUndefined();
  await put(HOST, hostSigner, "ev/hosts", event, { hosts: [HOST] });
  expect((await editorialEvents({ ...query(), is: (_, role) => role === "resident" }))[0]?.owner).toBeUndefined();
});

test("city editorial accepts a specific trusted, slide-free take and rechecks public access before drafting", async () => {
  const { dir, storage, CITY, HOST, hostSigner, citySigner, put, is, now } = await setupSignedCity();
  const end = now();
  const event = `${HOST}~public`;
  const audio = writeRawBlob(dir, SAMPLE_M4A);
  const tr = writeRawBlob(dir, transcriptBytes({ segs: [{ t: 0, d: 8_000, sp: "1", text: "Planning the reading group." }] }));
  const body = { title: "Workshop", about: "", place: "Hall", start: end - 8_000, end };
  await put(HOST, hostSigner, "ev/event", "public", body);
  const take = {
    event,
    title: "Workshop",
    start: body.start,
    end,
    text: { file: tr.cid, size: tr.size },
    parts: [{ n: 0, file: audio.cid, mime: "audio/mp4", size: audio.size, dur: 8_000, t0: 0, lv: "5" }],
  };
  await put(CITY, citySigner, "tape/take", "venue-take-1", take);
  const opts = { city: CITY, storage, now: now(), is, history: [], manual: false, review: true, since: end - 1, delay: 0 };
  const read = vi.spyOn(storage, "holders");
  const batch = await editorialBatch(opts);
  const row = batch?.events[0];
  expect(row?.items).toMatchObject([{ ready: true, reviewOnly: false, decks: 0, recordingRef: `${CITY}~venue-take-1` }]);
  const selection = row?.items[0]?.session;
  if (!batch || !selection) throw new Error("Expected a city assignment");
  const prepared = await batch.prepare(event, selection, []);
  expect(await batch.prepare(`${HOST}~elsewhere`, selection, [])).toBeUndefined();
  expect(await batch.prepare(event, selection, [{ id: selection, state: "done" }])).toBeUndefined();
  expect(read.mock.calls.filter(([query]) => query?.type === "arc/*")).toHaveLength(1);
  const request = { ...opts, event, selection, cityEditorial: true };
  const answer = await nextRecap(request);
  expect(prepared).toEqual(answer);
  expect(answer?.source).toMatchObject({ event, id: selection, transcript: tr.cid, from: [`${CITY}~venue-take-1`] });
  expect(await nextRecap({ ...opts, personalRule: "*" })).toBeUndefined();
  expect(await nextRecap({ ...request, event: undefined })).toBeUndefined();
  expect(await nextRecap({ ...request, selection: undefined })).toBeUndefined();
  expect(await nextRecap({ ...request, event: `${HOST}~elsewhere` })).toBeUndefined();
  expect(await nextRecap({ ...request, since: end })).toBeUndefined();
  const lateAudio = new Uint8Array([...SAMPLE_M4A, 1]);
  const lateTake = {
    ...take,
    parts: take.parts.map((part) => ({ ...part, file: Cid.of(RAW, lateAudio).toString(), size: lateAudio.length })),
  };
  await put(CITY, citySigner, "tape/take", "venue-take-1", lateTake);
  expect(await batch.prepare(event, selection, [])).toBeUndefined();
  const delayed = (await editorialEvents({ ...opts, now: now() }))[0]?.items[0];
  expect(delayed).toMatchObject({ ready: false, status: "missing_files" });
  expect(await nextRecap({ ...request, selection: delayed?.session, now: now() })).toBeUndefined();
  writeRawBlob(dir, lateAudio);
  expect((await nextRecap({ ...request, selection: delayed?.session, now: now() }))?.source.event).toBe(event);
  await put(CITY, citySigner, "arc/mark", `${CITY}~venue-take-1`, { to: "mine" });
  expect(await nextRecap({ ...request, selection: delayed?.session, now: now() })).toBeUndefined();
  expect((await editorialEvents({ ...opts, now: now() }))[0]?.items).toMatchObject([{ status: "missing_recording" }]);
});

test("a pending host reassignment delays delivery, and a previous host cannot supply trusted media", async () => {
  const { dir, storage, CITY, HOST, hostSigner, put, is, now } = await setupSignedCity();
  const event = `${HOST}~lesson`;
  const end = now();
  const second = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";
  await put(HOST, hostSigner, "ev/event", "lesson", { title: "Workshop", about: "", place: "Hall", start: end - 8_000, end });
  const audio = writeRawBlob(dir, SAMPLE_M4A);
  await put(HOST, hostSigner, "arc/file", "recording", {
    event,
    kind: "audio",
    title: "Recording",
    file: { cid: audio.cid, size: audio.size, type: "audio/mp4" },
  });
  const body = { hosts: [second] };
  const id = bodyCid(body);
  const header = await signRecord({ by: HOST, to: CITY, type: "ev/hosts", key: event, at: now(), body: id }, hostSigner);
  storage.write(() => storage.catalog.add(recordCid(header), encode(header), header, false), now());
  const opts = { city: CITY, storage, now: now(), since: end - 1, is };
  expect(await editorialEvents(opts)).toEqual([]);
  storage.write(() => storage.catalog.putBody(HOST, id, encode(body)), now());
  const current = {
    ...opts,
    is: (who: string | undefined, role: import("@pol/svc-kit").Who) => role === "resident" || (role === "coordinator" && who === second),
  };
  const [row] = await editorialEvents(current);
  expect(row).toMatchObject({ owner: second, items: [{ reviewOnly: true, ready: false }] });
  const selection = row?.items[0]?.session;
  expect(selection).toBeTruthy();
  expect(await nextRecap({ ...current, event, selection, cityEditorial: true, manual: false, delay: 0, history: [] })).toBeUndefined();
});

test("the recipient is local to a saved roster and never inferred from random profiles or app preferences", async () => {
  const { store, CITY, HOST } = await setupSignedCity();
  const scope = { city: CITY, owner: HOST };
  const reader = { id: "reader", name: "Reader", icon: "book", prompt: "", updatedAt: 1, removed: false };
  const save = (main: string, bots: (typeof reader)[]) =>
    store.rosters.save(scope, store.rosters.read(scope).revision, JSON.stringify({ main, bots, groups: {} }));
  expect(primaryEditor(store, CITY, HOST)).toBeUndefined();
  save("reader", [reader]);
  expect(primaryEditor(store, CITY, HOST)).toBe("reader");
  expect(primaryEditor(store, "did:zu:another", HOST)).toBeUndefined();
  expect(primaryEditor(store, CITY, "did:zu:another")).toBeUndefined();
  save("reader", [{ ...reader, removed: true }]);
  expect(primaryEditor(store, CITY, HOST)).toBeUndefined();
  save("other", [reader]);
  expect(primaryEditor(store, CITY, HOST)).toBeUndefined();
  save("demos", [reader]);
  expect(primaryEditor(store, CITY, HOST)).toBe("demos");
  save("", [{ ...reader, id: "demos" }]);
  expect(primaryEditor(store, CITY, HOST)).toBe("demos");
  save("", [{ ...reader, id: "demos", removed: true }]);
  expect(primaryEditor(store, CITY, HOST)).toBeUndefined();
});

test("multi-recording events stage normal, arc/connect, and GIF photos while standalone work Recaps prevent duplicate sweeps", async () => {
  const { dir, now, storage, CITY, HOST, hostSigner, put, is } = await setupSignedCity();

  const evRef = `${HOST}~multi-ev`;
  await put(HOST, hostSigner, "ev/event", "multi-ev", {
    title: "Multi Session Symposium",
    agenda: [{ at: now() - 7_100_000, title: "Opening", who: "Alex" }],
    start: now() - 7_200_000,
    end: now() - 3_600_000,
    tz: "UTC",
    place: "Auditorium",
    about: "",
  });
  await put(HOST, hostSigner, "ev/review", evRef, { ok: true });

  const tr1 = writeRawBlob(dir, transcriptBytes({ segs: [{ t: 1000, d: 3000, sp: "1", text: "First session opening mechanism." }] }));
  const tr2 = writeRawBlob(dir, transcriptBytes({ segs: [{ t: 1000, d: 3000, sp: "1", text: "Second session closing mechanism." }] }));
  const audio1 = writeRawBlob(dir, SAMPLE_M4A);
  const audio2 = writeRawBlob(dir, SAMPLE_M4A);

  await put(HOST, hostSigner, "tape/take", "take-1", {
    event: evRef,
    title: "Session 1",
    start: now() - 7_000_000,
    end: now() - 6_992_000,
    text: { file: tr1.cid, size: tr1.size },
    parts: [{ n: 0, file: audio1.cid, mime: "audio/mp4", size: audio1.size, dur: 8_000, t0: 0, lv: "5" }],
  });
  await put(HOST, hostSigner, "arc/item", "tape-take-1", {
    kind: "audio",
    title: "Session 1",
    text: "",
    event: evRef,
  });
  await put(HOST, hostSigner, "tape/take", "take-2", {
    event: evRef,
    title: "Session 2",
    start: now() - 5_000_000,
    end: now() - 4_992_000,
    text: { file: tr2.cid, size: tr2.size },
    parts: [{ n: 0, file: audio2.cid, mime: "audio/mp4", size: audio2.size, dur: 8_000, t0: 0, lv: "5" }],
  });
  await put(HOST, hostSigner, "arc/item", "tape-take-2", {
    kind: "audio",
    title: "Session 2",
    text: "",
    event: evRef,
  });

  const pngBlob = writeRawBlob(dir, SAMPLE_PNG);
  const connectedPngBlob = writeRawBlob(dir, PNG_1X1);
  const gifBlob = writeRawBlob(dir, GIF_1X1);

  await put(HOST, hostSigner, "arc/file", "room-general", {
    event: evRef,
    kind: "image",
    title: "Room Wide",
    w: 64,
    h: 64,
    file: { cid: pngBlob.cid, type: "image/png", size: pngBlob.size, name: "room.png" },
  });
  await put(HOST, hostSigner, "arc/file", "room-connected", {
    kind: "image",
    title: "Connected Photo",
    w: 1,
    h: 1,
    file: { cid: connectedPngBlob.cid, type: "image/png", size: connectedPngBlob.size, name: "connected.png" },
  });
  await put(HOST, hostSigner, "arc/connect", "conn-photo", {
    chan: evRef,
    to: `${HOST}~room-connected`,
  });
  await put(HOST, hostSigner, "arc/file", "room-gif", {
    event: evRef,
    kind: "image",
    title: "Animated Diagram",
    w: 1,
    h: 1,
    file: { cid: gifBlob.cid, type: "image/gif", size: gifBlob.size, name: "anim.gif" },
  });
  const pinned = writeRawBlob(
    dir,
    Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNISXkIAALZAapAVR8qAAAAAElFTkSuQmCC", "base64"),
  );
  await put(HOST, hostSigner, "arc/file", "pinned-take2-only", {
    event: evRef,
    from: [`${HOST}~take-2`],
    kind: "image",
    title: "Session 2 Exclusive",
    w: 64,
    h: 64,
    file: { ...pinned, type: "image/png", name: "only2.png" },
  });

  const evChannelId = createHash("sha256").update(evRef).digest("hex");
  const first = `${HOST}~take-1`;
  const second = `${HOST}~take-2`;
  const stage = (recording: string) =>
    eventMaterials({ city: CITY, storage, now: now(), is }, { slug: evChannelId, recording, stage: true });
  const { staged: staged1 } = await stage(first);
  expect(staged1).toBeDefined();
  if (!staged1) throw new Error("Expected staged session");
  expect(
    JSON.parse(new TextDecoder().decode(staged1.files.find((file) => file.path === "inputs/session.json")?.bytes)).agendaSpeakers,
  ).toEqual(["Alex"]);
  const refs1 = staged1.source.pictures.map((p) => p.ref);
  expect(refs1).toContain(`${HOST}~room-general`);
  expect(refs1).toContain(`${HOST}~room-connected`);
  expect(refs1).toContain(`${HOST}~room-gif`);
  expect(refs1).not.toContain(`${HOST}~pinned-take2-only`);
  expect(staged1.files.some((f) => f.path.endsWith(".gif"))).toBe(true);

  const { staged: staged2, items } = await stage(second);
  expect(items.map((item) => item.recordingRef)).toEqual([second]);
  expect(staged2?.source.from[0]).toBe(second);
  expect(staged2?.source.pictures.some((p) => p.ref === `${HOST}~pinned-take2-only`)).toBe(true);
  expect((await stage(`${HOST}~missing`)).staged).toBeUndefined();

  const opts = { city: CITY, storage, now: now(), is, history: [], manual: true, since: 0, delay: 0, review: true };
  const waitingFor = { event: evRef, status: "missing_files" as const };
  expect(await nextRecap(opts, undefined, { waitingFor })).toBeUndefined();

  const artJson = writeRawBlob(
    dir,
    new TextEncoder().encode(
      JSON.stringify({
        lang: "en",
        title: "Session 1 Recap",
        sections: [{ title: "Opening", t: 0, slide: 0, paragraphs: [{ t: 0, text: "Published." }] }],
      }),
    ),
  );
  const article = {
    kind: "recap",
    work: "recap-s1",
    title: "Session 1 Recap",
    event: evRef,
    from: [`${HOST}~take-1`],
    lang: "en",
    file: artJson.cid,
    size: artJson.size,
  };
  await put(HOST, hostSigner, "arc/article", "recap-s1:en", { ...article, private: true });
  const before = await eventMaterials({ city: CITY, storage, now: now(), is }, { slug: evChannelId });
  expect(before.items.find((s) => s.recordingRef === `${HOST}~take-1`)?.article).toBe("missing");
  await put(HOST, hostSigner, "arc/article", "recap-s1:en", article);

  const mats = await eventMaterials({ city: CITY, storage, now: now(), is }, { slug: evChannelId });
  const s1 = mats.items.find((s) => s.recordingRef === `${HOST}~take-1`);
  const s2 = mats.items.find((s) => s.recordingRef === `${HOST}~take-2`);
  expect(s1?.article).toBe("published");
  expect(s2?.article).not.toBe("published");

  const published = { waitingFor: { ...waitingFor, recordingRef: first } };
  expect(await nextRecap(opts, undefined, published)).toBeUndefined();
  expect(await nextRecap({ ...opts, privateDraft: true }, undefined, published)).toMatchObject({ published: true });
  expect(await nextRecap({ ...opts, privateDraft: true, personalRule: "*" }, undefined, published)).toBeUndefined();
  const next = await nextRecap({ ...opts, personalRule: "*" });
  expect(JSON.parse(next?.material ?? "{}").agendaSpeakers).toEqual(["Alex"]);
  expect(next?.source.from).toContain(`${HOST}~take-2`);
  expect(next?.source.from).not.toContain(`${HOST}~take-1`);
});

test("a revision inherits names from its own event and subtitles from its own language only", async () => {
  const attachments = new HostAttachmentStore();
  const registry = new ToolRegistry(createBuiltinTools({ getSandbox: () => undefined, sandboxTimeoutMs: 1000, attachments }));
  const jobId = "revision";
  attachments.stageFiles(jobId, [
    {
      path: "inputs/Selected-draft.md",
      bytes: new TextEncoder().encode(
        '---\nworkKind: recap\nlang: "en"\neventRef: "event-a"\nspeakers: ["Alice"]\nsubtitle: "Entry rules"\n---\n\n# Visiting the library',
      ),
    },
  ]);
  const revise = async (patch: object) => {
    let saved: unknown;
    await registry.get("deliver_draft")!.execute(
      {
        kind: "post_article",
        title: "Library access",
        body: { workKind: "recap", lang: "en-US", blocks: [{ kind: "paragraph", text: "Bring your card." }], ...patch },
      },
      {
        jobId,
        city: "did:zu:city",
        asker: "did:zu:alice",
        attachments,
        signal: new AbortController().signal,
        onDeliverableAdded(d) {
          saved = JSON.parse(d.body);
        },
      },
    );
    return saved;
  };
  expect(await revise({})).toMatchObject({ eventRef: "event-a", speakers: ["Alice"], subtitle: "Entry rules" });
  const translated = await revise({ lang: "zh-Hans" });
  expect(translated).toMatchObject({ speakers: ["Alice"] });
  expect(translated).not.toHaveProperty("subtitle");
  const different = await revise({ eventRef: "event-b" });
  expect(different).not.toHaveProperty("speakers");
  expect(different).not.toHaveProperty("subtitle");
  expect(await revise({ speakers: [] })).not.toHaveProperty("speakers");
  expect(await revise({ creator: [{ name: "Operator", roleName: "Editor" }] })).not.toHaveProperty("creator");
  await expect(
    revise({
      blocks: [
        { kind: "paragraph", text: "Bring your card." },
        { kind: "image", alt: "x".repeat(1001) },
      ],
    }),
  ).rejects.toThrow(/alt/);
  expect(await revise({ workKind: "article" })).not.toHaveProperty("subtitle");
  expect(await revise({ lang: "zh-Hans", subtitle: "借书证的有效期" })).toMatchObject({ subtitle: "借书证的有效期" });
});

test("foreground 内容运营 chat flow binds asset room photos, strips room-photo captions, persists slideCount, and isolates Turn 2 Articles", async () => {
  const { dir, now, storage, store, CITY, HOST, hostSigner, put, is } = await setupSignedCity();

  const evRef = `${HOST}~fg-talk`;
  await put(HOST, hostSigner, "ev/event", "fg-talk", {
    title: "Cellular Senescence Talk",
    start: now() - 7_200_000,
    end: now() - 3_600_000,
    tz: "UTC",
    place: "Room A",
    about: "",
  });
  await put(HOST, hostSigner, "ev/review", evRef, { ok: true });

  const tr = writeRawBlob(
    dir,
    transcriptBytes({
      segs: [
        { t: 5_000, d: 4_000, sp: "1", text: "Senolytic clearance reduced inflammatory markers in the cohort." },
        { t: 32_000, d: 4_000, sp: "1", text: "Dosage boundaries depend on baseline tissue fibrosis." },
      ],
    }),
  );
  const audio = writeRawBlob(dir, SAMPLE_M4A);
  await put(HOST, hostSigner, "tape/take", "fg-take", {
    event: evRef,
    title: "Senescence Audio",
    start: now() - 7_000_000,
    end: now() - 6_960_000,
    text: { file: tr.cid, size: tr.size },
    parts: [{ n: 0, file: audio.cid, mime: "audio/mp4", size: audio.size, dur: 40_000, t0: 0, lv: "5" }],
  });
  await put(HOST, hostSigner, "arc/item", "tape-fg-take", {
    kind: "audio",
    title: "Senescence Audio",
    text: "",
    event: evRef,
  });

  const roomPhotoBlob = writeRawBlob(dir, SAMPLE_PNG);
  const roomPhotoBlob2 = writeRawBlob(dir, GIF_1X1);
  await put(HOST, hostSigner, "arc/file", "DSC001", {
    event: evRef,
    kind: "image",
    title: "DSC001",
    w: 64,
    h: 64,
    file: { cid: roomPhotoBlob.cid, type: "image/png", size: roomPhotoBlob.size, name: "DSC001.png" },
  });
  await put(HOST, hostSigner, "arc/file", "DSC002", {
    event: evRef,
    kind: "image",
    title: "DSC002",
    w: 1,
    h: 1,
    file: { cid: roomPhotoBlob2.cid, type: "image/gif", size: roomPhotoBlob2.size, name: "DSC002.gif" },
  });
  const handout = writeRawBlob(dir, Buffer.concat([SAMPLE_SLIDES_PDF_4P, Buffer.from("\n")]));
  await put(HOST, hostSigner, "arc/file", "session-handout", {
    event: evRef,
    kind: "file",
    title: "Session Summary",
    pages: 4,
    w: 1600,
    h: 900,
    file: { cid: handout.cid, type: "application/pdf", size: handout.size, name: "summary.pdf" },
  });
  const slidesPdfBlob = writeRawBlob(dir, SAMPLE_SLIDES_PDF_4P);
  await put(HOST, hostSigner, "arc/file", "fg-slides", {
    event: evRef,
    kind: "file",
    title: "Senescence Slides",
    file: {
      cid: slidesPdfBlob.cid,
      type: "application/pdf",
      size: slidesPdfBlob.size,
      name: "senescence-slides.pptx.pdf",
    },
  });

  const { job } = store.createJob({
    city: CITY,
    asker: HOST,
    owner: HOST,
    bot: "content",
    role: "general",
    ask: "请结合现场照片整理这场分享",
    slot: "0",
    think: false,
    now: now(),
  });
  const jobId = job.id;

  const wsRoot = join(dir, "workspace");
  mkdirSync(join(wsRoot, "work", "deck"), { recursive: true });
  writeFileSync(join(wsRoot, "work", "deck", "slide-002.png"), PNG_1X1);
  const sandbox: import("../src/sandbox.ts").SandboxBackend = {
    name: "local-test",
    stageFiles: async (_sid, files) => {
      for (const f of files) {
        const target = join(wsRoot, f.path);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, f.bytes);
      }
    },
    exec: async (req) => {
      const patched = req.code.replaceAll('"/workspace"', JSON.stringify(wsRoot));
      const proc = spawnSync(process.execPath, ["--input-type=module", "-e", patched], {
        cwd: wsRoot,
        encoding: "utf8",
      });
      return {
        stdout: proc.stdout ?? "",
        stderr: proc.stderr ?? "",
        exitCode: proc.status ?? 1,
        timedOut: false,
        durationMs: 1,
      };
    },
  };
  const attachments = new HostAttachmentStore(dir);
  const registry = new ToolRegistry();
  for (const tool of createBuiltinTools({
    storage,
    store,
    attachments,
    is,
    getSandbox: () => sandbox,
    sandboxTimeoutMs: 5_000,
  })) {
    registry.register(tool);
  }

  const baseCtx = {
    city: CITY,
    asker: HOST,
    owner: HOST,
    bot: "content",
    role: "general" as const,
    jobId,
    store,
    attachments,
    signal: new AbortController().signal,
    computerAvailable: true,
    allowedPlugins: ["archive", "events", "post"],
    is,
    now: () => now(),
    recapDeck: {
      pages: [
        { digest: "slide-1", text: "Title" },
        { digest: "slide-2", text: "Pathway" },
        { digest: "slide-3", text: "Cohort" },
        { digest: "slide-4", text: "Limits" },
      ],
    },
  };

  const fgChannelId = createHash("sha256").update(evRef).digest("hex");
  const stageRes = (await registry.get("event_materials")!.execute(
    {
      event: `/archive/e/${fgChannelId}`,
      stage: true,
    },
    baseCtx,
  )) as { staged?: { photoCount: number } };
  expect(stageRes.staged?.photoCount).toBe(2);

  const deliverRes = (await registry.get("deliver_draft")!.execute(
    {
      kind: "post_article",
      title: "衰老细胞清除与组织纤维化边界",
      summary: "梳理衰老细胞清除通路与剂量边界。",
      files: [{ path: "work/deck/slide-002.png", mime: "image/png" }],
      body: {
        lang: "zh-Hans",
        subtitle: "如何界定干预的剂量边界",
        lead: "衰老细胞清除效果取决于组织纤维化基线。",
        blocks: [
          { kind: "image", asset: 1, cover: true, caption: "活动全场视角：主讲人在台上" },
          { kind: "heading", level: 2, text: "清除通路与炎症指标变化" },
          { kind: "paragraph", text: "队列数据显示炎症指标下降。" },
          { kind: "image", mediaPath: "work/deck/slide-002.png", slide: 2, caption: "图 2：衰老细胞清除机制通路" },
          { kind: "image", asset: 2, caption: "现场听众提问瞬间" },
        ],
      },
    },
    baseCtx,
  )) as { deliverable: { id: string; body: string } };
  expect(deliverRes.deliverable.id).toBeTruthy();

  const dlv1 = deliverRes.deliverable;
  const body1 = JSON.parse(dlv1.body);
  expect(body1.subtitle).toBe("如何界定干预的剂量边界");
  expect(body1.workKind).toBe("recap");
  expect(body1.eventRef).toBe(evRef);
  expect(body1.slideCount).toBe(4);
  expect(recapSource(dlv1.body)?.event).toBe(evRef);
  expect(recapSource(dlv1.body)?.slideCount).toBe(4);

  expect(body1.blocks[0]).toMatchObject({ kind: "image", cid: roomPhotoBlob.cid, cover: true });
  expect(body1.blocks[0].caption).toBeUndefined();
  expect(body1.blocks[3]).toMatchObject({ kind: "image", slide: 2, caption: "图 2：衰老细胞清除机制通路" });
  expect(body1.blocks[4]).toMatchObject({ kind: "image", cid: roomPhotoBlob2.cid });
  expect(body1.blocks[4].caption).toBeUndefined();

  store.recordTurnInput(jobId, { kind: "steer", text: "另外写一篇关于公共空间声学设计的独立原创文章", at: now() + 1000 });
  const turn2Res = (await registry.get("deliver_draft")!.execute(
    {
      kind: "post_article",
      title: "公共讨论空间的混响控制",
      summary: "独立原创文章。",
      body: {
        lang: "zh-Hans",
        lead: "短混响时间决定多人讨论的清晰度。",
        blocks: [{ kind: "paragraph", text: "吸音材料布置在第一反射点。" }],
      },
    },
    baseCtx,
  )) as { deliverable: { id: string; body: string } };
  const body2 = JSON.parse(turn2Res.deliverable.body);
  expect(body2.workKind).toBe("article");
  expect(body2.recap).toBeUndefined();
  expect(body2.eventRef).toBeUndefined();

  attachments.stageFiles(jobId, [
    {
      path: "inputs/Selected-draft.md",
      bytes: new TextEncoder().encode(
        `---\nworkKind: recap\neventRef: ${JSON.stringify(evRef)}\nspeakers: ["Dr. Chen"]\nsubtitle: "从组织基线看剂量边界"\n---\n\n# 衰老细胞清除与组织纤维化边界\n\n修订稿`,
      ),
    },
  ]);
  store.recordTurnInput(jobId, { kind: "steer", text: "把结尾再精简一点", at: now() + 2000 });
  const turn3Res = (await registry.get("deliver_draft")!.execute(
    {
      kind: "post_article",
      title: "衰老细胞清除与组织纤维化边界",
      summary: "精简版整理稿。",
      body: {
        lang: "zh-Hans",
        lead: "衰老细胞清除效果取决于组织纤维化基线。",
        blocks: [
          { kind: "paragraph", text: "精简后的核心机制段落。" },
          { kind: "image", asset: 1 },
        ],
      },
    },
    baseCtx,
  )) as { deliverable: { id: string; body: string } };
  const body3 = JSON.parse(turn3Res.deliverable.body);
  expect(body3.workKind).toBe("recap");
  expect(body3.subtitle).toBe("从组织基线看剂量边界");
  expect(body3.eventRef).toBe(evRef);
  expect(body3.speakers).toEqual(["Dr. Chen"]);
});

async function setupPrivateWorkshop(missingTail = false) {
  const { dir, now, storage, store, CITY, HOST, hostSigner, put, is } = await setupSignedCity();
  const event = HOST + "~workshop";
  await put(HOST, hostSigner, "ev/event", "workshop", {
    title: "Workshop",
    start: now() - 7_200_000,
    end: now() - 3_600_000,
    tz: "UTC",
    place: "Hall",
    about: "",
  });
  await put(HOST, hostSigner, "ev/review", event, { ok: true });
  const segs = Array.from({ length: 360 }, (_, i) => ({
    t: i * 2500,
    d: 2450,
    sp: "1",
    text: "Workshop example " + i,
  }));
  for (const index of [32, 156, 267]) segs[index] = { t: index * 2500, d: 2400, sp: "", text: "…" };
  if (missingTail) {
    segs.splice(240);
    segs[32] = { t: 80_000, d: 1000, sp: "", text: "…" };
    segs[33] = { t: 81_000, d: 3950, sp: "1", text: "Workshop example 33" };
    segs[239] = { t: 597_500, d: 2500, sp: "1", text: "Workshop example 239" };
  }
  const tr = writeRawBlob(dir, transcriptBytes({ segs }));
  const audio = writeRawBlob(dir, SAMPLE_M4A);
  await put(HOST, hostSigner, "tape/take", "lesson", {
    event,
    title: "Session",
    start: now() - 7_000_000,
    end: now() - 6_100_000,
    text: { file: tr.cid, size: tr.size },
    parts: [0, 1, 2].map((n) => ({ n, file: audio.cid, mime: "audio/mp4", size: audio.size, dur: 300_000, t0: n * 300_000, lv: "5" })),
  });
  await put(HOST, hostSigner, "arc/item", "tape-lesson", { kind: "audio", title: "Session", text: "", event });
  const opts = { city: CITY, storage, now: now(), is, history: [], manual: true, review: true, since: 0, delay: 0 };
  const config = Config({});
  const vm = createPiVm(join(dir, "vm"));
  const sandbox = vm.sandbox();
  const attachments = new HostAttachmentStore(dir);
  const transcribeAudio = vi.fn(async () => {
    if (!missingTail) throw new Error("Unexpected transcription");
    return {
      segments: Array.from({ length: 10 }, (_, index) => ({
        startMs: index * 30_000,
        endMs: (index + 1) * 30_000,
        text: "Closing example " + index,
        index,
        timeLabel: "0:00",
      })),
    };
  });
  const chat = vi.fn<AgentCompleter["chat"]>();
  const { provider, runner, gate } = agentProvider({
    city: CITY,
    config,
    storage,
    store,
    is,
    now,
    attachments,
    transcribeAudio,
    getSandbox: () => sandbox,
    getPublicGateUrl: vm.getPublicGateUrl,
    tools: new ToolRegistry(createBuiltinTools({ store, storage, attachments, getSandbox: () => sandbox, sandboxTimeoutMs: 5000 })),
    checkpoints: new LocalDiskCheckpointStore(dir),
    meter: memoryQuota(() => 10_000).register(agentMeter(config)).meter,
    keys: new KeyState("mock"),
    completer: { provider: "Mock", model: "writing", chat },
  });
  vm.attach(gate);
  onTestFinished(() => runner.dispose());
  return {
    dir,
    now,
    store,
    CITY,
    HOST,
    hostSigner,
    put,
    event,
    opts,
    tr,
    vm,
    sandbox,
    provider,
    runner,
    chat,
    attachments,
    transcribeAudio,
  };
}

test("an image-only title page supports the same fact review without appearing in the article", async () => {
  const { store, CITY, HOST, now } = await setupSignedCity();
  const { job } = store.createJob({
    city: CITY,
    asker: HOST,
    owner: HOST,
    bot: "desk",
    role: "editor",
    uses: ["vision"],
    ask: "Draft",
    slot: "writing",
    think: false,
    now: now(),
  });
  const ref = HOST + "~photo";
  const recap = {
    id: "f1".repeat(16),
    event: HOST + "~session",
    from: [HOST + "~recording", HOST + "~deck", ref],
    presentationFile: { cid: "deck", mime: "application/pdf", size: 1234 },
    pictures: [{ ref, cid: "room", mime: "image/png", size: 100 }],
  };
  store.recordRoutineTrigger(job.id, { manual: true, recap }, now());
  const attachments = new HostAttachmentStore();
  attachments.stageFiles(job.id, [
    {
      path: "inputs/recap-captions.json",
      bytes: transcriptBytes({ segs: [{ t: 100, d: 2300, sp: "1", text: "The sample included 85 people." }] }),
    },
    { path: "inputs/session.json", bytes: new TextEncoder().encode(JSON.stringify({ agendaSpeakers: ["Alex", "Sam", "Lee", "Chen"] })) },
  ]);
  const tool = new ToolRegistry(createBuiltinTools({ store, attachments, getSandbox: () => undefined, sandboxTimeoutMs: 1000 })).get(
    "deliver_draft",
  );
  if (!tool) throw new Error("Missing draft tool");
  const titlePage = Buffer.from([255, 216, 255, 222, 255, 217]);
  const pages = Array.from({ length: 10 }, (_, i) => {
    const bytes = i === 9 ? new Uint8Array(4 * 1024 * 1024 - 2) : Buffer.concat([PNG_1X1, Buffer.from([i])]);
    const path = "work/deck/slide-" + String(i + 1).padStart(3, "0") + ".png";
    attachments.stageFiles(job.id, [{ path, bytes }]);
    return { path, digest: createHash("sha256").update(bytes).digest("hex"), text: "" };
  });
  const recapDeck = { pages, titlePage };
  const input = {
    kind: "post_article",
    title: "How light affects sleep",
    body: {
      lang: "en",
      speakers: ["Alex"],
      lead: "A workshop on sleep.",
      blocks: [
        { kind: "paragraph", text: "Researchers studied sleep in a group of 85 participants." },
        { kind: "image", asset: 1 },
      ],
    },
  };
  const save = vi.fn();
  let calls = 0;
  const run = (speakers: string[], verdict: string, expected: number[], selected: number[] = []) =>
    tool.execute(
      {
        ...input,
        body: {
          ...input.body,
          speakers,
          blocks: [...input.body.blocks, ...selected.map((slide) => ({ kind: "image", slide, mediaPath: pages[slide - 1]?.path }))],
        },
        files: selected.map((page) => ({ path: pages[page - 1]?.path, mime: "image/png" })),
      },
      {
        city: CITY,
        asker: HOST,
        owner: HOST,
        jobId: job.id,
        store,
        attachments,
        recapDeck,
        signal: new AbortController().signal,
        onDeliverableAdded: save,
        callModel: async (request, purpose) => {
          calls++;
          expect(purpose).toBe("recap-review");
          const user = request.messages[1];
          const data = JSON.parse(user?.content ?? "{}");
          expect(data.article.speakers).toEqual(speakers.length ? speakers : undefined);
          expect(data.slideImages).toEqual(expected);
          expect(user?.images?.length ?? 0).toBe(expected.length);
          for (const [index, page] of expected.entries()) {
            const encoded = user?.images?.[index] ?? "";
            if (page === 1 && !selected.includes(1)) expect(encoded).toBe("data:image/jpeg;base64," + titlePage.toString("base64"));
            else
              expect(
                createHash("sha256")
                  .update(Buffer.from(encoded.split(",")[1] ?? "", "base64"))
                  .digest("hex"),
              ).toBe(pages[page - 1]?.digest);
          }
          return { model: "review", tokens: 5, text: verdict };
        },
      },
    );
  await expect(run(["Alex", "Sam"], '{"verdict":"revise","issues":[{"block":0,"reason":"speaker"}]}', [1])).rejects.toThrow(
    /verify each name/,
  );
  expect(save).not.toHaveBeenCalled();
  const pass = '{"verdict":"pass","issues":[]}';
  await run(["Alex"], pass, [1]);
  expect(save).toHaveBeenCalledTimes(1);
  const saved = save.mock.calls[0]?.[0];
  expect(JSON.parse(saved.body)).toMatchObject({ speakers: ["Alex"], blocks: [input.body.blocks[0], { kind: "image", cid: "room" }] });
  expect(saved.blobs).toMatchObject([{ cid: "room" }]);
  await run([], pass, []);
  await run(["Alex"], pass, [3, 2, 1], [3, 2]);
  await run(["Alex"], pass, [2, 1], [2, 1]);
  const full = [2, 3, 4, 5, 6, 7, 8, 9];
  await run(["Alex"], pass, full, full);
  await run(["Alex"], pass, [10], [10]);
  const current = store.getJob(job.id);
  if (!current) throw new Error("Missing job");
  vi.spyOn(store, "getJob").mockReturnValue({ ...current, uses: [] });
  await run(["Alex"], pass, [], [2]);
  expect(calls).toBe(8);
});

test("a private draft prepares the selected session once and rejects a withdrawn recording", async () => {
  const { HOST, hostSigner, put, event, opts } = await setupPrivateWorkshop();
  const read = vi.spyOn(opts.storage, "holders");
  const { prepare, items } = await eventMaterials(opts, { event, privateDraft: true });
  if (!prepare) throw new Error("Expected a private draft");
  const draft = await prepare(true);
  expect(draft?.source.id).toBe(items[0]?.session);
  expect(draft?.source.audio).toBeUndefined();
  expect(read.mock.calls.filter(([query]) => query?.type === "arc/*")).toHaveLength(1);
  await put(HOST, hostSigner, "arc/mark", `${HOST}~lesson`, { to: "mine" });
  expect(await prepare(true)).toBeUndefined();
});

test("a personal assistant starts the selected private article from Archive through Pi", async () => {
  const { HOST, CITY, event, runner, chat, store } = await setupPrivateWorkshop();
  const href = `/archive/e/${createHash("sha256").update(event).digest("hex")}`;
  const base = { model: "writing", tokens: 10, cut: false };
  const call = (name: string, args: object) => ({
    ...base,
    text: "",
    calls: [{ id: name, type: "function" as const, function: { name, arguments: JSON.stringify(args) } }],
  });
  chat
    .mockResolvedValueOnce(call("tool_search", { query: "event_materials" }))
    .mockResolvedValueOnce(call("event_materials", { event: href, draft: { brief: "Write a Recap.", language: "en" } }))
    .mockResolvedValue({ ...base, text: "Read the workshop." });
  runner.start(HOST, { bot: "pol", ask: "Start a private Recap.", plugins: ["archive", "post"], uses: ["records", "blobs", "vision"] });
  await runner.drain();
  const history = store.recapHistory(CITY, HOST);
  expect(history).toHaveLength(1);
  expect(history[0]?.from).toContain(`${HOST}~lesson`);
});

test("a waiting draft binds to one Archive snapshot and never falls through to another recording", async () => {
  const { HOST, event, opts } = await setupPrivateWorkshop();
  const waitingFor = { event, status: "missing_recording" as const, recordingRef: `${HOST}~lesson` };
  const read = vi.spyOn(opts.storage, "holders");
  const resumed = await nextRecap(opts, undefined, { waitingFor });
  expect(read.mock.calls.filter(([query]) => query?.type === "arc/*")).toHaveLength(1);
  if (!resumed || !("source" in resumed)) throw new Error("Expected a single draft");
  expect(resumed.source.from[0]).toBe(waitingFor.recordingRef);
  expect(await nextRecap(opts, undefined, { waitingFor: { ...waitingFor, recordingRef: `${HOST}~other` } })).toBeUndefined();
  expect(await nextRecap(opts, undefined, { waitingFor: { ...waitingFor, event: `${HOST}~other` } })).toBeUndefined();
  const failed = { ...waitingFor, failedAudio: "same audio" };
  expect(await nextRecap(opts, resumed.source, { waitingFor: failed })).toEqual(failed);
});

test("a recording with a stored transcript and trailing gap enters writing immediately without pre-turn gap-repair STT", async () => {
  const { now, store, CITY, HOST, opts, runner, chat, attachments, transcribeAudio } = await setupPrivateWorkshop(true);
  const original = await nextRecap(opts);
  if (!original) throw new Error("Missing workshop");
  expect(original.source.audio).toBeUndefined();
  expect(original.source.parts).toBeUndefined();
  const parsed = JSON.parse(original.material);
  expect(parsed.audio).toBeUndefined();
  expect(parsed.transcript).toHaveLength(238);
  expect(parsed.transcript[32]).toContain("[1:21][1] Workshop example 33");
  expect(parsed.transcript.at(-1)).toContain("Workshop example 239");
  const { job } = store.createJob({
    city: CITY,
    asker: HOST,
    bot: "pol",
    profile: "writing",
    role: "editor",
    uses: ["blobs", "vision"],
    ask: "Write a private recap.",
    slot: "writing",
    think: false,
    now: now(),
  });
  store.recordRoutineTrigger(job.id, { manual: true, article: { language: "en", subtitleLanguages: [] }, recap: original.source }, now());
  attachments.stageFiles(job.id, [{ path: "inputs/session.json", bytes: new TextEncoder().encode(original.material) }]);
  store.finishJob(job.id, { state: "failed", word: "busy", error: "Interrupted" }, now());
  chat.mockResolvedValue({ text: "Read the transcript.", model: "writing", tokens: 10, cut: false });
  const failCursor = store.getLastTerminal(job.id)?.seq ?? store.getJob(job.id)?.inputSeq ?? 1;
  runner.say(HOST, job.id, "/resume " + failCursor);
  await runner.drain();
  expect(transcribeAudio).not.toHaveBeenCalled();
  expect(attachments.readFile(job.id, "inputs/recording.txt")).toBeUndefined();
});

test("a private article reuses a timed transcript around isolated omissions without pre-turn gap repair", async () => {
  const { now, store, CITY, HOST, hostSigner, put, event, opts, tr, runner, chat, attachments, transcribeAudio } =
    await setupPrivateWorkshop();
  const original = await nextRecap(opts);
  expect(original?.source.audio).toBeUndefined();
  expect(original?.source.parts).toBeUndefined();
  const request = { ...opts, articleOnly: true };
  const resumed = await nextRecap(request, original?.source);
  expect(resumed?.source.audio).toBeUndefined();
  expect(resumed?.source.parts).toBeUndefined();
  expect(resumed?.source).toMatchObject({
    id: original?.source.id,
    recording: original?.source.recording,
    recordingParts: original?.source.recordingParts,
    from: original?.source.from,
    transcript: tr.cid,
    reviewOnly: true,
  });
  const session = JSON.parse(resumed?.material ?? "{}");
  expect(session.transcript).toHaveLength(357);
  expect(session.transcript.at(-1)).toContain("Workshop example 359");
  expect(session.audio).toBeUndefined();
  expect(await nextRecap(request, resumed?.source)).toEqual(resumed);
  expect((await nextRecap({ ...request, selection: original?.source.id }))?.source).toEqual(resumed?.source);

  if (!original) throw new Error("Missing source");
  const requests: AgentChatRequest[] = [];
  chat.mockImplementation(async (req: AgentChatRequest) => {
    requests.push(req);
    return {
      text: requests.length === 1 ? "" : "Read the transcript.",
      model: "writing",
      tokens: 10,
      cut: false,
      ...(requests.length === 1
        ? {
            calls: [
              {
                id: "inspect",
                type: "function" as const,
                function: { name: "transcribe_audio", arguments: JSON.stringify({ startMs: 80000, endMs: 82400, clipOnly: true }) },
              },
            ],
          }
        : {}),
    };
  });
  const { job } = store.createJob({
    city: CITY,
    asker: HOST,
    bot: "pol",
    profile: "writing",
    role: "editor",
    uses: ["blobs", "vision"],
    ask: "Write a private recap.",
    slot: "writing",
    think: false,
    now: now(),
  });
  const trigger = { manual: true, article: { language: "en", subtitleLanguages: [] }, recap: original.source };
  store.recordRoutineTrigger(job.id, trigger, now());
  attachments.stageFiles(job.id, [{ path: "inputs/session.json", bytes: new TextEncoder().encode(original.material) }]);
  store.finishJob(job.id, { state: "failed", word: "busy", error: "Interrupted" }, now());
  const failCursor = store.getLastTerminal(job.id)?.seq ?? store.getJob(job.id)?.inputSeq ?? 1;
  runner.say(HOST, job.id, "/resume " + failCursor);
  await runner.drain();
  expect(store.recap(job.id)).toEqual(resumed?.source);
  expect(transcribeAudio).not.toHaveBeenCalled();
  expect(JSON.stringify(requests[1]?.messages.at(-1))).toContain("Cannot cut a complete clip");
  if (!resumed) throw new Error("Expected a resumable recording");
  expect(await recapStillPublic(opts, resumed.source)).toBe(true);
  await put(HOST, hostSigner, "ev/review", event, { ok: false });
  expect(await recapStillPublic({ ...opts, now: now() }, resumed.source)).toBe(false);
});

test.each([
  "ready",
  "late",
  "revoked",
  "reassigned",
  "previous",
  "personal",
  "during-writing",
  "during-review",
  "during-revoke",
  "other-event",
])(
  "a public talk reaches the main assistant once and resumes after restart (%s)",
  async (scenario) => {
    const { dir, storage, store, CITY, HOST, hostSigner, citySigner, put, is, now } = await setupSignedCity();
    const event = `${HOST}~evening`;
    const delayed = scenario === "late" || scenario === "revoked";
    const config = Config({});
    const vm = createPiVm(join(dir, "editorial"));
    let sandbox = vm.sandbox();
    const attachments = new HostAttachmentStore(dir);
    const article = {
      workKind: "recap",
      lang: "zh-Hans",
      lead: "讨论从一个具体例子开始，接着逐一解释每个例子背后的理由。",
      blocks: [{ kind: "paragraph", text: "把理由和对应的例子放在一起，可以看清讲者是如何解释每一种选择的。" }],
    };
    const title = "从例子理解选择的理由";
    const reviews: AgentChatRequest[] = [];
    let revision = 0;
    let delivered = false;
    const chat = vi.fn(async (req: AgentChatRequest) => {
      const base = { model: "writing", tokens: 5, cut: false };
      if (req.messages[0]?.content.includes("independently for factual support")) {
        reviews.push(req);
        if (scenario === "during-review") await put(HOST, hostSigner, "ev/hosts", event, { hosts: ["Organizers"] });
        return { ...base, text: JSON.stringify({ verdict: "pass", issues: [] }) };
      }
      if (!delivered && req.tools?.some((tool) => tool.function.name === "pol_deliver_draft")) {
        delivered = true;
        if (scenario === "during-writing") await put(HOST, hostSigner, "ev/hosts", event, { hosts: ["Organizers"] });
        if (scenario === "during-revoke") revision = -1;
        if (scenario === "other-event")
          await put(HOST, hostSigner, "ev/event", "next", {
            title: "Another talk",
            start: now() + 600_000,
            end: now() + 900_000,
            tz: "UTC",
            place: "Hall",
            about: "",
          });
        return {
          ...base,
          text: "",
          calls: [
            {
              id: "deliver-recap",
              type: "function" as const,
              function: {
                name: "pol_deliver_draft",
                arguments: JSON.stringify({ kind: "post_article", title, summary: "讲者逐一解释例子。", body: article }),
              },
            },
          ],
        };
      }
      return { ...base, text: "The draft is ready for review." };
    });
    let elapsed = 0;
    const start = () =>
      agentProvider({
        city: CITY,
        config,
        storage,
        store,
        is,
        now: () => now() + elapsed,
        attachments,
        getSandbox: () => sandbox,
        getPublicGateUrl: vm.getPublicGateUrl,
        tools: new ToolRegistry(createBuiltinTools({ store, storage, attachments, getSandbox: () => sandbox, sandboxTimeoutMs: 5000 })),
        checkpoints: new LocalDiskCheckpointStore(dir),
        meter: memoryQuota(() => 10000).register(agentMeter(config)).meter,
        keys: new KeyState("mock"),
        completer: { provider: "Mock", model: "writing", chat },
      });
    let service = start();
    vm.attach(service.gate);
    onTestFinished(() => service.runner.dispose());
    const main = "desk";
    const bot = { id: main, name: "Desk", icon: "book", prompt: "", removed: false, updatedAt: now() };
    store.rosters.save({ city: CITY, owner: HOST }, "", JSON.stringify({ bots: [bot], main, groups: {} }));
    const end = scenario === "previous" ? now() - 1 : now() + 5;
    await put(HOST, hostSigner, "ev/event", "evening", { title: "Talk", start: end - 900000, end, tz: "UTC", place: "Hall", about: "" });
    await put(HOST, hostSigner, "ev/review", event, { ok: true });
    const progress = (me = HOST) =>
      service.runner.assignments.editor.progress(CITY, me, now() + elapsed, (since) => {
        expect(since).toBeLessThan(end);
        return [{ event, title: "Talk", href: "", updatedAt: end, replay: "waiting" }];
      });
    let request: string | undefined;
    if (delayed) {
      service.runner.assignments.editor.manage(CITY, () => 1);
      await service.routines.tick();
      expect(store.listJobsForOwner(CITY, HOST, 10, main)).toHaveLength(0);
      elapsed = 31 * 60000;
      await service.routines.tick();
      await vi.waitFor(() => expect(store.listJobsForOwner(CITY, HOST, 10, main)[0]?.error).toContain("Archive"));
      const pending = store.listJobsForOwner(CITY, HOST, 10, main)[0];
      if (!pending) throw new Error("Missing request");
      request = pending.id;
      expect(progress()[0]).toMatchObject({ assignment: "needs_recording", owner: HOST, canOpen: true });
      expect(progress(CITY)[0]?.canOpen).toBe(false);
      expect(JSON.parse(store.recapTrigger(request) ?? "null")).toMatchObject({
        cityEditorial: true,
        eventTitle: "Talk",
        initiator: { agentId: "replay", city: CITY, revision: 1 },
        waitingFor: { status: "missing_recording", event },
      });
      expect(store.getBotHead(CITY, HOST, main)?.unread).toBe(1);
      expect(chat).not.toHaveBeenCalled();
      service.runner.dispose();
      elapsed += 65000;
    }
    const tr = writeRawBlob(
      dir,
      transcriptBytes({
        segs: Array.from({ length: 60 }, (_, i) => ({ t: i * 1000, d: 1000, sp: "1", text: "Here is a reason for this example " + i })),
      }),
    );
    const audio = writeRawBlob(dir, SAMPLE_M4A);
    await put(CITY, citySigner, "tape/take", "venue-take-sample", {
      event,
      title: "Talk",
      start: end - 60000,
      end,
      text: { file: tr.cid, size: tr.size },
      parts: [{ n: 0, file: audio.cid, mime: "audio/mp4", size: audio.size, dur: 60000, t0: 0, lv: "5" }],
    });
    if (delayed) {
      if (scenario === "revoked") await put(HOST, hostSigner, "ev/hosts", event, { hosts: ["Organizers"] });
      sandbox = vm.sandbox();
      service = start();
      vm.attach(service.gate);
      expect(service.runner.assignments.editor.active()).toBe(false);
    }
    if (scenario === "personal" || scenario === "previous") {
      if (scenario === "personal") {
        const { job } = store.createJob({
          city: CITY,
          asker: HOST,
          bot: "pol",
          profile: "writing",
          role: "editor",
          uses: ["blobs", "vision"],
          ask: "Write a private recap.",
          slot: "writing",
          think: false,
          now: now(),
        });
        store.recordRoutineTrigger(job.id, { manual: true, waitingFor: { event, status: "missing_recording" } }, now());
      }
      elapsed = 31 * 60000;
      const before = store.listJobsForOwner(CITY, HOST, -1);
      await service.routines.tick();
      await service.routines.tick();
      expect(store.listJobsForOwner(CITY, HOST, -1)).toEqual(before);
      expect(chat).not.toHaveBeenCalled();
      return;
    }
    const { runner, routines } = service;
    const detach = runner.assignments.editor.manage(CITY, () => revision);
    if (scenario === "ready") {
      await routines.tick();
      expect(store.listJobsForOwner(CITY, HOST, 10, main)).toHaveLength(0);
      expect(chat).not.toHaveBeenCalled();
    }
    if (request) {
      await runner.drain();
      expect(store.getJob(request)?.state).toBe("queued");
      elapsed += 65_000;
      await runner.drain();
      expect(store.getJob(request)?.state).toBe("queued");
      expect(store.getBotHead(CITY, HOST, main)?.unread).toBe(1);
      expect(chat).not.toHaveBeenCalled();
    }
    revision = 3;
    elapsed += 65_000;
    await runner.drain();
    if (scenario === "ready") {
      runner.ensureHarness();
      const failure = vi.fn();
      await routines.start(failure);
      await vi.waitFor(() => expect(store.listJobsForOwner(CITY, HOST, 10, main)).toHaveLength(1), { timeout: 10000 });
      const state = await store.runtime.harness.inspect(BACKGROUND_CONTEXT);
      expect(state.tasks.filter(({ record }) => record.kind === "pol.city-editorial")).toHaveLength(1);
      expect(failure).not.toHaveBeenCalled();
    }
    await Promise.all([routines.tick(), routines.tick()]);
    await routines.tick();
    const jobs = store.listJobsForOwner(CITY, HOST, 10, main);
    expect(jobs).toHaveLength(1);
    const job = jobs[0];
    if (!job) throw new Error("Expected a city editorial job");
    if (request) expect(job.id).toBe(request);
    if (scenario === "revoked") {
      await runner.drain();
      expect(chat).not.toHaveBeenCalled();
      expect(store.getJob(job.id)?.state).not.toBe("queued");
      return;
    }
    await vi.waitFor(() => expect(store.recap(job.id)?.event).toBe(event));
    expect(job).toMatchObject({ owner: HOST, bot: main, payer: CITY, profile: "writing", plugins: [] });
    expect(JSON.parse(store.recapTrigger(job.id) ?? "null")).toMatchObject({
      cityEditorial: true,
      manual: false,
      initiator: { agentId: "recap", city: CITY, revision: 3 },
      recap: { event, reviewOnly: true },
    });
    expect(store.getBotHead(CITY, HOST, main)?.homeJobId).toBeUndefined();
    await expect(async () => runner.peekAccessibleJob(CITY, job.id)).rejects.toThrow();
    await runner.drain();
    expect(chat, store.getJob(job.id)?.error).toHaveBeenCalled();
    const get = () => service.provider.call("view", { job: job.id }, { asker: HOST, to: CITY });
    const result = await get();
    if (scenario.startsWith("during-")) {
      const completed = scenario === "during-review" ? 2 : 1;
      expect(chat).toHaveBeenCalledTimes(completed);
      expect(store.getJob(job.id)?.tokensUsed).toBe(completed * 5);
      expect(result.deliverables ?? []).toEqual([]);
      expect(result.entries).toEqual([]);
      expect(store.getJob(job.id)?.deliverables).toEqual([]);
      expect(["stopped", "failed"]).toContain(result.meta.state);
      expect(progress()[0]?.canOpen).toBe(false);
      return;
    }
    expect(result.meta.state, store.getJob(job.id)?.error).toBe("done");
    expect(reviews).toHaveLength(1);
    const review = reviews[0];
    expect(review?.tools?.length ?? 0).toBe(0);
    expect(review?.messages).toHaveLength(2);
    expect(review?.messages[1]?.content).toContain(title);
    expect(review?.messages[1]?.content).toContain("Here is a reason for this example 59");
    const source = store.recap(job.id);
    if (!source) throw new Error("Missing recording source");
    expect(source).toMatchObject({ event, pictures: [], transcript: tr.cid, from: [`${CITY}~venue-take-sample`] });
    expect(source.presentationFile).toBeUndefined();
    const deliverables = store.getJob(job.id)?.deliverables ?? [];
    expect(deliverables).toHaveLength(1);
    expect(result.deliverables).toEqual(deliverables);
    const articles = recapArticles(deliverables, source);
    expect(articles).toHaveLength(1);
    expect(articles?.[0]).toMatchObject({ ...article, title, eventRef: event });
    expect(articles?.[0]).not.toHaveProperty("captions");
    const done = result.entries.filter((e) => e.kind === "status" && asObject(JSON.parse(e.data ?? "{}"))?.state === "done");
    expect(done).toHaveLength(1);
    expect(JSON.parse(String(done[0]?.data ?? "{}"))).toMatchObject({ verified: true });
    if (scenario === "other-event") {
      await put(HOST, hostSigner, "ev/review", `${HOST}~next`, { ok: true });
      expect(progress()[0]).toMatchObject({ assignment: "checking", owner: "", canOpen: false });
      await routines.tick();
      expect(store.listJobsForOwner(CITY, HOST, 10, main)).toHaveLength(1);
      expect(chat).toHaveBeenCalledTimes(3);
    }
    expect(progress()).toHaveLength(1);
    expect(progress()[0]).toMatchObject({ event, assignment: "review", owner: HOST, canOpen: true });
    const publicView = progress(CITY);
    expect(publicView[0]?.canOpen).toBe(false);
    for (const hidden of [job.id, article.lead, title, tr.cid]) expect(JSON.stringify(publicView)).not.toContain(hidden);
    expect(runner.checkpointsList(HOST, job.id).checkpoints).toEqual([]);
    if (scenario === "ready") {
      await expect(runner.restore(HOST, { job: job.id, seq: 1, ask: "Continue privately" })).rejects.toThrow("Edit the delivered draft");
      expect(store.getJob(job.id)?.payer).toBe(CITY);
      revision = 0;
      expect(progress()[0]).toMatchObject({ assignment: "paused", canOpen: false });
      const held = await get();
      expect(held.deliverables ?? []).toEqual([]);
      expect(held.entries).toEqual([]);
      expect(JSON.stringify(held)).not.toContain(article.lead);
      revision = 5;
      expect((await get()).deliverables).toEqual(deliverables);
      detach();
      expect((await get()).deliverables ?? []).toEqual([]);
      expect(store.listJobsForOwner(CITY, HOST, 10, main)).toHaveLength(1);
    }
    if (scenario === "reassigned") {
      await put(HOST, hostSigner, "ev/hosts", event, { hosts: ["Organizers"] });
      const held = await get();
      expect(held.deliverables ?? []).toEqual([]);
      expect(held.entries).toEqual([]);
      expect(JSON.stringify(held)).not.toContain(title);
      expect(progress()[0]?.canOpen).toBe(false);
      expect((await service.provider.call("checkpoints", { job: job.id }, { asker: HOST, to: CITY })).checkpoints).toEqual([]);
    }
  },
  30_000,
);

test("a recap uses the Archive slide reference in preference to a reused presentation file", async () => {
  const { dir, HOST, hostSigner, put, event, opts, now, tr } = await setupPrivateWorkshop();
  const audio = writeRawBlob(dir, SAMPLE_M4A);
  const pdf = writeRawBlob(dir, SAMPLE_SLIDES_PDF_4P);
  await put(HOST, hostSigner, "arc/file", "slides", {
    event,
    kind: "file",
    title: "Workshop slides",
    file: { ...pdf, blob: blobRef(SAMPLE_SLIDES_PDF_4P, "application/pdf"), type: "application/pdf", name: "slides.pptx.pdf" },
  });
  await put(HOST, hostSigner, "tape/take", "lesson", {
    event,
    title: "Session",
    start: now() - 7_000_000,
    end: now() - 6_100_000,
    text: { file: tr.cid, size: tr.size },
    parts: [0, 1, 2].map((n) => ({ n, file: audio.cid, mime: "audio/mp4", size: audio.size, dur: 300_000, t0: n * 300_000, lv: "5" })),
    turns: [
      { src: pdf.cid, flips: [{ t: 1000, page: 1 }] },
      { deck: `${HOST}~slides`, flips: [{ t: 2000, page: 2 }] },
    ],
  });
  expect((await nextRecap({ ...opts, articleOnly: true }))?.source.flips).toEqual([{ t: 2000, page: 2 }]);
});

test.each([false, true])("a Recap refreshes only its own files once and stops on a second change, changed twice = %s", async (twice) => {
  const { dir, HOST, hostSigner, put, event, opts, vm, sandbox, runner, chat, store } = await setupPrivateWorkshop();
  const revise = async (pdf: Uint8Array, photo: Uint8Array, extension: string) => {
    await put(HOST, hostSigner, "arc/file", "slides", {
      event,
      kind: "file",
      title: "Workshop slides",
      file: { ...writeRawBlob(dir, pdf), blob: blobRef(pdf, "application/pdf"), type: "application/pdf", name: "slides.pptx.pdf" },
    });
    await put(HOST, hostSigner, "arc/file", "photo", {
      event,
      kind: "image",
      title: "Workshop photo",
      file: {
        ...writeRawBlob(dir, photo),
        blob: blobRef(photo, "image/" + extension),
        type: "image/" + extension,
        name: "photo." + extension,
      },
    });
  };
  const updated = Buffer.concat([SAMPLE_SLIDES_PDF_4P, Buffer.from("\n% revised\n")]);
  await revise(SAMPLE_SLIDES_PDF_4P, SAMPLE_PNG, "png");
  const first = await nextRecap({ ...opts, articleOnly: true });
  if (!first?.source.presentationFile) throw new Error("Missing presentation");
  const rendered: Buffer[] = [];
  const workspace = () => vm.vmDirs.get(vm.createdVms[0]!)!.workspace;
  const task = () => join(workspace(), "bots", ".task-" + job);
  vi.spyOn(sandbox, "exec").mockImplementation(async (request) => {
    if (!request.code.includes("pol-media-prep")) throw new Error("Unexpected command");
    const bytes = readFileSync(join(workspace(), request.cwd!.slice("/workspace/".length), "inputs/deck.pdf"));
    rendered.push(bytes);
    const source = createHash("sha256").update(bytes).digest("hex");
    return { exitCode: 0, stderr: "", stdout: JSON.stringify({ source, pages: [{ digest: source, text: "Slide" }] }) };
  });
  chat.mockImplementation(async () => {
    if (rendered.length === 0) {
      return {
        text: "",
        model: "writing",
        tokens: 5,
        cut: false,
        calls: [{ id: "inspect", type: "function", function: { name: "ls", arguments: "{}" } }],
      };
    }
    if (rendered.length === 1) {
      mkdirSync(join(workspace(), "bots/peer"), { recursive: true });
      writeFileSync(join(workspace(), "bots/peer/note"), "Peer notes");
      writeFileSync(join(task(), "draft.md"), "Keep this draft");
      await revise(updated, GIF_1X1, "gif");
    } else if (twice) await revise(SAMPLE_SLIDES_PDF_4P, SAMPLE_PNG, "png");
    return { text: "Read the event.", model: "writing", tokens: 10, cut: false };
  });
  const { job } = runner.start(
    HOST,
    {
      bot: "pol",
      profile: "writing",
      ask: "Draft a private Recap.",
      uses: ["blobs", "vision"],
      attachments: first.attachments,
    },
    { kind: "routine", eventPayload: { manual: true, article: { language: "en", subtitleLanguages: [] }, recap: first.source } },
  );
  await runner.drain();
  if (twice) expect(store.getJob(job)).toMatchObject({ state: "stopped", stopReason: expect.stringContaining("event source changed") });
  expect(rendered).toEqual([Buffer.from(SAMPLE_SLIDES_PDF_4P), updated]);
  expect(chat).toHaveBeenCalledTimes(twice ? 3 : 6);
  expect(vm.createdVms).toHaveLength(1);
  expect(vm.removedVms).toHaveLength(0);
  expect(readFileSync(join(workspace(), "bots/peer/note"), "utf8")).toBe("Peer notes");
  expect(readFileSync(join(task(), "draft.md"), "utf8")).toBe("Keep this draft");
  expect(readFileSync(join(task(), "inputs/session.json"), "utf8")).toContain("visual-1.gif");
  expect(readFileSync(join(task(), "inputs/visual-1.gif"))).toEqual(Buffer.from(GIF_1X1));
  expect(existsSync(join(task(), "inputs/visual-1.png"))).toBe(false);
});

test("a personal Recap waiting for a recording leaves the owner's idle computer in place", async () => {
  const { HOST, hostSigner, put, now, vm, runner, store, chat } = await setupPrivateWorkshop();
  const event = HOST + "~pending";
  await put(HOST, hostSigner, "ev/event", "pending", {
    title: "Pending",
    start: now() - 7_200_000,
    end: now() - 3_600_000,
    tz: "UTC",
    place: "Hall",
    about: "",
  });
  await put(HOST, hostSigner, "ev/review", event, { ok: true });
  const answer = { text: "Ready.", model: "writing", tokens: 10, cut: false };
  chat
    .mockResolvedValueOnce({
      ...answer,
      text: "",
      calls: [{ id: "inspect", type: "function", function: { name: "ls", arguments: "{}" } }],
    })
    .mockResolvedValue(answer);
  const parent = runner.start(HOST, { bot: "pol", ask: "Check files", plugins: ["archive", "post"] });
  await runner.drain();
  expect(vm.createdVms).toHaveLength(1);
  const { job } = runner.start(
    HOST,
    { bot: "pol", role: "editor", profile: "writing", ask: "Draft once ready", plugins: [] },
    {
      kind: "routine",
      eventPayload: {
        parentJob: parent.job,
        manual: true,
        waitingFor: { event, status: "missing_recording" },
        article: { language: "en", subtitleLanguages: [] },
      },
    },
  );
  await runner.drain();
  expect(store.getJob(job)).toMatchObject({ state: "queued", queuedRoutine: true });
  expect(vm.createdVms).toHaveLength(1);
  expect(vm.removedVms).toEqual([]);
});

type WriterReply = Partial<Awaited<ReturnType<AgentCompleter["chat"]>>>;
const article = "The article is unfinished and was not delivered.";
const pass = JSON.stringify({ verdict: "pass", issues: [] });
const revise = JSON.stringify({ verdict: "revise", issues: [{ block: 1, reason: "unsupported" }] });
const isNotice = (text: string) => text.startsWith("[Automated runtime notice");
const say = (text: string): WriterReply => ({ text });
let submissions = 0;
const submit = (text = "The speaker explained each choice with its own example."): WriterReply => ({
  text: "",
  calls: [
    {
      id: `submit_${++submissions}`,
      type: "function",
      function: {
        name: "pol_deliver_draft",
        arguments: JSON.stringify({
          kind: "post_article",
          title: "Reasons behind each choice",
          summary: "Examples from the workshop.",
          body: {
            workKind: "recap",
            lang: "en",
            lead: "The workshop starts from one example and explains the choice behind it.",
            blocks: [
              { kind: "paragraph", text },
              { kind: "image", asset: 1 },
            ],
          },
        }),
      },
    },
  ],
});

async function writersDesk(steps: (WriterReply | (() => Promise<WriterReply>))[], checks: string[] = []) {
  const workshop = await setupPrivateWorkshop();
  const { dir, HOST, CITY, hostSigner, put, event, opts, sandbox, provider, runner, chat, store } = workshop;
  const photo = (bytes: Uint8Array, type: string) =>
    put(HOST, hostSigner, "arc/file", "photo", {
      event,
      kind: "image",
      title: "Workshop photo",
      w: 64,
      h: 64,
      file: { ...writeRawBlob(dir, bytes), blob: blobRef(bytes, `image/${type}`), type: `image/${type}`, name: `photo.${type}` },
    });
  await photo(SAMPLE_PNG, "png");
  vi.spyOn(sandbox, "exec").mockImplementation(async (request) => {
    if (!request.code.includes("pol-media-prep")) throw new Error("Unexpected command");
    return { exitCode: 0, stderr: "", stdout: JSON.stringify({ source: "0", pages: [] }) };
  });
  const asked: string[] = [];
  chat.mockImplementation(async (req) => {
    const base = { model: "writing", tokens: 5, cut: false, text: "" };
    if (req.messages[0]?.content.includes("independently for factual support")) return { ...base, text: checks.shift() ?? pass };
    asked.push(req.messages.findLast((m) => m.role === "user")?.content ?? "");
    const step = steps.shift() ?? say(`Unscripted reply ${asked.length}.`);
    return { ...base, ...(typeof step === "function" ? await step() : step) };
  });
  const me = { asker: HOST, to: CITY };
  const replies = new Map<unknown, unknown>();
  let job = "";
  const settle = async () => {
    const follow = async () => {
      for await (const frame of provider.watch?.("view", { job }, me, new AbortController().signal) ?? []) {
        for (const view of [frame, await provider.call("view", { job }, me), await provider.call("entries", { job }, me)]) {
          for (const entry of asArray(view.entries) ?? []) {
            const { entryId, kind, text } = asObject(entry) ?? {};
            if (kind === "assistant") replies.set(entryId, text);
          }
        }
      }
    };
    const followed = follow();
    await runner.drain();
    await followed;
    return store.getJob(job);
  };
  return {
    ...workshop,
    asked,
    photo,
    replies: () => [...replies.values()],
    async start(more: { maxSteps?: number } = {}) {
      const first = await nextRecap(opts);
      if (!first) throw new Error("Missing workshop");
      job = runner.start(
        HOST,
        {
          bot: "pol",
          profile: "writing",
          ask: "Write one event article.",
          uses: ["blobs", "vision"],
          attachments: first.attachments,
          ...more,
        },
        { kind: "routine", eventPayload: { manual: true, article: { language: "en", subtitleLanguages: [] }, recap: first.source } },
      ).job;
      return settle();
    },
    async resume() {
      store.updateJob(job, { maxSteps: 40, updatedAt: Date.now() });
      const stop = store.getLastTerminal(job);
      runner.say(HOST, job, `/resume ${stop?.entryId ?? stop?.seq}`);
      return settle();
    },
    shown: async () =>
      (await provider.call("view", { job }, me)).entries
        .filter((entry) => entry.kind === "assistant" && typeof entry.text === "string" && entry.text.length > 0)
        .map((entry) => entry.text),
    kinds: async () =>
      (await provider.call("view", { job }, me)).entries.map((entry) =>
        entry.kind === "status" ? String(asObject(JSON.parse(entry.data ?? "{}"))?.state ?? "status") : entry.kind,
      ),
  };
}

test("an unfinished article goes back to the writer within the same request until it is delivered", async () => {
  const desk = await writersDesk([say("I have read the transcript."), submit(), say("The article is ready.")]);
  expect(await desk.start()).toMatchObject({ state: "done", deliverables: [{ kind: "post_article" }] });
  expect(desk.asked.map(isNotice)).toEqual([false, true, true]);
  expect(await desk.kinds()).not.toContain("stopped");
  expect(desk.replies()).toEqual(["The article is ready."]);
});

test("a writer that gives up on a rejected article corrects it and submits again", async () => {
  const desk = await writersDesk(
    [submit("Everyone changed their mind."), say("The check still objects."), submit(), say("The article is ready.")],
    [revise, pass],
  );
  expect(await desk.start()).toMatchObject({
    state: "done",
    text: "The article draft is ready for review.",
    deliverables: [{ kind: "post_article" }],
  });
  expect(await desk.shown()).toEqual(["The article is ready."]);
  expect(desk.replies()).toEqual(["The article is ready."]);
});

test("after three reminders the request ends with a plain reason and keeps the writer's own words", async () => {
  const desk = await writersDesk([1, 2, 3, 4].map((n) => say(`Attempt ${n}: the recording has no usable speech.`)));
  expect(await desk.start()).toMatchObject({ state: "stopped", stopReason: article, deliverables: [] });
  expect(desk.asked.map(isNotice)).toEqual([false, true, true, true]);
  expect(desk.asked.map((text) => text.includes("last round"))).toEqual([false, false, false, true]);
  expect(await desk.shown()).toEqual(["Attempt 4: the recording has no usable speech."]);
  expect(desk.replies()).toEqual(["Attempt 4: the recording has no usable speech."]);
});

test("resuming an unfinished article gives the writer three more rounds", async () => {
  const desk = await writersDesk([...[1, 2, 3, 4, 5, 6].map((n) => say(`Attempt ${n}.`)), submit(), say("The article is ready.")]);
  expect(await desk.start()).toMatchObject({ state: "stopped" });
  expect(await desk.resume()).toMatchObject({ state: "done", deliverables: [{ kind: "post_article" }] });
  expect(desk.asked.slice(4).map(isNotice)).toEqual([false, true, true, true]);
});

test("new event materials give the writer three fresh rounds", async () => {
  const desk = await writersDesk([
    ...[1, 2, 3].map((n) => say(`Attempt ${n}.`)),
    async () => {
      await desk.photo(GIF_1X1, "gif");
      return say("Attempt 4.");
    },
    say("Attempt 5."),
    submit(),
    say("The article is ready."),
  ]);
  expect(await desk.start()).toMatchObject({ state: "done", deliverables: [{ kind: "post_article" }] });
  expect(desk.asked.map(isNotice)).toEqual([false, true, true, true, false, true, true]);
  expect(desk.replies()).toEqual(["The article is ready."]);
});

test("an unfinished article that runs out of steps stays resumable instead of being called undeliverable", async () => {
  const desk = await writersDesk([say("Attempt 1."), say("Attempt 2."), submit(), say("The article is ready.")]);
  expect(await desk.start({ maxSteps: 2 })).toMatchObject({ state: "stopped", stopReason: "step limit reached" });
  expect(await desk.resume()).toMatchObject({ state: "done", deliverables: [{ kind: "post_article" }] });
});

test("the chat assistant hears why an article is unfinished and what the writer said", async () => {
  const call = (name: string, args: object): WriterReply => ({
    text: "",
    calls: [{ id: name, type: "function", function: { name, arguments: JSON.stringify(args) } }],
  });
  const desk = await writersDesk([]);
  const { HOST, event, runner, store, chat } = desk;
  const href = `/archive/e/${createHash("sha256").update(event).digest("hex")}`;
  const heard: string[] = [];
  const parentSteps = [
    call("tool_search", { query: "event_materials" }),
    call("event_materials", { event: href, draft: { brief: "Write a Recap.", language: "en" } }),
  ];
  chat.mockImplementation(async (req) => {
    const base = { model: "writing", tokens: 5, cut: false, text: "" };
    const all = req.messages.map((m) => m.content).join("\n");
    if (req.tools?.some((tool) => tool.function.name === "pol_deliver_draft") && all.includes("These drafts are for human review."))
      return { ...base, ...say("The recording stops after the greeting.") };
    if (all.includes(article)) heard.push(all);
    return { ...base, ...(parentSteps.shift() ?? say("I will tell you when it is ready.")) };
  });
  const parent = runner.start(HOST, {
    bot: "pol",
    ask: "Write an article about the workshop.",
    plugins: ["archive", "post"],
    uses: ["records", "blobs", "vision"],
  });
  await runner.drain();
  await runner.drain();
  const chatJob = store.getJob(parent.job);
  expect(chatJob && store.recapsForChat(chatJob)).toMatchObject([{ state: "stopped", reason: article }]);
  expect(heard).toHaveLength(1);
  expect(heard[0]).toContain("The recording stops after the greeting.");
});

test("replay and recap pause and resume independently for missing-material requests versus private Recap drafts", async () => {
  const { dir, storage, store, CITY, HOST, hostSigner, citySigner, put, is, now } = await setupSignedCity();
  let elapsed = 0;
  const config = Config({});
  const vm = createPiVm(join(dir, "editorial-split"));
  const sandbox = vm.sandbox();
  const attachments = new HostAttachmentStore(dir);
  const chat = vi.fn(async () => ({ text: "Ready.", model: "writing", tokens: 5, cut: false }));
  const service = agentProvider({
    city: CITY,
    config,
    storage,
    store,
    is,
    now: () => now() + elapsed,
    attachments,
    getSandbox: () => sandbox,
    getPublicGateUrl: vm.getPublicGateUrl,
    tools: new ToolRegistry(createBuiltinTools({ store, storage, attachments, getSandbox: () => sandbox, sandboxTimeoutMs: 5000 })),
    checkpoints: new LocalDiskCheckpointStore(dir),
    meter: memoryQuota(() => 10000).register(agentMeter(config)).meter,
    keys: new KeyState("mock"),
    completer: { provider: "Mock", model: "writing", chat },
  });
  vm.attach(service.gate);
  onTestFinished(() => service.runner.dispose());

  const main = "desk";
  const bot = { id: main, name: "Desk", icon: "book", prompt: "", removed: false, updatedAt: now() };
  store.rosters.save({ city: CITY, owner: HOST }, "", JSON.stringify({ bots: [bot], main, groups: {} }));
  store.saveMemory({
    city: CITY,
    owner: CITY,
    bot: "recap",
    topic: "Attribution",
    text: "Keep speaker roles concise.",
    now: now(),
  });

  const end = now() + 5;
  const missingEvent = `${HOST}~missing-talk`;
  const readyEvent = `${HOST}~ready-talk`;
  await put(HOST, hostSigner, "ev/event", "missing-talk", {
    title: "Missing Audio Talk",
    start: end - 900_000,
    end,
    tz: "UTC",
    place: "Hall",
    about: "",
  });
  await put(HOST, hostSigner, "ev/review", missingEvent, { ok: true });

  await put(HOST, hostSigner, "ev/event", "ready-talk", {
    title: "Ready Audio Talk",
    start: end - 900_000,
    end,
    tz: "UTC",
    place: "Hall",
    about: "",
  });
  await put(HOST, hostSigner, "ev/review", readyEvent, { ok: true });
  const tr = writeRawBlob(
    dir,
    transcriptBytes({
      segs: Array.from({ length: 12 }, (_, i) => ({ t: i * 1000, d: 1000, sp: "1", text: `Measured sample ${i}` })),
    }),
  );
  const audio = writeRawBlob(dir, SAMPLE_M4A);
  await put(CITY, citySigner, "tape/take", "take-ready-talk", {
    event: readyEvent,
    title: "Ready Audio Talk",
    start: end - 60_000,
    end,
    text: { file: tr.cid, size: tr.size },
    parts: [{ n: 0, file: audio.cid, mime: "audio/mp4", size: audio.size, dur: 60_000, t0: 0, lv: "5" }],
  });

  const revisions: Record<string, number> = { replay: 0, recap: 1, feed: 1 };
  service.runner.assignments.editor.manage(CITY, (agentId = "recap") => revisions[agentId] ?? 0);

  elapsed = 31 * 60_000;
  await service.routines.tick();

  const afterFirstTick = store.listJobsForOwner(CITY, HOST, 10, main);
  expect(afterFirstTick).toHaveLength(1);
  const draftJob = afterFirstTick[0];
  expect(draftJob?.ask).toContain("Keep speaker roles concise.");
  expect(JSON.parse(store.recapTrigger(draftJob?.id ?? "") ?? "null")).toMatchObject({
    eventTitle: "Ready Audio Talk",
    initiator: { agentId: "recap", city: CITY, revision: 1 },
  });

  revisions.replay = 2;
  revisions.recap = 0;
  await service.routines.tick();
  await vi.waitFor(() => {
    const jobs = store.listJobsForOwner(CITY, HOST, 10, main);
    expect(jobs).toHaveLength(2);
  });
  const missingJob = store.listJobsForOwner(CITY, HOST, 10, main).find((j) => j.id !== draftJob?.id);
  expect(missingJob).toBeDefined();
  expect(JSON.parse(store.recapTrigger(missingJob?.id ?? "") ?? "null")).toMatchObject({
    eventTitle: "Missing Audio Talk",
    initiator: { agentId: "replay", city: CITY, revision: 2 },
    waitingFor: { status: "missing_recording", event: missingEvent },
  });
});

test("legacy assigning-editor waiting jobs auto-resume into Recap drafts on material arrival while completed legacy Recaps and personal routines stay intact", async () => {
  const { dir, storage, store, CITY, HOST, hostSigner, citySigner, put, is, now } = await setupSignedCity();
  let elapsed = 0;
  const config = Config({});
  const vm = createPiVm(join(dir, "editorial-upgrade"));
  const sandbox = vm.sandbox();
  const attachments = new HostAttachmentStore(dir);
  const article = {
    workKind: "recap",
    lang: "zh-Hans",
    lead: "录音补齐后自动续写待审回顾稿。",
    blocks: [{ kind: "paragraph", text: "补齐的公开录音直接唤醒原等待任务并交付草稿。" }],
  };
  let deliveredCount = 0;
  const chat = vi.fn(async (req: AgentChatRequest) => {
    const base = { model: "writing", tokens: 5, cut: false };
    if (req.messages[0]?.content.includes("independently for factual support")) {
      return { ...base, text: JSON.stringify({ verdict: "pass", issues: [] }) };
    }
    if (deliveredCount === 0 && req.tools?.some((tool) => tool.function.name === "pol_deliver_draft")) {
      deliveredCount += 1;
      return {
        ...base,
        text: "",
        calls: [
          {
            id: "deliver-upgraded-recap",
            type: "function" as const,
            function: {
              name: "pol_deliver_draft",
              arguments: JSON.stringify({ kind: "post_article", title: "补齐录音回顾", summary: "待审摘要。", body: article }),
            },
          },
        ],
      };
    }
    return { ...base, text: "Draft delivered." };
  });

  const openService = () =>
    agentProvider({
      city: CITY,
      config,
      storage,
      store,
      is,
      now: () => now() + elapsed,
      attachments,
      getSandbox: () => sandbox,
      getPublicGateUrl: vm.getPublicGateUrl,
      tools: new ToolRegistry(createBuiltinTools({ store, storage, attachments, getSandbox: () => sandbox, sandboxTimeoutMs: 5000 })),
      checkpoints: new LocalDiskCheckpointStore(dir),
      meter: memoryQuota(() => 10000).register(agentMeter(config)).meter,
      keys: new KeyState("mock"),
      completer: { provider: "Mock", model: "writing", chat },
    });

  let service = openService();
  vm.attach(service.gate);
  onTestFinished(() => service.runner.dispose());

  const main = "desk";
  store.rosters.save(
    { city: CITY, owner: HOST },
    "",
    JSON.stringify({ bots: [{ id: main, name: "Desk", icon: "book", prompt: "", removed: false, updatedAt: now() }], main, groups: {} }),
  );

  const end = now() + 5;
  const waitingEvent = `${HOST}~legacy-wait`;
  const personalEvent = `${HOST}~personal-covered`;
  await put(HOST, hostSigner, "ev/event", "legacy-wait", {
    title: "Legacy Waiting Talk",
    start: end - 900_000,
    end,
    tz: "UTC",
    place: "Hall",
    about: "",
  });
  await put(HOST, hostSigner, "ev/review", waitingEvent, { ok: true });

  await put(HOST, hostSigner, "ev/event", "personal-covered", {
    title: "Personal Covered Talk",
    start: end - 900_000,
    end,
    tz: "UTC",
    place: "Hall",
    about: "",
  });
  await put(HOST, hostSigner, "ev/review", personalEvent, { ok: true });
  const slidePdf = writeRawBlob(dir, SAMPLE_SLIDES_PDF_4P);
  await put(HOST, hostSigner, "arc/deck", "deck-personal", {
    title: "Personal Slides",
    pages: 4,
    event: personalEvent,
    files: [{ cid: slidePdf.cid, type: "application/pdf", name: "slides.pdf", size: slidePdf.size }],
  });
  store.saveRoutine({
    id: "rt_personal_recap",
    city: CITY,
    owner: HOST,
    asker: HOST,
    bot: main,
    role: "editor",
    name: "Personal Recap",
    prompt: "Personal Covered",
    enabled: true,
    triggerKind: "schedule",
    schedule: "draft-event:60:zh-Hans:-:1",
    timezone: "UTC",
    plugins: ["archive", "post"],
    lastCursor: "0:init",
    now: now(),
  });

  service.runner.assignments.editor.manage(CITY, () => 1);
  elapsed = 31 * 60_000;
  const legacyWaitClientId = "city-recap-" + hashCommandInput({ city: CITY, event: waitingEvent, recording: "" });
  const legacyWaitStarted = service.runner.start(
    HOST,
    {
      id: legacyWaitClientId,
      owner: HOST,
      bot: main,
      continueBot: false,
      role: "editor",
      profile: "writing",
      plugins: [],
      uses: ["blobs", "vision"],
      ask: "Prepare a private event Recap for the host. Use only the supplied public materials. Do not publish.",
    },
    {
      kind: "routine",
      eventPayload: {
        manual: false,
        initiator: { agentId: "assigning-editor", city: CITY, revision: 1 },
        cityEditorial: true,
        triggerKind: "event",
        eventType: "tape/take",
        eventTitle: "Legacy Waiting Talk",
        name: "Add recording · Legacy Waiting Talk",
        article: { language: "zh-Hans" },
        waitingFor: { status: "missing_recording", event: waitingEvent },
      },
      incrementUnreadOnDone: true,
    },
  );
  await vi.waitFor(() => expect(store.getJob(legacyWaitStarted.job)?.error).toContain("Archive"));
  service.runner.dispose();

  const tr = writeRawBlob(
    dir,
    transcriptBytes({
      segs: Array.from({ length: 40 }, (_, i) => ({ t: i * 1000, d: 1000, sp: "1", text: `补齐录音内容第 ${i} 句` })),
    }),
  );
  const audio = writeRawBlob(dir, SAMPLE_M4A);
  await put(CITY, citySigner, "tape/take", "take-legacy-wait", {
    event: waitingEvent,
    title: "Legacy Waiting Talk",
    start: end - 60_000,
    end,
    text: { file: tr.cid, size: tr.size },
    parts: [{ n: 0, file: audio.cid, mime: "audio/mp4", size: audio.size, dur: 60_000, t0: 0, lv: "5" }],
  });
  await put(CITY, citySigner, "tape/take", "take-personal-covered", {
    event: personalEvent,
    title: "Personal Covered Talk",
    start: end - 60_000,
    end,
    text: { file: tr.cid, size: tr.size },
    parts: [{ n: 0, file: audio.cid, mime: "audio/mp4", size: audio.size, dur: 60_000, t0: 0, lv: "5" }],
  });

  elapsed += 65_000;
  service = openService();
  vm.attach(service.gate);

  const revisions: Record<string, number> = { replay: 1, recap: 0, feed: 1 };
  service.runner.assignments.editor.manage(CITY, (agentId = "recap") => revisions[agentId] ?? 0);
  await service.runner.drain();
  expect(store.getJob(legacyWaitStarted.job)?.state).toBe("queued");
  expect(chat).not.toHaveBeenCalled();

  revisions.recap = 2;
  elapsed += 65_000;
  await service.routines.tick();
  await service.runner.drain();

  const citySponsoredJobs = store.listJobsForOwner(CITY, HOST, 10, main).filter((j) => j.payer === CITY);
  expect(citySponsoredJobs.map((j) => j.id)).toEqual([legacyWaitStarted.job]);
  expect(store.getJob(legacyWaitStarted.job)?.state, store.getJob(legacyWaitStarted.job)?.error).toBe("done");
  expect(store.getJob(legacyWaitStarted.job)?.deliverables).toHaveLength(1);
  expect(JSON.parse(store.recapTrigger(legacyWaitStarted.job) ?? "null")).toMatchObject({
    initiator: { agentId: "recap", city: CITY, revision: 2 },
    recap: { event: waitingEvent, reviewOnly: true },
  });
  const view = await service.provider.call("view", { job: legacyWaitStarted.job }, { asker: HOST, to: CITY });
  expect(view.deliverables).toHaveLength(1);
});

test("Event pipeline clears stale waiting-material badge once complete materials arrive across Recap paused, Recap revoked, and Replay paused states", async () => {
  const { dir, storage, store, CITY, HOST, hostSigner, citySigner, put, is, now } = await setupSignedCity();
  let elapsed = 0;
  const config = Config({});
  const vm = createPiVm(join(dir, "editorial-progress-stale-wait"));
  const sandbox = vm.sandbox();
  const attachments = new HostAttachmentStore(dir);
  const chat = vi.fn(async () => ({ text: "Ready.", model: "writing", tokens: 5, cut: false }));
  const service = agentProvider({
    city: CITY,
    config,
    storage,
    store,
    is,
    now: () => now() + elapsed,
    attachments,
    getSandbox: () => sandbox,
    getPublicGateUrl: vm.getPublicGateUrl,
    tools: new ToolRegistry(createBuiltinTools({ store, storage, attachments, getSandbox: () => sandbox, sandboxTimeoutMs: 5000 })),
    checkpoints: new LocalDiskCheckpointStore(dir),
    meter: memoryQuota(() => 10000).register(agentMeter(config)).meter,
    keys: new KeyState("mock"),
    completer: { provider: "Mock", model: "writing", chat },
  });
  vm.attach(service.gate);
  onTestFinished(() => service.runner.dispose());

  const main = "desk";
  store.rosters.save(
    { city: CITY, owner: HOST },
    "",
    JSON.stringify({ bots: [{ id: main, name: "Desk", icon: "book", prompt: "", removed: false, updatedAt: now() }], main, groups: {} }),
  );

  const end = now() + 5;
  const event = `${HOST}~stale-wait-talk`;
  await put(HOST, hostSigner, "ev/event", "stale-wait-talk", {
    title: "Stale Wait Talk",
    start: end - 900_000,
    end,
    tz: "UTC",
    place: "Hall",
    about: "",
  });
  await put(HOST, hostSigner, "ev/review", event, { ok: true });

  const revisions: Record<string, number> = { replay: 1, recap: 1, feed: 1 };
  const editor = service.runner.assignments.editor;
  editor.manage(CITY, (agentId = "recap") => revisions[agentId] ?? 0);
  const readProgress = () =>
    editor.progress(CITY, HOST, now() + elapsed, () => [
      { event, title: "Stale Wait Talk", href: "/archive/e/stale", replay: "waiting", updatedAt: end },
    ]);

  elapsed = 31 * 60_000;
  await service.routines.tick();
  await vi.waitFor(() => {
    const job = store.listJobsForOwner(CITY, HOST, 10, main)[0];
    expect(job?.error).toContain("Archive");
  });
  expect(readProgress()[0]).toMatchObject({ event, assignment: "needs_recording", canOpen: true });

  revisions.recap = 0;
  const tr = writeRawBlob(
    dir,
    transcriptBytes({
      segs: Array.from({ length: 12 }, (_, i) => ({ t: i * 1000, d: 1000, sp: "1", text: `Uploaded segment ${i}` })),
    }),
  );
  const audio = writeRawBlob(dir, SAMPLE_M4A);
  await put(CITY, citySigner, "tape/take", "take-stale-wait", {
    event,
    title: "Stale Wait Talk",
    start: end - 60_000,
    end,
    text: { file: tr.cid, size: tr.size },
    parts: [{ n: 0, file: audio.cid, mime: "audio/mp4", size: audio.size, dur: 60_000, t0: 0, lv: "5" }],
  });

  await service.routines.tick();
  expect(readProgress()[0]).toMatchObject({ event, assignment: "paused", canOpen: false });

  revisions.recap = -1;
  expect(readProgress()[0]).toMatchObject({ event, assignment: "revoked", canOpen: false });

  revisions.replay = 0;
  revisions.recap = 2;
  expect(readProgress()[0]).toMatchObject({ event, assignment: "queued", canOpen: true });
});
