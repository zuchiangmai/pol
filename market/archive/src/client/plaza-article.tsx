import { isManuscript, type Manuscript } from "@pol/app-kit";
import type { EntryProps, Source } from "@pol/ui";
import { SectionSkeleton } from "@pol/ui-kit/page-state";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { Archive, Block } from "../model.ts";
import { Slide } from "./block.tsx";
import type { Deck } from "./lib/deck.ts";
import { ManuscriptText } from "./manuscript.tsx";
import type { ArchiveFace, T } from "./store.ts";

interface ReaderFace {
  readonly hooks: { readonly archive: Source<Archive> };
  readonly openDeck: ArchiveFace["openDeck"];
  readonly loadEdition: (ref: string, language: string) => Promise<unknown>;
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

export function PlazaArticle({ useArchive, language, blockId, lang, heading, openDeck, loadEdition, useFile, t }: Props): ReactNode {
  const blocks = useArchive((w) => w.blocks);
  const block = blocks.get(blockId);
  const credit = block?.articleCredits?.get(language);
  const visible =
    block?.kind === "deck" &&
    block.may.see &&
    block.state === "open" &&
    !block.missingEvent &&
    !block.waiting &&
    !block.private &&
    !block.pending &&
    !credit?.pending;
  const edition = visible ? block.articles?.get(language) : undefined;
  const ref = heading === undefined && visible && credit && !edition ? block.ref : undefined;
  const [failed, setFailed] = useState("");
  const [attempt, setAttempt] = useState(0);
  const which = JSON.stringify([ref, language, block?.revision, attempt]);
  useEffect(() => {
    if (!ref) return;
    let closed = false;
    void loadEdition(ref, language).catch(() => {
      if (!closed) setFailed(which);
    });
    return () => {
      closed = true;
    };
  }, [which, ref, language, loadEdition]);
  if (heading !== undefined) return edition?.title || heading;
  if (!visible || (!credit && !edition) || (edition && !isManuscript(edition))) return <Unavailable t={t} />;
  if (!edition)
    return failed === which ? (
      <Unavailable t={t} retry={() => setAttempt((n) => n + 1)} />
    ) : (
      <SectionSkeleton variant="reader" label={block.title} />
    );
  const slides = edition.sections.some((s) => s.paragraphs.some((p) => p.kind === "figure" && p.slide !== undefined));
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
  useFile,
  t,
}: Pick<Props, "openDeck" | "useFile" | "lang" | "t"> & {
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
        lang={lang}
        d={deck}
        Slide={Slide}
        pageName={(n) => (n ? t("Page {n}", { n }) : t("No slide"))}
        t={t}
      />
    </div>
  );
}
