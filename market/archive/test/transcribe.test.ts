import { readTranscript, transcriptBytes, translationBytes, unwrapOutcome } from "@pol/app-kit";
import { type FakeService, start } from "@pol/app-kit/testing";
import { describe, expect, test, vi } from "vitest";
import { readCaptions } from "../src/captions.ts";
import { idOf } from "../src/fold.ts";
import * as archive from "../src/index.ts";
import type { Archive, ArchiveModel } from "../src/model.ts";
import { type ArchiveDriver, driveArchive } from "./cmd-driver.ts";

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const ALICE = "did:zu:alice";
const COORD = "did:zu:coord";
const NOW = Date.UTC(2026, 11, 2, 12, 0);
const EVENT = idOf(`${HOST}~ev1`);
const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);
const MP3 = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x10]);
const TOKENS = [
  { text: "Hello", start: 0, end: 400, speaker: "1" },
  { text: " world.", start: 400, end: 900, speaker: "1" },
  { text: " Next", start: 2000, end: 2400, speaker: "2" },
  { text: " one.", start: 2400, end: 2900, speaker: "2" },
];

interface Stt {
  readonly fake: FakeService;
  readonly started: Record<string, unknown>[];
  finish(): void;
}

function stt(hold = false): Stt {
  const started: Record<string, unknown>[] = [];
  let finish = (): void => {};
  const done = hold ? new Promise<void>((ok) => (finish = ok)) : Promise.resolve();
  const fake: FakeService = async (call, input) => {
    if (call === "start") {
      started.push(input);
      return { job: `job-${started.length}` };
    }
    if (call === "get") {
      await done;
      return { done: true, text: "Hello world. Next one.", tokens: TOKENS };
    }
    return {};
  };
  return { fake, started, finish: () => finish() };
}

function open(options: { me?: string; services?: Record<string, FakeService> } = {}) {
  const device = start(archive, {
    me: options.me ?? ALICE,
    residents: [HOST, ALICE, COORD],
    now: NOW,
    ...(options.services ? { services: options.services } : {}),
  });
  device.office("coordinator", [COORD]);
  device.seed(HOST, {
    type: "ev/event",
    key: "ev1",
    to: CITY,
    at: NOW - 100_000_000,
    body: {
      title: "Pain, Posture and the Nervous System",
      about: "",
      start: NOW - 3_600_000,
      end: NOW,
      place: "4Seas",
      tz: "Asia/Bangkok",
    },
  });
  device.seed(COORD, { type: "ev/review", key: `${HOST}~ev1`, to: CITY, at: NOW - 99_000_000, body: { ok: true } });
  const api = driveArchive(device.model<ArchiveModel>("archive"));
  const read = async (): Promise<Archive> => {
    device.online(true);
    await device.settle();
    return api.sources.archive.getSnapshot();
  };
  return { device, api, read };
}

async function until(read: () => Promise<Archive>, ok: (w: Archive) => boolean): Promise<Archive> {
  let w = await read();
  for (let i = 0; i < 50 && !ok(w); i++) w = await read();
  return w;
}

async function deckWithAudio(api: ArchiveDriver, read: () => Promise<Archive>): Promise<string> {
  await read();
  const deckId = await api.addDeck(EVENT, {
    title: "Pain, Posture and the Nervous System",
    bytes: PDF,
    type: "application/pdf",
    name: "talk.pdf",
    pages: 15,
    audio: { bytes: MP3, mime: "audio/mpeg", dur: 3_133_000, name: "talk.mp3" },
  });
  const take = (await read()).blocks.get(deckId ?? "")?.take;
  if (!take) throw new Error("expected the deck's take");
  return take;
}

async function partial(service: FakeService) {
  const app = open({ services: { stt: service } });
  const { device, api, read } = app;
  const takeId = `${ALICE}~split`;
  const json = async (bytes: Uint8Array) => {
    const kept = await device.ctx.files.put(bytes, "application/json");
    return { file: kept.cid, size: bytes.length, blob: kept.ref };
  };
  const parts = await Promise.all(
    [0, 1, 2, 3].map(async (n) => {
      const kept = await device.ctx.files.put(new Uint8Array([...MP3, n]), "audio/mpeg");
      return { n, t0: n * 90_000, dur: 90_000, file: kept.cid, size: kept.size, blob: kept.ref, lv: "", mime: "audio/mpeg" };
    }),
  );
  const segs = [
    { t: 0, d: 90_000, sp: "1", text: "Opening" },
    { t: 180_000, d: 90_000, sp: "1", text: "Overview" },
  ];
  const text = await json(transcriptBytes({ segs, tr: [{ t: 0, text: "Opening caption" }] }));
  const zh = await json(
    translationBytes({
      lang: "zh",
      segs: [
        { t: 0, text: "开场" },
        { t: 180_000, text: "概述" },
      ],
    }),
  );
  const body = {
    title: "Session",
    event: `${HOST}~ev1`,
    start: NOW - 370_000,
    end: NOW - 10_000,
    text,
    parts,
    speakers: [{ sp: "1", name: "Author" }],
    translations: [{ lang: "zh", ...zh }],
  };
  device.seed(ALICE, { type: "tape/take", key: "split", at: NOW - 10_000, to: CITY, body });
  await read();
  await api.loadTapes?.([takeId]);
  const run = (mode: "fill" | "replace" | "restore") => unwrapOutcome(api.commands.transcribe.run({ takeId, mode }));
  return { ...app, body, run, takeId, segs };
}

function reopen(from: ReturnType<typeof open>, service?: FakeService) {
  const next = open(service ? { services: { stt: service } } : {});
  for (const [path, value] of from.device.kept) next.device.kept.set(path, value);
  for (const [cid, f] of from.device.files) next.device.files.set(cid, f);
  for (const record of from.device.records("tape/take")) {
    const h = record.header;
    if (record.body)
      next.device.seed(h.by, { type: h.type, key: h.key, ...(h.to ? { to: h.to } : {}), at: Number(h.at), body: record.body });
  }
  return next;
}

