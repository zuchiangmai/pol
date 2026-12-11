import type { Source } from "@pol/app-kit";
import type { EntryProps } from "@pol/ui";
import { DeskCard, DeskHead } from "@pol/ui-kit/desk-card";
import type { WidgetOption } from "@pol/ui-widgets/model";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { Archive, ArcTape, Block, Chan } from "../model.ts";
import { hourOf, listed, mdLabel, wall } from "./lib/ev.ts";
import { endonym, trLines } from "./lib/flip.ts";
import { linkParts } from "./lib/link.ts";
import { blockCodesOf, blockHrefOf, chanCodesOf, chanHrefById } from "./lib/routes.ts";
import { cityBlocks, cityRows, itemsOf, niceTitle, onShelf, subsOf } from "./lib/shelf.ts";
import { bars, clock } from "./lib/tape.ts";
import type { Names } from "./store.ts";
import "./card.css";

export interface ArchiveCardFace {
  readonly hooks: { readonly archive: Source<Archive>; readonly names: Source<Names>; readonly now: Source<number> };
  readonly loadTapes?: (takeIds?: readonly string[]) => Promise<void>;
}

type Props = EntryProps<"desk.widget", ArchiveCardFace, never, "archive">;
type T = Props["t"];

export const CARD_ITEMS = 12;

export interface SharedItem {
  readonly b: Block;
  readonly chan: Chan | undefined;
}

export interface TapeLine {
  readonly t: number;
  readonly sp: string;
  readonly text: string;
}

export interface TapeTrack {
  readonly code: string;
  readonly label: string;
  readonly lines: readonly TapeLine[];
}

export interface RecordingItem {
  readonly b: Block;
  readonly chan: Chan | undefined;
  readonly tape: ArcTape | undefined;
  readonly title: string;
  readonly durMs: number;
  readonly audioCid: string;
  readonly audioMime: string;
  readonly tracks: readonly TapeTrack[];
  readonly quote: string;
}

export interface RecapRow {
  readonly chan: Chan;
  readonly title: string;
  readonly startAt: number;
  readonly timeLabel: string;
  readonly dateLabel: string;
  readonly hasPhotos: boolean;
  readonly hasAudio: boolean;
  readonly missing: boolean;
}

export interface RecapRetention {
  readonly totalCount: number;
  readonly completeCount: number;
  readonly missingCount: number;
  readonly pct: number;
  readonly rows: readonly RecapRow[];
  readonly allRows: readonly RecapRow[];
}

const shared = (b: Block): boolean => b.state === "open" && !b.private && b.waiting !== true;

export function openShared(w: Archive): readonly Block[] {
  return cityBlocks(w, w.here).filter(shared);
}

export function fromOf(w: Pick<Archive, "chans">, b: Block): Chan | undefined {
  const own = b.event ? w.chans.get(b.event) : undefined;
  if (own) return own;
  for (const x of b.in) {
    const c = w.chans.get(x.chan);
    if (c) return c;
  }
  return undefined;
}

export const WHOLE_CITY = "all";

const heldIn = (w: Archive, c: Chan): ReadonlySet<string> => {
  const ids = new Set(itemsOf(w, c).map((b) => b.id));
  if (c.kind === "set") for (const s of subsOf(w, c)) for (const b of itemsOf(w, s)) ids.add(b.id);
  return ids;
};

const sharedIn = (w: Archive, topic: Chan | undefined): readonly Block[] => {
  const open = openShared(w);
  if (!topic) return open;
  const held = heldIn(w, topic);
  return open.filter((b) => held.has(b.id));
};

interface SharedTopic {
  readonly chan: Chan;
  readonly items: readonly Block[];
}

function sharedTopics(w: Archive): readonly SharedTopic[] {
  return cityRows(w, { here: w.here, me: w.me }).flatMap((row): SharedTopic[] => {
    const c = row.chan;
    if (!row.topic || (c.kind === "channel" && c.status !== "open")) return [];
    const items = sharedIn(w, c);
    return items.length > 0 ? [{ chan: c, items }] : [];
  });
}

export function topicOf(w: Archive, choice: string | undefined): Chan | undefined {
  if (choice === undefined || choice === WHOLE_CITY) return undefined;
  return sharedTopics(w).find((one) => one.chan.id === choice)?.chan;
}

