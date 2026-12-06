import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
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
      const binary = join(cwd, "fake-cli");
      await writeFile(
        binary,
        `#!${process.execPath}\nprocess.stdin.resume(); process.stdin.on('end', () => { process.${Adapter === CodexAgentAdapter ? "stderr" : "stdout"}.write(${JSON.stringify(diagnostic)}); process.exit(1); });`,
      );
      await chmod(binary, 0o755);
      const result = await new Adapter({
        binary,
        env: { PATH: process.env.PATH },
      }).run({ cwd, prompt: "task" });
      expect(result.exitCode).toBe(1);
      expect(quotaFailure(result)).toBe(expected);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  },
);
it("uses explicit HTTP-style exit codes and leaves ordinary errors, successes and timeouts alone", () => {
  const base = {
    exitCode: 1,
    timedOut: false,
    stdoutTail: "",
    stderrTail: "compile failed",
    finalMessage: "",
  };
  expect(quotaFailure(base)).toBeUndefined();
  expect(quotaFailure({ ...base, exitCode: 429 })).toBe("rate-limit");
  expect(quotaFailure({ ...base, exitCode: 402 })).toBe("quota");
  expect(
    quotaFailure({ ...base, exitCode: 0, stderrTail: "rate limit" }),
  ).toBeUndefined();
  expect(
    quotaFailure({ ...base, timedOut: true, stderrTail: "quota exceeded" }),
  ).toBeUndefined();
});
