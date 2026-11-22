// check-commits.ts: a message in English passes; one with a Chinese word, or
// with full-width punctuation, fails, naming the commit and the character.

import { expect, test } from "vitest";
import { check } from "./check-commits.ts";

test("a message in English passes", () => {
  expect(check([{ id: "abc1234", text: "Put the city's bar over Settings. app-hall 0.1.13\n\nAcross both columns." }])).toEqual([]);
});

test("a Chinese word or full-width punctuation fails, naming the commit and the character", () => {
  expect(
    check([
      { id: "abc1234", text: "Put the city's bar over 设置" },
      { id: "def5678", text: "Keep the line as tall\n\nas it was（24px）" },
    ]),
  ).toEqual([
    `abc1234 "Put the city's bar over 设置": says "设"; write the whole message in English`,
    `def5678 "Keep the line as tall": says "（"; write the whole message in English`,
  ]);
});
