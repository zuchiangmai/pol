// @vitest-environment happy-dom
//
// 园地's screens as the view that came with pol draws them, under the
// made-up data in market/garden/test/screens/data.ts: the HTML of each is kept
// in that folder in the form html.ts says (SCREENS=write writes it), so that
// the view rewritten after DeepSeek Harness can be held to the same HTML. A
// sheet is kept as the HTML V0.2's sheet held once the view had drawn it.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { GardenApi, GardenReader, GardenView, Published, Shown, Tree } from "@pol/app-kit/views/garden";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as data from "../../../../market/garden/test/screens/data.ts";
import { kept } from "../../../../market/garden/test/screens/html.ts";
import { standInOs } from "../../src/testing.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { views } = await import("../../src/views/garden/index.ts");

const DIR = join(import.meta.dirname, "../../../../market/garden/test/screens");

let seed = 0;
beforeEach(() => {
  seed = 0;
  // New blocks get ids from the browser's randomness: made the same each time.
  vi.spyOn(crypto, "getRandomValues").mockImplementation(<T extends ArrayBufferView | null>(array: T): T => {
    const bytes = array as unknown as Uint8Array;
    for (let i = 0; i < bytes.length; i++) bytes[i] = (seed++ * 7) % 256;
    return array;
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

interface Shape {
  readonly draft?: typeof data.DRAFT | typeof data.PUBLISHED_DRAFT;
  readonly pub?: (Published & { pending: boolean }) | null;
  readonly shown?: Shown;
  readonly hosted?: boolean;
  readonly checked?: boolean;
  readonly mine?: Partial<GardenView>;
  readonly uploads?: readonly Tree[];
}

const NONE: Shown = { kind: "", off: false, hidden: null };

/** The app's side as the view is handed it, over `shape`; what was asked of it. */
function app(shape: Shape) {
  const listeners = new Set<() => void>();
  let draft = shape.draft ?? data.DRAFT;
  const asked: string[] = [];
  const say = (): void => {
    for (const fn of [...listeners]) fn();
  };
  const pub = shape.pub === undefined ? null : shape.pub;
  const view = (owner: string): GardenView => ({
    status: "ok",
    owner,
    site: null,
    card: null,
    profile: {},
    plots: new Map(),
    ...(owner === data.ME ? shape.mine : {}),
  });
  const api = {
    me: data.ME,
    short: data.ME,
    pref: { open: {} },
    setPref: async () => {},
    guide: { subscribe: () => () => {}, get: () => "", start: () => {}, finish: async () => {} },
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    draft: () => draft,
    change(fn: (d: typeof draft) => typeof draft) {
      asked.push("change");
      draft = { ...fn(draft), rev: draft.rev + 1 } as typeof draft;
      say();
    },
    setHere: () => {},
    undo: () => false,
    redo: () => false,
    swapIn: () => {},
    clearDraft: async () => {},
    profile: () => draft.profile,
    setProfile: () => {},
    card: () => draft.card,
    setCard: () => {},
    cardChanged: () => false,
    gardenOf: view,
    mySite: () => pub,
    gardenPub: () => pub,
    shown: () => shape.shown ?? NONE,
    preparedShown: () => shape.shown ?? NONE,
    versions: () => data.VERSIONS,
    useVersion: () => true,
    load: () => {},
    sentHere: () => new Set(pub ? [pub.id] : []),
    proofPreview: () => data.PROOFS,
    checked: () => shape.checked ?? true,
    publicationReady: () => shape.checked ?? true,
    preparedReady: () => true,
    preparedError: () => "",
    preparedPublic: () => false,
    prepared: () => null,
    loadPrepared: async () => {},
    publishPrepared: async () => {},
    editPrepared: async () => {},
    hidePrepared: async () => {},
    editorHome: () => "garden/edit",
    handle: () => "ada",
    takeName: async () => {},
    templateWords: () => {},
    known: () => null,
    resolve: async () => ({ kind: "", id: "" }),
    online: () => true,
    busy: () => false,
    hosted: () => shape.hosted ?? true,
    publish: async () => {
      asked.push("publish");
      return { status: "done" };
    },
    send: async () => true,
    resume: async () => {},
    unfinished: () => false,
    takeTheirs: () => {},
    unpublish: async () => true,
    reshow: async () => {},
    showForm: async () => {},
    keep: async () => data.PHOTO,
    // A picture by its CID, as the app's media() answered once read; nothing for a block with none.
    media: (hash: string) => (hash ? data.fileUrl(hash) : ""),
    want: () => {},
    fileUrl: (_owner: string, hash: string) => (hash ? data.fileUrl(hash) : ""),
    canLook: () => true,
    looking: () => false,
    fillCard: async () => {},
    imageFrom: async () => {
      throw new Error("no");
    },
    syncState: () => ({ state: "", why: "", theirs: null }),
    syncOn: () => false,
    syncNow: async () => {},
    keepTheirs: async () => {},
    keepMine: async () => {},
    uploadVersions: () => [...(shape.uploads ?? [])],
    lastUpload: () => shape.uploads?.[0] ?? null,
    uploadSite: async () => {
      throw new Error("no");
    },
  } as unknown as GardenApi;
  return { api, asked };
}

/** Where the view's sheets go: an element each, as V0.2's shell made one, closed by [data-close]. */
function sheets() {
  const open: HTMLElement[] = [];
  const sheet = (html: string, mount?: (el: HTMLElement, close: () => void) => unknown): (() => void) => {
    const wrap = document.createElement("div");
    wrap.className = "sheet-wrap";
    wrap.innerHTML = `<div class="sheet" role="dialog">${html}</div>`;
    document.body.append(wrap);
    open.push(wrap.firstElementChild as HTMLElement);
    let stop: unknown;
    const close = (): void => {
      wrap.remove();
      if (typeof stop === "function") stop();
    };
    for (const x of wrap.querySelectorAll("[data-close]")) x.addEventListener("click", close);
    stop = mount?.(wrap.firstElementChild as HTMLElement, close);
    return close;
  };
  return { open, sheet };
}

const click = async (at: ParentNode, selector: string): Promise<void> => {
  const el = at.querySelector(selector) as HTMLElement | null;
  if (!el) throw new Error(`nothing at ${selector}`);
  await act(async () => el.click());
  await act(async () => {});
};

/** 园地's page at `sub`, as the view that came with pol draws it; what the test then does to it. */
async function garden(
  sub: string,
  shape: Shape = {},
  then?: (page: { box: HTMLElement; open: HTMLElement[] }) => Promise<void>,
): Promise<{ html: string; open: HTMLElement[] }> {
  const { api } = app(shape);
  const { open, sheet } = sheets();
  const os = standInOs({
    me: () => ({ id: data.ME, name: "阿达" }),
    title: () => "园地",
    sheet,
    city: { now: () => null, host: () => ({ id: data.CITY, name: "本城" }) as never, on: () => () => {}, ready: () => true },
  });
  const View = (await views.garden?.load()) as unknown as (props: { os: unknown; api: GardenApi; sub: string; renderSlot: () => null }) => ReactNode;
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  await act(async () => root.render(<View os={os} api={api} sub={sub} renderSlot={() => null} />));
  await act(async () => {});
  if (then) await then({ box, open });
  const html = kept(box);
  act(() => root.unmount());
  return { html, open };
}

const page = async (sub: string, shape: Shape = {}, then?: (page: { box: HTMLElement; open: HTMLElement[] }) => Promise<void>): Promise<string> =>
  (await garden(sub, shape, then)).html;

/** The last sheet the page opened, kept. */
const sheet = async (sub: string, shape: Shape, then: (page: { box: HTMLElement; open: HTMLElement[] }) => Promise<void>): Promise<string> => {
  let html = "";
  await garden(sub, shape, async (got) => {
    await then(got);
    const last = got.open.at(-1);
    if (!last) throw new Error("no sheet");
    html = kept(last);
  });
  return html;
};

const PUBLISHED: Shape = {
  draft: data.PUBLISHED_DRAFT,
  pub: { ...(data.SITE as unknown as Published), pending: true },
  shown: { kind: "garden", off: false, hidden: null },
};
const MINE: Shape = {
  ...PUBLISHED,
  mine: {
    site: data.SITE as unknown as Published,
    card: { id: "card", body: { name: "阿达", bio: "种豆子。" } },
    profile: { name: "阿达", bio: "种豆子。" },
    plots: new Map([["", "garden"]]),
    hidden: null,
  },
};

/** A visitor's page at /@<sub>, as the reader that came with pol draws it. */
async function reader(sub: string, opened: Awaited<ReturnType<GardenReader["open"]>> | Error | "never"): Promise<string> {
  const api: GardenReader = {
    open: (name) => {
      if (opened === "never") return new Promise(() => {});
      if (opened instanceof Error) return Promise.reject(opened);
      return Promise.resolve(name === "ada" ? opened : { owner: undefined, site: null });
    },
  };
  const os = { file: async (cid: string) => ({ url: data.fileUrl(cid), release: () => {} }) };
  const View = (await views["garden.read"]?.load()) as unknown as (props: { os: typeof os; api: GardenReader; sub: string }) => ReactNode;
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  await act(async () => root.render(<View os={os} api={api} sub={sub} />));
  for (let i = 0; i < 3; i++) await act(async () => {});
  const html = kept(box);
  act(() => root.unmount());
  return html;
}

const SITE = data.SITE as unknown as Published;

const SCREENS: Readonly<Record<string, () => Promise<string>>> = {
  // The editor at the home page: the contents, every kind of block, nothing published yet.
  editor: () => page("edit"),
  // A page under the home page: its title, the crumbs.
  "editor-about": () => page("p/about"),
  // The same site published, not yet kept by the city: the chip, 分享, the unsent mark.
  "editor-published": () => page("edit", PUBLISHED),
  // 主题 open: the five themes drawn small, the colours, the fonts, the cover.
  "editor-style": () => page("edit", {}, ({ box }) => click(box, '.dr-tbtn[data-garden-guide="theme"]')),
  // A text block's menu.
  "editor-hand": () => page("edit", {}, ({ box }) => click(box, '[data-block="p1a"] .dr-grip')),
  // A table's menu.
  "editor-hand-table": () => page("edit", {}, ({ box }) => click(box, '[data-block="x1a"] .dr-grip')),
  // 移动到…, from a block's menu.
  "editor-move": () =>
    page("edit", {}, async ({ box }) => {
      await click(box, '[data-block="q1a"] .dr-grip');
      const rows = [...box.querySelectorAll(".dr-hand .dr-mrow")] as HTMLElement[];
      await act(async () => rows.find((r) => r.textContent === "移动到…")?.click());
    }),
  // A new block under the last one, with the menu of what it can be.
  "editor-slash": () => page("edit", {}, ({ box }) => click(box, '[data-block="e1a"] .dr-plus')),
  // A page's ··· in the contents.
  "editor-page-menu": () => page("p/about", {}, ({ box }) => click(box, ".dr-tree .dr-pmore")),
  // Opened for the first time: which of the two to make.
  choose: () => page("", { draft: { ...data.DRAFT, rev: 0 } }),
  // Opened before the person's records were read.
  opening: () => page("", { checked: false }),
  // 上传网页, with nothing uploaded yet.
  upload: () => page("upload"),
  // The person's own site, published: as visitors read it.
  mine: () => page("", MINE),
  // The person's own site taken down: what was shown, marked as theirs alone.
  "mine-hidden": () =>
    page("", {
      ...MINE,
      shown: { kind: "", off: true, hidden: { id: SITE.id, at: SITE.at, body: { kind: "garden", files: {} } } },
      mine: {
        ...MINE.mine,
        plots: new Map(),
        hidden: { id: SITE.id, at: SITE.at, body: { kind: "garden", files: {} } },
      },
    }),
  // The person's site is an uploaded one: in a frame.
  "mine-upload": () => page("", { ...MINE, mine: { ...MINE.mine, plots: new Map([["", "static"]]) } }),
  // A visitor at /@ada, at /@ada/about, and the other ways a name can turn out.
  "read-home": () => reader("ada", { owner: data.ME, site: SITE }),
  "read-about": () => reader("ada/farm", { owner: data.ME, site: SITE }),
  "read-nobody": () => reader("nobody", { owner: data.ME, site: SITE }),
  "read-offline": () => reader("ada", new Error("offline")),
  "read-opening": () => reader("ada", "never"),
  "read-empty": () => reader("ada", { owner: data.ME, site: null }),
  "read-off": () => reader("ada", { owner: data.ME, site: { id: "v", at: data.AT, by: data.ME, off: true, pending: false } }),
  "read-upload": () => reader("ada/a/b", { owner: data.ME, site: null, upload: { src: "/.well-known/pol-garden/site/ada/", name: "阿达" } }),
};

const yes = (sheet: HTMLElement | undefined): Promise<void> => click(sheet as HTMLElement, "[data-yes]");
const more = async (box: HTMLElement): Promise<void> => click(box, ".dr-top .dr-more");

const SHEETS: Readonly<Record<string, () => Promise<string>>> = {
  // Not a resident yet.
  "gate-sheet": () => sheet("", { hosted: false }, async () => {}),
  "publish-sheet": () => sheet("edit", {}, ({ box }) => click(box, ".dr-top .dr-btn.primary")),
  "published-sheet": () =>
    sheet("edit", {}, async ({ box, open }) => {
      await click(box, ".dr-top .dr-btn.primary");
      await yes(open.at(-1));
      for (let i = 0; i < 3; i++) await act(async () => {});
    }),
  "share-sheet": () =>
    sheet("edit", PUBLISHED, async ({ box }) => {
      const share = [...box.querySelectorAll(".dr-top .dr-btn")].find((b) => b.textContent === "分享") as HTMLElement;
      await act(async () => share.click());
      for (let i = 0; i < 3; i++) await act(async () => {});
    }),
  "more-sheet": () => sheet("edit", PUBLISHED, ({ box }) => more(box)),
  "more-draft-sheet": () => sheet("edit", {}, ({ box }) => more(box)),
  "history-sheet": () =>
    sheet("edit", PUBLISHED, async ({ box, open }) => {
      await more(box);
      await click(open.at(-1) as HTMLElement, "[data-history]");
    }),
  "restore-sheet": () =>
    sheet("edit", PUBLISHED, async ({ box, open }) => {
      await more(box);
      await click(open.at(-1) as HTMLElement, "[data-history]");
      await click(open.at(-1) as HTMLElement, "[data-use]");
    }),
  "export-sheet": () =>
    sheet("edit", PUBLISHED, async ({ box, open }) => {
      await more(box);
      await click(open.at(-1) as HTMLElement, "[data-src]");
    }),
  "clear-sheet": () =>
    sheet("edit", PUBLISHED, async ({ box, open }) => {
      await more(box);
      await click(open.at(-1) as HTMLElement, "[data-clear]");
    }),
  "off-sheet": () =>
    sheet("edit", PUBLISHED, async ({ box, open }) => {
      await more(box);
      await click(open.at(-1) as HTMLElement, "[data-off]");
    }),
  "folder-sheet": () =>
    sheet("edit", PUBLISHED, async ({ box, open }) => {
      await more(box);
      await click(open.at(-1) as HTMLElement, "[data-folder]");
    }),
  "video-sheet": () =>
    sheet("edit", {}, async ({ box }) => {
      await click(box, '[data-block="e1a"] .dr-plus');
      await click(box, '.dr-menu [aria-label="视频"]');
    }),
  "bookmark-sheet": () =>
    sheet("edit", {}, async ({ box }) => {
      await click(box, '[data-block="e1a"] .dr-plus');
      await click(box, '.dr-menu [aria-label="链接卡片"]');
    }),
  "drop-sheet": () =>
    sheet("edit", {}, async ({ box }) => {
      await click(box, '[data-block="l1a"] .dr-grip');
      const rows = [...box.querySelectorAll(".dr-hand .dr-mrow")] as HTMLElement[];
      await act(async () => rows.find((r) => r.textContent?.startsWith("删除"))?.click());
      await act(async () => {});
    }),
};

for (const [name, draw] of Object.entries({ ...SCREENS, ...SHEETS })) {
  test(`园地's screen ${name}`, async () => {
    const html = await draw();
    const file = join(DIR, `${name}.html`);
    if (process.env.SCREENS === "write") writeFileSync(file, html);
    expect(html).toBe(readFileSync(file, "utf8"));
  });
}