describe("recording editions", () => {
  const mixed: FakeService = async (call) =>
    call === "start"
      ? { job: "mixed" }
      : {
          done: true,
          tokens: [
            { text: "Um, 今天 we meet.", start: 150, end: 900, speaker: "1" },
            { text: "对, at noon.", start: 2100, end: 2900, speaker: "2" },
          ],
        };

  const inputOf = (input: unknown) => {
    const serialized = JSON.stringify(input);
    return {
      lang: /目标语言：([\w-]+)/.exec(serialized)?.[1],
      times: [...serialized.matchAll(/\[(\d+)\] /g)].map((m) => Number(m[1])),
    };
  };
  const audio = { kind: "audio", bytes: MP3, type: "audio/mpeg", dur: 3000, name: "talk.mp3" } as const;
  const upload = async (api: ArchiveDriver, read: () => Promise<Archive>, priv = false) => {
    await read();
    const id = await api.addItem(EVENT, audio, priv);
    const takeId = (await read()).blocks.get(id)?.take;
    if (!takeId) throw new Error("Missing audio");
    return takeId;
  };

  test.each(["standalone", "slides"])("%s uploads keep mixed speech and generate two edited, timed editions once", async (kind) => {
    const requests: ReturnType<typeof inputOf>[] = [];
    const { api, read, device } = open({
      services: {
        stt: mixed,
        ai: async (_, input) => {
          const request = inputOf(input);
          requests.push(request);
          const texts = request.lang === "en" ? ["We meet today.", "Yes, at noon."] : ["今天见面。", "对，正午。"];
          return { text: JSON.stringify({ segs: request.times.map((t, i) => ({ t, text: texts[i] })) }), cut: false };
        },
      },
    });
    const takeId = kind === "slides" ? await deckWithAudio(api, read) : await upload(api, read);
    const done = await until(read, (w) => w.tapes.get(takeId)?.langs.size === 2);
    const tape = done.tapes.get(takeId);
    expect(tape?.segs.map(({ t, text }) => [t, text])).toEqual([
      [150, "Um, 今天 we meet."],
      [2100, "对, at noon."],
    ]);
    expect(requests).toEqual([
      { lang: "en", times: [150, 2100] },
      { lang: "zh-Hans", times: [150, 2100] },
    ]);
    expect(tape?.langs.get("en")?.get(150)).toEqual({ text: "We meet today.", of: "Um, 今天 we meet." });
    expect(tape?.langs.get("zh-Hans")?.get(2100)).toEqual({ text: "对，正午。", of: "对, at noon." });
    expect(await api.translateTake(takeId, "zh")).toEqual({ done: 0, total: 0 });
    await api.loadTapes([takeId]);
    expect(requests).toHaveLength(2);
    expect(device.records("arc/tr")).toHaveLength(2);
    device.dispose();
  });

  test("partial replies save only returned lines, concurrent retries share one request and other languages need a write", async () => {
    const requests: ReturnType<typeof inputOf>[] = [];
    const { api, read, device } = open({ services: { stt: mixed } });
    const id = await upload(api, read);
    await until(read, (w) => w.tapes.get(id)?.text === true);
    device.serve("ai", async (_, input) => {
      const req = inputOf(input);
      requests.push(req);
      const times = requests.length === 1 ? req.times.slice(0, 1) : req.times;
      return { text: JSON.stringify({ segs: times.map((t) => ({ t, text: `Texte ${t}` })) }), cut: false };
    });
    await api.loadTapes([id]);
    await read();
    expect(requests).toEqual([]);
    expect(await api.translateTake(id, "fr")).toEqual({ done: 1, total: 2 });
    expect((await read()).tapes.get(id)?.langs.get("fr")?.size).toBe(1);
    await Promise.all([api.translateTake(id, "fr"), api.translateTake(id, "fr")]);
    expect(requests).toEqual([
      { lang: "fr", times: [150, 2100] },
      { lang: "fr", times: [2100] },
    ]);
    expect((await read()).tapes.get(id)?.langs.get("fr")?.size).toBe(2);
    device.dispose();
  });

  test("private audio is not submitted to city speech or translation services", async () => {
    const speech = stt();
    const ai = vi.fn(async () => ({ text: "{}", cut: false }));
    const { api, read, device } = open({ services: { stt: speech.fake, ai } });
    const id = await upload(api, read, true);
    await read();
    expect(speech.started).toHaveLength(0);
    await expect(api.translateTake(id, "en")).rejects.toThrow("permission");
    expect(ai).not.toHaveBeenCalled();
    device.dispose();
  });

  const slides = { title: "Demo", bytes: PDF, name: "deck.pdf", type: "application/pdf", pages: 2 };

  test.each(["private", "hide", "drop", "private deck", "presentation link"])(
    "adding public event materials never transcribes restricted audio (%s)",
    async (source) => {
      const speech = stt();
      const { api, read, device } = open({ services: { stt: speech.fake } });
      await read();
      const id =
        source === "private deck"
          ? await api.addDeck(EVENT, { ...slides, title: "Private", audio: { ...audio, mime: audio.type } }, true)
          : await api.addItem(EVENT, audio, true);
      const take = (await read()).blocks.get(id)?.take;
      if (!take) throw new Error("Missing recording");
      device.tick(5000);
      if (source === "hide" || source === "drop") {
        await api.mark(id, "open");
        device.tick(100);
        await api.mark(id, source);
      }
      const added =
        source === "presentation link"
          ? await api.addItem(EVENT, { kind: "link", url: "https://docs.google.com/presentation/d/deck-id/edit" })
          : await api.addDeck(EVENT, slides, false);
      const after = await read();
      expect(after.blocks.get(added)?.take).toBe("");
      expect(speech.started).toHaveLength(0);
      expect(after.tapes.get(take)?.segs).toHaveLength(0);
      expect(after.tapes.get(take)?.text).toBeUndefined();
      expect(after.stt?.has(take)).not.toBe(true);
      device.dispose();
    },
  );

  test("an owner can explicitly transcribe a private recording without starting editions", async () => {
    const speech = stt();
    const ai = vi.fn(async () => ({ text: "{}", cut: false }));
    const { api, read, device } = open({ services: { stt: speech.fake, ai } });
    const id = await upload(api, read, true);
    await api.transcribeTake(id);
    expect(speech.started).toHaveLength(1);
    expect((await read()).tapes.get(id)?.text).toBe(true);
    expect(ai).not.toHaveBeenCalled();
    device.dispose();
  });

  test("a public deck still fills the only public recording at the event", async () => {
    const { api, read, device } = open();
    const id = await upload(api, read);
    device.tick(5000);
    const speech = stt();
    device.serve("stt", speech.fake);
    await api.addDeck(EVENT, slides);
    const after = await until(read, (w) => w.tapes.get(id)?.text === true);
    expect(speech.started).toHaveLength(1);
    expect(after.tapes.get(id)?.segs).toHaveLength(2);
    device.dispose();
  });

  test.each(["retry", "start", "get", "save"])("stops automatic transcription if visibility changes during %s", async (phase) => {
    const calls: string[] = [];
    const ai = vi.fn(async () => ({ text: "{}", cut: false }));
    const { api, read, device } = open({ services: { ai } });
    const restrict = async () => {
      const card = [...api.sources.archive.getSnapshot().blocks.values()].find((b) => b.kind === "audio");
      if (!card) throw new Error("Missing recording");
      device.seed(ALICE, { type: "arc/mark", key: card.ref, to: CITY, at: NOW + 6000, body: { to: "mine" } });
      await read();
    };
    device.serve("stt", async (action) => {
      calls.push(action);
      if (phase === "retry" && calls.length === 1) {
        await restrict();
        throw new Error("Busy");
      }
      if (phase === action) await restrict();
      if (action === "start") return { job: "one" };
      if (phase === "save") {
        const put = device.ctx.files.put;
        vi.spyOn(device.ctx.files, "put").mockImplementationOnce(async (...args) => {
          await restrict();
          return put(...args);
        });
      }
      return { done: true, tokens: TOKENS };
    });
    const id = await upload(api, read);
    const after = await until(read, (w) => w.stt?.get(id) !== "");
    expect(calls).toEqual(phase === "start" || phase === "retry" ? ["start"] : ["start", "get"]);
    expect(after.tapes.get(id)?.segs).toHaveLength(0);
    expect(after.tapes.get(id)?.text).toBeUndefined();
    if (phase !== "retry") {
      await api.transcribeTake(id);
      expect(calls.filter((action) => action === "start")).toHaveLength(1);
      expect((await read()).tapes.get(id)?.segs).toHaveLength(2);
    }
    expect(ai).not.toHaveBeenCalled();
    device.dispose();
  });

  test("reopening a now-private recording waits for an explicit retry and reuses its speech job", async () => {
    const held = stt(true);
    const one = open({ services: { stt: held.fake } });
    const id = await upload(one.api, one.read);
    const card = [...(await one.read()).blocks.values()].find((b) => b.kind === "audio" && b.take === id);
    if (!card) throw new Error("Missing recording");
    expect(held.started).toHaveLength(1);
    one.device.dispose();
    held.finish();
    const speech = vi.fn(stt().fake);
    const two = reopen(one, speech);
    two.device.seed(ALICE, { type: "arc/mark", key: card.ref, to: CITY, at: NOW + 5000, body: { to: "mine" } });
    expect((await two.read()).blocks.get(card.id)?.private).toBe(true);
    expect(speech).not.toHaveBeenCalled();
    await two.api.transcribeTake(id);
    expect(speech.mock.calls.map(([action]) => action)).toEqual(["get"]);
    expect((await two.read()).tapes.get(id)?.segs).toHaveLength(2);
    two.device.dispose();
  });

  test("manual transcription of an older recording does not start paid editions", async () => {
    const ai = vi.fn(async () => ({ text: "{}", cut: false }));
    const { api, read, device } = open({ services: { ai } });
    const id = await upload(api, read);
    device.serve("stt", mixed);
    await api.transcribeTake(id);
    await read();
    expect(ai).not.toHaveBeenCalled();
    expect((await read()).tapes.get(id)?.segs).toHaveLength(2);
    device.dispose();
  });

  test("retries a missing line and a temporary failure once on upload", async () => {
    const requests: ReturnType<typeof inputOf>[] = [];
    const { api, read, device } = open({
      services: {
        stt: mixed,
        ai: async (_, input) => {
          const req = inputOf(input);
          const first = !requests.some((row) => row.lang === req.lang);
          requests.push(req);
          if (req.lang === "zh-Hans" && first) throw Object.assign(new Error("Busy"), { word: "busy" });
          const times = first ? req.times.slice(0, 1) : req.times;
          return { text: JSON.stringify({ segs: times.map((t) => ({ t, text: `Line ${t}` })) }), cut: false };
        },
      },
    });
    const id = await upload(api, read);
    const w = await until(read, (x) => x.tapes.get(id)?.langs.get("zh-Hans")?.size === 2);
    expect(w.tapes.get(id)?.langs.get("en")?.size).toBe(2);
    expect(requests.filter((req) => req.lang === "en").map((req) => req.times)).toEqual([[150, 2100], [2100]]);
    expect(requests.filter((req) => req.lang === "zh-Hans")).toHaveLength(2);
    expect(w.editionRetries?.has(id)).not.toBe(true);
    device.dispose();
  });

  test.each(["full", "offline"])(
    "a persistent %s response leaves a manual retry and no charges from reading or reopening",
    async (word) => {
      const calls: string[] = [];
      const fail: FakeService = async (_, input) => {
        calls.push(inputOf(input).lang ?? "");
        throw Object.assign(new Error(word), { word });
      };
      const one = open({ services: { stt: mixed, ai: fail } });
      const id = await upload(one.api, one.read);
      const paused = await until(one.read, (w) => w.editionRetries?.has(id) === true);
      expect(paused.editionRetries?.get(id)).toEqual(["en", "zh-Hans"]);
      const attempts = calls.length;
      expect(attempts).toBe(word === "full" ? 1 : 4);
      one.device.dispose();
      const two = reopen(one);
      two.device.serve("ai", fail);
      await two.read();
      await two.api.loadTapes([id]);
      expect((await two.read()).editionRetries?.get(id)).toEqual(["en", "zh-Hans"]);
      expect(calls).toHaveLength(attempts);
      two.device.serve("ai", async (_, input) => ({
        text: JSON.stringify({ segs: inputOf(input).times.map((t) => ({ t, text: `Line ${t}` })) }),
        cut: false,
      }));
      await two.api.translateTake(id, "en");
      expect((await two.read()).editionRetries?.get(id)).toEqual(["zh-Hans"]);
      await two.api.translateTake(id, "zh");
      expect((await two.read()).editionRetries?.has(id)).not.toBe(true);
      expect(two.device.kept.get("arc/pref\u0000stt")).toEqual({ stt: [] });
      two.device.dispose();
    },
  );

  const articleBytes = (lang: string) =>
    new TextEncoder().encode(
      JSON.stringify({
        lang,
        title: "Title",
        lead: "Lead",
        sections: [{ title: "Chapter", t: 0, slide: 1, paragraphs: [{ t: 0, text: "Paragraph." }] }],
      }),
    );

  test("uploading, translating and opening a selected deck never download unrelated manuscripts", async () => {
    const { api, read, device } = open({
      services: {
        stt: mixed,
        ai: async (_, input) => ({
          text: JSON.stringify({ segs: inputOf(input).times.map((t) => ({ t, text: `Line ${t}` })) }),
          cut: false,
        }),
      },
    });
    await read();
    const cards = new Map<string, Uint8Array>();
    const addRemote = (key: string, deck: string, lang: string) => {
      const file = `remote-${key}`;
      const bytes = articleBytes(lang);
      cards.set(file, bytes);
      device.seed(ALICE, { type: "arc/article", key, to: CITY, at: NOW + 1000, body: { deck, lang, file, size: bytes.length } });
    };
    const local = device.ctx.files.read;
    const fetches: string[] = [];
    vi.spyOn(device.ctx.files, "read").mockImplementation(async (cid) => {
      if (cards.has(cid)) {
        fetches.push(cid);
        return cards.get(cid);
      }
      return local(cid);
    });
    const other = await api.addDeck(EVENT, { title: "Other", bytes: PDF, name: "other.pdf", type: "application/pdf", pages: 2 });
    const otherRef = (await read()).blocks.get(other)?.ref;
    if (!otherRef) throw new Error("Missing unrelated deck");
    const unsubscribe = api.sources.archive.subscribe(() => undefined);
    addRemote("other", otherRef, "en");
    const take = await deckWithAudio(api, read);
    const ready = await until(read, (w) => w.tapes.get(take)?.langs.size === 2);
    expect(fetches).toEqual([]);
    const deck = [...ready.blocks.values()].find((b) => b.kind === "deck" && b.take === take);
    if (!deck) throw new Error("Missing deck");
    addRemote("selected", deck.ref, "en");
    addRemote("another-language", deck.ref, "ja");
    await read();
    await api.translateTake(take, "de");
    expect(fetches).toEqual([]);
    await unwrapOutcome(api.commands.translate.run({ takeId: deck.id, part: "article", lang: "fr" }));
    expect(fetches).toEqual(["remote-selected"]);
    await api.loadTapes([take]);
    expect(fetches).toEqual(["remote-selected"]);
    await api.loadTapes([deck.id]);
    expect(fetches).toEqual(["remote-selected", "remote-another-language"]);
    const loadedSnap = await read();
    const loadedRecapId = loadedSnap.blocks.get(deck.id)?.pairedRecapId ?? "";
    expect(loadedSnap.blocks.get(loadedRecapId)?.articles?.get("ja")?.title).toBe("Title");
    await api.loadTapes([take]);
    expect(fetches).not.toContain("remote-other");
    unsubscribe();
    device.dispose();
  });

  test.each(["read", "reply"])("stops article generation when the deck becomes private during %s", async (phase) => {
    const { api, read, device } = open();
    await read();
    const id = await api.addDeck(EVENT, { title: "Session", bytes: PDF, name: "deck.pdf", type: "application/pdf", pages: 2 });
    const deck = (await read()).blocks.get(id)?.ref;
    if (!deck) throw new Error("Missing deck");
    const hide = async () => {
      device.seed(ALICE, { type: "arc/mark", key: deck, to: CITY, at: NOW + 2000, body: { to: "mine" } });
      await read();
    };
    const bytes = articleBytes("en");
    const local = device.ctx.files.read;
    vi.spyOn(device.ctx.files, "read").mockImplementation(async (cid) => {
      if (cid !== "remote-article") return local(cid);
      if (phase === "read") await hide();
      return bytes;
    });
    device.seed(ALICE, {
      type: "arc/article",
      key: "source",
      to: CITY,
      at: NOW + 1000,
      body: { deck, lang: "en", file: "remote-article", size: bytes.length },
    });
    await read();
    let requests = 0;
    device.serve("ai", async (_, input) => {
      requests++;
      if (phase === "reply") await hide();
      return { text: JSON.stringify({ segs: inputOf(input).times.map((t) => ({ t, text: "Line" })) }), cut: false };
    });
    const result = await api.commands.translate.run({ takeId: id, part: "article", lang: "fr" });
    expect(result.ok).toBe(false);
    expect(requests).toBe(phase === "read" ? 0 : 1);
    expect(device.records("arc/article")).toHaveLength(1);
    device.dispose();
  });

  test("resumes the missing edition after reopening an upload, without retranscribing or repeating saved translations", async () => {
    let release = (): void => {};
    const pending = new Promise<void>((resolve) => (release = resolve));
    const one = open({
      services: {
        stt: mixed,
        ai: async (_, input) => {
          const { lang, times } = inputOf(input);
          if (lang === "zh-Hans") await pending;
          return { text: JSON.stringify({ segs: times.map((t) => ({ t, text: `Line ${t}` })) }), cut: false };
        },
      },
    });
    const id = await upload(one.api, one.read);
    await until(one.read, () => one.api.sources.translateProgress?.getSnapshot().get(id)?.lang === "zh-Hans");
    expect(one.api.sources.translateProgress?.getSnapshot().get(id)).toEqual({ lang: "zh-Hans", done: 0, total: 2 });
    one.device.dispose();
    release();
    const requests: ReturnType<typeof inputOf>[] = [];
    const two = reopen(one);
    two.device.serve("ai", async (_, input) => {
      const req = inputOf(input);
      requests.push(req);
      return { text: JSON.stringify({ segs: req.times.map((t) => ({ t, text: `译文 ${t}` })) }), cut: false };
    });
    for (const row of one.device.records("arc/tr")) {
      const h = row.header;
      if (row.body) two.device.seed(h.by, { type: h.type, key: h.key, to: CITY, at: Number(h.at), body: row.body });
    }
    const w = await until(two.read, (x) => x.tapes.get(id)?.langs.size === 2);
    expect(requests).toEqual([{ lang: "zh-Hans", times: [150, 2100] }]);
    expect(w.tapes.get(id)?.langs.get("en")?.get(150)?.text).toBe("Line 150");
    expect(w.tapes.get(id)?.langs.get("zh-Hans")?.get(150)?.text).toBe("译文 150");
    two.device.dispose();
  });

  test("discards a reply when the active account changes", async () => {
    const { api, read, device } = open({ services: { stt: mixed } });
    const id = await upload(api, read);
    await until(read, (w) => w.tapes.get(id)?.text === true);
    device.serve("ai", async () => {
      device.as(COORD, ["coordinator"], true);
      await read();
      return { text: JSON.stringify({ segs: [{ t: 150, text: "Late reply." }] }), cut: false };
    });
    await expect(api.translateTake(id, "en")).rejects.toThrow("permission");
    expect(device.records("arc/tr")).toHaveLength(0);
    device.dispose();
  });

  test.each(["fr", "en"])("a person editing the %s edition during a request takes precedence", async (changed) => {
    const { api, read, device } = open();
    await read();
    const id = await api.addDeck(EVENT, { title: "Slides", bytes: PDF, name: "talk.pdf", type: "application/pdf", pages: 3 });
    const markdown = "# Title\n\nLead\n\n## Chapter @00:00 #2\n\n[00:00] Text";
    await api.saveArticle(id, "en", markdown);
    device.serve("ai", async (_, input) => {
      device.tick(200);
      await api.saveArticle(id, changed, markdown.replace("Title", "Human edit"));
      return { text: JSON.stringify({ segs: inputOf(input).times.map((t) => ({ t, text: "Automatic" })) }), cut: false };
    });
    const result = await api.commands.translate.run({ takeId: id, part: "article", lang: "fr" });
    expect(result).toMatchObject({ ok: false, error: { code: "conflict" } });
    const snapAfter = await read();
    const recapAfter = snapAfter.blocks.get(snapAfter.blocks.get(id)?.pairedRecapId ?? "");
    expect(recapAfter?.articles?.get(changed)?.title).toBe("Human edit");
    if (changed === "en") expect(recapAfter?.articles?.has("fr")).toBe(false);
    device.dispose();
  });

  test("an edited article can be translated on demand without changing its sources or chapter times", async () => {
    const requests: ReturnType<typeof inputOf>[] = [];
    const { api, read, device } = open({
      services: {
        ai: async (_, input) => {
          const req = inputOf(input);
          requests.push(req);
          const text = ["Le titre", "Introduction", "Le chapitre", "Le texte", "Intervenant", "Le dessin"];
          return { text: JSON.stringify({ segs: req.times.map((t, i) => ({ t, text: text[i] })) }), cut: false };
        },
      },
    });
    await read();
    const id = await api.addDeck(EVENT, { title: "Slides", bytes: PDF, name: "talk.pdf", type: "application/pdf", pages: 3 });
    const markdown = "# Title\n\nLead\n\n## Chapter @00:00 #2\n\n> [00:00] Text\n> — Speaker\n\n![Figure](slide:2)";
    await unwrapOutcome(
      api.commands.saveArticle.run({
        id,
        lang: "en",
        markdown,
        creditText: "Speaker",
        agent: [{ name: "Recap Agent", roleName: "Drafting" }],
      }),
    );
    const snapBefore = await read();
    const before = snapBefore.blocks.get(snapBefore.blocks.get(id)?.pairedRecapId ?? "")?.articles?.get("en");
    const run = () => unwrapOutcome(api.commands.translate.run({ takeId: id, part: "article", lang: "fr" }));
    await run();
    const snapDone = await read();
    const recap = snapDone.blocks.get(snapDone.blocks.get(id)?.pairedRecapId ?? "");
    expect(requests[0]?.times).toEqual([0, 1, 2, 3, 4, 5]);
    expect(recap?.articles?.get("en")).toEqual(before);
    expect(recap?.articleCredits?.get("fr")?.creditText).toBe("Speaker");
    expect(recap?.articleCredits?.get("fr")?.agent).toEqual([{ name: "Archive", roleName: "Translation" }]);
    expect(recap?.articleCredits?.get("en")?.agent).toEqual([{ name: "Recap Agent", roleName: "Drafting" }]);
    expect(recap?.articles?.get("fr")).toMatchObject({
      title: "Le titre",
      lead: "Introduction",
      sections: [
        {
          title: "Le chapitre",
          slide: 2,
          t: 0,
          paragraphs: [
            { text: "Le texte", kind: "quote", cite: "Intervenant", t: 0 },
            { text: "Le dessin", kind: "figure", slide: 2, t: 0 },
          ],
        },
      ],
    });
    expect(await run()).toMatchObject({ done: 0, total: 0 });
    expect(requests).toHaveLength(1);
    device.dispose();
  });
});

