import { unwrapOutcome } from "@pol/app-kit";
import type { ArcCard, ArcFlip, ArchiveModel, ArcMarkTo, ArcNewItem, ArcSharer } from "../src/model.ts";

interface ArcNewDeck {
  readonly title: string;
  readonly bytes: Uint8Array;
  readonly type: string;
  readonly name: string;
  readonly pages: number;
  readonly picture?: { readonly bytes: Uint8Array; readonly type: string; readonly w: number; readonly h: number };
  readonly take?: string;
  readonly audio?: { readonly bytes: Uint8Array; readonly mime: string; readonly dur: number; readonly name?: string };
  readonly audioParts?: readonly {
    readonly bytes: Uint8Array;
    readonly mime: string;
    readonly dur: number;
    readonly lv?: string;
  }[];
  readonly flips?: readonly ArcFlip[];
  readonly end?: number;
}

function sharerPayload(sharer: ArcSharer | null | undefined) {
  if (!sharer) return {};
  return { sharer: "by" in sharer ? { by: sharer.by } : { who: sharer.who, ...(sharer.url !== undefined ? { url: sharer.url } : {}) } };
}

export interface ArchiveDriver {
  readonly sources: ArchiveModel["sources"];
  readonly commands: ArchiveModel["commands"];
  setPref(key: "space" | "tidy" | "tr", value: string | boolean): Promise<void>;
  newChannel(title: string, set?: boolean, owner?: string): Promise<string>;
  addItem(chanId: string, item: ArcNewItem, priv?: boolean, sharer?: ArcSharer | null): Promise<string>;
  addDeck(chanId: string, deck: ArcNewDeck, priv?: boolean, sharer?: ArcSharer | null): Promise<string>;
  saveFlips(blockId: string, flips: readonly ArcFlip[], end: number): Promise<void>;
  saveArticle(blockId: string, lang: string, markdown: string): Promise<void>;
  translateTake(
    takeId: string,
    lang: string,
    onProgress?: (done: number, total: number) => void,
    stop?: AbortSignal,
  ): Promise<{ readonly done: number; readonly total: number }>;
  transcribeTake(takeId: string): Promise<void>;
  importTranscript(takeId: string, captions: string): Promise<number>;
  connect(chanId: string, targetId: string, on: boolean): Promise<void>;
  autoCollect(chanId: string, events: readonly string[], tags: readonly string[]): Promise<void>;
  reorder(chanId: string, id: string, before: string | null): Promise<void>;
  edit(kind: "b" | "c", id: string, key: string, value: unknown): Promise<void>;
  setStatus(id: string, status: "open" | "closed"): Promise<void>;
  dropChannel(id: string): Promise<void>;
  comment(id: string, text: string): Promise<void>;
  mark(id: string, to: ArcMarkTo): Promise<void>;
  fillCard(id: string): Promise<void>;
  card(url: string): Promise<ArcCard | null>;
  readFile(cid: string): Promise<Uint8Array | undefined>;
  loadTapes(takeIds?: readonly string[]): Promise<void>;
  loadReports(reportIds?: readonly string[]): Promise<void>;
  design(payload: unknown): Promise<unknown>;
}

