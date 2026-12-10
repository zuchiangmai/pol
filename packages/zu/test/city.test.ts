import { sha256 } from "@noble/hashes/sha2.js";
import { describe, expect, test } from "vitest";
import type { Cid } from "../src/cid.ts";
import {
  bodyCid,
  CityFold,
  type CityState,
  cityState,
  claimCode,
  extendsChain,
  Governance,
  type GovernanceRecord,
  hasRole,
  heldAt,
  INVITE_TYPE,
  type Invitation,
  isSeatDid,
  officeTerms,
  orderChain,
  PROPOSAL_MS,
  parseInvitation,
  parseRoleBody,
  ROLE_TYPE,
  type RoleBody,
  randomSecretKey,
  recordCid,
  resolveSeatDid,
  SEAT_ASSIGN_TYPE,
  SEAT_CLAIM_TYPE,
  SEAT_WITHDRAW_TYPE,
  type SeatStep,
  seatDid,
  seatInviteKey,
  seatLinkKey,
  seatLock,
  secretKeySigner,
  signRecord,
  type ValueMap,
} from "../src/index.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const [ana, ben, cai, dan] = [
  "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa",
  "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb",
  "did:zu:dddddddddddddddddddddddd",
  "did:zu:eeeeeeeeeeeeeeeeeeeeeeee",
] as const;
const signer = secretKeySigner(randomSecretKey());
const T0 = 1794528000000;

function chainBuilder() {
  const chain: GovernanceRecord[] = [];
  let n = 0;
  return {
    chain,
    async add(by: string, body: RoleBody, acts: readonly Cid[] = [], at = T0 + n * 1000): Promise<Cid> {
      const last = chain.at(-1)?.cid;
      const header = await signRecord(
        { by, to: CITY, type: ROLE_TYPE, key: `k${n++}`, at, prev: [...(last ? [last] : []), ...acts], body: bodyCid({ ...body }) },
        signer,
      );
      const cid = recordCid(header);
      chain.push({ cid, header, body });
      return cid;
    },
  };
}

async function invitation(by: string, secret: Uint8Array): Promise<Invitation> {
  const hash = sha256(secret);
  const header = await signRecord({ by, to: CITY, type: INVITE_TYPE, key: "inv", at: T0, body: bodyCid({ hash }) }, signer);
  return { cid: recordCid(header), header, hash };
}

async function withCoordinator() {
  const c = chainBuilder();
  const join = await c.add(ana, { who: ana, kind: "resident", ok: true });
  await c.add(CITY, { who: ana, kind: "resident", ok: true }, [join]);
  await c.add(CITY, { who: ana, kind: "coordinator", ok: true });
  return c;
}

const state = (chain: readonly GovernanceRecord[], invitations: readonly Invitation[] = []): CityState =>
  cityState(CITY, chain, invitations);

describe("residents", () => {
  test("a join and an admission that lists it make a resident; only a resident holds a role", async () => {
    const c = chainBuilder();
    await c.add(CITY, { who: ben, kind: "curator", ok: true });
    const join = await c.add(ben, { who: ben, kind: "resident", ok: true });
    expect(state(c.chain).residents.has(ben)).toBe(false);
    await c.add(CITY, { who: ben, kind: "resident", ok: true }, [join]);
    await c.add(CITY, { who: ben, kind: "inviter", ok: true });
    const s = state(c.chain);
    expect(s.residents.has(ben)).toBe(true);
    expect(hasRole(s, ben, "curator")).toBe(false);
    expect(hasRole(s, ben, "inviter")).toBe(true);
  });

  test("a coordinator in office admits; anyone else does not", async () => {
    const c = await withCoordinator();
    const join = await c.add(ben, { who: ben, kind: "resident", ok: true });
    await c.add(cai, { who: ben, kind: "resident", ok: true }, [join]);
    expect(state(c.chain).residents.has(ben)).toBe(false);
    await c.add(ana, { who: ben, kind: "resident", ok: true }, [join]);
    expect(state(c.chain).residents.has(ben)).toBe(true);
  });

  test("an invitation admits the first join that lists it and carries its secret", async () => {
    const c = await withCoordinator();
    const secret = new Uint8Array(16).fill(7);
    const inv = await invitation(ana, secret);
    await c.add(ben, { who: ben, kind: "resident", ok: true, code: secret }, [inv.cid]);
    await c.add(cai, { who: cai, kind: "resident", ok: true, code: secret }, [inv.cid]);
    const s = state(c.chain, [inv]);
    expect(s.residents.has(ben)).toBe(true);
    expect(s.residents.has(cai)).toBe(false);
  });

  test("an invitation from someone who is not an inviter or coordinator admits no one", async () => {
    const c = await withCoordinator();
    const secret = new Uint8Array(16).fill(9);
    const inv = await invitation(dan, secret);
    await c.add(ben, { who: ben, kind: "resident", ok: true, code: secret }, [inv.cid]);
    expect(state(c.chain, [inv]).residents.has(ben)).toBe(false);
  });

  test("leaving ends residence and every role at once", async () => {
    const c = await withCoordinator();
    await c.add(ana, { who: ana, kind: "resident", ok: false });
    const s = state(c.chain);
    expect(s.residents.has(ana)).toBe(false);
    expect(hasRole(s, ana, "coordinator")).toBe(false);
  });
});

