import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RoutingRole } from "@agenthead/core";
import type { AgentAdapter, RunOptions, RunResult } from "./adapters.js";
import { runTask, type RunTaskOptions } from "./run.js";

const FULL = "Fix value\nFULL-PACK-MARKER";
const SHORT = "Fix value\nSHORT-MARKER";
const usage = {
  inputTokens: 7,
  outputTokens: 3,
  cachedTokens: 2,
  cacheWriteTokens: 1,
};

let cwd: string;
beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), "conductor-cache-"));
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

/** The call a prompt belongs to, whichever order it is in. */
const kind = (prompt: string) =>
  /^Plan this task/m.test(prompt)
    ? "plan"
    : /^Independently review/m.test(prompt)
      ? "verify"
      : /^Fix the (review findings|problem)/m.test(prompt)
        ? "fix"
        : "implement";

interface FakeOptions {
  /** Report sessions, and resume them. */
  resumable?: boolean;
  /** Fail a resumed call, as a lost session does. */
  failResume?: boolean;
  /** Pretend the CLI answered with another session. */
  fork?: boolean;
  name?: string;
  /** Reviews that BLOCK before the first SHIP. */
  blocks?: number;
  /** A resumed call writes its change and then runs out of time. */
  timeoutResume?: boolean;
  /** Every implement call fails. */
  failImplement?: boolean;
}

