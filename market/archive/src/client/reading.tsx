import { isManuscript, type Manuscript, normalizeArticleLang } from "@pol/app-kit";
import { fmt, lang as uiLang } from "@pol/locale/words";
import { AlertDialog } from "@pol/ui-kit/alert-dialog";
import { Button } from "@pol/ui-kit/button";
import { Popover, PopoverContent, PopoverTrigger } from "@pol/ui-kit/popover";
import { Check, ChevronDown, Globe, Sparkles, X } from "lucide-react";
import { type ReactNode, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { readingEditions } from "../article-languages.ts";
import type { Archive, ArcTape, Block, TranslateProgress } from "../model.ts";
import { endonym, firstLang, legacyCityPair, TR_LANGS, transcriptLanguages } from "./lib/flip.ts";
import type { ArchiveFace, ArchiveProps, T } from "./store.ts";

export type TrPref = Pick<ArchiveProps, "usePref" | "useTranslateProgress"> & Pick<ArchiveFace, "setPref" | "articleLanguage">;

type ReadingMode = "sync" | "article";
interface Batch {
  readonly targets: readonly string[];
  readonly source?: string;
}

const languageNames = (codes: readonly string[]) => fmt.list(codes.map(endonym));

export function useReading(tp: ArcTape | undefined, face: TrPref, deck?: Block, city?: string, linked?: string | null) {
  const chosen = face.usePref((p) => p.tr);
  const translating: TranslateProgress | undefined = face.useTranslateProgress((map) => map.get(tp?.id ?? ""));
  const articleProgress = face.useTranslateProgress((map) => map.get(deck?.id ?? ""));
  const [picked, setPicked] = useState<{ readonly id: string; readonly mode: ReadingMode; readonly code: string }>();
  const work = deck?.kind === "article" || deck?.kind === "recap" ? deck : undefined;
  const request = work ? (linked === undefined ? face.articleLanguage?.() : linked) : undefined;
  const id = JSON.stringify([city, deck?.id ?? tp?.id, request]);
  const active = picked?.id === id ? picked : undefined;
  useLayoutEffect(() => {
    if (picked && picked.id !== id) setPicked(undefined);
  }, [id, picked]);
  const preferred = active?.code || chosen;
  const versions = useMemo(() => transcriptLanguages(tp), [tp]);
  const complete = useMemo(() => new Set([...versions].filter(([, full]) => full).map(([code]) => code)), [versions]);
  const editions = useMemo(() => (work ? readingEditions(work, city) : new Map<string, string>()), [work, city]);
  const manuscripts = useMemo(() => {
    const loaded = new Map<string, Manuscript>();
    for (const [language, key] of editions) {
      const art = work?.articles?.get(key);
      if (art && isManuscript(art)) loaded.set(language, art);
    }
    return loaded;
  }, [editions, work]);
  const original = [...editions].find(([, key]) => key === "")?.[0] ?? "";
  const requested =
    request === "" || ((request === "orig" || request === "original") && !editions.has(request))
      ? original
      : request && !editions.has(request)
        ? normalizeArticleLang(request)
        : request;
  const timed =
    active?.mode === "sync" && (!active.code || versions.has(active.code))
      ? active.code
      : firstLang(complete, preferred, uiLang()) || translating?.lang || "";
  const article = active?.mode === "article" ? active.code : (requested ?? editions.keys().next().value ?? "");
  const choose =
    (mode: ReadingMode) =>
    (code: string): void => {
      setPicked({ id, mode, code });
      if (mode === "sync" && code && code !== chosen) void face.setPref("tr", code).catch(() => undefined);
    };
  return {
    articleKey: editions.get(article) ?? article,
    sync: { lang: timed, onLang: choose("sync"), versions, progress: translating },
    article: { lang: article, onLang: choose("article"), editions, manuscripts, progress: articleProgress },
  };
}

interface LanguageProps {
  readonly w: Archive & { readonly editionRetries?: ReadonlyMap<string, readonly string[]> };
  readonly block?: Block;
  readonly lang: string;
  readonly onLang: (code: string) => void;
  readonly progress?: TranslateProgress | undefined;
  readonly translateTake?: ArchiveFace["translateTake"];
  readonly toast: ArchiveProps["toast"];
  readonly t: T;
}

type LanguageTarget =
  | { readonly tp: ArcTape; readonly versions?: ReadonlyMap<string, boolean>; readonly manuscripts?: never }
  | {
      readonly tp?: never;
      readonly block: Block;
      readonly versions?: never;
      readonly manuscripts: NonNullable<Block["articles"]>;
      readonly editions?: ReadonlyMap<string, string>;
    };

export function TranslateBar(props: LanguageProps & LanguageTarget): ReactNode {
  const { w, tp, block } = props;
  return <LanguageMenu key={JSON.stringify([w.here?.id, w.me, tp?.id, block?.id])} {...props} />;
}

function LanguageMenu(props: LanguageProps & LanguageTarget): ReactNode {
  const { w, tp, block, lang, onLang, translateTake, toast, t, manuscripts } = props;
  const noticeId = useId();
  const [open, setOpen] = useState(false);
  const [selection, setSelection] = useState<readonly string[]>([]);
  const [ask, setAsk] = useState<Batch>();
  const [failed, setFailed] = useState<Batch>();
  const [busy, setBusy] = useState<TranslateProgress & { position: number; count: number }>();
  const stopper = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => stopper.current?.abort(), []);
  const versions = useMemo(() => props.versions ?? transcriptLanguages(tp), [props.versions, tp]);
  const editions = manuscripts ? props.editions : undefined;
  const existing = editions ?? manuscripts ?? versions;
  const progress = busy ?? props.progress;
  const published = !block || (block.state === "open" && !block.private && !block.waiting && block.may.see);
  const canAi =
    published &&
    !w.closed &&
    w.me !== "" &&
    w.here?.member === true &&
    w.ai === w.here.id &&
    !!translateTake &&
    (manuscripts ? !block.archived && manuscripts.has(lang) : tp.segs.length > 0 && !tp.reel);
  const hasComplete = useMemo(() => [...versions.values()].includes(true), [versions]);
  const canInspect = manuscripts
    ? manuscripts.has("") && (block.may.creditArticle?.includes("") || block.by === w.me || block.may.flip)
    : !hasComplete || tp.by === w.me || block?.may.flip;
  const awaitingOriginal = manuscripts && !block.articles?.has("") && legacyCityPair(block, w.here?.id);
  const needsTranslation = (code: string): boolean =>
    manuscripts
      ? !manuscripts.has(code) && !block.articleCredits?.has(code) && !(code === "en" && awaitingOriginal)
      : versions.get(code) !== true;
  const needed = useRef(needsTranslation);
  useLayoutEffect(() => {
    needed.current = needsTranslation;
    if (!canAi) stopper.current?.abort();
  });
  const unfinished = failed?.targets.some(needsTranslation);
  const missing = tp && tp.by === w.me ? w.editionRetries?.get(tp.id)?.find(needsTranslation) : undefined;
  const retry = unfinished ? failed : missing ? { targets: [missing] } : undefined;
  const confirm = ask?.targets.filter(needsTranslation) ?? [];
  const available = TR_LANGS.filter((code) => !existing.has(code) && needsTranslation(code));
  const selected = selection.filter((code) => available.includes(code));
  const shown = [...existing.keys()].filter((code) => code || (editions && (lang || editions.size > 1)));

  const label = manuscripts ? (block?.kind === "article" ? t("Article") : t("Recap")) : t("Transcript");
  const notice = manuscripts
    ? block.kind === "article"
      ? t("The article will be sent to this city’s AI.")
      : t("The recap will be sent to this city’s AI.")
    : t("The transcript will be sent to this city’s AI.");

  const changeOpen = (next: boolean) => {
    setOpen(next);
    if (!next) setSelection([]);
  };

  const runTranslate = async (batch: Batch): Promise<void> => {
    if (!canAi || !translateTake || progress || stopper.current) return;
    const targets = batch.targets.filter(needsTranslation);
    if (!targets.length) return;
    const stop = new AbortController();
    stopper.current = stop;
    changeOpen(false);
    const errors: string[] = [];
    const completed: string[] = [];
    let problem = t("Couldn’t generate. Try again.");
    try {
      for (const [index, target] of targets.entries()) {
        if (stop.signal.aborted) break;
        if (!needed.current(target)) continue;
        const update = (done: number, total: number) => setBusy({ lang: target, done, total, position: index + 1, count: targets.length });
        update(0, tp?.segs.length ?? 0);
        try {
          const res = manuscripts
            ? await translateTake(block.id, target, update, stop.signal, "article", batch.source)
            : await translateTake(tp.id, target, update, stop.signal);
          if (stop.signal.aborted) break;
          if (res.done < res.total) errors.push(target);
          else if (res.total > 0) completed.push(target);
        } catch (err) {
          if (stop.signal.aborted) break;
          errors.push(target);
          problem = err instanceof Error ? err.message : String(err);
        }
      }
      const retryTargets =
        failed?.source === batch.source
          ? (failed?.targets.filter((code) => !completed.includes(code) && !errors.includes(code)) ?? [])
          : [];
      if (errors.length || failed?.source === batch.source) {
        const pending = [...retryTargets, ...errors];
        setFailed(pending.length ? { ...batch, targets: pending } : undefined);
      }
      if (stop.signal.aborted) {
        toast(manuscripts ? t("Translation stopped.") : t("Translation stopped. The lines translated so far are kept."));
        return;
      }
      if (completed[0]) onLang(completed[0]);
      if (errors.length) {
        if (errors.length > 1) problem = t("Couldn’t generate. Try again.");
        toast(targets.length === 1 ? problem : `${languageNames(errors)} · ${problem}`, true);
      } else if (completed.length) {
        toast(t("Translated into {lang}.", { lang: languageNames(completed) }));
      }
    } finally {
      stopper.current = null;
      setBusy(undefined);
    }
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
        changeOpen(false);
      }}
    >
      <span>{code ? endonym(code) : editions ? t("Original") : label}</span>
      {lang === code ? <Check size={13} aria-hidden="true" /> : null}
    </button>
  );

  return (
    <div className="ar-langs">
      {progress ? (
        <span className="ar-lang-busy" role="status">
          <span>{t("Translating…")}</span>
          {busy && busy.count > 1 ? <span>{`${busy.position}/${busy.count}`}</span> : null}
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
        <button type="button" className="ar-dk-pill" onClick={() => setAsk(retry)}>
          {t("Try Again")}
        </button>
      ) : null}
      {!busy && (shown.length || !progress) ? (
        <Popover open={open} onOpenChange={changeOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              className={`ar-lang-btn${lang ? " on" : ""}`}
              aria-label={manuscripts ? t("Reading language") : t("Transcript language")}
            >
              <Globe size={14} aria-hidden="true" />
              <span lang={lang || undefined}>{lang ? endonym(lang) : editions ? t("Original") : label}</span>
              <ChevronDown size={12} className="ar-chev" aria-hidden="true" />
            </button>
          </PopoverTrigger>
          <PopoverContent className="ar-lang-pop" align="end">
            {shown.length ? <div className="ar-lang-list">{shown.map(select)}</div> : null}
            {canAi && !progress && available.length > 0 ? (
              <div className="ar-lang-ai">
                <div className="ar-lang-ai-h">
                  <Sparkles size={12} aria-hidden="true" />
                  <span>{t("Translate into")}</span>
                  {selected.length ? <strong aria-live="polite">{selected.length}</strong> : null}
                </div>
                <div className="ar-lang-grid">
                  {available.map((code) => (
                    <button
                      key={code}
                      type="button"
                      lang={code}
                      className="ar-lang-chip"
                      aria-pressed={selected.includes(code)}
                      onClick={() => setSelection(selected.includes(code) ? selected.filter((item) => item !== code) : [...selected, code])}
                    >
                      <Check size={13} aria-hidden="true" />
                      {endonym(code)}
                    </button>
                  ))}
                </div>
                <div className="ar-lang-actions">
                  <span id={noticeId}>{notice}</span>
                  <Button
                    variant="primary"
                    disabled={!selected.length}
                    aria-describedby={noticeId}
                    onClick={() => void runTranslate({ targets: selected, ...(manuscripts ? { source: lang } : {}) })}
                  >
                    {t("Translate")}
                  </Button>
                </div>
              </div>
            ) : null}
            {!editions && canInspect && shown.length > 0 ? <div className="ar-lang-source">{select("")}</div> : null}
          </PopoverContent>
        </Popover>
      ) : null}
      <AlertDialog
        open={!!ask && canAi && !progress && confirm.length > 0}
        onOpenChange={(on) => {
          if (!on) setAsk(undefined);
        }}
        title={
          manuscripts
            ? block?.kind === "article"
              ? t("Translate the article into {lang}?", { lang: languageNames(confirm) })
              : t("Translate the recap into {lang}?", { lang: languageNames(confirm) })
            : t("Translate the transcript into {lang}?", { lang: languageNames(confirm) })
        }
        description={notice}
        cancelLabel={t("Cancel")}
        actionLabel={t("Translate")}
        onAction={() => {
          setAsk(undefined);
          if (ask) void runTranslate(ask);
        }}
      />
    </div>
  );
}
