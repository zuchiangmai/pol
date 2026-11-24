import { readFileSync } from "node:fs";
import { start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import * as health from "../src/index.ts";
import type { HealthModel } from "../src/model.ts";

test("the workshop's summary is one short line about what works on pol's host, with no lab-report photos", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { pol: { summary: string } };
  // market/README.md: a summary is at most 40 characters.
  expect([...pkg.pol.summary].length).toBeLessThanOrEqual(40);
  expect(pkg.pol.summary).not.toMatch(/拍照|识别|化验单/);
});

test("the app hands the page its model, keeps no reading of its own, and is independent of did:zu", () => {
  const device = start(health, { me: "did:zu:ada" });
  const model = device.model<HealthModel>("health");
  expect(model.sources).toEqual({});
  expect(health.grants.data?.read).toEqual(["health/secret", "health/scratch"]);
  expect(device.records()).toHaveLength(0);
});
