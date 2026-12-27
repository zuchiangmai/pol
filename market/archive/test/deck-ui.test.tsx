// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import { applyLanguages, appWords } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { type AddApi, AddSheet } from "../src/client/add.tsx";
import { AttachSlidesSheet } from "../src/client/attach-slides.tsx";
import { ArticleRead, DeckRead } from "../src/client/deck.tsx";
import { nameOf } from "../src/client/home.tsx";
import { articleHtml } from "../src/client/lib/edited.ts";
import { openInZuPost } from "../src/client/lib/zupost.ts";
import { OpeningArticle } from "../src/client/manuscript.tsx";
import { PlazaArticle } from "../src/client/plaza-article.tsx";
import { TranslateBar } from "../src/client/reading.tsx";
import { SpacePage } from "../src/client/space.tsx";
import type { ArchiveStoreProps } from "../src/client/store.ts";
import type { ArcFlipSet, Archive, ArchivePref, ArcTape, Block, Chan } from "../src/model.ts";

const prefOf = (pref: ArchivePref = {}) => ({
  usePref: hookOf(cell(pref)),
  useTranslateProgress: hookOf(cell(new Map())),
  setPref: vi.fn(async () => undefined),
});

let root: Root | null = null;
const t = appWords("archive");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const flushFocusScope = (): Promise<void> =>
  act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });
beforeAll(async () => {
  await applyLanguages(["zh-Hans"]);
});

