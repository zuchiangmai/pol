import { availableParallelism } from "node:os";
import { configDefaults, defineConfig } from "vitest/config";
import { hantPacksPlugin } from "./scripts/hant-words.ts";

export default defineConfig({
  plugins: [hantPacksPlugin()],
  test: {
    maxWorkers: process.env.CI ? availableParallelism() : Math.min(6, Math.max(availableParallelism() - 1, 1)),
    retry: process.env.CI ? 1 : 0,
    exclude: [...configDefaults.exclude, ".worktrees/**", ".delta/**", ".claude/**"],
    setupFiles: ["packages/locale/test/hans-setup.ts"],
  },
});
