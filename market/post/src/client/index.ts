import { backTo, cell, probeImageMeta, sameData } from "@pol/app-kit";
import { domain } from "@pol/locale/words";
import { bindUnwrappedCommands, namesCell } from "@pol/ui/helpers";
import type { Context } from "cordis";
import { articleToThreadSegments } from "../article.ts";
import { supportsDraft } from "../bridge-pairs.ts";
import type {
  CreateDeckDraftInput,
  InsTheme,
  MediaAttachment,
  MediaOrigin,
  PostDraft,
  PostModel,
  RecordManualPublishInput,
  ReplyEntry,
  SocialPlatform,
  ThreadSegment,
} from "../model.ts";
import { creditsOf, mediaForPlatform, relationsOf } from "../model.ts";
import { draftHasVideo } from "../video.ts";
import { copyText, readFileBytes, renderCarouselPack, renderWaveQuoteJpeg } from "./cards.ts";
import { type PostEventFace, PostNext, PostPromote } from "./event.tsx";
import { type PostFace, PostPage, postUiStore } from "./page.tsx";
import { SIGN_IN_PARAMS, type SignInReturn, signInFrom } from "./sign-in.ts";
import { isLocalVideoFile, readPostVideo } from "./video.ts";
import { attachZuPostBridge, base64ToBytes } from "./zupost-bridge.ts";

export const inject = ["slots", "model.post"];

