import { ChevronRight } from "lucide-react";
import { type ReactNode, useId, useMemo } from "react";
import "@pol/ui-kit/button.css";
import "@pol/ui-theme/tokens.css";
import type { BatchGuestsOutcome, Ev, EventGuestAt, EventGuestOwner, EventSlotOwner, EventSurface, EventsSnap } from "../../model.ts";
import { eventPhase, eventRole, slotOwnerOf } from "../../select.ts";
import { errorText, evSlug, type Kit, type T } from "../kit.ts";
import { LISTED, REVIEW, reviewOf, tone } from "../parts.tsx";

export function Panel({
  title,
  children,
  className,
}: {
  readonly title?: string;
  readonly children: ReactNode;
  readonly className?: string;
}): ReactNode {
  const id = useId();
  return (
    <section className={`ev-panel${className ? ` ${className}` : ""}`} aria-labelledby={title ? id : undefined}>
      {title ? (
        <h3 className="ev-panel-h" id={id}>
          {title}
        </h3>
      ) : null}
      {children}
    </section>
  );
}

type RowProps = {
  readonly icon: ReactNode;
  readonly title: ReactNode;
  readonly sub?: ReactNode;
  readonly action?: ReactNode;
  readonly href?: string;
  readonly onClick?: () => void;
  readonly tone?: "danger" | "ok";
};

export function Row({ icon, title, sub, action, href, onClick, tone }: RowProps): ReactNode {
  const id = useId();
  const body = (
    <>
      <span className="ev-row-i" data-tone={tone}>
        {icon}
      </span>
      <span className="ev-row-b">
        <b id={`${id}t`}>{title}</b>
        {sub ? <span id={`${id}s`}>{sub}</span> : null}
      </span>
    </>
  );
  const named = { "aria-labelledby": `${id}t`, "aria-describedby": sub ? `${id}s` : undefined };
  if (href)
    return (
      <a className="ev-mrow go" href={href} {...named}>
        {body}
        <ChevronRight className="ev-row-go" aria-hidden />
      </a>
    );
  if (onClick)
    return (
      <button type="button" className="ev-mrow go" onClick={onClick} {...named}>
        {body}
        <ChevronRight className="ev-row-go" aria-hidden />
      </button>
    );
  return (
    <div className="ev-mrow">
      {body}
      {action ? <span className="ev-row-a">{action}</span> : null}
    </div>
  );
}

export function statusOf(t: T, e: Ev, m: string): [string, string] {
  if (m === "cancelled") return ["cancelled", t("Canceled")];
  if (m === "after") return ["ended", t("Ended")];
  const r = reviewOf(e);
  const said = REVIEW(t)[r];
  if (r !== "ok" && said) return [r, said];
  return ["on", LISTED(t)];
}

export function StatusBadge({ t, e, m }: { readonly t: T; readonly e: Ev; readonly m: string }): ReactNode {
  const [k, name] = statusOf(t, e, m);
  return (
    <span className={`ev-status ${tone(k)}`} data-s={k}>
      {name}
    </span>
  );
}

/** What the page knows, as the model's selectors read it. */
export const snapOfKit = (k: Kit): EventsSnap => ({
  loaded: true,
  me: k.me,
  world: k.world,
  gone: k.gone,
  city: k.city,
  pref: k.pref,
  reviewSeen: k.reviewSeen,
  joinSeen: k.joinSeen,
});

/** The model's read in `k`, the same object until one of the fields it holds changes. */
export function useSnap(k: Kit): EventsSnap {
  const { me, world, gone, city, pref, reviewSeen, joinSeen } = k;
  return useMemo(
    () => ({ loaded: true, me, world, gone, city, pref, reviewSeen, joinSeen }),
    [me, world, gone, city, pref, reviewSeen, joinSeen],
  );
}

/** One person a batch left undone, why, and whether trying again may go through. */
export interface Undone {
  readonly who: string;
  readonly why: string;
  readonly retryable: boolean;
}

/** Who a batch left undone and each reason, so they can be tried again; a change about one person is told at once. */
export function undone(k: Kit, out: BatchGuestsOutcome): Undone[] {
  const left = out.items.flatMap((x) =>
    x.status === "failed" ? [{ who: x.who, why: errorText(x.error), retryable: x.error.retryable }] : [],
  );
  const [only] = left;
  if (only && out.items.length === 1) k.toast(only.why, true);
  return left;
}

/** Where the manage page of `e` is: every way out of it comes back here. */
export const manageHome = (k: Pick<Kit, "world" | "codes">, e: Pick<Ev, "id" | "title">): `/${string}` => `/events/${evSlug(k, e)}/manage`;

/** The owner a slot on the manage page of `e` gets, on `surface`. */
export function useManageOwner(k: Kit, e: Ev, surface: EventSurface): EventSlotOwner {
  const role = eventRole(e, k.me, k.city);
  const phase = eventPhase(e, k.now);
  return useMemo(() => slotOwnerOf(e, surface, role, phase, manageHome(k, e)), [k, e, surface, role, phase]);
}

interface GuestMarkProps {
  readonly k: Kit;
  readonly e: Pick<Ev, "polis" | "id">;
  readonly who: string;
  readonly at: EventGuestAt;
  readonly from: `/${string}`;
  readonly className?: string;
}

/** Other apps' line about one person on the manage page: one compact mark on a row or feed row, more in the detail. */
export function GuestMark({ k, e, who, at, from, className }: GuestMarkProps): ReactNode {
  const { polis: city, id } = e;
  const owner = useMemo((): EventGuestOwner => ({ event: { city, event: id }, sub: id, who, from, at }), [city, id, who, from, at]);
  const slot = k.renderSlot("events.guest", owner);
  return className ? <span className={className}>{slot}</span> : slot;
}