describe("editing an existing recording transcript", () => {
  test("fills only the internal and trailing holes, preserves captions and translations, and supports undo on this device", async () => {
    const started: unknown[] = [];
    const { read, run, body, takeId, segs, device, api } = await partial(async (action, input) => {
      if (action === "start") {
        started.push(input.ref);
        return { job: String(started.length) };
      }
      return { done: true, tokens: [{ start: 0, end: 90_000, text: "Recovered" }] };
    });
    await run("fill");
    expect(started).toEqual([body.parts[1]?.blob.ref, body.parts[3]?.blob.ref]);
    const after = await read();
    const spoken = after.tapes.get(takeId);
    expect(spoken?.segs.map((s) => s.t)).toEqual([0, 90_000, 180_000, 270_000]);
    expect(spoken?.segs[0]).toEqual(segs[0]);
    expect(spoken?.segs[2]).toEqual(segs[1]);
    expect(spoken?.trText).toEqual([{ t: 0, text: "Opening caption" }]);
    expect(spoken?.langs.get("zh-Hans")?.get(0)?.text).toBe("开场");
    expect(after.undoTranscript?.has(takeId)).toBe(true);
    const sample = await unwrapOutcome(api.commands.compareTranscript.run({ takeId, limit: 1 }));
    expect(sample).toMatchObject({
      previous: 2,
      current: 4,
      changed: 2,
      items: [{ t: 90_000, before: "", after: "Recovered" }],
      nextCursor: "1",
    });
    const next = await unwrapOutcome(api.commands.compareTranscript.run({ takeId, cursor: "1", limit: 1 }));
    expect(next.items).toEqual([{ t: 270_000, before: "", after: "Recovered" }]);
    await run("fill");
    expect(started).toHaveLength(2);
    expect((await read()).tapes.get(takeId)?.revision).toBe(spoken?.revision);
    device.serve("stt", undefined);
    await run("restore");
    expect((await read()).tapes.get(takeId)?.segs).toEqual(segs);
    await run("restore");
    expect((await read()).tapes.get(takeId)?.segs).toEqual(spoken?.segs);
    device.as(COORD, ["coordinator"], true);
    await read();
    await expect(unwrapOutcome(api.commands.compareTranscript.run({ takeId }))).rejects.toThrow("You don’t have permission.");
  });

  test("retranscribes every part but does not attach old translations or speaker names to new sentences", async () => {
    const started: unknown[] = [];
    const { api, read, run, takeId, segs } = await partial(async (action, input) => {
      if (action === "start") {
        started.push(input.ref);
        return { job: String(started.length) };
      }
      return { done: true, tokens: [{ start: 0, end: 90_000, text: input.job === "3" ? "Overview" : "New words" }] };
    });
    await run("replace");
    expect(started).toHaveLength(4);
    const spoken = (await read()).tapes.get(takeId);
    expect(spoken?.segs.map((s) => s.text)).toEqual(["New words", "New words", "Overview", "New words"]);
    expect(spoken?.trText).toEqual([]);
    expect(spoken?.names.size).toBe(0);
    expect(spoken?.langs.get("zh-Hans")?.get(0)).toBeUndefined();
    expect(spoken?.langs.get("zh-Hans")?.get(180_000)?.text).toBe("概述");
    const ref = `${ALICE}~tape-split`;
    const translated = { ref, part: "transcript", lang: "zh-Hans" } as const;
    const unavailable = { ok: false, error: { code: "unavailable" } };
    expect(await api.commands.exportTranscript.run({ id: takeId, format: "srt", lang: "zh-Hans" })).toMatchObject(unavailable);
    expect(await api.commands.exportTranscript.run({ id: takeId, lang: "fr" })).toMatchObject(unavailable);
    expect(await api.commands.readRange.run(translated)).toMatchObject(unavailable);
    expect(await api.commands.readRange.run({ ...translated, fromMs: 180_000, toMs: 270_000 })).toMatchObject({
      ok: true,
      data: { content: expect.stringContaining("概述") },
    });
    await run("restore");
    expect(await api.commands.exportTranscript.run({ id: takeId, format: "vtt", lang: "zh" })).toMatchObject({
      ok: true,
      data: { content: expect.stringContaining("开场") },
    });
    const original = (await read()).tapes.get(takeId);
    expect(original?.segs).toEqual(segs);
    expect(original?.names.get("1")).toBe("Author");
    expect(original?.langs.get("zh-Hans")?.get(0)?.text).toBe("开场");
  });

  test("adding an event deck checks uncovered audio once for its owner and keeps prior captions", async () => {
    const speech = stt();
    const { api, read, takeId, device, segs } = await partial(speech.fake);
    expect(speech.started).toHaveLength(0);
    await api.addDeck(EVENT, { title: "Slides", bytes: PDF, name: "talk.pdf", type: "application/pdf", pages: 4, take: takeId });
    const after = await until(read, (w) => w.checkedTranscript?.has(takeId) === true);
    expect(speech.started).toHaveLength(2);
    expect(after.tapes.get(takeId)?.segs).toEqual(expect.arrayContaining(segs.map((x) => expect.objectContaining(x))));
    device.tick(200);
    await api.addDeck(EVENT, { title: "Slides revision", bytes: PDF, name: "new.pdf", type: "application/pdf", pages: 5, take: takeId });
    await read();
    expect(speech.started).toHaveLength(2);
    device.dispose();
  });

  test("checks silence without changing existing captions and rejects an empty or failed replacement", async () => {
    let fail = false;
    const { run, read, takeId } = await partial(async (action) =>
      action === "start" ? { job: "quiet" } : fail ? { done: true, failed: "failure" } : { done: true, tokens: [] },
    );
    const original = (await read()).tapes.get(takeId);
    await run("fill");
    await expect(run("replace")).rejects.toThrow("No speech was heard in this recording.");
    fail = true;
    await expect(run("replace")).rejects.toThrow("Transcription failed. Try again.");
    expect((await read()).tapes.get(takeId)).toEqual(original);
    expect((await read()).undoTranscript?.has(takeId)).not.toBe(true);
  });

  test("a failed part can be retried without paying for parts already recognized", async () => {
    const started: unknown[] = [];
    const { run, takeId, read, body, segs } = await partial(async (action, input) => {
      if (action === "start") {
        started.push(input.ref);
        return { job: String(started.length) };
      }
      return input.job === "2" ? { done: true, failed: "unavailable" } : { done: true, text: "Additional details" };
    });
    await expect(run("fill")).rejects.toThrow("Transcription failed");
    expect((await read()).tapes.get(takeId)?.segs).toEqual(segs);
    await run("fill");
    expect((await read()).tapes.get(takeId)?.segs).toHaveLength(4);
    expect(started).toEqual([body.parts[1]?.blob.ref, body.parts[3]?.blob.ref, body.parts[3]?.blob.ref]);
  });

  test("a fill resumes after closing the page and can be restored after a second restart without speech services", async () => {
    const first = stt(true);
    const one = await partial(first.fake);
    const { takeId, segs } = one;
    const stopped = expect(one.run("fill")).rejects.toThrow("Transcription stopped");
    await until(one.read, () => first.started.length === 1);
    expect(first.started).toHaveLength(1);
    one.device.dispose();
    first.finish();
    await stopped;
    const again = stt();
    const two = reopen(one, again.fake);
    const checked = await until(two.read, (x) => x.undoTranscript?.has(takeId) === true);
    expect(checked.tapes.get(takeId)?.segs).toHaveLength(6);
    expect(again.started).toHaveLength(1);
    two.device.dispose();
    const three = reopen(two);
    expect((await three.read()).undoTranscript?.has(takeId)).toBe(true);
    await unwrapOutcome(three.api.commands.transcribe.run({ takeId, mode: "restore" }));
    expect((await three.read()).tapes.get(takeId)?.segs).toEqual(segs);
  });

  test("a failed write does not consume the previous restore point on this device", async () => {
    const app = await partial(stt().fake);
    const { takeId, api, run, device, read, segs } = app;
    await run("fill");
    vi.spyOn(device.ctx.store, "write").mockRejectedValueOnce(new Error("Write failed"));
    await expect(api.importTranscript(takeId, "00:01.000 --> 00:02.000\nCaption")).rejects.toThrow();
    expect((await read()).undoTranscript?.has(takeId)).toBe(true);
    device.dispose();
    const again = reopen(app);
    expect((await again.read()).undoTranscript?.has(takeId)).toBe(true);
    await unwrapOutcome(again.api.commands.transcribe.run({ takeId, mode: "restore" }));
    expect((await again.read()).tapes.get(takeId)?.segs).toEqual(segs);
  });

  test("a retry after a failed recording write reuses completed speech jobs", async () => {
    const service = stt();
    const { run, takeId, segs, read, device } = await partial(service.fake);
    vi.spyOn(device.ctx.store, "write").mockRejectedValueOnce(new Error("Write failed"));
    await expect(run("fill")).rejects.toThrow();
    expect((await read()).tapes.get(takeId)?.segs).toEqual(segs);
    await run("fill");
    expect(service.started).toHaveLength(2);
    expect((await read()).tapes.get(takeId)?.segs).toHaveLength(6);
  });

  test("caption imports retain matching translations but drop unbound overlays for edited lines", async () => {
    const { device, api, read, takeId, run } = await partial(stt().fake);
    const bytes = translationBytes({
      lang: "de",
      segs: [
        { t: 0, text: "Einstieg", of: "Opening" },
        { t: 180_000, text: "Überblick" },
      ],
    });
    const kept = await device.ctx.files.put(bytes, "application/json");
    device.seed(ALICE, {
      type: "arc/tr",
      to: CITY,
      key: "overlay",
      at: NOW - 1_000,
      body: { take: takeId, lang: "de", file: kept.cid, blob: kept.ref, size: bytes.length },
    });
    await read();
    await api.loadTapes([takeId]);
    expect((await read()).tapes.get(takeId)?.langs.get("de")?.size).toBe(2);
    await api.importTranscript(takeId, "00:00.000 --> 00:15.000\nOpening\n\n03:00.000 --> 03:15.000\nRevised");
    const edited = (await read()).tapes.get(takeId);
    expect(edited?.langs.get("zh-Hans")?.get(0)?.text).toBe("开场");
    expect(edited?.langs.get("de")?.get(0)?.text).toBe("Einstieg");
    expect(edited?.langs.get("zh-Hans")?.has(180_000)).not.toBe(true);
    expect(edited?.langs.get("de")?.has(180_000)).not.toBe(true);
    await run("restore");
    expect((await read()).tapes.get(takeId)?.langs.get("zh-Hans")?.get(180_000)?.text).toBe("概述");
  });

  test("a checked silent interval is not sent for recognition again on the same transcript", async () => {
    const starts: unknown[] = [];
    const service: FakeService = async (action, input) => {
      if (action === "start") {
        starts.push(input.ref);
        return { job: String(starts.length) };
      }
      return { done: true, tokens: [] };
    };
    const app = await partial(service);
    const { takeId } = app;
    await app.run("fill");
    await app.run("fill");
    expect(starts).toHaveLength(2);
    app.device.dispose();
    const again = reopen(app, service);
    await again.read();
    await unwrapOutcome(again.api.commands.transcribe.run({ takeId, mode: "fill" }));
    expect(starts).toHaveLength(2);
    await unwrapOutcome(again.api.commands.transcribe.run({ takeId, mode: "retry" }));
    expect(starts).toHaveLength(4);
    await expect(unwrapOutcome(again.api.commands.transcribe.run({ takeId, mode: "replace" }))).rejects.toThrow("No speech");
    expect(starts).toHaveLength(8);
  });

  test("a truncated replacement cannot overwrite previously recognized speech", async () => {
    const { run, read, takeId, segs } = await partial(async (action, input) =>
      action === "start" ? { job: String(input.ref) } : { done: true, tokens: [{ start: 72_000, end: 89_000, text: "Only a fragment" }] },
    );
    await expect(run("replace")).rejects.toThrow("The new transcript missed part of the recording.");
    expect((await read()).tapes.get(takeId)?.segs).toEqual(segs);
  });

  test("edits are owner-only even for coordinators, and an update during work cannot be overwritten", async () => {
    const service = stt(true);
    const { api, device, run, body, takeId, read } = await partial(service.fake);
    const pending = run("fill");
    await until(read, (x) => x.stt?.has(takeId) === true && service.started.length === 1);
    await expect(run("replace")).rejects.toThrow("This recording is being transcribed");
    await expect(api.importTranscript?.(takeId, "00:01.000 --> 00:02.000\nCaption")).rejects.toThrow("This recording is being transcribed");
    device.seed(ALICE, { type: "tape/take", key: "split", to: CITY, at: NOW + 10_000, body: { ...body, title: "Revised" } });
    await read();
    service.finish();
    await expect(pending).rejects.toThrow("The recording changed.");
    expect(service.started).toHaveLength(1);
    expect((await read()).tapes.get(takeId)?.segs).toHaveLength(2);
    device.as(COORD, ["coordinator"], true);
    await read();
    for (const mode of ["replace", "fill", "restore"] as const) await expect(run(mode)).rejects.toThrow("You don’t have permission.");
  });
});