export function topicOptions(w: Archive, say: (s: string, values?: Readonly<Record<string, number>>) => string): readonly WidgetOption[] {
  return [
    { value: WHOLE_CITY, label: say("Whole City"), note: say("Everything shared in the city") },
    ...sharedTopics(w).map(({ chan, items }) => ({
      value: chan.id,
      label: chan.title.trim() || say("No name"),
      note: say("{n} items", { n: items.length }),
    })),
  ];
}

export function latestShared(w: Archive, n = CARD_ITEMS, topic?: Chan): readonly SharedItem[] {
  return sharedIn(w, topic)
    .slice(0, n)
    .map((b) => ({ b, chan: fromOf(w, b) }));
}

export function sharedToday(w: Archive, now: number, topic?: Chan): number {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  const from = day.getTime();
  return sharedIn(w, topic).filter((b) => b.at >= from).length;
}

export function kindWord(b: Block, t: T): string {
  switch (b.kind) {
    case "link":
      return t("Link");
    case "audio":
      return t("Recording");
    case "deck":
      return t("Slide transcripts");
    case "file":
      return t("Files");
    case "video":
      return t("Video");
    case "image":
      return t("Image");
    case "report":
      return t("Live");
    case "post":
      return t("Post");
    default:
      return t("Text");
  }
}

export function shortTitle(b: Block, c: Chan | undefined, t: T): string {
  const n = niceTitle(b.title, b.kind, c?.title ?? "");
  if (n.whole) return t("Full recording");
  if (b.kind === "link") return linkParts({ ...b, title: n.text }).main;
  if (n.text.trim()) return n.text.trim();
  if (b.kind === "text") return b.body.replace(/\s+/g, " ").trim().slice(0, 64);
  return "";
}

export function whoOf(b: Block, names: Names): string {
  if (b.sharer) return "by" in b.sharer ? names.of(b.sharer.by) : b.sharer.who;
  return names.of(b.by);
}

const SCRIPT_KANA = /[\u3040-\u30ff]/;
const SCRIPT_THAI = /[\u0e00-\u0e7f]/;
const SCRIPT_HAN = /[\u3400-\u9fff]/;

function detectScriptLang(text: string): string {
  if (SCRIPT_KANA.test(text)) return "ja";
  if (SCRIPT_THAI.test(text)) return "th";
  if (SCRIPT_HAN.test(text)) return "zh";
  return "en";
}

function normLangCode(raw: string): string {
  const low = raw.trim().toLowerCase();
  if (low.startsWith("zh-hant") || low === "zh-tw" || low === "zh-hk") return "zh-Hant";
  if (low.startsWith("zh")) return "zh";
  return low.split("-")[0] || "en";
}

function pillLabel(code: string): string {
  const norm = normLangCode(code);
  if (norm === "en") return "EN";
  const display = endonym(norm === "zh" ? "zh-Hans" : norm);
  return display.length <= 6 ? display : norm.slice(0, 2).toUpperCase();
}

export function waveformBars(seed: string, count = 30, tape?: ArcTape): readonly number[] {
  const real = tape ? bars(tape, count) : [];
  const hasReal = real.some((v) => v > 0);
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    hash ^= i + 97;
    hash = Math.imul(hash, 16777619);
    const unit = ((hash >>> 0) % 1000) / 1000;
    const arch = 0.58 + 0.42 * Math.sin(((i + 0.5) / count) * Math.PI);
    const synth = Math.round(7 + unit * 18 * arch);
    if (hasReal) {
      const rv = real[i] ?? 0;
      const blended = rv > 0 ? Math.round(6 + rv * 19) : Math.max(6, Math.round(synth * 0.55));
      out.push(Math.max(6, Math.min(25, blended)));
    } else {
      out.push(Math.max(7, Math.min(25, synth)));
    }
  }
  return out;
}

