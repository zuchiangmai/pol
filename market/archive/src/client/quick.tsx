import type { EntryProps } from "@pol/ui";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import {
  type ArchiveCardFace,
  kindWord,
  latestShared,
  type RecordingItem,
  RetentionRing,
  recapRetention,
  recentRecordings,
  type SharedItem,
  shortTitle,
  topicOf,
  waveformBars,
  whoOf,
} from "./card.tsx";
import { linkParts } from "./lib/link.ts";
import { blockCodesOf, blockHrefOf, chanCodesOf, chanHrefById } from "./lib/routes.ts";
import { clock } from "./lib/tape.ts";

type QuickProps = EntryProps<"desk.quick", ArchiveCardFace, never, "archive">;

const SPEEDS = [1, 1.25, 1.5] as const;

export function ArchiveRecordingsQuick({ go, useArchive, useNames, useFile, loadTapes, t }: QuickProps): ReactNode {
  const w = useArchive((a) => a);
  const names = useNames((n) => n);
  const recordings = useMemo(() => recentRecordings(w, 6), [w]);
  const [recIdx, setRecIdx] = useState(0);
  const [langCode, setLangCode] = useState("");
  const [rate, setRate] = useState<(typeof SPEEDS)[number]>(1);
  const [playing, setPlaying] = useState(false);
  const [curMs, setCurMs] = useState(0);
  const [phase, setPhase] = useState(0);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const cur: RecordingItem | undefined = recordings[Math.min(recIdx, Math.max(0, recordings.length - 1))];
  const chanCodes = useMemo(() => chanCodesOf(w), [w]);
  const blockCodes = useMemo(() => blockCodesOf(w), [w]);

  useEffect(() => {
    if (!loadTapes) return;
    const missing = recordings.map((r) => r.b.take).filter((id) => id !== "" && !w.tapes.has(id));
    if (missing.length > 0) void loadTapes(missing);
  }, [recordings, w.tapes, loadTapes]);

  const tracks = cur?.tracks ?? [];
  const activeTrack = tracks.find((tr) => tr.code === langCode) ?? tracks[0];
  const audioUrl = useFile(cur?.audioCid ?? "", cur?.audioMime || "audio/webm");
  const totalMs = Math.max(1000, cur?.durMs || (activeTrack?.lines.at(-1)?.t ?? 0) + 15_000);
  const baseBars = useMemo(() => (cur ? waveformBars(cur.b.id, 36, cur.tape) : []), [cur]);

  useEffect(() => {
    if (audioRef.current) audioRef.current.playbackRate = rate;
  }, [rate]);

  useEffect(() => {
    if (!playing) return undefined;
    let raf = 0;
    let last = performance.now();
    const step = (ts: number): void => {
      if (ts - last >= 70) {
        last = ts;
        setPhase((p) => p + 0.55);
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    const timer = setInterval(() => {
      const el = audioRef.current;
      if (el && !el.paused && Number.isFinite(el.duration) && el.duration > 0) return;
      setCurMs((prev) => {
        const next = prev + 250 * rate;
        return next >= totalMs ? 0 : next;
      });
    }, 250);
    return () => {
      cancelAnimationFrame(raf);
      clearInterval(timer);
    };
  }, [playing, rate, totalMs]);

  if (!cur) {
    return (
      <div className="arc-quick">
        <p className="arc-q-empty">{t("No recordings yet.")}</p>
        <div className="arc-q-actions">
          <button type="button" className="arc-q-btn" data-variant="primary" onClick={() => go("/archive")}>
            {t("Open Archive")}
          </button>
        </div>
      </div>
    );
  }

  const togglePlay = (): void => {
    const next = !playing;
    setPlaying(next);
    const el = audioRef.current;
    if (!el || !audioUrl) return;
    if (next) {
      el.playbackRate = rate;
      void el.play()?.catch(() => undefined);
    } else {
      el.pause();
    }
  };

  const seekTo = (ms: number): void => {
    const clamped = Math.max(0, Math.min(totalMs, ms));
    setCurMs(clamped);
    const el = audioRef.current;
    if (el && audioUrl) {
      try {
        el.currentTime = clamped / 1000;
      } catch {}
    }
  };

  const lines = activeTrack?.lines ?? [];
  const activeLineIdx = lines.reduce((acc, line, idx) => (line.t <= curMs ? idx : acc), lines.length > 0 ? 0 : -1);
  const playedBars = Math.round((Math.min(curMs, totalMs) / totalMs) * baseBars.length);
  const itemHref = blockHrefOf(w, cur.b.id, cur.chan?.id, chanCodes, blockCodes);

  return (
    <div className="arc-quick">
      {recordings.length > 1 ? (
        <div className="arc-q-tabs">
          {recordings.map((rec, i) => (
            <button
              key={rec.b.id}
              type="button"
              className="arc-q-tab"
              aria-pressed={i === Math.min(recIdx, recordings.length - 1)}
              onClick={() => {
                audioRef.current?.pause();
                setPlaying(false);
                setRecIdx(i);
                setCurMs(0);
              }}
            >
              {rec.title}
            </button>
          ))}
        </div>
      ) : null}

      <div className="arc-q-deck">
        <div className="arc-q-deck-top">
          <button
            type="button"
            className="arc-w-rec-play"
            aria-label={playing ? t("Pause", { $ctx: "Button: pause recording" }) : t("Play")}
            onClick={togglePlay}
          >
            {playing ? (
              <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
                <rect x="2.5" y="2" width="3.2" height="10" rx="1" fill="currentColor" />
                <rect x="8.3" y="2" width="3.2" height="10" rx="1" fill="currentColor" />
              </svg>
            ) : (
              <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
                <polygon points="3,1.5 12.5,7 3,12.5" fill="currentColor" />
              </svg>
            )}
          </button>
          <div className="arc-q-deck-main">
            <div className="arc-q-deck-title-row">
              <b className="arc-q-deck-title" dir="auto">
                {cur.title}
              </b>
              <span className="arc-q-clock">{`${clock(curMs)} / ${clock(totalMs)}`}</span>
            </div>
            <div
              className="arc-q-wave-box"
              role="slider"
              tabIndex={0}
              aria-label={t("Playback position")}
              aria-valuemin={0}
              aria-valuemax={Math.round(totalMs / 1000)}
              aria-valuenow={Math.round(curMs / 1000)}
              onClick={(ev) => {
                const rect = ev.currentTarget.getBoundingClientRect();
                if (rect.width > 0) seekTo(((ev.clientX - rect.left) / rect.width) * totalMs);
              }}
              onKeyDown={(ev) => {
                if (ev.key === "ArrowRight") seekTo(curMs + 5000);
                else if (ev.key === "ArrowLeft") seekTo(curMs - 5000);
              }}
            >
              <svg className="arc-q-wave" viewBox={`0 0 ${baseBars.length * 8} 30`} aria-hidden="true">
                {baseBars
                  .map((h, step) => ({ id: recBarKey(cur.b.id, step), h, step }))
                  .map((bar) => {
                    const wave = playing ? Math.max(5, Math.min(28, bar.h + Math.sin(phase + bar.step * 0.65) * 3)) : bar.h;
                    return (
                      <rect
                        key={bar.id}
                        x={bar.step * 8}
                        y={29 - wave}
                        width="4.8"
                        height={wave}
                        rx="2.2"
                        fill={bar.step < playedBars ? "var(--ui-clay)" : "color-mix(in srgb, var(--ui-ink) 20%, var(--ui-line))"}
                      />
                    );
                  })}
              </svg>
            </div>
          </div>
        </div>

        <div className="arc-q-controls">
          <div className="arc-q-pills">
            {tracks.map((tr) => (
              <button
                key={tr.code}
                type="button"
                className="arc-q-pill"
                aria-pressed={activeTrack?.code === tr.code}
                onClick={() => setLangCode(tr.code)}
              >
                {tr.label}
              </button>
            ))}
          </div>
          <div className="arc-q-pills">
            {SPEEDS.map((sp) => (
              <button key={sp} type="button" className="arc-q-pill arc-q-pill-mono" aria-pressed={rate === sp} onClick={() => setRate(sp)}>
                {`${sp.toFixed(sp === 1.25 ? 2 : 1)}×`}
              </button>
            ))}
          </div>
        </div>

        {audioUrl ? (
          <audio
            ref={audioRef}
            preload="metadata"
            src={audioUrl}
            onEnded={() => setPlaying(false)}
            onTimeUpdate={(ev) => setCurMs(ev.currentTarget.currentTime * 1000)}
          >
            <track kind="captions" />
          </audio>
        ) : null}
      </div>

      {lines.length > 0 ? (
        <div className="arc-q-script">
          {lines
            .slice(0, 16)
            .map((line, step) => ({ id: `${line.t}-${step}`, line, active: step === activeLineIdx }))
            .map((entry) => (
              <button
                key={entry.id}
                type="button"
                className="arc-q-tr-row"
                data-active={entry.active ? "" : undefined}
                onClick={() => seekTo(entry.line.t)}
              >
                <span className="arc-q-tr-at">{clock(entry.line.t)}</span>
                <span className="arc-q-tr-text" dir="auto">
                  {entry.line.text}
                </span>
              </button>
            ))}
        </div>
      ) : (
        <p className="arc-q-quote" dir="auto">
          {cur.quote || whoOf(cur.b, names)}
        </p>
      )}

      <div className="arc-q-actions">
        <button type="button" className="arc-q-btn" data-variant="soft" onClick={() => go("/archive")}>
          {t("Open Archive")}
        </button>
        <button type="button" className="arc-q-btn" data-variant="primary" onClick={() => go(itemHref)}>
          {t("Open Recording")}
        </button>
      </div>
    </div>
  );
}

const recBarKey = (id: string, i: number): string => `${id}:${i}`;

function SharedReaderBody({
  item,
  who,
  useFile,
  t,
}: {
  readonly item: SharedItem;
  readonly who: string;
  readonly useFile: QuickProps["useFile"];
  readonly t: QuickProps["t"];
}): ReactNode {
  const { b, chan } = item;
  const isPhoto = b.kind === "image" && b.pic !== "";
  const picSrc = useFile(isPhoto ? b.pic : "", b.picType || "image/jpeg");
  const title = shortTitle(b, chan, t) || kindWord(b, t);
  const paras = (b.body || b.desc)
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);

  if (isPhoto) {
    return (
      <div className="arc-q-reader">
        <div className="arc-q-photo-frame">
          {picSrc ? <img src={picSrc} alt={title} draggable={false} /> : <span className="arc-q-photo-blank" />}
        </div>
        <div className="arc-q-reader-meta">
          <b className="arc-q-reader-title" dir="auto">
            {title}
          </b>
          <span className="arc-q-reader-by" dir="auto">
            {[who, chan?.title].filter(Boolean).join(" · ")}
          </span>
        </div>
        {paras.length > 0 ? (
          <p className="arc-q-reader-p" dir="auto">
            {paras[0]}
          </p>
        ) : null}
      </div>
    );
  }

  const linkInfo = b.kind === "link" ? linkParts(b) : undefined;
  return (
    <div className="arc-q-reader arc-q-reader-paper">
      <div className="arc-q-reader-head">
        <span className="arc-q-kind-badge">{kindWord(b, t)}</span>
        <span className="arc-q-reader-by" dir="auto">
          {[who, chan?.title].filter(Boolean).join(" · ")}
        </span>
      </div>
      <h3 className="arc-q-reader-serif" dir="auto">
        {title}
      </h3>
      {linkInfo?.host || b.site || b.url ? (
        <span className="arc-q-reader-host" dir="auto">
          {linkInfo?.host || b.site || b.url}
        </span>
      ) : null}
      {paras.length > 0 ? (
        <div className="arc-q-reader-prose">
          {paras
            .slice(0, 6)
            .map((text, step) => ({ id: `${b.id}-p-${step}`, text }))
            .map((para) => (
              <p key={para.id} className="arc-q-reader-p" dir="auto">
                {para.text}
              </p>
            ))}
        </div>
      ) : null}
    </div>
  );
}

export function ArchiveLatestQuick({ choice, go, useArchive, useNames, useFile, t }: QuickProps): ReactNode {
  const w = useArchive((a) => a);
  const names = useNames((n) => n);
  const topic = useMemo(() => topicOf(w, choice), [w, choice]);
  const items = useMemo(() => latestShared(w, 6, topic), [w, topic]);
  const chanCodes = useMemo(() => chanCodesOf(w), [w]);
  const blockCodes = useMemo(() => blockCodesOf(w), [w]);
  const [idx, setIdx] = useState(0);

  const to = topic ? chanHrefById(w, topic.id, chanCodes) : "/archive";
  const cur = items[Math.min(idx, Math.max(0, items.length - 1))];

  if (!cur) {
    return (
      <div className="arc-quick">
        <p className="arc-q-empty">{t("Nothing shared yet")}</p>
        <div className="arc-q-actions">
          <button type="button" className="arc-q-btn" data-variant="primary" onClick={() => go(to)}>
            {t("Open Archive")}
          </button>
        </div>
      </div>
    );
  }

  const itemHref = blockHrefOf(w, cur.b.id, cur.chan?.id, chanCodes, blockCodes);

  return (
    <div className="arc-quick">
      {items.length > 1 ? (
        <div className="arc-q-tabs">
          {items.map((item, i) => (
            <button
              key={item.b.id}
              type="button"
              className="arc-q-tab"
              aria-pressed={i === Math.min(idx, items.length - 1)}
              onClick={() => setIdx(i)}
            >
              {shortTitle(item.b, item.chan, t) || kindWord(item.b, t)}
            </button>
          ))}
        </div>
      ) : null}

      <SharedReaderBody item={cur} who={whoOf(cur.b, names)} useFile={useFile} t={t} />

      <div className="arc-q-actions">
        <button type="button" className="arc-q-btn" data-variant="soft" onClick={() => go(to)}>
          {t("Open Archive")}
        </button>
        <button type="button" className="arc-q-btn" data-variant="primary" onClick={() => go(itemHref)}>
          {t("Open Item")}
        </button>
      </div>
    </div>
  );
}

export function ArchiveRecapsQuick({ go, useArchive, useNow, t }: QuickProps): ReactNode {
  const w = useArchive((a) => a);
  const now = useNow((n) => n);
  const retention = useMemo(() => recapRetention(w, now), [w, now]);
  const chanCodes = useMemo(() => chanCodesOf(w), [w]);
  const [filter, setFilter] = useState<"missing" | "all">("missing");

  const shown = useMemo(
    () => (filter === "missing" ? retention.allRows.filter((r) => r.missing) : retention.allRows).slice(0, 10),
    [retention.allRows, filter],
  );

  return (
    <div className="arc-quick">
      <div className="arc-q-recap-bar">
        <div className="arc-q-recap-stat">
          <b className="arc-q-recap-num">{retention.missingCount}</b>
          <span className="arc-q-recap-sub">
            {t("{done} of {total} archived", { done: retention.completeCount, total: retention.totalCount })}
          </span>
        </div>
        <div className="arc-q-pills">
          <button type="button" className="arc-q-pill" aria-pressed={filter === "missing"} onClick={() => setFilter("missing")}>
            {t("Missing")}
          </button>
          <button type="button" className="arc-q-pill" aria-pressed={filter === "all"} onClick={() => setFilter("all")}>
            {t("All")}
          </button>
        </div>
        <RetentionRing pct={retention.pct} size={46} />
      </div>

      {shown.length > 0 ? (
        <div className="arc-w-recap-list">
          {shown.map((row) => (
            <button
              key={row.chan.id}
              type="button"
              className="arc-w-recap-row arc-q-recap-btn"
              onClick={() => go(chanHrefById(w, row.chan.id, chanCodes))}
            >
              <span className="arc-w-recap-time">{row.dateLabel || row.timeLabel || "—"}</span>
              <span className="arc-w-recap-title" dir="auto">
                {row.title || t("No name")}
              </span>
              <span className={`arc-w-chip ${row.hasPhotos ? "arc-w-chip-ok" : "arc-w-chip-miss"}`}>
                {row.hasPhotos ? t("✓ Photos") : t("No photos")}
              </span>
              <span className={`arc-w-chip ${row.hasAudio ? "arc-w-chip-ok" : "arc-w-chip-miss"}`}>
                {row.hasAudio ? t("✓ Audio") : t("No audio")}
              </span>
            </button>
          ))}
        </div>
      ) : (
        <p className="arc-q-empty">{t("All past events archived.")}</p>
      )}

      <div className="arc-q-actions">
        <button type="button" className="arc-q-btn" data-variant="primary" onClick={() => go("/archive")}>
          {t("Open Archive")}
        </button>
      </div>
    </div>
  );
}
