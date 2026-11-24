// Whether what the person agreed to covers what a newer version asks for, and
// what more it asks for (covers.ts).

import { expect, test } from "vitest";
import { grantsBeyond, grantsCover, servicesBeyond } from "../src/covers.ts";

test("asking for the same or less is covered", () => {
  const agreed = { keys: { types: ["a/x", "a/y"] }, data: { read: ["a/p"], write: ["a/p"] } };
  expect(grantsCover(agreed, agreed)).toBe(true);
  expect(grantsCover(agreed, { keys: { types: ["a/x"] } })).toBe(true);
  expect(grantsCover(agreed, {})).toBe(true);
  expect(grantsCover({}, {})).toBe(true);
  expect(grantsCover(agreed, { keys: { types: [] }, data: {} })).toBe(true);
});

test("a new record type to sign, a new data type, or a new service is not covered, and only that is listed", () => {
  // 助手 0.1.1 asked nothing; 0.1.2 keeps threads on the device.
  expect(grantsBeyond({}, { data: { read: ["aide/thread"], write: ["aide/thread"] } })).toEqual({
    data: { read: ["aide/thread"], write: ["aide/thread"] },
  });
  const agreed = { keys: { types: ["a/x"] }, data: { read: ["a/p"] } };
  const asked = { keys: { types: ["a/x", "a/z"] }, data: { read: ["a/p"], write: ["a/p"] }, env: { names: ["TOKEN"] } };
  expect(grantsCover(agreed, asked)).toBe(false);
  expect(grantsBeyond(agreed, asked)).toEqual({ keys: { types: ["a/z"] }, data: { write: ["a/p"] }, env: { names: ["TOKEN"] } });
});

test("files are media types: a wildcard agreed to covers what it takes, not the other way round", () => {
  expect(grantsCover({ files: { write: ["image/*"] } }, { files: { write: ["image/png", "IMAGE/jpeg"] } })).toBe(true);
  expect(grantsCover({ files: { write: ["*/*"] } }, { files: { write: ["audio/*", "image/png"] } })).toBe(true);
  expect(grantsBeyond({ files: { write: ["image/png"] } }, { files: { write: ["image/*"] } })).toEqual({ files: { write: ["image/*"] } });
  expect(grantsBeyond({ files: { write: ["image/*"] } }, { files: { write: ["audio/ogg", "image/webp"] } })).toEqual({
    files: { write: ["audio/ogg"] },
  });
  // Record types take no wildcard: keys and data compare them as they are.
  expect(grantsCover({ keys: { types: ["a/*"] } }, { keys: { types: ["a/x"] } })).toBe(false);
});

test("a value that is not a list is covered only when it is the same", () => {
  expect(grantsCover({ x: { on: true } }, { x: { on: true } })).toBe(true);
  expect(grantsBeyond({ x: { on: false } }, { x: { on: "yes" } })).toEqual({ x: { on: "yes" } });
  expect(grantsCover({}, { x: { on: false } })).toBe(true);
});

test("services: only those not named before", () => {
  expect(servicesBeyond(["llm"], ["llm"])).toEqual([]);
  expect(servicesBeyond(["llm"], ["stt", "llm", "geo"])).toEqual(["stt", "geo"]);
  expect(servicesBeyond(["llm", "stt"], [])).toEqual([]);
});
