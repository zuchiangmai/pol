// Compartment model for `@pol-market/post`: combines pure order-invariant
// projections over `post/note` and city/private archive materials (`arc/*`,
// `tape/take`, `ev/*`), encrypted device-local drafts (`post/draft`), schedule
// preferences + Pod clips (`post/slot`), optional `svc.{x,ins,bsky,farcaster}`
// bridges, and `svc.ai` into `{ sources, actions }`.

import { type AppContext, cell, derive, newKey, type PAGE_SERVICES, readTranscript } from "@pol/app-kit";
import type { SocialService } from "@pol/contract/app";
import { SOCIAL_PLATFORMS, type SocialPlatform } from "@pol/contract/svc/social";
import { extractTapeQuotes, postMaterialsUnit } from "./materials.ts";
import {
  DEFAULT_MATERIAL_PREFS,
  DEFAULT_SLOTS,
  type ExternalReceipt,
  type MaterialItem,
  type MaterialPrefs,
  type PlatformStatus,
  type PostDraft,
  type PostModel,
  type PostSnapshot,
  type PostTarget,
  type ReplyEntry,
  type TapeQuote,
  type ThreadSegment,
} from "./model.ts";
import {
  cleanDraft,
  DraftStore,
  hydrateDraft,
  MaterialPrefsStore,
  normalizeMaterialPrefs,
  PodClipStore,
  SlotStore,
  type StoredPodClip,
  splitTextDeterministic,
  storedClipToMaterial,
} from "./pod-store.ts";
import { Notes, postNotesUnit } from "./units.ts";
import { formatXPosts } from "./x-text.ts";

export type PostRequired = (typeof PAGE_SERVICES)[number] | "data" | "files";
export type PostOptional = "svc.x" | "svc.ins" | "svc.bsky" | "svc.farcaster" | "svc.ai";
export type PostCtx = AppContext<PostRequired, PostOptional>;

const SLOT_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

function socialBridge(ctx: PostCtx, platform: SocialPlatform): SocialService | undefined {
  switch (platform) {
    case "x":
      return ctx["svc.x"];
    case "ins":
      return ctx["svc.ins"];
    case "bsky":
      return ctx["svc.bsky"];
    case "farcaster":
      return ctx["svc.farcaster"];
  }
}

function defaultTargets(platforms: readonly PlatformStatus[]): PostTarget[] {
  return platforms.filter((p) => p.connected && !p.broken).map((p) => p.platform);
}

function defaultDraft(now: number, platforms: readonly PlatformStatus[]): PostDraft {
  return {
    id: newKey(now, "draft"),
    segments: [{ id: newKey(now, "seg1"), text: "", media: [] }],
    targets: defaultTargets(platforms),
    channel: "zuzalu",
    insDark: false,
    insTheme: "paper",
    insCover: true,
    insFrame: "matte",
    xNumbered: false,
    caption: "",
    tag: "",
    pinned: false,
    updatedAt: now,
  };
}

function isBlankDraft(d: PostDraft): boolean {
  return (
    d.scheduledAt === undefined &&
    d.segments.length === 1 &&
    (d.segments[0]?.text.trim().length ?? 0) === 0 &&
    (d.segments[0]?.media.length ?? 0) === 0
  );
}

function sortDrafts(list: readonly PostDraft[]): PostDraft[] {
  return [...list].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  });
}

interface LocalState {
  readonly drafts: readonly PostDraft[];
  readonly slotTimes: readonly string[];
  readonly materialPrefs: MaterialPrefs;
  readonly podClips: readonly StoredPodClip[];
  readonly tapeQuotes: Readonly<Record<string, readonly TapeQuote[]>>;
  readonly platforms: readonly PlatformStatus[];
  readonly replies: readonly ReplyEntry[];
  readonly loadingReplies: boolean;
}

