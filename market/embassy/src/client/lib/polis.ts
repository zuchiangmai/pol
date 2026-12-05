import type { EmbassyCity, EmbassyInvite, EmbassyMotion } from "../../model.ts";

/** What a named visa that never ends lasts until: V0.2's "never expires". */
export const FOREVER = 8.64e15;
/** The longest reason a sheet takes. */
export const REASON_MAX = 200;
/** specs/city.md rule 5: a proposal closes 14 days after it opened. */
export const APPROVE_DAYS = 14;

/** Votes that pass a proposal among n coordinators (specs/city.md rule 5). */
export const need = (n: number): number => Math.floor(n / 2) + 1;
export const isSteward = (c: EmbassyCity | null, who: string): boolean => !!who && !!c && c.coords.has(who);
export const stewardsOf = (c: EmbassyCity): string[] => [...c.coords];
/** Open proposals, the first to close first. */
export const motionsOf = (c: EmbassyCity, now = Date.now()): EmbassyMotion[] =>
  c.motions.filter((m) => now <= m.until).sort((a, b) => a.until - b.until);
/** Whether an invitation can still let someone in: one person, until it is used or withdrawn; a reserved visa while open. */
export const linkLive = (inv: EmbassyInvite): boolean =>
  !inv.revoked && inv.used.length === 0 && (inv.seat === undefined || inv.seat.state === "open");
