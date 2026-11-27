// Encrypted device-local Personal Pod vault schemas (`ctx.data` under `post/slot`),
// draft hydration/cleaning, and deterministic X-compliant thread splitting for `@pol-market/post`.

import { type Infer, local, newKey, s } from "@pol/app-kit";
import {
  DEFAULT_MATERIAL_PREFS,
  type DraftTarget,
  INS_FRAMES,
  INS_THEMES,
  type InsFrame,
  type InsTheme,
  type MaterialItem,
  type MaterialPrefs,
  type MediaOrigin,
  type PostDraft,
  type PostTarget,
  TARGETS,
  type TargetOutcome,
  type ThreadSegment,
  targetKey,
} from "./model.ts";
import { splitIntoXThread } from "./x-text.ts";

const MediaLocal = s.object({
  cid: s.string(200),
  mime: s.string(80),
  alt: s.optional(s.string(1000)),
  origin: s.optional(s.oneOf("archive", "pod", "local")),
  fromRef: s.optional(s.string(600)),
});

const SegmentLocal = s.object({
  id: s.string(64),
  text: s.string(5000),
  media: s.array(MediaLocal, 10),
});

const PLATFORM = s.oneOf("bsky", "farcaster", "x", "ins");
const OWNER = s.oneOf("me", "city");

// The accounts a draft goes to. A draft saved before accounts has only `targets` (platform names), which means each
// platform's first own account; one saved since keeps `targets` as its platforms too, for an older app on the device.
const TargetLocal = s.object({
  platform: PLATFORM,
  owner: OWNER,
  account: s.string(200),
});

const OutcomeLocal = s.object({
  platform: PLATFORM,
  owner: OWNER,
  account: s.string(200),
  state: s.oneOf("undelivered", "missed", "failed", "partial"),
  error: s.optional(s.string(500)),
  sent: s.optional(s.int()),
  total: s.optional(s.int()),
  lastId: s.optional(s.string(300)),
});

export const DraftSchema = s.object({
  id: s.string(64),
  segments: s.array(SegmentLocal, 25),
  targets: s.array(s.oneOf("bsky", "farcaster", "x", "ins", "garden"), 5),
  to: s.optional(s.array(TargetLocal, 20)),
  outcomes: s.optional(s.array(OutcomeLocal, 20)),
  submitted: s.optional(s.boolean()),
  withdrawn: s.optional(s.boolean()),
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
  event: s.optional(s.string(600)),
  from: s.optional(s.array(s.string(600), 40)),
});

export const SlotPrefsSchema = s.object({
  times: s.array(s.string(8), 12),
});

export const MaterialPrefsSchema = s.object({
  kind: s.oneOf("mat-prefs"),
  saveUploadsToPod: s.boolean(),
  autoCredit: s.boolean(),
});

export const PodClipSchema = s.object({
  kind: s.oneOf("pod-clip"),
  id: s.string(120),
  itemKind: s.oneOf("image", "text"),
  title: s.string(200),
  text: s.optional(s.string(20_000)),
  cid: s.optional(s.string(200)),
  mime: s.optional(s.string(80)),
  at: s.int(),
});

export type StoredPodClip = Infer<typeof PodClipSchema>;

export const DraftStore = local("post/draft", DraftSchema);
export const SlotStore = local("post/slot", SlotPrefsSchema);
export const MaterialPrefsStore = local("post/slot", MaterialPrefsSchema);
export const PodClipStore = local("post/slot", PodClipSchema);

export function storedClipToMaterial(item: StoredPodClip): MaterialItem {
  const fullText = item.text?.trim() ?? "";
  return {
    id: item.id,
    ref: item.id,
    source: "pod",
    kind: item.itemKind,
    title: item.title.trim() || (item.itemKind === "image" ? "个人 Pod 配图" : "个人 Pod 素材"),
    excerpt: fullText.slice(0, 220) || "仅此设备加密保存",
    ...(fullText ? { fullText } : {}),
    ...(item.cid ? { cid: item.cid } : {}),
    ...(item.mime ? { mime: item.mime } : {}),
    badge: "私密草稿",
    at: item.at,
  };
}

