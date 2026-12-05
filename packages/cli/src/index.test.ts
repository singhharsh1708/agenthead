import { describe, expect, it } from "vitest";
import { packageName } from "./index.js";

describe("@agenthead/cli", () => {
  it("exports its package name", () => {
    expect(packageName).toBe("@agenthead/cli");
  });
});