/** Plans, implements by writing value.txt, and BLOCKs the first review. */
function fake({
  resumable = false,
  failResume = false,
  fork = false,
  name = "fake",
  blocks = 1,
  timeoutResume = false,
  failImplement = false,
}: FakeOptions = {}) {
  const calls: RunOptions[] = [];
  let reviews = 0;
  let sessionNo = 0;
  const adapter: AgentAdapter = {
    name,
    ...(resumable ? { resumable: true } : {}),
    async run(options) {
      calls.push(options);
      const what = kind(options.prompt);
      const base = {
        exitCode: 0,
        usage,
        changedFiles: [],
        timedOut: false,
        stdoutTail: "",
        stderrTail: "",
      };
      if (options.resume && failResume)
        return {
          ...base,
          exitCode: 1,
          finalMessage: "",
          stderrTail: "no session",
        };
      let finalMessage = "Plan: fix the value.";
      let extra: Partial<RunResult> = {};
      if ((what === "implement" || what === "fix") && failImplement)
        return { ...base, exitCode: 1, finalMessage: "", stderrTail: "down" };
      if (what === "implement" || what === "fix") {
        await writeFile(
          join(options.cwd, "value.txt"),
          `fixed ${calls.length}\n`,
        );
        finalMessage = "Implemented.";
        if (options.resume && timeoutResume)
          return { ...base, exitCode: null, timedOut: true, finalMessage: "" };
        if (resumable && options.keepSession)
          extra = {
            session: {
              id: `session-${++sessionNo}`,
              usage: { ...usage, inputTokens: 100 * sessionNo },
              costUsd: sessionNo,
            },
            ...(options.resume
              ? { resumed: !fork, usageDifferenced: true as const }
              : {}),
          };
      } else if (what === "verify") {
        const block = reviews++ < blocks;
        finalMessage = `Inspected.\nCHECK: {"command":"check","exitCode":${block ? 1 : 0},"output":"r"}\nVERDICT: ${block ? "BLOCK" : "SHIP"}`;
      }
      return { ...base, finalMessage, ...extra };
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
const run = (adapter: AgentAdapter, options: Partial<RunTaskOptions> = {}) =>
  runTask({ task: FULL, cwd, ...options }, deps(adapter));

const commonPrefix = (a: string, b: string) => {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i;
};

describe("prefix-stable prompts", () => {
  it("leaves the order as it was by default: the instruction leads", async () => {
    const { adapter, calls } = fake();
    await run(adapter);
    expect(calls.map((call) => call.prompt.split("\n")[0])).toEqual([
      expect.stringMatching(/^Plan this task/),
      expect.stringMatching(/^Implement the task/),
      expect.stringMatching(/^Independently review/),
      expect.stringMatching(/^Fix the review findings/),
      expect.stringMatching(/^Independently review/),
    ]);
  });

  it("leads every call with the task and its pack, then the plan, and puts the instruction after", async () => {
    const { adapter, calls } = fake();
    const summary = await run(adapter, { promptOrder: "stable" });
    expect(summary.status).toBe("ship");
    expect(calls.map((call) => kind(call.prompt))).toEqual([
      "plan",
      "implement",
      "verify",
      "fix",
      "verify",
    ]);
    const head = `Task:\n${FULL}\n\n`;
    for (const call of calls) expect(call.prompt.startsWith(head)).toBe(true);
    // Plan and implement share the task and pack bytes the second call can read from cache.
    const [plan, implement, verify1, fix, verify2] = calls.map(
      (call) => call.prompt,
    );
    expect(commonPrefix(plan!, implement!)).toBeGreaterThanOrEqual(head.length);
    // Implement, review and fix share the task and the plan too.
    const shared = `${head}Plan:\nPlan: fix the value.`;
    for (const prompt of [implement!, verify1!, fix!, verify2!])
      expect(prompt.startsWith(shared)).toBe(true);
  });

  it("puts the diff, the feedback and the report after the instruction", async () => {
    const { adapter, calls } = fake();
    await run(adapter, {
      promptOrder: "stable",
      shortTask: SHORT,
      fullTaskCalls: ["plan", "implement"],
    });
    const [, , verify1, fix, verify2] = calls.map((call) => call.prompt);
    for (const verify of [verify1!, verify2!]) {
      const at = (text: string) => verify.indexOf(text);
      expect(at("Independently review")).toBeGreaterThan(at("Plan:\n"));
      expect(at("Implementer:")).toBeGreaterThan(at("Independently review"));
      expect(at("Changed files:")).toBeGreaterThan(at("Implementer:"));
      expect(at("BEGIN IMPLEMENTATION REPORT")).toBeGreaterThan(
        at("Changed files:"),
      );
      // The short task, not the pack, in the lean calls, and the diff after the instruction.
      expect(verify).toContain("SHORT-MARKER");
    }
    expect(fix!.indexOf("Fix the review findings")).toBeGreaterThan(
      fix!.indexOf("Plan:\n"),
    );
    expect(fix!.indexOf("Changes so far")).toBeGreaterThan(
      fix!.indexOf("Fix the review findings"),
    );
    expect(fix!.indexOf("Verifier findings:")).toBeGreaterThan(
      fix!.indexOf("Changes so far"),
    );
  });

  it("repeats the same bytes up to the volatile part in a second review, and in a second attempt", async () => {
    const volatileAt = (prompt: string) => prompt.indexOf("\n\nImplementer:");
    const first = fake();
    await run(first.adapter, { promptOrder: "stable" });
    const [, , verify1, , verify2] = first.calls.map((call) => call.prompt);
    // Both reviews of one attempt are the same up to what the implementer just did.
    expect(volatileAt(verify1!)).toBeGreaterThan(0);
    expect(verify2!.slice(0, volatileAt(verify1!))).toBe(
      verify1!.slice(0, volatileAt(verify1!)),
    );
    // A second attempt generates its own task id and report nonces. None is in the prefix.
    const second = fake();
    await run(second.adapter, { promptOrder: "stable" });
    const again = second.calls.map((call) => call.prompt);
    expect(again[2]!.slice(0, volatileAt(again[2]!))).toBe(
      verify1!.slice(0, volatileAt(verify1!)),
    );
    // The nonce is only in the report, after the prefix.
    expect(verify1!.indexOf("BEGIN IMPLEMENTATION REPORT")).toBeGreaterThan(
      volatileAt(verify1!),
    );
  });

  it("rejects an unknown order", async () => {
    const { adapter } = fake();
    await expect(
      run(adapter, { promptOrder: "random" as "stable" }),
    ).rejects.toThrow("promptOrder");
  });
});

describe("implementer session reuse", () => {
  it("is off by default: no session is kept or resumed", async () => {
    const { adapter, calls } = fake({ resumable: true });
    const summary = await run(adapter);
    expect(calls.every((call) => !call.keepSession && !call.resume)).toBe(true);
    expect(summary.attempts.every((a) => a.session === undefined)).toBe(true);
  });

  it("resumes the implementer for the fix round with only the feedback, and no other call", async () => {
    const { adapter, calls } = fake({ resumable: true });
    const summary = await run(adapter, {
      promptOrder: "stable",
      sessionReuse: "implement",
    });
    expect(summary.status).toBe("ship");
    const roles = calls.map((call) => kind(call.prompt));
    expect(roles).toEqual(["plan", "implement", "verify", "fix", "verify"]);
    // Planner and verifiers never keep or inherit a session.
    for (const [i, call] of calls.entries())
      if (roles[i] === "plan" || roles[i] === "verify") {
        expect(call.keepSession).toBeUndefined();
        expect(call.resume).toBeUndefined();
      }
    // The implement call keeps its session. The fix call resumes it by its id.
    expect(calls[1]!.keepSession).toBe(true);
    expect(calls[1]!.resume).toBeUndefined();
    expect(calls[3]!.resume).toMatchObject({ id: "session-1" });
    // The resumed prompt carries the findings and the changed files, not the task or the plan.
    const resumed = calls[3]!.prompt;
    expect(resumed).toContain("Verifier findings:");
    expect(resumed).toContain("Changed files: value.txt");
    expect(resumed).toContain("The worktree is as you left it");
    expect(resumed).not.toContain("FULL-PACK-MARKER");
    expect(resumed).not.toContain("Plan: fix the value.");
    const firstFingerprint = summary.attempts[1]!.promptFingerprint!;
    expect(firstFingerprint.segments.map((segment) => segment.name)).toEqual([
      "cwd",
      "task",
      "plan",
      "shared",
      "instruction",
      "tail",
    ]);
    expect(calls[3]!.resume?.promptFingerprint).toEqual(firstFingerprint);
    expect(summary.attempts[3]!.promptFingerprint?.firstChangedSegment).toBe(
      "instruction",
    );
    expect(
      JSON.stringify(
        summary.attempts.map((attempt) => attempt.promptFingerprint),
      ),
    ).not.toContain("FULL-PACK-MARKER");
    const fix = summary.attempts[3]!;
    expect(fix.session).toEqual({
      requested: true,
      resumed: true,
      differenced: true,
    });
  });

  it("starts fresh, visibly, when the adapter cannot resume, and sends the whole prompt", async () => {
    const { adapter, calls } = fake({ resumable: false });
    const summary = await run(adapter, { sessionReuse: "implement" });
    expect(summary.status).toBe("ship");
    expect(calls.every((call) => !call.keepSession && !call.resume)).toBe(true);
    expect(calls[3]!.prompt).toContain("Plan: fix the value.");
    expect(summary.attempts[3]!.session).toMatchObject({
      requested: true,
      resumed: false,
      fresh: expect.stringContaining("cannot resume"),
    });
  });

  it("falls back to a fresh call when the resumed one fails, and keeps both calls' cost", async () => {
    const { adapter, calls } = fake({ resumable: true, failResume: true });
    const summary = await run(adapter, { sessionReuse: "implement" });
    expect(summary.status).toBe("ship");
    const fixes = summary.attempts.filter((a) => a.session);
    expect(fixes).toHaveLength(2);
    expect(fixes[0]).toMatchObject({
      exitCode: 1,
      session: { requested: true, resumed: false },
    });
    expect(fixes[1]).toMatchObject({
      exitCode: 0,
      session: {
        requested: true,
        resumed: false,
        fresh: "the resumed call failed",
      },
    });
    // The fresh retry carries the whole prompt and no session id.
    const retry = calls.filter((call) => kind(call.prompt) === "fix").at(-1)!;
    expect(retry.resume).toBeUndefined();
    expect(retry.prompt).toContain("Plan: fix the value.");
    // Both calls' tokens are counted.
    expect(summary.tokensUsed).toBeGreaterThan(0);
    expect(summary.attempts).toHaveLength(6);
  });

  it("does not count a resume the CLI did not confirm as one", async () => {
    const { adapter } = fake({ resumable: true, fork: true });
    const summary = await run(adapter, { sessionReuse: "implement" });
    expect(summary.attempts[3]!.session).toMatchObject({
      requested: true,
      resumed: false,
      fresh: expect.stringContaining("did not confirm"),
    });
  });

  it("rejects an unknown mode", async () => {
    const { adapter } = fake();
    await expect(
      run(adapter, { sessionReuse: "all" as "off" }),
    ).rejects.toThrow("sessionReuse");
  });

  it("does not resume a session after a resumed call timed out, nor retry it fresh on the same model", async () => {
    const { adapter, calls } = fake({
      resumable: true,
      timeoutResume: true,
      blocks: 2,
    });
    const summary = await run(adapter, {
      sessionReuse: "implement",
      maxRounds: 2,
    });
    const fixes = calls.filter((call) => kind(call.prompt) === "fix");
    // Round one resumes and times out; no fresh retry follows it.
    expect(fixes[0]!.resume).toMatchObject({ id: "session-1" });
    // Round two starts fresh: the timed-out session is not resumed again.
    expect(fixes).toHaveLength(2);
    expect(fixes[1]!.resume).toBeUndefined();
    expect(fixes[1]!.prompt).toContain("Plan: fix the value.");
    expect(summary.attempts.filter((a) => a.timedOut)).toHaveLength(1);
  });

  it("does not resume a session after a failed implement call", async () => {
    const { adapter, calls } = fake({
      resumable: true,
      failResume: true,
      blocks: 2,
    });
    await run(adapter, { sessionReuse: "implement", maxRounds: 2 });
    const fixes = calls.filter((call) => kind(call.prompt) === "fix");
    // Round one: resumed (fails), then fresh (succeeds, keeps a new session).
    // Round two resumes the new session (which fails too, as every resume does here),
    // then goes fresh; it never resumes round one's failed session again.
    expect(fixes.map((call) => call.resume?.id)).toEqual([
      "session-1",
      undefined,
      "session-2",
      undefined,
    ]);
  });

  it("starts a fallback implementer fresh, and never resumes its session", async () => {
    const primary = fake({
      name: "primary",
      resumable: true,
      failImplement: true,
    });
    const backup = fake({ name: "backup", resumable: true, blocks: 2 });
    const routeWithFallback = () =>
      (["plan", "implement", "verify"] as RoutingRole[]).map((role) => ({
        role,
        agent: role === "implement" ? "primary" : "backup",
        model: "same-model",
        effort: "high" as const,
        reason: "test",
        fallbacks:
          role === "implement"
            ? [
                {
                  agent: "backup",
                  model: "other-model",
                  effort: "high" as const,
                  reason: "fallback",
                },
              ]
            : [],
      }));
    const summary = await runTask(
      { task: FULL, cwd, sessionReuse: "implement", maxRounds: 2 },
      {
        adapters: [primary.adapter, backup.adapter],
        routeTask: routeWithFallback,
        routingConfig: {},
        verificationMode: "self",
      },
    );
    expect(summary.status).toBe("ship");
    const fixes = backup.calls.filter((call) => kind(call.prompt) === "fix");
    expect(fixes.length).toBeGreaterThan(0);
    for (const call of [...fixes, ...primary.calls, ...backup.calls])
      expect(call.resume).toBeUndefined();
    expect(summary.attempts.find((a) => a.session)?.session?.fresh).toContain(
      "fallback implementer",
    );
  });
});
