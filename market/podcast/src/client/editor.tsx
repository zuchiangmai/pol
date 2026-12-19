import { Button } from "@pol/ui-kit/button";
import { MaterialPicker } from "@pol/ui-kit/material-picker";
import { Menu } from "@pol/ui-kit/menu";
import { PageBar } from "@pol/ui-kit/page-bar";
import { Sheet } from "@pol/ui-kit/sheet";
import { type KeyboardEvent, type PointerEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { chapterTimes, cutPoints, isUsed } from "../edit.ts";
import type { ArchiveMaterialItem, Asset, EpisodeDraft, PodcastSnapshot, TapeQuote } from "../model.ts";
import { findPauses, PAUSE_RULE, type PauseSuggestion, pauseKey, suggestionsOf } from "../pauses.ts";
import { barsOf, type Lane, lanesOf, mutesOf, piecesOf, seamsOf, timelineLength } from "./lanes.ts";
import { noiseKey } from "./noise.ts";
import { draftTitle, PODCAST_PICTURE } from "./page.tsx";
import { WAVE_RATE } from "./player.ts";
import { AddSheets, type Ask, ExportSheet, podcastPickerLabels } from "./sheets.tsx";
import { Suggest } from "./suggest.tsx";
import { TranscriptPanel } from "./transcript.tsx";
import { type PodcastProps, stamp, type T } from "./types.ts";

type EditorProps = PodcastProps & { readonly draft: EpisodeDraft; readonly isBinned?: boolean; readonly snap: PodcastSnapshot };

interface Selection {
  readonly fromMs: number;
  readonly toMs: number;
  readonly lane: number | undefined;
}

const LANE_H = 112;
const MIN_VIEW_MS = 4000;

function duration(ms: number, t: T): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return t("{s} s", { s });
  const m = Math.floor(s / 60);
  return s % 60 === 0 ? t("{m} min", { m }) : t("{m} min {s} s", { m, s: s % 60 });
}

function tickStep(viewMs: number, width: number): number {
  const steps = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600].map((s) => s * 1000);
  const want = (viewMs / Math.max(1, width)) * 110;
  return steps.find((s) => s >= want) ?? 3_600_000;
}

