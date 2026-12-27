import { type Creator, isManuscript, type Manuscript, normalizeLegacyCompilerRole, resolveCityDid } from "@pol/app-kit";
import type { EntryProps, Source } from "@pol/ui";
import { Fragment, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { Archive, Block } from "../model.ts";
import { Slide } from "./block.tsx";
import type { Deck } from "./lib/deck.ts";
import { readerCreators } from "./lib/shelf.ts";
import { EditionNotice, editionNoticeKey, ManuscriptText } from "./manuscript.tsx";
import type { ArchiveFace, T } from "./store.ts";

interface ReaderFace {
  readonly hooks: { readonly archive: Source<Archive> };
  readonly openDeck: ArchiveFace["openDeck"];
  readonly loadEdition: ArchiveFace["loadEdition"];
  readonly onReconnect?: ArchiveFace["onReconnect"];
  readonly previewEdition?: (ref: string, language: string) => Promise<unknown>;
}

type Props = EntryProps<"plaza.article", ReaderFace, never, "archive">;

function Unavailable({ t, retry }: { t: T; retry?: () => void }): ReactNode {
  return (
    <div role="status">
      <p>{t("Can’t preview this file.")}</p>
      {retry ? (
        <button type="button" className="btn" onClick={retry}>
          {t("Try Again")}
        </button>
      ) : null}
    </div>
  );
}

function uniqueCreators(list: readonly Creator[] | undefined, seatDids: Archive["seatDids"]): readonly Creator[] {
  if (!list?.length) return [];
  const bindings = seatDids ? { seatDids } : undefined;
  const seen = new Set<string>();
  const out: Creator[] = [];
  for (const rawPerson of list) {
    const role = normalizeLegacyCompilerRole(rawPerson.roleName);
    const person = role === rawPerson.roleName || role === undefined ? rawPerson : { ...rawPerson, roleName: role };
    if (!person.did) {
      out.push(person);
      continue;
    }
    const did = resolveCityDid(bindings, person.did);
    if (seen.has(did)) continue;
    seen.add(did);
    out.push(did === person.did ? person : { ...person, did });
  }
  return out;
}

function CreatorName({ person, useName }: { readonly person: Creator; readonly useName: Props["useName"] }): ReactNode {
  const name = useName(person.did ?? "");
  return person.name || name || person.did || "";
}

function Preview({
  article,
  creators,
  heading,
  summary,
  lang,
  useName,
  t,
}: Pick<Props, "lang" | "useName" | "t"> & {
  article: Manuscript | undefined;
  creators: readonly Creator[];
  heading: string;
  summary: string | undefined;
}): ReactNode {
  const title = article?.title || heading;
  const sections = article?.sections;
  const lead = article?.lead?.trim() ?? "";
  const sample = useMemo(() => {
    if (!sections) return;
    const paragraphs = sections.flatMap((s) => s.paragraphs);
    const opening = paragraphs.find((p) => !p.kind && p.text.trim())?.text;
    const excerpt = Array.from(lead.length >= 18 ? lead : opening || lead)
      .slice(0, 240)
      .join("");
    const text = [title, lead, ...sections.map((s) => s.title), ...paragraphs.map((p) => p.text)].join(" ");
    const cjk = /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g;
    const characters = text.match(cjk)?.length ?? 0;
    const words = text.replace(cjk, " ").match(/\S+/g)?.length ?? 0;
    return { excerpt, minutes: Math.max(1, Math.round(characters / 420 + words / 210)) };
  }, [sections, lead, title]);
  const stats = [
    sections && sections.length > 1 ? t("{n} sections", { n: sections.length }) : "",
    sample ? t("{n} min read", { n: sample.minutes }) : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <>
      <strong className="ar-preview-title" dir="auto" lang={lang || undefined}>
        {title}
      </strong>
      <span className="ar-preview-excerpt" dir="auto" lang={lang || undefined}>
        {sample?.excerpt || summary}
      </span>
      <span className="ar-preview-meta" dir="auto">
        {creators.map((person, i) => (
          <Fragment key={JSON.stringify(person)}>
            {i ? t(", ", { $ctx: "Separator between several names in a list" }) : ""}
            <CreatorName person={person} useName={useName} />
          </Fragment>
        ))}
        {creators.length && stats ? ` · ${stats}` : stats}
      </span>
    </>
  );
}

export function PlazaArticle({
  useArchive,
  language,
  blockId,
  lang,
  heading,
  preview,
  openDeck,
  loadEdition,
  onReconnect,
  previewEdition,
  useFile,
  useName,
  t,
}: Props): ReactNode {
  const blocks = useArchive((w) => w.blocks);
  const seatDids = useArchive((w) => w.seatDids);
  const rawBlock = blocks.get(blockId);
  const block = rawBlock?.kind === "deck" && rawBlock.pairedRecapId ? (blocks.get(rawBlock.pairedRecapId) ?? rawBlock) : rawBlock;
  const credit = block?.articleCredits?.get(language);
  const visible =
    (block?.kind === "recap" || block?.kind === "article" || block?.kind === "deck") &&
    block.may.see &&
    block.state === "open" &&
    !block.missingEvent &&
    !block.waiting &&
    !block.private &&
    !block.pending &&
    !credit?.pending;
  const rawCreators = !visible
    ? undefined
    : credit && (credit.creator || credit.creditText || credit.agent || credit.contributor || credit.translator || credit.creditsCleared)
      ? credit.creator
      : block.creator;
  const creators = useMemo(
    () => uniqueCreators(block ? readerCreators(block.kind, rawCreators) : undefined, seatDids),
    [block, rawCreators, seatDids],
  );
  const edition = visible ? block.articles?.get(language) : undefined;
  const key = useArchive((w) => block && editionNoticeKey(w, block, language));
  const previewRef = preview && visible && credit && !edition && !credit.about?.trim() ? block.ref : undefined;
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (previewRef) void previewEdition?.(previewRef, language).catch(() => undefined);
  }, [previewRef, language, previewEdition]);
  if (preview && heading !== undefined) {
    return (
      <Preview
        article={edition && isManuscript(edition) ? edition : undefined}
        creators={creators}
        heading={heading}
        summary={visible ? credit?.about : undefined}
        lang={lang}
        useName={useName}
        t={t}
      />
    );
  }
  if (heading !== undefined) return edition?.title || heading;
  if (!visible || (!credit && !edition) || (edition && !isManuscript(edition))) return <Unavailable t={t} />;
  if (!edition)
    return (
      <EditionNotice
        key={key}
        blockId={block.id}
        language={language}
        load={loadEdition}
        onReconnect={onReconnect}
        alternatives={(block.articleCredits?.size ?? 0) > 1}
        t={t}
      />
    );
  const slides =
    Boolean(block.files?.[0]?.file) &&
    edition.sections.some((s) => s.paragraphs.some((p) => p.kind === "figure" && p.slide !== undefined && !p.cid));
  return (
    <Published
      key={JSON.stringify([block.id, block.files?.[0]?.file, slides, attempt])}
      slides={slides}
      retry={() => setAttempt((n) => n + 1)}
      block={block}
      blocks={blocks}
      article={edition}
      lang={lang}
      openDeck={openDeck}
      onReconnect={onReconnect}
      useFile={useFile}
      t={t}
    />
  );
}

