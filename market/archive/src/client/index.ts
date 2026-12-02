import { backTo, cell } from "@pol/app-kit";
import { shortName } from "@pol/contract/names";
import type { FileService } from "@pol/device";
import { lang } from "@pol/locale/words";
import type { NameService } from "@pol/names";
import { withSaid } from "@pol/ui/helpers";
import type {} from "@pol/ui-layout";
import type { Context } from "cordis";
import type { ArcNewItem, ArcSharer } from "../model.ts";
import type { ArchiveFace, DropHeard, Names } from "./face.ts";
import { readAudio } from "./lib/audio.ts";
import { openDeck } from "./lib/deck.ts";
import { bytesOf, shrink } from "./lib/image.ts";
import { ATTACH_MAX, type Card, type IntakeItem, mediaOf, videoType } from "./lib/intake.ts";
import { linkParts } from "./lib/link.ts";
import { askTidy, type TidyResult } from "./lib/tidy.ts";
import { readVideo } from "./lib/video.ts";
import { ArchiveRecap, ArchiveStrip, type MaterialsFace } from "./materials.tsx";
import { ArchivePage } from "./page.tsx";
import { archiveStore } from "./store.ts";

export const inject = ["slots", "model.archive"];

const PDF = "application/pdf";
const PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
const docType = (file: File): string =>
  file.type === PDF || /\.pdf$/i.test(file.name) ? PDF : file.type === PPTX || /\.pptx$/i.test(file.name) ? PPTX : "";

const OPEN = '[role="dialog"], [role="alertdialog"], dialog[open]';
const FIELD = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';
const carries = (dt: DataTransfer | null): boolean =>
  !!dt && Array.from(dt.types).some((x) => x === "Files" || x === "text/uri-list" || x === "text/plain");

async function copyText(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {}
  }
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
  return ok;
}

function drops(heard: DropHeard): () => void {
  let inner = false;
  let depth = 0;
  let shown = false;
  const show = (on: boolean): void => {
    if (on === shown) return;
    shown = on;
    heard.over(on);
  };
  const takes = (): boolean => heard.want() && !document.querySelector(OPEN);
  const start = (): void => {
    inner = true;
  };
  const end = (): void => {
    inner = false;
    depth = 0;
    show(false);
  };
  const enter = (e: DragEvent): void => {
    if (!inner && carries(e.dataTransfer)) depth++;
  };
  const leave = (e: DragEvent): void => {
    if (inner || !carries(e.dataTransfer)) return;
    depth = Math.max(0, depth - 1);
    if (!depth) show(false);
  };
  const over = (e: DragEvent): void => {
    if (inner || !carries(e.dataTransfer) || !takes()) {
      show(false);
      return;
    }
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    show(true);
  };
  const drop = (e: DragEvent): void => {
    depth = 0;
    show(false);
    const dt = e.dataTransfer;
    if (inner || e.defaultPrevented || !dt || !carries(dt) || !takes()) return;
    e.preventDefault();
    const files = Array.from(dt.files);
    const text = files.length ? "" : dt.getData("text/uri-list") || dt.getData("text/plain");
    if (files.length || text.trim()) heard.take({ files, text });
  };
  const paste = (e: ClipboardEvent): void => {
    const cd = e.clipboardData;
    if (e.defaultPrevented || !cd || !takes()) return;
    const at = e.target instanceof Element ? e.target : document.activeElement;
    if (at?.closest(FIELD)) return;
    const files = Array.from(cd.files);
    const text = files.length ? "" : cd.getData("text/plain");
    if (!files.length && !text.trim()) return;
    e.preventDefault();
    heard.take({ files, text });
  };
  document.addEventListener("dragstart", start);
  document.addEventListener("dragend", end);
  document.addEventListener("dragenter", enter);
  document.addEventListener("dragleave", leave);
  document.addEventListener("dragover", over);
  document.addEventListener("drop", drop);
  document.addEventListener("paste", paste);
  return () => {
    document.removeEventListener("dragstart", start);
    document.removeEventListener("dragend", end);
    document.removeEventListener("dragenter", enter);
    document.removeEventListener("dragleave", leave);
    document.removeEventListener("dragover", over);
    document.removeEventListener("drop", drop);
    document.removeEventListener("paste", paste);
  };
}

