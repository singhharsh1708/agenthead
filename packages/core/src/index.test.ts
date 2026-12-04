import { describe, expect, it } from "vitest";
import { packageName } from "./index.js";

describe("@atelyohq/cortex-core", () => {
  it("exports its package name", () => {
    expect(packageName).toBe("@atelyohq/cortex-core");
  });
});
