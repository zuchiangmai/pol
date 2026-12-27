// @vitest-environment happy-dom

import { applyLanguages, appWords } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { WorkReader } from "../src/client/reader.tsx";
import { initialFilter, type PlazaStoreProps } from "../src/client/store.ts";
import { WorksPage } from "../src/client/wall.tsx";
import type { Plaza, PlazaWork, ShowcaseEvent } from "../src/model.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const base = { id: "item", blockId: "source", title: "Deck", at: 1000 };
const event: ShowcaseEvent = {
  id: "talk",
  title: "Reading circle",
  start: 1000,
  end: 2000,
  tz: "UTC",
  place: "",
  state: "ended",
  seriesKey: "",
  href: "",
  photos: [],
  realPhotos: 0,
  count: 1,
  people: 1,
  pinned: false,
  pinOrder: 0,
  explicit: "auto",
  shown: true,
};
const article: PlazaWork = {
  ...base,
  kind: "article",
  creator: [{ name: "Photographer" }],
  editions: [
    { key: "", lang: "en", title: "Shared conversations", creator: [{ name: "A", roleName: "Speaker" }] },
    { key: "zh-Hans", lang: "zh-Hans", title: "共同讨论", creator: [{ name: "B", roleName: "Writer" }] },
  ],
};
const useFile = vi.fn((cid: string) => (cid ? `blob:${cid}` : undefined));
const renderSlot = vi.fn((_name: string, owner: { readonly heading?: string }) => owner.heading ?? null);
const onEvent = vi.fn();
let root: Root;
let box: HTMLElement;
beforeEach(async () => {
  await applyLanguages(["en"]);
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
});
afterEach(() => {
  act(() => root.unmount());
  box.remove();
  vi.clearAllMocks();
});
function draw(work: PlazaWork, e?: ShowcaseEvent) {
  const page = { ...standardKit({ useFile }), t: appWords("plaza"), renderSlot };
  act(() => root.render(<WorkReader work={work} page={page} event={e} onEvent={onEvent} />));
}
function click(selector: string) {
  const button = box.querySelector<HTMLButtonElement>(selector);
  if (!button) throw new Error("Button not found");
  act(() => button.click());
}
function panelAt(workPath: string, search: string) {
  return hookOf({
    activePanelId: null,
    app: "plaza",
    rest: workPath.slice("/plaza/".length),
    missing: null,
    path: workPath,
    search,
    hash: "",
    from: undefined,
    move: 0,
    moved: false,
    y: 0,
  });
}

test("defaults to English across interface languages, preserving the selected edition's Archive key and credits", async () => {
  draw(article, event);
  expect(box.querySelector("h1")?.textContent).toBe("Shared conversations");
  expect(renderSlot).toHaveBeenLastCalledWith(
    "plaza.article",
    { blockId: "source", language: "", lang: "en" },
    expect.objectContaining({ entryKey: "archive" }),
  );
  expect(box.querySelector(".pz-credit")?.textContent).toBe("ASpeaker");
  expect(box.textContent).not.toContain("Photographer");
  click(".pz-related");
  expect(onEvent).toHaveBeenCalledOnce();
  await applyLanguages(["zh-Hans"]);
  draw(article);
  expect(box.querySelector("h1")?.textContent).toBe("Shared conversations");
  expect(box.querySelector('button[aria-pressed="true"]')?.getAttribute("lang")).toBe("en");
  click('button[lang="zh-Hans"]');
  expect(box.querySelector("h1")?.textContent).toBe("共同讨论");
  expect(box.querySelector(".pz-credit b")?.textContent).toBe("B");
  expect(box.querySelector(".pz-related")).toBeNull();
  click('button[lang="en"]');
  expect(box.querySelector("h1")?.textContent).toBe("Shared conversations");
  click('button[lang="zh-Hans"]');
  draw({ ...article, id: "other" });
  expect(box.querySelector("h1")?.textContent).toBe("Shared conversations");
  expect(useFile).not.toHaveBeenCalled();
});

