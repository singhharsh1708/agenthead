import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    setupFiles: ["./test/setup.ts"],
    // The benchmark's task repositories carry their own tests; they are data here.
    exclude: [...configDefaults.exclude, "packages/bench/tasks/**"],
    // Subprocess-heavy suites need room on constrained local and shared CI runners.
    testTimeout: process.env.CI ? 30_000 : 15_000,
  },
});
