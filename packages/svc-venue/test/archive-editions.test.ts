import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ArchiveCredits,
  ArchiveTranslations,
  archiveCreatorKey,
  cleanManuscript,
  DEFAULT_EDITION_LANGS,
  DeckArticles,
  DeckFlips,
  DeckMaterials,
  Edits,
  Events,
  FileMaterials,
  fromUtf8,
  type Manuscript,
  Marks,
  readTranscript,
  readTranslation,
  TAPE_FILE_TYPE,
  Takes,
  transcriptBytes,
  translationBytes,
  utf8,
} from "@pol/app-kit/kinds";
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
import { afterEach, describe, expect, test, vi } from "vitest";
import { fold, visible } from "../../../market/archive/src/fold.ts";
import { resolveBlockId } from "../../../market/archive/src/routes.ts";
import { selectRecords } from "../src/archive-editions.ts";
import {
  manuscriptToTraditionalChinese,
  startVenueDaemon,
  toTraditionalChinese,
  type VenueComposer,
  Config as VenueConfig,
  type VenueSpeechToken,
} from "../src/index.ts";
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

export async function setupHarness(opts: { readonly translateCalls: string[]; readonly sttTokens?: readonly VenueSpeechToken[] }) {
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
      if (targetLang === "zh-Hans") {
        return segs.map((s) => ({ t: s.t, text: `简体译文（标签与数据）：${s.text}`, of: s.text }));
      }
      return segs.map((s) => ({ t: s.t, text: `[${targetLang}] ${s.text}`, of: s.text }));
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

describe("Decision 0212 svc-venue 14-language editions, 0-LLM zh-Hant, gap repair, and single-Slides auto-attach", () => {
  test("toTraditionalChinese and manuscriptToTraditionalChinese convert Simplified Chinese deterministically with preserved bold marks", () => {
    expect(toTraditionalChinese("签名与标签数据偏干")).toBe("簽名與標籤數據偏乾");
    const hans: Manuscript = {
      title: "压抑情绪如何缩短寿命",
      subtitle: "数据与签名证据",
      lead: "来自修道院长期追踪的数据与签名证据。",
      sections: [
        {
          slide: 2,
          t: 15_000,
          title: "生理压力与皮质醇",
          paragraphs: [
            {
              t: 15_000,
              text: "长期忽视情绪信号会显著抬升系统性炎症。",
              marks: [[2, 8]],
            },
            {
              t: 22_000,
              kind: "quote",
              text: "身体记得每一次沉默。",
              cite: "讲者现场总结",
            },
          ],
        },
      ],
    };
    const hant = manuscriptToTraditionalChinese(hans);
    expect(hant.title).toBe("壓抑情緒如何縮短壽命");
    expect(hant.subtitle).toContain("簽名證據");
    expect(hant.lead).toContain("簽名證據");
    const firstPara = hant.sections[0]?.paragraphs[0];
    expect(firstPara?.text).toContain("長期忽視情緒信號");
    const mark = firstPara?.marks?.[0];
    expect(mark).toBeDefined();
    if (firstPara && mark) {
      expect(firstPara.text.slice(mark[0], mark[1])).toBe(toTraditionalChinese("忽视情绪信号"));
    }
    expect(hant.sections[0]?.paragraphs[1]?.cite).toBe("講者現場總結");
  });

  test("repairs >= 60s untranscribed audio gaps via city arc/tr (lang='') and pre-translates all 14 languages with 0 LLM calls for zh-Hant while preserving human translations", async () => {
    const translateCalls: string[] = [];
    const h = await setupHarness({
      translateCalls,
      sttTokens: [{ text: "Recovered middle segment from untranched gap.", startMs: 10_000, endMs: 18_000, speaker: "1" }],
    });

    const baseTrBytes = transcriptBytes({
      segs: [
        { t: 1_000, d: 4_000, sp: "1", text: "Opening longevity thesis." },
        { t: 140_000, d: 5_000, sp: "1", text: "Closing clinical evidence." },
      ],
    });
    const baseTrBlob = h.makeBlob(baseTrBytes);
    const gapAudioBlob = h.makeBlob(new Uint8Array([1, 2, 3, 4, 5, 6]), "audio/ogg");

    const takeRef = `${h.speaker.did}~tk-gap-14`;
    const humanThBytes = translationBytes({
      lang: "th",
      segs: [
        { t: 1_000, text: "คำแปลภาษาไทยโดยมนุษย์ 1", of: "Opening longevity thesis." },
        { t: 70_000, text: "คำแปลภาษาไทยโดยมนุษย์ 2", of: "Recovered middle segment from untranched gap." },
        { t: 140_000, text: "คำแปลภาษาไทยโดยมนุษย์ 3", of: "Closing clinical evidence." },
      ],
    });
    const humanThBlob = h.makeBlob(humanThBytes);
    await h.deliver(h.speaker, ArchiveTranslations.type, "human-th", {
      take: takeRef,
      lang: "th",
      file: humanThBlob.cid.toString(),
      size: humanThBytes.byteLength,
      blob: humanThBlob.ref,
    });
    await humanThBlob.upload();

    await h.deliver(h.speaker, Takes.type, "tk-gap-14", {
      event: `${h.coordinator.did}~ev-1`,
      title: "Recording · Emotions Talk",
      start: 1_000_000,
      end: 1_180_000,
      mime: "audio/ogg",
      parts: [
        {
          n: 0,
          file: gapAudioBlob.cid.toString(),
          size: 6,
          t0: 60_000,
          dur: 70_000,
          mime: "audio/ogg",
          lv: "456",
          blob: gapAudioBlob.ref,
        },
      ],
      text: { file: baseTrBlob.cid.toString(), size: baseTrBytes.byteLength, blob: baseTrBlob.ref },
    });
    await baseTrBlob.upload();
    await gapAudioBlob.upload();

    await h.engine.settled();
    await h.root.cities.settled();
    await h.engine.settled();

    expect(h.sttCalls).toHaveLength(1);
    expect(translateCalls).not.toContain("zh-Hant");
    expect(translateCalls).not.toContain("th");

    const cityTrs = h.listCityRecords(ArchiveTranslations.type);
    const gapRec = cityTrs.find((r) => r.body.lang === "");
    expect(gapRec).toBeDefined();
    const gapFileBytes = gapRec ? await h.readBlob(String(gapRec.body.file)) : undefined;
    const gapParsed = gapFileBytes ? readTranslation(gapFileBytes) : undefined;
    expect(gapParsed?.segs).toEqual([{ t: 70_000, text: "Recovered middle segment from untranched gap." }]);

    const cityTrLangs = new Set(cityTrs.map((r) => String(r.body.lang)).filter((l) => l !== ""));
    expect(cityTrLangs.has("th")).toBe(false);
    for (const code of DEFAULT_EDITION_LANGS) {
      if (code === "th") continue;
      expect(cityTrLangs.has(code)).toBe(true);
    }

    const hantRec = cityTrs.find((r) => r.body.lang === "zh-Hant");
    const hantBytes = hantRec ? await h.readBlob(String(hantRec.body.file)) : undefined;
    const hantParsed = hantBytes ? readTranslation(hantBytes) : undefined;
    expect(hantParsed?.segs).toHaveLength(3);
    expect(hantParsed?.segs[0]?.text).toContain("簡體譯文（標籤與數據）");
  });

  test("pre-translates public Recap into all 14 languages with 0 LLM calls for zh-Hant and preserves human editions", async () => {
    const translateCalls: string[] = [];
    const h = await setupHarness({ translateCalls });

    const enMs: Manuscript = {
      title: "Emotional Regulation and Longevity",
      subtitle: "Reviewing the evidence",
      lead: "Key clinical takeaways from the session.",
      sections: [
        {
          slide: 1,
          t: 1_000,
          title: "Biological Pathways",
          paragraphs: [
            { t: 1_000, text: "Chronic suppression elevates inflammatory markers.", marks: [[0, 19]] },
            { t: 1000, kind: "figure", slide: 1, alt: "Two curves", text: "" },
          ],
        },
      ],
    };
    const enBytes = utf8(JSON.stringify({ lang: "en", ...enMs }));
    const enBlob = h.makeBlob(enBytes);

    const humanJaBytes = utf8(
      JSON.stringify({
        lang: "ja",
        title: "人間が翻訳したタイトル",
        lead: "人間による要約リード。",
        sections: [{ slide: 1, t: 1_000, title: "第1章", paragraphs: [{ t: 1_000, text: "人間による本文。" }] }],
      }),
    );
    const humanJaBlob = h.makeBlob(humanJaBytes);

    await h.deliver(h.coordinator, DeckArticles.type, "recap-1:ja", {
      kind: "recap",
      work: "bolek-recap",
      title: "人間が翻訳したタイトル",
      event: `${h.coordinator.did}~ev-recap`,
      lang: "ja",
      file: humanJaBlob.cid.toString(),
      size: humanJaBytes.byteLength,
      blob: humanJaBlob.ref,
    });

    await h.deliver(h.coordinator, DeckArticles.type, "recap-1:en", {
      kind: "recap",
      work: "bolek-recap",
      title: enMs.title ?? "",
      creator: [{ name: "Original", roleName: "Speaker" }],
      agent: [{ name: "Demos", roleName: "Drafting" }],
      event: `${h.coordinator.did}~ev-recap`,
      lang: "en",
      file: enBlob.cid.toString(),
      size: enBytes.byteLength,
      blob: enBlob.ref,
    });
    await h.deliver(h.coordinator, ArchiveCredits.type, archiveCreatorKey(h.coordinator.did + "~recap-1:en", true), {
      credits: { creator: [{ name: "Alice", roleName: "Speaker" }], contributor: [{ name: "Desk", roleName: "Editor" }] },
    });
    await humanJaBlob.upload();
    await enBlob.upload();

    await h.engine.settled();
    await h.root.cities.settled();
    await h.engine.settled();

    expect(translateCalls).not.toContain("zh-Hant");
    expect(translateCalls).not.toContain("ja");
    expect(translateCalls).not.toContain("en");

    const cityArts = h.listCityRecords(DeckArticles.type);
    const cityArtLangs = new Set(cityArts.map((r) => String(r.body.lang)));
    expect(cityArtLangs.has("ja")).toBe(false);
    expect(cityArtLangs.has("en")).toBe(false);
    for (const code of DEFAULT_EDITION_LANGS) {
      if (code === "en" || code === "ja") continue;
      expect(cityArtLangs.has(code)).toBe(true);
      const roles = code === "zh-Hant" ? ["Translation", "Script conversion"] : ["Translation"];
      expect(cityArts.find((r) => r.body.lang === code)?.body.agent).toEqual(
        roles.map((roleName) => ({ name: "Archive", roleName, operator: { type: "Organization", did: h.cityDid } })),
      );
    }

    const hantRec = cityArts.find((r) => r.body.lang === "zh-Hant");
    const hantBytes = hantRec ? await h.readBlob(String(hantRec.body.file)) : undefined;
    const hantJson = hantBytes ? cleanManuscript(JSON.parse(fromUtf8(hantBytes) ?? "{}")) : undefined;
    expect(hantRec?.body).toMatchObject({
      creator: [{ name: "Alice", roleName: "Speaker" }],
      contributor: [{ name: "Desk", roleName: "Editor" }],
    });
    expect(hantJson?.subtitle).toContain("簡體譯文（標籤與數據）");
    const paragraph = hantJson?.sections[0]?.paragraphs[0];
    expect(paragraph?.text).not.toContain("**");
    expect(paragraph?.marks?.map(([start, end]) => paragraph.text.slice(start, end))).toEqual(["Chronic suppression"]);
    expect(hantJson?.sections[0]?.paragraphs[1]).toMatchObject({
      kind: "figure",
      slide: 1,
      text: "",
      alt: expect.stringContaining("簡體譯文"),
    });
    expect(hantJson?.title).toContain("簡體譯文（標籤與數據）");
  });

  test("auto-attaches a single landscape Slides deck while ignoring portrait A4 summary PDFs, and records a conflict when >= 2 Slides decks coexist", async () => {
    const translateCalls: string[] = [];
    const h = await setupHarness({ translateCalls });

    const trBytes = transcriptBytes({ segs: [{ t: 1_000, d: 3_000, sp: "1", text: "Slide one introduction." }] });
    const trBlob = h.makeBlob(trBytes);
    const pdfBytes = utf8("%PDF-1.7\n1 0 obj << /Type /Pages /Count 3 >> endobj\n");
    const pdfBlob = h.makeBlob(pdfBytes, "application/pdf");
    const coverBlob = h.makeBlob(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), "image/jpeg");

    const evSingle = `${h.coordinator.did}~ev-single-slide`;
    await h.deliver(h.speaker, Takes.type, "tk-single", {
      event: evSingle,
      title: "Recording · Longevity Session",
      start: 2_000_000,
      end: 2_120_000,
      text: { file: trBlob.cid.toString(), size: trBytes.byteLength, blob: trBlob.ref },
    });
    await trBlob.upload();

    await h.deliver(h.speaker, FileMaterials.type, "portrait-handout", {
      kind: "file",
      title: "9-Page Portrait Notes",
      event: evSingle,
      pages: 9,
      file: {
        cid: pdfBlob.cid.toString(),
        type: "application/pdf",
        size: pdfBytes.byteLength,
        name: "notes-9p.pdf",
        blob: pdfBlob.ref,
      },
      cover: {
        cid: coverBlob.cid.toString(),
        type: "image/jpeg",
        size: 4,
        w: 595,
        h: 842,
        blob: coverBlob.ref,
      },
    });
    await pdfBlob.upload();
    await coverBlob.upload();
    await h.engine.settled();
    await h.root.cities.settled();
    expect(h.listCityRecords(DeckMaterials.type)).toHaveLength(0);

    await h.deliver(h.speaker, FileMaterials.type, "landscape-slides", {
      kind: "file",
      title: "41-Page Talk Slides",
      event: evSingle,
      pages: 41,
      file: {
        cid: pdfBlob.cid.toString(),
        type: "application/pdf",
        size: pdfBytes.byteLength,
        name: "talk-41p.pdf",
        blob: pdfBlob.ref,
      },
      cover: {
        cid: coverBlob.cid.toString(),
        type: "image/jpeg",
        size: 4,
        w: 1920,
        h: 1080,
        blob: coverBlob.ref,
      },
    });
    await h.engine.settled();
    await h.root.cities.settled();
    await h.engine.settled();

    const decks = h.listCityRecords(DeckMaterials.type);
    expect(decks).toHaveLength(1);
    expect(decks[0]?.body).toMatchObject({
      title: "Longevity Session",
      pages: 41,
      take: `${h.speaker.did}~tk-single`,
      event: evSingle,
    });
    const flips = h.listCityRecords(DeckFlips.type);
    expect(flips).toHaveLength(1);
    expect(h.engine.store.getSlideConflict(evSingle)).toBeUndefined();

    const evConflict = `${h.coordinator.did}~ev-multi-slides`;
    await h.deliver(h.speaker, Takes.type, "tk-conflict", {
      event: evConflict,
      title: "Panel Session",
      start: 3_000_000,
      end: 3_120_000,
      text: { file: trBlob.cid.toString(), size: trBytes.byteLength, blob: trBlob.ref },
    });
    for (const key of ["deck-a", "deck-b"]) {
      await h.deliver(h.speaker, FileMaterials.type, key, {
        kind: "file",
        title: `Panel Slides ${key}`,
        event: evConflict,
        pages: 20,
        file: {
          cid: pdfBlob.cid.toString(),
          type: "application/pdf",
          size: pdfBytes.byteLength,
          name: `${key}.pdf`,
          blob: { $type: "blob", ref: pdfBlob.cid, mime: "application/pdf", size: pdfBytes.byteLength },
        },
        cover: {
          cid: coverBlob.cid.toString(),
          type: "image/jpeg",
          size: 4,
          w: 1920,
          h: 1080,
          blob: { $type: "blob", ref: coverBlob.cid, mime: "image/jpeg", size: 4 },
        },
      });
    }
    await h.engine.settled();

    expect(h.listCityRecords(DeckMaterials.type)).toHaveLength(1);
    const conflict = h.engine.store.getSlideConflict(evConflict);
    expect(conflict?.takeRef).toBe(`${h.speaker.did}~tk-conflict`);
    expect(conflict?.slideRefs).toEqual([`${h.speaker.did}~deck-a`, `${h.speaker.did}~deck-b`]);
  });
});