export function driveArchive(model: ArchiveModel): ArchiveDriver {
  const c = model.commands;
  return {
    sources: model.sources,
    commands: c,
    async setPref(key, value) {
      if (key === "space" && (value === "me" || value === "city")) await unwrapOutcome(c.setPref.run({ space: value }));
      else if (key === "tidy" && typeof value === "boolean") await unwrapOutcome(c.setPref.run({ tidy: value }));
      else if (key === "tr" && typeof value === "string") await unwrapOutcome(c.setPref.run({ tr: value }));
    },
    async newChannel(title, set, owner) {
      return (
        await unwrapOutcome(c.newChannel.run({ title, ...(owner !== undefined ? { owner } : {}), ...(set !== undefined ? { set } : {}) }))
      ).id;
    },
    async addItem(channel, item, priv, sharer) {
      return (
        await unwrapOutcome(
          c.addItem.run({
            channel,
            kind: item.kind,
            ...(item.title !== undefined ? { title: item.title } : {}),
            ...(item.body !== undefined ? { body: item.body } : {}),
            ...(item.url !== undefined ? { url: item.url } : {}),
            ...(item.desc !== undefined ? { desc: item.desc } : {}),
            ...(item.site !== undefined ? { site: item.site } : {}),
            ...(item.tr !== undefined ? { tr: item.tr } : {}),
            ...(item.picture !== undefined ? { picture: item.picture } : {}),
            ...(item.bytes !== undefined ? { bytes: item.bytes } : {}),
            ...(item.type !== undefined ? { type: item.type } : {}),
            ...(item.name !== undefined ? { name: item.name } : {}),
            ...(item.w !== undefined ? { w: item.w } : {}),
            ...(item.h !== undefined ? { h: item.h } : {}),
            ...(item.dur !== undefined ? { dur: item.dur } : {}),
            ...(item.pages !== undefined ? { pages: item.pages } : {}),
            ...(item.from !== undefined ? { from: item.from } : {}),
            ...(priv !== undefined ? { private: priv } : {}),
            ...sharerPayload(sharer),
          }),
        )
      ).id;
    },
    async addDeck(channel, deck, priv, sharer) {
      return (
        await unwrapOutcome(
          c.addDeck.run({
            channel,
            title: deck.title,
            bytes: deck.bytes,
            type: deck.type,
            name: deck.name,
            pages: deck.pages,
            ...(deck.picture !== undefined ? { picture: deck.picture } : {}),
            ...(deck.take !== undefined ? { take: deck.take } : {}),
            ...(deck.audio !== undefined ? { audio: deck.audio } : {}),
            ...(deck.audioParts !== undefined ? { audioParts: deck.audioParts } : {}),
            ...(deck.flips !== undefined ? { flips: deck.flips } : {}),
            ...(deck.end !== undefined ? { end: deck.end } : {}),
            ...(priv !== undefined ? { private: priv } : {}),
            ...sharerPayload(sharer),
          }),
        )
      ).id;
    },
    async saveFlips(id, flips, end) {
      await unwrapOutcome(c.saveFlips.run({ id, flips, end }));
    },
    async saveArticle(id, lang, markdown) {
      await unwrapOutcome(c.saveArticle.run({ id, lang, markdown }));
    },
    async translateTake(takeId, lang, onProgress, stop) {
      const progress = model.sources.translateProgress;
      const stopWatch =
        onProgress && progress
          ? progress.subscribe(() => {
              const hit = progress.getSnapshot().get(takeId);
              if (hit) onProgress(hit.done, hit.total);
            })
          : undefined;
      try {
        const res = await unwrapOutcome(c.translate.run({ takeId, lang }, { signal: stop }));
        return { done: res.done, total: res.total };
      } finally {
        stopWatch?.();
      }
    },
    async transcribeTake(takeId) {
      await unwrapOutcome(c.transcribe.run({ takeId }));
    },
    async importTranscript(takeId, captions) {
      return (await unwrapOutcome(c.importTranscript.run({ takeId, captions }))).segments;
    },
    async connect(channel, target, on) {
      await unwrapOutcome(c.connect.run({ channel, target, on }));
    },
    async autoCollect(channel, events, tags) {
      await unwrapOutcome(c.autoCollect.run({ channel, events, tags }));
    },
    async reorder(channel, id, before) {
      await unwrapOutcome(c.reorder.run({ channel, id, ...(before !== null ? { before } : {}) }));
    },
    async edit(kind, id, key, value) {
      if (key === "sharer") {
        const sh = value !== null && typeof value === "object" ? (value as ArcSharer) : null;
        await unwrapOutcome(
          c.edit.run({
            kind,
            id,
            key: "sharer",
            ...(sh === null
              ? { clearSharer: true }
              : "by" in sh
                ? { sharerBy: sh.by }
                : { sharerWho: sh.who, ...(sh.url !== undefined ? { sharerUrl: sh.url } : {}) }),
          }),
        );
        return;
      }
      await unwrapOutcome(
        c.edit.run({
          kind,
          id,
          key: key as "title" | "body" | "about" | "status",
          value: typeof value === "string" ? value : "",
        }),
      );
    },
    async setStatus(id, status) {
      await unwrapOutcome(c.edit.run({ kind: "c", id, key: "status", value: status }));
    },
    async dropChannel(id) {
      await unwrapOutcome(c.remove.run({ id }));
    },
    async comment(id, text) {
      await unwrapOutcome(c.comment.run({ id, text }));
    },
    async mark(id, to) {
      await unwrapOutcome(c.remove.run({ id, mode: to }));
    },
    async fillCard(id) {
      await unwrapOutcome(c.fillCard.run({ id }));
    },
    async card(url) {
      const out = await unwrapOutcome(c.card.run({ url }));
      if (!out.found) return null;
      return {
        ...(out.title !== undefined ? { title: out.title } : {}),
        ...(out.desc !== undefined ? { desc: out.desc } : {}),
        ...(out.site !== undefined ? { site: out.site } : {}),
      };
    },
    async readFile(cid) {
      const res = await c.readFile.run({ cid });
      return res.ok ? res.data.bytes : undefined;
    },
    loadTapes: (takeIds) => model.loadTapes?.(takeIds) ?? Promise.resolve(),
    loadReports: (reportIds) => model.loadReports?.(reportIds) ?? Promise.resolve(),
    async design(payload) {
      const map = payload !== null && typeof payload === "object" && !Array.isArray(payload) ? (payload as Record<string, unknown>) : {};
      return (await unwrapOutcome(c.design.run({ payload: map }))).result;
    },
  };
}
