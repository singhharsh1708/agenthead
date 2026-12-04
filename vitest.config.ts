import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // The benchmark's task repositories carry their own tests; they are data here.
    exclude: [...configDefaults.exclude, "packages/bench/tasks/**"],
  },
});
