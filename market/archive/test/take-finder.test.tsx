// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import { type FakeService, start } from "@pol/app-kit/testing";
import { applyLanguages, appWords } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { articleBytes } from "../src/article.ts";
import { type AddApi, AddSheet } from "../src/client/add.tsx";
import { AttachSlidesSheet } from "../src/client/attach-slides.tsx";
import { resolveBlockId } from "../src/client/lib/routes.ts";
import { ArchiveEventUpload, ArchiveRecap } from "../src/client/materials.tsx";
import { deckSlidesOf, deckTakesOf } from "../src/client/take-pick.tsx";
import { Face } from "../src/client/wall.tsx";
import { eventRecaps } from "../src/event-materials.ts";
import { idOf } from "../src/fold.ts";
import * as archive from "../src/index.ts";
import type { Archive, ArchiveModel, ArcTape, Block, Chan } from "../src/model.ts";

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const ALICE = "did:zu:alice";
const COORD = "did:zu:coord";
const NOW = Date.UTC(2026, 11, 4, 15, 45);
const EV_BIO_REF = `${HOST}~ev-bio`;
const EV_SLEEP_REF = `${HOST}~ev-sleep`;
const EV_BIO_ID = idOf(EV_BIO_REF);
const EV_SLEEP_ID = idOf(EV_SLEEP_REF);
const MP3 = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x10]);
const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);

let root: Root | null = null;
const t = appWords("archive");

beforeAll(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  await applyLanguages(["zh-Hans"]);
});

afterEach(async () => {
  if (root) {
    await act(async () => root?.unmount());
    root = null;
  }
  document.body.replaceChildren();
});

function mount(node: React.ReactNode): HTMLElement {
  const box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  act(() => root?.render(node));
  return box;
}

