import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { foldDiff, isDiff } from "./diffs.js";

const patch = readFileSync(
  new URL("./fixtures/large-diff.txt", import.meta.url),
  "utf8",
);
const headers = /^(?:diff --git |--- |\+\+\+ |@@ ).*$/gm;

describe("diff compression", () => {
  it("keeps every file and hunk, the edits and their neighboring context", () => {
    const view = foldDiff(patch);
    expect(isDiff(patch)).toBe(true);
    expect(view.length).toBeLessThan(patch.length);
    expect(view.match(headers)).toEqual(patch.match(headers));
    expect(view).toContain(
      " connect_timeout_ms = 1000\n-request_timeout_ms = 3000\n+request_timeout_ms = 5000\n shutdown_timeout_ms = 60000",
    );
    expect(view).toContain("-max_attempts = 3\n+max_attempts = 5");
    expect(view).toContain("context lines omitted]");
    expect(view).toContain("-code,reason\n");
    expect(view).toContain("+504,Gateway Timeout,true\n");
    expect(view).toContain("[… 21 deleted lines omitted]");
    expect(view).toContain("[… 21 added lines omitted]");
  });

  it("preserves plain unified diff headers, original line endings and EOF", () => {
    const plain = patch
      .replace(/^diff --git .*\n/gm, "")
      .trimEnd()
      .replaceAll("\n", "\r\n");
    const view = foldDiff(plain);
    expect(isDiff(plain)).toBe(true);
    expect(view.match(headers)).toEqual(plain.match(headers));
    expect(view).toContain("lines omitted]\r\n");
    expect(view.replaceAll("\r\n", "")).not.toContain("\n");
    expect(view.endsWith("+504,Gateway Timeout,true")).toBe(true);
  });

  it("preserves small patches and leaves text outside hunks intact", () => {
    const small = "--- a/NOTICE\r\n+++ b/NOTICE\r\n@@ -1 +1 @@\r\n-old\r\n+new";
    expect(foldDiff(small)).toBe(small);
    const diagnostics = "+ detail after the patch\n".repeat(60);
    expect(foldDiff(small + "\n" + diagnostics)).toBe(
      small + "\n" + diagnostics,
    );
    expect(isDiff(diagnostics)).toBe(false);
    expect(foldDiff(diagnostics)).toBe(diagnostics);
  });
});
