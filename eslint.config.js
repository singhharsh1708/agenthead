import eslint from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["**/dist/", "coverage/", "packages/graph/test-fixtures/repo/"] },
  eslint.configs.recommended,
  tseslint.configs.recommended,
);
