// The city's card as every reader reads it (city.ts cardOf), and what a coordinator's word may ask of it (cardChange).

import { expect, test } from "vitest";
import { cardChange, cardOf } from "../src/city.ts";

test("a card is read only with a name; each other field only as a card takes it", () => {
  expect(cardOf(undefined)).toBeUndefined();
  expect(cardOf({ about: "no name" })).toBeUndefined();
  expect(cardOf({ name: "polis", tagline: "", about: "城", admit: "open", listed: false, asked: 5, logo: 3 })).toEqual({
    name: "polis",
    about: "城",
    admit: "open",
    listed: false,
    asked: 5,
  });
  // listed is false or absent; admit open or manual.
  expect(cardOf({ name: "polis", listed: true, admit: "all" })).toEqual({ name: "polis" });
});

test("a card says when the city was closed as a time, and is open without one (zumind 0184)", () => {
  expect(cardOf({ name: "polis", closed: 1_700_000_000_000 })).toEqual({ name: "polis", closed: 1_700_000_000_000 });
  for (const closed of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, true, "1700000000000", null])
    expect(cardOf({ name: "polis", closed })).toEqual({ name: "polis" });
});

test("a word closes the city with true and opens it with false, beside any other change", () => {
  expect(cardChange({ closed: true })).toEqual({ closed: true });
  expect(cardChange({ closed: false, name: " polis " })).toEqual({ closed: false, name: "polis" });
  expect(cardChange({ closed: 1 })).toBeUndefined();
  expect(cardChange({})).toBeUndefined();
});
