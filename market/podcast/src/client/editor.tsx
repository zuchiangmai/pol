import { Button } from "@pol/ui-kit/button";
import { MaterialPicker } from "@pol/ui-kit/material-picker";
import { Menu } from "@pol/ui-kit/menu";
import { PageBar } from "@pol/ui-kit/page-bar";
import { Sheet } from "@pol/ui-kit/sheet";
import { type KeyboardEvent, type PointerEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { chapterTimes, cutPoints, isUsed } from "../edit.ts";
import type { ArchiveMaterialItem, Asset, EpisodeDraft, PodcastSnapshot, TapeQuote } from "../model.ts";
import { findPauses, PAUSE_RULE, type PauseSuggestion, pauseKey, suggestionsOf } from "../pauses.ts";
import { type PodcastProps, stamp, type T } from "./face.ts";
import { barsOf, type Lane, lanesOf, mutesOf, piecesOf, seamsOf, timelineLength } from "./lanes.ts";
import { noiseKey } from "./noise.ts";
import { draftTitle, PODCAST_PICTURE } from "./page.tsx";
import { WAVE_RATE } from "./player.ts";
import { AddSheets, type Ask, ExportSheet, podcastPickerLabels } from "./sheets.tsx";
import { Suggest } from "./suggest.tsx";
import { TranscriptPanel } from "./transcript.tsx";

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
  if (s < 60) return t("{s} 秒", { s });
  const m = Math.floor(s / 60);
  return s % 60 === 0 ? t("{m} 分", { m }) : t("{m} 分 {s} 秒", { m, s: s % 60 });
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

  const lastTotal = useRef(total);
  useEffect(() => {
    if (total > lastTotal.current && view.to >= lastTotal.current - 1) setView({ from: 0, to: Math.max(MIN_VIEW_MS, total) });
    else if (total < lastTotal.current && view.to > total) {
      const len = Math.min(view.to - view.from, Math.max(MIN_VIEW_MS, total));
      setView({ from: Math.max(0, total - len), to: Math.max(total, MIN_VIEW_MS) });
    }
    lastTotal.current = total;
  }, [total, view.from, view.to]);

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
  const backLabel = backTarget === "/podcast" ? t("返回单集列表") : t("返回");
  const goBack = (): void => (props.up ? props.up(backTarget) : go(backTarget));
  const epTitle = draftTitle(draft, t);
  const editorActions = (
    <>
      <span className="pc-muted pc-small pc-bar-sub">
        {[draft.episodeNumber > 0 ? t("第 {n} 期", { n: draft.episodeNumber }) : "", t("草稿")].filter(Boolean).join(" · ")}
      </span>
      <span className="pc-muted pc-small pc-saved">{t("已保存在这台设备上")}</span>
      <Button variant="primary" onClick={() => setExportOpen(true)} disabled={draft.clips.length === 0 && draft.music.length === 0}>
        {t("导出")}
      </Button>
    </>
  );
  const appTitle = props.useApps((apps) => apps.find((a) => a.name === "podcast")?.title ?? t("播客"));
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
      <nav className="pc-panes" aria-label={t("剪辑器")}>
        {(
          [
            ["edit", t("剪辑")],
            ["transcript", t("文稿")],
            ["assets", t("素材")],
            ["suggest", t("建议")],
            ["info", t("单集资料")],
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
        <main className="pc-center" aria-label={t("剪辑")}>
          {!hasSound ? (
            <div className="pc-empty">
              <h2>{t("这一期还没有声音")}</h2>
              <p className="pc-muted">{t("录音，或导入录好的文件。一次导入同一场录音的几条音轨时，会自动对齐。")}</p>
              <div className="pc-row-actions">
                <Button variant="primary" onClick={() => setAsk({ kind: "record" })}>
                  {t("录音")}
                </Button>
                <Button onClick={() => setAsk({ kind: "pick" })}>{t("导入文件")}</Button>
                {snap.tapeTakes.length > 0 ? <Button onClick={() => setAsk({ kind: "tape" })}>{t("现场录音")}</Button> : null}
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
                        {chapter.title || t("未命名章节")}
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
                        {lane.speaker || t("音轨 {n}", { n: lane.index + 1 })}
                      </span>
                      <button
                        type="button"
                        className={`pc-mini${lane.muted ? " on" : ""}`}
                        aria-pressed={lane.muted}
                        onClick={() => {
                          for (const a of lane.assets) run(edit(draft.id, { op: "muteTrack", asset: a.id, muted: !lane.muted }));
                        }}
                      >
                        {t("静音")}
                      </button>
                    </div>
                  ))}
                  <div className="pc-head pc-head-music">
                    <span className="pc-who">
                      <i className="pc-music-dot" />
                      {t("配乐")}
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
                          {asset?.name || t("配乐")}
                        </button>
                      );
                    })}
                    {draft.music.length === 0 ? (
                      <span className="pc-muted pc-small pc-music-hint">{t("在素材里选「放到时间线」，添加配乐。")}</span>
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
                            aria-label={t("恢复这里删掉的 {d}", { d: duration(c.removedMs, t) })}
                          >
                            {t("已删 {d}", { d: duration(c.removedMs, t) })}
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
                        <b>{t("停顿 {s} 秒", { s: ((focused.pause.toMs - focused.pause.fromMs) / 1000).toFixed(1) })}</b>
                      </span>
                    ) : null}
                    {sel ? (
                      <span className="pc-sel" style={{ left: xOf(sel.fromMs), width: Math.max(2, xOf(sel.toMs) - xOf(sel.fromMs)) }}>
                        <b>{t("已选 {d}", { d: duration(sel.toMs - sel.fromMs, t) })}</b>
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
                  aria-label={player.playing ? t("暂停") : t("播放")}
                  onClick={toggle}
                  disabled={player.loading}
                >
                  {player.playing ? "❚❚" : "▶"}
                </button>
                <span className="pc-mono pc-pos">{stamp(player.positionMs)}</span>
                <span className="pc-muted pc-small">{player.loading ? t("正在读取音频…") : t("共 {d}", { d: stamp(total) })}</span>
                <span className="pc-zoom">
                  <button type="button" className="pc-mini" aria-label={t("缩小")} onClick={() => zoom(2)}>
                    −
                  </button>
                  <button type="button" className="pc-mini" aria-label={t("放大")} onClick={() => zoom(0.5)}>
                    +
                  </button>
                  <button type="button" className="pc-mini" onClick={() => setView({ from: 0, to: Math.max(MIN_VIEW_MS, total) })}>
                    {t("全部")}
                  </button>
                </span>
                <span className="pc-grow" />
                <Key keep={keep} label={t("切开")} k="S" onClick={() => run(edit(draft.id, { op: "split", atMs: player.positionMs }))} />
                <Key keep={keep} label={t("删除")} k="Delete" danger disabled={!sel} onClick={cutSelection} />
                <Key keep={keep} label={t("静音所选")} k="" disabled={!sel || sel.lane === undefined} onClick={muteSelection} />
                <Key keep={keep} label={t("添加章节")} k="M" onClick={addChapter} />
                <Key keep={keep} label={t("撤销")} k="⌘Z" disabled={history.undo === 0} onClick={() => run(undo(draft.id))} />
              </div>
            </section>
          )}
          {hasSound ? (
            <>
              <div className="pc-center-tabs" role="tablist" aria-label={t("剪辑辅助视图")}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={centerTab === "marks"}
                  className={centerTab === "marks" ? "on" : ""}
                  onClick={() => actions.setCenterTab("marks")}
                >
                  {t("章节与切点")}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={centerTab === "transcript"}
                  className={centerTab === "transcript" ? "on" : ""}
                  onClick={() => actions.setCenterTab("transcript")}
                >
                  <span>{t("文稿")}</span>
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
        <aside className="pc-info" aria-label={side === "suggest" ? t("建议") : t("单集资料")}>
          <div className="pc-side-tabs" role="tablist">
            {(
              [
                ["suggest", t("建议")],
                ["info", t("单集资料")],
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
              ? t("正在提取音轨… {p}%", { p: Math.round(work.share * 100) })
              : work.kind === "transcribe"
                ? t("正在准备转写… {p}%", { p: Math.round(work.share * 100) })
                : t("正在导入… {p}%", { p: Math.round(work.share * 100) })}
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
      title={t("全集概览")}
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
              aria-label={t("取消这一段的静音")}
            >
              {t("已静音")}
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
            aria-label={t("章节标题")}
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
            {chapter.title || t("未命名章节")}
            {atMs === undefined ? <span className="pc-muted pc-small">{` · ${t("这一刻已被删掉")}`}</span> : null}
          </span>
        )}
        {editing ? null : (
          <button type="button" className="pc-text" onClick={() => setRenaming({ id: chapter.id, text: chapter.title })}>
            {t("改名")}
          </button>
        )}
        <button type="button" className="pc-text" onClick={() => run(edit(draft.id, { op: "removeChapter", chapter: chapter.id }))}>
          {t("移除")}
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
          <span className="pc-grow pc-muted">{t("切点 · 这里删了 {d}", { d: duration(c.removedMs, t) })}</span>
          <button type="button" className="pc-text" onClick={() => run(seek(draft, Math.max(0, c.atMs - 3000)))}>
            {t("试听")}
          </button>
          <button type="button" className="pc-text pc-link" onClick={() => run(edit(draft.id, { op: "restore", atMs: c.atMs }))}>
            {t("恢复")}
          </button>
        </li>
      ),
    });
  }
  rows.sort((a, b) => a.at - b.at);
  const music = draft.music.find((m) => m.id === musicSel);
  return (
    <section className="pc-marks" aria-label={t("章节与切点")}>
      {music ? (
        <div className="pc-music-edit">
          <strong>{draft.assets.find((a) => a.id === music.asset)?.name || t("配乐")}</strong>
          <label>
            {t("淡入（秒）")}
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
            {t("淡出（秒）")}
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
            {t("从时间线移除")}
          </button>
        </div>
      ) : null}
      <div className="pc-marks-head">
        <h2>{t("章节与切点")}</h2>
        <span className="pc-muted pc-small">{t("删除一段后，后面的内容自动接上；切点处可以恢复。")}</span>
      </div>
      {rows.length === 0 && lost.length === 0 ? (
        <p className="pc-muted pc-small">{t("在时间线上拖动选一段，按「删除」；在播放位置按「添加章节」。")}</p>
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
  const name = (a: Asset): string => a.speaker || a.name || t("录音");
  const menu = (a: Asset): ReactNode => (
    <AssetMenu
      t={t}
      items={[
        ...(a.kind === "music"
          ? [{ label: t("放到时间线"), onSelect: () => run(edit(draft.id, { op: "placeMusic", asset: a.id, atMs: at })) }]
          : []),
        ...(a.kind === "voice" ? [{ label: t("改名"), onSelect: () => onAsk({ kind: "rename", asset: a }) }] : []),
        {
          label: t("删除"),
          danger: true,
          onSelect: () =>
            isUsed(draft, a.id) ? onAsk({ kind: "remove", asset: a }) : run(edit(draft.id, { op: "removeAsset", asset: a.id })),
        },
      ]}
    />
  );
  return (
    <aside className="pc-assets" aria-label={t("素材")}>
      <div className="pc-assets-head">
        <h2>{t("素材")}</h2>
        <AssetMenu
          t={t}
          label={t("添加")}
          items={[
            { label: t("录音"), onSelect: () => onAsk({ kind: "record" }) },
            { label: t("导入文件"), onSelect: () => onAsk({ kind: "pick" }) },
            ...(snap.tapeTakes.length > 0 ? [{ label: t("现场录音"), onSelect: () => onAsk({ kind: "tape" }) }] : []),
          ]}
        />
      </div>
      {sessionsInOrder.length > 0 ? <h3 className="pc-group">{t("录音")}</h3> : null}
      {sessionsInOrder.map((s, i) => {
        const tracks = voiceAssets.filter((a) => a.session === s.id);
        return (
          <div key={s.id} className="pc-card">
            <div className="pc-card-head">
              <span className="pc-grow">
                <strong>{t("第 {n} 场录音", { n: i + 1 })}</strong>
                <span className="pc-muted pc-small">
                  {tracks.length > 1 ? t("{n} 条音轨，已对齐，一起剪", { n: tracks.length }) : stamp(s.durationMs)}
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
      {musicAssets.length > 0 || kitLeft.length > 0 ? <h3 className="pc-group">{t("配乐与其他音频")}</h3> : null}
      {musicAssets.map((a) => (
        <div key={a.id} className="pc-card pc-track">
          <i className="pc-music-dot" />
          <span className="pc-grow">
            <span className="pc-ellipsis">{a.name || t("配乐")}</span>
            <span className="pc-muted pc-small">
              {stamp(a.durationMs)}
              {isUsed(draft, a.id) ? "" : ` · ${t("没用到")}`}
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
              <span className="pc-muted pc-small">{slot === "intro" ? t("节目的片头音乐") : t("节目的片尾音乐")}</span>
            </span>
            <button type="button" className="pc-text pc-link" onClick={() => run(addKitMusic(draft.id, slot))}>
              {t("用在这一期")}
            </button>
          </div>
        ) : null;
      })}
      <span className="pc-grow" />
      <p className="pc-muted pc-small">{t("共 {size}，只存在这台设备上。", { size: `${Math.round(size / 1024 / 1024)} MB` })}</p>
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
          <button type="button" className="pc-icon" aria-label={props.t("更多操作")}>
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
  const coverRef = useRef<HTMLInputElement | null>(null);
  const coverUrl = useFile(draft.cover?.cid ?? "", draft.cover?.mime ?? "image/jpeg");
  const seen = useRef({ title: draft.title, about: draft.about, n: draft.episodeNumber });
  useEffect(() => {
    if (draft.title !== seen.current.title) setTitle(draft.title);
    if (draft.about !== seen.current.about) setAbout(draft.about);
    if (draft.episodeNumber !== seen.current.n) setNum(draft.episodeNumber > 0 ? String(draft.episodeNumber) : "");
    seen.current = { title: draft.title, about: draft.about, n: draft.episodeNumber };
  }, [draft.title, draft.about, draft.episodeNumber]);
  const run = (p: Promise<unknown>): void => {
    p.catch((err) => toast(err instanceof Error ? err.message : String(err), true));
  };
  const appendToAbout = (snippet: string): void => {
    const clean = snippet.trim();
    if (!clean) return;
    const nextAbout = (about.trim() ? `${about.trim()}\n\n${clean}` : clean).slice(0, 4000);
    setAbout(nextAbout);
    seen.current = { ...seen.current, about: nextAbout };
    run(setFields(draft.id, { about: nextAbout }));
    setMatSheet(null);
    toast(t("已写入单集简介"));
  };
  const formatMaterialNote = (item: ArchiveMaterialItem): string => {
    if (item.kind === "link" && item.url) return `${item.title}\n${item.url}`;
    const body = item.fullText?.trim() || item.excerpt.trim();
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
        {coverUrl ? <img className="pc-cover" src={coverUrl} alt={t("单集封面")} /> : <span className="pc-cover" aria-hidden="true" />}
        <div className="pc-cover-side">
          <span className="pc-muted pc-small">{draft.cover ? t("这一期的封面。") : t("正在使用节目封面。")}</span>
          <div className="pc-cover-btns">
            <Button onClick={() => coverRef.current?.click()}>{draft.cover ? t("换一张") : t("为这一期单独设置")}</Button>
            {pickArchiveCover ? <Button onClick={() => setMatSheet("cover")}>{t("从素材库选图")}</Button> : null}
          </div>
          {draft.cover ? (
            <button type="button" className="pc-text" onClick={() => run(setFields(draft.id, { cover: null }))}>
              {t("改用节目封面")}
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
          <span>{t("标题")}</span>
          <input
            className="pc-input"
            value={title}
            placeholder={t("未命名单集")}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={() => title !== draft.title && run(setFields(draft.id, { title }))}
          />
        </label>
        <label className="pc-field pc-n">
          <span>{t("期号")}</span>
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
          <label htmlFor={`pc-about-${draft.id}`}>{t("简介")}</label>
          {hasAnyMaterials || loadTapeQuotes ? (
            <button type="button" className="pc-text pc-link" onClick={() => setMatSheet("notes")}>
              {t("引用档案素材")}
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
        <span className="pc-muted pc-small">{t("复制简介时，章节的时间和标题会附在后面。")}</span>
      </div>
      <div className="pc-facts">
        <h3>{t("这一期的进度")}</h3>
        <dl>
          <dt>{t("成片")}</dt>
          <dd>{`${stamp(timelineLength(draft))} · ${t("{n} 个章节", { n: draft.chapters.length })}`}</dd>
          <dt>{t("剪辑")}</dt>
          <dd>{t("已删 {n} 处", { n: cutPoints(draft.clips).length })}</dd>
          <dt>{t("导出")}</dt>
          <dd>{draft.lastExport ? (stale ? t("导出之后又改过") : t("是最新的")) : t("还没有导出")}</dd>
        </dl>
      </div>
      {matSheet !== null ? (
        <Sheet
          open
          onOpenChange={(o) => {
            if (!o) setMatSheet(null);
          }}
          title={matSheet === "cover" ? t("从档案馆选择封面") : t("从档案馆引用素材")}
          closeLabel={t("关闭")}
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
                {t("写入简介")}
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
                    {t("设为封面")}
                  </Button>
                ) : null
              ) : item.kind === "audio" ? (
                <>
                  <Button variant="primary" onClick={toggleAudio}>
                    {expanded ? t("收起转写金句") : t("展开转写金句")}
                  </Button>
                  <Button onClick={() => appendToAbout(formatMaterialNote(item))}>{t("写入简介")}</Button>
                </>
              ) : (
                <Button variant="primary" onClick={() => appendToAbout(formatMaterialNote(item))}>
                  {t("写入简介")}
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
