// Cities (specs/city.md): the records that make residents and roles, the
// chain a city's host keeps them in, and how software works out a city's
// state from that chain. Everyone who holds the same chain reaches the same
// state, so the host and the device run this same code.

import { sha256 } from "@noble/hashes/sha2.js";
import { equalBytes } from "./bytes.ts";
import type { Cid } from "./cid.ts";
import type { ValueMap } from "./drisl.ts";
import type { Header } from "./record.ts";

export const ROLE_TYPE = "city/role";
export const INVITE_TYPE = "city/invite";
/** How far a governance record's `at` may be from the host's clock, before or after. */
export const CHAIN_SKEW_MS = 60_000;
/** A proposal closes this long after its `at`. */
export const PROPOSAL_MS = 14 * 24 * 60 * 60 * 1000;

export type Role = "coordinator" | "curator" | "inviter";
export type Kind = "resident" | Role;

const KINDS: ReadonlySet<string> = new Set<Kind>(["resident", "coordinator", "curator", "inviter"]);

/** The body of a city/role record. */
export interface RoleBody {
  readonly who: string;
  readonly kind: Kind;
  readonly ok: boolean;
  /** In a join only: the secret of the invitation it uses. */
  readonly code?: Uint8Array;
}

/** A city/role body, or undefined when software ignores it: an unknown kind, or a malformed body. */
export function parseRoleBody(body: ValueMap): RoleBody | undefined {
  const { who, kind, ok, code } = body;
  if (typeof who !== "string" || typeof kind !== "string" || typeof ok !== "boolean" || !KINDS.has(kind)) return undefined;
  if (code === undefined) return { who, kind: kind as Kind, ok };
  return code instanceof Uint8Array ? { who, kind: kind as Kind, ok, code } : undefined;
}

/** The hash an invitation carries, or undefined for a malformed body. */
export function parseInviteBody(body: ValueMap): Uint8Array | undefined {
  return body.hash instanceof Uint8Array && body.hash.length === 32 ? body.hash : undefined;
}

/** One governance record; `body` is undefined when it was not delivered or software ignores it. */
export interface GovernanceRecord {
  readonly cid: Cid;
  readonly header: Header;
  readonly body: RoleBody | undefined;
}

export interface Invitation {
  readonly cid: Cid;
  readonly header: Header;
  readonly hash: Uint8Array;
}

/**
 * Orders a city's governance records into its chain. Each record lists the
 * one before it in `prev`, besides records it acts on (a join it admits, a
 * proposal it votes for), so the next record is the one that lists the last
 * and whose other governance records are all earlier. Two candidates mean the
 * host erred; the chain takes the earlier `at`, then the lower CID, and the
 * others are reported in `forks`.
 */
export function orderChain(records: readonly GovernanceRecord[]): { chain: GovernanceRecord[]; forks: GovernanceRecord[] } {
  const ids = new Set(records.map((r) => r.cid.toString()));
  const before = new Map(records.map((r) => [r.cid.toString(), r.header.prev.map(String).filter((id) => ids.has(id))] as const));
  const placed = new Set<string>();
  const chain: GovernanceRecord[] = [];
  const forks: GovernanceRecord[] = [];
  let last: string | undefined;
  for (;;) {
    const next = records.filter((r) => {
      const id = r.cid.toString();
      if (placed.has(id)) return false;
      const prev = before.get(id) ?? [];
      if (!prev.every((p) => placed.has(p))) return false;
      return last === undefined ? prev.length === 0 : prev.includes(last);
    });
    if (next.length === 0) break;
    next.sort((a, b) => Number(a.header.at) - Number(b.header.at) || a.cid.compare(b.cid));
    const [chosen, ...rest] = next as [GovernanceRecord, ...GovernanceRecord[]];
    forks.push(...rest);
    for (const r of rest) placed.add(r.cid.toString());
    chain.push(chosen);
    last = chosen.cid.toString();
    placed.add(last);
  }
  return { chain, forks };
}

export interface Proposal {
  /** The vote that opened it. */
  readonly cid: Cid;
  readonly who: string;
  readonly ok: boolean;
  readonly at: number;
  /** Coordinators in office just before it opened. */
  readonly n: number;
  readonly votes: ReadonlySet<string>;
}

export interface CityState {
  readonly residents: ReadonlySet<string>;
  readonly roles: ReadonlyMap<string, ReadonlySet<Role>>;
  /** Proposals that have not passed. Whether one is still open depends on the time it is asked. */
  readonly proposals: readonly Proposal[];
}

