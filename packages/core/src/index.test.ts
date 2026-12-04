import { describe, expect, it } from "vitest";
import { packageName } from "./index.js";

describe("@cortex/core", () => {
  it("exports its package name", () => {
    expect(packageName).toBe("@cortex/core");
  });
});
