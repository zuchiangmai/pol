import type { CityView, Item } from "@pol/app-kit";
import fc from "fast-check";
import { expect, test } from "vitest";
import { foldPoap } from "../src/fold.ts";
import type { ClaimBody, DropBody, GrantBody } from "../src/records.ts";
import type { PoapSlice } from "../src/units.ts";

const CITY = "did:zu:city";
const COORD = "did:zu:coord";
const MAKER = "did:zu:maker";
const PEOPLE = [COORD, MAKER, "did:zu:ann", "did:zu:ben", "did:zu:cat", "did:zu:dan"] as const;
const DROP = `${MAKER}~d1`;

const viewOf = (me: string): CityView => ({
  did: CITY,
  me,
  label: "Test city",
  loaded: true,
  resident: PEOPLE.includes(me as (typeof PEOPLE)[number]),
  residents: [...PEOPLE],
  roles: me === COORD ? ["coordinator"] : [],
  holders: { coordinator: [COORD], curator: [], inviter: [] },
});

const item = <T>(by: string, key: string, at: number, body: T, pending = false): Item<T> => ({
  cid: `cid-${by}-${key}-${at}`,
  by,
  to: CITY,
  key,
  at,
  body,
  pending,
});

const personArb = fc.constantFrom(...PEOPLE);
const claimArb = fc.record({ by: personArb, at: fc.nat({ max: 20 }), right: fc.boolean(), pending: fc.boolean() });
const grantArb = fc.record({ by: fc.constantFrom(COORD, MAKER, "did:zu:ann"), who: personArb, at: fc.nat({ max: 20 }), ok: fc.boolean() });

test("who holds a keepsake is handed only to those who manage it; anyone else reads the count, their own badge and no code (fix 0e0c2a8b5)", () => {
  fc.assert(
    fc.property(fc.array(claimArb, { maxLength: 8 }), fc.array(grantArb, { maxLength: 6 }), (claims, grants) => {
      const slice: PoapSlice = {
        drops: [item<DropBody>(MAKER, "d1", 1, { title: "Keepsake", mode: "secret", secret: "Open Sesame" })],
        claims: claims.map((c) => item<ClaimBody>(c.by, DROP, c.at, { code: c.right ? " open sesame " : "guess" }, c.pending)),
        grants: grants.map((g, i) => item<GrantBody>(g.by, `g${i}`, g.at, { drop: DROP, who: g.who, ok: g.ok })),
        events: () => [],
        unchecked: () => new Map(),
      };
      const all = foldPoap(slice, viewOf(COORD)).drops[0];
      expect(all).toBeDefined();
      if (all === undefined) return;
      expect(all.holders.length).toBe(all.count);
      for (const me of [...PEOPLE, "did:zu:visitor", ""]) {
        const seen = foldPoap(slice, viewOf(me)).drops[0];
        expect(seen?.count).toBe(all.count);
        if (me === COORD || me === MAKER) {
          expect([seen?.holders, seen?.secret]).toEqual([all.holders, "Open Sesame"]);
          continue;
        }
        expect(seen?.holders).toEqual(all.holders.filter((h) => h.who === me));
        expect([seen?.secret, seen?.canManage, seen?.owned]).toEqual(["", false, all.holders.some((h) => h.who === me)]);
      }
    }),
    { numRuns: 200 },
  );
});