export function hasRole(state: CityState, did: string, role: Role): boolean {
  return state.roles.get(did)?.has(role) ?? false;
}

type MutableProposal = Omit<Proposal, "votes"> & { votes: Set<string> };

/**
 * Applies the six rules of specs/city.md, from the first record of the chain
 * to the last. `invitations` are the city/invite records current now; an
 * invitation counts once, for the first join that carries its secret.
 */
export function cityState(city: string, chain: readonly GovernanceRecord[], invitations: readonly Invitation[] = []): CityState {
  const residents = new Set<string>();
  const roles = new Map<string, Set<Role>>();
  const proposals = new Map<string, MutableProposal>();
  const joins = new Map<string, string>(); // join CID → who
  const used = new Set<string>(); // invitations already used

  const holds = (did: string, role: Role): boolean => roles.get(did)?.has(role) ?? false;
  const grant = (did: string, role: Role): void => {
    if (!residents.has(did)) return; // only a resident holds a role
    const held = roles.get(did) ?? new Set<Role>();
    held.add(role);
    roles.set(did, held);
  };
  const revoke = (did: string, role: Role): void => {
    roles.get(did)?.delete(role);
  };
  const listsJoinOf = (prev: ReadonlySet<string>, who: string): boolean => [...prev].some((id) => joins.get(id) === who);
  const coordinators = (): number => [...roles.values()].filter((held) => held.has("coordinator")).length;

  for (const record of chain) {
    const { header, body } = record;
    if (!body || header.to !== city) continue;
    const by = header.by;
    const prev = new Set(header.prev.map(String));
    const at = Number(header.at);

    // Rule 2: the city acts at once.
    if (by === city) {
      if (body.kind === "resident") {
        if (body.ok && listsJoinOf(prev, body.who)) residents.add(body.who);
      } else if (body.ok) grant(body.who, body.kind);
      else revoke(body.who, body.kind);
      continue;
    }

    // Rule 3: residents join with an admission, and leave on their own.
    if (body.kind === "resident") {
      if (by === body.who && body.ok) {
        joins.set(record.cid.toString(), by);
        const invitation = body.code && invitationFor(body.code, prev, invitations, used, city, holds);
        if (invitation) {
          used.add(invitation.cid.toString());
          residents.add(by);
        }
      } else if (by === body.who) {
        residents.delete(by);
        roles.delete(by);
      } else if (body.ok && holds(by, "coordinator") && listsJoinOf(prev, body.who)) {
        residents.add(body.who);
      }
      continue;
    }

    // Rule 6: anyone gives up a role they hold.
    if (by === body.who) {
      if (!body.ok) revoke(by, body.kind);
      continue;
    }
    if (!holds(by, "coordinator")) continue;

    // Rule 4: a coordinator appoints and dismisses curators and inviters at once.
    if (body.kind !== "coordinator") {
      if (body.ok) grant(body.who, body.kind);
      else revoke(body.who, body.kind);
      continue;
    }

    // Rule 5: coordinators vote on another coordinator; n / 2 + 1 of those in office when it opened.
    const key = `${body.who}\u0000${body.ok}`;
    let proposal = proposals.get(key);
    if (proposal && at > proposal.at + PROPOSAL_MS) {
      proposals.delete(key);
      proposal = undefined;
    }
    if (!proposal) {
      proposal = { cid: record.cid, who: body.who, ok: body.ok, at, n: coordinators(), votes: new Set([by]) };
      proposals.set(key, proposal);
    } else if (!proposal.votes.has(by)) {
      proposal.votes.add(by);
    } else {
      continue;
    }
    if (proposal.votes.size >= Math.floor(proposal.n / 2) + 1) {
      if (body.ok) grant(body.who, "coordinator");
      else revoke(body.who, "coordinator");
      proposals.delete(key);
    }
  }
  return { residents, roles, proposals: [...proposals.values()] };
}

/** The unused invitation a join lists in `prev` and carries the secret of, opened by an inviter or coordinator in office. */
function invitationFor(
  code: Uint8Array,
  prev: ReadonlySet<string>,
  invitations: readonly Invitation[],
  used: ReadonlySet<string>,
  city: string,
  holds: (did: string, role: Role) => boolean,
): Invitation | undefined {
  const hash = sha256(code);
  return invitations.find((inv) => {
    const id = inv.cid.toString();
    if (!prev.has(id) || used.has(id) || inv.header.to !== city || !equalBytes(inv.hash, hash)) return false;
    return holds(inv.header.by, "inviter") || holds(inv.header.by, "coordinator");
  });
}
