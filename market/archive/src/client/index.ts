import { cell, derive, type Source } from "@pol/app-kit";
import { shortName } from "@pol/contract/names";
import type { FileService } from "@pol/device";
import { lang } from "@pol/locale/words";
import type { NameService } from "@pol/names";
import { sentence, withSaid } from "@pol/ui/helpers";
import type {} from "@pol/ui-layout";
import type { DeskWidget } from "@pol/ui-widgets/model";
import type { Context } from "cordis";
import type { ArcNewItem, ArcSharer, ArcTapePart } from "../model.ts";
import { ArchiveCard, type ArchiveCardFace, topicOptions } from "./card.tsx";
import type { ArchiveFace, DeckBuildInput, DropHeard, Names } from "./face.ts";
import { openDeck } from "./lib/deck.ts";
import { draftFlips } from "./lib/flip.ts";
import { bytesOf, shrink } from "./lib/image.ts";
import { ATTACH_MAX, type Card, type IntakeItem, videoType } from "./lib/intake.ts";
import { linkParts } from "./lib/link.ts";
import { audioPartFileName, cleanDownloadStem, encodeWav16 } from "./lib/tape.ts";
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
    if (!type) throw new Error("Only PDF and PPTX are supported.");
    if (file.size > ATTACH_MAX) throw new Error("This file is over the 50 MB limit.");
    const bytes = new Uint8Array(await file.arrayBuffer());
    const head = String.fromCharCode(...bytes.subarray(0, 4));
    if ((type === PDF && head !== "%PDF") || (type === PPTX && head !== "PK\u0003\u0004")) throw new Error("Can’t read this file.");
    return { bytes, type };
  };
  const picture = async (file: Blob, opts?: { max?: number; bytes?: number; type?: string }) => {
    const img = await shrink(file, opts);
    return { ...bytesOf(img.src, "Can’t read this file."), w: img.w, h: img.h };
  };
  const canFile = (chanId: string): boolean => !!archive.getSnapshot().chans.get(chanId)?.may.file;
  const addFile = async (chanId: string, file: File, priv: boolean, title: string, sharer: ArcSharer | null): Promise<string> => {
    const { bytes, type } = await readDeckFile(file);
    const d = await openDeck(bytes, type).catch(() => {
      throw new Error("Can’t read this file.");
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
  const upload = async (chanId: string, file: File, priv: boolean, title: string, sharer: ArcSharer | null): Promise<string> => {
    if (!/^image\//.test(file.type)) {
      if (canFile(chanId) && videoType(file)) return addVideo(chanId, file, priv, title, sharer);
      if (canFile(chanId) && docType(file)) return addFile(chanId, file, priv, title, sharer);
      throw new Error(
        !canFile(chanId)
          ? "Only images can be added here."
          : /\.ppt$/i.test(file.name)
            ? "Save it as PPTX or PDF first."
            : "Only images, videos, PDF and PPTX are supported.",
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
    if (it.kind === "image" || it.kind === "video" || it.kind === "file") {
      if (!it.file) throw new Error("Can’t read this file.");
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
    if (!s) throw new Error("Write something first.");
    return model.addItem(
      chanId,
      { kind: "text", title: ((it.title || "").trim() || (s.split("\n")[0] ?? "")).slice(0, 60), body: s },
      priv,
      sharer,
    );
  };

  const addDeck: NonNullable<ArchiveFace["addDeck"]> = async (chanId, input: DeckBuildInput, priv, sharer) => {
    if (!model.addDeck) throw new Error("Creating slide transcripts isn’t supported in this version.");
    const { bytes, type } = await readDeckFile(input.doc);
    const d = await openDeck(bytes, type).catch(() => {
      throw new Error("Can’t read this file.");
    });
    let pages = 1;
    let cover: ArcNewItem["picture"];
    const texts: string[] = [];
    try {
      pages = Math.max(1, d.count);
      const blob = await d.cover(640);
      if (blob)
        cover = await picture(new File([blob], "cover.webp", { type: "image/webp" }), { max: 640, bytes: 90000, type: "image/webp" });
      if (input.take) {
        for (let i = 0; i < Math.min(pages, 120); i++) {
          texts.push((await d.text(i).catch(() => "")) || "");
        }
      }
    } catch {
      cover = undefined;
    } finally {
      d.close();
    }
    let audioPayload: { readonly bytes: Uint8Array; readonly mime: string; readonly dur: number; readonly name?: string } | undefined;
    if (!input.take && input.audio) {
      const aBytes = new Uint8Array(await input.audio.arrayBuffer());
      let dur = 60_000;
      if (typeof Audio !== "undefined" && typeof URL.createObjectURL === "function") {
        const u = URL.createObjectURL(input.audio);
        try {
          dur = await new Promise<number>((resolve) => {
            const el = new Audio();
            el.preload = "metadata";
            el.onloadedmetadata = () => resolve(Number.isFinite(el.duration) && el.duration > 0 ? Math.round(el.duration * 1000) : 60_000);
            el.onerror = () => resolve(60_000);
            el.src = u;
          });
        } finally {
          URL.revokeObjectURL(u);
        }
      }
      audioPayload = { bytes: aBytes, mime: input.audio.type || "audio/mpeg", dur, name: input.audio.name };
    }
    const existingTake = input.take ? archive.getSnapshot().tapes.get(input.take) : undefined;
    const auto = existingTake && existingTake.segs.length > 0 && texts.length > 0 ? draftFlips(texts, existingTake.segs) : null;
    const title = (input.title || input.doc.name.replace(/\.[^.]+$/, "")).trim().slice(0, 120) || "Slide transcripts";
    return model.addDeck(
      chanId,
      {
        title,
        bytes,
        type,
        name: input.doc.name.slice(0, 120),
        pages,
        ...(cover ? { picture: cover } : {}),
        ...(input.take ? { take: input.take } : {}),
        ...(audioPayload ? { audio: audioPayload } : {}),
        ...(auto ? { flips: auto.flips, end: auto.end } : {}),
      },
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

  const importTranscript = model.importTranscript;
  const said = withSaid(
    {
      setPref: model.setPref,
      newChannel: model.newChannel,
      connect: model.connect,
      edit: model.edit,
      setStatus: model.setStatus,
      dropChannel: model.dropChannel,
      autoCollect: model.autoCollect,
      reorder: model.reorder,
      comment: model.comment,
      mark: model.mark,
      design: model.design,
      add,
      addDeck,
      ...(model.saveFlips ? { saveFlips: model.saveFlips } : {}),
      ...(model.saveArticle ? { saveArticle: model.saveArticle } : {}),
      ...(model.translateTake ? { translateTake: model.translateTake } : {}),
      ...(model.transcribeTake ? { transcribeTake: model.transcribeTake } : {}),
      ...(importTranscript ? { importTranscript: async (takeId: string, file: File) => importTranscript(takeId, await file.text()) } : {}),
      addText: (chanId: string, title: string, body: string, from: readonly string[], priv: boolean) =>
        model.addItem(chanId, { kind: "text", title, body, from }, priv),
      addCanvas: async (chanId: string, canvas: HTMLCanvasElement, title: string, from: readonly string[], priv: boolean) => {
        const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, "image/jpeg", 0.9));
        if (!blob) throw new Error("Can’t read this file.");
        const img = await shrink(new File([blob], "poster.jpg", { type: "image/jpeg" }), { max: 1350, bytes: 700000 });
        return model.addItem(
          chanId,
          { kind: "image", title, picture: { ...bytesOf(img.src, "Can’t read this file."), w: img.w, h: img.h }, from },
          priv,
        );
      },
      openDeck: async (b: Parameters<ArchiveFace["openDeck"]>[0]) => {
        const f = b.files?.[0];
        if (!f) throw new Error("Can’t preview this file.");
        const bytes = await model.readFile(f.file);
        if (!bytes) throw new Error("Can’t preview this file.");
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
        const bytes = await model.readFile(p.file);
        if (!bytes) return false;
        chunks.push({ part: p, bytes, index: partIndex ?? i });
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
    at: () => Number(new URLSearchParams(location.search).get("t")) || 0,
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

  const cardFace: ArchiveCardFace = { hooks: { archive, names, now: minute(ctx) } };
  const words = cell(0);
  ctx.on("locale/change", (revision) => words.set(revision));
  const widget: DeskWidget = {
    shape: "row",
    shapes: ["wide"],
    page: "share",
    what: () => sentence("archive", "The newest photos, links, texts and recordings shared in the city"),
    choose: {
      question: () => sentence("archive", "Which collection?"),
      options: derive([archive, words], (w) => topicOptions(w, (s, values) => sentence("archive", s, values))),
    },
  };
  ctx.slots.inject("desk.widget", () =>
    ctx.slots.register(
      {
        name: "desk.widget",
        id: "archive/latest",
        label: () => sentence("archive", "Latest Shared"),
        order: 20,
        locale: "archive",
        inject: () => ({ ...cardFace, widget }),
      },
      ArchiveCard,
    ),
  );
}