describe("roles", () => {
  test("a coordinator appoints and dismisses curators at once; a curator gives the role up", async () => {
    const c = await withCoordinator();
    const join = await c.add(ben, { who: ben, kind: "resident", ok: true });
    await c.add(ana, { who: ben, kind: "resident", ok: true }, [join]);
    await c.add(ana, { who: ben, kind: "curator", ok: true });
    expect(hasRole(state(c.chain), ben, "curator")).toBe(true);
    await c.add(ben, { who: ben, kind: "curator", ok: false });
    expect(hasRole(state(c.chain), ben, "curator")).toBe(false);
  });

  test("coordinators vote: 2 of 3 appoint, counted from those in office when the proposal opened", async () => {
    const c = await withCoordinator();
    for (const who of [ben, cai, dan]) {
      const join = await c.add(who, { who, kind: "resident", ok: true });
      await c.add(ana, { who, kind: "resident", ok: true }, [join]);
    }
    await c.add(CITY, { who: ben, kind: "coordinator", ok: true });
    await c.add(CITY, { who: cai, kind: "coordinator", ok: true });
    await c.add(ana, { who: dan, kind: "coordinator", ok: true });
    expect(state(c.chain).proposals).toMatchObject([{ who: dan, ok: true, n: 3 }]);
    expect(hasRole(state(c.chain), dan, "coordinator")).toBe(false);
    await c.add(ana, { who: dan, kind: "coordinator", ok: true });
    expect(hasRole(state(c.chain), dan, "coordinator")).toBe(false);
    await c.add(ben, { who: dan, kind: "coordinator", ok: true });
    const s = state(c.chain);
    expect(hasRole(s, dan, "coordinator")).toBe(true);
    expect(s.proposals).toEqual([]);
  });

  test("a vote more than 14 days after the proposal does not count for it; it opens a new one", async () => {
    const c = await withCoordinator();
    for (const who of [ben, cai]) {
      const join = await c.add(who, { who, kind: "resident", ok: true });
      await c.add(ana, { who, kind: "resident", ok: true }, [join]);
    }
    await c.add(CITY, { who: ben, kind: "coordinator", ok: true });
    await c.add(ana, { who: cai, kind: "coordinator", ok: true }, [], T0 + 100_000);
    await c.add(ben, { who: cai, kind: "coordinator", ok: true }, [], T0 + 100_000 + PROPOSAL_MS + 1);
    const s = state(c.chain);
    expect(hasRole(s, cai, "coordinator")).toBe(false);
    expect(s.proposals).toMatchObject([{ who: cai, votes: new Set([ben]) }]);
  });
});

async function withCoordinators(...also: string[]) {
  const c = await withCoordinator();
  for (const who of [ben, cai, dan]) {
    const join = await c.add(who, { who, kind: "resident", ok: true });
    await c.add(ana, { who, kind: "resident", ok: true }, [join]);
  }
  for (const who of also) await c.add(CITY, { who, kind: "coordinator", ok: true });
  return c;
}

