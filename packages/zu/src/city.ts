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

/** What ordering a governance record into the chain reads of it; a GovernanceRecord has it. */
export interface ChainRecord {
  readonly cid: Cid;
  readonly header: Pick<Header, "at" | "prev">;
}

/** What applying a governance record reads of it; a GovernanceRecord has it. */
export interface GovernanceStep extends ChainRecord {
  readonly header: Pick<Header, "by" | "to" | "at" | "prev">;
  readonly body: RoleBody | undefined;
}

/** What admitting a join with an invitation reads of the invitation; an Invitation has it. */
export interface InvitationStep {
  readonly cid: Cid;
  readonly header: Pick<Header, "by" | "to">;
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
export function orderChain<R extends ChainRecord>(records: readonly R[]): { chain: R[]; forks: R[] } {
  const ids = new Set(records.map((r) => r.cid.toString()));
  const before = new Map(records.map((r) => [r.cid.toString(), r.header.prev.map(String).filter((id) => ids.has(id))] as const));
  const placed = new Set<string>();
  const chain: R[] = [];
  const forks: R[] = [];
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
    const [chosen, ...rest] = next as [R, ...R[]];
    forks.push(...rest);
    for (const r of rest) placed.add(r.cid.toString());
    chain.push(chosen);
    last = chosen.cid.toString();
    placed.add(last);
  }
  return { chain, forks };
}

/**
 * Whether `record` is the next record of a chain whose records are `placed`
 * (forks included) and whose last record is `last`: the governance records it
 * lists in `prev` (those in `known`) are all placed, and it lists the last.
 * When every other known record is placed and none of them lists it, this is
 * where orderChain would put it, so a chain grows one record at a time
 * without being ordered again.
 */
