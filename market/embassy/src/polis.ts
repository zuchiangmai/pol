import { isSeatDid } from "@pol/zu";
import type { EmbassyCity, EmbassyInvite, EmbassyMotion } from "./model.ts";

export const REASON_MAX = 200;
export const APPROVE_DAYS = 14;

export const need = (n: number): number => Math.floor(n / 2) + 1;
export const isSteward = (c: EmbassyCity | null, who: string): boolean => !!who && !!c && c.coords.has(who);
export const stewardsOf = (c: EmbassyCity): string[] => [...c.coords];
export const votersOf = (c: EmbassyCity): string[] => [...c.coords].filter((d) => !isSeatDid(d));
export const motionsOf = (c: EmbassyCity, now: number): EmbassyMotion[] =>
  c.motions.filter((m) => now <= m.until).sort((a, b) => a.until - b.until);
export const linkLive = (inv: EmbassyInvite): boolean =>
  !inv.revoked && inv.used.length === 0 && (inv.seat === undefined || inv.seat.state === "open");
