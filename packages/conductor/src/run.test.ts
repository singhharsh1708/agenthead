import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { RoutingRole } from "@atelyohq/cortex-core";
import type { AgentAdapter, RunOptions } from "./adapters.js";
import { runTask } from "./run.js";

let cwd: string;
beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), "conductor-control-"));
  await writeFile(join(cwd, "value.txt"), "broken");
  execFileSync("git", ["init", "--quiet"], { cwd });
  execFileSync("git", ["add", "."], { cwd });
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@localhost",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "--quiet",
      "-m",
      "fixture",
    ],
    { cwd },
  );
});
afterEach(async () => {
  await rm(cwd, { recursive: true, force: true });
});

const route = () =>
  (["plan", "implement", "verify"] as RoutingRole[]).map((role) => ({
    role,
    agent: "fake",
    model: "same-model",
    effort: "high" as const,
    reason: "benchmark control",
    fallbacks: [],
  }));
const usage = {
  inputTokens: 7,
  outputTokens: 3,
  cachedTokens: 2,
  cacheWriteTokens: 1,
  reasoningTokens: 1,
};
function fake(invalidUsage = false) {
  const calls: RunOptions[] = [];
  const adapter: AgentAdapter = {
    name: "fake",
    async run(options) {
      calls.push(options);
      const role = options.prompt.startsWith("Plan")
        ? "plan"
        : options.prompt.startsWith("Implement")
          ? "implement"
          : "verify";
      if (role !== "plan")
        await writeFile(
          join(options.cwd, "value.txt"),
          role === "implement" ? "fixed" : "review-only",
        );
      return {
        exitCode: 0,
        usage: invalidUsage ? { ...usage, cachedTokens: 100 } : usage,
        changedFiles: [],
        timedOut: false,
        stdoutTail: "",
        stderrTail: "",
        finalMessage:
          role === "verify"
            ? 'Inspected value.\nCHECK: {"command":"local check","exitCode":0,"output":"fake pass"}\nVERDICT: SHIP'
            : "Fix the value.",
      };
    },
  };
  return { adapter, calls };
}

it("refuses self-verification by default even with a caller-supplied route", async () => {
  const { adapter, calls } = fake();
  const summary = await runTask(
    { task: "Fix value", cwd },
    { adapters: [adapter], routeTask: route, routingConfig: {} },
  );
  expect(summary.status).toBe("failed");
  expect(calls).toHaveLength(0);
});

it("explicit self-verification still makes a separate disposable call and records usage/verdicts", async () => {
  const { adapter, calls } = fake();
  const summary = await runTask(
    { task: "Fix value", cwd },
    {
      adapters: [adapter],
      routeTask: route,
      routingConfig: {},
      verificationMode: "self",
    },
  );
  expect(summary).toMatchObject({
    status: "ship",
    tokensUsed: 30,
    fixRounds: 0,
    estimatedUsage: false,
  });
  expect(summary.reason).toContain("Self-verifier");
  expect(summary.attempts.map((call) => call.usage)).toEqual([
    usage,
    usage,
    usage,
  ]);
  expect(summary.attempts[2]!.verdict).toBe("SHIP");
  expect(calls).toHaveLength(3);
  expect(calls[2]!.cwd).not.toBe(calls[1]!.cwd);
  expect(await readFile(join(cwd, "value.txt"), "utf8")).toBe("fixed");
});

it("labels malformed usage as estimated with separately priced input and output counts", async () => {
  const { adapter } = fake(true);
  const summary = await runTask(
    { task: "Fix value", cwd },
    {
      adapters: [adapter],
      routeTask: route,
      routingConfig: {},
      verificationMode: "self",
    },
  );
  expect(summary.status).toBe("ship");
  expect(summary.estimatedUsage).toBe(true);
  for (const call of summary.attempts) {
    expect(call.estimated).toBe(true);
    expect(call.usage.cachedTokens).toBe(0);
    expect(call.tokens).toBe(call.usage.inputTokens + call.usage.outputTokens);
    expect(call.usage.inputTokens).toBeGreaterThan(0);
    expect(call.usage.outputTokens).toBeGreaterThan(0);
  }
});
