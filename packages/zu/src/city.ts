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
 *
 * Only a record that lists the last one placed can come next, so for each
 * place only the records that list the last are looked at: the work grows
 * with the records and what they list, not with the square of the chain.
 */
export function orderChain<R extends ChainRecord>(records: readonly R[]): { chain: R[]; forks: R[] } {
  const ids = records.map((r) => r.cid.toString());
  const known = new Set(ids);
  const before = new Map<string, string[]>();
  for (const [i, r] of records.entries())
    before.set(
      ids[i] as string,
      r.header.prev.map(String).filter((id) => known.has(id)),
    );
  const first: number[] = [];
  const after = new Map<string, number[]>();
  ids.forEach((id, i) => {
    const prev = before.get(id) as string[];
    if (prev.length === 0) first.push(i);
    for (const p of new Set(prev)) {
      const listing = after.get(p);
      if (listing) listing.push(i);
      else after.set(p, [i]);
    }
  });
  const placed = new Set<string>();
  const chain: R[] = [];
  const forks: R[] = [];
  let last: string | undefined;
  for (;;) {
    const next = (last === undefined ? first : (after.get(last) ?? [])).filter((i) => {
      const id = ids[i] as string;
      return !placed.has(id) && (before.get(id) as string[]).every((p) => placed.has(p));
    });
    if (next.length === 0) break;
    next.sort((a, b) => earlier(records[a] as R, records[b] as R));
    const [chosen, ...rest] = next as [number, ...number[]];
    for (const i of rest) {
      forks.push(records[i] as R);
      placed.add(ids[i] as string);
    }
    chain.push(records[chosen] as R);
    last = ids[chosen] as string;
    placed.add(last);
  }
  return { chain, forks };
}

