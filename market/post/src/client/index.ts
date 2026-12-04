import { backTo, cell } from "@pol/app-kit";
import { shortName } from "@pol/contract/names";
import { domain } from "@pol/locale/words";
import type { NameService } from "@pol/names";
import { withSaid } from "@pol/ui/helpers";
import type { Context } from "cordis";
import type { InsTheme, MediaAttachment, MediaOrigin, PostDraft, PostModel, ReplyEntry, SocialPlatform } from "../model.ts";
import { mediaForPlatform } from "../model.ts";
import { draftHasVideo } from "../video.ts";
import { copyText, readFileBytes, renderCarouselPack, renderWaveQuoteJpeg } from "./cards.ts";
import { type PostEventFace, PostNext, PostPromote } from "./event.tsx";
import { type PostFace, type PostNames, PostPage, postUiStore } from "./page.tsx";
import { SIGN_IN_PARAMS, type SignInReturn, signInFrom } from "./sign-in.ts";
import { isLocalVideoFile, readPostVideo } from "./video.ts";

/** Cordis dependencies injected by `@pol-market/post/client`. */
export const inject = ["slots", "model.post"];

/** Registers the `@pol-market/post` client interface into `main`. */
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
      setAccountGrant: model.setAccountGrant,
      revokeAccountGrant: model.revokeAccountGrant,
      refreshReplies: model.refreshReplies,
      sendReply: model.sendReply,
      markRepliesSeen: model.markRepliesSeen,
      polishSegment: model.polishSegment,
      loadTapeQuotes: model.loadTapeQuotes,
      updateMaterialPrefs: model.updateMaterialPrefs,
      createDraftFromRefs: model.createDraftFromRefs,
      createEventDraft: model.createEventDraft,
      splitTextToSegments: model.splitTextToSegments,
    },
    "post",
  );

  const nameService = (): NameService | undefined => ctx.get("names", false);
  const namesNow = (): PostNames => ({ of: (did) => nameService()?.of(did) ?? shortName(did) });
  const names = cell<PostNames>(namesNow());
  ctx.on("names/changed", () => names.set(namesNow()));

  const buildInsSlides = async (
    draft: PostDraft,
    footer: string,
    resolveUrl?: (cid: string, mime: string) => string | undefined,
  ): Promise<Uint8Array[]> => {
    const snap = model.sources.studio.getSnapshot();
    const handleFor = (pl: SocialPlatform): string | undefined => {
      const st = snap.platforms.find((p) => p.platform === pl);
      const chosen = draft.targets.find((tg) => tg.platform === pl);
      const matched = chosen
        ? st?.accounts.find(
            (a) => !a.broken && a.owner === chosen.owner && a.id === chosen.account && (!chosen.holder || a.holder === chosen.holder),
          )
        : undefined;
      return matched?.handle ?? st?.accounts.find((a) => !a.broken)?.handle ?? (st?.connected ? st.handle : undefined);
    };
    const insAccount = handleFor("ins") ?? handleFor("x") ?? (snap.me ? namesNow().of(snap.me) : "creator");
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
    if (draftHasVideo(draft)) return undefined;
    const allAttached = draft.segments.flatMap((s) => s.media);
    if (
      allAttached.length > 0 &&
      (!resolveUrl ||
        allAttached.some((m) => {
          const resolved = mediaForPlatform(m, "ins");
          return !resolveUrl(resolved.cid, resolved.mime);
        }))
    ) {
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

  const signIn = cell<SignInReturn | null>(signInFrom(window.location.search));
  const clearSignIn = (): void => {
    signIn.set(null);
    const url = new URL(window.location.href);
    if (!SIGN_IN_PARAMS.some((k) => url.searchParams.has(k))) return;
    for (const k of SIGN_IN_PARAMS) url.searchParams.delete(k);
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
  };

  const face = (): PostFace => ({
    hooks: { studio: model.sources.studio, names, signIn },
    clearSignIn,
    createDraft: raw.createDraft,
    saveDraft: raw.saveDraft,
    duplicateDraft: raw.duplicateDraft,
    deleteDraft: raw.deleteDraft,
    togglePinDraft: raw.togglePinDraft,
    setSlotTimes: raw.setSlotTimes,
    attachFile: async (file: File) => {
      if (isLocalVideoFile(file)) {
        const video = await readPostVideo(file);
        const poster = video.poster
          ? await raw.uploadMedia(video.poster.bytes, video.poster.mime, `${file.name} cover`, { origin: "local" }).catch(() => undefined)
          : undefined;
        return raw.uploadMedia(video.bytes, video.mime, file.name, {
          origin: "local",
          ...(poster ? { posterCid: poster.cid, posterMime: poster.mime } : {}),
          ...(video.durationMs !== undefined ? { durationMs: video.durationMs } : {}),
          ...(video.width !== undefined ? { width: video.width } : {}),
          ...(video.height !== undefined ? { height: video.height } : {}),
          size: video.bytes.byteLength,
        });
      }
      const { bytes, mime } = await readFileBytes(file);
      return raw.uploadMedia(bytes, mime, file.name, {
        origin: "local",
        size: bytes.byteLength,
      });
    },
    saveCroppedMedia: (
      bytes: Uint8Array,
      mime: string,
      alt?: string,
      opts?: { readonly origin?: MediaOrigin; readonly fromRef?: string },
    ) => raw.uploadMedia(bytes, mime, alt, opts),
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
    setAccountGrant: raw.setAccountGrant,
    revokeAccountGrant: raw.revokeAccountGrant,
    openExternal: (url: string) => window.location.assign(url),
    tSocial: (key: string, values?: Readonly<Record<string, string | number>>) => tSocial(key, values),
    refreshReplies: (opts?: { readonly force?: boolean }) => raw.refreshReplies(opts),
    sendReply: (entry: ReplyEntry, text: string) => raw.sendReply(entry, text),
    markRepliesSeen: (uids: readonly string[]) => raw.markRepliesSeen(uids),
    polishSegment: raw.polishSegment,
    copyLink: (path: string) => {
      const basePath = window.location.pathname || "/post";
      const resolved = path.startsWith("/post?") ? `${basePath}${path.slice("/post".length)}` : path;
      return copyText(`${origin}${resolved}`);
    },
    loadTapeQuotes: raw.loadTapeQuotes,
    updateMaterialPrefs: raw.updateMaterialPrefs,
    createDraftFromRefs: raw.createDraftFromRefs,
    createEventDraft: (event, kind, refs) =>
      raw.createEventDraft({ event, kind, ...(refs.length > 0 ? { refs } : {}), ...(origin ? { link: `${origin}/events/${event}` } : {}) }),
    backTo,
    splitTextToSegments: raw.splitTextToSegments,
  });

  const store = postUiStore();
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "post", locale: "post", store, inject: face }, PostPage));
  const eventFace: PostEventFace = { hooks: { events: model.sources.events } };
  ctx.slots.inject("events.promote", () =>
    ctx.slots.register({ name: "events.promote", id: "post", order: 20, locale: "post", inject: () => eventFace }, PostPromote),
  );
  ctx.slots.inject("events.next", () =>
    ctx.slots.register({ name: "events.next", id: "post", order: 20, locale: "post", inject: () => eventFace }, PostNext),
  );

  ctx.effect(() => {
    let lastRefreshAt = 0;
    let initialLoaded = false;

    const hasConnected = (): boolean =>
      model.sources.studio.getSnapshot().platforms.some((p) => p.connected || p.accounts.some((a) => !a.broken));

    const pull = (minGapMs: number): void => {
      if (!hasConnected()) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      const nowMs = Date.now();
      if (nowMs - lastRefreshAt < minGapMs) return;
      lastRefreshAt = nowMs;
      void raw.refreshReplies({ force: false }).catch(() => {});
    };

    const onStudioChange = (): void => {
      if (initialLoaded || !hasConnected()) return;
      initialLoaded = true;
      pull(0);
    };

    const onFocus = (): void => pull(10_000);
    const onVisible = (): void => {
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      pull(10_000);
    };

    const unsubStudio = model.sources.studio.subscribe(onStudioChange);
    onStudioChange();
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    const timer = window.setInterval(() => pull(15_000), 15_000);

    return () => {
      unsubStudio();
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
      window.clearInterval(timer);
    };
  }, "post.replies.poll");
}
