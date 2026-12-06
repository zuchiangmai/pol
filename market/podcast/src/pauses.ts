import { episodeTimeOf } from "./edit.ts";
import type { Clip, EpisodeDraft, PauseRule, SessionSpan } from "./model.ts";

export const PAUSE_RULE: PauseRule = { minMs: 1500, keepMs: 600 };
export const PAUSE_MIN_CHOICES = [1000, 1500, 2000, 3000] as const;
export const PAUSE_KEEP_CHOICES = [300, 600, 1000] as const;

export const pauseRuleOk = (r: PauseRule): boolean =>
  (PAUSE_MIN_CHOICES as readonly number[]).includes(r.minMs) &&
  (PAUSE_KEEP_CHOICES as readonly number[]).includes(r.keepMs) &&
  r.keepMs < r.minMs;

export const QUIET_LEVEL = 4;

export const pauseKey = (p: SessionSpan): string => `${p.session}@${p.fromMs}`;

export function quietAt(levels: readonly number[]): boolean {
  return levels.every((level) => level < QUIET_LEVEL);
}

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

function innerOf(p: SessionSpan, keepMs: number): SessionSpan {
  const half = Math.round(keepMs / 2);
  return { session: p.session, fromMs: p.fromMs + half, toMs: p.toMs - half };
}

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
  readonly inner: SessionSpan;
  readonly atMs: number;
  readonly state: "open" | "done";
}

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
