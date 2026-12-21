import { cell, derive, refusal, type Source } from "@pol/app-kit";
import { qr as qrSvg } from "@pol/qr";
import { bindUnwrappedCommands, sayError, sentence } from "@pol/ui/helpers";
import type {} from "@pol/ui-layout";
import type { DeskWidget } from "@pol/ui-widgets/model";
import type { Context } from "cordis";
import type { Draft, FileRef, SiteFile, StudioDraft } from "../model.ts";
import { GardenCard, type GardenCardFace, GardenFacesCard, pageOptions } from "./card.tsx";
import { dataUrlBytes, importHtml } from "./lib/file.ts";
import { detectPortraitFocal } from "./lib/focal.ts";
import { shrink } from "./lib/image.ts";
import { fillAssets, fromPersonOs, readTar } from "./lib/import.ts";
import { extractPdfTextLocal } from "./lib/pdf-extract.ts";
import { strip } from "./lib/strip.ts";
import { buildStaticPreview, guessMime, readZip } from "./lib/zip.ts";
import { GardenPage } from "./page.tsx";
import { GardenFacesQuick, GardenPagesQuick } from "./quick.tsx";
import { AssistantPreview, type ReadFace, ReadPage } from "./read.tsx";
import { type GardenFace, gardenUiStore, type Imported, type SvgNode } from "./store.ts";
import { type WhoGardenFace, WhoGardenHosted, WhoGardenPage } from "./who.tsx";

export const inject = ["slots", "model.garden"];

declare module "@deepseek-ai/dsh-client-ui-slots" {
  interface SlotMap {
    "passport.garden": { kind: "list"; scope: "root"; owner: { readonly sub: string } };
  }
}

const BIG = { max: 2000, bytes: 800000 };
const MIMES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif", "video/mp4", "video/webm"]);
const FILE_MAX = 50 * 1048576;

