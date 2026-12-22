import { type Cell, cell } from "@pol/app-kit";
import { appWords } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { GardenPage } from "../../src/client/page.tsx";
import { ReadPage } from "../../src/client/read.tsx";
import type { GardenFace } from "../../src/client/store.ts";
import type {
  Draft,
  Exhibit,
  Garden,
  GardenView,
  HostedEventItem,
  Opened,
  Published,
  Shown,
  SpaceInfo,
  StudioDraft,
  Tree,
} from "../../src/model.ts";
import { defaultStudioDraft } from "../../src/static-baker.ts";
import * as data from "./data.ts";

let roots: Root[] = [];
export async function unmount(): Promise<void> {
  for (const root of roots) await act(async () => root.unmount());
  roots = [];
}

export interface Shape {
  readonly draft?: Draft;
  readonly studio?: StudioDraft;
  readonly pub?: Published | null;
  readonly shown?: Shown;
  readonly hosted?: boolean;
  readonly read?: boolean;
  readonly aiAvailable?: boolean;
  readonly canFeature?: boolean;
  readonly featuredHandles?: readonly string[];
  readonly hostedEvents?: readonly HostedEventItem[];
  readonly mine?: Partial<GardenView>;
  readonly uploads?: readonly Tree[];
  readonly handle?: string;
  readonly space?: SpaceInfo | null;
  readonly exhibits?: readonly Exhibit[];
}

const NONE: Shown = { kind: "", off: false, hidden: null };

export function gardenOf(shape: Shape): Garden {
  const pub = shape.pub ?? null;
  const me: GardenView = { status: "ok", owner: data.ME, site: null, card: null, profile: {}, plots: new Map(), ...shape.mine };
  return {
    me: data.ME,
    short: data.ME,
    read: shape.read ?? true,
    handle: shape.handle ?? "ada",
    hosted: shape.hosted ?? true,
    space: shape.space === undefined ? { used: 1_500_000, quota: 200_000_000, resident: true } : shape.space,
    busy: false,
    aiBusy: false,
    aiAvailable: shape.aiAvailable ?? false,
    canFeature: shape.canFeature ?? false,
    featuredHandles: shape.featuredHandles ?? [],
    hostedEvents: shape.hostedEvents ?? [],
    archiveMaterials: [],
    privateMaterials: [],
    materialChannels: [],
    studioMediaUrls: {},
    studioCanUndo: false,
    studioCanRedo: false,
    shown: shape.shown ?? NONE,
    pub,
    mine: pub,
    versions: data.VERSIONS,
    uploads: shape.uploads ?? [],
    lastUpload: shape.uploads?.[0] ?? null,
    cardChanged: false,
    sent: new Set(pub ? [pub.id] : []),
    proofs: data.PROOFS,
    people: new Map([[data.ME, me]]),
    exhibits: shape.exhibits ?? [],
    types: new Map(),
    looking: new Set(),
    canLook: true,
    pref: { open: {} },
  };
}

