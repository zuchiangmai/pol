import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_EDITION_LANGS, DeckMaterials, Events, FileMaterials, TAPE_FILE_TYPE, Takes } from "@pol/app-kit/kinds";
import BlobsService from "@pol/host/blobs";
import CitiesService from "@pol/host/cities";
import DidService from "@pol/host/did";
import HttpService from "@pol/host/http";
import QuotaService from "@pol/host/quota";
import RecordsService from "@pol/host/records";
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
import { Context, Service } from "cordis";
import { afterEach, expect, vi } from "vitest";
import { startVenueDaemon, type TranslationItem, type VenueComposer, Config as VenueConfig, type VenueSpeechToken } from "../src/index.ts";
import { publicReplayFixture } from "./public-replay.ts";

class InMemoryHttpService extends HttpService {
  override async *[Service.init](): AsyncGenerator<() => void, void, unknown> {
    yield () => {};
  }
}

interface TestActor {
  readonly did: string;
  readonly signer: Signer;
}

const cleanupDirs: string[] = [];
const cleanupHarnesses: Array<() => Promise<void>> = [];

afterEach(async () => {
  vi.unstubAllGlobals();
  while (cleanupHarnesses.length > 0) {
    const fn = cleanupHarnesses.pop();
    if (fn) await fn();
  }
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

async function makeActor(routes: Map<string, () => Response>): Promise<{
  readonly actor: TestActor;
  readonly secretHex: string;
  readonly rotSecretHex: string;
}> {
  const secret = randomSecretKey();
  const signer = secretKeySigner(secret);
  const rotSecret = randomRotationSecret("p256");
  const rot = rotationKey("p256", rotSecret);
  const gen = await createGenesis({ rotation: rot, zuKeys: [signer.pub], services: {} });
  const log = [
    {
      did: gen.did,
      operation: gen.op,
      cid: operationCid(gen.op),
      nullified: false,
      createdAt: "2026-12-01T00:00:00.000Z",
    },
  ];
  routes.set(`https://plc.venue.test/${encodeURIComponent(gen.did)}/log/audit`, () => Response.json(log));
  routes.set(`https://plc.venue.test/${gen.did}/log/audit`, () => Response.json(log));
  return { actor: { did: gen.did, signer }, secretHex: toHex(secret), rotSecretHex: toHex(rotSecret) };
}

export async function setupHarness(opts: {
  readonly translateCalls: string[];
  readonly sttTokens?: readonly VenueSpeechToken[];
  readonly strayLang?: () => string | undefined;
  readonly strayText?: (text: string, lang: string) => boolean;
  readonly onTranslate?: (segs: readonly { readonly t: number; readonly text: string }[], targetLang: string) => void;
}) {
  const dataDir = mkdtempSync(join(tmpdir(), "pol-venue-editions-"));
  cleanupDirs.push(dataDir);
  const routes = new Map<string, () => Response>();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const hit = routes.get(String(input));
      return hit ? hit() : new Response("not found", { status: 404 });
    }),
  );

  const cityId = await makeActor(routes);
  const coordId = await makeActor(routes);
  const speakerId = await makeActor(routes);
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
  await root.use(RecordsService, { data: dataDir, maxOpenStores: 64, newPeopleBurst: 64, newPeoplePerHour: 64 });
  await root.use(BlobsService);
  await root.use(CitiesService, {
    keyFile: cityKeyPath,
    create: false,
    admit: "open",
    name: "ZuChiangMai",
    appoint: [coordId.actor.did],
  });
  await root.use(QuotaService);
  await root.cities.settled();

  let offset = 0;
  const deliver = async (actor: TestActor, type: string, key: string, body: ValueMap, futureAt?: number): Promise<void> => {
    const storage = root.records.storage;
    const isRole = type === ROLE_TYPE;
    const latestRole = isRole ? root.cities.chain(cityId.actor.did).chain.at(-1) : undefined;
    const existing = storage.existing(actor.did)?.atPath(type, key) ?? [];
    const current = resolvePath(existing, storage.lookup).current;
    const prev = isRole ? (latestRole ? [latestRole.cid] : []) : current.map((r) => r.cid);
    const maxPrev = isRole
      ? latestRole
        ? Number(latestRole.header.at)
        : 0
      : existing.reduce((m, r) => Math.max(m, Number(r.header.at)), 0);
    offset += 1;
    const at = Math.max(futureAt ?? Math.trunc(storage.now()) - 20_000 + offset, maxPrev + 1);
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
    const stat = await root.records.deliver({ recs: [signed], blocks: { [bCid.toString()]: body } });
    expect(stat[recordCid(signed).toString()]).toBe("ok");
  };

  await deliver(coordId.actor, ROLE_TYPE, "join-coord", { who: coordId.actor.did, kind: "resident", ok: true });
  await deliver(speakerId.actor, ROLE_TYPE, "join-speaker", { who: speakerId.actor.did, kind: "resident", ok: true });
  await new Promise((r) => setTimeout(r, 25));
  await root.cities.settled();

  const makeBlob = (bytes: Uint8Array, mime = TAPE_FILE_TYPE) => {
    const cid = Cid.of(RAW, bytes);
    return {
      cid,
      bytes,
      ref: { $type: "blob" as const, ref: cid, mime, size: bytes.byteLength },
      upload: async () => {
        const outcome = await root.records.putBlob(cid, new Blob([bytes.slice()]).stream(), bytes.byteLength);
        expect(["stored", "had"]).toContain(outcome);
      },
    };
  };

  const readBlob = async (cidStr: string): Promise<Uint8Array | undefined> => {
    const held = await root.records.openBlob(Cid.parse(cidStr));
    if (!held) return undefined;
    try {
      return new Uint8Array(await held.file.readFile());
    } finally {
      await held.file.close().catch(() => undefined);
    }
  };

  const composer: VenueComposer = {
    async translate(segs, targetLang) {
      opts.translateCalls.push(targetLang);
      opts.onTranslate?.(segs, targetLang);
      if (targetLang === opts.strayLang?.()) return segs.map((s) => ({ t: s.t, text: "模型把原文照抄了回来", of: s.text }));
      if (targetLang === "zh-Hans") {
        return segs.map((s) => ({ t: s.t, text: `简体译文（标签与数据）：${s.text}`, of: s.text }));
      }
      return segs.map((s) => ({
        t: s.t,
        text: opts.strayText?.(s.text, targetLang) ? "模型把原文照抄了回来" : `[${targetLang}] ${s.text}`,
        of: s.text,
      }));
    },
    async alignSlides(photos) {
      return photos.map((_, idx) => ({ t: idx * 30_000, page: idx + 1 }));
    },
    async composeDeckArticle() {
      return [];
    },
    async composeLongNote(input) {
      return { lead: input.title, text: `# ${input.title}\n\nBody` };
    },
  };

  const sttCalls: number[] = [];
  const cfg = VenueConfig({});
  expect(cfg.langs.get()).toEqual([...DEFAULT_EDITION_LANGS]);

  const engine = startVenueDaemon(root, cfg, {
    provideBoard: true,
    composer,
    transcriber: {
      async transcribe(bytes) {
        sttCalls.push(bytes.byteLength);
        return opts.sttTokens ?? [];
      },
    },
  });
  cleanupHarnesses.push(async () => {
    engine.dispose();
    await root.fiber.dispose();
  });

  const listCityRecords = (type: string): Array<{ readonly key: string; readonly body: ValueMap }> => {
    const storage = root.records.storage;
    const store = storage.existing(cityId.actor.did);
    if (!store) return [];
    const keys = new Set<string>();
    for (const { header } of store.select({ type, to: cityId.actor.did })) keys.add(header.key);
    const out: Array<{ readonly key: string; readonly body: ValueMap }> = [];
    for (const key of keys) {
      const top = resolvePath(store.atPath(type, key), storage.lookup).refersTo;
      if (!top || top.header.body === null) continue;
      const bytes = store.getBody(top.header.body);
      const body = bytes ? (decode(bytes) as ValueMap) : undefined;
      if (body) out.push({ key, body });
    }
    return out;
  };

  return {
    root,
    engine,
    cityDid: cityId.actor.did,
    coordinator: coordId.actor,
    speaker: speakerId.actor,
    deliver,
    makeBlob,
    readBlob,
    listCityRecords,
    sttCalls,
  };
}