test("recaps prefer English over the original and the original over other translations", async () => {
  await applyLanguages(["zh-Hans"]);
  const editions = [
    { key: "zh-Hans", lang: "zh-Hans", title: "中文" },
    { key: "", lang: "", title: "Original recap" },
  ];
  draw({ ...base, kind: "recap", editions });
  expect(box.querySelector("h1")?.textContent).toBe("Original recap");
  draw({ ...base, kind: "recap", editions: [...editions, { key: "en", lang: "en", title: "English recap" }] });
  expect(box.querySelector("h1")?.textContent).toBe("English recap");
});

test.each(["", "fr"])("shared recap links retain the original (%s) even when an English translation exists", (lang) => {
  const work: PlazaWork = {
    ...base,
    kind: "recap",
    editions: [
      { key: "", lang, title: "Original recap" },
      { key: "en", lang: "en", title: "English recap" },
    ],
  };
  const go = vi.fn();
  const workPath = "/plaza/work/item";
  const render = (search: string) => {
    const page = {
      ...standardKit({ useFile, go, usePanelInfo: panelAt(workPath, search) }),
      t: appWords("plaza"),
      renderSlot,
    };
    act(() => root.render(<WorkReader work={work} page={page} workPath={workPath} event={undefined} onEvent={onEvent} />));
  };
  render("?article=orig");
  expect(box.querySelector("h1")?.textContent).toBe("Original recap");
  render("?article=");
  expect(box.querySelector("h1")?.textContent).toBe("Original recap");
  render("");
  expect(box.querySelector("h1")?.textContent).toBe("English recap");
  expect(box.querySelector(".pz-versions button:first-child")?.getAttribute("lang")).toBe("en");
  click(".pz-versions button:last-child");
  expect(go).toHaveBeenLastCalledWith(`${workPath}?article=orig`, { replace: true });
});

test("photos expand, a broken image can be retried, and only the open video loads its file", () => {
  const cover = { cid: "picture", mime: "image/jpeg", w: 300, h: 200 };
  draw({ ...base, kind: "photo", cover });
  expect(box.querySelector(".pz-reader-meta small")?.textContent).toBe("Not credited");
  expect(box.querySelector("img")?.getAttribute("src")).toBe("blob:picture");
  click(".pz-enlarge");
  expect(box.querySelector("dialog[open] img")).not.toBeNull();
  click("dialog button");
  expect(box.querySelector("dialog[open]")).toBeNull();
  act(() => {
    box.querySelector("img")?.dispatchEvent(new Event("error"));
  });
  click(".pz-missing button");
  expect(box.querySelector(".pz-enlarge")).not.toBeNull();
  expect(useFile).not.toHaveBeenCalledWith("clip", "video/mp4");
  draw({ ...base, kind: "video", cover, video: { cid: "clip", mime: "video/mp4", durationMs: 6000 } });
  const node = box.querySelector("video");
  expect(node?.getAttribute("src")).toBe("blob:clip");
  expect(node?.getAttribute("poster")).toBe("blob:picture");
  expect(node?.hasAttribute("controls")).toBe(true);
  expect(node?.muted).toBe(true);
  expect(renderSlot).not.toHaveBeenCalled();
});

test("article titles lead into the text without a missing byline and link to the event afterwards", () => {
  draw({ ...article, editions: [{ key: "", lang: "en", title: "Shared conversations" }] }, event);
  expect(box.textContent).not.toContain("Not credited");
  expect(box.querySelector(".pz-reader-meta > :first-child")?.tagName).toBe("H1");
  expect(box.querySelector(".pz-paper + .pz-related")?.textContent).toContain(event.title);
  click(".pz-related");
  expect(onEvent).toHaveBeenCalledOnce();
});

