// Compartment model for `@pol-market/post`: combines the pure order-invariant
// projection over `post/note`, encrypted device-local drafts (`post/draft`) and
// schedule preferences (`post/slot`), optional `svc.{x,ins,bsky,farcaster}`
// bridges, `svc.ai`, and `garden` space info into `{ sources, actions }`.

import { type AppContext, cell, derive, local, newKey, type PAGE_SERVICES, Pages, s } from "@pol/app-kit";
import type { SocialService } from "@pol/contract/app";
import { SOCIAL_PLATFORMS, type SocialPlatform } from "@pol/contract/svc/social";
import {
  DEFAULT_SLOTS,
  type ExternalReceipt,
  INS_FRAMES,
  INS_THEMES,
  type InsFrame,
  type InsTheme,
  type PlatformStatus,
  type PostDraft,
  type PostModel,
  type PostSnapshot,
  type PostTarget,
  type ReplyEntry,
  TARGETS,
  type ThreadSegment,
} from "./model.ts";
import { Notes, postNotesUnit } from "./units.ts";
import { formatXPosts } from "./x-text.ts";

export type PostRequired = (typeof PAGE_SERVICES)[number] | "data" | "files";
export type PostOptional = "svc.bsky" | "svc.farcaster" | "svc.x" | "svc.ins" | "svc.ai" | "garden";
export type PostCtx = AppContext<PostRequired, PostOptional>;

const MediaLocal = s.object({
  cid: s.string(200),
  mime: s.string(80),
  alt: s.optional(s.string(1000)),
});

const SegmentLocal = s.object({
  id: s.string(64),
  text: s.string(5000),
  media: s.array(MediaLocal, 10),
});

const DraftSchema = s.object({
  id: s.string(64),
  segments: s.array(SegmentLocal, 25),
  targets: s.array(s.oneOf("bsky", "farcaster", "x", "ins", "garden"), 5),
  channel: s.string(64),
  insDark: s.boolean(),
  insTheme: s.optional(s.oneOf("paper", "noir", "sand", "emerald")),
  insCover: s.optional(s.boolean()),
  insFrame: s.optional(s.oneOf("matte", "crop")),
  xNumbered: s.optional(s.boolean()),
  xLinkLast: s.optional(s.boolean()),
  caption: s.string(2500),
  tag: s.string(40),
  pinned: s.boolean(),
  updatedAt: s.int(),
  scheduledAt: s.optional(s.int()),
});

const SlotPrefsSchema = s.object({
  times: s.array(s.string(8), 12),
});

const DraftStore = local("post/draft", DraftSchema);
const SlotStore = local("post/slot", SlotPrefsSchema);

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
  const connected = platforms.filter((p) => p.connected && !p.broken).map((p) => p.platform);
  return [...connected, "garden"];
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
    xLinkLast: false,
    caption: "",
    tag: "",
    pinned: false,
    updatedAt: now,
  };
}

function isInsTheme(x: unknown): x is InsTheme {
  return typeof x === "string" && (INS_THEMES as readonly string[]).includes(x);
}

function isInsFrame(x: unknown): x is InsFrame {
  return typeof x === "string" && (INS_FRAMES as readonly string[]).includes(x);
}

