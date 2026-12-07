import eslint from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/dist/",
      "coverage/",
      "_site/",
      "packages/graph/test-fixtures/repo/",
      // The SWE-bench helper's Python environment and caches.
      "packages/bench/swebench/.venv/",
      // Benchmark repositories, with deliberate bugs, and their reference fixes.
      "packages/bench/tasks/coding/*/fixture/",
      "packages/bench/tasks/coding/*/solution/",
    ],
  },
  eslint.configs.recommended,
  tseslint.configs.recommended,
);
