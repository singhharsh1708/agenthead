import { describe, expect, it } from "vitest";
import { packageName } from "./index.js";

describe("@atelyohq/cortex-mcp", () => {
  it("exports its package name", () => {
    expect(packageName).toBe("@atelyohq/cortex-mcp");
  });
});
