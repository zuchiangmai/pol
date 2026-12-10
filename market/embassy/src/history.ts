import {
  Cid,
  type CityState,
  equalBytes,
  type GovernanceRecord,
  type Invitation,
  isSeatDid,
  PROPOSAL_MS,
  type ReservedSeat,
  type Role,
  reservedNameOf,
  SEAT_ASSIGN_TYPE,
  SEAT_CLAIM_TYPE,
  SEAT_WITHDRAW_TYPE,
  type SeatStep,
  seatDid,
  seatLinkOf,
  seatOfDid,
  sha256,
  type ValueMap,
} from "@pol/zu";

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
  readonly kind: "coordinator" | "resident";
  readonly by: string;
  readonly at: number;
  readonly who: string;
  readonly ok: boolean;
  readonly proposal: string;
  readonly opened: boolean;
}

export interface History {
  readonly agrees: boolean;
  readonly joins: readonly GovernanceRecord[];
  readonly admitted: readonly Admitted[];
  readonly changed: readonly Changed[];
  readonly counted: readonly Counted[];
  readonly passed: ReadonlySet<string>;
  readonly left: readonly { readonly id: string; readonly who: string; readonly at: number; readonly voted: boolean }[];
}

const ROLES: readonly Role[] = ["coordinator", "curator", "inviter"];
const PERSON_DID = /^did:[a-z0-9]+:[A-Za-z0-9._:%-]+$/;
const personAssignable = (did: string): boolean => PERSON_DID.test(did) && !isSeatDid(did) && !did.startsWith("did:v02:");

type SeatEvent =
  | {
      readonly id: string;
      readonly phase: 0;
      readonly cid: Cid;
      readonly cidText: string;
      readonly by: string;
      readonly name: string;
      readonly at: number;
      readonly until: number;
      readonly lock: Uint8Array;
    }
  | {
      readonly id: string;
      readonly phase: 1;
      readonly cid: Cid;
      readonly cidText: string;
      readonly by: string;
      readonly targetCid: string;
      readonly at: number;
      readonly rawAt: number;
      readonly lock: Uint8Array;
    }
  | {
      readonly id: string;
      readonly phase: 2;
      readonly cid: Cid;
      readonly cidText: string;
      readonly by: string;
      readonly type: typeof SEAT_CLAIM_TYPE | typeof SEAT_ASSIGN_TYPE | typeof SEAT_WITHDRAW_TYPE;
      readonly targetCid: string;
      readonly at: number;
      readonly rawAt: number;
      readonly body: ValueMap;
    };

