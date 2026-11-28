// Interface plugin for `@pol-market/post`: binds `model.post` sources, `model.pod`
// bridge, and actions into `main` under key `"post"`, keeping browser capabilities
// (1080×1350 4:5 Instagram card, waveform quote card, & framed-photo rendering,
// file reading, clipboard, and resident name resolution) in `apply` so React
// components stay pure-props functions.

import { cell } from "@pol/app-kit";
import type { VaultModel } from "@pol/app-vault";
import { shortName } from "@pol/contract/names";
import { domain } from "@pol/locale/words";
import type { NameService } from "@pol/names";
import { withSaid } from "@pol/ui/helpers";
import type { Context } from "cordis";
import type { InsTheme, MediaAttachment, PostDraft, PostModel, ReplyEntry } from "../model.ts";
import { copyText, readFileBytes, renderCarouselPack, renderWaveQuoteJpeg } from "./cards.ts";
import { type PostFace, type PostNames, PostPage, postUiStore } from "./page.tsx";
import { createPodSource, resolvedPodToSeedSegments, resolvePodEntryContent } from "./pod-bridge.ts";
import { SIGN_IN_PARAMS, type SignInReturn, signInFrom } from "./sign-in.ts";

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
      loadTapeQuotes: model.loadTapeQuotes,
      updateMaterialPrefs: model.updateMaterialPrefs,
      savePodClip: model.savePodClip,
      removePodClip: model.removePodClip,
      createDraftFromRefs: model.createDraftFromRefs,
      createDraftFromSeed: model.createDraftFromSeed,
      splitTextToSegments: model.splitTextToSegments,
    },
    "post",
  );

  const nameService = (): NameService | undefined => ctx.get("names", false);
  const namesNow = (): PostNames => ({ of: (did) => nameService()?.of(did) ?? shortName(did) });
  const names = cell<PostNames>(namesNow());
  ctx.on("names/changed", () => names.set(namesNow()));

  const getPod = (): VaultModel | undefined => ctx.get("model.vault", false);
  const pod = createPodSource(getPod, (off) => {
    ctx.effect(() => off, "post.pod");
  });

  const buildInsSlides = async (
    draft: PostDraft,
    footer: string,
    resolveUrl?: (cid: string, mime: string) => string | undefined,
  ): Promise<Uint8Array[]> => {
    const snap = model.sources.studio.getSnapshot();
    const insAccount =
      snap.platforms.find((p) => p.platform === "ins" && p.connected)?.handle ??
      snap.platforms.find((p) => p.platform === "x" && p.connected)?.handle ??
      (snap.me ? namesNow().of(snap.me) : "creator");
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
    if (!draft.targets.some((tg) => tg.platform === "ins")) return undefined;
    const allAttached = draft.segments.flatMap((s) => s.media);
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

  // A sign-in on a platform's page comes back to this page with how it went in the address: read once, then taken off.
  const signIn = cell<SignInReturn | null>(signInFrom(window.location.search));
  const clearSignIn = (): void => {
    signIn.set(null);
    const url = new URL(window.location.href);
    if (!SIGN_IN_PARAMS.some((k) => url.searchParams.has(k))) return;
    for (const k of SIGN_IN_PARAMS) url.searchParams.delete(k);
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
  };

  const face = (): PostFace => ({
    hooks: { studio: model.sources.studio, names, pod, signIn },
    clearSignIn,
    createDraft: raw.createDraft,
    saveDraft: raw.saveDraft,
    duplicateDraft: raw.duplicateDraft,
    deleteDraft: raw.deleteDraft,
    togglePinDraft: raw.togglePinDraft,
    setSlotTimes: raw.setSlotTimes,
    attachFile: async (file: File, saveToPod?: boolean) => {
      const { bytes, mime } = await readFileBytes(file);
      return raw.uploadMedia(bytes, mime, file.name, {
        ...(saveToPod !== undefined ? { saveToPod } : {}),
        title: file.name,
        origin: "local",
      });
    },
    makeWaveCard: async (opts: {
      readonly quote: string;
      readonly speaker: string;
      readonly timeLabel: string;
      readonly title: string;
      readonly footer: string;
      readonly theme: InsTheme;
      readonly wave?: string;
      readonly fromRef?: string;
    }) => {
      const jpeg = await renderWaveQuoteJpeg(opts);
      return raw.uploadMedia(jpeg, "image/jpeg", opts.quote.slice(0, 60), {
        origin: "archive",
        ...(opts.fromRef ? { fromRef: opts.fromRef } : {}),
      });
    },
    publishNow: async (draft: PostDraft, cityHost: string, resolveUrl?: (cid: string, mime: string) => string | undefined) => {
      const insSlides = await uploadInsSlidesIfNeeded(draft, cityHost, resolveUrl);
      return raw.publishDraft({
        draftId: draft.id,
        ...(insSlides ? { insSlides } : {}),
      });
    },
    scheduleAt: async (
      draft: PostDraft,
      runAt: number,
      cityHost: string,
      resolveUrl?: (cid: string, mime: string) => string | undefined,
    ) => {
      const insSlides = await uploadInsSlidesIfNeeded(draft, cityHost, resolveUrl);
      return raw.scheduleDraft({
        draftId: draft.id,
        runAt,
        ...(insSlides ? { insSlides } : {}),
      });
    },
    unscheduleDraft: raw.unscheduleDraft,
    takeDownNote: raw.takeDownNote,
    refreshConnections: raw.refreshConnections,
    startPlatformAuth: (platform, owner) => raw.startPlatformAuth(platform, owner, window.location.pathname || "/post"),
    connectPlatform: raw.connectPlatform,
    disconnectPlatform: raw.disconnectPlatform,
    openExternal: (url: string) => window.location.assign(url),
    tSocial: (key: string, values?: Readonly<Record<string, string | number>>) => tSocial(key, values),
    refreshReplies: raw.refreshReplies,
    sendReply: (entry: ReplyEntry, text: string) => raw.sendReply(entry, text),
    polishSegment: raw.polishSegment,
    copyLink: (path: string) => {
      const basePath = window.location.pathname || "/post";
      const resolved = path.startsWith("/post?") ? `${basePath}${path.slice("/post".length)}` : path;
      return copyText(`${origin}${resolved}`);
    },
    loadTapeQuotes: raw.loadTapeQuotes,
    updateMaterialPrefs: raw.updateMaterialPrefs,
    savePodClip: raw.savePodClip,
    removePodClip: raw.removePodClip,
    createDraftFromRefs: raw.createDraftFromRefs,
    splitTextToSegments: raw.splitTextToSegments,
    resolvePodEntry: (entryId: string) => resolvePodEntryContent(getPod(), entryId),
    importPodEntryAsDraft: async (entryId: string) => {
      const resolved = await resolvePodEntryContent(getPod(), entryId);
      if (!resolved) return raw.createDraft("");
      return raw.createDraftFromSeed({
        segments: resolvedPodToSeedSegments(resolved),
        ...(resolved.eventRef ? { eventRef: resolved.eventRef } : {}),
        from: [resolved.fromRef],
      });
    },
  });

  const store = postUiStore();
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "post", locale: "post", store, inject: face }, PostPage));
}
