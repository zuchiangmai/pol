import { type ActionOutcome, type AppServices, local, Materials, newKey, record, s } from "@pol/app-kit";
import type { CityView } from "@pol/contract/city";
import type { ValueMap } from "@pol/zu";
import {
  type AdoptTarget,
  type DemosBlobItem,
  type DemosDeliverable,
  type DemosReceipt,
  type DemosTaskDetail,
  defaultTargetFor,
  deliverableToCleanArticleText,
  isAdoptTarget,
  isAgentRole,
  isDeliverableKind,
  isDemosReceiptTarget,
  previewDeliverable,
} from "./model.ts";
import { Receipts, receiptKeyOf } from "./units.ts";

export const LOCAL_RECEIPTS_STORE_TYPE = "demos/local-receipts";

function serializeLocalReceipt(receipt: DemosReceipt): ValueMap {
  return {
    key: receipt.key,
    cid: receipt.cid,
    by: receipt.by,
    at: receipt.at,
    job: receipt.job,
    deliverableId: receipt.deliverableId,
    ...(receipt.bot !== undefined ? { bot: receipt.bot } : {}),
    role: receipt.role,
    scope: receipt.scope,
    kind: receipt.kind,
    target: receipt.target,
    title: receipt.title,
    targetKeys: [...receipt.targetKeys],
  };
}

export function parseStoredLocalReceipt(key: string, value: ValueMap): DemosReceipt | undefined {
  const recKey = typeof value.key === "string" && value.key.trim() ? value.key.trim() : key;
  const job = typeof value.job === "string" ? value.job.trim() : "";
  const deliverableId = typeof value.deliverableId === "string" ? value.deliverableId.trim() : "";
  if (!recKey || !job || !deliverableId) return undefined;
  const role = isAgentRole(value.role) ? value.role : "general";
  const kind = isDeliverableKind(value.kind) ? value.kind : "report";
  const target = isDemosReceiptTarget(value.target) ? value.target : "post_draft";
  const targetKeys = Array.isArray(value.targetKeys)
    ? value.targetKeys.filter((k): k is string => typeof k === "string" && k.trim() !== "").slice(0, 40)
    : [];
  const bot = typeof value.bot === "string" && value.bot.trim() ? value.bot.trim() : undefined;
  return {
    key: recKey,
    cid: typeof value.cid === "string" && value.cid.trim() ? value.cid.trim() : `local:${recKey}`,
    by: typeof value.by === "string" ? value.by : "",
    at: Number(value.at ?? 0),
    pending: false,
    job,
    deliverableId,
    ...(bot !== undefined ? { bot } : {}),
    role,
    scope: "city",
    kind,
    target,
    title: typeof value.title === "string" && value.title.trim() ? value.title : "Deliverable",
    targetKeys,
  };
}

const PostMediaSchema = s.object({
  cid: s.string(200),
  mime: s.string(80),
  alt: s.optional(s.string(1000)),
  size: s.optional(s.int()),
});

const PostSegmentSchema = s.object({
  id: s.string(64),
  text: s.string(5000),
  media: s.array(PostMediaSchema, 10),
});

const PostTargetSchema = s.object({
  platform: s.oneOf("bsky", "farcaster", "x", "ins", "fb", "threads"),
  owner: s.oneOf("me", "city", "delegated"),
  holder: s.optional(s.string(256)),
  account: s.string(200),
});

const PostArticleBlockSchema = s.object({
  id: s.string(64),
  kind: s.oneOf("heading", "paragraph", "quote", "image", "divider"),
  text: s.optional(s.string(5000)),
  level: s.optional(s.int()),
  media: s.optional(PostMediaSchema),
  width: s.optional(s.oneOf("column", "wide")),
  caption: s.optional(s.string(400)),
  cite: s.optional(s.string(200)),
});