function Published({
  slides,
  retry,
  block,
  blocks,
  article,
  lang,
  openDeck,
  onReconnect,
  useFile,
  t,
}: Pick<Props, "openDeck" | "onReconnect" | "useFile" | "lang" | "t"> & {
  readonly slides: boolean;
  readonly retry: () => void;
  readonly block: Block;
  readonly article: Manuscript;
  readonly blocks: Archive["blocks"];
}): ReactNode {
  const [deck, setDeck] = useState<Deck | null>(null);
  const [failed, setFailed] = useState(false);
  const current = useRef(block);
  current.current = block;
  useEffect(() => {
    if (!slides) return;
    let closed = false;
    let held: Deck | undefined;
    void openDeck(current.current).then(
      (opened) => {
        if (closed) return opened.close();
        held = opened;
        setDeck(opened);
      },
      () => {
        if (!closed) setFailed(true);
      },
    );
    return () => {
      closed = true;
      held?.close();
    };
  }, [slides, openDeck]);
  return (
    <div className="ar-ms">
      {slides && failed ? <Unavailable t={t} retry={retry} /> : null}
      <ManuscriptText
        article={article}
        deck={block}
        blocks={blocks}
        useFile={useFile}
        onReconnect={onReconnect}
        lang={lang}
        d={deck}
        Slide={Slide}
        pageName={(n) => t("Page {n}", { n })}
        t={t}
      />
    </div>
  );
}
