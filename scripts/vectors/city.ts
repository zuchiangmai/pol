// Writes vectors/city.json with the reference implementation in packages/zu:
// cases for "Working Out the State" of specs/city.md. Each case is a set of
// signed governance records, given in a shuffled order, with the chain they
// make, its forks, the state at its end, the office terms, and who is what at
// each time a record of the chain changes something.
//
// The records are signed with keys from fixed seeds and Ed25519 signatures are
// deterministic, so the file comes out the same each time; city.test.ts beside
// this file checks that. Each case also states facts written by hand, and the
// file is not written when packages/zu disagrees with one of them.
//
// Run: node scripts/vectors/city.ts

import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  bodyCid,
  Cid,
  CityFold,
  cityState,
  DRISL,
  decode,
  encode,
  type GovernanceRecord,
  type Header,
  heldAt,
  INVITE_TYPE,
  type Invitation,
  isValueMap,
  type Kind,
  officeTerms,
  orderChain,
  PROPOSAL_MS,
  parseInviteBody,
  parseRoleBody,
  ROLE_TYPE,
  type Role,
  type RoleBody,
  recordCid,
  type Signer,
  secretKeySigner,
  sha256,
  signRecord,
  toHex,
  utf8,
  type ValueMap,
} from "../../packages/zu/src/index.ts";

const T0 = 1794528000000; // specs/record.md
const STEP_MS = 1000;
const KINDS: readonly Kind[] = ["resident", "coordinator", "curator", "inviter"];
const ROLES: readonly Role[] = ["coordinator", "curator", "inviter"];

/** A DID of 24 times one letter: valid did:zu syntax, and plainly made up. */
const didOf = (letter: string) => `did:zu:${letter.repeat(24)}`;
const CITY = didOf("c");
const OTHER_CITY = didOf("x");
const PEOPLE = ["a", "b", "d", "e", "f", "g", "h", "i", "j", "k", "m", "n"] as const;
type Who = (typeof PEOPLE)[number] | "city";
const did = (who: Who) => (who === "city" ? CITY : didOf(who));

// Test keys from fixed seeds, never used for real data.
const signers = new Map<string, Signer>(
  [...PEOPLE, "city"].map((who) => [did(who as Who), secretKeySigner(sha256(utf8(`vectors/city.json ${who}`)))]),
);
const signerOf = (who: Who) => signers.get(did(who)) as Signer;
/** An invitation's secret: 16 bytes, from a fixed seed. */
const secret = (n: number) => sha256(utf8(`vectors/city.json secret ${n}`)).slice(0, 16);

type Body = ValueMap | { readonly missing: true } | { readonly raw: Uint8Array };
type Placed = "chain" | "fork" | "none";

interface Made {
  readonly cid: Cid;
  readonly header: Header;
  readonly placed: Placed;
}

interface Fact {
  readonly who: Who;
  readonly kind: Kind;
  readonly t: number;
  readonly holds: boolean;
}

const roleBody = (who: Who, kind: string, ok: boolean, code?: Uint8Array): ValueMap =>
  code === undefined ? { who: did(who), kind, ok } : { who: did(who), kind, ok, code };

/** One case: records made in the order the chain is meant to have, each listing the last unless told otherwise. */
class Case {
  readonly records: Made[] = [];
  readonly invitations: Made[] = [];
  readonly bodies = new Map<string, Uint8Array>();
  readonly facts: Fact[] = [];
  private last: Cid | undefined;
  private at = T0;
  private n = 0;

  readonly name: string;
  readonly about: string;

  constructor(name: string, about: string) {
    this.name = name;
    this.about = about;
  }

  private keep(body: Body): Cid | null {
    if ("missing" in body) return bodyCid({ missing: true, n: this.n });
    const bytes = "raw" in body ? (body.raw as Uint8Array) : encode(body as ValueMap);
    const cid = Cid.of(DRISL, bytes);
    this.bodies.set(cid.toString(), bytes);
    return cid;
  }

