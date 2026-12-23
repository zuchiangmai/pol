// @vitest-environment happy-dom

import { unwrapOutcome } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { guarded } from "@pol/boot/sandbox";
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
import { AssistantPreview, PassportGardenPreview } from "../src/client/read.tsx";
import { SitePage } from "../src/client/site.tsx";
import { gardenCommands } from "../src/commands.ts";
import * as garden from "../src/index.ts";
import type { Draft, Garden, GardenModel, Opened, Published } from "../src/model.ts";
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
    return k.startsWith("shell.") ? [] : [k];
  });

test("the plugin registers main without SPA reader route or forced tour overlay, and cleans up on dispose", async () => {
  const { model } = modelOf();
  const { app, frame } = await up(model);
  expect(keys("main")).toEqual(["garden"]);
  expect(keys("shell.overlay")).not.toContain("garden.guide");

  frame.open("garden", "edit");
  await vi.waitFor(() => expect(frame.box.querySelector(".dr-blocks [data-block]")).not.toBeNull(), { timeout: 5000 });

  await app.dispose();
  await vi.waitFor(() => expect(frame.box.querySelector(".dr-blocks")).toBeNull());
  expect(keys("main")).toEqual([]);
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

test("the passport.garden slot renders a sandboxed preview targeting /@handle and cleans up on dispose", async () => {
  const { model } = modelOf();
  const { app, frame } = await up(model);
  if (!root) throw new Error("Missing host");
  root.slots.register(
    { name: "main", key: "passport", children: { "passport.garden": { kind: "list", scope: "root" } }, inject: () => ({}) },
    ({ renderSlot }: { readonly renderSlot: (name: "passport.garden", owner: { readonly sub: string }) => ReactNode }) =>
      createElement("div", { className: "passport-preview-host" }, renderSlot("passport.garden", { sub: "ada" })),
  );
  await vi.waitFor(() => expect(keys("passport.garden")).toContain("garden"));
  frame.open("passport");
  await vi.waitFor(() => expect(frame.box.querySelector('.passport-preview-host iframe[src="/@ada"]')).not.toBeNull());
  await app.dispose();
  await vi.waitFor(() => expect(keys("passport.garden")).toEqual([]));
});

test("PassportGardenPreview and AssistantPreview isolate untrusted static HTML in allow-scripts iframes", () => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const reactRoot = createRoot(host);

  act(() => {
    reactRoot.render(
      <div>
        <PassportGardenPreview sub="@Ada/notes" />
        <AssistantPreview html="<h1>Draft</h1>" title="Studio Draft" />
      </div>,
    );
  });

  const passportFrame = host.querySelector<HTMLIFrameElement>("iframe.dr-plot-frame");
  expect(passportFrame?.getAttribute("src")).toBe("/@ada");
  expect(passportFrame?.getAttribute("sandbox")).toBe(
    "allow-scripts allow-popups allow-popups-to-escape-sandbox allow-top-navigation-by-user-activation",
  );

  const assistantFrame = host.querySelector<HTMLIFrameElement>("iframe.dm-garden-frame");
  expect(assistantFrame?.getAttribute("srcdoc")).toBe("<h1>Draft</h1>");
  expect(assistantFrame?.getAttribute("sandbox")).toBe("allow-scripts");

  act(() => reactRoot.unmount());
  host.remove();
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
  device.dispose();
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
  host.remove();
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

test("the hall sends only the display language to its thumbnail", () => {
  const home = "/.well-known/pol-garden/site/test/";
  for (const [loc, tag] of [
    ["en-GB", "en"],
    ["zh-Hant", "zh"],
    ["th-TH", "th"],
    ["fr", "en"],
    ["", "en"],
  ] as const) {
    expect(previewSource(home, loc)).toBe(`${home}?garden-lang=${tag}`);
  }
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
