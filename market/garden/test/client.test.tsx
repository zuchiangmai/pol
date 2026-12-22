// @vitest-environment happy-dom

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cell, unwrapOutcome } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { appSurface, facade, guarded } from "@pol/boot/sandbox";
import * as residents from "@pol/garden/client";
import * as locale from "@pol/locale";
import { type Framed, framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { previewSource } from "../src/client/hall.tsx";
import * as client from "../src/client/index.ts";
import { ReadPage } from "../src/client/read.tsx";
import { SitePage } from "../src/client/site.tsx";
import { gardenCommands } from "../src/commands.ts";
import { gardenCredits } from "../src/credits.ts";
import * as garden from "../src/index.ts";
import type { Draft, Garden, GardenModel, Opened, Published } from "../src/model.ts";
import type { WatchPortfolio } from "../src/portfolio.ts";
import type { Ctx } from "../src/site-helpers.ts";
import type { GardenSlice } from "../src/units.ts";
import * as data from "./screens/data.ts";
import { faceOf } from "./screens/draw.tsx";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

let root: Context | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await root?.fiber.dispose();
  root = undefined;
  document.body.replaceChildren();
});

const EXHIBIT = {
  owner: data.ME,
  handle: "ada",
  name: "阿达",
  bio: "种豆子。",
  kind: "garden" as const,
  at: data.AT,
  site: data.SITE as unknown as Published,
  resident: true,
};

function modelOf(exhibits: Garden["exhibits"] = [EXHIBIT]): {
  model: GardenModel;
  asked: unknown[][];
  studios: ReturnType<typeof faceOf>["studios"];
} {
  const asked: unknown[][] = [];
  const { face, drafts, studios, garden: snapshot } = faceOf({ exhibits }, asked);
  const openFn = async (name: string): Promise<Opened> => {
    const entry = exhibits.find((e) => e.handle === name);
    if (!entry) return { owner: undefined, site: null };
    if (entry.uploadSrc) return { owner: entry.owner, site: null, upload: { src: entry.uploadSrc, name: entry.name } };
    return { owner: entry.owner, site: entry.site };
  };
  const commands = gardenCommands({
    credits: async () => undefined,
    reading: async () => undefined,
    readState: async () => ({ garden: snapshot.getSnapshot(), draft: drafts.getSnapshot() }),
    newId: () => "id123456",
    setDraftPage: async ({ pageId, title, blocks }) => ({
      pageId: pageId ?? drafts.getSnapshot().root,
      title: title ?? "",
      blockCount: blocks.length,
      rev: drafts.getSnapshot().rev + 1,
    }),
    swapDraft: async (next) => {
      drafts.set(next);
    },
    setCard: async (input) => ({
      owner: data.ME,
      name: input.name ?? "",
      bio: input.bio ?? "",
      linksCount: input.links?.length ?? 0,
    }),
    takeName: face.takeName,
    publish: (mode) => (mode === "studio" ? face.publishStudioSite() : face.publish()),
    unpublish: async (plot) => ({ unpublished: await face.unpublish(plot) }),
    reshow: face.reshow,
    showForm: face.showForm,
    uploadSite: face.uploadSite,
    seatSite: async () => {},
    setStudioLinks: async (links) => {
      await face.setStudioLinks(links);
      return studios.getSnapshot().rev;
    },
    studioDraft: async () => ({ owner: data.ME, rev: studios.getSnapshot().rev, files: [] }),
    previewStudio: () => "",
    importStudioFiles: async (files) => {
      await face.importStudioFiles(files);
      return studios.getSnapshot().rev;
    },
    setFeatured: face.setFeatured,
    keepFile: async (bytes, mime) => ({ cid: data.PHOTO, size: bytes.byteLength, mime }),
    readFile: async () => undefined,
    open: openFn,
    resolve: face.resolve,
    fillCard: face.fillCard,
    generateStudioSite: face.generateStudioSite,
    loadTapeQuotes: face.loadTapeQuotes,
  });
  const model = {
    ...face,
    commands,
    sources: {
      draft: drafts,
      studio: studios,
      garden: snapshot,
      creditRevision: { getSnapshot: () => 0, subscribe: () => () => {} },
      guide: { getSnapshot: () => "", subscribe: () => () => {} },
    },
    load: async () => {},
    startGuide: async () => {},
    finishGuide: async () => {},
  } as unknown as GardenModel;
  return { model, asked, studios };
}

async function up(m: GardenModel): Promise<{ app: ReturnType<Context["use"]>; frame: Framed }> {
  root = new Context();
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  const frame = await framed(root, { city: data.CITY, label: "本城" });
  await root.use(residents);
  await root.use(client);
  const app = root.use(guarded({ apply: (c: Context) => void c.provide("model.garden", m) }, "garden"));
  await app;
  await vi.waitFor(() => expect(root?.slots.entriesOfSlot("main").some((e) => e.options.key === "garden")).toBe(true));
  return { app, frame };
}

const keys = (slot: string): unknown[] =>
  (root?.slots.entriesOfSlot(slot as never) ?? []).flatMap((e) => {
    const o = e.options as { key?: string; id?: string };
    const k = o.key ?? o.id ?? "";
    return k.startsWith("shell.") || k === "garden.person" ? [] : [k];
  });

test("the plugin registers main and garden.reader without a forced tour overlay, and cleans up on dispose", async () => {
  const { model } = modelOf();
  const { app, frame } = await up(model);
  expect(keys("main")).toEqual(["garden"]);
  await vi.waitFor(() => expect(keys("garden.reader")).toContain("garden"));
  expect(keys("shell.overlay")).not.toContain("garden.guide");

  frame.open("garden", "edit");
  await vi.waitFor(() => expect(frame.box.querySelector(".dr-blocks [data-block]")).not.toBeNull(), { timeout: 5000 });

  await app.dispose();
  await vi.waitFor(() => expect(frame.box.querySelector(".dr-blocks")).toBeNull());
  expect(keys("main")).toEqual([]);
  expect(keys("garden.reader")).toEqual([]);
});