describe("removal", () => {
  test("coordinators vote a resident out: 2 of 3, and leaving ends the person's roles", async () => {
    const c = await withCoordinators(ben, cai);
    await c.add(ana, { who: dan, kind: "curator", ok: true });
    await c.add(ana, { who: dan, kind: "resident", ok: false });
    let s = state(c.chain);
    expect(s.residents.has(dan)).toBe(true);
    expect(s.proposals).toMatchObject([{ kind: "resident", who: dan, ok: false, n: 3 }]);
    await c.add(ben, { who: dan, kind: "resident", ok: false });
    s = state(c.chain);
    expect(s.residents.has(dan)).toBe(false);
    expect(hasRole(s, dan, "curator")).toBe(false);
    expect(s.proposals).toEqual([]);
  });

  test("removing a coordinator and dismissing them are separate proposals", async () => {
    const c = await withCoordinators(ben, cai, dan);
    await c.add(ana, { who: dan, kind: "coordinator", ok: false });
    await c.add(ben, { who: dan, kind: "resident", ok: false });
    const s = state(c.chain);
    expect(s.residents.has(dan)).toBe(true);
    expect(hasRole(s, dan, "coordinator")).toBe(true);
    expect(s.proposals.map((p) => p.kind).sort()).toEqual(["coordinator", "resident"]);
  });

  test("n does not count the coordinator being removed", async () => {
    const c = await withCoordinators(ben);
    await c.add(ana, { who: ben, kind: "resident", ok: false });
    const s = state(c.chain);
    expect(s.residents.has(ben)).toBe(false);
    expect(hasRole(s, ben, "coordinator")).toBe(false);
  });

  test("the city, a curator, or a vote about someone who is not a resident removes no one", async () => {
    const c = await withCoordinators();
    await c.add(ana, { who: ben, kind: "curator", ok: true });
    await c.add(CITY, { who: dan, kind: "resident", ok: false });
    await c.add(ben, { who: dan, kind: "resident", ok: false });
    await c.add(ana, { who: "did:zu:ffffffffffffffffffffffff", kind: "resident", ok: false });
    const s = state(c.chain);
    expect(s.residents.has(dan)).toBe(true);
    expect(s.proposals).toEqual([]);
  });

  test("a removal closes when the person leaves; an old vote does not count after they join again", async () => {
    const c = await withCoordinators(ben, cai);
    await c.add(ana, { who: dan, kind: "resident", ok: false });
    await c.add(dan, { who: dan, kind: "resident", ok: false });
    expect(state(c.chain).proposals).toEqual([]);
    const join = await c.add(dan, { who: dan, kind: "resident", ok: true });
    await c.add(ana, { who: dan, kind: "resident", ok: true }, [join]);
    await c.add(ben, { who: dan, kind: "resident", ok: false });
    const s = state(c.chain);
    expect(s.residents.has(dan)).toBe(true);
    expect(s.proposals).toMatchObject([{ kind: "resident", who: dan, votes: new Set([ben]) }]);
  });

  test("a person voted out may join again with a new join and an admission", async () => {
    const c = await withCoordinators();
    const removed = await c.add(ana, { who: dan, kind: "resident", ok: false });
    let s = state(c.chain);
    expect(s.residents.has(dan)).toBe(false);
    expect(s.left.get(dan)).toEqual({ at: c.chain.find((r) => r.cid.equals(removed))?.header.at, voted: true });
    expect(s.waiting.has(dan)).toBe(false);
    const join = await c.add(dan, { who: dan, kind: "resident", ok: true });
    s = state(c.chain);
    expect(s.residents.has(dan)).toBe(false);
    expect(s.waiting.get(dan)?.equals(join)).toBe(true);
    await c.add(ana, { who: dan, kind: "resident", ok: true }, [join]);
    s = state(c.chain);
    expect(s.residents.has(dan)).toBe(true);
    expect(s.waiting.has(dan)).toBe(false);
    expect(s.left.get(dan)?.voted).toBe(true);
  });

  test("a join made before the person left admits no one", async () => {
    const c = await withCoordinators();
    const old = c.chain.find((r) => r.header.by === dan && r.body?.kind === "resident")?.cid as Cid;
    await c.add(ana, { who: dan, kind: "resident", ok: false });
    await c.add(ana, { who: dan, kind: "resident", ok: true }, [old]);
    expect(state(c.chain).residents.has(dan)).toBe(false);
    await c.add(cai, { who: cai, kind: "resident", ok: false });
    const oldCai = c.chain.find((r) => r.header.by === cai && r.body?.ok === true)?.cid as Cid;
    await c.add(ana, { who: cai, kind: "resident", ok: true }, [oldCai]);
    const s = state(c.chain);
    expect(s.residents.has(cai)).toBe(false);
    expect(s.left.get(cai)?.voted).toBe(false);
  });

  test("withdrawing a join before admission is not leaving", async () => {
    const c = await withCoordinator();
    await c.add(ben, { who: ben, kind: "resident", ok: true });
    expect(state(c.chain).waiting.has(ben)).toBe(true);
    await c.add(ben, { who: ben, kind: "resident", ok: false });
    const s = state(c.chain);
    expect(s.waiting.has(ben)).toBe(false);
    expect(s.left.has(ben)).toBe(false);
  });
});