export function normalizeMaterialPrefs(raw?: Infer<typeof MaterialPrefsSchema>): MaterialPrefs {
  if (!raw) return DEFAULT_MATERIAL_PREFS;
  return {
    saveUploadsToPod: raw.saveUploadsToPod,
    autoCredit: raw.autoCredit,
  };
}

function isTarget(x: string): x is PostTarget {
  return (TARGETS as readonly string[]).includes(x);
}

function isInsTheme(x: unknown): x is InsTheme {
  return typeof x === "string" && (INS_THEMES as readonly string[]).includes(x);
}

function isInsFrame(x: unknown): x is InsFrame {
  return typeof x === "string" && (INS_FRAMES as readonly string[]).includes(x);
}

function isMediaOrigin(x: string | undefined): x is MediaOrigin {
  return x === "archive" || x === "pod" || x === "local";
}

const MAX_TARGETS = 20;

function cleanTargets(list: readonly DraftTarget[]): DraftTarget[] {
  const seen = new Set<string>();
  const out: DraftTarget[] = [];
  for (const t of list) {
    if (!isTarget(t.platform) || (t.owner !== "me" && t.owner !== "city")) continue;
    const clean: DraftTarget = { platform: t.platform, owner: t.owner, account: t.account.trim().slice(0, 200) };
    const k = targetKey(clean);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(clean);
  }
  return out.slice(0, MAX_TARGETS);
}

function cleanOutcomes(list: readonly TargetOutcome[] | undefined, targets: readonly DraftTarget[]): TargetOutcome[] {
  const kept = new Set(targets.map(targetKey));
  const seen = new Set<string>();
  const out: TargetOutcome[] = [];
  for (const o of list ?? []) {
    const k = targetKey(o);
    if (!kept.has(k) || seen.has(k)) continue;
    seen.add(k);
    out.push({
      platform: o.platform,
      owner: o.owner,
      account: o.account,
      state: o.state,
      ...(o.error ? { error: o.error.slice(0, 500) } : {}),
      ...(o.sent !== undefined ? { sent: Math.max(0, Math.round(o.sent)) } : {}),
      ...(o.total !== undefined ? { total: Math.max(0, Math.round(o.total)) } : {}),
      ...(o.lastId ? { lastId: o.lastId.slice(0, 300) } : {}),
    });
  }
  return out;
}

/** What a stored draft goes to: its accounts, or for a draft saved before accounts, each platform's first own one. */
function storedTargets(raw: Infer<typeof DraftSchema>): DraftTarget[] {
  if (raw.to !== undefined) return cleanTargets(raw.to);
  return cleanTargets(raw.targets.filter(isTarget).map((platform) => ({ platform, owner: "me", account: "" })));
}

/** The draft as `ctx.data` keeps it: its accounts in `to`, and its platforms in `targets` for an older app. */
export function storedDraft(draft: PostDraft): Infer<typeof DraftSchema> {
  const { targets, outcomes, ...rest } = draft;
  return {
    ...rest,
    targets: [...new Set(targets.map((t) => t.platform))],
    to: targets.map((t) => ({ platform: t.platform, owner: t.owner, account: t.account })),
    ...(outcomes && outcomes.length > 0 ? { outcomes: [...outcomes] } : {}),
  };
}

