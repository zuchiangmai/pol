import { fmt } from "@pol/ui/helpers";
import { AlertDialog } from "@pol/ui-kit/alert-dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@pol/ui-kit/popover";
import {
  ArrowDown,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  FileText,
  Globe,
  Headphones,
  Layers,
  SlidersHorizontal,
  Sparkles,
  X,
} from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { ArcFlip, ArcFlipSet, Archive, ArcTape, Block } from "../model.ts";
import type { ArchiveFace, ArchiveProps, T } from "./face.ts";
import type { Deck } from "./lib/deck.ts";
import {
  buildAlignPayload,
  buildArticlePayload,
  type DeckArticle,
  defaultArticle,
  draftFlips,
  endonym,
  evenFlips,
  formatDeckTranscriptText,
  gapOf,
  joins,
  paragraphs,
  parseAlignResult,
  parseArticleResult,
  sections,
  TR_LANGS,
  trLines,
} from "./lib/flip.ts";
import { clock, locate, speaker, transcriptFileName } from "./lib/tape.ts";

const said = (x: unknown): string => (x instanceof Error ? x.message : String(x));
const sizeOf = (n: number): string =>
  n >= 1024 * 1024 ? `${(n / (1024 * 1024)).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`;
const pageName = (n: number, t: T): string => (n ? t("Page {n}", { n }) : t("No slide"));
const artKey = (blockId: string, trLang: string): string => `${blockId}:${trLang || "orig"}`;
const ARTICLE_CACHE = new Map<string, DeckArticle>();

/**
 * The transcript's language menu, shared by recordings and slide transcripts: one tap shows a language already kept;
 * translating with the city's AI (into a new language, or the rest of the shown one) asks first, shows its progress and
 * can be stopped.
 */
