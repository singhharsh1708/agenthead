import { describe, expect, it } from "vitest";
import { packageName } from "./index.js";

describe("@agenthead/mcp", () => {
  it("exports its package name", () => {
    expect(packageName).toBe("@agenthead/mcp");
  });
});