export function apply(ctx: Context): void {
  const model = ctx["model.archive"];
  const archive = model.sources.archive;

  const nameService = (): NameService | undefined => ctx.get("names", false) as NameService | undefined;
  const namesNow = (): Names => ({
    of: (did) => nameService()?.of(did) ?? shortName(did),
    handle: (did) => nameService()?.handle(did),
    didOfHandle: (handle) => nameService()?.didOfHandle(handle),
  });
  const names = cell<Names>(namesNow());
  ctx.on("names/changed", () => names.set(namesNow()));
  const files = (): FileService | undefined => ctx.get("files", false) as FileService | undefined;

  const readDeckFile = async (file: File): Promise<{ bytes: Uint8Array; type: string }> => {
    const type = docType(file);
    if (!type) throw new Error("仅支持 PDF 和 PPTX");
    if (file.size > ATTACH_MAX) throw new Error("文件过大，上限为 50 MB");
    const bytes = new Uint8Array(await file.arrayBuffer());
    const head = String.fromCharCode(...bytes.subarray(0, 4));
    if ((type === PDF && head !== "%PDF") || (type === PPTX && head !== "PK\u0003\u0004")) throw new Error("无法读取此文件");
    return { bytes, type };
  };
  const picture = async (file: Blob, opts?: { max?: number; bytes?: number; type?: string }) => {
    const img = await shrink(file, opts);
    return { ...bytesOf(img.src, "无法读取此文件"), w: img.w, h: img.h };
  };
  const canFile = (chanId: string): boolean => !!archive.getSnapshot().chans.get(chanId)?.may.file;
  const addFile = async (chanId: string, file: File, priv: boolean, title: string, sharer: ArcSharer | null): Promise<string> => {
    const { bytes, type } = await readDeckFile(file);
    const d = await openDeck(bytes, type).catch(() => {
      throw new Error("无法读取此文件");
    });
    let pages = 0;
    let cover: ArcNewItem["picture"];
    try {
      pages = d.count;
      const blob = await d.cover(640);
      if (blob)
        cover = await picture(new File([blob], "cover.webp", { type: "image/webp" }), { max: 640, bytes: 90000, type: "image/webp" });
    } catch {
      cover = undefined;
    } finally {
      d.close();
    }
    return model.addItem(
      chanId,
      { kind: "file", title, bytes, type, name: file.name.slice(0, 120), pages, ...(cover ? { picture: cover } : {}) },
      priv,
      sharer,
    );
  };
  const addVideo = async (chanId: string, file: File, priv: boolean, title: string, sharer: ArcSharer | null): Promise<string> => {
    const v = await readVideo(file);
    return model.addItem(
      chanId,
      {
        kind: "video",
        title: (title.trim() || file.name.replace(/\.[^.]+$/, "")).slice(0, 60),
        bytes: v.bytes,
        type: v.type,
        name: file.name.slice(0, 120),
        ...(v.w !== undefined ? { w: v.w } : {}),
        ...(v.h !== undefined ? { h: v.h } : {}),
        ...(v.dur !== undefined ? { dur: v.dur } : {}),
        ...(v.cover ? { picture: v.cover } : {}),
      },
      priv,
      sharer,
    );
  };
  const addAudio = async (chanId: string, file: File, priv: boolean, title: string, sharer: ArcSharer | null): Promise<string> => {
    const a = await readAudio(file);
    return model.addItem(
      chanId,
      {
        kind: "audio",
        title: (title.trim() || file.name.replace(/\.[^.]+$/, "")).slice(0, 60),
        bytes: a.bytes,
        type: a.type,
        name: file.name.slice(0, 120),
        ...(a.dur !== undefined ? { dur: a.dur } : {}),
      },
      priv,
      sharer,
    );
  };
  const upload = async (chanId: string, file: File, priv: boolean, title: string, sharer: ArcSharer | null): Promise<string> => {
    const media = mediaOf(file);
    if (media !== "image") {
      if (canFile(chanId) && media === "audio") return addAudio(chanId, file, priv, title, sharer);
      if (canFile(chanId) && videoType(file)) return addVideo(chanId, file, priv, title, sharer);
      if (canFile(chanId) && docType(file)) return addFile(chanId, file, priv, title, sharer);
      throw new Error(
        !canFile(chanId) ? "仅支持图片" : /\.ppt$/i.test(file.name) ? "请先另存为 PPTX 或 PDF" : "仅支持图片、视频、录音、PDF 和 PPTX",
      );
    }
    const pic = await picture(file);
    return model.addItem(
      chanId,
      { kind: "image", title: (title.trim() || file.name.replace(/\.[^.]+$/, "")).slice(0, 60), name: file.name, picture: pic },
      priv,
      sharer,
    );
  };

  const cards = new Map<string, Promise<Card | null>>();
  const cardsGot = new Map<string, Card>();
  const card = (url: string): Promise<Card | null> => {
    const had = cards.get(url);
    if (had) return had;
    const asked = model.card(url).then(
      (x) => {
        if (x) cardsGot.set(url, x);
        else cards.delete(url);
        return x;
      },
      () => {
        cards.delete(url);
        return null;
      },
    );
    cards.set(url, asked);
    return asked;
  };
  const add = async (chanId: string, it: IntakeItem, priv: boolean, sharer: ArcSharer | null): Promise<string> => {
    if (it.kind === "image" || it.kind === "video" || it.kind === "audio" || it.kind === "file") {
      if (!it.file) throw new Error("无法读取此文件");
      return upload(chanId, it.file, priv, it.title || "", sharer);
    }
    if (it.kind === "link") {
      const url = it.url ?? "";
      const got = cardsGot.get(url);
      const desc = it.desc || got?.desc || "";
      const site = it.site || got?.site || "";
      const id = await model.addItem(
        chanId,
        {
          kind: "link",
          title: (it.title || "").trim().slice(0, 120) || linkParts({ url }).main,
          url,
          ...(desc ? { desc } : {}),
          ...(site ? { site } : {}),
          ...(it.tr ? { tr: it.tr } : {}),
        },
        priv,
        sharer,
      );
      const asked = cards.get(url);
      if (!cardsGot.has(url) && asked)
        asked.then(
          (x) => {
            if (x) model.fillCard(id).catch(() => undefined);
          },
          () => undefined,
        );
      return id;
    }
    const s = String(it.body || it.title || "").trim();
    if (!s) throw new Error("请先输入内容");
    return model.addItem(
      chanId,
      { kind: "text", title: ((it.title || "").trim() || (s.split("\n")[0] ?? "")).slice(0, 60), body: s },
      priv,
      sharer,
    );
  };

  let turn: Promise<unknown> = Promise.resolve();
  const tidy: ArchiveFace["tidy"] = (polis, items, texts, ok) => {
    const l = lang();
    const run: Promise<TidyResult | null> = turn.then(() =>
      askTidy({ design: model.design, polis, lang: l === "en-XA" ? "en" : l, items, texts, ok }),
    );
    turn = run.catch(() => undefined);
    return run;
  };

  const said = withSaid(
    {
      setPref: model.setPref,
      newChannel: model.newChannel,
      connect: model.connect,
      edit: model.edit,
      setStatus: model.setStatus,
      mark: model.mark,
      design: model.design,
      add,
      addText: (chanId: string, title: string, body: string, from: readonly string[], priv: boolean) =>
        model.addItem(chanId, { kind: "text", title, body, from }, priv),
      addCanvas: async (chanId: string, canvas: HTMLCanvasElement, title: string, from: readonly string[], priv: boolean) => {
        const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, "image/jpeg", 0.9));
        if (!blob) throw new Error("无法读取此文件");
        const img = await shrink(new File([blob], "poster.jpg", { type: "image/jpeg" }), { max: 1350, bytes: 700000 });
        return model.addItem(
          chanId,
          { kind: "image", title, picture: { ...bytesOf(img.src, "无法读取此文件"), w: img.w, h: img.h }, from },
          priv,
        );
      },
      openDeck: async (b: Parameters<ArchiveFace["openDeck"]>[0]) => {
        const f = b.files?.[0];
        if (!f) throw new Error("无法预览此文件");
        const bytes = await model.readFile(f.file);
        if (!bytes) throw new Error("无法预览此文件");
        return openDeck(bytes, f.type);
      },
    },
    "archive",
  );
  const face: ArchiveFace = {
    hooks: { archive, pref: model.sources.pref, names },
    ...said,
    fillCard: (id) => model.fillCard(id).catch(() => undefined),
    ...(model.loadTapes
      ? { loadTapes: (takeIds?: readonly string[]) => model.loadTapes?.(takeIds).catch(() => undefined) ?? Promise.resolve() }
      : {}),
    ...(model.loadReports
      ? { loadReports: (reportIds?: readonly string[]) => model.loadReports?.(reportIds).catch(() => undefined) ?? Promise.resolve() }
      : {}),
    card,
    async firstPage(file) {
      try {
        const { bytes, type } = await readDeckFile(file);
        const d = await openDeck(bytes, type);
        try {
          return String((await d.text(0)) || "");
        } finally {
          d.close();
        }
      } catch {
        return "";
      }
    },
    tidy,
    fileUrl: async (cid, type) => files()?.show(cid, type),
    async missing(cid, type) {
      const shown = await files()?.show(cid, type);
      if (!shown) return true;
      shown.release();
      return false;
    },
    preview: (file) => (typeof URL.createObjectURL === "function" ? URL.createObjectURL(file) : ""),
    unpreview: (url) => URL.revokeObjectURL?.(url),
    savePng(canvas, name) {
      const a = document.createElement("a");
      a.href = canvas.toDataURL("image/png");
      a.download = name;
      a.click();
    },
    keys(heard) {
      document.addEventListener("keydown", heard);
      return () => document.removeEventListener("keydown", heard);
    },
    drops,
    came() {
      const from = (history.state as { from?: unknown } | null)?.from;
      return typeof from === "string" && from.startsWith("/") ? from : undefined;
    },
    backTo,
    back: () => history.back(),
    replace: (address) => ctx.get("layout", false)?.go(address, { replace: true }),
    at: () => Number(new URLSearchParams(location.search).get("t")) || 0,
    copy: copyText,
    address: (path) => new URL(path, location.origin).href,
  };
  const store = archiveStore();
  ctx.slots.inject("main", () =>
    ctx.slots.register({ name: "main", key: "archive", locale: "archive", store, inject: () => face }, ArchivePage),
  );

  const block: MaterialsFace = {
    hooks: { archive, pref: model.sources.pref, names },
    setPref: said.setPref,
    add: said.add,
    card,
    preview: face.preview,
    unpreview: face.unpreview,
    tidy,
    firstPage: face.firstPage,
  };
  const places = [
    ["events.strip", ArchiveStrip],
    ["events.recap", ArchiveRecap],
  ] as const;
  for (const [name, part] of places)
    ctx.slots.inject(name, () => ctx.slots.register({ name, id: "archive", order: 20, locale: "archive", inject: () => block }, part));
}