export function tracksOf(b: Block, tape: ArcTape | undefined): readonly TapeTrack[] {
  const tracks: TapeTrack[] = [];
  const seen = new Set<string>();
  const push = (rawCode: string, lines: readonly TapeLine[]): void => {
    const clean = lines.filter((l) => l.text.trim() !== "");
    if (clean.length === 0) return;
    const code = normLangCode(rawCode);
    if (seen.has(code)) return;
    seen.add(code);
    tracks.push({ code, label: pillLabel(code), lines: clean });
  };

  if (tape && tape.segs.length > 0) {
    const sample = tape.segs
      .slice(0, 4)
      .map((s) => s.text)
      .join(" ");
    const origCode = detectScriptLang(sample);
    push(
      origCode,
      tape.segs.map((s) => ({ t: s.t, sp: s.sp, text: s.text.trim() })),
    );
    for (const [langKey] of tape.langs) {
      const translated = trLines(tape, langKey)
        .filter((l) => l.state === "ok" && l.tr.trim() !== "")
        .map((l) => ({ t: l.t, sp: l.sp, text: l.tr.trim() }));
      push(langKey, translated);
    }
    if (tape.tr && tape.trText.length > 0) {
      push(
        tape.tr,
        tape.trText.map((x) => ({ t: x.t, sp: "", text: x.text.trim() })),
      );
    }
  }

  if (b.articles) {
    for (const [langKey, art] of b.articles) {
      const paras = art.sections.flatMap((sec) => sec.paragraphs.map((p) => ({ t: p.t, sp: "", text: p.text.trim() })));
      push(langKey, paras);
    }
  }

  if (tracks.length === 0) {
    const raw = (b.body || b.desc).trim();
    if (raw) {
      const code = detectScriptLang(raw);
      const lines = raw
        .split(/\n+/)
        .map((s) => s.trim())
        .filter(Boolean)
        .map((text, idx) => ({ t: idx * 8000, sp: "", text }));
      push(code, lines);
    }
  }

  return tracks;
}

function recordingTitleOf(b: Block, chan: Chan | undefined): string {
  const n = niceTitle(b.title, b.kind, chan?.title ?? "");
  if (n.whole && chan?.title.trim()) return chan.title.trim();
  return n.text.trim() || chan?.title.trim() || b.title.trim() || "Recording";
}

export function recentRecordings(w: Archive, n = 6): readonly RecordingItem[] {
  const candidates = openShared(w).filter((b) => b.kind === "audio" || b.take !== "" || (b.articles?.size ?? 0) > 0);
  return candidates.slice(0, n).map((b): RecordingItem => {
    const chan = fromOf(w, b);
    const tape = b.take ? w.tapes.get(b.take) : undefined;
    const firstPart = tape?.parts[0];
    const audioFile = b.files?.find((f) => f.type.startsWith("audio/")) ?? (b.kind === "audio" ? b.files?.[0] : undefined);
    const audioCid = firstPart?.file ?? audioFile?.file ?? "";
    const audioMime = firstPart?.mime ?? audioFile?.type ?? "audio/webm";
    const durMs = tape?.dur || b.dur || 0;
    const tracks = tracksOf(b, tape);
    const quote =
      tracks[0]?.lines[0]?.text || b.desc.replace(/\s+/g, " ").trim() || b.body.replace(/\s+/g, " ").trim() || chan?.title.trim() || "";
    return {
      b,
      chan,
      tape,
      title: recordingTitleOf(b, chan),
      durMs,
      audioCid,
      audioMime,
      tracks,
      quote,
    };
  });
}

export function recapRetention(w: Archive, now: number): RecapRetention {
  const rows: RecapRow[] = [];
  const tapeEvents = new Set<string>();
  for (const tp of w.tapes.values()) {
    if (tp.event && (tp.parts.length > 0 || tp.segs.length > 0)) tapeEvents.add(tp.event);
  }

  for (const c of w.chans.values()) {
    if (c.kind !== "event") continue;
    if (w.here) {
      if (!onShelf(c, w.here)) continue;
    } else if (c.ev && (!listed(c.ev) || c.ev.scope === "link")) {
      continue;
    }
    if (c.ev?.state === "cancelled") continue;
    const endAt = c.ev ? (c.ev.end > 0 ? c.ev.end : c.ev.start) : c.at;
    if (endAt > now) continue;

    const chanBlocks = itemsOf(w, c).filter(shared);
    const blockIds = new Set(chanBlocks.map((b) => b.id));
    for (const b of w.blocks.values()) {
      if (b.event === c.id && b.may.see && shared(b) && !blockIds.has(b.id)) {
        chanBlocks.push(b);
      }
    }

    const hasPhotos = chanBlocks.some((b) => b.kind === "image" || b.kind === "video");
    const hasAudio = chanBlocks.some((b) => b.kind === "audio" || b.take !== "") || tapeEvents.has(c.ref) || tapeEvents.has(c.id);
    const missing = !hasPhotos || !hasAudio;
    const startAt = c.ev?.start ?? c.at;
    const timeLabel = c.ev ? hourOf(wall(c.ev.start, c.ev.tz)) : "";
    const dateLabel = c.ev ? mdLabel(wall(c.ev.start, c.ev.tz)) : "";
    rows.push({
      chan: c,
      title: c.title.trim() || c.ev?.title.trim() || "",
      startAt,
      timeLabel,
      dateLabel,
      hasPhotos,
      hasAudio,
      missing,
    });
  }

  rows.sort((a, b) => b.startAt - a.startAt || (a.chan.id < b.chan.id ? -1 : 1));
  const missingRows = rows.filter((r) => r.missing);
  const completeRows = rows.filter((r) => !r.missing);
  const prioritized = [...missingRows, ...completeRows];
  const totalCount = rows.length;
  const completeCount = completeRows.length;
  const missingCount = missingRows.length;
  const pct = totalCount === 0 ? 100 : Math.round((completeCount / totalCount) * 100);

  return {
    totalCount,
    completeCount,
    missingCount,
    pct,
    rows: prioritized.slice(0, 5),
    allRows: prioritized,
  };
}

