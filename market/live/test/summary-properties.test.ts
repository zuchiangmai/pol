import fc from "fast-check";
import { describe, expect, test } from "vitest";
import type { Thought, View, ViewDoc } from "../src/model.ts";
import { resolveThoughts, thoughtIds, thoughtsOf } from "../src/place.ts";
import { freshOf, MIN_VOICES, merge, outOf, sortIn, sortPrompt, stepOf } from "../src/summary.ts";

const PEOPLE = ["a", "b", "c", "d", "e", "f", "g"] as const;
const TAILS = ["aaaaaaaa", "bbbbbbbb", "cccccccc"] as const;
const END = 1_000_000;
const LIST_MAX = 200;
const LARGE_ROOM = 400;

type Sent = ReturnType<typeof outOf>[number];

interface Seed {
  readonly by: string;
  readonly tail: string;
  readonly at: number;
  readonly likes: readonly string[];
}

const seedArb: fc.Arbitrary<Seed> = fc.record({
  by: fc.constantFrom(...PEOPLE),
  tail: fc.constantFrom(...TAILS),
  at: fc.nat({ max: 4 }),
  likes: fc.uniqueArray(fc.constantFrom(...PEOPLE), { maxLength: 5 }),
});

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

const sentOf = (i: number, by: string, more: Partial<Sent> = {}): Sent => ({
  id: `s${i}`,
  by,
  host: false,
  at: i,
  text: `say ${i}`,
  likes: 0,
  ...more,
});

const viewOf = (id: number, of: readonly string[]): View => ({ id, name: `view ${id}`, say: "", slot: id, of });
const docOf = (views: readonly View[], more: Partial<ViewDoc> = {}): ViewDoc => ({ t: 10, n: 0, views, agree: "", ...more });
const everyone = (n: number): Sent[] => Array.from({ length: n }, (_, i) => sentOf(i, PEOPLE[i % PEOPLE.length] as string));

