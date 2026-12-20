import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  ArchiveTranslations,
  DEFAULT_EDITION_LANGS,
  DeckArticles,
  DeckFlips,
  DeckMaterials,
  Marks,
  Materials,
  Reels,
  readTranscript,
  readTranslation,
  type TakePart,
  Takes,
} from "@pol/app-kit/kinds";
import { DEFAULT_MAX_BLOB_TOTAL_BYTES, DEFAULT_RECORDER_BLOB_TOTAL_BYTES } from "@pol/host";
import BlobsService from "@pol/host/blobs";
import CitiesService from "@pol/host/cities";
import DidService from "@pol/host/did";
import HttpService from "@pol/host/http";
import QuotaService from "@pol/host/quota";
import RecordsService from "@pol/host/records";
import { CityServiceHub, defaultCityRoutes, SvcFailure } from "@pol/svc-kit";
import {
  bodyCid,
  Cid,
  createGenesis,
  decode,
  operationCid,
  RAW,
  ROLE_TYPE,
  randomRotationSecret,
  randomSecretKey,
  recordCid,
  resolvePath,
  rotationKey,
  type Signer,
  secretKeySigner,
  signRecord,
  toHex,
  type ValueMap,
} from "@pol/zu";
import { Context, createVolatile, Service, updateVolatile } from "cordis";
import { afterEach, describe, expect, test, vi } from "vitest";
import { canPlayOggOpus, isOggOpusMime } from "../../../market/archive/src/client/lib/tape.ts";
import { openInZuPost } from "../../../market/archive/src/client/lib/zupost.ts";
import { buildCityPayload } from "../../../market/post/src/client/zupost-bridge.ts";
import type { PostSnapshot } from "../../../market/post/src/model.ts";
import {
  createDefaultVenueComposer,
  createDefaultVenuePlanner,
  createSonioxVenueTranscriber,
  makeSyntheticOpusPacket,
  muxOggOpus,
  parseOggOpusStream,
  type StartVenueDaemonOptions,
  startVenueDaemon,
  VENUE_PREROLL_SAMPLES,
  Config as VenueConfig,
  type VenueEngine,
  type VenueSpeechToken,
  VenueStore,
} from "../src/index.ts";

class InMemoryHttpService extends HttpService {
  override async *[Service.init](): AsyncGenerator<() => void, void, unknown> {
    yield () => {};
  }
}

interface TestActor {
  readonly did: string;
  readonly signer: Signer;
}

interface TestHarness {
  readonly dataDir: string;
  readonly root: Context;
  readonly cityDid: string;
  readonly coordinator: TestActor;
  readonly curator: TestActor;
  readonly resident: TestActor;
  readonly stranger: TestActor;
  readonly venueConfig: ReturnType<typeof VenueConfig>;
  readonly engine: VenueEngine;
  readonly transcriptions: number[];
  readonly storedBlobs: Array<{ readonly cid: string; readonly size: number }>;
  setNextTokens(tokens: readonly VenueSpeechToken[]): void;
  enqueueTokens(tokens: readonly VenueSpeechToken[]): void;
  deliverSigned(actor: TestActor, type: string, key: string, body: ValueMap, atMs?: number): Promise<string>;
  uploadRawBlob(bytes: Uint8Array): Promise<{ readonly cid: Cid; readonly outcome: string }>;
  readActiveCityRecord(type: string, key: string): { readonly by: string; readonly at: number; readonly body: ValueMap } | undefined;
  readHeldBlob(cidText: string): Promise<Uint8Array | undefined>;
  dispose(): Promise<void>;
}

const activeHarnesses: TestHarness[] = [];

afterEach(async () => {
  vi.unstubAllGlobals();
  while (activeHarnesses.length > 0) {
    const h = activeHarnesses.pop();
    if (h) await h.dispose();
  }
});

async function makeIdentity(directoryRoutes: Map<string, () => Response>): Promise<{
  readonly actor: TestActor;
  readonly secretHex: string;
  readonly rotSecretHex: string;
}> {
  const secret = randomSecretKey();
  const signer = secretKeySigner(secret);
  const rotSecret = randomRotationSecret("p256");
  const rot = rotationKey("p256", rotSecret);
  const gen = await createGenesis({
    rotation: rot,
    zuKeys: [signer.pub],
    services: {},
  });
  const log = [
    {
      did: gen.did,
      operation: gen.op,
      cid: operationCid(gen.op),
      nullified: false,
      createdAt: "2026-11-01T00:00:00.000Z",
    },
  ];
  directoryRoutes.set(
    `https://plc.venue.test/${encodeURIComponent(gen.did)}/log/audit`,
    () => new Response(JSON.stringify(log), { status: 200, headers: { "content-type": "application/json" } }),
  );
  directoryRoutes.set(
    `https://plc.venue.test/${gen.did}/log/audit`,
    () => new Response(JSON.stringify(log), { status: 200, headers: { "content-type": "application/json" } }),
  );
  return {
    actor: { did: gen.did, signer },
    secretHex: toHex(secret),
    rotSecretHex: toHex(rotSecret),
  };
}

async function createVenueHarness(opts?: {
  readonly provideBoard?: boolean;
  readonly onTranscribe?: () => void;
  readonly composer?: StartVenueDaemonOptions["composer"];
  readonly maxBlobTotalBytes?: number;
  readonly recorderBlobTotalBytes?: number;
  readonly holdBreakMs?: number;
  readonly photoDebounceMs?: number;
}): Promise<TestHarness> {
  const dataDir = mkdtempSync(join(tmpdir(), "pol-svc-venue-test-"));
  const directoryRoutes = new Map<string, () => Response>();

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const hit = directoryRoutes.get(String(input));
      return hit ? hit() : new Response("not found", { status: 404 });
    }),
  );

  const cityId = await makeIdentity(directoryRoutes);
  const coordId = await makeIdentity(directoryRoutes);
  const curatorId = await makeIdentity(directoryRoutes);
  const residentId = await makeIdentity(directoryRoutes);
  const strangerId = await makeIdentity(directoryRoutes);

  const cityKeyPath = join(dataDir, "city-keys.json");
  writeFileSync(
    cityKeyPath,
    JSON.stringify({
      did: cityId.actor.did,
      secret: cityId.secretHex,
      rotation: { curve: "p256", secret: cityId.rotSecretHex },
    }),
  );

  const root = new Context();
  await root.use(InMemoryHttpService, { port: 0, hostname: "127.0.0.1", origins: [] });
  await root.use(DidService, {
    data: dataDir,
    directory: "https://plc.venue.test",
    dev: false,
    ttlMs: 60_000,
    maxStaleMs: 86_400_000,
    maxStaleAuthMs: 86_400_000,
    timeoutMs: 5_000,
  });
  await root.use(RecordsService, {
    data: dataDir,
    maxOpenStores: 64,
    newPeopleBurst: 64,
    newPeoplePerHour: 64,
  });
  await root.use(BlobsService, {
    ...(opts?.maxBlobTotalBytes !== undefined ? { maxBlobTotalBytes: opts.maxBlobTotalBytes } : {}),
    ...(opts?.recorderBlobTotalBytes !== undefined ? { recorderBlobTotalBytes: opts.recorderBlobTotalBytes } : {}),
  });
  await root.use(CitiesService, {
    keyFile: cityKeyPath,
    create: false,
    admit: "open",
    name: "ZuChiangMai",
    appoint: [coordId.actor.did],
  });
  await root.use(QuotaService);
  await root.cities.settled();

  const storedBlobs: Array<{ readonly cid: string; readonly size: number }> = [];
  root.on("blobs/stored", (cid, size) => {
    storedBlobs.push({ cid: cid.toString(), size });
  });

  let monotonicOffset = 0;
  const nextStamp = (explicit?: number): number => {
    if (explicit !== undefined) return explicit;
    monotonicOffset += 1;
    return Math.trunc(root.records.storage.now()) - 30_000 + monotonicOffset;
  };

  const deliverSigned = async (actor: TestActor, type: string, key: string, body: ValueMap, atMs?: number): Promise<string> => {
    const storage = root.records.storage;
    const isRole = type === ROLE_TYPE;
    const latestRole = isRole ? root.cities.chain(cityId.actor.did).chain.at(-1) : undefined;
    const existing = storage.existing(actor.did)?.atPath(type, key) ?? [];
    const current = resolvePath(existing, storage.lookup).current;
    const prev = isRole ? (latestRole ? [latestRole.cid] : []) : current.map((r) => r.cid);
    const maxPrevAt = isRole
      ? latestRole
        ? Number(latestRole.header.at)
        : 0
      : existing.reduce((m, r) => Math.max(m, Number(r.header.at)), 0);
    const desiredAt = nextStamp(atMs);
    const at = Math.max(desiredAt, maxPrevAt + 1);
    const bCid = bodyCid(body);
    const signed = await signRecord(
      {
        by: actor.did,
        to: cityId.actor.did,
        type,
        key,
        at,
        ...(prev.length > 0 ? { prev } : {}),
        body: bCid,
      },
      actor.signer,
    );
    const stat = await root.records.deliver({
      recs: [signed],
      blocks: { [bCid.toString()]: body },
    });
    return stat[recordCid(signed).toString()] ?? "bad";
  };

  expect(
    await deliverSigned(coordId.actor, ROLE_TYPE, "join-coord", {
      who: coordId.actor.did,
      kind: "resident",
      ok: true,
    }),
  ).toBe("ok");
  await new Promise((r) => setTimeout(r, 25));
  await root.cities.settled();

  expect(
    await deliverSigned(residentId.actor, ROLE_TYPE, "join-resident", {
      who: residentId.actor.did,
      kind: "resident",
      ok: true,
    }),
  ).toBe("ok");
  expect(
    await deliverSigned(curatorId.actor, ROLE_TYPE, "join-curator", {
      who: curatorId.actor.did,
      kind: "resident",
      ok: true,
    }),
  ).toBe("ok");
  await new Promise((r) => setTimeout(r, 25));
  await root.cities.settled();

  expect(
    await deliverSigned(coordId.actor, ROLE_TYPE, "appoint-curator", {
      who: curatorId.actor.did,
      kind: "curator",
      ok: true,
    }),
  ).toBe("ok");
  await new Promise((r) => setTimeout(r, 25));
  await root.cities.settled();

  const transcriptions: number[] = [];
  const tokenQueue: Array<readonly VenueSpeechToken[]> = [];
  let fallbackTokens: readonly VenueSpeechToken[] = [];

  const venueConfig = VenueConfig({
    holdBreakMs: opts?.holdBreakMs ?? 25 * 60_000,
    photoDebounceMs: opts?.photoDebounceMs ?? 90_000,
  });

  const engine = startVenueDaemon(root, venueConfig, {
    provideBoard: opts?.provideBoard ?? false,
    ...(opts?.composer ? { composer: opts.composer } : {}),
    transcriber: {
      async transcribe(audioBytes) {
        parseOggOpusStream(audioBytes, true);
        transcriptions.push(audioBytes.length);
        opts?.onTranscribe?.();
        const queued = tokenQueue.shift();
        return queued ?? fallbackTokens;
      },
    },
  });

  const harness: TestHarness = {
    dataDir,
    root,
    cityDid: cityId.actor.did,
    coordinator: coordId.actor,
    curator: curatorId.actor,
    resident: residentId.actor,
    stranger: strangerId.actor,
    venueConfig,
    engine,
    storedBlobs,
    transcriptions,
    setNextTokens(tokens) {
      fallbackTokens = tokens;
    },
    enqueueTokens(tokens) {
      tokenQueue.push(tokens);
    },
    deliverSigned,
    async uploadRawBlob(bytes) {
      const cid = Cid.of(RAW, bytes);
      const stream = new Blob([bytes.slice()]).stream();
      const outcome = await root.records.putBlob(cid, stream, bytes.byteLength);
      return { cid, outcome };
    },
    readActiveCityRecord(type, key) {
      const storage = root.records.storage;
      const store = storage.existing(cityId.actor.did);
      if (!store) return undefined;
      const top = resolvePath(store.atPath(type, key), storage.lookup).refersTo;
      if (!top || top.header.body === null) return undefined;
      const bytes = store.getBody(top.header.body);
      const decoded = bytes ? decode(bytes) : undefined;
      if (!decoded || typeof decoded !== "object" || Array.isArray(decoded) || decoded instanceof Uint8Array || Cid.isCid(decoded)) {
        return undefined;
      }
      return {
        by: top.header.by,
        at: Number(top.header.at),
        body: decoded,
      };
    },
    async readHeldBlob(cidText) {
      const held = await root.records.openBlob(Cid.parse(cidText));
      if (!held) return undefined;
      try {
        return new Uint8Array(await held.file.readFile());
      } finally {
        await held.file.close();
      }
    },
    async dispose() {
      engine.dispose();
      await root.fiber.dispose();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };

  activeHarnesses.push(harness);
  return harness;
}

