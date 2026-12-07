import { fmt } from "@pol/ui/helpers";
import { Sigil } from "@pol/ui-kit/figures";
import { Menu, type MenuItem } from "@pol/ui-kit/menu";
import { Unsent } from "@pol/ui-kit/unsent";
import { CornerDownRight, Ellipsis, EyeOff, Link2, MessageSquareReply, Reply, ThumbsUp } from "lucide-react";
import type { ReactNode } from "react";
import { type LiveCity, type LiveEvent, type Placed, type Thought, UNDECIDED, type ViewDoc } from "../model.ts";
import { hemicycle, slotClass } from "./lib/seats.ts";
import type { LiveProps, RoomProps, T } from "./page.tsx";

type Run = (act: () => Promise<unknown>) => () => void;

export const runner =
  (toast: LiveProps["toast"]): Run =>
  (act) =>
  () =>
    void act().catch((x: unknown) => toast(x instanceof Error ? x.message : String(x), true));

export const clockOf = (e: LiveEvent, at: number): string => (Number.isNaN(new Date(at).getTime()) ? "" : fmt.clock(at, e.tz));

export function SeatsSvg({
  placed,
  ring = false,
  label = "",
}: {
  readonly placed: Placed;
  readonly ring?: boolean;
  readonly label?: string;
}): ReactNode {
  const h = hemicycle(placed.total);
  const r = h.r.toFixed(1);
  const dots: ReactNode[] = [];
  let at = 0;
  for (const b of placed.seats) {
    const mine = ring && placed.mine !== null && b.key === placed.mine ? at + Math.floor(b.n / 2) : -1;
    for (let k = 0; k < b.n && at < h.seats.length; k++, at++) {
      const s = h.seats[at];
      if (!s) break;
      const x = s.x.toFixed(1);
      const y = s.y.toFixed(1);
      dots.push(<circle key={at} className={b.key === UNDECIDED ? "u" : slotClass(b.slot)} cx={x} cy={y} r={r} />);
      if (at === mine) dots.push(<circle key={`me${at}`} className="me" cx={x} cy={y} r={(h.r + 3.6).toFixed(1)} />);
    }
  }
  return (
    <svg className="lv-hemi" viewBox={`0 0 ${h.w} ${h.h}`} role="img" aria-label={label}>
      {dots}
    </svg>
  );
}

export function Mini({ placed }: { readonly placed: Placed }): ReactNode {
  return (
    <span style={{ display: "contents" }}>
      <span className="lv-mini" aria-hidden="true">
        {placed.seats
          .filter((b) => b.n > 0)
          .map((b) => (
            <i key={String(b.key)} className={b.key === UNDECIDED ? "u" : slotClass(b.slot)} style={{ flex: b.n }} />
          ))}
      </span>
    </span>
  );
}

interface Thread {
  readonly onDiffer?: (() => void) | undefined;
  readonly quote?: Thought | null | undefined;
  readonly onQuote?: (() => void) | undefined;
}

export const mineOf = (a: Thought, me: string): boolean => a.mine === true || (me !== "" && a.by === me);

export function useWho(a: Thought | null, useName: LiveProps["useName"], t: T): string {
  const name = useName(a && !a.anon ? a.by : "");
  return a?.anon ? t("Anonymous") : (name ?? "");
}

export const quoteOf = (shown: ReadonlyMap<string, Thought>, a: Thought): Thought | null | undefined =>
  a.re === undefined ? undefined : (shown.get(a.re) ?? null);

export function Quote({
  of,
  onGo,
  useName,
  t,
}: {
  readonly of: Thought | null;
  readonly onGo: (() => void) | undefined;
  readonly useName: LiveProps["useName"];
  readonly t: T;
}): ReactNode {
  const name = useWho(of, useName, t);
  if (!of) return <div className="lv-re gone">{t("The thought this replies to is no longer shown")}</div>;
  const body = (
    <>
      <Reply size={14} aria-hidden="true" />
      <span className="lv-re-who" dir="auto">
        {t("Replying to {name}", { name })}
      </span>
      <span className="lv-re-tx" dir="auto">
        {of.text}
      </span>
    </>
  );
  return onGo ? (
    <button type="button" className="lv-re" onClick={onGo}>
      {body}
    </button>
  ) : (
    <div className="lv-re">{body}</div>
  );
}

