import type { Manuscript, ManuscriptPara } from "@pol/app-kit";
import { type CSSProperties, type ReactNode, useMemo, useState } from "react";
import type { Archive, Block } from "../model.ts";
import type { Deck } from "./lib/deck.ts";
import { manuscriptGroups, textRuns } from "./lib/edited.ts";
import { clock } from "./lib/tape.ts";
import { Pic } from "./parts.tsx";
import type { ArchiveProps, T } from "./store.ts";

export type SlideView = (props: { readonly d: Deck | null; readonly i: number; readonly label: string; readonly t: T }) => ReactNode;

interface SheetProps {
  readonly article: Manuscript;
  readonly deck: Block;
  readonly blocks: Archive["blocks"];
  readonly useFile: ArchiveProps["useFile"];
  readonly credits?: ReactNode;
  readonly title: string;
  readonly lang: string;
  readonly top: number;
  readonly now: number;
  readonly active: number;
  readonly d: Deck | null;
  readonly Slide: SlideView;
  readonly pageName: (page: number) => string;
  readonly onPlay: (at: number) => void;
  readonly onOpen: (at: number) => void;
  readonly sectionRef: (at: number) => (el: HTMLElement | null) => void;
  readonly nowRef: (el: HTMLElement | null) => void;
  readonly t: T;
}

function articlePhotos(article: Manuscript, deck: Block, blocks: Archive["blocks"]) {
  const photo = (id: string) => {
    const b = blocks.get(id);
    if (!deck.event || b?.event !== deck.event || b.kind !== "image" || !b.pic || !b.picType.startsWith("image/")) return;
    if (!b.inCity || !b.may.see || b.state !== "open" || b.private || b.pending || b.waiting || b.archived) return;
    return b;
  };

  const inline = new Map<ManuscriptPara, Block>();
  const seen = new Set<string>();
  for (const section of article.sections) {
    for (const p of section.paragraphs) {
      if (p.kind !== "figure" || !p.photo) continue;
      const image = photo(p.photo);
      if (!image || seen.has(image.pic)) continue;
      seen.add(image.pic);
      inline.set(p, image);
    }
  }
  const covers = deck.pic && !seen.has(deck.pic) ? deck.from.map(photo).filter((b) => b?.pic === deck.pic) : [];
  return { inline, cover: covers.length === 1 ? covers[0] : undefined };
}

function EventPhoto({
  image,
  caption,
  useFile,
}: {
  readonly image: Block;
  readonly caption: string;
  readonly useFile: ArchiveProps["useFile"];
}): ReactNode {
  const url = useFile(image.pic, image.picType);
  const [failed, setFailed] = useState<string>();
  if (!url || url === failed) return null;
  return (
    <figure onErrorCapture={() => setFailed(url)}>
      <div className="ar-post-media">
        <Pic useFile={() => url} b={image} className="ar-post-img" alt={caption} loading="lazy" />
      </div>
      {caption ? <figcaption>{caption}</figcaption> : null}
    </figure>
  );
}

export function ManuscriptSheet(props: SheetProps): ReactNode {
  const { article, deck, blocks, useFile, title, lang, top, now, active, d, Slide, pageName, onPlay, onOpen, sectionRef, nowRef, t } =
    props;
  const { inline, cover } = useMemo(() => articlePhotos(article, deck, blocks), [article, deck, blocks]);
  const name = (i: number): string => article.sections[i]?.title ?? pageName(article.sections[i]?.slide ?? 0);

  const held = (p: ManuscriptPara): { readonly className: string; readonly ref?: (el: HTMLElement | null) => void } =>
    p.t === now ? { className: "now", ref: nowRef } : { className: "" };

  const words = (p: ManuscriptPara): ReactNode =>
    textRuns(p).map((r) => (r.bold ? <strong key={r.at}>{r.text}</strong> : <span key={r.at}>{r.text}</span>));

  const block = (p: ManuscriptPara): ReactNode => {
    switch (p.kind) {
      case "sub":
        return <h4>{words(p)}</h4>;
      case "quote":
        return (
          <blockquote>
            <p {...held(p)}>{words(p)}</p>
            {p.cite ? <cite>{p.cite}</cite> : null}
          </blockquote>
        );
      case "figure": {
        if (p.photo !== undefined) {
          const image = inline.get(p);
          return image ? <EventPhoto image={image} caption={p.text} useFile={useFile} /> : null;
        }
        return d && p.slide !== undefined ? (
          <figure>
            <Slide d={d} i={p.slide - 1} label={p.text} t={t} />
            <figcaption>{p.text}</figcaption>
          </figure>
        ) : null;
      }
      case "note":
        return <p className="note">{words(p)}</p>;
      default:
        return <p {...held(p)}>{words(p)}</p>;
    }
  };

  return (
    <div className="ar-ms" style={{ "--ms-top": `${top + 24}px` } as CSSProperties}>
      <div className="ar-ms-sheet">
        <nav className="ar-ms-toc" aria-label={t("Contents")}>
          {article.sections.map((sec, i) => (
            <button
              key={`${sec.t}-${sec.slide}`}
              type="button"
              className={i === active ? "on" : ""}
              aria-current={i === active ? "true" : undefined}
              onClick={() => onOpen(sec.t)}
            >
              <span>{name(i)}</span>
              <time>{clock(sec.t)}</time>
            </button>
          ))}
        </nav>
        <article className="ar-ms-text" lang={lang || undefined}>
          <h2>{article.title ?? title}</h2>
          {props.credits}
          {cover ? <EventPhoto image={cover} caption={cover.title} useFile={useFile} /> : null}
          {article.lead ? <p className="lead">{article.lead}</p> : null}
          {article.sections.map((sec, i) => (
            <section key={`${sec.t}-${sec.slide}`} ref={sectionRef(sec.t)} data-t={sec.t}>
              <h3>
                {name(i)}
                <button
                  type="button"
                  className="ar-art-t"
                  aria-label={t("Play from {at}", { at: clock(sec.t) })}
                  onClick={() => onPlay(sec.t)}
                >
                  {`▶ ${clock(sec.t)}`}
                </button>
              </h3>
              {manuscriptGroups(sec.paragraphs).map((group) => {
                const first = group.items[0];
                if (!first) return null;
                const key = `${first.t}-${first.kind ?? "p"}-${first.text.slice(0, 24)}`;
                if (group.kind === "one") return <div key={key}>{block(first)}</div>;
                const rows = group.items.map((p) => (
                  <li key={`${p.t}-${p.text.slice(0, 24)}`} {...held(p)}>
                    {words(p)}
                  </li>
                ));
                return group.kind === "points" ? <ul key={key}>{rows}</ul> : <ol key={key}>{rows}</ol>;
              })}
            </section>
          ))}
        </article>
      </div>
    </div>
  );
}