describe("headless audio upload auto-transcription and recordings query command", () => {
  test("uploading audio via addItem into an event or topic automatically runs Soniox stt and exposes transcript search in archive.recordings", async () => {
    const started: Record<string, unknown>[] = [];
    const stt: FakeService = async (call, input) => {
      if (call === "start") {
        started.push(input);
        return { job: `job-${started.length}` };
      }
      if (call === "get") {
        return {
          done: true,
          text: "喂喂试一下麦。下午场我们拆解心率变异性 HRV 与晚间恢复。",
          tokens: [
            { text: "喂喂试一下麦。", start: 4000, end: 7000, speaker: "1" },
            {
              text: "下午场我们拆解心率变异性 HRV 与晚间恢复。",
              start: 135_000,
              end: 142_000,
              speaker: "1",
            },
          ],
        };
      }
      return {};
    };

    const device = start(archive, {
      me: ALICE,
      city: CITY,
      residents: [HOST, ALICE, COORD],
      now: NOW,
      services: { stt },
    });
    device.office("coordinator", [COORD]);
    device.seed(HOST, {
      type: "ev/event",
      key: "ev-bio",
      to: CITY,
      at: NOW - 80_000_000,
      body: {
        title: "Biohacking Week 1",
        about: "",
        start: NOW - 7_200_000,
        end: NOW,
        place: "4Seas",
        tz: "Asia/Bangkok",
      },
    });
    device.seed(COORD, {
      type: "ev/review",
      key: EV_BIO_REF,
      to: CITY,
      at: NOW - 79_000_000,
      body: { ok: true },
    });

    device.seed(ALICE, {
      type: "tape/take",
      key: "tk-short",
      to: CITY,
      at: NOW - 3_700_000,
      body: {
        event: EV_BIO_REF,
        title: "录音 · Test001",
        start: NOW - 3_733_000,
        end: NOW - 3_700_000,
      },
    });

    const model = device.model<ArchiveModel>("archive");
    device.online(true);
    await device.settle();

    const importedShort = await model.commands.importTranscript.run({
      takeId: `${ALICE}~tk-short`,
      captions: "1\n00:00:01,000 --> 00:00:03,000\n喂喂，测试一号手持麦。\n",
    });
    expect(importedShort.ok).toBe(true);

    const uploaded = await model.commands.addItem.run({
      channel: EV_BIO_ID,
      kind: "audio",
      title: "11",
      bytes: MP3,
      type: "audio/mp4",
      name: "11.m4a",
      dur: 4_928_000,
    });
    expect(uploaded.ok).toBe(true);

    const topic = await model.commands.newChannel.run({
      title: "Longevity Highlights",
    });
    expect(topic.ok).toBe(true);
    if (topic.ok) {
      const topicAudio = await model.commands.addItem.run({
        channel: topic.data.id,
        kind: "audio",
        bytes: MP3,
        type: "audio/mpeg",
        name: "Sleep-Stack-Breakfast.mp3",
        dur: 3_600_000,
      });
      expect(topicAudio.ok).toBe(true);
    }

    for (let i = 0; i < 40; i++) {
      await device.settle();
      const snap = model.sources.archive.getSnapshot();
      const readyCount = [...snap.tapes.values()].filter((tp) => tp.text === true).length;
      if (readyCount >= 3) break;
    }

    expect(started.length).toBe(2);

    const listed = await model.commands.recordings.run({});
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;
    expect(listed.data.shortHidden).toBe(1);
    expect(listed.data.items.map((x) => x.ownName)).toContain("11");
    expect(listed.data.items.map((x) => x.ownName)).not.toContain("Test001");

    const item11 = listed.data.items.find((x) => x.ownName === "11");
    if (!item11) throw new Error("Expected a linked recording");
    expect(item11.href).toMatch(/^\/archive\/b\//);
    expect(resolveBlockId(model.sources.archive.getSnapshot(), item11.href.slice("/archive/b/".length))).toBe(item11.blockId);
    const materials = await model.commands.materials.run({ event: EV_BIO_REF });
    expect(materials).toMatchObject({
      ok: true,
      data: {
        href: expect.stringMatching(/^\/archive\/e\//),
        items: expect.arrayContaining([expect.objectContaining({ href: item11.href, kind: "audio" })]),
      },
    });
    expect(item11?.eventTitle).toBe("Biohacking Week 1");
    expect(item11?.preview?.text).toContain("心率变异性 HRV");
    expect(item11?.preview?.text).not.toContain("喂喂试一下麦");

    const bySpokenWord = await model.commands.recordings.run({
      query: "HRV",
      limit: 1,
    });
    expect(bySpokenWord.ok).toBe(true);
    if (bySpokenWord.ok) {
      expect(bySpokenWord.data.items[0]?.ownName).toBe("11");
      expect(bySpokenWord.data.items[0]?.matchCount).toBeGreaterThanOrEqual(1);
      expect(bySpokenWord.data.nextCursor).toBeTruthy();
    }

    const withShort = await model.commands.recordings.run({
      includeShort: true,
    });
    expect(withShort.ok).toBe(true);
    if (withShort.ok) {
      expect(withShort.data.items.map((x) => x.ownName)).toContain("Test001");
    }

    device.dispose();
  });

  test("uploading audio while offline commits the local recording and material immediately without waiting on network transcription", async () => {
    const stt: FakeService = vi.fn(async () => ({ job: "never" }));
    const device = start(archive, {
      me: ALICE,
      city: CITY,
      residents: [HOST, ALICE, COORD],
      now: NOW,
      services: { stt },
    });
    device.office("coordinator", [COORD]);
    device.seed(HOST, {
      type: "ev/event",
      key: "ev-bio",
      to: CITY,
      at: NOW - 80_000_000,
      body: {
        title: "Biohacking Week 1",
        about: "",
        start: NOW - 7_200_000,
        end: NOW,
        place: "4Seas",
        tz: "Asia/Bangkok",
      },
    });
    device.seed(COORD, {
      type: "ev/review",
      key: EV_BIO_REF,
      to: CITY,
      at: NOW - 79_000_000,
      body: { ok: true },
    });

    const model = device.model<ArchiveModel>("archive");
    device.online(false);
    await device.settle();

    const uploaded = await model.commands.addItem.run({
      channel: EV_BIO_ID,
      kind: "audio",
      title: "Offline Field Note",
      bytes: MP3,
      type: "audio/mp4",
      name: "offline.m4a",
      dur: 180_000,
    });
    expect(uploaded.ok).toBe(true);
    await device.settle();

    expect(stt).not.toHaveBeenCalled();
    const listed = await model.commands.recordings.run({});
    expect(listed.ok).toBe(true);
    if (listed.ok) {
      expect(listed.data.items.map((x) => x.ownName)).toContain("Offline Field Note");
    }
    device.dispose();
  });
});

describe("Option 2 split recording finder UI in AddSheet and Event materials", () => {
  const TAPE_11: ArcTape = {
    id: `${ALICE}~t-11`,
    by: ALICE,
    event: EV_BIO_REF,
    at: Date.UTC(2026, 11, 4, 8, 40),
    dur: 4_928_000,
    parts: [
      {
        n: 0,
        file: "bafy-11",
        size: 2048,
        t0: 0,
        dur: 4_928_000,
        mime: "audio/mp4",
        lv: "45654",
      },
    ],
    marks: [],
    segs: [
      { t: 4000, d: 3000, sp: "1", text: "喂喂，开始录了吗？" },
      {
        t: 138_000,
        d: 6000,
        sp: "1",
        text: "下午场工作坊重点讲解 HRV 心率变异性指标与二区有氧。",
      },
    ],
    names: new Map([["1", "Dr. Lin"]]),
    langs: new Map(),
    tr: "",
    trText: [],
    text: true,
  };

  const TAPE_SLEEP: ArcTape = {
    id: `${ALICE}~t-sleep`,
    by: ALICE,
    event: EV_SLEEP_REF,
    at: Date.UTC(2026, 11, 2, 7, 4),
    dur: 4_974_000,
    parts: [
      {
        n: 0,
        file: "bafy-sleep",
        size: 2048,
        t0: 0,
        dur: 4_974_000,
        mime: "audio/mp4",
        lv: "55665",
      },
    ],
    marks: [],
    segs: [
      {
        t: 170_000,
        d: 6000,
        sp: "1",
        text: "昼夜节律的校准从第一口早餐蛋白质开始，而不是半夜吃褪黑素。",
      },
    ],
    names: new Map(),
    langs: new Map(),
    tr: "",
    trText: [],
    text: true,
  };

  const TAPE_SHORT: ArcTape = {
    id: `${ALICE}~t-short`,
    by: ALICE,
    event: EV_BIO_REF,
    at: Date.UTC(2026, 11, 4, 6, 48),
    dur: 33_000,
    parts: [],
    marks: [],
    segs: [{ t: 1000, d: 2000, sp: "1", text: "测试麦克风" }],
    names: new Map(),
    langs: new Map(),
    tr: "",
    trText: [],
    text: true,
  };

  const makeChan = (id: string, ref: string, title: string, start: number, blockIds: string[]): Chan => ({
    id,
    ref,
    kind: "event",
    by: HOST,
    at: start - 10_000,
    updated: start,
    title,
    about: "",
    status: "event",
    city: CITY,
    list: blockIds.map((b) => ({
      chan: id,
      block: b,
      by: ALICE,
      at: start,
      own: true,
    })),
    in: [],
    ev: {
      id,
      ref,
      host: HOST,
      at: start - 10_000,
      title,
      about: "",
      start,
      end: start + 7_200_000,
      tz: "Asia/Bangkok",
      place: "Main Hall",
      review: "ok",
      state: "",
      polis: CITY,
      going: new Set(),
      here: new Set(),
    },
    pending: false,
    may: { add: true, file: true },
  });

  const makeAudioBlock = (id: string, title: string, tape: ArcTape, evId: string): Block => ({
    id,
    ref: `${ALICE}~${id}`,
    by: ALICE,
    at: tape.at,
    kind: "audio",
    title,
    body: "",
    url: "",
    pic: "",
    picType: "",
    desc: "",
    site: "",
    w: 0,
    h: 0,
    ups: 0,
    done: false,
    take: tape.id,
    dur: tape.dur,
    from: [],
    event: evId,
    in: [{ chan: evId, block: id, by: ALICE, at: tape.at, own: true }],
    state: "open",
    private: false,
    sharer: null,
    pending: false,
    may: {
      see: true,
      talk: true,
      share: true,
      open: false,
      hide: false,
      drop: false,
      mine: false,
    },
    inCity: true,
  });

  const SLIDE_BLOCK: Block = {
    id: "b-slide",
    ref: `${ALICE}~b-slide`,
    by: ALICE,
    at: NOW - 1000,
    kind: "file",
    title: "HRV Evening Protocol",
    body: "",
    url: "",
    pic: "",
    picType: "",
    desc: "",
    site: "",
    w: 0,
    h: 0,
    ups: 0,
    done: false,
    take: "",
    dur: 0,
    files: [
      {
        file: "bafy-pdf",
        size: 4096,
        type: "application/pdf",
        name: "HRV-Protocol.pdf",
      },
    ],
    pages: 24,
    from: [],
    event: EV_BIO_ID,
    in: [
      {
        chan: EV_BIO_ID,
        block: "b-slide",
        by: ALICE,
        at: NOW - 1000,
        own: true,
      },
    ],
    state: "open",
    private: false,
    sharer: null,
    pending: false,
    may: {
      see: true,
      talk: true,
      share: true,
      open: false,
      hide: false,
      drop: false,
      mine: false,
    },
    inCity: true,
  };

  const WORLD: Archive = {
    read: true,
    me: ALICE,
    here: { id: CITY, name: "ZuChiangMai", member: true, steward: false },
    residents: [ALICE, HOST],
    chans: new Map([
      [EV_BIO_ID, makeChan(EV_BIO_ID, EV_BIO_REF, "Biohacking Week 1", Date.UTC(2026, 11, 4, 7, 0), ["b-11", "b-short", "b-slide"])],
      [EV_SLEEP_ID, makeChan(EV_SLEEP_ID, EV_SLEEP_REF, "Sleep Week", Date.UTC(2026, 11, 2, 7, 0), ["b-sleep"])],
    ]),
    blocks: new Map([
      ["b-11", makeAudioBlock("b-11", "录音 · 11", TAPE_11, EV_BIO_ID)],
      ["b-sleep", makeAudioBlock("b-sleep", "ZOOM0014.m4a", TAPE_SLEEP, EV_SLEEP_ID)],
      ["b-short", makeAudioBlock("b-short", "录音 · Test001", TAPE_SHORT, EV_BIO_ID)],
      ["b-slide", SLIDE_BLOCK],
    ]),
    conns: new Map(),
    comments: new Map(),
    cities: new Map(),
    tapes: new Map([
      [TAPE_11.id, TAPE_11],
      [TAPE_SLEEP.id, TAPE_SLEEP],
      [TAPE_SHORT.id, TAPE_SHORT],
    ]),
    dests: [
      {
        id: EV_BIO_ID,
        kind: "event",
        title: "Biohacking Week 1",
        start: Date.UTC(2026, 11, 4, 7, 0),
        tz: "Asia/Bangkok",
        files: true,
        open: true,
      },
      {
        id: EV_SLEEP_ID,
        kind: "event",
        title: "Sleep Week",
        start: Date.UTC(2026, 11, 2, 7, 0),
        tz: "Asia/Bangkok",
        files: true,
        open: true,
      },
    ],
    ai: CITY,
    cards: true,
  };

  const composed = { href: "/archive/b/session", created: true, articleCreated: false };
  const addApi = (overrides: Partial<AddApi> = {}): AddApi => ({
    dests: () => WORLD.dests,
    have: () => [],
    card: async () => null,
    addItem: async () => "id1",
    addDeck: async () => "deck-created",
    composeArticle: async () => composed,
    takes: (chanId) => deckTakesOf(WORLD, chanId, t),
    slides: (chanId) => deckSlidesOf(WORLD, chanId),
    readSlide: async (sl) => new File([PDF], sl.name, { type: sl.type }),
    firstPage: async () => "HRV 心率变异性 二区有氧",
    me: ALICE,
    people: () => [{ did: ALICE, name: "Alice" }],
    preview: () => "",
    unpreview: () => undefined,
    ...overrides,
  });

  function get<T extends HTMLElement>(selector: string): T {
    const node = document.body.querySelector<T>(selector);
    if (!node) throw new Error(selector);
    return node;
  }

  function recapProps(w: Archive) {
    return {
      ...standardKit(),
      event: { city: CITY, event: EV_BIO_REF },
      sub: EV_BIO_REF,
      phase: "after" as const,
      surface: "recap" as const,
      role: "host" as const,
      from: "/events" as const,
      t,
      useArchive: hookOf(cell(w)),
      usePref: hookOf(cell({})),
      useNames: hookOf(cell({ of: () => "Alice" })),
      setPref: vi.fn(async () => undefined),
      add: vi.fn(async () => "id1"),
      addDeck: vi.fn(async () => "deck-1"),
      composeArticle: vi.fn(async () => composed),
      card: vi.fn(async () => null),
      preview: () => "",
      unpreview: () => undefined,
      firstPage: vi.fn(async () => ""),
    };
  }

  const sections = [{ title: "Introduction", t: 0, slide: 1, paragraphs: [{ t: 0, text: "A paragraph." }] }];

  function recap(id: string, at: number, speakers: string[], extra: Partial<Block> = {}): Block {
    const declaredCredits = { creator: speakers.map((did) => ({ did, roleName: "Speaker" })) };
    return {
      ...SLIDE_BLOCK,
      kind: "recap",
      id,
      title: id,
      at,
      articles: new Map([["en", { title: id, lead: "First paragraph", sections }]]),
      articleCredits: new Map([["en", { by: HOST, key: id, lang: "en", at, declaredCredits }]]),
      ...extra,
    };
  }

  function publicRecaps(blocks: Block[], speakerOrder: string[] = [], read: () => Promise<void> = async () => undefined) {
    const c = makeChan(
      EV_BIO_ID,
      EV_BIO_REF,
      "Biohacking",
      NOW,
      blocks.map((b) => b.id),
    );
    if (!c.ev) throw new Error("missing event");
    const w = {
      ...WORLD,
      me: "",
      blocks: new Map(blocks.map((b) => [b.id, b])),
      chans: new Map([[c.id, { ...c, ev: { ...c.ev, speakerOrder } }]]),
    };
    const loadArticles = vi.fn(read);
    const props = { ...recapProps(w), surface: "public" as const, role: "visitor" as const, loadArticles };
    const box = mount(<ArchiveRecap {...props} />);
    return { box, loadArticles };
  }

  test("public recaps follow unique agenda speakers, then first publication without guessing repeated or shared slots", () => {
    const repeated = recap("repeated", NOW, [ALICE]);
    const first = recap("first", NOW - 5000, [HOST]);
    const second = recap("second", NOW - 3000, [COORD]);
    const shared = recap("shared", NOW - 1000, [HOST, COORD]);
    const conflict = recap("conflict", NOW + 1000, [HOST]);
    const both = {
      ...conflict,
      articleCredits: new Map([
        ...(conflict.articleCredits ?? []),
        [
          "zh-Hans",
          { by: ALICE, key: "zh", lang: "zh-Hans", at: NOW - 2000, declaredCredits: { creator: [{ did: COORD, roleName: "Speaker" }] } },
        ] as const,
      ]),
    };
    const sorted = eventRecaps([shared, second, first, repeated, first, both], EV_BIO_ID, [ALICE, HOST, ALICE, COORD]);
    expect(sorted.map((x) => x.block.id)).toEqual(["first", "second", "repeated", "shared", "conflict"]);
    expect(sorted.at(-1)?.published).toBe(NOW - 2000);
  });

  test("a guest sees one card per work and can switch only that card to a different edition", async () => {
    const one = recap("one", NOW, [HOST]);
    const zh = { title: "第一场", lead: "第一段", sections };
    const bilingual = {
      ...one,
      titleEdited: true as const,
      title: "A different title",
      articles: new Map(one.articles).set("zh-Hans", zh),
      articleCredits: new Map([
        ...(one.articleCredits ?? []),
        [
          "zh-Hans",
          { by: ALICE, key: "zh", lang: "zh-Hans", at: NOW + 1000, declaredCredits: { creator: [{ did: ALICE, roleName: "Translator" }] } },
        ] as const,
      ]),
    };
    const two = recap("two", NOW + 500, [COORD]);
    const { box } = publicRecaps([two, bilingual, bilingual], [HOST, COORD]);
    const links = [...box.querySelectorAll(".arc-event-recap a")];
    expect(links.map((a) => a.querySelector("h3")?.textContent)).toEqual(["one", "two"]);
    expect(links.map((a) => a.querySelector("h3")?.lang)).toEqual(["en", "en"]);
    expect(links[0]?.textContent).toContain("First paragraph");
    expect(links[0]?.textContent).toContain("阅读回顾稿");
    expect(links[0]?.getAttribute("href")).toMatch(/^[/]archive[/]b[/].+[?]article=en$/);
    expect(links[1]?.getAttribute("href")).toMatch(/^[/]archive[/]b[/].+[?]article=en$/);
    const picker = box.querySelector("select");
    expect(picker?.value).toBe("en");
    expect(box.querySelectorAll("select")).toHaveLength(1);
    if (!picker) throw new Error("Expected language picker");
    await act(async () => {
      picker.value = "zh-Hans";
      picker.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(links[0]?.querySelector("h3")?.textContent).toBe("第一场");
    expect(links[0]?.querySelector("h3")?.lang).toBe("zh-Hans");
    expect(links[0]?.textContent).toContain("第一段");
    expect(links[0]?.getAttribute("href")).toMatch(/[?]article=zh-Hans$/);
    expect(links[1]?.querySelector("h3")?.textContent).toBe("two");
  });

  const bilingualCredits = new Map([
    ["zh-Hans", { by: HOST, key: "zh", lang: "zh-Hans", file: "zh-body", title: "第一场", about: "开篇" }],
    ["en", { by: HOST, key: "en", lang: "en", file: "en-body", title: "First talk", about: "Introduction" }],
  ]);

  test("the public preview keeps English metadata on a miss and retries only the chosen edition", async () => {
    const block = recap("warm", NOW, [HOST], { articleCredits: bilingualCredits, articles: new Map() });
    const { box, loadArticles } = publicRecaps([block]);
    expect(box.querySelector("h3")?.textContent).toBe("First talk");
    expect(box.querySelector("p")?.textContent).toBe("Introduction");
    expect(box.querySelector(".arc-event-recap a")).toBeNull();
    await act(async () => {});
    expect(loadArticles).toHaveBeenCalledExactlyOnceWith(["warm"], "en");
    expect(box.querySelector("h3")?.textContent).toBe("First talk");
    expect(box.querySelector(".arc-event-recap a")).toBeNull();
    await act(async () => box.querySelector<HTMLButtonElement>(".arc-recap-preview button")?.click());
    expect(loadArticles.mock.calls).toEqual([
      [["warm"], "en"],
      [["warm"], "en"],
    ]);
    const picker = box.querySelector("select");
    if (!picker) throw new Error("Expected language picker");
    await act(async () => {
      picker.value = "zh-Hans";
      picker.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(loadArticles).toHaveBeenLastCalledWith(["warm"], "zh-Hans");
    expect(box.querySelector("h3")?.textContent).toBe("第一场");
    expect(box.querySelector(".arc-event-recap a")).toBeNull();
  });

  test("a stalled public preview offers retry and lets the guest open a verified alternative", async () => {
    const block = recap("stalled", NOW, [HOST], {
      articleCredits: bilingualCredits,
      articles: new Map([["zh-Hans", { title: "第一场", sections }]]),
    });
    vi.useFakeTimers();
    try {
      const { box, loadArticles } = publicRecaps([block], [], () => new Promise(() => {}));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(box.querySelector(".arc-event-recap a")).toBeNull();
      expect(box.querySelector(".arc-recap-preview")?.textContent).toContain(t("Couldn’t load this edition."));
      expect(box.querySelector(".arc-recap-preview button")?.textContent).toBe(t("Try Again"));
      expect(loadArticles).toHaveBeenCalledExactlyOnceWith(["stalled"], "en");
      const picker = box.querySelector("select");
      if (!picker) throw new Error("Expected language picker");
      await act(async () => {
        picker.value = "zh-Hans";
        picker.dispatchEvent(new Event("change", { bubbles: true }));
      });
      expect(box.querySelector(".arc-event-recap a")?.getAttribute("href")).toContain("?article=zh-Hans");
      expect(loadArticles).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  test("a cold original uses its empty storage key before a cached translation", async () => {
    const id = "original";
    const block = recap(id, NOW, [HOST], {
      articleCredits: new Map([
        ["zh-Hans", { by: CITY, key: "original-zh-Hans", lang: "zh-Hans", file: "translation" }],
        ["", { by: CITY, key: "original-orig", lang: "", file: "source", title: "Original talk" }],
      ]),
      articles: new Map([["zh-Hans", { title: "第一场", sections }]]),
    });
    const { box, loadArticles } = publicRecaps([block]);
    await act(async () => {});
    expect(loadArticles).toHaveBeenCalledExactlyOnceWith([id], "");
    expect(box.querySelector("h3")?.textContent).toBe("Original talk");
    expect(box.querySelector("h3")?.lang).toBe("en");
    expect(box.querySelector(".arc-event-recap a")).toBeNull();
  });

  test("organized materials show English titles without downloading bodies with complete metadata", () => {
    const published = recap("published", NOW, [HOST], { articleCredits: bilingualCredits, articles: new Map() });
    const legacy = recap("old", NOW, [HOST], {
      articleCredits: new Map([["", { by: HOST, key: "old", lang: "", file: "old-file" }]]),
      articles: new Map(),
    });
    const c = makeChan(EV_BIO_ID, EV_BIO_REF, "Talks", NOW, [published.id, legacy.id]);
    const w = {
      ...WORLD,
      chans: new Map([[c.id, c]]),
      blocks: new Map([
        [published.id, published],
        [legacy.id, legacy],
      ]),
    };
    const loadArticles = vi.fn(async () => undefined);
    const box = mount(<ArchiveEventUpload {...recapProps(w)} view="organized" loadArticles={loadArticles} />);
    expect(box.querySelector(".arc-agent-organized")?.textContent).toContain("First talk");
    expect(loadArticles).toHaveBeenCalledExactlyOnceWith([legacy.id], "");
  });

  test("a legacy edition with no preview title keeps the language control while loading", async () => {
    const block = recap("legacy", NOW, [HOST]);
    const articleCredits = new Map(block.articleCredits).set("zh-Hans", { by: HOST, key: "zh", lang: "zh-Hans", file: "zh-body" });
    const { box } = publicRecaps([{ ...block, articleCredits, articles: new Map() }]);
    expect(box.querySelector("select")?.value).toBe("en");
    expect(box.querySelector('[role="status"]')).not.toBeNull();
    expect(box.querySelector(".arc-event-recap a")).toBeNull();
    await act(async () => {});
  });

  test("wall cards prefer English metadata to a cached translation, keep record edits and read only missing previews", () => {
    const cached = new Map([["zh-Hans", { title: "第一场", lead: "开篇", sections }]]);
    const b = recap("preview", NOW, [HOST], { articleCredits: bilingualCredits, articles: cached });
    const loadArticles = vi.fn(async () => undefined);
    const card = (block: Block, near = true) => (
      <Face
        cell={{ b: block, role: "plain", kind: "recap", wide: false }}
        c={undefined}
        tapes={WORLD.tapes}
        loadArticles={loadArticles}
        useFile={() => ""}
        near={near}
        t={t}
      />
    );
    const box = mount(card(b));
    expect(box.querySelector("b")?.textContent).toBe("First talk");
    expect(box.querySelector(".ar-wc-words")?.textContent).toBe("Introduction");
    act(() => root?.render(card({ ...b, titleEdited: true, title: "New title", bodyEdited: true, body: "New lead" })));
    expect(box.querySelector("b")?.textContent).toBe("New title");
    expect(box.querySelector(".ar-wc-words")?.textContent).toBe("New lead");
    const legacy = {
      ...b,
      body: "开篇",
      articleCredits: new Map(b.articleCredits).set("en", { by: HOST, key: "en", lang: "en", file: "legacy", title: "First talk" }),
    };
    act(() => root?.render(card(legacy, false)));
    expect(box.textContent).not.toContain("开篇");
    expect(loadArticles).not.toHaveBeenCalled();
    act(() => root?.render(card(legacy)));
    expect(loadArticles).toHaveBeenCalledExactlyOnceWith(["preview"], "en");
  });

  test.each([true, false])("a public card checks older candidates behind cached slides once (edited %s)", async (edited) => {
    const device = start(archive, { me: ALICE, residents: [HOST, ALICE], now: NOW });
    device.seed(HOST, {
      type: "ev/event",
      key: "ev-bio",
      to: CITY,
      at: NOW - 90000,
      body: { title: "Talk", start: NOW - 80000, end: NOW - 70000, place: "Hall", about: "" },
    });
    const slides = articleBytes("en", { sections: [{ slide: 1, t: 0, paragraphs: [{ t: 0, text: "Slide" }] }] });
    const earlier = edited ? articleBytes("en", { title: "Edited", sections }) : slides;
    const cached = await device.ctx.files.put(slides, "application/json");
    const read = device.ctx.files.read.bind(device.ctx.files);
    const files = vi.spyOn(device.ctx.files, "read").mockImplementation(async (key) => (key === "remote" ? earlier : read(key)));
    for (const [key, file, at, size] of [
      ["first", "remote", NOW - 3000, earlier.length],
      ["latest", cached.cid, NOW - 1000, slides.length],
    ] as const) {
      device.seed(HOST, {
        type: "arc/article",
        key,
        to: CITY,
        at,
        body: { work: "partial", kind: "recap", event: EV_BIO_REF, lang: "en", title: "Talk", file, size },
      });
    }
    const model = device.model<ArchiveModel>("archive");
    const source = model.sources.archive;
    const id = idOf("work:partial");
    await device.settle();
    await vi.waitFor(() => expect(source.getSnapshot().blocks.get(id)?.articles?.has("en")).toBe(true));
    expect(files).not.toHaveBeenCalledWith("remote");
    const loadArticles = vi.fn(model.loadArticles);
    const props = {
      ...recapProps(WORLD),
      surface: "public" as const,
      role: "visitor" as const,
      useArchive: hookOf(source),
      loadArticles,
    };
    const box = mount(<ArchiveRecap {...props} />);
    expect(box.querySelector(".arc-event-recap a")).toBeNull();
    await act(async () => {
      await Promise.all(loadArticles.mock.results.map((r) => r.value));
      await device.settle();
    });
    expect(loadArticles).toHaveBeenCalledExactlyOnceWith([id], "en");
    expect(files.mock.calls.filter(([k]) => k === "remote")).toHaveLength(1);
    if (edited) {
      expect(box.querySelector(".arc-event-recap a h3")?.textContent).toBe("Edited");
      expect(box.querySelector(".arc-event-recap a")?.getAttribute("href")).toContain("?article=en");
    } else expect(box.querySelector(".arc-event-recap")).toBeNull();
    device.dispose();
  });

  test("an unreadable translation never replaces the edition that opens in the reader", () => {
    const one = recap("one", NOW, [HOST]);
    const articles = new Map(one.articles).set("zh-Hans", { title: "Legacy", sections: [] });
    const { box } = publicRecaps([{ ...one, articles }, recap("old", NOW, [], { articles: new Map([["en", { sections: [] }]]) })]);
    expect(box.querySelectorAll(".arc-event-recap")).toHaveLength(1);
    expect(box.querySelector("h3")?.textContent).toBe("one");
    expect(box.querySelector("a")?.getAttribute("href")).toContain("?article=en");
  });

  test("unpublished or unrelated works never render or trigger loads, pending translations do not mask a published edition", async () => {
    const hidden: Partial<Block>[] = [
      { private: true },
      { waiting: true },
      { pending: true },
      { supersededBy: "new" },
      { missingEvent: true },
      { event: EV_SLEEP_ID },
      { may: { ...SLIDE_BLOCK.may, see: false } },
    ];
    const one = recap("one", NOW, [HOST]);
    const draft = { by: ALICE, key: "draft", lang: "zh-Hans", pending: true as const };
    const mixed = {
      ...one,
      articleCredits: new Map(one.articleCredits).set("zh-Hans", draft),
      articles: new Map(one.articles).set("zh-Hans", { title: "draft", sections }),
    };
    const { box, loadArticles } = publicRecaps([
      ...hidden.map((h, i) => recap(`hidden${i}`, NOW, [HOST], { ...h, articles: new Map() })),
      recap("draft", NOW, [], { articleCredits: new Map([["zh-Hans", draft]]) }),
      mixed,
      { ...mixed, id: "cold", title: "draft", articles: new Map() },
    ]);
    expect(box.querySelectorAll(".arc-event-recap")).toHaveLength(1);
    expect(box.querySelector("h3")?.textContent).toBe("one");
    expect(box.textContent).not.toContain("draft");
    await act(async () => {});
    expect(loadArticles).toHaveBeenCalledExactlyOnceWith(["cold"], "en");
  });

  test("AddSheet and Event recap upload modal omit duplicate Replay tab, while deckTakesOf searches spoken words and hides short clips", async () => {
    mount(<AddSheet api={addApi()} onClose={vi.fn()} onSee={vi.fn()} t={t} />);
    expect([...document.body.querySelectorAll("button")].find((b) => b.textContent?.trim() === "回放")).toBeUndefined();
    expect(document.body.textContent).not.toContain("创建回放");

    const takes = deckTakesOf(WORLD, EV_BIO_ID, t);
    expect(takes.map((tk) => tk.ownName)).toContain("11");
    expect(takes.find((tk) => tk.ownName === "Test001")?.short).toBe(true);
    expect(takes.find((tk) => tk.id === TAPE_SLEEP.id)?.segs?.[0]?.text).toContain("第一口早餐蛋白质");

    const box = mount(<ArchiveRecap {...recapProps(WORLD)} />);
    const uploadBtn = box.querySelector("[data-upload]") as HTMLButtonElement;
    expect(uploadBtn).toBeTruthy();
    await act(async () => {
      uploadBtn.click();
    });
    expect([...document.body.querySelectorAll("button")].find((b) => b.textContent?.trim() === "回放")).toBeUndefined();
  });

  test("AttachSlidesSheet pairs an existing event Slides deck in place, retries cleanly on error, and falls back to addDeck for local or private uploads", async () => {
    const createReplay = vi.fn(async () => composed).mockRejectedValueOnce(new Error("Try again."));
    const addDeck = vi.fn(async () => "deck-new");
    const go = vi.fn();
    const onClose = vi.fn();
    const replayBlock = WORLD.blocks.get("b-11") as Block;

    mount(<AttachSlidesSheet w={WORLD} b={replayBlock} inChan={EV_BIO_ID} face={{ createReplay, addDeck, go }} onClose={onClose} t={t} />);

    const chip = get<HTMLButtonElement>(".aa-slide-chip");
    expect(chip.getAttribute("aria-pressed")).toBe("true");
    expect(chip.textContent).toContain("HRV-Protocol.pdf");

    const submitBtn = () =>
      [...document.body.querySelectorAll<HTMLButtonElement>(".ui-sheet button")].find(
        (b) => b.textContent?.trim() === "挂接课件",
      ) as HTMLButtonElement;

    await act(async () => submitBtn().click());
    expect(get(".aa-deck [role=alert]").textContent).toBe("Try again.");
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => submitBtn().click());
    expect(createReplay).toHaveBeenCalledTimes(2);
    expect(createReplay).toHaveBeenLastCalledWith({
      channel: EV_BIO_ID,
      slides: SLIDE_BLOCK.id,
      recording: TAPE_11.id,
      title: "11",
    });
    expect(addDeck).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(go).toHaveBeenCalledWith(composed.href);
  });

  test("AttachSlidesSheet preserves private flag and creator credits when uploading a local presentation file", async () => {
    const createReplay = vi.fn(async () => composed);
    const addDeck = vi.fn(async () => "deck-new");
    const go = vi.fn();
    const onClose = vi.fn();
    const privateReplay: Block = {
      ...(WORLD.blocks.get("b-11") as Block),
      private: true,
      creditText: "Speaker credit",
    };

    mount(
      <AttachSlidesSheet w={WORLD} b={privateReplay} inChan={EV_BIO_ID} face={{ createReplay, addDeck, go }} onClose={onClose} t={t} />,
    );

    const doc = new File([PDF], "Local.pdf", { type: "application/pdf" });
    const picker = get<HTMLInputElement>(".aa-slide-chips input[type=file]");
    await act(async () => {
      Object.defineProperty(picker, "files", { value: [doc], configurable: true });
      picker.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const submitBtn = [...document.body.querySelectorAll<HTMLButtonElement>(".ui-sheet button")].find(
      (b) => b.textContent?.trim() === "挂接课件",
    );
    await act(async () => submitBtn?.click());
    expect(createReplay).not.toHaveBeenCalled();
    expect(addDeck).toHaveBeenCalledExactlyOnceWith(EV_BIO_ID, { title: "11", doc, take: TAPE_11.id }, true, {
      creditText: "Speaker credit",
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("does not offer hidden, private, pending-review, cross-event, or portrait A4 summary PDFs as public Slides sources", () => {
    for (const flags of [
      { private: true },
      { state: "hide" as const },
      { waiting: true },
      { event: EV_SLEEP_ID },
      { w: 595, h: 842 },
      { docRole: "file" as const },
    ]) {
      const blocks = new Map(WORLD.blocks);
      blocks.set(SLIDE_BLOCK.id, { ...SLIDE_BLOCK, ...flags });
      if ("private" in flags || "state" in flags || "waiting" in flags || "event" in flags) {
        blocks.set("b-11", { ...makeAudioBlock("b-11", "Session", TAPE_11, EV_BIO_ID), ...flags });
        const w = { ...WORLD, blocks };
        expect(deckTakesOf(w, EV_BIO_ID, t).find((take) => take.id === TAPE_11.id && take.eventId === EV_BIO_ID)).toBeUndefined();
      }
      expect(deckSlidesOf({ ...WORLD, blocks }, EV_BIO_ID)).toEqual([]);
    }
  });
});
