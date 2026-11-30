import { Button } from "@pol/ui-kit/button";
import { type MouseEvent, type ReactNode, useMemo, useState } from "react";
import type { EpisodeDraft, PodcastSnapshot } from "../model.ts";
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
  const fallbackSpeaker = (id: string): string => t("说话人 {n}", { n: id });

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
      .then(() => toast(t("已导出文稿")))
      .catch((err) => toast(errText(err), true));
  };

  return (
    <section className="pc-marks pc-transcript" aria-label={t("文稿")}>
      <div className="pc-tr-head">
        <div className="pc-tr-title">
          <h2>{t("文稿")}</h2>
          {hasSegs ? <span className="pc-muted pc-small">{t("{n} 段", { n: states.length })}</span> : null}
        </div>
        <div className="pc-tr-head-actions">
          {hasActive ? (
            <div className="pc-tr-exports">
              <Button onClick={() => doExport("txt")}>{t("导出 TXT")}</Button>
              <Button onClick={() => doExport("srt")}>{t("导出 SRT")}</Button>
              <Button onClick={() => doExport("vtt")}>{t("导出 VTT")}</Button>
            </div>
          ) : null}
          {job?.status === "pending" ? (
            <>
              <span className="pc-pill pc-small" role="status">
                {t("正在转写…（第 {a}/{b} 段）", { a: job.chunkIndex + 1, b: job.totalChunks })}
              </span>
              <Button onClick={() => run(cancelTranscript?.(draft.id) ?? Promise.resolve())}>{t("取消转写")}</Button>
            </>
          ) : job?.status === "failed" ? (
            <>
              <Button
                variant="primary"
                disabled={!snap.sttAvailable}
                onClick={() => run(resumeTranscript?.(draft.id) ?? Promise.resolve())}
              >
                {t("重试转写")}
              </Button>
              <Button onClick={() => run(cancelTranscript?.(draft.id) ?? Promise.resolve())}>{t("取消")}</Button>
            </>
          ) : (
            <Button
              variant={hasSegs ? "secondary" : "primary"}
              disabled={!snap.sttAvailable || busy || !hasVoice}
              onClick={startTranscription}
            >
              {busy ? t("正在准备音频…") : hasSegs ? t("重新转写") : t("生成文稿")}
            </Button>
          )}
        </div>
      </div>

      {job?.status === "failed" && job.error ? (
        <p className="pc-tr-error" role="alert">
          {t(job.error)}
        </p>
      ) : null}

      {hasSegs ? (
        <div className="pc-tr-tools">
          <div className="pc-tr-search">
            <input
              type="search"
              className="pc-input"
              aria-label={t("搜索文稿")}
              placeholder={t("搜索文稿…")}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setMatchCursor(0);
              }}
            />
            {needle ? (
              <span className="pc-tr-search-nav">
                <span className="pc-muted pc-small">
                  {matches.length > 0 ? t("第 {a}/{b} 处", { a: safeCursor + 1, b: matches.length }) : t("无匹配")}
                </span>
                <button
                  type="button"
                  className="pc-mini"
                  aria-label={t("上一处")}
                  disabled={matches.length === 0}
                  onClick={() => jumpMatch(safeCursor - 1)}
                >
                  ‹
                </button>
                <button
                  type="button"
                  className="pc-mini"
                  aria-label={t("下一处")}
                  disabled={matches.length === 0}
                  onClick={() => jumpMatch(safeCursor + 1)}
                >
                  ›
                </button>
              </span>
            ) : null}
          </div>
          {speakers.length > 0 ? (
            <section className="pc-tr-speakers" aria-label={t("说话人")}>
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
                      aria-label={t("说话人名称")}
                      value={speakerText}
                      onChange={(e) => setSpeakerText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") setRenamingSpeaker(null);
                      }}
                    />
                    <button type="submit" className="pc-link">
                      {t("保存")}
                    </button>
                    <button type="button" className="pc-link pc-muted" onClick={() => setRenamingSpeaker(null)}>
                      {t("取消")}
                    </button>
                  </form>
                ) : (
                  <button
                    key={id}
                    type="button"
                    className="pc-tr-speaker"
                    title={t("点击修改说话人名字")}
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
        <section className="pc-tr-bulk" aria-label={t("批量编辑文稿")}>
          <span className="pc-small">{t("已选 {n} 段", { n: selected.size })}</span>
          <span className="pc-grow" />
          <Button onClick={() => runBatch("ignoreTranscript", [...selected])}>{t("忽略")}</Button>
          <Button variant="danger" onClick={() => runBatch("deleteTranscript", [...selected])}>
            {t("删除")}
          </Button>
          <Button onClick={() => runBatch("restoreTranscript", [...selected])}>{t("恢复")}</Button>
          <button type="button" className="pc-link" onClick={() => setSelected(new Set())}>
            {t("取消选择")}
          </button>
        </section>
      ) : null}

      {!hasSegs ? (
        <div className="pc-tr-empty">
          {job?.status === "pending" ? (
            <p className="pc-muted pc-small">{t("音频已送往转写，可继续剪辑或离开页面，转好会自动出现在这里。")}</p>
          ) : !snap.sttAvailable ? (
            <p className="pc-muted pc-small">{t("本城还没有开通语音转写服务；从「现场录音」导入带有字幕的录音时会自动载入。")}</p>
          ) : (
            <p className="pc-muted pc-small">{t("点击「生成文稿」识别说话人与时间点。识别后可以点文字跳播，或按文字直接剪掉多余内容。")}</p>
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
                  <span className="pc-muted pc-small pc-grow">{t("已剪掉：{text}", { text: snippet })}</span>
                  <button type="button" className="pc-link" onClick={() => runBatch("restoreTranscript", [seg.id])}>
                    {t("恢复")}
                  </button>
                </li>
              );
            }

            if (state === "ignored") {
              return (
                <li key={seg.id} className={`pc-mark pc-tr-row is-ignored${isMatched ? " is-match" : ""}`}>
                  <input
                    type="checkbox"
                    aria-label={t("选择这段文字")}
                    checked={selected.has(seg.id)}
                    onChange={() => toggleSelect(seg.id)}
                  />
                  <span className="pc-tr-sp pc-muted pc-small">{spLabel}</span>
                  <del className="pc-tr-del pc-grow">{renderHighlighted(seg.text, isMatched ? needle : "")}</del>
                  <span className="pc-pill pc-small">{t("已忽略")}</span>
                  <button type="button" className="pc-link" onClick={() => runBatch("restoreTranscript", [seg.id])}>
                    {t("恢复")}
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
                  aria-label={t("选择这段文字")}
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
                      aria-label={t("更正文字")}
                      value={editText}
                      onChange={(e) => setEditText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") setEditingId(null);
                      }}
                    />
                    <button type="submit" className="pc-link">
                      {t("保存")}
                    </button>
                    <button type="button" className="pc-link pc-muted" onClick={() => setEditingId(null)}>
                      {t("取消")}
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
                        title={t("只改错字，不动声音")}
                        onClick={() => {
                          setEditingId(seg.id);
                          setEditText(seg.text);
                        }}
                      >
                        {t("更正")}
                      </button>
                      <button
                        type="button"
                        className="pc-tr-act"
                        title={t("保留删除线并跳过这段声音")}
                        onClick={() => runBatch("ignoreTranscript", [seg.id])}
                      >
                        {t("忽略")}
                      </button>
                      <button
                        type="button"
                        className="pc-tr-act danger"
                        title={t("同时删掉文字和这段声音")}
                        onClick={() => runBatch("deleteTranscript", [seg.id])}
                      >
                        {t("删除")}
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
