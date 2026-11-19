// What happened on a city's chain, record by record: who was admitted when
// and by what, who took or left which office and who signed it, and which
// votes about coordinators counted. V0.2's embassy shows these (since when a
// person lives here, who let them in, who appointed an inviter, the city's
// log); @pol/zu's cityState answers only how things stand at the end.
//
// The walk applies the six rules of specs/city.md in the same order
// cityState does, and only notes what each record changed. cityState stays
// the answer to who is a resident and who holds what: when the walk ends
// somewhere else, `agrees` is false and the notes are not used.

import { type CityState, equalBytes, type GovernanceRecord, type Invitation, PROPOSAL_MS, type Role, sha256 } from "@pol/zu";

/** Someone became a resident. */
export interface Admitted {
  /** The record that let them in: the admission, or the join itself when an invitation let them in. */
  readonly id: string;
  readonly who: string;
  /** The join it admits. */
  readonly join: string;
  /** Who signed the admission: a coordinator, or the city; for an invitation, its CID. */
  readonly by: string;
  readonly at: number;
  /** The invitation that let them in, if one did. */
  readonly invite: string | undefined;
}

/** An office given or ended. `by` is who signed what made it so; for a passed proposal, who opened it. */
export interface Changed {
  readonly id: string;
  readonly who: string;
  readonly role: Role;
  readonly on: boolean;
  readonly by: string;
  readonly at: number;
}

/** A vote about a coordinator that counted (rule 5). */
export interface Counted {
  readonly id: string;
  readonly by: string;
  readonly at: number;
  readonly who: string;
  readonly ok: boolean;
  /** The vote that opened the proposal this one counts for. */
  readonly proposal: string;
  /** This vote opened it. */
  readonly opened: boolean;
}

export interface History {
  /** The walk ended where cityState did. */
  readonly agrees: boolean;
  readonly joins: readonly GovernanceRecord[];
  readonly admitted: readonly Admitted[];
  readonly changed: readonly Changed[];
  readonly counted: readonly Counted[];
  /** Proposals that passed, by the CID of the vote that opened them. */
  readonly passed: ReadonlySet<string>;
  /** Residents who left on their own: [record, who, at]. */
  readonly left: readonly { readonly id: string; readonly who: string; readonly at: number }[];
}

const ROLES: readonly Role[] = ["coordinator", "curator", "inviter"];

