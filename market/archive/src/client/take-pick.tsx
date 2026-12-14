import { presentationFile, presentationMime } from "@pol/app-kit";
import { lang } from "@pol/locale/words";
import { fmt } from "@pol/ui/helpers";
import { Button } from "@pol/ui-kit/button";
import { Calendar } from "@pol/ui-kit/calendar";
import { dayText } from "@pol/ui-kit/date-picker";
import { Popover, PopoverContent, PopoverTrigger } from "@pol/ui-kit/popover";
import { Calendar as CalendarIcon, Mic, Pause, Play, Search, X } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { Archive, Block } from "../model.ts";
import { cleanRecordingOwnName, queryRecordingOptions, type RecordingSegView, SHORT_RECORDING_MS } from "../query.ts";
import type { ExistingSlideOption } from "./add.tsx";
import { noonInZone, openDay, wall } from "./lib/ev.ts";
import { clock } from "./lib/tape.ts";
import type { Shown, T } from "./store.ts";

function publicSource(b: Block | undefined): b is Block {
  return !!b && b.may.see && b.state === "open" && !b.private && !b.waiting;
}

export function deckTakesOf(w: Archive, chanId: string, t: T): readonly DeckTakeOption[] {
  const res = queryRecordingOptions(w, {
    ...(chanId ? { channel: chanId } : {}),
    includeShort: true,
    lang: lang(),
    fallbackName: t("Recording"),
  });
  const recordings = res.items.filter((item) => publicSource(w.blocks.get(item.blockId)));
  return recordings.map((item) => ({
    id: item.takeId,
    title: item.rawTitle || item.ownName,
    ownName: item.ownName,
    dur: item.dur,
    ...(item.eventTitle ? { event: item.eventTitle } : {}),
    ...(item.eventId ? { eventId: item.eventId } : {}),
    ...(chanId && item.eventId === chanId ? { inDest: true } : {}),
    sameAsEvent: item.sameAsEvent,
    dayKey: item.dayKey,
    startClock: item.startClock,
    at: item.at,
    short: item.short,
    sttStatus: item.sttStatus,
    wordCount: item.wordCount,
    segs: item.segs,
    ...(item.audioPart ? { audioPart: item.audioPart } : {}),
    tz: res.tz,
  }));
}

export function deckSlidesOf(w: Archive, chanId: string): readonly ExistingSlideOption[] {
  if (!chanId) return [];
  const chan = w.chans.get(chanId);
  if (!chan) return [];
  const out: ExistingSlideOption[] = [];
  const seen = new Set<string>();
  for (const conn of chan.list) {
    const b: Block | undefined = conn.block !== undefined ? w.blocks.get(conn.block) : undefined;
    if (!publicSource(b) || b.kind !== "file" || (chan.kind === "event" && b.event !== chanId)) continue;
    const f = b.files?.[0];
    if (!f || seen.has(f.file)) continue;
    const format = presentationFile(f);
    if (!format || format === "gslides") continue;
    seen.add(f.file);
    out.push({
      id: b.id,
      cid: f.file,
      name: f.name || `${b.title || "slides"}.${format}`,
      type: presentationMime(format),
      size: f.size,
      pages: b.pages ?? 0,
      title: b.title,
    });
  }
  return out;
}

export async function readSlideFile(
  slide: ExistingSlideOption,
  readBytes?: (cid: string) => Promise<Uint8Array | undefined>,
): Promise<File | null> {
  if (!readBytes) return null;
  const bytes = await readBytes(slide.cid);
  if (!bytes || bytes.byteLength === 0) return null;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new File([copy], slide.name, { type: slide.type });
}

export interface DeckTakeOption {
  readonly id: string;
  readonly title: string;
  readonly dur: number;
  readonly event?: string;
  readonly inDest?: boolean;
  readonly ownName?: string;
  readonly eventId?: string;
  readonly sameAsEvent?: boolean;
  readonly dayKey?: string;
  readonly startClock?: string;
  readonly at?: number;
  readonly short?: boolean;
  readonly sttStatus?: string;
  readonly wordCount?: number;
  readonly segs?: readonly RecordingSegView[];
  readonly audioPart?: { readonly cid: string; readonly mime: string };
  readonly tz?: string;
}

