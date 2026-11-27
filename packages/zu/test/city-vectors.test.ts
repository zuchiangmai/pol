// vectors/city.json: working out a city's state (specs/city.md "Working Out the State").

import { describe, expect, test } from "vitest";
import {
  CityFold,
  cityState,
  decode,
  decodeHeader,
  fromHex,
  type GovernanceRecord,
  type Header,
  heldAt,
  type Invitation,
  isValueMap,
  type Kind,
  officeTerms,
  orderChain,
  parseInviteBody,
  parseRoleBody,
  type RoleBody,
  recordCid,
  verifyRecord,
} from "../src/index.ts";
import { vector } from "./vectors.ts";

interface Hex {
  cid: string;
  hex: string;
}
interface CityCase {
  name: string;
  records: Hex[];
  invitations: Hex[];
  bodies: Record<string, string>;
  chain: string[];
  forks: string[];
  state: {
    residents: string[];
    roles: Record<string, string[]>;
    proposals: { opened: string; who: string; ok: boolean; at: number; n: number; votes: string[] }[];
  };
  terms: { who: string; role: string; from: number; until: number | null }[];
  at: { t: number; holds: Record<string, Kind[]> }[];
}

const v = vector("city.json");
const city: string = v.city;
const people = Object.values(v.people as Record<string, string>);
const keys = v.keys as Record<string, string[]>;
const KINDS: Kind[] = ["resident", "coordinator", "curator", "inviter"];

function header(hex: string): Header {
  const h = decodeHeader(fromHex(hex));
  if (typeof h === "string") throw new Error(h);
  return h;
}

function body(c: CityCase, h: Header): unknown {
  const hex = h.body && c.bodies[h.body.toString()];
  if (!hex) return undefined;
  try {
    return decode(fromHex(hex));
  } catch {
    return undefined;
  }
}

function load(c: CityCase) {
  const records: GovernanceRecord[] = c.records.map(({ hex }) => {
    const h = header(hex);
    const value = body(c, h);
    const role: RoleBody | undefined = isValueMap(value) ? parseRoleBody(value) : undefined;
    return { cid: recordCid(h), header: h, body: role };
  });
  const invitations: Invitation[] = c.invitations.flatMap(({ hex }) => {
    const h = header(hex);
    const value = body(c, h);
    const hash = isValueMap(value) ? parseInviteBody(value) : undefined;
    return hash ? [{ cid: recordCid(h), header: h, hash }] : [];
  });
  return { records, invitations };
}

const ids = (rs: readonly GovernanceRecord[]) => rs.map((r) => r.cid.toString());

describe("vectors/city.json", () => {
  for (const c of v.cases as CityCase[]) {
    test(c.name, async () => {
      const { records, invitations } = load(c);

      // Every record is a real one, signed with its DID's key.
      const ats = new Map([...records, ...invitations].map((r) => [r.cid.toString(), r.header.at]));
      for (const { cid, hex } of [...c.records, ...c.invitations]) {
        const verdict = await verifyRecord(decode(fromHex(hex)), {
          isKeyOf: (by, pub) => (keys[by] ?? []).includes(pub),
          atOf: (id) => ats.get(id.toString()),
        });
        expect(verdict).toMatchObject({ ok: true });
        if (verdict.ok) expect(verdict.cid.toString()).toBe(cid);
      }

      const { chain, forks } = orderChain(records);
      expect(ids(chain)).toEqual(c.chain);
      expect(ids(forks)).toEqual(c.forks);

      const state = cityState(city, chain, invitations);
      expect([...state.residents].sort()).toEqual(c.state.residents);
      const roles = [...state.roles].filter(([, held]) => held.size > 0).map(([who, held]) => [who, [...held].sort()]);
      expect(Object.fromEntries(roles)).toEqual(c.state.roles);
      const proposals = [...state.proposals]
        .sort((a, b) => a.at - b.at || a.cid.compare(b.cid))
        .map((p) => ({ opened: p.cid.toString(), who: p.who, ok: p.ok, at: p.at, n: p.n, votes: [...p.votes].sort() }));
      expect(proposals).toEqual(c.state.proposals);

      const terms = officeTerms(city, chain, invitations);
      const said = terms.map((t) => ({ who: t.who, role: t.role, from: t.from, until: t.until ?? null }));
      const key = (t: CityCase["terms"][number]) => `${t.from} ${t.who} ${t.role} ${t.until}`;
      expect(said.map(key).sort()).toEqual(c.terms.map(key).sort());

      for (const { t, holds } of c.at) {
        const fold = new CityFold(city);
        for (const r of chain) if (Number(r.header.at) <= t) fold.apply(r, invitations);
        for (const did of people) {
          const kinds = KINDS.filter((k) => (k === "resident" ? fold.residents.has(did) : heldAt(terms, did, k, t)));
          expect(kinds, `${did} at ${t}`).toEqual(holds[did] ?? []);
        }
      }
    });
  }
});