afterEach(async () => {
  if (root) {
    await act(async () => root?.unmount());
    root = null;
  }
  document.body.replaceChildren();
  await flushFocusScope();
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

test("DeckRead opens on the translation in the reader's interface language, lets the owner inspect the transcript without saving it as a default, and saves edited flips", async () => {
  const saveFlips = vi.fn(async () => undefined);
  const translateTake = vi.fn(async () => ({ done: 2, total: 2 }));
  const pref = prefOf();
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
        ...pref,
      }}
      toast={vi.fn()}
      useFile={() => "blob:mock"}
      Slide={({ label }) => <div className="mock-slide">{label}</div>}
      t={t}
    />,
  );
  await act(async () => {});
  expect(box.querySelectorAll(".ar-dk-sec")).toHaveLength(2);
  expect(box.textContent).toContain("预测市场是认知引擎。");
  expect(box.textContent).not.toContain("Prediction markets are epistemic engines.");

  const langTrigger = box.querySelector(".ar-lang-btn") as HTMLButtonElement;
  expect(langTrigger).toBeTruthy();
  await act(async () => {
    langTrigger.click();
  });
  const original = [...document.body.querySelectorAll(".ar-lang-opt")].find((b) => !b.hasAttribute("lang"));
  await act(async () => {
    (original as HTMLButtonElement).click();
  });
  expect(box.textContent).toContain("Prediction markets are epistemic engines.");
  expect(pref.setPref).not.toHaveBeenCalled();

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

const TURNS: ArcFlipSet = {
  flips: [
    { t: 0, page: 1 },
    { t: 45_000, page: 2 },
  ],
  end: 120_000,
  src: "hand",
};

const LONG_TAPE: ArcTape = {
  ...TAPE,
  dur: 600_000,
  parts: [{ n: 0, file: "bafy-a1", size: 1000, t0: 0, dur: 600_000, mime: "audio/mpeg", lv: "445566" }],
  segs: [...TAPE.segs, { t: 300_000, d: 4000, sp: "2", text: "Chatter after the talk ended." }],
  langs: new Map(),
};

const rangeOf = (b: Block, saveFlips = vi.fn(async () => undefined)): HTMLElement =>
  mount(
    <DeckRead
      b={b}
      w={{ ...WORLD, tapes: new Map([[LONG_TAPE.id, LONG_TAPE]]) }}
      face={{ openDeck: async () => STAND_IN_DECK, saveFlips, ...prefOf({ tr: "" }) }}
      toast={vi.fn()}
      useFile={() => "blob:mock"}
      Slide={({ label }) => <div className="mock-slide">{label}</div>}
      t={t}
    />,
  );

test("DeckRead sets where the talk ends in the page-turn editor, and reads and plays only up to there", async () => {
  const saveFlips = vi.fn(async () => undefined);
  const box = rangeOf({ ...DECK_BLOCK, dur: 600_000, flip: { ...TURNS, end: 600_000 } }, saveFlips);
  await act(async () => {});
  expect(box.textContent).toContain("Chatter after the talk ended.");
  await act(async () => {
    (box.querySelector('button[aria-label="调整翻页"]') as HTMLButtonElement).click();
  });
  const pick = box.querySelector('select[aria-label="当前页"]') as HTMLSelectElement;
  expect([...pick.options].map((o) => o.textContent)).toContain("本场结束");
  await act(async () => {
    pick.value = "-1";
    pick.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const second = [...box.querySelectorAll<HTMLAnchorElement>(".ar-dk-sent")].find((a) => a.textContent?.startsWith("Every slide"));
  await act(async () => {
    second?.click();
  });
  const after = [...box.querySelectorAll<HTMLAnchorElement>(".ar-dk-sent")].find((a) => a.textContent?.startsWith("Chatter"));
  expect(after?.className).toContain("dim");
  await act(async () => {
    (box.querySelector('button[aria-label="保存"]') as HTMLButtonElement).click();
  });
  expect(saveFlips).toHaveBeenCalledWith("deck1", TURNS.flips, 49_000);

  await act(async () => root?.unmount());
  root = null;
  const cut = rangeOf({ ...DECK_BLOCK, dur: 600_000, flip: { ...TURNS, end: 49_000 } });
  await act(async () => {});
  expect(cut.textContent).not.toContain("Chatter after the talk ended.");
  const range = cut.querySelector(".ar-dk-range") as HTMLInputElement;
  expect(range.max).toBe("49000");
  expect(cut.querySelector(".ar-dk-guess")).toBeNull();
});

const RECAP_BLOCK: Block = {
  ...DECK_BLOCK,
  id: "recap1",
  ref: `deck:${DECK_BLOCK.ref}`,
  deckRef: DECK_BLOCK.ref,
  kind: "recap",
};

const EDITED = {
  title: "Markets that know things",
  lead: "Why a price can carry knowledge.",
  sections: [
    {
      slide: 1,
      t: 0,
      title: "A price is a claim",
      paragraphs: [
        { t: 0, text: "Every price says something.", marks: [[0, 11]] as const },
        { t: 2_000, text: "It is public.", kind: "point" as const },
        { t: 3_000, text: "It is costly to get wrong.", kind: "point" as const },
      ],
    },
    {
      slide: 2,
      t: 45_000,
      title: "Where it fails",
      paragraphs: [
        { t: 45_000, text: "Thin markets mislead.", kind: "quote" as const, cite: "The speaker" },
        { t: 45_000, text: "The second slide", kind: "figure" as const, slide: 2 },
      ],
    },
  ],
};

const articleWith = (
  b: Block,
  extra: {
    readonly tr?: string;
    readonly article?: string;
    readonly ai?: string;
    readonly saveText?: () => void;
    readonly readBytes?: (cid: string) => Promise<Uint8Array | undefined>;
    readonly sources?: readonly Block[];
    readonly useFile?: (cid: string, type: string) => string | undefined;
  } = {},
): HTMLElement =>
  mount(
    <ArticleRead
      b={b}
      w={{ ...WORLD, ai: extra.ai ?? WORLD.ai, blocks: new Map([b, ...(extra.sources ?? [])].map((x) => [x.id, x])) }}
      face={{
        openDeck: async () => STAND_IN_DECK,
        setCredits: vi.fn(async () => undefined),
        ...(extra.saveText ? { saveText: extra.saveText } : {}),
        ...(extra.readBytes ? { readBytes: extra.readBytes } : {}),
        articleLanguage: () => extra.article ?? null,
        ...prefOf({ tr: extra.tr ?? "" }),
      }}
      toast={vi.fn()}
      useFile={extra.useFile ?? (() => "blob:mock")}
      Slide={({ label }) => <div className="mock-slide">{label}</div>}
      t={t}
    />,
  );

const photo: Block = {
  ...DECK_BLOCK,
  kind: "image",
  id: "a1".repeat(32),
  ref: "did:zu:host~photo",
  pic: "bafy-event-photo",
  picType: "image/jpeg",
  title: "A question from the audience",
};

function illustrated(photos: readonly Block[], cover?: Block): Block {
  const article = {
    ...EDITED,
    sections: [
      ...EDITED.sections,
      {
        title: "After the talk",
        t: 50_000,
        slide: 2,
        paragraphs: photos.map((item, index) => ({ t: 50_000 + index, text: `Photo ${index}`, kind: "figure" as const, photo: item.id })),
      },
    ],
  };
  return {
    ...RECAP_BLOCK,
    ...(cover ? { pic: cover.pic, picType: cover.picType, from: [cover.id] } : {}),
    articles: new Map([["en", article]]),
  };
}

test("the reader uses each event photo once, keeps the original slide and omits figcaption on uncaptioned room photos", async ({
  onTestFinished,
}) => {
  let reveal: (() => void) | undefined;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      readonly callback: (rows: { target: Element; isIntersecting: boolean }[]) => void;
      constructor(callback: (rows: { target: Element; isIntersecting: boolean }[]) => void) {
        this.callback = callback;
      }
      observe(el: Element) {
        if (el.classList.contains("ar-ms-image")) reveal = () => this.callback([{ target: el, isIntersecting: true }]);
      }
      unobserve() {}
      disconnect() {}
    },
  );
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  const cover = { ...photo, id: "a2".repeat(32), pic: "bafy-room", title: "The room" };
  const room = { ...photo, id: "a4".repeat(32), pic: "bafy-crowd", title: "Wide room" };
  const copy = { ...photo, id: "a3".repeat(32) };
  const recapBase = illustrated([photo, photo, copy], cover);
  const baseArt = recapBase.articles?.get("en") ?? EDITED;
  const recapWithUncaptioned: Block = {
    ...recapBase,
    articles: new Map([
      [
        "en",
        {
          ...baseArt,
          sections: [
            ...baseArt.sections,
            {
              title: "Room view",
              t: 60_000,
              slide: 2,
              paragraphs: [{ t: 60_000, text: "", kind: "figure" as const, photo: room.id }],
            },
          ],
        },
      ],
    ]),
  };
  const box = articleWith(recapWithUncaptioned, {
    sources: [photo, cover, copy, room],
    article: "en",
    useFile: (cid) => `blob:${cid}`,
  });
  await act(async () => {});
  expect(box.querySelectorAll(".ar-ms-text figure img")).toHaveLength(2);
  expect(box.querySelectorAll(".ar-ms-text figure[data-photo-id]")).toHaveLength(2);
  await act(async () => reveal?.());
  const images = [...box.querySelectorAll<HTMLImageElement>(".ar-ms-text figure img")];
  expect(images.map((img) => [img.src, img.alt])).toEqual([
    ["blob:bafy-room", cover.title],
    ["blob:bafy-event-photo", "Photo 0"],
    ["blob:bafy-crowd", room.title],
  ]);
  expect(box.querySelector(".ar-ms-text > figure img")).toBe(images[0]);
  expect(box.querySelector(".ar-ms-text section figure img")).toBe(images[1]);
  expect([...box.querySelectorAll(".ar-ms-text figcaption")].map((x) => x.textContent)).toEqual(["The second slide", "Photo 0"]);
  expect(box.querySelectorAll(".ar-ms-text .mock-slide")).toHaveLength(1);
  await act(async () => images[1]?.dispatchEvent(new Event("error")));
  expect(box.querySelectorAll(".ar-ms-text section figure img")).toHaveLength(1);
  expect(box.querySelector(".ar-ms-text")?.textContent).toContain("Photo 0");
});

test("a photo already placed in the article stays inline even if it was also selected as cover", async () => {
  const box = articleWith(illustrated([photo], photo), { sources: [photo], article: "en" });
  await act(async () => {});
  expect(box.querySelectorAll(".ar-ms-text img")).toHaveLength(1);
  expect(box.querySelector(".ar-ms-text section img")?.getAttribute("alt")).toBe("Photo 0");
  expect(box.querySelector(".ar-ms-text > figure")).toBeNull();
});

test("an open article drops both the picture and its caption once a source becomes private", async () => {
  const recap = illustrated([photo]);
  const useFile = vi.fn((cid: string) => `blob:${cid}`);
  const face = { openDeck: async () => STAND_IN_DECK, setCredits: vi.fn(async () => undefined), articleLanguage: () => "en", ...prefOf() };
  const show = (image: Block) => (
    <ArticleRead
      b={recap}
      w={{ ...WORLD, blocks: new Map([recap, image].map((b) => [b.id, b])) }}
      face={face}
      toast={vi.fn()}
      useFile={useFile}
      Slide={() => null}
      t={t}
    />
  );
  const box = mount(show(photo));
  await act(async () => {});
  expect(box.querySelector(".ar-ms-text img")?.getAttribute("alt")).toBe("Photo 0");
  useFile.mockClear();
  await act(async () => root?.render(show({ ...photo, private: true })));
  expect(box.querySelector(".ar-ms-text img")).toBeNull();
  expect(box.querySelector(".ar-ms-text")?.textContent).not.toContain("Photo 0");
  expect(useFile.mock.calls.some(([cid]) => cid === photo.pic)).toBe(false);
});

const unavailable: readonly [string, Partial<Block>][] = [
  ["private", { private: true }],
  ["hidden", { state: "hide" }],
  ["removed", { state: "drop" }],
  ["waiting for review", { waiting: true }],
  ["pending upload", { pending: true }],
  ["archived", { archived: true }],
  ["another event", { event: "ev2" }],
  ["not in the city", { inCity: false }],
  ["not visible", { may: { ...photo.may, see: false } }],
  ["a slide file", { kind: "file" }],
  ["a different file type", { picType: "audio/webm" }],
];

test.each(unavailable)("a coordinator never loads a photo that is %s, even as a cover", async (_, changes) => {
  const useFile = vi.fn((cid: string) => `blob:${cid}`);
  const box = articleWith(illustrated([photo], photo), { sources: [{ ...photo, ...changes }], article: "en", useFile });
  await act(async () => {});
  expect(box.querySelectorAll(".ar-ms-text figure")).toHaveLength(1);
  expect(box.querySelector(".ar-ms-text figure")?.textContent).toContain("The second slide");
  expect(box.querySelector(".ar-ms-text")?.textContent).not.toContain("Photo 0");
  expect(useFile.mock.calls.some(([cid]) => cid === photo.pic)).toBe(false);
});

test.each(["missing", "unlinked", "ambiguous"])("cover does not turn into a slide or broken image when %s", async (reason) => {
  const copy = { ...photo, id: "b1".repeat(32) };
  const recap = illustrated(reason === "missing" ? [photo] : [], photo);
  const from = reason === "unlinked" ? [] : reason === "ambiguous" ? [photo.id, copy.id] : [photo.id];
  const useFile = vi.fn((cid: string) => `blob:${cid}`);
  const box = articleWith({ ...recap, from }, { sources: reason === "missing" ? [] : [photo, copy], article: "en", useFile });
  await act(async () => {});
  expect(box.querySelectorAll(".ar-ms-text figure")).toHaveLength(1);
  expect(box.querySelector(".ar-ms-text img")).toBeNull();
  expect(box.querySelector(".ar-ms-text")?.textContent).not.toContain("Photo 0");
  expect(useFile.mock.calls.some(([cid]) => cid === photo.pic)).toBe(false);
});

test("an unresolved file reserves the signed dimensions and reopens the file hook after a timeout", async () => {
  vi.useFakeTimers();
  try {
    const source = { ...photo, w: 1200, h: 800 };
    let available = false;
    const box = articleWith(illustrated([source]), {
      sources: [source],
      article: "en",
      useFile: (cid) => (available && cid === source.pic ? "blob:arrived" : undefined),
    });
    await act(async () => {});
    const frame = box.querySelector<HTMLElement>(".ar-ms-text figure[data-photo-id]");
    expect(frame?.textContent).toContain("Photo 0");
    expect(frame?.querySelector("img")).toBeNull();
    expect(frame?.querySelector<HTMLElement>("[style]")?.style.aspectRatio).toBe("1200 / 800");
    await act(async () => vi.advanceTimersByTimeAsync(15_000));
    available = true;
    await act(async () => vi.advanceTimersByTimeAsync(500));
    expect(frame?.querySelector("img")?.src).toBe("blob:arrived");
    expect(frame?.dataset.lastError).toBe("source");
  } finally {
    vi.useRealTimers();
  }
});

test("linked article images load independently of their event placement, and a private or changed source removes them", async () => {
  const { event: _, ...withoutEvent } = photo;
  const generated = {
    ...withoutEvent,
    by: RECAP_BLOCK.by,
    ref: `${RECAP_BLOCK.by}~fieldnotes-abcdef123456-img-1`,
    inCity: false,
    in: [],
    pic: "bafkreiexported",
  };
  const figure = { t: 0, kind: "figure" as const, text: "Published chart", cid: generated.pic, photo: generated.id, w: 1600, h: 900 };
  const article = { title: "Filed notes", sections: [{ t: 0, slide: 0, title: "Opening", paragraphs: [figure] }] };
  const b = { ...RECAP_BLOCK, from: [generated.id], articles: new Map([["en", article]]) };
  const useFile = vi.fn((cid: string) => (cid ? `blob:${cid}` : undefined));
  const show = (source: Block) => (
    <ArticleRead
      b={b}
      w={{ ...WORLD, blocks: new Map([b, source].map((x) => [x.id, x])) }}
      face={{ openDeck: async () => STAND_IN_DECK, articleLanguage: () => "en", ...prefOf() }}
      toast={vi.fn()}
      useFile={useFile}
      Slide={() => null}
      t={t}
    />
  );
  const box = mount(show(generated));
  expect(box.querySelector(".ar-ms-text img")?.getAttribute("src")).toBe("blob:bafkreiexported");
  expect(box.querySelector(".ar-ms-text img")?.getAttribute("width")).toBe("1600");
  for (const change of [{ private: true }, { pic: "bafkreireplaced" }, { by: "did:zu:someone" }, { waiting: true }]) {
    useFile.mockClear();
    await act(async () => root?.render(show({ ...generated, ...change })));
    expect(box.querySelector("figure")).toBeNull();
    expect(useFile.mock.calls.some(([cid]) => cid === generated.pic)).toBe(false);
  }
});

test("a signed slide image takes priority over the PDF and reconnect retries only a failed image", async () => {
  const figure = { t: 0, kind: "figure" as const, text: "Slide", slide: 1, cid: "bafkreisignedslide", mime: "image/png", w: 1600, h: 900 };
  const article = { title: "Field notes", sections: [{ t: 0, slide: 1, title: "Opening", paragraphs: [figure] }] };
  const b = { ...RECAP_BLOCK, articles: new Map([["en", article]]) };
  const openDeck = vi.fn(async () => STAND_IN_DECK);
  let resume: (() => void) | undefined;
  const useFile = vi.fn((cid: string) => (cid ? `blob:${cid}` : undefined));
  const box = mount(
    <ArticleRead
      b={b}
      w={WORLD}
      face={{
        openDeck,
        articleLanguage: () => "en",
        ...prefOf(),
        onReconnect(retry) {
          resume = retry;
          return () => {
            resume = undefined;
          };
        },
      }}
      toast={vi.fn()}
      useFile={useFile}
      Slide={() => null}
      t={t}
    />,
  );
  expect(openDeck).not.toHaveBeenCalled();
  expect(useFile.mock.calls.map(([cid]) => cid).filter(Boolean)).toEqual([figure.cid]);
  const img = box.querySelector("figure img");
  if (!img) throw new Error("Missing slide");
  expect(img?.getAttribute("src")).toBe("blob:bafkreisignedslide");
  Object.defineProperty(img, "decode", {
    value: async () => {
      throw new Error("Bad image");
    },
  });
  await act(async () => img?.dispatchEvent(new Event("load")));
  expect(box.querySelector("figure")?.dataset.lastError).toBe("decode");
  await act(async () => resume?.());
  expect(box.querySelector("figure img")?.getAttribute("src")).toBe("blob:bafkreisignedslide");
  expect(box.querySelector("figure")?.dataset.attempts).toBe("2");
});

test("repeated failures preserve the caption and let the reader retry only the affected picture", async () => {
  vi.useFakeTimers();
  try {
    const cover = { ...photo, id: "b2".repeat(32), pic: "bafy-cover" };
    const box = articleWith(illustrated([photo], cover), { sources: [photo, cover], article: "en", useFile: (cid) => `blob:${cid}` });
    await act(async () => {});
    const hero = box.querySelector("figure[data-cover] img");
    const frame = box.querySelector<HTMLElement>("figure[data-photo-id]");
    for (const ms of [500, 1500, 3000]) {
      const img = frame?.querySelector("img");
      expect(img).toBeTruthy();
      await act(async () => img?.dispatchEvent(new Event("error")));
      await act(async () => vi.advanceTimersByTimeAsync(ms));
    }
    expect(frame?.querySelector("figcaption")?.textContent).toBe("Photo 0");
    expect(frame?.querySelector("button")?.textContent).toBe(t("Try Again"));
    expect(frame?.dataset.attempts).toBe("3");
    await act(async () => frame?.querySelector("button")?.click());
    const image = frame?.querySelector("img");
    if (!image) throw new Error("Missing retried photo");
    expect(image?.src).toBe("blob:bafy-event-photo");
    Object.defineProperties(image, { naturalWidth: { value: 1200 }, naturalHeight: { value: 800 }, decode: { value: async () => {} } });
    await act(async () => image?.dispatchEvent(new Event("load")));
    expect(frame?.dataset.state).toBe("ready");
    expect(frame?.dataset.attempts).toBe("4");
    expect(frame?.querySelector("button")).toBeNull();
    expect(box.querySelector("figure[data-cover] img")).toBe(hero);
  } finally {
    vi.useRealTimers();
  }
});

test("a public opening preserves the cover, source links and emphasis in the reader and export", async () => {
  const p = {
    t: 0,
    text: "See the source.",
    marks: [[8, 14] as const],
    links: [{ start: 4, end: 14, href: "https://example.org/?a=1&b=2" }],
  };
  const article = { title: "Field notes", sections: [{ title: "Findings", t: 0, slide: 0, paragraphs: [p] }] };
  const value = { lang: "en", article, cover: { cid: "bafkreiheroimage", w: 1600, h: 900 } };
  const box = mount(<OpeningArticle value={value} blocks={new Map()} useFile={(cid) => `blob:${cid}`} t={t} />);
  const hero = box.querySelector("figure[data-cover] img");
  expect(hero?.getAttribute("width")).toBe("1600");
  expect(hero?.getAttribute("height")).toBe("900");
  expect(hero?.getAttribute("fetchpriority")).toBe("high");
  const exported = new DOMParser().parseFromString(articleHtml("Field notes", "en", article, new Map()), "text/html");
  for (const host of [box, exported]) {
    expect(host.querySelector("p a")?.getAttribute("href")).toBe("https://example.org/?a=1&b=2");
    expect(host.querySelector("p a")?.textContent).toBe("the source");
    expect(host.querySelector("p a strong")?.textContent).toBe("source");
  }
});

test.each([
  ["", "Original writer"],
  ["orig", "Original writer"],
  ["zh-Hans", "Translator"],
  ["missing", null],
])("a Garden Article link selects only a published language (%s) and its own credit", async (lang, author) => {
  const block: Block = {
    ...RECAP_BLOCK,
    kind: "article",
    creator: [{ name: "Slide designer" }],
    articles: new Map([
      ["", EDITED],
      ["zh-Hans", { ...EDITED, title: "译稿" }],
    ]),
    articleCredits: new Map([
      ["", { by: WORLD.me, key: "script", lang: "", creator: [{ name: "Original writer" }] }],
      ["zh-Hans", { by: WORLD.me, key: "translated", lang: "zh-Hans", creator: [{ name: "Translator" }] }],
    ]),
  };
  const box = articleWith(block, { article: lang ?? "", tr: lang === "" ? "zh-Hans" : "" });
  await act(async () => {});
  expect(box.querySelector(".ar-ms-text .ar-credits")?.textContent ?? null).toBe(author);
  if (author) {
    expect(box.querySelector(".ar-ms-text h2")?.textContent).toBe(lang === "zh-Hans" ? "译稿" : EDITED.title);
    expect(box.querySelector(".ar-ms-text")?.textContent).not.toContain("Slide designer");
  }
});

test("a Recap keeps its original headline and linked speaker line, with editing and contributions outside the text", async () => {
  const speaker = { name: "Alice", did: WORLD.me, roleName: "Speaker" };
  const creator = [{ name: "Editor alias", did: WORLD.me, roleName: "Editor" }, speaker, { name: "Bob", roleName: "Presenter" }];
  const title = "Alice on Markets that know things";
  const subtitle = "Why prices reflect <beliefs>";
  const credit = {
    by: WORLD.me,
    key: "english",
    lang: "en",
    creator,
    contributor: [{ name: "Editorial team", roleName: "Editor" }],
    translator: [{ name: "Translator team" }],
    agent: [{ model: "model-v2", roleName: "Drafting" }],
    creditText: "Internal note",
  };
  const block: Block = {
    ...RECAP_BLOCK,
    title,
    creator,
    articles: new Map([["en", { ...EDITED, title, subtitle }]]),
    articleCredits: new Map([["en", credit]]),
    may: { ...RECAP_BLOCK.may, creditArticle: ["en"] },
  };
  const saveText = vi.fn();
  const box = articleWith(block, { saveText });
  await act(async () => {});
  expect(nameOf(block, undefined, t)).toBe(title);
  const article = box.querySelector(".ar-ms-text");
  expect(article?.querySelector("h2")?.textContent).toBe(title);
  expect(article?.textContent).not.toContain(subtitle);
  expect(article?.querySelector(".ar-credits")?.textContent).toBe(
    `Alice · ${t("Speaker")}${t(", ", { $ctx: "Separator between several names in a list" })}Bob · Presenter`,
  );
  expect(article?.querySelector(".ar-credits a")?.getAttribute("href")).toMatch(/^\/@/);
  expect(article?.querySelector(".ar-credits button")).toBeNull();
  expect(box.textContent).not.toMatch(/Editor alias|Editorial team|Translator team|model-v2|Internal note/);
  expect(box.querySelector(".ar-contributions")).toBeNull();
  await act(async () => box.querySelector<HTMLButtonElement>('button[aria-label="下载"]')?.click());
  await act(async () => document.querySelector<HTMLButtonElement>(".ar-dl-item")?.click());
  const [html, file] = saveText.mock.calls[0] ?? [];
  expect(html).toContain("<h1>Alice on Markets that know things</h1>");
  expect(html).not.toContain("Why prices reflect &lt;beliefs&gt;");
  expect(html).not.toMatch(/Editor alias|Editorial team|Translator team|model-v2|Internal note/);
  expect(file).toBe("Alice on Markets that know things.html");
  const edit = box.querySelector<HTMLButtonElement>('.ar-dk-acts button[aria-label*="English"]');
  expect(edit?.title).toBe(t("Edit credits · {language}", { language: "English" }));
  await act(async () => edit?.click());
  const panel = document.querySelector('[role="dialog"]');
  expect(panel?.textContent).toContain("English");
  expect(panel?.textContent).toContain("Editorial team");
  expect(panel?.textContent).toContain("Translator team");
  expect(panel?.textContent).toContain("model-v2");
});

test("ArticleRead lays the recap out as an article and downloads it as one HTML page", async () => {
  const saveText = vi.fn();
  const box = articleWith({ ...RECAP_BLOCK, articles: new Map([["", EDITED]]) }, { saveText });
  await act(async () => {});
  expect(box.querySelector(".ar-ms-text h2")?.textContent).toBe("Markets that know things");
  expect(box.querySelector(".ar-ms-text strong")?.textContent).toBe("Every price");
  expect(box.querySelectorAll(".ar-ms-text ul li")).toHaveLength(2);
  expect(box.querySelector(".ar-ms-text blockquote cite")?.textContent).toBe("The speaker");
  expect(box.querySelector(".ar-ms-text figcaption")?.textContent).toBe("The second slide");
  expect([...box.querySelectorAll(".ar-ms-toc button span")].map((x) => x.textContent)).toEqual(["A price is a claim", "Where it fails"]);
  expect(box.querySelector(".ar-dk-pin")).toBeNull();
  expect(box.textContent).not.toContain("Prediction markets are epistemic engines.");
  await act(async () => {
    (box.querySelector('button[aria-label="下载"]') as HTMLButtonElement).click();
  });
  const item = [...document.body.querySelectorAll<HTMLButtonElement>(".ar-dl-item")].find((x) => x.textContent?.includes("下载回顾稿"));
  await act(async () => {
    item?.click();
  });
  const [html, name, type] = saveText.mock.calls[0] ?? [];
  expect(html).toContain("<h1>Markets that know things</h1>");
  expect(html).toContain("<h2>Where it fails</h2>");
  expect(html).toContain("<ul><li>It is public.</li><li>It is costly to get wrong.</li></ul>");
  expect(html).toContain("<strong>Every price</strong> says something.");
  expect(name).toBe("Markets that know things.html");
  expect(type).toBe("text/html;charset=utf-8");
});

test("downloading before scrolling embeds the cover and every eligible image without temporary URLs", async () => {
  const cover = { ...photo, id: "b2".repeat(32), pic: "bafy-cover" };
  const second = { ...photo, id: "c3".repeat(32), pic: "bafy-second" };
  const bytes = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="), (c) =>
    c.charCodeAt(0),
  );
  const readBytes = vi.fn(async (cid: string) => {
    return Uint8Array.of(...bytes, cid.length);
  });
  const saveText = vi.fn();
  const box = articleWith(illustrated([photo, second], cover), { sources: [cover, photo, second], article: "en", saveText, readBytes });
  await act(async () => {});
  expect(box.querySelectorAll("figure img")).toHaveLength(2);
  expect(readBytes).not.toHaveBeenCalled();
  await act(async () => box.querySelector<HTMLButtonElement>('button[aria-label="下载"]')?.click());
  const item = [...document.body.querySelectorAll<HTMLButtonElement>(".ar-dl-item")].find((x) => x.textContent?.includes("下载回顾稿"));
  await act(async () => item?.click());
  await vi.waitFor(() => expect(saveText).toHaveBeenCalledOnce());
  expect(readBytes.mock.calls.map(([cid]) => cid)).toEqual([cover.pic, photo.pic, second.pic]);
  const [html] = saveText.mock.calls[0] ?? [];
  expect(html).not.toContain("blob:");
  expect(html.match(/data:image\/png;base64/g)).toHaveLength(3);
});

