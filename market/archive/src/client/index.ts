import {
  type CreatorCredits,
  cell,
  derive,
  googleSlidesShortcut,
  inferPresentationSlides,
  isImageFileLike,
  presentationBinary,
  presentationFile,
  presentationMime,
  type Source,
} from "@pol/app-kit";
import { lang } from "@pol/locale/words";
import { bindUnwrappedCommands, createObjectUrlPool, namesCell, sayError, sentence, shareSnapshot } from "@pol/ui/helpers";
import type {} from "@pol/ui-layout";
import type { DeskWidget } from "@pol/ui-widgets/model";
import type { Context } from "cordis";
import { type ArcFlip, type ArcNewItem, type ArcSharer, type ArcTape, type ArcTapePart, PREVIEW_PAGES } from "../model.ts";
import { ArchiveCard, type ArchiveCardFace, ArchiveRecapsCard, ArchiveRecordingsCard, topicOptions } from "./card.tsx";
import { guestActions } from "./guest-actions.ts";
import { openDeck, recentPresentation } from "./lib/deck.ts";
import { buildAlignPayload, draftFlips, parseAlignResult } from "./lib/flip.ts";
import { bytesOf, shrink } from "./lib/image.ts";
import { ATTACH_MAX, audioType, type Card, type IntakeItem, videoType } from "./lib/intake.ts";
import { linkParts } from "./lib/link.ts";
import { openingPages } from "./lib/opening-pages.ts";
import { photoCredits } from "./lib/photo-credits.ts";
import { readPublicArticle } from "./lib/public-article.ts";
import { type AudioUploadPart, audioPartFileName, cleanDownloadStem, encodeWav16, prepareDeckAudioParts } from "./lib/tape.ts";
import { documentExcerpt } from "./lib/tidy.ts";
import { readVideo } from "./lib/video.ts";
import { ArchiveEventUpload, ArchiveRecap, ArchiveStrip, type MaterialsFace } from "./materials.tsx";
import { ArchivePage } from "./page.tsx";
import { PlazaArticle } from "./plaza-article.tsx";
import { ArchiveLatestQuick, ArchiveRecapsQuick, ArchiveRecordingsQuick } from "./quick.tsx";
import { type ArchiveFace, archiveStore, type DeckBuildInput, type DropHeard, type Shown } from "./store.ts";

export const inject = ["slots", "model.archive"];

const OPEN = '[role="dialog"], [role="alertdialog"], dialog[open]';
const FIELD = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';
const carries = (dt: DataTransfer | null): boolean =>
  !!dt && Array.from(dt.types).some((x) => x === "Files" || x === "text/uri-list" || x === "text/plain");

