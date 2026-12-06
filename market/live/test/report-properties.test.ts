import fc from "fast-check";
import { expect, test } from "vitest";
import type { Thought, View } from "../src/model.ts";
import { buildLivePack } from "../src/report.ts";
import { TALK } from "./screens/data.ts";

const PEOPLE = ["a", "b", "c", "d", "e", "f", "g", "h", "i"] as const;
const VIEW_IDS = [0, 1] as const;

const seedArb = fc.record({
  by: fc.constantFrom(...PEOPLE),
  at: fc.nat({ max: 9 }),
  likes: fc.uniqueArray(fc.constantFrom(...PEOPLE), { maxLength: 6 }),
  view: fc.constantFrom(-1, ...VIEW_IDS),
  aside: fc.boolean(),
  more: fc.constantFrom<Partial<Thought>>(
    {},
    {},
    {},
    { state: "hide" },
    { mark: "off" },
    { mark: "dup", dupOf: "did:zu:a~t00" },
    { re: "did:zu:a~t00" },
  ),
});

test("a sealed pack quotes each open thought once with its reply and mark, and piles as loose only unmarked ones the summary neither placed nor set aside (fix b1500dbee)", () => {
  fc.assert(
    fc.property(fc.array(seedArb, { minLength: 1, maxLength: 14 }), fc.nat(), (seeds, pick) => {
      const thoughts = seeds.map(
        (seed, i): Thought => ({
          id: `did:zu:${seed.by}~t${String(i).padStart(2, "0")}`,
          by: seed.by,
          at: seed.at,
          text: `thought ${i}`,
          likes: new Set(seed.likes),
          ups: seed.likes.length,
          state: "open",
          own: true,
          pending: false,
          ...(i === 0 ? {} : seed.more),
        }),
      );
      const views: View[] = VIEW_IDS.map((id) => ({
        id,
        name: `view ${id}`,
        say: "",
        slot: id,
        of: thoughts.filter((_, i) => seeds[i]?.view === id).map((x) => x.id),
      }));
      const off = thoughts.filter((_, i) => seeds[i]?.view === -1 && seeds[i]?.aside === true).map((x) => x.id);
      const agree = (thoughts[pick % thoughts.length] as Thought).id;
      const pack = buildLivePack({ ...TALK, here: 9 }, thoughts, { t: 10, n: thoughts.length, views, agree, off }, 99);

      const open = thoughts.filter((x) => x.state === "open");
      const byId = new Map(thoughts.map((x) => [x.id, x]));
      expect(pack.quotes.map((q) => q.id).sort()).toEqual(open.map((x) => x.id).sort());
      for (const q of pack.quotes) {
        const x = byId.get(q.id) as Thought;
        expect(q).toEqual({
          id: x.id,
          by: x.by,
          at: x.at,
          text: x.text,
          ups: x.ups,
          ...(x.re === undefined ? {} : { re: x.re }),
          ...(x.mark === undefined ? {} : { mark: x.mark }),
          ...(x.dupOf === undefined ? {} : { dupOf: x.dupOf }),
        });
      }
      const placed = [...pack.views.flatMap((v) => v.quoteIds), ...(pack.agreeId === undefined ? [] : [pack.agreeId])];
      for (const id of [...placed, ...pack.looseIds]) expect(byId.get(id)?.state).toBe("open");
      expect([...pack.looseIds].sort()).toEqual(
        open
          .filter((x) => x.mark === undefined && !off.includes(x.id) && !placed.includes(x.id))
          .map((x) => x.id)
          .sort(),
      );
    }),
    { numRuns: 200 },
  );
});
