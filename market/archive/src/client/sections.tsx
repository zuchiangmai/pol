/* A document's kind, which the wall, the block page and an event's materials write. (A set's 「活动和专题」 after its
   wall is space.tsx's SetPart.) */
import type { Block } from "../model.ts";

/** A document's kind as its file says: PDF or PPTX. */
export const docLabel = (b: Block): string => (b.files?.[0]?.type === "application/pdf" ? "PDF" : b.files?.[0] ? "PPTX" : "");