function minute(ctx: Context): Source<number> {
  const now = cell(Date.now());
  ctx.effect(() => {
    const timer = setInterval(() => now.set(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, "archive.minute");
  return now;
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

const throwLocalized = (err: unknown): never => {
  throw sayError("archive", err);
};

export function apply(ctx: Context): void {
  const model = ctx["model.archive"];
  const cmds = bindUnwrappedCommands(model.commands, "archive");
  const archive = model.sources.archive;
  const names = namesCell(ctx);
  const recent = recentPresentation();
  ctx.effect(() => recent.dispose, "archive.recent-presentation");
  const shownUrls = createObjectUrlPool(ctx, "archive.shown-urls");

  const fileUrl = async (cid: string, type = "application/octet-stream"): Promise<Shown | undefined> => {
    const res = await model.commands.readFile.run({ cid });
    if (!res.ok) return undefined;
    return shownUrls.acquire(`${cid}\u0000${type}`, res.data.bytes, type);
  };

  const readDeckFile = async (file: File) => {
    if (!presentationFile(file)) throw new Error("Can’t read this file.");
    if (file.size > ATTACH_MAX) throw new Error("This file is over the 200 MB limit.");
    const bytes = new Uint8Array(await file.arrayBuffer());
    const format = presentationBinary(bytes);
    if (!format) throw new Error("Can’t read this file.");
    return { bytes, type: presentationMime(format), native: format === "ppt" || format === "key" };
  };
  const picture = async (file: Blob, opts?: { max?: number; bytes?: number; type?: string }) => {
    const img = await shrink(file, opts);
    return { ...bytesOf(img.src, "Can’t read this file."), w: img.w, h: img.h };
  };
  const canFile = (chanId: string): boolean => !!archive.getSnapshot().chans.get(chanId)?.may.file;
  const addFile = async (
    chanId: string,
    file: File,
    priv: boolean,
    title: string,
    credits: CreatorCredits | null,
    tidy?: ArcNewItem["tidy"],
  ): Promise<string> => {
    const { bytes, type, native } = await readDeckFile(file);
    const d = await openDeck(bytes, type).catch(() => {
      if (native) return undefined;
      throw new Error("Can’t read this file.");
    });
    let pages = 0;
    let excerpt = "";
    let cover: ArcNewItem["picture"];
    const previewPages: NonNullable<ArcNewItem["picture"]>[] = [];
    if (d) {
      try {
        pages = d.count;
        if (tidy && !priv) excerpt = await documentExcerpt(d).catch(() => "");
        if (!priv && d.kind === "pptx") {
          for (let page = 0; page < Math.min(pages, PREVIEW_PAGES); page++) {
            const blob = await d.cover(1280, page).catch(() => null);
            if (!blob) break;
            const image = await picture(blob, { max: 1280, bytes: 320000, type: "image/webp" }).catch(() => null);
            if (!image) break;
            previewPages.push(image);
          }
        }
        const blob = await d.cover(640);
        if (blob) cover = await picture(blob, { max: 640, bytes: 90000, type: "image/webp" });
      } catch {
        cover = undefined;
      } finally {
        d.close();
      }
    }
    const res = await cmds.addItem({
      channel: chanId,
      kind: "file",
      title,
      ...(tidy && excerpt ? { tidy: { ...tidy, text: excerpt } } : {}),
      bytes,
      type,
      name: file.name.slice(0, 120),
      ...(pages ? { pages } : {}),
      ...(cover ? { picture: cover } : {}),
      ...(previewPages.length ? { previewPages } : {}),
      ...(priv ? { private: true } : {}),
      ...credits,
    });
    return res.id;
  };
  const addVideo = async (chanId: string, file: File, priv: boolean, title: string, credits: CreatorCredits | null): Promise<string> => {
    const v = await readVideo(file);
    const res = await cmds.addItem({
      channel: chanId,
      kind: "video",
      title: (title.trim() || file.name.replace(/\.[^.]+$/, "")).slice(0, 60),
      bytes: v.bytes,
      type: v.type,
      name: file.name.slice(0, 120),
      ...(v.w !== undefined ? { w: v.w } : {}),
      ...(v.h !== undefined ? { h: v.h } : {}),
      ...(v.dur !== undefined ? { dur: v.dur } : {}),
      ...(v.cover ? { picture: v.cover } : {}),
      ...(priv ? { private: true } : {}),
      ...credits,
    });
    return res.id;
  };
  const probeAudioDuration = async (file: Blob): Promise<number> => {
    if (typeof Audio === "undefined" || typeof URL.createObjectURL !== "function") return 60_000;
    const u = URL.createObjectURL(file);
    try {
      return await new Promise<number>((resolve) => {
        const el = new Audio();
        el.preload = "metadata";
        el.onloadedmetadata = () => resolve(Number.isFinite(el.duration) && el.duration > 0 ? Math.round(el.duration * 1000) : 60_000);
        el.onerror = () => resolve(60_000);
        el.src = u;
      });
    } finally {
      URL.revokeObjectURL(u);
    }
  };
  const addAudio = async (chanId: string, file: File, priv: boolean, title: string, credits: CreatorCredits | null): Promise<string> => {
    const mime = audioType(file);
    if (!mime) throw new Error("Choose an image, video, recording, or presentation.");
    if (file.size > ATTACH_MAX) throw new Error("This file is over the 200 MB limit.");
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.byteLength === 0) throw new Error("Can’t read this file.");
    const dur = await probeAudioDuration(file);
    const res = await cmds.addItem({
      channel: chanId,
      kind: "audio",
      title: (title.trim() || file.name.replace(/\.[^.]+$/, "")).slice(0, 80),
      bytes,
      type: mime,
      name: file.name.slice(0, 120),
      dur,
      ...(priv ? { private: true } : {}),
      ...credits,
    });
    return res.id;
  };
  const upload = async (
    chanId: string,
    file: File,
    priv: boolean,
    title: string,
    credits: CreatorCredits | null,
    tidy?: ArcNewItem["tidy"],
  ): Promise<string> => {
    if (!isImageFileLike(file)) {
      if (canFile(chanId) && videoType(file)) return addVideo(chanId, file, priv, title, credits);
      if (canFile(chanId) && audioType(file)) return addAudio(chanId, file, priv, title, credits);
      if (canFile(chanId) && presentationFile(file)) return addFile(chanId, file, priv, title, credits, tidy);
      throw new Error(!canFile(chanId) ? "Only images can be added here." : "Choose an image, video, recording, or presentation.");
    }
    const [pic, photo] = await Promise.all([picture(file), tidy && !priv ? photoCredits(file).catch(() => undefined) : undefined]);
    const res = await cmds.addItem({
      channel: chanId,
      kind: "image",
      title: (title.trim() || file.name.replace(/\.[^.]+$/, "")).slice(0, 60),
      name: file.name,
      picture: pic,
      ...(tidy && photo && (photo.names.length || photo.keywords.length) ? { tidy: { ...tidy, photo } } : {}),
      ...(priv ? { private: true } : {}),
      ...credits,
    });
    return res.id;
  };

  const cards = new Map<string, Promise<Card | null>>();
  const cardsGot = new Map<string, Card>();
  const card = (url: string): Promise<Card | null> => {
    const had = cards.get(url);
    if (had) return had;
    const asked = cmds
      .card({ url }, { silent: true })
      .then((res) => {
        if (!res.found) {
          cards.delete(url);
          return null;
        }
        const got: Card = {
          ...(res.title !== undefined ? { title: res.title } : {}),
          ...(res.desc !== undefined ? { desc: res.desc } : {}),
          ...(res.site !== undefined ? { site: res.site } : {}),
          ...(res.image !== undefined ? { src: res.image } : {}),
        };
        cardsGot.set(url, got);
        return got;
      })
      .catch(() => {
        cards.delete(url);
        return null;
      });
    cards.set(url, asked);
    return asked;
  };
  const add = async (chanId: string, item: IntakeItem, priv: boolean, credits: CreatorCredits | null): Promise<string> => {
    try {
      let it = item;
      if (item.kind === "file" && item.file && presentationFile(item.file) === "gslides") {
        if (!canFile(chanId)) throw new Error("Only images can be added here.");
        const url = item.file.size <= 64 * 1024 ? googleSlidesShortcut(new Uint8Array(await item.file.arrayBuffer())) : undefined;
        if (!url) throw new Error("Can’t read this file.");
        it = { ...item, kind: "link", url };
      }
      const tidy = it.tidy && !priv ? { lang: lang() === "en-XA" ? "en" : lang(), ...(it.edited ? { keepTitle: true } : {}) } : undefined;
      if (it.kind === "image" || it.kind === "video" || it.kind === "audio" || it.kind === "file") {
        if (!it.file) throw new Error("Can’t read this file.");
        return await upload(chanId, it.file, priv, it.title || "", credits, tidy);
      }
      if (it.kind === "link") {
        const url = it.url ?? "";
        const got = cardsGot.get(url);
        const desc = it.desc || got?.desc || "";
        const site = it.site || got?.site || "";
        const res = await cmds.addItem({
          channel: chanId,
          kind: "link",
          title: (it.title || "").trim().slice(0, 120) || linkParts({ url }).main,
          url,
          ...(desc ? { desc } : {}),
          ...(site ? { site } : {}),
          ...(tidy ? { tidy } : {}),
          ...(priv ? { private: true } : {}),
          ...credits,
        });
        if (tidy) return res.id;
        const asked = cards.get(url);
        if (!cardsGot.has(url) && asked) {
          void asked.then(
            () => {
              void cmds.fillCard({ id: res.id }, { silent: true }).catch(() => undefined);
            },
            () => {
              void cmds.fillCard({ id: res.id }, { silent: true }).catch(() => undefined);
            },
          );
        } else {
          void cmds.fillCard({ id: res.id }, { silent: true }).catch(() => undefined);
        }
        return res.id;
      }
      const s = String(it.body || it.title || "");
      if (!s.trim()) throw new Error("Write something first.");
      const res = await cmds.addItem({
        channel: chanId,
        kind: it.kind,
        title: ((it.title || "").trim() || (s.trimStart().split("\n", 1)[0] ?? "")).slice(0, 60),
        body: s,
        ...(tidy ? { tidy: { ...tidy, keepTitle: true } } : {}),
        ...(priv ? { private: true } : {}),
        ...credits,
      });
      return res.id;
    } catch (err) {
      return throwLocalized(err);
    }
  };

  const design = async (payload: unknown): Promise<unknown> => {
    const map = payload !== null && typeof payload === "object" && !Array.isArray(payload) ? (payload as Record<string, unknown>) : {};
    return (await cmds.design({ payload: map })).result;
  };

  const alignSlidesToTape = async (
    texts: readonly string[],
    tp: ArcTape,
  ): Promise<{ readonly flips: readonly ArcFlip[]; readonly end: number } | null> => {
    if (tp.segs.length === 0 || texts.every((s) => !s.trim())) return null;
    const lastSegEnd = tp.segs.reduce((m, s) => Math.max(m, s.t + Math.max(1000, s.d || 0)), 0);
    const end = Math.max(tp.dur, lastSegEnd, 1000);
    if (archive.getSnapshot().ai !== "") {
      try {
        const got = await design(buildAlignPayload(texts, tp.segs, tp));
        const aiFlips = parseAlignResult(got);
        if (aiFlips && aiFlips.length > 0) {
          return { flips: aiFlips, end: Math.max(end, (aiFlips.at(-1)?.t ?? 0) + 1000) };
        }
      } catch {}
    }
    const local = draftFlips(texts, tp.segs, tp);
    return local ? { flips: local.flips, end: Math.max(end, local.end) } : null;
  };

  const addDeck: NonNullable<ArchiveFace["addDeck"]> = async (chanId, input: DeckBuildInput, priv, credits) => {
    try {
      const { bytes, type, native } = await readDeckFile(input.doc);
      const d = await openDeck(bytes, type).catch(() => {
        if (native) throw new Error("Save it as PPTX or PDF first.");
        throw new Error("Can’t read this file.");
      });
      let pages = 1;
      let cover: ArcNewItem["picture"];
      const texts: string[] = [];
      try {
        pages = Math.max(1, d.count);
        const blob = await d.cover(640);
        if (blob) cover = await picture(blob, { max: 640, bytes: 90000, type: "image/webp" });
        if (input.take) {
          const inferred = inferPresentationSlides(bytes, { name: input.doc.name, type })?.texts;
          if (inferred?.some((s) => s.trim() !== "")) {
            texts.push(...inferred.slice(0, 120));
          } else {
            for (let i = 0; i < Math.min(pages, 120); i++) {
              texts.push((await d.text(i).catch(() => "")) || "");
            }
          }
        }
      } catch {
        cover = undefined;
      } finally {
        d.close();
      }
      let audioParts: AudioUploadPart[] | undefined;
      if (!input.take && input.audio) {
        audioParts = await prepareDeckAudioParts(input.audio, ATTACH_MAX);
      }
      if (input.take) await model.loadTapes?.([input.take]).catch(() => undefined);
      const existingTake = input.take ? archive.getSnapshot().tapes.get(input.take) : undefined;
      const auto = existingTake && existingTake.segs.length > 0 && texts.length > 0 ? await alignSlidesToTape(texts, existingTake) : null;
      const title = (input.title || input.doc.name.replace(/\.[^.]+$/, "")).trim().slice(0, 120) || sentence("archive", "Replay");
      const res = await cmds.addDeck({
        channel: chanId,
        title,
        bytes,
        type,
        name: input.doc.name.slice(0, 120),
        pages,
        ...(cover ? { picture: cover } : {}),
        ...(input.take ? { take: input.take } : {}),
        ...(audioParts ? { audioParts } : {}),
        ...(auto ? { flips: [...auto.flips], end: auto.end } : {}),
        ...(priv ? { private: true } : {}),
        ...credits,
      });
      return res.id;
    } catch (err) {
      return throwLocalized(err);
    }
  };

  const createReplay: NonNullable<ArchiveFace["createReplay"]> = async (input) => {
    let nextInput: Parameters<typeof cmds.createReplay>[0] = input;
    const slideBlock = archive.getSnapshot().blocks.get(input.slides);
    const slideFile = slideBlock?.files?.[0];
    if (slideBlock?.kind === "file" && !slideBlock.pages && slideFile?.file) {
      try {
        const readRes = await model.commands.readFile.run({ cid: slideFile.file });
        if (readRes.ok) {
          const d = await openDeck(readRes.data.bytes, slideFile.type);
          try {
            nextInput = {
              ...input,
              expect: { slides: slideFile.file, pages: Math.max(1, d.count) },
            };
          } finally {
            d.close();
          }
        }
      } catch {}
    }
    const res = await cmds.createReplay(nextInput);
    try {
      await model.loadTapes?.([res.id]).catch(() => undefined);
      const deckBlock = archive.getSnapshot().blocks.get(res.id);
      const tp = deckBlock?.take ? archive.getSnapshot().tapes.get(deckBlock.take) : undefined;
      const deckFile = deckBlock?.files?.[0];
      if (deckBlock && !deckBlock.flip && deckBlock.may.flip && tp && tp.segs.length > 0 && deckFile?.file) {
        const readRes = await model.commands.readFile.run({ cid: deckFile.file });
        if (readRes.ok) {
          const d = await openDeck(readRes.data.bytes, deckFile.type);
          const texts: string[] = [];
          try {
            const pageCount = Math.min(Math.max(1, d.count), 120);
            for (let i = 0; i < pageCount; i++) {
              texts.push((await d.text(i).catch(() => "")) || "");
            }
          } finally {
            d.close();
          }
          const aligned = await alignSlidesToTape(texts, tp);
          if (aligned) {
            await cmds.saveFlips({ id: res.id, flips: [...aligned.flips], end: aligned.end }).catch(() => undefined);
          }
        }
      }
    } catch {}
    return res;
  };

  const composeArticle: NonNullable<ArchiveFace["composeArticle"]> = async (input) => {
    let nextInput: Parameters<typeof cmds.composeArticle>[0] = input;
    const slideBlock = archive.getSnapshot().blocks.get(input.slides);
    const slideFile = slideBlock?.files?.[0];
    if (slideBlock?.kind === "file" && !slideBlock.pages && slideFile?.file) {
      try {
        const readRes = await model.commands.readFile.run({ cid: slideFile.file });
        if (readRes.ok) {
          const d = await openDeck(readRes.data.bytes, slideFile.type);
          try {
            nextInput = {
              ...input,
              expect: { slides: slideFile.file, pages: Math.max(1, d.count) },
            };
          } finally {
            d.close();
          }
        }
      } catch {}
    }
    const res = await cmds.composeArticle(nextInput);
    try {
      await model.loadTapes?.([res.id]).catch(() => undefined);
      const deckBlock = archive.getSnapshot().blocks.get(res.id);
      const tp = deckBlock?.take ? archive.getSnapshot().tapes.get(deckBlock.take) : undefined;
      const deckFile = deckBlock?.files?.[0];
      if (deckBlock && !deckBlock.flip && deckBlock.may.flip && tp && tp.segs.length > 0 && deckFile?.file) {
        const readRes = await model.commands.readFile.run({ cid: deckFile.file });
        if (readRes.ok) {
          const d = await openDeck(readRes.data.bytes, deckFile.type);
          const texts: string[] = [];
          try {
            const pageCount = Math.min(Math.max(1, d.count), 120);
            for (let i = 0; i < pageCount; i++) {
              texts.push((await d.text(i).catch(() => "")) || "");
            }
          } finally {
            d.close();
          }
          const aligned = await alignSlidesToTape(texts, tp);
          if (aligned) {
            await cmds.saveFlips({ id: res.id, flips: [...aligned.flips], end: aligned.end }).catch(() => undefined);
          }
        }
      }
    } catch {}
    return res;
  };

  const edit: ArchiveFace["edit"] = async (kind, id, key, value) => {
    if (key === "sharer") {
      const sh = value !== null && typeof value === "object" ? (value as ArcSharer) : null;
      await cmds.edit({
        kind,
        id,
        key: "sharer",
        ...(sh === null
          ? { clearSharer: true }
          : "by" in sh
            ? { sharerBy: sh.by }
            : {
                sharerWho: sh.who,
                ...(sh.url !== undefined ? { sharerUrl: sh.url } : {}),
              }),
      });
      return;
    }
    if (key === "keywords" && Array.isArray(value)) {
      await cmds.edit({ kind, id, key, keywords: value });
      return;
    }
    if (key === "title" || key === "body" || key === "about" || key === "status") {
      await cmds.edit({
        kind,
        id,
        key,
        value: typeof value === "string" ? value : "",
      });
    }
  };

  const setPref: ArchiveFace["setPref"] = async (key, value) => {
    if (key === "space" && (value === "me" || value === "city")) await cmds.setPref({ space: value });
    else if (key === "tidy" && typeof value === "boolean") await cmds.setPref({ tidy: value });
    else if (key === "tr" && typeof value === "string") await cmds.setPref({ tr: value });
  };

  const guest = guestActions(cmds);
  const face: ArchiveFace = {
    submitGuestItem: guest.submit,
    hooks: { archive, pref: model.sources.pref, names, translateProgress: model.sources.translateProgress ?? cell(new Map()) },
    setPref,
    newChannel: async (title, set, owner) =>
      (await cmds.newChannel({ title, ...(set !== undefined ? { set } : {}), ...(owner !== undefined ? { owner } : {}) })).id,
    connect: async (channel, target, on) => void (await cmds.connect({ channel, target, on })),
    edit,
    setStatus: async (id, status) => void (await cmds.edit({ kind: "c", id, key: "status", value: status })),
    dropChannel: async (id) => void (await cmds.remove({ id })),
    autoCollect: async (channel, events, tags) => void (await cmds.autoCollect({ channel, events, tags })),
    reorder: async (channel, id, before) =>
      void (await cmds.reorder({
        channel,
        id,
        ...(before !== null ? { before } : {}),
      })),
    comment: async (id, text) => void (await cmds.comment({ id, text })),
    mark: async (id, to) => void (await cmds.remove({ id, mode: to })),
    design,
    add,
    addDeck,
    createReplay,
    composeArticle,
    saveFlips: async (id, flips, end) => void (await cmds.saveFlips({ id, flips, end })),
    translateTake: async (takeId, trLang, onProgress, stop, part, sourceLang) => {
      const progress = model.sources.translateProgress;
      const stopWatch =
        onProgress && progress
          ? progress.subscribe(() => {
              const hit = progress.getSnapshot().get(takeId);
              if (hit) onProgress(hit.done, hit.total);
            })
          : undefined;
      try {
        const res = await cmds.translate(
          { takeId, lang: trLang, ...(part ? { part } : {}), ...(sourceLang !== undefined ? { sourceLang } : {}) },
          { signal: stop },
        );
        return { done: res.done, total: res.total };
      } finally {
        stopWatch?.();
      }
    },
    transcribeTake: async (takeId, mode) => void (await cmds.transcribe({ takeId, ...(mode ? { mode } : {}) })),
    compareTranscript: (takeId, cursor) => cmds.compareTranscript({ takeId, cursor, limit: 3 }),
    importTranscript: async (takeId: string, file: File) => (await cmds.importTranscript({ takeId, captions: await file.text() })).segments,
    addText: async (channel, title, body, from, priv) =>
      (
        await cmds.addItem({
          channel,
          kind: "text",
          title,
          body,
          from,
          ...(priv ? { private: true } : {}),
        })
      ).id,
    addCanvas: async (channel, canvas, title, from, priv) => {
      try {
        const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, "image/jpeg", 0.9));
        if (!blob) throw new Error("Can’t read this file.");
        const img = await shrink(new File([blob], "poster.jpg", { type: "image/jpeg" }), { max: 1350, bytes: 700000 });
        return (
          await cmds.addItem({
            channel,
            kind: "image",
            title,
            picture: {
              ...bytesOf(img.src, "Can’t read this file."),
              w: img.w,
              h: img.h,
            },
            from,
            ...(priv ? { private: true } : {}),
          })
        ).id;
      } catch (err) {
        return throwLocalized(err);
      }
    },
    openings: openingPages(),
    openDeck: async (b, onBytes) => {
      try {
        const f = b.files?.[0];
        if (!f) throw new Error("Can’t preview this file.");
        const read = async () => {
          const res = await model.commands.readFile.run({ cid: f.file });
          if (!res.ok) throw new Error("Can’t preview this file.");
          onBytes?.();
          return res.data.bytes;
        };
        if (b.kind === "file" && presentationFile(f) === "pptx") return await recent.open(f.file, read);
        return await openDeck(await read(), f.type);
      } catch (err) {
        return throwLocalized(err);
      }
    },
    fillCard: (id) =>
      cmds.fillCard({ id }, { silent: true }).then(
        () => undefined,
        () => undefined,
      ),
    ...(model.loadTapes
      ? {
          loadTapes: (takeIds?: readonly string[]) => model.loadTapes?.(takeIds) ?? Promise.resolve(),
        }
      : {}),
    ...(model.loadEdition ? { loadEdition: model.loadEdition } : {}),
    ...(model.loadArticles
      ? {
          loadArticles: (blockIds: readonly string[], edition?: string) =>
            model.loadArticles?.(blockIds, edition).catch(() => undefined) ?? Promise.resolve(),
        }
      : {}),
    ...(model.loadReports
      ? {
          loadReports: (reportIds?: readonly string[]) => model.loadReports?.(reportIds) ?? Promise.resolve(),
        }
      : {}),
    ...(model.loadLinkCaches
      ? {
          loadLinkCaches: (cids?: readonly string[]) => model.loadLinkCaches?.(cids).catch(() => undefined) ?? Promise.resolve(),
        }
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
    fileUrl,
    async readBytes(cid) {
      const res = await model.commands.readFile.run({ cid });
      return res.ok ? res.data.bytes : undefined;
    },
    async missing(cid) {
      return !(await model.commands.readFile.run({ cid })).ok;
    },
    preview: (file) => (typeof URL.createObjectURL === "function" ? URL.createObjectURL(file) : ""),
    unpreview: (url) => URL.revokeObjectURL?.(url),
    savePng(canvas, name) {
      const a = document.createElement("a");
      a.href = canvas.toDataURL("image/png");
      a.download = name;
      a.click();
    },
    saveText(text, name, type = "text/plain;charset=utf-8") {
      if (typeof URL.createObjectURL !== "function") return;
      const url = URL.createObjectURL(new Blob([text], { type }));
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL?.(url), 0);
    },
    async saveRecording(parts: readonly ArcTapePart[], title: string, merged: boolean, totalParts?: number, partIndex?: number) {
      if (parts.length === 0 || typeof URL.createObjectURL !== "function") return false;
      const chunks: { part: ArcTapePart; bytes: Uint8Array; index: number }[] = [];
      for (let i = 0; i < parts.length; i++) {
        const p = parts[i];
        if (!p) continue;
        const res = await model.commands.readFile.run({ cid: p.file });
        if (!res.ok) return false;
        chunks.push({ part: p, bytes: res.data.bytes, index: partIndex ?? i });
      }
      const toBlob = (bytes: Uint8Array, type: string): Blob => {
        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        return new Blob([copy], { type });
      };
      const triggerDownload = (blob: Blob, name: string): void => {
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = name;
        a.click();
        setTimeout(() => URL.revokeObjectURL?.(url), 0);
      };
      const count = totalParts ?? chunks.length;
      if (merged && chunks.length > 1 && typeof AudioContext !== "undefined") {
        const ctxAudio = new AudioContext();
        try {
          const decoded: AudioBuffer[] = [];
          for (const item of chunks) {
            const copy = new Uint8Array(item.bytes.byteLength);
            copy.set(item.bytes);
            decoded.push(await ctxAudio.decodeAudioData(copy.buffer));
          }
          const first = decoded[0];
          if (first) {
            const rate = first.sampleRate;
            const channelCount = Math.max(1, ...decoded.map((b) => b.numberOfChannels));
            const normalized: AudioBuffer[] = [];
            for (const buf of decoded) {
              if (buf.sampleRate === rate || typeof OfflineAudioContext === "undefined") {
                normalized.push(buf);
              } else {
                const frames = Math.max(1, Math.round(buf.duration * rate));
                const offline = new OfflineAudioContext(channelCount, frames, rate);
                const src = offline.createBufferSource();
                src.buffer = buf;
                src.connect(offline.destination);
                src.start(0);
                normalized.push(await offline.startRendering());
              }
            }
            const totalFrames = normalized.reduce((sum, b) => sum + b.length, 0);
            const channels: Float32Array[] = Array.from({ length: channelCount }, () => new Float32Array(totalFrames));
            let offset = 0;
            for (const buf of normalized) {
              for (let ch = 0; ch < channelCount; ch++) {
                const srcChan = buf.getChannelData(Math.min(ch, buf.numberOfChannels - 1));
                channels[ch]?.set(srcChan, offset);
              }
              offset += buf.length;
            }
            const wav = encodeWav16(channels, rate);
            triggerDownload(toBlob(wav, "audio/wav"), `${cleanDownloadStem(title, "recording")}.wav`);
            return true;
          }
        } catch {
          for (const item of chunks) {
            triggerDownload(
              toBlob(item.bytes, item.part.mime || "application/octet-stream"),
              audioPartFileName(title, item.part, count, item.index),
            );
          }
          return true;
        } finally {
          void ctxAudio.close().catch(() => undefined);
        }
      }
      for (const item of chunks) {
        triggerDownload(
          toBlob(item.bytes, item.part.mime || "application/octet-stream"),
          audioPartFileName(title, item.part, count, item.index),
        );
      }
      return true;
    },
    online: () => (typeof navigator === "undefined" ? true : navigator.onLine !== false),
    onReconnect(retry) {
      window.addEventListener("online", retry, { once: true });
      return () => window.removeEventListener("online", retry);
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
    back: () => history.back(),
    replace: (address) => ctx.get("layout", false)?.go(address, { replace: true }),
    articleLanguage: () => new URLSearchParams(location.search).get("article"),
    readPublicArticle,
    async setCredits(id, credits, articleLanguage) {
      await cmds.setCredits({
        id,
        ...(articleLanguage !== undefined ? { articleLanguage } : {}),
        ...(credits.creator ? { creator: credits.creator } : {}),
        ...(credits.creditText ? { creditText: credits.creditText } : {}),
        ...(!credits.creator && !credits.creditText ? { remove: ["creator", "creditText"] } : {}),
      });
    },
  };
  const store = archiveStore();
  ctx.slots.inject("main", () =>
    ctx.slots.register(
      {
        name: "main",
        key: "archive",
        locale: "archive",
        store,
        inject: () => face,
      },
      ArchivePage,
    ),
  );

  const articleArchive = shareSnapshot(archive);
  const previewEdition = (ref: string, language: string) =>
    cmds.readRange({ ref, part: "article", lang: language, limit: 1 }, { silent: true });
  ctx.slots.inject("plaza.article", () =>
    ctx.slots.register(
      {
        name: "plaza.article",
        key: "archive",
        locale: "archive",
        inject: () => ({
          hooks: { archive: articleArchive },
          openDeck: face.openDeck,
          loadEdition: face.loadEdition,
          onReconnect: face.onReconnect,
          previewEdition,
        }),
      },
      PlazaArticle,
    ),
  );

  const block: MaterialsFace = {
    guest,
    hooks: { archive, pref: model.sources.pref, names },
    setPref: face.setPref,
    add: face.add,
    ...(face.addDeck ? { addDeck: face.addDeck } : {}),
    ...(face.createReplay ? { createReplay: face.createReplay } : {}),
    ...(face.composeArticle ? { composeArticle: face.composeArticle } : {}),
    card,
    preview: face.preview,
    unpreview: face.unpreview,
    firstPage: face.firstPage,
    fileUrl: face.fileUrl,
    ...(face.readBytes ? { readBytes: face.readBytes } : {}),
    ...(face.loadTapes ? { loadTapes: face.loadTapes } : {}),
    ...(face.loadArticles ? { loadArticles: face.loadArticles } : {}),
    ...(face.transcribeTake ? { transcribeTake: face.transcribeTake } : {}),
  };
  const places = [
    ["events.strip", ArchiveStrip],
    ["events.recap", ArchiveRecap],
  ] as const;
  for (const [name, part] of places)
    ctx.slots.inject(name, () =>
      ctx.slots.register(
        {
          name,
          id: "archive",
          order: 20,
          locale: "archive",
          inject: () => block,
        },
        part,
      ),
    );
  ctx.slots.inject("demos.materials", () =>
    ctx.slots.register({ name: "demos.materials", key: "archive", locale: "archive", inject: () => block }, ArchiveEventUpload),
  );

  const cardFace: ArchiveCardFace = {
    hooks: { archive, names, now: minute(ctx) },
    ...(model.loadTapes
      ? {
          loadTapes: (ids?: readonly string[]) => model.loadTapes?.(ids).catch(() => undefined) ?? Promise.resolve(),
        }
      : {}),
  };
  const words = cell(0);
  ctx.on("locale/change", (revision) => words.set(revision));
  const recordingsWidget: DeskWidget = {
    shape: "medium",
    shapes: ["large"],
    page: "share",
    what: () => sentence("archive", "Multi-language audio recordings and live transcripts"),
  };
  const widget: DeskWidget = {
    shape: "medium",
    shapes: ["large"],
    page: "share",
    what: () => sentence("archive", "The newest photos, links, texts and recordings shared in the city"),
    choose: {
      question: () => sentence("archive", "Which collection?"),
      options: derive([archive, words], (w) => topicOptions(w, (s, values) => sentence("archive", s, values))),
    },
  };
  const recapsWidget: DeskWidget = {
    shape: "large",
    shapes: ["medium"],
    page: "admin",
    for: ["coordinator", "curator"],
    what: () => sentence("archive", "Past events missing photos or audio recordings"),
  };
  ctx.slots.inject("desk.widget", () =>
    ctx.slots.register(
      {
        name: "desk.widget",
        id: "archive/recordings",
        label: () => sentence("archive", "Recent Recordings"),
        order: 20,
        locale: "archive",
        inject: () => ({ ...cardFace, widget: recordingsWidget }),
      },
      ArchiveRecordingsCard,
    ),
  );
  ctx.slots.inject("desk.widget", () =>
    ctx.slots.register(
      {
        name: "desk.widget",
        id: "archive/latest",
        label: () => sentence("archive", "Latest Shared"),
        order: 30,
        locale: "archive",
        inject: () => ({ ...cardFace, widget }),
      },
      ArchiveCard,
    ),
  );
  ctx.slots.inject("desk.widget", () =>
    ctx.slots.register(
      {
        name: "desk.widget",
        id: "archive/recaps",
        label: () => sentence("archive", "Missing Media"),
        order: 10,
        locale: "archive",
        inject: () => ({ ...cardFace, widget: recapsWidget }),
      },
      ArchiveRecapsCard,
    ),
  );
  ctx.slots.inject("desk.quick", () =>
    ctx.slots.register(
      {
        name: "desk.quick",
        id: "archive/recordings",
        locale: "archive",
        inject: () => cardFace,
      },
      ArchiveRecordingsQuick,
    ),
  );
  ctx.slots.inject("desk.quick", () =>
    ctx.slots.register(
      {
        name: "desk.quick",
        id: "archive/latest",
        locale: "archive",
        inject: () => cardFace,
      },
      ArchiveLatestQuick,
    ),
  );
  ctx.slots.inject("desk.quick", () =>
    ctx.slots.register(
      {
        name: "desk.quick",
        id: "archive/recaps",
        locale: "archive",
        inject: () => cardFace,
      },
      ArchiveRecapsQuick,
    ),
  );
}