interface DeskPlace {
  register(options: object, component: unknown): () => void;
  entriesOfSlot(name: string): readonly { readonly options: { readonly id?: string }; readonly inject?: () => unknown }[];
}

type DrawsWidget = (name: "desk.widget", owner: object, opts: { readonly only: string }) => ReactNode;

test("its widget 大家的页面 goes into the home's desk.widget place, is drawn there, and leaves with the app", async () => {
  const { model } = modelOf();
  const { app, frame } = await up(model);
  const slots = root?.slots as unknown as DeskPlace;
  const owner = { size: "large", mark: { icon: "p-garden", ground: "p-garden" }, name: "大家的页面" };
  slots.register(
    { name: "main", key: "Desk", children: { "desk.widget": { kind: "list", scope: "root" } }, inject: () => ({}) },
    ({ renderSlot }: { readonly renderSlot: DrawsWidget }) =>
      createElement("div", { className: "desk-test" }, renderSlot("desk.widget", owner, { only: "garden/pages" })),
  );
  const ids = (): string[] =>
    slots.entriesOfSlot("desk.widget").map((e) => {
      const face = e.inject?.() as { readonly widget?: { readonly shape: string; readonly page?: string } };
      return `${e.options.id}:${face.widget?.shape}:${face.widget?.page}`;
    });
  await vi.waitFor(() => expect(ids()).toEqual(["garden/pages:large:share", "garden/faces:small:city"]));
  frame.open("Desk");
  await vi.waitFor(() => expect(frame.box.querySelector('.desk-test .gd-w-tile[href="/@ada"]')).not.toBeNull(), { timeout: 5000 });
  expect(frame.box.querySelector(".desk-test .dc-head-title")?.textContent).toBe("大家的页面");
  await app.dispose();
  await vi.waitFor(() => expect(ids()).toEqual([]));
  expect(frame.box.querySelector(".desk-test .dc")).toBeNull();
});

test("the invitation preview coexists with the public reader without declaring attendance twice", async () => {
  const { model } = modelOf();
  const { app } = await up(model);
  if (!root) throw new Error("Missing host");
  root.slots.register(
    { name: "main", key: "passport", children: { "passport.garden": { kind: "list", scope: "root" } }, inject: () => ({}) },
    ({ renderSlot }: { readonly renderSlot: (name: "passport.garden", owner: { readonly sub: string }) => ReactNode }) =>
      createElement("div", null, renderSlot("passport.garden", { sub: "ada" })),
  );
  await vi.waitFor(() => expect(keys("passport.garden")).toContain("garden"));
  expect(keys("garden.reader")).toContain("garden");
  await app.dispose();
  await vi.waitFor(() => expect(keys("passport.garden")).toEqual([]));
});

test("visiting a native site directly shows the author without gallery controls", async () => {
  history.replaceState(null, "", "/");
  const { model } = modelOf();
  const { frame } = await up(model);

  act(() => root?.layout.go("/@ada/about"));
  await vi.waitFor(() => expect(frame.box.querySelector(".dr-read-page .dr-article")?.textContent).toContain("春天种。"), {
    timeout: 5000,
  });
  expect(frame.box.querySelector(".dr-read-page .dr-rhead")).toBeNull();
  expect(frame.box.querySelector(".dr-stroll")).toBeNull();
  expect(frame.box.querySelector('.dr-read-page a[href="/"]')).toBeNull();
  expect(frame.box.querySelector(".dr-corner")).toBeNull();

  act(() => root?.layout.go("/events/run"));
  act(() => root?.layout.go("/@ada"));
  await vi.waitFor(() => expect(frame.box.querySelector(".dr-article")).not.toBeNull());
  expect(frame.box.querySelector(".dr-corner")).toBeNull();

  act(() => root?.layout.go("/@nobody"));
  await vi.waitFor(() => expect(frame.box.querySelector(".dr-read-page .dr-none")?.textContent).toBe("未找到花园"));
  expect(frame.box.querySelector('.dr-read-page a[href="/garden"]')).not.toBeNull();
});

test("only an actual trip from the gallery offers a single return icon, with no tracking in the shared URL", async () => {
  history.replaceState(null, "", "/");
  const { model } = modelOf([{ ...EXHIBIT, kind: "static", site: null, uploadSrc: "/site/" }]);
  const { frame } = await up(model);
  root?.layout.page({ key: "garden", prefixes: ["/garden"], title: () => "Garden", draws: () => [{ key: "garden", sub: "" }] });
  act(() => root?.layout.go("/garden"));
  await vi.waitFor(() => expect(frame.box.querySelector(".gh-card-mine .gh-visit-btn")).not.toBeNull(), { timeout: 5000 });
  await act(async () => (frame.box.querySelector(".gh-card-mine .gh-visit-btn") as HTMLElement).click());
  const back = () => frame.box.querySelector<HTMLAnchorElement>('a.dr-garden-return[href="/garden"]');
  expect(root?.layout.panelInfo.getSnapshot().from).toBe("/garden");
  await vi.waitFor(() => expect(back()).not.toBeNull());
  expect(back()?.querySelector("svg use")?.getAttribute("href")).toBe("#p-garden");
  expect(back()?.getAttribute("aria-label")).toBeTruthy();
  expect(back()?.textContent).toBe("");
  expect(frame.box.querySelector(".dr-corner, .dr-stroll")).toBeNull();
  expect(location.pathname + location.search + location.hash).toBe("/@ada");
  await act(async () => back()?.click());
  await vi.waitFor(() => expect(location.pathname).toBe("/garden"));
  act(() => root?.layout.go("/events/run"));
  act(() => root?.layout.go("/@ada?from=/garden"));
  await vi.waitFor(() => expect(frame.box.querySelector(".dr-plot-frame")).not.toBeNull());
  expect(back()).toBeNull();
});