export function Editor(props: EditorProps): ReactNode {
  const {
    draft,
    snap,
    t,
    go,
    backTo,
    toast,
    renderFactorySlot,
    usePlayer,
    useWaves,
    useWork,
    useNoise,
    useStore,
    actions,
    edit,
    undo,
    redo,
    play,
    pause,
    seek,
    preparePlay,
    prepareNoise,
  } = props;
  const player = usePlayer((p) => p);
  const waves = useWaves((w) => w);
  const work = useWork((w) => w);
  const total = timelineLength(draft);
  const lanes = useMemo(() => lanesOf(draft), [draft]);
  const [view, setView] = useState<{ from: number; to: number }>({ from: 0, to: Math.max(MIN_VIEW_MS, total) });
  const [sel, setSel] = useState<Selection | null>(null);
  const [musicSel, setMusicSel] = useState<string | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const pane = useStore((s) => s.pane);
  const centerTab = useStore((s) => s.centerTab);
  const side = useStore((s) => s.side);
  const [focus, setFocus] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const keep = (): void => rootRef.current?.focus({ preventScroll: true });
  const [width, setWidth] = useState(0);
  const drag = useRef<{ startX: number; startMs: number; lane: number | undefined } | null>(null);
  const history = snap.history[draft.id] ?? { undo: 0, redo: 0 };
  const hasSound = draft.clips.length > 0 || draft.music.length > 0;
  const said = (err: unknown): void => toast(err instanceof Error ? err.message : String(err), true);
  const run = (p: Promise<unknown>): void => {
    p.catch(said);
  };

  const lanesRef = useCallback((el: HTMLDivElement | null) => {
    if (!el) return undefined;
    const fit = (): void => setWidth(el.clientWidth);
    fit();
    if (typeof ResizeObserver === "undefined") return undefined;
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const [prevTotal, setPrevTotal] = useState(total);
  if (total !== prevTotal) {
    setPrevTotal(total);
    if (total > prevTotal && view.to >= prevTotal - 1) setView({ from: 0, to: Math.max(MIN_VIEW_MS, total) });
    else if (total < prevTotal && view.to > total) {
      const len = Math.min(view.to - view.from, Math.max(MIN_VIEW_MS, total));
      setView({ from: Math.max(0, total - len), to: Math.max(total, MIN_VIEW_MS) });
    }
  }

  const level = draft.sound?.denoise ?? "off";
  const cleaned = useNoise(
    (n) => draft.assets.filter((a) => a.kind === "voice" && n.tracks.get(noiseKey(a.cid, level))?.state === "done").length,
  );
  const voiceKey = draft.assets
    .filter((a) => a.kind === "voice")
    .map((a) => a.cid)
    .join(",");
  useEffect(() => {
    if (level !== "off" && voiceKey) void prepareNoise(draft);
  }, [level, voiceKey, prepareNoise, draft]);

  const prepared = useRef("");
  useEffect(() => {
    const key = `${draft.assets.map((a) => a.cid).join(",")}|${level}|${cleaned}`;
    if (key && key !== prepared.current) {
      prepared.current = key;
      void preparePlay(draft);
    }
  }, [draft, preparePlay, level, cleaned]);

  const pauses = useMemo(() => findPauses(draft, waves, 1000 / WAVE_RATE), [draft, waves]);
  const suggestions = useMemo(() => (pauses ? suggestionsOf(draft, pauses) : undefined), [draft, pauses]);
  const openCount = (suggestions ?? []).filter((s) => s.state === "open").length;
  const focused = suggestions?.find((s) => s.key === focus);
  const keepMs = (draft.pauseRule ?? PAUSE_RULE).keepMs;

  const span = Math.max(1, view.to - view.from);
  const xOf = (ms: number): number => ((ms - view.from) / span) * width;
  const msOf = (x: number): number => Math.max(0, Math.min(total, view.from + (x / Math.max(1, width)) * span));

  const zoom = (factor: number): void => {
    const center = player.positionMs >= view.from && player.positionMs <= view.to ? player.positionMs : (view.from + view.to) / 2;
    const len = Math.max(MIN_VIEW_MS, Math.min(Math.max(MIN_VIEW_MS, total), span * factor));
    const from = Math.max(0, Math.min(Math.max(0, total - len), center - len / 2));
    setView({ from, to: from + len });
  };

  const onLaneDown = (lane: number | undefined) => (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    drag.current = { startX: x, startMs: msOf(x), lane };
    e.currentTarget.setPointerCapture(e.pointerId);
    keep();
  };
  const onLaneMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const x = e.clientX - e.currentTarget.getBoundingClientRect().left;
    if (Math.abs(x - d.startX) < 4) return;
    const ms = msOf(x);
    setSel({ fromMs: Math.min(ms, d.startMs), toMs: Math.max(ms, d.startMs), lane: d.lane });
  };
  const onLaneUp = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    const x = e.clientX - e.currentTarget.getBoundingClientRect().left;
    if (Math.abs(x - d.startX) < 4) {
      setSel(null);
      run(seek(draft, msOf(x)));
    }
  };

  const cutSelection = (): void => {
    if (!sel) return;
    run(edit(draft.id, { op: "cut", fromMs: sel.fromMs, toMs: sel.toMs }));
    setSel(null);
  };
  const muteSelection = (): void => {
    const lane = sel?.lane === undefined ? undefined : lanes[sel.lane];
    if (!sel || !lane) return;
    for (const a of lane.assets) run(edit(draft.id, { op: "mute", asset: a.id, fromMs: sel.fromMs, toMs: sel.toMs }));
    setSel(null);
  };
  const addChapter = (): void => {
    if (draft.clips.length === 0) return;
    run(edit(draft.id, { op: "chapter", atMs: sel?.fromMs ?? player.positionMs, title: "" }));
  };
  const onFocus = (s: PauseSuggestion): void => {
    setFocus(s.key);
    setSel(null);
    const from = Math.max(0, s.atMs - 2000);
    if (s.atMs < view.from || s.atMs > view.to) {
      const len = view.to - view.from;
      const start = Math.max(0, Math.min(Math.max(0, total - len), s.atMs - len / 3));
      setView({ from: start, to: start + len });
    }
    run(play(draft, from));
  };
  const toggle = (): void => {
    if (player.playing) pause();
    else run(play(draft, sel?.fromMs));
  };

  const onKey = (e: KeyboardEvent<HTMLDivElement>): void => {
    const tag = (e.target as HTMLElement).tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (e.target as HTMLElement).isContentEditable) return;
    const mod = e.metaKey || e.ctrlKey;
    if (e.key === " ") {
      e.preventDefault();
      toggle();
    } else if (mod && e.key.toLowerCase() === "z") {
      e.preventDefault();
      run(e.shiftKey ? redo(draft.id) : undo(draft.id));
    } else if (!mod && (e.key === "Delete" || e.key === "Backspace")) {
      e.preventDefault();
      cutSelection();
    } else if (!mod && e.key.toLowerCase() === "s") {
      run(edit(draft.id, { op: "split", atMs: player.positionMs }));
    } else if (!mod && e.key.toLowerCase() === "m") {
      addChapter();
    } else if (e.key === "Escape") {
      setSel(null);
      setMusicSel(null);
    }
  };

  const ruler = useMemo(() => {
    const step = tickStep(span, width);
    const out: number[] = [];
    for (let at = Math.ceil(view.from / step) * step; at <= view.to; at += step) out.push(at);
    return out;
  }, [span, width, view.from, view.to]);

  const cuts = cutPoints(draft.clips);
  const seams = seamsOf(draft);
  const chapters = chapterTimes(draft);
  const voiceAssets = draft.assets.filter((a) => a.kind === "voice");
  const sessionsInOrder = draft.sessions;
  const musicAssets = draft.assets.filter((a) => a.kind === "music");
  const lanesHeight = lanes.length * (LANE_H + 1);

  const backTarget = backTo(props.isBinned ? "/podcast/bin" : "/podcast");
  const backLabel = backTarget === "/podcast" ? t("Back to Episodes") : t("Back");
  const goBack = (): void => (props.up ? props.up(backTarget) : go(backTarget));
  const epTitle = draftTitle(draft, t);
  const editorActions = (
    <>
      <span className="pc-muted pc-small pc-bar-sub">
        {[draft.episodeNumber > 0 ? t("Episode {n}", { n: draft.episodeNumber }) : "", t("Draft")].filter(Boolean).join(" · ")}
      </span>
      <span className="pc-muted pc-small pc-saved">{t("Saved on this device")}</span>
      <Button variant="primary" onClick={() => setExportOpen(true)} disabled={draft.clips.length === 0 && draft.music.length === 0}>
        {t("Export")}
      </Button>
    </>
  );
  const appTitle = props.useApps((apps) => apps.find((a) => a.name === "podcast")?.title ?? t("Podcasts"));
  const plainBar = <PageBar title={epTitle} picture={null} back={{ label: backLabel, go: goBack }} actions={editorActions} />;

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the editor's keys work while focus is anywhere inside it
    <div className="frame pc-editor" onKeyDown={onKey} data-pane={pane} tabIndex={-1} ref={rootRef}>
      {renderFactorySlot(
        "city.bar",
        { title: appTitle, subTitle: epTitle, picture: PODCAST_PICTURE, goBack: backTarget, backLabel, actions: editorActions },
        { fallback: plainBar },
      )}
      {renderFactorySlot("city.line", {})}
      <nav className="pc-panes" aria-label={t("Editor")}>
        {(
          [
            ["edit", t("Edit")],
            ["transcript", t("Transcript")],
            ["assets", t("Sounds")],
            ["suggest", t("Suggestions")],
            ["info", t("Episode Details")],
          ] as const
        ).map(([k, label]) => (
          <button key={k} type="button" className={pane === k ? "on" : ""} aria-pressed={pane === k} onClick={() => actions.setPane(k)}>
            {label}
          </button>
        ))}
      </nav>
      <div className="pc-cols">
        <Assets
          {...props}
          draft={draft}
          snap={snap}
          onAsk={setAsk}
          sessionsInOrder={sessionsInOrder}
          musicAssets={musicAssets}
          voiceAssets={voiceAssets}
        />
        <main className="pc-center" aria-label={t("Edit")}>
          {!hasSound ? (
            <div className="pc-empty">
              <h2>{t("This episode has no sound yet.")}</h2>
              <p className="pc-muted">
                {t("Record, or import recorded files. Tracks from one recording that you import together are aligned automatically.")}
              </p>
              <div className="pc-row-actions">
                <Button variant="primary" onClick={() => setAsk({ kind: "record" })}>
                  {t("Record")}
                </Button>
                <Button onClick={() => setAsk({ kind: "pick" })}>{t("Import Files")}</Button>
                {snap.tapeTakes.length > 0 ? <Button onClick={() => setAsk({ kind: "tape" })}>{t("Event Recordings")}</Button> : null}
              </div>
            </div>
          ) : (
            <section className="pc-timeline">
              <Overview total={total} view={view} onView={setView} lane={lanes[0]} draft={draft} t={t} />
              <div className="pc-ruler-row">
                <span className="pc-head-gap" />
                <div className="pc-ruler" aria-hidden="true">
                  {chapters.map(({ chapter, atMs }) =>
                    atMs === undefined || atMs < view.from || atMs > view.to ? null : (
                      <span key={chapter.id} className="pc-flag" style={{ left: xOf(atMs) }}>
                        {chapter.title || t("Untitled chapter")}
                      </span>
                    ),
                  )}
                  {ruler.map((at) => (
                    <span key={at} className="pc-tick" style={{ left: xOf(at) }}>
                      {stamp(at)}
                    </span>
                  ))}
                </div>
              </div>
              <div className="pc-lanes-box">
                <div className="pc-heads">
                  {lanes.map((lane) => (
                    <div key={lane.key} className="pc-head" style={{ height: LANE_H }}>
                      <span className="pc-who">
                        <i style={{ background: lane.color }} />
                        {lane.speaker || t("Track {n}", { n: lane.index + 1 })}
                      </span>
                      <button
                        type="button"
                        className={`pc-mini${lane.muted ? " on" : ""}`}
                        aria-pressed={lane.muted}
                        onClick={() => {
                          for (const a of lane.assets) run(edit(draft.id, { op: "muteTrack", asset: a.id, muted: !lane.muted }));
                        }}
                      >
                        {t("Mute")}
                      </button>
                    </div>
                  ))}
                  <div className="pc-head pc-head-music">
                    <span className="pc-who">
                      <i className="pc-music-dot" />
                      {t("Music")}
                    </span>
                  </div>
                </div>
                <div className="pc-lanes" ref={lanesRef}>
                  {lanes.map((lane) => (
                    <LaneView
                      key={lane.key}
                      lane={lane}
                      draft={draft}
                      waves={waves}
                      view={view}
                      width={width}
                      xOf={xOf}
                      onDown={onLaneDown(lane.index)}
                      onMove={onLaneMove}
                      onUp={onLaneUp}
                      onUnmute={(mute) => run(edit(draft.id, { op: "unmute", mute }))}
                      t={t}
                    />
                  ))}
                  <div className="pc-music-lane">
                    {draft.music.map((m) => {
                      const asset = draft.assets.find((a) => a.id === m.asset);
                      const len = m.toMs - m.fromMs;
                      return (
                        <button
                          key={m.id}
                          type="button"
                          className={`pc-music${musicSel === m.id ? " on" : ""}`}
                          style={{ left: xOf(m.atMs), width: Math.max(8, (len / span) * width) }}
                          onClick={() => setMusicSel(musicSel === m.id ? null : m.id)}
                        >
                          {asset?.name || t("Music")}
                        </button>
                      );
                    })}
                    {draft.music.length === 0 ? (
                      <span className="pc-muted pc-small pc-music-hint">{t("To add music, choose Place on Timeline in Sounds.")}</span>
                    ) : null}
                  </div>
                  <div className="pc-over" style={{ height: lanesHeight }}>
                    {seams.map((at) =>
                      at < view.from || at > view.to ? null : <span key={`s${at}`} className="pc-seam" style={{ left: xOf(at) }} />,
                    )}
                    {cuts.map((c) =>
                      c.atMs < view.from || c.atMs > view.to ? null : (
                        <span key={`c${c.atMs}`} className="pc-cut" style={{ left: xOf(c.atMs) }}>
                          <button
                            type="button"
                            className="pc-cut-badge"
                            onPointerDown={(e) => e.stopPropagation()}
                            onClick={() => run(edit(draft.id, { op: "restore", atMs: c.atMs }))}
                            aria-label={t("Restore the {d} removed here", { d: duration(c.removedMs, t) })}
                          >
                            {t("{d} removed", { d: duration(c.removedMs, t) })}
                          </button>
                        </span>
                      ),
                    )}
                    {(suggestions ?? []).map((s) =>
                      s.atMs < view.from || s.atMs > view.to ? null : (
                        <span key={`p${s.key}`} className={`pc-pause ${s.state}`} style={{ left: xOf(s.atMs) }} />
                      ),
                    )}
                    {focused && focused.atMs <= view.to ? (
                      <span
                        className="pc-pause-focus"
                        style={{
                          left: xOf(focused.atMs),
                          width: Math.max(
                            2,
                            xOf(focused.atMs + (focused.state === "open" ? focused.pause.toMs - focused.pause.fromMs : keepMs)) -
                              xOf(focused.atMs),
                          ),
                        }}
                      >
                        <b>{t("{s} s pause", { s: ((focused.pause.toMs - focused.pause.fromMs) / 1000).toFixed(1) })}</b>
                      </span>
                    ) : null}
                    {sel ? (
                      <span className="pc-sel" style={{ left: xOf(sel.fromMs), width: Math.max(2, xOf(sel.toMs) - xOf(sel.fromMs)) }}>
                        <b>{t("{d} selected", { d: duration(sel.toMs - sel.fromMs, t) })}</b>
                      </span>
                    ) : null}
                  </div>
                  {player.positionMs >= view.from && player.positionMs <= view.to ? (
                    <span className="pc-head-line" style={{ left: xOf(player.positionMs) }} />
                  ) : null}
                </div>
              </div>
              <div className="pc-transport">
                <button
                  type="button"
                  className="pc-play"
                  aria-label={player.playing ? t("Pause") : t("Play")}
                  onClick={toggle}
                  disabled={player.loading}
                >
                  {player.playing ? "❚❚" : "▶"}
                </button>
                <span className="pc-mono pc-pos">{stamp(player.positionMs)}</span>
                <span className="pc-muted pc-small">{player.loading ? t("Loading audio…") : t("{d} total", { d: stamp(total) })}</span>
                <span className="pc-zoom">
                  <button type="button" className="pc-mini" aria-label={t("Zoom Out")} onClick={() => zoom(2)}>
                    −
                  </button>
                  <button type="button" className="pc-mini" aria-label={t("Zoom In")} onClick={() => zoom(0.5)}>
                    +
                  </button>
                  <button type="button" className="pc-mini" onClick={() => setView({ from: 0, to: Math.max(MIN_VIEW_MS, total) })}>
                    {t("All")}
                  </button>
                </span>
                <span className="pc-grow" />
                <Key keep={keep} label={t("Split")} k="S" onClick={() => run(edit(draft.id, { op: "split", atMs: player.positionMs }))} />
                <Key keep={keep} label={t("Delete")} k="Delete" danger disabled={!sel} onClick={cutSelection} />
                <Key keep={keep} label={t("Mute Selection")} k="" disabled={!sel || sel.lane === undefined} onClick={muteSelection} />
                <Key keep={keep} label={t("Add Chapter")} k="M" onClick={addChapter} />
                <Key keep={keep} label={t("Undo")} k="⌘Z" disabled={history.undo === 0} onClick={() => run(undo(draft.id))} />
              </div>
            </section>
          )}
          {hasSound ? (
            <>
              <div className="pc-center-tabs" role="tablist" aria-label={t("Editor views")}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={centerTab === "marks"}
                  className={centerTab === "marks" ? "on" : ""}
                  onClick={() => actions.setCenterTab("marks")}
                >
                  {t("Chapters and Cuts")}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={centerTab === "transcript"}
                  className={centerTab === "transcript" ? "on" : ""}
                  onClick={() => actions.setCenterTab("transcript")}
                >
                  <span>{t("Transcript")}</span>
                  {(draft.transcript?.segs.length ?? 0) > 0 ? (
                    <span className="pc-tab-count">{draft.transcript?.segs.length}</span>
                  ) : draft.transcriptJob?.status === "pending" ? (
                    <span className="pc-tab-count">…</span>
                  ) : null}
                </button>
              </div>
              {centerTab === "transcript" ? (
                <TranscriptPanel {...props} draft={draft} snap={snap} />
              ) : (
                <Marks {...props} draft={draft} musicSel={musicSel} onMusicSel={setMusicSel} />
              )}
            </>
          ) : null}
        </main>
        <aside className="pc-info" aria-label={side === "suggest" ? t("Suggestions") : t("Episode Details")}>
          <div className="pc-side-tabs" role="tablist">
            {(
              [
                ["suggest", t("Suggestions")],
                ["info", t("Episode Details")],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                role="tab"
                aria-selected={side === k}
                className={side === k ? "on" : ""}
                onClick={() => actions.setSide(k)}
              >
                {label}
                {k === "suggest" && openCount > 0 ? <span className="pc-badge">{openCount}</span> : null}
              </button>
            ))}
          </div>
          {side === "suggest" ? (
            <Suggest
              {...props}
              draft={draft}
              suggestions={suggestions}
              skipped={pauses ? pauses.filter((p) => draft.skippedPauses?.includes(pauseKey(p))).length : 0}
              keep={keep}
              focus={focus}
              onFocus={onFocus}
            />
          ) : (
            <Info {...props} draft={draft} />
          )}
        </aside>
      </div>
      <AddSheets {...props} draft={draft} snap={snap} ask={ask} onAsk={setAsk} />
      <ExportSheet {...props} draft={draft} open={exportOpen} onOpenChange={setExportOpen} />
      {work.kind === "extract" || work.kind === "import" || work.kind === "transcribe" ? (
        <div className="pc-work" role="status">
          <span>
            {work.kind === "extract"
              ? t("Extracting audio… {p}%", { p: Math.round(work.share * 100) })
              : work.kind === "transcribe"
                ? t("Preparing audio… {p}%", { p: Math.round(work.share * 100) })
                : t("Importing… {p}%", { p: Math.round(work.share * 100) })}
          </span>
          <span className="pc-work-bar" aria-hidden="true">
            <span className="pc-work-fill" style={{ width: `${Math.max(4, Math.round(work.share * 100))}%` }} />
          </span>
        </div>
      ) : null}
    </div>
  );
}

