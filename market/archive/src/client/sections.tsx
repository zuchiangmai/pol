import { presentationFile, presentationLabel } from "@pol/app-kit";
import type { Block } from "../model.ts";

export function docLabel(b: Block): string {
  const file = b.files?.[0];
  const format = file && presentationFile(file);
  return format ? presentationLabel(format) : "";
}

export function videoLabel(b: Block): string {
  const type = b.files?.[0]?.type ?? "";
  if (type === "video/quicktime") return "MOV";
  if (type === "video/webm") return "WebM";
  return type.startsWith("video/") ? "MP4" : "";
}
