// A cell: the same snapshot between two changes, word only of a change, and
// the shapes a model is checked by (isSource, isModel).

import { expect, test } from "vitest";
import { cell, isModel, isSource } from "../src/source.ts";

test("a cell answers the same reference until it is set to another value, and tells only of a change", () => {
  const board = cell({ notices: [] as string[] });
  const first = board.getSnapshot();
  let heard = 0;
  const stop = board.subscribe(() => heard++);
  expect(board.getSnapshot()).toBe(first);

  board.set(first);
  expect(heard).toBe(0);

  const next = { notices: ["周五停水"] };
  board.set(next);
  expect(heard).toBe(1);
  expect(board.getSnapshot()).toBe(next);
  expect(board.getSnapshot()).toBe(board.getSnapshot());

  stop();
  board.set({ notices: [] });
  expect(heard).toBe(1);
});

test("NaN set again is no change, and the same listener given twice is told twice and stopped once at a time", () => {
  const n = cell(Number.NaN);
  let heard = 0;
  const listener = (): void => {
    heard++;
  };
  const one = n.subscribe(listener);
  n.subscribe(listener);
  n.set(Number.NaN);
  expect(heard).toBe(0);
  n.set(1);
  expect(heard).toBe(2);
  one();
  n.set(2);
  expect(heard).toBe(3);
});

test("a listener that throws does not keep the others from hearing; what it threw comes back to the setter", () => {
  const n = cell(0);
  const heard: string[] = [];
  n.subscribe(() => {
    heard.push("a");
    throw new Error("a broke");
  });
  n.subscribe(() => heard.push("b"));
  expect(() => n.set(1)).toThrow("a broke");
  expect(heard).toEqual(["a", "b"]);
  expect(n.getSnapshot()).toBe(1);
});

test("a model is sources by name and actions beside them; anything else is not", () => {
  const log = cell<readonly number[]>([]);
  expect(isSource(log)).toBe(true);
  expect(isSource({ getSnapshot: () => 1 })).toBe(false);
  expect(isModel({ sources: { log }, clear: async () => {} })).toBe(true);
  expect(isModel({ sources: { log }, tile: cell({ waiting: 1 }) })).toBe(true);
  expect(isModel({ sources: { log: [] } })).toBe(false);
  expect(isModel({ sources: { log }, tile: 3 })).toBe(false);
  expect(isModel({ list: () => [] })).toBe(false);
  expect(isModel(null)).toBe(false);
});
