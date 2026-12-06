import type { Block } from "../model.ts";

export const docLabel = (b: Block): string => (b.files?.[0]?.type === "application/pdf" ? "PDF" : b.files?.[0] ? "PPTX" : "");

export function videoLabel(b: Block): string {
  const type = b.files?.[0]?.type ?? "";
  if (type === "video/quicktime") return "MOV";
  if (type === "video/webm") return "WebM";
  return type.startsWith("video/") ? "MP4" : "";
}