export function hydrateDraft(raw: Infer<typeof DraftSchema>): PostDraft {
  const insTheme: InsTheme = isInsTheme(raw.insTheme) ? raw.insTheme : raw.insDark ? "noir" : "paper";
  const segments: ThreadSegment[] = raw.segments.map((seg) => ({
    id: seg.id,
    text: seg.text,
    media: seg.media.map((m) => ({
      cid: m.cid,
      mime: m.mime,
      ...(m.alt !== undefined ? { alt: m.alt } : {}),
      ...(isMediaOrigin(m.origin) ? { origin: m.origin } : {}),
      ...(m.fromRef !== undefined ? { fromRef: m.fromRef } : {}),
    })),
  }));
  const targets = storedTargets(raw);
  const outcomes = cleanOutcomes(raw.outcomes, targets);
  return {
    id: raw.id,
    segments,
    targets,
    channel: raw.channel,
    insDark: insTheme === "noir" || insTheme === "emerald",
    insTheme,
    insCover: raw.insCover ?? true,
    insFrame: isInsFrame(raw.insFrame) ? raw.insFrame : "matte",
    xNumbered: raw.xNumbered ?? false,
    caption: raw.caption,
    tag: raw.tag,
    pinned: raw.pinned,
    updatedAt: raw.updatedAt,
    ...(raw.scheduledAt !== undefined ? { scheduledAt: raw.scheduledAt } : {}),
    ...(raw.event?.trim() ? { event: raw.event.trim().slice(0, 600) } : {}),
    ...(raw.from && raw.from.length > 0 ? { from: raw.from } : {}),
    ...(outcomes.length > 0 ? { outcomes } : {}),
    ...(raw.submitted !== undefined ? { submitted: raw.submitted } : {}),
    ...(raw.withdrawn === true ? { withdrawn: true } : {}),
  };
}

export function cleanDraft(draft: PostDraft, now: number): PostDraft {
  const segments: ThreadSegment[] =
    draft.segments.length > 0
      ? draft.segments.slice(0, 25).map((seg, i) => ({
          id: seg.id || newKey(now + i, `seg${i}`),
          text: seg.text.slice(0, 5000),
          media: seg.media.slice(0, 10).map((m) => ({
            cid: m.cid,
            mime: m.mime,
            ...(m.alt !== undefined ? { alt: m.alt.slice(0, 1000) } : {}),
            ...(isMediaOrigin(m.origin) ? { origin: m.origin } : {}),
            ...(m.fromRef?.trim() ? { fromRef: m.fromRef.trim().slice(0, 600) } : {}),
          })),
        }))
      : [{ id: newKey(now, "seg0"), text: "", media: [] }];
  const targets = cleanTargets(draft.targets);
  const outcomes = cleanOutcomes(draft.outcomes, targets);
  const insTheme: InsTheme = isInsTheme(draft.insTheme) ? draft.insTheme : draft.insDark ? "noir" : "paper";
  const from = [...new Set((draft.from ?? []).map((r) => r.trim()).filter(Boolean))].slice(0, 40);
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
    caption: draft.caption.slice(0, 2500),
    tag: draft.tag.trim().slice(0, 40),
    pinned: draft.pinned,
    updatedAt: now,
    ...(draft.scheduledAt !== undefined ? { scheduledAt: Math.round(draft.scheduledAt) } : {}),
    ...(draft.event?.trim() ? { event: draft.event.trim().slice(0, 600) } : {}),
    ...(from.length > 0 ? { from } : {}),
    ...(outcomes.length > 0 ? { outcomes } : {}),
    ...(draft.submitted !== undefined ? { submitted: draft.submitted } : {}),
    ...(draft.withdrawn === true ? { withdrawn: true } : {}),
  };
}

/** Deterministic offline-capable splitter using X's 280-weight / 140-Hanzi boundary rules. */
export function splitTextDeterministic(title: string, text: string): readonly string[] {
  const cleanTitle = title.trim();
  const cleanBody = text.trim();
  const combined = cleanTitle && !cleanBody.startsWith(cleanTitle) ? `${cleanTitle}\n\n${cleanBody}` : cleanBody || cleanTitle;
  if (!combined) return [];
  return splitIntoXThread(combined, 264).slice(0, 12);
}