export function Tags({ a, mine, t }: { readonly a: Thought; readonly mine: boolean; readonly t: T }): ReactNode {
  return (
    <>
      {a.own ? null : <span className="lv-chip">{t("Host", { $ctx: "Tag: this thought was written by the event host" })}</span>}
      {mine ? <span className="lv-tag">{t("You", { $ctx: "Tag: this is a thought I wrote" })}</span> : null}
      {a.mark ? (
        <span className="lv-chip lv-mark">
          {a.mark === "off"
            ? t("Off-topic", { $ctx: "Tag: the host marked this thought as off-topic" })
            : t("Repeat", { $ctx: "Tag: the host marked this thought as a duplicate of another" })}
        </span>
      ) : null}
    </>
  );
}

export function Like({
  a,
  me,
  still,
  onLike,
  t,
}: {
  readonly a: Thought;
  readonly me: string;
  readonly still: boolean;
  readonly onLike: (on: boolean) => () => void;
  readonly t: T;
}): ReactNode {
  const liked = a.liked === true || (me !== "" && a.likes.has(me));
  return mineOf(a, me) || still ? (
    <span className="lv-like st" role="img" aria-label={t("{n, plural, one {# like} other {# likes}}", { n: a.ups })}>
      <ThumbsUp size={17} aria-hidden="true" />
      {a.ups}
    </span>
  ) : (
    <button
      type="button"
      className={`lv-like${liked ? " on" : ""}`}
      aria-pressed={liked}
      aria-label={t("{n, plural, one {# like} other {# likes}}", { n: a.ups })}
      onClick={onLike(!liked)}
    >
      <ThumbsUp size={17} aria-hidden="true" />
      {a.ups}
    </button>
  );
}

export function More({ items, t }: { readonly items: readonly MenuItem[]; readonly t: T }): ReactNode {
  return (
    <Menu
      tone="warm"
      items={[...items]}
      trigger={
        <button type="button" className="lv-act lv-more-acts" aria-label={t("Mark this thought")}>
          <Ellipsis size={16} aria-hidden="true" />
        </button>
      }
    />
  );
}

export interface Marking {
  readonly pick: string;
  readonly marksOf: (a: Thought) => MenuItem[];
  readonly pickOf: (a: Thought) => (() => void) | undefined;
}

export function markingOf(
  { e, mark, unmark, actions, t }: Pick<RoomProps, "e" | "mark" | "unmark" | "actions" | "t">,
  marking: boolean,
  picking: string,
  run: Run,
): Marking {
  const pick = marking ? picking : "";
  return {
    pick,
    marksOf: (a) =>
      !marking || pick
        ? []
        : a.mark
          ? [{ label: t("Remove mark"), onSelect: run(() => unmark(e.id, a.id)) }]
          : [
              { label: t("Mark as off-topic"), onSelect: run(() => mark(e.id, a.id, "off")) },
              { label: t("Mark as a repeat…"), onSelect: () => actions.setPick(e.id, a.id) },
            ],
    pickOf: (a) =>
      pick && a.id !== pick
        ? run(async () => {
            actions.setPick(e.id, "");
            await mark(e.id, pick, "dup", a.id);
          })
        : undefined,
  };
}

export function Picking({ onCancel, t }: { readonly onCancel: () => void; readonly t: T }): ReactNode {
  return (
    <div className="lv-picking" role="status">
      <span>{t("Pick the thought it repeats")}</span>
      <button type="button" className="lv-btn quiet sm" onClick={onCancel}>
        {t("Cancel")}
      </button>
    </div>
  );
}

