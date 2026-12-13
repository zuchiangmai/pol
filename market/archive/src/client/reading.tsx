import { isManuscript } from "@pol/app-kit";
import { lang as uiLang } from "@pol/locale/words";
import { AlertDialog } from "@pol/ui-kit/alert-dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@pol/ui-kit/popover";
import { Check, ChevronDown, Globe, Sparkles, X } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { Archive, ArcTape, Block, TranslateProgress } from "../model.ts";
import { endonym, firstLang, legacyCityPair, manuscriptLang, TR_LANGS, transcriptLanguages } from "./lib/flip.ts";
import type { ArchiveFace, ArchiveProps, T } from "./store.ts";

export type TrPref = Pick<ArchiveProps, "usePref" | "useTranslateProgress"> & Pick<ArchiveFace, "setPref" | "articleLanguage">;

type ReadingMode = "sync" | "article";
type Progress = TranslateProgress & { readonly lang?: string };

export function useReading(tp: ArcTape | undefined, face: TrPref, deck?: Block, city?: string) {
  const chosen = face.usePref((p) => p.tr);
  const translating: Progress | undefined = face.useTranslateProgress((map) => map.get(tp?.id ?? ""));
  const articleProgress = face.useTranslateProgress((map) => map.get(deck?.id ?? ""));
  const [picked, setPicked] = useState<{ readonly id: string; readonly mode: ReadingMode; readonly code: string }>();
  const id = deck?.id ?? tp?.id ?? "";
  const active = picked?.id === id ? picked : undefined;
  const preferred = active?.code || chosen;
  const versions = useMemo(() => transcriptLanguages(tp), [tp]);
  const complete = useMemo(() => new Set([...versions].filter(([, full]) => full).map(([code]) => code)), [versions]);
  const legacy = useMemo(() => (deck ? manuscriptLang(deck, "", city) : ""), [deck, city]);
  const manuscripts = useMemo(() => {
    const entries = new Map([...(deck?.articles ?? [])].filter(([, art]) => isManuscript(art)));
    const original = entries.get("");
    if (legacy && original) {
      entries.delete("");
      entries.set(legacy, original);
    }
    return entries;
  }, [deck?.articles, legacy]);
  const request = deck ? face.articleLanguage?.() : undefined;
  const requested = request === "" || (request === "orig" && !manuscripts.has(request)) ? legacy : request;
  const target = requested != null && manuscripts.has(requested) ? requested : undefined;
  const timed =
    active?.mode === "sync" && (!active.code || versions.has(active.code))
      ? active.code
      : firstLang(complete.size ? complete : versions, preferred, uiLang()) || translating?.lang || "";
  const article =
    active?.mode === "article" && manuscripts.has(active.code) ? active.code : (target ?? firstLang(manuscripts, preferred, uiLang()));
  const choose =
    (mode: ReadingMode) =>
    (code: string): void => {
      setPicked({ id, mode, code });
      if (code && code !== chosen) void face.setPref("tr", code).catch(() => undefined);
    };
  return {
    target,
    articleKey: article === legacy ? "" : article,
    sync: { lang: timed, onLang: choose("sync"), versions, progress: translating },
    article: { lang: article, onLang: choose("article"), manuscripts, progress: articleProgress },
  };
}

interface LanguageProps {
  readonly w: Archive & { readonly editionRetries?: ReadonlyMap<string, readonly string[]> };
  readonly block?: Block;
  readonly lang: string;
  readonly onLang: (code: string) => void;
  readonly progress?: Progress | undefined;
  readonly translateTake?: ArchiveFace["translateTake"];
  readonly toast: ArchiveProps["toast"];
  readonly t: T;
}

type LanguageTarget =
  | { readonly tp: ArcTape; readonly versions?: ReadonlyMap<string, boolean>; readonly manuscripts?: never }
  | { readonly tp?: never; readonly block: Block; readonly versions?: never; readonly manuscripts: NonNullable<Block["articles"]> };