  /** A city/role record by `by`. It lists the last record of the chain and `acts`, or exactly `prev` when given. */
  async role(
    by: Who,
    body: Body,
    o: { acts?: readonly Cid[]; prev?: readonly Cid[]; at?: number; to?: string; placed?: Placed } = {},
  ): Promise<Made> {
    this.at = o.at ?? this.at + STEP_MS;
    const prev = o.prev ?? [...(this.last ? [this.last] : []), ...(o.acts ?? [])];
    const header = await signRecord(
      { by: did(by), to: o.to ?? CITY, type: ROLE_TYPE, key: `r${this.n++}`, at: this.at, prev: [...prev], body: this.keep(body) },
      signerOf(by),
    );
    const made = { cid: recordCid(header), header, placed: o.placed ?? "chain" };
    if (made.placed === "chain") this.last = made.cid;
    this.records.push(made);
    return made;
  }

  /** A city/invite record; invitations are not on the chain. */
  async invite(by: Who, code: Uint8Array, o: { to?: string } = {}): Promise<Made> {
    const header = await signRecord(
      { by: did(by), to: o.to ?? CITY, type: INVITE_TYPE, key: `i${this.n++}`, at: T0, body: this.keep({ hash: sha256(code) }) },
      signerOf(by),
    );
    const made = { cid: recordCid(header), header, placed: "none" as const };
    this.invitations.push(made);
    return made;
  }

  join = (who: Who, o: { code?: Uint8Array; acts?: readonly Cid[] } = {}) =>
    this.role(who, roleBody(who, "resident", true, o.code), o.acts ? { acts: o.acts } : {});
  admit = (by: Who, who: Who, join?: Made) => this.role(by, roleBody(who, "resident", true), join ? { acts: [join.cid] } : {});
  /** A join and the city's admission of it. */
  async resident(who: Who): Promise<Made> {
    return this.admit("city", who, await this.join(who));
  }
  appoint = (by: Who, who: Who, kind: string, ok = true, o: { at?: number } = {}) => this.role(by, roleBody(who, kind, ok), o);

  /** Says, by hand, whether `who` is `kind` at time `t`. */
  fact(who: Who, kind: Kind, t: number, holds: boolean): void {
    this.facts.push({ who, kind, t, holds });
  }
  /** The fact just before `record` and at it. */
  change(who: Who, kind: Kind, record: Made, now: boolean): void {
    this.fact(who, kind, record.header.at as number, now);
    this.fact(who, kind, (record.header.at as number) - 1, !now);
  }
  none(who: Who, kind: Kind, record: Made): void {
    this.fact(who, kind, record.header.at as number, false);
  }
}

// ------------------------------------------------------------------ the cases

