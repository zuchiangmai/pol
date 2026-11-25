// What the ways in share, drawn as the upgrade's guide draws its own (owner
// 2026-11-22: 「看看我们精心设计的旧账户到新账户的过程，来画它的新UI」): one
// thing a screen and one main button; the person's card, so they see who they
// are or are about to be; and what happens out of sight (keys made, the
// directory asked, records taken) as rows that each tick themselves off, under
// a progress in parts. The city's mark heads the first and the last screen.
//
//   Stages     新建身份's four parts at the top: 名字, 建立, 恢复密钥, 入城
//   CityMark   the city's sigil, large
//   WhoCard    a person's card: their sigil, name and the line under it, rows after
//   Rows       what is being done, one row a step, each with how it stands
//   DoneHead   the last screen's head: the city's mark and a tick before the words

import { Sigil } from "@pol/ui-kit/tree";
import type { CSSProperties, ReactNode } from "react";
import "./journey.css";

/** The class and place of a part that comes in after what is before it on its screen: the `i`-th. */
export function enter(i: number, className = ""): { className: string; style: CSSProperties } {
  return { className: className === "" ? "jr-in" : `${className} jr-in`, style: { "--jr-i": i } as CSSProperties };
}

/** One domain's words: a source sentence in, the person's words out. */
type Say = (key: string, params?: Readonly<Record<string, unknown>>) => string;

/** 注册's parts, in the person's words. */
export function stageNames(t: Say): Readonly<Record<Stage, string>> {
  return { name: t("名字"), make: t("创建"), key: t("恢复密钥"), join: t("入城") };
}

/** 新建身份's parts, in order. */
export type Stage = "name" | "make" | "key" | "join";
const STAGES: readonly Stage[] = ["name", "make", "key", "join"];

export interface StagesProps {
  /** The part the person is in. */
  readonly at: Stage;
  /** How far into it, from 0 to 1 (the parts before it are full). */
  readonly part?: number;
  /** Each part's name, in the person's words. */
  readonly names: Readonly<Record<Stage, string>>;
  readonly label: string;
}

/** The parts of 新建身份 at the top of each of its screens: where the person is, and how many are left. */
export function Stages({ at, part = 0.5, names, label }: StagesProps): ReactNode {
  const now = STAGES.indexOf(at);
  const fill = (i: number): number => (i < now ? 1 : i === now ? Math.max(0, Math.min(1, part)) : 0);
  const percent = Math.round((100 * (now + Math.max(0, Math.min(1, part)))) / STAGES.length);
  return (
    <div className="jr-stages">
      <div className="jr-segs" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
        {STAGES.map((s, i) => (
          <span key={s} className={i === now ? "jr-seg live" : "jr-seg"}>
            <span className="jr-fill" style={{ transform: `scaleX(${fill(i)})` }} />
          </span>
        ))}
      </div>
      <ol className="jr-names">
        {STAGES.map((s, i) => (
          <li key={s} className={i === now ? "on" : i < now ? "done" : undefined} aria-current={i === now ? "step" : undefined}>
            {names[s]}
          </li>
        ))}
      </ol>
    </div>
  );
}

/** The city's sigil, large: the head of the first screen and of the last. */
export function CityMark({ did, pop = false }: { readonly did: string; readonly pop?: boolean }): ReactNode {
  return (
    <div className={pop ? "jr-crest jr-pop" : "jr-crest jr-in"}>
      <span className="jr-crest-mark">
        <Sigil value={did === "" ? "pol" : did} size={64} />
      </span>
    </div>
  );
}

export interface WhoCardProps {
  /** What the sigil is drawn from: the person's DID, or the name they are typing while they have none yet. */
  readonly mark: string;
  readonly name: string;
  /** The line under the name: their handle, or what they are. */
  readonly line?: string;
  /** Rows after the head: [label, value]. */
  readonly rows?: readonly (readonly [string, ReactNode])[];
  readonly i?: number;
}

