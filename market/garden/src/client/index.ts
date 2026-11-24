// 花园's interface plugin, as DeepSeek Harness writes one: it injects the slot
// registry and the model the door provides for the app (model.garden), and
// registers three things: 花园's page under its name in `main`; a visitor's
// page at /@name in the place garden's resident page leaves for it
// (garden.reader, packages/garden client/); and the
// guided tour over the page (shell.overlay). What touches the browser is
// here, in `apply`, not in a component (dsh's interface adapter; zumind 0160):
// picking files and folders, making pictures small, taking the metadata out
// of a file kept as it is, reading an imported file, the clipboard, saving a
// file, the system's share sheet, a QR code, the city's public address, a new
// tab, the phone's keyboard. The components are given them as actions.

import { cell, refusal } from "@pol/app-kit";
import type { FileService } from "@pol/device";
import { qr as qrSvg } from "@pol/qr";
import { withSaid } from "@pol/ui/helpers";
import type { Context } from "cordis";
import type { Draft, SiteFile } from "../model.ts";
import type { GardenFace, Imported, SvgNode } from "./face.ts";
import { GardenGuide, type GuideFace } from "./guide.tsx";
import { dataUrlBytes, importHtml } from "./lib/file.ts";
import { shrink } from "./lib/image.ts";
import { fillAssets, fromPersonOs, readTar } from "./lib/import.ts";
import { strip } from "./lib/strip.ts";
import { GardenPage } from "./page.tsx";
import { type ReadFace, ReadPage } from "./read.tsx";

export const inject = ["slots", "model.garden"];

/** The pictures of a page: the long side 2000, about 800 KB (the city's host takes 1 MB at once). */
const BIG = { max: 2000, bytes: 800000 };
/* 认得的文件类型：原图、自己传的视频只收这些 */
const MIMES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif", "video/mp4", "video/webm"]);
const FILE_MAX = 50 * 1048576;
/* what market/garden's files.ts says of an uploaded site (NO_UPLOAD): the city's host does not serve one */
const NO_FILES =
  "uploaded sites are not served yet: the city's host serves a file only by its CID, as bytes of no type, not a site's pages at its paths";

/* 本站的地址：对外的链接、二维码写哪个域名，界面上显示哪个域名。服务器的门口说过正式地址的，这台设备记着一份（V0.2 lib/address.js）；
   没记过就用当前地址 */