const PostDraftSchema = s.object({
  id: s.string(64),
  format: s.optional(s.oneOf("short", "article")),
  title: s.optional(s.string(300)),
  lead: s.optional(s.string(1000)),
  blocks: s.optional(s.array(PostArticleBlockSchema, 120)),
  segments: s.array(PostSegmentSchema, 25),
  targets: s.array(s.oneOf("bsky", "farcaster", "x", "ins", "fb", "threads", "garden"), 7),
  to: s.optional(s.array(PostTargetSchema, 20)),
  channel: s.string(64),
  insDark: s.boolean(),
  insTheme: s.optional(s.oneOf("paper", "noir", "sand", "emerald")),
  insCover: s.optional(s.boolean()),
  insFrame: s.optional(s.oneOf("matte", "crop")),
  xNumbered: s.optional(s.boolean()),
  caption: s.string(2500),
  tag: s.string(40),
  pinned: s.boolean(),
  updatedAt: s.int(),
});

const PostDraftStore = local("post/draft", PostDraftSchema);

const PostNoteBodySchema = s.object({
  text: s.optional(s.string(20_000)),
  segments: s.array(s.string(5000), 25),
  media: s.optional(s.array(PostMediaSchema, 20)),
});

const PostNotes = record("post/note", PostNoteBodySchema);

const BulletinNoticeBodySchema = s.object({
  title: s.optional(s.text(80)),
  text: s.string(4000),
  pinned: s.optional(s.boolean()),
});

const BulletinNotices = record("notice/post", BulletinNoticeBodySchema);

export interface AdoptResult {
  readonly adopted: true;
  readonly job: string;
  readonly deliverableId: string;
  readonly target: AdoptTarget;
  readonly keys: readonly string[];
  readonly receiptKey?: string;
}

function toMediaItem(b: DemosBlobItem): {
  readonly cid: string;
  readonly mime: string;
  readonly alt?: string;
  readonly size?: number;
} {
  return {
    cid: b.cid.slice(0, 200),
    mime: (b.mime || "image/png").slice(0, 80),
    ...(b.alt ? { alt: b.alt.slice(0, 1000) } : {}),
    ...(b.size > 0 ? { size: Math.round(b.size) } : {}),
  };
}

function isSlideImageMime(mime: string): boolean {
  const normalized = mime.trim().toLowerCase();
  return (
    normalized.startsWith("image/") ||
    normalized === "image/svg+xml" ||
    normalized === "image/png" ||
    normalized === "image/jpeg" ||
    normalized === "image/webp"
  );
}

function collectImageMediaItems(
  deliverable: DemosDeliverable,
  preview: ReturnType<typeof previewDeliverable>,
  maxItems: number,
): ReturnType<typeof toMediaItem>[] {
  const seen = new Set<string>();
  const blobs: DemosBlobItem[] = [];
  if (preview.kind === "post_article") {
    for (const block of preview.blocks) {
      if (block.kind === "image" && block.blob && block.blob.cid && !seen.has(block.blob.cid)) {
        const effectiveMime = isSlideImageMime(block.blob.mime) ? block.blob.mime : "image/png";
        seen.add(block.blob.cid);
        blobs.push({ ...block.blob, mime: effectiveMime });
      }
    }
  }
  for (const blob of deliverable.blobs) {
    if (blob.cid && !seen.has(blob.cid) && isSlideImageMime(blob.mime)) {
      seen.add(blob.cid);
      blobs.push(blob);
    }
  }
  return blobs.slice(0, maxItems).map(toMediaItem);
}

