import { describe, it } from "vitest";
import { createDevicePool, runConvergenceSeed } from "./sync-session-fuzz-harness.ts";

describe("LAN sync under random cuts and interleavings (seeds 4-6)", () => {
  const device = createDevicePool();
  it("three devices converge across seeds 4-6", async () => {
    for (let seed = 4; seed <= 6; seed++) await runConvergenceSeed(device, seed);
  }, 120_000);
});