function compareCids(a: Cid, b: Cid): number {
  if (Cid.isCid(a) && Cid.isCid(b)) return a.compare(b);
  const sa = a.toString();
  const sb = b.toString();
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

function collectSeatEvents(city: string, invitations: readonly Invitation[], seatSteps: readonly SeatStep[]): SeatEvent[] {
  if (invitations.length === 0 && seatSteps.length === 0) return [];
  const seen = new Set<string>();
  const openAtByCid = new Map<string, number>();
  const events: SeatEvent[] = [];
  for (const inv of invitations) {
    const { key, at: rawAt } = inv.header;
    if (inv.header.to !== city || key === undefined || rawAt === undefined) continue;
    const at = Number(rawAt);
    if (!Number.isFinite(at)) continue;
    if (!(inv.hash instanceof Uint8Array) || inv.hash.length !== 32) continue;
    if (!(inv.seat instanceof Uint8Array) || inv.seat.length !== 32) continue;
    const cidText = inv.cid.toString();
    const name = reservedNameOf(key);
    if (name === undefined) continue;
    if (typeof inv.until !== "number" || !Number.isSafeInteger(inv.until) || inv.until <= 0) continue;
    const id = `open:${cidText}`;
    if (seen.has(id)) continue;
    seen.add(id);
    openAtByCid.set(cidText, at);
    events.push({ id, phase: 0, cid: inv.cid, cidText, by: inv.header.by, name, at, until: inv.until, lock: inv.seat });
  }
  for (const inv of invitations) {
    const { key, at: headerAt } = inv.header;
    if (inv.header.to !== city || key === undefined || headerAt === undefined) continue;
    const rawAt = Number(headerAt);
    if (!Number.isFinite(rawAt)) continue;
    if (!(inv.hash instanceof Uint8Array) || inv.hash.length !== 32) continue;
    if (!(inv.seat instanceof Uint8Array) || inv.seat.length !== 32) continue;
    const targetCid = seatLinkOf(key);
    if (targetCid === undefined || inv.for !== targetCid) continue;
    const openAt = openAtByCid.get(targetCid);
    if (openAt === undefined) continue;
    const cidText = inv.cid.toString();
    const id = `link:${cidText}`;
    if (seen.has(id)) continue;
    seen.add(id);
    events.push({ id, phase: 1, cid: inv.cid, cidText, by: inv.header.by, targetCid, at: Math.max(openAt, rawAt), rawAt, lock: inv.seat });
  }
  for (const step of seatSteps) {
    const { header, body } = step;
    if (header.to !== city || !body) continue;
    const { type } = header;
    if (type !== SEAT_CLAIM_TYPE && type !== SEAT_ASSIGN_TYPE && type !== SEAT_WITHDRAW_TYPE) continue;
    const rawAt = Number(header.at);
    if (!Number.isFinite(rawAt)) continue;
    const openAt = openAtByCid.get(header.key);
    if (openAt === undefined) continue;
    const cidText = step.cid.toString();
    const id = `step:${cidText}`;
    if (seen.has(id)) continue;
    seen.add(id);
    events.push({
      id,
      phase: 2,
      cid: step.cid,
      cidText,
      by: header.by,
      type,
      targetCid: header.key,
      at: Math.max(openAt, rawAt),
      rawAt,
      body,
    });
  }
  return events.sort(
    (a, b) =>
      a.at - b.at || a.phase - b.phase || (a.phase === 0 ? a.at : a.rawAt) - (b.phase === 0 ? b.at : b.rawAt) || compareCids(a.cid, b.cid),
  );
}

export function historyOf(
  city: string,
  chain: readonly GovernanceRecord[],
  invitations: readonly Invitation[],
  state: CityState,
  seatSteps: readonly SeatStep[] = [],
): History {
  const residents = new Set<string>();
  const roles = new Map<string, Set<Role>>();
  const proposals = new Map<string, { cid: string; by: string; at: number; n: number; votes: Set<string> }>();
  const joinsByCid = new Map<string, string>();
  const used = new Set<string>();
  const seatDids = new Map<string, string>();
  const seatLocks = new Map<string, { readonly seat: ReservedSeat; readonly locks: Uint8Array[] }>();
  const settledSeats = new Set<string>();
  const processedSeats = new Set<string>();
  const joins: GovernanceRecord[] = [];
  const admitted: Admitted[] = [];
  const changed: Changed[] = [];
  const counted: Counted[] = [];
  const passed = new Set<string>();
  const left: { id: string; who: string; at: number; voted: boolean }[] = [];
  let lastAt = Number.NEGATIVE_INFINITY;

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
  const coordinators = (): number => [...roles.entries()].filter(([did, held]) => !isSeatDid(did) && held.has("coordinator")).length;
  const leave = (who: string, id: string, by: string, at: number, voted: boolean): void => {
    if (residents.delete(who)) left.push({ id, who, at, voted });
    for (const role of ROLES) revoke(who, role, id, by, at);
    roles.delete(who);
    const scid = seatOfDid(who);
    if (scid !== undefined) settledSeats.add(scid);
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
  const enact = (kind: Counted["kind"], who: string, ok: boolean, id: string, by: string, at: number): void => {
    if (kind === "resident") leave(who, id, by, at, true);
    else if (ok) grant(who, "coordinator", id, by, at);
    else revoke(who, "coordinator", id, by, at);
  };

  function rekeyProposals(standIn: string, personDid: string, id: string, at: number): void {
    const cases: readonly (readonly [Counted["kind"], boolean])[] = [
      ["coordinator", true],
      ["coordinator", false],
      ["resident", false],
    ];
    for (const [kind, ok] of cases) {
      const oldKey = `${kind}\u0000${standIn}\u0000${ok}`;
      const from = proposals.get(oldKey);
      if (!from) continue;
      proposals.delete(oldKey);
      if (at > from.at + PROPOSAL_MS) continue;
      const newKey = `${kind}\u0000${personDid}\u0000${ok}`;
      let existing = proposals.get(newKey);
      if (existing && at > existing.at + PROPOSAL_MS) {
        proposals.delete(newKey);
        existing = undefined;
      }
      if (existing) {
        for (const v of from.votes) if (v !== personDid) existing.votes.add(v);
        if (existing.votes.size >= Math.floor(existing.n / 2) + 1) {
          passed.add(existing.cid);
          proposals.delete(newKey);
          enact(kind, personDid, ok, id, existing.by, at);
        }
        continue;
      }
      from.votes.delete(personDid);
      if (from.votes.size === 0 || (kind === "resident" && !residents.has(personDid))) continue;
      const moved = { ...from };
      if (moved.votes.size >= Math.floor(moved.n / 2) + 1) {
        passed.add(moved.cid);
        enact(kind, personDid, ok, id, moved.by, at);
      } else {
        proposals.set(newKey, moved);
      }
    }
  }

  function settleSeat(cid: string, personDid: string, stepCid: string, at: number): void {
    const standIn = seatDid(cid);
    settledSeats.add(cid);
    seatDids.set(standIn, personDid);
    const wasRoles = roles.get(standIn);
    residents.delete(standIn);
    roles.delete(standIn);
    admit(personDid, cid, stepCid, cid, at, cid);
    for (const r of wasRoles ?? []) {
      const appointer = [...changed].reverse().find((c) => c.who === standIn && c.role === r && c.on)?.by ?? "";
      grant(personDid, r, stepCid, appointer, at);
    }
    rekeyProposals(standIn, personDid, stepCid, at);
  }

  function tryApplySeatEvent(ev: SeatEvent): boolean {
    if (ev.phase === 0) {
      if (ev.by !== city && !holds(ev.by, "coordinator")) return false;
      const seat: ReservedSeat = { cid: ev.cidText, by: ev.by, name: ev.name, at: ev.at, until: ev.until };
      const standIn = seatDid(ev.cidText);
      seatLocks.set(ev.cidText, { seat, locks: [ev.lock] });
      admit(standIn, ev.cidText, `${ev.cidText}~seat`, ev.by, ev.at);
      return true;
    }
    if (ev.phase === 1) {
      const target = seatLocks.get(ev.targetCid);
      if (!target || settledSeats.has(ev.targetCid) || ev.rawAt > target.seat.until) return false;
      if (ev.by !== target.seat.by && ev.by !== city && !holds(ev.by, "coordinator")) return false;
      target.locks.push(ev.lock);
      return true;
    }
    const target = seatLocks.get(ev.targetCid);
    if (!target || settledSeats.has(ev.targetCid)) return false;
    if (ev.type === SEAT_CLAIM_TYPE) {
      const code = ev.body.code;
      if (!(code instanceof Uint8Array) || code.length !== 32 || ev.rawAt > target.seat.until || !personAssignable(ev.by)) return false;
      if (!target.locks.some((lock) => equalBytes(sha256(code), lock))) return false;
      settleSeat(target.seat.cid, ev.by, ev.cidText, ev.at);
      return true;
    }
    if (ev.type === SEAT_ASSIGN_TYPE) {
      const did = ev.body.did;
      if (typeof did !== "string" || !personAssignable(did) || ev.rawAt > target.seat.until) return false;
      if (ev.by !== city && !holds(ev.by, "coordinator")) return false;
      settleSeat(target.seat.cid, did, ev.cidText, ev.at);
      return true;
    }
    if (ev.by !== target.seat.by && ev.by !== city && !holds(ev.by, "coordinator")) return false;
    const standIn = seatDid(target.seat.cid);
    settledSeats.add(target.seat.cid);
    leave(standIn, ev.cidText, ev.by, ev.at, false);
    for (const ok of [true, false]) proposals.delete(`coordinator\u0000${standIn}\u0000${ok}`);
    return true;
  }

  function flushSeatEvents(events: readonly SeatEvent[], untilAt: number, finalizeBefore: number): void {
    for (const ev of events) {
      if (ev.at > untilAt) break;
      if (processedSeats.has(ev.id)) continue;
      if (tryApplySeatEvent(ev) || ev.at < finalizeBefore) processedSeats.add(ev.id);
    }
  }

  function vote(kind: Counted["kind"], who: string, ok: boolean, id: string, by: string, at: number): void {
    const key = `${kind}\u0000${who}\u0000${ok}`;
    let proposal = proposals.get(key);
    if (proposal && at > proposal.at + PROPOSAL_MS) {
      proposals.delete(key);
      proposal = undefined;
    }
    let opened = false;
    if (!proposal) {
      const n = coordinators() - (kind === "resident" && !isSeatDid(who) && holds(who, "coordinator") ? 1 : 0);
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
    enact(kind, who, ok, id, proposal.by, at);
  }

  const seatEvents = collectSeatEvents(city, invitations, seatSteps);

  for (const record of chain) {
    const { header, body } = record;
    const rawAt = Number(header.at);
    const effAt = Math.max(lastAt, Number.isFinite(rawAt) ? rawAt : 0);
    flushSeatEvents(seatEvents, effAt, effAt);
    lastAt = effAt;
    if (!body || header.to !== city) {
      flushSeatEvents(seatEvents, effAt, effAt);
      continue;
    }
    const id = record.cid.toString();
    const by = header.by;
    const prev = new Set(header.prev.map(String));
    const at = rawAt;
    const targetWho = seatDids.get(body.who) ?? body.who;

    if (by === city) {
      if (body.kind === "resident") {
        const join = body.ok ? joinListed(prev, targetWho) : undefined;
        if (join !== undefined) admit(targetWho, join, id, by, at);
      } else if (body.ok) grant(targetWho, body.kind, id, by, at);
      else revoke(targetWho, body.kind, id, by, at);
      flushSeatEvents(seatEvents, effAt, effAt);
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
        const join = joinListed(prev, targetWho);
        if (join !== undefined) admit(targetWho, join, id, by, at);
      } else if (!body.ok && holds(by, "coordinator") && residents.has(targetWho)) {
        vote("resident", targetWho, false, id, by, at);
      }
      flushSeatEvents(seatEvents, effAt, effAt);
      continue;
    }

    if (by === body.who || by === targetWho) {
      if (!body.ok) revoke(by, body.kind, id, by, at);
      flushSeatEvents(seatEvents, effAt, effAt);
      continue;
    }
    if (!holds(by, "coordinator")) {
      flushSeatEvents(seatEvents, effAt, effAt);
      continue;
    }

    if (body.kind !== "coordinator") {
      if (body.ok) grant(targetWho, body.kind, id, by, at);
      else revoke(targetWho, body.kind, id, by, at);
      flushSeatEvents(seatEvents, effAt, effAt);
      continue;
    }

    vote("coordinator", targetWho, body.ok, id, by, at);
    flushSeatEvents(seatEvents, effAt, effAt);
  }

  flushSeatEvents(seatEvents, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY);

  const same = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => a.size === b.size && [...a].every((x) => b.has(x));
  const holdersOf = (map: ReadonlyMap<string, ReadonlySet<Role>>, role: Role): Set<string> =>
    new Set([...map].filter(([, held]) => held.has(role)).map(([did]) => did));
  const agrees = same(residents, state.residents) && ROLES.every((role) => same(holdersOf(roles, role), holdersOf(state.roles, role)));
  return { agrees, joins, admitted, changed, counted, passed, left };
}
