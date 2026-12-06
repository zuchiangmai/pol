import fc from "fast-check";
import { describe, expect, test } from "vitest";
import { roomFrom } from "../src/live.ts";
import type { Thought, View, ViewDoc } from "../src/model.ts";
import { agreed, backers, missingOf, place, thoughtsOf } from "../src/place.ts";
import { TALK } from "./screens/data.ts";

const PEOPLE = ["a", "b", "c", "d", "e", "f", "g"] as const;
const TAILS = ["aaaaaaaa", "bbbbbbbb", "cccccccc"] as const;
const VIEW_IDS = [0, 1, 2] as const;

interface Seed {
  readonly by: string;
  readonly tail: string;
  readonly at: number;
  readonly likes: readonly string[];
  readonly view: number;
}

const seedArb: fc.Arbitrary<Seed> = fc.record({
  by: fc.constantFrom(...PEOPLE),
  tail: fc.constantFrom(...TAILS),
  at: fc.nat({ max: 4 }),
  likes: fc.uniqueArray(fc.constantFrom(...PEOPLE), { maxLength: 5 }),
  view: fc.constantFrom(-1, ...VIEW_IDS),
});

const seedsArb = fc.array(seedArb, { minLength: 1, maxLength: 12 });

const thoughtOf = (seed: Seed, i: number, more: Partial<Thought> = {}): Thought => ({
  id: `did:zu:${seed.by}~${String(i).padStart(2, "0")}${seed.tail}`,
  by: seed.by,
  at: seed.at,
  text: `thought ${i}`,
  likes: new Set(seed.likes),
  ups: seed.likes.length,
  state: "open",
  own: true,
  pending: false,
  ...more,
});

const viewsOf = (seeds: readonly Seed[], thoughts: readonly Thought[]): View[] =>
  VIEW_IDS.map((id) => ({
    id,
    name: `view ${id}`,
    say: "",
    slot: id,
    of: thoughts.filter((_, i) => seeds[i]?.view === id).map((x) => x.id),
  }));

const docOf = (views: readonly View[], more: Partial<ViewDoc> = {}): ViewDoc => ({ t: 10, n: 0, views, agree: "", ...more });

const seatsOf = (of: ReadonlyMap<string, number>): [string, number][] => [...of].sort(([a], [b]) => (a < b ? -1 : 1));

