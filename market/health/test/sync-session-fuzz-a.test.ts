import { describe, it } from "vitest";
import { createDevicePool, runConvergenceSeed } from "./sync-session-fuzz-harness.ts";

describe("LAN sync under random cuts and interleavings (seeds 1-3)", () => {
  const device = createDevicePool();
  it("three devices converge across seeds 1-3", async () => {
    for (let seed = 1; seed <= 3; seed++) await runConvergenceSeed(device, seed);
  }, 120_000);
});
