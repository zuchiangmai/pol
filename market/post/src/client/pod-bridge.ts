// Client-side bridge between `@pol/app-vault` (`model.vault`, Personal Pod / Vault)
// and `@pol-market/post`: projects the resident's Personal Pod entries, groups,
// and cached media blobs into `PostPodView`, and resolves full text + CID attachments
// on demand via `vaultModel.inspectEntry` / `vaultModel.inspectRecord` without
// cross-importing runtime code.

import type { Source } from "@pol/app-kit";
import { cell } from "@pol/app-kit";
import type { VaultEntryItem, VaultGroup, VaultMediaItem, VaultModel, VaultSnapshot } from "@pol/app-vault";
import type { MaterialItem, MediaAttachment } from "../model.ts";
import { splitIntoXThread } from "../x-text.ts";

export interface PostPodView {
  readonly available: boolean;
  readonly groups: readonly VaultGroup[];
  readonly entries: readonly VaultEntryItem[];
  readonly mediaItems: readonly VaultMediaItem[];
}

export const EMPTY_POD_VIEW: PostPodView = {
  available: false,
  groups: [],
  entries: [],
  mediaItems: [],
};

export interface ResolvedPodContent {
  readonly title: string;
  readonly text: string;
  readonly media: readonly MediaAttachment[];
  readonly eventRef?: string;
  readonly fromRef: string;
}

function isPlainObj(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function extractBodyText(body: Record<string, unknown>, fallbackTitle: string): string {
  if (Array.isArray(body.segments)) {
    const joined = body.segments.filter((x): x is string => typeof x === "string" && x.trim() !== "").join("\n\n");
    if (joined) return joined;
  }
  for (const key of ["text", "body", "content", "about", "summary", "desc", "note", "url"]) {
    const val = body[key];
    if (typeof val === "string" && val.trim() !== "") return val.trim();
  }
  return fallbackTitle;
}

function toPodView(snap: VaultSnapshot): PostPodView {
  return {
    available: true,
    groups: snap.groups,
    // Skip post's own internal draft/slot bookkeeping entries in the Pod picker so creators see real content.
    entries: snap.entries.filter(
      (e) => !e.sub.startsWith("发布 · draft") && !e.sub.startsWith("发布 · prefs") && !e.sub.startsWith("发布 · mat-prefs"),
    ),
    mediaItems: snap.media.items.filter((m) => m.mime.startsWith("image/")),
  };
}

/** Creates a reactive `Source<PostPodView>` tracking `model.vault` when installed on the device. */
export function createPodSource(getVault: () => VaultModel | undefined, registerCleanup: (off: () => void) => void): Source<PostPodView> {
  const initial = getVault()?.sources.vault.getSnapshot();
  const out = cell<PostPodView>(initial ? toPodView(initial) : EMPTY_POD_VIEW);
  const vault = getVault();
  if (vault) {
    const off = vault.sources.vault.subscribe(() => {
      const next = vault.sources.vault.getSnapshot();
      out.set(toPodView(next));
    });
    registerCleanup(off);
  }
  return out;
}

/** Resolves full text and image `CID`s from a `@pol/app-vault` entry (`rec:...`, `data:...`, `box:...`, or `media:<cid>:<mime>`). */
export async function resolvePodEntryContent(vault: VaultModel | undefined, entryId: string): Promise<ResolvedPodContent | undefined> {
  if (entryId.startsWith("media:")) {
    const [, cid = "", rawMime = "image/jpeg"] = entryId.split(":");
    if (!cid) return undefined;
    return {
      title: "Pod 图片素材",
      text: "",
      media: [{ cid, mime: decodeURIComponent(rawMime), origin: "pod", fromRef: entryId }],
      fromRef: entryId,
    };
  }
  if (!vault) return undefined;

  const snap = vault.sources.vault.getSnapshot();
  const detail = await vault.inspectEntry(entryId);
  if (!detail) return undefined;

  let text = "";
  let eventRef: string | undefined;
  const media: MediaAttachment[] = [];

  if (entryId.startsWith("rec:")) {
    const recCid = entryId.slice(4);
    const matchedMedia = snap.media.items.filter((m) => m.recordId === recCid && m.mime.startsWith("image/"));
    for (const m of matchedMedia.slice(0, 4)) {
      media.push({ cid: m.cid, mime: m.mime, alt: detail.title, origin: "pod", fromRef: detail.ref });
    }
    const rawRec = await vault.inspectRecord(recCid);
    if (isPlainObj(rawRec) && isPlainObj(rawRec.body)) {
      text = extractBodyText(rawRec.body, detail.title);
      if (typeof rawRec.body.event === "string" && rawRec.body.event.trim()) {
        eventRef = rawRec.body.event.trim();
      }
    }
  } else {
    try {
      const parsed: unknown = JSON.parse(detail.json);
      if (isPlainObj(parsed)) {
        const inner = isPlainObj(parsed.value) ? parsed.value : parsed;
        text = extractBodyText(inner, detail.title);
        if (typeof inner.cid === "string" && inner.cid.trim()) {
          const mime = typeof inner.mime === "string" && inner.mime.startsWith("image/") ? inner.mime : "image/jpeg";
          media.push({ cid: inner.cid.trim(), mime, alt: detail.title, origin: "pod", fromRef: detail.ref });
        }
      }
    } catch {
      // Fall back to detail rows below.
    }
  }

  if (!text) {
    const bodyRow = detail.rows.find((r) => r.value.length > 8 && !r.value.startsWith("did:zu:") && !r.value.startsWith("baf"));
    text = bodyRow?.value ?? detail.title;
  }

  return {
    title: detail.title,
    text,
    media,
    ...(eventRef ? { eventRef } : {}),
    fromRef: detail.ref || entryId,
  };
}

/** Converts resolved Pod content into multi-segment thread chunks when long. */
export function resolvedPodToSeedSegments(resolved: ResolvedPodContent): readonly {
  readonly text: string;
  readonly media?: readonly MediaAttachment[];
}[] {
  const full =
    resolved.title && resolved.text && !resolved.text.startsWith(resolved.title) && resolved.text.length > 140
      ? `${resolved.title}\n\n${resolved.text}`
      : resolved.text || resolved.title;
  const pieces = full.length > 140 ? splitIntoXThread(full, 264).slice(0, 10) : [full];
  return pieces.map((piece, idx) => ({
    text: piece,
    ...(idx === 0 && resolved.media.length > 0 ? { media: resolved.media } : {}),
  }));
}

export function podMediaToMaterialItem(m: VaultMediaItem): MaterialItem {
  return {
    id: `media:${m.cid}:${encodeURIComponent(m.mime)}`,
    ref: `pod:media:${m.cid}`,
    source: "pod",
    kind: "image",
    title: `${m.word} · ${m.cid.slice(-6)}`,
    excerpt: m.local ? "已在本机缓存" : "云端文件",
    cid: m.cid,
    mime: m.mime,
    at: m.at,
  };
}
