import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    setupFiles: ["./test/setup.ts"],
    // The benchmark's task repositories carry their own tests; they are data here.
    exclude: [...configDefaults.exclude, "packages/bench/tasks/**"],
    // Shared CI runners are slower than a laptop for the subprocess-heavy suites.
    testTimeout: process.env.CI ? 30_000 : 5_000,
  },
});