describe("the chain", () => {
  test("records in any order go back into the chain; two that follow the same record are a fork", async () => {
    const c = await withCoordinator();
    const shuffled = [...c.chain].reverse();
    expect(orderChain(shuffled).chain.map((r) => r.cid.toString())).toEqual(c.chain.map((r) => r.cid.toString()));

    const last = c.chain.at(-1) as GovernanceRecord;
    const twin = await signRecord(
      {
        by: ben,
        to: CITY,
        type: ROLE_TYPE,
        key: "twin",
        at: T0 + 99_000,
        prev: [last.cid],
        body: bodyCid({ who: ben, kind: "resident", ok: true }),
      },
      signer,
    );
    const extra = await signRecord(
      {
        by: cai,
        to: CITY,
        type: ROLE_TYPE,
        key: "extra",
        at: T0 + 98_000,
        prev: [last.cid],
        body: bodyCid({ who: cai, kind: "resident", ok: true }),
      },
      signer,
    );
    const { chain, forks } = orderChain([
      ...c.chain,
      { cid: recordCid(twin), header: twin, body: undefined },
      { cid: recordCid(extra), header: extra, body: undefined },
    ]);
    expect(chain.at(-1)?.cid.toString()).toBe(recordCid(extra).toString());
    expect(forks.map((r) => r.cid.toString())).toEqual([recordCid(twin).toString()]);
  });

  test("a chain applied one record at a time holds, after each, the state of the chain so far", async () => {
    const c = await withCoordinator();
    const secret = new Uint8Array(16).fill(3);
    const inv = await invitation(ana, secret);
    await c.add(ben, { who: ben, kind: "resident", ok: true, code: secret }, [inv.cid]);
    const join = await c.add(cai, { who: cai, kind: "resident", ok: true });
    await c.add(ana, { who: cai, kind: "resident", ok: true }, [join]);
    await c.add(ana, { who: cai, kind: "curator", ok: true });
    await c.add(CITY, { who: ben, kind: "coordinator", ok: true });
    await c.add(ana, { who: cai, kind: "coordinator", ok: true });
    await c.add(ana, { who: cai, kind: "curator", ok: false });

    const fold = new CityFold(CITY);
    const known = new Set(c.chain.map((r) => r.cid.toString()));
    const placed = new Set<string>();
    let last: string | undefined;
    c.chain.forEach((record, i) => {
      expect(extendsChain(record, known, placed, last)).toBe(true);
      fold.apply(record, [inv]);
      placed.add(record.cid.toString());
      last = record.cid.toString();
      const whole = state(c.chain.slice(0, i + 1), [inv]);
      expect([...fold.state().residents].sort()).toEqual([...whole.residents].sort());
      for (const who of [ana, ben, cai]) {
        for (const role of ["coordinator", "curator", "inviter"] as const) expect(fold.holds(who, role)).toBe(hasRole(whole, who, role));
      }
      expect(fold.state().proposals.map((p) => p.who)).toEqual(whole.proposals.map((p) => p.who));
    });
    expect(hasRole(fold.state(), cai, "curator")).toBe(false);
    expect(fold.state().residents.has(ben)).toBe(true);
  });

  test("a record does not extend the chain before the records it lists, nor when it does not list the last", async () => {
    const c = await withCoordinator();
    const [first, second, third] = c.chain as [GovernanceRecord, GovernanceRecord, GovernanceRecord];
    const known = new Set(c.chain.map((r) => r.cid.toString()));
    expect(extendsChain(second, known, new Set(), undefined)).toBe(false);
    expect(extendsChain(first, known, new Set(), undefined)).toBe(true);
    const placed = new Set([first.cid.toString(), second.cid.toString()]);
    expect(extendsChain(third, known, placed, second.cid.toString())).toBe(true);
    expect(extendsChain(second, known, new Set([first.cid.toString()]), "another")).toBe(false);
  });

  test("an unknown kind is ignored", () => {
    expect(parseRoleBody({ who: ana, kind: "mayor", ok: true })).toBeUndefined();
    expect(parseRoleBody({ who: ana, kind: "curator", ok: true })).toEqual({ who: ana, kind: "curator", ok: true });
  });
});