function Key(props: { label: string; k: string; danger?: boolean; disabled?: boolean; onClick: () => void; keep: () => void }): ReactNode {
  return (
    <button
      type="button"
      className={`pc-key${props.danger ? " danger" : ""}`}
      disabled={props.disabled}
      onClick={() => {
        props.onClick();
        props.keep();
      }}
    >
      <span>{props.label}</span>
      {props.k ? <kbd>{props.k}</kbd> : null}
    </button>
  );
}

function Overview(props: {
  total: number;
  view: { from: number; to: number };
  onView: (v: { from: number; to: number }) => void;
  lane: Lane | undefined;
  draft: EpisodeDraft;
  t: T;
}): ReactNode {
  const { total, view, onView, t } = props;
  const len = view.to - view.from;
  const move = (e: PointerEvent<HTMLDivElement>): void => {
    const rect = e.currentTarget.getBoundingClientRect();
    const center = ((e.clientX - rect.left) / Math.max(1, rect.width)) * total;
    const from = Math.max(0, Math.min(Math.max(0, total - len), center - len / 2));
    onView({ from, to: from + len });
  };
  return (
    <div
      className="pc-overview"
      title={t("Whole Episode")}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        move(e);
      }}
      onPointerMove={(e) => {
        if (e.buttons === 1) move(e);
      }}
    >
      <span
        className="pc-window"
        style={{ left: `${(view.from / Math.max(1, total)) * 100}%`, width: `${(len / Math.max(1, total)) * 100}%` }}
      />
    </div>
  );
}