test("direct Recap reader renders slide-less manuscripts with uncaptioned room photos, captioned figures, and Speaker/Editor roles without mounting plaza.article slot", async () => {
  const photoId = "a".repeat(64);
  const diagramId = "b".repeat(64);
  const slideLessRecap: PlazaWork = {
    id: "work:sleep-recap",
    blockId: "c".repeat(64),
    kind: "recap",
    title: "Fallback Title",
    at: 2000,
    photos: [
      { id: photoId, cid: "room-photo-cid", mime: "image/jpeg", w: 1600, h: 1066 },
      { id: diagramId, cid: "chart-photo-cid", mime: "image/png", w: 1200, h: 800 },
    ],
    editions: [
      {
        key: "en",
        lang: "en",
        cid: "recap-json-cid",
        title: "Card Title",
        creator: [
          { name: "Dr. Sid", roleName: "原讲者" },
          { name: "Editorial Desk", roleName: "Compiled by" },
        ],
      },
    ],
  };
  const readArticle = vi.fn(async () => ({
    title: "Why Cool Rooms Deepen Slow-Wave Sleep",
    lead: "Distal vasodilation governs sleep onset latency.",
    sections: [
      {
        t: 0,
        slide: 0,
        title: "Thermal Regulation",
        paragraphs: [
          { t: 5, text: "Core temperature drops before slow-wave sleep." },
          { t: 10, kind: "figure" as const, photo: photoId, text: "" },
          { t: 15, kind: "figure" as const, photo: diagramId, text: "Distal-proximal skin temperature gradient (N=24)." },
        ],
      },
    ],
  }));
  const page = { ...standardKit({ useFile }), t: appWords("plaza"), renderSlot, readArticle };
  await act(async () => {
    root.render(<WorkReader work={slideLessRecap} page={page} event={event} onEvent={onEvent} />);
  });
  expect(renderSlot).not.toHaveBeenCalled();
  expect(readArticle).toHaveBeenCalledWith("recap-json-cid", undefined);
  expect(box.querySelector("h1")?.textContent).toBe("Why Cool Rooms Deepen Slow-Wave Sleep");
  expect(box.querySelector(".lead")?.textContent).toBe("Distal vasodilation governs sleep onset latency.");
  const credits = [...box.querySelectorAll(".pz-credit")].map((el) => el.textContent);
  expect(credits).toEqual(["Dr. SidSpeaker", "Editorial DeskEditor"]);
  const figures = [...box.querySelectorAll(".pz-paper figure")];
  expect(figures).toHaveLength(2);
  expect(figures[0]?.querySelector("img")?.getAttribute("src")).toBe("blob:room-photo-cid");
  expect(figures[0]?.querySelector("figcaption")).toBeNull();
  expect(figures[1]?.querySelector("img")?.getAttribute("src")).toBe("blob:chart-photo-cid");
  expect(figures[1]?.querySelector("figcaption")?.textContent).toBe("Distal-proximal skin temperature gradient (N=24).");
});

test("RecapManuscript renders hero cover from work.cover without photos entry, falls back to RASL path, and skips duplicate cover when already inline", async () => {
  const coverCid = "bafkreiplazaherocover00000000000000000000000000000000000000";
  const recapWithCover: PlazaWork = {
    id: "work:hero-cover-recap",
    blockId: "d".repeat(64),
    kind: "recap",
    title: "Card Fallback Title",
    at: 3000,
    cover: { cid: coverCid, mime: "image/jpeg", w: 1600, h: 900 },
    editions: [{ key: "en", lang: "en", cid: "hero-recap-json", title: "Edition Title" }],
  };
  const coldUseFile = vi.fn(() => undefined);
  const readArticle = vi.fn(async () => ({
    title: "Hero Cover Recap",
    lead: "Cover renders above lead even with no arc/file photo list.",
    sections: [
      {
        t: 0,
        slide: 0,
        title: "Opening",
        paragraphs: [{ t: 1, text: "First chapter paragraph." }],
      },
    ],
  }));

  const page = { ...standardKit({ useFile: coldUseFile }), t: appWords("plaza"), renderSlot, readArticle };
  await act(async () => {
    root.render(<WorkReader work={recapWithCover} page={page} event={undefined} onEvent={onEvent} />);
  });

  const coverFigures = [...box.querySelectorAll('.pz-paper figure[data-cover="true"]')];
  expect(coverFigures).toHaveLength(1);
  expect(coverFigures[0]?.querySelector("img")?.getAttribute("src")).toBe(`/.well-known/rasl/${coverCid}`);
  expect(coverFigures[0]?.querySelector("figcaption")).toBeNull();

  const readInlineSameCover = vi.fn(async () => ({
    title: "Hero Cover Recap",
    lead: "Cover already appears inline.",
    sections: [
      {
        t: 0,
        slide: 0,
        title: "Opening",
        paragraphs: [
          { t: 1, kind: "figure" as const, cid: coverCid, text: "Inline hero image" },
          { t: 2, text: "First chapter paragraph." },
        ],
      },
    ],
  }));
  const dedupPage = { ...standardKit({ useFile }), t: appWords("plaza"), renderSlot, readArticle: readInlineSameCover };
  await act(async () => {
    root.render(
      <WorkReader work={{ ...recapWithCover, id: "work:hero-cover-dedup" }} page={dedupPage} event={undefined} onEvent={onEvent} />,
    );
  });

  expect(box.querySelectorAll('.pz-paper figure[data-cover="true"]')).toHaveLength(0);
  expect(box.querySelectorAll(".pz-paper figure")).toHaveLength(1);
});

