/* The part of V0.2's lib/polis.js the embassy views call, answered from the city the app hands over
   (EmbassyCity in @pol/app-kit/views/embassy). In V0.2 these folded polis/* records; in pol the app folds
   the city's chain (market/embassy), so here they only read what is already worked out.
   pol's rules are specs/city.md: no founder with a single vote, no veto, no objections, and a proposal
   passes with n / 2 + 1 votes of the n coordinators in office when it opened. */

/* Kept so V0.2's wording reads the same: one invitation admits one person and never expires in pol. */
export const FOREVER = 8.64e15;
export const forever = (inv) => inv.until >= FOREVER;
export const INVITE_MAX = 1;
export const REASON_MAX = 200;
export const PROGRAM = { title: 60, about: 1000, questions: 8, q: 200, a: 1000, seats: 10000 };
export const INTRO_MAX = 1000, APPLY_MAX = 600;
export const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/;
/* specs/city.md rule 5: a proposal closes 14 days after it opened */
export const APPROVE_DAYS = 14;
const DAY = 864e5;
const text = (v, n) => (typeof v === "string" ? v.trim().slice(0, n) : "");
const when = (v) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);

/* Votes that pass a proposal among n coordinators (specs/city.md rule 5) */
export const need = (n) => Math.floor(n / 2) + 1;
export const isSteward = (c, who) => !!who && !!c && c.coords.has(who);
export const stewardsOf = (c) => [...c.coords];
/* pol has no founder with a single vote */
export const oneVote = () => false;
export const mayVeto = () => false;
/* Open proposals, the first to close first */
export const motionsOf = (c, now = Date.now()) => c.motions.filter((m) => now <= m.until).sort((a, b) => a.until - b.until);
export const openProposals = motionsOf;
/* pol has no record for an objection */
export const objectionsOf = () => new Map();
export const stewardAt = (c, who) => isSteward(c, who);
export const reviewAt = (c, who) => isSteward(c, who) || c.curators.has(who);
export const mayInvite = (c, who) => isSteward(c, who) || (!!who && c.inviters.has(who));

/* An invitation: open, taken (a named one someone claimed), withdrawn, or past its end */
export const seatState = (inv, now = Date.now()) => (inv.claimed ? "taken" : inv.revoked ? "revoked" : inv.until < now ? "expired" : "open");

/* A join carries no application in pol: every field is empty */
export function applicationOf(j) {
  const b = j?.body || {}, s = (v, n) => (typeof v === "string" ? v.trim().slice(0, n) : "");
  const day = (v) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  return { intro: s(b.intro, INTRO_MAX), plan: s(b.plan, INTRO_MAX), from: day(b.from), to: day(b.to) };
}

/* Residency programmes: pol has none, so the city's map is empty; these read one as V0.2 did if it ever comes */
export function programOf(b = {}) {
  const from = when(b.from), to = when(b.to);
  return {
    title: text(b.title, PROGRAM.title), about: text(b.about, PROGRAM.about),
    from, to: to && from && to < from ? from : to, until: when(b.until),
    seats: Number.isInteger(b.seats) && b.seats > 0 ? Math.min(b.seats, PROGRAM.seats) : 0,
    questions: (Array.isArray(b.questions) ? b.questions : []).map((x) => ({ q: text(x?.q, PROGRAM.q), need: x?.need === true })).filter((x) => x.q).slice(0, PROGRAM.questions),
    open: b.open !== false,
  };
}
export function enrollOf(e) {
  const b = e?.body || {};
  return {
    answers: (Array.isArray(b.answers) ? b.answers : []).map((x) => ({ q: text(x?.q, PROGRAM.q), a: text(x?.a, PROGRAM.a) })).filter((x) => x.q).slice(0, PROGRAM.questions),
    from: when(b.from), to: when(b.to),
  };
}
export const cohortOf = (p) => [...p.cohort.values()].filter((x) => x.on);
export function programState(p, now = Date.now()) {
  if (p.to && now > p.to + DAY) return "ended";
  if (!p.open) return "closed";
  if (p.until && now > p.until + DAY) return "late";
  if (p.seats && cohortOf(p).length >= p.seats) return "full";
  return "open";
}
export function enrollsOf(p) {
  const last = new Map();
  for (const e of [...p.enrolls].sort((a, b) => a.at - b.at)) if (!last.has(e.by)) last.set(e.by, e);
  return [...last.values()].map((e) => ({ e, who: e.by, state: p.cohort.get(e.by)?.on ? "cohort" : p.declined.get(e.by)?.join === e.id ? "declined" : "wait" }));
}