function LaneView(props: {
  lane: Lane;
  draft: EpisodeDraft;
  waves: ReadonlyMap<string, readonly number[]>;
  view: { from: number; to: number };
  width: number;
  xOf: (ms: number) => number;
  onDown: (e: PointerEvent<HTMLDivElement>) => void;
  onMove: (e: PointerEvent<HTMLDivElement>) => void;
  onUp: (e: PointerEvent<HTMLDivElement>) => void;
  onUnmute: (mute: string) => void;
  t: T;
}): ReactNode {
  const { lane, draft, waves, view, width, xOf, t, onUnmute } = props;
  const pieces = piecesOf(draft, lane);
  const bars = barsOf(pieces, waves, WAVE_RATE, view.from, view.to, width);
  const mid = LANE_H / 2;
  const path = bars
    .map(({ x, h }) => {
      const half = Math.max(1, (h / 100) * (mid - 6));
      return `M${x} ${mid - half}h2v${half * 2}h-2z`;
    })
    .join("");
  return (
    <div
      className={`pc-lane${lane.muted ? " muted" : ""}`}
      style={{ height: LANE_H }}
      onPointerDown={props.onDown}
      onPointerMove={props.onMove}
      onPointerUp={props.onUp}
    >
      <svg width={width} height={LANE_H} aria-hidden="true">
        <path d={path} fill={lane.color} />
      </svg>
      {mutesOf(draft, lane).map((m) =>
        m.toMs < view.from || m.fromMs > view.to ? null : (
          <span
            key={`${m.id}-${m.fromMs}`}
            className="pc-muted-span"
            style={{ left: xOf(m.fromMs), width: Math.max(2, xOf(m.toMs) - xOf(m.fromMs)) }}
          >
            <button
              type="button"
              className="pc-tag"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => onUnmute(m.id)}
              aria-label={t("Unmute This Part")}
            >
              {t("Muted")}
            </button>
          </span>
        ),
      )}
    </div>
  );
}

