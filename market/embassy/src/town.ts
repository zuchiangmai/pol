import type { AppServices } from "@pol/app-kit";
import {
  type Cid,
  type CityState,
  cityState,
  type GovernanceRecord,
  hasRole,
  INVITE_TYPE,
  type Invitation,
  type Kind,
  orderChain,
  PROPOSAL_MS,
  type Proposal,
  parseInvitation,
  parseRoleBody,
  ROLE_TYPE,
  type Role,
  SEAT_STEP_TYPES,
  type SeatStep,
} from "@pol/zu";

export interface Town {
  readonly did: string;
  readonly chain: readonly GovernanceRecord[];
  readonly state: CityState;
  readonly invitations: readonly Invitation[];
  readonly seatSteps?: readonly SeatStep[];
  readonly notes?: ReadonlyMap<string, string>;
}

export function noteOfRole(body: Readonly<Record<string, unknown>> | undefined): string | undefined {
  const raw = body?.note;
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim().slice(0, 280);
  return trimmed === "" ? undefined : trimmed;
}

export async function readTown(store: AppServices["store"], did: string): Promise<Town> {
  const [roles, invites, ...seatStepBatches] = await Promise.all([
    store.query({ to: did, type: ROLE_TYPE, all: true }),
    store.query({ to: did, type: INVITE_TYPE }),
    ...SEAT_STEP_TYPES.map((type) => store.query({ to: did, type })),
  ]);
  const notes = new Map<string, string>();
  const records: GovernanceRecord[] = roles.map((r) => {
    const note = noteOfRole(r.body);
    if (note !== undefined) notes.set(r.cid.toString(), note);
    return { cid: r.cid, header: r.header, body: r.body && parseRoleBody(r.body) };
  });
  const invitations: Invitation[] = [];
  for (const r of invites) {
    const invitation = parseInvitation(r.cid, r.header, r.body);
    if (invitation) invitations.push(invitation);
  }
  const seatSteps: SeatStep[] = seatStepBatches.flat().map((r) => ({ cid: r.cid, header: r.header, body: r.body }));
  const { chain } = orderChain(records);
  return {
    did,
    chain,
    state: cityState(did, chain, invitations, seatSteps),
    invitations,
    seatSteps,
    ...(notes.size > 0 ? { notes } : {}),
  };
}

export const holders = (town: Town, role: Role): string[] => [...town.state.roles].filter(([, held]) => held.has(role)).map(([did]) => did);

export const mayInvite = (town: Town, did: string): boolean =>
  hasRole(town.state, did, "inviter") || hasRole(town.state, did, "coordinator");

export function waiting(town: Town): GovernanceRecord[] {
  const ids = new Set([...town.state.waiting.values()].map(String));
  return town.chain.filter((record) => ids.has(record.cid.toString()));
}

export const openProposals = (town: Town, now: number): Proposal[] => town.state.proposals.filter((p) => now <= p.at + PROPOSAL_MS);

export const needed = (proposal: Proposal): number => Math.floor(proposal.n / 2) + 1;

interface Signing {
  readonly body: { readonly who: string; readonly kind: Kind; readonly ok: boolean };
  readonly acts: readonly Cid[];
}

export type Act = (town: Town, me: string, now: number) => Signing | undefined;

const coordinator = (town: Town, me: string): boolean => hasRole(town.state, me, "coordinator");

export const admit =
  (who: string): Act =>
  (town, me) => {
    const join = waiting(town).find((record) => record.header.by === who);
    return coordinator(town, me) && join ? { body: { who, kind: "resident", ok: true }, acts: [join.cid] } : undefined;
  };

export const appoint =
  (who: string, kind: "curator" | "inviter", ok: boolean): Act =>
  (town, me) => {
    const fits = ok ? town.state.residents.has(who) && !hasRole(town.state, who, kind) : hasRole(town.state, who, kind);
    return coordinator(town, me) && who !== me && fits ? { body: { who, kind, ok }, acts: [] } : undefined;
  };

export const vote =
  (who: string, ok: boolean): Act =>
  (town, me, now) => {
    const fits = ok ? town.state.residents.has(who) && !hasRole(town.state, who, "coordinator") : hasRole(town.state, who, "coordinator");
    if (!coordinator(town, me) || who === me || !fits) return undefined;
    const open = openProposals(town, now).find((p) => p.kind === "coordinator" && p.who === who && p.ok === ok);
    if (open?.votes.has(me)) return undefined;
    return { body: { who, kind: "coordinator", ok }, acts: open ? [open.cid] : [] };
  };

export const remove =
  (who: string): Act =>
  (town, me, now) => {
    if (!coordinator(town, me) || who === me || !town.state.residents.has(who)) return undefined;
    const open = openProposals(town, now).find((p) => p.kind === "resident" && p.who === who);
    if (open?.votes.has(me)) return undefined;
    return { body: { who, kind: "resident", ok: false }, acts: open ? [open.cid] : [] };
  };

export const resign =
  (kind: Role): Act =>
  (town, me) =>
    hasRole(town.state, me, kind) ? { body: { who: me, kind, ok: false }, acts: [] } : undefined;