test("visitor page scrolls inside .ui-root even with dsh's [data-slot=garden.reader] wrapper", async () => {
  history.replaceState(null, "", "/");
  const style = document.createElement("style");
  style.textContent = readFileSync(resolve(import.meta.dirname, "../src/client/read.css"), "utf8");
  document.head.append(style);
  try {
    const { model } = modelOf();
    const { frame } = await up(model);
    act(() => root?.layout.go("/@ada"));
    await vi.waitFor(() => expect(frame.box.querySelector(".dr-read-page.dr-read-frame")).not.toBeNull(), {
      timeout: 5000,
    });
    const page = frame.box.querySelector(".dr-read-page.dr-read-frame");
    expect(page).not.toBeNull();
    expect(page?.closest(".ui-root")).not.toBeNull();
    expect(page?.parentElement?.getAttribute("data-slot")).toBe("garden.reader");
    const computed = getComputedStyle(page as Element);
    expect(computed.overflowY).toBe("auto");
    expect(computed.height).toBe("100%");
    expect(computed.minHeight).toMatch(/^0(px)?$/);
  } finally {
    style.remove();
  }
});

test("a person's page by their DID (档案馆's 你的花园) leads to their garden by its name, in place of that address", async () => {
  const { frame } = await up(modelOf().model);
  const before = history.length;
  act(() => root?.layout.go(`/@${data.ME}`));
  await vi.waitFor(() => expect(root?.layout.panelInfo.getSnapshot().path).toBe("/@ada"));
  await vi.waitFor(() => expect(frame.box.querySelector(".dr-read-page .dr-article")).not.toBeNull(), { timeout: 5000 });
  expect(history.length).toBe(before + 1);
  act(() => root?.layout.go("/@did:zu:nobody"));
  await vi.waitFor(() => expect(frame.box.querySelector(".dr-read-page .dr-none")?.textContent).toBe("未找到花园"));
  expect(root?.layout.panelInfo.getSnapshot().path).toBe("/@did:zu:nobody");
});

test("the person's own page by their DID, with no garden made yet, leads to the garden's home and its many gardens", async () => {
  await up(modelOf([]).model);
  const before = history.length;
  act(() => root?.layout.go(`/@${data.ME}`));
  await vi.waitFor(() => expect(root?.layout.panelInfo.getSnapshot().path).toBe("/garden"));
  expect(history.length).toBe(before + 1);
});