function Marks(props: EditorProps & { musicSel: string | null; onMusicSel: (id: string | null) => void }): ReactNode {
  const { draft, t, edit, seek, toast, musicSel, onMusicSel } = props;
  const [renaming, setRenaming] = useState<{ id: string; text: string } | null>(null);
  const run = (p: Promise<unknown>): void => {
    p.catch((err) => toast(err instanceof Error ? err.message : String(err), true));
  };
  const rows: { at: number; node: ReactNode }[] = [];
  const lost: ReactNode[] = [];
  for (const { chapter, atMs } of chapterTimes(draft)) {
    const editing = renaming?.id === chapter.id;
    const node = (
      <li key={chapter.id} className="pc-mark">
        <button type="button" className="pc-mono pc-mark-at" onClick={() => atMs !== undefined && run(seek(draft, atMs))}>
          {atMs === undefined ? "—" : stamp(atMs)}
        </button>
        <span className="pc-flag-icon" aria-hidden="true" />
        {editing ? (
          <input
            className="pc-input pc-grow"
            aria-label={t("Chapter title")}
            value={renaming.text}
            onChange={(e) => setRenaming({ id: chapter.id, text: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                run(edit(draft.id, { op: "renameChapter", chapter: chapter.id, title: renaming.text.trim() }));
                setRenaming(null);
              } else if (e.key === "Escape") setRenaming(null);
            }}
            onBlur={() => {
              run(edit(draft.id, { op: "renameChapter", chapter: chapter.id, title: renaming.text.trim() }));
              setRenaming(null);
            }}
          />
        ) : (
          <span className={`pc-grow${chapter.title ? "" : " pc-muted"}`}>
            {chapter.title || t("Untitled chapter")}
            {atMs === undefined ? <span className="pc-muted pc-small">{` · ${t("This moment was cut")}`}</span> : null}
          </span>
        )}
        {editing ? null : (
          <button type="button" className="pc-text" onClick={() => setRenaming({ id: chapter.id, text: chapter.title })}>
            {t("Rename")}
          </button>
        )}
        <button type="button" className="pc-text" onClick={() => run(edit(draft.id, { op: "removeChapter", chapter: chapter.id }))}>
          {t("Remove")}
        </button>
      </li>
    );
    if (atMs === undefined) lost.push(node);
    else rows.push({ at: atMs, node });
  }
  for (const c of cutPoints(draft.clips)) {
    rows.push({
      at: c.atMs,
      node: (
        <li key={`cut-${c.atMs}`} className="pc-mark pc-mark-cut">
          <button type="button" className="pc-mono pc-mark-at" onClick={() => run(seek(draft, c.atMs))}>
            {stamp(c.atMs)}
          </button>
          <span className="pc-cut-icon" aria-hidden="true" />
          <span className="pc-grow pc-muted">{t("Cut · {d} removed here", { d: duration(c.removedMs, t) })}</span>
          <button type="button" className="pc-text" onClick={() => run(seek(draft, Math.max(0, c.atMs - 3000)))}>
            {t("Listen")}
          </button>
          <button type="button" className="pc-text pc-link" onClick={() => run(edit(draft.id, { op: "restore", atMs: c.atMs }))}>
            {t("Restore")}
          </button>
        </li>
      ),
    });
  }
  rows.sort((a, b) => a.at - b.at);
  const music = draft.music.find((m) => m.id === musicSel);
  return (
    <section className="pc-marks" aria-label={t("Chapters and Cuts")}>
      {music ? (
        <div className="pc-music-edit">
          <strong>{draft.assets.find((a) => a.id === music.asset)?.name || t("Music")}</strong>
          <label>
            {t("Fade in (seconds)")}
            <input
              className="pc-input pc-num"
              type="number"
              min={0}
              value={Math.round(music.fadeInMs / 100) / 10}
              onChange={(e) =>
                run(
                  edit(draft.id, {
                    op: "fadeMusic",
                    music: music.id,
                    fadeInMs: Math.round(Number(e.target.value) * 1000) || 0,
                    fadeOutMs: music.fadeOutMs,
                  }),
                )
              }
            />
          </label>
          <label>
            {t("Fade out (seconds)")}
            <input
              className="pc-input pc-num"
              type="number"
              min={0}
              value={Math.round(music.fadeOutMs / 100) / 10}
              onChange={(e) =>
                run(
                  edit(draft.id, {
                    op: "fadeMusic",
                    music: music.id,
                    fadeInMs: music.fadeInMs,
                    fadeOutMs: Math.round(Number(e.target.value) * 1000) || 0,
                  }),
                )
              }
            />
          </label>
          <span className="pc-grow" />
          <button
            type="button"
            className="pc-text pc-danger"
            onClick={() => {
              run(edit(draft.id, { op: "removeMusic", music: music.id }));
              onMusicSel(null);
            }}
          >
            {t("Remove from Timeline")}
          </button>
        </div>
      ) : null}
      <div className="pc-marks-head">
        <h2>{t("Chapters and Cuts")}</h2>
        <span className="pc-muted pc-small">
          {t("When you delete a part, what follows moves up to close the gap. You can restore it at the cut.")}
        </span>
      </div>
      {rows.length === 0 && lost.length === 0 ? (
        <p className="pc-muted pc-small">
          {t("Drag on the timeline to select a part, then choose Delete. To add a chapter at the playhead, choose Add Chapter.")}
        </p>
      ) : (
        <ul className="pc-mark-list">
          {rows.map((r) => r.node)}
          {lost}
        </ul>
      )}
    </section>
  );
}