test("G3 Plaza Gallery navigates original Articles top-level to primaryPath while saving WallPosition, preserves /plaza/work/<slug> for Recaps/Photos, and WorkReader links creator handles, syncs ?article=<lang>, and links primaryPath", async () => {
  await applyLanguages(["zh-Hans"]);
  const soloArticle: PlazaWork = {
    id: "work:solo-essay",
    blockId: "e".repeat(64),
    kind: "article",
    title: "Solo River Essay",
    at: 5000,
    primaryPath: "/@lin/solo-river-essay",
    primaryHandle: "lin",
    archivePath: "/archive/b/solo-river-essay-1122334455",
    creatorHandles: { "did:web:lin.example": "lin" },
    editions: [
      {
        key: "en",
        lang: "en",
        cid: "solo-en-cid",
        title: "Solo River Essay",
        creator: [{ did: "did:web:lin.example", name: "Lin", roleName: "Author" }],
      },
      {
        key: "zh-Hans",
        lang: "zh-Hans",
        cid: "solo-zh-cid",
        title: "独行河畔",
        creator: [{ did: "did:web:lin.example", name: "Lin", roleName: "Author" }],
      },
    ],
  };
  const recapWork: PlazaWork = {
    id: "work:talk-recap",
    blockId: "f".repeat(64),
    kind: "recap",
    title: "Townhall Recap",
    at: 4000,
    editions: [
      { key: "zh-Hans", lang: "zh-Hans", cid: "recap-zh-cid", title: "会议回顾" },
      { key: "en", lang: "en", cid: "recap-cid", title: "Townhall Recap", creator: [{ name: "Speaker A", roleName: "Speaker" }] },
    ],
  };
  const plazaSnap: Plaza = {
    loaded: true,
    city: { id: "did:zu:city", name: "ZuChiangMai", count: 2, eventsTotal: 1, worksTotal: 2 },
    config: { mode: "smart", media: "photos", dedup: true, showResidents: true, showSoon: true, showStats: true },
    coming: [],
    events: [event],
    residents: [],
    works: [soloArticle, recapWork],
    mine: false,
  };

  let storeState: Parameters<Parameters<PlazaStoreProps["useStore"]>[0]>[0] = {
    browse: { filter: initialFilter, position: null },
    topicFilter: "all",
    pickSection: "library",
    pickQuery: "",
    pickTab: "library",
    ruleDraft: "",
  };
  const selectStore = (<R,>(sel: (s: typeof storeState) => R): R => sel(storeState)) as PlazaStoreProps["useStore"];
  const actions: PlazaStoreProps["actions"] = {
    browse(next) {
      storeState = { ...storeState, browse: next };
    },
    setTopicFilter(topicFilter) {
      storeState = { ...storeState, topicFilter };
    },
    setPickSection(pickSection) {
      storeState = { ...storeState, pickSection };
    },
    setPickQuery(pickQuery) {
      storeState = { ...storeState, pickQuery };
    },
    setPickTab(pickTab) {
      storeState = { ...storeState, pickTab };
    },
    setRuleDraft(ruleDraft) {
      storeState = { ...storeState, ruleDraft };
    },
  };
  const go = vi.fn();
  const kit = standardKit({ useFile, go });
  const plazaPageProps = {
    ...kit,
    t: appWords("plaza"),
    sub: "",
    usePlaza: <R,>(sel: (p: Plaza) => R): R => sel(plazaSnap),
    useNow: <R,>(sel: (n: number) => R): R => sel(10_000),
    useStore: selectStore,
    actions,
    renderSlot: renderSlot as never,
    show: vi.fn(),
    pin: vi.fn(),
    movePin: vi.fn(),
    configure: vi.fn(),
    onEscape: () => () => {},
  };

  await act(async () => {
    root.render(<WorksPage {...plazaPageProps} />);
  });

  const articleTile = box.querySelector<HTMLAnchorElement>("a.pz-work.pz-article");
  const recapTile = box.querySelector<HTMLAnchorElement>("a.pz-work.pz-recap");
  expect(articleTile?.getAttribute("aria-label")).toContain("Solo River Essay");
  expect(articleTile?.textContent).toContain("Solo River Essay");
  expect(recapTile?.textContent).toContain("Townhall Recap");
  expect(articleTile?.getAttribute("href")).toBe("/@lin/solo-river-essay");
  expect(recapTile?.getAttribute("href")).toMatch(/^\/plaza\/work\/townhall-recap-/);

  act(() => {
    articleTile?.click();
  });
  expect(storeState.browse.position?.id).toBe("work:solo-essay");
  expect(go).toHaveBeenCalledWith("/@lin/solo-river-essay");

  const readArticle = vi.fn(async (cid: string) => ({
    title: cid === "solo-zh-cid" ? "独行河畔" : "Solo River Essay",
    sections: [{ t: 0, slide: 0, paragraphs: [{ t: 0, text: cid === "solo-zh-cid" ? "中文段落" : "English paragraph" }] }],
  }));
  const bookmarkKit = standardKit({
    useFile,
    go,
    usePanelInfo: panelAt(`/plaza/work/${soloArticle.blockId}`, "?article=zh-Hans"),
  });
  await act(async () => {
    root.render(
      <WorksPage
        {...plazaPageProps}
        {...bookmarkKit}
        renderSlot={renderSlot as never}
        t={appWords("plaza")}
        sub={`work/${soloArticle.blockId}`}
        readArticle={readArticle}
      />,
    );
  });
  await vi.waitFor(() => expect(box.querySelector("h1")?.textContent).toBe("独行河畔"));
  expect(box.querySelector<HTMLAnchorElement>('.pz-credit a[href="/@lin"]')?.textContent).toBe("Lin");
  expect(box.querySelector<HTMLAnchorElement>("[data-primary-article-link]")?.getAttribute("href")).toBe(
    "/@lin/solo-river-essay?article=zh-Hans",
  );

  click('button[lang="en"]');
  expect(go).toHaveBeenLastCalledWith(`/plaza/work/${soloArticle.blockId}`, { replace: true });
  expect(box.querySelector<HTMLAnchorElement>("[data-primary-article-link]")?.getAttribute("href")).toBe("/@lin/solo-river-essay");
});