test("ArticleRead keeps the untitled opening and links only named or numbered chapters", async () => {
  const sections = [
    {
      slide: 0,
      t: 0,
      paragraphs: [
        { t: 0, text: "Welcome." },
        { t: 0, text: "The venue", kind: "figure" as const, photo: photo.id },
      ],
    },
    { slide: 0, t: 1, title: "First question", paragraphs: [{ t: 1, text: "Why here?" }] },
    { slide: 2, t: 2, paragraphs: [{ t: 2, text: "Look at this map." }] },
  ];
  const box = articleWith({ ...RECAP_BLOCK, articles: new Map([["en", { ...EDITED, sections }]]) }, { sources: [photo] });
  await act(async () => {});
  expect(box.querySelector(".ar-ms-text section p")?.textContent).toBe("Welcome.");
  expect(box.querySelector(".ar-ms-text figcaption")?.textContent).toBe("The venue");
  const headings = box.querySelectorAll(".ar-ms-text h3");
  const chapters = box.querySelectorAll<HTMLButtonElement>(".ar-ms-toc button");
  const labels = ["First question", t("Page {n}", { n: 2 })];
  expect([...headings].map((h) => h.textContent)).toEqual(labels);
  expect([...chapters].map((button) => button.textContent)).toEqual(labels);
  await act(async () => chapters[0]?.click());
  expect(document.activeElement === headings[0]).toBe(true);
  expect(chapters[0]?.getAttribute("aria-current")).toBe("true");
});

test("ArticleRead hides both contents controls when only one chapter has a label", async () => {
  const sections = [
    { slide: 0, t: 0, paragraphs: [{ t: 0, text: "Welcome." }] },
    { slide: 0, t: 1, title: "First question", paragraphs: [{ t: 1, text: "Why here?" }] },
  ];
  const box = articleWith({ ...RECAP_BLOCK, articles: new Map([["en", { ...EDITED, sections }]]) });
  await act(async () => {});
  expect(box.querySelector(".ar-ms-toc")).toBeNull();
  expect(box.querySelector(".ar-ms-jump")).toBeNull();
});

test("ArticleRead keeps chapters with the same playback time independently navigable", async () => {
  const article = { ...EDITED, sections: EDITED.sections.map((s) => ({ ...s, t: 0 })) };
  const box = articleWith({ ...RECAP_BLOCK, articles: new Map([["", article]]) });
  await act(async () => {});
  const headings = box.querySelectorAll(".ar-ms-text h3");
  const chapters = box.querySelectorAll<HTMLButtonElement>(".ar-ms-toc button");
  await act(async () => chapters[1]?.click());
  expect(document.activeElement === headings[1]).toBe(true);
  expect(chapters[1]?.getAttribute("aria-current")).toBe("true");
  expect(chapters[0]?.hasAttribute("aria-current")).toBe(false);
  await act(async () => chapters[0]?.click());
  expect(document.activeElement === headings[0]).toBe(true);
});

test("the compact contents picker opens the selected section and leaves focus on its heading", async () => {
  const box = articleWith({ ...RECAP_BLOCK, articles: new Map([["", EDITED]]) });
  await act(async () => {});
  const contents = box.querySelector<HTMLButtonElement>(`.ar-dk-bar button[aria-label="${t("Contents")}"]`);
  expect(contents).toBeTruthy();
  await act(async () => contents?.click());
  await flushFocusScope();
  const buttons = document.querySelectorAll<HTMLButtonElement>('[role="dialog"] nav button');
  expect(buttons).toHaveLength(2);
  await act(async () => buttons[1]?.click());
  await flushFocusScope();
  expect(contents?.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement === box.querySelectorAll(".ar-ms-text h3")[1]).toBe(true);
});

const creditedArticle: Block = {
  ...RECAP_BLOCK,
  kind: "article",
  articles: new Map([["en", EDITED]]),
  articleCredits: new Map([
    [
      "en",
      {
        by: WORLD.me,
        key: "en",
        lang: "en",
        creator: [{ name: "Speaker One", roleName: "Speaker", url: "https://example.org" }],
        contributor: [{ name: "Editor One", roleName: "Editor" }],
      },
    ],
  ]),
};

test("a Recap reader sees only the speaker, with no access to contributor or edit controls", async () => {
  const box = articleWith({ ...creditedArticle, kind: "recap" });
  await act(async () => {});
  expect(box.querySelector(".ar-ms-text .ar-credits")?.textContent).toBe(`Speaker One · ${t("Speaker")}`);
  expect(box.querySelector(".ar-ms-bar .ar-sharer-e")).toBeNull();
  expect(box.querySelector(`button[aria-label="${t("Contributions")}"]`)).toBeNull();
  expect(box.textContent).not.toContain("Editor One");
});

test("the byline names the speaker and keeps other credits behind a separate article action", async () => {
  const box = articleWith(creditedArticle);
  await act(async () => {});
  const byline = box.querySelector(".ar-ms-text .ar-credits");
  expect(byline?.querySelector("a")?.textContent).toBe("Speaker One");
  expect(byline?.textContent).toContain(t("Speaker"));
  expect(byline?.querySelector("button")).toBeNull();
  expect(box.textContent).not.toContain("Editor One");
  const opener = box.querySelector<HTMLButtonElement>(`.ar-dk-bar button[aria-label="${t("Contributions")}"]`);
  await act(async () => opener?.click());
  expect(document.querySelector(".ar-contributions-list")?.textContent).toContain("Editor One");
});