/** A person's card, as the upgrade shows the old identity: who they are, and what the city knows of them. */
export function WhoCard({ mark, name, line, rows = [], i = 1 }: WhoCardProps): ReactNode {
  return (
    <div {...enter(i, "jr-card")}>
      <div className="jr-who">
        <span className="jr-mark">
          <Sigil value={mark === "" ? "pol" : mark} size={52} />
        </span>
        <div className="jr-who-text">
          <div className="jr-name">{name}</div>
          {line ? <div className="jr-sub">{line}</div> : null}
        </div>
      </div>
      {rows.map(([label, value]) => (
        <div className="jr-row" key={label}>
          <span>{label}</span>
          <span className="jr-val">{value}</span>
        </div>
      ))}
    </div>
  );
}

/** How one row stands. */
export type RowState = "done" | "doing" | "wait" | "bad";

export interface Row {
  readonly id: string;
  readonly label: string;
  /** A line under the label. */
  readonly note?: string;
  readonly state: RowState;
  /** What the row says of how it stands: 已生成, 正在登记, 等待中. */
  readonly text: string;
}

/** What is being done, one row a step: each ticks itself off. */
export function Rows({
  rows,
  label,
  i = 1,
  bar = true,
  calm = false,
}: {
  readonly rows: readonly Row[];
  readonly label: string;
  readonly i?: number;
  readonly bar?: boolean;
  readonly calm?: boolean;
}): ReactNode {
  const done = rows.filter((r) => r.state === "done").length;
  const doing = rows.some((r) => r.state === "doing") ? 0.5 : 0;
  const percent = rows.length === 0 ? 0 : Math.round((100 * (done + doing)) / rows.length);
  return (
    <>
      {bar ? (
        <div
          {...(calm
            ? { className: rows.length > 0 && done === rows.length ? "jr-bar done" : "jr-bar" }
            : enter(i, rows.length > 0 && done === rows.length ? "jr-bar done" : "jr-bar"))}
          role="progressbar"
          aria-label={label}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
        >
          {rows.map((r) => (
            <span key={r.id} className={r.state === "doing" ? "jr-seg live" : "jr-seg"}>
              <span className="jr-fill" style={{ transform: `scaleX(${r.state === "done" ? 1 : r.state === "doing" ? 0.5 : 0})` }} />
            </span>
          ))}
        </div>
      ) : null}
      <ul className="jr-card jr-rows" aria-live="polite">
        {rows.map((r, n) => (
          <li
            key={r.id}
            {...(calm
              ? { className: r.state === "bad" ? "jr-row bad" : "jr-row" }
              : enter(i + 1 + n, r.state === "bad" ? "jr-row bad" : "jr-row"))}
            data-row={r.id}
            data-state={r.state}
          >
            <span>
              {r.label}
              {r.note ? <small>{r.note}</small> : null}
            </span>
            <span className="jr-stat">
              <Pill state={r.state} text={r.text} calm={calm} />
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}

function Pill({ state, text, calm = false }: { readonly state: RowState; readonly text: string; readonly calm?: boolean }): ReactNode {
  if (state === "done")
    return (
      <span key="done" className={calm ? "jr-pill ok" : "jr-pill ok jr-pop"}>
        <span aria-hidden="true">✓</span>
        {text}
      </span>
    );
  if (state === "doing")
    return (
      <span key="doing" className="jr-doing">
        <span className="jr-spin" aria-hidden="true" />
        {text}
      </span>
    );
  if (state === "bad") return <span className="jr-bad">{text}</span>;
  return <span className="jr-pill">{text}</span>;
}

/** The last screen's head: the city's mark, and a tick before the words. */
export function DoneHead({ city, title }: { readonly city: string; readonly title: string }): ReactNode {
  return (
    <>
      <CityMark did={city} pop />
      <h2 className="jr-done-h jr-in">
        <span className="jr-tick jr-pop" aria-hidden="true">
          <svg
            aria-hidden="true"
            viewBox="0 0 12 12"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M2.6 6.3l2.3 2.3 4.5-4.9" />
          </svg>
        </span>
        <span>{title}</span>
      </h2>
    </>
  );
}