test.each(["button", "arrival"])("the direct Plaza reader can recover from a stalled file via %s", async (via) => {
  vi.useFakeTimers();
  try {
    const work: PlazaWork = { ...base, kind: "article", editions: [{ key: "en", lang: "en", cid: "english", title: "Essay" }] };
    const readArticle = vi
      .fn(async () => ({
        title: "Essay",
        sections: [{ t: 0, slide: 0, paragraphs: [{ t: 0, text: "Recovered prose" }] }],
      }))
      .mockImplementationOnce(() => new Promise(() => {}));
    let wake: (() => void) | undefined;
    const onArticleAvailable = (cid: string, listener: () => void) => {
      expect(cid).toBe("english");
      wake = listener;
      return () => {
        wake = undefined;
      };
    };
    const page = { ...standardKit({ useFile }), t: appWords("plaza"), renderSlot, readArticle, onArticleAvailable };
    await act(async () => root.render(<WorkReader work={work} page={page} event={undefined} onEvent={onEvent} />));
    await act(async () => vi.advanceTimersByTime(15_000));
    expect(box.querySelector(".pz-missing button")).not.toBeNull();
    if (via === "button") await act(async () => box.querySelector<HTMLButtonElement>(".pz-missing button")?.click());
    else await act(async () => wake?.());
    expect(box.textContent).toContain("Recovered prose");
    expect(readArticle).toHaveBeenCalledTimes(2);
    expect(wake).toBeUndefined();
  } finally {
    vi.useRealTimers();
  }
});