function Assets(
  props: EditorProps & {
    onAsk: (a: Ask) => void;
    sessionsInOrder: EpisodeDraft["sessions"];
    musicAssets: readonly Asset[];
    voiceAssets: readonly Asset[];
  },
): ReactNode {
  const { draft, snap, t, edit, addKitMusic, toast, onAsk, sessionsInOrder, musicAssets, voiceAssets, usePlayer } = props;
  const at = usePlayer((p) => p.positionMs);
  const run = (p: Promise<unknown>): void => {
    p.catch((err) => toast(err instanceof Error ? err.message : String(err), true));
  };
  const size = draft.assets.reduce((n, a) => n + a.size, 0);
  const kitLeft = (["intro", "outro"] as const).filter((slot) => {
    const item = snap.soundKit[slot];
    return item && !musicAssets.some((a) => a.cid === item.cid);
  });
  const name = (a: Asset): string => a.speaker || a.name || t("Record");
  const menu = (a: Asset): ReactNode => (
    <AssetMenu
      t={t}
      items={[
        ...(a.kind === "music"
          ? [{ label: t("Place on Timeline"), onSelect: () => run(edit(draft.id, { op: "placeMusic", asset: a.id, atMs: at })) }]
          : []),
        ...(a.kind === "voice" ? [{ label: t("Rename"), onSelect: () => onAsk({ kind: "rename", asset: a }) }] : []),
        {
          label: t("Delete"),
          danger: true,
          onSelect: () =>
            isUsed(draft, a.id) ? onAsk({ kind: "remove", asset: a }) : run(edit(draft.id, { op: "removeAsset", asset: a.id })),
        },
      ]}
    />
  );
  return (
    <aside className="pc-assets" aria-label={t("Sounds")}>
      <div className="pc-assets-head">
        <h2>{t("Sounds")}</h2>
        <AssetMenu
          t={t}
          label={t("Add")}
          items={[
            { label: t("Record"), onSelect: () => onAsk({ kind: "record" }) },
            { label: t("Import Files"), onSelect: () => onAsk({ kind: "pick" }) },
            ...(snap.tapeTakes.length > 0 ? [{ label: t("Event Recordings"), onSelect: () => onAsk({ kind: "tape" }) }] : []),
          ]}
        />
      </div>
      {sessionsInOrder.length > 0 ? <h3 className="pc-group">{t("Record")}</h3> : null}
      {sessionsInOrder.map((s, i) => {
        const tracks = voiceAssets.filter((a) => a.session === s.id);
        return (
          <div key={s.id} className="pc-card">
            <div className="pc-card-head">
              <span className="pc-grow">
                <strong>{t("Recording {n}", { n: i + 1 })}</strong>
                <span className="pc-muted pc-small">
                  {tracks.length > 1 ? t("{n} tracks, aligned and edited together", { n: tracks.length }) : stamp(s.durationMs)}
                </span>
              </span>
            </div>
            {tracks.map((a, k) => (
              <div key={a.id} className="pc-track">
                <i style={{ background: lanesOf(draft)[k]?.color }} />
                <span className="pc-grow pc-ellipsis" title={a.name}>
                  {name(a)}
                </span>
                <span className="pc-mono pc-small pc-muted">{stamp(a.durationMs)}</span>
                {menu(a)}
              </div>
            ))}
          </div>
        );
      })}
      {musicAssets.length > 0 || kitLeft.length > 0 ? <h3 className="pc-group">{t("Music and Other Audio")}</h3> : null}
      {musicAssets.map((a) => (
        <div key={a.id} className="pc-card pc-track">
          <i className="pc-music-dot" />
          <span className="pc-grow">
            <span className="pc-ellipsis">{a.name || t("Music")}</span>
            <span className="pc-muted pc-small">
              {stamp(a.durationMs)}
              {isUsed(draft, a.id) ? "" : ` · ${t("Not used")}`}
            </span>
          </span>
          {menu(a)}
        </div>
      ))}
      {kitLeft.map((slot) => {
        const item = snap.soundKit[slot];
        return item ? (
          <div key={slot} className="pc-card pc-track">
            <i className="pc-music-dot" />
            <span className="pc-grow">
              <span className="pc-ellipsis">{item.label}</span>
              <span className="pc-muted pc-small">{slot === "intro" ? t("The show’s intro music") : t("The show’s outro music")}</span>
            </span>
            <button type="button" className="pc-text pc-link" onClick={() => run(addKitMusic(draft.id, slot))}>
              {t("Use in This Episode")}
            </button>
          </div>
        ) : null;
      })}
      <span className="pc-grow" />
      <p className="pc-muted pc-small">
        {t("{size} in total, stored only on this device.", { size: `${Math.round(size / 1024 / 1024)} MB` })}
      </p>
    </aside>
  );
}

