// Long pauses, found the way Auto-Editor's audio method finds silence (github.com/WyattBlue/auto-editor, public
// domain): each track's loudness per short frame against a threshold, and a stretch counts when it lasts long
// enough. Here a stretch counts only when every track of a recording session is quiet together, and shortening a
// pause keeps a little of it on each side (Auto-Editor's margin). Pure: the page passes the tracks' levels in.

import { episodeTimeOf } from "./edit.ts";
import type { Clip, EpisodeDraft, PauseRule, SessionSpan } from "./model.ts";

/** The rule an episode starts with: nobody speaks for 1.5 s; shortening leaves 0.6 s. */
export const PAUSE_RULE: PauseRule = { minMs: 1500, keepMs: 600 };
/** What the person can choose: how long a pause must be, and how much of it to keep. */
export const PAUSE_MIN_CHOICES = [1000, 1500, 2000, 3000] as const;
export const PAUSE_KEEP_CHOICES = [300, 600, 1000] as const;

export const pauseRuleOk = (r: PauseRule): boolean =>
  (PAUSE_MIN_CHOICES as readonly number[]).includes(r.minMs) &&
  (PAUSE_KEEP_CHOICES as readonly number[]).includes(r.keepMs) &&
  r.keepMs < r.minMs;

/**
 * A track's level under which it is quiet, on the waveform's scale (0 to 100, the loudest sample in a frame times
 * 100): Auto-Editor's default audio threshold, 0.04 of full scale.
 */
export const QUIET_LEVEL = 4;

/** How a long pause is named in `EpisodeDraft.skippedPauses`: its session and where it starts. */
export const pauseKey = (p: SessionSpan): string => `${p.session}@${p.fromMs}`;

/**
 * Whether one moment is quiet, from the level of every track that can be heard at it (0 to 100, see QUIET_LEVEL).
 * A long pause is a run of quiet moments.
 */
export function quietAt(levels: readonly number[]): boolean {
  // Every track heard is under the threshold; with none heard (all muted), the moment is quiet too.
  return levels.every((level) => level < QUIET_LEVEL);
}

/**
 * The long pauses of every session the episode plays, in session time, from each voice track's levels (`waves`:
 * cid to one level per `frameMs`). A muted track, or a muted stretch of one, is quiet. Quiet at a session's very
 * start or end is left alone: that is the lead-in and the tail, not a pause. Undefined while a track is still being
 * read.
 */
export function findPauses(
  draft: EpisodeDraft,
  waves: ReadonlyMap<string, readonly number[]>,
  frameMs: number,
  rule: PauseRule = draft.pauseRule ?? PAUSE_RULE,
): readonly SessionSpan[] | undefined {
  const played = new Set(draft.clips.map((c) => c.session));
  const out: SessionSpan[] = [];
  for (const session of draft.sessions) {
    if (!played.has(session.id)) continue;
    const voices = draft.assets.filter((a) => a.kind === "voice" && a.session === session.id);
    if (voices.some((a) => !waves.has(a.cid))) return undefined;
    const heard = voices
      .filter((a) => !a.muted)
      .map((a) => ({ asset: a, wave: waves.get(a.cid) ?? [], mutes: draft.mutes.filter((m) => m.asset === a.id) }));
    const frames = Math.ceil(session.durationMs / frameMs);
    let start = -1;
    for (let f = 0; f <= frames; f++) {
      const at = f * frameMs;
      const quiet =
        f < frames &&
        quietAt(
          heard.map(({ asset, wave, mutes }) => {
            const local = at - asset.offsetMs;
            if (local < 0 || mutes.some((m) => at >= m.fromMs && at < m.toMs)) return 0;
            return wave[Math.floor(local / frameMs)] ?? 0;
          }),
        );
      if (quiet && start < 0) start = f;
      if (!quiet && start >= 0) {
        const span = { session: session.id, fromMs: start * frameMs, toMs: Math.min(session.durationMs, f * frameMs) };
        if (start > 0 && f < frames && span.toMs - span.fromMs >= rule.minMs) out.push(span);
        start = -1;
      }
    }
  }
  return out;
}

/** The part of a pause that shortening cuts: all but `keepMs`, half of it kept on each side. */
export function innerOf(p: SessionSpan, keepMs: number): SessionSpan {
  const half = Math.round(keepMs / 2);
  return { session: p.session, fromMs: p.fromMs + half, toMs: p.toMs - half };
}

/** How much of a session stretch the episode plays. */
function playedMs(clips: readonly Clip[], span: SessionSpan): number {
  let n = 0;
  for (const c of clips) {
    if (c.session !== span.session) continue;
    n += Math.max(0, Math.min(c.toMs, span.toMs) - Math.max(c.fromMs, span.fromMs));
  }
  return n;
}

export interface PauseSuggestion {
  readonly key: string;
  readonly pause: SessionSpan;
  /** What accepting it cuts. */
  readonly inner: SessionSpan;
  /** Where the pause starts in the episode. */
  readonly atMs: number;
  /** `open`: still to be decided; `done`: shortened (its inner part is cut, its edges still play). */
  readonly state: "open" | "done";
}

/**
 * The long pauses as suggestions, in episode order: open while the episode plays all of one and it was not skipped,
 * done once its inner part is cut and its edges still play. A pause the person cut some other way is not listed.
 */
export function suggestionsOf(
  draft: EpisodeDraft,
  pauses: readonly SessionSpan[],
  rule: PauseRule = draft.pauseRule ?? PAUSE_RULE,
): readonly PauseSuggestion[] {
  const skipped = new Set(draft.skippedPauses ?? []);
  const out: PauseSuggestion[] = [];
  for (const pause of pauses) {
    const key = pauseKey(pause);
    const inner = innerOf(pause, rule.keepMs);
    const atMs = episodeTimeOf(draft.clips, pause.session, pause.fromMs);
    const edges =
      atMs !== undefined &&
      playedMs(draft.clips, { ...pause, toMs: inner.fromMs }) === inner.fromMs - pause.fromMs &&
      playedMs(draft.clips, { ...pause, fromMs: inner.toMs }) === pause.toMs - inner.toMs;
    if (!edges) continue;
    const kept = playedMs(draft.clips, inner);
    if (kept === inner.toMs - inner.fromMs && !skipped.has(key)) out.push({ key, pause, inner, atMs, state: "open" });
    else if (kept === 0) out.push({ key, pause, inner, atMs, state: "done" });
  }
  return out.sort((a, b) => a.atMs - b.atMs);
}
