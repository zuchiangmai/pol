import { ARCHIVE_TEXT_LIMIT, compileManuscript, isArchiveText, isCitySelfCredit } from "@pol/app-kit";
import { lang } from "@pol/locale/words";
import { fmt } from "@pol/ui/helpers";
import { Button } from "@pol/ui-kit/button";
import { Chevron } from "@pol/ui-kit/chevron";
import { Menu, type MenuItem } from "@pol/ui-kit/menu";
import { SectionSkeleton } from "@pol/ui-kit/page-state";
import { Textarea } from "@pol/ui-kit/textarea";
import { Unsent } from "@pol/ui-kit/unsent";
import { Check, Ellipsis, FileText, Layers, Maximize2, Minimize2, Pencil, Play, Sparkles } from "lucide-react";
import { Fragment, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { readingEditions } from "../article-languages.ts";
import { type Catalog, catalogEntry } from "../catalog.ts";
import { isSlidesFileBlock } from "../event-materials.ts";
import type { Archive, ArcMarkTo, ArcTape, Block, Chan } from "../model.ts";
import { EDITION_WAIT_MS } from "../model.ts";
import { visibleSources } from "../sources.ts";
import { AttachSlidesSheet } from "./attach-slides.tsx";
import { ArticleRead, DeckRead } from "./deck.tsx";
import { PostNoteView, RichLinkView } from "./embed.tsx";
import { type articlePreview, KindIcon, kindName, nameOf } from "./home.tsx";
import type { Deck } from "./lib/deck.ts";
import { mdLabel, wall } from "./lib/ev.ts";
import { endonym, formatDeckTranscriptText, manuscriptLang, trLines } from "./lib/flip.ts";
import { hostOf, linkParts } from "./lib/link.ts";
import { nearWatch } from "./lib/near.ts";
import type { OpeningPage } from "./lib/opening-pages.ts";
import type { PublicArticle } from "./lib/public-article.ts";
import { blockCodesOf, blockHrefOf, chanCodesOf, chanHref, personHrefOf, useEventMaterials } from "./lib/routes.ts";
import {
  audioFormatLabel,
  audioPartFileName,
  bars,
  clock,
  formatTranscriptText,
  speaker,
  transcriptFileName,
  usePlayableAudioUrl,
  useRecordingFiles,
  useRecordingPosition,
} from "./lib/tape.ts";
import { wallOf } from "./lib/wall.ts";
import { openInZuPost, useZuPostExtension } from "./lib/zupost.ts";
import { LiveReportView } from "./live-report.tsx";
import { EditionNotice, editionNoticeKey, ManuscriptText, OpeningArticle } from "./manuscript.tsx";
import { ago, Editable, Kv, Mine, PersonMark, Pic, Say } from "./parts.tsx";
import { TranslateBar, useReading } from "./reading.tsx";
import { docLabel, videoLabel } from "./sections.tsx";
import { MaterialCredits } from "./sharer.tsx";
import type { Ask } from "./sheets.tsx";
import type { ArchiveFace, ArchiveProps, Names, T } from "./store.ts";
import { TakeText } from "./take-text.tsx";

export const visOf = (c: Chan): string => (c.kind === "channel" ? c.status : c.kind);
export type MinutesOk = (chanId: string) => boolean;

export const seqOf = (w: Archive, c: Chan | undefined): readonly string[] => (c ? wallOf(w, c).map((x) => x.b.id) : []);

export function Pager({
  at,
  total,
  step,
  t,
}: {
  readonly at: number;
  readonly total: number;
  readonly step: (d: number) => void;
  readonly t: T;
}): ReactNode {
  if (at < 0 || total < 2) return null;
  return (
    <span className="ar-pager">
      <button
        type="button"
        className="pv"
        aria-label={t("Previous Item", { $ctx: "Button: previous item in the channel" })}
        disabled={at === 0}
        onClick={() => step(-1)}
      >
        <Chevron />
      </button>
      <span className="ar-pager-n">{`${fmt.number(at + 1)} / ${fmt.number(total)}`}</span>
      <button
        type="button"
        className="nx"
        aria-label={t("Next Item", { $ctx: "Button: next item in the channel" })}
        disabled={at === total - 1}
        onClick={() => step(1)}
      >
        <Chevron />
      </button>
    </span>
  );
}

function eventsOf(w: Archive, b: Block): Chan[] {
  const origin = b.event !== undefined ? w.chans.get(b.event) : undefined;
  const first = origin?.kind === "event" ? [origin] : [];
  const later = b.in.map((x) => w.chans.get(x.chan)).filter((c): c is Chan => !!c && c.kind === "event" && c.id !== origin?.id);
  return [...first, ...later];
}

const topicsOf = (w: Archive, b: Block): Chan[] => b.in.map((x) => w.chans.get(x.chan)).filter((c): c is Chan => !!c && c.kind !== "event");

function ItemSummary({
  catalog,
  title,
  t,
  search,
  save,
}: {
  readonly catalog: Catalog;
  readonly title: string;
  readonly t: T;
  readonly search: (term: string) => void;
  readonly save: ((tags: string[]) => Promise<void>) | undefined;
}) {
  const [picked, setPicked] = useState<string>();
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const entry = catalogEntry(catalog, picked ?? lang());
  const tags = catalog.keywords ?? entry?.keywords ?? [];
  if (!entry && !tags.length && !save) return null;
  const submit = async () => {
    if (!save || busy || draft === null) return;
    const unique = new Map<string, string>();
    for (const line of draft.split("\n")) {
      const tag = line.trim();
      if (tag && !unique.has(tag.toLowerCase())) unique.set(tag.toLowerCase(), tag);
    }
    const next = [...unique.values()];
    if (next.length > 8 || next.some((tag) => tag.length > 60)) {
      setError(t("Use up to 8 tags, each 60 characters or fewer."));
      return;
    }
    setBusy(true);
    try {
      await save(next);
      setDraft(null);
    } catch (e) {
      setError(said(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="ar-catalog">
      {entry ? (
        <>
          <div className="ar-catalog-head">
            <h3>{t("AI Summary")}</h3>
            {catalog.entries.length > 1 ? (
              <select value={entry.lang} aria-label={t("Summary Language")} onChange={(e) => setPicked(e.target.value)}>
                {catalog.entries.map((x) => (
                  <option key={x.lang} value={x.lang}>
                    {endonym(x.lang)}
                  </option>
                ))}
              </select>
            ) : null}
          </div>
          <div lang={entry.lang} dir="auto">
            {catalog.title === title && entry.title !== title ? <strong>{entry.title}</strong> : null}
            <p>{entry.summary}</p>
          </div>
        </>
      ) : null}
      {save && draft !== null ? (
        <div className="ar-catalog-edit">
          <Textarea
            label={t("One tag per line")}
            error={error}
            disabled={busy}
            rows={4}
            value={draft}
            onChange={(e) => {
              setError("");
              setDraft(e.target.value);
            }}
          />
          <div className="ar-sheet-acts">
            <Button variant="primary" disabled={busy} onClick={() => void submit()}>
              {t("Save")}
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => setDraft(null)}>
              {t("Cancel")}
            </Button>
          </div>
        </div>
      ) : (
        <div className="ar-catalog-tags">
          {tags.length ? (
            <ul lang={catalog.keywords ? undefined : entry?.lang} dir="auto">
              {tags.map((term) => (
                <li key={term}>
                  <button type="button" onClick={() => search(term)}>
                    {term}
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          {save ? (
            <Button
              className="ar-sharer-e"
              variant="ghost"
              aria-label={t("Edit Tags")}
              onClick={() => {
                setError("");
                setDraft(tags.join("\n"));
              }}
            >
              <Pencil aria-hidden="true" />
              {tags.length ? null : t("Add Tags")}
            </Button>
          ) : null}
        </div>
      )}
    </section>
  );
}

interface BlockProps {
  readonly slug?: string;
  readonly preview?: ReturnType<typeof articlePreview>;
  readonly showEdition?: (edition: { id: string; key: string }) => void;
  readonly w: Archive;
  readonly id: string;
  readonly inChan: string;
  readonly layered: boolean;
  readonly names: Names;
  readonly back: () => void;
  readonly ask: Ask;
  readonly minutesOk?: MinutesOk;
  readonly closed: boolean;
  readonly face: Pick<
    ArchiveFace,
    | "edit"
    | "comment"
    | "mark"
    | "fillCard"
    | "loadTapes"
    | "loadEdition"
    | "readPublicArticle"
    | "onReconnect"
    | "loadReports"
    | "loadLinkCaches"
    | "keys"
    | "missing"
    | "openDeck"
    | "openings"
    | "fileUrl"
    | "saveFlips"
    | "translateTake"
    | "transcribeTake"
    | "compareTranscript"
    | "importTranscript"
    | "design"
    | "saveText"
    | "saveRecording"
    | "online"
    | "replace"
    | "setPref"
    | "setCredits"
    | "articleLanguage"
  > &
    Partial<Pick<ArchiveFace, "addDeck" | "createReplay" | "composeArticle" | "readBytes">> &
    Pick<ArchiveProps, "go" | "useLink" | "usePanelInfo" | "useStore" | "actions" | "usePref" | "useTranslateProgress">;
  readonly toast: ArchiveProps["toast"];
  readonly useFile: ArchiveProps["useFile"];
  readonly t: T;
}

const said = (x: unknown): string => (x instanceof Error ? x.message : String(x));

function PublicationView({
  onReconnect,
  b,
  heading,
  w,
  save,
  t,
  useFile,
}: {
  b: Block;
  heading: ReactNode;
  w: Archive;
  onReconnect: ArchiveFace["onReconnect"];
  save: ((text: string) => Promise<boolean | string>) | undefined;
  t: T;
  useFile: ArchiveProps["useFile"];
}) {
  const article = useMemo(() => compileManuscript(b.body, { forPublication: true }), [b.body]);
  const [draft, setDraft] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const lead = b.publication?.lead;
  if (save && draft !== undefined) {
    const commit = async () => {
      setSaving(true);
      const result = await save(draft);
      setSaving(false);
      if (result === true) setDraft(undefined);
      else setError(typeof result === "string" ? result : t("Couldn’t save."));
    };
    return (
      <div className="ar-text big ar-publication">
        <textarea
          aria-label={t("Write something")}
          value={draft}
          maxLength={ARCHIVE_TEXT_LIMIT}
          onChange={(e) => setDraft(e.target.value)}
          disabled={saving}
        />
        {error ? <p role="alert">{error}</p> : null}
        <div className="ar-btns">
          <button type="button" className="btn" disabled={saving} onClick={() => setDraft(undefined)}>
            {t("Cancel")}
          </button>
          <button type="button" className="btn" disabled={saving} onClick={() => void commit()}>
            {t("Save")}
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className="ar-text big ar-publication">
      {save ? (
        <button
          type="button"
          className="btn"
          onClick={() => {
            setError("");
            setDraft(b.body);
          }}
        >
          {t("Edit")}
        </button>
      ) : null}
      {article ? (
        <ManuscriptText
          article={{ ...article, ...(lead ? { lead } : {}) }}
          deck={b}
          blocks={w.blocks}
          heading={heading}
          useFile={useFile}
          onReconnect={onReconnect}
          lang=""
          d={null}
          Slide={Slide}
          pageName={() => ""}
          t={t}
        />
      ) : (
        <>
          {heading}
          {lead ? <p>{lead}</p> : null}
          <div className="ar-publication-source">{b.body}</div>
        </>
      )}
    </div>
  );
}

function reportMinuteSourcesOf(w: Archive, chanId: string, current: Block): string[] {
  const out = [current.id];
  const chan = w.chans.get(chanId);
  if (chan?.kind !== "event") return out;
  for (const conn of chan.list) {
    if (!conn.block || conn.block === current.id) continue;
    const sibling = w.blocks.get(conn.block);
    if (!sibling?.may.see || sibling.private || sibling.state !== "open") continue;
    if (sibling.kind === "audio" || sibling.kind === "report") out.push(sibling.id);
  }
  return out;
}

function openingEditionKey(b: Block, city: string | undefined, request: string | null, lang: string): string | undefined {
  const editions = readingEditions(b, city);
  if (request !== "orig" && editions.has(lang)) return editions.get(lang);
  if ((!request || request === "orig") && [...editions.values()].includes("")) return "";
  return undefined;
}

function usePublicArticle(
  slug: string | undefined,
  language: string | null,
  b: Block | undefined,
  city: string | undefined,
  face: BlockProps["face"],
) {
  const { readPublicArticle: read, online, onReconnect } = face;
  const target = b ? undefined : slug;
  const [result, setResult] = useState<{ language: string | null; value: PublicArticle | "missing" | "failed" }>();
  const retry = useCallback(() => setResult(undefined), []);
  const value = result?.language === language ? result.value : undefined;
  useEffect(() => {
    if (!target || !read || value) return;
    if (!online()) {
      setResult({ language, value: "failed" });
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
      setResult({ language, value: "failed" });
    }, EDITION_WAIT_MS);
    void read(target, language, controller.signal).then(
      (article) => {
        clearTimeout(timer);
        if (!controller.signal.aborted) setResult({ language, value: article ?? "missing" });
      },
      () => {
        clearTimeout(timer);
        if (!controller.signal.aborted) setResult({ language, value: "failed" });
      },
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [target, read, language, value, online]);
  useEffect(() => {
    if (target && value === "failed") return onReconnect?.(retry);
  }, [target, value, onReconnect, retry]);
  const eligible =
    b &&
    (b.kind === "article" || b.kind === "recap") &&
    b.may.see &&
    b.state === "open" &&
    !b.private &&
    !b.archived &&
    !b.waiting &&
    !b.pending &&
    !b.missingEvent &&
    typeof value === "object";
  const key = eligible ? openingEditionKey(b, city, language, value.lang) : undefined;
  const handoff = eligible && (key === undefined || !b.articles?.has(key));
  useEffect(() => {
    if (b && result && !handoff) setResult(undefined);
  }, [b, result, handoff]);
  return { value: b && !handoff ? undefined : value, key, loading: Boolean(target && read && !value), retry };
}

export function BlockPage({
  slug,
  w,
  id,
  inChan,
  layered,
  preview,
  showEdition,
  names,
  back,
  ask,
  minutesOk,
  closed,
  face,
  toast,
  useFile,
  t,
}: BlockProps): ReactNode {
  const b = w.blocks.get(id);
  const hasZuPost = useZuPostExtension();
  const [edition, setEdition] = useState<{ readonly draftId: string; readonly articleLang: string }>();
  const chanCodes = useMemo(() => chanCodesOf(w), [w]);
  const blockCodes = useMemo(() => blockCodesOf(w), [w]);
  const materials = useEventMaterials(w, face, chanCodes);
  const articleLanguage = face.usePanelInfo(({ search }) => new URLSearchParams(search).get("article"));
  const opening = usePublicArticle(w.read ? slug : undefined, articleLanguage, b, w.here?.id, face);
  const publicArticle = typeof opening.value === "object" ? opening.value : undefined;
  const momentMs = face.usePanelInfo(({ search }) => {
    const at = new URLSearchParams(search).get("t")?.trim();
    const ms = Math.round(Number(at) * 1000);
    return at && Number.isSafeInteger(ms) && ms >= 0 ? ms : undefined;
  });
  const unsaidText = face.useStore((s) => s.unsaid[id] ?? "");
  const ctx = inChan ? w.chans.get(inChan) : undefined;
  const seq = seqOf(w, ctx);
  const at = seq.indexOf(id);
  const step = (d: number): void => {
    const n = seq[at + d];
    if (at >= 0 && n && ctx) face.replace(blockHrefOf(w, n, ctx.id, chanCodes, blockCodes));
  };
  const stepRef = useRef(step);
  stepRef.current = step;
  useEffect(
    () =>
      face.keys((e) => {
        if ((e.key !== "ArrowLeft" && e.key !== "ArrowRight") || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey)
          return;
        const target = e.target instanceof Element ? e.target : null;
        if (target?.closest("input, textarea, select, [contenteditable], [role=slider], [role=menu], audio, video, .ui-sheet")) return;
        e.preventDefault();
        stepRef.current(e.key === "ArrowLeft" ? -1 : 1);
      }),
    [face],
  );
  const fillId = b && b.kind === "link" && b.by === w.me && b.state !== "drop" && b.may.see && !closed ? b.id : "";
  useRecordingFiles(w, b, face.loadTapes);
  const reportId = b && b.kind === "report" && b.report && b.state !== "drop" && b.may.see ? b.report : "";
  const cacheCid = b && b.kind === "link" && b.linkCache?.file && b.state !== "drop" && b.may.see ? b.linkCache.file : "";
  useEffect(() => {
    if (fillId) void face.fillCard(fillId);
    if (reportId) void face.loadReports?.([reportId]).catch(() => undefined);
    if (cacheCid) void face.loadLinkCaches?.([cacheCid]);
  }, [fillId, reportId, cacheCid, face]);
  if (publicArticle) {
    return (
      <EditionNotice
        revision={b ? editionNoticeKey(w, b, opening.key) : ""}
        blockId={id}
        language={opening.key}
        load={face.loadEdition}
        onReconnect={face.onReconnect}
        alternatives={false}
        t={t}
      >
        <OpeningArticle value={publicArticle} blocks={w.blocks} useFile={useFile} onReconnect={face.onReconnect} t={t} />
      </EditionNotice>
    );
  }
  if (!b) {
    if (opening.value === "failed") {
      return (
        <div className="ar-ms-wait" role="status">
          <b>{t("Couldn’t load this edition.")}</b>
          <button type="button" className="ar-dk-pill" onClick={opening.retry}>
            {t("Try Again")}
          </button>
        </div>
      );
    }
    if (!w.read || w.syncing || opening.loading) return <SectionSkeleton variant="reader" label={t("Loading…")} />;
    return <p className="ar-none">{t("Item not found")}</p>;
  }
  if (b.state === "drop") return <p className="ar-none">{t("This item was deleted.")}</p>;
  if (!b.may.see) return <p className="ar-none">{t("Item not found")}</p>;
  const author = b.by === w.me;
  const mine = author && !closed;
  const named = b.may.name === true && !closed;
  const talk = w.comments.get(b.id) || [];
  const sources = visibleSources(w, b);
  const save =
    (key: string) =>
    async (v: string): Promise<boolean | string> => {
      if (key === "body" && v.length > ARCHIVE_TEXT_LIMIT) return t("This text is too long. Shorten it and try again.");
      try {
        await face.edit("b", b.id, key, v);
        return true;
      } catch (x) {
        return said(x);
      }
    };
  const say = async (text: string): Promise<boolean | string> => {
    if (!text) return t("Write something first.");
    try {
      await face.comment(b.id, text);
      return true;
    } catch (x) {
      return said(x);
    }
  };
  const editable = !closed && b.kind !== "post" && (b.may.share || b.may.addCreator);
  const creator = <MaterialCredits key={b.id} w={w} b={b} value={b} names={names} t={t} save={editable ? face.setCredits : undefined} />;
  const lp = b.kind === "link" ? linkParts(b) : null;
  const home = ctx ?? b.in.map((x) => w.chans.get(x.chan)).find((c): c is Chan => !!c);
  const blockTitle = lp ? lp.main : nameOf(b, home, t, preview);
  const about = preview && !b.bodyEdited && b.articleCredits?.size ? preview.lead : b.body;
  const editableValue = lp ? lp.main : (b.kind === "recap" || b.kind === "article") && !b.titleEdited ? blockTitle : b.title;
  const heading = named ? (
    <Editable
      as="h2"
      className="ar-btitle"
      data-edit="title"
      value={editableValue}
      onSave={save("title")}
      ph={t("Title")}
      max={120}
      t={t}
    />
  ) : (
    <h2 className="ar-btitle">{lp ? lp.main : b.catalog || b.publication ? b.title : blockTitle}</h2>
  );
  const content =
    b.kind === "image" ? (
      <Pic
        useFile={useFile}
        b={b}
        alt={b.title}
        save={{ label: t("Download"), title: b.title }}
        fallback={<KindIcon k="image" className="ar-ic ar-bnone" />}
      />
    ) : b.kind === "link" && lp ? (
      <RichLinkView key={b.id} b={b} online={face.online()} useFile={useFile} t={t} />
    ) : b.kind === "post" ? (
      <PostNoteView key={b.id} b={b} online={face.online()} w={w} useFile={useFile} t={t} />
    ) : b.kind === "audio" ? (
      <Player
        momentMs={momentMs}
        inChan={inChan}
        closed={closed}
        b={b}
        w={w}
        title={blockTitle}
        face={face}
        toast={toast}
        useFile={useFile}
        t={t}
      />
    ) : b.kind === "deck" ? (
      <DeckRead
        momentMs={momentMs}
        inChan={inChan}
        b={b}
        w={w}
        names={names}
        closed={closed}
        title={blockTitle}
        face={face}
        toast={toast}
        useFile={useFile}
        Slide={Slide}
        t={t}
      />
    ) : b.kind === "recap" || b.kind === "article" ? (
      <ArticleRead
        key={JSON.stringify([w.here?.id, w.me, b.id])}
        linkedLanguage={articleLanguage}
        showEdition={showEdition}
        onEditionChange={setEdition}
        inChan={inChan}
        b={b}
        w={w}
        names={names}
        closed={closed}
        title={blockTitle}
        face={face}
        toast={toast}
        useFile={useFile}
        Slide={Slide}
        t={t}
      />
    ) : b.kind === "report" ? (
      <LiveReportView b={b} w={w} inChan={inChan ?? ""} names={names} t={t} />
    ) : b.kind === "video" ? (
      <VideoRead b={b} face={face} useFile={useFile} t={t} />
    ) : b.kind === "file" ? (
      <FileRead
        key={b.files?.[0]?.file ?? b.id}
        w={w}
        inChan={inChan}
        closed={closed}
        b={b}
        face={face}
        toast={toast}
        useFile={useFile}
        t={t}
      />
    ) : b.publication ? (
      <PublicationView
        onReconnect={face.onReconnect}
        key={b.id}
        b={b}
        heading={heading}
        w={w}
        save={mine ? save("body") : undefined}
        t={t}
        useFile={useFile}
      />
    ) : mine ? (
      <Editable
        as="div"
        className="ar-text big"
        data-edit="body"
        value={b.body}
        onSave={save("body")}
        ph={t("Write something")}
        preserveWhitespace
        multi
        t={t}
      />
    ) : (
      <div className="ar-text big">{b.body}</div>
    );
  const reportMinutesIn = b.kind === "report" ? (b.in.find((x) => w.chans.get(x.chan)?.kind === "event") || b.in[0])?.chan : undefined;
  const now: ArcMarkTo = b.private ? "mine" : b.state === "hide" ? "hide" : "open";
  const markItem = (what: ArcMarkTo, label: string): MenuItem => ({
    label,
    icon: <Tick on={what === now} t={t} />,
    onSelect: () => {
      if (what !== now) face.mark(b.id, what).catch((x: unknown) => toast(said(x), true));
    },
  });
  const marks: MenuItem[] = [];
  if (b.may.open) {
    if (!b.private || mine) marks.push(markItem("open", t("Public")));
    if (!b.private && b.may.hide) marks.push(markItem("hide", t("Hidden", { $ctx: "visibility menu option" })));
    if (b.may.mine && (isArchiveText(b.kind) || ["link", "image", "video", "file", "deck", "recap", "article"].includes(b.kind)))
      marks.push(markItem("mine", t("Private")));
    if (b.may.drop)
      marks.push({
        label: t("Delete…"),
        icon: <Tick on={false} t={t} />,
        danger: true,
        onSelect: () => ask({ kind: "drop", id: b.id, after: back }),
      });
  }
  const events = eventsOf(w, b);
  const topics = topicsOf(w, b);
  return (
    <div className={`ar-bpage k-${isArchiveText(b.kind) ? "text" : b.kind}`}>
      <div className="ar-bview">{content}</div>
      <aside className="ar-bside">
        {!layered && seq.length > 1 ? (
          <nav className="ar-up ar-bnav">
            <Pager at={at} total={seq.length} step={step} t={t} />
          </nav>
        ) : null}
        {b.kind === "transcript" || b.kind === "questions" ? <p className="ar-who">{kindName(b.kind, t)}</p> : null}
        {b.incomplete ? (
          <p className="ar-about" role="status">
            {t("Only part of this text is available.")}
          </p>
        ) : null}
        {b.publication ? null : heading}
        {b.catalog ? (
          <ItemSummary
            key={b.id}
            catalog={b.catalog}
            save={mine ? (tags) => face.edit("b", b.id, "keywords", tags) : undefined}
            title={b.title}
            t={t}
            search={(term) => {
              face.actions.setQuery(term);
              face.go("/archive");
            }}
          />
        ) : null}
        {isArchiveText(b.kind) ||
        b.kind === "audio" ||
        b.kind === "post" ||
        (b.kind === "link" && b.linkCache !== undefined) ? null : mine ? (
          <Editable
            as="p"
            className="ar-about"
            data-edit="body"
            value={b.body}
            onSave={save("body")}
            ph={t("Add a description")}
            max={1000}
            multi
            t={t}
          />
        ) : about ? (
          <p className="ar-about">{about}</p>
        ) : null}
        {b.private ? (
          <p className="ar-who">
            <Mine t={t} />
            {author ? t("Only you and coordinators can see this.") : t("Only the author and coordinators can see this.")}
          </p>
        ) : null}
        {b.waiting ? (
          <div className="ar-wait">
            <p className="ar-who">
              {author
                ? t("Awaiting approval: everyone can see it once a host or coordinator approves it.")
                : t("Awaiting approval: sent in by a non-resident. Everyone can see it once it’s approved.")}
            </p>
            {!author && b.may.open && !closed ? (
              <div className="ar-btns">
                <button type="button" className="btn" onClick={() => face.mark(b.id, "open").catch((x: unknown) => toast(said(x), true))}>
                  {t("Approve")}
                </button>
                {b.may.hide ? (
                  <button type="button" className="btn" onClick={() => face.mark(b.id, "hide").catch((x: unknown) => toast(said(x), true))}>
                    {t("Decline")}
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
        {closed ? (
          author || w.here?.member ? (
            <p className="ar-none-s ar-shut">{t("This city has closed. You can no longer add or change anything here.")}</p>
          ) : null
        ) : (
          <div className="ar-btns">
            {/* biome-ignore lint/a11y/useButtonType: V0.2's markup, kept: no form around it, so a button with no type does nothing more */}
            <button className="btn" onClick={() => ask({ kind: "addTo", ids: [b.id] })}>
              {t("Add To…", { $ctx: "Button: add this item to other events or collections" })}
            </button>
            {(b.kind === "recap" || b.kind === "article" || isArchiveText(b.kind) || b.kind === "report") && hasZuPost ? (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  const targetDraftId = b.ref;
                  openInZuPost({
                    ...(events[0] ? { eventId: events[0].ref } : {}),
                    draftId: targetDraftId,
                    ...(edition?.draftId === targetDraftId ? { articleLang: edition.articleLang } : {}),
                  });
                }}
              >
                {t("Open in ZuPost")}
              </button>
            ) : null}
            {b.kind === "report" && reportMinutesIn && minutesOk?.(reportMinutesIn) ? (
              <button
                type="button"
                className="btn"
                onClick={() => ask({ kind: "minutes", chan: reportMinutesIn, ids: reportMinuteSourcesOf(w, reportMinutesIn, b) })}
              >
                {t("Write a Summary")}
              </button>
            ) : null}
            {marks.length ? (
              <Menu
                trigger={
                  <button type="button" className="btn ar-bmore" aria-label={t("More")}>
                    <Ellipsis />
                  </button>
                }
                items={marks}
              />
            ) : null}
          </div>
        )}
        <Kv
          rows={[
            b.reel?.spaceName ? [t("Space", { $ctx: "Detail label: venue space name" }), b.reel.spaceName] : null,
            b.reel?.state === "recording" ? [t("Status", { $ctx: "Detail label: recording state" }), t("Recording live")] : null,
            editable || (b.kind !== "recap" && (b.creator || b.creditText || b.agent || b.contributor || b.translator))
              ? [t("Creator"), creator]
              : null,
            events.length
              ? [
                  t("Events", { $ctx: "Channel type tag" }),
                  <span key="ev" className="ar-evs">
                    {events.map((c, i) => (
                      <Fragment key={c.id}>
                        {i ? t(", ", { $ctx: "Separator between several names in a list" }) : ""}
                        <a {...materials.link(c)}>{c.title || t("No name")}</a>
                        {c.ev ? ` · ${mdLabel(wall(c.ev.start, c.ev.tz))}` : ""}
                      </Fragment>
                    ))}
                  </span>,
                ]
              : null,
            [
              t("Added on"),
              <>
                {ago(b.addedAt ?? b.at)}
                <Unsent pending={!!b.pending} />
              </>,
            ],
            b.sharer &&
            (!("by" in b.sharer) || b.sharer.by !== b.by) &&
            !(
              w.here &&
              isCitySelfCredit("by" in b.sharer ? { did: b.sharer.by } : { name: b.sharer.who }, {
                did: w.here.id,
                label: w.here.name,
                ...(w.seatDids ? { seatDids: w.seatDids } : {}),
              })
            )
              ? [
                  t("Shared by"),
                  "by" in b.sharer ? (
                    <a key="shared" href={personHrefOf(w, names, b.sharer.by)}>
                      {names.of(b.sharer.by)}
                    </a>
                  ) : b.sharer.url ? (
                    <a key="shared" href={b.sharer.url} rel="noopener noreferrer">
                      {b.sharer.who}
                    </a>
                  ) : (
                    b.sharer.who
                  ),
                ]
              : null,
            b.kind === "post" && b.post && b.post.receipts.length > 0
              ? [
                  t("Source"),
                  <span key="post-srcs" className="ar-evs">
                    {b.post.receipts.map((rc, i) => (
                      <Fragment key={`${rc.platform}:${rc.url}`}>
                        {i ? " · " : ""}
                        <a href={rc.url} target="_blank" rel="noopener noreferrer">
                          {rc.label}
                        </a>
                      </Fragment>
                    ))}
                  </span>,
                ]
              : b.url
                ? [
                    t("Source"),
                    <a key="src" href={b.url} target="_blank" rel="noopener noreferrer">
                      {lp ? lp.host : hostOf(b.url)}
                    </a>,
                  ]
                : null,
          ]}
        />
        {sources.length ? (
          <>
            <h3 className="ar-side-h">{t("{n, plural, one {Made from # item} other {Made from # items}}", { n: sources.length })}</h3>
            <div className="ar-from">
              {sources.map(({ block: x, ref, lang }) => {
                const target = blockHrefOf(w, x.id, undefined, chanCodes, blockCodes);
                const language = lang !== undefined ? manuscriptLang(x, lang, w.here?.id) : undefined;
                return (
                  <a key={ref} href={lang === undefined ? target : `${target}?article=${encodeURIComponent(lang)}`}>
                    {x.reel
                      ? nameOf(x, undefined, t)
                      : x.title || (x.kind === "image" ? t("Photo") : x.kind === "video" ? t("Video") : (x.body || "").slice(0, 30))}
                    {lang !== undefined
                      ? ` · ${x.kind === "article" ? t("Article") : t("Recap")} · ${language ? endonym(language) : t("Original")}`
                      : null}
                  </a>
                );
              })}
            </div>
          </>
        ) : null}
        <h3 className="ar-side-h">
          {t("In collections")}
          <span className="ar-sec-n">{topics.length ? fmt.number(topics.length) : ""}</span>
        </h3>
        {topics.length ? (
          <div className="ar-ins">
            {topics.map((c) => (
              <a key={c.id} className={`ar-in vis-${visOf(c)}`} href={chanHref(w, c, chanCodes)}>
                <b>{c.title || t("No name")}</b>
              </a>
            ))}
          </div>
        ) : (
          <p className="ar-none-s">{t("Not in any collection")}</p>
        )}
        <h3 className="ar-side-h">
          {t("Comments")}
          <span className="ar-sec-n">{talk.length ? fmt.number(talk.length) : ""}</span>
        </h3>
        {talk.map((r) => (
          <div key={r.id} className="ar-comment">
            <PersonMark did={r.by} size={28} />
            <div>
              <div className="ar-comment-h">
                <a href={personHrefOf(w, names, r.by)}>{names.of(r.by)}</a>
                <span>{ago(r.at)}</span>
              </div>
              <p>{r.body.text}</p>
              <Unsent pending={!!r.pending} />
            </div>
          </div>
        ))}
        {b.may.talk ? <Say onSay={say} unsaid={{ text: unsaidText, keep: (text) => face.actions.setUnsaid(b.id, text) }} t={t} /> : null}
      </aside>
    </div>
  );
}

function Tick({ on, t }: { readonly on: boolean; readonly t: T }): ReactNode {
  if (!on) return <span className="ar-tick" aria-hidden="true" />;
  return (
    <>
      <Check className="ar-tick" />
      <span className="visually-hidden">{`${t("Current", { $ctx: "Earlier versions: the version currently in use" })} `}</span>
    </>
  );
}

const sizeOf = (n: number): string =>
  n >= 1048576 ? `${fmt.number(Math.round(n / 104857.6) / 10)} MB` : `${fmt.number(Math.max(1, Math.round(n / 1024)))} KB`;

function Player({
  momentMs,
  inChan,
  closed = false,
  b,
  w,
  title,
  face,
  toast,
  useFile,
  t,
}: {
  readonly b: Block;
  readonly w: Archive;
  readonly inChan?: string;
  readonly closed?: boolean;
  readonly title: string;
  readonly momentMs: number | undefined;
  readonly face: BlockProps["face"];
  readonly toast: ArchiveProps["toast"];
  readonly useFile: ArchiveProps["useFile"];
  readonly t: T;
}): ReactNode {
  const tp: ArcTape | undefined = w.tapes.get(b.take);
  const { audio, after, part, setN, cur, setCur, seek } = useRecordingPosition(tp, momentMs);
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState(1);
  const [savingAudio, setSavingAudio] = useState(false);
  const [attaching, setAttaching] = useState(false);
  const url = useFile(part?.file ?? "", part?.mime || "application/octet-stream");
  const playableUrl = usePlayableAudioUrl(url, part?.mime);
  const [missingParts, setMissingParts] = useState<ReadonlySet<number>>(() => new Set());
  const partsList = tp?.parts;
  useEffect(() => {
    setMissingParts(new Set());
    if (!partsList?.length) return undefined;
    let gone = false;
    Promise.all(
      partsList.map(async (p) => [p.n, await face.missing(p.file, p.mime || "application/octet-stream").catch(() => true)] as const),
    ).then((entries) => {
      if (gone) return;
      setMissingParts(new Set(entries.filter(([, no]) => no).map(([partNum]) => partNum)));
    });
    return () => {
      gone = true;
    };
  }, [face, partsList]);
  const missing = part ? missingParts.has(part.n) : false;
  const onLine = useRef<HTMLLIElement | null>(null);
  const hasLines = Boolean(tp?.segs.length);
  useEffect(() => {
    if (hasLines && momentMs !== undefined && cur === momentMs) onLine.current?.scrollIntoView({ block: "center" });
  }, [cur, momentMs, hasLines]);
  const { sync } = useReading(tp, face, b, w.here?.id);
  const trLang = sync.lang;
  const lines = useMemo(() => (tp ? trLines(tp, trLang) : []), [tp, trLang]);
  const chanCodes = useMemo(() => chanCodesOf(w), [w]);
  const blockCodes = useMemo(() => blockCodesOf(w), [w]);
  const linkedDecks = useMemo(
    () => (tp ? [...w.blocks.values()].filter((x) => x.kind === "deck" && x.take === tp.id && x.may.see) : []),
    [w.blocks, tp],
  );
  const pairedRecap = useMemo(() => {
    if (tp?.reel) return undefined;
    if (b.pairedRecapId) {
      const direct = w.blocks.get(b.pairedRecapId);
      if (direct?.may.see && direct.state === "open" && !direct.private) return direct;
    }
    for (const candidate of w.blocks.values()) {
      if (candidate.kind !== "recap" || !candidate.may.see || candidate.state !== "open" || candidate.private) continue;
      if (candidate.deckRef === b.ref || candidate.from.includes(b.id) || (b.event && candidate.event === b.event && !candidate.deckRef)) {
        return candidate;
      }
    }
    return undefined;
  }, [tp?.reel, b.id, b.ref, b.event, b.pairedRecapId, w.blocks]);
  const recapHref = pairedRecap ? blockHrefOf(w, pairedRecap.id, inChan || undefined, chanCodes, blockCodes) : "";
  if (!tp) return <p className="ar-none">{t("This recording hasn’t synced yet.")}</p>;
  const canWriteRecap = !tp.reel && !pairedRecap && !closed && tp.segs.length > 0 && Boolean(w.here?.steward || b.may.hide);
  const canAttachSlides =
    !tp.reel &&
    !closed &&
    Boolean(b.transcribed || tp.segs.length > 0) &&
    Boolean(face.addDeck || face.createReplay || face.composeArticle) &&
    (b.by === w.me || Boolean(w.here?.steward || b.may.hide));
  const firstPart = tp.parts[0];
  const total = Math.max(tp.dur, b.dur);
  const totalSize = tp.parts.reduce((sum, p) => sum + p.size, 0);
  const wave = bars(tp, 140);
  const at = total ? Math.min(1, Math.max(0, cur / total)) : 0;
  const allAudioMissing = tp.parts.length > 0 && tp.parts.every((p) => missingParts.has(p.n));
  const anyAudioMissing = tp.parts.some((p) => missingParts.has(p.n));
  const offline = !face.online();
  const trHeading = tp.tr ? t("Translation · {lang}", { lang: fmt.language(tp.tr, lang()) }) : "";
  const runAudioSave = (targetParts: typeof tp.parts, merged: boolean, partIndex?: number): void => {
    if (savingAudio) return;
    setSavingAudio(true);
    face
      .saveRecording(targetParts, title, merged, tp.parts.length, partIndex)
      .then(
        (ok) => {
          if (!ok) toast(offline ? t("This recording file hasn’t synced yet.") : t("Can’t read this file."), true);
        },
        (err: unknown) => toast(said(err), true),
      )
      .finally(() => setSavingAudio(false));
  };
  const partMenuItems: MenuItem[] =
    tp.parts.length > 1
      ? [
          {
            label: t("Full recording (WAV)"),
            disabled: anyAudioMissing || savingAudio,
            onSelect: () => runAudioSave(tp.parts, true),
          },
          ...tp.parts.map((p, idx) => ({
            label: t("Part {n} ({at} · {size})", { n: fmt.number(idx + 1), at: clock(p.t0), size: sizeOf(p.size) }),
            disabled: missingParts.has(p.n) || savingAudio,
            onSelect: () => runAudioSave([p], false, idx),
          })),
        ]
      : [];
  const metaText = [
    part ? audioFormatLabel(part.mime) : "",
    total ? clock(total) : "",
    totalSize > 0 ? sizeOf(totalSize) : "",
    tp.parts.length > 1 ? t("{n} parts", { n: fmt.number(tp.parts.length) }) : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const loaded = (): void => {
    const a = audio.current;
    const go = after.current;
    if (!a) return;
    a.playbackRate = rate;
    if (go) {
      after.current = null;
      a.currentTime = go.at / 1000;
      if (go.play) a.play().catch(() => {});
    }
  };
  const ended = (): void => {
    const nx = part ? tp.parts.find((p) => p.n > part.n) : undefined;
    if (nx) {
      after.current = { at: 0, play: true };
      setN(nx.n);
    } else setPlaying(false);
  };
  const toggle = (): void => {
    const a = audio.current;
    if (!a) return;
    if (a.paused) a.play().catch(() => {});
    else a.pause();
  };
  const speed = (): void => {
    const r = rate === 1 ? 1.5 : rate === 1.5 ? 2 : 1;
    setRate(r);
    if (audio.current) audio.current.playbackRate = r;
  };
  const now = tp.segs.reduce((k, s, i) => (s.t <= cur ? i : k), -1);
  return (
    <div className="ar-tape">
      {tp.parts.length > 0 || tp.segs.length > 0 ? (
        <div className="ar-ftop">
          <span className="ar-fmeta">{metaText}</span>
          <div className="ar-fbtns">
            {recapHref ? (
              <a className="btn" href={recapHref}>
                <FileText size={14} aria-hidden="true" />
                <span>{t("Read Recap")}</span>
              </a>
            ) : canWriteRecap ? (
              <button
                type="button"
                className="btn"
                onClick={() => face.go(b.event ? `/demos?event=${encodeURIComponent(b.event)}` : "/demos")}
              >
                <Sparkles size={14} aria-hidden="true" />
                <span>{t("Write Recap")}</span>
              </button>
            ) : null}
            {canAttachSlides ? (
              <button type="button" className="btn" onClick={() => setAttaching(true)}>
                <Layers size={14} aria-hidden="true" />
                <span>{t("Attach Slides")}</span>
              </button>
            ) : null}
            {tp.parts.length === 1 && firstPart ? (
              allAudioMissing || !url ? (
                <button type="button" className="btn" disabled>
                  {t("Download audio")}
                </button>
              ) : (
                <a className="btn" download={audioPartFileName(title, firstPart, 1, 0)} href={url}>
                  {t("Download audio")}
                </a>
              )
            ) : tp.parts.length > 1 ? (
              allAudioMissing ? (
                <button type="button" className="btn" disabled>
                  {t("Download audio")}
                </button>
              ) : (
                <Menu
                  trigger={
                    <button type="button" className="btn" disabled={savingAudio}>
                      {t("Download audio")}
                    </button>
                  }
                  items={partMenuItems}
                />
              )
            ) : null}
            {tp.segs.length > 0 && (!trLang || sync.versions.has(trLang)) ? (
              <button
                type="button"
                className="btn"
                onClick={() =>
                  face.saveText(
                    trLang ? formatDeckTranscriptText(tp, [], lines, title, trLang, t) : formatTranscriptText(tp, title, t, trHeading),
                    transcriptFileName(title),
                  )
                }
              >
                {t("Download transcript")}
              </button>
            ) : null}
            <TakeText w={w} tp={tp} face={face} toast={toast} t={t} />
          </div>
        </div>
      ) : null}
      <div className="ar-wave-top">
        {tp.marks
          .map((m, pos) => ({ key: `m${pos}-${m}`, m }))
          .map((mark) => (
            <span key={mark.key} className="ar-flag" style={{ left: `${(mark.m / total) * 100}%` }} title={clock(mark.m)} />
          ))}
      </div>
      <div
        className="ar-wave"
        role="slider"
        aria-label={t("Playback position")}
        aria-valuemin={0}
        aria-valuemax={Math.round(total / 1000)}
        aria-valuenow={Math.round((at * total) / 1000)}
        aria-valuetext={`${clock(cur)} / ${clock(total)}`}
        onKeyDown={(e) => {
          if (e.altKey || e.metaKey || e.ctrlKey) return;
          const steps: Record<string, number> = {
            ArrowLeft: cur - 5000,
            ArrowDown: cur - 5000,
            ArrowRight: cur + 5000,
            ArrowUp: cur + 5000,
            Home: 0,
            End: total,
          };
          const next = steps[e.key];
          if (typeof next !== "number") return;
          e.preventDefault();
          seek(Math.max(0, Math.min(total, next)), playing);
        }}
        tabIndex={0}
        onClick={(ev) => {
          const r = ev.currentTarget.getBoundingClientRect();
          seek(((ev.clientX - r.left) / r.width) * total);
        }}
      >
        {wave
          .map((v, pos) => ({ pos, v }))
          .map((bar) => (
            <i key={bar.pos} className={bar.pos / wave.length < at ? "on" : ""} style={{ height: `${Math.round(8 + bar.v * 92)}%` }} />
          ))}
        <span className="ar-playhead" style={{ left: `${at * 100}%` }} />
      </div>
      <div className="ar-player">
        <button
          type="button"
          className="ar-play"
          disabled={!part || !playableUrl || missing}
          aria-label={playing ? t("Pause", { $ctx: "Button: pause recording" }) : t("Play")}
          onClick={toggle}
        >
          {playing ? "❚❚" : "▶"}
        </button>
        <span className="ar-time">
          <b>{clock(cur)}</b> / {clock(total)}
        </span>
        <button type="button" className="ar-rate" disabled={!part || !playableUrl || missing} onClick={speed}>
          {`${rate}×`}
        </button>
      </div>
      {part ? (
        // biome-ignore lint/a11y/useMediaCaption: a recording's words are its transcript, drawn below it
        <audio
          ref={audio}
          preload="metadata"
          src={playableUrl || undefined}
          onLoadedMetadata={loaded}
          onEnded={ended}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onTimeUpdate={(ev) => setCur(part.t0 + ev.currentTarget.currentTime * 1000)}
        />
      ) : null}
      {!part && tp.reel?.state === "recording" ? <p className="ar-none-s">{t("Recording live")}</p> : null}
      {part && missing ? (
        <p className="ar-none-s">
          {offline
            ? t("This recording file hasn’t synced yet. You can still read and download the transcript.")
            : t("The audio for this recording wasn’t kept. You can still read the transcript.")}
        </p>
      ) : null}
      {linkedDecks.length > 0 ? (
        <div className="ar-dbands">
          {linkedDecks.map((dk) => (
            <a key={dk.id} className="ar-dband" href={blockHrefOf(w, dk.id, undefined, chanCodes, blockCodes)}>
              {t("Replay · {title}", { title: dk.title })}
            </a>
          ))}
        </div>
      ) : null}
      {tp.segs.length ? (
        <div className="ar-script-h">
          <h3 className="ar-side-h">{t("Transcript")}</h3>
          <TranslateBar w={w} block={b} tp={tp} {...sync} translateTake={face.translateTake} toast={toast} t={t} />
        </div>
      ) : null}
      {tp.segs.length ? (
        <ol className="ar-script">
          {lines.map((s, i) => (
            <li
              key={s.t}
              className={i === now ? "on" : ""}
              aria-current={i === now ? "true" : undefined}
              ref={i === now ? onLine : undefined}
            >
              <button type="button" className="ar-at" onClick={() => seek(s.t)}>
                {clock(s.t)}
              </button>
              {s.sp ? <b className="ar-sp">{speaker(tp, s.sp, t)}</b> : <span />}
              <span className={`ar-line${s.state === "none" ? " dim" : ""}`} lang={trLang || undefined}>
                {s.tr || "…"}
              </span>
            </li>
          ))}
        </ol>
      ) : null}
      {!trLang && tp.trText.length && !tp.langs.has(tp.tr) ? (
        <div className="ar-trs">
          <h3 className="ar-side-h">{t("Translation · {lang}", { lang: fmt.language(tp.tr, lang()) })}</h3>
          {tp.trText.map((x) => (
            <p key={x.t} lang={tp.tr}>
              <button type="button" className="ar-at" onClick={() => seek(x.t)}>
                {clock(x.t)}
              </button>
              {x.text}
            </p>
          ))}
        </div>
      ) : null}
      {attaching ? (
        <AttachSlidesSheet w={w} b={b} {...(inChan ? { inChan } : {})} face={face} onClose={() => setAttaching(false)} t={t} />
      ) : null}
    </div>
  );
}

const pageName = (n: number, t: T): string => (n ? t("Page {n}", { n }) : t("No slide"));
export function Slide({
  d,
  i,
  label,
  t,
  active,
  poster,
  loading,
  onReady,
  preview,
  failed,
  placeholder,
  retry,
}: {
  readonly d: Deck | null;
  readonly i: number;
  readonly label: string;
  readonly t: T;
  readonly active?: boolean;
  readonly poster?: string | undefined;
  readonly failed?: boolean;
  readonly placeholder?: string | undefined;
  readonly loading?: { title: string; detail: string } | undefined;
  readonly onReady?: (() => void) | undefined;
  readonly preview?:
    | { pic: NonNullable<Block["previewPages"]>[number] | OpeningPage; get: ArchiveFace["fileUrl"]; fallback: () => void }
    | undefined;
  readonly retry?: () => void;
}): ReactNode {
  const box = useRef<HTMLDivElement | null>(null);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const frame = useRef<HTMLIFrameElement | null>(null);
  const [status, setStatus] = useState<"pending" | "loaded" | "error">("pending");
  const [missing, setMissing] = useState("");
  const [image, setImage] = useState("");
  const [decoded, setDecoded] = useState(false);
  const { pic, get, fallback } = preview ?? {};
  const local = pic && "src" in pic ? pic.src : undefined;
  const cid = pic && "cid" in pic ? pic.cid : undefined;
  const source = local || cid;
  const type = pic && "type" in pic ? pic.type : undefined;
  const showPreview = active && source && source !== missing;
  const mounted = d && active !== false && !showPreview;
  const failPreview = useCallback(() => {
    if (source) setMissing(source);
    fallback?.();
  }, [source, fallback]);
  useEffect(() => {
    if (!cid || !type || !get || !showPreview) return;
    let off = false;
    let release: (() => void) | undefined;
    setImage("");
    setDecoded(false);
    void get(cid, type)
      .catch(() => undefined)
      .then((shown) => {
        if (off) {
          shown?.release();
          return;
        }
        if (!shown) {
          failPreview();
          return;
        }
        release = () => shown.release();
        setImage(shown.url);
      });
    return () => {
      off = true;
      release?.();
    };
  }, [cid, type, get, failPreview, showPreview]);

  useEffect(() => {
    const el = box.current;
    setStatus("pending");
    if (!el || !d || active === false || showPreview) return;
    let last = 0;
    let near = active === true;
    let revision = 0;
    const draw = async (): Promise<void> => {
      const width = Math.floor(el.clientWidth);
      if (!near || !width || Math.abs(width - last) < 2) return;
      const into = d.kind === "pdf" ? canvas.current : frame.current;
      if (!into) return;
      last = width;
      const version = ++revision;
      if (frame.current) {
        frame.current.style.width = `${width}px`;
        frame.current.style.height = `${Math.floor(width * d.ratio(i))}px`;
      }
      try {
        await d.draw(i, into, width);
        if (version === revision && d.kind === "pdf") setStatus("loaded");
      } catch {
        if (version === revision) setStatus("error");
      }
    };
    const ahead = near ? null : nearWatch("900px 0px");
    if (ahead)
      ahead.track(el, () => {
        near = true;
        void draw();
      });
    else void draw();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(draw) : null;
    ro?.observe(el);
    return () => {
      revision++;
      ahead?.stop();
      ro?.disconnect();
    };
  }, [d, i, active, showPreview]);
  const busy = active === undefined ? !d : mounted ? status === "pending" : !decoded;
  const style = { aspectRatio: d ? `1 / ${d.ratio(i)}` : (placeholder ?? "16 / 9") };
  if ((mounted && status === "error") || (failed && active && !showPreview))
    return (
      <div ref={box} className="ar-dslide" style={style}>
        <div className="ar-dbad">
          <span role="alert">
            {label} · {t("Can’t preview this file.")}
          </span>
          {retry ? (
            <button className="btn" type="button" onClick={retry}>
              {t("Try Again")}
            </button>
          ) : null}
        </div>
      </div>
    );
  return (
    <div
      ref={box}
      className={`ar-dslide${busy ? " wait" : ""}`}
      style={style}
      role="img"
      aria-label={busy && loading ? `${label} · ${t("Loading…")} · ${loading.detail}` : label}
      aria-busy={busy}
    >
      {!mounted ? null : d.kind === "pdf" ? (
        <canvas ref={canvas} />
      ) : (
        <iframe
          ref={frame}
          sandbox=""
          referrerPolicy="no-referrer"
          title={label}
          tabIndex={-1}
          onLoad={(event) => {
            if (!event.currentTarget.hasAttribute("srcdoc")) return;
            setStatus("loaded");
            onReady?.();
          }}
        />
      )}
      {showPreview && (local || image) ? (
        <img
          className="ar-fposter"
          src={local || image}
          alt=""
          onLoad={() => {
            setDecoded(true);
            onReady?.();
          }}
          onError={failPreview}
        />
      ) : null}
      {busy && active ? (
        <>
          {poster ? <img className="ar-fposter" src={poster} alt="" /> : null}
          {loading && !poster && !showPreview ? (
            <div className="ar-fopening">
              <strong dir="auto">{loading.title}</strong>
              <span>
                {t("Loading…")} · {loading.detail}
              </span>
              <progress aria-label={t("Loading…")} />
            </div>
          ) : (
            <span className="ar-fstatus">{t("Loading…")}</span>
          )}
        </>
      ) : null}
    </div>
  );
}

function VideoRead({
  b,
  face,
  useFile,
  t,
}: {
  readonly b: Block;
  readonly face: BlockProps["face"];
  readonly useFile: ArchiveProps["useFile"];
  readonly t: T;
}): ReactNode {
  const f = b.files?.[0];
  const [missing, setMissing] = useState(false);
  const [bad, setBad] = useState(false);
  const fileId = f?.file ?? "";
  const fileType = f?.type || "video/mp4";
  useEffect(() => {
    setMissing(false);
    setBad(false);
    if (!fileId) return undefined;
    let gone = false;
    face.missing(fileId, fileType).then(
      (no) => {
        if (!gone) setMissing(no);
      },
      () => {
        if (!gone) setMissing(true);
      },
    );
    return () => {
      gone = true;
    };
  }, [face, fileId, fileType]);
  const href = useFile(fileId, fileType);
  const poster = useFile(b.pic, b.picType || "application/octet-stream");
  if (!f) return null;
  const label = videoLabel(b);
  return (
    <div className="ar-fread ar-vread">
      <div className="ar-ftop">
        <span className="ar-fmeta">{[label, b.dur ? clock(b.dur) : "", sizeOf(f.size)].filter(Boolean).join(" · ")}</span>
        <a className="btn" download={f.name || b.title || label.toLowerCase()} href={href || undefined}>
          {t("Download", { $ctx: "Button: download the original file" })}
        </a>
      </div>
      {missing && !href ? (
        <p className="ar-fill-why">{t("This video hasn’t synced yet.")}</p>
      ) : (
        <div className="ar-vbox">
          {/* biome-ignore lint/a11y/useMediaCaption: user-uploaded event short videos carry no separate caption track */}
          <video
            controls
            playsInline
            preload="metadata"
            poster={poster || undefined}
            src={href || undefined}
            onError={() => setBad(true)}
          />
          {bad ? <p className="ar-fill-why">{t("Can’t play this video. Download the file to watch it.")}</p> : null}
        </div>
      )}
    </div>
  );
}
function useSlideWindow(count: number, failed: boolean) {
  const reader = useRef<HTMLDivElement>(null);
  const [range, setRange] = useState({ first: 0, last: 0, current: 0 });
  const selected = useRef<number | null>(null);
  const [full, setFull] = useState(false);
  const jump = (index: number) => {
    selected.current = index;
    setRange({ first: index, last: index, current: index });
    reader.current?.querySelectorAll(".ar-dslide")[index]?.scrollIntoView({ block: "start" });
  };
  useEffect(() => {
    const el = reader.current;
    if (!el || failed || count < 2 || typeof IntersectionObserver === "undefined") return;
    const slides = new Map<Element, number>();
    el.querySelectorAll(".ar-dslide").forEach((slide, i) => {
      slides.set(slide, i);
    });
    const visible = new Map<number, number>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const index = slides.get(entry.target);
          if (index === undefined) continue;
          if (entry.isIntersecting) visible.set(index, entry.intersectionRatio);
          else visible.delete(index);
        }
        if (!visible.size) return;
        const indices = [...visible.keys()].sort((a, b) => a - b);
        const first = indices.find((i) => (visible.get(i) ?? 0) >= 0.5) ?? indices[0] ?? 0;
        const last = indices.findLast((i) => (visible.get(i) ?? 0) >= 0.5) ?? indices.at(-1) ?? first;
        if (selected.current !== null && (visible.get(selected.current) ?? 0) < 0.5) selected.current = null;
        const current = selected.current ?? first;
        setRange((old) => (old.first === first && old.last === last && old.current === current ? old : { first, last, current }));
      },
      { threshold: [0, 0.5] },
    );
    for (const slide of slides.keys()) observer.observe(slide);
    return () => observer.disconnect();
  }, [count, failed]);
  useEffect(() => {
    const el = reader.current;
    if (!el || !document.fullscreenEnabled || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setFull(document.fullscreenElement === el));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const toggle = () => {
    const el = reader.current;
    if (!el) return;
    const request = document.fullscreenElement === el ? document.exitFullscreen() : el.requestFullscreen();
    void request.then(
      () => jump(range.current),
      () => {},
    );
  };
  const active = (i: number) => typeof IntersectionObserver === "undefined" || (i >= range.first - 1 && i <= range.last + 2);
  return { reader, full, toggle, active, jump, current: range.current, last: range.last };
}

const PREVIEW_WAIT_MS = 120;

function measureOpen(stage: "cache" | "file" | "prepare" | "first-slide", start: number) {
  const name = `archive.pptx.${stage}`;
  try {
    performance.clearMeasures?.(name);
    performance.measure?.(name, { start });
  } catch {}
}

function FileRead({
  w,
  inChan,
  closed = false,
  b,
  face,
  toast,
  useFile,
  t,
}: {
  readonly w: Archive;
  readonly inChan?: string;
  readonly closed?: boolean;
  readonly b: Block;
  readonly face: BlockProps["face"];
  readonly toast: ArchiveProps["toast"];
  readonly useFile: ArchiveProps["useFile"];
  readonly t: T;
}): ReactNode {
  const f = b.files?.[0];
  const [d, setD] = useState<Deck | null>(null);
  const [bad, setBad] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const retry = () => setAttempt((n) => n + 1);
  const fileId = f?.file ?? "";
  const pptx = docLabel(b) === "PPTX";
  const cache =
    pptx && fileId && b.kind === "file" && b.state === "open" && !b.private && b.may.see && (b.pages ?? 0) > 0 && !b.previewPages?.length
      ? face.openings
      : undefined;
  const [local, setLocal] = useState<readonly OpeningPage[]>();
  const [hasBytes, setHasBytes] = useState(false);
  const started = useRef(performance.now());
  const firstShown = useRef(false);
  const saved = useRef(false);
  const [requested, setRequested] = useState(false);
  const request = useCallback(() => setRequested(true), []);
  useEffect(() => {
    if (!cache) return;
    let off = false;
    const start = performance.now();
    const timer = setTimeout(request, PREVIEW_WAIT_MS);
    void cache.read(fileId).then((pages) => {
      clearTimeout(timer);
      if (off || firstShown.current) return;
      measureOpen("cache", start);
      setLocal(pages);
    });
    return () => {
      off = true;
      clearTimeout(timer);
    };
  }, [cache, fileId, request]);
  const previews = cache ? local : b.previewPages;
  const firstReady = () => {
    if (!firstShown.current) {
      firstShown.current = true;
      measureOpen("first-slide", started.current);
    }
    if (!saved.current && cache && d && !local?.length) {
      saved.current = true;
      void cache.save(fileId, d);
    }
  };
  const fallback = useCallback(() => {
    if (cache) setLocal([]);
    request();
  }, [cache, request]);
  const n = d?.count ?? b.pages;
  const count = Math.max(1, n || 1);
  const view = useSlideWindow(count, bad && !previews?.length);
  const visibleEnd = typeof IntersectionObserver === "undefined" ? count - 1 : view.last;
  const needOriginal = requested || ((!cache || local !== undefined) && (!previews?.length || visibleEnd >= previews.length));
  useEffect(() => {
    if (previews?.length && needOriginal) request();
  }, [needOriginal, previews?.length, request]);
  const blockRef = useRef(b);
  blockRef.current = b;
  useEffect(() => {
    let off = false;
    let opened: Deck | null = null;
    setD(null);
    if (attempt) setBad(false);
    if (fileId && needOriginal) {
      const reading = performance.now();
      let preparing = reading;
      setHasBytes(false);
      face
        .openDeck(blockRef.current, () => {
          if (off || !pptx) return;
          measureOpen("file", reading);
          preparing = performance.now();
          setHasBytes(true);
        })
        .then(
          (dd) => {
            if (off) {
              dd.close();
              return;
            }
            if (pptx) measureOpen("prepare", preparing);
            opened = dd;
            setD(dd);
          },
          () => {
            if (!off) setBad(true);
          },
        );
    }
    return () => {
      off = true;
      opened?.close();
    };
  }, [fileId, face.openDeck, attempt, needOriginal, pptx]);
  const [download, setDownload] = useState<"idle" | "loading" | "failed">("idle");
  const chanCodes = useMemo(() => chanCodesOf(w), [w]);
  const blockCodes = useMemo(() => blockCodesOf(w), [w]);
  const isSlides = isSlidesFileBlock(b);
  const pairedDeck = useMemo(() => {
    if (!isSlides || !fileId) return undefined;
    for (const candidate of w.blocks.values()) {
      if (candidate.kind !== "deck" || candidate.supersededBy || !candidate.may.see || candidate.state !== "open" || candidate.private) {
        continue;
      }
      if (b.event && candidate.event && candidate.event !== b.event) continue;
      if (candidate.files?.some((fl) => fl.file === fileId)) return candidate;
    }
    return undefined;
  }, [isSlides, fileId, b.event, w.blocks]);
  const watchReplayHref = pairedDeck ? blockHrefOf(w, pairedDeck.id, inChan || undefined, chanCodes, blockCodes) : "";
  const canToggleDocRole = !closed && Boolean(b.may.name) && docLabel(b) === "PDF";

  const href = useFile(pptx || previews?.length ? "" : fileId, f?.type || "application/octet-stream");
  const placeholder = previews?.[0] ? `${previews[0].w} / ${previews[0].h}` : undefined;
  const poster = useFile(previews?.length || (cache && local === undefined) ? "" : b.pic, b.picType || "application/octet-stream");
  if (!f) return null;
  const save = async () => {
    setDownload("loading");
    const shown = await face.fileUrl(f.file, f.type).catch(() => undefined);
    if (!shown) {
      setDownload("failed");
      return;
    }
    const a = document.createElement("a");
    a.download = f.name || b.title || docLabel(b).toLowerCase();
    a.href = shown.url;
    a.click();
    setTimeout(() => shown.release(), 0);
    setDownload("idle");
  };
  const slideNums = Array.from({ length: count }, (_, idx) => idx);
  return (
    <div className="ar-fread ar-doc" ref={view.reader}>
      <div className="ar-ftop">
        <span className="ar-fmeta">
          {[docLabel(b), sizeOf(f.size), n ? t("{n, plural, one {# page} other {# pages}}", { n: fmt.number(n) }) : ""]
            .filter(Boolean)
            .join(" · ")}
        </span>
        <span className="ar-fbtns">
          {watchReplayHref ? (
            <a className="btn" href={watchReplayHref}>
              <Play size={14} aria-hidden="true" />
              <span>{t("Watch Replay")}</span>
            </a>
          ) : null}
          {canToggleDocRole ? (
            <button
              type="button"
              className="btn"
              onClick={() => {
                face.edit("b", b.id, "docRole", isSlides ? "file" : "slides").catch((x: unknown) => toast(said(x), true));
              }}
            >
              {isSlides ? t("Mark as File") : t("Mark as Slides")}
            </button>
          ) : null}
          {(!bad || previews?.length) && count > 1 ? (
            <select aria-label={t("Current page")} value={view.current} onChange={(e) => view.jump(Number(e.target.value))}>
              {slideNums.map((num) => (
                <option key={num} value={num}>
                  {pageName(num + 1, t)}
                </option>
              ))}
            </select>
          ) : null}
          {!bad && typeof document !== "undefined" && document.fullscreenEnabled ? (
            <button type="button" className="btn" aria-label={view.full ? t("Exit full screen") : t("Full screen")} onClick={view.toggle}>
              {view.full ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
            </button>
          ) : null}
          {href ? (
            <a className="btn" download={f.name || b.title || docLabel(b).toLowerCase()} href={href}>
              {t("Download", { $ctx: "Button: download the original file" })}
            </a>
          ) : (
            <button type="button" className="btn" onClick={save} disabled={download === "loading"}>
              {download === "loading"
                ? t("Loading…")
                : download === "failed"
                  ? t("Try Again")
                  : t("Download", { $ctx: "Button: download the original file" })}
            </button>
          )}
        </span>
      </div>
      {bad && !previews?.length ? (
        <div className="ar-fill-why">
          {t("Can’t preview this file.")}
          <button className="btn" type="button" onClick={retry}>
            {t("Try Again")}
          </button>
        </div>
      ) : null}
      {!bad || previews?.length
        ? slideNums.map((num) => (
            <Slide
              key={num}
              d={d}
              i={num}
              active={view.active(num)}
              failed={bad}
              placeholder={placeholder}
              poster={num === 0 ? poster : undefined}
              onReady={num === 0 && pptx ? firstReady : undefined}
              loading={
                pptx && num === view.current
                  ? {
                      title: b.title || f.name,
                      detail: hasBytes || d ? pageName(num + 1, t) : ["PPTX", sizeOf(f.size)].filter(Boolean).join(" · "),
                    }
                  : undefined
              }
              preview={previews?.[num] ? { pic: previews[num], get: face.fileUrl, fallback } : undefined}
              retry={retry}
              label={pageName(num + 1, t)}
              t={t}
            />
          ))
        : null}
    </div>
  );
}