export async function boardFixture(manageTranslations = false) {
  const translateCalls: string[] = [];
  const h = await setupHarness({ translateCalls });
  const board = h.root.venueBoard;
  const stop = board.manage(() => true);
  const offered: TranslationItem[] = [];
  const release = manageTranslations
    ? board.translations.manage((item) => {
        offered.push(item);
        return true;
      })
    : undefined;
  if (manageTranslations) board.translations.enable();
  const id = `${h.speaker.did}~recording`;
  const ref = `${h.coordinator.did}~workshop`;
  const data = publicReplayFixture(ref);
  await h.deliver(h.coordinator, Events.type, "workshop", data.event);
  await h.deliver(h.speaker, Takes.type, "recording", data.take);
  await h.deliver(h.speaker, FileMaterials.type, "slides", data.slide);
  for (const { cid, bytes } of data.blobs) {
    expect(await h.root.records.putBlob(cid, new Blob([bytes.slice()]).stream(), bytes.length)).toBe("stored");
  }
  await h.engine.settled();
  await h.root.cities.settled();
  expect(h.listCityRecords(DeckMaterials.type)).toHaveLength(0);
  const [m] = await board.scan(0);
  if (!m) throw new Error("Expected a public replay");
  expect(m).toMatchObject({ id, state: "ready" });
  return { h, board, data, m, ref, stop, translateCalls, offered, release };
}