export function extendsChain(
  record: ChainRecord,
  known: ReadonlySet<string>,
  placed: ReadonlySet<string>,
  last: string | undefined,
): boolean {
  const prev = record.header.prev.map(String).filter((id) => known.has(id));
  if (!prev.every((id) => placed.has(id))) return false;
  return last === undefined ? prev.length === 0 : prev.includes(last);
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
 * A city's state worked out one governance record at a time, by the six rules
 * of specs/city.md, in chain order. After each record it holds the state the
 * records so far produce, which is what judges the next one (rule 1); cityState
 * runs it over a whole chain. The sets it reads out change as records are applied.
 */
export class CityFold {
  readonly residents = new Set<string>();
  readonly roles = new Map<string, Set<Role>>();
  private readonly proposals = new Map<string, MutableProposal>();
  /** Join CID → who. */
  private readonly joins = new Map<string, string>();
  /** Invitations already used. */
  private readonly used = new Set<string>();
  readonly city: string;

  constructor(city: string) {
    this.city = city;
  }

  holds(did: string, role: Role): boolean {
    return this.roles.get(did)?.has(role) ?? false;
  }

  state(): CityState {
    return { residents: this.residents, roles: this.roles, proposals: [...this.proposals.values()] };
  }

  /**
   * Applies the next record of the chain. `invitations` are the city/invite
   * records current now; an invitation counts once, for the first join that
   * carries its secret.
   */
  apply(record: GovernanceStep, invitations: readonly InvitationStep[] = []): void {
    const { header, body } = record;
    const city = this.city;
    if (!body || header.to !== city) return;
    const by = header.by;
    const prev = new Set(header.prev.map(String));
    const at = Number(header.at);

    // Rule 2: the city acts at once.
    if (by === city) {
      if (body.kind === "resident") {
        if (body.ok && this.listsJoinOf(prev, body.who)) this.residents.add(body.who);
      } else if (body.ok) this.grant(body.who, body.kind);
      else this.revoke(body.who, body.kind);
      return;
    }

    // Rule 3: residents join with an admission, and leave on their own.
    if (body.kind === "resident") {
      if (by === body.who && body.ok) {
        this.joins.set(record.cid.toString(), by);
        const invitation = body.code && invitationFor(body.code, prev, invitations, this.used, city, (d, r) => this.holds(d, r));
        if (invitation) {
          this.used.add(invitation.cid.toString());
          this.residents.add(by);
        }
      } else if (by === body.who) {
        this.residents.delete(by);
        this.roles.delete(by);
      } else if (body.ok && this.holds(by, "coordinator") && this.listsJoinOf(prev, body.who)) {
        this.residents.add(body.who);
      }
      return;
    }

    // Rule 6: anyone gives up a role they hold.
    if (by === body.who) {
      if (!body.ok) this.revoke(by, body.kind);
      return;
    }
    if (!this.holds(by, "coordinator")) return;

    // Rule 4: a coordinator appoints and dismisses curators and inviters at once.
    if (body.kind !== "coordinator") {
      if (body.ok) this.grant(body.who, body.kind);
      else this.revoke(body.who, body.kind);
      return;
    }

    // Rule 5: coordinators vote on another coordinator; n / 2 + 1 of those in office when it opened.
    const key = `${body.who}\u0000${body.ok}`;
    let proposal = this.proposals.get(key);
    if (proposal && at > proposal.at + PROPOSAL_MS) {
      this.proposals.delete(key);
      proposal = undefined;
    }
    if (!proposal) {
      proposal = { cid: record.cid, who: body.who, ok: body.ok, at, n: this.coordinators(), votes: new Set([by]) };
      this.proposals.set(key, proposal);
    } else if (!proposal.votes.has(by)) {
      proposal.votes.add(by);
    } else {
      return;
    }
    if (proposal.votes.size >= Math.floor(proposal.n / 2) + 1) {
      if (body.ok) this.grant(body.who, "coordinator");
      else this.revoke(body.who, "coordinator");
      this.proposals.delete(key);
    }
  }

  private grant(did: string, role: Role): void {
    if (!this.residents.has(did)) return; // only a resident holds a role
    const held = this.roles.get(did) ?? new Set<Role>();
    held.add(role);
    this.roles.set(did, held);
  }

  private revoke(did: string, role: Role): void {
    this.roles.get(did)?.delete(role);
  }

  private listsJoinOf(prev: ReadonlySet<string>, who: string): boolean {
    return [...prev].some((id) => this.joins.get(id) === who);
  }

  private coordinators(): number {
    return [...this.roles.values()].filter((held) => held.has("coordinator")).length;
  }
}

/**
 * Applies the six rules of specs/city.md, from the first record of the chain
 * to the last. `invitations` are the city/invite records current now; an
 * invitation counts once, for the first join that carries its secret.
 */
export function cityState(city: string, chain: readonly GovernanceStep[], invitations: readonly InvitationStep[] = []): CityState {
  const fold = new CityFold(city);
  for (const record of chain) fold.apply(record, invitations);
  return fold.state();
}

/** One spell of someone in an office: from the governance record that gave it to the one that took it away. */
export interface OfficeTerm {
  readonly who: string;
  readonly role: Role;
  /** The `at` of the record that gave it. */
  readonly from: number;
  /** The `at` of the record that took it away; absent while it is held. */
  readonly until?: number;
}

/**
 * Who held which office when: the chain applied one record at a time
 * (CityFold), each change to someone's offices noted at the `at` of the
 * record that made it. A record's `at` is after those of the records it lists
 * in `prev` (specs/record.md), and each record of the chain lists the one
 * before it, so the records signed at or before a time are the first ones of
 * the chain. Were a record's `at` earlier than one before it, its change is
 * noted at the latest `at` so far, which keeps that so.
 */
export function officeTerms(city: string, chain: readonly GovernanceStep[], invitations: readonly InvitationStep[] = []): OfficeTerm[] {
  const fold = new CityFold(city);
  const done: OfficeTerm[] = [];
  const open = new Map<string, OfficeTerm>();
  let at = Number.NEGATIVE_INFINITY;
  for (const record of chain) {
    fold.apply(record, invitations);
    at = Math.max(at, Number(record.header.at));
    for (const [id, term] of open) {
      if (fold.holds(term.who, term.role)) continue;
      done.push({ ...term, until: at });
      open.delete(id);
    }
    for (const [who, held] of fold.roles) {
      for (const role of held) {
        const id = `${who}\u0000${role}`;
        if (!open.has(id)) open.set(id, { who, role, from: at });
      }
    }
  }
  return [...done, ...open.values()].sort((a, b) => a.from - b.from);
}

/** Whether `did` held `role` once the chain's records signed at or before `at` were applied (officeTerms). */
export function heldAt(terms: readonly OfficeTerm[], did: string, role: Role, at: number): boolean {
  return terms.some((t) => t.who === did && t.role === role && t.from <= at && (t.until === undefined || at < t.until));
}

/** The unused invitation a join lists in `prev` and carries the secret of, opened by an inviter or coordinator in office. */
function invitationFor(
  code: Uint8Array,
  prev: ReadonlySet<string>,
  invitations: readonly InvitationStep[],
  used: ReadonlySet<string>,
  city: string,
  holds: (did: string, role: Role) => boolean,
): InvitationStep | undefined {
  const hash = sha256(code);
  return invitations.find((inv) => {
    const id = inv.cid.toString();
    if (!prev.has(id) || used.has(id) || inv.header.to !== city || !equalBytes(inv.hash, hash)) return false;
    return holds(inv.header.by, "inviter") || holds(inv.header.by, "coordinator");
  });
}
