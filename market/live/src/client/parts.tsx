// The pieces 现场's page and its boxes elsewhere share: the way back, the
// seats and the small strip of views, a thought on its slip, and the city's
// line when it makes no summary. V0.2's markup and class names (live.css).
// Each is given props and nothing else.

import { fmt } from "@pol/ui/helpers";
import { Unsent } from "@pol/ui-kit/unsent";
import { ChevronLeft, ThumbsUp } from "lucide-react";
import type { ReactNode } from "react";
import { type LiveCity, type LiveEvent, type Placed, type Thought, UNDECIDED, type ViewDoc } from "../model.ts";
import type { LiveProps, T } from "./face.ts";
import { hemicycle, slotClass } from "./lib/seats.ts";

/** Runs an action; what it throws (in the person's words already) is said at the foot of the page. */
export type Run = (act: () => Promise<unknown>) => () => void;
export const runner =
  (toast: LiveProps["toast"]): Run =>
  (act) =>
  () =>
    void act().catch((x: unknown) => toast(x instanceof Error ? x.message : String(x), true));

/** The way back: to the desktop, or to an address of the page. */
export function Back({ href, t }: { readonly href?: string; readonly t: T }): ReactNode {
  return href === undefined ? (
    <button type="button" className="lv-ib" data-home="" aria-label={t("返回桌面")}>
      <ChevronLeft size={18} aria-hidden="true" />
    </button>
  ) : (
    <a className="lv-ib" href={href} aria-label={t("返回")}>
      <ChevronLeft size={18} aria-hidden="true" />
    </a>
  );
}

/** The seats as one dot a person, each block in its view's colour; `ring` circles the person's own seat. */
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
    // The person sits in the middle of their block.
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

/** The seats of the whole room, named for a screen reader by how many sit with each view. */
export function Seats({
  placed,
  view,
  ring,
  t,
}: {
  readonly placed: Placed;
  readonly view: ViewDoc | null;
  readonly ring: boolean;
  readonly t: T;
}): ReactNode {
  if (!placed.total) return null;
  const name = new Map((view ? view.views : []).map((v) => [v.id, v.name]));
  const label = fmt.list(
    placed.seats
      .filter((b) => b.n > 0)
      .map((b) => (b.key === UNDECIDED ? t("未定 {n} 人", { n: b.n }) : t("{name} {n} 人", { name: name.get(b.key) || "", n: b.n }))),
  );
  return (
    <span style={{ display: "contents" }}>
      <SeatsSvg placed={placed} ring={ring} label={label} />
    </span>
  );
}

/** The small strip: how many lean to each view, and how many to none, now. */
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

/**
 * One thought on its slip. The like is the count; pressed again it is taken back. The person's own carries 你 and only
 * the count, as does every thought once the event is over; those who moderate it have 隐藏.
 */
export function Slip({
  a,
  me,
  ended,
  mod,
  onLike,
  onHide,
  useName,
  t,
}: {
  readonly a: Thought;
  readonly me: string;
  readonly ended: boolean;
  readonly mod: boolean;
  readonly onLike: (on: boolean) => () => void;
  readonly onHide: () => void;
  readonly useName: LiveProps["useName"];
  readonly t: T;
}): ReactNode {
  const name = useName(a.by);
  const mine = me !== "" && a.by === me;
  const liked = me !== "" && a.likes.has(me);
  return (
    <li className="lv-slip">
      <p dir="auto">{a.text}</p>
      <div className="lv-by">
        {mine ? <span className="lv-tag">{t("你", { $ctx: "小标记：这是我写的想法" })}</span> : <span>{name}</span>}
        <Unsent pending={a.pending} />
        <span className="lv-rt">
          {mod && !ended ? (
            <button type="button" className="lv-btn quiet sm" onClick={onHide}>
              {t("隐藏")}
            </button>
          ) : null}
          {mine || ended ? (
            // biome-ignore lint/a11y/useAriaPropsSupportedByRole: the count is read out as how many liked it, as V0.2's page read it
            <span className="lv-like st" aria-label={t("{n} 个赞", { n: a.ups })}>
              <ThumbsUp size={16} aria-hidden="true" />
              {a.ups}
            </span>
          ) : (
            <button
              type="button"
              className={`lv-like${liked ? " on" : ""}`}
              aria-pressed={liked}
              aria-label={t("点赞")}
              onClick={onLike(!liked)}
            >
              <ThumbsUp size={16} aria-hidden="true" />
              {a.ups}
            </button>
          )}
        </span>
      </div>
    </li>
  );
}

/**
 * The city's line when it makes no summary of the room: said to those who live in the event's city; for one who sets
 * its keys, with the way to them, where the city's host runs the AI service that takes the key (`ai`).
 */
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
  const text = t("{city}尚未启用{what}", {
    city: city.name,
    what: t("观点归纳", { $ctx: "功能的名字：现场让大模型把大家写的想法归纳成几种观点" }),
    $note: "city 是城的名字，what 是功能的名字（设计助手、转写、画纪念章……）",
  });
  const href = ai && city.manage ? `/embassy/${city.id}/foundations/keys` : "";
  return (
    <p className="meta city-off lv-off">
      {text}
      {href ? (
        <>
          {" "}
          <a className="link" href={href}>
            {`${t("前往配置", { $ctx: "链接：去大使馆给这座城配钥匙" })} ›`}
          </a>
        </>
      ) : null}
    </p>
  );
}
