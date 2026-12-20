import type { JobControls } from "./control.ts";
import type { AgentStore } from "./store.ts";

export const SYNTHETIC_TOOL_IMAGE_CONTENT = "Attached images from tool results.";

export const OMITTED_TOOL_IMAGE_CONTENT = "[Earlier tool image omitted from context to preserve window budget.]";

export function isSyntheticToolImageMessage(msg: { readonly role: string; readonly content: string }): boolean {
  return msg.role === "user" && (msg.content === SYNTHETIC_TOOL_IMAGE_CONTENT || msg.content === OMITTED_TOOL_IMAGE_CONTENT);
}

export interface TurnEnvelopeMessage {
  readonly role: string;
  readonly content: string;
}

export class TurnEnvelopeStore {
  private readonly controls: JobControls;
  private readonly store: AgentStore;

  constructor(controls: JobControls, store: AgentStore) {
    this.controls = controls;
    this.store = store;
  }

  get(jobId: string, userIndex: number): string | undefined {
    return this.controls.get(jobId)?.envelopes?.[userIndex];
  }

  sealOrReplay(jobId: string, userIndex: number, computeSuffix: () => string): string {
    if (!Number.isSafeInteger(userIndex) || userIndex < 0) throw new RangeError("userIndex must be a non-negative safe integer.");
    const existing = this.get(jobId, userIndex);
    if (existing !== undefined) return existing;
    const suffix = computeSuffix();
    if (!this.controls.get(jobId)?.job) return suffix;
    return this.store.transaction(() => {
      const turn = this.controls.edit(jobId);
      turn.envelopes ??= {};
      turn.envelopes[userIndex] ??= suffix;
      return turn.envelopes[userIndex];
    });
  }

  applySealedEnvelopes<T extends TurnEnvelopeMessage>(jobId: string, messages: readonly T[], computeCurrentSuffix: () => string): T[] {
    const isUser = (message: T) => message.role === "user" && !isSyntheticToolImageMessage(message);
    const last = messages.findLastIndex(isUser);
    if (last < 0) return [...messages];
    const latest = this.sealOrReplay(jobId, last, computeCurrentSuffix);
    const saved = this.controls.get(jobId)?.envelopes;
    return messages.map((message, index) => {
      if (!isUser(message)) return message;
      const suffix = index === last ? latest : saved?.[index];
      return suffix ? { ...message, content: message.content + suffix } : message;
    });
  }

  deleteJob(jobId: string): number {
    const saved = this.controls.get(jobId)?.envelopes;
    if (!saved) return 0;
    return this.store.transaction(() => {
      delete this.controls.edit(jobId).envelopes;
      return Object.keys(saved).length;
    });
  }
}