async function cases(): Promise<Case[]> {
  const out: Case[] = [];
  const make = (name: string, about: string) => {
    const c = new Case(name, about);
    out.push(c);
    return c;
  };

  {
    const c = make("the city acts at once", "Records by the city admit a join, appoint and dismiss at once; a role needs a resident.");
    const join = await c.join("a");
    c.none("a", "resident", join);
    const admitted = await c.admit("city", "a", join);
    c.change("a", "resident", admitted, true);
    const coordinator = await c.appoint("city", "a", "coordinator");
    c.change("a", "coordinator", coordinator, true);
    const curator = await c.appoint("city", "a", "curator");
    c.change("a", "curator", curator, true);
    const inviter = await c.appoint("city", "a", "inviter");
    c.change("a", "inviter", inviter, true);
    const stranger = await c.appoint("city", "b", "curator");
    c.none("b", "curator", stranger);
    const noJoin = await c.admit("city", "b");
    c.none("b", "resident", noJoin);
    const dismissed = await c.appoint("city", "a", "curator", false);
    c.change("a", "curator", dismissed, false);
    const notLeaving = await c.appoint("city", "a", "resident", false);
    c.fact("a", "resident", notLeaving.header.at as number, true);
    c.fact("a", "coordinator", notLeaving.header.at as number, true);
  }

  {
    const c = make(
      "a join admitted by a coordinator",
      "An admission by a coordinator in office that lists the join; not by a resident, and not without the join.",
    );
    await c.resident("a");
    await c.appoint("city", "a", "coordinator");
    await c.resident("d");
    const join = await c.join("b");
    const byResident = await c.admit("d", "b", join);
    c.none("b", "resident", byResident);
    const withoutJoin = await c.admit("a", "b");
    c.none("b", "resident", withoutJoin);
    await c.join("e");
    const admitted = await c.admit("a", "b", join);
    c.change("b", "resident", admitted, true);
    // It lists b's join, and its prev, b's admission, is not e's join either.
    const othersJoin = await c.admit("a", "e", join);
    c.none("e", "resident", othersJoin);
  }

  {
    const c = make(
      "a join with an invitation's code",
      "An invitation opened by an inviter or coordinator in office admits the first join that lists it and carries its secret.",
    );
    await c.resident("a");
    await c.appoint("city", "a", "coordinator");
    await c.resident("b");
    await c.appoint("a", "b", "inviter");
    const byInviter = await c.invite("b", secret(1));
    const byResident = await c.invite("d", secret(2));
    const forOther = await c.invite("b", secret(3), { to: OTHER_CITY });
    const byCoordinator = await c.invite("a", secret(4));
    const later = await c.invite("b", secret(5));
    const notListed = await c.invite("a", secret(6));
    const e = await c.join("e", { code: secret(1), acts: [byInviter.cid] });
    c.change("e", "resident", e, true);
    const f = await c.join("f", { code: secret(1), acts: [byInviter.cid] });
    c.none("f", "resident", f);
    const g = await c.join("g", { code: secret(2), acts: [byResident.cid] });
    c.none("g", "resident", g);
    const h = await c.join("h", { code: secret(3), acts: [forOther.cid] });
    c.none("h", "resident", h);
    const wrong = await c.join("i", { code: secret(5), acts: [byCoordinator.cid] });
    c.none("i", "resident", wrong);
    const i = await c.join("i", { code: secret(4), acts: [byCoordinator.cid] });
    c.change("i", "resident", i, true);
    await c.appoint("a", "b", "inviter", false);
    const j = await c.join("j", { code: secret(5), acts: [later.cid] });
    c.none("j", "resident", j);
    const k = await c.join("k", { code: secret(6) });
    c.none("k", "resident", k);
    const admitted = await c.admit("a", "k", k);
    c.change("k", "resident", admitted, true);
    // The invitation k's join carried the secret of but did not list is still unused.
    c.change("m", "resident", await c.join("m", { code: secret(6), acts: [notListed.cid] }), true);
  }

  {
    const c = make(
      "leaving ends every role",
      "A resident's own record that they leave ends residence and every role at once; a new join starts without roles.",
    );
    await c.resident("a");
    await c.appoint("city", "a", "coordinator");
    const join = await c.join("b");
    await c.admit("a", "b", join);
    await c.appoint("city", "b", "coordinator");
    await c.appoint("a", "b", "curator");
    await c.appoint("a", "b", "inviter");
    const leave = await c.appoint("b", "b", "resident", false);
    for (const kind of KINDS) c.change("b", kind, leave, false);
    const outsider = await c.appoint("d", "d", "resident", false);
    c.none("d", "resident", outsider);
    const again = await c.join("b");
    const back = await c.admit("a", "b", again);
    c.change("b", "resident", back, true);
    c.none("b", "coordinator", back);
    c.none("b", "curator", back);
  }

  {
    const c = make(
      "curators and inviters by one coordinator",
      "One coordinator in office appoints and dismisses curators and inviters at once; others cannot.",
    );
    await c.resident("a");
    await c.appoint("city", "a", "coordinator");
    await c.resident("b");
    await c.resident("d");
    const curator = await c.appoint("a", "b", "curator");
    c.change("b", "curator", curator, true);
    const inviter = await c.appoint("a", "b", "inviter");
    c.change("b", "inviter", inviter, true);
    const byCurator = await c.appoint("b", "d", "curator");
    c.none("d", "curator", byCurator);
    const byResident = await c.appoint("d", "b", "inviter", false);
    c.fact("b", "inviter", byResident.header.at as number, true);
    const notResident = await c.appoint("a", "e", "inviter");
    c.none("e", "inviter", notResident);
    const dismissed = await c.appoint("a", "b", "curator", false);
    c.change("b", "curator", dismissed, false);
    c.fact("b", "inviter", dismissed.header.at as number, true);
  }

  {
    const c = make("a coordinator by 1 of 1", "With one coordinator in office, its vote is n / 2 + 1 = 1 and takes effect at once.");
    await c.resident("a");
    await c.appoint("city", "a", "coordinator");
    await c.resident("b");
    const vote = await c.appoint("a", "b", "coordinator");
    c.change("b", "coordinator", vote, true);
  }

  {
    const c = make("a coordinator by 2 of 2", "With two coordinators in office, the first vote opens a proposal and the second passes it.");
    await c.resident("a");
    await c.resident("b");
    await c.appoint("city", "a", "coordinator");
    await c.appoint("city", "b", "coordinator");
    await c.resident("d");
    const first = await c.appoint("a", "d", "coordinator");
    c.none("d", "coordinator", first);
    const second = await c.appoint("b", "d", "coordinator");
    c.change("d", "coordinator", second, true);
  }

  {
    const c = make(
      "a coordinator by 2 of 3",
      "n is the number in office just before the proposal: a coordinator appointed while it is open does not raise it. A repeated vote and a vote by a resident do not count.",
    );
    for (const who of ["a", "b", "d", "e", "f", "g"] as const) await c.resident(who);
    for (const who of ["a", "b", "d"] as const) await c.appoint("city", who, "coordinator");
    const opened = await c.appoint("a", "e", "coordinator");
    c.none("e", "coordinator", opened);
    const again = await c.appoint("a", "e", "coordinator");
    c.none("e", "coordinator", again);
    const byResident = await c.appoint("g", "e", "coordinator");
    c.none("e", "coordinator", byResident);
    const fourth = await c.appoint("city", "f", "coordinator");
    c.change("f", "coordinator", fourth, true);
    c.none("e", "coordinator", fourth);
    const passed = await c.appoint("b", "e", "coordinator");
    c.change("e", "coordinator", passed, true);
  }

  {
    const c = make("a dismissal by 3 of 4", "With four coordinators in office, a dismissal passes with the third vote.");
    for (const who of ["a", "b", "d", "e"] as const) await c.resident(who);
    for (const who of ["a", "b", "d", "e"] as const) await c.appoint("city", who, "coordinator");
    await c.appoint("a", "e", "coordinator", false);
    const second = await c.appoint("b", "e", "coordinator", false);
    c.fact("e", "coordinator", second.header.at as number, true);
    const third = await c.appoint("d", "e", "coordinator", false);
    c.change("e", "coordinator", third, false);
    c.fact("e", "resident", third.header.at as number, true);
  }

  {
    const c = make(
      "a removal by 2 of 3",
      "Coordinators vote a resident out with kind resident and ok false; it passes as a coordinator's appointment does. A resident's vote does not count. Leaving ends every role.",
    );
    for (const who of ["a", "b", "d", "e", "g"] as const) await c.resident(who);
    for (const who of ["a", "b", "d"] as const) await c.appoint("city", who, "coordinator");
    await c.appoint("a", "g", "curator");
    const opened = await c.appoint("a", "g", "resident", false);
    c.fact("g", "resident", opened.header.at as number, true);
    const byResident = await c.appoint("e", "g", "resident", false);
    c.fact("g", "resident", byResident.header.at as number, true);
    const passed = await c.appoint("b", "g", "resident", false);
    c.change("g", "resident", passed, false);
    c.change("g", "curator", passed, false);
  }

  {
    const c = make(
      "removing a coordinator",
      "n does not count the person being removed: of two coordinators, one vote removes the other. A dismissal opened about them stays a separate proposal.",
    );
    for (const who of ["a", "b"] as const) await c.resident(who);
    for (const who of ["a", "b"] as const) await c.appoint("city", who, "coordinator");
    await c.resident("d");
    await c.appoint("city", "d", "coordinator");
    const dismissal = await c.appoint("a", "d", "coordinator", false);
    c.fact("d", "coordinator", dismissal.header.at as number, true);
    const removed = await c.appoint("b", "d", "resident", false);
    c.fact("d", "resident", removed.header.at as number, true);
    const passed = await c.appoint("a", "d", "resident", false);
    c.change("d", "resident", passed, false);
    c.change("d", "coordinator", passed, false);
  }

  {
    const c = make(
      "a removal closes when the person leaves",
      "Leaving closes a removal about the person; after they join again, an earlier vote does not count, and a new vote opens a new proposal, left open.",
    );
    for (const who of ["a", "b", "d", "e"] as const) await c.resident(who);
    for (const who of ["a", "b", "d"] as const) await c.appoint("city", who, "coordinator");
    await c.appoint("a", "e", "resident", false);
    const left = await c.role("e", roleBody("e", "resident", false));
    c.change("e", "resident", left, false);
    const back = await c.admit("a", "e", await c.join("e"));
    c.change("e", "resident", back, true);
    const vote = await c.appoint("b", "e", "resident", false);
    c.fact("e", "resident", vote.header.at as number, true);
  }

  {
    const c = make(
      "a proposal closes after 14 days",
      "A vote whose at is more than 14 days after the proposal's opens a new one instead; a vote exactly 14 days after still counts. One proposal is left open.",
    );
    for (const who of ["a", "b", "d", "e", "f"] as const) await c.resident(who);
    await c.appoint("city", "a", "coordinator");
    await c.appoint("city", "b", "coordinator");
    const opened = await c.appoint("a", "d", "coordinator");
    const late = await c.appoint("b", "d", "coordinator", true, { at: (opened.header.at as number) + PROPOSAL_MS + 1 });
    c.none("d", "coordinator", late);
    const passed = await c.appoint("a", "d", "coordinator", true, { at: (opened.header.at as number) + PROPOSAL_MS + 2 });
    c.change("d", "coordinator", passed, true);
    const n3 = await c.appoint("a", "e", "coordinator");
    c.none("e", "coordinator", n3);
    const onTime = await c.appoint("b", "e", "coordinator", true, { at: (n3.header.at as number) + PROPOSAL_MS });
    c.change("e", "coordinator", onTime, true);
    const open = await c.appoint("a", "f", "coordinator");
    c.none("f", "coordinator", open);
  }

  {
    const c = make(
      "giving up",
      "Anyone gives up a role they hold with their own record, at once; a coordinator's is no vote. Taking a role with one's own record does nothing.",
    );
    await c.resident("a");
    await c.resident("b");
    await c.resident("d");
    await c.appoint("city", "a", "coordinator");
    await c.appoint("city", "b", "coordinator");
    await c.appoint("a", "b", "curator");
    await c.appoint("a", "b", "inviter");
    const curator = await c.appoint("b", "b", "curator", false);
    c.change("b", "curator", curator, false);
    const coordinator = await c.appoint("b", "b", "coordinator", false);
    c.change("b", "coordinator", coordinator, false);
    c.fact("b", "inviter", coordinator.header.at as number, true);
    const notHeld = await c.appoint("d", "d", "curator", false);
    c.none("d", "curator", notHeld);
    const self = await c.appoint("b", "b", "curator");
    c.none("b", "curator", self);
    const selfVote = await c.appoint("b", "b", "coordinator");
    c.none("b", "coordinator", selfVote);
    c.fact("b", "resident", selfVote.header.at as number, true);
  }

  {
    const c = make(
      "records no rule gives effect to",
      "Records that stay on the chain and change nothing: a resident appointing, an unknown kind, a record for another city, a vote by a resident, a dismissal from a role not held.",
    );
    await c.resident("a");
    await c.appoint("city", "a", "coordinator");
    await c.resident("b");
    await c.resident("d");
    const byResident = await c.appoint("b", "d", "curator");
    c.none("d", "curator", byResident);
    const unknown = await c.appoint("a", "b", "mayor");
    c.none("b", "curator", unknown);
    const elsewhere = await c.role("a", roleBody("b", "curator", true), { to: OTHER_CITY });
    c.none("b", "curator", elsewhere);
    const vote = await c.appoint("b", "d", "coordinator");
    c.none("d", "coordinator", vote);
    const notHeld = await c.appoint("city", "b", "inviter", false);
    c.none("b", "inviter", notHeld);
    c.fact("b", "resident", notHeld.header.at as number, true);
  }

  {
    const c = make(
      "a fork",
      "Two records list the same record as the one before them: the chain takes the earlier at, then the lower CID, and reports the others as forks. A record that lists only a fork is not on the chain.",
    );
    await c.resident("a");
    const base = await c.appoint("city", "a", "coordinator");
    const kept = await c.appoint("city", "a", "curator", true, { at: (base.header.at as number) + 1000 });
    const lost = await c.role("city", roleBody("a", "inviter", true), {
      prev: [base.cid],
      at: (base.header.at as number) + 2000,
      placed: "fork",
    });
    c.fact("a", "curator", kept.header.at as number, true);
    c.none("a", "inviter", lost);
    const onLost = await c.role("city", roleBody("a", "inviter", true), {
      prev: [lost.cid],
      at: (lost.header.at as number) + 1000,
      placed: "none",
    });
    c.none("a", "inviter", onLost);
    // Two records with the same at: the lower CID is the next, whichever it is.
    const at = (onLost.header.at as number) + 1000;
    const tied = [
      await c.role("city", roleBody("a", "curator", false), { prev: [kept.cid], at, placed: "none" }),
      await c.role("city", roleBody("a", "inviter", true), { prev: [kept.cid], at, placed: "none" }),
    ].sort((x, y) => x.cid.compare(y.cid)) as [Made, Made];
    c.records.splice(c.records.indexOf(tied[0]), 1, { ...tied[0], placed: "chain" });
    c.records.splice(c.records.indexOf(tied[1]), 1, { ...tied[1], placed: "fork" });
    const winner = tied[0];
    const body = decode(c.bodies.get(winner.header.body?.toString() ?? "") as Uint8Array) as ValueMap;
    c.fact("a", body.kind as Kind, at, body.ok as boolean);
    const after = await c.role("city", roleBody("a", "coordinator", false), { prev: [winner.cid], at: at + 1000 });
    c.change("a", "coordinator", after, false);
  }

  {
    const c = make(
      "bodies missing or unparsable",
      "A record whose body did not come, is not DRISL, is not a map, or is not a city/role body stays on the chain with no effect.",
    );
    const missingJoin = await c.role("a", { missing: true });
    const admitted = await c.admit("city", "a", missingJoin);
    c.none("a", "resident", admitted);
    const join = await c.join("b");
    const raw = await c.role("city", { raw: Uint8Array.of(0xff, 0x00) }, { acts: [join.cid] });
    c.none("b", "resident", raw);
    const list = await c.role("city", { raw: encode([did("b"), "resident", true]) }, { acts: [join.cid] });
    c.none("b", "resident", list);
    const wrongType = await c.role("city", { who: did("b"), kind: "resident", ok: "yes" }, { acts: [join.cid] });
    c.none("b", "resident", wrongType);
    const codeText = await c.role("city", { who: did("b"), kind: "resident", ok: true, code: "secret" }, { acts: [join.cid] });
    c.none("b", "resident", codeText);
    const good = await c.admit("city", "b", join);
    c.change("b", "resident", good, true);
    const noBody = await c.role("city", { missing: true });
    c.none("b", "coordinator", noBody);
  }

  return out;
}