test("a speaker with no website has a live public profile without opening Studio", async () => {
  const desk = "did:web:desk.example";
  const speaker = "did:web:speaker.example";
  const device = start(garden, { me: desk, city: data.CITY, residents: [desk, speaker], offline: true, hangHost: true });
  const model = device.model<GardenModel>("garden");
  device.seed(speaker, { type: "garden/name", key: "speaker", to: data.CITY, body: {} });
  const now = device.ctx.clock.now();
  const event = { title: "Reading room", start: now + 60_000, end: now + 120_000, place: "Hall", about: "" };
  device.seed(desk, {
    type: "ev/event",
    key: "reading",
    to: data.CITY,
    body: { ...event, agenda: [{ at: event.start, title: "Opening", by: speaker, who: "Reader" }] },
  });
  const { frame } = await up(model);
  act(() => root?.layout.go("/@speaker"));
  await vi.waitFor(() => expect(frame.box.querySelector(".dr-credits a")?.textContent).toContain("Reading room"));
  expect(frame.box.querySelector(".dr-credits a")?.getAttribute("href")).toMatch(/^\/events\//);
  expect(frame.box.querySelector(".dr-none")).toBeNull();
  const url = "https://posts.example/reading";
  device.seed(desk, {
    type: "post/note",
    key: "recap",
    to: data.CITY,
    body: { segments: ["Recap"], text: "Recap", event: `${desk}~reading`, receipts: [{ platform: "web", id: "recap", url }] },
  });
  await vi.waitFor(() => expect(frame.box.querySelector(".dr-credit-post")?.getAttribute("href")).toBe(url));
  expect(frame.box.querySelector('a[href^="/archive/b/"]')?.textContent).toContain("Recap");
  device.seed(desk, { type: "ev/event", key: "reading", to: data.CITY, at: now + 1, body: event });
  await vi.waitFor(() => expect(frame.box.querySelector(".dr-none")).not.toBeNull());
  expect(frame.box.querySelector(".dr-credits")).toBeNull();
  expect(frame.box.textContent).not.toContain("Recap");
  expect(frame.box.textContent).not.toContain("Reading room");
  device.dispose();
});

test("with no network, /garden shows published exhibits, /garden/edit saves drafts locally, and publishing marks pending with Unsent", async () => {
  const device = start(garden, { me: data.ME, residents: [data.ME] });
  const m = device.model<GardenModel>("garden");
  await device.settle();
  await unwrapOutcome(m.commands.takeName.run({ name: "ada" }));
  await m.change((d: Draft) => {
    const home = d.pages[d.root];
    if (!home) return d;
    return {
      ...d,
      pages: { ...d.pages, [d.root]: { ...home, blocks: [{ id: "w1", type: "paragraph", content: [{ text: "联网时写的。" }] }] } },
    };
  });
  await unwrapOutcome(m.commands.publish.run({ mode: "garden" }));
  device.online(false);
  await device.settle();
  vi.spyOn(console, "warn").mockImplementation(() => {});

  const { frame } = await up(m);
  frame.open("garden", "");
  await vi.waitFor(() => expect(frame.box.querySelector(".gh-card .dr-article")?.textContent).toContain("联网时写的。"), {
    timeout: 5000,
  });

  frame.open("garden", "edit");
  await vi.waitFor(() => expect(frame.box.querySelector('[data-block="w1"] [data-text]')).not.toBeNull(), { timeout: 5000 });
  const text = frame.box.querySelector('[data-block="w1"] [data-text]') as HTMLElement;
  act(() => {
    text.textContent = "断网时写的。";
    text.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await vi.waitFor(() => expect(JSON.stringify(m.sources.draft.getSnapshot())).toContain("断网时写的。"));

  await act(async () => (frame.box.querySelector(".dr-bar-pub") as HTMLElement).click());
  const pubBtn = await vi.waitFor(() => {
    const got = document.querySelector<HTMLButtonElement>(".ui-sheet .dr-pub-btn");
    if (!got || got.disabled) throw new Error("no publish button yet");
    return got;
  });
  await act(async () => pubBtn.click());
  await vi.waitFor(() => expect(m.sources.garden.getSnapshot().pub?.pending).toBe(true));
  await vi.waitFor(() => expect(frame.box.querySelector(".v2bar .unsent")).not.toBeNull());

  frame.open("garden", "");
  await vi.waitFor(() => expect(frame.box.querySelector(".gh-search input")).not.toBeNull());
  const search = frame.box.querySelector(".gh-search input") as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  act(() => {
    setter?.call(search, "ada");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  frame.open("other", "");
  await vi.waitFor(() => expect(frame.box.querySelector(".gh-shell")).toBeNull());
  frame.open("garden", "");
  await vi.waitFor(() => expect((frame.box.querySelector(".gh-search input") as HTMLInputElement)?.value).toBe("ada"));
});

test("SitePage keeps the same img element when orig resolves and reserves cover space while media loads", async () => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const reactRoot = createRoot(host);
  const resolved = new Map<string, string>();
  const site = data.SITE as unknown as Published;
  const draw = () => {
    const ctx = {
      site,
      href: (p: string) => `/@ada/${p}`,
      useImg: (cid: string) => resolved.get(cid),
      mimeOf: (cid: string) => site.files[`/media/${cid}`]?.mime ?? "image/jpeg",
      t: (s: string) => s,
    };
    act(() => reactRoot.render(<SitePage pageId={site.root} ctx={ctx} />));
  };

  draw();
  expect(host.querySelector(".dr-hero.has-cover .dr-cover.dr-cover-loading")).not.toBeNull();
  expect(host.querySelector(".dr-img .dr-img-loading")).not.toBeNull();

  resolved.set(data.COVER, "blob:cover");
  resolved.set(data.PHOTO, "blob:photo");
  draw();
  const imgBefore = host.querySelector<HTMLImageElement>('img[src="blob:photo"]');
  expect(imgBefore).not.toBeNull();
  const origAnchorBefore = imgBefore?.closest("a.dr-orig");
  expect(origAnchorBefore).not.toBeNull();
  expect(origAnchorBefore?.getAttribute("href")).toBeNull();

  resolved.set(data.ORIG, "blob:orig");
  draw();
  const imgAfter = host.querySelector<HTMLImageElement>('img[src="blob:photo"]');
  expect(imgAfter).toBe(imgBefore);
  expect(imgAfter?.closest("a.dr-orig")?.getAttribute("href")).toBe("blob:orig");

  act(() => reactRoot.unmount());
});

test("ReadPage renders an exhibit from local projection immediately without flashing a skeleton", () => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const reactRoot = createRoot(host);
  const never = new Promise<Opened>(() => {});

  act(() =>
    reactRoot.render(
      <ReadPage
        sub="ada"
        open={() => never}
        useFile={(cid) => (cid ? `blob:${cid}` : undefined)}
        useGarden={(sel) => sel({ exhibits: [EXHIBIT], me: data.ME, read: true, people: new Map() })}
        t={(s) => s}
      />,
    ),
  );

  expect(host.querySelector(".ui-skel")).toBeNull();
  expect(host.querySelector(".dr-read-page .dr-article")?.textContent).toContain("种豆子");
  expect(host.querySelector('.dr-cover img[src*="blob:"]')).not.toBeNull();

  act(() => reactRoot.unmount());
});

test("ReadPage opens the garden again once the city's records arrive, instead of staying empty", async () => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const reactRoot = createRoot(host);
  const site = data.SITE;
  const open = vi.fn(async (): Promise<Opened> => ({ owner: "did:zu:ada", site: null }));
  let people: Garden["people"] = new Map();
  const draw = (): void =>
    reactRoot.render(
      <ReadPage
        sub="ada"
        open={open}
        useFile={() => undefined}
        useGarden={(sel) => sel({ exhibits: [], me: "", read: true, people })}
        t={(s) => s}
      />,
    );
  await act(async () => draw());
  expect(host.textContent).toContain("Nothing in this garden yet");
  open.mockImplementation(async () => ({ owner: "did:zu:ada", site }));
  people = new Map(people);
  await act(async () => draw());
  expect(open).toHaveBeenCalledTimes(2);
  expect(host.textContent).not.toContain("Nothing in this garden yet");
  act(() => reactRoot.unmount());
});

test("only a person without a site gets the fallback, with related posts separate and pagination", async () => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const reactRoot = createRoot(host);
  const go = vi.fn();
  const owner = "did:web:speaker.example";
  const first = "zu://did:web:desk.example/arc/item/first";
  const credits = vi.fn(async ({ cursor }: { readonly cursor?: string }) => ({
    owner,
    handle: "speaker",
    items: cursor
      ? [
          {
            id: "zu://did:web:desk.example/post/post/note",
            name: "Highlights",
            type: "CreativeWork" as const,
            kind: "post" as const,
            role: "related" as const,
            at: 50,
            href: "/events/reading",
            url: "https://news.example/notes",
          },
        ]
      : [
          {
            id: first,
            name: "Notebook",
            type: "CreativeWork" as const,
            kind: "work" as const,
            role: "creator" as const,
            at: 100,
            href: "/archive/item/note",
          },
        ],
    nextCursor: cursor ? null : first,
  }));
  const open = vi.fn(async (): Promise<Opened> => ({ owner, site: null }));
  const draw = (sub: string, revision: number) =>
    act(async () =>
      reactRoot.render(
        <ReadPage
          sub={sub}
          open={open}
          credits={credits}
          useCreditRevision={(select) => select(revision)}
          useFile={() => undefined}
          t={(s) => s}
          go={go}
        />,
      ),
    );
  await draw("speaker", 0);
  expect(host.querySelector("iframe")).toBeNull();
  expect(host.querySelector('[aria-label="Works"] a')?.textContent).toContain("Notebook");
  act(() => host.querySelector<HTMLAnchorElement>('[aria-label="Works"] a')?.click());
  expect(go).toHaveBeenCalledWith("/archive/item/note");
  await act(async () => host.querySelector<HTMLButtonElement>(".dr-credits button")?.click());
  expect(credits).toHaveBeenLastCalledWith(expect.objectContaining({ target: "speaker", cursor: first }));
  expect(host.querySelector('[aria-label="Related posts"] a')?.textContent).toContain("Highlights");
  expect(host.querySelector('[aria-label="Works"]')?.textContent).not.toContain("Highlights");
  expect(host.querySelector('a[target="_blank"]')?.getAttribute("href")).toBe("https://news.example/notes");
  expect(host.querySelector(".dr-credits button")).toBeNull();
  await draw("speaker/about", 0);
  expect(host.querySelector(".dr-credits")).toBeNull();
  expect(credits).toHaveBeenCalledTimes(2);
  act(() => reactRoot.unmount());
});

test("the author owns the full page, including subpages, without opening the fallback catalogue", async () => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const reactRoot = createRoot(host);
  const owner = "did:web:speaker.example";
  const { garden: listing } = faceOf({ exhibits: [{ ...EXHIBIT, owner, handle: "speaker" }] }, []);
  const credits = vi.fn(async () => ({ owner, handle: "speaker", items: [], nextCursor: null }));
  const open = vi.fn(
    async (name: string): Promise<Opened> =>
      name === "native"
        ? { owner, site: { ...data.SITE, by: owner } }
        : name === "hidden"
          ? { owner, site: { by: owner, id: "hidden", off: true, at: 200, pending: false } }
          : { owner, site: null, upload: { src: "/site/", name: "Reader" } },
  );
  const draw = (sub: string, revision: number, from?: string) =>
    act(async () =>
      reactRoot.render(
        <ReadPage
          sub={sub}
          open={open}
          credits={credits}
          usePanelInfo={(select) => select({ from })}
          useGarden={(select) => select(listing.getSnapshot())}
          useCreditRevision={(select) => select(revision)}
          useFile={() => undefined}
          t={(s) => s}
          go={vi.fn()}
        />,
      ),
    );
  await draw("speaker", 0);
  const frame = host.querySelector("iframe");
  expect(frame?.getAttribute("src")).toBe("/site/");
  expect(host.querySelector(".dr-plot")?.childElementCount).toBe(1);
  expect(host.querySelector(".dr-credits, .dr-corner, .dr-stroll")).toBeNull();
  await draw("speaker", 1, "/garden?topic=history");
  expect(host.querySelector("iframe")).toBe(frame);
  const back = () => host.querySelector('a.dr-garden-return[href="/garden"]');
  expect(back()?.querySelector("svg use")?.getAttribute("href")).toBe("#p-garden");
  expect(host.querySelectorAll("a")).toHaveLength(1);
  await draw("speaker", 1, "/garden/studio");
  expect(back()).toBeNull();
  await draw("speaker", 1, "/gardeners");
  expect(back()).toBeNull();
  await draw("speaker", 1);
  expect(back()).toBeNull();
  expect(host.querySelector("iframe")).toBe(frame);
  await draw("speaker/notes/index.html", 1);
  expect(host.querySelector("iframe")?.getAttribute("src")).toBe("/site/notes/index.html");
  await draw("native", 1);
  expect(host.querySelector(".dr-article")).not.toBeNull();
  expect(host.querySelector(".dr-credits, .dr-corner")).toBeNull();
  await draw("hidden", 2);
  expect(host.querySelector(".dr-article, .dr-credits")).toBeNull();
  expect(credits).not.toHaveBeenCalled();
  act(() => reactRoot.unmount());
});