export function RetentionRing({ pct, size = 48 }: { readonly pct: number; readonly size?: number }): ReactNode {
  const stroke = 5;
  const r = (size - stroke) / 2;
  const circ = 2 * Math.PI * r;
  const clamped = Math.max(0, Math.min(100, pct));
  const offset = circ - (clamped / 100) * circ;
  const color = clamped >= 100 ? "var(--ui-ok)" : "var(--ui-clay)";
  return (
    <span className="arc-w-ring" role="img" style={{ width: size, height: size }} aria-label={`${clamped}%`}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--ui-line)" strokeWidth={stroke} />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={color}
          strokeWidth={stroke}
          strokeDasharray={`${circ.toFixed(2)}`}
          strokeDashoffset={`${offset.toFixed(2)}`}
          strokeLinecap="round"
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      </svg>
      <span className="arc-w-ring-txt">{`${clamped}%`}</span>
    </span>
  );
}

function Item({
  item,
  href,
  names,
  useFile,
  t,
}: {
  readonly item: SharedItem;
  readonly href: string;
  readonly names: Names;
  readonly useFile: Props["useFile"];
  readonly t: T;
}): ReactNode {
  const { b, chan } = item;
  const photo = b.kind === "image" && b.pic !== "";
  const src = useFile(photo ? b.pic : "", b.picType || "image/jpeg");
  const who = whoOf(b, names);
  const title = shortTitle(b, chan, t);
  const meta = chan?.title ? `${who} · ${chan.title}` : who;

  if (photo) {
    return (
      <a className="arc-w-item arc-w-item-photo" href={href} data-quick-item={b.id}>
        <span className="arc-w-photo-box">
          {src ? (
            <img className="arc-w-pic" src={src} alt={title} loading="lazy" draggable={false} />
          ) : (
            <span className="arc-w-pic" aria-hidden="true" />
          )}
          <span className="arc-w-photo-scrim">
            {title ? (
              <span className="arc-w-photo-title" dir="auto">
                {title}
              </span>
            ) : null}
          </span>
        </span>
        <span className="arc-w-meta" dir="auto">
          {meta}
        </span>
      </a>
    );
  }

  return (
    <a className="arc-w-item" href={href} data-quick-item={b.id}>
      <span className={`arc-w-doc arc-w-k-${b.kind}`}>
        <span className="arc-w-kind">{kindWord(b, t)}</span>
        <span className="arc-w-text" dir="auto">
          {title}
        </span>
      </span>
      <span className="arc-w-meta" dir="auto">
        {meta}
      </span>
    </a>
  );
}

export function ArchiveCard({ mark, name, choice, useArchive, useNames, useNow, useFile, t }: Props): ReactNode {
  const w = useArchive((a) => a);
  const names = useNames((n) => n);
  const now = useNow((n) => n);
  const topic = useMemo(() => topicOf(w, choice), [w, choice]);
  const items = useMemo(() => latestShared(w, CARD_ITEMS, topic), [w, topic]);
  const today = useMemo(() => sharedToday(w, now, topic), [w, now, topic]);
  const chanCodes = useMemo(() => chanCodesOf(w), [w]);
  const blockCodes = useMemo(() => blockCodesOf(w), [w]);
  const to = topic ? chanHrefById(w, topic.id, chanCodes) : "/archive";
  const aside = (
    <>
      {today > 0 ? <span>{t("{n} today", { n: today })}</span> : null}
      <a className="arc-w-all" href={to}>
        {t("All")}
        <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <path d="M7 4l5 5-5 5" />
        </svg>
      </a>
    </>
  );
  return (
    <DeskCard>
      <DeskHead mark={mark} name={topic ? topic.title.trim() || t("No name") : name} href={to} aside={aside} />
      {items.length > 0 ? (
        <div className="arc-w-strip">
          {items.map((item) => (
            <Item
              key={item.b.id}
              item={item}
              href={blockHrefOf(w, item.b.id, item.chan?.id, chanCodes, blockCodes)}
              names={names}
              useFile={useFile}
              t={t}
            />
          ))}
        </div>
      ) : (
        <div className="arc-w-resting" data-loading={!w.read || w.syncing ? "" : undefined}>
          <p className="arc-w-none">{w.read && !w.syncing ? t("Nothing shared yet") : null}</p>
        </div>
      )}
    </DeskCard>
  );
}

