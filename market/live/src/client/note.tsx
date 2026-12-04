import { Sigil } from "@pol/ui-kit/figures";
import type { MenuItem } from "@pol/ui-kit/menu";
import { Unsent } from "@pol/ui-kit/unsent";
import { Link2, MessageSquareReply } from "lucide-react";
import type { ReactNode } from "react";
import type { Thought } from "../model.ts";
import type { LiveProps, T } from "./face.ts";
import { slotClass } from "./lib/seats.ts";
import { Like, More, mineOf, Quote, Tags, useWho } from "./parts.tsx";

/** A view as named beside someone's words: its name and its colour slot. */
export interface Lean {
  readonly name: string;
  readonly slot: number;
}

/** What a person does to a thought from its note: like it, answer it, and (those who moderate) the menu `items` and picking it as a repeat's original. */
export interface NoteActs {
  readonly onLike: (on: boolean) => () => void;
  readonly onDiffer?: (() => void) | undefined;
  readonly onPick?: (() => void) | undefined;
  readonly items?: readonly MenuItem[];
}

/** The people `who`, as small sigils that overlap, `most` at most and then how many more. */
export function Faces({
  who,
  most = 6,
  size = 28,
}: {
  readonly who: readonly string[];
  readonly most?: number;
  readonly size?: number;
}): ReactNode {
  const more = who.length - Math.min(who.length, most);
  return (
    <span className="lv-faces" aria-hidden="true">
      {who.slice(0, most).map((did) => (
        <span key={did} className="lv-av sm">
          <Sigil value={did} size={size} />
        </span>
      ))}
      {more > 0 ? <span className="lv-av sm more">+{more}</span> : null}
    </span>
  );
}

/**
 * The foot of a note: the writer's sigil and name with their marks, then the like, 我有不同看法 (for who may answer,
 * on others' thoughts), and what those who moderate may do.
 */
export function Foot({
  a,
  me,
  still,
  onLike,
  onDiffer,
  onPick,
  items = [],
  useName,
  t,
}: NoteActs & {
  readonly a: Thought;
  readonly me: string;
  readonly still: boolean;
  readonly useName: LiveProps["useName"];
  readonly t: T;
}): ReactNode {
  const name = useWho(a, useName, t);
  const mine = mineOf(a, me);
  return (
    <div className="lv-note-ft">
      <span className="lv-av sm" aria-hidden="true">
        <Sigil value={a.by} size={24} />
      </span>
      <span className="lv-who" dir="auto">
        {name}
      </span>
      <Tags a={a} mine={mine} t={t} />
      <Unsent pending={a.pending} />
      <span className="lv-note-acts">
        <Like a={a} me={me} still={still} onLike={onLike} t={t} />
        {onDiffer && !mine && !still ? (
          <button
            type="button"
            className="lv-act lv-differ"
            aria-label={t("I see it differently")}
            title={t("I see it differently")}
            onClick={onDiffer}
          >
            <MessageSquareReply size={16} aria-hidden="true" />
          </button>
        ) : null}
        {onPick ? (
          <button type="button" className="lv-act lv-pick" onClick={onPick}>
            <Link2 size={16} aria-hidden="true" />
            {t("Pick as the original")}
          </button>
        ) : null}
        {items.length ? <More items={items} t={t} /> : null}
      </span>
    </div>
  );
}

function Answer({
  a,
  lean,
  useName,
  t,
}: {
  readonly a: Thought;
  readonly lean: Lean | undefined;
  readonly useName: LiveProps["useName"];
  readonly t: T;
}): ReactNode {
  const name = useWho(a, useName, t);
  return (
    <li>
      <span className="lv-av sm" aria-hidden="true">
        <Sigil value={a.by} size={24} />
      </span>
      <div className="lv-answer">
        <span className="lv-answer-by">
          <b dir="auto">{name}</b>
          <span>{t("replied", { $ctx: "Reply on a note: follows the replier's name" })}</span>
          {lean ? (
            <span className={`lv-vpill ${slotClass(lean.slot)}`} dir="auto">
              <i aria-hidden="true" />
              {lean.name}
            </span>
          ) : null}
        </span>
        <p dir="auto">{a.text}</p>
      </div>
    </li>
  );
}

/**
 * One thought as a sticky note on 观点: the thought it answers when that one is not on the same wall (`quote`), its
 * words, its foot (Foot), `children` (the box to answer it), and the thoughts that answer it (`answers`), each with
 * the view its writer leans to when `leanOf` names one.
 */
export function Note({
  a,
  quote,
  onQuote,
  answers = [],
  leanOf,
  children,
  ...foot
}: NoteActs & {
  readonly a: Thought;
  readonly me: string;
  readonly still: boolean;
  readonly quote?: Thought | null | undefined;
  readonly onQuote?: (() => void) | undefined;
  readonly answers?: readonly Thought[];
  readonly leanOf: (by: string) => Lean | undefined;
  readonly children?: ReactNode;
  readonly useName: LiveProps["useName"];
  readonly t: T;
}): ReactNode {
  const { me, useName, t } = foot;
  return (
    <li className={`lv-note${mineOf(a, me) ? " mine" : ""}`}>
      {quote === undefined ? null : <Quote of={quote} onGo={onQuote} useName={useName} t={t} />}
      <p dir="auto">{a.text}</p>
      <Foot a={a} {...foot} />
      {children}
      {answers.length ? (
        <ul className="lv-answers">
          {answers.map((x) => (
            <Answer key={x.id} a={x} lean={leanOf(x.by)} useName={useName} t={t} />
          ))}
        </ul>
      ) : null}
    </li>
  );
}
