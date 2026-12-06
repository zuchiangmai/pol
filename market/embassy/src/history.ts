import { type CityState, equalBytes, type GovernanceRecord, type Invitation, PROPOSAL_MS, type Role, sha256 } from "@pol/zu";

interface Admitted {
  readonly id: string;
  readonly who: string;
  readonly join: string;
  readonly by: string;
  readonly at: number;
  readonly invite: string | undefined;
}

interface Changed {
  readonly id: string;
  readonly who: string;
  readonly role: Role;
  readonly on: boolean;
  readonly by: string;
  readonly at: number;
}

interface Counted {
  readonly id: string;
  /** "coordinator": a vote about `who`'s office (rule 5); "resident": that `who` leave the city (rule 7). */
  readonly kind: "coordinator" | "resident";
  readonly by: string;
  readonly at: number;
  readonly who: string;
  readonly ok: boolean;
  readonly proposal: string;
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
  /** Residents who left, on their own or voted out (`voted`): [record, who, at]. */
  readonly left: readonly { readonly id: string; readonly who: string; readonly at: number; readonly voted: boolean }[];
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
  const left: { id: string; who: string; at: number; voted: boolean }[] = [];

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
  const leave = (who: string, id: string, by: string, at: number, voted: boolean): void => {
    if (residents.delete(who)) left.push({ id, who, at, voted });
    for (const role of ROLES) revoke(who, role, id, by, at);
    roles.delete(who);
    proposals.delete(`resident\u0000${who}\u0000false`);
    for (const [cid, did] of joinsByCid) if (did === who) joinsByCid.delete(cid);
  };
  const invitationFor = (code: Uint8Array, prev: ReadonlySet<string>): Invitation | undefined => {
    const hash = sha256(code);
    return invitations.find((inv) => {
      const id = inv.cid.toString();
      if (!prev.has(id) || used.has(id) || inv.header.to !== city || !equalBytes(inv.hash, hash)) return false;
      return holds(inv.header.by, "inviter") || holds(inv.header.by, "coordinator");
    });
  };

  function vote(kind: Counted["kind"], who: string, ok: boolean, id: string, by: string, at: number): void {
    const key = `${kind}\u0000${who}\u0000${ok}`;
    let proposal = proposals.get(key);
    if (proposal && at > proposal.at + PROPOSAL_MS) {
      proposals.delete(key);
      proposal = undefined;
    }
    let opened = false;
    if (!proposal) {
      const n = coordinators() - (kind === "resident" && holds(who, "coordinator") ? 1 : 0);
      proposal = { cid: id, by, at, n, votes: new Set([by]) };
      proposals.set(key, proposal);
      opened = true;
    } else if (!proposal.votes.has(by)) {
      proposal.votes.add(by);
    } else {
      return;
    }
    counted.push({ id, kind, by, at, who, ok, proposal: proposal.cid, opened });
    if (proposal.votes.size < Math.floor(proposal.n / 2) + 1) return;
    passed.add(proposal.cid);
    proposals.delete(key);
    if (kind === "resident") leave(who, id, proposal.by, at, true);
    else if (ok) grant(who, "coordinator", id, proposal.by, at);
    else revoke(who, "coordinator", id, proposal.by, at);
  }

  for (const record of chain) {
    const { header, body } = record;
    if (!body || header.to !== city) continue;
    const id = record.cid.toString();
    const by = header.by;
    const prev = new Set(header.prev.map(String));
    const at = Number(header.at);

    if (by === city) {
      if (body.kind === "resident") {
        const join = body.ok ? joinListed(prev, body.who) : undefined;
        if (join !== undefined) admit(body.who, join, id, by, at);
      } else if (body.ok) grant(body.who, body.kind, id, by, at);
      else revoke(body.who, body.kind, id, by, at);
      continue;
    }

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
        leave(by, id, by, at, false);
      } else if (body.ok && holds(by, "coordinator")) {
        const join = joinListed(prev, body.who);
        if (join !== undefined) admit(body.who, join, id, by, at);
      } else if (!body.ok && holds(by, "coordinator") && residents.has(body.who)) {
        vote("resident", body.who, false, id, by, at);
      }
      continue;
    }

    if (by === body.who) {
      if (!body.ok) revoke(by, body.kind, id, by, at);
      continue;
    }
    if (!holds(by, "coordinator")) continue;

    if (body.kind !== "coordinator") {
      if (body.ok) grant(body.who, body.kind, id, by, at);
      else revoke(body.who, body.kind, id, by, at);
      continue;
    }

    vote("coordinator", body.who, body.ok, id, by, at);
  }

  const same = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => a.size === b.size && [...a].every((x) => b.has(x));
  const holdersOf = (map: ReadonlyMap<string, ReadonlySet<Role>>, role: Role): Set<string> =>
    new Set([...map].filter(([, held]) => held.has(role)).map(([did]) => did));
  const agrees = same(residents, state.residents) && ROLES.every((role) => same(holdersOf(roles, role), holdersOf(state.roles, role)));
  return { agrees, joins, admitted, changed, counted, passed, left };
}