function AssetMenu(props: { t: T; label?: string; items: { label: string; danger?: boolean; onSelect: () => void }[] }): ReactNode {
  return (
    <Menu
      trigger={
        props.label ? (
          <button type="button" className="pc-key">
            + {props.label}
          </button>
        ) : (
          <button type="button" className="pc-icon" aria-label={props.t("More")}>
            ···
          </button>
        )
      }
      items={props.items}
    />
  );
}

function Info(props: EditorProps): ReactNode {
  const { draft, snap, t, setFields, uploadImage, pickArchiveCover, loadTapeQuotes, toast, useFile } = props;
  const [title, setTitle] = useState(draft.title);
  const [about, setAbout] = useState(draft.about);
  const [num, setNum] = useState(draft.episodeNumber > 0 ? String(draft.episodeNumber) : "");
  const [matSheet, setMatSheet] = useState<"cover" | "notes" | null>(null);
  const [pendingAbouts, setPendingAbouts] = useState<readonly string[]>([]);
  const coverRef = useRef<HTMLInputElement | null>(null);
  const coverUrl = useFile(draft.cover?.cid ?? "", draft.cover?.mime ?? "image/jpeg");
  const [prevMeta, setPrevMeta] = useState({ id: draft.id, title: draft.title, about: draft.about, n: draft.episodeNumber });
  if (draft.id !== prevMeta.id || draft.title !== prevMeta.title || draft.about !== prevMeta.about || draft.episodeNumber !== prevMeta.n) {
    if (draft.id !== prevMeta.id) {
      setTitle(draft.title);
      setAbout(draft.about);
      setNum(draft.episodeNumber > 0 ? String(draft.episodeNumber) : "");
      if (pendingAbouts.length > 0) setPendingAbouts([]);
    } else {
      if (draft.title !== prevMeta.title) setTitle(draft.title);
      if (draft.about !== prevMeta.about) {
        const hit = pendingAbouts.indexOf(draft.about);
        if (hit >= 0) setPendingAbouts(pendingAbouts.slice(hit + 1));
        else {
          setAbout(draft.about);
          if (pendingAbouts.length > 0) setPendingAbouts([]);
        }
      }
      if (draft.episodeNumber !== prevMeta.n) setNum(draft.episodeNumber > 0 ? String(draft.episodeNumber) : "");
    }
    setPrevMeta({ id: draft.id, title: draft.title, about: draft.about, n: draft.episodeNumber });
  }
  const run = (p: Promise<unknown>): void => {
    p.catch((err) => toast(err instanceof Error ? err.message : String(err), true));
  };
  const appendToAbout = (snippet: string): void => {
    const clean = snippet.trim();
    if (!clean) return;
    const nextAbout = (about.trim() ? `${about.trim()}\n\n${clean}` : clean).slice(0, 4000);
    setAbout(nextAbout);
    if (nextAbout !== draft.about) setPendingAbouts((cur) => [...cur, nextAbout]);
    run(setFields(draft.id, { about: nextAbout }));
    setMatSheet(null);
    toast(t("Added to the episode description"));
  };
  const formatMaterialNote = (item: ArchiveMaterialItem): string => {
    if (item.kind === "link" && item.url) return `${item.title}\n${item.url}`;
    const body = item.fullText?.trim() || item.excerpt.trim();
    if (item.workKind === "recap" || item.workKind === "article" || item.article !== undefined) {
      if (!body) return item.title;
      if (!item.title.trim() || body === item.title || body.startsWith(`${item.title}\n`)) return body;
      return `${item.title}\n${body}`;
    }
    if (body && body !== item.title) return `${item.title}\n${body}`;
    return item.title;
  };
  const formatQuoteNote = (item: ArchiveMaterialItem, q: TapeQuote): string =>
    `「${q.text}」${q.speaker ? ` — ${q.speaker}` : ""}（${item.title} ${q.timeLabel}）`;
  const hasAnyMaterials = (snap.archiveMaterials?.length ?? 0) + (snap.privateMaterials?.length ?? 0) > 0;
  const stale = draft.lastExport ? draft.lastExport.from < draft.editedAt : false;
  return (
    <>
      <div className="pc-cover-row">
        {coverUrl ? <img className="pc-cover" src={coverUrl} alt={t("Episode cover")} /> : <span className="pc-cover" aria-hidden="true" />}
        <div className="pc-cover-side">
          <span className="pc-muted pc-small">{draft.cover ? t("This episode’s cover.") : t("Using the show’s cover.")}</span>
          <div className="pc-cover-btns">
            <Button onClick={() => coverRef.current?.click()}>{draft.cover ? t("Change Image") : t("Set for this episode only")}</Button>
            {pickArchiveCover ? <Button onClick={() => setMatSheet("cover")}>{t("Choose from Archive")}</Button> : null}
          </div>
          {draft.cover ? (
            <button type="button" className="pc-text" onClick={() => run(setFields(draft.id, { cover: null }))}>
              {t("Use Show Cover")}
            </button>
          ) : null}
          <input
            ref={coverRef}
            type="file"
            accept="image/jpeg,image/png"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) run(uploadImage(f).then((cover) => setFields(draft.id, { cover })));
            }}
          />
        </div>
      </div>
      <div className="pc-two">
        <label className="pc-field pc-grow">
          <span>{t("Title")}</span>
          <input
            className="pc-input"
            value={title}
            placeholder={t("Untitled episode")}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={() => title !== draft.title && run(setFields(draft.id, { title }))}
          />
        </label>
        <label className="pc-field pc-n">
          <span>{t("Episode number")}</span>
          <input
            className="pc-input"
            inputMode="numeric"
            value={num}
            onChange={(e) => setNum(e.target.value.replace(/[^0-9]/g, ""))}
            onBlur={() => {
              const n = Number(num) || 0;
              if (n !== draft.episodeNumber) run(setFields(draft.id, { episodeNumber: n }));
            }}
          />
        </label>
      </div>
      <div className="pc-field">
        <div className="pc-field-head">
          <label htmlFor={`pc-about-${draft.id}`}>{t("Description")}</label>
          {hasAnyMaterials || loadTapeQuotes ? (
            <button type="button" className="pc-text pc-link" onClick={() => setMatSheet("notes")}>
              {t("Quote from Archive")}
            </button>
          ) : null}
        </div>
        <textarea
          id={`pc-about-${draft.id}`}
          className="pc-input pc-area"
          rows={6}
          value={about}
          onChange={(e) => setAbout(e.target.value)}
          onBlur={() => about !== draft.about && run(setFields(draft.id, { about }))}
        />
        <span className="pc-muted pc-small">{t("When you copy the description, each chapter’s time and title is added after it.")}</span>
      </div>
      <div className="pc-facts">
        <h3>{t("Episode progress")}</h3>
        <dl>
          <dt>{t("Episode")}</dt>
          <dd>{`${stamp(timelineLength(draft))} · ${t("{n} chapters", { n: draft.chapters.length })}`}</dd>
          <dt>{t("Edit")}</dt>
          <dd>{t("{n} cuts", { n: cutPoints(draft.clips).length })}</dd>
          <dt>{t("Export")}</dt>
          <dd>
            {draft.lastExport ? (stale ? t("Edited since export", { $ctx: "export detail row" }) : t("Up to date")) : t("Not exported yet")}
          </dd>
        </dl>
      </div>
      {matSheet !== null ? (
        <Sheet
          open
          onOpenChange={(o) => {
            if (!o) setMatSheet(null);
          }}
          title={matSheet === "cover" ? t("Choose Cover from Archive") : t("Quote Items from Archive")}
          closeLabel={t("Close")}
        >
          <MaterialPicker
            archiveItems={snap.archiveMaterials ?? []}
            privateItems={snap.privateMaterials ?? []}
            channels={snap.channels ?? []}
            allowedKinds={matSheet === "cover" ? ["image"] : ["audio", "text", "link", "file"]}
            {...(loadTapeQuotes ? { onLoadTapeQuotes: loadTapeQuotes } : {})}
            useFile={useFile}
            renderQuoteActions={(item, q) => (
              <Button variant="primary" onClick={() => appendToAbout(formatQuoteNote(item, q))}>
                {t("Add to Description")}
              </Button>
            )}
            renderItemActions={(item, { expanded, toggleAudio }) =>
              matSheet === "cover" ? (
                item.cid && pickArchiveCover ? (
                  <Button
                    variant="primary"
                    onClick={() => {
                      if (!item.cid) return;
                      run(
                        pickArchiveCover(item.cid, item.mime ?? "image/jpeg")
                          .then((cover) => setFields(draft.id, { cover }))
                          .then(() => setMatSheet(null)),
                      );
                    }}
                  >
                    {t("Set as Cover")}
                  </Button>
                ) : null
              ) : item.kind === "audio" ||
                (item.workKind === "replay" && Boolean(item.tapeKey || item.inlineQuotes?.length || item.deck?.takeRef)) ? (
                <>
                  <Button variant="primary" onClick={toggleAudio}>
                    {expanded ? t("Hide Quotes") : t("Show Quotes")}
                  </Button>
                  <Button onClick={() => appendToAbout(formatMaterialNote(item))}>{t("Add to Description")}</Button>
                </>
              ) : (
                <Button variant="primary" onClick={() => appendToAbout(formatMaterialNote(item))}>
                  {t("Add to Description")}
                </Button>
              )
            }
            labels={podcastPickerLabels(t)}
          />
        </Sheet>
      ) : null}
    </>
  );
}