function makeOggPartBytes(
  packetCount: number,
  seed = 1,
  preSkip = 0,
): {
  readonly bytes: Uint8Array;
  readonly cid: Cid;
  readonly durMs: number;
} {
  const packets: Uint8Array[] = [];
  for (let i = 0; i < packetCount; i++) {
    packets.push(makeSyntheticOpusPacket((seed + i) & 0xff, 32));
  }
  const bytes = muxOggOpus({ packets, preSkip, serial: 0x1000 + seed });
  return {
    bytes,
    cid: Cid.of(RAW, bytes),
    durMs: Math.max(20, packetCount * 20 - Math.round((preSkip * 1000) / 48_000)),
  };
}

function makePartEntry(n: number, ogg: { readonly cid: Cid; readonly bytes: Uint8Array; readonly durMs: number }, t0: number): ValueMap {
  const blob: ValueMap = {
    $type: "blob",
    ref: ogg.cid,
    mime: "audio/ogg",
    size: ogg.bytes.byteLength,
  };
  return {
    n,
    file: ogg.cid.toString(),
    size: ogg.bytes.byteLength,
    t0,
    dur: ogg.durMs,
    mime: "audio/ogg",
    lv: "4567",
    blob,
  };
}

async function billedReel() {
  const h = await createVenueHarness();
  h.engine.dispose();
  const ai = h.root.quota.city.ai;
  if (!ai) throw new Error("Missing AI ledger");
  const part = makeOggPartBytes(60);
  const key = "recording";
  const start = Date.UTC(2026, 10, 21, 9, 0, 0);
  const ref = `${h.coordinator.did}~${key}`;
  const space = `${h.coordinator.did}~hall`;
  const jobs: Response[] = [];
  let uploads = 0;
  const transcriber = createSonioxVenueTranscriber({
    base: "https://soniox.test",
    model: "stt-async-v5",
    getKey: () => "test",
    waitMs: 500,
    pollMs: 10,
    microsPerSecond: 10,
    async fetcher(input, init) {
      if (init?.method === "DELETE") return Response.json({});
      if (String(input).endsWith("/v1/files")) {
        uploads++;
        return Response.json({ id: "file" });
      }
      const answer = jobs.shift();
      if (!answer) throw new Error("Interrupted");
      return answer;
    },
  });
  function startEngine(overrides: StartVenueDaemonOptions = {}) {
    return startVenueDaemon(h.root, h.venueConfig, { transcriber, ...overrides });
  }
  async function deliver() {
    expect(
      await h.deliverSigned(h.coordinator, Reels.type, key, {
        space,
        spaceName: "Hall",
        start,
        end: start + part.durMs,
        state: "sealed",
        mime: "audio/ogg",
        parts: [makePartEntry(0, part, 0)],
      }),
    ).toBe("ok");
    const storage = h.root.records.storage;
    const store = storage.existing(h.coordinator.did);
    const top = store && resolvePath(store.atPath(Reels.type, key), storage.lookup).refersTo;
    if (!top) throw new Error("Missing signed reel");
    return top.header;
  }
  function success(tokens: readonly { text: string; start_ms: number; end_ms: number }[] = []) {
    jobs.push(Response.json({ id: "paid" }), Response.json({ status: "completed", audio_duration_ms: 1200 }), Response.json({ tokens }));
  }
  return {
    h,
    ai,
    ref,
    jobs,
    space,
    start,
    startEngine,
    deliver,
    success,
    upload: () => h.uploadRawBlob(part.bytes),
    uploads: () => uploads,
  };
}

function routedVenue(h: TestHarness) {
  let calls = 0;
  const hub = new CityServiceHub({
    root: h.dataDir,
    city: h.cityDid,
    env: { DEEPSEEK_API_KEY: "test" },
    async fetcher(input) {
      if (!String(input).includes("chat/completions")) return Response.json({});
      return Response.json({
        id: `request-${++calls}`,
        choices: [{ message: { content: JSON.stringify({ segs: [{ t: 0, text: "Translated" }] }) } }],
        usage: { prompt_tokens: 8, completion_tokens: 4, cost_usd: 0.000012 },
      });
    },
  });
  hub.saveRoutes({ ...defaultCityRoutes(), ai: { main: { provider: "deepseek", model: "deepseek-flash" }, fallbacks: [] } });
  const overrides = { planner: createDefaultVenuePlanner(hub), composer: createDefaultVenueComposer(hub) };
  return { overrides, chatCalls: () => calls };
}

const longTalk = Array.from({ length: 601 }, (_, i) => ({
  t: i * 6_000,
  d: 5_000,
  sp: i === 600 ? "2" : "1",
  text:
    i === 600
      ? "What did the final ballot decide about the shared garden?"
      : `Point ${i} on the evidence for the garden proposal and the conditions for a successful vote by residents.`,
}));

describe("whole-session venue manuscripts", () => {
  test("alignment and both writing tasks see the final question, preserve the payer, and reuse paid work", async () => {
    const h = await createVenueHarness();
    const ledger = h.root.quota.city.ai;
    if (!ledger) throw new Error("Missing AI ledger");
    const work = { ledger, payer: h.cityDid, accounts: new Set([h.cityDid]), task: "talk", store: h.engine.store };
    const hub = new CityServiceHub({ root: h.dataDir, city: h.cityDid, env: { DEEPSEEK_API_KEY: "test" } });
    const chat = vi.spyOn(hub, "chat").mockImplementation(async (req) => {
      const answer =
        req.billing?.purpose === "align_slides"
          ? {
              flips: [
                { t: 0, page: 1 },
                { t: 3_000_000, page: 2 },
              ],
            }
          : req.billing?.purpose === "deck_article"
            ? { sections: [{ slide: 1, t: 0, paragraphs: [{ t: 0, text: "The proposal in pictures." }] }] }
            : { lead: "The vote", text: "# A full account\n\n[00:00] The garden proposal." };
      return { text: JSON.stringify(answer), cut: false, model: "model", provider: "test", tokens: 1 };
    });
    const composer = createDefaultVenueComposer(hub);
    const photos = [0, 3_000_000].map((at) => ({
      itemRef: `photo-${at}`,
      by: h.coordinator.did,
      at,
      title: "Garden",
      about: "",
      cid: "photo",
      mime: "image/jpeg",
      size: 1024,
      width: 1600,
      height: 900,
    }));
    const flips = await composer.alignSlides(photos, longTalk, 3_610_000, 0, work);
    const article = await composer.composeDeckArticle(photos, flips, longTalk, { work });
    const input = { title: "Garden", spaceName: "Hall", segs: longTalk, work };
    const note = await composer.composeLongNote(input);
    const calls = chat.mock.calls.map(([req]) => req);
    for (const purpose of ["align_slides", "deck_article", "summary"]) {
      const requests = calls.filter((req) => req.billing?.purpose === purpose);
      expect(requests.length).toBeGreaterThan(0);
      expect(requests.length).toBeLessThanOrEqual(4);
      expect(
        requests.every((req) => req.billing?.payer === h.cityDid && req.slot === (purpose === "align_slides" ? "fast" : "writing")),
      ).toBe(true);
      const prompts = requests.map((req) => req.messages.find((msg) => msg.role === "user")?.content ?? "");
      expect(prompts.every((prompt) => prompt.length <= 36_000)).toBe(true);
      const evidence = prompts.join("\n");
      expect(evidence.includes("Point 0 on")).toBe(true);
      expect(evidence.includes("the final ballot decide")).toBe(true);
      if (purpose !== "align_slides") expect(evidence.includes("Speaker 2")).toBe(true);
    }
    expect(article[0]?.paragraphs[0]?.text).toBe("The proposal in pictures.");
    expect(article.at(-1)?.slide).toBe(2);
    expect(article.at(-1)?.paragraphs.at(-1)?.text).toContain("the final ballot decide");
    expect(note.lead).toBe("The vote");
    expect(note.text).toContain("A full account");
    expect(note.text).not.toContain("proposal in pictures");
    expect(await composer.composeLongNote(input)).toEqual(note);
    expect(chat).toHaveBeenCalledTimes(calls.length);
  });

  test("a budget refusal stops further calls and retains edited prose alongside later source excerpts", async () => {
    const h = await createVenueHarness();
    const ledger = h.root.quota.city.ai;
    if (!ledger) throw new Error("Missing AI ledger");
    const work = { ledger, payer: h.cityDid, accounts: new Set([h.cityDid]), task: "limited", store: h.engine.store };
    const hub = new CityServiceHub({ root: h.dataDir, city: h.cityDid, env: { DEEPSEEK_API_KEY: "test" } });
    const chat = vi
      .spyOn(hub, "chat")
      .mockResolvedValueOnce({
        text: JSON.stringify({ lead: "Garden vote", text: "# The edited opening" }),
        cut: false,
        model: "model",
        provider: "test",
        tokens: 1,
      })
      .mockRejectedValue(new SvcFailure("full", "No more budget", { kind: "budget", scope: "city", status: "exhausted" }));
    const note = await createDefaultVenueComposer(hub).composeLongNote({ title: "Garden", spaceName: "Hall", segs: longTalk, work });
    expect(chat).toHaveBeenCalledTimes(2);
    expect(note.lead).toBe("Garden vote");
    expect(note.text.startsWith("# The edited opening")).toBe(true);
    expect(note.text.includes("Transcript excerpts")).toBe(true);
    expect(note.text.includes("[1:00:00] Speaker 2")).toBe(true);
    expect(note.text.length).toBeLessThanOrEqual(19_500);
  });

  test("the offline note fits the record with the opening, middle and attributed closing question intact", async () => {
    const note = await createDefaultVenueComposer().composeLongNote({ title: "Garden", spaceName: "Hall", segs: longTalk });
    expect(note.text.length).toBeLessThanOrEqual(19_500);
    expect(note.text.includes("Point 0 on")).toBe(true);
    expect(note.text.includes("Point 300 on")).toBe(true);
    expect(note.text.includes('[1:00:00] Speaker 2: "What did the final ballot decide')).toBe(true);
  });

  test("unsupported quoted words or clock references fall back to attributed source text", async () => {
    const h = await createVenueHarness();
    const ledger = h.root.quota.city.ai;
    if (!ledger) throw new Error("Missing AI ledger");
    const work = { ledger, payer: h.cityDid, accounts: new Set([h.cityDid]), task: "citations", store: h.engine.store };
    const hub = new CityServiceHub({ root: h.dataDir, city: h.cityDid, env: { DEEPSEEK_API_KEY: "test" } });
    const composer = createDefaultVenueComposer(hub);
    const chat = vi.spyOn(hub, "chat");
    for (const [i, text] of ['[00:00] Speaker 1: "A false quote."', "[22:15] A false time."].entries()) {
      chat.mockResolvedValueOnce({ text: JSON.stringify({ text }), cut: false, model: "model", provider: "test", tokens: 1 });
      const note = await composer.composeLongNote({ title: `Garden ${i}`, spaceName: "Hall", segs: longTalk.slice(0, 2), work });
      expect(note.text).not.toContain("A false");
      expect(note.text).toContain("Point 0 on");
    }
    expect(chat).toHaveBeenCalledTimes(2);
  });
});