describe("offices over time", () => {
  test("an office is held from the record that gives it to the one that takes it away", async () => {
    const c = await withCoordinator();
    const join = await c.add(ben, { who: ben, kind: "resident", ok: true });
    await c.add(ana, { who: ben, kind: "resident", ok: true }, [join]);
    await c.add(ana, { who: ben, kind: "curator", ok: true });
    await c.add(CITY, { who: ana, kind: "coordinator", ok: false });
    await c.add(ben, { who: ben, kind: "curator", ok: false });
    await c.add(CITY, { who: ben, kind: "curator", ok: true });
    const terms = officeTerms(CITY, c.chain);
    expect(terms).toEqual([
      { who: ana, role: "coordinator", from: T0 + 2000, until: T0 + 6000 },
      { who: ben, role: "curator", from: T0 + 5000, until: T0 + 7000 },
      { who: ben, role: "curator", from: T0 + 8000 },
    ]);
    expect(heldAt(terms, ana, "coordinator", T0 + 1999)).toBe(false);
    expect(heldAt(terms, ana, "coordinator", T0 + 2000)).toBe(true);
    expect(heldAt(terms, ana, "coordinator", T0 + 5999)).toBe(true);
    expect(heldAt(terms, ana, "coordinator", T0 + 6000)).toBe(false);
    expect(heldAt(terms, ben, "curator", T0 + 7500)).toBe(false);
    expect(heldAt(terms, ben, "curator", T0 + 9000)).toBe(true);
    expect(heldAt(terms, ben, "coordinator", T0 + 9000)).toBe(false);
    const end = state(c.chain);
    for (const who of [ana, ben, cai]) {
      for (const role of ["coordinator", "curator", "inviter"] as const) {
        expect(heldAt(terms, who, role, Number.MAX_SAFE_INTEGER)).toBe(hasRole(end, who, role));
      }
    }
  });
});

async function reservedInvite(by: string, name: string, secret: Uint8Array, at: number, until = at + 100_000): Promise<Invitation> {
  const body: ValueMap = { hash: sha256(secret), seat: seatLock(secret), until };
  const header = await signRecord({ by, to: CITY, type: INVITE_TYPE, key: seatInviteKey(name), at, body: bodyCid(body) }, signer);
  const parsed = parseInvitation(recordCid(header), header, body);
  if (!parsed) throw new Error("expected valid reserved invitation");
  return parsed;
}

async function reservedLink(by: string, targetCid: string, secret: Uint8Array, at: number, until = at + 100_000): Promise<Invitation> {
  const body: ValueMap = { hash: sha256(secret), seat: seatLock(secret), for: targetCid, until };
  const header = await signRecord({ by, to: CITY, type: INVITE_TYPE, key: seatLinkKey(targetCid), at, body: bodyCid(body) }, signer);
  const parsed = parseInvitation(recordCid(header), header, body);
  if (!parsed) throw new Error("expected valid seat-link invitation");
  return parsed;
}