export function historyOf(city: string, chain: readonly GovernanceRecord[], invitations: readonly Invitation[], state: CityState): History {
  const residents = new Set<string>();
  const roles = new Map<string, Set<Role>>();
  const proposals = new Map<string, { cid: string; by: string; at: number; n: number; votes: Set<string> }>();
  const joinsByCid = new Map<string, string>();
  const used = new Set<string>();
  const joins: GovernanceRecord[] = [];
  const admitted: Admitted[] = [];
  const changed: Changed[] = [];
  const counted: Counted[] = [];
  const passed = new Set<string>();
  const left: { id: string; who: string; at: number }[] = [];

  const holds = (did: string, role: Role): boolean => roles.get(did)?.has(role) ?? false;
  const grant = (did: string, role: Role, id: string, by: string, at: number): void => {
    if (!residents.has(did)) return;
    const held = roles.get(did) ?? new Set<Role>();
    if (!held.has(role)) changed.push({ id, who: did, role, on: true, by, at });
    held.add(role);
    roles.set(did, held);
  };
  const revoke = (did: string, role: Role, id: string, by: string, at: number): void => {
    if (roles.get(did)?.delete(role)) changed.push({ id, who: did, role, on: false, by, at });
  };
  const joinListed = (prev: ReadonlySet<string>, who: string): string | undefined => [...prev].find((id) => joinsByCid.get(id) === who);
  const admit = (who: string, join: string, id: string, by: string, at: number, invite?: string): void => {
    if (!residents.has(who)) admitted.push({ id, who, join, by, at, invite });
    residents.add(who);
  };
  const coordinators = (): number => [...roles.values()].filter((held) => held.has("coordinator")).length;
  const invitationFor = (code: Uint8Array, prev: ReadonlySet<string>): Invitation | undefined => {
    const hash = sha256(code);
    return invitations.find((inv) => {
      const id = inv.cid.toString();
      if (!prev.has(id) || used.has(id) || inv.header.to !== city || !equalBytes(inv.hash, hash)) return false;
      return holds(inv.header.by, "inviter") || holds(inv.header.by, "coordinator");
    });
  };

  for (const record of chain) {
    const { header, body } = record;
    if (!body || header.to !== city) continue;
    const id = record.cid.toString();
    const by = header.by;
    const prev = new Set(header.prev.map(String));
    const at = Number(header.at);

    // Rule 2: the city acts at once.
    if (by === city) {
      if (body.kind === "resident") {
        const join = body.ok ? joinListed(prev, body.who) : undefined;
        if (join !== undefined) admit(body.who, join, id, by, at);
      } else if (body.ok) grant(body.who, body.kind, id, by, at);
      else revoke(body.who, body.kind, id, by, at);
      continue;
    }

    // Rule 3: residents join with an admission, and leave on their own.
    if (body.kind === "resident") {
      if (by === body.who && body.ok) {
        joinsByCid.set(id, by);
        joins.push(record);
        const invitation = body.code && invitationFor(body.code, prev);
        if (invitation) {
          const cid = invitation.cid.toString();
          used.add(cid);
          admit(by, id, id, cid, at, cid);
        }
      } else if (by === body.who) {
        if (residents.delete(by)) left.push({ id, who: by, at });
        for (const role of ROLES) revoke(by, role, id, by, at);
        roles.delete(by);
      } else if (body.ok && holds(by, "coordinator")) {
        const join = joinListed(prev, body.who);
        if (join !== undefined) admit(body.who, join, id, by, at);
      }
      continue;
    }

    // Rule 6: anyone gives up a role they hold.
    if (by === body.who) {
      if (!body.ok) revoke(by, body.kind, id, by, at);
      continue;
    }
    if (!holds(by, "coordinator")) continue;

    // Rule 4: a coordinator appoints and dismisses curators and inviters at once.
    if (body.kind !== "coordinator") {
      if (body.ok) grant(body.who, body.kind, id, by, at);
      else revoke(body.who, body.kind, id, by, at);
      continue;
    }

    // Rule 5: coordinators vote on another coordinator; n / 2 + 1 of those in office when it opened.
    const key = `${body.who}\u0000${body.ok}`;
    let proposal = proposals.get(key);
    if (proposal && at > proposal.at + PROPOSAL_MS) {
      proposals.delete(key);
      proposal = undefined;
    }
    let opened = false;
    if (!proposal) {
      proposal = { cid: id, by, at, n: coordinators(), votes: new Set([by]) };
      proposals.set(key, proposal);
      opened = true;
    } else if (!proposal.votes.has(by)) {
      proposal.votes.add(by);
    } else {
      continue;
    }
    counted.push({ id, by, at, who: body.who, ok: body.ok, proposal: proposal.cid, opened });
    if (proposal.votes.size >= Math.floor(proposal.n / 2) + 1) {
      if (body.ok) grant(body.who, "coordinator", id, proposal.by, at);
      else revoke(body.who, "coordinator", id, proposal.by, at);
      passed.add(proposal.cid);
      proposals.delete(key);
    }
  }

  const same = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => a.size === b.size && [...a].every((x) => b.has(x));
  const holdersOf = (map: ReadonlyMap<string, ReadonlySet<Role>>, role: Role): Set<string> =>
    new Set([...map].filter(([, held]) => held.has(role)).map(([did]) => did));
  const agrees = same(residents, state.residents) && ROLES.every((role) => same(holdersOf(roles, role), holdersOf(state.roles, role)));
  return { agrees, joins, admitted, changed, counted, passed, left };
}