test("garden face reads the canonical site origin dynamically from sibian:site", async () => {
  localStorage.removeItem("sibian:site");
  const { model } = modelOf();
  const { frame } = await up(model);
  localStorage.setItem("sibian:site", JSON.stringify({ at: location.origin, canonical: "https://zuchiangmai.com", aliases: [] }));
  frame.open("garden", "edit");
  await vi.waitFor(() => expect(frame.box.querySelector(".dr-bar-pub")).not.toBeNull(), { timeout: 5000 });
  const pubBtn = frame.box.querySelector<HTMLButtonElement>(".dr-bar-pub");
  expect(pubBtn).not.toBeNull();
  await act(async () => pubBtn?.click());
  await vi.waitFor(() => expect(document.body.querySelector(".dr-url-text")).not.toBeNull(), { timeout: 5000 });
  expect(document.body.querySelector(".dr-url-text")?.textContent).toBe("zuchiangmai.com/@ada");
  expect(document.body.querySelector('a[aria-label="打开页面"]')?.getAttribute("href")).toBe("https://zuchiangmai.com/@ada");
  localStorage.removeItem("sibian:site");
});

test("the owner header returns to the same author's root and attendance stays in a trusted sheet", async () => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const owner = "did:web:author.example";
  const open = async () => ({ owner, site: null, upload: { src: "/site/", name: "A Reader" } });
  const go = vi.fn();
  const renderSlot = vi.fn((_: string, props: { event: string; here: string }) => <div data-attending>{props.event}</div>);
  const unsubscribe = vi.fn();
  const watch: WatchPortfolio = (who, send) => {
    expect(who).toBe(owner);
    send(
      { events: [], articles: [] },
      { attend: (id) => (id === "event/today" ? "trusted~today" : undefined), read: async () => undefined },
    );
    return unsubscribe;
  };
  await act(async () =>
    root.render(
      <ReadPage
        sub="author/journal/"
        open={open}
        t={(s) => s}
        go={go}
        useFile={() => undefined}
        renderSlot={renderSlot}
        watchPortfolio={watch}
        canAttend={() => true}
      />,
    ),
  );
  const frame = host.querySelector("iframe");
  if (!frame) throw new Error("Missing personal page");
  let client: MessagePort | undefined;
  Object.defineProperty(frame, "contentWindow", {
    configurable: true,
    value: {
      postMessage(_type: string, _origin: string, ports: MessagePort[]) {
        client = ports[0];
      },
    },
  });
  await act(async () => {
    frame.dispatchEvent(new Event("load"));
  });
  if (!client) throw new Error("Missing portfolio channel");
  const done = new Promise<void>((resolve) => {
    if (client) client.onmessage = () => resolve();
  });
  client.postMessage("subscribe");
  await done;
  client.postMessage({ type: "attend", ref: "other" });
  client.postMessage({ type: "home", target: "/outside" });
  await vi.waitFor(() => expect(go).toHaveBeenCalledWith("/@author"));
  expect(renderSlot).not.toHaveBeenCalled();
  await act(async () => {
    client?.postMessage({ type: "attend", ref: "event/today", here: "/outside" });
    await new Promise<void>((resolve) => {
      if (client) client.onmessage = () => resolve();
      client?.postMessage({ type: "read", ref: "probe", id: 1 });
    });
  });
  expect(renderSlot).toHaveBeenCalledWith("garden.attend", { event: "trusted~today", here: "/@author/journal/" });
  expect(document.querySelector("[data-attending]")?.textContent).toBe("trusted~today");
  expect(host.querySelector("iframe")).toBe(frame);
  await act(async () => root.unmount());
  expect(unsubscribe).toHaveBeenCalledOnce();
  client.close();
  host.remove();
});

