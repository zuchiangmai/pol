// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import { type FakeService, start } from "@pol/app-kit/testing";
import { applyLanguages, appWords } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { type AddApi, AddSheet } from "../src/client/add.tsx";
import { ArchiveRecap } from "../src/client/materials.tsx";
import { deckSlidesOf, deckTakesOf } from "../src/client/take-pick.tsx";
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

  test("shows recording own name, linked event badge, and live right-pane transcript; searches spoken words, hides short clips, auto-fills empty event, and reuses existing event slides", async () => {
    const addDeck = vi.fn(async () => "deck-created");
    const loadTapes = vi.fn(async () => undefined);
    const api: AddApi = {
      dests: () => WORLD.dests,
      have: () => [],
      card: async () => null,
      addItem: async () => "id1",
      addDeck,
      takes: (chanId) => deckTakesOf(WORLD, chanId, t),
      slides: (chanId) => deckSlidesOf(WORLD, chanId),
      readSlide: async (sl) => new File([PDF], sl.name, { type: sl.type }),
      firstPage: async () => "HRV 心率变异性 二区有氧",
      loadTapes,
      me: ALICE,
      people: () => [{ id: ALICE, name: "Alice" }],
      sharerName: () => "Alice",
      preview: () => "",
      unpreview: () => undefined,
    };

    mount(<AddSheet api={api} dest="" onClose={vi.fn()} onSee={vi.fn()} t={t} />);

    const deckTab = [...document.body.querySelectorAll("button")].find((b) => b.textContent?.includes("图文稿（录音 + 幻灯片）"));
    expect(deckTab).toBeTruthy();
    await act(async () => {
      deckTab?.click();
    });

    expect(loadTapes).toHaveBeenCalled();

    const finder = document.body.querySelector(".aa-finder") as HTMLElement;
    expect(finder).toBeTruthy();
    expect(finder.textContent).toContain("11");
    expect(finder.textContent).toContain("Biohacking Week 1");
    expect(finder.textContent).not.toContain("Test001");
    expect(finder.textContent).toContain("短试音 · 1");

    const reader = document.body.querySelector(".aa-tk-reader") as HTMLElement;
    expect(reader.textContent).toContain("Dr. Lin:");
    expect(reader.textContent).toContain("HRV 心率变异性指标与二区有氧");

    const searchInput = finder.querySelector('input[type="search"]') as HTMLInputElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(searchInput, "早餐");
      searchInput.dispatchEvent(new Event("input", { bubbles: true }));
      searchInput.dispatchEvent(new Event("change", { bubbles: true }));
    });

    expect(finder.querySelectorAll(".aa-tk-card")).toHaveLength(1);
    expect(finder.textContent).toContain("ZOOM0014.m4a");
    expect(finder.textContent).toContain("1 处命中");
    expect(finder.querySelector("mark")?.textContent).toBe("早餐");

    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(searchInput, "");
      searchInput.dispatchEvent(new Event("input", { bubbles: true }));
      searchInput.dispatchEvent(new Event("change", { bubbles: true }));
    });

    const card11 = [...finder.querySelectorAll<HTMLButtonElement>(".aa-tk-card")].find((el) => el.textContent?.includes("11"));
    expect(card11).toBeTruthy();
    await act(async () => {
      card11?.click();
    });

    expect(document.body.querySelector("#aa-dest-v")?.textContent).toContain("Biohacking Week 1");

    const existingSlideBtn = [...document.body.querySelectorAll<HTMLButtonElement>(".aa-slide-chip")].find((b) =>
      b.textContent?.includes("HRV-Protocol.pdf"),
    );
    expect(existingSlideBtn).toBeTruthy();
    await act(async () => {
      existingSlideBtn?.click();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(finder.textContent).toContain("与幻灯片吻合");

    const createBtn = [...document.body.querySelectorAll<HTMLButtonElement>("button.aa-go")].find((b) =>
      b.textContent?.includes("生成图文稿"),
    );
    expect(createBtn?.disabled).toBe(false);
    await act(async () => {
      createBtn?.click();
    });

    expect(addDeck).toHaveBeenCalledTimes(1);
    expect(addDeck).toHaveBeenCalledWith(
      EV_BIO_ID,
      expect.objectContaining({
        take: TAPE_11.id,
        title: "HRV Evening Protocol",
      }),
      false,
      null,
    );
  });

  test("Event recap Upload sheet exposes the Option 2 Slide transcript synthesis tab", async () => {
    const kit = standardKit();
    const owner = {
      event: { city: CITY, event: EV_BIO_REF },
      sub: EV_BIO_REF,
      phase: "after" as const,
      surface: "recap" as const,
      role: "host" as const,
      from: "/events" as const,
    };
    const box = mount(
      <ArchiveRecap
        {...kit}
        {...owner}
        t={t}
        useArchive={hookOf(cell(WORLD))}
        usePref={hookOf(cell({}))}
        useNames={hookOf(cell({ of: () => "Alice" }))}
        setPref={vi.fn(async () => undefined)}
        add={vi.fn(async () => "id1")}
        addDeck={vi.fn(async () => "deck-1")}
        card={vi.fn(async () => null)}
        preview={() => ""}
        unpreview={() => undefined}
        tidy={vi.fn(async () => null)}
        firstPage={vi.fn(async () => "")}
      />,
    );

    const uploadBtn = box.querySelector("[data-upload]") as HTMLButtonElement;
    expect(uploadBtn).toBeTruthy();
    await act(async () => {
      uploadBtn.click();
    });

    const deckTab = [...document.body.querySelectorAll("button")].find((b) => b.textContent?.includes("图文稿（录音 + 幻灯片）"));
    expect(deckTab).toBeTruthy();
    await act(async () => {
      deckTab?.click();
    });
    expect(document.body.querySelector(".aa-finder")?.textContent).toContain("11");
  });

  test("picking an event by calendar date in 添加至 automatically scopes Option 2 to that event's recordings and transcript", async () => {
    const api: AddApi = {
      dests: () => WORLD.dests,
      have: () => [],
      card: async () => null,
      addItem: async () => "id1",
      addDeck: async () => "deck-1",
      takes: (chanId) => deckTakesOf(WORLD, chanId, t),
      slides: (chanId) => deckSlidesOf(WORLD, chanId),
      readSlide: async (sl) => new File([PDF], sl.name, { type: sl.type }),
      firstPage: async () => "",
      loadTapes: async () => undefined,
      me: ALICE,
      people: () => [{ id: ALICE, name: "Alice" }],
      sharerName: () => "Alice",
      preview: () => "",
      unpreview: () => undefined,
    };

    mount(<AddSheet api={api} dest="" onClose={vi.fn()} onSee={vi.fn()} t={t} />);

    const deckTab = [...document.body.querySelectorAll("button")].find((b) => b.textContent?.includes("图文稿（录音 + 幻灯片）"));
    await act(async () => {
      deckTab?.click();
    });

    const destTrigger = document.body.querySelector<HTMLButtonElement>(".aa-dest .aa-sel");
    expect(destTrigger).toBeTruthy();
    await act(async () => {
      destTrigger?.click();
    });

    const calPop = document.body.querySelector(".aa-cal") as HTMLElement;
    expect(calPop).toBeTruthy();
    const dayBtns = [...calPop.querySelectorAll<HTMLButtonElement>(".ui-cal-day.ar-cal-has button")];
    expect(dayBtns.length).toBeGreaterThanOrEqual(2);
    const dec2Btn = dayBtns.find((b) => b.textContent?.trim() === "2");
    expect(dec2Btn).toBeTruthy();
    await act(async () => {
      dec2Btn?.click();
    });

    const sleepEventRow = [...calPop.querySelectorAll<HTMLButtonElement>(".ar-cal-ev-row")].find((b) =>
      b.textContent?.includes("Sleep Week"),
    );
    expect(sleepEventRow).toBeTruthy();
    await act(async () => {
      sleepEventRow?.click();
    });

    const finder = document.body.querySelector(".aa-finder") as HTMLElement;
    expect(finder.querySelectorAll(".aa-tk-card")).toHaveLength(1);
    expect(finder.textContent).toContain("ZOOM0014.m4a");
    expect(finder.textContent).toContain("本场活动 · 1");
    expect(document.body.querySelector(".aa-tk-reader")?.textContent).toContain("第一口早餐蛋白质");
  });
});
