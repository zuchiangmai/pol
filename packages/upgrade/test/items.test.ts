// Hidden, private and deleted archive items, on a city V0.2's own code made
// (fixtures/v02-city): curator-a hid one of its own items; resident-a tried
// to hide one of curator-a's, which V0.2's arc.js does not count (markable);
// resident-a keeps a private note. What is left out is said, with why.

import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { type ConvertContext, convert } from "../src/convert.ts";
import { collect, collectSliced, withheld } from "../src/corpus.ts";
import { readDropped, readKeep } from "../src/host.ts";
import { parseRoster } from "../src/records.ts";
import { FIXTURE, ids, lines, people, roster, v02City } from "./v02city.ts";

const corpus = collect(lines());
const CITY_DID = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const everyone = new Map(Object.values(people).map((id, i) => [id, `did:zu:${"bcdefghijklm"[i]?.repeat(24)}`]));

const planWith = (items: ReturnType<typeof parseRoster>["items"]) => {
  const ctx: ConvertContext = {
    city: v02City(),
    cityDid: CITY_DID,
    successor: (id) => everyone.get(id),
    withheld: withheld(corpus, items),
    ...(items ? { items } : {}),
  };
  return convert(corpus, ctx);
};
const titles = (plan: ReturnType<typeof convert>): string[] =>
  plan.done.filter((c) => c.type === "arc/item").map((c) => c.body.title as string);
const leftOf = (plan: ReturnType<typeof convert>): Record<string, string> =>
  Object.fromEntries((plan.left ?? []).map((l) => [l.from[0] as string, l.why]));

describe("with V0.2's own verdicts (the roster export)", () => {
  const exported = parseRoster(roster()).items;

  test("the export says what V0.2 shows: a hide by someone V0.2 does not let mark it does not count", () => {
    expect(exported?.get(ids["item-other"] as string)).toEqual({ state: "open", private: false });
    expect(exported?.get(ids["item-hidden"] as string)).toEqual({ state: "hide", private: false });
    expect(exported?.get(ids["item-private"] as string)).toEqual({ state: "open", private: true });
  });

  test("the item another person tried to hide is carried; the hidden and the private are left out, and said why", () => {
    const plan = planWith(exported);
    expect(titles(plan)).toContain("别人想藏的链接");
    expect(titles(plan)).not.toContain("藏起来的链接");
    expect(titles(plan)).not.toContain("只给自己");
    expect(leftOf(plan)).toEqual({ [ids["item-hidden"] as string]: "hidden", [ids["item-private"] as string]: "private" });
    expect(plan.left?.find((l) => l.why === "hidden")?.author).toBe(people["curator-a"]);
  });
});

describe("without them (a roster exported before items were)", () => {
  test("only authors' own marks are judged; an item someone else marked is undecided, not silently dropped", () => {
    const plan = planWith(undefined);
    expect(titles(plan)).not.toContain("别人想藏的链接");
    expect(leftOf(plan)).toEqual({
      [ids["item-hidden"] as string]: "hidden",
      [ids["item-private"] as string]: "private",
      [ids["item-other"] as string]: "undecided",
    });
  });

  test("the archive leaves out only what V0.2 withheld: hidden is not private", () => {
    const out = withheld(corpus);
    expect(out.get(ids["item-private"] as string)).toBe("private");
    expect(out.has(ids["item-hidden"] as string)).toBe(false);
    expect(out.has(ids["item-other"] as string)).toBe(false);
  });
});

describe("what V0.2 deleted (KEEP/dropped.jsonl)", () => {
  test("is no tag file: its lines are not read as records, so none is refused", () => {
    const dir = mkdtempSync(join(tmpdir(), "pol-keep-"));
    try {
      cpSync(join(FIXTURE, "KEEP"), dir, { recursive: true });
      const item = ids["item-other"] as string;
      writeFileSync(join(dir, "dropped.jsonl"), `${item}\nnot an id\n`);
      const read = readKeep(dir);
      expect(read).toHaveLength(lines().length);
      expect(read.some((l) => l.tag === "dropped")).toBe(false);
      expect(collect(read).refused).toEqual(collect(lines()).refused);
      // The item it names is left out as deleted, and what follows it with it.
      const dropped = readDropped(dir);
      expect([...dropped]).toEqual([item]);
      const out = withheld(collect(read), parseRoster(roster()).items, dropped);
      expect(out.get(item)).toBe("dropped");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a folder without the file deletes nothing", () => {
    expect(readDropped(join(FIXTURE, "KEEP")).size).toBe(0);
  });
});

test("collecting in slices gives what collecting at once gives, a line seen on several tags verified once", async () => {
  const at = collect(lines());
  const sliced = await collectSliced(lines(), 0);
  expect([...sliced.records.keys()]).toEqual([...at.records.keys()]);
  expect([...sliced.records.values()].map((r) => r.tags)).toEqual([...at.records.values()].map((r) => r.tags));
  expect(sliced.refused).toEqual(at.refused);
});