export function TranslateBar(props: LanguageProps & LanguageTarget): ReactNode {
  const { w, tp, block, lang, onLang, translateTake, toast, t, manuscripts } = props;
  const [open, setOpen] = useState(false);
  const [ask, setAsk] = useState<{ readonly lang: string; readonly rest: boolean }>();
  const [failed, setFailed] = useState<string>();
  const [busy, setBusy] = useState<Progress>();
  const stopper = useRef<AbortController | null>(null);
  useEffect(() => () => stopper.current?.abort(), []);
  const versions = useMemo(() => props.versions ?? transcriptLanguages(tp), [props.versions, tp]);
  const existing = manuscripts ?? versions;
  const progress = busy ?? props.progress;
  const published = !block || (block.state === "open" && !block.private && !block.waiting && block.may.see);
  const canAi =
    published &&
    !w.closed &&
    w.me !== "" &&
    w.here?.member &&
    w.ai === w.here.id &&
    !!translateTake &&
    (manuscripts ? !block.archived && manuscripts.size > 0 : tp.segs.length > 0 && !tp.reel);
  const canInspect = manuscripts
    ? manuscripts.has("") && (block.may.creditArticle?.includes("") || block.by === w.me || block.may.flip)
    : tp.by === w.me || block?.may.flip;
  const rest = lang !== "" && canAi && !progress && versions.get(lang) === false;
  const awaitingOriginal = manuscripts && !block.articles?.has("") && legacyCityPair(block, w.here?.id);
  const needsTranslation = (code: string): boolean =>
    manuscripts
      ? !manuscripts.has(code) && !block.articleCredits?.has(code) && !(code === "en" && awaitingOriginal)
      : versions.get(code) !== true;
  const retry =
    failed && needsTranslation(failed) ? failed : tp && tp.by === w.me ? w.editionRetries?.get(tp.id)?.find(needsTranslation) : undefined;
  const available = TR_LANGS.filter((code) => !existing.has(code) && needsTranslation(code));
  const shown = [...existing.keys()].filter(Boolean);
  const label = manuscripts ? t("Edited transcript") : t("Transcript");

  const runTranslate = async (target: string): Promise<void> => {
    if (!canAi || !translateTake || progress || stopper.current || !needsTranslation(target)) return;
    const stop = new AbortController();
    stopper.current = stop;
    setFailed(undefined);
    const update = (done: number, total: number): void => setBusy({ lang: target, done, total });
    update(0, tp?.segs.length ?? 0);
    try {
      const res = manuscripts
        ? await translateTake(block.id, target, update, stop.signal, "article")
        : await translateTake(tp.id, target, update, stop.signal);
      if (stop.signal.aborted) {
        toast(manuscripts ? t("Translation stopped.") : t("Translation stopped. The lines translated so far are kept."));
      } else if (res.done < res.total) {
        setFailed(target);
        toast(t("Couldn’t generate. Try again."), true);
      } else {
        onLang(target);
        if (res.total > 0) toast(t("Translated into {lang}.", { lang: endonym(target) }));
      }
    } catch (err) {
      setFailed(target);
      toast(err instanceof Error ? err.message : String(err), true);
    } finally {
      stopper.current = null;
      setBusy(undefined);
    }
  };

  const choose = (target: string, fill: boolean): void => {
    setOpen(false);
    setAsk({ lang: target, rest: fill });
  };

  if (!shown.length && !canAi && !progress) return null;
  const select = (code: string): ReactNode => (
    <button
      key={code}
      type="button"
      lang={code || undefined}
      className={`ar-lang-opt${lang === code ? " on" : ""}`}
      aria-pressed={lang === code}
      onClick={() => {
        onLang(code);
        setOpen(false);
      }}
    >
      <span>{code ? endonym(code) : label}</span>
      {lang === code ? <Check size={13} aria-hidden="true" /> : null}
    </button>
  );

  return (
    <div className="ar-langs">
      {progress ? (
        <span className="ar-lang-busy" role="status">
          <span>{t("Translating…")}</span>
          {progress.lang ? <span lang={progress.lang}>{endonym(progress.lang)}</span> : null}
          {progress.total > 0 ? <b>{`${Math.floor((progress.done / progress.total) * 100)}%`}</b> : null}
          {busy ? (
            <button
              type="button"
              className="ar-dk-ic"
              aria-label={t("Stop translating")}
              title={t("Stop translating")}
              onClick={() => stopper.current?.abort()}
            >
              <X size={14} aria-hidden="true" />
            </button>
          ) : null}
        </span>
      ) : retry && canAi ? (
        <button type="button" className="ar-dk-pill" onClick={() => choose(retry, versions.get(retry) === false)}>
          {t("Try Again")}
        </button>
      ) : null}
      {shown.length || !progress ? (
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <button type="button" className={`ar-lang-btn${lang ? " on" : ""}`} aria-label={t("Transcript language")} disabled={!!busy}>
              <Globe size={14} aria-hidden="true" />
              <span lang={lang || undefined}>{lang ? endonym(lang) : label}</span>
              <ChevronDown size={12} className="ar-chev" aria-hidden="true" />
            </button>
          </PopoverTrigger>
          <PopoverContent className="ar-lang-pop" align="end">
            {shown.length ? <div className="ar-lang-list">{shown.map(select)}</div> : null}
            {rest ? (
              <button type="button" className="ar-lang-fill" onClick={() => choose(lang, true)}>
                <Sparkles size={13} aria-hidden="true" />
                <span>{t("Translate the rest")}</span>
              </button>
            ) : null}
            {canAi && !progress && available.length > 0 ? (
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
            {canInspect && shown.length > 0 ? <div className="ar-lang-source">{select("")}</div> : null}
          </PopoverContent>
        </Popover>
      ) : null}
      <AlertDialog
        open={!!ask}
        onOpenChange={(on) => {
          if (!on) setAsk(undefined);
        }}
        title={
          manuscripts
            ? t("Translate the edited transcript into {lang}?", { lang: ask ? endonym(ask.lang) : "" })
            : t("Translate the transcript into {lang}?", { lang: ask ? endonym(ask.lang) : "" })
        }
        description={
          manuscripts
            ? t("The edited transcript will be sent to this city’s AI.")
            : ask?.rest
              ? t("The lines not yet translated will be sent to this city’s AI.")
              : t("The transcript will be sent to this city’s AI.")
        }
        cancelLabel={t("Cancel")}
        actionLabel={t("Translate")}
        onAction={() => {
          const target = ask?.lang;
          setAsk(undefined);
          if (target) void runTranslate(target);
        }}
      />
    </div>
  );
}
