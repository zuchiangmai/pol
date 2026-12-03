import { describe, expect, it } from "vitest";
import { checkGate } from "../src/client/db/check-gate.ts";

describe("the integrity check before writes", () => {
  it("lets the first screen's reads go ahead and checks before the first write, once", () => {
    let runs = 0;
    const gate = checkGate(() => {
      runs++;
      return [];
    }, true);
    expect(gate.before("latest")).toEqual([]);
    expect(runs).toBe(0);
    expect(gate.before("enterManual")).toEqual([]);
    expect(gate.before("syncExport")).toEqual([]);
    expect(runs).toBe(1);
    expect(gate.run()).toEqual([]);
    expect(runs).toBe(1);
  });

  it("checks before a sync export and reports what is wrong", () => {
    const gate = checkGate(() => ["page 3: btree"], true);
    expect(gate.before("syncExport")).toEqual(["page 3: btree"]);
  });

  it("does not check when a recent check stands", () => {
    let runs = 0;
    const gate = checkGate(() => {
      runs++;
      return [];
    }, false);
    expect(gate.before("enterManual")).toEqual([]);
    expect(runs).toBe(0);
  });
});
