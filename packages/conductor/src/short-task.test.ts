import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { RoutingRole } from "@agenthead/core";
import type { AgentAdapter, RunOptions } from "./adapters.js";
import { runTask, SHORT_TASK_DIFF_BYTES } from "./run.js";

const FULL = "Fix value\n<full pack text FULL-PACK-MARKER>";
const SHORT = "Fix value\n<short pack summary SHORT-MARKER>";
const usage = {
  inputTokens: 7,
  outputTokens: 3,
  cachedTokens: 2,
  cacheWriteTokens: 1,
};

let cwd: string;
beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), "conductor-short-"));
  await writeFile(join(cwd, "value.txt"), "broken\n");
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
  await rm(cwd, { recursive: true, force: true, maxRetries: 10 });
});

const route = () =>
  (["plan", "implement", "verify"] as RoutingRole[]).map((role) => ({
    role,
    agent: "fake",
    model: "same-model",
    effort: "high" as const,
    reason: "test",
    fallbacks: [],
  }));

/** Implements by writing value.txt; the first review BLOCKs when blockOnce is set. */
function fake({ blockOnce = false, bigFile = false, hugeFile = false } = {}) {
  const calls: RunOptions[] = [];
  let reviews = 0;
  const adapter: AgentAdapter = {
    name: "fake",
    async run(options) {
      calls.push(options);
      let finalMessage = "Plan: fix the value.";
      if (/^(Implement|Fix the review)/.test(options.prompt)) {
        await writeFile(
          join(options.cwd, "value.txt"),
          hugeFile
            ? `${"y".repeat(159)}\n`.repeat(60_000)
            : bigFile
              ? "x".repeat(40_000)
              : "fixed\n",
        );
        finalMessage = "Implemented.";
      } else if (options.prompt.startsWith("Independently")) {
        const block = blockOnce && reviews++ === 0;
        finalMessage = `Inspected.\nCHECK: {"command":"check","exitCode":${block ? 1 : 0},"output":"r"}\nVERDICT: ${block ? "BLOCK" : "SHIP"}`;
      }
      return {
        exitCode: 0,
        usage,
        changedFiles: [],
        timedOut: false,
        stdoutTail: "",
        stderrTail: "",
        finalMessage,
      };
    },
  };
  return { adapter, calls };
}
const deps = (adapter: AgentAdapter) => ({
  adapters: [adapter],
  routeTask: route,
  routingConfig: {},
  verificationMode: "self" as const,
});
const kind = (prompt: string) =>
  prompt.startsWith("Plan")
    ? "plan"
    : prompt.startsWith("Implement")
      ? "implement"
      : prompt.startsWith("Fix")
        ? "fix"
        : "verify";

it("sends the full task to every call when no short task is given, as before", async () => {
  const { adapter, calls } = fake({ blockOnce: true });
  const summary = await runTask({ task: FULL, cwd }, deps(adapter));
  expect(summary.status).toBe("ship");
  expect(calls.map((call) => kind(call.prompt))).toEqual([
    "plan",
    "implement",
    "verify",
    "fix",
    "verify",
  ]);
  for (const call of calls) {
    expect(call.prompt).toContain("FULL-PACK-MARKER");
    expect(call.prompt).not.toContain("Changes so far");
  }
  expect(summary.attempts.every((a) => a.fullTask === undefined)).toBe(true);
});

it("gives only the listed calls the full task; the verifier and fix rounds get the short task and the change", async () => {
  const { adapter, calls } = fake({ blockOnce: true });
  const summary = await runTask(
    {
      task: FULL,
      shortTask: SHORT,
      fullTaskCalls: ["plan", "implement"],
      cwd,
    },
    deps(adapter),
  );
  expect(summary.status).toBe("ship");
  const byKind = calls.map((call) => [kind(call.prompt), call.prompt] as const);
  expect(byKind.map(([name]) => name)).toEqual([
    "plan",
    "implement",
    "verify",
    "fix",
    "verify",
  ]);
  for (const [name, prompt] of byKind) {
    if (name === "plan" || name === "implement") {
      expect(prompt).toContain("FULL-PACK-MARKER");
      expect(prompt).not.toContain("SHORT-MARKER");
    } else {
      expect(prompt).not.toContain("FULL-PACK-MARKER");
      expect(prompt).toContain("SHORT-MARKER");
      // The plan travels on, and the change so far replaces re-reading the pack.
      expect(prompt).toContain("Plan:\nPlan: fix the value.");
      expect(prompt).toContain("Changes so far");
      expect(prompt).toContain("+fixed");
    }
  }
  // The fix round also gets the verifier's feedback.
  expect(byKind[3]![1]).toContain("Verifier findings:");
  expect(summary.attempts.map((a) => a.fullTask)).toEqual([
    true,
    true,
    false,
    false,
    false,
  ]);
});

it("sends the full task to every call when every call is listed", async () => {
  const { adapter, calls } = fake({ blockOnce: true });
  const summary = await runTask(
    {
      task: FULL,
      shortTask: SHORT,
      fullTaskCalls: ["plan", "implement", "fix", "verify"],
      cwd,
    },
    deps(adapter),
  );
  expect(calls.every((call) => call.prompt.includes("FULL-PACK-MARKER"))).toBe(
    true,
  );
  expect(calls.some((call) => call.prompt.includes("SHORT-MARKER"))).toBe(
    false,
  );
  expect(summary.attempts.every((a) => a.fullTask === true)).toBe(true);
});

it("can give fix rounds the full task and the verifier the short one", async () => {
  const { adapter, calls } = fake({ blockOnce: true });
  await runTask(
    {
      task: FULL,
      shortTask: SHORT,
      fullTaskCalls: ["plan", "implement", "fix"],
      cwd,
    },
    deps(adapter),
  );
  expect(
    calls.map((call) => [
      kind(call.prompt),
      call.prompt.includes("SHORT-MARKER"),
    ]),
  ).toEqual([
    ["plan", false],
    ["implement", false],
    ["verify", true],
    ["fix", false],
    ["verify", true],
  ]);
});

it("cuts a large change at the cap", async () => {
  const { adapter, calls } = fake({ bigFile: true });
  await runTask(
    { task: FULL, shortTask: SHORT, fullTaskCalls: ["plan", "implement"], cwd },
    deps(adapter),
  );
  const verify = calls.find((call) => kind(call.prompt) === "verify")!.prompt;
  expect(verify).toContain("cut at 16 KiB");
  expect(Buffer.byteLength(verify)).toBeLessThan(SHORT_TASK_DIFF_BYTES + 6_000);
});

it("says so when the change is too large to read, instead of leaving the section empty", async () => {
  const { adapter, calls } = fake({ hugeFile: true });
  const summary = await runTask(
    { task: FULL, shortTask: SHORT, fullTaskCalls: ["plan", "implement"], cwd },
    deps(adapter),
  );
  expect(summary.status, summary.reason).toBe("ship");
  const verify = calls.find((call) => kind(call.prompt) === "verify")!.prompt;
  expect(verify).toContain("too large to show here");
  expect(verify).toContain("run git diff yourself");
  expect(verify).not.toContain("Changes so far (git diff");
  expect(Buffer.byteLength(verify)).toBeLessThan(10_000);
}, 60_000);

it("rejects an unknown call name", async () => {
  const { adapter } = fake();
  await expect(
    runTask(
      { task: FULL, shortTask: SHORT, fullTaskCalls: ["review" as never], cwd },
      deps(adapter),
    ),
  ).rejects.toThrow("fullTaskCalls");
});