function publicOrigin(): string {
  const here = typeof location === "undefined" ? "" : location.origin;
  try {
    const v = JSON.parse(localStorage.getItem("sibian:site") || "null") as { at?: unknown; canonical?: unknown } | null;
    if (v && v.at === here && typeof v.canonical === "string" && /^https?:\/\/[^/?#\s]+$/.test(v.canonical)) return v.canonical;
  } catch {
    /* 读不到就用当前地址 */
  }
  return here;
}
const hostOf = (origin: string): string => {
  try {
    return new URL(origin).host;
  } catch {
    return "";
  }
};

/** An SVG's markup as data React draws (a QR code the library made). */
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

/* 选文件：取消了就什么都不回（慢的相册、要转码的照片不会被当成取消） */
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

/* 一个文件夹（或者一个 HTML）→ 网站里的路径和字节：去掉最外面那一层文件夹 */
async function siteFiles(list: readonly File[]): Promise<SiteFile[]> {
  const out: SiteFile[] = [];
  for (const f of list) {
    const rel = (f.webkitRelativePath || f.name)
      .split("/")
      .slice(f.webkitRelativePath ? 1 : 0)
      .join("/");
    if (!rel || rel.split("/").some((part) => part.startsWith("."))) continue;
    out.push({ path: `/${rel}`, bytes: new Uint8Array(await f.arrayBuffer()), type: f.type || "application/octet-stream" });
  }
  const only = list[0];
  const first = out[0];
  if (list.length === 1 && only && !only.webkitRelativePath && /\.html?$/i.test(only.name) && first)
    out[0] = { ...first, path: "/index.html" };
  return out;
}

export function apply(ctx: Context): void {
  const model = ctx["model.garden"];
  // What an action throws is in source words; it reaches the page in the person's.
  const said = withSaid(
    {
      change: model.change,
      setHere: model.setHere,
      undo: model.undo,
      redo: model.redo,
      swapIn: model.swapIn,
      clearDraft: model.clearDraft,
      useVersion: model.useVersion,
      takeTheirs: model.takeTheirs,
      templateWords: model.templateWords,
      setPref: model.setPref,
      startGuide: model.startGuide,
      publish: model.publish,
      send: model.send,
      unpublish: model.unpublish,
      reshow: model.reshow,
      showForm: model.showForm,
      takeName: model.takeName,
      resolve: model.resolve,
      fillCard: model.fillCard,
      imageFrom: model.imageFrom,
      uploadSite: model.uploadSite,
      keep: model.keep,
      finishGuide: model.finishGuide,
      open: model.open,
      /* What went wrong on this side, said as the model's actions say theirs */
      again: async (err: unknown): Promise<never> => {
        throw err;
      },
    },
    "garden",
  );
  const files = (): FileService | undefined => ctx.get("files", false) as FileService | undefined;
  const draftNow = (): Draft => model.sources.draft.getSnapshot();

  /* 原样留一个文件（原图、自己传的视频）：先去掉元数据（lib/strip.ts），洗不了的类型、坏的文件不留 */
  const keepFile = async (file: File): Promise<string> => {
    if (file.size > FILE_MAX)
      return said.again(refusal("「{name}」过大，单个文件最多 {mb} MB", { name: file.name, mb: Math.floor(FILE_MAX / 1048576) }));
    const bytes = MIMES.has(file.type) ? strip(new Uint8Array(await file.arrayBuffer()), file.type) : null;
    if (!bytes) return said.again(refusal("不支持此类文件"));
    return said.keep(bytes, file.type);
  };

  /* 手机的键盘：可见区域的底边被它顶上去多少，工具条贴着它 */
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

  /* 花园的页面在不在屏幕上：引导只在那时找目标 */
  const page = cell(0);
  const origin = publicOrigin();

  const face: GardenFace = {
    hooks: { draft: model.sources.draft, garden: model.sources.garden, keyboard },
    change: said.change,
    setHere: said.setHere,
    undo: said.undo,
    redo: said.redo,
    swapIn: said.swapIn,
    clearDraft: said.clearDraft,
    restoreVersion: said.useVersion,
    takeTheirs: said.takeTheirs,
    templateWords: said.templateWords,
    setPref: said.setPref,
    startGuide: said.startGuide,
    publish: said.publish,
    send: said.send,
    unpublish: said.unpublish,
    reshow: said.reshow,
    showForm: said.showForm,
    takeName: said.takeName,
    resolve: said.resolve,
    fillCard: said.fillCard,
    imageFrom: said.imageFrom,
    uploadSite: said.uploadSite,
    draftNow,
    gardenNow: () => model.sources.garden.getSnapshot(),

    pick: (accept, multiple) => pick(accept, multiple),
    pickFolder: () => pick("", true, true),
    shrink: (file) => shrink(file, BIG, "无法读取图片").catch((e: unknown) => said.again(e)),
    keepFile,
    /* 放一张图时留原图：认得的类型、比压过的那张大才留；留不下就只用压过的 */
    async keepOriginal(file, shown) {
      const got = dataUrlBytes(shown.src);
      if (!MIMES.has(file.type) || !file.type.startsWith("image/") || (got && file.size <= got.bytes.length)) return null;
      try {
        return await keepFile(file);
      } catch {
        return null;
      }
    },
    siteFiles,
    /* 导入：花园导出的 .html、以前的 JSON 源文件，或者 person-os 的导出（tar，或者它本机存的 JSON） */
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
            if (!f) throw refusal("不是有效的 person-os 导出文件（缺少 {file}）", { file: name });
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
                images[id] = await shrink(new File([new Uint8Array(f)], id, { type: mime.get(id) || "image/png" }), BIG, "无法读取图片");
              } catch {
                /* 读不出来的图就不要了 */
              }
            }
          }
          next = fillAssets(got.draft, images);
          skipped = got.skipped;
        } else {
          const got = await importHtml(file, now);
          if ("draft" in got) {
            next = got.draft;
            blobs = got.files;
          } else if (got.problem === "too-new") throw new Error("此文件由更新版本的花园导出，请先更新");
          else if (got.problem === "broken") throw new Error("无法读取此文件");
          else {
            let json: unknown = null;
            try {
              json = /\.html?$/i.test(file.name) ? null : JSON.parse(new TextDecoder().decode(bytes));
            } catch {
              /* 不是 JSON */
            }
            if (!json) throw new Error("不是花园导出的文件");
            const pos = fromPersonOs(json);
            next = fillAssets(pos.draft, {});
            skipped = pos.skipped;
          }
        }
      } catch (e) {
        return said.again(e);
      }
      /* 文件里带着的图：画在页面上的那几张放回块里（本机的 data: 地址），和刚放进来的图一样，发布时经文件服务留下 */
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
    staticPreview: () => said.again(new Error(NO_FILES)),
    async dataUrl(cid, type) {
      const shown = await files()?.show(cid, type);
      if (!shown) return "";
      try {
        return await dataUrl(await (await fetch(shown.url)).blob());
      } finally {
        shown.release();
      }
    },

    async copy(text) {
      await navigator.clipboard.writeText(text);
    },
    async copyBlocks(text, html) {
      const blob = (type: string, x: string): Blob => new Blob([x], { type });
      try {
        await navigator.clipboard.write([
          new ClipboardItem({ "text/plain": blob("text/plain", text), "text/html": blob("text/html", html) }),
        ]);
      } catch {
        await navigator.clipboard.writeText(text);
      }
    },
    download(name, text, type) {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([text], { type }));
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
      // A tab is kept during the person's click; it goes to the address only once `ready` said yes.
      const tab = window.open("about:blank", "_blank");
      if (tab) tab.opener = null;
      void ready().then((ok) => {
        if (ok && tab) tab.location.replace(url);
        else tab?.close();
      });
    },
    origin,
    host: hostOf(origin),
    mac: typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform),
    arrive() {
      page.set(page.getSnapshot() + 1);
      return () => page.set(page.getSnapshot() - 1);
    },
  };
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "garden", locale: "garden", inject: () => face }, GardenPage));

  // A visitor's page at /@name: the place garden's resident page leaves for whatever app draws residents' pages.
  const read: ReadFace = { open: said.open };
  ctx.slots.inject("garden.reader", () =>
    ctx.slots.register({ name: "garden.reader", id: "garden", order: 0, locale: "os", inject: () => read }, ReadPage),
  );

  // The guided tour lies over the page, and looks for its targets only while 花园's page is on the screen.
  const guide: GuideFace = { hooks: { guide: model.sources.guide, page }, finish: said.finishGuide };
  ctx.slots.inject("shell.overlay", () =>
    ctx.slots.register({ name: "shell.overlay", id: "garden.guide", order: 200, locale: "garden", inject: () => guide }, GardenGuide),
  );
}