describe("a recording's transcript: the city's transcription and captions files", () => {
  test("a slide transcript made from a local audio file is transcribed by the city and keeps the transcript on its take", async () => {
    const s = stt();
    const { device, api, read } = open({ services: { stt: s.fake } });
    const take = await deckWithAudio(api, read);
    const w = await until(read, (x) => x.tapes.get(take)?.text === true);
    expect(s.started).toHaveLength(1);
    expect(s.started[0]?.mime).toBe("audio/mpeg");
    const tp = w.tapes.get(take);
    expect(tp?.text).toBe(true);
    expect(tp?.segs).toEqual([
      { t: 0, d: 900, sp: "1", text: "Hello world." },
      { t: 2000, d: 900, sp: "2", text: "Next one." },
    ]);
    expect(w.stt).toBeUndefined();
    const [held] = device.records("tape/take");
    expect(held?.header.key).toBe(take.slice(ALICE.length + 1));
    const body = held?.body as { text?: { file: string }; parts?: unknown[] } | undefined;
    expect(body?.parts).toHaveLength(1);
    const bytes = device.files.get(body?.text?.file ?? "")?.bytes;
    expect(bytes && readTranscript(bytes)?.segs).toHaveLength(2);
    await expect(api.transcribeTake?.(take)).rejects.toThrow("This recording already has a transcript.");
  });

  test("only the take's recorder transcribes or imports, and only where the city transcribes", async () => {
    const s = stt();
    const { device, api, read } = open({ services: { stt: s.fake } });
    const take = await deckWithAudio(api, read);
    await until(read, (x) => x.tapes.get(take)?.text === true);
    device.as(COORD, ["coordinator"], true);
    await read();
    await expect(api.importTranscript?.(take, "1\n00:00:01,000 --> 00:00:02,000\nHi\n")).rejects.toThrow("You don’t have permission.");
    device.as(ALICE);
    device.serve("stt", undefined);
    device.seed(ALICE, {
      type: "tape/take",
      key: "bare",
      to: CITY,
      at: NOW - 10_000,
      body: { event: `${HOST}~ev1`, title: "Bare", start: NOW - 20_000, end: NOW - 10_000 },
    });
    const w = await read();
    expect(w.transcribe).toBeUndefined();
    await expect(api.transcribeTake?.(`${ALICE}~bare`)).rejects.toThrow("Transcription isn’t turned on in this city.");
    device.as(COORD, ["coordinator"], true);
    await read();
    await expect(api.transcribeTake?.(`${ALICE}~bare`)).rejects.toThrow("You don’t have permission.");
  });

  test("a transcription the page left goes on when it opens again, from the job the city already has", async () => {
    const first = stt(true);
    const one = open({ services: { stt: first.fake } });
    const take = await deckWithAudio(one.api, one.read);
    for (let i = 0; i < 20 && first.started.length === 0; i++) await one.device.settle();
    expect(first.started).toHaveLength(1);
    expect((await one.read()).stt?.get(take)).toBe("");
    one.device.dispose();
    const jobs = [...one.device.kept].filter(([path]) => path.startsWith("arc/pref\u0000stt"));
    expect(jobs.map(([, v]) => v)).toEqual([{ stt: [{ take, n: 0, job: "job-1" }] }]);

    const again = stt();
    const two = open({ services: { stt: again.fake } });
    for (const [path, value] of jobs) two.device.kept.set(path, value);
    for (const r of one.device.records()) {
      const h = r.header;
      if ((h.type === "tape/take" || h.type === "arc/deck") && r.body)
        two.device.seed(h.by, { type: h.type, key: h.key, ...(h.to ? { to: h.to } : {}), at: Number(h.at), body: r.body });
    }
    for (const [cid, f] of one.device.files) two.device.files.set(cid, f);
    const w = await until(two.read, (x) => x.tapes.get(take)?.text === true);
    expect(again.started).toHaveLength(0);
    expect(w.tapes.get(take)?.segs.map((x) => x.text)).toEqual(["Hello world.", "Next one."]);
    expect([...two.device.kept].find(([path]) => path === "arc/pref\u0000stt")?.[1]).toEqual({ stt: [] });
  });

  test("an SRT file replaces a take's transcript, naming its speakers", async () => {
    const { device, api, read } = open();
    const old = transcriptBytes({ segs: [{ t: 0, d: 1000, sp: "1", text: "old" }] });
    const kept = await device.ctx.files.put(old, "application/json");
    device.seed(ALICE, {
      type: "tape/take",
      key: "t1",
      to: CITY,
      at: NOW - 10_000,
      body: {
        event: `${HOST}~ev1`,
        title: "Talk",
        start: NOW - 20_000,
        end: NOW - 10_000,
        text: { file: kept.cid, size: old.length, blob: kept.ref },
      },
    });
    await read();
    const srt = [
      "1",
      "00:00:01,500 --> 00:00:04,000",
      "Dr. Kim L: Pain is a signal.",
      "",
      "2",
      "00:00:04,000 --> 00:00:06,250",
      "It is not damage.",
      "",
      "3",
      "00:01:00,000 --> 00:01:02,000",
      "Guest: <i>A question?</i>",
      "",
    ].join("\r\n");
    expect(await api.importTranscript?.(`${ALICE}~t1`, srt)).toBe(3);
    await api.loadTapes?.([`${ALICE}~t1`]);
    const tp = (await read()).tapes.get(`${ALICE}~t1`);
    expect(tp?.segs).toEqual([
      { t: 1500, d: 2500, sp: "1", text: "Pain is a signal." },
      { t: 4000, d: 2250, sp: "1", text: "It is not damage." },
      { t: 60_000, d: 2000, sp: "2", text: "A question?" },
    ]);
    expect(tp?.names.get("1")).toBe("Dr. Kim L");
    expect(tp?.names.get("2")).toBe("Guest");
    await expect(api.importTranscript?.(`${ALICE}~t1`, "just words")).rejects.toThrow(
      "This file has no timed captions. Choose an SRT or WebVTT file.",
    );
  });
});

