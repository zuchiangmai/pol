import type { RoutedChatRequest } from "@pol/svc-kit";
import { sha256, toHex, utf8 } from "@pol/zu";

type Stage = "execution" | "capacity" | "sandbox" | "ready" | "tool" | "toolEnd" | "checkpoint" | "saved" | "final" | "artifact" | "draft";
type Outcome = "done" | "failed" | "stopped" | "queued" | "waiting" | "waiting_approval" | "cancelled" | "interrupted" | "running";
type Attempt = NonNullable<RoutedChatRequest["onAttempt"]>;
interface Details {
  reason?: string;
  operation?: string;
  bytes?: number;
  durationMs?: number;
}

export interface TurnTiming {
  mark(stage: Stage, details?: Details): void;
  finish(outcome: Outcome): void;
  attempt?: Attempt;
}

const reasons = new Set(["tool", "materials", "compatibility", "capacity", "timeout"]);
const operations = new Set(["create", "reuse", "restore", "coding", "plugin", "host", "archive", "reference"]);
const disabled: TurnTiming = { mark() {}, finish() {} };

export function startTurnTiming(jobId: string, seq: number, receivedAt = performance.now()): TurnTiming {
  if (process.env.POL_AGENT_TIMING !== "1") return disabled;
  const turn = toHex(sha256(utf8(`${jobId}:${seq}`))).slice(0, 16);
  let ended = false;
  let attempt = 0;
  let attemptAt = 0;
  function record(stage: string, fields: Record<string, unknown>, now = performance.now()) {
    if (ended) return;
    console.info(JSON.stringify({ source: "agent", turn, stage, ms: Math.max(0, Math.round(now - receivedAt)), ...fields }));
  }
  record("received", {}, receivedAt);
  return {
    mark(stage, details = {}) {
      const { reason, operation, bytes, durationMs } = details;
      record(stage, {
        ...(reason && reasons.has(reason) ? { reason } : {}),
        ...(operation && operations.has(operation) ? { operation } : {}),
        ...(bytes !== undefined && Number.isSafeInteger(bytes) && bytes >= 0 ? { bytes } : {}),
        ...(durationMs !== undefined && Number.isFinite(durationMs) && durationMs >= 0 ? { durationMs: Math.round(durationMs) } : {}),
        ...(stage === "draft" && attempt ? { attempt } : {}),
      });
    },
    attempt(phase) {
      const now = performance.now();
      if (phase === "start") {
        attempt++;
        attemptAt = now;
      }
      record("model", { attempt, phase, durationMs: Math.round(now - attemptAt) }, now);
    },
    finish(outcome) {
      record("end", { outcome });
      ended = true;
    },
  };
}
