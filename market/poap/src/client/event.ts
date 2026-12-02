import { hostsEvent } from "@pol/app-kit";
import type { EventSlotOwner } from "@pol-market/events";
import type { PoapDrop, PoapMode, PoapOrigin, PoapSnap } from "../model.ts";

/**
 * One event's keepsake as an event page shows it. There is one only when a drop is configured for the event. `code` is
 * there only for someone who manages the drop, and only for a code drop.
 */
export interface EventBadge {
  readonly dropId: string;
  readonly title: string;
  readonly mode: PoapMode;
  readonly active: boolean;
  readonly count: number;
  readonly claimed: boolean;
  readonly claimedVia: PoapOrigin | null;
  readonly pending: boolean;
  readonly eligible: boolean;
  readonly revoked: boolean;
  readonly canManage: boolean;
  readonly code?: string;
}

/** Whether a slot owner's role runs the event. */
export const runsEvent = (owner: Pick<EventSlotOwner, "role">): boolean => hostsEvent(owner.role);

function dropOf(snap: PoapSnap, eventRef: string): PoapDrop | undefined {
  let first: PoapDrop | undefined;
  let active: PoapDrop | undefined;
  for (const d of snap.drops) {
    if (d.event !== eventRef) continue;
    if (d.owned) return d;
    first ??= d;
    if (d.active) active ??= d;
  }
  return active ?? first;
}

function badgeOf(drop: PoapDrop, me: string): EventBadge {
  const code = drop.canManage && drop.mode === "secret" && drop.secret !== "" ? drop.secret : "";
  const mine = drop.owned && me !== "" ? drop.holders.find((h) => h.who === me) : undefined;
  return {
    dropId: drop.id,
    title: drop.title,
    mode: drop.mode,
    active: drop.active,
    count: drop.count,
    claimed: drop.owned,
    claimedVia: drop.ownedVia,
    pending: mine?.pending ?? false,
    eligible: drop.eligible,
    revoked: drop.revoked,
    canManage: drop.canManage,
    ...(code ? { code } : {}),
  };
}

/** The keepsake of the event at `eventRef`, when one is issued for it; undefined otherwise. */
export function eventBadgeOf(snap: PoapSnap, eventRef: string): EventBadge | undefined {
  if (!snap.loaded || eventRef === "") return undefined;
  const drop = dropOf(snap, eventRef);
  return drop ? badgeOf(drop, snap.me) : undefined;
}

/** Whether `who` holds the event's keepsake, as its managers see it; undefined when they may not see it or there is none. */
export function holderOf(
  snap: PoapSnap,
  eventRef: string,
  who: string,
): { readonly badge: EventBadge; readonly holds: boolean; readonly via: PoapOrigin | null; readonly pending: boolean } | undefined {
  const drop = dropOf(snap, eventRef);
  if (!drop?.canManage || who === "") return undefined;
  const held = drop.holders.find((h) => h.who === who);
  return { badge: badgeOf(drop, snap.me), holds: !!held, via: held?.via ?? null, pending: held?.pending ?? false };
}
