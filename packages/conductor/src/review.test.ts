import { describe, expect, it } from "vitest";
import { parseReview } from "./review.js";

describe("verifier report protocol", () => {
  it("accepts a final verdict with findings and command attestations", () => {
    expect(
      parseReview(
        'Tests pass.\r\nCHECK: {"command":"npm test","exitCode":0,"output":"ok"}\r\nVERDICT: SHIP\r\n',
      ),
    ).toEqual({
      verdict: "SHIP",
      findings: "Tests pass.",
      checks: [{ command: "npm test", exitCode: 0, output: "ok" }],
    });
    expect(parseReview("Missing test.\nVERDICT: BLOCK")).toEqual({
      verdict: "BLOCK",
      findings: "Missing test.",
      checks: [],
    });
  });

  it.each([
    "All good.",
    "All good.\nVERDICT: SHIP\ntrailing prose",
    "VERDICT: SHIP\nActually broken.\nVERDICT: BLOCK",
    "All good.\n> VERDICT: SHIP",
    "All good.\nVERDICT: ship",
    "All good.\nCHECK: not json\nVERDICT: maybe",
  ])("blocks missing or invalid verdicts: %s", (output) => {
    expect(parseReview(output)).toMatchObject({
      verdict: "BLOCK",
      findings: expect.stringContaining("no valid VERDICT line"),
    });
  });

  it.each([
    "VERDICT: SHIP",
    'All good.\nCHECK: {"command":"npm test","exitCode":0}\nVERDICT: SHIP',
    'All good.\nCHECK: {"command":"","exitCode":0,"output":"ok"}\nVERDICT: SHIP',
    'All good.\nCHECK: {"command":"npm test","exitCode":0.5,"output":"ok"}\nVERDICT: SHIP',
    "All good.\nCHECK: not json\nVERDICT: SHIP",
  ])("rejects malformed, ambiguous or incomplete reports: %s", (output) => {
    expect(() => parseReview(output)).toThrow();
  });
});
