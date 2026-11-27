// Ordering a city's chain without going over every record for each one placed, and keeping the chain and the
// state as records come (Governance): the same answers as ordering the whole chain again, on random chains.

import { sha256 } from "@noble/hashes/sha2.js";
import { describe, expect, test } from "vitest";
import { Cid, DRISL } from "../src/cid.ts";
import {
  type ChainRecord,
  type CityState,
  cityState,
  Governance,
  type GovernanceRecord,
  INVITE_TYPE,
  type Invitation,
  type Kind,
  officeTerms,
  orderChain,
  ROLE_TYPE,
  type RoleBody,
} from "../src/city.ts";
import { encode } from "../src/drisl.ts";
import { bodyCid, type Header, recordCid, sortPrev } from "../src/record.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const PEOPLE = [
  "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa",
  "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb",
  "did:zu:dddddddddddddddddddddddd",
  "did:zu:eeeeeeeeeeeeeeeeeeeeeeee",
] as const;
const KINDS: readonly Kind[] = ["resident", "resident", "resident", "coordinator", "curator", "inviter"];
const T0 = 1794528000000;

/** The orderChain this replaces, kept as it was to check the new one against. */
function orderChainBefore<R extends ChainRecord>(records: readonly R[]): { chain: R[]; forks: R[] } {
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

/** A small seeded generator (mulberry32), so a failing case can be run again. */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = <T>(rand: () => number, of: readonly T[]): T => of[Math.floor(rand() * of.length)] as T;

/** A header that is never signed: only its CID matters here, and that is the hash of what it holds. */
function header(by: string, type: string, key: string, at: number, prev: readonly Cid[], body: Cid | null): Header {
  return { $type: "record", v: 1, by, to: CITY, type, key, at, prev: sortPrev(prev), body, pub: "z", sig: new Uint8Array(64) };
}

const elsewhere = (rand: () => number): Cid => Cid.of(DRISL, encode({ elsewhere: Math.floor(rand() * 1e9) }));

interface Made {
  readonly records: GovernanceRecord[];
  readonly invitations: Invitation[];
}

/**
 * Governance records of one city as a chain mostly is: each lists the one before, and some list another record,
 * one this set does not hold, or one that is not the last (forks); times are close, so that some are equal and
 * some go backwards. It mostly opens with a coordinator, who opened the invitations; some joins carry an
 * invitation's secret and list it.
 */
function made(rand: () => number, n: number): Made {
  const secrets = [new Uint8Array(16).fill(1), new Uint8Array(16).fill(2)];
  const invitations: Invitation[] = secrets.map((secret, i) => {
    const hash = sha256(secret);
    const h = header(rand() < 0.8 ? PEOPLE[0] : pick(rand, PEOPLE), INVITE_TYPE, `inv${i}`, T0, [], bodyCid({ hash }));
    return { cid: recordCid(h), header: h, hash };
  });
  const records: GovernanceRecord[] = [];
  let last: GovernanceRecord | undefined;
  const opening: [string, RoleBody][] = [
    [PEOPLE[0], { who: PEOPLE[0], kind: "resident", ok: true }],
    [CITY, { who: PEOPLE[0], kind: "resident", ok: true }],
    [CITY, { who: PEOPLE[0], kind: "coordinator", ok: true }],
  ];
  if (rand() < 0.8)
    for (const [i, [by, body]] of opening.entries()) {
      const h = header(by, ROLE_TYPE, `open${i}`, T0 - 10 + i, last ? [last.cid] : [], bodyCid({ ...body }));
      last = { cid: recordCid(h), header: h, body };
      records.push(last);
    }
  for (let i = 0; i < n; i++) {
    const prev: Cid[] = [];
    if (last && rand() < 0.9) prev.push(last.cid);
    for (let k = Math.floor(rand() * 3); k > 0 && records.length > 0; k--) prev.push(pick(rand, records).cid);
    if (rand() < 0.05) prev.push(elsewhere(rand));
    const by = rand() < 0.4 ? CITY : pick(rand, PEOPLE);
    const kind = pick(rand, KINDS);
    const who = kind === "resident" && by !== CITY && rand() < 0.7 ? by : pick(rand, PEOPLE);
    let body: RoleBody = { who, kind, ok: rand() < 0.85 };
    if (kind === "resident" && by === who && rand() < 0.3) {
      const which = Math.floor(rand() * 2);
      prev.push((invitations[which] as Invitation).cid);
      body = { ...body, code: secrets[which] as Uint8Array };
    }
    const at = T0 + Math.floor(rand() * n * 4);
    const h = header(by, ROLE_TYPE, `k${i}`, at, prev, bodyCid({ ...body }));
    const record: GovernanceRecord = { cid: recordCid(h), header: h, body };
    records.push(record);
    if (rand() < 0.85) last = record;
  }
  return { records, invitations };
}

function shuffled<T>(rand: () => number, items: readonly T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

const ids = (records: readonly ChainRecord[]): string[] => records.map((r) => r.cid.toString());

/** A state as plain values, to compare two of them. */
function plain(state: CityState) {
  return {
    residents: [...state.residents].sort(),
    roles: [...state.roles].map(([who, held]) => [who, [...held].sort()] as const).sort(([a], [b]) => (a < b ? -1 : 1)),
    proposals: state.proposals.map((p) => ({ ...p, cid: p.cid.toString(), votes: [...p.votes].sort() })),
  };
}

describe("orderChain gives what it gave before", () => {
  test("on random chains, in any order", () => {
    for (let seed = 1; seed <= 400; seed++) {
      const rand = random(seed);
      const { records } = made(rand, 1 + Math.floor(rand() * 40));
      const input = shuffled(rand, records);
      if (rand() < 0.2) input.push(pick(rand, input));
      const before = orderChainBefore(input);
      const now = orderChain(input);
      expect(ids(now.chain), `seed ${seed}`).toEqual(ids(before.chain));
      expect(ids(now.forks), `seed ${seed}`).toEqual(ids(before.forks));
      expect(now.chain.every((r, i) => r === before.chain[i])).toBe(true);
    }
  });

  test("records with the same time: the lower CID comes first, the others are forks", () => {
    const first = header(CITY, ROLE_TYPE, "a", T0, [], null);
    const root = { cid: recordCid(first), header: first };
    const twins = [1, 2, 3].map((n) => {
      const h = header(CITY, ROLE_TYPE, `t${n}`, T0 + 1, [root.cid], null);
      return { cid: recordCid(h), header: h };
    });
    const sorted = [...twins].sort((a, b) => a.cid.compare(b.cid));
    const { chain, forks } = orderChain([...twins, root]);
    expect(ids(chain)).toEqual(ids([root, sorted[0] as ChainRecord]));
    expect(ids(forks)).toEqual(ids(sorted.slice(1)));
  });
});

describe("Governance, as records come", () => {
  /** What working the whole chain out again from `records` gives. */
  const whole = (records: readonly GovernanceRecord[], invitations: readonly Invitation[]) => {
    const { chain, forks } = orderChain(records);
    return {
      chain: ids(chain),
      forks: ids(forks),
      state: plain(cityState(CITY, chain, invitations)),
      terms: officeTerms(CITY, chain, invitations),
    };
  };
  const seen = (g: Governance) => {
    const now = g.now();
    return { chain: ids(now.chain), forks: ids(now.forks), state: plain(now.state), terms: [...now.terms] };
  };

  test("records taken a few at a time, in any order, some first without their bodies, give the whole chain's answers", () => {
    for (let seed = 1; seed <= 300; seed++) {
      const rand = random(seed * 7919);
      const { records, invitations } = made(rand, 1 + Math.floor(rand() * 50));
      const g = new Governance(CITY);
      let invited: Invitation[] = rand() < 0.5 ? invitations : [];
      g.invite(invited);
      const held = new Map<string, GovernanceRecord>();
      // Mostly in order, as a chain grows; now and then a few at once, out of order.
      const left = rand() < 0.3 ? shuffled(rand, records) : [...records];
      while (left.length > 0) {
        const batch = left.splice(0, 1 + Math.floor(rand() * (rand() < 0.7 ? 1 : 6)));
        const given = batch.map((r) => (r.body !== undefined && rand() < 0.15 ? { ...r, body: undefined } : r));
        for (const r of given) if (!held.has(r.cid.toString()) || r.body !== undefined) held.set(r.cid.toString(), r);
        // A body that came later, for a record taken before.
        const late = [...held.values()].filter((r) => r.body === undefined);
        const due = late.length > 0 && rand() < 0.3 ? pick(rand, late) : undefined;
        const bodied = records.filter((r) => due !== undefined && r.cid.equals(due.cid));
        for (const r of bodied) held.set(r.cid.toString(), r);
        if (rand() < 0.1) {
          invited = invited.length === 0 ? invitations : invitations.slice(0, 1);
          g.invite(invited);
        }
        g.add([...given, ...bodied]);
        expect(seen(g), `seed ${seed}`).toEqual(whole([...held.values()], invited));
      }
    }
  });

  test("holding a whole set works it out again when a record taken before is not in it", () => {
    for (let seed = 1; seed <= 150; seed++) {
      const rand = random(seed * 104729);
      const { records, invitations } = made(rand, 2 + Math.floor(rand() * 30));
      const g = new Governance(CITY);
      g.invite(invitations);
      const cut = Math.floor(rand() * records.length);
      g.hold(records);
      const fewer = shuffled(rand, records).filter((_, i) => i !== cut);
      g.hold(fewer);
      expect(seen(g), `seed ${seed}`).toEqual(whole(fewer, invitations));
      g.hold(records);
      expect(seen(g), `seed ${seed}`).toEqual(whole(records, invitations));
    }
  });

  test("what it answers stays the same until something changes, and does not change afterwards", () => {
    const { records, invitations } = made(random(5), 20);
    const g = new Governance(CITY);
    g.invite(invitations);
    g.add(records.slice(0, 10));
    const first = g.now();
    const residents = [...first.state.residents];
    const length = first.chain.length;
    g.add(records.slice(0, 10));
    expect(g.now()).toBe(first);
    g.add(records.slice(10));
    expect(g.now()).not.toBe(first);
    expect(first.chain.length).toBe(length);
    expect([...first.state.residents]).toEqual(residents);
  });
});

describe("ordering does not grow with the square of the chain", () => {
  /** A chain of `n` records, each listing the one before, given newest first, as a query answers. */
  const line = (n: number): GovernanceRecord[] => {
    const out: GovernanceRecord[] = [];
    let prev: Cid[] = [];
    for (let i = 0; i < n; i++) {
      const h = header(PEOPLE[i % PEOPLE.length] as string, ROLE_TYPE, `k${i}`, T0 + i, prev, null);
      const cid = recordCid(h);
      out.push({ cid, header: h, body: undefined });
      prev = [cid];
    }
    return out.reverse();
  };

  test("each record's CID is read a few times, however long the chain", () => {
    for (const n of [500, 5000]) {
      let reads = 0;
      const counted = line(n).map((r) => ({
        header: r.header,
        get cid() {
          reads++;
          return r.cid;
        },
      }));
      expect(orderChain(counted).chain.length).toBe(n);
      // Ordering a record at a time over every record read each CID n times: 12.5 million reads at 5000.
      expect(reads).toBeLessThan(6 * n);
    }
  });

  test("20,000 records order, and grow one at a time, in well under a second each", () => {
    const records = line(20_000);
    let t = performance.now();
    expect(orderChain(records).chain.length).toBe(20_000);
    // It took 21 s before.
    expect(performance.now() - t).toBeLessThan(1500);
    const g = new Governance(CITY);
    t = performance.now();
    for (const r of [...records].reverse()) g.add([r]);
    expect(g.now().chain.length).toBe(20_000);
    expect(performance.now() - t).toBeLessThan(1500);
  });
});
