import { createHash } from "node:crypto";

export interface ManuscriptModelMessage {
  readonly role: "system" | "user" | "assistant";
  readonly content: string;
}

type Purpose = "writing" | "verification" | "translation" | "repair";

export type ManuscriptModel = (
  messages: readonly ManuscriptModelMessage[],
  maxTokens: number,
  purpose: Purpose,
  task: string,
  step: string,
) => Promise<{
  readonly text: string;
  readonly tokens: number;
  readonly cut: boolean;
  readonly calls?: readonly unknown[];
  readonly stopReason?: string;
}>;

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function formatClock(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(totalSec / 60)}:${String(totalSec % 60).padStart(2, "0")}`;
}