interface NormalizedTake {
  readonly id: string;
  readonly ownName: string;
  readonly rawTitle: string;
  readonly dur: number;
  readonly eventId: string;
  readonly eventTitle: string;
  readonly inDest: boolean;
  readonly sameAsEvent: boolean;
  readonly dayKey: string;
  readonly startClock: string;
  readonly at: number;
  readonly short: boolean;
  readonly sttStatus: string;
  readonly wordCount: number;
  readonly segs: readonly RecordingSegView[];
  readonly preview: {
    readonly t: number;
    readonly text: string;
    readonly matched: boolean;
  } | null;
  readonly matchCount: number;
  readonly slideScore: number;
  readonly audioPart?: { readonly cid: string; readonly mime: string };
}

function highlightText(text: string, query: string): ReactNode {
  const kw = query.trim();
  if (!kw || !text) return text;
  const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const parts = text.split(new RegExp(`(${escaped})`, "gi"));
  if (parts.length <= 1) return text;
  const low = kw.toLowerCase();
  const out: ReactNode[] = [];
  let offset = 0;
  for (const part of parts) {
    const key = offset;
    offset += part.length;
    if (!part) continue;
    out.push(part.toLowerCase() === low ? <mark key={key}>{part}</mark> : <span key={key}>{part}</span>);
  }
  return out;
}

