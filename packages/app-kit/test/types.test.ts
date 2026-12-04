import { expect, test } from "vitest";
import { declareTypes, POL_TYPES, typeTable } from "../src/index.ts";

test("pol's own types are declared, each with a word, and me/box is its signer's alone", () => {
  const table = typeTable({ pol: POL_TYPES });
  expect(table.get("me/box")).toMatchObject({ app: "pol", reach: "self", growth: "state" });
  expect(table.get("garden/name")).toMatchObject({ app: "pol", word: "Handle", reach: "public", growth: "state" });
  expect(table.get("site/card")).toMatchObject({ app: "pol", word: "Profile Card", reach: "public", growth: "state" });
  expect(table.get("upgrade/steps")).toMatchObject({ app: "pol", word: "Upgrade Progress", reach: "device", growth: "state" });
  for (const d of table.values()) expect(d.word).not.toBe("");
});

test("a type two apps declare does not go together, and the error names both", () => {
  const mine = declareTypes([{ type: "note/text", word: "笔记", reach: "public", growth: "event" }]);
  expect(() => typeTable({ notes: mine, other: mine })).toThrow("note/text is declared by notes and by other");
  expect(() => typeTable({ pol: POL_TYPES, other: [{ type: "me/box", word: "盒子", reach: "self", growth: "state" }] })).toThrow("me/box");
});

test("a declaration needs a type's name and a word, once", () => {
  expect(() => declareTypes([{ type: "Note", word: "笔记", reach: "public", growth: "event" }])).toThrow("is not a type");
  expect(() => declareTypes([{ type: "note/text", word: " ", reach: "public", growth: "event" }])).toThrow("has no word");
  const one = { type: "note/text", word: "笔记", reach: "public", growth: "event" } as const;
  expect(() => declareTypes([one, one])).toThrow("declared twice");
});