test("an editor can retry a failed edition credit change without losing contributors", async () => {
  const setCredits = vi.fn(async () => undefined).mockRejectedValueOnce(new Error("Connection lost"));
  const box = mount(
    <ArticleRead
      b={{ ...creditedArticle, may: { ...creditedArticle.may, creditArticle: ["en"] } }}
      w={WORLD}
      face={{ openDeck: async () => STAND_IN_DECK, articleLanguage: () => "en", ...prefOf(), setCredits }}
      toast={vi.fn()}
      useFile={() => undefined}
      Slide={() => null}
      t={t}
    />,
  );
  const opener = box.querySelector<HTMLButtonElement>('.ar-ms-bar button[aria-haspopup="menu"]');
  await act(async () => {
    opener?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  await flushFocusScope();
  const items = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'));
  expect(items.map((item) => item.textContent)).toEqual([t("Contributions"), t("Edit creator")]);
  await act(async () => items[1]?.click());
  await flushFocusScope();
  await act(async () => buttonNamed(t("Save"))?.click());
  expect(document.querySelector('[role="alert"]')?.textContent).toBe("Connection lost");
  await act(async () => buttonNamed(t("Save"))?.click());
  expect(setCredits).toHaveBeenCalledTimes(2);
  expect(setCredits).toHaveBeenLastCalledWith(
    creditedArticle.id,
    expect.objectContaining({ contributor: [{ name: "Editor One", roleName: "Editor" }] }),
    "en",
  );
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

test("ArticleRead shows the original manuscript when the chosen language only has one from before titles", async () => {
  const old = { sections: [{ slide: 1, t: 0, paragraphs: [{ t: 0, text: "旧稿逐句译文。" }] }] };
  const box = articleWith(
    {
      ...RECAP_BLOCK,
      articles: new Map([
        ["zh-Hans", old],
        ["", EDITED],
      ]),
    },
    { tr: "zh-Hans" },
  );
  await act(async () => {});
  expect(box.querySelector(".ar-ms-text h2")?.textContent).toBe("Markets that know things");
  expect(box.querySelector(".ar-lang-btn")).toBeNull();
});

test("ArticleRead exposes manuscript languages in the language switcher and targets the paired deck draft ref when present", async () => {
  const selected = vi.fn();
  const zhEdited = {
    ...EDITED,
    title: "能够汇聚分散知识的市场",
    lead: "价格把分散的信号压缩为一个公开数字。",
  };
  const noTrTape = { ...TAPE, langs: new Map() };
  const box = mount(
    <ArticleRead
      onEditionChange={selected}
      b={{
        ...RECAP_BLOCK,
        articles: new Map([
          ["", EDITED],
          ["zh-Hans", zhEdited],
        ]),
      }}
      w={{ ...WORLD, ai: "", tapes: new Map([[noTrTape.id, noTrTape]]) }}
      face={{
        openDeck: async () => STAND_IN_DECK,
        setCredits: vi.fn(async () => undefined),
        articleLanguage: () => "zh-Hans",
        ...prefOf(),
      }}
      toast={vi.fn()}
      useFile={() => "blob:mock"}
      Slide={({ label }) => <div className="mock-slide">{label}</div>}
      t={t}
    />,
  );
  await act(async () => {});
  expect(box.querySelector(".ar-ms-text h2")?.textContent).toBe("能够汇聚分散知识的市场");
  expect(selected).toHaveBeenLastCalledWith({ draftId: RECAP_BLOCK.ref, articleLang: "zh-Hans" });
  const langBtn = box.querySelector(".ar-lang-btn") as HTMLButtonElement | null;
  expect(langBtn).toBeTruthy();
  await act(async () => {
    langBtn?.click();
  });
  const origOpt = [...document.body.querySelectorAll<HTMLButtonElement>(".ar-lang-opt")].find((el) => !el.hasAttribute("lang"));
  expect(origOpt).toBeTruthy();
  await act(async () => {
    origOpt?.click();
  });
  expect(box.querySelector(".ar-ms-text h2")?.textContent).toBe("Markets that know things");
  expect(selected).toHaveBeenLastCalledWith({ draftId: RECAP_BLOCK.ref, articleLang: "original" });
  const send = vi.spyOn(window, "postMessage").mockImplementation(() => {});
  openInZuPost({ draftId: RECAP_BLOCK.ref, articleLang: "en" });
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({ type: "ZUPOST_OPEN_STUDIO", draftId: RECAP_BLOCK.ref, articleLang: "en" }),
    window.location.origin,
  );
  send.mockRestore();
});

test("a cold English edition wins over a cached transcript preference, and a late response respects manual and linked choices", async () => {
  const zh = { ...EDITED, title: "中文版" };
  const b: Block = {
    ...RECAP_BLOCK,
    articles: new Map([["zh-Hans", zh]]),
    articleCredits: new Map([["en", { by: WORLD.me, key: "en", lang: "en", file: "english" }]]),
  };
  let finish = (_status: "ready") => {};
  const english = new Promise<"ready">((resolve) => {
    finish = resolve;
  });
  const face = {
    ...prefOf({ tr: "zh-Hans" }),
    openDeck: async () => STAND_IN_DECK,
    loadEdition: vi.fn(() => english),
  };
  const render = (block: Block, request: string | null) => (
    <ArticleRead
      b={block}
      w={WORLD}
      face={{ ...face, articleLanguage: () => request }}
      toast={vi.fn()}
      useFile={() => undefined}
      Slide={() => null}
      t={t}
    />
  );
  const box = mount(render(b, null));
  expect(face.loadEdition).toHaveBeenCalledWith(b.id, "en");
  expect(box.querySelector(".ar-ms-wait")?.textContent).toContain(t("Loading…"));
  expect(box.querySelector(".ar-lang-btn")?.textContent).toBe("English");
  await act(async () => box.querySelector<HTMLButtonElement>(".ar-lang-btn")?.click());
  await act(async () => document.body.querySelector<HTMLButtonElement>('.ar-lang-opt[lang="zh-Hans"]')?.click());
  expect(box.querySelector(".ar-ms-text h2")?.textContent).toBe(zh.title);
  const both = { ...b, articles: new Map(b.articles).set("en", EDITED) };
  await act(async () => {
    finish("ready");
    root?.render(render(both, null));
  });
  expect(box.querySelector(".ar-ms-text h2")?.textContent).toBe(zh.title);
  await act(async () => root?.render(render(both, "en")));
  expect(box.querySelector(".ar-ms-text h2")?.textContent).toBe(EDITED.title);
  await act(async () => root?.render(render(both, "zh-Hans")));
  expect(box.querySelector(".ar-ms-text h2")?.textContent).toBe(zh.title);
  await act(async () => root?.render(render(both, null)));
  expect(box.querySelector(".ar-ms-text h2")?.textContent).toBe(EDITED.title);
  expect(face.loadEdition).toHaveBeenCalledTimes(1);
  expect(face.setPref).not.toHaveBeenCalled();
});

test("a failed legacy English edition retries once, once more on reconnect, and on manual retry", async () => {
  const b = { ...legacyDeck(), articles: new Map([["zh-Hans", { ...EDITED, title: "中文版" }]]) };
  const loadEdition = vi.fn(async () => "unavailable" as const).mockRejectedValueOnce(new Error("offline"));
  let wake: (() => void) | undefined;
  const onReconnect = (fn: () => void) => {
    wake = fn;
    return () => {
      wake = undefined;
    };
  };
  const face = { ...prefOf(), openDeck: async () => STAND_IN_DECK, loadEdition, onReconnect };
  vi.useFakeTimers();
  try {
    const box = mount(<ArticleRead b={b} w={WORLD} face={face} toast={vi.fn()} useFile={() => undefined} Slide={() => null} t={t} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(loadEdition.mock.calls).toEqual([
      [b.id, ""],
      [b.id, ""],
    ]);
    expect(box.querySelector(".ar-ms-wait")?.textContent).toContain(t("Couldn’t load this edition."));
    const reconnect = async () => {
      await act(async () => {
        wake?.();
      });
    };
    await reconnect();
    expect(loadEdition).toHaveBeenCalledTimes(3);
    await reconnect();
    expect(loadEdition).toHaveBeenCalledTimes(3);
    await act(async () => box.querySelector<HTMLButtonElement>(".ar-ms-wait button")?.click());
    expect(loadEdition).toHaveBeenCalledTimes(4);
    expect(loadEdition).toHaveBeenLastCalledWith(b.id, "");
  } finally {
    vi.useRealTimers();
  }
});

test.each(["ready", "stale", "forbidden"] as const)(
  "a %s result without a matching manuscript stops waiting and offers alternatives",
  async (state) => {
    const loadEdition = vi.fn(async () => state);
    const face = { ...prefOf(), articleLanguage: () => "en", openDeck: async () => STAND_IN_DECK, loadEdition };
    const b = { ...legacyDeck(), articles: new Map([["zh-Hans", { ...EDITED, title: "中文版" }]]) };
    const box = mount(<ArticleRead b={b} w={WORLD} face={face} toast={vi.fn()} useFile={() => undefined} Slide={() => null} t={t} />);
    await act(async () => {});
    const message = state === "forbidden" ? t("You don’t have access to this edition.") : t("This edition isn’t available.");
    expect(box.querySelector(".ar-ms-wait")?.textContent).toContain(message);
    expect(box.querySelector(".ar-ms-wait button")).toBeNull();
    expect(loadEdition).toHaveBeenCalledTimes(1);
    await act(async () => box.querySelector<HTMLButtonElement>(".ar-lang-btn")?.click());
    await act(async () => document.body.querySelector<HTMLButtonElement>('.ar-lang-opt[lang="zh-Hans"]')?.click());
    expect(box.querySelector(".ar-ms-text h2")?.textContent).toBe("中文版");
  },
);

test("an unresponsive edition offers retry and a new publication replaces the error", async () => {
  const loadEdition = vi.fn(async () => "invalid" as const).mockImplementationOnce(() => new Promise(() => {}));
  const face = { ...prefOf(), openDeck: async () => STAND_IN_DECK, loadEdition };
  const render = (file: string) => (
    <ArticleRead
      b={{ ...RECAP_BLOCK, articleCredits: new Map([["en", { by: WORLD.me, key: "en", lang: "en", file }]]) }}
      w={WORLD}
      face={face}
      toast={vi.fn()}
      useFile={() => undefined}
      Slide={() => null}
      t={t}
    />
  );
  vi.useFakeTimers();
  try {
    const box = mount(render("first"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(box.querySelector(".ar-ms-wait button")?.textContent).toBe(t("Try Again"));
    await act(async () => box.querySelector<HTMLButtonElement>(".ar-ms-wait button")?.click());
    expect(box.querySelector(".ar-ms-wait")?.textContent).toBe(t("This edition can’t be read."));
    expect(loadEdition).toHaveBeenCalledTimes(2);
    await act(async () => root?.render(render("first")));
    expect(loadEdition).toHaveBeenCalledTimes(2);
    await act(async () => root?.render(render("second")));
    expect(loadEdition).toHaveBeenCalledTimes(3);
  } finally {
    vi.useRealTimers();
  }
});

test("a link to an unpublished language offers the original without starting translation or changing the transcript preference", async () => {
  const face = {
    ...prefOf({ tr: "zh-Hans" }),
    openDeck: async () => STAND_IN_DECK,
    loadEdition: vi.fn(),
    translateTake: vi.fn(),
    articleLanguage: () => "ja",
  };
  const b: Block = { ...RECAP_BLOCK, may: { ...RECAP_BLOCK.may, mine: false, flip: false }, articles: new Map([["", EDITED]]) };
  const box = mount(
    <ArticleRead
      b={b}
      w={{ ...WORLD, me: "did:zu:reader" }}
      face={face}
      toast={vi.fn()}
      useFile={() => undefined}
      Slide={() => null}
      t={t}
    />,
  );
  expect(box.querySelector(".ar-ms-wait")?.textContent).toContain(t("This edition isn’t available."));
  expect(box.querySelector(".ar-ms-wait")?.textContent).toContain(t("Choose another language."));
  await act(async () => box.querySelector<HTMLButtonElement>(".ar-lang-btn")?.click());
  expect(document.body.querySelector(".ar-lang-ai")).toBeNull();
  await act(async () => document.body.querySelector<HTMLButtonElement>(".ar-lang-opt:not([lang])")?.click());
  expect(box.querySelector(".ar-ms-text h2")?.textContent).toBe(EDITED.title);
  expect(face.loadEdition).not.toHaveBeenCalled();
  expect(face.translateTake).not.toHaveBeenCalled();
  expect(face.setPref).not.toHaveBeenCalled();
});

test("ArticleRead explains unavailable editions and keeps the Replay player separate", async () => {
  const box = articleWith(RECAP_BLOCK, { ai: "city" });
  await act(async () => {});
  expect(box.querySelector(".ar-ms-wait")?.textContent).toBe(t("This edition isn’t available."));
  expect(box.textContent).not.toContain("Prediction markets are epistemic engines.");
  await act(async () => root?.unmount());
  root = null;

  const recap: Block = { ...RECAP_BLOCK, articles: new Map([["en", EDITED]]) };
  const replay: Block = { ...DECK_BLOCK, pairedRecapId: recap.id };
  const pure = mount(
    <DeckRead
      b={replay}
      w={{
        ...WORLD,
        blocks: new Map([
          [replay.id, replay],
          [recap.id, recap],
        ]),
      }}
      inChan={EV_CHAN.id}
      face={{ openDeck: async () => STAND_IN_DECK, saveFlips: vi.fn(), ...prefOf() }}
      toast={vi.fn()}
      useFile={() => "blob:mock"}
      Slide={({ label }) => <div className="mock-slide">{label}</div>}
      t={t}
    />,
  );
  await act(async () => {});
  expect(pure.querySelector(".ar-dk-mode")).toBeNull();
  expect(pure.textContent).not.toContain("边听边看");
  expect(pure.textContent).not.toContain("Edited transcript");
  const recapLink = pure.querySelector<HTMLAnchorElement>("a.ar-dk-pill");
  expect(recapLink?.textContent).toBe("阅读回顾稿");
  expect(recapLink?.getAttribute("href")).toBe("/archive/c/the-future-is-tradable-ev1/b/from-event-markets-to-information-recap1");
});

test("DeckRead says page turn times are estimated when they were not set by hand", async () => {
  const box = rangeOf({ ...DECK_BLOCK, flip: { ...TURNS, src: "auto" } });
  await act(async () => {});
  expect(box.querySelector(".ar-dk-guess")?.textContent).toBe("翻页时间为自动估算，可能不准确");
  await act(async () => root?.unmount());
  root = null;
  const { flip, ...bare } = DECK_BLOCK;
  expect(flip).toBeTruthy();
  const none = rangeOf(bare);
  await act(async () => {});
  expect(none.querySelector(".ar-dk-guess")).toBeTruthy();
});

function estimatedReader(text: (index: number) => Promise<string>, count = 2) {
  const { flip, ...bare } = DECK_BLOCK;
  const saveFlips = vi.fn();
  const design = vi.fn();
  const draw = vi.fn();
  const face = {
    openDeck: async () => ({ ...STAND_IN_DECK, kind: "pptx" as const, count, text, draw }),
    saveFlips,
    design,
    ...prefOf(),
  };
  const read = (tape: ArcTape = TAPE, turns?: ArcFlipSet) => (
    <DeckRead
      b={{ ...bare, pages: count, ...(turns ? { flip: turns } : {}) }}
      w={{ ...WORLD, tapes: new Map([[tape.id, tape]]) }}
      face={face}
      toast={vi.fn()}
      useFile={() => "blob:mock"}
      Slide={({ label }) => <div>{label}</div>}
      t={t}
    />
  );
  return { read, draw, saveFlips, design, flip };
}

test("DeckRead estimates page turns from local slide text and speech without saving, rendering, or asking for a design", async () => {
  const text = vi.fn(async (index: number) => (index === 0 ? "Prediction markets" : "Synced transcript"));
  const { read, draw, saveFlips, design } = estimatedReader(text);
  const box = mount(read());
  await act(async () => {});
  const times = () => [...box.querySelectorAll<HTMLElement>(".ar-dk-sec")].map((s) => Number(s.dataset.t));
  expect(times()).toEqual([0, 45_000]);
  expect(box.querySelector(".ar-dk-guess")).toBeTruthy();
  expect(box.querySelector(".ar-dk-range")?.getAttribute("max")).toBe("120000");
  const revised = { ...TAPE, segs: TAPE.segs.map((s) => (s.t ? { ...s, t: 80_000 } : s)) };
  await act(async () => root?.render(read(revised)));
  expect(times()).toEqual([0, 80_000]);
  expect(text.mock.calls).toEqual([
    [0, false],
    [1, false],
  ]);
  expect(draw).not.toHaveBeenCalled();
  expect(saveFlips).not.toHaveBeenCalled();
  expect(design).not.toHaveBeenCalled();
});

test("DeckRead skips saved turns, missing audio and absent transcripts, and cancels a read when live turns arrive", async () => {
  let release = (_text: string) => {};
  const pending = new Promise<string>((resolve) => {
    release = resolve;
  });
  const text = vi.fn(() => pending);
  const { read, flip } = estimatedReader(text);
  const box = mount(read(TAPE, flip));
  await act(async () => {});
  await act(async () => root?.render(read({ ...TAPE, parts: [] })));
  await act(async () => root?.render(read({ ...TAPE, segs: [] })));
  expect(text).not.toHaveBeenCalled();
  await act(async () => root?.render(read()));
  expect(text).toHaveBeenCalledTimes(1);
  await act(async () => root?.render(read(TAPE, { ...TURNS, src: "live" })));
  await act(async () => release("Prediction markets"));
  expect(text).toHaveBeenCalledTimes(1);
  expect(box.querySelector(".ar-dk-guess")).toBeNull();
  expect(box.querySelectorAll<HTMLElement>(".ar-dk-sec")[1]?.dataset.t).toBe("45000");
});

test("DeckRead bounds text reads on long decks and keeps every page and the full audio range for a partial transcript", async () => {
  const text = vi.fn(async (index: number) => (index === 0 ? "Prediction markets" : index === 1 ? "Synced transcript" : ""));
  const { read } = estimatedReader(text, 79);
  const dur = 8_388_600;
  const partial = {
    ...LONG_TAPE,
    dur,
    parts: LONG_TAPE.parts.map((part) => ({ ...part, dur })),
    segs: [...TAPE.segs, { t: 3_739_000, d: 800, sp: "1", text: "End of excerpt." }],
  };
  const box = mount(read(partial));
  await act(async () => {});
  const starts = [...box.querySelectorAll<HTMLElement>(".ar-dk-sec")].map((s) => Number(s.dataset.t));
  expect(starts).toHaveLength(79);
  expect(starts[1]).toBe(45_000);
  expect(starts.at(-1)).toBe(78 * Math.floor(partial.dur / 79));
  expect(box.querySelector(".ar-dk-range")?.getAttribute("max")).toBe(String(partial.dur));
  expect(text.mock.calls.length).toBeLessThanOrEqual(24);
  expect(text.mock.calls.every(([i]) => i < 36)).toBe(true);
  expect(box.querySelectorAll(".ar-dk-sent")).toHaveLength(partial.segs.length);
  const complete = { ...partial, segs: [...partial.segs, { t: dur - 1_000, d: 1_000, sp: "2", text: "End of recording." }] };
  await act(async () => root?.render(read(complete)));
  const readPages = text.mock.calls.map(([i]) => i);
  expect(readPages.some((i) => i >= 36)).toBe(true);
  expect(readPages.length).toBeLessThanOrEqual(24);
  expect(new Set(readPages).size).toBe(readPages.length);
});

test("DeckRead does not treat fragments of different spoken words as matching slide terms", async () => {
  const { read } = estimatedReader(async (index) => (index === 0 ? "Prediction markets" : "Sync script"));
  const box = mount(read());
  await act(async () => {});
  expect(box.querySelectorAll<HTMLElement>(".ar-dk-sec")[1]?.dataset.t).toBe("60000");
});

test("DeckRead keeps the original estimate for repeated headers and missing page text", async () => {
  const text = vi.fn(async (index: number) => {
    if (index === 2) throw new Error("No text");
    return "Prediction markets synced transcript";
  });
  const { read } = estimatedReader(text, 3);
  const box = mount(read({ ...TAPE, segs: [...TAPE.segs, { t: 115_000, d: 1_000, sp: "1", text: "Closing." }] }));
  await act(async () => {});
  expect(text).toHaveBeenCalledTimes(3);
  expect([...box.querySelectorAll<HTMLElement>(".ar-dk-sec")].map((s) => Number(s.dataset.t))).toEqual([0, 40_000, 80_000]);
  expect(box.querySelector(".ar-dk-guess")).toBeTruthy();
});

test("DeckRead with its file not yet on this device reads the transcript without slide boxes, then opens the deck by itself once the file arrives", async () => {
  let arrived = false;
  const openDeck = vi.fn(async () => {
    if (!arrived) throw new Error("Can’t preview this file.");
    return STAND_IN_DECK;
  });
  const missing = vi.fn(async () => !arrived);
  const face = { openDeck, missing, ...prefOf({ tr: "" }) };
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
  expect(box.textContent).toContain("预测市场是认知引擎。");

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
        ...prefOf({ tr: "" }),
      }}
      toast={vi.fn()}
      useFile={() => "blob:here"}
      Slide={({ label }) => <div className="mock-slide">{label}</div>}
      t={t}
    />,
  );
  await act(async () => {});
  expect(box.querySelector(".ar-fill-why")?.textContent).toBe(t("Can’t preview this file."));
  expect(box.querySelectorAll(".ar-fill-why")).toHaveLength(1);
  expect(box.querySelectorAll(".mock-slide")).toHaveLength(0);
  expect(box.querySelector(".ar-dk-pin")).toBeNull();
  expect(box.querySelector(".ar-dk-stage")?.classList.contains("bare")).toBe(true);
  expect(box.textContent).toContain("预测市场是认知引擎。");
});

test("DeckRead keeps one slide beside the text, turns it with playback, lets a reader scroll away and come back, and opens full screen", async () => {
  const box = mount(
    <DeckRead
      b={DECK_BLOCK}
      w={WORLD}
      face={{ openDeck: async () => STAND_IN_DECK, ...prefOf({ tr: "" }) }}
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

  const second = [...box.querySelectorAll(".ar-dk-sent")].find((el) => el.textContent?.includes("每页幻灯片与完整逐字稿同步"));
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

const readDeck = (deck = STAND_IN_DECK): HTMLElement =>
  mount(
    <DeckRead
      b={DECK_BLOCK}
      w={WORLD}
      face={{ openDeck: async () => deck, ...prefOf({ tr: "" }) }}
      toast={vi.fn()}
      useFile={() => "blob:mock"}
      Slide={({ label }) => <div className="mock-slide">{label}</div>}
      t={t}
    />,
  );

test("a width change keeps the followed sentence in view without pulling a reader back from manual scrolling", async () => {
  let resize = (): void => undefined;
  class Watch {
    readonly notify: () => void;
    constructor(notify: () => void) {
      this.notify = notify;
    }
    observe(el: Element): void {
      if (el.classList.contains("ar-dk-read")) resize = this.notify;
    }
    disconnect(): void {
      resize = () => undefined;
    }
  }
  vi.stubGlobal("ResizeObserver", Watch);
  try {
    const box = readDeck();
    await act(async () => {});
    const reader = box.querySelector<HTMLElement>(".ar-dk-read");
    const sentence = box.querySelectorAll<HTMLElement>(".ar-dk-sent")[1];
    if (!reader || !sentence) throw new Error("Expected a reader with a second sentence");
    let width = 720;
    Object.defineProperty(reader, "clientWidth", { get: () => width });
    const scroll = vi.fn();
    sentence.scrollIntoView = scroll;
    await act(async () => sentence.click());
    scroll.mockClear();
    await act(async () => resize());
    width = 390;
    await act(async () => resize());
    expect(scroll).toHaveBeenCalledWith({ behavior: "instant", block: "center" });
    scroll.mockClear();
    await act(async () => resize());
    expect(scroll).not.toHaveBeenCalled();
    await act(async () => {
      reader.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 120 }));
    });
    width = 720;
    await act(async () => resize());
    expect(scroll).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

test("each transcript sentence is a link to its moment in running text: a click seeks, a click that ends a selection or carries a modifier key does not", async () => {
  const box = readDeck();
  await act(async () => {});
  const [first, second] = [...box.querySelectorAll<HTMLElement>(".ar-dk-sent")];
  expect([first?.tagName, second?.tagName]).toEqual(["A", "A"]);
  expect([first?.getAttribute("href"), second?.getAttribute("href")]).toEqual(["?t=0", "?t=45"]);

  const leftToBrowser: boolean[] = [];
  const watch = (e: Event): void => {
    leftToBrowser.push(!e.defaultPrevented);
    e.preventDefault();
  };
  document.addEventListener("click", watch);
  try {
    await act(async () => {
      second?.click();
    });
    expect(second?.classList.contains("now")).toBe(true);

    window.getSelection()?.selectAllChildren(first as HTMLElement);
    await act(async () => {
      first?.click();
    });
    expect(first?.classList.contains("now")).toBe(false);
    window.getSelection()?.removeAllRanges();

    await act(async () => {
      first?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true }));
    });
    expect(first?.classList.contains("now")).toBe(false);
    expect(leftToBrowser).toEqual([false, false, true]);
  } finally {
    document.removeEventListener("click", watch);
  }
});

test("the progress bar is a slider that marks where each slide starts and seeks by dragging and by keys", async () => {
  const box = readDeck();
  await act(async () => {});
  const range = box.querySelector("input.ar-dk-range") as HTMLInputElement;
  expect(range.type).toBe("range");
  expect(range.getAttribute("aria-label")).toBe(t("Playback position"));
  expect(range.max).toBe("120000");
  expect([...box.querySelectorAll<HTMLElement>(".ar-dk-track b")].map((b) => b.style.left)).toEqual(["37.5%"]);
  const pinned = (): string[] => [...box.querySelectorAll(".ar-dk-pin .mock-slide")].map((el) => el.textContent ?? "");
  const shown = (): string | null | undefined => box.querySelector(".ar-time b")?.textContent;

  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(range, "50000");
    range.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(shown()).toBe("0:50");
  expect(pinned()).toEqual([t("Page {n}", { n: 2 })]);

  const press = (key: string): Promise<void> =>
    act(async () => {
      range.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    });
  await press("PageUp");
  expect(shown()).toBe("0:45");
  await press("PageUp");
  expect(shown()).toBe("0:00");
  expect(pinned()).toEqual([t("Page {n}", { n: 1 })]);
  await press("ArrowRight");
  expect(shown()).toBe("0:05");
  await press("PageDown");
  expect(shown()).toBe("0:45");
  expect(range.value).toBe("45000");
  expect(box.querySelector(".ar-dk-jump")).toBeNull();
});

test("slides not shown during the talk are listed flat under a plain heading, with nothing to unfold", async () => {
  const box = readDeck({ ...STAND_IN_DECK, count: 3 });
  await act(async () => {});
  const rest = box.querySelector(".ar-dk-rest") as HTMLElement;
  expect(rest.querySelector("h3")?.textContent).toBe(t("{n, plural, one {# slide} other {# slides}} not shown during the talk", { n: 1 }));
  expect([...rest.querySelectorAll(".mock-slide")].map((el) => el.textContent)).toEqual([t("Page {n}", { n: 3 })]);
  expect(box.querySelector("details, summary")).toBeNull();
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
  expect(trigger.textContent).toContain(t("Transcript"));
  await act(async () => {
    trigger.click();
  });
  const list = document.body.querySelector(".ar-lang-list")?.textContent ?? "";
  expect(list).toContain("简体中文");
  expect(document.body.querySelector('.ar-lang-opt[lang="zh-Hans"]')?.textContent).toBe("简体中文");
  expect(document.body.querySelector(".ar-lang-ai-h")?.textContent).toBe("翻译为");
  const chips = [...document.body.querySelectorAll(".ar-lang-chip")].map((x) => x.getAttribute("lang"));
  expect(chips).not.toContain("zh-Hans");
  expect(chips).toContain("ja");
});

const toggleLanguage = async (lang: string) =>
  act(async () => document.body.querySelector<HTMLButtonElement>(`.ar-lang-chip[lang="${lang}"]`)?.click());

test("selecting languages is reversible, and only Translate sends the confirmed choices to the city's AI", async () => {
  const translateTake = vi.fn(async () => ({ done: 2, total: 2 }));
  const onLang = vi.fn();
  const toast = vi.fn();
  const box = mount(<TranslateBar w={WORLD} tp={TAPE} lang="" onLang={onLang} translateTake={translateTake} toast={toast} t={t} />);
  const toggle = () => act(async () => box.querySelector<HTMLButtonElement>(".ar-lang-btn")?.click());
  await toggle();
  expect(buttonNamed("翻译")?.disabled).toBe(true);
  await toggleLanguage("ja");
  expect(document.body.querySelector('.ar-lang-chip[lang="ja"]')?.getAttribute("aria-pressed")).toBe("true");
  expect(document.body.querySelector(".ar-lang-ai")?.textContent).toContain("转写稿将发送给本城的 AI");
  expect(document.body.querySelector('[role="alertdialog"]')).toBeNull();
  await toggle();
  expect(translateTake).not.toHaveBeenCalled();
  expect(onLang).not.toHaveBeenCalled();
  await toggle();
  expect(buttonNamed("翻译")?.disabled).toBe(true);
  await toggleLanguage("ja");
  await toggleLanguage("de");
  await toggleLanguage("th");
  await toggleLanguage("de");
  expect(document.body.querySelector('.ar-lang-chip[lang="de"]')?.getAttribute("aria-pressed")).toBe("false");
  expect(translateTake).not.toHaveBeenCalled();
  await act(async () => buttonNamed("翻译")?.click());
  expect(translateTake).toHaveBeenCalledTimes(2);
  expect(translateTake).toHaveBeenNthCalledWith(1, TAPE.id, "ja", expect.any(Function), expect.any(AbortSignal));
  expect(translateTake).toHaveBeenNthCalledWith(2, TAPE.id, "th", expect.any(Function), expect.any(AbortSignal));
  expect(onLang).toHaveBeenCalledTimes(1);
  expect(onLang).toHaveBeenCalledWith("ja");
  expect(toast).toHaveBeenCalledTimes(1);
  expect(toast).toHaveBeenCalledWith(expect.stringContaining("日本語"));
  expect(toast).toHaveBeenCalledWith(expect.stringContaining("ไทย"));
  expect(document.body.querySelector(".ar-lang-pop")).toBeNull();
});

test("one article selection uses a common source, continues past errors and retries only unfinished targets", async () => {
  const translateTake = vi
    .fn(async () => ({ done: 2, total: 2 }))
    .mockRejectedValueOnce(new Error("Offline"))
    .mockResolvedValueOnce({ done: 1, total: 2 });
  const onLang = vi.fn();
  const toast = vi.fn();
  const box = mount(
    <TranslateBar
      w={WORLD}
      block={{ ...DECK_BLOCK, kind: "article" }}
      manuscripts={new Map([["fr", EDITED]])}
      lang="fr"
      onLang={onLang}
      translateTake={translateTake}
      toast={toast}
      t={t}
    />,
  );
  await act(async () => box.querySelector<HTMLButtonElement>(".ar-lang-btn")?.click());
  await toggleLanguage("ja");
  await toggleLanguage("th");
  await toggleLanguage("en");
  expect(document.body.querySelector(".ar-lang-ai")?.textContent).toContain("这篇文章将发送给本城 AI");
  await act(async () => buttonNamed("翻译")?.click());
  expect(translateTake).toHaveBeenCalledTimes(3);
  for (const code of ["ja", "th", "en"]) {
    expect(translateTake).toHaveBeenCalledWith(DECK_BLOCK.id, code, expect.any(Function), expect.any(AbortSignal), "article", "fr");
  }
  expect(onLang).toHaveBeenCalledWith("en");
  expect(toast).toHaveBeenCalledWith(expect.stringContaining("日本語"), true);
  expect(toast).toHaveBeenCalledWith(expect.stringContaining("ไทย"), true);
  await act(async () => buttonNamed("重试")?.click());
  expect(document.body.querySelector('[role="alertdialog"]')?.textContent).toContain("日本語");
  expect(document.body.querySelector('[role="alertdialog"]')?.textContent).not.toContain("English");
  await act(async () => buttonNamed("翻译")?.click());
  expect(translateTake).toHaveBeenCalledTimes(5);
  expect(translateTake).toHaveBeenNthCalledWith(4, DECK_BLOCK.id, "ja", expect.any(Function), expect.any(AbortSignal), "article", "fr");
  expect(translateTake).toHaveBeenNthCalledWith(5, DECK_BLOCK.id, "th", expect.any(Function), expect.any(AbortSignal), "article", "fr");
  expect(buttonNamed("重试")).toBeUndefined();
});

test("partial transcript coverage or manuscript-only languages do not render a manual fill action", async () => {
  const tp: ArcTape = { ...TAPE, langs: new Map([["zh-Hans", new Map([[0, { text: "预测市场是认知引擎。", of: "" }]])]]) };
  const box = mount(
    <TranslateBar
      key="tp"
      w={WORLD}
      tp={tp}
      lang="zh-Hans"
      onLang={vi.fn()}
      translateTake={vi.fn(async () => ({ done: 1, total: 1 }))}
      toast={vi.fn()}
      t={t}
    />,
  );
  await act(async () => {
    (box.querySelector(".ar-lang-btn") as HTMLButtonElement).click();
  });
  expect(document.body.querySelector(".ar-lang-pop")).not.toBeNull();
  expect(document.body.querySelector(".ar-lang-fill")).toBeNull();
  expect(document.body.querySelector(".ar-lang-pop")?.textContent).not.toContain("补译");

  await act(async () => {
    root?.render(
      <TranslateBar
        key="ms"
        w={WORLD}
        block={DECK_BLOCK}
        manuscripts={new Map([["zh-Hans", EDITED]])}
        lang="zh-Hans"
        onLang={vi.fn()}
        translateTake={vi.fn(async () => ({ done: 1, total: 1 }))}
        toast={vi.fn()}
        t={t}
      />,
    );
  });
  await act(async () => {
    (box.querySelector(".ar-lang-btn") as HTMLButtonElement).click();
  });
  expect(document.body.querySelector(".ar-lang-pop")).not.toBeNull();
  expect(document.body.querySelector(".ar-lang-fill")).toBeNull();
  expect(document.body.querySelector(".ar-lang-pop")?.textContent).not.toContain("补译");
});

test("a running batch shows its position, stops before the next language and keeps finished lines", async () => {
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
  await toggleLanguage("ja");
  await toggleLanguage("th");
  await act(async () => {
    buttonNamed("翻译")?.click();
  });
  await act(async () => {
    progress?.(1, 2);
  });
  expect(box.querySelector(".ar-lang-busy")?.textContent).toContain("翻译中…");
  expect(box.querySelector(".ar-lang-busy")?.textContent).toContain("1/2");
  expect(box.querySelector(".ar-lang-busy b")?.textContent).toBe("50%");
  expect(translateTake).toHaveBeenCalledTimes(1);
  await act(async () => {
    (box.querySelector('.ar-lang-busy button[aria-label="停止翻译"]') as HTMLButtonElement).click();
  });
  expect(signal?.aborted).toBe(true);
  await act(async () => {
    finish?.();
  });
  expect(translateTake).toHaveBeenCalledTimes(1);
  expect(toast).toHaveBeenCalledWith("已停止翻译，已翻译的部分已保存");
  expect(box.querySelector(".ar-lang-busy")).toBeNull();
});

test.each(["published", "signed out", "permission lost"])(
  "a queued translation rechecks the live item before dispatch (%s)",
  async (change) => {
    let finish: (() => void) | undefined;
    const translateTake = vi.fn(
      () =>
        new Promise<{ done: number; total: number }>((resolve) => {
          finish = () => resolve({ done: 2, total: 2 });
        }),
    );
    const onLang = vi.fn();
    const render = (w: Archive, versions: ReadonlyMap<string, boolean>) => (
      <TranslateBar w={w} tp={TAPE} versions={versions} lang="" onLang={onLang} translateTake={translateTake} toast={vi.fn()} t={t} />
    );
    const box = mount(render(WORLD, new Map()));
    await act(async () => box.querySelector<HTMLButtonElement>(".ar-lang-btn")?.click());
    await toggleLanguage("ja");
    await toggleLanguage("th");
    await act(async () => buttonNamed("翻译")?.click());
    expect(translateTake).toHaveBeenCalledTimes(1);
    const w = change === "signed out" ? { ...WORLD, me: "" } : change === "permission lost" ? { ...WORLD, ai: "" } : WORLD;
    const versions = new Map([["th", change === "published"]]);
    await act(async () => root?.render(render(w, versions)));
    await act(async () => finish?.());
    expect(translateTake).toHaveBeenCalledTimes(1);
    expect(onLang).toHaveBeenCalledTimes(change === "published" ? 1 : 0);
  },
);

test("a stale translation retains its timestamp and omits both raw and outdated words", async () => {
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
        ...prefOf(),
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
    ["…", true],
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
      openCreator={vi.fn()}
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
  expect(box.textContent).toContain("回放");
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
        openCreator={vi.fn()}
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

test.each(["transcript", "questions"])("AddSheet keeps embedded URLs in a %s", async (kind) => {
  const addItem = vi.fn(async () => "id");
  const api: AddApi = {
    dests: () => WORLD.dests,
    have: () => [],
    card: vi.fn(async () => null),
    addItem,
    me: WORLD.me,
    people: () => [],
    preview: () => "",
    unpreview: () => undefined,
  };
  mount(<AddSheet api={api} dest="ev1" onClose={vi.fn()} onSee={vi.fn()} t={t} />);
  const select = document.querySelector<HTMLSelectElement>(".aa-zone-a select");
  const input = document.querySelector<HTMLTextAreaElement>(".aa-in");
  if (!select || !input) throw new Error("Missing text controls");
  await act(async () => {
    select.value = kind;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const body = "\n  Full text\n  https://example.org/transcript\nFinal question?\n";
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(input, body);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => document.querySelector<HTMLButtonElement>(".aa-go")?.click());
  expect(addItem).toHaveBeenCalledTimes(1);
  expect(addItem).toHaveBeenCalledWith("ev1", expect.objectContaining({ kind, body }), false, null);
  expect(api.card).not.toHaveBeenCalled();
});

test("AddSheet omits duplicate Create Replay tab while AttachSlidesSheet upgrades a Replay in place", async () => {
  const addDeck = vi.fn(async () => "deck-new");
  const createReplay = vi.fn(async () => ({ href: "/archive/b/upgraded", created: true }));
  const api: AddApi = {
    dests: () => WORLD.dests,
    have: () => [],
    card: async () => null,
    addItem: async () => "id1",
    addDeck,
    createReplay,
    me: WORLD.me,
    people: () => [{ did: WORLD.me, name: "Alice" }],
    preview: () => "",
    unpreview: () => undefined,
  };
  mount(<AddSheet api={api} dest="ev1" onClose={vi.fn()} onSee={vi.fn()} t={t} />);
  const deckTab = [...document.body.querySelectorAll("button")].find((b) => b.textContent?.trim() === "回放");
  expect(deckTab).toBeUndefined();
  expect(document.body.textContent).not.toContain("创建回放");

  const go = vi.fn();
  const onClose = vi.fn();
  const { files: _files, ...deckWithoutFiles } = DECK_BLOCK;
  const replayAudioBlock = {
    ...deckWithoutFiles,
    id: "audio-replay-1",
    kind: "audio" as const,
    transcribed: true as const,
    event: "ev1",
    take: TAPE.id,
  };
  mount(
    <AttachSlidesSheet
      w={{ ...WORLD, blocks: new Map([...WORLD.blocks, [replayAudioBlock.id, replayAudioBlock]]) }}
      b={replayAudioBlock}
      inChan="ev1"
      face={{ addDeck, createReplay, go }}
      onClose={onClose}
      t={t}
    />,
  );
  expect(document.body.textContent).toContain("挂接课件");
  const picker = document.body.querySelector<HTMLInputElement>(".aa-slide-chips input[type=file]");
  expect(picker).toBeTruthy();
  const pdfFile = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], "Talk-Slides.pdf", { type: "application/pdf" });
  await act(async () => {
    if (!picker) return;
    Object.defineProperty(picker, "files", { value: [pdfFile], configurable: true });
    picker.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const submitBtn = [...document.body.querySelectorAll<HTMLButtonElement>(".ui-sheet button")].find(
    (b) => b.textContent?.trim() === "挂接课件",
  );
  expect(submitBtn?.disabled).toBe(false);
  await act(async () => {
    submitBtn?.click();
  });
  expect(addDeck).toHaveBeenCalledTimes(1);
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(go).toHaveBeenCalledTimes(1);
});

test("DeckRead downloads slides, translated transcript, and recording, aligns page turns with AI, and switches to the edited transcript", async () => {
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
        ...prefOf(),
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
  expect(saveText.mock.calls[0]?.[0]).toContain("预测市场是认知引擎。");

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
  expect(box.querySelector(".ar-dk-mode")).toBeNull();
  expect(box.querySelector("details")).toBeNull();
});

test("Replay and standalone Recap offer their actual languages and omit compiler-only bylines", async () => {
  const replay = mount(
    <DeckRead
      b={DECK_BLOCK}
      w={WORLD}
      face={{ openDeck: async () => STAND_IN_DECK, saveFlips: vi.fn(), ...prefOf() }}
      toast={vi.fn()}
      useFile={() => "blob:mock"}
      Slide={({ label }) => <div className="mock-slide">{label}</div>}
      t={t}
    />,
  );
  await act(async () => {});
  expect(replay.querySelector(".ar-dk-sent")?.textContent).toBe("预测市场是认知引擎。");
  expect(replay.querySelector(".ar-lang-btn")?.textContent).toBe("简体中文");
  await act(async () => root?.unmount());
  root = null;

  const box = articleWith({
    ...RECAP_BLOCK,
    articles: new Map([
      ["", EDITED],
      ["en", { ...EDITED, title: "Edited English" }],
      ["ja", { ...EDITED, title: "日本語版" }],
    ]),
    articleCredits: new Map([["en", { by: WORLD.me, key: "en", lang: "en", creator: [{ name: "Lina", roleName: "Compiler" }] }]]),
  });
  await act(async () => {});
  expect(box.querySelector(".ar-ms-text h2")?.textContent).toBe("Edited English");
  expect(box.querySelector(".ar-ms-text")?.getAttribute("lang")).toBe("en");
  expect(box.querySelector(".ar-ms-text .ar-credits")).toBeNull();
  expect(box.querySelector(".ar-dk-acts .ar-sharer-e")).toBeNull();
  expect(box.textContent).not.toContain("Lina");
  expect(box.querySelector(".ar-lang-btn")?.textContent).toBe("English");
  await act(async () => box.querySelector<HTMLButtonElement>(".ar-lang-btn")?.click());
  expect(document.body.querySelector('.ar-lang-opt[lang="zh-Hans"]')).toBeNull();
  await act(async () => document.body.querySelector<HTMLButtonElement>('.ar-lang-opt[lang="ja"]')?.click());
  expect(box.querySelector(".ar-ms-text h2")?.textContent).toBe("日本語版");
});

test("a reader never gets a raw transcript choice when a published language exists", async () => {
  const box = mount(
    <DeckRead
      b={{ ...DECK_BLOCK, may: { ...DECK_BLOCK.may, mine: false, flip: false } }}
      w={{ ...WORLD, me: "did:zu:reader" }}
      face={{ openDeck: async () => STAND_IN_DECK, ...prefOf({ tr: "" }) }}
      toast={vi.fn()}
      useFile={() => "blob:mock"}
      Slide={() => null}
      t={t}
    />,
  );
  await act(async () => {});
  expect(box.querySelector(".ar-dk-sent")?.getAttribute("lang")).toBe("zh-Hans");
  await act(async () => box.querySelector<HTMLButtonElement>(".ar-lang-btn")?.click());
  expect(document.body.querySelector('.ar-lang-opt[lang="zh-Hans"]')).not.toBeNull();
  expect(document.body.querySelector(".ar-lang-opt:not([lang])")).toBeNull();
  expect(document.body.textContent).not.toContain(t("Original"));
});

test("a linked recap waits for its requested source before offering translation into multiple languages", async () => {
  const translateTake = vi.fn(async () => ({ done: 1, total: 1 }));
  const face = { ...prefOf(), openDeck: async () => STAND_IN_DECK, setCredits: vi.fn(), articleLanguage: () => "ja", translateTake };
  const render = (b: Block) => (
    <ArticleRead b={b} w={WORLD} face={face} toast={vi.fn()} useFile={() => "blob:mock"} Slide={() => null} t={t} />
  );
  const box = mount(render({ ...RECAP_BLOCK, articles: new Map([["en", EDITED]]) }));
  expect(box.querySelector(".ar-ms-wait")).not.toBeNull();
  await act(async () => box.querySelector<HTMLButtonElement>(".ar-lang-btn")?.click());
  expect(document.body.querySelector('.ar-lang-opt[lang="en"]')).not.toBeNull();
  expect(document.body.querySelector(".ar-lang-ai")).toBeNull();
  expect(translateTake).not.toHaveBeenCalled();
  await act(async () =>
    root?.render(
      render({
        ...RECAP_BLOCK,
        articles: new Map([
          ["en", EDITED],
          ["ja", { ...EDITED, title: "日本語版" }],
        ]),
      }),
    ),
  );
  expect(box.querySelector(".ar-ms-text h2")?.textContent).toBe("日本語版");
  await toggleLanguage("th");
  await toggleLanguage("fr");
  await act(async () => buttonNamed("翻译")?.click());
  expect(translateTake).toHaveBeenCalledTimes(2);
  for (const code of ["th", "fr"]) {
    expect(translateTake).toHaveBeenCalledWith(RECAP_BLOCK.id, code, expect.any(Function), expect.any(AbortSignal), "article", "ja");
  }
});

test("another recap language requires confirmation and targets the recap block without changing the current version on error", async () => {
  const translateTake = vi.fn(async () => ({ done: 1, total: 1 })).mockRejectedValueOnce(new Error("Offline"));
  const toast = vi.fn();
  const box = mount(
    <ArticleRead
      b={{ ...RECAP_BLOCK, articles: new Map([["en", EDITED]]) }}
      w={WORLD}
      face={{
        openDeck: async () => STAND_IN_DECK,
        setCredits: vi.fn(async () => undefined),
        articleLanguage: () => null,
        translateTake,
        ...prefOf(),
      }}
      toast={toast}
      useFile={() => "blob:mock"}
      Slide={() => null}
      t={t}
    />,
  );
  await act(async () => {});
  expect(box.querySelector(".ar-ms-text h2")?.textContent).toBe(EDITED.title);
  await act(async () => box.querySelector<HTMLButtonElement>(".ar-lang-btn")?.click());
  await act(async () => document.body.querySelector<HTMLButtonElement>('.ar-lang-chip[lang="ja"]')?.click());
  expect(document.body.querySelector(".ar-lang-ai")?.textContent).toContain("这篇回顾稿将发送给本城 AI");
  expect(translateTake).not.toHaveBeenCalled();
  await act(async () => buttonNamed("翻译")?.click());
  expect(translateTake).toHaveBeenCalledWith(RECAP_BLOCK.id, "ja", expect.any(Function), expect.any(AbortSignal), "article", "en");
  expect(box.querySelector(".ar-ms-text h2")?.textContent).toBe(EDITED.title);
  expect(toast).toHaveBeenCalledWith("Offline", true);
  await act(async () => buttonNamed("重试")?.click());
  expect(translateTake).toHaveBeenCalledTimes(1);
  await act(async () => buttonNamed("翻译")?.click());
  expect(translateTake).toHaveBeenCalledTimes(2);
});

test.each([{ closed: true }, { ai: "" }, { me: "" }, { here: { id: WORLD.ai, name: "Zuzalu", member: false, steward: false } }])(
  "read-only contexts keep published languages without starting paid translations (%o)",
  async (changes) => {
    const translateTake = vi.fn();
    const box = mount(
      <TranslateBar
        w={{ ...WORLD, ...changes }}
        tp={TAPE}
        lang="zh-Hans"
        onLang={vi.fn()}
        translateTake={translateTake}
        toast={vi.fn()}
        t={t}
      />,
    );
    await act(async () => box.querySelector<HTMLButtonElement>(".ar-lang-btn")?.click());
    expect(document.body.querySelector('.ar-lang-opt[lang="zh-Hans"]')).not.toBeNull();
    expect(document.body.querySelector(".ar-lang-chip")).toBeNull();
    expect(translateTake).not.toHaveBeenCalled();
  },
);

test("an automatic language pass shows progress without exposing the rough words or queuing another job", async () => {
  const tp = { ...TAPE, langs: new Map() };
  const translateTake = vi.fn();
  const progress = cell(new Map([[tp.id, { lang: "en", done: 1, total: 4 }]]));
  const box = mount(
    <DeckRead
      b={DECK_BLOCK}
      w={{ ...WORLD, tapes: new Map([[tp.id, tp]]) }}
      face={{ openDeck: async () => STAND_IN_DECK, ...prefOf(), useTranslateProgress: hookOf(progress), translateTake }}
      toast={vi.fn()}
      useFile={() => "blob:mock"}
      Slide={() => null}
      t={t}
    />,
  );
  await act(async () => {});
  expect(box.querySelector(".ar-lang-busy")?.textContent).toContain("English");
  expect(box.querySelector(".ar-lang-busy")?.textContent).toContain("25%");
  expect(box.querySelector(".ar-lang-busy button")).toBeNull();
  expect(box.textContent).not.toContain(TAPE.segs[0]?.text);
  expect(translateTake).not.toHaveBeenCalled();
});

test("published manuscripts remain readable without the recording and without generation permissions", async () => {
  const box = mount(
    <ArticleRead
      b={{
        ...RECAP_BLOCK,
        articles: new Map([
          ["en", EDITED],
          ["zh-Hans", { ...EDITED, title: "中文版" }],
        ]),
      }}
      w={{ ...WORLD, closed: true, tapes: new Map() }}
      face={{
        openDeck: async () => STAND_IN_DECK,
        setCredits: vi.fn(async () => undefined),
        articleLanguage: () => null,
        ...prefOf(),
        translateTake: vi.fn(),
      }}
      toast={vi.fn()}
      useFile={() => "blob:mock"}
      Slide={() => null}
      t={t}
    />,
  );
  await act(async () => {});
  expect(box.querySelector(".ar-ms-text h2")?.textContent).toBe(EDITED.title);
  await act(async () => box.querySelector<HTMLButtonElement>(".ar-lang-btn")?.click());
  expect(document.body.querySelector(".ar-lang-chip")).toBeNull();
  await act(async () => document.body.querySelector<HTMLButtonElement>('.ar-lang-opt[lang="zh-Hans"]')?.click());
  expect(box.querySelector(".ar-ms-text h2")?.textContent).toBe("中文版");
});

function legacyDeck(by = WORLD.ai, lead = EDITED.lead): Block {
  const id = "f".repeat(64);
  const key = id.slice(0, 32);
  return {
    ...DECK_BLOCK,
    kind: "recap",
    id,
    may: { ...DECK_BLOCK.may, mine: false, flip: false },
    articles: new Map([
      ["", { ...EDITED, lead }],
      ["zh-Hans", { ...EDITED, title: "中文版" }],
    ]),
    articleCredits: new Map([
      ["", { by, key: `${key}-orig`, lang: "", creator: [{ name: "Speaker", roleName: "Speaker" }] }],
      ["zh-Hans", { by: WORLD.ai, key: `${key}-zh-Hans`, lang: "zh-Hans" }],
    ]),
  };
}

test.each([null, "", "en"])(
  "the old city English manuscript remains readable for request %s without a new translation",
  async (request) => {
    const translateTake = vi.fn();
    const box = mount(
      <ArticleRead
        b={legacyDeck()}
        w={{ ...WORLD, me: "did:zu:reader" }}
        face={{
          openDeck: async () => STAND_IN_DECK,
          setCredits: vi.fn(async () => undefined),
          articleLanguage: () => request,
          ...prefOf({ tr: request === null ? "en" : "zh-Hans" }),
          translateTake,
        }}
        toast={vi.fn()}
        useFile={() => "blob:mock"}
        Slide={() => null}
        t={t}
      />,
    );
    await act(async () => {});
    expect(box.querySelector(".ar-ms-text h2")?.textContent).toBe(EDITED.title);
    expect(box.querySelector(".ar-ms-text")?.getAttribute("lang")).toBe("en");
    expect(box.querySelector(".ar-ms-text .ar-credits")?.textContent).toBe(`Speaker · ${t("Speaker")}`);
    expect(box.querySelector(".ar-lang-btn")?.textContent).toBe("English");
    await act(async () => box.querySelector<HTMLButtonElement>(".ar-lang-btn")?.click());
    expect(document.body.querySelector('.ar-lang-opt[lang="en"]')).not.toBeNull();
    expect(document.body.querySelector('.ar-lang-chip[lang="en"]')).toBeNull();
    expect(translateTake).not.toHaveBeenCalled();
  },
);

test.each([legacyDeck(WORLD.me), legacyDeck(WORLD.ai, "为什么 a price can carry knowledge."), { ...legacyDeck(), id: "0".repeat(64) }])(
  "resident, mixed or mismatched original manuscripts are never relabeled English",
  async (deck) => {
    const box = articleWith(deck, { tr: "en" });
    await act(async () => {});
    expect(box.querySelector(".ar-ms-text h2")?.textContent).toBe(EDITED.title);
    expect(box.querySelector(".ar-lang-btn")?.textContent).toBe(t("Original"));
    await act(async () => box.querySelector<HTMLButtonElement>(".ar-lang-btn")?.click());
    expect(document.body.querySelector('.ar-lang-opt[lang="en"]')).toBeNull();
    expect(document.body.querySelector('.ar-lang-opt[lang="zh-Hans"]')).not.toBeNull();
  },
);

test("the uploader may confirm a retry for the missing default edition while another language remains readable", async () => {
  const translateTake = vi.fn(async () => ({ done: 2, total: 2 }));
  const w = { ...WORLD, editionRetries: new Map([[TAPE.id, ["zh-Hans", "en"]]]) };
  const box = mount(
    <DeckRead
      b={DECK_BLOCK}
      w={w}
      face={{ openDeck: async () => STAND_IN_DECK, ...prefOf(), translateTake }}
      toast={vi.fn()}
      useFile={() => "blob:mock"}
      Slide={() => null}
      t={t}
    />,
  );
  await act(async () => {});
  expect(box.querySelector(".ar-lang-btn")?.textContent).toBe("简体中文");
  const retry = box.querySelector<HTMLButtonElement>(".ar-langs .ar-dk-pill");
  expect(retry?.textContent).toBe(t("Try Again"));
  await act(async () => retry?.click());
  expect(document.body.querySelector('[role="alertdialog"]')?.textContent).toContain("English");
  expect(translateTake).not.toHaveBeenCalled();
});

test("the English label keeps the original city record key for creator edits", async () => {
  const deck = legacyDeck();
  const setCredits = vi.fn(async () => undefined);
  const box = mount(
    <ArticleRead
      b={{ ...deck, may: { ...deck.may, creditArticle: [""] } }}
      w={WORLD}
      face={{ openDeck: async () => STAND_IN_DECK, articleLanguage: () => "en", ...prefOf(), setCredits }}
      toast={vi.fn()}
      useFile={() => "blob:mock"}
      Slide={() => null}
      t={t}
    />,
  );
  expect(box.querySelector(".ar-ms-text .ar-sharer-e")).toBeNull();
  await act(async () => box.querySelector<HTMLButtonElement>(".ar-dk-acts .ar-sharer-e")?.click());
  await act(async () => buttonNamed(t("Save"))?.click());
  expect(setCredits).toHaveBeenCalledWith(deck.id, expect.objectContaining({ creator: [{ name: "Speaker", roleName: "Speaker" }] }), "");
});

test("PlazaArticle renders both legacy deck-split Recaps and slide-less standalone Recaps with uncaptioned room photos", async () => {
  vi.stubGlobal("IntersectionObserver", undefined);
  try {
    const kit = standardKit({ useFile: (cid: string) => (cid ? `blob:${cid}` : undefined) });
    const roomPhoto: Block = { ...photo, id: "c9".repeat(32), pic: "bafy-hall", title: "Evening hall" };
    const standaloneRecap: Block = {
      ...RECAP_BLOCK,
      id: "standalone-recap",
      ref: "work:did:zu:city~fireside",
      kind: "recap",
      files: [],
      articles: new Map([
        [
          "en",
          {
            title: "Dr. Chen on Fireside Recap",
            subtitle: "What we learnt together",
            lead: "A slide-less talk with room photos.",
            sections: [
              {
                slide: 0,
                t: 0,
                title: "Opening remarks",
                paragraphs: [
                  { t: 0, text: "Communities compound trust over time." },
                  { t: 5_000, text: "", kind: "figure" as const, photo: roomPhoto.id },
                ],
              },
            ],
          },
        ],
      ]),
      articleCredits: new Map([
        [
          "en",
          {
            by: WORLD.ai,
            key: "fireside-en",
            lang: "en",
            creator: [
              { name: "Dr. Chen", roleName: "Speaker" },
              { name: "Zu Agent", roleName: "Compiler" },
            ],
          },
        ],
      ]),
    };
    const splitRecap: Block = {
      ...RECAP_BLOCK,
      articles: new Map([["en", EDITED]]),
      articleCredits: new Map([["en", { by: WORLD.ai, key: "d1-en", lang: "en", creator: [{ name: "Alice", roleName: "Speaker" }] }]]),
    };
    const replay: Block = { ...DECK_BLOCK, pairedRecapId: splitRecap.id };
    const w: Archive = {
      ...WORLD,
      blocks: new Map([
        [roomPhoto.id, roomPhoto],
        [standaloneRecap.id, standaloneRecap],
        [splitRecap.id, splitRecap],
        [replay.id, replay],
      ]),
    };
    const openDeck = vi.fn(async () => STAND_IN_DECK);
    const loadEdition = vi.fn(async () => "ready" as const);

    const preview = mount(
      <PlazaArticle
        {...kit}
        useArchive={hookOf(cell(w))}
        openDeck={openDeck}
        loadEdition={loadEdition}
        blockId={standaloneRecap.id}
        heading="Fallback"
        preview
        language="en"
        lang="en"
        t={t}
      />,
    );
    expect(preview.querySelector(".ar-preview-title")?.textContent).toBe("Dr. Chen on Fireside Recap");
    expect(preview.querySelector(".ar-preview-meta")?.textContent).toContain("Dr. Chen");
    expect(preview.textContent).not.toContain("Zu Agent");
    await act(async () => root?.unmount());
    root = null;

    const slideLessBox = mount(
      <PlazaArticle
        {...kit}
        useArchive={hookOf(cell(w))}
        openDeck={openDeck}
        loadEdition={loadEdition}
        blockId={standaloneRecap.id}
        language="en"
        lang="en"
        t={t}
      />,
    );
    await act(async () => {});
    expect(openDeck).not.toHaveBeenCalled();
    expect(slideLessBox.textContent).not.toContain("What we learnt together");
    expect(slideLessBox.querySelector(".ar-ms-text p.lead")?.textContent).toBe("A slide-less talk with room photos.");
    expect(slideLessBox.querySelector(".ar-ms-text figure img")?.getAttribute("src")).toBe("blob:bafy-hall");
    expect(slideLessBox.querySelector(".ar-ms-text figcaption")).toBeNull();
    await act(async () => root?.unmount());
    root = null;

    const deckTargetBox = mount(
      <PlazaArticle
        {...kit}
        useArchive={hookOf(cell(w))}
        openDeck={openDeck}
        loadEdition={loadEdition}
        blockId={replay.id}
        language="en"
        lang="en"
        t={t}
      />,
    );
    await act(async () => {});
    expect(openDeck).toHaveBeenCalledTimes(1);
    expect(deckTargetBox.querySelector(".ar-ms-text blockquote cite")?.textContent).toBe("The speaker");
  } finally {
    vi.unstubAllGlobals();
  }
});

test("a default edition received while the retry dialog is open cannot be charged again", async () => {
  const translateTake = vi.fn(async () => ({ done: 2, total: 2 }));
  const w = { ...WORLD, editionRetries: new Map([[TAPE.id, ["zh-Hans"]]]) };
  const render = (tp: ArcTape) => (
    <TranslateBar w={w} tp={tp} lang="zh-Hans" onLang={vi.fn()} translateTake={translateTake} toast={vi.fn()} t={t} />
  );
  const box = mount(render({ ...TAPE, langs: new Map() }));
  await act(async () => box.querySelector<HTMLButtonElement>(".ar-langs .ar-dk-pill")?.click());
  expect(document.body.querySelector('[role="alertdialog"]')).not.toBeNull();
  await act(async () => root?.render(render(TAPE)));
  expect(box.querySelector(".ar-langs .ar-dk-pill")).toBeNull();
  await act(async () => buttonNamed(t("Translate"))?.click());
  expect(translateTake).not.toHaveBeenCalled();
});

test("DeckRead falls back to the complete spoken transcript and lets any reader return to it when every translation track is incomplete", async () => {
  const saveText = vi.fn();
  const partialTape: ArcTape = {
    ...TAPE,
    segs: [
      { t: 0, d: 2000, sp: "1", text: "Posture shapes the spine." },
      { t: 5000, d: 2000, sp: "2", text: "大家能听到吗？" },
      { t: 45_000, d: 4000, sp: "1", text: "Ergonomics reduces daily strain." },
    ],
    langs: new Map([
      ["en", new Map([[5000, { text: "Can everyone hear me?", of: "大家能听到吗？" }]])],
      [
        "zh-Hans",
        new Map([
          [0, { text: "体态塑造脊柱。", of: "Posture shapes the spine." }],
          [45_000, { text: "人体工学减少日常劳损。", of: "Ergonomics reduces daily strain." }],
        ]),
      ],
    ]),
  };
  const box = mount(
    <DeckRead
      b={{ ...DECK_BLOCK, may: { ...DECK_BLOCK.may, mine: false, flip: false } }}
      w={{ ...WORLD, me: "did:zu:reader", tapes: new Map([[partialTape.id, partialTape]]) }}
      face={{ openDeck: async () => STAND_IN_DECK, saveText, ...prefOf({ tr: "en" }) }}
      toast={vi.fn()}
      useFile={() => "blob:mock"}
      Slide={() => null}
      t={t}
    />,
  );
  await act(async () => {});
  expect([...box.querySelectorAll(".ar-dk-sent")].map((x) => x.textContent)).toEqual([
    "Posture shapes the spine.",
    "大家能听到吗？",
    "Ergonomics reduces daily strain.",
  ]);

  await act(async () => box.querySelector<HTMLButtonElement>('button[aria-label="下载"]')?.click());
  const textDl = [...document.body.querySelectorAll<HTMLButtonElement>(".ar-dl-item")].find((el) => el.textContent?.includes("下载转写稿"));
  await act(async () => textDl?.click());
  await flushFocusScope();
  expect(saveText).toHaveBeenCalledTimes(1);
  expect(saveText.mock.calls[0]?.[0]).toContain("Posture shapes the spine.");
  expect(saveText.mock.calls[0]?.[0]).toContain("Ergonomics reduces daily strain.");
  expect(saveText.mock.calls[0]?.[0]).not.toContain("…");

  await act(async () => box.querySelector<HTMLButtonElement>(".ar-lang-btn")?.click());
  const zhOpt = document.body.querySelector<HTMLButtonElement>('.ar-lang-opt[lang="zh-Hans"]');
  expect(zhOpt).not.toBeNull();
  await act(async () => zhOpt?.click());
  await flushFocusScope();
  expect([...box.querySelectorAll(".ar-dk-sent")].map((x) => x.textContent)).toEqual(["体态塑造脊柱。", "…", "人体工学减少日常劳损。"]);

  await act(async () => box.querySelector<HTMLButtonElement>(".ar-lang-btn")?.click());
  const rawOpt = document.body.querySelector<HTMLButtonElement>(".ar-lang-opt:not([lang])");
  expect(rawOpt).not.toBeNull();
  await act(async () => rawOpt?.click());
  expect([...box.querySelectorAll(".ar-dk-sent")].map((x) => x.textContent)).toEqual([
    "Posture shapes the spine.",
    "大家能听到吗？",
    "Ergonomics reduces daily strain.",
  ]);
});

test("DeckRead aligns cross-language English slides to Chinese speech and handles non-uniform slide pacing", async () => {
  const segs = [
    { t: 0, d: 4000, sp: "1", text: "欢迎来到清迈的体态与脊柱力学分享。" },
    { t: 75_000, d: 4000, sp: "1", text: "现在讲办公室人体工学和腰椎支撑。" },
    { t: 110_000, d: 4000, sp: "1", text: "最后演示拉伸动作。" },
  ];
  const bilingualTape: ArcTape = {
    ...TAPE,
    dur: 120_000,
    segs,
    langs: new Map([
      [
        "en",
        new Map([
          [0, { text: "Welcome to posture and spine biomechanics in Chiang Mai.", of: segs[0]?.text ?? "" }],
          [75_000, { text: "Now we cover office ergonomics and lumbar support.", of: segs[1]?.text ?? "" }],
          [110_000, { text: "Finally we show daily stretching exercises.", of: segs[2]?.text ?? "" }],
        ]),
      ],
    ]),
  };
  const texts = [
    "Posture Spine Biomechanics",
    "Office Ergonomics Lumbar Support",
    "Daily Mobility Checklist",
    "Standing Desk Setup",
    "Daily Stretching Exercises",
  ];
  const { read } = estimatedReader(async (index) => texts[index] ?? "", 5);
  const box = mount(read(bilingualTape));
  await act(async () => {});
  const starts = [...box.querySelectorAll<HTMLElement>(".ar-dk-sec")].map((s) => Number(s.dataset.t));
  expect(starts).toHaveLength(5);
  expect(starts[0]).toBe(0);
  expect(starts[1]).toBe(75_000);
  expect(starts[4]).toBe(110_000);
});

test("DeckRead shows transcript status above slides when a linked recording has no transcript segments yet", async () => {
  const { text: _text, ...tapeNoText } = TAPE;
  const { flip: _flip, ...deckNoFlip } = DECK_BLOCK;
  const emptyTape: ArcTape = { ...tapeNoText, segs: [] };
  const box = mount(
    <DeckRead
      b={deckNoFlip}
      w={{ ...WORLD, tapes: new Map([[emptyTape.id, emptyTape]]), stt: new Map([[emptyTape.id, ""]]) }}
      face={{ openDeck: async () => STAND_IN_DECK, saveFlips: async () => undefined, ...prefOf({}) }}
      toast={vi.fn()}
      useFile={() => "blob:mock"}
      Slide={() => null}
      t={t}
    />,
  );
  await act(async () => {});
  expect(box.querySelector(".ar-fill-why")?.textContent).toBe(t("Transcribing…"));

  await act(async () =>
    root?.render(
      <DeckRead
        b={deckNoFlip}
        w={{ ...WORLD, tapes: new Map([[emptyTape.id, emptyTape]]) }}
        face={{ openDeck: async () => STAND_IN_DECK, saveFlips: async () => undefined, ...prefOf({}) }}
        toast={vi.fn()}
        useFile={() => "blob:mock"}
        Slide={() => null}
        t={t}
      />,
    ),
  );
  expect(box.querySelector(".ar-fill-why")?.textContent).toBe(t("No transcript of a linked recording yet."));
});