export function postStudio(ctx: PostCtx): PostModel {
  const initialCity = ctx.city.now().did;
  const notesSlice = ctx.projections.register(postNotesUnit(initialCity));
  const materialsSlice = ctx.projections.register(postMaterialsUnit(initialCity));
  void ctx.city.refresh().catch(() => {});

  const initialPlatforms = (): PlatformStatus[] =>
    SOCIAL_PLATFORMS.map((platform) => ({
      platform,
      available: socialBridge(ctx, platform) !== undefined,
      connected: false,
      broken: false,
      authKind: platform === "bsky" ? "password" : platform === "farcaster" ? "signer" : "oauth",
      queued: 0,
    }));

  const localCell = cell<LocalState>({
    drafts: [],
    slotTimes: [...DEFAULT_SLOTS],
    materialPrefs: DEFAULT_MATERIAL_PREFS,
    podClips: [],
    tapeQuotes: {},
    platforms: initialPlatforms(),
    replies: [],
    loadingReplies: false,
  });

  let alive = true;
  ctx.effect(
    () => () => {
      alive = false;
    },
    "post.studio",
  );

  const updateLocal = (patch: Partial<LocalState>): void => {
    if (!alive) return;
    localCell.set({ ...localCell.getSnapshot(), ...patch });
  };

  const loadLocal = async (): Promise<void> => {
    const [storedDrafts, storedSlots, storedPrefs, storedClips] = await Promise.all([
      DraftStore.list(ctx.data),
      SlotStore.list(ctx.data),
      MaterialPrefsStore.list(ctx.data),
      PodClipStore.list(ctx.data),
    ]);
    if (!alive) return;
    let drafts = sortDrafts(storedDrafts.map((d) => hydrateDraft(d.value)));
    if (drafts.length === 0) {
      const seed = defaultDraft(ctx.clock.now(), localCell.getSnapshot().platforms);
      await DraftStore.put(ctx.data, seed.id, seed);
      if (!alive) return;
      drafts = [seed];
    }
    const prefs = storedSlots.find((s) => s.key === "prefs")?.value;
    const slotTimes = prefs && prefs.times.length > 0 ? prefs.times : [...DEFAULT_SLOTS];
    const matPrefs = normalizeMaterialPrefs(storedPrefs.find((p) => p.key === "mat-prefs")?.value);
    const podClips = storedClips
      .filter((c) => c.key.startsWith("pod-clip:"))
      .map((c) => c.value)
      .sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : 1));
    updateLocal({ drafts, slotTimes, materialPrefs: matPrefs, podClips });
  };

  const refreshConnections = async (): Promise<void> => {
    const platforms: PlatformStatus[] = [];
    for (const platform of SOCIAL_PLATFORMS) {
      const svc = socialBridge(ctx, platform);
      if (!svc) {
        platforms.push({
          platform,
          available: false,
          connected: false,
          broken: false,
          authKind: platform === "bsky" ? "password" : platform === "farcaster" ? "signer" : "oauth",
          queued: 0,
        });
        continue;
      }
      try {
        const res = await svc.call("state", {});
        platforms.push({
          platform,
          available: true,
          connected: res.on,
          broken: res.broken,
          authKind: res.authKind,
          queued: Number(res.queued),
          ...(res.account?.handle ? { handle: res.account.handle } : {}),
          ...(res.account?.name ? { name: res.account.name } : {}),
          ...(res.account?.avatar ? { avatar: res.account.avatar } : {}),
        });
      } catch {
        platforms.push({
          platform,
          available: true,
          connected: false,
          broken: false,
          authKind: platform === "bsky" ? "password" : platform === "farcaster" ? "signer" : "oauth",
          queued: 0,
        });
      }
    }
    updateLocal({ platforms });
  };

  void loadLocal();
  void refreshConnections();

  const studio = derive([notesSlice, materialsSlice, ctx.city.source, localCell], (allNotes, matFold, cityView, loc): PostSnapshot => {
    const me = cityView.me;
    const posted = me ? allNotes.filter((n) => n.by === me) : allNotes;
    const now = ctx.clock.now();
    const resolved = matFold.resolve(cityView);
    const clipItems = loc.podClips.map(storedClipToMaterial);
    const podVaultMaterials = [...clipItems, ...resolved.ownPrivateMaterials].sort(
      (a, b) => b.at - a.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );

    return {
      now,
      zoneMinutes: ctx.clock.zone(now),
      me: me ?? null,
      aiAvailable: ctx["svc.ai"] !== undefined,
      platforms: loc.platforms,
      slotTimes: loc.slotTimes,
      drafts: loc.drafts,
      posted,
      replies: loc.replies,
      loadingReplies: loc.loadingReplies,
      channels: resolved.channels,
      archiveMaterials: resolved.archiveMaterials,
      podVaultMaterials,
      materialPrefs: loc.materialPrefs,
      tapeQuotes: loc.tapeQuotes,
    };
  });

  const tile = derive([localCell], (loc) => {
    const queuedLocal = loc.drafts.filter((d) => d.scheduledAt !== undefined).length;
    const unreplied = loc.replies.filter((r) => !r.repliedText).length;
    return {
      waiting: unreplied,
      label: queuedLocal > 0 ? `${queuedLocal}` : "",
      unread: unreplied > 0,
    };
  });

  // Update in-memory source synchronously before IndexedDB write so controlled
  // textareas preserve cursor position and Chinese Pinyin IME composition.
  const putDraft = async (draft: PostDraft): Promise<void> => {
    const cleaned = cleanDraft(draft, ctx.clock.now());
    const rest = localCell.getSnapshot().drafts.filter((d) => d.id !== cleaned.id);
    updateLocal({ drafts: sortDrafts([cleaned, ...rest]) });
    await DraftStore.put(ctx.data, cleaned.id, cleaned);
  };

  const removeDraftLocal = async (draftId: string): Promise<void> => {
    let next = localCell.getSnapshot().drafts.filter((d) => d.id !== draftId);
    let freshSeed: PostDraft | undefined;
    if (next.length === 0) {
      freshSeed = defaultDraft(ctx.clock.now(), localCell.getSnapshot().platforms);
      next = [freshSeed];
    }
    updateLocal({ drafts: sortDrafts(next) });
    await ctx.data.remove("post/draft", draftId);
    if (freshSeed) {
      await DraftStore.put(ctx.data, freshSeed.id, freshSeed);
    }
  };

  const putPodClip = async (clip: StoredPodClip): Promise<void> => {
    const rest = localCell.getSnapshot().podClips.filter((x) => x.id !== clip.id);
    updateLocal({ podClips: [clip, ...rest].sort((a, b) => b.at - a.at) });
    await PodClipStore.put(ctx.data, `pod-clip:${clip.id}`, clip);
  };

  const readQuotesInternal = async (itemId: string): Promise<readonly TapeQuote[]> => {
    const cached = localCell.getSnapshot().tapeQuotes[itemId];
    if (cached && cached.length > 0) return cached;
    const resolved = materialsSlice.getSnapshot().resolve(ctx.city.now());
    const take = resolved.takesByItemId.get(itemId);
    if (!take) return [];
    let transcript: ReturnType<typeof readTranscript>;
    if (take.body.text?.file) {
      const bytes = await ctx.files.read(take.body.text.file);
      if (bytes) transcript = readTranscript(bytes);
    }
    const quotes = extractTapeQuotes(take, transcript);
    updateLocal({ tapeQuotes: { ...localCell.getSnapshot().tapeQuotes, [itemId]: quotes } });
    return quotes;
  };

  return {
    sources: { studio, tile },

    async createDraft(initial = "", scheduledAt) {
      const snap = localCell.getSnapshot();
      const rawTexts = typeof initial === "string" ? [initial] : [...initial];
      const hasInitialContent = rawTexts.some((t) => t.trim().length > 0);
      if (!hasInitialContent && scheduledAt === undefined) {
        const existingBlank = snap.drafts.find(isBlankDraft);
        if (existingBlank) {
          await putDraft(existingBlank);
          return existingBlank.id;
        }
      }
      const now = ctx.clock.now();
      const segments: ThreadSegment[] = (rawTexts.length > 0 ? rawTexts : [""]).slice(0, 25).map((text, idx) => ({
        id: newKey(now + idx, `seg${idx + 1}`),
        text: text.slice(0, 5000),
        media: [],
      }));
      const draft: PostDraft = {
        ...defaultDraft(now, snap.platforms),
        segments,
        ...(scheduledAt !== undefined ? { scheduledAt: Math.round(scheduledAt) } : {}),
      };
      await putDraft(draft);
      return draft.id;
    },

    async saveDraft(draft) {
      await putDraft(draft);
    },

    async duplicateDraft(draftId) {
      const found = localCell.getSnapshot().drafts.find((d) => d.id === draftId);
      if (!found) throw new Error("草稿不存在");
      const now = ctx.clock.now();
      const copy: PostDraft = {
        ...found,
        id: newKey(now, "copy"),
        segments: found.segments.map((seg, i) => ({
          id: newKey(now + i + 1, `cseg${i}`),
          text: seg.text,
          media: seg.media,
        })),
        pinned: false,
        updatedAt: now,
      };
      const { scheduledAt: _, ...unscheduledCopy } = copy;
      await putDraft(unscheduledCopy);
      return unscheduledCopy.id;
    },

    async deleteDraft(draftId) {
      await removeDraftLocal(draftId);
    },

    async togglePinDraft(draftId) {
      const found = localCell.getSnapshot().drafts.find((d) => d.id === draftId);
      if (!found) throw new Error("草稿不存在");
      await putDraft({ ...found, pinned: !found.pinned });
    },

    async setSlotTimes(times) {
      const cleaned = [...new Set(times.map((t) => t.trim()).filter((t) => SLOT_TIME.test(t)))].sort();
      if (cleaned.length === 0) throw new Error("时间槽格式应为 HH:MM");
      await SlotStore.put(ctx.data, "prefs", { times: cleaned });
      updateLocal({ slotTimes: cleaned });
    },

    async uploadMedia(bytes, mime, alt, opts) {
      const kept = await ctx.files.put(bytes, mime);
      const origin = opts?.origin ?? (opts?.saveToPod ? "pod" : "local");
      let fromRef = opts?.fromRef;
      if (opts?.saveToPod) {
        const now = ctx.clock.now();
        const clipId = `pod:${kept.cid.slice(-16)}`;
        fromRef = clipId;
        await putPodClip({
          kind: "pod-clip",
          id: clipId,
          itemKind: "image",
          title: (opts.title ?? alt ?? "本机上传配图").slice(0, 200),
          cid: kept.cid,
          mime: kept.type,
          at: now,
        });
      }
      return {
        cid: kept.cid,
        mime: kept.type,
        ...(alt ? { alt: alt.slice(0, 1000) } : {}),
        origin,
        ...(fromRef ? { fromRef } : {}),
      };
    },

    async publishDraft({ draftId, insSlides }) {
      const snap = localCell.getSnapshot();
      const draft = snap.drafts.find((d) => d.id === draftId);
      if (!draft) throw new Error("草稿不存在");
      const nonEmptySegments = draft.segments.filter((s) => s.text.trim().length > 0 || s.media.length > 0);
      if (nonEmptySegments.length === 0) throw new Error("请先输入正文内容");

      const connectedSet = new Set(snap.platforms.filter((p) => p.connected && !p.broken).map((p) => p.platform));
      const activeTargets = draft.targets.filter((tg) => connectedSet.has(tg));
      if (activeTargets.length === 0) throw new Error("请至少选择一个发布目标");

      const now = ctx.clock.now();
      const city = ctx.city.now().did;
      const noteKey = newKey(now, nonEmptySegments[0]?.text.slice(0, 16) ?? "post");
      const xTexts = formatXPosts({
        texts: nonEmptySegments.map((s) => s.text),
        numbered: draft.xNumbered,
      });

      const receipts: ExternalReceipt[] = [];
      const errors: string[] = [];
      const failedTargets: PostTarget[] = [];
      let sentCount = 0;

      for (const platform of SOCIAL_PLATFORMS) {
        if (!activeTargets.includes(platform)) continue;
        const svc = socialBridge(ctx, platform);
        if (!svc) {
          errors.push(`${platform}: offline`);
          failedTargets.push(platform);
          continue;
        }
        try {
          const caption = draft.caption.trim() || nonEmptySegments.map((s) => s.text).join("\n\n");
          const posts =
            platform === "ins" && insSlides && insSlides.length > 0
              ? [
                  {
                    text: caption,
                    media: insSlides.map((m) => ({ cid: m.cid, mime: m.mime, ...(m.alt ? { alt: m.alt } : {}) })),
                  },
                ]
              : nonEmptySegments.map((s, idx) => ({
                  text: platform === "x" ? (xTexts[idx] ?? s.text) : s.text,
                  ...(s.media.length > 0
                    ? { media: s.media.map((m) => ({ cid: m.cid, mime: m.mime, ...(m.alt ? { alt: m.alt } : {}) })) }
                    : {}),
                }));
          const res = await svc.call("publish", {
            posts,
            ...(platform === "farcaster" && draft.channel ? { channel: draft.channel } : {}),
            ...(platform === "ins" ? { caption } : {}),
          });
          const first = res.items[0];
          if (first) {
            receipts.push({ platform, id: first.id, url: first.url });
            sentCount += 1;
          }
        } catch (err) {
          errors.push(`${platform}: ${err instanceof Error ? err.message : String(err)}`);
          failedTargets.push(platform);
        }
      }

      const allMedia = nonEmptySegments.flatMap((s) => s.media);
      const fullText = nonEmptySegments
        .map((s) => s.text.trim())
        .filter(Boolean)
        .join("\n\n");
      const fromRefs = [...new Set([...(draft.from ?? []), ...allMedia.map((m) => m.fromRef ?? "").filter(Boolean)])].slice(0, 40);

      if (city && receipts.length > 0) {
        await Notes.put(ctx.store, {
          to: city,
          key: noteKey,
          at: now,
          body: {
            text: fullText.slice(0, 20_000),
            segments: nonEmptySegments.map((s) => s.text),
            ...(allMedia.length > 0 ? { media: allMedia } : {}),
            receipts,
            ...(draft.event ? { event: draft.event } : {}),
            ...(fromRefs.length > 0 ? { from: fromRefs } : {}),
          },
        });
      }

      if (sentCount > 0 && failedTargets.length === 0) {
        await removeDraftLocal(draft.id);
        void refreshConnections();
      } else if (sentCount > 0 && failedTargets.length > 0) {
        await putDraft({ ...draft, targets: failedTargets });
        void refreshConnections();
      }
      return { sentCount, errors };
    },

    async scheduleDraft({ draftId, runAt, insSlides }) {
      const snap = localCell.getSnapshot();
      const draft = snap.drafts.find((d) => d.id === draftId);
      if (!draft) throw new Error("草稿不存在");
      const nonEmptySegments = draft.segments.filter((s) => s.text.trim().length > 0 || s.media.length > 0);
      if (nonEmptySegments.length === 0) throw new Error("请先输入正文内容");
      if (runAt <= ctx.clock.now()) throw new Error("排期时间需要晚于当前时间");

      const xTexts = formatXPosts({
        texts: nonEmptySegments.map((s) => s.text),
        numbered: draft.xNumbered,
      });

      const connectedSet = new Set(snap.platforms.filter((p) => p.connected && !p.broken).map((p) => p.platform));
      for (const platform of SOCIAL_PLATFORMS) {
        if (!draft.targets.includes(platform) || !connectedSet.has(platform)) continue;
        const svc = socialBridge(ctx, platform);
        if (!svc) continue;
        const caption = draft.caption.trim() || nonEmptySegments.map((s) => s.text).join("\n\n");
        const posts =
          platform === "ins" && insSlides && insSlides.length > 0
            ? [
                {
                  text: caption,
                  media: insSlides.map((m) => ({ cid: m.cid, mime: m.mime, ...(m.alt ? { alt: m.alt } : {}) })),
                },
              ]
            : nonEmptySegments.map((s, idx) => ({
                text: platform === "x" ? (xTexts[idx] ?? s.text) : s.text,
                ...(s.media.length > 0
                  ? { media: s.media.map((m) => ({ cid: m.cid, mime: m.mime, ...(m.alt ? { alt: m.alt } : {}) })) }
                  : {}),
              }));
        try {
          await svc.call("schedule", {
            id: draft.id,
            runAt: Math.round(runAt),
            posts,
            ...(platform === "farcaster" && draft.channel ? { channel: draft.channel } : {}),
            ...(platform === "ins" ? { caption } : {}),
          });
        } catch {
          // Local schedule timestamp still persists when offline or temporarily unreachable.
        }
      }

      await putDraft({ ...draft, scheduledAt: Math.round(runAt) });
      void refreshConnections();
    },

    async unscheduleDraft(draftId) {
      const draft = localCell.getSnapshot().drafts.find((d) => d.id === draftId);
      if (!draft) throw new Error("草稿不存在");
      for (const platform of SOCIAL_PLATFORMS) {
        const svc = socialBridge(ctx, platform);
        if (svc) await svc.call("unschedule", { id: draftId }).catch(() => {});
      }
      const { scheduledAt: _, ...rest } = draft;
      await putDraft(rest);
      void refreshConnections();
    },

    async takeDownNote(key) {
      const city = ctx.city.now().did;
      if (!city) return;
      await Notes.remove(ctx.store, { key, to: city });
    },

    refreshConnections,

    async startPlatformAuth(platform) {
      const svc = socialBridge(ctx, platform);
      if (!svc) throw new Error("此平台服务尚未连接");
      const res = await svc.call("auth", { returnTo: "/post" });
      return { kind: res.kind, ...(res.url ? { url: res.url } : {}) };
    },

    async connectPlatform(platform, input) {
      const svc = socialBridge(ctx, platform);
      if (!svc) throw new Error("此平台服务尚未连接");
      await svc.call("login", {
        kind: input.kind,
        ...(input.handle ? { handle: input.handle } : {}),
        ...(input.secret ? { secret: input.secret } : {}),
        ...(input.pds ? { pds: input.pds } : {}),
        ...(input.fid ? { fid: input.fid } : {}),
        ...(input.apiKey ? { apiKey: input.apiKey } : {}),
      });
      await refreshConnections();
      const snap = localCell.getSnapshot();
      for (const d of snap.drafts) {
        if (d.scheduledAt === undefined && !d.targets.includes(platform)) {
          await putDraft({ ...d, targets: [...d.targets, platform] });
        }
      }
    },

    async disconnectPlatform(platform) {
      const svc = socialBridge(ctx, platform);
      if (!svc) throw new Error("此平台服务尚未连接");
      await svc.call("logout", {});
      await refreshConnections();
    },

    async refreshReplies() {
      updateLocal({ loadingReplies: true });
      try {
        const merged: ReplyEntry[] = [];
        const previous = new Map(localCell.getSnapshot().replies.map((r) => [r.uid, r.repliedText]));
        for (const platform of SOCIAL_PLATFORMS) {
          const svc = socialBridge(ctx, platform);
          if (!svc) continue;
          try {
            const res = await svc.call("replies", { limit: 20 });
            for (const item of res.items) {
              const uid = `${platform}:${item.id}`;
              const repliedText = previous.get(uid);
              merged.push({
                uid,
                platform,
                id: item.id,
                postId: item.postId,
                authorName: item.authorName,
                authorHandle: item.authorHandle,
                text: item.text,
                at: Number(item.at),
                ...(item.url ? { url: item.url } : {}),
                ...(repliedText ? { repliedText } : {}),
              });
            }
          } catch {
            // Skip disconnected or temporarily unreachable platforms.
          }
        }
        merged.sort((a, b) => b.at - a.at);
        updateLocal({ replies: merged, loadingReplies: false });
      } finally {
        updateLocal({ loadingReplies: false });
      }
    },

    async sendReply(entry, text) {
      const trimmed = text.trim();
      if (!trimmed) throw new Error("回复内容不能为空");
      const svc = socialBridge(ctx, entry.platform);
      if (!svc) throw new Error("此平台服务尚未连接");
      await svc.call("reply", {
        replyToId: entry.id,
        ...(entry.postId ? { postId: entry.postId } : {}),
        text: trimmed,
      });
      const updated = localCell.getSnapshot().replies.map((r) => (r.uid === entry.uid ? { ...r, repliedText: trimmed } : r));
      updateLocal({ replies: updated });
    },

    async polishSegment(text, mode) {
      const ai = ctx["svc.ai"];
      if (!ai) throw new Error("当前城邦尚未启用 AI 服务");
      const trimmed = text.trim();
      if (!trimmed) throw new Error("请先输入正文内容");
      const prompt =
        mode === "polish"
          ? `请润色下面这段社交媒体帖子，保持原意、语气克制有分寸、控制在 130 个中文字（或 260 英文字符）以内，只输出改写后的正文：\n\n${trimmed}`
          : `请紧接着下面这段话续写下一段连帖（Thread），语气自然克制、控制在 130 个中文字以内，只输出续写正文：\n\n${trimmed}`;
      const res = await ai.call("chat", { messages: [{ role: "user", content: prompt }] });
      return res.text.trim();
    },

    async loadTapeQuotes(itemId) {
      return readQuotesInternal(itemId);
    },

    async updateMaterialPrefs(patch) {
      const cur = localCell.getSnapshot().materialPrefs;
      const next: MaterialPrefs = {
        saveUploadsToPod: patch.saveUploadsToPod ?? cur.saveUploadsToPod,
        autoCredit: patch.autoCredit ?? cur.autoCredit,
      };
      updateLocal({ materialPrefs: next });
      await MaterialPrefsStore.put(ctx.data, "mat-prefs", {
        kind: "mat-prefs",
        saveUploadsToPod: next.saveUploadsToPod,
        autoCredit: next.autoCredit,
      });
    },

    async savePodClip(input) {
      const title = input.title.trim();
      const text = input.text.trim();
      if (!title && !text && !input.cid) throw new Error("请先输入素材内容");
      const now = ctx.clock.now();
      const id = `pod:${newKey(now, title || "clip")}`;
      await putPodClip({
        kind: "pod-clip",
        id,
        itemKind: input.cid ? "image" : "text",
        title: (title || text.slice(0, 40) || "个人素材").slice(0, 200),
        ...(text ? { text: text.slice(0, 20_000) } : {}),
        ...(input.cid ? { cid: input.cid } : {}),
        ...(input.mime ? { mime: input.mime } : {}),
        at: now,
      });
      return id;
    },

    async removePodClip(id) {
      updateLocal({ podClips: localCell.getSnapshot().podClips.filter((x) => x.id !== id) });
      await ctx.data.remove("post/slot", `pod-clip:${id}`);
    },

    async createDraftFromRefs(refs, eventRef) {
      const cleanRefs = [...new Set(refs.map((r) => r.trim()).filter(Boolean))];
      const snap = studio.getSnapshot();
      const pool: readonly MaterialItem[] = [...(snap.archiveMaterials ?? []), ...(snap.podVaultMaterials ?? [])];
      const matched = cleanRefs.map((r) => pool.find((m) => m.ref === r || m.id === r)).filter((m): m is MaterialItem => m !== undefined);

      const now = ctx.clock.now();
      const segments: ThreadSegment[] = [];
      let detectedEvent = eventRef?.trim() || undefined;

      for (let i = 0; i < matched.length; i++) {
        const item = matched[i];
        if (!item) continue;
        if (!detectedEvent && item.eventRef) detectedEvent = item.eventRef;

        if (item.kind === "audio") {
          const quotes = await readQuotesInternal(item.id);
          const top = quotes[0];
          const text = top ? `「${top.text}」 — ${top.speaker}（${item.title} ${top.timeLabel}）` : `${item.title}\n${item.excerpt}`;
          segments.push({
            id: newKey(now + i + 1, `mseg${i}`),
            text,
            media: [],
          });
          continue;
        }

        if (item.kind === "text" && matched.length === 1 && item.fullText && item.fullText.length > 140) {
          const parts = splitTextDeterministic(item.title, item.fullText);
          for (let k = 0; k < parts.length; k++) {
            segments.push({
              id: newKey(now + k + 1, `tseg${k}`),
              text: parts[k] ?? "",
              media: [],
            });
          }
          continue;
        }

        const baseText =
          item.kind === "link" && item.url
            ? `${item.title}\n${item.url}`
            : item.kind === "text"
              ? item.fullText?.slice(0, 260) || item.excerpt || item.title
              : item.excerpt || item.title;

        segments.push({
          id: newKey(now + i + 1, `mseg${i}`),
          text: baseText.trim(),
          media: item.cid
            ? [
                {
                  cid: item.cid,
                  mime: item.mime ?? "image/jpeg",
                  alt: item.title,
                  origin: item.source,
                  fromRef: item.ref,
                },
              ]
            : [],
        });
      }

      if (segments.length === 0) {
        segments.push({ id: newKey(now, "seg1"), text: "", media: [] });
      }

      const draft: PostDraft = {
        ...defaultDraft(now, localCell.getSnapshot().platforms),
        segments,
        ...(detectedEvent ? { event: detectedEvent } : {}),
        ...(cleanRefs.length > 0 ? { from: cleanRefs } : {}),
      };
      await putDraft(draft);
      return draft.id;
    },

    async createDraftFromSeed(seed) {
      const now = ctx.clock.now();
      const segments: ThreadSegment[] =
        seed.segments.length > 0
          ? seed.segments.slice(0, 25).map((s, idx) => ({
              id: newKey(now + idx + 1, `pseg${idx}`),
              text: s.text.slice(0, 5000),
              media: (s.media ?? []).slice(0, 4),
            }))
          : [{ id: newKey(now, "seg1"), text: "", media: [] }];
      const draft: PostDraft = {
        ...defaultDraft(now, localCell.getSnapshot().platforms),
        segments,
        ...(seed.eventRef ? { event: seed.eventRef } : {}),
        ...(seed.from && seed.from.length > 0 ? { from: seed.from } : {}),
      };
      await putDraft(draft);
      return draft.id;
    },

    async splitTextToSegments(title, text) {
      const trimmed = text.trim();
      if (!trimmed) throw new Error("请先选择有正文的素材");
      const ai = ctx["svc.ai"];
      if (ai) {
        try {
          const prompt = `请把下面这篇笔记或纪要拆分为 3 到 5 段适合发布在 X / Bluesky 的连帖（Thread），每段控制在 125 个中文字（或 250 英文字符）以内，语气克制清晰，段与段之间用一行 "---" 分隔，不要加序号前缀：\n\n标题：${title}\n\n${trimmed.slice(0, 4000)}`;
          const res = await ai.call("chat", { messages: [{ role: "user", content: prompt }] });
          const aiParts = res.text
            .split(/\n\s*---\s*\n/)
            .map((p) => p.trim())
            .filter(Boolean);
          if (aiParts.length >= 2) return aiParts.slice(0, 8);
        } catch {
          // Fall back to deterministic offline X thread splitting below.
        }
      }
      return splitTextDeterministic(title, trimmed);
    },
  };
}