function minute(ctx: Context): Source<number> {
  const now = cell(Date.now());
  ctx.effect(() => {
    const timer = setInterval(() => now.set(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, "garden.minute");
  return now;
}

function publicOrigin(): string {
  const here = typeof location === "undefined" ? "" : location.origin;
  try {
    const v = JSON.parse(localStorage.getItem("sibian:site") || "null") as { at?: unknown; canonical?: unknown } | null;
    if (v && v.at === here && typeof v.canonical === "string" && /^https?:\/\/[^/?#\s]+$/.test(v.canonical)) return v.canonical;
  } catch {}
  return here;
}

const hostOf = (origin: string): string => {
  try {
    return new URL(origin).host;
  } catch {
    return "";
  }
};

function svgOf(markup: string): SvgNode | null {
  const root = new DOMParser().parseFromString(markup, "image/svg+xml").documentElement;
  if (root.nodeName !== "svg") return null;
  const walk = (el: Element): SvgNode => ({
    tag: el.nodeName,
    attrs: Object.fromEntries([...el.attributes].map((a) => [a.name, a.value])),
    kids: [...el.children].map(walk),
  });
  return walk(root);
}

const pick = (accept: string, multiple: boolean, folder = false): Promise<File[]> =>
  new Promise((done) => {
    const input = Object.assign(document.createElement("input"), { type: "file", accept, multiple });
    if (folder) input.webkitdirectory = true;
    input.onchange = () => done([...(input.files ?? [])]);
    input.addEventListener("cancel", () => done([]));
    input.click();
  });

const dataUrl = (blob: Blob): Promise<string> =>
  new Promise((ok, no) => {
    const fr = new FileReader();
    fr.onload = () => ok(String(fr.result));
    fr.onerror = () => no(fr.error);
    fr.readAsDataURL(blob);
  });

async function copyPlain(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch {}
  const ta = Object.assign(document.createElement("textarea"), { value: text, readOnly: true });
  ta.setAttribute("aria-hidden", "true");
  ta.style.cssText = "position:fixed;inset:0 auto auto 0;width:1px;height:1px;opacity:0;font-size:16px";
  const was = document.activeElement;
  document.body.append(ta);
  let ok = false;
  try {
    ta.select();
    ta.setSelectionRange(0, text.length);
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  ta.remove();
  if (was instanceof HTMLElement) was.focus({ preventScroll: true });
  if (!ok) throw new Error("Couldn’t copy.");
}

async function siteFiles(list: readonly File[]): Promise<SiteFile[]> {
  const only = list[0];
  if (list.length === 1 && only && !only.webkitRelativePath && (/\.zip$/i.test(only.name) || only.type === "application/zip")) {
    return readZip(new Uint8Array(await only.arrayBuffer()));
  }
  const out: SiteFile[] = [];
  for (const f of list) {
    const rel = (f.webkitRelativePath || f.name)
      .split("/")
      .slice(f.webkitRelativePath ? 1 : 0)
      .join("/");
    if (!rel || rel.split("/").some((part) => part.startsWith("."))) continue;
    const path = `/${rel}`;
    out.push({ path, bytes: new Uint8Array(await f.arrayBuffer()), type: guessMime(path, f.type) });
  }
  const first = out[0];
  if (list.length === 1 && only && !only.webkitRelativePath && /\.html?$/i.test(only.name) && first) {
    out[0] = { ...first, path: "/index.html", type: "text/html; charset=utf-8" };
  }
  return out;
}

const throwLocalized = (err: unknown): never => {
  throw sayError("garden", err);
};

export function apply(ctx: Context): void {
  const model = ctx["model.garden"];
  const cmds = bindUnwrappedCommands(model.commands, "garden");
  const draftNow = (): Draft => model.sources.draft.getSnapshot();
  const studioNow = (): StudioDraft => model.sources.studio.getSnapshot();

  const keepFile = async (file: File): Promise<string> => {
    if (file.size > FILE_MAX) {
      return throwLocalized(
        refusal("“{name}” is too large. Each file can be up to {mb} MB.", { name: file.name, mb: Math.floor(FILE_MAX / 1048576) }),
      );
    }
    const bytes = MIMES.has(file.type) ? strip(new Uint8Array(await file.arrayBuffer()), file.type) : null;
    if (!bytes) return throwLocalized(refusal("This kind of file isn’t supported."));
    return (await cmds.keepFile({ bytes, mime: file.type })).cid;
  };

  const keyboard = cell(0);
  ctx.effect(() => {
    const vv = globalThis.visualViewport;
    if (!vv) return () => {};
    const fit = (): void => keyboard.set(Math.max(0, window.innerHeight - vv.height - vv.offsetTop));
    fit();
    vv.addEventListener("resize", fit);
    vv.addEventListener("scroll", fit);
    return () => {
      vv.removeEventListener("resize", fit);
      vv.removeEventListener("scroll", fit);
    };
  }, "garden.keyboard");

  const previewListeners = new Set<Parameters<GardenFace["onPreviewMessage"]>[0]>();
  ctx.effect(() => {
    const onMsg = (event: MessageEvent): void => {
      const d = event.data;
      if (d !== null && typeof d === "object" && !Array.isArray(d)) {
        for (const fn of previewListeners) fn(d, event.source);
      }
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, "garden.preview-messages");

  const staticPreview = async (
    input: readonly SiteFile[] | Readonly<Record<string, FileRef>>,
  ): Promise<{ readonly document: string; close(): void }> => {
    try {
      if (Array.isArray(input)) {
        return buildStaticPreview(input);
      }
      const entries = Object.entries(input as Readonly<Record<string, FileRef>>);
      const list: SiteFile[] = [];
      for (const [path, ref] of entries) {
        const res = await model.commands.readFile.run({ cid: ref.hash });
        if (res.ok) list.push({ path, bytes: res.data.bytes, type: ref.mime });
      }
      if (entries.length > 0 && list.length === 0) throw new Error("Couldn’t read the preview files.");
      return buildStaticPreview(list);
    } catch (err) {
      return throwLocalized(err);
    }
  };

  const face: GardenFace = {
    watchPortfolio: model.watchPortfolio,
    hooks: { draft: model.sources.draft, studio: model.sources.studio, garden: model.sources.garden, keyboard },
    change: (fn, key) => model.change(fn, key).catch(throwLocalized),
    setHere: (fn) => model.setHere(fn).catch(throwLocalized),
    undo: (onWhere) => model.undo(onWhere).catch(throwLocalized),
    redo: (onWhere) => model.redo(onWhere).catch(throwLocalized),
    swapIn: (next) => model.swapIn(next).catch(throwLocalized),
    clearDraft: () => model.clearDraft().catch(throwLocalized),
    restoreVersion: (id) => model.useVersion(id).catch(throwLocalized),
    takeTheirs: () => model.takeTheirs().catch(throwLocalized),
    templateWords: (words) => model.templateWords(words).catch(throwLocalized),
    setPref: (key, value) => model.setPref(key, value).catch(throwLocalized),
    openStudio: () => model.openStudio().catch(throwLocalized),
    changeStudio: (fn, key) => model.changeStudio(fn, key).catch(throwLocalized),
    studioUndo: () => model.studioUndo().catch(throwLocalized),
    studioRedo: () => model.studioRedo().catch(throwLocalized),
    generateStudioSite: async (input) => void (await cmds.generateStudio(input)),
    setStudioLinks: async (links) => void (await cmds.setStudioLinks({ links })),
    publishStudioSite: async () => {
      const res = await cmds.publish({ mode: "studio" });
      return { status: res.status, ...(res.reason !== undefined ? { reason: res.reason } : {}) };
    },
    importStudioFiles: async (files) => void (await cmds.import({ format: "studio", files })),
    keepStudioMedia: async (bytes, mime) => {
      const stored = await cmds.keepFile({ bytes, mime, studio: true });
      return { path: stored.path ?? `/media/${stored.cid}`, cid: stored.cid, size: stored.size };
    },
    setFeatured: async (handles) => void (await cmds.setFeatured({ handles })),
    loadTapeQuotes: async (itemId) => (await cmds.loadTapeQuotes({ itemId })).quotes,
    publishArticle: (input) => cmds.publishArticle(input).catch(throwLocalized),
    unpublishArticle: (work) => cmds.unpublishArticle({ work }).catch(throwLocalized),
    republishArticle: (work) => cmds.republishArticle({ work }).catch(throwLocalized),
    loadArticleEdition: (work, lang) =>
      cmds.loadArticleEdition({ work, ...(lang !== undefined ? { lang } : {}) }).catch(throwLocalized),
    publish: async () => {
      const res = await cmds.publish({ mode: "garden" });
      return { status: res.status, ...(res.reason !== undefined ? { reason: res.reason } : {}) };
    },
    send: () => model.send().catch(throwLocalized),
    unpublish: async (plot) => (await cmds.unpublish(plot !== undefined ? { plot } : {})).unpublished,
    reshow: async (id) => void (await cmds.reshow({ id })),
    showForm: async (kind) => void (await cmds.reshow({ kind })),
    takeName: async (name) => void (await cmds.takeName({ name })),
    resolve: (name) => cmds.resolve({ name }),
    fillCard: async (id, url, again) => void (await cmds.fillCard({ id, url, ...(again !== undefined ? { again } : {}) })),
    imageFrom: (url) => model.imageFrom(url).catch(throwLocalized),
    uploadSite: async (files, plot) => void (await cmds.import({ format: "static", files, ...(plot !== undefined ? { plot } : {}) })),
    draftNow,
    studioNow,
    gardenNow: () => model.sources.garden.getSnapshot(),

    pick: (accept, multiple) => pick(accept, multiple),
    pickFolder: () => pick("", true, true),
    shrink: (file) => shrink(file, BIG, "Can’t read this image.").catch(throwLocalized),
    keepFile,
    async keepStudioImage(file) {
      if (file.size > FILE_MAX) {
        return throwLocalized(
          refusal("“{name}” is too large. Each file can be up to {mb} MB.", { name: file.name, mb: Math.floor(FILE_MAX / 1048576) }),
        );
      }
      if (!file.type.startsWith("image/") || !MIMES.has(file.type)) {
        return throwLocalized(refusal("This kind of file isn’t supported."));
      }
      const focal = await detectPortraitFocal(file);
      let outBytes: Uint8Array | null = null;
      let outMime = file.type;
      if (file.size > 900_000 && file.type !== "image/gif") {
        const shrunk = await shrink(file, BIG, "Can’t read this image.").catch(throwLocalized);
        const decoded = dataUrlBytes(shrunk.src);
        if (decoded) {
          outBytes = decoded.bytes;
          outMime = decoded.mime;
        }
      }
      if (!outBytes) {
        outBytes = strip(new Uint8Array(await file.arrayBuffer()), file.type);
      }
      if (!outBytes) return throwLocalized(refusal("This kind of file isn’t supported."));
      const stored = await cmds.keepFile({ bytes: outBytes, mime: outMime, studio: true });
      return { path: stored.path ?? `/media/${stored.cid}`, cid: stored.cid, size: stored.size, mime: outMime, focal };
    },
    async keepOriginal(file, shown) {
      const got = dataUrlBytes(shown.src);
      if (!MIMES.has(file.type) || !file.type.startsWith("image/") || (got && file.size <= got.bytes.length)) return null;
      try {
        return await keepFile(file);
      } catch {
        return null;
      }
    },
    siteFiles: (list) => siteFiles(list).catch(throwLocalized),
    async readImport(file): Promise<Imported> {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const isTar = /\.tar$/i.test(file.name) || new TextDecoder().decode(bytes.subarray(257, 262)) === "ustar";
      const now = { profile: draftNow().profile };
      let next: unknown;
      let skipped: Imported["skipped"] = [];
      let blobs = new Map<string, Blob>();
      try {
        if (isTar) {
          const list = readTar(bytes);
          const json = (name: string): unknown => {
            const f = list.get(name);
            if (!f) throw refusal("This isn’t a person-os export. {file} is missing.", { file: name });
            return JSON.parse(new TextDecoder().decode(f));
          };
          const got = fromPersonOs(json("data/pages.json"));
          const assets = (list.has("data/assets.json") ? json("data/assets.json") : []) as { id: string; mime_type: string }[];
          const mime = new Map(assets.map((a) => [a.id, a.mime_type]));
          const images: Record<string, { src: string; w: number; h: number }> = {};
          for (const id of got.assets) {
            const f = list.get(`assets/${id}`);
            if (f && /^image\//.test(mime.get(id) || "image/")) {
              try {
                images[id] = await shrink(
                  new File([new Uint8Array(f)], id, { type: mime.get(id) || "image/png" }),
                  BIG,
                  "Can’t read this image.",
                );
              } catch {}
            }
          }
          next = fillAssets(got.draft, images);
          skipped = got.skipped;
        } else {
          const got = await importHtml(file, now);
          if ("draft" in got) {
            next = got.draft;
            blobs = got.files;
          } else if (got.problem === "too-new") throw new Error("This file was exported from a newer version of Garden. Update first.");
          else if (got.problem === "broken") throw new Error("Can’t read this file.");
          else {
            let json: unknown = null;
            try {
              json = /\.html?$/i.test(file.name) ? null : JSON.parse(new TextDecoder().decode(bytes));
            } catch {}
            if (!json) throw new Error("This file wasn’t exported from Garden.");
            const pos = fromPersonOs(json);
            next = fillAssets(pos.draft, {});
            skipped = pos.skipped;
          }
        }
      } catch (e) {
        return throwLocalized(e);
      }
      const srcs = new Map<string, string>();
      for (const [hash, blob] of blobs) if (blob.type.startsWith("image/")) srcs.set(hash, await dataUrl(blob));
      type P = Record<string, unknown> | undefined;
      const local = (p: P): P => {
        const media = typeof p?.media === "string" ? p.media : "";
        if (!p || !srcs.has(media)) return p;
        const { src: _s, media: _m, w: _w, h: _h, ...rest } = p;
        return { ...rest, src: srcs.get(media), w: p.w, h: p.h, ...(p.caption !== undefined ? { caption: p.caption } : {}) };
      };
      const d = next as { pages: Record<string, { blocks: { type: string; props?: P }[] }>; style?: { cover?: P } };
      const pages = Object.fromEntries(
        Object.entries(d.pages).map(([id, p]) => [
          id,
          { ...p, blocks: p.blocks.map((b) => (b.type === "image" || b.type === "bookmark" ? { ...b, props: local(b.props) } : b)) },
        ]),
      );
      return { draft: { ...d, pages, style: d.style?.cover ? { ...d.style, cover: local(d.style.cover) } : d.style }, skipped };
    },
    staticPreview,
    detectPortraitFocal: (file) => detectPortraitFocal(file),
    extractPdfText: (file) => extractPdfTextLocal(file).catch(throwLocalized),
    onPreviewMessage(handler) {
      previewListeners.add(handler);
      return () => {
        previewListeners.delete(handler);
      };
    },
    async dataUrl(cid, type) {
      const res = await model.commands.readFile.run({ cid, dataUrl: true, mime: type });
      return res.ok ? (res.data.dataUrl ?? "") : "";
    },

    async copy(text) {
      await copyPlain(text);
    },
    async copyBlocks(text, html) {
      const blob = (type: string, x: string): Blob => new Blob([x], { type });
      try {
        await navigator.clipboard.write([
          new ClipboardItem({ "text/plain": blob("text/plain", text), "text/html": blob("text/html", html) }),
        ]);
      } catch {
        await copyPlain(text);
      }
    },
    download(name, text, type) {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([text], { type }));
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    },
    downloadBytes(name, bytes, type) {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([bytes as BlobPart], { type }));
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    },
    async qr(text) {
      return svgOf(await qrSvg(text));
    },
    canShare: typeof navigator.share === "function",
    async share(url) {
      await navigator.share({ url });
    },
    open(url) {
      window.open(url, "_blank", "noopener");
    },
    openAfter(url, ready) {
      const tab = window.open("about:blank", "_blank");
      if (tab) tab.opener = null;
      void ready().then((ok) => {
        if (ok && tab) tab.location.replace(url);
        else tab?.close();
      });
    },
    get origin() {
      return publicOrigin();
    },
    get host() {
      return hostOf(publicOrigin());
    },
    mac: typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform),
  };

  const store = gardenUiStore();
  ctx.slots.inject("main", () =>
    ctx.slots.register({ name: "main", key: "garden", locale: "garden", store, inject: () => face }, GardenPage),
  );

  const read: ReadFace = {
    canAttend: () => ctx.slots.entriesOfSlot("garden.attend").length > 0,
    watchPortfolio: model.watchPortfolio,
    ...(model.readPublicationDirectory ? { readPublicationDirectory: model.readPublicationDirectory } : {}),
    ...(model.readPublicationArticle ? { readPublicationArticle: model.readPublicationArticle } : {}),
    copyLink: (path) => copyPlain(`${publicOrigin()}${path}`),
    hooks: { garden: model.sources.garden, creditRevision: model.sources.creditRevision },
    credits: (args) => cmds.credits(args),
    open: (name, version) => cmds.open({ name, ...(version !== undefined ? { version } : {}) }),
    versionParam: () => (typeof location === "undefined" ? "" : new URLSearchParams(location.search).get("v") || ""),
    articleParam: () => (typeof location === "undefined" ? "" : new URLSearchParams(location.search).get("article") || ""),
    replace: (address) => ctx.get("layout", false)?.go(address, { replace: true }),
  };
  ctx.slots.inject("demos.garden", () =>
    ctx.slots.register(
      {
        name: "demos.garden",
        key: "garden",
        locale: "garden",
        inject: () => ({ hooks: { garden: model.sources.garden }, watchPortfolio: model.watchPortfolio }),
      },
      AssistantPreview,
    ),
  );
  ctx.slots.inject("garden.reader", () =>
    ctx.slots.register(
      {
        name: "garden.reader",
        id: "garden",
        order: 0,
        locale: "garden",
        children: { "garden.card": { kind: "list", scope: "root" }, "garden.attend": { kind: "list", scope: "root" } },
        inject: () => read,
      },
      ReadPage,
    ),
  );
  ctx.slots.inject("passport.garden", () =>
    ctx.slots.register(
      {
        name: "passport.garden",
        id: "garden",
        order: 0,
        locale: "garden",
        inject: () => ({ ...read, canAttend: () => false }),
      },
      ReadPage,
    ),
  );

  const whoFace: WhoGardenFace = {
    hooks: { garden: model.sources.garden },
    async importSite(seat) {
      const list = await pick(".zip,.html,.htm,application/zip,text/html", false);
      if (list.length === 0) return;
      const files = await siteFiles(list).catch(throwLocalized);
      await cmds.import({ format: "static", seat, files });
    },
    nameCard: async (seat, name) => void (await cmds.setCard({ seat, name })),
  };
  ctx.slots.inject("who.page", () =>
    ctx.slots.register({ name: "who.page", id: "garden", order: 0, locale: "garden", inject: () => whoFace }, WhoGardenPage),
  );
  ctx.slots.inject("who.hosted", () =>
    ctx.slots.register({ name: "who.hosted", id: "garden", order: 0, locale: "garden", inject: () => whoFace }, WhoGardenHosted),
  );

  const cardFace: GardenCardFace = { hooks: { garden: model.sources.garden, now: minute(ctx) } };
  const words = cell(0);
  ctx.on("locale/change", (revision) => words.set(revision));
  const widget: DeskWidget = {
    shape: "large",
    shapes: ["medium"],
    page: "share",
    what: () => sentence("garden", "The pages people in the city updated lately"),
    choose: {
      question: () => sentence("garden", "Whose pages?"),
      options: derive([model.sources.garden, words], (g) => pageOptions(g.exhibits, (s, values) => sentence("garden", s, values))),
    },
  };
  const facesWidget: DeskWidget = {
    shape: "small",
    shapes: ["medium"],
    page: "city",
    what: () => sentence("garden", "Residents who joined or updated their pages lately"),
  };
  ctx.slots.inject("desk.widget", () =>
    ctx.slots.register(
      {
        name: "desk.widget",
        id: "garden/pages",
        label: () => sentence("garden", "Everyone's Pages"),
        order: 10,
        locale: "garden",
        inject: () => ({ ...cardFace, widget }),
      },
      GardenCard,
    ),
  );
  ctx.slots.inject("desk.widget", () =>
    ctx.slots.register(
      {
        name: "desk.widget",
        id: "garden/faces",
        label: () => sentence("garden", "New Faces"),
        order: 20,
        locale: "garden",
        inject: () => ({ ...cardFace, widget: facesWidget }),
      },
      GardenFacesCard,
    ),
  );
  ctx.slots.inject("desk.quick", () =>
    ctx.slots.register({ name: "desk.quick", id: "garden/pages", locale: "garden", inject: () => cardFace }, GardenPagesQuick),
  );
  ctx.slots.inject("desk.quick", () =>
    ctx.slots.register({ name: "desk.quick", id: "garden/faces", locale: "garden", inject: () => cardFace }, GardenFacesQuick),
  );
}