export function ArchiveRecordingsCard({ size, mark, name, useArchive, useNames, useFile, loadTapes, t }: Props): ReactNode {
  const w = useArchive((a) => a);
  const names = useNames((n) => n);
  const list = useMemo(() => recentRecordings(w, 4), [w]);
  const lead = list[0];
  const [langCode, setLangCode] = useState("");
  const [playing, setPlaying] = useState(false);
  const [curMs, setCurMs] = useState(0);
  const [phase, setPhase] = useState(0);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    if (!loadTapes || !lead?.b.take || w.tapes.has(lead.b.take)) return;
    void loadTapes([lead.b.take]);
  }, [lead?.b.take, w.tapes, loadTapes]);

  const tracks = lead?.tracks ?? [];
  const activeTrack = tracks.find((tr) => tr.code === langCode) ?? tracks[0];
  const audioUrl = useFile(lead?.audioCid ?? "", lead?.audioMime || "audio/webm");
  const totalMs = Math.max(1000, lead?.durMs || (activeTrack?.lines.at(-1)?.t ?? 0) + 15_000);
  const baseBars = useMemo(() => (lead ? waveformBars(lead.b.id, 30, lead.tape) : []), [lead]);
  const chanCodes = useMemo(() => chanCodesOf(w), [w]);
  const blockCodes = useMemo(() => blockCodesOf(w), [w]);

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
        const next = prev + 250;
        return next >= totalMs ? 0 : next;
      });
    }, 250);
    return () => {
      cancelAnimationFrame(raf);
      clearInterval(timer);
    };
  }, [playing, totalMs]);

  if (!lead) {
    const restBars = waveformBars("archive-resting", 24);
    const ready = w.read && !w.syncing;
    return (
      <DeskCard>
        <DeskHead mark={mark} name={name} href="/archive" />
        <div className="arc-w-rec-rest" data-loading={!ready ? "" : undefined}>
          <svg className="arc-w-rest-wave" viewBox={`0 0 ${restBars.length * 8} 28`} aria-hidden="true">
            {restBars
              .map((h, step) => ({ id: `rest-${step}`, h: Math.max(4, Math.round(h * 0.55)), step }))
              .map((bar) => (
                <rect
                  key={bar.id}
                  x={bar.step * 8}
                  y={26 - bar.h}
                  width="4.4"
                  height={bar.h}
                  rx="2.2"
                  fill="color-mix(in srgb, var(--ui-ink) 16%, var(--ui-line))"
                />
              ))}
          </svg>
          <p className="arc-w-none">{ready ? t("No recordings yet.") : null}</p>
        </div>
      </DeskCard>
    );
  }

  const togglePlay = (): void => {
    const next = !playing;
    setPlaying(next);
    const el = audioRef.current;
    if (!el || !audioUrl) return;
    if (next) {
      void el.play()?.catch(() => undefined);
    } else {
      el.pause();
    }
  };

  const lines = activeTrack?.lines ?? [];
  const activeLine = lines.reduce<TapeLine | undefined>((acc, line) => (line.t <= curMs ? line : acc), lines[0]) ?? undefined;
  const quoteText = activeLine?.text || lead.quote || whoOf(lead.b, names);
  const playedBars = Math.round((Math.min(curMs, totalMs) / totalMs) * baseBars.length);
  const leadHref = blockHrefOf(w, lead.b.id, lead.chan?.id, chanCodes, blockCodes);

  const langPills =
    tracks.length > 0 ? (
      <span className="arc-w-rec-langs">
        {tracks.slice(0, 4).map((tr) => (
          <button
            key={tr.code}
            type="button"
            className="arc-w-rec-lang"
            aria-pressed={activeTrack?.code === tr.code}
            onClick={(e) => {
              e.stopPropagation();
              setLangCode(tr.code);
            }}
          >
            {tr.label}
          </button>
        ))}
      </span>
    ) : undefined;

  return (
    <div className="dc arc-w-rec">
      <DeskHead mark={mark} name={name} href="/archive" aside={langPills} />
      <div className="arc-w-rec-deck">
        <button
          type="button"
          className="arc-w-rec-play"
          aria-label={playing ? t("Pause", { $ctx: "Button: pause recording" }) : t("Play")}
          onClick={(e) => {
            e.stopPropagation();
            togglePlay();
          }}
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
        <div className="arc-w-rec-main">
          <div className="arc-w-rec-row">
            <a className="arc-w-rec-title" href={leadHref} dir="auto">
              {lead.title}
            </a>
            <span className="arc-w-rec-clock">{`${clock(curMs)} / ${clock(totalMs)}`}</span>
          </div>
          <svg className="arc-w-rec-wave" viewBox="0 0 240 27" aria-hidden="true">
            {baseBars
              .map((h, step) => ({ id: `${lead.b.id}:${step}`, h, step }))
              .map((bar) => {
                const barH = playing ? Math.max(5, Math.min(26, bar.h + Math.sin(phase + bar.step * 0.65) * 2.6)) : bar.h;
                return (
                  <rect
                    key={bar.id}
                    x={bar.step * 8}
                    y={26 - barH}
                    width="4.6"
                    height={barH}
                    rx="2.2"
                    fill={bar.step < playedBars ? "var(--ui-clay)" : "color-mix(in srgb, var(--ui-ink) 20%, var(--ui-line))"}
                  />
                );
              })}
          </svg>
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

      <div className="arc-w-rec-foot">
        <span className="arc-w-rec-quote" dir="auto">
          {quoteText ? t("“{text}”", { text: quoteText }) : whoOf(lead.b, names)}
        </span>
        <span className="arc-w-rec-who" dir="auto">
          {whoOf(lead.b, names)}
        </span>
      </div>

      {size === "large" && list.length > 1 ? (
        <div className="arc-w-rec-more">
          {list.slice(1, 4).map((rec) => (
            <a key={rec.b.id} className="arc-w-rec-sub" href={blockHrefOf(w, rec.b.id, rec.chan?.id, chanCodes, blockCodes)}>
              <span className="arc-w-rec-sub-title" dir="auto">
                {rec.title}
              </span>
              <span className="arc-w-rec-clock">{rec.durMs > 0 ? clock(rec.durMs) : ""}</span>
            </a>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function ArchiveRecapsCard({ size, mark, name, useArchive, useNow, t }: Props): ReactNode {
  const w = useArchive((a) => a);
  const now = useNow((n) => n);
  const retention = useMemo(() => recapRetention(w, now), [w, now]);
  const chanCodes = useMemo(() => chanCodesOf(w), [w]);
  const maxRows = size === "medium" ? 2 : 5;
  const rows = retention.rows.slice(0, maxRows);

  return (
    <div className="dc arc-w-recaps">
      <DeskHead
        mark={mark}
        name={name}
        href="/archive"
        aside={<span>{t("{done} of {total} archived", { done: retention.completeCount, total: retention.totalCount })}</span>}
      />
      <div className="arc-w-recaps-top">
        <span className="arc-w-recaps-num">{retention.missingCount}</span>
        <RetentionRing pct={retention.pct} size={46} />
      </div>
      {rows.length > 0 ? (
        <div className="arc-w-recap-list">
          {rows.map((row) => (
            <a key={row.chan.id} className="arc-w-recap-row" href={chanHrefById(w, row.chan.id, chanCodes)}>
              <b className="arc-w-recap-time">{row.timeLabel || row.dateLabel || "—"}</b>
              <span className="arc-w-recap-title" dir="auto">
                {row.title || t("No name")}
              </span>
              <span className={`arc-w-chip ${row.hasPhotos ? "arc-w-chip-ok" : "arc-w-chip-miss"}`}>
                {row.hasPhotos ? t("✓ Photos") : t("No photos")}
              </span>
              <span className={`arc-w-chip ${row.hasAudio ? "arc-w-chip-ok" : "arc-w-chip-miss"}`}>
                {row.hasAudio ? t("✓ Audio") : t("No audio")}
              </span>
            </a>
          ))}
        </div>
      ) : (
        <p className="arc-w-none">{w.read ? t("All past events archived.") : null}</p>
      )}
    </div>
  );
}