test("the hall sends only the display language to its thumbnail", () => {
  const home = "/.well-known/pol-garden/site/test/";
  for (const [locale, tag] of [
    ["en-GB", "en"],
    ["zh-Hant", "zh"],
    ["th-TH", "th"],
    ["fr", "en"],
    ["", "en"],
  ] as const) {
    expect(previewSource(home, locale)).toBe(`${home}?garden-lang=${tag}`);
  }
});

test("returning from a creator personal page to /garden unmounts subscribed portfolio frames without crashing root", async () => {
  history.replaceState(null, "", "/");
  const serviceHost = new Context();
  try {
    let activeWatchers = 0;
    serviceHost.provide("files", {
      [appSurface]: ["put", "read", "state", "watch"],
      put: async () => ({ cid: data.PHOTO, size: 0, type: "image/png", ref: null }),
      read: async () => undefined,
      state: async () => "absent",
      watch: () =>
        serviceHost.effect(() => {
          activeWatchers += 1;
          return () => {
            activeWatchers -= 1;
          };
        }, "test.files.watch"),
    });
    const emptyFolded = {
      resolve: () => ({
        people: [],
        profile: () => [],
        source: () => undefined,
        read: () => undefined,
        eventArticles: () => [],
        subject: (did: string) => did,
      }),
      publicIndex: () => ({
        people: [],
        profile: () => [],
        source: () => undefined,
        read: () => undefined,
        eventArticles: () => [],
        subject: (did: string) => did,
      }),
    };
    const statusSource = cell({ ready: true });
    const foldedSource = cell(emptyFolded);
    serviceHost.provide("projections", {
      [appSurface]: ["register"],
      register: () => ({
        getSnapshot: () => foldedSource.getSnapshot(),
        subscribe: (fn: () => void) => foldedSource.subscribe(fn),
        status: { getSnapshot: () => statusSource.getSnapshot(), subscribe: (fn: () => void) => statusSource.subscribe(fn) },
        settled: async () => foldedSource.getSnapshot(),
        dispose: serviceHost.effect(() => () => {}, "test.projections.register"),
      }),
    });
    const citySource = cell({ did: data.CITY, residents: new Set([data.ME]), holders: {} });
    serviceHost.provide("city", {
      [appSurface]: ["now", "refresh", "settled", "source"],
      now: () => citySource.getSnapshot(),
      refresh: async () => citySource.getSnapshot(),
      settled: async () => citySource.getSnapshot(),
      source: { getSnapshot: () => citySource.getSnapshot(), subscribe: (fn: () => void) => citySource.subscribe(fn) },
    });
    serviceHost.provide("clock", {
      [appSurface]: ["now", "zone", "pause", "day"],
      now: () => data.AT,
      zone: () => "UTC",
      pause: async () => {},
      day: { getSnapshot: () => "2026-12-14", subscribe: () => () => {} },
    });

    let liveWatch: WatchPortfolio | undefined;
    await serviceHost.use({
      name: "live-garden-credits",
      inject: ["files", "projections", "city", "clock"],
      apply(inner) {
        const sandboxCtx = facade(inner) as unknown as Ctx;
        const sites = cell({ people: new Map(), names: new Map([[data.ME, "ada"]]), featured: [] } as unknown as GardenSlice);
        liveWatch = gardenCredits(sandboxCtx, data.CITY, sites).watchPortfolio;
      },
    });
    expect(liveWatch).toBeTypeOf("function");

    const { model } = modelOf([{ ...EXHIBIT, kind: "static", site: null, uploadSrc: "/site/" }]);
    const { app, frame } = await up({ ...model, watchPortfolio: liveWatch as WatchPortfolio });
    await app;
    root?.layout.page({ key: "garden", prefixes: ["/garden"], title: () => "Garden", draws: () => [{ key: "garden", sub: "" }] });
    act(() => root?.layout.go("/garden"));
    await vi.waitFor(() => expect(frame.box.querySelector(".gh-card-mine .gh-visit-btn")).not.toBeNull());

    const subscribeAuthorIframe = async (): Promise<MessagePort> => {
      const iframe = await vi.waitFor(() => {
        const el = frame.box.querySelector<HTMLIFrameElement>("iframe.dr-plot-frame");
        if (!el) throw new Error("missing author iframe");
        return el;
      });
      let port: MessagePort | undefined;
      Object.defineProperty(iframe, "contentWindow", {
        configurable: true,
        value: {
          postMessage(_type: string, _origin: string, ports: MessagePort[]) {
            port = ports[0];
          },
        },
      });
      await act(async () => {
        iframe.dispatchEvent(new Event("load"));
      });
      if (!port) throw new Error("missing portfolio port");
      const ready = new Promise<void>((resolveReady) => {
        if (port) port.onmessage = () => resolveReady();
      });
      port.postMessage("subscribe");
      await ready;
      return port;
    };

    await act(async () => (frame.box.querySelector(".gh-card-mine .gh-visit-btn") as HTMLElement).click());
    const firstPort = await subscribeAuthorIframe();
    expect(activeWatchers).toBe(1);

    const returnBtn = frame.box.querySelector<HTMLAnchorElement>('a.dr-garden-return[href="/garden"]');
    expect(returnBtn).not.toBeNull();
    await act(async () => returnBtn?.click());
    await vi.waitFor(() => expect(location.pathname).toBe("/garden"));
    expect(frame.box.querySelector("[data-slot-error]")).toBeNull();
    expect(frame.box.querySelector(".gh-shell")).not.toBeNull();
    expect(activeWatchers).toBe(0);
    firstPort.close();

    await act(async () => (frame.box.querySelector(".gh-card-mine .gh-visit-btn") as HTMLElement).click());
    const secondPort = await subscribeAuthorIframe();
    expect(activeWatchers).toBe(1);

    await act(async () => {
      history.replaceState({ y: 0 }, "", "/garden");
      window.dispatchEvent(new PopStateEvent("popstate", { state: { y: 0 } }));
    });
    await vi.waitFor(() => expect(location.pathname).toBe("/garden"));
    expect(frame.box.querySelector("[data-slot-error]")).toBeNull();
    expect(frame.box.querySelector(".gh-shell")).not.toBeNull();
    expect(activeWatchers).toBe(0);
    secondPort.close();
  } finally {
    await serviceHost.fiber.dispose();
  }
});

