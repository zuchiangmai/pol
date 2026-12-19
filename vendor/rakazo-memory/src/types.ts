export const MEMORY_INDEX_PATH = "MEMORY.md";
export const INBOUND_PAYLOAD_TAG = "untrusted_delivery_payload";

export type MemoryScope = "bot" | "user" | "member";

export type MemoryPromptDocumentUse = {
  scope: MemoryScope;
  path: string;
  revision: number;
  totalBytes: number;
  includedBytes: number;
  truncated: boolean;
};

export type MemoryPromptBudget = {
  limitBytes: number;
  usedBytes: number;
  documents: MemoryPromptDocumentUse[];
  omitted: MemoryPromptDocumentUse[];
};
