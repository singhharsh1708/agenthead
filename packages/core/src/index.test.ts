import { describe, expect, it } from "vitest";
import { packageName } from "./index.js";

describe("@singhharsh1708/cortex-core", () => {
  it("exports its package name", () => {
    expect(packageName).toBe("@singhharsh1708/cortex-core");
  });
});
