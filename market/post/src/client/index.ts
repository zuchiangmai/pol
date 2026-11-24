// Interface plugin for `@pol-market/post`: binds `model.post` sources and
// actions into `main` under key `"post"`, keeping browser capabilities
// (1080×1350 4:5 Instagram card & framed-photo rendering, slide-pack export /
// Web Share, X Web Intent launching, file reading, clipboard, and resident
// name resolution) in `apply` so React components stay pure-props functions.

import { cell } from "@pol/app-kit";
import { shortName } from "@pol/contract/names";
import { domain } from "@pol/locale/words";
import type { NameService } from "@pol/names";
import { withSaid } from "@pol/ui/helpers";
import type { Context } from "cordis";
import type { MediaAttachment, PostDraft, PostModel, ReplyEntry } from "../model.ts";
import { analyzeInsCaption } from "../x-text.ts";
import { buildXIntentUrl, copyText, exportInstagramPack, readFileBytes, renderCarouselPack } from "./cards.ts";
import { type PostFace, type PostNames, PostPage } from "./page.tsx";

export const inject = ["slots", "model.post"];

export function apply(ctx: Context): void {
  const model: PostModel = ctx["model.post"];
  const tSocial = domain("pol-services");
  const raw = withSaid(
    {
      createDraft: model.createDraft,
      saveDraft: model.saveDraft,
      duplicateDraft: model.duplicateDraft,
      deleteDraft: model.deleteDraft,
      togglePinDraft: model.togglePinDraft,
      setSlotTimes: model.setSlotTimes,
      uploadMedia: model.uploadMedia,
      publishDraft: model.publishDraft,
      scheduleDraft: model.scheduleDraft,
      unscheduleDraft: model.unscheduleDraft,
      takeDownNote: model.takeDownNote,
      refreshConnections: model.refreshConnections,
      startPlatformAuth: model.startPlatformAuth,
      connectPlatform: model.connectPlatform,
      disconnectPlatform: model.disconnectPlatform,
      refreshReplies: model.refreshReplies,
      sendReply: model.sendReply,
      polishSegment: model.polishSegment,
    },
    "post",
  );

  const nameService = (): NameService | undefined => ctx.get("names", false) as NameService | undefined;
  const namesNow = (): PostNames => ({ of: (did) => nameService()?.of(did) ?? shortName(did) });
  const names = cell<PostNames>(namesNow());
  ctx.on("names/changed", () => names.set(namesNow()));

  const buildInsSlides = async (
    draft: PostDraft,
    footer: string,
    resolveUrl?: (cid: string, mime: string) => string | undefined,
  ): Promise<Uint8Array[]> => {
    const snap = model.sources.studio.getSnapshot();
    const insAccount =
      snap.platforms.find((p) => p.platform === "ins" && p.connected)?.handle ??
      snap.platforms.find((p) => p.platform === "x" && p.connected)?.handle ??
      snap.gardenName ??
      "zuzalu";
    return renderCarouselPack({
      segments: draft.segments,
      ...(resolveUrl ? { resolveMediaUrl: resolveUrl } : {}),
      handle: insAccount,
      theme: draft.insTheme,
      coverFirst: draft.insCover,
      frame: draft.insFrame,
      footer,
    });
  };

  const uploadInsSlidesIfNeeded = async (
    draft: PostDraft,
    footer: string,
    resolveUrl?: (cid: string, mime: string) => string | undefined,
  ): Promise<MediaAttachment[] | undefined> => {
    if (!draft.targets.includes("ins")) return undefined;
    const allAttached = draft.segments.flatMap((s) => s.media);
    // If photos are attached, frame them + any text segments into 4:5 slides when their blob URLs are ready;
    // otherwise fall back to raw uploaded CIDs so offline/headless flows still work.
    if (allAttached.length > 0 && (!resolveUrl || allAttached.some((m) => !resolveUrl(m.cid, m.mime)))) {
      return undefined;
    }
    const jpegList = await buildInsSlides(draft, footer, resolveUrl);
    if (jpegList.length === 0) return undefined;
    const uploaded: MediaAttachment[] = [];
    for (const bytes of jpegList) {
      uploaded.push(await raw.uploadMedia(bytes, "image/jpeg"));
    }
    return uploaded;
  };

  const origin = globalThis.location?.origin ?? "";

  const face = (): PostFace => ({
    hooks: { studio: model.sources.studio, names },
    origin,
    createDraft: raw.createDraft,
    saveDraft: raw.saveDraft,
    duplicateDraft: raw.duplicateDraft,
    deleteDraft: raw.deleteDraft,
    togglePinDraft: raw.togglePinDraft,
    setSlotTimes: raw.setSlotTimes,
    attachFile: async (file: File) => {
      const { bytes, mime } = await readFileBytes(file);
      return raw.uploadMedia(bytes, mime);
    },
    publishNow: async (draft: PostDraft, cityHost: string, resolveUrl?: (cid: string, mime: string) => string | undefined) => {
      const insSlides = await uploadInsSlidesIfNeeded(draft, cityHost, resolveUrl);
      return raw.publishDraft({
        draftId: draft.id,
        ...(insSlides ? { insSlides } : {}),
        ...(origin ? { publicOrigin: origin } : {}),
      });
    },
    scheduleAt: async (
      draft: PostDraft,
      runAt: number,
      cityHost: string,
      resolveUrl?: (cid: string, mime: string) => string | undefined,
    ) => {
      const insSlides = await uploadInsSlidesIfNeeded(draft, cityHost, resolveUrl);
      await raw.scheduleDraft({
        draftId: draft.id,
        runAt,
        ...(insSlides ? { insSlides } : {}),
        ...(origin ? { publicOrigin: origin } : {}),
      });
    },
    exportInsPack: async (draft: PostDraft, cityHost: string, resolveUrl?: (cid: string, mime: string) => string | undefined) => {
      const slides = await buildInsSlides(draft, cityHost, resolveUrl);
      const { effective } = analyzeInsCaption(
        draft.caption,
        draft.segments.map((s) => s.text),
      );
      return exportInstagramPack({ slides, caption: effective });
    },
    launchXIntent: (text: string) => {
      const url = buildXIntentUrl(text);
      window.open(url, "_blank", "noopener,noreferrer");
    },
    copyPlain: (text: string) => copyText(text),
    unscheduleDraft: raw.unscheduleDraft,
    takeDownNote: raw.takeDownNote,
    refreshConnections: raw.refreshConnections,
    startPlatformAuth: raw.startPlatformAuth,
    connectPlatform: raw.connectPlatform,
    disconnectPlatform: raw.disconnectPlatform,
    openExternal: (url: string) => window.location.assign(url),
    tSocial: (key: string, values?: Readonly<Record<string, string | number>>) => tSocial(key, values),
    refreshReplies: raw.refreshReplies,
    sendReply: (entry: ReplyEntry, text: string) => raw.sendReply(entry, text),
    polishSegment: raw.polishSegment,
    copyLink: (path: string) => copyText(`${origin}${path}`),
  });

  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "post", locale: "post", inject: face }, PostPage));
}
