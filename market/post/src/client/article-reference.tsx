import type { MaterialItem, MediaAttachment } from "../model.ts";

export const DRAG_MATERIAL_MIME = "application/x-pol-article-item";

type DraggedArchivePayload =
  | { readonly kind: "media"; readonly media: MediaAttachment; readonly caption?: string }
  | { readonly kind: "quote"; readonly text: string; readonly cite?: string; readonly fromRef?: string }
  | { readonly kind: "text"; readonly text: string; readonly fromRef?: string };

export function decodeDragPayload(dt: DataTransfer | null): DraggedArchivePayload | undefined {
  if (!dt) return undefined;
  const raw = dt.getData(DRAG_MATERIAL_MIME);
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as DraggedArchivePayload;
    if (parsed && typeof parsed === "object" && "kind" in parsed) return parsed;
  } catch {}
  return undefined;
}

function isCameraFilename(raw: string): boolean {
  return /^(IMG|DSC|PXL|MOV|VID|MVI|Screenshot|CleanShot)[-_ ]?\d+/i.test(raw.trim());
}

export function cleanMaterialDisplayTitle(item: MaterialItem): string {
  const raw = item.title.trim();
  const contextTitle = (item.eventTitle || item.channelTitle || "").trim();
  if (isCameraFilename(raw) && contextTitle) return contextTitle;
  return raw;
}

export function mediaAttachmentFromItem(item: MaterialItem): MediaAttachment | undefined {
  const cid = item.cid ?? item.fileCid;
  if (!cid) return undefined;
  return {
    cid,
    mime: item.mime ?? item.fileMime ?? (item.kind === "video" ? "video/mp4" : "image/jpeg"),
    alt: cleanMaterialDisplayTitle(item),
    origin: item.source === "private" ? "pod" : "archive",
    fromRef: item.ref,
    ...(item.posterCid ? { posterCid: item.posterCid, ...(item.posterMime ? { posterMime: item.posterMime } : {}) } : {}),
    ...(item.durationMs !== undefined ? { durationMs: item.durationMs } : {}),
    ...(item.width !== undefined ? { width: item.width } : {}),
    ...(item.height !== undefined ? { height: item.height } : {}),
    ...(item.size !== undefined ? { size: item.size } : {}),
  };
}
