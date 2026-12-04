import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { foldLogs, isLog } from "./logs.js";

describe("log and stack trace folding", () => {
  it.each([
    [
      "npm-install.log.txt",
      [
        "2026-02-06T09:13:05.001Z Run npm ci",
        "fatal error: catalog_types.h: No such file or directory",
        '#include "catalog_types.h"',
        "Process completed with exit code 1.",
      ],
    ],
    [
      "node-stack.txt",
      [
        "RangeError: Maximum call stack size exceeded",
        "at visitChildren (/workspace/src/walker.ts:74:21)",
        "at visitNode (/workspace/src/walker.ts:42:10)",
        "[2-line block ×4]",
        "at loadManifest (/workspace/src/manifest.ts:29:5)",
      ],
    ],
    [
      "python-stack.txt",
      [
        "Traceback (most recent call last):",
        'File "/srv/jobs/import_catalog.py", line 39, in resolve_category',
        "return resolve_category(parent)",
        "^^^^^^^^^^^^^^^^^^^^^^^^",
        "[3-line block ×3]",
        "[Previous line repeated 992 more times]",
        "RecursionError: maximum recursion depth exceeded",
      ],
    ],
  ] as const)("shortens %s and preserves its diagnostics", (file, retained) => {
    const text = readFileSync(
      new URL(`./fixtures/${file}`, import.meta.url),
      "utf8",
    );
    expect(isLog(text)).toBe(true);
    const view = foldLogs(text);
    expect(view.length).toBeLessThan(text.length);
    for (const detail of retained) expect(view).toContain(detail);
  });

  it("counts the same message at different times and preserves a new date", () => {
    const text = [
      "[2026-02-02 23:59:57] INFO waiting for builder",
      "[2026-02-02 23:59:58] INFO waiting for builder",
      "[2026-02-02 23:59:59] INFO retrying",
      "[2026-02-02 23:59:59] WARN queue is full",
      "[2026-02-03 00:00:00] ERROR timed out",
    ].join("\r\n");
    expect(foldLogs(text)).toBe(
      [
        "[2026-02-02 23:59:57] INFO waiting for builder [×2]",
        "[23:59:59] INFO retrying",
        "  WARN queue is full",
        "[2026-02-03 00:00:00] ERROR timed out",
      ].join("\r\n"),
    );
  });

  it("recognizes repeated native Node frames", () => {
    const frame = "    at JSON.stringify (<anonymous>)";
    const text = `TypeError: Circular structure\n${frame}\n${frame}\n`;
    expect(isLog(text)).toBe(true);
    expect(foldLogs(text)).toBe(
      `TypeError: Circular structure\n${frame} [×2]\n`,
    );
  });

  it.each([
    "2026-02-06T09:13:06Z ERROR database unavailable\r\n",
    "TypeError: Bad argument\n    at check (/workspace/cli.js:72:11)",
    "A document with a clock reading of 12:28:00.",
  ])("preserves isolated timestamps, frames and ordinary text", (text) => {
    expect(foldLogs(text)).toBe(text);
  });
});
