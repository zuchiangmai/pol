import { useCallback, useLayoutEffect, useRef } from "react";
import type { DemosTaskDetail } from "../model.ts";
import type { DemosAssistantTurn, DemosHomeTurn } from "../turns.ts";
import type { DemosFace } from "./shared.ts";

interface Pending {
  sent: number;
  previous?: string | undefined;
  turn?: string;
  visible?: boolean;
  finalVisible?: boolean;
  ended?: boolean;
}

function measure(stage: string, sent: number, detail: Record<string, unknown>) {
  const name = `pol:agent:${stage}`;
  performance.clearMeasures(name);
  performance.measure(name, { start: sent, detail });
}

export function useTurnTiming(
  task: DemosTaskDetail | undefined,
  latest: DemosHomeTurn | undefined,
  dispatch: DemosFace["dispatch"],
  steer: DemosFace["steer"],
) {
  const pending = useRef<Pending | undefined>(undefined);
  const reply = useRef<HTMLDivElement>(null);
  const begin = async <T extends { ok: boolean }>(send: () => Promise<T>) => {
    const current = { sent: performance.now(), previous: task?.timing?.turn };
    pending.current = current;
    const result = await send();
    if (!result.ok && current === pending.current) {
      pending.current = undefined;
      measure("end", current.sent, { outcome: "failed" });
    }
    return result;
  };
  const timing = task?.timing;
  const outcome = task?.state;
  const streaming = latest?.kind === "assistant" && latest.text.trim() && latest.seq > (timing?.seq ?? 0) ? latest.streaming : undefined;
  const phase = latest?.kind === "assistant" ? latest.replyPhase : undefined;
  useLayoutEffect(() => {
    const current = pending.current;
    if (!current || !timing || timing.turn === current.previous || (current.turn && current.turn !== timing.turn)) return;
    const { turn, acceptedMs, snapshotMs } = timing;
    if (!current.turn) {
      current.turn = turn;
      measure("snapshot", current.sent, { turn, acceptedMs, snapshotMs });
    }
    if (!current.ended && outcome && ["done", "failed", "stopped", "waiting_approval"].includes(outcome)) {
      current.ended = true;
      measure("end", current.sent, { turn, outcome, snapshotMs });
    }
    const node = reply.current;
    if ((current.visible && (phase !== "final" || current.finalVisible)) || streaming === undefined || !node) return;
    const received = performance.now();
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        if (pending.current !== current || !node.isConnected || document.visibilityState === "hidden" || !node.textContent?.trim()) return;
        const bounds = node.getBoundingClientRect();
        if (bounds.bottom < 0 || bounds.top >= window.innerHeight) return;
        const detail = { turn, streaming, phase, snapshotMs, renderMs: Math.round(performance.now() - received) };
        if (!current.visible) measure("frame", current.sent, detail);
        current.visible = true;
        if (phase === "final" && !current.finalVisible) {
          current.finalVisible = true;
          measure("final-frame", current.sent, detail);
        }
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [timing, outcome, streaming, phase]);
  const reportLiveFrame = useCallback(
    (node: HTMLDivElement | null, liveTurn: DemosAssistantTurn | undefined): (() => void) | undefined => {
      const current = pending.current;
      if (!current || !timing || timing.turn === current.previous || (current.turn && current.turn !== timing.turn)) return undefined;
      const { turn, acceptedMs, snapshotMs } = timing;
      if (!current.turn) {
        current.turn = turn;
        measure("snapshot", current.sent, { turn, acceptedMs, snapshotMs });
      }
      if (current.visible || !liveTurn || !liveTurn.text.trim() || !node) return undefined;
      const received = performance.now();
      let frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          if (pending.current !== current || !node.isConnected || document.visibilityState === "hidden" || !node.textContent?.trim())
            return;
          const bounds = node.getBoundingClientRect();
          if (bounds.bottom < 0 || bounds.top >= window.innerHeight) return;
          const detail = {
            turn,
            streaming: true,
            phase: liveTurn.replyPhase,
            snapshotMs,
            renderMs: Math.round(performance.now() - received),
          };
          if (!current.visible) measure("frame", current.sent, detail);
          current.visible = true;
        });
      });
      return () => cancelAnimationFrame(frame);
    },
    [timing],
  );
  return {
    reply,
    reportLiveFrame,
    dispatch: (input: Parameters<typeof dispatch>[0]) => begin(() => dispatch(input)),
    steer: (input: Parameters<typeof steer>[0]) =>
      task?.state === "running" || task?.state === "queued" ? steer(input) : begin(() => steer(input)),
  };
}
