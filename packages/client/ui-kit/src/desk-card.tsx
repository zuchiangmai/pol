import type { ReactNode } from "react";
import "./desk-card.css";

export interface DeskCardProps {
  /** True paints the card in its app's colours, which the desktop's place gives as --c and --l. */
  readonly tinted?: boolean;
  /** True stands the card's parts side by side: for a place wider than it is tall. */
  readonly split?: boolean;
  readonly children: ReactNode;
}

/** What an app draws into its place on the desktop (`desk.card`): one lead, and after it a few rows. */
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
