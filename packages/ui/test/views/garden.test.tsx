// @vitest-environment happy-dom
//
// 园地's view: V0.2's editor, handed what the app reads and does (GardenApi),
// with the sheets and the page's own work added on the view's side. The app's
// side is a stand-in kept in memory, and so is the shell: the view is drawn as
// the shell draws it (packages/ui/test/ui.test.tsx shows that path), without
// the device's services, which this folder's compiler settings do not take.

import type { Draft, GardenApi, GardenReader, Published, Shown } from "@pol/app-kit/views/garden";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { ViewOs } from "../../src/os.ts";
import { views } from "../../src/views/garden/index.ts";

// The words are V0.2's language packs; these tests read the source words (see ui.test.tsx).
vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));
// React's act() is used here as a test environment would.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let shown: Root | undefined;

afterEach(() => {
  act(() => shown?.unmount());
  shown = undefined;
  document.body.replaceChildren();
});

/** The shell, as far as 园地's view asks it: sheets slide up as V0.2's did (an element with the opener's HTML), and moving is noted. */
function shell() {
  const went: string[] = [];
  const os = {
    app: "garden",
    manifest: { id: "garden", name: "garden", reads: [], frame: "own" },
    me: () => ({ id: "did:zu:ada", name: "阿达" }),
    name: (did: string) => did,
    who: (did: string) => did,
    seat: () => null,
    file: async () => undefined,
    title: () => "园地",
    toast: () => {},
    go: (path: string) => void went.push(path),
    sheet(html: string, onMount?: (el: HTMLElement, close: () => void) => unknown) {
      const wrap = document.createElement("div");
      wrap.className = "sheet-wrap";
      wrap.innerHTML = `<div class="sheet" role="dialog">${html}</div>`;
      document.body.append(wrap);
      let stop: unknown;
      const close = (): void => {
        wrap.remove();
        if (typeof stop === "function") stop();
      };
      for (const x of wrap.querySelectorAll("[data-close]")) x.addEventListener("click", close);
      stop = onMount?.(wrap.firstElementChild as HTMLElement, close);
      return close;
    },
    onBatch: () => () => {},
    versionOf: () => 0,
    city: { now: () => null, host: () => ({ id: "did:zu:city", name: "本城" }), on: () => () => {}, ready: () => true },
    circle: { on: () => () => {} },
  } as unknown as ViewOs;
  return { os, went };
}

/** Draws 园地's view at `sub`, as the shell would. */
async function draw(api: GardenApi, sub: string): Promise<{ box: HTMLElement; went: string[] }> {
  const View = (await views.garden?.load()) as unknown as (props: { os: ViewOs; api: GardenApi; sub: string; renderSlot: () => null }) => ReactNode;
  const { os, went } = shell();
  const box = document.createElement("div");
  document.body.append(box);
  shown = createRoot(box);
  act(() => shown?.render(<View os={os} api={api} sub={sub} renderSlot={() => null} />));
  return { box, went };
}

const drawn = (box: ParentNode, selector: string): Promise<void> => vi.waitFor(() => expect(box.querySelector(selector)).not.toBeNull(), { timeout: 5000 });

const PHOTO = `bafkrei${"a".repeat(52)}`;

const DRAFT: Draft = {
  v: 2,
  root: "home",
  rev: 0,
  pubRev: null,
  based: null,
  style: { theme: "polis" },
  pages: {
    home: {
      title: "",
      blocks: [
        { id: "h1a", type: "heading", props: { level: 1 }, content: [{ text: "阿达" }] },
        { id: "p1a", type: "paragraph", content: [{ text: "种豆子。" }] },
        { id: "l1a", type: "pageLink", props: { pageId: "about" } },
      ],
    },
    about: { title: "关于", blocks: [{ id: "p2a", type: "paragraph", content: [{ text: "春天种。" }] }] },
  },
  profile: { name: "阿达", bio: "种豆子。" },
  card: {},
  meta: { base: {} },
};

