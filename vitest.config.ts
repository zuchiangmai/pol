import { availableParallelism } from "node:os";
import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    maxWorkers: process.env.CI ? 2 : Math.min(4, Math.max(availableParallelism() - 1, 1)),
    exclude: [...configDefaults.exclude, ".worktrees/**", ".claude/**"],
  },
});