test("Credits distinguishes Recap vs Article and renders Speaker, Editor and Author roles without Write-up", async () => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const reactRoot = createRoot(host);
  const owner = "did:web:alice.example";
  const credits = vi.fn(async () => ({
    owner,
    handle: "alice",
    items: [
      {
        id: "zu://did:web:alice.example/arc/article/essay",
        name: "Civic Epistemology",
        type: "CreativeWork" as const,
        kind: "article" as const,
        workKind: "article" as const,
        role: "creator" as const,
        at: 300,
        href: "/archive/item/essay?article=en",
        lang: "en",
        creator: [{ did: owner, name: "Alice", roleName: "Author" }],
      },
      {
        id: "zu://did:web:desk.example/arc/article/talk-recap",
        name: "Sleep Roundtable Recap",
        type: "CreativeWork" as const,
        kind: "article" as const,
        workKind: "recap" as const,
        role: "creator" as const,
        at: 200,
        href: "/archive/item/talk-recap?article=zh-Hans",
        lang: "zh-Hans",
        creator: [
          { did: owner, name: "Alice", roleName: "Speaker" },
          { did: "did:web:bob.example", name: "Bob", roleName: "Editor" },
        ],
      },
      {
        id: "zu://did:web:desk.example/arc/article/edited-by-alice",
        name: "Protocol Panel Notes",
        type: "CreativeWork" as const,
        kind: "article" as const,
        workKind: "recap" as const,
        role: "creator" as const,
        at: 100,
        href: "/archive/item/panel?article=en",
        lang: "en",
        creator: [{ did: owner, name: "Alice", roleName: "Compiler" }],
      },
    ],
    nextCursor: null,
  }));
  const open = vi.fn(async (): Promise<Opened> => ({ owner, site: null }));
  await act(async () =>
    reactRoot.render(
      <ReadPage
        sub="alice"
        open={open}
        credits={credits}
        useCreditRevision={(select) => select(0)}
        useFile={() => undefined}
        t={(s) => s}
      />,
    ),
  );
  const rows = [...host.querySelectorAll('[aria-label="Works"] li a span')].map((el) => el.textContent);
  expect(rows).toEqual([
    "Civic Epistemology · Article · Author · en",
    "Sleep Roundtable Recap · Recap · Speaker · zh-Hans",
    "Protocol Panel Notes · Recap · Editor · en",
  ]);
  expect(host.textContent).not.toContain("Write-up");
  expect(host.textContent).not.toContain("Compiler");
  act(() => reactRoot.unmount());
  host.remove();
});