export function TranslateBar({
  w,
  tp,
  lang,
  onLang,
  translateTake,
  toast,
  t,
}: {
  readonly w: Archive;
  readonly tp: ArcTape;
  readonly lang: string;
  readonly onLang: (code: string) => void;
  readonly translateTake?: ArchiveFace["translateTake"];
  readonly toast: ArchiveProps["toast"];
  readonly t: T;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const [ask, setAsk] = useState<{ readonly lang: string; readonly rest: boolean } | null>(null);
  const [busy, setBusy] = useState<{ readonly lang: string; readonly done: number; readonly total: number } | null>(null);
  const stopper = useRef<AbortController | null>(null);
  const existing = useMemo(() => [...tp.langs.keys()], [tp.langs]);
  const canAi = w.ai !== "" && !!translateTake && tp.segs.length > 0;
  const shownLangs = useMemo(() => {
    const out = [...existing];
    if (lang && !out.includes(lang)) out.push(lang);
    return out;
  }, [existing, lang]);
  const lines = useMemo(() => trLines(tp, lang), [tp, lang]);
  const rest = lang !== "" && canAi && !busy && lines.some((s) => s.state === "none");
  const available = TR_LANGS.filter((code) => !existing.includes(code));

  const runTranslate = async (target: string): Promise<void> => {
    if (!translateTake || busy) return;
    const stop = new AbortController();
    stopper.current = stop;
    onLang(target);
    setBusy({ lang: target, done: 0, total: tp.segs.length });
    try {
      const res = await translateTake(tp.id, target, (done, total) => setBusy({ lang: target, done, total }), stop.signal);
      if (stop.signal.aborted) toast(t("Translation stopped. The lines translated so far are kept."));
      else if (res.total > 0) toast(t("Translated into {lang}.", { lang: endonym(target) }));
    } catch (err) {
      toast(said(err), true);
    } finally {
      stopper.current = null;
      setBusy(null);
    }
  };

  const choose = (target: string, fill: boolean): void => {
    setOpen(false);
    setAsk({ lang: target, rest: fill });
  };

  if (shownLangs.length === 0 && !canAi) return null;

  return (
    <div className="ar-langs">
      {busy ? (
        <span className="ar-lang-busy" role="status">
          <span>{t("Translating…")}</span>
          <b>{`${busy.total > 0 ? Math.floor((busy.done / busy.total) * 100) : 0}%`}</b>
          <button
            type="button"
            className="ar-dk-ic"
            aria-label={t("Stop translating")}
            title={t("Stop translating")}
            onClick={() => stopper.current?.abort()}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </span>
      ) : null}
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button type="button" className={`ar-lang-btn${lang ? " on" : ""}`} aria-label={t("Transcript language")}>
            <Globe size={14} aria-hidden="true" />
            <span>{lang ? endonym(lang) : t("Original")}</span>
            {existing.length > 0 ? <span className="ar-lang-n">{fmt.number(existing.length + 1)}</span> : null}
            <ChevronDown size={12} className="ar-chev" aria-hidden="true" />
          </button>
        </PopoverTrigger>
        <PopoverContent className="ar-lang-pop" align="end">
          <div className="ar-lang-list">
            <button
              type="button"
              className={`ar-lang-opt${lang === "" ? " on" : ""}`}
              aria-pressed={lang === ""}
              onClick={() => {
                onLang("");
                setOpen(false);
              }}
            >
              <span>{t("Original")}</span>
              {lang === "" ? <Check size={13} aria-hidden="true" /> : null}
            </button>
            {shownLangs.map((code) => (
              <button
                key={code}
                type="button"
                lang={code}
                className={`ar-lang-opt${lang === code ? " on" : ""}`}
                aria-pressed={lang === code}
                onClick={() => {
                  onLang(code);
                  setOpen(false);
                }}
              >
                <span>{endonym(code)}</span>
                {lang === code ? <Check size={13} aria-hidden="true" /> : null}
              </button>
            ))}
          </div>
          {rest ? (
            <button type="button" className="ar-lang-fill" onClick={() => choose(lang, true)}>
              <Sparkles size={13} aria-hidden="true" />
              <span>{t("Translate the rest")}</span>
            </button>
          ) : null}
          {canAi && !busy && available.length > 0 ? (
            <div className="ar-lang-ai">
              <div className="ar-lang-ai-h">
                <Sparkles size={12} aria-hidden="true" />
                <span>{t("Translate into")}</span>
              </div>
              <div className="ar-lang-grid">
                {available.map((code) => (
                  <button key={code} type="button" lang={code} className="ar-lang-chip" onClick={() => choose(code, false)}>
                    {endonym(code)}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </PopoverContent>
      </Popover>
      <AlertDialog
        open={ask !== null}
        onOpenChange={(on) => {
          if (!on) setAsk(null);
        }}
        title={t("Translate the transcript into {lang}?", { lang: ask ? endonym(ask.lang) : "" })}
        description={
          ask?.rest
            ? t("The lines not yet translated will be sent to this city’s AI.")
            : t("The transcript will be sent to this city’s AI.")
        }
        cancelLabel={t("Cancel")}
        actionLabel={t("Translate")}
        onAction={() => {
          const target = ask?.lang;
          setAsk(null);
          if (target) void runTranslate(target);
        }}
      />
    </div>
  );
}

/** Synchronized slide-transcript reader (`DeckRead`) with sticky slides, editorial article view, segmented playback bar, AI translation, full downloads, and visual drop-pin calibration. */
export function DeckRead({
  b,
  w,
  title,
  face,
  toast,
  useFile,
  Slide,
  t,
}: {
  readonly b: Block;
  readonly w: Archive;
  readonly title?: string;
  readonly face: Pick<ArchiveFace, "openDeck" | "saveFlips" | "translateTake" | "at"> &
    Partial<Pick<ArchiveFace, "design" | "saveText" | "saveRecording" | "online" | "missing">>;
  readonly toast: ArchiveProps["toast"];
  readonly useFile: ArchiveProps["useFile"];
  readonly Slide: (props: { readonly d: Deck | null; readonly i: number; readonly label: string; readonly t: T }) => ReactNode;
  readonly t: T;
}): ReactNode {
  const f = b.files?.[0];
  const tp = b.take ? w.tapes.get(b.take) : undefined;
  const [d, setD] = useState<Deck | null>(null);
  const [fail, setFail] = useState<"" | "absent" | "bad">("");
  const [tries, setTries] = useState(0);
  const fileId = f?.file ?? "";
  const fileType = f?.type || "application/octet-stream";
  const href = useFile(fileId, fileType);
  const blockRef = useRef(b);
  blockRef.current = b;
  const failRef = useRef(fail);
  failRef.current = fail;

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new try opens the deck again once its file reaches this device
  useEffect(() => {
    let off = false;
    let opened: Deck | null = null;
    setD(null);
    setFail("");
    if (fileId) {
      face.openDeck(blockRef.current).then(
        (dd) => {
          if (off) {
            dd.close();
            return;
          }
          opened = dd;
          setD(dd);
        },
        () => {
          if (off) return;
          (face.missing ? face.missing(fileId, fileType) : Promise.resolve(false)).then(
            (absent) => {
              if (!off) setFail(absent ? "absent" : "bad");
            },
            () => {
              if (!off) setFail("absent");
            },
          );
        },
      );
    }
    return () => {
      off = true;
      opened?.close();
    };
  }, [fileId, fileType, face, tries]);

  useEffect(() => {
    if (href && failRef.current === "absent") setTries((n) => n + 1);
  }, [href]);

  const audio = useRef<HTMLAudioElement | null>(null);
  const after = useRef<{ at: number; play: boolean } | null>(null);
  const secRefs = useRef<Map<number, HTMLElement>>(new Map());
  const startMs = Math.max(0, Math.round(face.at() * 1000));
  const [n, setN] = useState(() => (tp ? (locate(tp, startMs)?.part.n ?? tp.parts[0]?.n ?? 0) : 0));
  const [cur, setCur] = useState(startMs);
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState(1);
  const [follow, setFollow] = useState(true);
  const [trLang, setTrLang] = useState("");
  const [editing, setEditing] = useState(false);
  const [pickPage, setPickPage] = useState(1);
  const [draft, setDraft] = useState<readonly ArcFlip[]>([]);
  const [saving, setSaving] = useState(false);
  const [aligning, setAligning] = useState(false);
  const [mode, setMode] = useState<"sync" | "article">("sync");
  const [dlOpen, setDlOpen] = useState(false);
  const [savingAudio, setSavingAudio] = useState(false);
  const [composing, setComposing] = useState(false);
  const [aiArt, setAiArt] = useState<DeckArticle | null>(() => ARTICLE_CACHE.get(artKey(b.id, "")) ?? null);

  useEffect(() => {
    setAiArt(ARTICLE_CACHE.get(artKey(b.id, trLang)) ?? null);
  }, [b.id, trLang]);

  const part = tp ? (tp.parts.find((p) => p.n === n) ?? tp.parts[0]) : undefined;
  const audioUrl = useFile(part?.file ?? "", part?.mime || "audio/webm");
  const pages = d ? d.count : Math.max(1, b.pages ?? 1);
  const total = Math.max(tp?.dur ?? 0, b.dur, b.flip?.end ?? 0, 1000);

  const effectiveFlip: ArcFlipSet | undefined = useMemo(() => {
    if (editing) {
      const sorted = [...draft].sort((a, c) => a.t - c.t);
      const lastT = sorted.at(-1)?.t ?? 0;
      return sorted.length > 0 ? { flips: sorted, end: Math.max(total, lastT + 1000), src: "hand" } : undefined;
    }
    if (b.flip) return b.flip;
    if (tp && tp.segs.length > 0) return evenFlips(pages, total);
    return undefined;
  }, [editing, draft, b.flip, tp, pages, total]);

  const { secs, missing } = useMemo(() => sections(tp?.segs ?? [], effectiveFlip, pages), [tp?.segs, effectiveFlip, pages]);
  const lines = useMemo(() => (tp ? trLines(tp, trLang) : []), [tp, trLang]);
  const seps = useMemo(() => (tp ? joins(tp.segs) : []), [tp]);
  const nowLine = useMemo(() => (tp ? tp.segs.reduce((k, s, i) => (s.t <= cur ? i : k), -1) : -1), [tp, cur]);
  const nowSec = useMemo(() => secs.reduce((k, s, i) => (s.t0 <= cur ? i : k), 0), [secs, cur]);

  useEffect(() => {
    if (!playing || !follow) return;
    const el = secRefs.current.get(nowSec);
    if (el && typeof el.scrollIntoView === "function") el.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [nowSec, playing, follow]);

  const seek = (ms: number, play = true): void => {
    setCur(ms);
    if (!tp || !part) return;
    const hit = locate(tp, ms);
    if (!hit) return;
    if (hit.part.n !== part.n) {
      after.current = { at: hit.at, play };
      setN(hit.part.n);
      return;
    }
    const a = audio.current;
    if (!a) return;
    a.currentTime = hit.at / 1000;
    if (play) a.play().catch(() => {});
  };

  const toggle = (): void => {
    const a = audio.current;
    if (!a) return;
    if (a.paused) a.play().catch(() => {});
    else a.pause();
  };

  const cycleRate = (): void => {
    const next = rate === 1 ? 1.5 : rate === 1.5 ? 2 : 1;
    setRate(next);
    if (audio.current) audio.current.playbackRate = next;
  };

  const startEdit = (): void => {
    const base = b.flip?.flips ?? effectiveFlip?.flips ?? [{ t: 0, page: 1 }];
    setDraft(base);
    setPickPage(1);
    setEditing(true);
  };

  const assignLine = (tMs: number): void => {
    setDraft((prev) => {
      const next = prev.filter((x) => x.page !== pickPage && x.t !== tMs);
      next.push({ t: Math.max(0, Math.round(tMs)), page: pickPage });
      return next.sort((a, c) => a.t - c.t);
    });
    if (pickPage < pages) setPickPage((p) => p + 1);
  };

  const autoAlign = async (): Promise<void> => {
    if (!d || !tp || tp.segs.length === 0 || aligning) return;
    setAligning(true);
    try {
      const texts: string[] = [];
      for (let i = 0; i < d.count; i++) texts.push((await d.text(i).catch(() => "")) || "");
      let aligned: readonly ArcFlip[] | null = null;
      if (w.ai !== "" && face.design) {
        try {
          const got = await face.design(buildAlignPayload(texts, tp.segs));
          aligned = parseAlignResult(got);
        } catch {}
      }
      if (!aligned) {
        const local = draftFlips(texts, tp.segs);
        aligned = local?.flips ?? null;
      }
      if (!aligned || aligned.length === 0) {
        toast(t("Could not match slide text to the transcript. Click a sentence to set each page start."), true);
        return;
      }
      setDraft(aligned);
      toast(t("Auto-aligned {n, plural, one {# page turn} other {# page turns}} from slide text.", { n: fmt.number(aligned.length) }));
    } finally {
      setAligning(false);
    }
  };

  const composeArticle = async (): Promise<void> => {
    if (!face.design || !tp || secs.length === 0 || composing) return;
    setComposing(true);
    try {
      const slideTexts: string[] = [];
      if (d) {
        for (let i = 0; i < d.count; i++) slideTexts.push((await d.text(i).catch(() => "")) || "");
      }
      const got = await face.design(buildArticlePayload(deckTitle, trLang, secs, lines, slideTexts));
      const parsed = parseArticleResult(got);
      if (!parsed) {
        toast(t("Could not compose the article. Please try again."), true);
        return;
      }
      setAiArt(parsed);
      ARTICLE_CACHE.set(artKey(b.id, trLang), parsed);
    } catch (err) {
      toast(said(err), true);
    } finally {
      setComposing(false);
    }
  };

  const runAudioSave = (targetParts: NonNullable<typeof tp>["parts"], merged: boolean, partIndex?: number): void => {
    if (!tp || !face.saveRecording || savingAudio) return;
    setDlOpen(false);
    setSavingAudio(true);
    const offline = face.online ? !face.online() : false;
    face
      .saveRecording(targetParts, deckTitle, merged, tp.parts.length, partIndex)
      .then(
        (ok) => {
          if (!ok) toast(offline ? t("This recording file hasn’t synced yet.") : t("Can’t read this file."), true);
        },
        (err: unknown) => toast(said(err), true),
      )
      .finally(() => setSavingAudio(false));
  };

  const commitFlips = async (): Promise<void> => {
    if (!face.saveFlips || saving) return;
    const sorted = [...draft].sort((a, c) => a.t - c.t);
    if (sorted.length === 0) {
      toast(t("Set at least one page turn first."), true);
      return;
    }
    const end = Math.max(total, (sorted.at(-1)?.t ?? 0) + 1000);
    setSaving(true);
    try {
      await face.saveFlips(b.id, sorted, end);
      setEditing(false);
      toast(t("Page turns saved."));
    } catch (err) {
      toast(said(err), true);
    } finally {
      setSaving(false);
    }
  };

  const deckTitle = title || b.title || "slides";
  const canEditFlips = !!b.may.flip && !!face.saveFlips && !!tp && tp.segs.length > 0;
  const canArticle = !!tp && tp.segs.length > 0 && secs.length > 0;
  const canAi = w.ai !== "" && !!face.design;
  const hasSlideDl = !!(f && href);
  const hasTextDl = !!(tp && tp.segs.length > 0 && face.saveText);
  const hasAudioDl = !!(tp && tp.parts.length > 0 && face.saveRecording);
  const hasAnyDl = hasSlideDl || hasTextDl || hasAudioDl;
  const article = useMemo(
    () => (mode === "article" ? (aiArt ?? defaultArticle(tp, secs, lines, trLang, seps, missing)) : null),
    [mode, aiArt, tp, secs, lines, trLang, seps, missing],
  );
  const spanTotal = effectiveFlip ? Math.max(1, effectiveFlip.end - (effectiveFlip.flips[0]?.t ?? 0)) : total;

  return (
    <div
      className="ar-dk-read"
      onWheel={() => {
        if (playing && follow) setFollow(false);
      }}
    >
      <div className="ar-dk-bar">
        <div className="ar-dk-playrow">
          {part ? (
            <>
              <button
                type="button"
                className="ar-play ar-dk-play"
                aria-label={playing ? t("Pause", { $ctx: "Button: pause recording" }) : t("Play")}
                onClick={toggle}
              >
                {playing ? "❚❚" : "▶"}
              </button>
              <span className="ar-time">
                <b>{clock(cur)}</b> / {clock(total)}
              </span>
              {secs.length > 0 ? (
                <fieldset className="ar-dk-segs" aria-label={t("Playback progress by slide")}>
                  {secs.map((s, idx) => {
                    const dur = Math.max(1, s.t1 - s.t0);
                    const pct = cur < s.t0 ? 0 : cur >= s.t1 ? 100 : Math.min(100, Math.round(((cur - s.t0) / dur) * 100));
                    return (
                      <button
                        key={`${s.k}-${s.n}`}
                        type="button"
                        className={`ar-dk-seg${idx === nowSec ? " on" : ""}`}
                        style={{ flexGrow: Math.max(1, Math.round((dur / spanTotal) * 100)) }}
                        title={`${pageName(s.n, t)} · ${clock(s.t0)}`}
                        aria-label={`${pageName(s.n, t)} ${clock(s.t0)}`}
                        onClick={() => seek(s.t0)}
                      >
                        <i style={{ width: `${pct}%` }} />
                      </button>
                    );
                  })}
                </fieldset>
              ) : null}
              <button type="button" className="ar-rate" onClick={cycleRate}>
                {`${rate}×`}
              </button>
            </>
          ) : null}
          <div className="ar-dk-acts">
            {canArticle ? (
              <fieldset className="ar-seg ar-dk-mode" aria-label={t("Reading mode")}>
                <button
                  type="button"
                  className={mode === "sync" ? "on" : ""}
                  aria-pressed={mode === "sync"}
                  onClick={() => setMode("sync")}
                >
                  {t("Synced")}
                </button>
                <button
                  type="button"
                  className={mode === "article" ? "on" : ""}
                  aria-pressed={mode === "article"}
                  onClick={() => {
                    setEditing(false);
                    setMode("article");
                  }}
                >
                  {t("Article")}
                </button>
              </fieldset>
            ) : null}
            {tp ? (
              <TranslateBar w={w} tp={tp} lang={trLang} onLang={setTrLang} translateTake={face.translateTake} toast={toast} t={t} />
            ) : null}
            {canEditFlips && !editing && mode === "sync" ? (
              <button type="button" className="ar-dk-ic" aria-label={t("Edit page turns")} title={t("Edit page turns")} onClick={startEdit}>
                <SlidersHorizontal size={15} aria-hidden="true" />
              </button>
            ) : null}
            {hasAnyDl ? (
              <Popover open={dlOpen} onOpenChange={setDlOpen}>
                <PopoverTrigger asChild>
                  <button type="button" className="ar-dk-ic" aria-label={t("Download")} title={t("Download")} disabled={savingAudio}>
                    <Download size={15} aria-hidden="true" />
                  </button>
                </PopoverTrigger>
                <PopoverContent className="ar-dl-pop" align="end">
                  {hasSlideDl && f ? (
                    <a className="ar-dl-item" download={f.name || deckTitle} href={href} onClick={() => setDlOpen(false)}>
                      <Layers size={14} aria-hidden="true" />
                      <span className="ar-dl-lbl">{t("Download slides")}</span>
                      {f.size ? <span className="ar-dl-sub">{sizeOf(f.size)}</span> : null}
                    </a>
                  ) : null}
                  {hasTextDl && tp && face.saveText ? (
                    <button
                      type="button"
                      className="ar-dl-item"
                      onClick={() => {
                        setDlOpen(false);
                        face.saveText?.(formatDeckTranscriptText(tp, secs, lines, deckTitle, trLang, t), transcriptFileName(deckTitle));
                      }}
                    >
                      <FileText size={14} aria-hidden="true" />
                      <span className="ar-dl-lbl">{t("Download transcript")}</span>
                      <span className="ar-dl-sub">{trLang ? endonym(trLang) : t("Original")}</span>
                    </button>
                  ) : null}
                  {hasAudioDl && tp && tp.parts.length === 1 && tp.parts[0] ? (
                    <button
                      type="button"
                      className="ar-dl-item"
                      disabled={savingAudio}
                      onClick={() => {
                        const first = tp.parts[0];
                        if (first) runAudioSave([first], false, 0);
                      }}
                    >
                      <Headphones size={14} aria-hidden="true" />
                      <span className="ar-dl-lbl">{t("Download audio")}</span>
                      {tp.parts[0].size ? <span className="ar-dl-sub">{sizeOf(tp.parts[0].size)}</span> : null}
                    </button>
                  ) : null}
                  {hasAudioDl && tp && tp.parts.length > 1 ? (
                    <>
                      <button type="button" className="ar-dl-item" disabled={savingAudio} onClick={() => runAudioSave(tp.parts, true)}>
                        <Headphones size={14} aria-hidden="true" />
                        <span className="ar-dl-lbl">{t("Full recording (WAV)")}</span>
                        <span className="ar-dl-sub">{t("{n} parts", { n: fmt.number(tp.parts.length) })}</span>
                      </button>
                      {tp.parts.map((p, idx) => (
                        <button
                          key={p.n}
                          type="button"
                          className="ar-dl-item sub"
                          disabled={savingAudio}
                          onClick={() => runAudioSave([p], false, idx)}
                        >
                          <span className="ar-dl-lbl">
                            {t("Part {n} ({at} · {size})", { n: fmt.number(idx + 1), at: clock(p.t0), size: sizeOf(p.size) })}
                          </span>
                        </button>
                      ))}
                    </>
                  ) : null}
                </PopoverContent>
              </Popover>
            ) : null}
          </div>
        </div>
      </div>

      {part ? (
        // biome-ignore lint/a11y/useMediaCaption: synchronized transcript is rendered alongside every slide below
        <audio
          ref={audio}
          preload="metadata"
          src={audioUrl || undefined}
          onLoadedMetadata={() => {
            const a = audio.current;
            if (!a) return;
            a.playbackRate = rate;
            if (after.current) {
              const go = after.current;
              after.current = null;
              a.currentTime = go.at / 1000;
              if (go.play) a.play().catch(() => {});
            }
          }}
          onEnded={() => {
            const nx = tp?.parts.find((p) => p.n > part.n);
            if (nx) {
              after.current = { at: 0, play: true };
              setN(nx.n);
            } else setPlaying(false);
          }}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onTimeUpdate={(ev) => setCur(part.t0 + ev.currentTarget.currentTime * 1000)}
        />
      ) : null}

      {editing ? (
        <div className="ar-dk-editbar">
          <div className="ar-dk-edit-l">
            <div className="ar-dk-stepper">
              <button
                type="button"
                className="ar-dk-ic"
                disabled={pickPage <= 0}
                aria-label={t("Previous Page")}
                onClick={() => setPickPage((p) => Math.max(0, p - 1))}
              >
                <ChevronLeft size={14} aria-hidden="true" />
              </button>
              <select aria-label={t("Active slide")} value={pickPage} onChange={(e) => setPickPage(Number(e.target.value))}>
                <option value={0}>{t("No slide")}</option>
                {Array.from({ length: pages }, (_, i) => i + 1).map((p) => (
                  <option key={p} value={p}>
                    {t("Page {n}", { n: p })}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="ar-dk-ic"
                disabled={pickPage >= pages}
                aria-label={t("Next Page")}
                onClick={() => setPickPage((p) => Math.min(pages, p + 1))}
              >
                <ChevronRight size={14} aria-hidden="true" />
              </button>
            </div>
          </div>
          <div className="ar-dk-edit-r">
            {d && tp && tp.segs.length > 0 ? (
              <button type="button" className="ar-dk-pill" disabled={aligning} onClick={() => void autoAlign()}>
                <Sparkles size={13} aria-hidden="true" />
                <span>{aligning ? t("Aligning…") : canAi ? t("AI Align") : t("Auto-align")}</span>
              </button>
            ) : null}
            <button type="button" className="ar-dk-ic" aria-label={t("Cancel")} title={t("Cancel")} onClick={() => setEditing(false)}>
              <X size={15} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="ar-dk-pill primary"
              aria-label={t("Save turns")}
              disabled={saving}
              onClick={() => void commitFlips()}
            >
              <Check size={14} aria-hidden="true" />
              <span>{saving ? t("Saving…") : t("Save turns")}</span>
            </button>
          </div>
        </div>
      ) : null}

      {fail ? (
        <p className="ar-fill-why" role="status">
          {fail === "absent"
            ? t("This file hasn’t reached this device yet. It opens here once it arrives.")
            : t("Can’t preview this file.")}
        </p>
      ) : null}

      {mode === "article" && article ? (
        <div className="ar-art">
          <div className="ar-art-top">
            {article.collapsed.length > 0 ? (
              <details className="ar-art-fold">
                <summary>
                  {t("{n, plural, one {# slide collapsed} other {# slides collapsed}}", { n: fmt.number(article.collapsed.length) })}
                </summary>
                <div className="ar-dk-rest-grid">
                  {article.collapsed.map((pg) => (
                    <div key={pg} className="ar-dk-rest-card">
                      {fail ? null : <Slide d={d} i={pg - 1} label={pageName(pg, t)} t={t} />}
                      <span>{pageName(pg, t)}</span>
                    </div>
                  ))}
                </div>
              </details>
            ) : null}
            {canAi ? (
              <button type="button" className="ar-dk-pill ar-art-ai" disabled={composing} onClick={() => void composeArticle()}>
                <Sparkles size={13} aria-hidden="true" />
                <span>{composing ? t("Composing…") : article.ai ? t("Re-compose") : t("AI Compose")}</span>
              </button>
            ) : null}
          </div>
          {article.sections.map((sec) => (
            <article key={`${sec.slide}-${sec.t}-${sec.title}`} className="ar-art-sec">
              {sec.title ? <h3 className="ar-art-h">{sec.title}</h3> : null}
              {sec.slide > 0 && !fail ? (
                <button
                  type="button"
                  className="ar-dk-slide-btn ar-art-slide"
                  aria-label={t("Play from {page}", { page: pageName(sec.slide, t) })}
                  onClick={() => seek(sec.t)}
                >
                  <Slide d={d} i={sec.slide - 1} label={pageName(sec.slide, t)} t={t} />
                </button>
              ) : null}
              {sec.paragraphs.map((p) => (
                <p key={`${p.t}-${p.text.slice(0, 24)}`} className="ar-art-p" lang={trLang || undefined}>
                  <span>{p.text}</span>
                  <button type="button" className="ar-art-t" aria-label={t("Play from {at}", { at: clock(p.t) })} onClick={() => seek(p.t)}>
                    {`▶ ${clock(p.t)}`}
                  </button>
                </p>
              ))}
              {sec.quote ? <blockquote className="ar-art-quote">{sec.quote}</blockquote> : null}
            </article>
          ))}
        </div>
      ) : secs.length > 0 ? (
        <div className="ar-dk-secs">
          {secs.map((sec, sIdx) => {
            const paras = tp ? paragraphs(tp.segs, sec.idx) : [];
            return (
              <section
                key={`${sec.k}-${sec.n}-${sec.t0}`}
                className={`ar-dk-sec${sIdx === nowSec ? " on" : ""}`}
                ref={(el) => {
                  if (el) secRefs.current.set(sIdx, el);
                  else secRefs.current.delete(sIdx);
                }}
              >
                <div className="ar-dk-left">
                  <div className="ar-dk-sticky">
                    {sec.n > 0 ? (
                      fail ? null : (
                        <button
                          type="button"
                          className="ar-dk-slide-btn"
                          aria-label={t("Play from {page}", { page: pageName(sec.n, t) })}
                          onClick={() => seek(sec.t0)}
                        >
                          <Slide d={d} i={sec.n - 1} label={pageName(sec.n, t)} t={t} />
                        </button>
                      )
                    ) : (
                      <div className="ar-dk-noslide">{t("No slide")}</div>
                    )}
                    <div className="ar-dk-meta">
                      <b>{pageName(sec.n, t)}</b>
                      <span>{`${clock(sec.t0)}–${clock(sec.t1)}`}</span>
                      {sec.again ? <small className="ar-tag">{t("Revisited")}</small> : null}
                    </div>
                  </div>
                </div>
                <div className="ar-dk-right">
                  {paras.length > 0 ? (
                    paras.map((p) => (
                      <p key={p.t} className="ar-dk-p">
                        <span className="ar-dk-pt">{clock(p.t)}</span>
                        <span className="ar-dk-pw">
                          {p.list.map((segIdx, pos) => {
                            const line = lines[segIdx];
                            if (!line) return null;
                            const isNow = segIdx === nowLine;
                            const showText = trLang && line.state !== "none" ? line.tr : line.text;
                            const sep =
                              pos === 0 ? "" : trLang ? gapOf(lines[p.list[pos - 1] ?? 0]?.tr || "", showText) : (seps[segIdx] ?? " ");
                            return (
                              <span key={line.t}>
                                {sep}
                                <button
                                  type="button"
                                  lang={trLang && line.state !== "none" ? trLang : undefined}
                                  data-pin={editing ? pageName(pickPage, t) : undefined}
                                  className={`ar-dk-sent${isNow ? " now" : ""}${editing ? " edit" : ""}${trLang && line.state === "none" ? " dim" : ""}`}
                                  onClick={() => (editing ? assignLine(line.t) : seek(line.t))}
                                >
                                  {showText}
                                </button>
                              </span>
                            );
                          })}
                        </span>
                      </p>
                    ))
                  ) : (
                    <p className="ar-none-s">{tp ? t("No transcript lines for this slide.") : t("No linked recording transcript yet.")}</p>
                  )}
                </div>
              </section>
            );
          })}
        </div>
      ) : fail ? null : (
        <div className="ar-fread">
          {Array.from({ length: pages }, (_, i) => i + 1).map((pageNum) => (
            <Slide key={`page-${pageNum}`} d={d} i={pageNum - 1} label={pageName(pageNum, t)} t={t} />
          ))}
        </div>
      )}

      {mode === "sync" && !fail && missing.length > 0 && secs.length > 0 ? (
        <details className="ar-dk-rest">
          <summary>
            {t("{n, plural, one {# remaining slide} other {# remaining slides}} (not shown during talk)", {
              n: fmt.number(missing.length),
            })}
          </summary>
          <div className="ar-dk-rest-grid">
            {missing.map((pg) => (
              <div key={pg} className="ar-dk-rest-card">
                <Slide d={d} i={pg - 1} label={pageName(pg, t)} t={t} />
                <span>{pageName(pg, t)}</span>
              </div>
            ))}
          </div>
        </details>
      ) : null}

      {tp && tp.segs.length > 0 && secs.length === 0 ? (
        <div className="ar-dk-fallback-tr">
          <h3 className="ar-side-h">{t("Transcript")}</h3>
          <ol className="ar-script">
            {lines.map((s) => (
              <li key={s.t}>
                <button type="button" className="ar-at" onClick={() => (editing ? assignLine(s.t) : seek(s.t))}>
                  {clock(s.t)}
                </button>
                <b className="ar-sp">{s.sp ? speaker(tp, s.sp, t) : ""}</b>
                <span className="ar-line">{trLang && s.state !== "none" ? s.tr : s.text}</span>
              </li>
            ))}
          </ol>
        </div>
      ) : null}
      {!follow && playing ? (
        <button
          type="button"
          className="ar-dk-jump"
          aria-label={t("Back to Playback")}
          title={t("Back to Playback")}
          onClick={() => {
            setFollow(true);
            const el = secRefs.current.get(nowSec);
            el?.scrollIntoView({ behavior: "smooth", block: "start" });
          }}
        >
          <ArrowDown size={15} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}
