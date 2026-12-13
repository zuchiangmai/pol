import type { Manuscript, ManuscriptPara } from "@pol/app-kit";
import type { CSSProperties, ReactNode } from "react";
import type { Deck } from "./lib/deck.ts";
import { manuscriptGroups, textRuns } from "./lib/edited.ts";
import { clock } from "./lib/tape.ts";
import type { T } from "./store.ts";

export type SlideView = (props: { readonly d: Deck | null; readonly i: number; readonly label: string; readonly t: T }) => ReactNode;

interface SheetProps {
  readonly article: Manuscript;
  readonly credits?: ReactNode;
  readonly title: string;
  readonly lang: string;
  readonly note: string;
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

export function ManuscriptSheet(props: SheetProps): ReactNode {
  const { article, title, lang, note, top, now, active, d, Slide, pageName, onPlay, onOpen, sectionRef, nowRef, t } = props;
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
      case "figure":
        return d ? (
          <figure>
            <Slide d={d} i={(p.slide ?? 1) - 1} label={p.text} t={t} />
            <figcaption>{p.text}</figcaption>
          </figure>
        ) : null;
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
          {article.lead ? <p className="lead">{article.lead}</p> : null}
          {note ? <p className="ar-ms-lang">{note}</p> : null}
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
