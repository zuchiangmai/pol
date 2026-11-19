// What V0.2's records carry comes over where V0.3's kinds now have a place
// for it, on a city V0.2's own code made (fixtures/v02-city): an event's time
// zone, poster, tags and run sheet; a link's caption and card; a note whose
// title is its first line is not said twice. Every body still fits V0.3's
// own schemas.

import { Events, Materials, Seen } from "@pol/app-kit";
import type { ValueMap } from "@pol/zu";
import { describe, expect, test } from "vitest";
import { type Conversion, convert } from "../src/convert.ts";
import { collect, withheld } from "../src/corpus.ts";
import { parseRoster } from "../src/records.ts";
import { ids, lines, people, roster, v02City } from "./v02city.ts";

const corpus = collect(lines());
const items = parseRoster(roster()).items;
const didOf = new Map(Object.values(people).map((id, i) => [id, `did:zu:${"bcdefghijklm"[i]?.repeat(24)}`]));
const plan = convert(corpus, {
  city: v02City(),
  cityDid: "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa",
  successor: (id) => didOf.get(id),
  withheld: withheld(corpus, items),
  ...(items ? { items } : {}),
});
const from = (name: string): Conversion => {
  const c = plan.done.find((x) => x.from[0] === ids[name]);
  if (!c) throw new Error(`no conversion of ${name}`);
  return c;
};
const fits = (schema: { parse: (held: never) => unknown }, c: Conversion): boolean =>
  (schema as unknown as { parse: (held: unknown) => unknown }).parse({
    header: { type: c.type, by: "x", key: c.key, at: 1 },
    body: c.body,
    cid: { toString: () => "b" },
  }) !== undefined;

describe("events", () => {
  test("the time zone V0.2 wrote comes over, with the author's edits and the poster's pattern", () => {
    const ev = from("event-approved");
    expect(ev.body).toMatchObject({ title: "读书会：理想国", place: "花园", tz: "Asia/Shanghai", motif: "rings", about: "第一卷" });
    expect(fits(Events, ev)).toBe(true);
    // The event with no end still says so, and nothing else is cut.
    expect((from("event-waiting").body.v02 as ValueMap).cut).toEqual(["end"]);
  });

  test("a did:webvh person's event: tags, colour, and its run sheet with the speaker's new DID", () => {
    const ev = from("event-webvh");
    expect(ev.body).toMatchObject({ tz: "Asia/Shanghai", tags: ["观星", "夜间"], tint: "ocean", motif: "rings" });
    expect(ev.body.agenda).toEqual([{ at: expect.any(Number), title: "开场", who: "webvh-a", by: didOf.get(people["webvh-a"]) }]);
    expect(fits(Events, ev)).toBe(true);
  });

  test("a speaker who has not upgraded is named, not linked, and the cut says so", () => {
    const solo = convert(corpus, {
      city: v02City(),
      cityDid: "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa",
      successor: (id) => (id === people["webvh-a"] ? undefined : didOf.get(id)),
      withheld: withheld(corpus, items),
    });
    const ev = solo.done.find((x) => x.from[0] === ids["event-webvh"]) as Conversion;
    expect(ev.body.agenda).toEqual([{ at: expect.any(Number), title: "开场", who: "webvh-a" }]);
    expect((ev.body.v02 as ValueMap).cut).toEqual(["agenda"]);
  });

  test("a check-in names its event and how it was made", () => {
    const seen = plan.done.find((c) => c.type === "ev/seen" && c.from[0] === ids["check-webvh"]) as Conversion;
    expect(seen.body).toMatchObject({ who: didOf.get(people["webvh-b"]), how: "manual" });
    expect(String(seen.body.event)).toBe(`${didOf.get(people["webvh-a"])}~v02-${ids["event-webvh"]}`);
    expect(fits(Seen, seen)).toBe(true);
  });
});

describe("archive items", () => {
  test("a note whose title is its first line does not repeat it", () => {
    expect(from("item-note").body).toMatchObject({ kind: "note", title: "厨房的规矩", text: "用完洗碗" });
    expect(from("item-webvh-note").body).toMatchObject({ kind: "note", title: "望远镜", text: "周五借出" });
  });

  test("a link keeps its caption and its card", () => {
    const link = from("item-webvh-link");
    expect(link.body).toMatchObject({
      kind: "link",
      title: "观星指南",
      url: "https://example.org/stars",
      about: "入门读物",
      desc: "一页指南",
      site: "example.org",
    });
    expect(fits(Materials, link)).toBe(true);
  });

  test("every item and event body fits V0.3's schemas", () => {
    for (const c of plan.done) {
      if (c.type === "arc/item") expect(fits(Materials, c), JSON.stringify(c.body)).toBe(true);
      if (c.type === "ev/event") expect(fits(Events, c), JSON.stringify(c.body)).toBe(true);
    }
  });
});