export async function boardFixture() {
  const h = await setupHarness({ translateCalls: [] });
  const board = h.root.venueBoard;
  const stop = board.manage(() => true);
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
  return { h, board, data, m, ref, stop };
}

describe("city workflow replay handoff", () => {
  test("shows one read-only editorial update per finished public event, with only a visible replay link", async () => {
    const { h, board, m, data, ref } = await boardFixture();
    const end = Number(data.event.end);
    const read = () => board.editorial?.(end - 1);
    await h.deliver(h.coordinator, Events.type, "future", { ...data.event, end: Date.now() + 3_600_000 });
    await h.deliver(h.coordinator, Events.type, "live", { ...data.event, state: "live" });
    await h.deliver(h.coordinator, Events.type, "declined", data.event);
    await h.deliver(h.coordinator, "ev/review", `${h.coordinator.did}~declined`, { ok: false });
    const expected = [{ event: ref, title: data.event.title, replay: "ready", href: m.href, updatedAt: expect.any(Number) }];
    expect(read()).toEqual(expected);
    expect(board.editorial?.(end)).toEqual([]);
    const open = vi.spyOn(h.root.records, "openBlob");
    expect(read()).toEqual(expected);
    expect(open).not.toHaveBeenCalled();
    open.mockRestore();
    expect(h.listCityRecords(DeckMaterials.type)).toHaveLength(0);
    await h.deliver(h.speaker, Takes.type, "second", { ...data.take, title: "Second recording" });
    expect(read()).toHaveLength(1);
    await h.deliver(h.speaker, Marks.type, `${h.speaker.did}~tape-second`, { to: "mine" });
    expect(read()).toEqual(expected);
    await h.deliver(h.speaker, Marks.type, `${h.speaker.did}~tape-recording`, { to: "mine" });
    expect(read()).toEqual([{ event: ref, title: data.event.title, replay: "waiting", href: "", updatedAt: end }]);
    await h.deliver(h.coordinator, Edits.type, ref, { ...data.event, scope: "polis" });
    expect(read()).toEqual([]);
  });

  test("keeps legacy pairing off, verifies public evidence and hands off one canonical replay", async () => {
    const { h, board, m } = await boardFixture();
    expect(JSON.parse(m.evidence)).toMatchObject({
      transcript: [{ t: 0 }, { t: 10000 }],
      candidates: [{ pages: [{ page: 1 }, { page: 2, text: "The blue curve shows a 23 percent change." }] }],
    });
    await expect(board.attach(m.id, m.version, () => false)).rejects.toThrow();
    expect(h.listCityRecords(DeckMaterials.type)).toHaveLength(0);
    const first = await board.attach(m.id, m.version, () => true);
    expect(first.href).toMatch(/^\/archive\/b\/river-readings-/);
    expect(first.evidence).toContain("River readings slides");
    expect(first.evidence).toContain("Page 1 at 0:00");
    expect(first.evidence).toContain("Page 2 at 0:10");
    expect(first.evidence).toContain("The river sensors record hourly readings.");
    expect(first.evidence).not.toContain("did:zu:");
    expect(first.evidence.length).toBeLessThan(450);
    const [published] = await board.scan(0);
    expect(published).toMatchObject({ state: "attached", version: m.version, href: first.href });
    expect(board.editorial?.(0)).toMatchObject([{ replay: "ready", href: first.href }]);
    expect(await board.attach(m.id, m.version, () => true)).toEqual(first);
    expect(h.listCityRecords(DeckMaterials.type)).toHaveLength(1);
    expect(h.listCityRecords(DeckMaterials.type)[0]?.body).toMatchObject({ take: m.id, pages: 2 });
    expect(h.listCityRecords(DeckFlips.type)[0]?.body).toMatchObject({
      src: "auto",
      flips: [
        { page: 1, t: 0 },
        { page: 2, t: 10000 },
      ],
    });
    const key = h.listCityRecords(DeckMaterials.type)[0]?.key;
    await h.deliver(h.coordinator, DeckFlips.type, `${h.cityDid}~${key}`, { src: "hand", flips: [{ page: 2, t: 0 }], end: 20000 });
    expect((await board.scan(0))[0]?.state).toBe("locked");
    await expect(board.attach(m.id, m.version, () => true)).rejects.toThrow();
  });

  test("fails closed when a second slide deck arrives, a source is hidden or an event changes visibility", async () => {
    const { h, board, m, data, ref } = await boardFixture();
    await h.deliver(h.speaker, FileMaterials.type, "private", { ...data.slide, title: "Private draft", private: true });
    expect((await board.scan(0))[0]?.evidence).not.toContain("Private draft");
    await h.deliver(h.speaker, FileMaterials.type, "second", { ...data.slide, title: "A different version" });
    const [conflict] = await board.scan(0);
    expect(conflict?.state).toBe("conflict");
    expect(conflict?.version).not.toBe(m.version);
    await expect(board.attach(m.id, m.version, () => true)).rejects.toThrow();
    await h.deliver(h.coordinator, Edits.type, ref, { ...data.event, scope: "polis" });
    expect(await board.scan(0)).toEqual([]);
    await h.deliver(h.coordinator, Edits.type, ref, { ...data.event, scope: "public" });
    await h.deliver(h.speaker, Marks.type, `${h.speaker.did}~tape-recording`, { to: "mine" });
    expect(await board.scan(0)).toMatchObject([{ id: ref, state: "missing" }]);
    expect(h.listCityRecords(DeckMaterials.type)).toHaveLength(0);
  });

  test("opens the original and delivered routes as one public Archive replay with timed slides and transcript", async () => {
    const { h, board, m } = await boardFixture();
    const output = await board.attach(m.id, m.version, () => true);
    const { cityDid: did } = h,
      storage = h.root.records.storage;
    const takes = selectRecords(storage, did, Takes.type, Takes.fits);
    const text = takes[0]?.body.text;
    const bytes = text && (await h.readBlob(text.file));
    const transcript = bytes && readTranscript(bytes);
    if (!transcript || !text) throw new Error("Expected a transcript.");
    const world = fold(
      { did, label: "Test", residents: [h.speaker.did, h.coordinator.did], coordinators: [h.coordinator.did] },
      {
        decks: selectRecords(storage, did, DeckMaterials.type, DeckMaterials.fits),
        flips: selectRecords(storage, did, DeckFlips.type, DeckFlips.fits),
        files: selectRecords(storage, did, FileMaterials.type, FileMaterials.fits),
        channels: [],
        items: [],
        connects: [],
        edits: [],
        sharers: [],
        marks: [],
        hides: [],
        comments: [],
        calendar: [],
        tapes: { takes, transcripts: new Map([[text.file, transcript]]), translations: new Map() },
      },
      { tz: "UTC", waiting: () => false },
    );
    const blocks = new Map(
      [...world.blocks].map(([id, b]) => [
        id,
        {
          ...b,
          inCity: true,
          may: { see: visible(world, b, ""), talk: false, share: false, open: false, hide: false, drop: false, mine: false },
        },
      ]),
    );
    const key = (href: string) => resolveBlockId({ blocks }, href.split("/").at(-1) ?? "");
    const replay = blocks.get(key(output.href));
    expect(replay).toMatchObject({
      kind: "deck",
      take: m.id,
      pages: 2,
      may: { see: true },
      creator: [{ name: "Presenter" }],
      flip: {
        src: "auto",
        flips: [
          { t: 0, page: 1 },
          { t: 10000, page: 2 },
        ],
      },
    });
    expect(key(m.href)).toEqual(replay?.id);
    const tape = world.tapes.get(m.id);
    expect(tape?.names.get("1")).toBe("Presenter");
    expect(tape?.dur).toBe(20000);
    expect(tape?.segs.map((s) => s.t)).toEqual([0, 10000]);
    expect(tape?.parts[0]?.mime).toBe("audio/wav");
    expect([...blocks.values()].filter((b) => b.take === m.id && !b.supersededBy && b.may.see)).toHaveLength(1);
  });

  test("lists ended public events with no public recording, without exposing a withdrawn take", async () => {
    const { h, board, m, data, ref } = await boardFixture();
    await h.deliver(h.speaker, Marks.type, m.id, { to: "mine" });
    await h.deliver(h.coordinator, Events.type, "future", { ...data.event, start: Date.now() + 100000, end: Date.now() + 200000 });
    const list = await board.scan(0);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ state: "missing", id: ref, title: data.event.title, href: expect.stringMatching(/^\/events\//) });
    expect(list[0]?.evidence).not.toContain(m.id);
  });

  test("resumes a partial deck write after permission returns, without redelivering it", async () => {
    const { h, board, m, stop } = await boardFixture();
    await expect(board.attach(m.id, m.version, () => h.listCityRecords(DeckMaterials.type).length === 0)).rejects.toThrow();
    const before = h.listCityRecords(DeckMaterials.type);
    expect(before).toHaveLength(1);
    expect(h.listCityRecords(DeckFlips.type)).toHaveLength(0);
    stop();
    const resumed = board.manage(() => true);
    stop();
    await board.attach(m.id, m.version, () => true);
    expect(h.root.records.storage.existing(h.cityDid)?.atPath(DeckMaterials.type, before[0]?.key ?? "")).toHaveLength(1);
    expect(h.listCityRecords(DeckFlips.type)).toHaveLength(1);
    resumed();
  });

  test("does not disclose or act on clock-deferred changes to public material", async () => {
    const { h, board, m, data } = await boardFixture();
    await h.deliver(h.speaker, FileMaterials.type, "slides", { ...data.slide, title: "Scheduled version" }, Date.now() + 900000);
    const rows = await board.scan(0);
    expect(rows).toEqual([m]);
  });

  test("refuses withdrawn authority and a changed source, even while work is queued", async () => {
    const { h, board, m, data, stop } = await boardFixture();
    await h.deliver(h.speaker, FileMaterials.type, "slides", { ...data.slide, title: "Updated deck" });
    const [changed] = await board.scan(0);
    if (!changed) throw new Error("Missing replay");
    expect(changed.version).not.toBe(m.version);
    await expect(board.attach(m.id, m.version, () => true)).rejects.toThrow();
    stop();
    await expect(board.attach(m.id, changed.version, () => true)).rejects.toThrow();
    await h.engine.settled();
    expect(h.listCityRecords(DeckMaterials.type)).toHaveLength(0);
  });
});