export function TakePick({
  takes,
  dest,
  scopedDest = "",
  value,
  audioFile,
  slideTerms,
  onPickTake,
  onPickAudio,
  loadTapes,
  transcribeTake,
  fileUrl,
  t,
}: {
  readonly takes: readonly DeckTakeOption[];
  readonly dest: string;
  readonly scopedDest?: string;
  readonly value: string;
  readonly audioFile: File | null;
  readonly slideTerms: readonly string[];
  readonly onPickTake: (take: DeckTakeOption) => void;
  readonly onPickAudio: (file: File | null) => void;
  readonly loadTapes?: () => Promise<void>;
  readonly transcribeTake?: (takeId: string) => Promise<void>;
  readonly fileUrl?: (cid: string, type: string) => Promise<Shown | undefined>;
  readonly t: T;
}): ReactNode {
  const [query, setQuery] = useState("");
  const [scopeOverride, setScopeOverride] = useState<{ readonly dest: string; readonly only: boolean } | null>(null);
  const hasDestTakes = useMemo(
    () =>
      dest !== "" &&
      takes.some((x) => !(x.short ?? (x.dur > 0 && x.dur < SHORT_RECORDING_MS)) && (x.eventId === dest || x.inDest === true)),
    [takes, dest],
  );
  const defaultOnly = hasDestTakes && scopedDest !== "" && scopedDest === dest;
  const onlyEvent = hasDestTakes && (scopeOverride?.dest === dest ? scopeOverride.only : defaultOnly);
  const [dayFilter, setDayFilter] = useState("");
  const [calOpen, setCalOpen] = useState(false);
  const [showShort, setShowShort] = useState(false);
  const [playingTake, setPlayingTake] = useState("");
  const [transcribingId, setTranscribingId] = useState("");
  const audioInputRef = useRef<HTMLInputElement>(null);
  const readerScrollRef = useRef<HTMLDivElement>(null);
  const playerRef = useRef<{
    audio: HTMLAudioElement;
    shown: Shown;
    takeId: string;
  } | null>(null);

  useEffect(() => {
    void loadTapes?.();
  }, [loadTapes]);

  useEffect(
    () => () => {
      const cur = playerRef.current;
      if (cur) {
        cur.audio.pause();
        cur.shown.release();
        playerRef.current = null;
      }
    },
    [],
  );

  const tz = useMemo(() => takes.find((x) => x.tz)?.tz ?? "UTC", [takes]);

  const computed = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const days = new Set<string>();
    let formalCount = 0;
    let eventCount = 0;
    let shortCount = 0;
    const rows: NormalizedTake[] = [];

    for (const raw of takes) {
      const ownName = (raw.ownName ?? cleanRecordingOwnName(raw.title)) || t("Recording");
      const eventTitle = raw.event ?? "";
      const eventId = raw.eventId ?? "";
      const matchesDest = dest !== "" && (eventId === dest || raw.inDest === true);
      const sameAsEvent = raw.sameAsEvent ?? (eventTitle !== "" && ownName.trim().toLowerCase() === eventTitle.trim().toLowerCase());
      const short = raw.short ?? (raw.dur > 0 && raw.dur < SHORT_RECORDING_MS);
      const dayKey = raw.dayKey ?? "";
      const segs = raw.segs ?? [];

      if (!short) {
        formalCount += 1;
        if (matchesDest) eventCount += 1;
        if (dayKey) days.add(dayKey);
      } else {
        shortCount += 1;
        if (showShort && dayKey) days.add(dayKey);
      }

      if (onlyEvent && dest && !matchesDest) continue;
      if (dayFilter && dayKey !== dayFilter) continue;

      let matchCount = 0;
      let firstHit: { readonly t: number; readonly text: string } | null = null;
      if (needle !== "") {
        for (const seg of segs) {
          const hitShown = seg.text.toLowerCase().includes(needle);
          const hitOrig = !hitShown && !!seg.orig && seg.orig.toLowerCase().includes(needle);
          if (hitShown || hitOrig) {
            matchCount += 1;
            if (!firstHit)
              firstHit = {
                t: seg.t,
                text: hitShown ? seg.text : (seg.orig ?? seg.text),
              };
          }
        }
        const metaHit =
          ownName.toLowerCase().includes(needle) || raw.title.toLowerCase().includes(needle) || eventTitle.toLowerCase().includes(needle);
        if (!metaHit && matchCount === 0) continue;
      }

      if (short && !showShort && raw.id !== value) continue;

      let slideScore = 0;
      let firstSlideSeg: { readonly t: number; readonly text: string } | null = null;
      if (slideTerms.length > 0 && segs.length > 0) {
        const hay = `${ownName} ${segs.map((s) => `${s.text} ${s.orig ?? ""}`).join(" ")}`.toLowerCase();
        for (const term of slideTerms) {
          if (hay.includes(term)) {
            slideScore += 1;
            if (!firstSlideSeg) {
              const segHit = segs.find((s) => !s.chatter && `${s.text} ${s.orig ?? ""}`.toLowerCase().includes(term));
              if (segHit) firstSlideSeg = { t: segHit.t, text: segHit.text };
            }
          }
        }
      }

      const defaultSeg = segs.find((s) => !s.chatter) ?? segs[0];
      const preview = firstHit
        ? { t: firstHit.t, text: firstHit.text, matched: true }
        : firstSlideSeg
          ? { t: firstSlideSeg.t, text: firstSlideSeg.text, matched: true }
          : defaultSeg
            ? { t: defaultSeg.t, text: defaultSeg.text, matched: false }
            : null;

      rows.push({
        id: raw.id,
        ownName,
        rawTitle: raw.title,
        dur: raw.dur,
        eventId,
        eventTitle,
        inDest: matchesDest,
        sameAsEvent,
        dayKey,
        startClock: raw.startClock ?? "",
        at: raw.at ?? 0,
        short,
        sttStatus: raw.sttStatus ?? "",
        wordCount: raw.wordCount ?? 0,
        segs,
        preview,
        matchCount,
        slideScore,
        ...(raw.audioPart ? { audioPart: raw.audioPart } : {}),
      });
    }

    const inDest = (x: NormalizedTake): number => (x.inDest ? 1 : 0);
    rows.sort((a, b) => {
      if (needle !== "") return b.matchCount - a.matchCount || inDest(b) - inDest(a) || b.at - a.at;
      return b.slideScore - a.slideScore || inDest(b) - inDest(a) || Number(!b.short) - Number(!a.short) || b.at - a.at;
    });

    return { rows, days, formalCount, eventCount, shortCount };
  }, [takes, dest, query, onlyEvent, dayFilter, showShort, slideTerms, value, t]);

  const active = useMemo(() => computed.rows.find((r) => r.id === value) ?? computed.rows[0] ?? null, [computed.rows, value]);

  const activeId = active?.id ?? "";
  useEffect(() => {
    if (!query.trim() || !activeId) return;
    const container = readerScrollRef.current;
    const hit = container?.querySelector('[data-hit="1"]');
    if (hit instanceof HTMLElement && typeof hit.scrollIntoView === "function") {
      hit.scrollIntoView({ block: "nearest" });
    }
  }, [query, activeId]);

  const datedDays = useMemo(
    () => [...computed.days].map((k) => noonInZone(k, tz)).filter((d): d is Date => d !== undefined),
    [computed.days, tz],
  );
  const selectedDayDate = dayFilter ? noonInZone(dayFilter, tz) : undefined;
  const openKey = calOpen ? openDay(computed.days, wall(Date.now(), tz).key) : undefined;
  const openDate = selectedDayDate ?? (openKey ? noonInZone(openKey, tz) : undefined);

  const togglePlay = async (item: NormalizedTake, seekMs?: number): Promise<void> => {
    if (!fileUrl || !item.audioPart) return;
    const cur = playerRef.current;
    if (cur && cur.takeId === item.id) {
      if (seekMs !== undefined) {
        cur.audio.currentTime = Math.max(0, seekMs / 1000);
        await cur.audio.play().catch(() => undefined);
        setPlayingTake(item.id);
        return;
      }
      if (!cur.audio.paused) {
        cur.audio.pause();
        setPlayingTake("");
      } else {
        await cur.audio.play().catch(() => undefined);
        setPlayingTake(item.id);
      }
      return;
    }
    if (cur) {
      cur.audio.pause();
      cur.shown.release();
      playerRef.current = null;
      setPlayingTake("");
    }
    const shown = await fileUrl(item.audioPart.cid, item.audioPart.mime);
    if (!shown) return;
    const audio = new Audio(shown.url);
    audio.onended = () => setPlayingTake("");
    if (seekMs !== undefined && seekMs > 0) {
      audio.currentTime = seekMs / 1000;
    }
    playerRef.current = { audio, shown, takeId: item.id };
    setPlayingTake(item.id);
    await audio.play().catch(() => {
      setPlayingTake("");
    });
  };

  const runTranscribe = async (takeId: string): Promise<void> => {
    if (!transcribeTake || transcribingId) return;
    setTranscribingId(takeId);
    try {
      await transcribeTake(takeId);
    } finally {
      setTranscribingId("");
    }
  };

  const pickRow = (id: string): void => {
    const found = takes.find((x) => x.id === id);
    if (found) onPickTake(found);
  };

  const kw = query.trim();

  return (
    <div className="aa-finder">
      <div className="aa-tk-bar">
        <label className="aa-tk-search">
          <Search size={15} aria-hidden="true" />
          <input
            type="search"
            value={query}
            placeholder={t("Search name, event, or transcript…")}
            aria-label={t("Search name, event, or transcript…")}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query ? (
            <button type="button" className="aa-tk-clear" aria-label={t("Clear")} onClick={() => setQuery("")}>
              <X size={13} aria-hidden="true" />
            </button>
          ) : null}
        </label>

        {computed.eventCount > 0 ? (
          <button
            type="button"
            className={`aa-tk-chip${onlyEvent ? " on" : ""}`}
            aria-pressed={onlyEvent}
            onClick={() => setScopeOverride({ dest, only: !onlyEvent })}
          >
            {`${t("This Event")} · ${fmt.number(computed.eventCount)}`}
          </button>
        ) : null}

        {takes.length > 0 ? (
          <button
            type="button"
            className={`aa-tk-chip${!onlyEvent && !dayFilter ? " on" : ""}`}
            aria-pressed={!onlyEvent && !dayFilter}
            onClick={() => {
              setScopeOverride({ dest, only: false });
              setDayFilter("");
            }}
          >
            {`${t("All")} · ${fmt.number(computed.formalCount || takes.length)}`}
          </button>
        ) : null}

        {computed.days.size > 0 ? (
          <Popover open={calOpen} onOpenChange={setCalOpen}>
            <PopoverTrigger asChild>
              <button type="button" className={`aa-tk-chip${dayFilter ? " on" : ""}`} aria-label={t("Filter by date")}>
                <CalendarIcon size={14} aria-hidden="true" />
                <span>{dayFilter ? dayText(dayFilter, lang(), tz) : t("Date")}</span>
              </button>
            </PopoverTrigger>
            <PopoverContent className="ar-cal-pop" align="start">
              <div className="ar-cal-pane aa-tk-cal-pane">
                <Calendar
                  mode="single"
                  lang={lang()}
                  timeZone={tz}
                  {...(openDate ? { defaultMonth: openDate } : {})}
                  selected={selectedDayDate}
                  modifiers={{ hasItems: datedDays }}
                  modifiersClassNames={{ hasItems: "ar-cal-has" }}
                  onSelect={(dt) => {
                    const nextKey = dt ? wall(dt.getTime(), tz).key : "";
                    setDayFilter((prev) => (prev === nextKey ? "" : nextKey));
                    setCalOpen(false);
                  }}
                />
                {dayFilter ? (
                  <button type="button" className="ar-cal-reset" onClick={() => setDayFilter("")}>
                    {t("Clear date filter")}
                  </button>
                ) : null}
              </div>
            </PopoverContent>
          </Popover>
        ) : null}

        {computed.shortCount > 0 ? (
          <button
            type="button"
            className={`aa-tk-chip${showShort ? " on" : ""}`}
            aria-pressed={showShort}
            onClick={() => setShowShort((v) => !v)}
          >
            {`${t("Short Clips")} · ${fmt.number(computed.shortCount)}`}
          </button>
        ) : null}

        <button type="button" className={`aa-tk-chip${audioFile ? " on" : ""}`} onClick={() => audioInputRef.current?.click()}>
          <Mic size={14} aria-hidden="true" />
          <span>{audioFile ? audioFile.name : t("Upload Audio…")}</span>
        </button>
        <input
          ref={audioInputRef}
          type="file"
          hidden
          accept="audio/*,.mp3,.m4a,.wav,.ogg,.webm,.aac,.flac"
          onChange={(e) => {
            const f = e.currentTarget.files?.[0] ?? null;
            if (f) onPickAudio(f);
            e.currentTarget.value = "";
          }}
        />
      </div>

      {audioFile ? (
        <div className="aa-tk-local">
          <Mic size={15} aria-hidden="true" />
          <div className="aa-tk-local-m">
            <b>{audioFile.name}</b>
            <span>{t("Transcribes automatically when created")}</span>
          </div>
          <Button variant="ghost" className="aa-x" aria-label={t("Remove")} onClick={() => onPickAudio(null)}>
            <X size={15} aria-hidden="true" />
          </Button>
        </div>
      ) : null}

      {takes.length > 0 ? (
        <div className="aa-tk-split">
          <div className="aa-tk-list" role="listbox" aria-label={t("Recording")}>
            {computed.rows.length > 0 ? (
              computed.rows.map((item) => {
                const selected = !audioFile && value === item.id;
                const focused = active?.id === item.id;
                const evBadge = item.eventTitle
                  ? item.sameAsEvent
                    ? item.dayKey
                      ? item.dayKey.slice(5)
                      : ""
                    : item.dayKey
                      ? `${item.eventTitle} · ${item.dayKey.slice(5)}`
                      : item.eventTitle
                  : "";
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    className={`aa-tk-card${selected ? " on" : focused ? " peek" : ""}`}
                    onClick={() => pickRow(item.id)}
                  >
                    <div className="aa-tk-top">
                      <span className="aa-tk-name">{highlightText(item.ownName, kw)}</span>
                      {evBadge ? (
                        <span className="aa-tk-ev">
                          <span>{highlightText(evBadge, kw)}</span>
                        </span>
                      ) : null}
                      {item.slideScore >= 2 ? <span className="aa-tk-match">{t("Matches slides")}</span> : null}
                    </div>
                    <div className="aa-tk-meta">
                      {item.startClock ? <span>{item.startClock}</span> : null}
                      {item.sttStatus ? (
                        <span>{t("Transcribing…")}</span>
                      ) : item.wordCount > 0 ? (
                        <span>{t("{n} words", { n: fmt.number(item.wordCount) })}</span>
                      ) : null}
                      {item.matchCount > 0 ? (
                        <span className="aa-tk-hits">
                          {t("{n, plural, one {# match} other {# matches}}", {
                            n: item.matchCount,
                          })}
                        </span>
                      ) : null}
                      {item.dur > 0 ? <span className="aa-tk-dur">{clock(item.dur)}</span> : null}
                    </div>
                    {item.preview ? (
                      <div className="aa-tk-quote">
                        <span className="aa-tk-ts">{clock(item.preview.t)}</span>
                        <span>{highlightText(item.preview.text, kw)}</span>
                      </div>
                    ) : null}
                  </button>
                );
              })
            ) : (
              <p className="aa-tk-empty">{t("No matching recordings.")}</p>
            )}
          </div>

          <aside className="aa-tk-reader" aria-label={t("Transcript")}>
            {active ? (
              <>
                <div className="aa-tk-rh">
                  <div className="aa-tk-rh-t">
                    <b>{active.ownName}</b>
                    <span>{[active.eventTitle, active.startClock, active.dur ? clock(active.dur) : ""].filter(Boolean).join(" · ")}</span>
                  </div>
                  {fileUrl && active.audioPart ? (
                    <button
                      type="button"
                      className={`aa-tk-play${playingTake === active.id ? " on" : ""}`}
                      aria-label={playingTake === active.id ? t("Pause") : t("Play")}
                      onClick={() => void togglePlay(active)}
                    >
                      {playingTake === active.id ? <Pause size={14} aria-hidden="true" /> : <Play size={14} aria-hidden="true" />}
                    </button>
                  ) : null}
                </div>
                <div className="aa-tk-rs" ref={readerScrollRef}>
                  {active.segs.length > 0 ? (
                    active.segs.map((seg) => {
                      const hit =
                        kw !== "" &&
                        (seg.text.toLowerCase().includes(kw.toLowerCase()) ||
                          (seg.orig ? seg.orig.toLowerCase().includes(kw.toLowerCase()) : false));
                      const displayLine = hit && !seg.text.toLowerCase().includes(kw.toLowerCase()) && seg.orig ? seg.orig : seg.text;
                      return (
                        <div
                          key={`${seg.t}-${seg.sp}`}
                          data-hit={hit ? "1" : undefined}
                          className={`aa-tk-line${seg.chatter ? " chatter" : ""}`}
                        >
                          {fileUrl && active.audioPart ? (
                            <button type="button" className="aa-tk-ts btn" onClick={() => void togglePlay(active, seg.t)}>
                              {clock(seg.t)}
                            </button>
                          ) : (
                            <span className="aa-tk-ts">{clock(seg.t)}</span>
                          )}
                          <span className="aa-tk-txt">
                            {seg.speaker ? <b className="aa-tk-sp">{`${seg.speaker}: `}</b> : null}
                            {highlightText(displayLine, kw)}
                          </span>
                        </div>
                      );
                    })
                  ) : active.sttStatus || transcribingId === active.id ? (
                    <p className="aa-tk-empty">{t("Transcribing…")}</p>
                  ) : (
                    <div className="aa-tk-empty">
                      <p>{t("No transcript yet.")}</p>
                      {transcribeTake ? <Button onClick={() => void runTranscribe(active.id)}>{t("Transcribe")}</Button> : null}
                    </div>
                  )}
                </div>
              </>
            ) : (
              <p className="aa-tk-empty">{t("No matching recordings.")}</p>
            )}
          </aside>
        </div>
      ) : null}
    </div>
  );
}
