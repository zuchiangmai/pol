import { createHash } from "node:crypto";
import { segsOfTokens, type TranscriptSeg } from "@pol/app-kit/kinds";
import { type VenueWork, venueAttempt } from "./billing.ts";
import { concatOggOpusParts, type SlicePartsIo, slicePartsForWindow, type VenueReelAudioSliceSource } from "./ogg.ts";
import type { VenueTranscriber } from "./pipeline.ts";
import { inspectReplay, verifyReplayAudio } from "./replay-quality.ts";
import type { StoredVenueUtterance } from "./store.ts";

interface ReplayTask {
  readonly fromMs: number;
  readonly toMs: number;
  readonly lines: readonly StoredVenueUtterance[];
  readonly sources: readonly VenueReelAudioSliceSource[];
  readonly io: SlicePartsIo;
  readonly work: VenueWork | undefined;
  readonly languages: readonly string[];
  readonly terms: readonly string[];
  readonly transcriber: VenueTranscriber;
  readonly allowed: () => boolean;
}

function rebase(timeline: readonly { wall: number; playback: number }[], lines: ReplayTask["lines"]): TranscriptSeg[] {
  let index = 0;
  return lines.map((u) => {
    while ((timeline[index + 1]?.wall ?? Infinity) <= u.wallStartMs) index++;
    const anchor = timeline[index];
    if (!anchor) throw new Error("Missing audio timeline.");
    return { t: anchor.playback + u.wallStartMs - anchor.wall, d: u.wallEndMs - u.wallStartMs, sp: u.speaker || "1", text: u.text };
  });
}

export async function prepareReplay(task: ReplayTask) {
  const timeline: { wall: number; playback: number }[] = [];
  const parts = await slicePartsForWindow(task.sources, task.fromMs, task.toMs, {
    ...task.io,
    onPart: (wall, playback) => timeline.push({ wall, playback }),
  });
  if (!(await verifyReplayAudio(parts, task.io.readBlob))) return { ok: false, reason: "audio_parts" } as const;
  const check = inspectReplay(parts, rebase(timeline, task.lines), timeline);
  if (check.ok) return { ok: true, parts, segs: check.segs, result: check.repairs ? "aligned" : "passed" } as const;
  const hold = { ok: false, reason: check.reason ?? "no_speech" } as const;
  if (!task.work || check.reason === "audio_parts" || check.reason === "audio_timeline" || !task.allowed()) return hold;
  try {
    const buffers: Uint8Array[] = [];
    for (const part of parts) {
      const audio = await task.io.readBlob(part.file);
      if (!audio) return { ok: false, reason: "audio_parts" } as const;
      buffers.push(audio);
    }
    if (!task.allowed()) return hold;
    const cut = createHash("sha256")
      .update(JSON.stringify(parts.map((p) => p.file)))
      .digest("hex");
    const tokens = await task.transcriber.transcribe(concatOggOpusParts(buffers), "audio/ogg", task.languages, {
      billing: venueAttempt(task.work, "transcribe", `replay-check-${cut}`),
      terms: task.terms,
    });
    const segs = segsOfTokens(
      tokens.map((t) => ({ text: t.text, start: t.startMs, end: t.endMs, ...(t.speaker ? { speaker: t.speaker } : {}) })),
    );
    const review = inspectReplay(parts, segs, timeline);
    if (review.ok) return { ok: true, parts, segs: review.segs, result: "retranscribed" } as const;
    return { ok: false, reason: review.reason ?? hold.reason } as const;
  } catch {
    return hold;
  }
}
