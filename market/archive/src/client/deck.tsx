import { lang as uiLang } from "@pol/locale/words";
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
  Maximize2,
  Minimize2,
  SlidersHorizontal,
  Sparkles,
  X,
} from "lucide-react";
import { type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { cleanArticle } from "../article.ts";
import type { ArcArticle, ArcFlip, ArcFlipSet, Archive, ArcTape, Block } from "../model.ts";
import type { ArchiveFace, ArchiveProps, T } from "./face.ts";
import type { Deck } from "./lib/deck.ts";
import { articleFileName, articleHtml } from "./lib/edited.ts";
import {
  articleRequests,
  buildAlignPayload,
  draftFlips,
  endonym,
  evenFlips,
  firstLang,
  formatDeckTranscriptText,
  gapOf,
  joinArticle,
  joins,
  paragraphs,
  parseAlignResult,
  plainArticle,
  sections,
  TR_LANGS,
  trLines,
} from "./lib/flip.ts";
import { clock, locate, speaker, transcriptFileName } from "./lib/tape.ts";
import { TakeText } from "./take-text.tsx";

const said = (x: unknown): string => (x instanceof Error ? x.message : String(x));
const sizeOf = (n: number): string =>
  n >= 1024 * 1024 ? `${(n / (1024 * 1024)).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`;
const TALK_END = -1;
const pageName = (n: number, t: T): string => (n === TALK_END ? t("End of talk") : n ? t("Page {n}", { n }) : t("No slide"));
const hush = (quiet: { current: number }): void => {
  quiet.current = Date.now() + 1200;
};
const momentHref = (ms: number): string => `?t=${(ms / 1000).toFixed(1).replace(/\.0$/, "")}`;
const SCROLL_KEYS = new Set(["PageDown", "PageUp", "ArrowDown", "ArrowUp", "Home", "End"]);

type TrPref = Pick<ArchiveProps, "usePref"> & Pick<ArchiveFace, "setPref">;

/**
 * The transcript language shown for `tp`: it opens on {@link firstLang}, and the language the reader picks is shown
 * and remembered on this device for the next transcript.
 */
export function useTranscriptLang(tp: ArcTape | undefined, face: TrPref): readonly [string, (code: string) => void] {
  const chosen = face.usePref((p) => p.tr);
  const [picked, setPicked] = useState<{ readonly take: string; readonly code: string } | null>(null);
  const take = tp?.id ?? "";
  const shown = picked && picked.take === take ? picked.code : tp ? firstLang(tp.langs, chosen, uiLang()) : "";
  const choose = (code: string): void => {
    setPicked({ take, code });
    void face.setPref("tr", code).catch(() => undefined);
  };
  return [shown, choose];
}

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
    Partial<
      Pick<
        ArchiveFace,
        "design" | "saveArticle" | "saveText" | "saveRecording" | "online" | "missing" | "transcribeTake" | "importTranscript"
      >
    > &
    TrPref;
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
  const rootRef = useRef<HTMLElement | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);
  const nowRef = useRef<HTMLElement | null>(null);
  const readRefs = useRef<Map<number, HTMLElement>>(new Map());
  const native = useRef(false);
  const jumped = useRef(0);
  const quiet = useRef(0);
  const [full, setFull] = useState(false);
  const [barH, setBarH] = useState(0);
  const [readT, setReadT] = useState<number | null>(null);
  const [jump, setJump] = useState(0);
  const startMs = Math.max(0, Math.round(face.at() * 1000));
  const [n, setN] = useState(() => (tp ? (locate(tp, startMs)?.part.n ?? tp.parts[0]?.n ?? 0) : 0));
  const [cur, setCur] = useState(startMs);
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState(1);
  const [follow, setFollow] = useState(true);
  const [trLang, setTrLang] = useTranscriptLang(tp, face);
  const [editing, setEditing] = useState(false);
  const [pickPage, setPickPage] = useState(1);
  const [draft, setDraft] = useState<readonly ArcFlip[]>([]);
  const [draftEnd, setDraftEnd] = useState(0);
  const [saving, setSaving] = useState(false);
  const [aligning, setAligning] = useState(false);
  const [mode, setMode] = useState<"sync" | "article">("sync");
  const [dlOpen, setDlOpen] = useState(false);
  const [savingAudio, setSavingAudio] = useState(false);
  const [composing, setComposing] = useState(false);

  const part = tp ? (tp.parts.find((p) => p.n === n) ?? tp.parts[0]) : undefined;
  const audioUrl = useFile(part?.file ?? "", part?.mime || "audio/webm");
  const pages = d ? d.count : Math.max(1, b.pages ?? 1);
  const rec = Math.max(tp?.dur ?? 0, b.dur, 1000);
  const total = Math.max(rec, b.flip?.end ?? 0);
  const from = !editing && b.flip ? (b.flip.flips[0]?.t ?? 0) : 0;
  const to = !editing && b.flip ? Math.max(from + 1000, b.flip.end) : total;
  const span = Math.max(1000, to - from);
  const along = (ms: number): number => Math.max(0, Math.min(100, ((ms - from) / span) * 100));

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

  const readSec = readT === null ? nowSec : secs.reduce((k, s, i) => (s.t0 <= readT ? i : k), 0);
  const shownSec = follow ? nowSec : readSec;
  const stage = secs[shownSec];

  const rejoin = (): void => {
    setFollow(true);
    setJump((j) => j + 1);
  };

  const seek = (ms: number, play = true): void => {
    setCur(ms);
    rejoin();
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
    if (!a.paused) {
      a.pause();
      return;
    }
    if (cur < from || cur >= to) {
      seek(from);
      return;
    }
    rejoin();
    a.play().catch(() => {});
  };

  const cycleRate = (): void => {
    const next = rate === 1 ? 1.5 : rate === 1.5 ? 2 : 1;
    setRate(next);
    if (audio.current) audio.current.playbackRate = next;
  };

  const startEdit = (): void => {
    const base = b.flip?.flips ?? effectiveFlip?.flips ?? [{ t: 0, page: 1 }];
    setDraft(base);
    setDraftEnd(b.flip && b.flip.end < rec ? b.flip.end : 0);
    setPickPage(1);
    setEditing(true);
  };

  const assignLine = (tMs: number): void => {
    if (pickPage === TALK_END) {
      const segs = tp?.segs ?? [];
      const i = segs.findIndex((s) => s.t === tMs);
      const s = segs[i];
      if (s) setDraftEnd(Math.min(s.t + Math.max(1000, s.d || 0), segs[i + 1]?.t ?? Number.POSITIVE_INFINITY));
      return;
    }
    setDraft((prev) => {
      const next = prev.filter((x) => x.page !== pickPage && x.t !== tMs);
      next.push({ t: Math.max(0, Math.round(tMs)), page: pickPage });
      return next.sort((a, c) => a.t - c.t);
    });
    setPickPage((p) => (p < pages ? p + 1 : TALK_END));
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
        toast(t("Slide text can’t be matched to the transcript. Click the sentence where each page starts."), true);
        return;
      }
      setDraft(aligned);
      toast(t("Page turns aligned automatically."));
    } finally {
      setAligning(false);
    }
  };

  const composeArticle = async (): Promise<void> => {
    if (!face.design || !face.saveArticle || !tp || secs.length === 0 || composing) return;
    setComposing(true);
    try {
      const answers: ArcArticle[] = [];
      for (const req of articleRequests(secs, lines, trLang)) {
        const got = cleanArticle(await face.design(req));
        if (got) answers.push(got);
      }
      if (answers.length === 0) {
        toast(t("Couldn’t generate. Try again."), true);
        return;
      }
      await face.saveArticle(b.id, trLang, joinArticle(tp, secs, lines, trLang, seps, answers));
      toast(t("Edited transcript generated."));
    } catch (err) {
      toast(said(err), true);
    } finally {
      setComposing(false);
    }
  };

  const downloadArticle = async (art: ArcArticle): Promise<void> => {
    if (!face.saveText) return;
    setDlOpen(false);
    const pics = new Map<number, string>();
    if (d && d.kind === "pdf" && !fail) {
      for (const n of new Set(art.sections.map((s) => s.slide))) {
        if (n <= 0 || n > d.count) continue;
        const canvas = document.createElement("canvas");
        try {
          await d.draw(n - 1, canvas, 960);
          if (canvas.width > 0) pics.set(n, canvas.toDataURL("image/jpeg", 0.85));
        } catch {}
      }
    }
    face.saveText(
      articleHtml(deckTitle, trLang, art, pics, (n) => pageName(n, t)),
      articleFileName(deckTitle),
      "text/html;charset=utf-8",
    );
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
    const lastT = sorted.at(-1)?.t ?? 0;
    if (draftEnd > 0 && draftEnd <= lastT) {
      toast(t("The end of the talk must come after the last page turn."), true);
      return;
    }
    const end = draftEnd > lastT ? draftEnd : Math.max(total, lastT + 1000);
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
  const kept = b.articles?.get(trLang);
  const hasAnyDl = hasSlideDl || hasTextDl || hasAudioDl || (!!kept && !!face.saveText);
  const canCompose = canAi && !!face.saveArticle && (kept === undefined || !!b.may.flip);
  const article = useMemo(
    () => (mode === "article" ? (kept ?? plainArticle(tp, secs, lines, trLang, seps)) : null),
    [mode, kept, tp, secs, lines, trLang, seps],
  );
  const nowPara = useMemo(
    () => (article ? article.sections.flatMap((s) => s.paragraphs).reduce((k, p) => (p.t <= cur && p.t >= k ? p.t : k), -1) : -1),
    [article, cur],
  );
  const nowKey = mode === "article" ? `a${nowPara}` : `s${nowLine}`;
  const staged = secs.length > 0 && !fail;
  const stagePage = editing ? pickPage : (stage?.n ?? 0);
  const ratio = d && stagePage > 0 ? d.ratio(stagePage - 1) : 9 / 16;

  useEffect(() => {
    void nowKey;
    void full;
    if (!follow) return;
    const forced = jumped.current !== jump;
    jumped.current = jump;
    if (!playing && !forced) return;
    const el = nowRef.current ?? readRefs.current.get(secs[nowSec]?.t0 ?? 0);
    if (!el || typeof el.scrollIntoView !== "function") return;
    const box = full && rootRef.current ? rootRef.current.getBoundingClientRect() : { top: 0, bottom: window.innerHeight };
    const r = el.getBoundingClientRect();
    const h = box.bottom - box.top;
    if (!forced && r.top >= box.top + h * 0.2 && r.bottom <= box.top + h * 0.75) return;
    hush(quiet);
    el.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [nowKey, follow, playing, jump, full, secs, nowSec]);

  useEffect(() => {
    void mode;
    void full;
    void article;
    void secs;
    if (typeof IntersectionObserver === "undefined") return undefined;
    hush(quiet);
    const io = new IntersectionObserver(
      (xs) => {
        for (const x of xs) {
          const at = x.target instanceof HTMLElement ? Number(x.target.dataset.t) : Number.NaN;
          if (!x.isIntersecting || !Number.isFinite(at)) continue;
          setReadT(at);
          if (Date.now() > quiet.current) setFollow(false);
        }
      },
      { rootMargin: "-30% 0px -69% 0px" },
    );
    for (const el of readRefs.current.values()) io.observe(el);
    return () => io.disconnect();
  }, [mode, full, article, secs]);

  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof ResizeObserver === "undefined") return undefined;
    const fit = (): void => {
      hush(quiet);
      const bar = barRef.current;
      if (bar) setBarH(Math.ceil(bar.getBoundingClientRect().height));
      if (native.current && !document.fullscreenElement) {
        native.current = false;
        setFull(false);
      }
    };
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    if (barRef.current) ro.observe(barRef.current);
    fit();
    return () => ro.disconnect();
  }, []);

  useEffect(
    () => () => {
      if (native.current && document.fullscreenElement && typeof document.exitFullscreen === "function")
        document.exitFullscreen().catch(() => {});
    },
    [],
  );

  const enterFull = (): void => {
    if (full) return;
    hush(quiet);
    setFull(true);
    setJump((j) => j + 1);
    const el = rootRef.current;
    el?.focus({ preventScroll: true });
    if (el && document.fullscreenEnabled && typeof el.requestFullscreen === "function") {
      el.requestFullscreen().then(
        () => {
          native.current = true;
        },
        () => {},
      );
    }
  };

  const exitFull = (): void => {
    hush(quiet);
    setFull(false);
    setJump((j) => j + 1);
    if (!native.current) return;
    native.current = false;
    if (document.fullscreenElement && typeof document.exitFullscreen === "function") document.exitFullscreen().catch(() => {});
  };

  const detach = (): void => {
    if (follow) setFollow(false);
  };

  const keyed = (e: KeyboardEvent<HTMLElement>): void => {
    if (e.key === "Escape" && full) {
      e.preventDefault();
      e.stopPropagation();
      exitFull();
      return;
    }
    const field = e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement;
    if (!field && SCROLL_KEYS.has(e.key)) detach();
  };

  const readRef =
    (at: number) =>
    (el: HTMLElement | null): void => {
      if (el) readRefs.current.set(at, el);
      else readRefs.current.delete(at);
    };

  const holdNow = (el: HTMLElement | null): void => {
    nowRef.current = el;
  };

  const pick = (e: MouseEvent<HTMLAnchorElement>, at: number): void => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    if (!(window.getSelection()?.isCollapsed ?? true)) return;
    if (editing) assignLine(at);
    else seek(at);
  };

  const stepKey = (e: KeyboardEvent<HTMLInputElement>): void => {
    const at =
      e.key === "ArrowLeft" || e.key === "ArrowDown"
        ? cur - 5000
        : e.key === "ArrowRight" || e.key === "ArrowUp"
          ? cur + 5000
          : e.key === "PageUp"
            ? secs[cur - (secs[nowSec]?.t0 ?? 0) > 2000 ? nowSec : nowSec - 1]?.t0
            : e.key === "PageDown"
              ? secs[nowSec + 1]?.t0
              : undefined;
    if (at === undefined) return;
    e.preventDefault();
    seek(Math.max(from, Math.min(to, at)), playing);
  };

  const turn = (step: number): void => {
    const next = secs[shownSec + step];
    if (next) seek(next.t0, playing);
  };

  return (
    <section
      ref={rootRef}
      className={`ar-dk-read${full ? " full" : ""}`}
      aria-label={deckTitle}
      tabIndex={-1}
      onWheel={detach}
      onTouchMove={detach}
      onKeyDown={keyed}
    >
      <div className="ar-dk-bar" ref={barRef}>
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
                <b>{clock(cur)}</b> / {clock(to)}
              </span>
              <span className="ar-dk-prog">
                <span className="ar-dk-track" aria-hidden="true">
                  <i style={{ width: `${along(cur)}%` }} />
                  {secs.slice(1).map((s) => (
                    <b key={`${s.k}-${s.n}-${s.t0}`} style={{ left: `${along(s.t0)}%` }} />
                  ))}
                </span>
                <input
                  type="range"
                  className="ar-dk-range"
                  min={from}
                  max={to}
                  step={1000}
                  value={Math.max(from, Math.min(cur, to))}
                  aria-label={t("Playback position")}
                  aria-valuetext={secs[nowSec] ? `${clock(cur)} · ${pageName(secs[nowSec].n, t)}` : clock(cur)}
                  onChange={(e) => seek(Number(e.currentTarget.value), playing)}
                  onKeyDown={stepKey}
                />
              </span>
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
                  {t("Listen along")}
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
                  {t("Edited transcript")}
                </button>
              </fieldset>
            ) : null}
            {tp ? <TakeText w={w} tp={tp} face={face} toast={toast} t={t} /> : null}
            {tp ? (
              <TranslateBar w={w} tp={tp} lang={trLang} onLang={setTrLang} translateTake={face.translateTake} toast={toast} t={t} />
            ) : null}
            {staged ? (
              <button
                type="button"
                className={`ar-dk-ic ar-dk-full${full ? " on" : ""}`}
                aria-label={full ? t("Exit full screen") : t("Full screen")}
                title={full ? t("Exit full screen") : t("Full screen")}
                onClick={full ? exitFull : enterFull}
              >
                {full ? <Minimize2 size={15} aria-hidden="true" /> : <Maximize2 size={15} aria-hidden="true" />}
              </button>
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
                  {kept && face.saveText ? (
                    <button type="button" className="ar-dl-item" onClick={() => void downloadArticle(kept)}>
                      <FileText size={14} aria-hidden="true" />
                      <span className="ar-dl-lbl">{t("Download edited transcript")}</span>
                      <span className="ar-dl-sub">{trLang ? endonym(trLang) : t("Original")}</span>
                    </button>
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
          onTimeUpdate={(ev) => {
            const at = part.t0 + ev.currentTarget.currentTime * 1000;
            setCur(at);
            if (at >= to && to < rec && !ev.currentTarget.paused) ev.currentTarget.pause();
          }}
        />
      ) : null}

      {editing ? (
        <div className="ar-dk-editbar">
          <div className="ar-dk-edit-l">
            <div className="ar-dk-stepper">
              <button
                type="button"
                className="ar-dk-ic"
                disabled={pickPage === 0}
                aria-label={t("Previous Page")}
                onClick={() => setPickPage((p) => (p === TALK_END ? pages : Math.max(0, p - 1)))}
              >
                <ChevronLeft size={14} aria-hidden="true" />
              </button>
              <select aria-label={t("Current page")} value={pickPage} onChange={(e) => setPickPage(Number(e.target.value))}>
                <option value={0}>{t("No slide")}</option>
                {Array.from({ length: pages }, (_, i) => i + 1).map((p) => (
                  <option key={p} value={p}>
                    {t("Page {n}", { n: p })}
                  </option>
                ))}
                <option value={TALK_END}>{t("End of talk")}</option>
              </select>
              <button
                type="button"
                className="ar-dk-ic"
                disabled={pickPage === TALK_END}
                aria-label={t("Next Page")}
                onClick={() => setPickPage((p) => (p >= pages ? TALK_END : p + 1))}
              >
                <ChevronRight size={14} aria-hidden="true" />
              </button>
            </div>
          </div>
          <div className="ar-dk-edit-r">
            {d && tp && tp.segs.length > 0 ? (
              <button type="button" className="ar-dk-pill" disabled={aligning} onClick={() => void autoAlign()}>
                <Sparkles size={13} aria-hidden="true" />
                <span>{aligning ? t("Aligning…") : t("Auto-align")}</span>
              </button>
            ) : null}
            <button type="button" className="ar-dk-ic" aria-label={t("Cancel")} title={t("Cancel")} onClick={() => setEditing(false)}>
              <X size={15} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="ar-dk-pill primary"
              aria-label={t("Save")}
              disabled={saving}
              onClick={() => void commitFlips()}
            >
              <Check size={14} aria-hidden="true" />
              <span>{saving ? t("Saving…") : t("Save")}</span>
            </button>
          </div>
        </div>
      ) : null}

      {fail ? (
        <p className="ar-fill-why" role="status">
          {fail === "absent" ? t("This file hasn’t synced to this device yet. It opens once synced.") : t("Can’t preview this file.")}
        </p>
      ) : null}

      {!editing && effectiveFlip?.src === "auto" && secs.length > 0 ? (
        <p className="ar-dk-guess" role="note">
          {t("Page turn times are estimated and may be inaccurate.")}
        </p>
      ) : null}

      {secs.length > 0 ? (
        <div className={`ar-dk-stage${fail ? " bare" : ""}`}>
          {fail ? null : (
            <div className="ar-dk-pin" style={{ "--dk-top": `${barH + 12}px`, "--dk-ratio": String(ratio) } as CSSProperties}>
              {stagePage > 0 ? (
                <button
                  type="button"
                  className="ar-dk-slide-btn"
                  aria-label={full ? pageName(stagePage, t) : t("Full screen")}
                  onClick={enterFull}
                >
                  <Slide d={d} i={stagePage - 1} label={pageName(stagePage, t)} t={t} />
                  {full ? null : (
                    <span className="ar-dk-grow" aria-hidden="true">
                      <Maximize2 size={14} />
                    </span>
                  )}
                </button>
              ) : (
                <div className="ar-dk-noslide">{pageName(stagePage, t)}</div>
              )}
              <div className="ar-dk-meta">
                <b>{pageName(stagePage, t)}</b>
                {stage && !editing ? <span>{`${clock(stage.t0)}–${clock(stage.t1)}`}</span> : null}
                {stage?.again && !editing ? <small className="ar-tag">{t("Revisited")}</small> : null}
                {editing ? null : (
                  <span className="ar-dk-turn">
                    <button
                      type="button"
                      className="ar-dk-ic"
                      disabled={shownSec <= 0}
                      aria-label={t("Previous Page")}
                      onClick={() => turn(-1)}
                    >
                      <ChevronLeft size={14} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="ar-dk-ic"
                      disabled={shownSec >= secs.length - 1}
                      aria-label={t("Next Page")}
                      onClick={() => turn(1)}
                    >
                      <ChevronRight size={14} aria-hidden="true" />
                    </button>
                  </span>
                )}
              </div>
            </div>
          )}
          <div className="ar-dk-flow">
            {mode === "article" && article ? (
              <>
                {kept === undefined || canCompose ? (
                  <div className="ar-art-top">
                    {kept === undefined ? <p className="ar-dk-guess">{t("Not edited yet. This is the transcript as said.")}</p> : null}
                    {canCompose ? (
                      <button type="button" className="ar-dk-pill ar-art-ai" disabled={composing} onClick={() => void composeArticle()}>
                        <Sparkles size={13} aria-hidden="true" />
                        <span>{composing ? t("Generating…") : kept ? t("Generate again") : t("Generate edited transcript")}</span>
                      </button>
                    ) : null}
                  </div>
                ) : null}
                {article.sections.map((sec) => (
                  <article key={`${sec.slide}-${sec.t}`} className="ar-art-sec" ref={readRef(sec.t)} data-t={sec.t}>
                    {sec.slide > 0 ? (
                      <button
                        type="button"
                        className={`ar-dk-head${sec.slide === secs[nowSec]?.n ? " on" : ""}`}
                        aria-label={t("Play from {page}", { page: pageName(sec.slide, t) })}
                        onClick={() => seek(sec.t)}
                      >
                        {`${pageName(sec.slide, t)} · ${clock(sec.t)}`}
                      </button>
                    ) : null}
                    {sec.paragraphs.map((p) => (
                      <p
                        key={`${p.t}-${p.text.slice(0, 24)}`}
                        ref={p.t === nowPara ? holdNow : undefined}
                        className={`ar-art-p${p.t === nowPara ? " now" : ""}`}
                        lang={trLang || undefined}
                      >
                        <span>{p.text}</span>
                        <button
                          type="button"
                          className="ar-art-t"
                          aria-label={t("Play from {at}", { at: clock(p.t) })}
                          onClick={() => seek(p.t)}
                        >
                          {`▶ ${clock(p.t)}`}
                        </button>
                      </p>
                    ))}
                  </article>
                ))}
              </>
            ) : (
              secs.map((sec, sIdx) => {
                const paras = tp ? paragraphs(tp.segs, sec.idx) : [];
                return (
                  <section
                    key={`${sec.k}-${sec.n}-${sec.t0}`}
                    className={`ar-dk-sec${sIdx === nowSec ? " on" : ""}`}
                    ref={readRef(sec.t0)}
                    data-t={sec.t0}
                  >
                    <button
                      type="button"
                      className={`ar-dk-head${sIdx === nowSec ? " on" : ""}`}
                      aria-label={t("Play from {page}", { page: pageName(sec.n, t) })}
                      onClick={() => seek(sec.t0)}
                    >
                      {`${pageName(sec.n, t)} · ${clock(sec.t0)}`}
                      {sec.again ? <small className="ar-tag">{t("Revisited")}</small> : null}
                    </button>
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
                                  <a
                                    href={momentHref(line.t)}
                                    draggable={false}
                                    ref={isNow ? holdNow : undefined}
                                    lang={trLang && line.state !== "none" ? trLang : undefined}
                                    data-pin={editing ? pageName(pickPage, t) : undefined}
                                    className={`ar-dk-sent${isNow ? " now" : ""}${editing ? " edit" : ""}${(trLang && line.state === "none") || (editing && draftEnd > 0 && line.t >= draftEnd) ? " dim" : ""}`}
                                    onClick={(e) => pick(e, line.t)}
                                  >
                                    {showText}
                                  </a>
                                </span>
                              );
                            })}
                          </span>
                        </p>
                      ))
                    ) : (
                      <p className="ar-none-s">
                        {tp ? t("No transcript lines for this slide.") : t("No transcript of a linked recording yet.")}
                      </p>
                    )}
                  </section>
                );
              })
            )}
          </div>
        </div>
      ) : fail ? null : (
        <div className="ar-fread">
          {Array.from({ length: pages }, (_, i) => i + 1).map((pageNum) => (
            <Slide key={`page-${pageNum}`} d={d} i={pageNum - 1} label={pageName(pageNum, t)} t={t} />
          ))}
        </div>
      )}

      {mode === "sync" && !fail && missing.length > 0 && secs.length > 0 ? (
        <section className="ar-dk-rest">
          <h3 className="ar-side-h">
            {t("{n, plural, one {# slide} other {# slides}} not shown during the talk", {
              n: fmt.number(missing.length),
            })}
          </h3>
          <div className="ar-dk-rest-grid">
            {missing.map((pg) => (
              <div key={pg} className="ar-dk-rest-card">
                <Slide d={d} i={pg - 1} label={pageName(pg, t)} t={t} />
                <span>{pageName(pg, t)}</span>
              </div>
            ))}
          </div>
        </section>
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
      {!follow && secs.length > 0 ? (
        <button type="button" className="ar-dk-jump" onClick={rejoin}>
          <ArrowDown size={15} aria-hidden="true" />
          <span>{t("Back to Playback")}</span>
        </button>
      ) : null}
    </section>
  );
}
