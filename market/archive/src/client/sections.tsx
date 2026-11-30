import type { Block } from "../model.ts";

/** A document's kind as its file says: PDF or PPTX. */
export const docLabel = (b: Block): string => (b.files?.[0]?.type === "application/pdf" ? "PDF" : b.files?.[0] ? "PPTX" : "");

/** A short video's container label as its file says: MP4, MOV, or WebM. */
export function videoLabel(b: Block): string {
  const type = b.files?.[0]?.type ?? "";
  if (type === "video/quicktime") return "MOV";
  if (type === "video/webm") return "WebM";
  return type.startsWith("video/") ? "MP4" : "";
}
