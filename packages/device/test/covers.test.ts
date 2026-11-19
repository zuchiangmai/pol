// Whether what the person agreed to covers what a newer version asks for, and
// what more it asks for (covers.ts).

import { expect, test } from "vitest";
import { covers, more, moreServices } from "../src/index.ts";

test("asking for the same or less is covered", () => {
  const agreed = { keys: { types: ["a/x", "a/y"] }, data: { read: ["a/p"], write: ["a/p"] } };
  expect(covers(agreed, agreed)).toBe(true);
  expect(covers(agreed, { keys: { types: ["a/x"] } })).toBe(true);
  expect(covers(agreed, {})).toBe(true);
  expect(covers({}, {})).toBe(true);
  expect(covers(agreed, { keys: { types: [] }, data: {} })).toBe(true);
});

test("a new record type to sign, a new data type, or a new service is not covered, and only that is listed", () => {
  // 助手 0.1.1 asked nothing; 0.1.2 keeps threads on the device.
  expect(more({}, { data: { read: ["aide/thread"], write: ["aide/thread"] } })).toEqual({
    data: { read: ["aide/thread"], write: ["aide/thread"] },
  });
  const agreed = { keys: { types: ["a/x"] }, data: { read: ["a/p"] } };
  const asked = { keys: { types: ["a/x", "a/z"] }, data: { read: ["a/p"], write: ["a/p"] }, env: { names: ["TOKEN"] } };
  expect(covers(agreed, asked)).toBe(false);
  expect(more(agreed, asked)).toEqual({ keys: { types: ["a/z"] }, data: { write: ["a/p"] }, env: { names: ["TOKEN"] } });
});

test("files are media types: a wildcard agreed to covers what it takes, not the other way round", () => {
  expect(covers({ files: { write: ["image/*"] } }, { files: { write: ["image/png", "IMAGE/jpeg"] } })).toBe(true);
  expect(covers({ files: { write: ["*/*"] } }, { files: { write: ["audio/*", "image/png"] } })).toBe(true);
  expect(more({ files: { write: ["image/png"] } }, { files: { write: ["image/*"] } })).toEqual({ files: { write: ["image/*"] } });
  expect(more({ files: { write: ["image/*"] } }, { files: { write: ["audio/ogg", "image/webp"] } })).toEqual({
    files: { write: ["audio/ogg"] },
  });
  // Record types take no wildcard: keys and data compare them as they are.
  expect(covers({ keys: { types: ["a/*"] } }, { keys: { types: ["a/x"] } })).toBe(false);
});

test("a value that is not a list is covered only when it is the same", () => {
  expect(covers({ x: { on: true } }, { x: { on: true } })).toBe(true);
  expect(more({ x: { on: false } }, { x: { on: "yes" } })).toEqual({ x: { on: "yes" } });
  expect(covers({}, { x: { on: false } })).toBe(true);
});

test("services: only those not named before", () => {
  expect(moreServices(["llm"], ["llm"])).toEqual([]);
  expect(moreServices(["llm"], ["stt", "llm", "geo"])).toEqual(["stt", "geo"]);
  expect(moreServices(["llm", "stt"], [])).toEqual([]);
});
