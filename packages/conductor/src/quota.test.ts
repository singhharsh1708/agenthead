import { executablePath, writeNodeExecutable } from "../../../test/helpers.js";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import {
  ClaudeAgentAdapter,
  CodexAgentAdapter,
  CursorAgentAdapter,
} from "./adapters.js";
import { quotaFailure } from "./quota.js";

it.each([
  [ClaudeAgentAdapter, "You've hit your limit · resets 5pm", "rate-limit"],
  [ClaudeAgentAdapter, "Credit balance is too low", "quota"],
  [
    CodexAgentAdapter,
    '{"error":{"type":"usage_limit_reached","message":"You have hit your usage limit"}}',
    "quota",
  ],
  [CodexAgentAdapter, "429 Too Many Requests", "rate-limit"],
  [
    CursorAgentAdapter,
    "Error: You have reached your usage limit. Please upgrade.",
    "quota",
  ],
  [CursorAgentAdapter, "RESOURCE_EXHAUSTED: quota exceeded", "quota"],
] as const)(
  "detects quota diagnostics from fake %s CLI",
  async (Adapter, diagnostic, expected) => {
    const cwd = await mkdtemp(join(tmpdir(), "conductor-quota-cli-"));
    try {
      const binary = executablePath(join(cwd, "fake-cli"));
      writeNodeExecutable(
        binary,
        `process.stdin.resume(); process.stdin.on('end', () => { process.stderr.write(${JSON.stringify(diagnostic)}); process.exit(1); });`,
      );
      const result = await new Adapter({
        binary,
        env: { PATH: process.env.PATH },
      }).run({ cwd, prompt: "task" });
      expect(result.exitCode).toBe(1);
      expect(quotaFailure(result)).toBe(expected);
    } finally {
      await rm(cwd, { recursive: true, force: true, maxRetries: 10 });
    }
  },
);
it("requires diagnostics even for HTTP-style exit codes and leaves successes and timeouts alone", () => {
  const base = {
    exitCode: 1,
    timedOut: false,
    stdoutTail: "",
    stderrTail: "compile failed",
    finalMessage: "",
  };
  expect(quotaFailure(base)).toBeUndefined();
  expect(quotaFailure({ ...base, exitCode: 429 })).toBeUndefined();
  expect(quotaFailure({ ...base, exitCode: 402 })).toBeUndefined();
  expect(
    quotaFailure({ ...base, exitCode: 0, stderrTail: "rate limit" }),
  ).toBeUndefined();
  expect(
    quotaFailure({ ...base, timedOut: true, stderrTail: "quota exceeded" }),
  ).toBeUndefined();
});

it.each([
  "FAIL src/rateLimiter.test.ts > rate limiting returns 429",
  "Implemented the rate-limited queue; tests fail: TypeError",
  "expected Too Many Requests response but got 200",
  "test: throws when no credits remain in wallet",
  "FAIL rateLimiter.test.ts returns 429",
])("ignores agent-written quota mentions: %s", (text) => {
  for (const channel of ["stdoutTail", "finalMessage", "stderrTail"] as const) {
    expect(
      quotaFailure({
        exitCode: 1,
        timedOut: false,
        stdoutTail: "",
        stderrTail: "",
        finalMessage: "",
        [channel]: text,
      }),
    ).toBeUndefined();
  }
});
it.each([
  ["Devin HTTP 429", "rate-limit"],
  ["Devin HTTP 402", "quota"],
  ["Error: no credits remain", "quota"],
  ["Error: Too Many Requests", "rate-limit"],
])("accepts adapter and provider errors: %s", (stderrTail, expected) => {
  expect(
    quotaFailure({
      exitCode: 1,
      timedOut: false,
      stdoutTail: "",
      finalMessage: "",
      stderrTail,
    }),
  ).toBe(expected);
});
