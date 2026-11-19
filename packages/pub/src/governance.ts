// The city's offices as the fold goes (specs/city.md): the governance records
// are applied one at a time as they come, and each record of the city's log is
// judged by what the records before it produced. A record that comes after the
// end of the chain is applied by itself (CityFold.apply); one that does not
// (it comes after a record that lists it, before a record it lists, or beside
// another that follows the same one) sends what came so far back through
// orderChain and cityState, as the host orders the chain.

import type { CityAt, LogRecord, Office, Path } from "@pol/app-kit/pub";
import { addAt, newPath, pathOf, refersTo } from "@pol/app-kit/pub";
import {
  Cid,
  CityFold,
  extendsChain,
  type GovernanceStep,
  INVITE_TYPE,
  type InvitationStep,
  orderChain,
  parseInviteBody,
  parseRoleBody,
  ROLE_TYPE,
  type ValueMap,
} from "@pol/zu";

function stepOf(rec: LogRecord): GovernanceStep {
  return {
    cid: Cid.parse(rec.cid),
    header: { by: rec.by, ...(rec.to === undefined ? {} : { to: rec.to }), at: rec.at, prev: rec.prev.map((id) => Cid.parse(id)) },
    body: rec.body ? parseRoleBody(rec.body as ValueMap) : undefined,
  };
}

export class Governance {
  readonly city: string;
  /** The city at this point of the fold. */
  readonly at: CityAt;
  private fold: CityFold;
  /** Every city/role record to the city so far, in the order they came. */
  private readonly known: GovernanceStep[] = [];
  private readonly ids = new Set<string>();
  /** Every CID a city/role record so far lists in `prev`. */
  private readonly listed = new Set<string>();
  /** The chain's records and its forks. */
  private readonly placed = new Set<string>();
  private last: string | undefined;
  private readonly invitePaths = new Map<string, Path<InvitationStep | undefined>>();
  private invitations: InvitationStep[] = [];

  constructor(city: string) {
    this.city = city;
    this.fold = new CityFold(city);
    this.at = {
      did: city,
      resident: (did) => this.fold.residents.has(did),
      holds: (did, office: Office) => this.fold.holds(did, office),
    };
  }

  /** Takes in a record the city numbered; anything but its city/role and city/invite records is left alone. */
  push(rec: LogRecord): void {
    if (rec.to !== this.city) return;
    if (rec.type === INVITE_TYPE) this.invite(rec);
    if (rec.type !== ROLE_TYPE || this.ids.has(rec.cid)) return;
    const record = stepOf(rec);
    const listedBefore = this.listed.has(rec.cid);
    this.ids.add(rec.cid);
    for (const id of rec.prev) this.listed.add(id);
    this.known.push(record);
    // Applied by itself only when nothing waits, nothing that came lists it, and it follows the last.
    if (!listedBefore && this.placed.size === this.known.length - 1 && extendsChain(record, this.ids, this.placed, this.last)) {
      this.fold.apply(record, this.invitations);
      this.placed.add(rec.cid);
      this.last = rec.cid;
      return;
    }
    const { chain, forks } = orderChain(this.known);
    this.fold = new CityFold(this.city);
    for (const r of chain) this.fold.apply(r, this.invitations);
    this.placed.clear();
    for (const r of [...chain, ...forks]) this.placed.add(r.cid.toString());
    this.last = chain.at(-1)?.cid.toString();
  }

  /** The invitations current at their paths: a join is admitted by those current when it comes. */
  private invite(rec: LogRecord): void {
    const key = pathOf(rec);
    const hash = rec.body ? parseInviteBody(rec.body as ValueMap) : undefined;
    const data = hash ? { cid: Cid.parse(rec.cid), header: { by: rec.by, to: this.city }, hash } : undefined;
    this.invitePaths.set(key, addAt(this.invitePaths.get(key) ?? newPath<InvitationStep | undefined>(), rec, data));
    this.invitations = [];
    for (const path of this.invitePaths.values()) {
      const found = refersTo(path)?.data;
      if (found) this.invitations.push(found);
    }
  }
}