test("native kind=garden homepage displays up to 3 recent public original Articles with 0 manuscript reads, hides when 0 or conflicting, and restores scroll + focus on Back", async () => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const reactRoot = createRoot(host);
  const owner = "did:web:native-author.example";
  const nativeSite = {
    id: "cid-native-1",
    at: data.AT,
    by: owner,
    name: "Ada",
    root: "home",
    files: {},
    style: { theme: "ink", font: "song", colors: { bg: "#14181c", ink: "#f2f4f3", accent: "#8ec0ff" } },
    pages: {
      home: {
        title: "Ada",
        blocks: [{ id: "b1", type: "paragraph", content: [{ text: "Welcome to my native garden." }] }],
      },
    },
  } as unknown as Published;
  const fourItems = [1, 2, 3, 4].map((n) => ({
    workRef: `work:native-${n}`,
    articleSlug: `native-essay-${n}-code${n}`,
    title: `Native Essay ${n}`,
    about: `About essay ${n}`,
    publishedAt: Date.UTC(2026, 5, 10 - n),
    updatedAt: Date.UTC(2026, 5, 10 - n),
    defaultLang: "en",
    languages: ["en"],
    primaryPath: `/@ada/articles/native-essay-${n}-code${n}`,
    archivePath: `/archive/b/native-essay-${n}-code${n}`,
    onPersonalSite: true,
    authors: [{ name: "Ada", handle: "ada" }],
  }));
  const readPublicationArticle = vi.fn();
  const go = vi.fn();

  await act(async () =>
    reactRoot.render(
      <ReadPage
        sub="ada"
        open={async () => ({ owner, site: nativeSite })}
        readPublicationDirectory={async () => ({ owner, handle: "ada", items: [] })}
        readPublicationArticle={readPublicationArticle}
        go={go}
        useFile={() => undefined}
        t={(s) => s}
      />,
    ),
  );
  await vi.waitFor(() => expect(host.textContent).toContain("Welcome to my native garden."));
  expect(host.querySelector("[data-native-home-articles]")).toBeNull();
  expect(readPublicationArticle).not.toHaveBeenCalled();

  const conflictSite: Published = {
    ...nativeSite,
    pages: {
      ...nativeSite.pages,
      p2: {
        title: "Articles",
        slug: "articles",
        blocks: [{ id: "b2", type: "paragraph", content: [{ text: "Custom native page." }] }],
      } as Published["pages"][string],
    },
  };
  await act(async () =>
    reactRoot.render(
      <ReadPage
        sub="ada"
        open={async () => ({ owner, site: conflictSite })}
        readPublicationDirectory={async () => ({ owner, handle: "ada", items: fourItems })}
        readPublicationArticle={readPublicationArticle}
        go={go}
        useFile={() => undefined}
        t={(s) => s}
      />,
    ),
  );
  await new Promise((r) => setTimeout(r, 20));
  expect(host.querySelector("[data-native-home-articles]")).toBeNull();

  await act(async () =>
    reactRoot.render(
      <ReadPage
        sub="ada"
        open={async () => ({ owner, site: nativeSite })}
        readPublicationDirectory={async () => ({ owner, handle: "ada", items: fourItems })}
        readPublicationArticle={readPublicationArticle}
        go={go}
        useFile={() => undefined}
        t={(s) => s}
      />,
    ),
  );
  await vi.waitFor(() => expect(host.querySelector("[data-native-home-articles]")).not.toBeNull());
  expect(readPublicationArticle).not.toHaveBeenCalled();

  const articleLinks = [...host.querySelectorAll<HTMLAnchorElement>("[data-native-home-articles] a[data-native-article-link]")];
  expect(articleLinks).toHaveLength(3);
  expect(articleLinks.map((a) => a.getAttribute("href"))).toEqual([
    "/@ada/articles/native-essay-1-code1",
    "/@ada/articles/native-essay-2-code2",
    "/@ada/articles/native-essay-3-code3",
  ]);
  expect(host.querySelector<HTMLAnchorElement>('[data-native-home-articles] a[href="/@ada/articles"]')?.textContent).toBe("All articles");
  expect(host.querySelector<HTMLAnchorElement>('[data-native-home-articles] a[href="/@ada/feed.xml"]')?.textContent).toBe("Subscribe");

  const pageEl = host.querySelector<HTMLElement>(".dr-read-page");
  if (!pageEl || !articleLinks[1]) throw new Error("Missing native read page or second article link");
  pageEl.scrollTop = 275;
  act(() => {
    pageEl.dispatchEvent(new Event("scroll"));
    articleLinks[1]?.focus();
    articleLinks[1]?.click();
  });
  expect(go).toHaveBeenCalledWith("/@ada/articles/native-essay-2-code2");

  await act(async () => reactRoot.unmount());

  const hostBack = document.createElement("div");
  document.body.appendChild(hostBack);
  const rootBack = createRoot(hostBack);
  await act(async () =>
    rootBack.render(
      <ReadPage
        sub="ada"
        open={async () => ({ owner, site: nativeSite })}
        readPublicationDirectory={async () => ({ owner, handle: "ada", items: fourItems })}
        readPublicationArticle={readPublicationArticle}
        go={go}
        useFile={() => undefined}
        t={(s) => s}
      />,
    ),
  );
  await vi.waitFor(() => expect(hostBack.querySelector("[data-native-home-articles]")).not.toBeNull());
  await vi.waitFor(() => {
    expect(hostBack.querySelector<HTMLElement>(".dr-read-page")?.scrollTop).toBe(275);
    expect(document.activeElement?.getAttribute("href")).toBe("/@ada/articles/native-essay-2-code2");
  });

  await act(async () => rootBack.unmount());
  hostBack.remove();
  host.remove();
});

test("Studio surfaces opt-in upgrade preview for custom-unconnected HTML without forced rewrites and warns on /articles* conflicts", async () => {
  const { model, studios } = modelOf([EXHIBIT]);
  const { app, frame } = await up(model);

  const customHtml = "<!doctype html><html><head><title>Custom</title></head><body><main><h1>Handcrafted</h1></main></body></html>";
  const baseStudio = studios.getSnapshot();
  studios.set({
    ...baseStudio,
    externalHtml: customHtml,
    rev: baseStudio.rev + 1,
  });

  frame.open("garden", "upload");
  const previewBtn = await vi.waitFor(() => {
    const el = frame.box.querySelector<HTMLButtonElement>("[data-studio-upgrade-preview]");
    expect(el).not.toBeNull();
    return el;
  });
  expect(studios.getSnapshot().externalHtml).toBe(customHtml);

  await act(async () => previewBtn?.click());
  expect(studios.getSnapshot().externalHtml).toBe(customHtml);
  const cancelBtn = frame.box.querySelector<HTMLButtonElement>("[data-studio-upgrade-cancel]");
  const applyBtn = frame.box.querySelector<HTMLButtonElement>("[data-studio-upgrade-apply]");
  expect(cancelBtn).not.toBeNull();
  expect(applyBtn).not.toBeNull();

  await act(async () => cancelBtn?.click());
  expect(studios.getSnapshot().externalHtml).toBe(customHtml);

  await act(async () => frame.box.querySelector<HTMLButtonElement>("[data-studio-upgrade-preview]")?.click());
  await act(async () => frame.box.querySelector<HTMLButtonElement>("[data-studio-upgrade-apply]")?.click());
  await vi.waitFor(() => expect(studios.getSnapshot().externalHtml).toContain('data-garden-portfolio="articles"'));

  act(() => {
    studios.set({
      ...baseStudio,
      rev: studios.getSnapshot().rev + 1,
      articles: [
        {
          id: "conflict-art",
          slug: "articles",
          date: "2026-12-01",
          title: "Articles",
          summary: "",
          html: "<p>Static articles</p>",
          enabled: true,
        },
      ],
    });
  });
  await vi.waitFor(() => {
    const notice = frame.box.querySelector("[data-studio-publication-conflict]");
    expect(notice?.textContent).toContain("/articles/index.html");
  });

  await app.dispose();
});
