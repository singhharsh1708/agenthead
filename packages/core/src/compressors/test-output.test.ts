import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { foldTestOutput, isTestOutput } from "./test-output.js";

function fixture(name: string): string {
  return readFileSync(new URL(`fixtures/${name}.txt`, import.meta.url), "utf8");
}

describe("test output", () => {
  it("folds passing Vitest cases and keeps the complete failure and summary", () => {
    const text = fixture("vitest");
    const view = foldTestOutput(text);
    expect(isTestOutput(text)).toBe(true);
    expect(view.length).toBeLessThan(text.length);
    expect(view).toContain("[6 passing lines]");
    expect(view).toContain("[2 passing lines]");
    expect(view).not.toContain("skips a closed depot");
    expect(view).toContain("× src/labels.test.ts");
    expect(view).toContain("→ expected 'Muller' to be 'Müller'");
    expect(view.endsWith(text.slice(text.indexOf("⎯")))).toBe(true);
  });

  it("keeps the failing pytest node, traceback, captured output and totals", () => {
    const text = fixture("pytest");
    const view = foldTestOutput(text);
    expect(isTestOutput(text)).toBe(true);
    expect(view.length).toBeLessThan(text.length);
    expect(view).toContain("[9 passing lines]");
    expect(view).toContain("[14 passing lines]");
    expect(view).toContain("test_preserves_postal_code_zeroes FAILED");
    expect(view).not.toContain("test_accepts_return_to_sender");
    expect(view.endsWith(text.slice(text.indexOf("=== FAILURES")))).toBe(true);
  });

  it("matches colored Jest status while preserving assertion text and CRLF", () => {
    const failures = [
      " FAIL  test/tracking.test.ts",
      "  ● tracking › prints a checklist",
      "",
      "    Expected:",
      "    ✓ parcel is ready to ship",
      "    Received:",
      "    waiting for clearance",
      "",
      "Test Suites: 1 failed, 2 passed, 3 total",
      "Tests:       1 failed, 16 passed, 17 total",
    ].join("\r\n");
    const text =
      "\x1b[32m PASS \x1b[0m test/carrier.test.ts\r\n" +
      " PASS  test/manifest.test.ts\r\n" +
      failures;
    expect(isTestOutput(text)).toBe(true);
    expect(foldTestOutput(text)).toBe("[2 passing lines]\r\n" + failures);
  });

  it("keeps mixed pytest progress and Vitest files with skipped cases", () => {
    const mixed = "tests/test_routes.py ....sF.      [ 70%]\n";
    const skipped = " ✓ src/legacy.test.ts (7 tests | 2 skipped) 18ms\n";
    expect(
      foldTestOutput("tests/test_cache.py .....    [ 40%]\n" + mixed + skipped),
    ).toBe("[1 passing line]\n" + mixed + skipped);
  });

  it.each(["", "✓ ok", "FAIL test/labels.ts\r\nAssertionError: missing label"])(
    "keeps the original when it cannot shorten %j",
    (text) => {
      expect(foldTestOutput(text)).toBe(text);
    },
  );
});
