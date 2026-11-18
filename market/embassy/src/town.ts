// The city as this app reads it: the governance chain (city/role, every
// version) and the current invitations (city/invite), folded by @pol/zu's
// cityState, and what the rules of specs/city.md let a person sign next. The
// app makes no judgement of its own about who is a resident or holds an
// office: every answer here comes from the folded state.

import type { AppServices } from "@pol/app-kit";
import {
  type Cid,
  type CityState,
  cityState,
  equalBytes,
  type GovernanceRecord,
  hasRole,
  INVITE_TYPE,
  type Invitation,
  type Kind,
  orderChain,
  PROPOSAL_MS,
  type Proposal,
  parseInviteBody,
  parseRoleBody,
  ROLE_TYPE,
  type Role,
  sha256,
} from "@pol/zu";

export interface Town {
  readonly did: string;
  readonly chain: readonly GovernanceRecord[];
  readonly state: CityState;
  /** The city/invite records current now, whoever signed them. */
  readonly invitations: readonly Invitation[];
}

export const ROLES: readonly Role[] = ["coordinator", "curator", "inviter"];

/** Reads the chain and the invitations from the city's host and folds them (specs/city.md "Working Out the State"). */
export async function readTown(store: AppServices["store"], did: string): Promise<Town> {
  const [roles, invites] = await Promise.all([
    store.query({ to: did, type: ROLE_TYPE, all: true }),
    store.query({ to: did, type: INVITE_TYPE }),
  ]);
  const records: GovernanceRecord[] = roles.map((r) => ({ cid: r.cid, header: r.header, body: r.body && parseRoleBody(r.body) }));
  const invitations: Invitation[] = [];
  for (const r of invites) {
    const hash = r.body && parseInviteBody(r.body);
    if (hash) invitations.push({ cid: r.cid, header: r.header, hash });
  }
  const { chain } = orderChain(records);
  return { did, chain, state: cityState(did, chain, invitations), invitations };
}

export const rolesOf = (town: Town, did: string): Role[] => ROLES.filter((role) => hasRole(town.state, did, role));

export const holders = (town: Town, role: Role): string[] => [...town.state.roles].filter(([, held]) => held.has(role)).map(([did]) => did);

export const mayInvite = (town: Town, did: string): boolean =>
  hasRole(town.state, did, "inviter") || hasRole(town.state, did, "coordinator");

/** The latest join of each person who is not a resident: what a coordinator may admit. */
export function waiting(town: Town): GovernanceRecord[] {
  const latest = new Map<string, GovernanceRecord>();
  for (const record of town.chain) {
    const { header, body } = record;
    if (!body || header.to !== town.did || body.kind !== "resident" || header.by !== body.who) continue;
    if (body.ok) latest.set(body.who, record);
    else latest.delete(body.who);
  }
  return [...latest.values()].filter((record) => !town.state.residents.has(record.header.by));
}

/** Proposals that have not passed and can still be voted for at `now` (rule 5: 14 days from the first vote). */
export const openProposals = (town: Town, now: number): Proposal[] => town.state.proposals.filter((p) => now <= p.at + PROPOSAL_MS);

/** How many votes pass a proposal: n / 2 + 1, rounded down. */
export const needed = (proposal: Proposal): number => Math.floor(proposal.n / 2) + 1;

/** Invitations whose signer holds the office now and that no join on the chain has used. */
export function outstanding(town: Town): Invitation[] {
  const spent = (inv: Invitation): boolean =>
    town.chain.some(({ header, body }) => {
      if (!body?.code || body.kind !== "resident" || !body.ok || header.by !== body.who) return false;
      return header.prev.some((cid) => String(cid) === String(inv.cid)) && equalBytes(sha256(body.code), inv.hash);
    });
  return town.invitations.filter((inv) => inv.header.to === town.did && mayInvite(town, inv.header.by) && !spent(inv));
}

/** A governance record the rules let `me` sign now: its body, and the records it acts on (listed in `prev` after the chain's last). */
export interface Signing {
  readonly body: { readonly who: string; readonly kind: Kind; readonly ok: boolean };
  readonly acts: readonly Cid[];
}

/**
 * Works out a record from the city as just read, or undefined when the rules
 * give it no effect. A button is drawn only when its act answers, and the act
 * is asked again against a fresh chain before signing.
 */
export type Act = (town: Town, me: string, now: number) => Signing | undefined;

const coordinator = (town: Town, me: string): boolean => hasRole(town.state, me, "coordinator");

/** Rule 3: a coordinator admits a join, listing it. */
export const admit =
  (who: string): Act =>
  (town, me) => {
    const join = waiting(town).find((record) => record.header.by === who);
    return coordinator(town, me) && join ? { body: { who, kind: "resident", ok: true }, acts: [join.cid] } : undefined;
  };

/** Rule 4: a coordinator appoints a resident curator or inviter, or dismisses one, at once. */
export const appoint =
  (who: string, kind: "curator" | "inviter", ok: boolean): Act =>
  (town, me) => {
    const fits = ok ? town.state.residents.has(who) && !hasRole(town.state, who, kind) : hasRole(town.state, who, kind);
    return coordinator(town, me) && who !== me && fits ? { body: { who, kind, ok }, acts: [] } : undefined;
  };

/** Rule 5: a coordinator's vote about another person's coordinator office; the first one opens the proposal. */
export const vote =
  (who: string, ok: boolean): Act =>
  (town, me, now) => {
    const fits = ok ? town.state.residents.has(who) && !hasRole(town.state, who, "coordinator") : hasRole(town.state, who, "coordinator");
    if (!coordinator(town, me) || who === me || !fits) return undefined;
    const open = openProposals(town, now).find((p) => p.who === who && p.ok === ok);
    if (open?.votes.has(me)) return undefined;
    return { body: { who, kind: "coordinator", ok }, acts: open ? [open.cid] : [] };
  };

/** Rule 6: anyone gives up an office they hold. */
export const resign =
  (kind: Role): Act =>
  (town, me) =>
    hasRole(town.state, me, kind) ? { body: { who: me, kind, ok: false }, acts: [] } : undefined;

/** Rule 3: a resident leaves with a record of their own. */
export const leave: Act = (town, me) =>
  town.state.residents.has(me) ? { body: { who: me, kind: "resident", ok: false }, acts: [] } : undefined;