/** The app's side, in memory: a draft that changes, and what each action was asked. */
function app() {
  const listeners = new Set<() => void>();
  let draft = DRAFT;
  let pub: Published | null = null;
  const asked: string[] = [];
  const say = (): void => {
    for (const fn of [...listeners]) fn();
  };
  const none: Shown = { kind: "", off: false, hidden: null };
  const given: Partial<GardenApi> = {
    me: "did:zu:ada",
    short: "did:zu:ada",
    pref: { open: {} },
    setPref: async () => {},
    guide: { subscribe: () => () => {}, get: () => "", start: () => {}, finish: async () => {} },
    subscribe(fn) {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    draft: () => draft,
    change(fn) {
      asked.push("change");
      draft = { ...fn(draft), rev: draft.rev + 1 };
      say();
    },
    setHere: () => {},
    undo: () => false,
    redo: () => false,
    gardenOf: (owner) => ({ status: "ok", owner, site: null, card: null, profile: {}, plots: new Map() }),
    mySite: () => pub,
    gardenPub: () => pub,
    shown: () => (pub ? { kind: "garden", off: false, hidden: null } : none),
    preparedShown: () => none,
    load: () => {},
    sentHere: () => new Set(),
    checked: () => true,
    publicationReady: () => true,
    preparedReady: () => true,
    preparedError: () => "",
    preparedPublic: () => false,
    prepared: () => null,
    loadPrepared: async () => {},
    lastUpload: () => null,
    editorHome: () => "garden/edit",
    handle: () => "ada",
    online: () => true,
    busy: () => false,
    hosted: () => true,
    unfinished: () => false,
    cardChanged: () => false,
    syncOn: () => false,
    syncState: () => ({ state: "", why: "", theirs: null }),
    canLook: () => false,
    looking: () => false,
    media: () => "",
    proofPreview: () => ({ stamps: [], cities: [], channels: [], programs: [] }),
    async publish() {
      asked.push("publish");
      pub = {
        id: "v1",
        at: 0,
        by: "did:zu:ada",
        plot: "",
        prev: "",
        root: draft.root,
        pages: draft.pages,
        style: draft.style,
        cites: [],
        media: new Map(),
        files: {},
        name: "阿达",
        proofs: { stamps: [], cities: [], channels: [], programs: [] },
        versions: 1,
        forks: 1,
        pending: true,
      };
      draft = { ...draft, pubRev: draft.rev, based: "v1" };
      say();
      return { status: "done" };
    },
  };
  return { api: given as GardenApi, asked, draft: () => draft };
}

test("the editor draws the person's site: the contents, the home page's blocks, and the way to publish", async () => {
  const { api } = app();
  const { box } = await draw(api, "edit");
  await drawn(box, ".dr-blocks [data-block]");
  expect([...box.querySelectorAll(".dr-side a")].map((a) => a.textContent)).toEqual(expect.arrayContaining(["阿达", "关于"]));
  expect([...box.querySelectorAll(".dr-blocks [data-text]")].map((el) => el.textContent)).toEqual(["阿达", "种豆子。"]);
  expect(box.querySelector(".dr-top .dr-btn.primary")?.textContent).toBe("发布");
  // Not published yet: the chip says so, in V0.2's words.
  expect(box.querySelector(".dr-chip")?.textContent).toBe("未发布");
});

test("editing a page's title reaches the app, and publishing goes through V0.2's sheet to the app", async () => {
  const { api, asked, draft } = app();
  const { box } = await draw(api, "p/about");
  await drawn(box, ".dr-title");
  const title = box.querySelector(".dr-title") as HTMLElement;
  expect(title.textContent).toBe("关于");
  title.textContent = "关于我";
  act(() => void title.dispatchEvent(new Event("input", { bubbles: true })));
  expect(asked).toContain("change");
  expect(draft().pages.about?.title).toBe("关于我");

  act(() => (box.querySelector(".dr-top .dr-btn.primary") as HTMLElement).click());
  await drawn(document, ".sheet [data-yes]");
  expect(document.querySelector(".sheet h2")?.textContent).toBe("发布园地？");
  await act(async () => (document.querySelector(".sheet [data-yes]") as HTMLElement).click());
  await vi.waitFor(() => expect(asked).toContain("publish"));
  await vi.waitFor(() => expect(document.querySelector(".sheet h2")?.textContent).toBe("发布成功"));
  // Published here and not yet kept by the city: the editor says so on its chip, in pol's words.
  await vi.waitFor(() => expect(box.querySelector(".dr-top .unsent")).not.toBeNull());
});

/** Types into a field React draws, as a person does. */
function type(input: HTMLInputElement, value: string): void {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  act(() => {
    set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

test("with no name in the city, the publish sheet's address asks for one: 发布 waits for a free name, takes it, then publishes", async () => {
  const { api, asked } = app();
  let name = "";
  const listeners = new Set<() => void>();
  const words: unknown[] = [];
  const named = {
    ...api,
    handle: () => name,
    subscribe(fn: () => void) {
      listeners.add(fn);
      const off = api.subscribe(fn);
      return () => {
        listeners.delete(fn);
        off();
      };
    },
    resolve: async (n: string) => (n === "bob" ? { kind: "person", id: "did:zu:bob" } : { kind: "", id: "" }),
    async takeName(n: string) {
      asked.push(`takeName:${n}`);
      name = n;
      for (const fn of [...listeners]) fn();
    },
    templateWords: (w: unknown) => void words.push(w),
  } as GardenApi;
  const { box } = await draw(named, "edit");
  await drawn(box, ".dr-top .dr-btn.primary");
  // The template's words are handed over in the person's language (here the source words).
  expect(words).toContainEqual({ doing: "最近在做", about: "关于" });

  act(() => (box.querySelector(".dr-top .dr-btn.primary") as HTMLElement).click());
  await drawn(document, ".sheet .id-addr input");
  const yes = document.querySelector(".sheet [data-yes]") as HTMLButtonElement;
  const input = document.querySelector(".sheet .id-addr input") as HTMLInputElement;
  // No name yet: 发布 is held until one is typed that the city can give.
  expect(yes.disabled).toBe(true);
  type(input, "Bob");
  expect(input.value).toBe("bob");
  await vi.waitFor(() => expect(document.querySelector(".sheet .id-addr-why")?.textContent).toBe("这个名字已有人用"));
  expect(yes.disabled).toBe(true);
  type(input, "a");
  await vi.waitFor(() => expect(document.querySelector(".sheet .id-addr-why")?.textContent).toBe("2 到 32 位：小写字母、数字和 -"));
  type(input, "ada");
  await vi.waitFor(() => expect(yes.disabled).toBe(false));

  await act(async () => yes.click());
  await vi.waitFor(() => expect(asked).toContain("publish"));
  // The name first, then the site.
  expect(asked.indexOf("takeName:ada")).toBeLessThan(asked.indexOf("publish"));
  await vi.waitFor(() => expect(document.querySelector(".sheet h2")?.textContent).toBe("发布成功"));
  expect(document.querySelector(".sheet .dr-url")?.textContent).toMatch(/\/@ada$/);
  expect(document.querySelector(".sheet a[href]")?.getAttribute("href")).toBe("/@ada");
});

test("someone who does not live in the city is sent to get residency first", async () => {
  const { api } = app();
  const { box } = await draw({ ...api, hosted: () => false } as GardenApi, "");
  await drawn(document, ".sheet [data-gate]");
  expect(box.querySelector(".dr-blocks")).toBeNull();
});

test("a visitor's page at /@name reads the published site as V0.2's reader drew it, a page at a time", async () => {
  const site: Published = {
    id: "v1",
    at: Date.UTC(2026, 10, 18),
    by: "did:zu:ada",
    plot: "",
    prev: "",
    root: "home",
    pages: {
      ...DRAFT.pages,
      about: {
        title: "关于",
        blocks: [
          { id: "p2a", type: "paragraph", content: [{ text: "春天种。" }] },
          { id: "i2a", type: "image", props: { media: PHOTO, w: 4, h: 3, caption: "豆田" } },
        ],
      },
    },
    style: { theme: "magazine" },
    cites: [],
    media: new Map(),
    files: { [`/media/${PHOTO}`]: { hash: PHOTO, mime: "image/webp", size: 9 } },
    name: "阿达",
    proofs: { stamps: [], cities: [], channels: [], programs: [] },
    versions: 1,
    forks: 1,
    pending: false,
  };
  const opened: string[] = [];
  const reader: GardenReader = {
    open: async (name) => {
      opened.push(name);
      return name === "ada" ? { owner: "did:zu:ada", site } : { owner: undefined, site: null };
    },
  };
  // A picture is shown by its CID through the shell's os.file.
  const asked: string[] = [];
  const os = {
    file: async (cid: string, type?: string) => {
      asked.push(`${cid} ${type}`);
      return { url: `blob:${cid}`, release: () => {} };
    },
  };
  expect(views["garden.read"]?.slot).toBe("shell.person");
  const View = (await views["garden.read"]?.load()) as unknown as (props: { os: typeof os; api: GardenReader; sub: string }) => ReactNode;
  const box = document.createElement("div");
  document.body.append(box);
  shown = createRoot(box);
  act(() => shown?.render(<View os={os} api={reader} sub="@ada/about" />));
  await drawn(box, ".dr-article");
  expect(opened).toEqual(["ada"]);
  expect(box.querySelector(".dr-site")?.textContent).toBe("阿达");
  expect(box.querySelector(".dr-site")?.getAttribute("href")).toBe("/@ada");
  expect(box.querySelector(".dr-article")?.textContent).toContain("春天种。");
  expect(box.querySelector("[data-theme]")?.getAttribute("data-theme")).toBe("magazine");
  await vi.waitFor(() => expect(box.querySelector(".dr-article img")?.getAttribute("src")).toBe(`blob:${PHOTO}`));
  expect(asked).toEqual([`${PHOTO} image/webp`]);

  act(() => shown?.render(<View os={os} api={reader} sub="@nobody" />));
  await vi.waitFor(() => expect(box.querySelector(".dr-none")?.textContent).toBe("未找到园地"));
});