export function Slip({
  a,
  me,
  mySeat = "",
  ended,
  still = ended,
  time,
  arrive = false,
  hit = false,
  mod,
  onLike,
  onHide,
  onDiffer,
  quote,
  onQuote,
  anchor,
  children,
  marks = [],
  same,
  onPick,
  useName,
  t,
}: Thread & {
  readonly a: Thought;
  readonly me: string;
  readonly mySeat?: string;
  readonly ended: boolean;
  readonly still?: boolean;
  readonly time?: string;
  readonly arrive?: boolean;
  readonly hit?: boolean;
  readonly mod: boolean;
  readonly onLike: (on: boolean) => () => void;
  readonly onHide: () => void;
  readonly anchor?: (node: HTMLLIElement | null) => void;
  readonly children?: ReactNode;
  readonly marks?: readonly MenuItem[];
  readonly same?: Thought | undefined;
  readonly onPick?: (() => void) | undefined;
  readonly useName: LiveProps["useName"];
  readonly t: T;
}): ReactNode {
  const name = useWho(a, useName, t);
  const mine = mineOf(a, me);
  return (
    <li ref={anchor} className={`lv-slip${mine ? " mine" : ""}${arrive ? " arrive" : ""}${hit ? " hit" : ""}`}>
      <span className="lv-av" aria-hidden="true">
        <Sigil value={a.by} size={40} />
      </span>
      <div className="lv-post">
        <div className="lv-by">
          <span className="lv-who" dir="auto">
            {name}
          </span>
          <Tags a={a} mine={mine} t={t} />
          {time ? (
            <>
              <span className="lv-dotsep" aria-hidden="true">
                ·
              </span>
              <time className="lv-time">{time}</time>
            </>
          ) : null}
          <Unsent pending={a.pending} />
        </div>
        {quote === undefined ? null : <Quote of={quote} onGo={onQuote} useName={useName} t={t} />}
        <p dir="auto">{a.text}</p>
        {same ? (
          <blockquote className="lv-dup" dir="auto">
            <CornerDownRight size={14} aria-hidden="true" />
            <span className="visually-hidden">{t("Repeats:")}</span>
            {same.text}
          </blockquote>
        ) : null}
        <div className="lv-acts">
          <Like a={a} me={me} still={still} onLike={onLike} t={t} />
          {onDiffer && !mine && !still ? (
            <button type="button" className="lv-act lv-differ" onClick={onDiffer}>
              <MessageSquareReply size={16} aria-hidden="true" />
              {t("I see it differently")}
            </button>
          ) : null}
          {mod ? (
            <button type="button" className="lv-act" onClick={onHide}>
              <EyeOff size={16} aria-hidden="true" />
              {t("Hide")}
            </button>
          ) : null}
          {onPick ? (
            <button type="button" className="lv-act lv-pick" onClick={onPick}>
              <Link2 size={16} aria-hidden="true" />
              {t("Pick as the original")}
            </button>
          ) : null}
          {marks.length ? <More items={marks} t={t} /> : null}
        </div>
        {children}
      </div>
    </li>
  );
}

const ARC_R = 84;
const ARC_X = 100;
const ARC_Y = 100;
const arcX = (angle: number, r = ARC_R): string => (ARC_X + r * Math.cos(angle)).toFixed(2);
const arcY = (angle: number, r = ARC_R): string => (ARC_Y - r * Math.sin(angle)).toFixed(2);
const arcPath = (from: number, to: number): string => `M ${arcX(from)} ${arcY(from)} A ${ARC_R} ${ARC_R} 0 0 1 ${arcX(to)} ${arcY(to)}`;

const nameOf = (view: ViewDoc | null): Map<number, string> => new Map((view ? view.views : []).map((v) => [v.id, v.name]));