function earlier(a: ChainRecord, b: ChainRecord): number {
  return Number(a.header.at) - Number(b.header.at) || a.cid.compare(b.cid);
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

class ChainOrder<R extends ChainRecord> {
  private readonly taken = new Map<string, R>();
  private readonly known = new Set<string>();
  private readonly listed = new Set<string>();
  private placed = new Set<string>();
  private last: string | undefined;
  private ordered: { chain: R[]; forks: R[] } = { chain: [], forks: [] };

  get chain(): readonly R[] {
    return this.ordered.chain;
  }

  get forks(): readonly R[] {
    return this.ordered.forks;
  }

  get size(): number {
    return this.taken.size;
  }

  get(id: string): R | undefined {
    return this.taken.get(id);
  }

  add(records: readonly (readonly [string, R])[]): boolean {
    let again = false;
    for (const [id, record] of [...records].sort(([, a], [, b]) => earlier(a, b))) {
      if (this.known.has(id)) continue;
      if (!again && !this.listed.has(id) && extendsChain(record, this.known, this.placed, this.last)) {
        this.ordered.chain.push(record);
        this.placed.add(id);
        this.last = id;
      } else again = true;
      this.known.add(id);
      this.taken.set(id, record);
      for (const p of record.header.prev) this.listed.add(p.toString());
    }
    if (again) {
      this.ordered = orderChain([...this.taken.values()]);
      this.placed = new Set([...this.ordered.chain, ...this.ordered.forks].map((r) => r.cid.toString()));
      this.last = this.ordered.chain.at(-1)?.cid.toString();
    }
    return again;
  }

  replace(id: string, record: R): void {
    const was = this.taken.get(id);
    if (was === undefined) return;
    this.taken.set(id, record);
    for (const list of [this.ordered.chain, this.ordered.forks]) {
      const i = list.indexOf(was);
      if (i >= 0) list[i] = record;
    }
  }
}

export interface Proposal {
  /** The vote that opened it. */
  readonly cid: Cid;
  /** What it is about: `who`'s coordinator role (rule 5), or `who` leaving the city (rule 7, `ok` false). */
  readonly kind: "coordinator" | "resident";
  readonly who: string;
  readonly ok: boolean;
  readonly at: number;
  /** Coordinators in office just before it opened; for a removal, not counting `who`. */
  readonly n: number;
  readonly votes: ReadonlySet<string>;
}

export interface CityState {
  readonly residents: ReadonlySet<string>;
  readonly roles: ReadonlyMap<string, ReadonlySet<Role>>;
  /** Proposals that have not passed. Whether one is still open depends on the time it is asked. */
  readonly proposals: readonly Proposal[];
  /** Each person's join that an admission may list: made since they last left, while not a resident. */
  readonly waiting: ReadonlyMap<string, Cid>;
  /** When each person last stopped being a resident, and whether the coordinators voted them out (rule 7). */
  readonly left: ReadonlyMap<string, Departure>;
}

export interface Departure {
  /** The `at` of the record that made them leave. */
  readonly at: number;
  readonly voted: boolean;
}

export function hasRole(state: CityState, did: string, role: Role): boolean {
  return state.roles.get(did)?.has(role) ?? false;
}

type MutableProposal = Omit<Proposal, "votes"> & { votes: Set<string> };

const proposalKey = (kind: Proposal["kind"], who: string, ok: boolean): string => `${kind}\u0000${who}\u0000${ok}`;

/**
 * A city's state worked out one governance record at a time, by the seven rules
 * of specs/city.md, in chain order. After each record it holds the state the
 * records so far produce, which is what judges the next one (rule 1); cityState
 * runs it over a whole chain. The sets it reads out change as records are applied.
 */
export class CityFold {
  readonly residents = new Set<string>();
  readonly roles = new Map<string, Set<Role>>();
  private readonly proposals = new Map<string, MutableProposal>();
  private readonly joins = new Map<string, string>();
  private readonly waiting = new Map<string, Cid>();
  private readonly left = new Map<string, Departure>();
  private readonly used = new Set<string>();
  readonly city: string;

  constructor(city: string) {
    this.city = city;
  }

  holds(did: string, role: Role): boolean {
    return this.roles.get(did)?.has(role) ?? false;
  }

  state(): CityState {
    return {
      residents: this.residents,
      roles: this.roles,
      proposals: [...this.proposals.values()],
      waiting: this.waiting,
      left: this.left,
    };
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

    if (by === city) {
      if (body.kind === "resident") {
        if (body.ok && this.listsJoinOf(prev, body.who)) this.enter(body.who);
      } else if (body.ok) this.grant(body.who, body.kind);
      else this.revoke(body.who, body.kind);
      return;
    }

    if (body.kind === "resident") {
      if (by === body.who && body.ok) {
        this.joins.set(record.cid.toString(), by);
        if (!this.residents.has(by)) this.waiting.set(by, record.cid);
        const invitation = body.code && invitationFor(body.code, prev, invitations, this.used, city, (d, r) => this.holds(d, r));
        if (invitation) {
          this.used.add(invitation.cid.toString());
          this.enter(by);
        }
      } else if (by === body.who) {
        this.leave(by, at, false);
      } else if (body.ok && this.holds(by, "coordinator") && this.listsJoinOf(prev, body.who)) {
        this.enter(body.who);
      } else if (!body.ok && this.holds(by, "coordinator") && this.residents.has(body.who)) {
        this.vote(record, "resident", body.who, false, by, at);
      }
      return;
    }

    if (by === body.who) {
      if (!body.ok) this.revoke(by, body.kind);
      return;
    }
    if (!this.holds(by, "coordinator")) return;

    if (body.kind !== "coordinator") {
      if (body.ok) this.grant(body.who, body.kind);
      else this.revoke(body.who, body.kind);
      return;
    }

    this.vote(record, "coordinator", body.who, body.ok, by, at);
  }

  private vote(record: GovernanceStep, kind: Proposal["kind"], who: string, ok: boolean, by: string, at: number): void {
    const key = proposalKey(kind, who, ok);
    let proposal = this.proposals.get(key);
    if (proposal && at > proposal.at + PROPOSAL_MS) {
      this.proposals.delete(key);
      proposal = undefined;
    }
    if (!proposal) {
      const n = this.coordinators() - (kind === "resident" && this.holds(who, "coordinator") ? 1 : 0);
      proposal = { cid: record.cid, kind, who, ok, at, n, votes: new Set([by]) };
      this.proposals.set(key, proposal);
    } else if (!proposal.votes.has(by)) {
      proposal.votes.add(by);
    } else {
      return;
    }
    if (proposal.votes.size < Math.floor(proposal.n / 2) + 1) return;
    this.proposals.delete(key);
    if (kind === "resident") this.leave(who, at, true);
    else if (ok) this.grant(who, "coordinator");
    else this.revoke(who, "coordinator");
  }

  private enter(did: string): void {
    this.residents.add(did);
    this.waiting.delete(did);
  }

  private leave(did: string, at: number, voted: boolean): void {
    if (this.residents.has(did)) this.left.set(did, { at, voted });
    this.residents.delete(did);
    this.roles.delete(did);
    this.waiting.delete(did);
    this.proposals.delete(proposalKey("resident", did, false));
    for (const [id, who] of this.joins) if (who === did) this.joins.delete(id);
  }

  private grant(did: string, role: Role): void {
    if (!this.residents.has(did)) return;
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
 * Applies the seven rules of specs/city.md, from the first record of the chain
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
  const fold = new TermsFold(city);
  for (const record of chain) fold.apply(record, invitations);
  return fold.terms();
}

class TermsFold {
  private readonly fold: CityFold;
  private readonly done: OfficeTerm[] = [];
  private readonly open = new Map<string, OfficeTerm>();
  private at = Number.NEGATIVE_INFINITY;

  constructor(city: string) {
    this.fold = new CityFold(city);
  }

  apply(record: GovernanceStep, invitations: readonly InvitationStep[]): void {
    const fold = this.fold;
    fold.apply(record, invitations);
    this.at = Math.max(this.at, Number(record.header.at));
    for (const [id, term] of this.open) {
      if (fold.holds(term.who, term.role)) continue;
      this.done.push({ ...term, until: this.at });
      this.open.delete(id);
    }
    for (const [who, held] of fold.roles) {
      for (const role of held) {
        const id = `${who}\u0000${role}`;
        if (!this.open.has(id)) this.open.set(id, { who, role, from: this.at });
      }
    }
  }

  terms(): OfficeTerm[] {
    return [...this.done, ...this.open.values()].sort((a, b) => a.from - b.from);
  }

  state(): CityState {
    const { residents, roles, proposals, waiting, left } = this.fold.state();
    return {
      residents: new Set(residents),
      roles: new Map([...roles].map(([did, held]) => [did, new Set(held)] as const)),
      proposals: proposals.map((p) => ({ ...p, votes: new Set(p.votes) })),
      waiting: new Map(waiting),
      left: new Map(left),
    };
  }
}

/** Whether `did` held `role` once the chain's records signed at or before `at` were applied (officeTerms). */
export function heldAt(terms: readonly OfficeTerm[], did: string, role: Role, at: number): boolean {
  return terms.some((t) => t.who === did && t.role === role && t.from <= at && (t.until === undefined || at < t.until));
}

/** What a city's governance records come to: its chain, the forks beside it, its state, and who held which office when. */
export interface Governed {
  readonly chain: readonly GovernanceRecord[];
  readonly forks: readonly GovernanceRecord[];
  readonly state: CityState;
  readonly terms: readonly OfficeTerm[];
}

/**
 * A city's governance worked out as its records come, for software that keeps
 * it between readings (a host for each city, a device for the city it is in).
 * A record that extends the chain is applied to the state so far as the
 * chain's next record; one that does not, a body that came after its record
 * or other invitations work everything out again. Either way `now` answers
 * what orderChain, cityState and officeTerms give for every record taken.
 */
export class Governance {
  readonly city: string;
  private order = new ChainOrder<GovernanceRecord>();
  private fold: TermsFold;
  private applied = 0;
  private invitations: readonly InvitationStep[] = [];
  private invited = "";
  private answer: Governed | undefined;
  private readonly names = new WeakMap<Cid, string>();

  constructor(city: string) {
    this.city = city;
    this.fold = new TermsFold(city);
  }

  /** Whether a governance record with this CID (its string form) was taken. */
  has(id: string): boolean {
    return this.order.get(id) !== undefined;
  }

  /** The city/invite records current now; others than before work the state out again. */
  invite(invitations: readonly InvitationStep[]): void {
    const invited = invitations.map((i) => i.cid.toString()).join(" ");
    if (invited === this.invited) return;
    this.invitations = invitations;
    this.invited = invited;
    this.refold();
  }

  /**
   * Takes governance records of the city, in any order: those not taken yet,
   * and the body of one taken without it. One taken before and not given
   * again stays: a governance record is written once and not removed.
   */
  add(records: readonly GovernanceRecord[]): void {
    this.take(
      records.map((r) => [this.name(r.cid), r] as const),
      false,
    );
  }

  /**
   * Takes every governance record of the city held now, like `add`; when one
   * taken before is not among them, or is without the body it had, works
   * everything out from these alone.
   */
  hold(records: readonly GovernanceRecord[]): void {
    this.take(
      records.map((r) => [this.name(r.cid), r] as const),
      true,
    );
  }

  /** What the records taken come to now: the same object until another record, body or invitation changes it. */
  now(): Governed {
    this.answer ??= {
      chain: [...this.order.chain],
      forks: [...this.order.forks],
      state: this.fold.state(),
      terms: this.fold.terms(),
    };
    return this.answer;
  }

  private take(records: readonly (readonly [string, GovernanceRecord])[], whole: boolean): void {
    if (whole) {
      const found = new Set<string>();
      let lost = false;
      for (const [id, record] of records) {
        const taken = this.order.get(id);
        if (taken === undefined || found.has(id)) continue;
        found.add(id);
        if (taken.body !== undefined && record.body === undefined) lost = true;
      }
      if (lost || found.size < this.order.size) {
        this.order = new ChainOrder();
        this.refold();
      }
    }
    const fresh = new Map<string, GovernanceRecord>();
    let bodies = false;
    for (const [id, record] of records) {
      const taken = this.order.get(id) ?? fresh.get(id);
      if (taken === undefined) fresh.set(id, record);
      else if (taken.body === undefined && record.body !== undefined) {
        if (fresh.has(id)) fresh.set(id, record);
        else {
          this.order.replace(id, record);
          bodies = true;
        }
      }
    }
    const again = fresh.size > 0 && this.order.add([...fresh]);
    if (again || bodies) this.refold();
    else if (fresh.size > 0) this.catchUp();
  }

  private name(cid: Cid): string {
    let id = this.names.get(cid);
    if (id === undefined) {
      id = cid.toString();
      this.names.set(cid, id);
    }
    return id;
  }

  private refold(): void {
    this.fold = new TermsFold(this.city);
    this.applied = 0;
    this.catchUp();
  }

  private catchUp(): void {
    const chain = this.order.chain;
    for (; this.applied < chain.length; this.applied++) this.fold.apply(chain[this.applied] as GovernanceRecord, this.invitations);
    this.answer = undefined;
  }
}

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