function buildArticleDraft(
  deliverable: DemosDeliverable,
  now: number,
): {
  readonly draftId: string;
  readonly value: Parameters<typeof PostDraftStore.put>[2];
} {
  const preview = previewDeliverable(deliverable);
  const draftId = newKey(now, `demos-${deliverable.id}`).slice(0, 64);

  if (preview.kind === "post_article") {
    const blocks = preview.blocks.slice(0, 120).map((b, idx) => ({
      id: newKey(now + idx + 1, `blk${idx}`).slice(0, 64),
      kind: b.kind,
      ...(b.text !== undefined ? { text: b.text.slice(0, 5000) } : {}),
      ...(b.level !== undefined ? { level: b.level } : {}),
      ...(b.cite !== undefined ? { cite: b.cite.slice(0, 200) } : {}),
      ...(b.caption !== undefined ? { caption: b.caption.slice(0, 400) } : {}),
      ...(b.width !== undefined ? { width: b.width } : {}),
      ...(b.blob !== undefined
        ? { media: toMediaItem({ ...b.blob, mime: isSlideImageMime(b.blob.mime) ? b.blob.mime : "image/png" }) }
        : {}),
    }));
    const imageBlobs = collectImageMediaItems(deliverable, preview, 10);
    const segmentText = [preview.title, preview.lead].filter(Boolean).join("\n\n").slice(0, 5000) || deliverable.title.slice(0, 5000);
    return {
      draftId,
      value: {
        id: draftId,
        format: "article",
        title: preview.title.slice(0, 300),
        lead: preview.lead.slice(0, 1000),
        ...(blocks.length > 0 ? { blocks } : {}),
        segments: [
          {
            id: newKey(now, "seg0").slice(0, 64),
            text: segmentText,
            media: imageBlobs,
          },
        ],
        targets: [],
        to: [],
        channel: "zuzalu",
        insDark: false,
        insTheme: "paper",
        insCover: true,
        insFrame: "matte",
        xNumbered: false,
        caption: (preview.lead || deliverable.summary).slice(0, 2500),
        tag: "",
        pinned: false,
        updatedAt: now,
      },
    };
  }

  const fallbackText =
    preview.kind === "bulletin_notice"
      ? [preview.title, preview.text].filter(Boolean).join("\n\n")
      : preview.kind === "report"
        ? preview.text
        : preview.kind === "plugin_actions"
          ? preview.actions.map((act) => `${act.app}.${act.command} ${JSON.stringify(act.args)}`).join("\n")
          : preview.items.map((item) => [item.title, item.url, item.text].filter(Boolean).join("\n")).join("\n\n");

  return {
    draftId,
    value: {
      id: draftId,
      format: "article",
      title: deliverable.title.slice(0, 300),
      lead: deliverable.summary.slice(0, 1000),
      blocks: [
        {
          id: newKey(now + 1, "blk0").slice(0, 64),
          kind: "paragraph",
          text: (fallbackText || deliverable.summary).slice(0, 5000),
        },
      ],
      segments: [
        {
          id: newKey(now, "seg0").slice(0, 64),
          text: (fallbackText || deliverable.title).slice(0, 5000),
          media: collectImageMediaItems(deliverable, preview, 10),
        },
      ],
      targets: [],
      to: [],
      channel: "zuzalu",
      insDark: false,
      insTheme: "paper",
      insCover: true,
      insFrame: "matte",
      xNumbered: false,
      caption: deliverable.summary.slice(0, 2500),
      tag: "",
      pinned: false,
      updatedAt: now,
    },
  };
}