// ------------------------------------------------------------------ working it out

/** Mulberry32: a small seeded generator, so the shuffle is the same each time. */
function shuffled<T>(items: readonly T[], seed: number): T[] {
  let s = seed >>> 0;
  const next = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  if (out.length > 1 && out.every((x, i) => x === items[i])) out.push(out.shift() as T);
  return out;
}

/** A city/role body as software reads it: undefined when it did not come, is not DRISL, not a map, or not a role body. */
function roleBodyOf(bytes: Uint8Array | undefined): RoleBody | undefined {
  if (!bytes) return undefined;
  let value: unknown;
  try {
    value = decode(bytes);
  } catch {
    return undefined;
  }
  return isValueMap(value) ? parseRoleBody(value) : undefined;
}

const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

function work(c: Case, seed: number) {
  const given = shuffled(c.records, seed);
  const loaded: GovernanceRecord[] = given.map(({ cid, header }) => ({
    cid,
    header,
    body: roleBodyOf(header.body ? c.bodies.get(header.body.toString()) : undefined),
  }));
  const invitations: Invitation[] = c.invitations.flatMap(({ cid, header }) => {
    const value = decode(c.bodies.get(header.body?.toString() ?? "") as Uint8Array);
    const hash = isValueMap(value) ? parseInviteBody(value) : undefined;
    return hash ? [{ cid, header, hash }] : [];
  });
  const { chain, forks } = orderChain(loaded);
  const ids = (rs: readonly { cid: Cid }[]) => rs.map((r) => r.cid.toString());
  const meant = (placed: Placed) => ids(c.records.filter((r) => r.placed === placed));
  if (!sameList(ids(chain), meant("chain")) || !sameList(ids(forks).sort(), meant("fork").sort())) {
    throw new Error(`${c.name}: orderChain does not give the chain the case was built as`);
  }

  const state = cityState(CITY, chain, invitations);
  const terms = officeTerms(CITY, chain, invitations);
  const times = [...new Set([T0 - 1, ...chain.flatMap((r) => [Number(r.header.at) - 1, Number(r.header.at)])])].sort((a, b) => a - b);
  const kindsAt = (t: number) => {
    const fold = new CityFold(CITY);
    for (const r of chain) if (Number(r.header.at) <= t) fold.apply(r, invitations);
    const holds = new Map<string, Kind[]>();
    for (const who of PEOPLE) {
      const d = did(who);
      for (const role of ROLES) {
        if (fold.holds(d, role) !== heldAt(terms, d, role, t))
          throw new Error(`${c.name}: heldAt and the chain up to ${t} disagree for ${who}`);
      }
      const kinds = KINDS.filter((k) => (k === "resident" ? fold.residents.has(d) : heldAt(terms, d, k, t)));
      if (kinds.length > 0) holds.set(d, kinds);
    }
    return holds;
  };
  for (const f of c.facts) {
    const holds = (kindsAt(f.t).get(did(f.who)) ?? []).includes(f.kind);
    if (holds !== f.holds) throw new Error(`${c.name}: ${f.who} is ${holds ? "" : "not "}${f.kind} at ${f.t}, the case says otherwise`);
  }

  const records = given.map(({ cid, header }) => ({ cid: cid.toString(), hex: toHex(encode(header)) }));
  const bodies = Object.fromEntries([...c.bodies].sort(([a], [b]) => (a < b ? -1 : 1)).map(([cid, bytes]) => [cid, toHex(bytes)]));
  return {
    name: c.name,
    about: c.about,
    records,
    invitations: c.invitations.map(({ cid, header }) => ({ cid: cid.toString(), hex: toHex(encode(header)) })),
    bodies,
    chain: ids(chain),
    forks: ids(forks),
    state: {
      residents: [...state.residents].sort(),
      roles: Object.fromEntries(
        [...state.roles]
          .filter(([, held]) => held.size > 0)
          .sort(([a], [b]) => (a < b ? -1 : 1))
          .map(([who, held]) => [who, [...held].sort()]),
      ),
      proposals: [...state.proposals]
        .sort((a, b) => a.at - b.at || a.cid.compare(b.cid))
        .map((p) => ({ opened: p.cid.toString(), who: p.who, ok: p.ok, at: p.at, n: p.n, votes: [...p.votes].sort() })),
    },
    terms: terms
      .map((t) => ({ who: t.who, role: t.role, from: t.from, until: t.until ?? null }))
      .sort((a, b) => a.from - b.from || (a.who < b.who ? -1 : a.who > b.who ? 1 : 0) || (a.role < b.role ? -1 : a.role > b.role ? 1 : 0)),
    at: times.map((t) => ({ t, holds: Object.fromEntries(kindsAt(t)) })),
  };
}

/** The text of vectors/city.json. */
export async function cityVectors(): Promise<string> {
  const all = await cases();
  const people = Object.fromEntries([...PEOPLE.map((who) => [who, did(who)]), ["city", CITY], ["other city", OTHER_CITY]]);
  const keys = Object.fromEntries([...signers].map(([d, s]) => [d, [s.pub]]));
  return `${JSON.stringify(
    {
      about:
        "Working out a city's state (specs/city.md). Written by scripts/vectors/city.ts with packages/zu; see vectors/README.md for how to read a case.",
      city: CITY,
      proposal_ms: PROPOSAL_MS,
      people,
      keys,
      cases: all.map((c, i) => work(c, i + 1)),
    },
    null,
    2,
  )}\n`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeFileSync(new URL("../../vectors/city.json", import.meta.url), await cityVectors());
  console.log("wrote vectors/city.json");
}