describe("who sits where", () => {
  test("a person sits in the view most of their own thoughts are in, however many thoughts of other views they liked (fix 90e9cdfbe)", () => {
    fc.assert(
      fc.property(seedsArb, (seeds) => {
        const thoughts = seeds.map((seed, i) => thoughtOf(seed, i));
        const placed = place(thoughts, docOf(viewsOf(seeds, thoughts)));
        for (const who of PEOPLE) {
          const wrote = VIEW_IDS.map((id) => seeds.filter((seed) => seed.by === who && seed.view === id).length);
          const most = Math.max(...wrote);
          if (most === 0 || wrote.filter((n) => n === most).length !== 1) continue;
          expect(placed.of.get(who)).toBe(wrote.indexOf(most));
        }
      }),
      { numRuns: 200 },
    );
  });

  test("a thought stands as agreed only when those who back it sit in two views, or in the one view there is (fix 90e9cdfbe)", () => {
    fc.assert(
      fc.property(seedsArb, fc.nat(), fc.constantFrom(1, 2, 3), (seeds, pick, viewCount) => {
        const thoughts = seeds.map((seed, i) => thoughtOf(seed, i));
        const target = thoughts[pick % thoughts.length] as Thought;
        const doc = docOf(viewsOf(seeds, thoughts).slice(0, viewCount), { agree: target.id });
        const placed = place(thoughts, doc);
        const sides = new Set<number>();
        for (const who of backers(thoughts).get(target.id) ?? []) {
          const side = placed.of.get(who);
          if (side !== undefined) sides.add(side);
        }
        const backed = sides.size >= Math.min(2, viewCount);
        expect(agreed(thoughts, doc, placed.of)?.id).toBe(backed ? target.id : undefined);
      }),
      { numRuns: 200 },
    );
  });

  test("a host's thought the summary set aside never lands in the off-the-point pile (fix 90e9cdfbe)", () => {
    fc.assert(
      fc.property(seedsArb, fc.array(fc.boolean(), { minLength: 12, maxLength: 12 }), (seeds, hosted) => {
        const thoughts = seeds.map((seed, i) => thoughtOf(seed, i, { own: hosted[i] !== true }));
        const off = thoughts.filter((_, i) => seeds[i]?.view === -1).map((x) => x.id);
        const room = roomFrom(TALK, thoughts, docOf(viewsOf(seeds, thoughts), { off }), "", "idle", 0);
        expect(room.off.filter((x) => !x.own)).toEqual([]);
        expect(room.off.map((x) => x.id).sort()).toEqual(
          thoughts
            .filter((x) => x.own && off.includes(x.id))
            .map((x) => x.id)
            .sort(),
        );
      }),
      { numRuns: 200 },
    );
  });

  test("liking repeats of a thought already backed moves no one's seat: each backer counts once for it (fix 31e322093)", () => {
    fc.assert(
      fc.property(
        seedsArb,
        fc.nat(),
        fc.array(fc.array(fc.nat(), { maxLength: 6 }), { minLength: 1, maxLength: 4 }),
        (seeds, pick, repeats) => {
          const thoughts = seeds.map((seed, i) => thoughtOf(seed, i));
          const target = thoughts[pick % thoughts.length] as Thought;
          const behind = [...(backers(thoughts).get(target.id) ?? [])];
          const doc = docOf(viewsOf(seeds, thoughts));
          const again = repeats.map(
            (likes, j): Thought => ({
              ...thoughtOf({ by: "host", tail: "rrrrrrrr", at: 5, likes: [], view: -1 }, 100 + j),
              own: false,
              likes: new Set(behind.length === 0 ? [] : likes.map((k) => behind[k % behind.length] as string)),
              mark: "dup",
              dupOf: target.id,
            }),
          );
          const before = place(thoughts, doc);
          const after = place([...thoughts, ...again], doc);
          expect(seatsOf(after.of)).toEqual(seatsOf(before.of));
          expect(after.people).toBe(before.people);
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe("which thoughts a summary names", () => {
  const stateArb = fc.constantFrom<Partial<Thought>>({}, {}, { state: "hide" }, { mark: "off" });
  const mixedArb = fc.array(fc.tuple(seedArb, stateArb), { minLength: 1, maxLength: 10 });
  const shows = (x: Thought): boolean => x.state === "open" && x.mark === undefined;

  test("a view named by full ids rests on exactly those thoughts, and a legacy suffix on the earliest thought ending with it, even when ids end alike (fix b1500dbee)", () => {
    fc.assert(
      fc.property(mixedArb, fc.array(fc.boolean(), { minLength: 10, maxLength: 10 }), (mixed, named) => {
        const thoughts = mixed.map(([seed, more], i) => thoughtOf(seed, i, more));
        const chosen = thoughts.filter((_, i) => named[i] === true);
        const full: View = { id: 0, name: "full", say: "", slot: 0, of: chosen.map((x) => x.id) };
        expect(
          thoughtsOf(thoughts, full)
            .map((x) => x.id)
            .sort(),
        ).toEqual(
          chosen
            .filter(shows)
            .map((x) => x.id)
            .sort(),
        );
        for (const tail of TAILS) {
          const alike = thoughts.filter((x) => x.id.endsWith(tail)).sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
          const first = alike[0];
          const legacy = thoughtsOf(thoughts, { ...full, of: [tail] });
          expect(legacy).toEqual(first !== undefined && shows(first) ? [first] : []);
        }
      }),
      { numRuns: 200 },
    );
  });

  test("a summary misses exactly the thoughts it names that are hidden or not there (fix b1500dbee)", () => {
    fc.assert(
      fc.property(mixedArb, fc.array(fc.boolean(), { minLength: 10, maxLength: 10 }), fc.boolean(), (mixed, named, gone) => {
        const thoughts = mixed.map(([seed, more], i) => thoughtOf(seed, i, more));
        const chosen = thoughts.filter((_, i) => named[i] === true);
        const absent = gone ? ["did:zu:z~99zzzzzzzz"] : [];
        const doc = docOf([{ id: 0, name: "full", say: "", slot: 0, of: [...chosen.map((x) => x.id), ...absent] }]);
        const hidden = chosen.filter((x) => x.state === "hide").map((x) => x.id);
        expect(missingOf(doc, thoughts)).toEqual([...hidden, ...absent].sort());
      }),
      { numRuns: 200 },
    );
  });
});