export async function adoptDeliverable(input: {
  readonly store: AppServices["store"];
  readonly data: AppServices["data"];
  readonly city: CityView;
  readonly now: number;
  readonly task: DemosTaskDetail;
  readonly deliverable: DemosDeliverable;
  readonly target?: AdoptTarget;
  readonly onLocalReceipt?: (receipt: DemosReceipt) => void;
}): Promise<ActionOutcome<AdoptResult>> {
  const { store, data, city, now, task, deliverable } = input;
  if (input.target !== undefined && !isAdoptTarget(input.target)) {
    return {
      ok: false,
      error: {
        code: "invalid",
        field: "target",
        retryable: false,
        messageKey: "Choose a valid deliverable and destination.",
      },
    };
  }
  if (deliverable.kind === "plugin_actions" && input.target === undefined) {
    return {
      ok: false,
      error: {
        code: "invalid",
        field: "target",
        retryable: false,
        messageKey: "Run proposed plugin actions via runAction, or choose Post drafts or Archive.",
      },
    };
  }
  const target: AdoptTarget = input.target ?? defaultTargetFor(deliverable.kind);
  const me = city.me ?? "";
  const cityDid = city.did;
  const cityClosed = city.closed !== undefined;
  const isCoordinator = me !== "" && city.holders.coordinator.includes(me);

  if (!isCoordinator || !cityDid) {
    return {
      ok: false,
      error: {
        code: "forbidden",
        retryable: false,
        messageKey: "Only coordinators can use Assistant.",
      },
    };
  }

  if (target !== "post_draft" && cityClosed) {
    return {
      ok: false,
      error: {
        code: "forbidden",
        retryable: false,
        messageKey: "This city is closed to new records.",
        nextStep: "Save to Post drafts locally instead.",
      },
    };
  }

  const keys: string[] = [];
  const preview = previewDeliverable(deliverable);

  if (target === "post_draft") {
    const { draftId, value } = buildArticleDraft(deliverable, now);
    await PostDraftStore.put(data, draftId, value);
    keys.push(draftId);
  } else if (target === "post_note") {
    const noteKey = newKey(now, `note-${deliverable.id}`);
    const fullText =
      preview.kind === "post_article"
        ? deliverableToCleanArticleText(deliverable).slice(0, 20_000)
        : preview.kind === "bulletin_notice"
          ? [preview.title, preview.text].filter(Boolean).join("\n\n")
          : preview.kind === "report"
            ? [preview.title, preview.text].filter(Boolean).join("\n\n")
            : preview.kind === "plugin_actions"
              ? preview.actions.map((act) => `${act.app}.${act.command} ${JSON.stringify(act.args)}`).join("\n")
              : preview.items.map((item) => [item.title, item.url, item.text].filter(Boolean).join("\n")).join("\n\n");
    const segText = (fullText || deliverable.title).slice(0, 5000);
    const media = collectImageMediaItems(deliverable, preview, 20);
    await PostNotes.put(store, {
      key: noteKey,
      to: cityDid,
      body: {
        text: (fullText || deliverable.title).slice(0, 20_000),
        segments: [segText],
        ...(media.length > 0 ? { media } : {}),
      },
    });
    keys.push(noteKey);
  } else if (target === "archive_item") {
    if (preview.kind === "archive_batch") {
      for (let i = 0; i < preview.items.length; i++) {
        const item = preview.items[i];
        if (!item) continue;
        const itemKey = newKey(now + i, `arc-${deliverable.id}-${i}`);
        await Materials.put(store, {
          key: itemKey,
          to: cityDid,
          body: {
            kind: item.itemKind,
            title: (item.title || deliverable.title || "Untitled").slice(0, 120),
            ...(item.url ? { url: item.url.slice(0, 2000) } : {}),
            ...(item.text ? { text: item.text.slice(0, 20_000) } : {}),
            ...(item.about ? { about: item.about.slice(0, 1000) } : {}),
            ...(item.desc ? { desc: item.desc.slice(0, 400) } : {}),
            ...(item.tags.length > 0 ? { tags: [...item.tags] } : {}),
          },
        });
        keys.push(itemKey);
      }
    } else {
      const itemKey = newKey(now, `arc-${deliverable.id}`);
      const noteText =
        preview.kind === "report"
          ? preview.text
          : preview.kind === "post_article"
            ? deliverableToCleanArticleText(deliverable).slice(0, 20_000)
            : preview.kind === "plugin_actions"
              ? preview.actions.map((act) => `${act.app}.${act.command} ${JSON.stringify(act.args)}`).join("\n")
              : [preview.title, preview.text].filter(Boolean).join("\n\n");
      const tags = preview.kind === "report" ? preview.tags : [];
      await Materials.put(store, {
        key: itemKey,
        to: cityDid,
        body: {
          kind: "note",
          title: (deliverable.title || "Report").slice(0, 120),
          text: (noteText || deliverable.summary).slice(0, 20_000),
          ...(deliverable.summary ? { about: deliverable.summary.slice(0, 1000) } : {}),
          ...(tags.length > 0 ? { tags: [...tags] } : {}),
        },
      });
      keys.push(itemKey);
    }
  } else if (target === "bulletin_notice") {
    const noticeKey = newKey(now, `notice-${deliverable.id}`);
    const noticeTitle =
      preview.kind === "bulletin_notice" ? preview.title : deliverable.title.trim() ? deliverable.title.trim().slice(0, 80) : undefined;
    const noticeText =
      preview.kind === "bulletin_notice"
        ? preview.text
        : preview.kind === "report"
          ? preview.text.slice(0, 4000)
          : preview.kind === "post_article"
            ? deliverableToCleanArticleText(deliverable).slice(0, 4000)
            : deliverable.summary.slice(0, 4000);
    const pinned = preview.kind === "bulletin_notice" ? preview.pinned : false;
    await BulletinNotices.put(store, {
      key: noticeKey,
      to: cityDid,
      body: {
        ...(noticeTitle ? { title: noticeTitle.slice(0, 80) } : {}),
        text: (noticeText || deliverable.title || "Notice").slice(0, 4000),
        ...(pinned ? { pinned: true } : {}),
      },
    });
    keys.push(noticeKey);
  }

  const receiptKey = receiptKeyOf(task.job, deliverable.id, target);
  const receiptTitle = (deliverable.title || task.ask || "Deliverable").slice(0, 300);
  const receiptTargetKeys = keys.map((k) => k.slice(0, 200)).slice(0, 40);
  const shouldPublishPublicReceipt = task.scope === "city" && target !== "post_draft" && me !== "" && cityDid !== "" && !cityClosed;

  if (shouldPublishPublicReceipt) {
    await Receipts.put(store, {
      key: receiptKey,
      to: cityDid,
      body: {
        job: task.job.slice(0, 120),
        deliverableId: deliverable.id.slice(0, 120),
        ...(task.bot ? { bot: task.bot.slice(0, 80) } : {}),
        role: task.role,
        scope: task.scope,
        kind: deliverable.kind,
        target,
        title: receiptTitle,
        targetKeys: receiptTargetKeys,
      },
    });
  } else {
    const localReceipt: DemosReceipt = {
      key: receiptKey,
      cid: `local:${receiptKey}`,
      by: me,
      at: now,
      pending: false,
      job: task.job.slice(0, 120),
      deliverableId: deliverable.id.slice(0, 120),
      ...(task.bot ? { bot: task.bot.slice(0, 80) } : {}),
      role: task.role,
      scope: task.scope,
      kind: deliverable.kind,
      target,
      title: receiptTitle,
      targetKeys: receiptTargetKeys,
    };
    input.onLocalReceipt?.(localReceipt);
    await data.write(LOCAL_RECEIPTS_STORE_TYPE, receiptKey, serializeLocalReceipt(localReceipt)).catch(() => {});
  }

  return {
    ok: true,
    data: {
      adopted: true,
      job: task.job,
      deliverableId: deliverable.id,
      target,
      keys,
      receiptKey,
    },
  };
}