export function faceOf(shape: Shape, asked: unknown[][] = []) {
  const drafts: Cell<Draft> = cell(shape.draft ?? (data.DRAFT as unknown as Draft));
  const studios: Cell<StudioDraft> = cell(shape.studio ?? defaultStudioDraft({ name: "阿达", bio: "种豆子。", now: data.AT }));
  const garden: Cell<Garden> = cell(gardenOf(shape));
  const note =
    (name: string, answer: unknown = undefined) =>
    async (...args: unknown[]) => {
      asked.push([name, ...args]);
      return answer;
    };
  const face: Omit<GardenFace, "hooks"> = {
    async change(fn) {
      asked.push(["change"]);
      const d = drafts.getSnapshot();
      drafts.set({ ...fn(d), rev: d.rev + 1 });
    },
    setHere: async () => {},
    undo: async () => false,
    redo: async () => false,
    swapIn: note("swapIn") as GardenFace["swapIn"],
    clearDraft: note("clearDraft") as GardenFace["clearDraft"],
    restoreVersion: note("restoreVersion", true) as GardenFace["restoreVersion"],
    takeTheirs: note("takeTheirs") as GardenFace["takeTheirs"],
    templateWords: note("templateWords") as GardenFace["templateWords"],
    setPref: note("setPref") as GardenFace["setPref"],
    openStudio: note("openStudio") as GardenFace["openStudio"],
    async changeStudio(fn) {
      asked.push(["changeStudio"]);
      const s = studios.getSnapshot();
      studios.set({ ...fn(s), rev: s.rev + 1 });
    },
    studioUndo: async () => false,
    studioRedo: async () => false,
    generateStudioSite: note("generateStudioSite") as GardenFace["generateStudioSite"],
    async setStudioLinks(links) {
      const s = studios.getSnapshot();
      studios.set({ ...s, links, rev: s.rev + 1 });
    },
    async publishStudioSite() {
      asked.push(["publishStudioSite"]);
      return { status: "done" as const };
    },
    importStudioFiles: note("importStudioFiles") as GardenFace["importStudioFiles"],
    keepStudioMedia: note("keepStudioMedia", {
      path: "/media/test.png",
      cid: data.PHOTO,
      mime: "image/png",
      size: 68,
    }) as GardenFace["keepStudioMedia"],
    setFeatured: note("setFeatured") as GardenFace["setFeatured"],
    loadTapeQuotes: async () => [],
    publishArticle: note("publishArticle", {
      workId: "article-test",
      lang: "en",
      code: "abcdef1234",
      slug: "test-abcdef1234",
      url: "/@ada/articles/test-abcdef1234",
      archiveHref: "/archive/b/abcdef1234?article=en",
      status: "published",
      created: true,
      publishedAt: data.AT,
      updatedAt: data.AT,
    }) as GardenFace["publishArticle"],
    unpublishArticle: note("unpublishArticle", { workId: "article-test", hidden: true }) as GardenFace["unpublishArticle"],
    republishArticle: note("republishArticle", {
      workId: "article-test",
      hidden: false,
      status: "published",
      slug: "test-abcdef1234",
      url: "/@ada/articles/test-abcdef1234",
    }) as GardenFace["republishArticle"],
    loadArticleEdition: note("loadArticleEdition", {
      workId: "article-test",
      lang: "en",
      availableLanguages: ["en"],
      hidden: false,
      title: "Recovered",
      summary: "",
      html: "<p>Body</p>",
    }) as GardenFace["loadArticleEdition"],
    async publish() {
      asked.push(["publish"]);
      return { status: "done" as const };
    },
    send: note("send", true) as GardenFace["send"],
    unpublish: note("unpublish", true) as GardenFace["unpublish"],
    reshow: note("reshow") as GardenFace["reshow"],
    showForm: note("showForm") as GardenFace["showForm"],
    takeName: note("takeName") as GardenFace["takeName"],
    resolve: async () => ({ kind: "" as const, id: "" }),
    fillCard: note("fillCard") as GardenFace["fillCard"],
    imageFrom: async () => {
      throw new Error("no");
    },
    uploadSite: async () => {
      throw new Error("no");
    },
    draftNow: () => drafts.getSnapshot(),
    studioNow: () => studios.getSnapshot(),
    gardenNow: () => garden.getSnapshot(),
    pick: note("pick", []) as GardenFace["pick"],
    pickFolder: note("pickFolder", []) as GardenFace["pickFolder"],
    shrink: async () => ({ src: data.PNG, w: 4, h: 3 }),
    keepFile: note("keepFile", data.PHOTO) as GardenFace["keepFile"],
    keepStudioImage: note("keepStudioImage", {
      path: "/media/test.png",
      cid: data.PHOTO,
      mime: "image/png",
      size: 68,
      focal: { x: 50, y: 38 },
    }) as GardenFace["keepStudioImage"],
    keepOriginal: async () => null,
    siteFiles: async () => [],
    readImport: async () => ({ draft: drafts.getSnapshot(), skipped: [] }),
    staticPreview: async () => {
      throw new Error("no");
    },
    detectPortraitFocal: async () => ({ x: 50, y: 38 }),
    extractPdfText: async () => "",
    onPreviewMessage: () => () => {},
    dataUrl: async () => "",
    copy: note("copy") as GardenFace["copy"],
    copyBlocks: note("copyBlocks") as GardenFace["copyBlocks"],
    download: (...args) => void asked.push(["download", ...args]),
    downloadBytes: (...args) => void asked.push(["downloadBytes", ...args]),
    qr: async () => ({ tag: "svg", attrs: { viewBox: "0 0 27 27" }, kids: [] }),
    canShare: false,
    share: note("share") as GardenFace["share"],
    open: (...args) => void asked.push(["open", ...args]),
    openAfter: (...args) => void asked.push(["openAfter", ...args]),
    origin: "http://localhost:3000",
    host: "localhost:3000",
    mac: typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform),
  };
  return { face, drafts, studios, garden };
}

export const settle = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
};

export const kit = () =>
  standardKit({
    useCity: hookOf({ did: data.CITY, name: "本城", loaded: true, resident: true, roles: [] }),
    useFile: (cid: string) => (cid ? data.fileUrl(cid) : undefined),
  });

export async function page(
  sub: string,
  shape: Shape = {},
  then?: (box: HTMLElement) => void | Promise<void>,
  asked?: unknown[][],
  over: Readonly<Record<string, unknown>> = {},
): Promise<HTMLElement> {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  roots.push(root);
  const { face, drafts, studios, garden } = faceOf(shape, asked);
  const props = {
    ...kit(),
    ...face,
    useDraft: hookOf(drafts),
    useStudio: hookOf(studios),
    useGarden: hookOf(garden),
    useKeyboard: hookOf(0),
    sub,
    t: appWords("garden"),
    ...over,
  };
  await act(async () => root.render(createElement(GardenPage, props as never)));
  await settle();
  if (then) {
    await act(async () => then(box));
    await settle();
  }
  return box;
}

export async function reader(sub: string, opened: Opened | Error | "never"): Promise<HTMLElement> {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  roots.push(root);
  const open = (name: string): Promise<Opened> => {
    if (opened === "never") return new Promise(() => {});
    if (opened instanceof Error) return Promise.reject(opened);
    return Promise.resolve(name === "ada" ? opened : { owner: undefined, site: null });
  };
  const props = { sub, open, useFile: (cid: string) => data.fileUrl(cid), t: appWords("garden") };
  await act(async () => root.render(createElement(ReadPage, props)));
  await settle();
  return box;
}

export const click = async (at: ParentNode, selector: string): Promise<void> => {
  const el = at.querySelector(selector) as HTMLElement | null;
  if (!el) throw new Error(`nothing at ${selector}`);
  await act(async () => el.click());
  await settle();
};
export const press = async (at: ParentNode, text: string): Promise<void> => {
  const el = [...at.querySelectorAll<HTMLElement>("button, a")].find((x) => (x.textContent ?? "").trim() === text);
  if (!el) throw new Error(`no button ${text}`);
  await act(async () => el.click());
  await settle();
};
