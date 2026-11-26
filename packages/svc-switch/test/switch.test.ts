// The switch row's config (zumind 0182): `offer` maps row ids to whether each is on while no coordinator has chosen,
// and a wrong one fails the row as it loads. What it does through the loaded host is in
// packages/bundle-host/test/service-switches.test.ts.

import { expect, test } from "vitest";
import { Config } from "../src/switch.ts";

const check = (config: unknown) => Config["~standard"].validate(config);

test("offer: row ids with their default, empty when left out", () => {
  expect(check({ offer: { social: false, ai: true } })).toEqual({ value: { offer: { social: false, ai: true } } });
  expect(check({})).toEqual({ value: { offer: {} } });
});

test("offer refuses a list, a default that is not true or false, a name that is no row id, and unknown fields", () => {
  const issue = (config: unknown) => {
    const got = check(config);
    return "issues" in got ? got.issues?.map((i) => i.message) : [];
  };
  expect(issue({ offer: ["social"] })).toEqual(["must be an object: row id → on by default"]);
  expect(issue({ offer: { social: "on" } })).toEqual(["social: must be true or false (on while no coordinator has chosen)"]);
  expect(issue({ offer: { "../x": true } })).toEqual(['"../x" is not a row id']);
  expect(issue({ offer: {}, rows: [] })).toEqual(["unknown field rows"]);
});