export async function recordPluginActionReceipt(input: {
  readonly data: AppServices["data"];
  readonly city: CityView;
  readonly now: number;
  readonly job: string;
  readonly bot: string;
  readonly role: DemosTaskDetail["role"];
  readonly scope: DemosTaskDetail["scope"];
  readonly deliverableId: string;
  readonly title: string;
  readonly targetKeys: readonly string[];
  readonly onLocalReceipt?: (receipt: DemosReceipt) => void;
}): Promise<string> {
  const me = input.city.me ?? "";
  const receiptKey = receiptKeyOf(input.job, input.deliverableId, "plugin_command");
  const localReceipt: DemosReceipt = {
    key: receiptKey,
    cid: `local:${receiptKey}`,
    by: me,
    at: input.now,
    pending: false,
    job: input.job.slice(0, 120),
    deliverableId: input.deliverableId.slice(0, 120),
    ...(input.bot ? { bot: input.bot.slice(0, 80) } : {}),
    role: input.role,
    scope: input.scope,
    kind: "plugin_actions",
    target: "plugin_command",
    title: (input.title || "Plugin Action").slice(0, 300),
    targetKeys: input.targetKeys.map((k) => k.slice(0, 200)).slice(0, 40),
  };
  input.onLocalReceipt?.(localReceipt);
  await input.data.write(LOCAL_RECEIPTS_STORE_TYPE, receiptKey, serializeLocalReceipt(localReceipt)).catch(() => {});
  return receiptKey;
}
