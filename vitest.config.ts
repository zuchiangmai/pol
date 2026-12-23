import { availableParallelism } from "node:os";
import { configDefaults, defineConfig } from "vitest/config";
import { hantPacksPlugin } from "./scripts/hant-words.ts";
import { PlanSequencer } from "./scripts/test-order.ts";

export default defineConfig({
  plugins: [hantPacksPlugin()],
  test: {
    maxWorkers: process.env.CI ? availableParallelism() : Math.min(6, Math.max(availableParallelism() - 1, 1)),
    retry: process.env.CI ? 1 : 0,
    sequence: { sequencer: PlanSequencer },
    exclude: [...configDefaults.exclude, ".worktrees/**", ".delta/**", ".claude/**"],
    setupFiles: ["packages/locale/test/hans-setup.ts"],
  },
});
