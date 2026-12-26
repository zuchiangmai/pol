import { expect, test } from "vitest";
import { planOf } from "../src/client/room/stay-plan.ts";

const base = { attention: false, greeting: null, morning: "calm", slept: true, asks: false } as const;

test("in the evening, late and on arrival the greeting leads and the night report stays folded", () => {
  for (const greeting of ["arrive", "evening", "late"] as const)
    expect(planOf({ ...base, greeting })).toEqual(["hello", "room", "folded", "data"]);
});

test("before any night the page says when the first report comes", () => {
  for (const greeting of ["arrive", "evening", "late", null] as const)
    expect(planOf({ ...base, greeting, slept: false })).toEqual(["hello", "room", "folded", "first", "data"]);
});

test("with a night to show, morning and daytime open with it", () => {
  for (const greeting of ["morning", null] as const) expect(planOf({ ...base, greeting })).toEqual(["night", "room", "data"]);
});

test("a morning without last night's report says so and keeps earlier nights folded", () => {
  const late = { ...base, greeting: "morning", morning: "wait" } as const;
  expect(planOf(late)).toEqual(["hello", "room", "folded", "data"]);
  expect(planOf({ ...late, slept: false })).toEqual(["hello", "room", "folded", "data"]);
});

test("a room that needs attention comes first at any hour", () => {
  expect(planOf({ ...base, attention: true })).toEqual(["room", "night", "data"]);
  expect(planOf({ ...base, attention: true, greeting: "late" })).toEqual(["room", "hello", "folded", "data"]);
});

test("the question about the bed side comes before the report it changes, whatever the hour", () => {
  expect(planOf({ ...base, asks: true, greeting: "morning", morning: "side" })).toEqual(["side", "night", "room", "data"]);
  expect(planOf({ ...base, asks: true, greeting: "evening" })).toEqual(["hello", "side", "room", "folded", "data"]);
});

test("until the report is read the page waits for it instead of guessing", () => {
  expect(planOf({ ...base, slept: null })).toEqual(["hello", "loading", "room", "data"]);
  expect(planOf({ ...base, greeting: "evening", slept: null })).toEqual(["hello", "room", "loading", "data"]);
});