export function Arc({ placed, view, t }: { readonly placed: Placed; readonly view: ViewDoc | null; readonly t: T }): ReactNode {
  const total = placed.total;
  if (!total) return null;
  const blocks = placed.seats.filter((b) => b.n > 0);
  const gap = blocks.length > 1 ? 0.05 : 0;
  const name = nameOf(view);
  const label = fmt.list(
    blocks.map((b) =>
      b.key === UNDECIDED
        ? t("Undecided {n, plural, one {# person} other {# people}}", { n: b.n })
        : t("{name} {n, plural, one {# person} other {# people}}", { name: name.get(b.key) || "", n: b.n }),
    ),
  );
  let from = Math.PI;
  const bands = blocks.map((b, i) => {
    const span = (Math.PI * b.n) / total;
    const half = Math.min(gap / 2, span / 4);
    const start = from - (i === 0 ? 0 : half);
    const end = from - span + (i === blocks.length - 1 ? 0 : half);
    from -= span;
    return { b, d: arcPath(start, end), mid: (start + end) / 2 };
  });
  const mine = bands.find((x) => placed.mine !== null && x.b.key === placed.mine);
  return (
    <div className="lv-arc">
      <svg viewBox="0 0 200 108" role="img" aria-label={label}>
        <path className="lv-arc-bed" d={arcPath(Math.PI, 0)} />
        {bands.map((x) => (
          <path key={String(x.b.key)} className={`lv-arc-band ${x.b.key === UNDECIDED ? "u" : slotClass(x.b.slot)}`} d={x.d} />
        ))}
        {mine ? <circle className="lv-arc-me" cx={arcX(mine.mid)} cy={arcY(mine.mid)} r={4.5} /> : null}
      </svg>
      <span className="lv-arc-n" aria-hidden="true">
        <b>{total}</b>
        <span>{t("people", { $ctx: "Center of the semicircle chart: how many people took a stance" })}</span>
      </span>
    </div>
  );
}

export function Legend({ placed, view, t }: { readonly placed: Placed; readonly view: ViewDoc | null; readonly t: T }): ReactNode {
  const name = nameOf(view);
  const shown = placed.seats.filter((b) => b.n > 0 && b.key !== UNDECIDED);
  const empty = placed.views.filter((v) => v.n === 0 && !shown.some((b) => b.key === v.id)).map((v) => ({ key: v.id, slot: v.slot, n: 0 }));
  const blocks = [...shown, ...empty, ...placed.seats.filter((b) => b.n > 0 && b.key === UNDECIDED)];
  if (!blocks.length) return null;
  return (
    <ul className="lv-legend">
      {blocks.map((b) => (
        <li key={String(b.key)} className={b.key === UNDECIDED ? "u" : slotClass(b.slot)}>
          <i aria-hidden="true" />
          <span dir="auto">
            {b.key === UNDECIDED ? t("Undecided", { $ctx: "Legend: people not yet placed in any opinion" }) : name.get(b.key) || ""}
          </span>
          {placed.mine !== null && b.key === placed.mine ? (
            <span className="lv-tag">{t("You", { $ctx: "Tag: I belong to this opinion" })}</span>
          ) : null}
          <b>{b.n}</b>
        </li>
      ))}
    </ul>
  );
}

export function Off({
  e,
  city,
  ai,
  t,
}: {
  readonly e: LiveEvent;
  readonly city: LiveCity;
  readonly ai: boolean;
  readonly t: T;
}): ReactNode {
  if (city.id === "" || city.id !== e.polis || !city.resident) return null;
  const text = t("{city} hasn’t turned on {what}.", {
    city: city.name,
    what: t("opinion summaries", { $ctx: "Feature name: at the event, a large model sums up everyone's thoughts into a few opinions" }),
    $note: "city is the city's name; what is the feature's name (AI, transcription, badge drawing, …)",
  });
  const href = ai && city.manage ? "/embassy/foundations/keys" : "";
  return (
    <p className="meta city-off lv-off">
      {text}
      {href ? (
        <>
          {" "}
          <a className="link" href={href}>
            {`${t("Set Up", { $ctx: "Link: go to the Embassy to set up the key for this city" })} ›`}
          </a>
        </>
      ) : null}
    </p>
  );
}
