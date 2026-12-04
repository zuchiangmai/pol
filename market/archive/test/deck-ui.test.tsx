// @vitest-environment happy-dom

import { applyLanguages, appWords } from "@pol/locale/words";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { type AddApi, AddSheet } from "../src/client/add.tsx";
import { DeckRead, TranslateBar } from "../src/client/deck.tsx";
import { SpacePage } from "../src/client/space.tsx";
import type { ArchiveStoreProps } from "../src/client/store.ts";
import type { Archive, ArcTape, Block, Chan } from "../src/model.ts";

let root: Root | null = null;
const t = appWords("archive");
beforeAll(async () => {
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

const TAPE: ArcTape = {
  id: "did:zu:alice~t1",
  by: "did:zu:alice",
  event: "did:zu:host~ev1",
  at: 1_780_000_000_000,
  dur: 120_000,
  parts: [{ n: 0, file: "bafy-a1", size: 1000, t0: 0, dur: 120_000, mime: "audio/mpeg", lv: "445566" }],
  marks: [],
  segs: [
    { t: 0, d: 4000, sp: "1", text: "Prediction markets are epistemic engines." },
    { t: 45_000, d: 4000, sp: "1", text: "Every slide stays synced with the full transcript." },
  ],
  names: new Map([["1", "Anon"]]),
  langs: new Map([
    [
      "zh-Hans",
      new Map([
        [0, { text: "预测市场是认知引擎。", of: "Prediction markets are epistemic engines." }],
        [45_000, { text: "每页幻灯片与完整逐字稿同步。", of: "Every slide stays synced with the full transcript." }],
      ]),
    ],
  ]),
  tr: "",
  trText: [],
};

const DECK_BLOCK: Block = {
  id: "deck1",
  ref: "did:zu:alice~d1",
  by: "did:zu:alice",
  at: 1_780_000_000_000,
  kind: "deck",
  title: "From Event Markets to Information Finance",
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
  take: TAPE.id,
  dur: 120_000,
  files: [{ file: "bafy-pdf", size: 2048, type: "application/pdf", name: "infofi.pdf" }],
  pages: 2,
  flip: {
    flips: [
      { t: 0, page: 1 },
      { t: 45_000, page: 2 },
    ],
    end: 120_000,
    src: "hand",
  },
  from: [],
  in: [{ chan: "ev1", block: "deck1", by: "did:zu:alice", at: 1_780_000_000_000, own: true }],
  event: "ev1",
  state: "open",
  private: false,
  sharer: { by: "did:zu:alice" },
  pending: false,
  inCity: true,
  may: { see: true, talk: true, share: true, flip: true, open: true, hide: true, drop: true, mine: true },
};

const EV_CHAN: Chan = {
  id: "ev1",
  ref: "did:zu:host~ev1",
  kind: "event",
  by: "did:zu:host",
  at: 1_780_000_000_000,
  updated: 1_780_000_000_000,
  title: "The Future Is Tradable",
  about: "",
  status: "event",
  city: "did:zu:city",
  list: [{ chan: "ev1", block: "deck1", by: "did:zu:alice", at: 1_780_000_000_000, own: true }],
  in: [],
  ev: {
    id: "ev1",
    ref: "did:zu:host~ev1",
    host: "did:zu:host",
    at: 1_780_000_000_000,
    title: "The Future Is Tradable",
    about: "",
    start: Date.UTC(2026, 9, 15, 6, 0),
    end: Date.UTC(2026, 9, 15, 8, 0),
    tz: "Asia/Bangkok",
    place: "4Seas",
    review: "ok",
    state: "",
    polis: "did:zu:city",
    going: new Set(),
    here: new Set(),
  },
  pending: false,
  may: { add: true, file: true },
};

const WORLD: Archive = {
  read: true,
  me: "did:zu:alice",
  here: { id: "did:zu:city", name: "ZuChiangMai", member: true, steward: true },
  residents: ["did:zu:alice", "did:zu:host"],
  chans: new Map([["ev1", EV_CHAN]]),
  blocks: new Map([["deck1", DECK_BLOCK]]),
  conns: new Map(),
  comments: new Map(),
  cities: new Map(),
  tapes: new Map([[TAPE.id, TAPE]]),
  dests: [{ id: "ev1", kind: "event", title: "The Future Is Tradable", files: true, open: true }],
  ai: "did:zu:city",
  cards: false,
};

test("DeckRead renders synchronized slide sections, switches AI translation language, and saves edited flips", async () => {
  const saveFlips = vi.fn(async () => undefined);
  const translateTake = vi.fn(async () => ({ done: 2, total: 2 }));
  const box = mount(
    <DeckRead
      b={DECK_BLOCK}
      w={WORLD}
      face={{
        openDeck: async () => ({
          kind: "pdf",
          count: 2,
          ratio: () => 9 / 16,
          draw: () => undefined,
          text: async () => "",
          cover: async () => null,
          close: () => undefined,
        }),
        saveFlips,
        translateTake,
        at: () => 0,
      }}
      toast={vi.fn()}
      useFile={() => "blob:mock"}
      Slide={({ label }) => <div className="mock-slide">{label}</div>}
      t={t}
    />,
  );
  await act(async () => {});
  expect(box.querySelectorAll(".ar-dk-sec")).toHaveLength(2);
  expect(box.textContent).toContain("Prediction markets are epistemic engines.");

  const langTrigger = box.querySelector(".ar-lang-btn") as HTMLButtonElement;
  expect(langTrigger).toBeTruthy();
  await act(async () => {
    langTrigger.click();
  });
  const zhBtn = [...document.body.querySelectorAll(".ar-lang-opt")].find((b) => b.getAttribute("lang") === "zh-Hans");
  expect(zhBtn).toBeTruthy();
  await act(async () => {
    (zhBtn as HTMLButtonElement).click();
  });
  expect(box.textContent).toContain("预测市场是认知引擎。");

  const editBtn = box.querySelector('button[aria-label="调整翻页"]') as HTMLButtonElement;
  expect(editBtn).toBeTruthy();
  await act(async () => {
    editBtn.click();
  });
  const saveBtn = box.querySelector('button[aria-label="保存"]') as HTMLButtonElement;
  expect(saveBtn).toBeTruthy();
  await act(async () => {
    saveBtn.click();
  });
  expect(saveFlips).toHaveBeenCalledTimes(1);
});

const STAND_IN_DECK = {
  kind: "pdf" as const,
  count: 2,
  ratio: () => 9 / 16,
  draw: () => undefined,
  text: async () => "",
  cover: async () => null,
  close: () => undefined,
};

test("DeckRead with its file not yet on this device reads the transcript without slide boxes, then opens the deck by itself once the file arrives", async () => {
  let arrived = false;
  const openDeck = vi.fn(async () => {
    if (!arrived) throw new Error("Can’t preview this file.");
    return STAND_IN_DECK;
  });
  const missing = vi.fn(async () => !arrived);
  const face = { openDeck, missing, at: () => 0 };
  const render = (): React.ReactNode => (
    <DeckRead
      b={DECK_BLOCK}
      w={WORLD}
      face={face}
      toast={vi.fn()}
      useFile={() => (arrived ? "blob:arrived" : "")}
      Slide={({ label }) => <div className="mock-slide">{label}</div>}
      t={t}
    />
  );
  const box = mount(render());
  await act(async () => {});
  expect(box.querySelector(".ar-fill-why")?.textContent).toBe(t("This file hasn’t synced to this device yet. It opens once synced."));
  expect(box.querySelectorAll(".mock-slide")).toHaveLength(0);
  expect(box.textContent).toContain("Prediction markets are epistemic engines.");

  arrived = true;
  await act(async () => {
    root?.render(render());
  });
  await act(async () => {});
  expect(openDeck).toHaveBeenCalledTimes(2);
  expect(box.querySelector(".ar-fill-why")).toBeNull();
  expect(box.querySelectorAll(".mock-slide").length).toBeGreaterThan(0);
});

test("DeckRead with a file on this device that will not parse says so and shows no endless slide boxes", async () => {
  const box = mount(
    <DeckRead
      b={DECK_BLOCK}
      w={WORLD}
      face={{
        openDeck: async () => {
          throw new Error("Can’t preview this file.");
        },
        missing: async () => false,
        at: () => 0,
      }}
      toast={vi.fn()}
      useFile={() => "blob:here"}
      Slide={({ label }) => <div className="mock-slide">{label}</div>}
      t={t}
    />,
  );
  await act(async () => {});
  expect(box.querySelector(".ar-fill-why")?.textContent).toBe(t("Can’t preview this file."));
  expect(box.querySelectorAll(".mock-slide")).toHaveLength(0);
  expect(box.textContent).toContain("Prediction markets are epistemic engines.");
});

test("DeckRead keeps one slide beside the text, turns it with playback, lets a reader scroll away and come back, and opens full screen", async () => {
  const box = mount(
    <DeckRead
      b={DECK_BLOCK}
      w={WORLD}
      face={{ openDeck: async () => STAND_IN_DECK, at: () => 0 }}
      toast={vi.fn()}
      useFile={() => "blob:mock"}
      Slide={({ label }) => <div className="mock-slide">{label}</div>}
      t={t}
    />,
  );
  await act(async () => {});
  const pinned = (): string[] => [...box.querySelectorAll(".ar-dk-pin .mock-slide")].map((el) => el.textContent ?? "");
  expect(pinned()).toEqual([t("Page {n}", { n: 1 })]);
  expect(box.querySelectorAll(".ar-dk-flow .mock-slide")).toHaveLength(0);

  const second = [...box.querySelectorAll(".ar-dk-sent")].find((el) => el.textContent?.includes("Every slide stays synced"));
  await act(async () => {
    (second as HTMLButtonElement).click();
  });
  expect(pinned()).toEqual([t("Page {n}", { n: 2 })]);
  expect(second?.classList.contains("now")).toBe(true);

  const reader = box.querySelector(".ar-dk-read") as HTMLElement;
  expect(box.querySelector(".ar-dk-jump")).toBeNull();
  await act(async () => {
    reader.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 120 }));
  });
  const back = box.querySelector(".ar-dk-jump") as HTMLButtonElement;
  expect(back.textContent).toBe(t("Back to Playback"));
  await act(async () => {
    back.click();
  });
  expect(box.querySelector(".ar-dk-jump")).toBeNull();

  const grow = box.querySelector(`button[aria-label="${t("Full screen")}"]`) as HTMLButtonElement;
  await act(async () => {
    grow.click();
  });
  expect(reader.classList.contains("full")).toBe(true);
  expect(box.querySelector(`button[aria-label="${t("Exit full screen")}"]`)).toBeTruthy();
  await act(async () => {
    reader.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(reader.classList.contains("full")).toBe(false);
});

const buttonNamed = (text: string): HTMLButtonElement | undefined =>
  [...document.body.querySelectorAll("button")].find((x) => x.textContent?.trim() === text);

test("the language menu lists the languages kept, and heads the ones the city's AI can translate into apart", async () => {
  const box = mount(
    <TranslateBar
      w={WORLD}
      tp={TAPE}
      lang=""
      onLang={vi.fn()}
      translateTake={vi.fn(async () => ({ done: 2, total: 2 }))}
      toast={vi.fn()}
      t={t}
    />,
  );
  const trigger = box.querySelector(".ar-lang-btn") as HTMLButtonElement;
  expect(trigger.textContent).toContain("原文");
  await act(async () => {
    trigger.click();
  });
  const list = document.body.querySelector(".ar-lang-list")?.textContent ?? "";
  expect(list).toContain("简体中文");
  expect(document.body.querySelector(".ar-lang-ai-h")?.textContent).toBe("翻译为");
  const chips = [...document.body.querySelectorAll(".ar-lang-chip")].map((x) => x.getAttribute("lang"));
  expect(chips).not.toContain("zh-Hans");
  expect(chips).toContain("ja");
});

test("translating into a new language asks first, naming the city's AI and the language; cancelling sends nothing", async () => {
  const translateTake = vi.fn(async () => ({ done: 2, total: 2 }));
  const onLang = vi.fn();
  const toast = vi.fn();
  const box = mount(<TranslateBar w={WORLD} tp={TAPE} lang="" onLang={onLang} translateTake={translateTake} toast={toast} t={t} />);
  await act(async () => {
    (box.querySelector(".ar-lang-btn") as HTMLButtonElement).click();
  });
  await act(async () => {
    (document.body.querySelector('.ar-lang-chip[lang="ja"]') as HTMLButtonElement).click();
  });
  expect(translateTake).not.toHaveBeenCalled();
  expect(onLang).not.toHaveBeenCalled();
  expect(document.body.querySelector(".ui-alert-title")?.textContent).toBe("将转写稿翻译为日本語？");
  expect(document.body.querySelector(".ui-alert-description")?.textContent).toBe("转写稿将发送给本城的 AI");
  await act(async () => {
    buttonNamed("取消")?.click();
  });
  expect(document.body.querySelector(".ui-alert-title")).toBeNull();
  expect(translateTake).not.toHaveBeenCalled();

  await act(async () => {
    (box.querySelector(".ar-lang-btn") as HTMLButtonElement).click();
  });
  await act(async () => {
    (document.body.querySelector('.ar-lang-chip[lang="ja"]') as HTMLButtonElement).click();
  });
  await act(async () => {
    buttonNamed("翻译")?.click();
  });
  expect(onLang).toHaveBeenCalledWith("ja");
  expect(translateTake).toHaveBeenCalledWith(TAPE.id, "ja", expect.any(Function), expect.any(AbortSignal));
  expect(toast).toHaveBeenCalledWith("已翻译为日本語");
});

test("the rest of a shown language is offered as one action with no count, and asks first too", async () => {
  const tp: ArcTape = { ...TAPE, langs: new Map([["zh-Hans", new Map([[0, { text: "预测市场是认知引擎。", of: "" }]])]]) };
  const translateTake = vi.fn(async () => ({ done: 1, total: 1 }));
  const box = mount(<TranslateBar w={WORLD} tp={tp} lang="zh-Hans" onLang={vi.fn()} translateTake={translateTake} toast={vi.fn()} t={t} />);
  await act(async () => {
    (box.querySelector(".ar-lang-btn") as HTMLButtonElement).click();
  });
  const fill = document.body.querySelector(".ar-lang-fill") as HTMLButtonElement;
  expect(fill.textContent).toBe("补译");
  await act(async () => {
    fill.click();
  });
  expect(document.body.querySelector(".ui-alert-description")?.textContent).toBe("尚未翻译的句子将发送给本城的 AI");
  await act(async () => {
    buttonNamed("翻译")?.click();
  });
  expect(translateTake).toHaveBeenCalledWith(tp.id, "zh-Hans", expect.any(Function), expect.any(AbortSignal));
});

test("a running translation shows its progress and stops on request, saying the finished lines are kept", async () => {
  let progress: ((done: number, total: number) => void) | undefined;
  let signal: AbortSignal | undefined;
  let finish: (() => void) | undefined;
  const translateTake = vi.fn(
    (_id: string, _lang: string, on?: (done: number, total: number) => void, stop?: AbortSignal) =>
      new Promise<{ readonly done: number; readonly total: number }>((ok) => {
        progress = on;
        signal = stop;
        finish = () => ok({ done: 1, total: 2 });
      }),
  );
  const toast = vi.fn();
  const box = mount(<TranslateBar w={WORLD} tp={TAPE} lang="" onLang={vi.fn()} translateTake={translateTake} toast={toast} t={t} />);
  await act(async () => {
    (box.querySelector(".ar-lang-btn") as HTMLButtonElement).click();
  });
  await act(async () => {
    (document.body.querySelector('.ar-lang-chip[lang="ja"]') as HTMLButtonElement).click();
  });
  await act(async () => {
    buttonNamed("翻译")?.click();
  });
  await act(async () => {
    progress?.(1, 2);
  });
  expect(box.querySelector(".ar-lang-busy")?.textContent).toContain("翻译中…");
  expect(box.querySelector(".ar-lang-busy b")?.textContent).toBe("50%");
  await act(async () => {
    (box.querySelector('.ar-lang-busy button[aria-label="停止翻译"]') as HTMLButtonElement).click();
  });
  expect(signal?.aborted).toBe(true);
  await act(async () => {
    finish?.();
  });
  expect(toast).toHaveBeenCalledWith("已停止翻译，已翻译的部分已保存");
  expect(box.querySelector(".ar-lang-busy")).toBeNull();
});

test("a translated line whose sentence changed shows the original dimmed, and no line carries a tag", async () => {
  const tp: ArcTape = {
    ...TAPE,
    langs: new Map([
      [
        "zh-Hans",
        new Map([
          [0, { text: "预测市场是认知引擎。", of: "Prediction markets are epistemic engines." }],
          [45_000, { text: "旧译文", of: "An older sentence." }],
        ]),
      ],
    ]),
  };
  const box = mount(
    <DeckRead
      b={DECK_BLOCK}
      w={{ ...WORLD, tapes: new Map([[tp.id, tp]]) }}
      face={{
        openDeck: async () => ({
          kind: "pdf",
          count: 2,
          ratio: () => 9 / 16,
          draw: () => undefined,
          text: async () => "",
          cover: async () => null,
          close: () => undefined,
        }),
        at: () => 0,
      }}
      toast={vi.fn()}
      useFile={() => "blob:mock"}
      Slide={({ label }) => <div className="mock-slide">{label}</div>}
      t={t}
    />,
  );
  await act(async () => {});
  await act(async () => {
    (box.querySelector(".ar-lang-btn") as HTMLButtonElement).click();
  });
  await act(async () => {
    (document.body.querySelector('.ar-lang-opt[lang="zh-Hans"]') as HTMLButtonElement).click();
  });
  const sents = [...box.querySelectorAll(".ar-dk-sent")];
  expect(sents.map((x) => [x.textContent, x.classList.contains("dim")])).toEqual([
    ["预测市场是认知引擎。", false],
    ["Every slide stays synced with the full transcript.", true],
  ]);
  expect(box.querySelectorAll(".ar-tag.warn")).toHaveLength(0);
  expect(box.textContent).not.toContain("旧译文");
});

const UI_BLOCKS_STATE = {
  look: { view: "blocks" as const, kind: "all" as const },
  query: "",
  chanViews: {},
  unsaid: {},
};
const useBlocksStore: ArchiveStoreProps["useStore"] = (sel) => sel(UI_BLOCKS_STATE);

test("SpacePage items view shows deck kind filter and dual-pane calendar event picker", async () => {
  const actions: ArchiveStoreProps["actions"] = {
    setLook: vi.fn(),
    setQuery: vi.fn(),
    setChanView: vi.fn(),
    setUnsaid: vi.fn(),
  };
  const pickEvent = vi.fn();
  const box = mount(
    <SpacePage
      w={WORLD}
      who={null}
      tabs={null}
      canNew={false}
      onNew={vi.fn()}
      pickEvent={pickEvent}
      useStore={useBlocksStore}
      actions={actions}
      ask={vi.fn()}
      setPicking={vi.fn()}
      keys={() => () => {}}
      wide
      names={{ of: () => "Alice" }}
      useFile={() => undefined}
      t={t}
    />,
  );
  const trigger = box.querySelector(".ar-date-btn") as HTMLButtonElement;
  expect(trigger.getAttribute("aria-label")).toBe("按日历或名称选活动");
  expect(box.textContent).toContain("图文稿");
  await act(async () => {
    trigger.click();
  });
  expect(document.body.textContent).toContain("The Future Is Tradable");
  const evRow = [...document.body.querySelectorAll(".ar-cal-ev-row")].find((el) => el.textContent?.includes("The Future Is Tradable"));
  expect(evRow).toBeTruthy();
  await act(async () => {
    (evRow as HTMLButtonElement).click();
  });
  expect(pickEvent).toHaveBeenCalledWith("ev1");
});

test("the event calendar opens on the month of the latest event with material, not of the material put in last", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2026, 11, 4, 12, 0));
  try {
    const DEC = Date.UTC(2026, 11, 2, 6, 0);
    const late: Block = {
      ...DECK_BLOCK,
      id: "deck2",
      ref: "did:zu:alice~d2",
      at: 1_770_000_000_000,
      in: [{ chan: "ev2", block: "deck2", by: "did:zu:alice", at: 1_770_000_000_000, own: true }],
      event: "ev2",
    };
    const ev2: Chan = {
      ...EV_CHAN,
      id: "ev2",
      ref: "did:zu:city~sola-ev2",
      by: "did:zu:city",
      title: "Longevity Masterclass",
      list: late.in,
      ev: {
        ...(EV_CHAN.ev as NonNullable<Chan["ev"]>),
        id: "ev2",
        ref: "did:zu:city~sola-ev2",
        host: "did:zu:city",
        title: "Longevity Masterclass",
        start: DEC,
        end: DEC + 7_200_000,
      },
    };
    const w: Archive = {
      ...WORLD,
      chans: new Map([
        ["ev1", EV_CHAN],
        ["ev2", ev2],
      ]),
      blocks: new Map([
        ["deck1", DECK_BLOCK],
        ["deck2", late],
      ]),
    };
    const box = mount(
      <SpacePage
        w={w}
        who={null}
        tabs={null}
        canNew={false}
        onNew={vi.fn()}
        useStore={useBlocksStore}
        actions={{ setLook: vi.fn(), setQuery: vi.fn(), setChanView: vi.fn(), setUnsaid: vi.fn() }}
        ask={vi.fn()}
        setPicking={vi.fn()}
        wide
        keys={() => () => {}}
        names={{ of: () => "Alice" }}
        useFile={() => undefined}
        t={t}
      />,
    );
    await act(async () => {
      (box.querySelector(".ar-date-btn") as HTMLButtonElement).click();
    });
    const pane = document.body.querySelector(".ar-cal-pane");
    expect(pane?.textContent).toContain("12月");
    expect(pane?.textContent).not.toContain("10月");
  } finally {
    vi.useRealTimers();
  }
});