export function apply(ctx: Context): void {
  const model: PostModel = ctx["model.post"];
  const tSocial = domain("pol-services");
  const cmds = bindUnwrappedCommands(model.commands, "post");
  const names = namesCell(ctx);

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
    const insAccount = handleFor("ins") ?? handleFor("x") ?? (snap.me ? names.getSnapshot().of(snap.me) : "creator");
    const carouselSegments = draft.format === "article" ? articleToThreadSegments(draft, draft.updatedAt || Date.now()) : draft.segments;
    return renderCarouselPack({
      segments: carouselSegments,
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
    if (!supportsDraft(draft, "ins") || !draft.targets.some((tg) => tg.platform === "ins")) return undefined;
    if (draftHasVideo(draft)) return undefined;
    const carouselSegments = draft.format === "article" ? articleToThreadSegments(draft, draft.updatedAt || Date.now()) : draft.segments;
    const allAttached = carouselSegments.flatMap((s) => s.media);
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
    for (const bytes of jpegList) uploaded.push(await cmds.uploadMedia({ bytes, mime: "image/jpeg" }));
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
    createDraft: async (initialText, scheduledAt, targets, relations, media, format) =>
      (
        await cmds.create({
          ...(media ? { media } : {}),
          ...(format ? { format } : {}),
          ...(typeof initialText === "string" ? { text: initialText } : Array.isArray(initialText) ? { segments: initialText } : {}),
          ...(scheduledAt !== undefined ? { scheduledAt } : {}),
          ...(targets ? { targets } : {}),
          ...relationsOf(relations ?? {}),
        })
      ).id,

    prepareEditions: (args) => cmds.prepareEditions(args),
    assignTargets: async (draft, targets) => {
      const read = () => model.sources.studio.getSnapshot().drafts.find((d) => d.id === draft.id);
      const changed = () => new Error(domain("post")("The draft changed. Review it again."));
      if (draft.submitted || draft.scheduledAt || draft.withdrawn || read()?.updatedAt !== draft.updatedAt) throw changed();
      await cmds.update({ id: draft.id, targets });
      const next = read();
      if (!next || !sameData(next, { ...draft, targets, updatedAt: next.updatedAt })) throw changed();
      return next;
    },
    saveDraft: async (draft) => {
      const existing = model.sources.studio.getSnapshot().drafts.find((d) => d.id === draft.id);
      await cmds.update({
        id: draft.id,
        clearCredits: true,
        ...(draft.editionSource && draft.lang && (existing?.editionSource !== draft.editionSource || existing?.lang !== draft.lang)
          ? { editionSource: draft.editionSource, lang: draft.lang }
          : {}),
        ...creditsOf(draft),
        ...(draft.format !== undefined ? { format: draft.format } : {}),
        ...(draft.title !== undefined ? { title: draft.title } : {}),
        ...(draft.subtitle !== undefined ? { subtitle: draft.subtitle } : {}),
        ...(draft.lead !== undefined ? { lead: draft.lead } : {}),
        ...(draft.blocks !== undefined ? { blocks: draft.blocks } : {}),
        segments: draft.segments,
        targets: draft.targets,
        channel: draft.channel,
        insDark: draft.insDark,
        insTheme: draft.insTheme,
        insCover: draft.insCover,
        insFrame: draft.insFrame,
        xNumbered: draft.xNumbered,
        caption: draft.caption,
        tag: draft.tag,
        pinned: draft.pinned,
        ...(draft.scheduledAt !== undefined ? { scheduledAt: draft.scheduledAt } : {}),
        event: draft.event ?? "",
        ...(draft.from !== undefined ? { from: draft.from } : {}),
        ...(draft.outcomes !== undefined ? { outcomes: draft.outcomes } : {}),
        ...(draft.submitted !== undefined ? { submitted: draft.submitted } : {}),
        ...(draft.withdrawn !== undefined ? { withdrawn: draft.withdrawn } : {}),
      });
    },
    duplicateDraft: async (draftId) => (await cmds.duplicate({ id: draftId })).id,
    deleteDraft: async (draftId) => {
      await cmds.remove({ id: draftId });
    },
    togglePinDraft: async (draftId) => {
      await cmds.togglePin({ id: draftId });
    },
    setSlotTimes: async (times) => {
      await cmds.setSlotTimes({ times });
    },
    attachFile: async (file: File) => {
      if (isLocalVideoFile(file)) {
        const video = await readPostVideo(file);
        const poster = video.poster
          ? await cmds
              .uploadMedia({ bytes: video.poster.bytes, mime: video.poster.mime, alt: `${file.name} cover`, origin: "local" })
              .catch(() => undefined)
          : undefined;
        return cmds.uploadMedia({
          bytes: video.bytes,
          mime: video.mime,
          alt: file.name,
          origin: "local",
          ...(poster ? { posterCid: poster.cid, posterMime: poster.mime } : {}),
          ...(video.durationMs !== undefined ? { durationMs: video.durationMs } : {}),
          ...(video.width !== undefined ? { width: video.width } : {}),
          ...(video.height !== undefined ? { height: video.height } : {}),
          size: video.bytes.byteLength,
        });
      }
      if (file.type.startsWith("audio/")) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        return cmds.uploadMedia({ bytes, mime: file.type, alt: file.name, origin: "local", size: bytes.byteLength });
      }
      const { bytes, mime } = await readFileBytes(file);
      const meta = probeImageMeta(bytes);
      return cmds.uploadMedia({
        bytes,
        mime,
        alt: file.name,
        origin: "local",
        ...(meta?.w ? { width: meta.w } : {}),
        ...(meta?.h ? { height: meta.h } : {}),
        size: bytes.byteLength,
      });
    },
    saveCroppedMedia: (
      bytes: Uint8Array,
      mime: string,
      alt?: string,
      opts?: { readonly origin?: MediaOrigin; readonly fromRef?: string },
    ) =>
      cmds.uploadMedia({
        bytes,
        mime,
        ...(alt !== undefined ? { alt } : {}),
        ...(opts?.origin !== undefined ? { origin: opts.origin } : {}),
        ...(opts?.fromRef !== undefined ? { fromRef: opts.fromRef } : {}),
      }),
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
      return cmds.uploadMedia({
        bytes: jpeg,
        mime: "image/jpeg",
        alt: opts.quote.slice(0, 60),
        origin: "archive",
        ...(opts.fromRef ? { fromRef: opts.fromRef } : {}),
      });
    },
    publishNow: async (draft: PostDraft, cityHost: string, resolveUrl?: (cid: string, mime: string) => string | undefined) => {
      const insSlides = await uploadInsSlidesIfNeeded(draft, cityHost, resolveUrl);
      return cmds.publish({ id: draft.id, ...(insSlides ? { insSlides } : {}) });
    },
    scheduleAt: async (
      draft: PostDraft,
      runAt: number,
      cityHost: string,
      resolveUrl?: (cid: string, mime: string) => string | undefined,
    ) => {
      const insSlides = await uploadInsSlidesIfNeeded(draft, cityHost, resolveUrl);
      const res = await cmds.schedule({ id: draft.id, runAt, ...(insSlides ? { insSlides } : {}) });
      return { sentCount: res.sentCount, errors: res.errors };
    },
    unscheduleDraft: async (draftId) => {
      await cmds.unschedule({ id: draftId });
    },
    setCredits: async (id, credits) => {
      await cmds.setCredits({ id, ...creditsOf(credits) });
    },
    takeDownNote: async (key) => {
      await cmds.takeDown({ id: key });
    },
    reviewRecap: async (job, base, choice) => {
      await cmds.syncRecaps({ job, decision: { choice, base } });
    },
    syncRecaps: async (request) => (await cmds.syncRecaps(request ?? {})).draftId,
    refreshConnections: async () => {
      await cmds.refreshConnections();
    },
    startPlatformAuth: (platform, owner) =>
      cmds.startAuth({ platform, ...(owner ? { owner } : {}), returnTo: window.location.pathname || "/post" }),
    connectPlatform: async (platform, input) => {
      await cmds.connect({ platform, ...input });
    },
    disconnectPlatform: async (platform, account) => {
      await cmds.disconnect({
        platform,
        ...(account ? { owner: account.owner, id: account.id, ...(account.holder ? { holder: account.holder } : {}) } : {}),
      });
    },
    setAccountGrant: async (input) => {
      await cmds.setGrant(input);
    },
    revokeAccountGrant: async (account) => {
      await cmds.revokeGrant(account);
    },
    openExternal: (url: string) => window.location.assign(url),
    tSocial: (key: string, values?: Readonly<Record<string, string | number>>) => tSocial(key, values),
    refreshReplies: async (opts?: { readonly force?: boolean }) => {
      await cmds.refreshReplies(opts ?? {});
    },
    sendReply: async (entry: ReplyEntry, text: string) => {
      await cmds.sendReply({
        uid: entry.uid,
        text,
        platform: entry.platform,
        id: entry.id,
        postId: entry.postId,
        ...(entry.owner ? { owner: entry.owner } : {}),
        ...(entry.holder ? { holder: entry.holder } : {}),
        ...(entry.account ? { account: entry.account } : {}),
      });
    },
    markRepliesSeen: async (uids: readonly string[]) => {
      await cmds.markRepliesSeen({ uids });
    },
    polishSegment: async (text, mode) => (await cmds.polish({ text, mode })).text,
    polishArticle: async (draftId) => {
      await cmds.polishArticle({ id: draftId });
    },
    copyLink: (path: string) => {
      const basePath = window.location.pathname || "/post";
      const resolved = path.startsWith("/post?") ? `${basePath}${path.slice("/post".length)}` : path;
      return copyText(`${origin}${resolved}`);
    },
    loadTapeQuotes: async (itemId) => (await cmds.loadTapeQuotes({ itemId })).quotes,
    updateMaterialPrefs: async (patch) => {
      await cmds.updateMaterialPrefs(patch);
    },
    createDraftFromRefs: async (refs, eventRef) => (await cmds.createFromRefs({ refs, ...(eventRef ? { eventRef } : {}) })).id,
    createEventDraft: async (event, kind, refs) =>
      (
        await cmds.createEventDraft({
          event,
          kind,
          ...(refs.length > 0 ? { refs } : {}),
          ...(origin ? { link: `${origin}/events/${event}` } : {}),
        })
      ).id,
    backTo,
    splitTextToSegments: async (title, text) => (await cmds.splitText({ title, text })).segments,
    loadDeckChapters: async (itemId, preferredLang) =>
      (await cmds.loadDeckChapters({ itemId, ...(preferredLang ? { preferredLang } : {}) })).chapters,
    createDraftFromDeck: async (input: CreateDeckDraftInput) => {
      const slideTexts: Record<string, string> = {};
      if (input.slideTexts) {
        for (const [k, v] of Object.entries(input.slideTexts)) slideTexts[String(k)] = v;
      }
      return (
        await cmds.createFromDeck({
          itemId: input.itemId,
          format: input.format,
          ...(input.slides ? { slides: input.slides } : {}),
          ...(Object.keys(slideTexts).length > 0 ? { slideTexts } : {}),
          ...(input.targets ? { targets: input.targets } : {}),
          ...(input.preferredLang ? { preferredLang: input.preferredLang } : {}),
          ...(input.exactLang ? { exactLang: true } : {}),
        })
      ).id;
    },
    stageDraftMedia: async (draftId) => (await cmds.stageMedia({ id: draftId })).urls,
    recordManualPublish: async (input: RecordManualPublishInput) =>
      (
        await cmds.recordManualPublish({
          id: input.draftId,
          platform: input.platform,
          url: input.url,
          ...(input.handle ? { handle: input.handle } : {}),
          ...(input.owner ? { owner: input.owner } : {}),
        })
      ).key,
    readMaterialFile: async (cid) => (await cmds.readFile({ cid })).bytes,
    pushXArticleDraft: async (draftId, target) => cmds.pushXDraft({ id: draftId, ...(target ? { target } : {}) }),
    openNewTab: (url: string) => {
      window.open(url, "_blank", "noopener,noreferrer");
    },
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
      void cmds.refreshReplies({ force: false }).catch(() => {});
    };

    const onStudioChange = (): void => {
      if (initialLoaded || !hasConnected()) return;
      initialLoaded = true;
      pull(0);
    };

    const onFocus = (): void => pull(10_000);
    const onVisible = (): void => {
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      void cmds.syncRecaps({}).catch(() => {});
      pull(10_000);
    };

    const unsubStudio = model.sources.studio.subscribe(onStudioChange);
    onStudioChange();
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    const timer = window.setInterval(() => pull(15_000), 15_000);
    const drafts = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      const view = model.sources.studio.getSnapshot();
      if (view.me && view.aiAvailable && view.holders?.coordinator.includes(view.me)) void cmds.syncRecaps({}).catch(() => {});
    }, 60_000);

    return () => {
      unsubStudio();
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
      window.clearInterval(timer);
      window.clearInterval(drafts);
    };
  }, "post.replies.poll");

  ctx.effect(
    () =>
      attachZuPostBridge(
        () => model.sources.studio.getSnapshot(),
        (fn) => model.sources.studio.subscribe(fn),
        {
          readFile: async (cid) => (await cmds.readFile({ cid })).bytes,
          upsertReceipt: async (input) =>
            cmds.upsertReceipt({
              ...creditsOf(input),
              ...(input.viewerDid !== undefined ? { viewerDid: input.viewerDid } : {}),
              ...(input.cityDid !== undefined ? { cityDid: input.cityDid } : {}),
              ...(input.draftId ? { draftId: input.draftId } : {}),
              ...(input.noteKey ? { noteKey: input.noteKey } : {}),
              platform: input.platform,
              url: input.url,
              ...(input.handle ? { handle: input.handle } : {}),
              ...(input.owner ? { owner: input.owner } : {}),
              ...(input.title ? { title: input.title } : {}),
              ...(input.text ? { text: input.text } : {}),
              ...(input.segments ? { segments: input.segments } : {}),
              ...(input.media ? { media: input.media } : {}),
              ...(input.event ? { event: input.event } : {}),
              ...(input.from ? { from: input.from } : {}),
              ...(input.archiveDraft !== undefined ? { archiveDraft: input.archiveDraft } : {}),
            }),
          loadTapeQuotes: async (itemId) => (await cmds.loadTapeQuotes({ itemId })).quotes,
          saveXDraft: async (input) => cmds.saveXDraft(input),
          scheduleDraft: async (input) => {
            const runAt = Math.round(input.runAt);
            const segments: ThreadSegment[] = [];
            for (let idx = 0; idx < input.segments.length; idx++) {
              const seg = input.segments[idx];
              if (!seg) continue;
              const media: MediaAttachment[] = [];
              for (const item of seg.media ?? []) {
                const existingCid = item.cid?.trim() ?? "";
                const rawBase64 = item.bytesBase64?.trim() ?? "";
                if (rawBase64 && (!existingCid || item.origin === "local")) {
                  const bytes = base64ToBytes(rawBase64);
                  const mime = item.mime || "image/jpeg";
                  const meta = mime.startsWith("image/") ? probeImageMeta(bytes) : undefined;
                  const uploaded = await cmds.uploadMedia({
                    bytes,
                    mime,
                    origin: item.origin ?? "local",
                    ...(item.alt ? { alt: item.alt } : {}),
                    ...(item.fromRef ? { fromRef: item.fromRef } : {}),
                    ...(meta?.w ? { width: meta.w } : {}),
                    ...(meta?.h ? { height: meta.h } : {}),
                    size: bytes.byteLength,
                  });
                  media.push(uploaded);
                } else if (existingCid) {
                  media.push({
                    cid: existingCid,
                    mime: item.mime || "image/jpeg",
                    origin: item.origin ?? "archive",
                    ...(item.alt ? { alt: item.alt } : {}),
                    ...(item.fromRef ? { fromRef: item.fromRef } : {}),
                  });
                }
              }
              segments.push({ id: `seg-${idx + 1}`, text: seg.text, media });
            }
            const created = await cmds.create({
              ...creditsOf(input),
              segments: segments.map((s) => s.text),
              scheduledAt: runAt,
              targets: [...input.targets],
            });
            await cmds.update({
              id: created.id,
              segments,
              targets: [...input.targets],
              scheduledAt: runAt,
              ...(input.title ? { title: input.title } : {}),
              ...(input.eventId ? { event: input.eventId } : {}),
              ...(input.fromRefs && input.fromRefs.length > 0 ? { from: [...input.fromRefs] } : {}),
              ...(input.channel !== undefined ? { channel: input.channel } : {}),
            });
            const draftForSlides: PostDraft = model.sources.studio.getSnapshot().drafts.find((d) => d.id === created.id) ?? {
              id: created.id,
              ...(input.title ? { title: input.title } : {}),
              segments,
              targets: input.targets,
              channel: input.channel ?? "",
              insDark: false,
              insTheme: "paper",
              insCover: true,
              insFrame: "matte",
              xNumbered: false,
              caption: "",
              tag: "",
              pinned: false,
              updatedAt: Date.now(),
              scheduledAt: runAt,
              ...(input.eventId ? { event: input.eventId } : {}),
              ...(input.fromRefs && input.fromRefs.length > 0 ? { from: input.fromRefs } : {}),
            };
            const cityHost = window.location.host || "zuchiangmai.com";
            const insSlides = await uploadInsSlidesIfNeeded(draftForSlides, cityHost);
            const res = await cmds.schedule({
              id: created.id,
              runAt,
              ...(insSlides ? { insSlides } : {}),
            });
            return {
              draftId: created.id,
              runAt,
              sentCount: res.sentCount,
              errors: res.errors,
            };
          },
          polishText: async (text, mode) => (await cmds.polish({ text, mode })).text,
          refreshDrafts: async () => {
            await cmds.syncRecaps({}).catch(() => {});
          },
        },
        {
          readEvents: () => model.sources.events.getSnapshot(),
          subscribeEvents: (fn) => model.sources.events.subscribe(fn),
          readViewerName: () => {
            const me = model.sources.studio.getSnapshot().me;
            return me ? names.getSnapshot().of(me) : "";
          },
        },
      ),
    "post.zupost.bridge",
  );
}