describe("venue workflow billing", () => {
  test("an omitted transcription price follows the city, while explicit zero remains unknown", () => {
    expect(VenueConfig({}).microsPerSecond.get()).toBeUndefined();
    expect(VenueConfig({ microsPerSecond: 0 }).microsPerSecond.get()).toBe(0);
    expect(VenueConfig({ microsPerSecond: 36 }).microsPerSecond.get()).toBe(36);
  });

  test("a manual reel completed offline and a restarted break timer keep the original account", async () => {
    const { h, ai, startEngine, deliver, success, upload, uploads } = await billedReel();
    const header = await deliver();
    const first = startEngine();
    first.onRecordKept(header, { kind: "manual", asker: h.resident.did });
    await first.settled();
    first.dispose();
    await upload();
    success([{ text: "Let's take a short break.", start_ms: 0, end_ms: 1000 }]);
    const second = startEngine();
    await second.settled();
    expect(second.store.listAllWindows()[0]?.status).toBe("holding_break");
    second.dispose();
    const { overrides, chatCalls } = routedVenue(h);
    const third = startEngine(overrides);
    await third.flushTimers();
    expect(third.store.listAllWindows()[0]?.status).toBe("unlinked_draft");
    expect(uploads()).toBe(1);
    expect(chatCalls()).toBe(1);
    expect(
      ai
        .history(h.resident.did)
        .items.map((item) => item.purpose)
        .sort(),
    ).toEqual(["align_events", "transcribe"]);
    expect(ai.history(h.cityDid).items).toEqual([]);
  });

  test("legacy and foreign work never prevent a new recording in the same room from finishing", async () => {
    const { h, ai, space, start, ref, startEngine, deliver, success, upload, uploads } = await billedReel();
    const engine = startEngine();
    await deliver();
    await engine.settled();
    const previous = {
      byDid: h.coordinator.did,
      spaceRef: space,
      spaceName: "Hall",
      startMs: start - 60000,
      endMs: start - 30000,
      parts: [],
      blobsReady: false,
      updatedAtMs: start,
    };
    engine.store.upsertReel({
      ...previous,
      reelRef: "legacy",
      reelKey: "legacy",
      recordCid: "old",
      state: "sealed",
    });
    engine.store.upsertReel({
      ...previous,
      reelRef: "foreign",
      reelKey: "foreign",
      recordCid: "other",
      state: "recording",
      billingCity: h.stranger.did,
      payer: h.stranger.did,
    });
    success([{ text: "This session is over.", start_ms: 0, end_ms: 1000 }]);
    await upload();
    await engine.settled();
    expect(engine.store.listAllWindows()).toMatchObject([{ reelRefs: [ref], status: "unlinked_draft" }]);
    expect(uploads()).toBe(1);
    expect(ai.history(h.cityDid).items).toMatchObject([{ cost: 20 }]);
    expect(ai.history(h.stranger.did).items).toEqual([]);
    expect(engine.store.getReel("legacy")?.sttState).toBe("pending");
  });

  test("restart never resubmits a recording that was in flight during shutdown", async () => {
    const { ai, ref, startEngine, deliver, upload, uploads } = await billedReel();
    const first = startEngine();
    const header = await deliver();
    await first.settled();
    first.store.markReelSttState(ref, "running", Date.now());
    first.dispose();
    await upload();
    const second = startEngine();
    second.onRecordKept(header);
    await second.settled();
    expect(uploads()).toBe(0);
    expect(ai.totals().used).toBe(0);
  });

  test("the records subscription charges the city once after a delayed upload and a restart", async () => {
    const { h, ai, ref, startEngine, deliver, success, upload, uploads } = await billedReel();
    ai.configure({ by: h.cityDid, key: h.cityDid, amount: 60, revision: 0 });
    const first = startEngine();
    const header = await deliver();
    await first.settled();
    expect(first.store.getReel(ref)?.payer).toBe(h.cityDid);
    first.dispose();
    const second = startEngine();
    success();
    await upload();
    await second.settled();
    second.onRecordKept(header);
    await second.settled();
    expect(second.store.getReel(ref)?.sttState).toBe("done");
    expect(uploads()).toBe(1);
    expect(ai.history(h.cityDid).items).toMatchObject([{ service: "venue", purpose: "transcribe", cost: 20 }]);
    expect(ai.history(h.coordinator.did).items).toEqual([]);
  });

  test("an explicit requester owns a retry after restart even if a different person signed the audio", async () => {
    const { h, ai, ref, jobs, startEngine, deliver, success, upload, uploads } = await billedReel();
    const header = await deliver();
    const first = startEngine();
    first.onRecordKept(header, { kind: "manual", asker: h.resident.did });
    await first.settled();
    jobs.push(Response.json({}, { status: 429 }));
    await upload();
    await first.settled();
    expect(first.store.getReel(ref)?.sttState).toBe("failed");
    first.dispose();
    const second = startEngine();
    success();
    second.onRecordKept(header);
    await second.settled();
    expect(uploads()).toBe(2);
    const { items } = ai.history(h.resident.did);
    expect(items).toMatchObject([
      { state: "settled", reason: "retry", cost: 20 },
      { state: "void", cost: 0 },
    ]);
    expect(items[0]?.task).toBeTruthy();
    expect(items[0]?.task).toBe(items[1]?.task);
    expect(items[0]?.step).toBe(items[1]?.step);
    expect(ai.history(h.cityDid).items).toEqual([]);
    expect(ai.history(h.coordinator.did).items).toEqual([]);
  });

  test("manual processing keeps its payer through the draft and later calendar and photo work uses the city", async () => {
    const { h, ai, start, space, startEngine, deliver, success, upload } = await billedReel();
    const header = await deliver();
    const { overrides, chatCalls } = routedVenue(h);
    const first = startEngine(overrides);
    first.onRecordKept(header, { kind: "manual", asker: h.resident.did });
    await first.settled();
    success([{ text: "A discussion about public spaces.", start_ms: 0, end_ms: 1000 }]);
    await upload();
    await first.settled();
    await first.flushTimers();
    expect(first.store.listAllWindows()[0]?.status).toBe("unlinked_draft");
    const personal = ai.history(h.resident.did).items;
    expect(personal.map((item) => item.purpose).sort()).toEqual(["align_events", "judge_break", "transcribe"]);
    expect(new Set(personal.map((row) => row.task)).size).toBe(1);
    expect(ai.history(h.cityDid).items).toEqual([]);
    first.dispose();

    const second = startEngine(overrides);
    expect(
      await h.deliverSigned(h.coordinator, "ev/event", "public-spaces", {
        title: "Public spaces",
        about: "A discussion about public spaces.",
        start: start - 10 * 60_000,
        end: start + 50 * 60_000,
        place: "Hall",
        space,
      }),
    ).toBe("ok");
    await second.settled();
    expect(second.store.listAllWindows()[0]?.status).toBe("settled");
    const bytes = new Uint8Array(768).fill(0x8a);
    const cid = Cid.of(RAW, bytes);
    expect(
      await h.deliverSigned(h.curator, "arc/file", "photo", {
        kind: "image",
        title: "Photo",
        event: `${h.coordinator.did}~public-spaces`,
        w: 1200,
        h: 800,
        file: {
          cid: cid.toString(),
          type: "image/jpeg",
          size: bytes.byteLength,
          blob: { $type: "blob", ref: cid, mime: "image/jpeg", size: bytes.byteLength },
        },
      }),
    ).toBe("ok");
    await second.flushTimers();
    expect(
      ai
        .history(h.cityDid)
        .items.map((row) => row.purpose)
        .sort(),
    ).toEqual(["align_events", "align_slides", ...Array.from({ length: 13 }, () => "translate")]);
    expect(ai.history(h.resident.did).items).toEqual(personal);
    expect(ai.history(h.coordinator.did).items).toEqual([]);
    expect(ai.history(h.curator.did).items).toEqual([]);
    expect(chatCalls()).toBe(17);
    expect(ai.totals()).toEqual({ spent: 224, pending: 0, held: 0, used: 224 });
  });

  test("an interrupted accepted job is never resubmitted by replay or reassigned to a new requester", async () => {
    const { h, ai, ref, jobs, startEngine, deliver, upload, uploads } = await billedReel();
    const first = startEngine();
    const header = await deliver();
    jobs.push(Response.json({ id: "unresolved" }));
    await upload();
    await first.settled();
    first.dispose();
    const second = startEngine();
    second.onRecordKept(header, { kind: "manual", asker: h.resident.did });
    await second.settled();
    expect(second.store.getReel(ref)?.payer).toBe(h.cityDid);
    expect(uploads()).toBe(1);
    expect(ai.history(h.cityDid).items).toMatchObject([{ state: "pending", ceiling: 20 }]);
    expect(ai.history(h.resident.did).items).toEqual([]);
    expect(ai.totals()).toEqual({ spent: 0, pending: 20, held: 0, used: 20 });
  });

  test("a legacy recording without a payer survives replay without a new charge", async () => {
    const { h, ai, ref, startEngine, deliver, upload, uploads } = await billedReel();
    const first = startEngine();
    const header = await deliver();
    await first.settled();
    const stored = first.store.getReel(ref);
    if (!stored) throw new Error("Missing reel");
    first.dispose();
    const legacy = new DatabaseSync(join(h.dataDir, "venue.sqlite"));
    legacy.exec("UPDATE venue_reels SET payer_did = NULL, billing_city = NULL");
    legacy.close();
    const second = startEngine();
    second.onRecordKept(header);
    await second.settled();
    await upload();
    await second.settled();
    expect(second.store.getReel(ref)?.payer).toBeUndefined();
    expect(uploads()).toBe(0);
    expect(ai.totals().used).toBe(0);
  });
});

