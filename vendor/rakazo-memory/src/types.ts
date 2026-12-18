import type { MemoryOperation } from "./memory-tools.ts";

export const MEMORY_INDEX_PATH = "MEMORY.md";
export const MEMORY_ARCHIVE_PATH = "ARCHIVE.md";
export const REDACTED_MARKER = "[redacted]";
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

export function initialBotMemory(name: string): string {
  return `# ${name}\n\n`;
}

export function isEmptyBotMemory(doc: { path: string; content: string }): boolean {
  if (!doc.content.trim()) return true;
  if (doc.path !== MEMORY_INDEX_PATH) return false;
  const heading = doc.content.split("\n")[0] ?? "";
  return heading.startsWith("# ") && doc.content === initialBotMemory(heading.slice(2));
}

export function omittedMemoryKilobytes(budget: MemoryPromptBudget): number {
  const bytes =
    budget.omitted.reduce((sum, entry) => sum + entry.totalBytes, 0) +
    budget.documents.reduce((sum, entry) => sum + entry.totalBytes - entry.includedBytes, 0);
  return Math.ceil(bytes / 1024);
}

export type { MemoryOperation };
