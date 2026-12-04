import type { CSSProperties, ReactNode } from "react";
import { Icon } from "./figures.tsx";
import "./desk-card.css";

/**
 * An app's mark as the home hands it to the app's widget: the sprite's name (`icon`), the class that gives a
 * picture its ground (`ground`), and for a plain icon the colours of its ground (`c`) and ink (`l`).
 */
export interface DeskMark {
  readonly icon: string;
  readonly ground: string;
  readonly colors?: { readonly c: string; readonly l: string } | undefined;
}

export interface DeskHeadProps {
  /** The app's mark, drawn small before the name: the home passes it to every widget (`mark`). */
  readonly mark: DeskMark;
  /** The widget's name: the home passes it too (`name`). */
  readonly name: string;
  /** Where pressing the head goes: the app, or the page of what the widget shows. */
  readonly href: string;
  /** What the head says on its right: a count, a scope, a link to all. */
  readonly aside?: ReactNode;
  /** True draws the head in light ink, for a widget whose picture fills it. */
  readonly light?: boolean;
}

/** A widget's head: its app's mark and its own name, with what it adds on the right. No words stand for the app. */
export function DeskHead({ mark, name, href, aside, light = false }: DeskHeadProps): ReactNode {
  const ground = mark.colors ? ({ "--c": mark.colors.c, "--l": mark.colors.l } as CSSProperties) : undefined;
  return (
    <div className="dc-head" data-light={light ? "" : undefined}>
      <a className="dc-head-name" href={href}>
        <span className={`dc-mark ${mark.ground}`} style={ground} aria-hidden="true">
          <Icon name={mark.icon} />
        </span>
        <span className="dc-head-title">{name}</span>
      </a>
      {aside ? <span className="dc-head-aside">{aside}</span> : null}
    </div>
  );
}

/** A widget's last line: a wide, quiet link to everything it shows a part of. */
export function DeskMore({ href, children }: { readonly href: string; readonly children: ReactNode }): ReactNode {
  return (
    <a className="dc-more" href={href}>
      {children}
      <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
        <path d="M7 4l5 5-5 5" />
      </svg>
    </a>
  );
}

export interface DeskCardProps {
  /** True paints the card in its app's colours, which the desktop's place gives as --c and --l. */
  readonly tinted?: boolean;
  /** True stands the card's parts side by side: for a place wider than it is tall. */
  readonly split?: boolean;
  readonly children: ReactNode;
}

/** What an app's widget draws on the home (`desk.widget`): one lead, and after it a few rows. */
export function DeskCard({ tinted = false, split = false, children }: DeskCardProps): ReactNode {
  return (
    <div className="dc" data-tinted={tinted ? "" : undefined} data-split={split ? "" : undefined}>
      {children}
    </div>
  );
}

export interface DeskCardLeadProps {
  /** Where pressing the lead goes: the page of what it says. */
  readonly href: string;
  /** The address of a picture drawn above the words; none draws none. */
  readonly cover?: string | undefined;
  /** A short line over the rest: a day, a state. */
  readonly kicker?: string | undefined;
  /** The one figure the card is read for at a glance: a time, a count. */
  readonly figure?: string | undefined;
  /** What it is, in two lines at most. */
  readonly title?: string | undefined;
  /** Running words, for a card that says a text and not a thing. */
  readonly body?: string | undefined;
  /** One quiet line under the rest: a place, a time. */
  readonly meta?: string | undefined;
}

/** The one thing a card says first; each part given is drawn, in this order. */
export function DeskCardLead({ href, cover, kicker, figure, title, body, meta }: DeskCardLeadProps): ReactNode {
  return (
    <a className="dc-lead" href={href}>
      {cover ? <img className="dc-cover" src={cover} alt="" loading="lazy" /> : null}
      {kicker ? <span className="dc-kicker">{kicker}</span> : null}
      <span className="dc-said">
        {figure ? <span className="dc-figure">{figure}</span> : null}
        {title ? <span className="dc-title">{title}</span> : null}
        {body ? <span className="dc-body">{body}</span> : null}
        {meta ? <span className="dc-meta">{meta}</span> : null}
      </span>
    </a>
  );
}

/** One row after a card's lead: what it is, and a quiet note beside it. */
export interface DeskCardRow {
  readonly key: string;
  readonly href: string;
  readonly title: string;
  readonly note?: string | undefined;
}

/** The rows after a card's lead; none draws nothing. */
export function DeskCardRows({ rows }: { readonly rows: readonly DeskCardRow[] }): ReactNode {
  if (rows.length === 0) return null;
  return (
    <div className="dc-rows">
      {rows.map((row) => (
        <a key={row.key} className="dc-row" href={row.href}>
          <span className="dc-row-title">{row.title}</span>
          {row.note ? <span className="dc-meta">{row.note}</span> : null}
        </a>
      ))}
    </div>
  );
}
