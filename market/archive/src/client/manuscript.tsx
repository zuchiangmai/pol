import type { Manuscript, ManuscriptPara } from "@pol/app-kit";
import { type CSSProperties, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { Archive, Block } from "../model.ts";
import type { Deck } from "./lib/deck.ts";
import { manuscriptGroups, textRuns } from "./lib/edited.ts";
import { nearWatch } from "./lib/near.ts";
import { Pic } from "./parts.tsx";
import type { ArchiveProps, T } from "./store.ts";

export type SlideView = (props: { readonly d: Deck | null; readonly i: number; readonly label: string; readonly t: T }) => ReactNode;

interface TextProps {
  readonly article: Manuscript;
  readonly deck: Block;
  readonly blocks: Archive["blocks"];
  readonly useFile: ArchiveProps["useFile"];
  readonly credits?: ReactNode;
  readonly heading?: ReactNode;
  readonly title?: string;
  readonly lang: string;
  readonly now?: number;
  readonly d: Deck | null;
  readonly Slide: SlideView;
  readonly pageName: (page: number) => string;
  readonly sectionRef?: (at: number) => (el: HTMLElement | null) => void;
  readonly nowRef?: (el: HTMLElement | null) => void;
  readonly t: T;
}

interface SheetProps extends TextProps {
  readonly title: string;
  readonly top: number;
  readonly active: number;
  readonly onPlay?: (at: number) => void;
  readonly onOpen: (at: number) => void;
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

function InlinePhoto(props: Parameters<typeof EventPhoto>[0]): ReactNode {
  const { w, h } = props.image;
  const box = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!box.current) return;
    const watch = nearWatch("900px 0px");
    watch.track(box.current, () => setVisible(true));
    return () => watch.stop();
  }, []);
  return visible ? <EventPhoto {...props} /> : <div ref={box} aria-hidden="true" style={{ aspectRatio: w && h ? w / h : 1.5 }} />;
}

export function ManuscriptText(props: TextProps): ReactNode {
  const { article, deck, blocks, useFile, title, lang, now, d, Slide, pageName, sectionRef, nowRef, t } = props;
  const Photo = title === undefined ? InlinePhoto : EventPhoto;
  const { inline, cover } = useMemo(() => articlePhotos(article, deck, blocks), [article, deck, blocks]);
  const name = (i: number): string => article.sections[i]?.title ?? pageName(article.sections[i]?.slide ?? 0);

  const counts = new Map<string, number>();
  const keyOf = (text: string) => {
    const count = counts.get(text) ?? 0;
    counts.set(text, count + 1);
    return `${count}:${text}`;
  };

  const held = (p: ManuscriptPara): { readonly className: string; readonly ref?: (el: HTMLElement | null) => void } =>
    p.t === now && nowRef ? { className: "now", ref: nowRef } : { className: "" };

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
        if (deck.publication) {
          const image = deck.publication.figures.find((f) => f.slide === p.slide);
          return (
            <figure>
              {image ? (
                <Pic
                  useFile={useFile}
                  b={{ pic: image.cid, picType: image.type }}
                  alt={p.text}
                  loading="lazy"
                  width={image.w}
                  height={image.h}
                />
              ) : null}
              <figcaption>{p.text}</figcaption>
            </figure>
          );
        }
        if (p.photo !== undefined) {
          const image = inline.get(p);
          return image ? <Photo image={image} caption={p.text} useFile={useFile} /> : null;
        }
        return (d || title === undefined) && p.slide !== undefined ? (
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
    <article className="ar-ms-text" lang={lang || undefined}>
      {props.heading ?? (title !== undefined ? <h2>{article.title ?? title}</h2> : null)}
      {props.credits}
      {cover ? <Photo image={cover} caption={cover.title} useFile={useFile} /> : null}
      {article.lead ? <p className="lead">{article.lead}</p> : null}
      {article.sections.map((sec, i) => (
        <section key={keyOf(`${sec.t}-${sec.slide}-${sec.title}`)} ref={sectionRef?.(sec.t)} data-t={deck.publication ? undefined : sec.t}>
          {deck.publication && !sec.title ? null : <h3>{name(i)}</h3>}
          {manuscriptGroups(sec.paragraphs).map((group) => {
            const first = group.items[0];
            if (!first) return null;
            const key = keyOf(`${first.t}-${first.kind ?? "p"}-${first.text.slice(0, 24)}`);
            if (group.kind === "one") return <div key={key}>{block(first)}</div>;
            const rows = group.items.map((p) => (
              <li key={keyOf(`${p.t}-${p.text.slice(0, 24)}`)} {...held(p)}>
                {words(p)}
              </li>
            ));
            return group.kind === "points" ? <ul key={key}>{rows}</ul> : <ol key={key}>{rows}</ol>;
          })}
        </section>
      ))}
    </article>
  );
}

export function ManuscriptSheet(props: SheetProps): ReactNode {
  const { article, top, active, pageName, onOpen, t } = props;
  const name = (i: number): string => article.sections[i]?.title ?? pageName(article.sections[i]?.slide ?? 0);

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
            </button>
          ))}
        </nav>
        <ManuscriptText {...props} />
      </div>
    </div>
  );
}
