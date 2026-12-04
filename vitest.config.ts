import { availableParallelism } from "node:os";
import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    maxWorkers: process.env.CI ? 2 : Math.min(4, Math.max(availableParallelism() - 1, 1)),
    // On CI a test that fails is run once more before it counts: on 2026-11-26 six of fourteen red runs were tests
    // that wait on real time (a ten-second hook, a twenty-second reconnection) on a busy runner, in pull requests that
    // had not touched them. A test that needs the second try is named in the run's summary. Not so on a person's
    // machine, where a failure should be seen at once.
    retry: process.env.CI ? 1 : 0,
    exclude: [...configDefaults.exclude, ".worktrees/**", ".delta/**", ".claude/**"],
    setupFiles: ["packages/locale/test/hans-setup.ts"],
  },
});
