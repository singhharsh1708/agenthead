import { describe, expect, it } from "vitest";
import { packageName } from "./index.js";

describe("@agenthead/core", () => {
  it("exports its package name", () => {
    expect(packageName).toBe("@agenthead/core");
  });
});
