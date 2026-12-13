import { s } from "@pol/app-kit";
import { expect, test } from "vitest";
import { coerceJsonInput, parseCommandFlags } from "../src/args.ts";

const event = s.object({ event: s.string(), live: s.optional(s.boolean()) }).field;

test("explicit booleans never become a write target", () => {
  for (const value of ["false", "FALSE", "no", "0"]) {
    expect(parseCommandFlags(["--live", value], event)).toEqual({ live: false });
    expect(parseCommandFlags(["--live", value, "target"], event)).toEqual({ live: false, event: "target" });
  }
  expect(parseCommandFlags(["--live", "true", "target"], event)).toEqual({ live: true, event: "target" });
  expect(parseCommandFlags(["--live", "target"], event)).toEqual({ live: true, event: "target" });
  expect(parseCommandFlags(["--live", "--", "false"], event)).toEqual({ live: true, event: "false" });
  expect(parseCommandFlags(["--no-live", "target"], event)).toEqual({ live: false, event: "target" });
  expect(parseCommandFlags(["--live=false", "target"], event)).toEqual({ live: false, event: "target" });
  expect(() => parseCommandFlags(["--live=maybe", "target"], event)).toThrow("expects a boolean");
  expect(() => parseCommandFlags(["--no-live", "false"], event)).toThrow();
  expect(() => parseCommandFlags(["--live", "--no-live"], event)).toThrow();
});

test("unknown input fields are diagnosed without rejecting free-form records", () => {
  const schema = s.object({ limit: s.int(), options: s.record(s.string()), items: s.array(s.object({ title: s.string() })) }).field;
  expect(() => coerceJsonInput({ limti: 2 }, schema)).toThrow(/limti.*limit/);
  expect(() => coerceJsonInput({ items: [{ titles: "Hello" }] }, schema)).toThrow(/items\[0\].titles/);
  expect(coerceJsonInput({ options: { custom: "test" } }, schema)).toEqual({ options: { custom: "test" } });
  expect(() => coerceJsonInput({ bogus: 1 }, s.object({}).field)).toThrow("bogus");
});

test("JSON bytes accept the advertised wrapper and raw base64url and never read a file", () => {
  const schema = s.object({ payloads: s.array(s.object({ data: s.bytes() })) }).field;
  for (const data of [{ $bytes: "AQID" }, "AQID", new Uint8Array([1, 2, 3])]) {
    expect(coerceJsonInput({ payloads: [{ data }] }, schema)).toEqual({ payloads: [{ data: new Uint8Array([1, 2, 3]) }] });
  }
  for (const data of [{ $bytes: "AQID", extra: true }, { $bytes: 1 }, "@package.json", { $bytes: "@package.json" }]) {
    expect(() => coerceJsonInput({ payloads: [{ data }] }, schema)).toThrow(/payloads\[0\].data/);
  }
});