async function seatStep(by: string, type: string, key: string, at: number, body: ValueMap): Promise<SeatStep> {
  const header = await signRecord({ by, to: CITY, type, key, at, body: bodyCid(body) }, signer);
  return { cid: recordCid(header), header, body };
}

describe("reserved seats on the chain (specs/city.md & zumind 0199)", () => {
  test("open reserved seat enters residents and openSeats, holds roles, and excludes unsettled did:seat from coordinator quorum n", async () => {
    const c = await withCoordinator();
    const joinInviter = await c.add(cai, { who: cai, kind: "resident", ok: true }, [], T0 + 2500);
    await c.add(ana, { who: cai, kind: "resident", ok: true }, [joinInviter], T0 + 2600);
    await c.add(ana, { who: cai, kind: "inviter", ok: true }, [], T0 + 2700);

    const s1 = new Uint8Array(16).fill(11);
    const s2 = new Uint8Array(16).fill(12);
    const validSeat = await reservedInvite(ana, "lin", s1, T0 + 3000);
    const inviterSeat = await reservedInvite(cai, "unauthorized", s2, T0 + 3100);
    const standIn = seatDid(validSeat.cid.toString());
    expect(isSeatDid(standIn)).toBe(true);
    expect(isSeatDid(ana)).toBe(false);

    await c.add(ana, { who: standIn, kind: "curator", ok: true }, [], T0 + 3500);
    await c.add(ana, { who: standIn, kind: "inviter", ok: true }, [], T0 + 3600);
    await c.add(ana, { who: standIn, kind: "coordinator", ok: true }, [], T0 + 3700);

    const openState = cityState(CITY, c.chain, [validSeat, inviterSeat]);
    expect(openState.residents.has(standIn)).toBe(true);
    expect(openState.residents.has(seatDid(inviterSeat.cid.toString()))).toBe(false);
    expect(openState.openSeats.get(standIn)).toMatchObject({ cid: validSeat.cid.toString(), by: ana, name: "lin" });
    expect(hasRole(openState, standIn, "curator")).toBe(true);
    expect(hasRole(openState, standIn, "inviter")).toBe(true);
    expect(hasRole(openState, standIn, "coordinator")).toBe(true);

    const joinBen = await c.add(ben, { who: ben, kind: "resident", ok: true }, [], T0 + 4000);
    await c.add(ana, { who: ben, kind: "resident", ok: true }, [joinBen], T0 + 4100);
    await c.add(ana, { who: ben, kind: "coordinator", ok: true }, [], T0 + 4200);

    const afterVote = cityState(CITY, c.chain, [validSeat, inviterSeat]);
    expect(hasRole(afterVote, ben, "coordinator")).toBe(true);
    expect(afterVote.proposals).toEqual([]);
  });

  test("seat/claim and secondary seat-link transfer residency, roles, proposals, and OfficeTerms to claimer DID", async () => {
    const c = await withCoordinator();
    const joinCai = await c.add(cai, { who: cai, kind: "resident", ok: true }, [], T0 + 2100);
    await c.add(ana, { who: cai, kind: "resident", ok: true }, [joinCai], T0 + 2200);
    await c.add(CITY, { who: cai, kind: "coordinator", ok: true }, [], T0 + 2300);

    const s1 = new Uint8Array(16).fill(21);
    const s2 = new Uint8Array(16).fill(22);
    const seat = await reservedInvite(ana, "mentor", s1, T0 + 3000, T0 + 50_000);
    const cidText = seat.cid.toString();
    const standIn = seatDid(cidText);
    const link = await reservedLink(cai, cidText, s2, T0 + 3200, T0 + 50_000);

    await c.add(ana, { who: standIn, kind: "curator", ok: true }, [], T0 + 4000);
    await c.add(ana, { who: standIn, kind: "coordinator", ok: true }, [], T0 + 4500);

    const beforeClaim = cityState(CITY, c.chain, [seat, link]);
    expect(beforeClaim.proposals).toMatchObject([{ kind: "coordinator", who: standIn, ok: true, n: 2 }]);

    const claim = await seatStep(ben, SEAT_CLAIM_TYPE, cidText, T0 + 5000, { code: claimCode(s2) });
    await c.add(cai, { who: standIn, kind: "coordinator", ok: true }, [], T0 + 6000);

    const settled = cityState(CITY, c.chain, [seat, link], [claim]);
    expect(settled.residents.has(standIn)).toBe(false);
    expect(settled.residents.has(ben)).toBe(true);
    expect(settled.openSeats.has(standIn)).toBe(false);
    expect(settled.seatDids.get(standIn)).toBe(ben);
    expect(resolveSeatDid(settled, standIn)).toBe(ben);
    expect(hasRole(settled, standIn, "curator")).toBe(false);
    expect(hasRole(settled, ben, "curator")).toBe(true);
    expect(hasRole(settled, ben, "coordinator")).toBe(true);
    expect(settled.proposals).toEqual([]);

    const terms = officeTerms(CITY, c.chain, [seat, link], [claim]);
    expect(terms.filter((t) => t.role === "curator")).toEqual([
      { who: standIn, role: "curator", from: T0 + 4000, until: T0 + 5000 },
      { who: ben, role: "curator", from: T0 + 5000 },
    ]);
    expect(terms.find((t) => t.who === ben && t.role === "coordinator")).toEqual({
      who: ben,
      role: "coordinator",
      from: T0 + 6000,
    });
  });

  test("seat/assign settles to an existing identity and Governance matches cityState + officeTerms across arrival orders", async () => {
    const c = await withCoordinator();
    const s1 = new Uint8Array(16).fill(31);
    const seat = await reservedInvite(ana, "guest", s1, T0 + 3000, T0 + 50_000);
    const cidText = seat.cid.toString();
    const standIn = seatDid(cidText);

    await c.add(ana, { who: standIn, kind: "inviter", ok: true }, [], T0 + 3500);
    const assign = await seatStep(ana, SEAT_ASSIGN_TYPE, cidText, T0 + 4200, { did: dan });

    const gov = new Governance(CITY);
    gov.invite([seat]);
    gov.seats([assign]);
    gov.add(c.chain.slice(0, 3));
    gov.add(c.chain.slice(3));

    const expectedState = cityState(CITY, c.chain, [seat], [assign]);
    const expectedTerms = officeTerms(CITY, c.chain, [seat], [assign]);
    const now = gov.now();
    expect([...now.state.residents].sort()).toEqual([...expectedState.residents].sort());
    expect(Object.fromEntries(now.state.seatDids)).toEqual({ [standIn]: dan });
    expect(hasRole(now.state, dan, "inviter")).toBe(true);
    expect(now.terms).toEqual(expectedTerms);
  });

  test("seat/withdraw removes open did:seat from residents, roles, and openSeats and blocks subsequent claims", async () => {
    const c = await withCoordinator();
    const s1 = new Uint8Array(16).fill(41);
    const seat = await reservedInvite(ana, "temp-guest", s1, T0 + 3000, T0 + 50_000);
    const cidText = seat.cid.toString();
    const standIn = seatDid(cidText);

    await c.add(ana, { who: standIn, kind: "curator", ok: true }, [], T0 + 3400);
    const withdraw = await seatStep(ana, SEAT_WITHDRAW_TYPE, cidText, T0 + 4000, {});
    const lateClaim = await seatStep(ben, SEAT_CLAIM_TYPE, cidText, T0 + 4500, { code: claimCode(s1) });

    const s = cityState(CITY, c.chain, [seat], [withdraw, lateClaim]);
    expect(s.residents.has(standIn)).toBe(false);
    expect(s.residents.has(ben)).toBe(false);
    expect(s.openSeats.has(standIn)).toBe(false);
    expect(s.seatDids.has(standIn)).toBe(false);
    expect(hasRole(s, standIn, "curator")).toBe(false);
    expect(s.left.get(standIn)).toEqual({ at: T0 + 4000, voted: false });

    const terms = officeTerms(CITY, c.chain, [seat], [withdraw, lateClaim]);
    expect(terms.filter((t) => t.role === "curator")).toEqual([{ who: standIn, role: "curator", from: T0 + 3400, until: T0 + 4000 }]);
  });
});