describe("what the city's AI is sent", () => {
  test("every thought a sorting answer puts into a view is found there again, and the rest stay loose, even when ids end alike (fix b1500dbee)", () => {
    fc.assert(
      fc.property(
        fc.array(seedArb, { minLength: 1, maxLength: 10 }),
        fc.array(fc.boolean(), { minLength: 10, maxLength: 10 }),
        (seeds, into) => {
          const thoughts = seeds.map((seed, i) => thoughtOf(seed, i));
          const sent = outOf(thoughts);
          const chosen = sent.filter((_, i) => into[i] === true);
          const answer = { views: [{ id: 0, of: sent.flatMap((_, i) => (into[i] === true ? [i + 1] : [])) }] };
          const next = sortIn(docOf([viewOf(0, [])]), answer, sent, sent.length, 20);
          expect(next).toBeDefined();
          if (next === undefined) return;
          expect(
            thoughtsOf(thoughts, next.views[0] as View)
              .map((x) => x.id)
              .sort(),
          ).toEqual(chosen.map((x) => x.id).sort());
          expect([...thoughtIds(resolveThoughts(thoughts), next.loose ?? [])].sort()).toEqual(
            sent
              .filter((x) => !chosen.includes(x))
              .map((x) => x.id)
              .sort(),
          );
        },
      ),
      { numRuns: 200 },
    );
  });

  test("a thought is sent with as many likes as people back it or its repeats, each once and its writer not (fix 31e322093)", () => {
    fc.assert(
      fc.property(fc.array(fc.tuple(seedArb, fc.option(fc.nat(), { nil: undefined })), { minLength: 1, maxLength: 10 }), (seeds) => {
        const thoughts: Thought[] = [];
        seeds.forEach(([seed, repeats], i) => {
          const of = repeats === undefined || i === 0 ? undefined : thoughts[repeats % i];
          thoughts.push(of === undefined || of.mark !== undefined ? thoughtOf(seed, i) : thoughtOf(seed, i, { mark: "dup", dupOf: of.id }));
        });
        for (const x of outOf(thoughts)) {
          const group = thoughts.filter((y) => y.id === x.id || y.dupOf === x.id);
          const who = new Set(group.flatMap((y) => [y.by, ...y.likes]));
          who.delete(x.by);
          expect(x.likes).toBe(who.size);
        }
      }),
      { numRuns: 200 },
    );
  });

  test("a new thought answering one not numbered beside it carries a short quote of it, and one numbered its number (fix 31e322093)", () => {
    const wordArb = fc.string({ unit: fc.constantFrom("a", "b", "c", "d"), minLength: 1, maxLength: 45 });
    fc.assert(
      fc.property(
        fc.array(wordArb, { minLength: 2, maxLength: 8 }),
        fc.array(fc.nat(), { minLength: 8, maxLength: 8 }),
        fc.nat(),
        (texts, answers, split) => {
          const says = texts.map((text, i) => sentOf(i, "a", { text, ...(i === 0 ? {} : { re: `s${(answers[i] as number) % i}` }) }));
          const from = 1 + (split % (says.length - 1));
          const fresh = says.slice(from);
          const lines = (sortPrompt("", docOf([]), says, fresh)[1]?.content ?? "").split("\n").slice(-fresh.length);
          fresh.forEach((x, k) => {
            const to = Number((x.re as string).slice(1));
            const said = texts[to] as string;
            const lead = to >= from ? `（回应第 ${to - from + 1} 条）` : `（回应：${said.slice(0, 30)}${said.length > 30 ? "…" : ""}）`;
            expect(lines[k]).toBe(`${k + 1} | 0 | P1 | ${lead}${x.text}`);
          });
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe("what a summary still has to read", () => {
  test("no thought at or before the mark a summary read through is new to it, nor one it names; every later unnamed one is (fix b1500dbee)", () => {
    fc.assert(
      fc.property(
        fc.array(fc.nat({ max: 6 }), { minLength: 1, maxLength: 12 }),
        fc.array(fc.boolean(), { minLength: 12, maxLength: 12 }),
        fc.nat({ max: 6 }),
        fc.nat({ max: 12 }),
        (ats, read, at, id) => {
          const says = ats.map((when, i) => sentOf(i, "a", { at: when, id: `s${String(i).padStart(2, "0")}` }));
          const named = says.filter((_, i) => read[i] === true).map((x) => x.id);
          const through = { at, id: `s${String(id).padStart(2, "0")}` };
          const doc = docOf([viewOf(0, named)], { readThrough: through });
          const later = (x: Sent): boolean => x.at > through.at || (x.at === through.at && x.id > through.id);
          expect(freshOf(doc, says).map((x) => x.id)).toEqual(says.filter((x) => later(x) && !named.includes(x.id)).map((x) => x.id));
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe("when a room is summarised", () => {
  test("a room of more than 400 thoughts is never regrouped whole while its event goes on and its summary's thoughts are out (fix b1500dbee)", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: LARGE_ROOM + 1, max: LARGE_ROOM + 40 }),
        fc.integer({ min: 0, max: LIST_MAX }),
        fc.option(fc.nat({ max: END }), { nil: undefined }),
        fc.option(fc.integer({ min: 1, max: 5 }), { nil: undefined }),
        fc.nat({ max: END }),
        (count, named, full, most, now) => {
          const says = everyone(count);
          const doc = docOf(
            [
              viewOf(
                0,
                says.slice(0, named).map((x) => x.id),
              ),
            ],
            {
              t: 0,
              ...(full === undefined ? {} : { full }),
              ...(most === undefined ? {} : { most }),
            },
          );
          expect(stepOf(doc, says, now, END, false)).toBe("sort");
        },
      ),
      { numRuns: 60 },
    );
  });

  test("once the event is over a room that is not settled is regrouped whole even with nothing new, and its last summary settles it (fix 31e322093)", () => {
    fc.assert(
      fc.property(fc.integer({ min: MIN_VOICES, max: 30 }), fc.nat({ max: END }), fc.nat({ max: END }), (count, t, now) => {
        const says = everyone(count);
        const doc = docOf(
          [
            viewOf(
              0,
              says.map((x) => x.id),
            ),
          ],
          { t, full: t, most: 5 },
        );
        expect(freshOf(doc, says)).toEqual([]);
        expect(stepOf(doc, says, now, END, true)).toBe("whole");
        expect(stepOf({ ...doc, last: true }, says, now, END, true)).toBe("");
        expect(stepOf(doc, says, now, END, false)).toBe("");
      }),
      { numRuns: 200 },
    );
  });
});

describe("how an answer is read into the summary", () => {
  const fullArb = fc.record({
    held: fc.integer({ min: LIST_MAX - 6, max: LIST_MAX }),
    fresh: fc.integer({ min: 1, max: 8 }),
    sorted: fc.array(fc.boolean(), { minLength: 8, maxLength: 8 }),
  });
  const sortInto = (held: number, fresh: number, sorted: readonly boolean[], n: number) => {
    const prev = docOf(
      [
        viewOf(
          0,
          Array.from({ length: held }, (_, i) => `old${i}`),
        ),
      ],
      { loose: [] },
    );
    const news = Array.from({ length: fresh }, (_, i) => sentOf(i, PEOPLE[i % PEOPLE.length] as string));
    const into = news.filter((_, i) => sorted[i] === true);
    const answer = { views: [{ id: 0, of: news.flatMap((_, i) => (sorted[i] === true ? [i + 1] : [])) }] };
    return { into, news, next: sortIn(prev, answer, news, n, 20) };
  };

  test("a small room's sorting answer puts every thought into the view it names or is dropped whole: none it sorted is left fitting no view (fix 31e322093)", () => {
    fc.assert(
      fc.property(fullArb, fc.nat({ max: LARGE_ROOM }), ({ held, fresh, sorted }, n) => {
        const { into, next } = sortInto(held, fresh, sorted, n);
        expect(next === undefined).toBe(held + into.length > LIST_MAX);
        if (next === undefined) return;
        expect(next.views[0]?.of.slice(held)).toEqual(into.map((x) => x.id));
        expect((next.loose ?? []).filter((k) => into.some((x) => x.id === k))).toEqual([]);
      }),
      { numRuns: 200 },
    );
  });

  test("a room of more than 400 thoughts keeps its sorting answer when a view is full: what no longer fits is left loose, no view outgrows 200 (fix b1500dbee)", () => {
    fc.assert(
      fc.property(fullArb, fc.integer({ min: LARGE_ROOM + 1, max: 5_000 }), ({ held, fresh, sorted }, n) => {
        const { into, news, next } = sortInto(held, fresh, sorted, n);
        expect(next).toBeDefined();
        if (next === undefined) return;
        const room = LIST_MAX - held;
        expect(next.views[0]?.of.slice(held)).toEqual(into.slice(0, room).map((x) => x.id));
        expect(next.loose).toEqual(news.filter((x) => !into.slice(0, room).includes(x)).map((x) => x.id));
      }),
      { numRuns: 200 },
    );
  });

  test("a regrouping keeps views only while four people, hosts aside, are left with a stance once the chat is set aside (fix 31e322093)", () => {
    const sayArb = fc.record({ by: fc.constantFrom(...PEOPLE), host: fc.boolean() });
    fc.assert(
      fc.property(
        fc.array(sayArb, { minLength: 2, maxLength: 12 }),
        fc.array(fc.constantFrom("skip", "view", "none"), { minLength: 12, maxLength: 12 }),
        (seeds, sorts) => {
          const sent = seeds.map((seed, i) => sentOf(i, seed.by, { host: seed.host }));
          const numbers = (as: string): number[] => sent.flatMap((_, i) => (sorts[i] === as ? [i + 1] : []));
          const next = merge(
            null,
            { views: [{ name: "one", say: "", of: numbers("view") }], skip: numbers("skip") },
            sent,
            sent.length,
            20,
          );
          if (next === undefined) return;
          const aside = new Set(next.off ?? []);
          const voices = new Set(sent.filter((x) => !x.host && !aside.has(x.id)).map((x) => x.by)).size;
          if (voices < MIN_VOICES) expect(next.views).toEqual([]);
          expect(next.off).toEqual(numbers("skip").map((k) => `s${k - 1}`));
        },
      ),
      { numRuns: 200 },
    );
  });
});
