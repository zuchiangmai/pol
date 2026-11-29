import type { Block } from "../model.ts";

/** A document's kind as its file says: PDF or PPTX. */
export const docLabel = (b: Block): string => (b.files?.[0]?.type === "application/pdf" ? "PDF" : b.files?.[0] ? "PPTX" : "");
