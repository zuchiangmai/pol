import { Button } from "@pol/ui-kit/button";
import { type MouseEvent, type ReactNode, useMemo, useState } from "react";
import { type EpisodeDraft, type PodcastSnapshot, TRANSCRIPT_FAILED_BEFORE } from "../model.ts";
import { distinctSpeakersOf, type SegmentView, segmentStatesOf, speakerNameOf } from "../transcript.ts";
import { type PodcastProps, stamp } from "./face.ts";

const errText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

type TranscriptProps = PodcastProps & {
  readonly draft: EpisodeDraft;
  readonly snap: PodcastSnapshot;
};

function renderHighlighted(text: string, needle: string): ReactNode {
  if (!needle) return text;
  const lower = text.toLocaleLowerCase();
  const out: ReactNode[] = [];
  let from = 0;
  let k = 0;
  while (from < text.length) {
    const at = lower.indexOf(needle, from);
    if (at < 0) {
      out.push(text.slice(from));
      break;
    }
    if (at > from) out.push(text.slice(from, at));
    out.push(
      <mark key={`m${k++}`} className="pc-tr-hit">
        {text.slice(at, at + needle.length)}
      </mark>,
    );
    from = at + needle.length;
  }
  return out;
}

/** Interactive transcript panel with search, speaker renaming, non-destructive edits, and TXT/SRT/VTT export. */
export function TranscriptPanel(props: TranscriptProps): ReactNode {
  const { draft, snap, t, toast, edit, play, seek, usePlayer, transcribeEpisode, resumeTranscript, cancelTranscript, exportTranscript } =
    props;
  const playMs = usePlayer((p) => p.positionMs);
  const [query, setQuery] = useState("");
  const [matchCursor, setMatchCursor] = useState(0);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState("");
  const [renamingSpeaker, setRenamingSpeaker] = useState<string | null>(null);
  const [speakerText, setSpeakerText] = useState("");
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [anchorIdx, setAnchorIdx] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  const states = useMemo(
    () =>
      segmentStatesOf({
        ...(draft.transcript ? { transcript: draft.transcript } : {}),
        clips: draft.clips,
        ...(draft.ignoredSegs ? { ignoredSegs: draft.ignoredSegs } : {}),
      }),
    [draft.transcript, draft.clips, draft.ignoredSegs],
  );
  const speakers = useMemo(() => distinctSpeakersOf(draft.transcript ? { transcript: draft.transcript } : {}), [draft.transcript]);
  const hasVoice = draft.assets.some((a) => a.kind === "voice" && !a.muted);
  const hasSegs = states.length > 0;
  const hasActive = states.some((v) => v.state === "active");
  const job = draft.transcriptJob;
  const fallbackSpeaker = (id: string): string => t("Speaker {n}", { n: id });

  const needle = query.trim().toLocaleLowerCase();
  const matches = useMemo(() => (needle ? states.filter((v) => v.seg.text.toLocaleLowerCase().includes(needle)) : []), [states, needle]);
  const safeCursor = matches.length > 0 ? Math.min(matchCursor, matches.length - 1) : 0;
  const focusedMatchId = matches[safeCursor]?.seg.id;
  const matchSet = useMemo(() => new Set(matches.map((m) => m.seg.id)), [matches]);

  const run = (p: Promise<unknown>): void => {
    p.catch((err) => toast(errText(err), true));
  };

  const jumpMatch = (nextIdx: number): void => {
    if (matches.length === 0) return;
    const wrapped = (nextIdx + matches.length) % matches.length;
    setMatchCursor(wrapped);
    const hit = matches[wrapped];
    if (hit && hit.state === "active" && hit.episodeFromMs !== undefined) {
      run(seek(draft, hit.episodeFromMs));
    }
  };

  const startTranscription = (): void => {
    if (busy) return;
    setBusy(true);
    transcribeEpisode(draft)
      .catch((err) => toast(errText(err), true))
      .finally(() => setBusy(false));
  };

  const toggleSelect = (id: string): void => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  };

  const handleTextClick = (e: MouseEvent<HTMLButtonElement>, v: SegmentView, index: number): void => {
    if (e.shiftKey) {
      e.preventDefault();
      const from = anchorIdx === null ? index : Math.min(anchorIdx, index);
      const to = anchorIdx === null ? index : Math.max(anchorIdx, index);
      const next = new Set(selected);
      for (let i = from; i <= to; i++) {
        const seg = states[i]?.seg;
        if (seg) next.add(seg.id);
      }
      setSelected(next);
      return;
    }
    setAnchorIdx(index);
    if (v.state === "active" && v.episodeFromMs !== undefined) {
      run(play(draft, v.episodeFromMs));
    }
  };

  const commitCorrection = (segId: string): void => {
    const clean = editText.trim();
    setEditingId(null);
    if (!clean) return;
    run(edit(draft.id, { op: "correctTranscript", segId, text: clean }));
  };

  const commitSpeaker = (speakerId: string): void => {
    const clean = speakerText.trim();
    setRenamingSpeaker(null);
    run(edit(draft.id, { op: "renameSpeaker", speakerId, name: clean }));
  };

  const runBatch = (op: "ignoreTranscript" | "deleteTranscript" | "restoreTranscript", segIds: readonly string[]): void => {
    if (segIds.length === 0) return;
    setSelected(new Set());
    run(edit(draft.id, { op, segIds }));
  };

  const doExport = (format: "txt" | "srt" | "vtt"): void => {
    exportTranscript(draft, format, fallbackSpeaker)
      .then(() => toast(t("Transcript exported")))
      .catch((err) => toast(errText(err), true));
  };

  return (
    <section className="pc-marks pc-transcript" aria-label={t("Transcript")}>
      <div className="pc-tr-head">
        <div className="pc-tr-title">
          <h2>{t("Transcript")}</h2>
          {hasSegs ? <span className="pc-muted pc-small">{t("{n} segments", { n: states.length })}</span> : null}
        </div>
        <div className="pc-tr-head-actions">
          {hasActive ? (
            <div className="pc-tr-exports">
              <Button onClick={() => doExport("txt")}>{t("Export TXT")}</Button>
              <Button onClick={() => doExport("srt")}>{t("Export SRT")}</Button>
              <Button onClick={() => doExport("vtt")}>{t("Export VTT")}</Button>
            </div>
          ) : null}
          {job?.status === "pending" ? (
            <>
              <span className="pc-pill pc-small" role="status">
                {t("Transcribing… ({a}/{b})", { a: job.chunkIndex + 1, b: job.totalChunks })}
              </span>
              <Button onClick={() => run(cancelTranscript?.(draft.id) ?? Promise.resolve())}>{t("Cancel Transcription")}</Button>
            </>
          ) : job?.status === "failed" ? (
            <>
              <Button
                variant="primary"
                disabled={!snap.sttAvailable}
                onClick={() => run(resumeTranscript?.(draft.id) ?? Promise.resolve())}
              >
                {t("Retry")}
              </Button>
              <Button onClick={() => run(cancelTranscript?.(draft.id) ?? Promise.resolve())}>{t("Cancel")}</Button>
            </>
          ) : (
            <Button
              variant={hasSegs ? "secondary" : "primary"}
              disabled={!snap.sttAvailable || busy || !hasVoice}
              onClick={startTranscription}
            >
              {busy ? t("Preparing audio…") : hasSegs ? t("Transcribe Again") : t("Transcribe")}
            </Button>
          )}
        </div>
      </div>

      {job?.status === "failed" && job.error ? (
        <p className="pc-tr-error" role="alert">
          {t(TRANSCRIPT_FAILED_BEFORE[job.error] ?? job.error)}
        </p>
      ) : null}

      {hasSegs ? (
        <div className="pc-tr-tools">
          <div className="pc-tr-search">
            <input
              type="search"
              className="pc-input"
              aria-label={t("Search transcript")}
              placeholder={t("Search transcript…")}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setMatchCursor(0);
              }}
            />
            {needle ? (
              <span className="pc-tr-search-nav">
                <span className="pc-muted pc-small">
                  {matches.length > 0 ? t("{a} of {b}", { a: safeCursor + 1, b: matches.length }) : t("No matches")}
                </span>
                <button
                  type="button"
                  className="pc-mini"
                  aria-label={t("Previous match")}
                  disabled={matches.length === 0}
                  onClick={() => jumpMatch(safeCursor - 1)}
                >
                  ‹
                </button>
                <button
                  type="button"
                  className="pc-mini"
                  aria-label={t("Next match")}
                  disabled={matches.length === 0}
                  onClick={() => jumpMatch(safeCursor + 1)}
                >
                  ›
                </button>
              </span>
            ) : null}
          </div>
          {speakers.length > 0 ? (
            <section className="pc-tr-speakers" aria-label={t("Speaker")}>
              {speakers.map((id) =>
                renamingSpeaker === id ? (
                  <form
                    key={id}
                    className="pc-tr-speaker-form"
                    onSubmit={(e) => {
                      e.preventDefault();
                      commitSpeaker(id);
                    }}
                  >
                    <input
                      className="pc-input"
                      aria-label={t("Speaker name")}
                      value={speakerText}
                      onChange={(e) => setSpeakerText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") setRenamingSpeaker(null);
                      }}
                    />
                    <button type="submit" className="pc-link">
                      {t("Save")}
                    </button>
                    <button type="button" className="pc-link pc-muted" onClick={() => setRenamingSpeaker(null)}>
                      {t("Cancel")}
                    </button>
                  </form>
                ) : (
                  <button
                    key={id}
                    type="button"
                    className="pc-tr-speaker"
                    title={t("Rename speaker")}
                    onClick={() => {
                      setRenamingSpeaker(id);
                      setSpeakerText(draft.transcript?.speakers[id] ?? "");
                    }}
                  >
                    {speakerNameOf(draft, id, fallbackSpeaker)}
                  </button>
                ),
              )}
            </section>
          ) : null}
        </div>
      ) : null}

      {selected.size > 0 ? (
        <section className="pc-tr-bulk" aria-label={t("Edit selected segments")}>
          <span className="pc-small">{t("{n} selected", { n: selected.size })}</span>
          <span className="pc-grow" />
          <Button onClick={() => runBatch("ignoreTranscript", [...selected])}>{t("Ignore")}</Button>
          <Button variant="danger" onClick={() => runBatch("deleteTranscript", [...selected])}>
            {t("Delete")}
          </Button>
          <Button onClick={() => runBatch("restoreTranscript", [...selected])}>{t("Restore")}</Button>
          <button type="button" className="pc-link" onClick={() => setSelected(new Set())}>
            {t("Clear selection")}
          </button>
        </section>
      ) : null}

      {!hasSegs ? (
        <div className="pc-tr-empty">
          {job?.status === "pending" ? (
            <p className="pc-muted pc-small">
              {t("Transcribing in the background. Feel free to keep editing or leave this page—the transcript will appear automatically.")}
            </p>
          ) : !snap.sttAvailable ? (
            <p className="pc-muted pc-small">
              {t("Speech transcription isn’t enabled in this city yet. Takes imported from Recordings with captions load automatically.")}
            </p>
          ) : (
            <p className="pc-muted pc-small">
              {t(
                "Choose Transcribe to detect speakers and timestamps. Tap text to jump and play, or edit audio directly by editing words.",
              )}
            </p>
          )}
        </div>
      ) : (
        <ul className="pc-mark-list pc-tr-list">
          {states.map((v, idx) => {
            const { seg, state, episodeFromMs, episodeToMs } = v;
            const playing =
              state === "active" &&
              episodeFromMs !== undefined &&
              episodeToMs !== undefined &&
              playMs >= episodeFromMs &&
              playMs < episodeToMs;
            const isFocused = focusedMatchId === seg.id;
            const isMatched = matchSet.has(seg.id);
            const spLabel = speakerNameOf(draft, seg.speaker, fallbackSpeaker);

            if (state === "deleted") {
              const snippet = seg.text.length > 24 ? `${seg.text.slice(0, 24)}…` : seg.text;
              return (
                <li key={seg.id} className={`pc-mark pc-mark-cut pc-tr-row is-deleted${isMatched ? " is-match" : ""}`}>
                  <span className="pc-cut-icon" aria-hidden="true" />
                  <span className="pc-muted pc-small pc-grow">{t("Cut: {text}", { text: snippet })}</span>
                  <button type="button" className="pc-link" onClick={() => runBatch("restoreTranscript", [seg.id])}>
                    {t("Restore")}
                  </button>
                </li>
              );
            }

            if (state === "ignored") {
              return (
                <li key={seg.id} className={`pc-mark pc-tr-row is-ignored${isMatched ? " is-match" : ""}`}>
                  <input
                    type="checkbox"
                    aria-label={t("Select segment")}
                    checked={selected.has(seg.id)}
                    onChange={() => toggleSelect(seg.id)}
                  />
                  <span className="pc-tr-sp pc-muted pc-small">{spLabel}</span>
                  <del className="pc-tr-del pc-grow">{renderHighlighted(seg.text, isMatched ? needle : "")}</del>
                  <span className="pc-pill pc-small">{t("Ignored")}</span>
                  <button type="button" className="pc-link" onClick={() => runBatch("restoreTranscript", [seg.id])}>
                    {t("Restore")}
                  </button>
                </li>
              );
            }

            return (
              <li
                key={seg.id}
                className={`pc-mark pc-tr-row${playing ? " is-playing" : ""}${isFocused ? " is-focused" : isMatched ? " is-match" : ""}`}
              >
                <input
                  type="checkbox"
                  aria-label={t("Select segment")}
                  checked={selected.has(seg.id)}
                  onChange={() => toggleSelect(seg.id)}
                />
                <span className="pc-mark-at pc-num pc-muted">{episodeFromMs !== undefined ? stamp(episodeFromMs) : ""}</span>
                <span className="pc-tr-sp pc-small">{spLabel}</span>
                {editingId === seg.id ? (
                  <form
                    className="pc-tr-edit pc-grow"
                    onSubmit={(e) => {
                      e.preventDefault();
                      commitCorrection(seg.id);
                    }}
                  >
                    <input
                      className="pc-input pc-grow"
                      aria-label={t("Correct text")}
                      value={editText}
                      onChange={(e) => setEditText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") setEditingId(null);
                      }}
                    />
                    <button type="submit" className="pc-link">
                      {t("Save")}
                    </button>
                    <button type="button" className="pc-link pc-muted" onClick={() => setEditingId(null)}>
                      {t("Cancel")}
                    </button>
                  </form>
                ) : (
                  <>
                    <button type="button" className="pc-tr-text pc-grow" onClick={(e) => handleTextClick(e, v, idx)}>
                      {renderHighlighted(seg.text, isMatched ? needle : "")}
                    </button>
                    <span className="pc-tr-actions">
                      <button
                        type="button"
                        className="pc-tr-act"
                        title={t("Fix text only without changing audio")}
                        onClick={() => {
                          setEditingId(seg.id);
                          setEditText(seg.text);
                        }}
                      >
                        {t("Correct")}
                      </button>
                      <button
                        type="button"
                        className="pc-tr-act"
                        title={t("Cross out and skip audio while keeping text visible")}
                        onClick={() => runBatch("ignoreTranscript", [seg.id])}
                      >
                        {t("Ignore")}
                      </button>
                      <button
                        type="button"
                        className="pc-tr-act danger"
                        title={t("Cut text and audio together")}
                        onClick={() => runBatch("deleteTranscript", [seg.id])}
                      >
                        {t("Delete")}
                      </button>
                    </span>
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