test("AddSheet offers standalone Slide Transcript synthesis tab when addDeck is provided", async () => {
  const addDeck = vi.fn(async () => "deck-new");
  const api: AddApi = {
    dests: () => WORLD.dests,
    have: () => [],
    card: async () => null,
    addItem: async () => "id1",
    addDeck,
    takes: () => [{ id: TAPE.id, title: "InfoFi Talk", dur: 120_000, event: "The Future Is Tradable" }],
    me: WORLD.me,
    people: () => [{ id: WORLD.me, name: "Alice" }],
    sharerName: () => "Alice",
    preview: () => "",
    unpreview: () => undefined,
  };
  mount(<AddSheet api={api} dest="ev1" onClose={vi.fn()} onSee={vi.fn()} t={t} />);
  const deckTab = [...document.body.querySelectorAll("button")].find((b) => b.textContent?.includes("图文稿（录音 + 幻灯片）"));
  expect(deckTab).toBeTruthy();
  await act(async () => {
    (deckTab as HTMLButtonElement).click();
  });
  expect(document.body.textContent).toContain("InfoFi Talk");
  expect(document.body.textContent).toContain("生成图文稿");
});

test("DeckRead downloads slides, translated transcript, and recording, and toggles 精排图文 with AI compose and AI align", async () => {
  const saveText = vi.fn();
  const saveRecording = vi.fn(async () => true);
  const design = vi.fn(async (payload: unknown) => {
    const mode = (payload as { mode?: string }).mode;
    if (mode === "align") {
      return {
        flips: [
          { t: 0, page: 1 },
          { t: 45_000, page: 2 },
        ],
      };
    }
    return {
      collapsed: [1],
      sections: [
        {
          title: "预测市场是信息金融底座",
          slide: 2,
          t: 45_000,
          paragraphs: [{ t: 45_000, text: "每页幻灯片与完整逐字稿同步。" }],
          quote: "让观点在真实约束下收敛。",
        },
      ],
    };
  });
  const box = mount(
    <DeckRead
      b={DECK_BLOCK}
      w={WORLD}
      title="InfoFi Keynote"
      face={{
        openDeck: async () => ({
          kind: "pdf",
          count: 2,
          ratio: () => 9 / 16,
          draw: () => undefined,
          text: async (i) => (i === 0 ? "Cover" : "InfoFi"),
          cover: async () => null,
          close: () => undefined,
        }),
        saveFlips: vi.fn(async () => undefined),
        translateTake: vi.fn(async () => ({ done: 2, total: 2 })),
        design,
        saveText,
        saveRecording,
        online: () => true,
        at: () => 0,
      }}
      toast={vi.fn()}
      useFile={() => "blob:mock"}
      Slide={({ label }) => <div className="mock-slide">{label}</div>}
      t={t}
    />,
  );
  await act(async () => {});

  const dlBtn = box.querySelector('button[aria-label="下载"]') as HTMLButtonElement;
  expect(dlBtn).toBeTruthy();
  await act(async () => {
    dlBtn.click();
  });
  expect(document.body.textContent).toContain("下载幻灯片");
  expect(document.body.textContent).toContain("下载转写稿");
  expect(document.body.textContent).toContain("下载录音");

  const textDl = [...document.body.querySelectorAll(".ar-dl-item")].find((el) => el.textContent?.includes("下载转写稿"));
  await act(async () => {
    (textDl as HTMLButtonElement).click();
  });
  expect(saveText).toHaveBeenCalledTimes(1);
  expect(saveText.mock.calls[0]?.[0]).toContain("Prediction markets are epistemic engines.");

  await act(async () => {
    dlBtn.click();
  });
  const audioDl = [...document.body.querySelectorAll(".ar-dl-item")].find((el) => el.textContent?.includes("下载录音"));
  await act(async () => {
    (audioDl as HTMLButtonElement).click();
  });
  expect(saveRecording).toHaveBeenCalledTimes(1);

  const editBtn = box.querySelector('button[aria-label="调整翻页"]') as HTMLButtonElement;
  await act(async () => {
    editBtn.click();
  });
  const aiAlignBtn = [...box.querySelectorAll("button")].find((b) => b.textContent?.includes("自动对齐"));
  expect(aiAlignBtn).toBeTruthy();
  await act(async () => {
    (aiAlignBtn as HTMLButtonElement).click();
  });
  expect(design).toHaveBeenCalledWith(expect.objectContaining({ mode: "align" }));

  const artTab = [...box.querySelectorAll(".ar-dk-mode button")].find((b) => b.textContent === "精排图文");
  expect(artTab).toBeTruthy();
  await act(async () => {
    (artTab as HTMLButtonElement).click();
  });
  const aiArtBtn = [...box.querySelectorAll("button")].find((b) => b.textContent?.includes("AI 精排"));
  expect(aiArtBtn).toBeTruthy();
  await act(async () => {
    (aiArtBtn as HTMLButtonElement).click();
  });
  expect(box.textContent).toContain("预测市场是信息金融底座");
  expect(box.textContent).toContain("让观点在真实约束下收敛。");
  expect(box.textContent).toContain("已折叠 1 页");
});