test("WebVTT cues read with voice tags, hour-less times, notes skipped, and no names when none are given", () => {
  const vtt = [
    "WEBVTT",
    "",
    "NOTE made by hand",
    "",
    "intro",
    "00:05.000 --> 00:07.500 align:start",
    "<v Dr. Kim L>Welcome &amp; thanks.</v>",
    "",
    "00:08.000 --> 00:09.000",
    "Sit tall.",
  ].join("\n");
  expect(readCaptions(vtt)).toEqual({
    segs: [
      { t: 5000, d: 2500, sp: "1", text: "Welcome & thanks." },
      { t: 8000, d: 1000, sp: "1", text: "Sit tall." },
    ],
    speakers: [{ sp: "1", name: "Dr. Kim L" }],
  });
  expect(readCaptions("00:00:01.000 --> 00:00:02.000\nWell, to sum up: rest.")).toEqual({
    segs: [{ t: 1000, d: 1000, sp: "", text: "Well, to sum up: rest." }],
    speakers: [],
  });
  expect(readCaptions("00:00:01.000 --> 00:00:02.000\nPlain words.")?.speakers).toEqual([]);
  expect(readCaptions("WEBVTT\n\nnothing timed")).toBeUndefined();
});

test("archive snapshot updates ai, cards, and transcribe reactively when host services arrive after mount", async () => {
  const { device, read } = open();
  const initial = await read();
  expect(initial.ai).toBe("");
  expect(initial.cards).toBe(false);
  expect(initial.transcribe).toBeUndefined();

  device.serve("ai", async () => ({ text: "{}" }));
  await device.settle();
  expect((await read()).ai).toBe(CITY);
  expect((await read()).cards).toBe(false);

  device.serve("link", async () => ({ title: "Card" }));
  await device.settle();
  expect((await read()).cards).toBe(true);

  device.serve("stt", stt().fake);
  await device.settle();
  expect((await read()).transcribe).toBe(true);
});
