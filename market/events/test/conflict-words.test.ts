import { type CityHold, type CitySpace, findSpaceConflict } from "@pol/app-kit";
import { applyLanguages, appWords } from "@pol/locale/words";
import { expect, test } from "vitest";

const DAY = Date.UTC(2026, 11, 3);
const H = 3_600_000;

const space: CitySpace = {
  id: "hall",
  name: "Hall",
  place: "",
  kind: "room",
  cap: 30,
  hours: "",
  rule: "review",
  about: "",
  order: 0,
  by: "did:zu:ada",
  at: DAY,
  pending: false,
};

const hold: CityHold = {
  id: "did:zu:bob~h1",
  key: "h1",
  space: "hall",
  start: DAY + 10 * H,
  end: DAY + 12 * H,
  tz: "UTC",
  title: "Rehearsal",
  by: "did:zu:bob",
  at: DAY,
  standing: "ok",
  why: "",
  reviewBy: "did:zu:ada",
  reviewAt: DAY,
  from: "spaces",
  ref: "",
  eventHold: false,
  pending: false,
};

const slots = [
  { day: "2026-12-02", start: DAY - 13 * H, end: DAY - 11 * H },
  { day: "2026-12-03", start: DAY + 11 * H, end: DAY + 13 * H },
];

const said = (app: string): string[] => {
  const t = appWords(app);
  return [
    findSpaceConflict(t, [hold], space, slots.slice(1), "UTC", undefined, { anonymous: true })?.message ?? "",
    findSpaceConflict(t, [hold], space, slots, "UTC", undefined, { anonymous: true })?.message ?? "",
    findSpaceConflict(t, [hold], space, slots.slice(1), "UTC")?.message ?? "",
    findSpaceConflict(t, [hold], space, slots, "UTC")?.message ?? "",
  ];
};

test("every app that asks the kit about a taken space says the conflict in the person's language", async () => {
  await applyLanguages(["zh-Hans"]);
  for (const app of ["events", "spaces", "podcast"]) {
    expect(said(app)).toEqual([
      "该时段已被占用（10:00–12:00）",
      "2026-12-03 该时段已被占用（10:00–12:00）",
      "与《Rehearsal》（10:00–12:00）时间冲突",
      "2026-12-03 与《Rehearsal》（10:00–12:00）时间冲突",
    ]);
  }
  await applyLanguages(["en"]);
  for (const app of ["events", "spaces", "podcast"]) {
    expect(said(app)).toEqual([
      "This time is already taken (10:00–12:00).",
      "2026-12-03: this time is already taken (10:00–12:00).",
      "Conflicts with “Rehearsal” (10:00–12:00).",
      "2026-12-03: conflicts with “Rehearsal” (10:00–12:00).",
    ]);
  }
});