describe("@pol/svc-venue full-stack pipeline & self-healing verification", () => {
  test("1. enforces tape/reel records/check permission gate and 500 GiB recorderBlobTotalBytes quota + blobs/stored wakeup", async () => {
    const h = await createVenueHarness({
      maxBlobTotalBytes: 2_500,
      recorderBlobTotalBytes: 25_000,
    });

    const defaultBlobsCfg = BlobsService.Config({});
    expect(defaultBlobsCfg.maxBlobTotalBytes.get()).toBe(DEFAULT_MAX_BLOB_TOTAL_BYTES);
    expect(defaultBlobsCfg.recorderBlobTotalBytes.get()).toBe(DEFAULT_RECORDER_BLOB_TOTAL_BYTES);
    expect(DEFAULT_RECORDER_BLOB_TOTAL_BYTES).toBe(500 * 1024 * 1024 * 1024);

    const oggPart = makeOggPartBytes(50, 10);
    const spaceRef = `${h.coordinator.did}~main-hall`;
    const t0 = Date.UTC(2026, 10, 15, 14, 0, 0);

    const reelBody: ValueMap = {
      space: spaceRef,
      spaceName: "Main Hall",
      start: t0,
      end: t0 + oggPart.durMs,
      state: "sealed",
      mime: "audio/ogg",
      parts: [makePartEntry(0, oggPart, 0)],
    };
    expect(Reels.fits(reelBody)).toBe(true);

    expect(await h.deliverSigned(h.stranger, Reels.type, "reel-stranger", reelBody)).toBe("deny");
    expect(await h.deliverSigned(h.resident, Reels.type, "reel-resident-denied", reelBody)).toBe("deny");

    const wrongToCid = bodyCid(reelBody);
    const wrongToSigned = await signRecord(
      {
        by: h.coordinator.did,
        to: h.stranger.did,
        type: Reels.type,
        key: "reel-wrong-to",
        at: Math.trunc(h.root.records.storage.now()) - 5_000,
        body: wrongToCid,
      },
      h.coordinator.signer,
    );
    const wrongToStat = await h.root.records.deliver({
      recs: [wrongToSigned],
      blocks: { [wrongToCid.toString()]: reelBody },
    });
    expect(wrongToStat[recordCid(wrongToSigned).toString()]).toBe("deny");

    expect(await h.deliverSigned(h.curator, Reels.type, "reel-curator-ok", reelBody)).toBe("ok");

    updateVolatile(h.venueConfig.who, createVolatile("resident"));
    expect(await h.deliverSigned(h.resident, Reels.type, "reel-resident-ok", reelBody)).toBe("ok");
    updateVolatile(h.venueConfig.who, createVolatile("coordinator"));

    const bigResidentBytes = new Uint8Array(4_000).fill(0x41);
    const bigResidentCid = Cid.of(RAW, bigResidentBytes);
    expect(
      await h.deliverSigned(h.resident, "arc/file", "res-big-img", {
        kind: "image",
        title: "Oversized Resident Photo",
        file: {
          cid: bigResidentCid.toString(),
          type: "image/jpeg",
          size: bigResidentBytes.byteLength,
          blob: { $type: "blob", ref: bigResidentCid, mime: "image/jpeg", size: bigResidentBytes.byteLength },
        },
      }),
    ).toBe("ok");
    const resUpload = await h.uploadRawBlob(bigResidentBytes);
    expect(resUpload.outcome).toBe("full");

    const bigCoordBytes = new Uint8Array(8_000).fill(0x42);
    const bigCoordCid = Cid.of(RAW, bigCoordBytes);
    expect(
      await h.deliverSigned(h.coordinator, "arc/file", "coord-big-img", {
        kind: "image",
        title: "Coordinator High-Quota Blob",
        file: {
          cid: bigCoordCid.toString(),
          type: "image/jpeg",
          size: bigCoordBytes.byteLength,
          blob: { $type: "blob", ref: bigCoordCid, mime: "image/jpeg", size: bigCoordBytes.byteLength },
        },
      }),
    ).toBe("ok");
    const coordUpload = await h.uploadRawBlob(bigCoordBytes);
    expect(coordUpload.outcome).toBe("stored");
    expect(h.storedBlobs.some((b) => b.cid === bigCoordCid.toString() && b.size === 8_000)).toBe(true);
  });

  test.each(["polis", "link", "hidden source"])("never publishes a take, slide deck or prose for %s", async (scope) => {
    const h = await createVenueHarness();
    const space = `${h.coordinator.did}~hall`;
    const start = Date.UTC(2026, 9, 10);
    const title = "Shared kitchens and cooperative dining";
    const event = { title, about: title, space, place: "Hall", start, end: start + 60000 };
    expect(await h.deliverSigned(h.coordinator, "ev/event", "kitchen", scope === "hidden source" ? event : { ...event, scope })).toBe("ok");
    const part = makeOggPartBytes(60);
    h.enqueueTokens([{ text: title, startMs: 0, endMs: 1100 }]);
    expect(
      await h.deliverSigned(h.coordinator, Reels.type, "kitchen", {
        space,
        spaceName: "Hall",
        start,
        end: start + 1200,
        state: "sealed",
        mime: "audio/ogg",
        parts: [makePartEntry(0, part, 0)],
      }),
    ).toBe("ok");
    if (scope === "hidden source") {
      expect(await h.deliverSigned(h.coordinator, Marks.type, `${h.coordinator.did}~reel-kitchen`, { to: "mine" })).toBe("ok");
    }
    await h.uploadRawBlob(part.bytes);
    await h.engine.settled();
    expect(h.engine.store.listAllWindows()).toMatchObject([{ status: "unlinked_draft" }]);
    for (const type of [Takes.type, Materials.type, DeckMaterials.type, ArchiveTranslations.type]) {
      expect(h.root.records.storage.existing(h.cityDid)?.select({ type, to: h.cityDid })).toHaveLength(0);
    }
  });

  test.each([1, 3])("stops publishing if the event leaves the public calendar during translation %d", async (changeAt) => {
    const start = Date.UTC(2026, 9, 10);
    const title = "Shared kitchens and cooperative dining";
    const composer = createDefaultVenueComposer();
    const h = await createVenueHarness({ composer });
    const space = `${h.coordinator.did}~hall`;
    const event = { title, about: title, space, place: "Hall", start, end: start + 60000 };
    let calls = 0;
    const translate = vi.spyOn(composer, "translate").mockImplementation(async (segs) => {
      calls++;
      if (calls === changeAt) await h.deliverSigned(h.coordinator, "ev/event", "kitchen", { ...event, scope: "polis" });
      return segs.map(({ t, text }) => ({ t, text: `Translated ${text}`, of: text }));
    });
    expect(await h.deliverSigned(h.coordinator, "ev/event", "kitchen", event)).toBe("ok");
    const part = makeOggPartBytes(60);
    h.enqueueTokens([{ text: title, startMs: 0, endMs: 1100 }]);
    expect(
      await h.deliverSigned(h.coordinator, Reels.type, "kitchen", {
        space,
        spaceName: "Hall",
        start,
        end: start + 1200,
        state: "sealed",
        mime: "audio/ogg",
        parts: [makePartEntry(0, part, 0)],
      }),
    ).toBe("ok");
    await h.uploadRawBlob(part.bytes);
    await h.engine.settled();
    expect(translate).toHaveBeenCalledTimes(changeAt);
    expect(h.root.records.storage.existing(h.cityDid)?.select({ type: Takes.type, to: h.cityDid })).toHaveLength(changeAt === 1 ? 0 : 1);
    const editions = h.root.records.storage.existing(h.cityDid)?.select({ type: ArchiveTranslations.type, to: h.cityDid });
    expect(editions?.map(({ header }) => h.readActiveCityRecord(ArchiveTranslations.type, header.key)?.body?.lang)).toEqual(
      changeAt === 1 ? [] : ["zh-Hant"],
    );
  });

  test.each(["recovered", "held", "invalid audio"])("checks the cut before Archive writes a replay (%s)", async (result) => {
    const translate = vi.fn(async (segs: readonly { t: number; text: string }[], lang: string) =>
      segs.map(({ t, text }) => ({ t: t + 400, text: lang, of: text })),
    );
    const progress: string[] = [];
    const h = await createVenueHarness({
      composer: { ...createDefaultVenueComposer(), translate },
      provideBoard: true,
      onTranscribe: () => progress.push(h.root.venueBoard.editorial?.(0)[0]?.replay ?? ""),
    });
    const start = Date.now() - 120_000;
    const title = "Shared kitchens and cooperative dining";
    const space = `${h.coordinator.did}~hall`;
    const event = { title, about: title, space, place: "Hall", start, end: start + 60000 };
    expect(await h.deliverSigned(h.coordinator, "ev/event", "kitchen", event)).toBe("ok");
    const part = makeOggPartBytes(60);
    const invalid = result === "invalid audio";
    h.enqueueTokens([{ text: title, startMs: 0, endMs: invalid ? 1600 : 4500 }]);
    h.enqueueTokens([{ text: title, startMs: 0, endMs: result === "recovered" ? 1100 : 4500 }]);
    expect(
      await h.deliverSigned(h.coordinator, Reels.type, "kitchen", {
        space,
        spaceName: "Hall",
        start,
        end: start + 6000,
        state: "sealed",
        mime: "audio/ogg",
        parts: [makePartEntry(0, invalid ? { ...part, durMs: 1600 } : part, 0)],
      }),
    ).toBe("ok");
    await h.uploadRawBlob(part.bytes);
    await h.engine.settled();
    h.engine.onBlobStored(part.cid);
    await h.deliverSigned(h.coordinator, "ev/event", "kitchen", { ...event, about: "Updated" });
    await h.engine.settled();
    const win = h.engine.store.listAllWindows()[0];
    expect(progress).toEqual(invalid ? ["waiting"] : ["waiting", "processing"]);
    const read = () => h.root.venueBoard.editorial?.(start);
    expect(read()).toEqual([
      {
        event: `${h.coordinator.did}~kitchen`,
        title,
        replay: result === "recovered" ? "ready" : "quality_hold",
        href: result === "recovered" ? expect.stringMatching(/^\/archive\/b\//) : "",
        updatedAt: expect.any(Number),
      },
    ]);
    expect(h.transcriptions).toHaveLength(invalid ? 1 : 2);
    const record = h.readActiveCityRecord(Takes.type, win?.takeKey ?? "");
    if (result === "recovered") {
      expect(win?.status).toBe("settled");
      expect(win?.replayCheck).toBe("retranscribed");
      if (!Takes.fits(record?.body)) throw new Error("Missing repaired take");
      expect(record.body.translations).toBeUndefined();
      expect(translate).toHaveBeenCalled();
      const bytes = await h.readHeldBlob(record.body.text?.file ?? "");
      expect(bytes && readTranscript(bytes)?.segs[0]?.d).toBe(1100);
    } else {
      expect(win?.status).toBe("quality_hold");
      expect(win?.replayCheck).toBe(invalid ? "audio_parts" : "speech_timeline");
      expect(record).toBeUndefined();
      expect(translate).not.toHaveBeenCalled();
      expect(await h.deliverSigned(h.coordinator, Marks.type, `${h.coordinator.did}~reel-kitchen`, { to: "mine" })).toBe("ok");
      expect(read()).toMatchObject([{ replay: "waiting", href: "" }]);
    }
    expect(h.root.records.storage.existing(h.cityDid)?.select({ type: ArchiveTranslations.type, to: h.cityDid })).toHaveLength(0);
    expect(await h.readHeldBlob(part.cid.toString())).toEqual(part.bytes);
  });

  test("edits sound checks and post-session chatter from the audio, rebases speech and completes languages once", async () => {
    const translate = vi.fn(async (segs: readonly { t: number; text: string }[], code: string) =>
      segs.map(({ t, text }) => ({ t, text: `${code} ${text}`, of: text })),
    );
    const h = await createVenueHarness({ composer: { ...createDefaultVenueComposer(), translate } });
    const space = `${h.coordinator.did}~hall`;
    const start = Date.UTC(2026, 9, 11);
    const title = "Shared kitchens and cooperative dining";
    const event = { title, about: title, space, place: "Hall", start, end: start + 60000 };
    expect(await h.deliverSigned(h.coordinator, "ev/event", "kitchen", event)).toBe("ok");
    const part = makeOggPartBytes(900);
    h.enqueueTokens([
      { text: "Mic check, one two three.", startMs: 0, endMs: 1200 },
      { text: "Welcome to shared kitchens and cooperative dining.", startMs: 4000, endMs: 6000 },
      { text: "Why are shared kitchens important?", speaker: "2", startMs: 6200, endMs: 7300 },
      { text: "Thank you everyone, that concludes our session.", startMs: 8000, endMs: 10000 },
      { text: "Can we turn the projector off?", startMs: 16000, endMs: 17000 },
    ]);
    expect(
      await h.deliverSigned(h.coordinator, Reels.type, "kitchen", {
        space,
        spaceName: "Hall",
        start,
        end: start + 18000,
        state: "sealed",
        mime: "audio/ogg",
        parts: [makePartEntry(0, part, 0)],
      }),
    ).toBe("ok");
    await h.uploadRawBlob(part.bytes);
    await h.engine.settled();
    const win = h.engine.store.listAllWindows()[0];
    expect(win?.status).toBe("settled");
    const take = h.readActiveCityRecord(Takes.type, win?.takeKey ?? "");
    if (!Takes.fits(take?.body)) throw new Error("Missing edited recording");
    expect(take.body.start).toBe(start + 3700);
    expect(take.body.end).toBe(start + 10300);
    expect(take.body.parts?.[0]?.dur).toBe(6600);
    const clip = await h.readHeldBlob(take.body.parts?.[0]?.file ?? "");
    if (!clip) throw new Error("Missing edited audio");
    expect(parseOggOpusStream(clip, true).packets.length).toBeLessThan(340);
    expect(await h.readHeldBlob(part.cid.toString())).toEqual(part.bytes);
    const text = await h.readHeldBlob(take.body.text?.file ?? "");
    const lines = text && readTranscript(text)?.segs;
    expect(lines?.map((l) => l.t)).toEqual([300, 2500, 4300]);
    expect(lines?.[1]?.text).toMatch(/Why are shared kitchens/);
    expect(h.readActiveCityRecord(Materials.type, `venue-note-${win?.windowId}`)).toBeUndefined();
    h.engine.onBlobStored(part.cid);
    await h.engine.settled();
    expect(translate.mock.calls.map(([, code]) => code).sort()).toEqual(DEFAULT_EDITION_LANGS.filter((c) => c !== "zh-Hant").sort());
    expect(h.root.records.storage.existing(h.cityDid)?.select({ type: ArchiveTranslations.type, to: h.cityDid })).toHaveLength(
      DEFAULT_EDITION_LANGS.length - 2,
    );
  });

  test("repairs a missing minute on the public cut only once, even after the blob signal is repeated", async () => {
    const h = await createVenueHarness();
    const space = `${h.coordinator.did}~gathering`;
    const start = Date.UTC(2026, 9, 12);
    const title = "Community garden planting";
    expect(
      await h.deliverSigned(h.coordinator, "ev/event", "garden", { title, about: title, space, start, end: start + 90000, place: "Hall" }),
    ).toBe("ok");
    const part = makeOggPartBytes(3600);
    h.enqueueTokens([
      { text: title, startMs: 0, endMs: 4000 },
      { text: "Thank you everyone for joining community garden planting.", startMs: 69000, endMs: 71900 },
    ]);
    h.enqueueTokens([{ text: "Sow the peas.", startMs: 35000, endMs: 37000 }]);
    expect(
      await h.deliverSigned(h.coordinator, Reels.type, "garden", {
        space,
        spaceName: "Hall",
        start,
        end: start + part.durMs,
        state: "sealed",
        mime: "audio/ogg",
        parts: [makePartEntry(0, part, 0)],
      }),
    ).toBe("ok");
    await h.uploadRawBlob(part.bytes);
    await h.engine.settled();
    h.engine.onBlobStored(part.cid);
    await h.engine.settled();
    expect(h.transcriptions).toHaveLength(2);
    const win = h.engine.store.listAllWindows()[0];
    const rows = h.root.records.storage.existing(h.cityDid)?.select({ type: ArchiveTranslations.type, to: h.cityDid });
    expect(rows).toHaveLength(1);
    const body = h.readActiveCityRecord(ArchiveTranslations.type, rows?.[0]?.header.key ?? "")?.body;
    if (!ArchiveTranslations.fits(body)) throw new Error("Missing original speech patch");
    expect(body).toMatchObject({ lang: "", take: `${h.cityDid}~${win?.takeKey}` });
    const patch = await h.readHeldBlob(body.file);
    expect(patch && readTranslation(patch)?.segs).toEqual([{ t: 35000, text: "Sow the peas." }]);
  });

  test("2. matches an overrunning talk to its calendar event and emits one bilingual take without a duplicate manuscript", async () => {
    const h = await createVenueHarness({
      composer: {
        ...createDefaultVenueComposer(),
        translate: async (segs, lang) => segs.map((seg) => ({ t: seg.t, text: `${lang}: ${seg.text}`, of: seg.text })),
      },
    });
    const spaceRef = `${h.coordinator.did}~main-hall`;
    const schedStart = Date.UTC(2026, 10, 15, 14, 0, 0);
    const schedEnd = schedStart + 60_000;

    expect(
      await h.deliverSigned(h.coordinator, "ev/event", "ev-zk-gov", {
        title: "Zero-Knowledge City Governance",
        about: "Cryptographic voting, anonymous credentials, and decentralized city governance.",
        start: schedStart,
        end: schedEnd,
        place: "Main Hall",
        space: spaceRef,
      }),
    ).toBe("ok");
    const evRef = `${h.coordinator.did}~ev-zk-gov`;

    const actualStart = schedStart + 15 * 1000;
    const actualEnd = schedEnd + 40 * 1000;
    const part0 = makeOggPartBytes(2100, 1, 312);
    const part1 = makeOggPartBytes(2155, 2, 312 + VENUE_PREROLL_SAMPLES);

    h.enqueueTokens([
      {
        text: "Welcome to Zero-Knowledge City Governance and cryptographic voting.",
        startMs: 0,
        endMs: 12_000,
        speaker: "1",
        language: "en",
      },
      {
        text: "Anonymous credentials let residents verify membership privately.",
        startMs: 40 * 1000,
        endMs: 40 * 1000 + 15_000,
        speaker: "2",
        language: "en",
      },
      {
        text: "Thank you everyone for staying forty seconds past the scheduled end.",
        startMs: 84 * 1000,
        endMs: 85 * 1000,
        speaker: "1",
        language: "en",
      },
    ]);

    expect(
      await h.deliverSigned(h.coordinator, Reels.type, "reel-overrun", {
        space: spaceRef,
        spaceName: "Main Hall",
        start: actualStart,
        end: actualEnd,
        state: "sealed",
        mime: "audio/ogg",
        parts: [makePartEntry(0, part0, 0), makePartEntry(1, part1, part0.durMs)],
      }),
    ).toBe("ok");

    await h.engine.settled();
    expect(h.engine.store.getReel(`${h.coordinator.did}~reel-overrun`)?.blobsReady).toBe(false);

    expect((await h.uploadRawBlob(part0.bytes)).outcome).toBe("stored");
    expect((await h.uploadRawBlob(part1.bytes)).outcome).toBe("stored");
    await h.engine.settled();

    const windows = h.engine.store.listAllWindows();
    expect(windows).toHaveLength(1);
    const win = windows[0];
    expect(win?.status).toBe("settled");
    expect(win?.eventRef).toBe(evRef);
    expect(win?.takeKey).toBe(`venue-take-${win?.windowId}`);
    expect(win?.noteKey).toBe(`venue-note-${win?.windowId}`);

    const takeRec = h.readActiveCityRecord(Takes.type, win?.takeKey ?? "");
    expect(takeRec?.by).toBe(h.cityDid);
    expect(Takes.fits(takeRec?.body)).toBe(true);
    if (Takes.fits(takeRec?.body)) {
      expect(takeRec.body.event).toBe(evRef);
      expect(takeRec.body.title).toBe("Zero-Knowledge City Governance");
      const trBytes = await h.readHeldBlob(takeRec.body.text?.file ?? "");
      const parsedTr = trBytes ? readTranscript(trBytes) : undefined;
      expect(parsedTr?.segs.length).toBeGreaterThanOrEqual(3);
      expect(takeRec.body.translations?.map((t) => t.lang)).toEqual(["en", "zh-Hans"]);
      const zhBytes = await h.readHeldBlob(takeRec.body.translations?.[1]?.file ?? "");
      expect(zhBytes ? readTranslation(zhBytes)?.lang : "").toBe("zh-Hans");
    }

    const noteRec = h.readActiveCityRecord(Materials.type, win?.noteKey ?? "");
    expect(noteRec).toBeUndefined();
    expect(h.root.records.storage.existing(h.cityDid)?.select({ type: Materials.type, to: h.cityDid })).toHaveLength(0);
  });

  test("3. splits two back-to-back talks inside a single continuous reel into 2 events with zero-copy + packet-sliced .ogg parts", async () => {
    const h = await createVenueHarness();
    const spaceRef = `${h.coordinator.did}~auditorium`;
    const base = Date.UTC(2026, 10, 16, 14, 0, 0);

    expect(
      await h.deliverSigned(h.coordinator, "ev/event", "ev-talk-a", {
        title: "Formal Verification in Lean",
        about: "Interactive theorem proving, dependent types, and formal verification in Lean.",
        start: base,
        end: base + 1_000,
        place: "Auditorium",
        space: spaceRef,
      }),
    ).toBe("ok");
    expect(
      await h.deliverSigned(h.coordinator, "ev/event", "ev-talk-b", {
        title: "Longevity Biomarkers & Epigenetics",
        about: "Biological aging clocks, methylation biomarkers, and clinical epigenetics trials.",
        start: base + 1_000,
        end: base + 3_000,
        place: "Auditorium",
        space: spaceRef,
      }),
    ).toBe("ok");

    const evARef = `${h.coordinator.did}~ev-talk-a`;
    const evBRef = `${h.coordinator.did}~ev-talk-b`;

    const p0 = makeOggPartBytes(50, 21, 0);
    const p1 = makeOggPartBytes(50, 71, 0);
    const p2 = makeOggPartBytes(50, 121, 0);

    h.enqueueTokens([
      {
        text: "Interactive theorem proving and dependent types make formal verification in Lean practical.",
        startMs: 100,
        endMs: 700,
        speaker: "1",
      },
      {
        text: "Thank you everyone for attending Formal Verification in Lean.",
        startMs: 900,
        endMs: 1_380,
        speaker: "1",
      },
      {
        text: "Welcome to Longevity Biomarkers and clinical epigenetics trials on biological aging clocks.",
        startMs: 1_400,
        endMs: 2_100,
        speaker: "2",
      },
      {
        text: "Methylation biomarkers give reproducible longevity measurements. Thank you everyone!",
        startMs: 2_200,
        endMs: 2_900,
        speaker: "2",
      },
    ]);

    expect(
      await h.deliverSigned(h.coordinator, Reels.type, "reel-back-to-back", {
        space: spaceRef,
        spaceName: "Auditorium",
        start: base,
        end: base + 3_000,
        state: "sealed",
        mime: "audio/ogg",
        parts: [makePartEntry(0, p0, 0), makePartEntry(1, p1, 1_000), makePartEntry(2, p2, 2_000)],
      }),
    ).toBe("ok");
    await h.uploadRawBlob(p0.bytes);
    await h.uploadRawBlob(p1.bytes);
    await h.uploadRawBlob(p2.bytes);
    await h.engine.settled();

    const windows = h.engine.store.listAllWindows();
    expect(windows).toHaveLength(2);
    expect(windows[0]?.eventRef).toBe(evARef);
    expect(windows[1]?.eventRef).toBe(evBRef);
    expect(windows[0]?.status).toBe("settled");
    expect(windows[1]?.status).toBe("settled");

    const takeA = h.readActiveCityRecord(Takes.type, windows[0]?.takeKey ?? "");
    const takeB = h.readActiveCityRecord(Takes.type, windows[1]?.takeKey ?? "");
    expect(Takes.fits(takeA?.body)).toBe(true);
    expect(Takes.fits(takeB?.body)).toBe(true);
    if (Takes.fits(takeA?.body) && Takes.fits(takeB?.body)) {
      const partsA: readonly TakePart[] = takeA.body.parts ?? [];
      const partsB: readonly TakePart[] = takeB.body.parts ?? [];
      expect(partsA[0]?.file).toBe(p0.cid.toString());
      expect(partsA[1]?.file).not.toBe(p1.cid.toString());
      expect(partsB[0]?.file).not.toBe(p1.cid.toString());
      expect(partsB[partsB.length - 1]?.file).toBe(p2.cid.toString());

      const slicedHeadB = await h.readHeldBlob(partsB[0]?.file ?? "");
      expect(slicedHeadB).toBeDefined();
      const parsedHeadB = parseOggOpusStream(slicedHeadB ?? new Uint8Array(), true);
      expect(parsedHeadB.head.preSkip).toBe(VENUE_PREROLL_SAMPLES);
    }
  });

  test("4. holds mid-workshop 20-min coffee break into a single merged take, and guards human edits on late resume (Loop B)", async () => {
    const h = await createVenueHarness({ holdBreakMs: 25 * 60_000 });
    const spaceRef = `${h.coordinator.did}~workshop-room`;
    const tStart = Date.UTC(2026, 10, 17, 10, 0, 0);

    expect(
      await h.deliverSigned(h.coordinator, "ev/event", "ev-workshop", {
        title: "Local-First Distributed Systems Workshop",
        about: "CRDT synchronization, offline storage, and local-first distributed systems.",
        start: tStart,
        end: tStart + 3 * 3_600_000,
        place: "Workshop Room",
        space: spaceRef,
      }),
    ).toBe("ok");
    const evRef = `${h.coordinator.did}~ev-workshop`;

    const pA = makeOggPartBytes(60, 31, 0);
    h.enqueueTokens([
      {
        text: "Part one covers CRDT synchronization and local-first distributed systems.",
        startMs: 0,
        endMs: 600,
        speaker: "1",
      },
      {
        text: "Let us take a 20-minute coffee break and resume after intermission.",
        startMs: 700,
        endMs: 1_100,
        speaker: "1",
      },
    ]);

    expect(
      await h.deliverSigned(h.coordinator, Reels.type, "reel-ws-1", {
        space: spaceRef,
        spaceName: "Workshop Room",
        start: tStart,
        end: tStart + 40 * 60_000,
        state: "sealed",
        mime: "audio/ogg",
        parts: [makePartEntry(0, pA, 0)],
      }),
    ).toBe("ok");
    await h.uploadRawBlob(pA.bytes);
    await h.engine.settled();

    const holding = h.engine.store.listAllWindows();
    expect(holding).toHaveLength(1);
    expect(holding[0]?.status).toBe("holding_break");
    expect(holding[0]?.takeKey).toBeUndefined();

    const pB = makeOggPartBytes(60, 32, 0);
    const tAfterBreak = tStart + 60 * 60_000;
    h.enqueueTokens([
      {
        text: "Welcome back from coffee break to offline storage and CRDT benchmarks.",
        startMs: 0,
        endMs: 600,
        speaker: "1",
      },
      {
        text: "Thank you everyone, that concludes our distributed systems workshop.",
        startMs: 700,
        endMs: 1_100,
        speaker: "1",
      },
    ]);

    expect(
      await h.deliverSigned(h.coordinator, Reels.type, "reel-ws-2", {
        space: spaceRef,
        spaceName: "Workshop Room",
        start: tAfterBreak,
        end: tAfterBreak + 45 * 60_000,
        state: "sealed",
        mime: "audio/ogg",
        parts: [makePartEntry(0, pB, 0)],
      }),
    ).toBe("ok");
    await h.uploadRawBlob(pB.bytes);
    await h.engine.settled();

    const mergedWindows = h.engine.store.listAllWindows();
    expect(mergedWindows).toHaveLength(1);
    const mergedWin = mergedWindows[0];
    expect(mergedWin?.status).toBe("settled");
    expect(mergedWin?.eventRef).toBe(evRef);
    expect(mergedWin?.reelRefs).toEqual([`${h.coordinator.did}~reel-ws-1`, `${h.coordinator.did}~reel-ws-2`]);
    const originalNoteKey = mergedWin?.noteKey ?? "";
    const originalTakeKey = mergedWin?.takeKey ?? "";
    const firstCut = h.readActiveCityRecord(Takes.type, originalTakeKey);
    if (!Takes.fits(firstCut?.body)) throw new Error("Missing merged take");
    const captionBytes = await h.readHeldBlob(firstCut.body.text?.file ?? "");
    expect(captionBytes && readTranscript(captionBytes)?.segs.find((line) => line.text.includes("Welcome back"))?.t).toBe(pA.durMs);

    const pC = makeOggPartBytes(50, 33, 0);
    const tLateUnedited = tAfterBreak + 80 * 60_000;
    h.enqueueTokens([
      {
        text: "Bonus Q&A on local-first distributed systems and CRDT synchronization.",
        startMs: 0,
        endMs: 800,
        speaker: "2",
      },
      {
        text: "Thank you everyone!",
        startMs: 820,
        endMs: 980,
        speaker: "1",
      },
    ]);
    expect(
      await h.deliverSigned(h.coordinator, Reels.type, "reel-ws-3", {
        space: spaceRef,
        spaceName: "Workshop Room",
        start: tLateUnedited,
        end: tLateUnedited + 15 * 60_000,
        state: "sealed",
        mime: "audio/ogg",
        parts: [makePartEntry(0, pC, 0)],
      }),
    ).toBe("ok");
    await h.uploadRawBlob(pC.bytes);
    await h.engine.settled();

    const afterUneditedResume = h.engine.store.listAllWindows();
    expect(afterUneditedResume).toHaveLength(1);
    expect(afterUneditedResume[0]?.noteKey).toBe(originalNoteKey);
    expect(afterUneditedResume[0]?.takeKey).toBe(originalTakeKey);
    expect(afterUneditedResume[0]?.reelRefs).toHaveLength(3);

    const noteRef = `${h.cityDid}~${originalNoteKey}`;
    expect(
      await h.root.cities.put(Materials.type, originalNoteKey, {
        kind: "text",
        title: "Legacy transcript",
        text: "Previously published minutes",
        event: evRef,
      }),
    ).toBe("ok");
    expect(
      await h.deliverSigned(h.coordinator, "arc/edit", noteRef, {
        title: "Curator Polished Workshop Manuscript",
        body: "Hand-edited summary that must never be overwritten.",
      }),
    ).toBe("ok");

    const noteBeforePart2 = h.readActiveCityRecord(Materials.type, originalNoteKey);

    const pD = makeOggPartBytes(50, 34, 0);
    const tLateAfterHumanEdit = tLateUnedited + 35 * 60_000;
    h.enqueueTokens([
      {
        text: "Evening Birds-of-a-Feather continuation on CRDT synchronization and offline storage.",
        startMs: 0,
        endMs: 900,
        speaker: "1",
      },
    ]);
    expect(
      await h.deliverSigned(h.coordinator, Reels.type, "reel-ws-4", {
        space: spaceRef,
        spaceName: "Workshop Room",
        start: tLateAfterHumanEdit,
        end: tLateAfterHumanEdit + 20 * 60_000,
        state: "sealed",
        mime: "audio/ogg",
        parts: [makePartEntry(0, pD, 0)],
      }),
    ).toBe("ok");
    await h.uploadRawBlob(pD.bytes);
    await h.engine.settled();

    const finalWindows = h.engine.store.listAllWindows();
    expect(finalWindows).toHaveLength(2);
    expect(finalWindows[0]?.windowId).toBe(mergedWin?.windowId);
    expect(finalWindows[1]?.partIndex).toBe(2);
    expect(finalWindows[1]?.title).toContain("(Part 2)");
    expect(finalWindows[1]?.noteKey).not.toBe(originalNoteKey);

    const noteAfterPart2 = h.readActiveCityRecord(Materials.type, originalNoteKey);
    expect(noteAfterPart2?.at).toBe(noteBeforePart2?.at);
  });

  test("5. holds the unscheduled talk back from public records, auto-claims on retroactive ev/event (Loop A), and builds arc/deck on late photos (Loop C)", async () => {
    const composer = createDefaultVenueComposer();
    const h = await createVenueHarness({ photoDebounceMs: 30, composer });
    const spaceRef = `${h.coordinator.did}~garden-tent`;
    const tTalk = Date.UTC(2026, 10, 18, 16, 0, 0);
    const p0 = makeOggPartBytes(55, 51, 0);

    h.enqueueTokens([
      {
        text: "Spontaneous fireside conversation on Pop-up City Architecture and public commons.",
        startMs: 0,
        endMs: 550,
        speaker: "1",
      },
      {
        text: "Thank you all for joining this pop-up city architecture discussion.",
        startMs: 600,
        endMs: 1_050,
        speaker: "2",
      },
    ]);

    expect(
      await h.deliverSigned(h.coordinator, Reels.type, "reel-unscheduled", {
        space: spaceRef,
        spaceName: "Garden Tent",
        start: tTalk,
        end: tTalk + 35 * 60_000,
        state: "sealed",
        mime: "audio/ogg",
        parts: [makePartEntry(0, p0, 0)],
      }),
    ).toBe("ok");
    await h.uploadRawBlob(p0.bytes);
    await h.engine.settled();

    const unlinkedList = h.engine.store.listAllWindows();
    expect(unlinkedList).toHaveLength(1);
    const win0 = unlinkedList[0];
    expect(win0?.status).toBe("unlinked_draft");
    expect(win0?.eventRef).toBeUndefined();
    expect(win0?.title.startsWith("[Garden Tent]")).toBe(true);
    expect(win0?.deckKey).toBeUndefined();

    const initialTakeKey = win0?.takeKey ?? "";
    const initialNoteKey = win0?.noteKey ?? "";
    expect(h.readActiveCityRecord(Materials.type, initialNoteKey)).toBeUndefined();
    expect(h.readActiveCityRecord(Takes.type, initialTakeKey)).toBeUndefined();
    expect(h.root.records.storage.existing(h.cityDid)?.select({ type: Materials.type, to: h.cityDid })).toHaveLength(0);

    expect(
      await h.deliverSigned(h.coordinator, "ev/event", "ev-retro-fireside", {
        title: "Pop-up City Architecture Fireside",
        about: "Spontaneous conversation on pop-up city architecture and public commons.",
        start: tTalk - 10 * 60_000,
        end: tTalk + 50 * 60_000,
        place: "Garden Tent",
        space: spaceRef,
      }),
    ).toBe("ok");
    await h.engine.settled();

    const evRef = `${h.coordinator.did}~ev-retro-fireside`;
    const claimedWin = h.engine.store.getWindow(win0?.windowId ?? "");
    expect(claimedWin?.status).toBe("settled");
    expect(claimedWin?.eventRef).toBe(evRef);
    expect(claimedWin?.takeKey).toBe(initialTakeKey);
    expect(claimedWin?.noteKey).toBe(initialNoteKey);

    const claimedTake = h.readActiveCityRecord(Takes.type, initialTakeKey);
    expect(Takes.fits(claimedTake?.body) && claimedTake.body.event).toBe(evRef);
    expect(h.readActiveCityRecord(Materials.type, initialNoteKey)).toBeUndefined();

    const imgBytes1 = new Uint8Array(512).fill(0x89);
    const imgBytes1Burst = new Uint8Array(1024).fill(0x8a);
    const imgBytes2 = new Uint8Array(768).fill(0x8b);
    const cid1 = Cid.of(RAW, imgBytes1);
    const cid1Burst = Cid.of(RAW, imgBytes1Burst);
    const cid2 = Cid.of(RAW, imgBytes2);

    const baseStamp = Math.trunc(h.root.records.storage.now()) - 10_000;
    expect(
      await h.deliverSigned(
        h.resident,
        "arc/file",
        "photo-1-low",
        {
          kind: "image",
          title: "Stage Shot 1",
          event: evRef,
          w: 1200,
          h: 800,
          file: {
            cid: cid1.toString(),
            type: "image/jpeg",
            size: imgBytes1.byteLength,
            blob: { $type: "blob", ref: cid1, mime: "image/jpeg", size: imgBytes1.byteLength },
          },
        },
        baseStamp,
      ),
    ).toBe("ok");
    expect(
      await h.deliverSigned(
        h.resident,
        "arc/file",
        "photo-1-burst-hi",
        {
          kind: "image",
          title: "Stage Shot 1 Sharp",
          event: evRef,
          w: 1800,
          h: 1200,
          file: {
            cid: cid1Burst.toString(),
            type: "image/jpeg",
            size: imgBytes1Burst.byteLength,
            blob: { $type: "blob", ref: cid1Burst, mime: "image/jpeg", size: imgBytes1Burst.byteLength },
          },
        },
        baseStamp + 1_500,
      ),
    ).toBe("ok");
    expect(
      await h.deliverSigned(
        h.resident,
        "arc/file",
        "photo-2",
        {
          kind: "image",
          title: "Whiteboard Diagram",
          event: evRef,
          w: 1600,
          h: 900,
          file: {
            cid: cid2.toString(),
            type: "image/jpeg",
            size: imgBytes2.byteLength,
            blob: { $type: "blob", ref: cid2, mime: "image/jpeg", size: imgBytes2.byteLength },
          },
        },
        baseStamp + 10_000,
      ),
    ).toBe("ok");

    await h.uploadRawBlob(imgBytes1);
    await h.uploadRawBlob(imgBytes1Burst);
    await h.uploadRawBlob(imgBytes2);
    await h.engine.flushTimers();

    const withPhotosWin = h.engine.store.getWindow(win0?.windowId ?? "");
    const expectedDeckKey = `venue-deck-${win0?.windowId}`;
    expect(withPhotosWin?.deckKey).toBe(expectedDeckKey);
    expect(withPhotosWin?.photoCids).toEqual([cid1Burst.toString(), cid2.toString()]);

    const deckRec = h.readActiveCityRecord(DeckMaterials.type, expectedDeckKey);
    expect(DeckMaterials.fits(deckRec?.body)).toBe(true);
    if (DeckMaterials.fits(deckRec?.body)) {
      expect(deckRec.body.pages).toBe(2);
      expect(deckRec.body.event).toBe(evRef);
      expect(deckRec.body.take).toBe(`${h.cityDid}~${initialTakeKey}`);
      expect(deckRec.body.files.map((f) => f.cid)).toEqual([cid1Burst.toString(), cid2.toString()]);
    }

    const deckRef = `${h.cityDid}~${expectedDeckKey}`;
    const flipRec = h.readActiveCityRecord(DeckFlips.type, deckRef);
    expect(DeckFlips.fits(flipRec?.body)).toBe(true);
    if (DeckFlips.fits(flipRec?.body)) {
      expect(flipRec.body.flips).toHaveLength(2);
      expect(flipRec.body.src).toBe("auto");
    }

    const cityStore = h.root.records.storage.existing(h.cityDid);
    const articleHeaders = cityStore?.select({ type: DeckArticles.type, to: h.cityDid }) ?? [];
    expect(articleHeaders).toHaveLength(0);

    let editStatus = "";
    const align = vi.spyOn(composer, "alignSlides").mockImplementationOnce(async () => {
      editStatus = await h.deliverSigned(h.coordinator, "arc/edit", deckRef, { title: "Reviewed illustrated article", body: "Final copy" });
      return [{ t: 0, page: 1 }];
    });
    const bytes = new Uint8Array(600).fill(0x8c);
    const { cid } = await h.uploadRawBlob(bytes);
    expect(
      await h.deliverSigned(
        h.resident,
        "arc/file",
        "photo-late",
        {
          kind: "image",
          title: "Final discussion",
          event: evRef,
          w: 1200,
          h: 800,
          file: {
            cid: cid.toString(),
            type: "image/jpeg",
            size: bytes.length,
            blob: { $type: "blob", ref: cid, mime: "image/jpeg", size: bytes.length },
          },
        },
        baseStamp + 5_000,
      ),
    ).toBe("ok");
    await h.engine.flushTimers();
    expect(align).toHaveBeenCalledTimes(1);
    expect(editStatus).toBe("ok");
    expect(h.readActiveCityRecord(DeckMaterials.type, expectedDeckKey)).toEqual(deckRec);
    expect(h.engine.store.getWindow(win0?.windowId ?? "")?.photoCids).toEqual(withPhotosWin?.photoCids);
  });

  test("6. suppresses duplicate backup-mic reel (> 50% overlap and > 0.80 trigram similarity) in the same space", async () => {
    const h = await createVenueHarness();
    const spaceRef = `${h.coordinator.did}~main-hall`;
    const t0 = Date.UTC(2026, 10, 19, 9, 0, 0);

    expect(
      await h.deliverSigned(h.coordinator, "ev/event", "ev-keynote", {
        title: "Opening Keynote: Plurality & Digital Democracy",
        about: "Opening keynote on plurality, quadratic funding, and digital democracy.",
        start: t0,
        end: t0 + 3_600_000,
        place: "Main Hall",
        space: spaceRef,
      }),
    ).toBe("ok");

    const primaryPart = makeOggPartBytes(60, 81, 0);
    const backupPart = makeOggPartBytes(55, 82, 0);

    h.enqueueTokens([
      {
        text: "Welcome to our Opening Keynote on Plurality, quadratic funding, and digital democracy in Zuzalu.",
        startMs: 0,
        endMs: 900,
        speaker: "1",
      },
      {
        text: "Thank you everyone for building open community infrastructure together.",
        startMs: 920,
        endMs: 1_180,
        speaker: "1",
      },
    ]);

    expect(
      await h.deliverSigned(h.coordinator, Reels.type, "reel-primary-mic", {
        space: spaceRef,
        spaceName: "Main Hall",
        start: t0,
        end: t0 + 50 * 60_000,
        state: "sealed",
        mime: "audio/ogg",
        parts: [makePartEntry(0, primaryPart, 0)],
      }),
    ).toBe("ok");
    await h.uploadRawBlob(primaryPart.bytes);
    await h.engine.settled();

    h.enqueueTokens([
      {
        text: "Welcome to our Opening Keynote on Plurality, quadratic funding and digital democracy in Zuzalu.",
        startMs: 0,
        endMs: 850,
        speaker: "1",
      },
      {
        text: "Thank you everyone for building open community infrastructure together!",
        startMs: 870,
        endMs: 1_080,
        speaker: "1",
      },
    ]);

    expect(
      await h.deliverSigned(h.curator, Reels.type, "reel-backup-mic", {
        space: spaceRef,
        spaceName: "Main Hall",
        start: t0 + 2 * 60_000,
        end: t0 + 46 * 60_000,
        state: "sealed",
        mime: "audio/ogg",
        parts: [makePartEntry(0, backupPart, 0)],
      }),
    ).toBe("ok");
    await h.uploadRawBlob(backupPart.bytes);
    await h.engine.settled();

    const backupReel = h.engine.store.getReel(`${h.curator.did}~reel-backup-mic`);
    expect(backupReel?.sttState).toBe("duplicate_backup");

    const settledWindows = h.engine.store.listWindowsByStatus("settled");
    expect(settledWindows).toHaveLength(1);
    const dupWindows = h.engine.store.listWindowsByStatus("duplicate_backup");
    expect(dupWindows).toHaveLength(1);
  });

  test("7. Archive canPlayOggOpus helper and ZuPost Studio bridge populate events, illustrated deck drafts, and venue manuscripts", () => {
    expect(isOggOpusMime("audio/ogg")).toBe(true);
    expect(isOggOpusMime('audio/ogg; codecs="opus"')).toBe(true);
    expect(isOggOpusMime("audio/wav")).toBe(false);
    expect(typeof canPlayOggOpus()).toBe("boolean");

    const postedMessages: unknown[] = [];
    vi.stubGlobal("window", {
      location: { origin: "https://zuchiangmai.com", host: "zuchiangmai.com" },
      postMessage: (msg: unknown) => {
        postedMessages.push(msg);
      },
    });
    openInZuPost({ eventId: "did:zu:host~ev1", draftId: "did:zu:city~venue-note-1" });
    expect(postedMessages).toEqual([
      {
        channel: "zupost-city-bridge",
        direction: "from-city",
        type: "ZUPOST_OPEN_STUDIO",
        eventId: "did:zu:host~ev1",
        draftId: "did:zu:city~venue-note-1",
      },
    ]);

    const snap: PostSnapshot = {
      now: 1_700_000_000_000,
      zoneMinutes: 0,
      me: "did:zu:viewer",
      aiAvailable: true,
      platforms: [],
      slotTimes: ["12:00"],
      drafts: [],
      posted: [],
      replies: [],
      loadingReplies: false,
      entities: [
        {
          key: "did:zu:city",
          name: "ZuChiangMai",
          since: 1_700_000_000_000,
          accounts: [],
          by: "did:zu:city",
          at: 1_700_000_000_000,
          pending: false,
        },
      ],
      channels: [{ id: "did:zu:host~ev1", kind: "event", title: "Keynote Session", at: 1_700_000_000_000 }],
      archiveMaterials: [
        {
          id: "arc:did:zu:city~venue-deck-1",
          ref: "did:zu:city~venue-deck-1",
          source: "archive",
          kind: "file",
          workKind: "replay",
          title: "Keynote Illustrated Deck",
          excerpt: "Slide-synced recap of the keynote.",
          eventRef: "did:zu:host~ev1",
          eventTitle: "Keynote Session",
          tags: [],
          at: 1_700_000_050_000,
          deck: {
            key: "venue-deck-1",
            pages: 2,
            files: [
              { cid: "bafkreislide1", type: "image/jpeg", size: 1200 },
              { cid: "bafkreislide2", type: "image/jpeg", size: 1400 },
            ],
            articles: [{ lang: "", cid: "bafkreiart1", size: 400 }],
          },
        },
        {
          id: "arc:did:zu:city~venue-note-1",
          ref: "did:zu:city~venue-note-1",
          source: "archive",
          kind: "text",
          workKind: "text",
          title: "Keynote Long Manuscript",
          excerpt: "Opening lead paragraph.",
          fullText: "# Keynote Long Manuscript\n\nOpening lead paragraph.\n\n## Part 1 (00:00)\n\nDetailed verbatim synthesis.",
          eventRef: "did:zu:host~ev1",
          eventTitle: "Keynote Session",
          tags: ["Recording"],
          at: 1_700_000_040_000,
        },
      ],
    };

    const deckArticles = new Map([
      [
        "bafkreiart1",
        {
          lang: "",
          sections: [
            { slide: 1, t: 0, paragraphs: [{ t: 0, text: "First slide section." }] },
            { slide: 2, t: 30_000, paragraphs: [{ t: 30_000, text: "Second slide section." }] },
          ],
        },
      ],
    ]);

    const payload = buildCityPayload(snap, { deckArticles });
    const events = payload.events as Array<{ id: string; title: string }>;
    const drafts = payload.drafts as Array<{
      id: string;
      format: string;
      eventId?: string;
      mediaCount: number;
      assetCids?: string[];
      pairedDraftId?: string;
      deckSections?: Array<{
        slide: number;
        t: number;
        timeMs: number;
        text: string;
        paragraphs: string[];
        imageCid?: string;
        imageMime?: string;
      }>;
    }>;

    expect(events).toEqual([{ id: "did:zu:host~ev1", title: "Keynote Session", at: 1_700_000_000_000 }]);
    expect(drafts).toHaveLength(2);
    expect(drafts[0]?.id).toBe("did:zu:city~venue-deck-1");
    expect(drafts[0]?.format).toBe("article");
    expect(drafts[0]?.pairedDraftId).toBe("did:zu:city~venue-note-1");
    expect(drafts[0]?.mediaCount).toBe(2);
    expect(drafts[0]?.assetCids).toEqual(["bafkreislide1", "bafkreislide2"]);
    expect(drafts[0]?.deckSections).toEqual([
      {
        slide: 1,
        t: 0,
        timeMs: 0,
        text: "First slide section.",
        paragraphs: ["First slide section."],
        imageCid: "bafkreislide1",
        imageMime: "image/jpeg",
      },
      {
        slide: 2,
        t: 30_000,
        timeMs: 30_000,
        text: "Second slide section.",
        paragraphs: ["Second slide section."],
        imageCid: "bafkreislide2",
        imageMime: "image/jpeg",
      },
    ]);
    expect(drafts[1]?.id).toBe("did:zu:city~venue-note-1");
    expect(drafts[1]?.format).toBe("article");
    expect(drafts[1]?.pairedDraftId).toBe("did:zu:city~venue-deck-1");
    expect(drafts[1]?.eventId).toBe("did:zu:host~ev1");
  });

  test("8. enforces cross-space room-swap >= 0.90 silent-target-room guardrail and 100% coverage of >= 2-min speech clusters", async () => {
    const h = await createVenueHarness();
    const hallRef = `${h.coordinator.did}~main-hall`;
    const roomBRef = `${h.coordinator.did}~room-b`;
    const t0 = Date.UTC(2026, 10, 20, 15, 0, 0);

    expect(
      await h.deliverSigned(h.coordinator, "ev/event", "ev-swapped", {
        title: "Quantum Lattice Cryptography Deep Dive",
        about: "Module-LWE, post-quantum lattice signatures, and quantum lattice cryptography benchmarks.",
        start: t0,
        end: t0 + 3_600_000,
        place: "Room B",
        space: roomBRef,
      }),
    ).toBe("ok");
    const swappedEvRef = `${h.coordinator.did}~ev-swapped`;

    const partSwap = makeOggPartBytes(9000, 91, 0);
    h.enqueueTokens([
      {
        text: "Welcome to Quantum Lattice Cryptography Deep Dive covering Module-LWE and post-quantum lattice signatures.",
        startMs: 0,
        endMs: 60_000,
        speaker: "1",
      },
      {
        text: "Our quantum lattice cryptography benchmarks compare Module-LWE signature sizes. Thank you everyone!",
        startMs: 120_000,
        endMs: 180_000,
        speaker: "1",
      },
    ]);

    expect(
      await h.deliverSigned(h.coordinator, Reels.type, "reel-room-swap-silent-target", {
        space: hallRef,
        spaceName: "Main Hall",
        start: t0,
        end: t0 + 200_000,
        state: "sealed",
        mime: "audio/ogg",
        parts: [makePartEntry(0, partSwap, 0)],
      }),
    ).toBe("ok");
    await h.uploadRawBlob(partSwap.bytes);
    await h.engine.settled();

    const winSwapped = h.engine.store.listSpaceWindows(hallRef)[0];
    expect(winSwapped?.status).toBe("settled");
    expect(winSwapped?.eventRef).toBe(swappedEvRef);

    const t1 = t0 + 5 * 3_600_000;
    expect(
      await h.deliverSigned(h.coordinator, "ev/event", "ev-busy-room-b", {
        title: "Neurosymbolic Reasoning Agents",
        about: "Program synthesis, logic solvers, and neurosymbolic reasoning agents.",
        start: t1,
        end: t1 + 3_600_000,
        place: "Room B",
        space: roomBRef,
      }),
    ).toBe("ok");

    const partRoomBOwn = makeOggPartBytes(40, 92, 0);
    expect(
      await h.deliverSigned(h.coordinator, Reels.type, "reel-room-b-active", {
        space: roomBRef,
        spaceName: "Room B",
        start: t1,
        end: t1 + 300_000,
        state: "recording",
        mime: "audio/ogg",
        parts: [makePartEntry(0, partRoomBOwn, 0)],
      }),
    ).toBe("ok");

    const partHallConflict = makeOggPartBytes(9000, 93, 0);
    h.enqueueTokens([
      {
        text: "Discussing neurosymbolic reasoning agents, program synthesis, and logic solvers.",
        startMs: 0,
        endMs: 90_000,
        speaker: "1",
      },
      {
        text: "Thank you everyone for discussing neurosymbolic reasoning agents and program synthesis.",
        startMs: 100_000,
        endMs: 180_000,
        speaker: "1",
      },
    ]);
    expect(
      await h.deliverSigned(h.coordinator, Reels.type, "reel-hall-blocked-cross-room", {
        space: hallRef,
        spaceName: "Main Hall",
        start: t1,
        end: t1 + 200_000,
        state: "sealed",
        mime: "audio/ogg",
        parts: [makePartEntry(0, partHallConflict, 0)],
      }),
    ).toBe("ok");
    await h.uploadRawBlob(partHallConflict.bytes);
    await h.engine.settled();

    const hallWindows = h.engine.store.listSpaceWindows(hallRef);
    expect(hallWindows).toHaveLength(2);
    expect(hallWindows[1]?.status).toBe("unlinked_draft");
    expect(hallWindows[1]?.eventRef).toBeUndefined();
  });

  test("9. upgrades pre-existing v0.3.66 venue.sqlite idempotently with zero data loss and persists spoken, shown, and terms", () => {
    const dir = mkdtempSync(join(tmpdir(), "pol-venue-v0366-migration-"));
    try {
      const dbPath = join(dir, "venue.sqlite");
      const legacyDb = new DatabaseSync(dbPath);
      legacyDb.exec(`
        PRAGMA journal_mode = WAL;
        CREATE TABLE venue_reels (
          reel_ref TEXT PRIMARY KEY,
          by_did TEXT NOT NULL,
          reel_key TEXT NOT NULL,
          record_cid TEXT NOT NULL,
          space_ref TEXT NOT NULL,
          space_name TEXT NOT NULL,
          start_ms INTEGER NOT NULL,
          end_ms INTEGER NOT NULL,
          state TEXT NOT NULL,
          parts_json TEXT NOT NULL,
          blobs_ready INTEGER NOT NULL,
          stt_state TEXT NOT NULL,
          last_error TEXT,
          updated_at_ms INTEGER NOT NULL
        );
        CREATE TABLE venue_utterances (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          reel_ref TEXT NOT NULL,
          space_ref TEXT NOT NULL,
          wall_start_ms INTEGER NOT NULL,
          wall_end_ms INTEGER NOT NULL,
          speaker TEXT NOT NULL,
          lang TEXT NOT NULL,
          text TEXT NOT NULL,
          assigned_window_id TEXT
        );
        CREATE TABLE venue_windows (
          window_id TEXT PRIMARY KEY,
          space_ref TEXT NOT NULL,
          space_name TEXT NOT NULL,
          from_ms INTEGER NOT NULL,
          to_ms INTEGER NOT NULL,
          status TEXT NOT NULL,
          hold_until_ms INTEGER,
          event_ref TEXT,
          confidence REAL NOT NULL DEFAULT 0,
          title TEXT NOT NULL DEFAULT '',
          take_key TEXT,
          deck_key TEXT,
          note_key TEXT,
          part_index INTEGER NOT NULL DEFAULT 1,
          reel_refs_json TEXT NOT NULL DEFAULT '[]',
          photo_cids_json TEXT NOT NULL DEFAULT '[]',
          updated_at_ms INTEGER NOT NULL
        );
      `);
      legacyDb
        .prepare(
          `INSERT INTO venue_reels (
            reel_ref, by_did, reel_key, record_cid, space_ref, space_name,
            start_ms, end_ms, state, parts_json, blobs_ready, stt_state, last_error, updated_at_ms
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          "did:zu:coord~legacy-reel-1",
          "did:zu:coord",
          "legacy-reel-1",
          "bafyreilegacycid",
          "did:zu:coord~main-hall",
          "Main Hall",
          1_700_000_000_000,
          1_700_000_600_000,
          "sealed",
          JSON.stringify([{ n: 0, file: "bafkreipart0", size: 4096, t0: 0, dur: 600_000, mime: "audio/ogg", lv: "4567" }]),
          1,
          "done",
          null,
          1_700_000_601_000,
        );
      legacyDb
        .prepare(
          `INSERT INTO venue_utterances (
            reel_ref, space_ref, wall_start_ms, wall_end_ms, speaker, lang, text, assigned_window_id
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          "did:zu:coord~legacy-reel-1",
          "did:zu:coord~main-hall",
          1_700_000_010_000,
          1_700_000_020_000,
          "1",
          "en",
          "Legacy v0.3.66 production utterance.",
          "win-legacy-1",
        );
      legacyDb.close();

      const store1 = new VenueStore(dbPath);
      const migrated = store1.getReel("did:zu:coord~legacy-reel-1");
      expect(migrated).toBeDefined();
      expect(migrated?.spaceName).toBe("Main Hall");
      expect(migrated?.sttState).toBe("done");
      expect(migrated?.parts).toHaveLength(1);
      expect(migrated?.spoken).toEqual([]);
      expect(migrated?.shown).toEqual([]);
      expect(migrated?.terms).toEqual([]);
      expect(store1.listReelUtterances("did:zu:coord~legacy-reel-1")).toHaveLength(1);

      store1.upsertReel({
        reelRef: "did:zu:coord~reel-v0367",
        byDid: "did:zu:coord",
        reelKey: "reel-v0367",
        recordCid: "bafyreinextcid",
        spaceRef: "did:zu:coord~main-hall",
        spaceName: "Main Hall",
        startMs: 1_700_001_000_000,
        endMs: 1_700_001_300_000,
        state: "sealed",
        parts: [{ n: 0, file: "bafkreipart1", size: 2048, t0: 0, dur: 300_000, mime: "audio/ogg", lv: "345" }],
        spoken: ["zh", "en", "th"],
        shown: ["zh", "th"],
        terms: ["Zuzalu", "ZuChiangMai", "Cordis"],
        blobsReady: true,
        updatedAtMs: 1_700_001_301_000,
      });
      store1.close();

      const store2 = new VenueStore(dbPath);
      expect(store2.getReel("did:zu:coord~legacy-reel-1")?.sttState).toBe("done");
      const fresh = store2.getReel("did:zu:coord~reel-v0367");
      expect(fresh?.spoken).toEqual(["zh", "en", "th"]);
      expect(fresh?.shown).toEqual(["zh", "th"]);
      expect(fresh?.terms).toEqual(["Zuzalu", "ZuChiangMai", "Cordis"]);
      store2.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("10. forwards spoken, shown, and terms through Soniox STT, LLM composer, normalized translations, and raw reel from provenance", async () => {
    const sonioxBodies: Array<Record<string, unknown>> = [];
    const sonioxFetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/v1/files") && method === "POST") {
        return new Response(JSON.stringify({ id: "file-venue-1" }), { status: 200 });
      }
      if (url.endsWith("/v1/transcriptions") && method === "POST") {
        sonioxBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
        return new Response(JSON.stringify({ id: "job-venue-1" }), { status: 200 });
      }
      if (url.endsWith("/v1/transcriptions/job-venue-1") && method === "GET") {
        return new Response(JSON.stringify({ status: "completed" }), { status: 200 });
      }
      if (url.endsWith("/v1/transcriptions/job-venue-1/transcript") && method === "GET") {
        return new Response(
          JSON.stringify({
            tokens: [
              { text: "Zuzalu and Cordis power ZuChiangMai.", start_ms: 0, end_ms: 45_000, speaker: "1", language: "en" },
              { text: "ZuTalk seals whole-session venue reels.", start_ms: 90_000, end_ms: 160_000, speaker: "2", language: "en" },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response("{}", { status: 200 });
    });

    const soniox = createSonioxVenueTranscriber({
      base: "https://api.soniox.test",
      model: "stt-async-v5",
      getKey: () => "test-soniox-key",
      waitMs: 10_000,
      pollMs: 10,
      fetcher: sonioxFetcher as unknown as typeof fetch,
      sleep: async () => {},
    });

    const chatPrompts: string[] = [];
    const fakeHub = {
      aiChain: () => [{ provider: "test" }],
      chat: vi.fn(async (req: { messages: ReadonlyArray<{ role: string; content: string }> }) => {
        const userPrompt = req.messages.find((m) => m.role === "user")?.content ?? "";
        chatPrompts.push(userPrompt);
        if (userPrompt.startsWith("Target language:")) {
          return {
            text: JSON.stringify({
              segs: [
                { t: 0, text: "Translated Zuzalu line" },
                { t: 90000, text: "Translated ZuTalk line" },
              ],
            }),
          };
        }
        if (userPrompt.startsWith("Slides:\n") && userPrompt.includes("Page turns:")) {
          return {
            text: JSON.stringify({
              sections: [{ slide: 1, t: 0, paragraphs: [{ t: 0, text: "Slide section mentioning Zuzalu and Cordis." }] }],
            }),
          };
        }
        if (userPrompt.startsWith("Slides:\n")) {
          return { text: JSON.stringify({ flips: [{ t: 0, page: 1 }] }) };
        }
        return {
          text: JSON.stringify({
            lead: "Concise lead covering Zuzalu and Cordis.",
            text: "# Zuzalu Session\n\nDetailed synthesis mentioning Zuzalu, ZuTalk, and Cordis.",
          }),
        };
      }),
    };
    const llmComposer = createDefaultVenueComposer(fakeHub as unknown as Parameters<typeof createDefaultVenueComposer>[0]);

    const h = await createVenueHarness({ photoDebounceMs: 50 });
    const customEngine = startVenueDaemon(
      h.root,
      VenueConfig({
        holdBreakMs: 25 * 60_000,
        photoDebounceMs: 50,
      }),
      {
        transcriber: soniox,
        composer: llmComposer,
      },
    );
    h.engine.dispose();

    const hallRef = `${h.coordinator.did}~main-hall`;
    const t0 = Date.UTC(2026, 10, 21, 10, 0, 0);
    expect(
      await h.deliverSigned(h.coordinator, "ev/event", "ev-hints", {
        title: "Zuzalu Architecture Workshop",
        about: "Zuzalu, Cordis, and ZuTalk session.",
        start: t0,
        end: t0 + 3_600_000,
        place: "Main Hall",
        space: hallRef,
      }),
    ).toBe("ok");
    const evRef = `${h.coordinator.did}~ev-hints`;

    const photoBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xd9, 1, 2, 3, 4]);
    const uploadedPhoto = await h.uploadRawBlob(photoBytes);
    expect(
      await h.deliverSigned(
        h.resident,
        "arc/file",
        "photo-hints-1",
        {
          kind: "image",
          title: "Architecture Whiteboard",
          about: "Cordis diagram",
          event: evRef,
          w: 1600,
          h: 900,
          file: {
            cid: uploadedPhoto.cid.toString(),
            type: "image/jpeg",
            size: photoBytes.byteLength,
            name: "board.jpg",
            blob: { $type: "blob", ref: uploadedPhoto.cid, mime: "image/jpeg", size: photoBytes.byteLength },
          },
        },
        t0 + 10_000,
      ),
    ).toBe("ok");
    const photoRef = `${h.resident.did}~photo-hints-1`;

    const reelPart = makeOggPartBytes(9000, 77, 0);
    const reelKey = "reel-with-hints";
    const reelRef = `${h.coordinator.did}~${reelKey}`;
    expect(
      await h.deliverSigned(h.coordinator, Reels.type, reelKey, {
        space: hallRef,
        spaceName: "Main Hall",
        start: t0,
        end: t0 + 180_000,
        state: "sealed",
        mime: "audio/ogg",
        parts: [makePartEntry(0, reelPart, 0)],
        spoken: ["zh", "th"],
        shown: ["zh", "th", "ja"],
        terms: ["Zuzalu", "ZuTalk", "Cordis"],
      }),
    ).toBe("ok");
    await h.uploadRawBlob(reelPart.bytes);
    await customEngine.settled();
    await customEngine.flushTimers();

    expect(sonioxBodies).toHaveLength(1);
    expect(sonioxBodies[0]?.language_hints).toEqual(["zh", "th"]);
    expect(sonioxBodies[0]?.context).toEqual({ terms: ["Zuzalu", "ZuTalk", "Cordis"] });

    const win = customEngine.store.listSpaceWindows(hallRef)[0];
    expect(win?.status).toBe("settled");
    expect(win?.takeKey).toBeDefined();
    expect(win?.noteKey).toBeDefined();
    expect(win?.deckKey).toBeDefined();

    const takeRec = h.readActiveCityRecord(Takes.type, win?.takeKey ?? "");
    const translations = (takeRec?.body.translations as Array<{ lang: string }> | undefined) ?? [];
    expect(translations.map((t) => t.lang)).toEqual(["en", "zh-Hans", "th", "ja"]);

    const noteRec = h.readActiveCityRecord(Materials.type, win?.noteKey ?? "");
    const deckRec = h.readActiveCityRecord(DeckMaterials.type, win?.deckKey ?? "");
    const takeRef = `${h.cityDid}~${win?.takeKey ?? ""}`;
    expect(noteRec).toBeUndefined();
    expect(deckRec?.body.from).toEqual([takeRef, reelRef, photoRef]);

    expect(chatPrompts.some((p) => p.includes("Target language:") && p.includes("Zuzalu, ZuTalk, Cordis"))).toBe(true);
    expect(chatPrompts.some((p) => p.includes("Page turns:"))).toBe(false);
    expect(h.root.records.storage.existing(h.cityDid)?.select({ type: DeckArticles.type, to: h.cityDid }) ?? []).toHaveLength(0);

    customEngine.dispose();
  });
});

test.each(["managed", "competing", "takeover"])("keeps one replay deck when a photo arrives under %s ownership", async (mode) => {
  const composer = createDefaultVenueComposer();
  const align = vi.spyOn(composer, "alignSlides");
  const h = await createVenueHarness({ composer, provideBoard: true });
  const start = Date.now() - 3600000;
  const space = `${h.coordinator.did}~hall`;
  const event = `${h.coordinator.did}~talk`;
  const part = makeOggPartBytes(60, 81);
  expect(
    await h.deliverSigned(h.coordinator, "ev/event", "talk", {
      title: "River readings",
      about: "A workshop on river readings.",
      place: "Hall",
      start,
      end: start + 3600000,
      space,
    }),
  ).toBe("ok");
  let owns = mode === "managed";
  h.root.venueBoard.manage(() => owns);
  const bytes = new Uint8Array(512).fill(0x89);
  const { cid } = await h.uploadRawBlob(bytes);
  const file = {
    cid: cid.toString(),
    type: "image/jpeg",
    size: bytes.length,
    blob: { $type: "blob", ref: cid, mime: "image/jpeg", size: bytes.length },
  };
  async function photo() {
    expect(
      await h.deliverSigned(h.resident, "arc/file", "photo", {
        kind: "image",
        title: "River readings",
        event,
        w: 800,
        h: 600,
        file,
      }),
    ).toBe("ok");
  }
  if (mode === "managed") await photo();
  h.enqueueTokens([
    {
      text: "Welcome to the river readings workshop. Thank you everyone for joining the discussion.",
      startMs: 0,
      endMs: 1150,
      speaker: "1",
    },
  ]);
  expect(
    await h.deliverSigned(h.coordinator, Reels.type, "reel", {
      space,
      spaceName: "Hall",
      start,
      end: start + 3000000,
      state: "sealed",
      mime: "audio/ogg",
      parts: [makePartEntry(0, part, 0)],
    }),
  ).toBe("ok");
  await h.uploadRawBlob(part.bytes);
  await h.engine.settled();
  const [window] = h.engine.store.listAllWindows();
  if (!window?.takeKey || window.eventRef !== event) throw new Error("Missing event recording.");
  const take = `${h.cityDid}~${window.takeKey}`;
  if (mode === "competing") {
    expect(
      await h.deliverSigned(h.coordinator, DeckMaterials.type, "public-slides", {
        title: "Presentation",
        event,
        pages: 1,
        take,
        files: [file],
      }),
    ).toBe("ok");
  }
  if (mode === "takeover")
    align.mockImplementationOnce(async () => {
      owns = true;
      return [{ page: 1, t: 0 }];
    });
  if (mode !== "managed") await photo();
  await h.engine.flushTimers();
  expect(align).toHaveBeenCalledTimes(mode === "takeover" ? 1 : 0);
  expect(h.engine.store.getWindow(window.windowId)?.deckKey).toBeUndefined();
  expect(h.readActiveCityRecord(DeckMaterials.type, `venue-deck-${window.windowId}`)).toBeUndefined();
  expect(h.readActiveCityRecord(DeckFlips.type, `${h.cityDid}~venue-deck-${window.windowId}`)).toBeUndefined();
});