function hydrateDraft(raw: {
  readonly id: string;
  readonly segments: readonly ThreadSegment[];
  readonly targets: readonly PostTarget[];
  readonly channel: string;
  readonly insDark: boolean;
  readonly insTheme?: InsTheme;
  readonly insCover?: boolean;
  readonly insFrame?: InsFrame;
  readonly xNumbered?: boolean;
  readonly xLinkLast?: boolean;
  readonly caption: string;
  readonly tag: string;
  readonly pinned: boolean;
  readonly updatedAt: number;
  readonly scheduledAt?: number;
}): PostDraft {
  const insTheme: InsTheme = isInsTheme(raw.insTheme) ? raw.insTheme : raw.insDark ? "noir" : "paper";
  return {
    id: raw.id,
    segments: raw.segments,
    targets: raw.targets,
    channel: raw.channel,
    insDark: insTheme === "noir" || insTheme === "emerald",
    insTheme,
    insCover: raw.insCover ?? true,
    insFrame: isInsFrame(raw.insFrame) ? raw.insFrame : "matte",
    xNumbered: raw.xNumbered ?? false,
    xLinkLast: raw.xLinkLast ?? false,
    caption: raw.caption,
    tag: raw.tag,
    pinned: raw.pinned,
    updatedAt: raw.updatedAt,
    ...(raw.scheduledAt !== undefined ? { scheduledAt: raw.scheduledAt } : {}),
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

function isTarget(x: string): x is PostTarget {
  return (TARGETS as readonly string[]).includes(x);
}

function cleanDraft(draft: PostDraft, now: number): PostDraft {
  const segments: ThreadSegment[] =
    draft.segments.length > 0
      ? draft.segments.slice(0, 25).map((seg, i) => ({
          id: seg.id || newKey(now + i, `seg${i}`),
          text: seg.text.slice(0, 5000),
          media: seg.media.slice(0, 10).map((m) => ({
            cid: m.cid,
            mime: m.mime,
            ...(m.alt !== undefined ? { alt: m.alt.slice(0, 1000) } : {}),
          })),
        }))
      : [{ id: newKey(now, "seg0"), text: "", media: [] }];
  const targets = [...new Set(draft.targets.filter(isTarget))];
  const insTheme: InsTheme = isInsTheme(draft.insTheme) ? draft.insTheme : draft.insDark ? "noir" : "paper";
  return {
    id: draft.id,
    segments,
    targets,
    channel: draft.channel.replace(/^\/+/, "").slice(0, 64) || "zuzalu",
    insDark: insTheme === "noir" || insTheme === "emerald",
    insTheme,
    insCover: draft.insCover ?? true,
    insFrame: isInsFrame(draft.insFrame) ? draft.insFrame : "matte",
    xNumbered: draft.xNumbered ?? false,
    xLinkLast: draft.xLinkLast ?? false,
    caption: draft.caption.slice(0, 2500),
    tag: draft.tag.trim().slice(0, 40),
    pinned: draft.pinned,
    updatedAt: now,
    ...(draft.scheduledAt !== undefined ? { scheduledAt: Math.round(draft.scheduledAt) } : {}),
  };
}

interface LocalState {
  readonly drafts: readonly PostDraft[];
  readonly slotTimes: readonly string[];
  readonly platforms: readonly PlatformStatus[];
  readonly gardenName: string | null;
  readonly replies: readonly ReplyEntry[];
  readonly loadingReplies: boolean;
}

export function postStudio(ctx: PostCtx): PostModel {
  const initialCity = ctx.city.now().did;
  const notesSlice = ctx.projections.register(postNotesUnit(initialCity));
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
    platforms: initialPlatforms(),
    gardenName: null,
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
    const [storedDrafts, storedSlots] = await Promise.all([DraftStore.list(ctx.data), SlotStore.list(ctx.data)]);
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
    updateLocal({ drafts, slotTimes });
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
    let gardenName: string | null = localCell.getSnapshot().gardenName;
    if (ctx.garden) {
      try {
        const space = await ctx.garden.mine();
        gardenName = space?.name ?? null;
      } catch {
        // Offline or unauthenticated leaves gardenName as-is.
      }
    }
    updateLocal({ platforms, gardenName });
  };

  void loadLocal();
  void refreshConnections();

  const studio = derive([notesSlice, ctx.city.source, localCell], (allNotes, cityView, loc): PostSnapshot => {
    const me = cityView.me;
    const posted = me ? allNotes.filter((n) => n.by === me) : allNotes;
    const now = ctx.clock.now();
    return {
      now,
      zoneMinutes: ctx.clock.zone(now),
      me: me ?? null,
      gardenName: loc.gardenName,
      aiAvailable: ctx["svc.ai"] !== undefined,
      platforms: loc.platforms,
      slotTimes: loc.slotTimes,
      drafts: loc.drafts,
      posted,
      replies: loc.replies,
      loadingReplies: loc.loadingReplies,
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

    async uploadMedia(bytes, mime, alt) {
      const kept = await ctx.files.put(bytes, mime);
      return { cid: kept.cid, mime: kept.type, ...(alt ? { alt: alt.slice(0, 1000) } : {}) };
    },

    async publishDraft({ draftId, insSlides, publicOrigin }) {
      const snap = localCell.getSnapshot();
      const draft = snap.drafts.find((d) => d.id === draftId);
      if (!draft) throw new Error("草稿不存在");
      const nonEmptySegments = draft.segments.filter((s) => s.text.trim().length > 0 || s.media.length > 0);
      if (nonEmptySegments.length === 0) throw new Error("请先输入正文内容");

      const connectedSet = new Set(snap.platforms.filter((p) => p.connected && !p.broken).map((p) => p.platform));
      const activeTargets = draft.targets.filter((tg) => tg === "garden" || connectedSet.has(tg));
      if (activeTargets.length === 0) throw new Error("请至少选择一个发布目标");

      const now = ctx.clock.now();
      const city = ctx.city.now().did;
      const noteKey = newKey(now, nonEmptySegments[0]?.text.slice(0, 16) ?? "post");
      const gardenUrl =
        draft.xLinkLast && activeTargets.includes("garden") && publicOrigin && snap.gardenName
          ? `${publicOrigin.replace(/\/+$/, "")}/@${snap.gardenName}`
          : undefined;
      const xTexts = formatXPosts({
        texts: nonEmptySegments.map((s) => s.text),
        numbered: draft.xNumbered,
        ...(gardenUrl ? { trailingLink: gardenUrl } : {}),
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
              ? [{ text: caption, media: [...insSlides] }]
              : nonEmptySegments.map((s, idx) => ({
                  text: platform === "x" ? (xTexts[idx] ?? s.text) : s.text,
                  ...(s.media.length > 0 ? { media: [...s.media] } : {}),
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
      let gardenSlug: string | undefined;

      if (activeTargets.includes("garden") && city) {
        gardenSlug = `post${noteKey
          .replace(/[^a-z0-9]/gi, "")
          .toLowerCase()
          .slice(0, 18)}`;
        const fullText = nonEmptySegments
          .map((s) => s.text.trim())
          .filter(Boolean)
          .join("\n\n");
        const firstLine = (fullText.split("\n")[0] ?? "").trim().slice(0, 80) || "动态";
        await Pages.put(ctx.store, {
          to: city,
          key: gardenSlug,
          at: now,
          body: { title: firstLine, text: fullText },
        });
        sentCount += 1;
      }

      if (city && (activeTargets.includes("garden") || receipts.length > 0)) {
        await Notes.put(ctx.store, {
          to: city,
          key: noteKey,
          at: now,
          body: {
            segments: nonEmptySegments.map((s) => s.text),
            ...(allMedia.length > 0 ? { media: allMedia } : {}),
            ...(receipts.length > 0 ? { receipts } : {}),
            ...(gardenSlug ? { gardenSlug } : {}),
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

    async scheduleDraft({ draftId, runAt, insSlides, publicOrigin }) {
      const snap = localCell.getSnapshot();
      const draft = snap.drafts.find((d) => d.id === draftId);
      if (!draft) throw new Error("草稿不存在");
      const nonEmptySegments = draft.segments.filter((s) => s.text.trim().length > 0 || s.media.length > 0);
      if (nonEmptySegments.length === 0) throw new Error("请先输入正文内容");
      if (runAt <= ctx.clock.now()) throw new Error("排期时间需要晚于当前时间");

      const gardenUrl =
        draft.xLinkLast && draft.targets.includes("garden") && publicOrigin && snap.gardenName
          ? `${publicOrigin.replace(/\/+$/, "")}/@${snap.gardenName}`
          : undefined;
      const xTexts = formatXPosts({
        texts: nonEmptySegments.map((s) => s.text),
        numbered: draft.xNumbered,
        ...(gardenUrl ? { trailingLink: gardenUrl } : {}),
      });

      const connectedSet = new Set(snap.platforms.filter((p) => p.connected && !p.broken).map((p) => p.platform));
      for (const platform of SOCIAL_PLATFORMS) {
        if (!draft.targets.includes(platform) || !connectedSet.has(platform)) continue;
        const svc = socialBridge(ctx, platform);
        if (!svc) continue;
        const caption = draft.caption.trim() || nonEmptySegments.map((s) => s.text).join("\n\n");
        const posts =
          platform === "ins" && insSlides && insSlides.length > 0
            ? [{ text: caption, media: [...insSlides] }]
            : nonEmptySegments.map((s, idx) => ({
                text: platform === "x" ? (xTexts[idx] ?? s.text) : s.text,
                ...(s.media.length > 0 ? { media: [...s.media] } : {}),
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
  };
}
