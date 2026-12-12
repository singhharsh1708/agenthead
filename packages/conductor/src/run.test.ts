import { symlink } from "../../../test/helpers.js";
import { execFileSync } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  EvidenceStore,
  type Localization,
  type RoutingRole,
  type PricingTable,
} from "@agenthead/core";
import Database from "better-sqlite3";
import type { AgentAdapter, RunOptions } from "./adapters.js";
import { runTask, VERIFY_FINDINGS_BYTES, type RunDependencies } from "./run.js";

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
  vi.unstubAllEnvs();
  await rm(cwd, { recursive: true, force: true, maxRetries: 10 });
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

it.each([
  "empty commit",
  "create ref",
  "delete ref",
  "move ref",
  "detach HEAD",
  "throw after ref change",
  "unreadable refs",
])(
  "BLOCKs main checkout Git metadata mutations during verification: %s",
  async (kind) => {
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
    git("tag", "existing");
    const oldHead = git("rev-parse", "HEAD");
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@localhost",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "--allow-empty",
      "-qm",
      "second fixture",
    );
    const { adapter, calls } = fake();
    const original = adapter.run.bind(adapter);
    adapter.run = async (options) => {
      const result = await original(options);
      if (!options.prompt.startsWith("Independently")) return result;
      if (kind === "empty commit")
        git(
          "-c",
          "user.name=Test",
          "-c",
          "user.email=test@localhost",
          "-c",
          "commit.gpgsign=false",
          "commit",
          "--allow-empty",
          "-qm",
          "verifier mutation",
        );
      else if (kind === "delete ref") git("tag", "-d", "existing");
      else if (kind === "move ref")
        git("update-ref", "refs/tags/existing", "HEAD");
      else if (kind === "detach HEAD")
        git("checkout", "--detach", "--quiet", "HEAD");
      else if (kind === "unreadable refs")
        await rm(join(cwd, ".git"), { recursive: true });
      else git("update-ref", "refs/tags/verifier", oldHead);
      if (kind === "throw after ref change")
        throw new Error("verifier crashed");
      return result;
    };
    const summary = await runTask(
      { task: "Fix value", cwd },
      {
        adapters: [adapter],
        routeTask: () =>
          route().map((step) => ({
            ...step,
            fallbacks: [{ ...step, model: "fallback" }],
          })),
        routingConfig: {},
        verificationMode: "self",
      },
    );
    expect(summary.status).toBe("block");
    expect(summary.reason).toContain("main checkout");
    expect(summary.reason).toContain(
      kind === "unreadable refs"
        ? "Cannot audit"
        : kind === "empty commit" || kind === "detach HEAD"
          ? "HEAD"
          : "refs",
    );
    expect(calls).toHaveLength(3);
    expect(summary.attempts.at(-1)).toMatchObject({
      verdict: "BLOCK",
      changedFiles: [],
      error: summary.reason,
      ...(kind === "throw after ref change"
        ? {}
        : { reviewerVerdict: "SHIP", downgradeReason: summary.reason }),
    });
  },
);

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
    tokensUsed: 24,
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
  expect(summary.attempts[2]!.reviewerVerdict).toBe("SHIP");
  expect(summary.attempts[2]!.downgradeReason).toBeUndefined();
  expect(summary.attempts[2]!.finalMessage).toContain("Inspected value.");
  expect(
    summary.attempts
      .slice(0, 2)
      .every((call) => call.finalMessage === undefined),
  ).toBe(true);
  expect(calls).toHaveLength(3);
  expect(calls[2]!.cwd).not.toBe(calls[1]!.cwd);
  expect(await readFile(join(cwd, "value.txt"), "utf8")).toBe("fixed");
  expect(calls[2]!.prompt).toContain(
    "CHECK lines are only for commands you actually ran that the verdict relies on and that must pass",
  );
  expect(calls[2]!.prompt).toContain(
    "Put environment probes, exploratory commands, expected failures, and commands that could not run in the findings text, not in CHECK lines",
  );
});

it.each([
  {
    name: "passing required check with failed probes in findings",
    checks: [0],
    verdict: "SHIP",
    change: true,
    final: "SHIP",
  },
  {
    name: "no reported checks",
    checks: [],
    verdict: "SHIP",
    change: true,
    final: "BLOCK",
    reason: "all reported checks must pass",
  },
  {
    name: "passing and failing reported checks",
    checks: [0, 127],
    verdict: "SHIP",
    change: true,
    final: "BLOCK",
    reason: "all reported checks must pass",
  },
  {
    name: "only a failing reported check",
    checks: [1],
    verdict: "SHIP",
    change: true,
    final: "BLOCK",
    reason: "all reported checks must pass",
  },
  {
    name: "passing check without implementation changes",
    checks: [0],
    verdict: "SHIP",
    change: false,
    final: "BLOCK",
    reason: "no change recorded",
  },
  {
    name: "reviewer's own BLOCK",
    checks: [0],
    verdict: "BLOCK",
    change: true,
    final: "BLOCK",
  },
])(
  "records verdict provenance for $name without relaxing SHIP safety",
  async ({ checks, verdict, change, final, reason }) => {
    const { adapter } = fake();
    const run = adapter.run.bind(adapter);
    adapter.run = async (options) => {
      const result = await run(options);
      if (!change && options.prompt.startsWith("Implement"))
        await writeFile(join(cwd, "value.txt"), "broken");
      if (options.prompt.startsWith("Independently"))
        result.finalMessage = [
          "Environment probe: python was not found (127); python3 had no pytest (1). Expected failure: invalid input was rejected (1).",
          ...checks.map(
            (exitCode) =>
              `CHECK: ${JSON.stringify({ command: "required test", exitCode, output: "test result" })}`,
          ),
          `VERDICT: ${verdict}`,
        ].join("\n");
      return result;
    };
    const summary = await runTask(
      { task: "Fix value", cwd, maxRounds: 0 },
      {
        adapters: [adapter],
        routeTask: route,
        routingConfig: {},
        verificationMode: "self",
      },
    );
    expect(summary.status).toBe(final.toLowerCase());
    const attempt = summary.attempts.at(-1)!;
    expect(attempt).toMatchObject({ reviewerVerdict: verdict, verdict: final });
    if (reason) expect(attempt.downgradeReason).toContain(reason);
    else expect(attempt.downgradeReason).toBeUndefined();
    expect(JSON.parse(JSON.stringify(summary)).attempts.at(-1)).toMatchObject(
      attempt,
    );
  },
);

it.each(["timeout", "nonzero exit", "malformed check"])(
  "keeps a reviewer's SHIP and BLOCK provenance for a failed %s attempt",
  async (kind) => {
    const { adapter } = fake();
    const run = adapter.run.bind(adapter);
    adapter.run = async (options) => {
      const result = await run(options);
      if (options.prompt.startsWith("Independently")) {
        result.timedOut = kind === "timeout";
        result.exitCode = kind === "nonzero exit" ? 1 : 0;
        if (kind === "malformed check")
          result.finalMessage = "Findings.\nCHECK: invalid json\nVERDICT: SHIP";
      }
      return result;
    };
    const summary = await runTask(
      { task: "Fix value", cwd, maxRounds: 0 },
      {
        adapters: [adapter],
        routeTask: route,
        routingConfig: {},
        verificationMode: "self",
      },
    );
    expect(summary.status).toBe("failed");
    expect(summary.attempts.at(-1)).toMatchObject({
      reviewerVerdict: "SHIP",
      verdict: "BLOCK",
      downgradeReason: expect.any(String),
    });
  },
);

it.each(["block", "timeout", "nonzero exit", "empty"])(
  "retains the verifier's final message for %s calls",
  async (kind) => {
    const { adapter } = fake();
    const original = adapter.run.bind(adapter);
    const finalMessage =
      kind === "empty" ? "" : "Missing edge case coverage.\nVERDICT: BLOCK";
    adapter.run = async (options) => {
      const result = await original(options);
      if (options.prompt.startsWith("Independently"))
        return {
          ...result,
          finalMessage: JSON.stringify({
            type: "result",
            result: finalMessage,
          }),
          timedOut: kind === "timeout",
          exitCode: kind === "nonzero exit" ? 1 : 0,
        };
      return result;
    };
    const summary = await runTask(
      { task: "Fix value", cwd, maxRounds: 0 },
      {
        adapters: [adapter],
        routeTask: route,
        routingConfig: {},
        verificationMode: "self",
      },
    );
    expect(summary.status).toBe(kind === "block" ? "block" : "failed");
    expect(summary.attempts[2]!.finalMessage).toBe(finalMessage);
    if (kind !== "block") expect(summary.attempts[2]!.error).toBeTruthy();
  },
);

it("scrubs verifier findings before keeping an 8 KiB UTF-8 tail", async () => {
  const secret = "test-verifier-credential-value";
  vi.stubEnv("AGENTHEAD_TEST_API_KEY", secret);
  const { adapter } = fake();
  const original = adapter.run.bind(adapter);
  adapter.run = async (options) => {
    const result = await original(options);
    if (options.prompt.startsWith("Independently"))
      result.finalMessage = `Dropped beginning\n${"😀".repeat(VERIFY_FINDINGS_BYTES)}\nFindings: ${secret}\nVERDICT: BLOCK`;
    return result;
  };
  const summary = await runTask(
    { task: "Fix value", cwd, maxRounds: 0 },
    {
      adapters: [adapter],
      routeTask: route,
      routingConfig: {},
      verificationMode: "self",
    },
  );
  const text = summary.attempts[2]!.finalMessage!;
  expect(Buffer.byteLength(text)).toBeLessThanOrEqual(VERIFY_FINDINGS_BYTES);
  expect(text.startsWith("[truncated to the last 8 KiB]\n")).toBe(true);
  expect(text).not.toContain("Dropped beginning");
  expect(text).not.toContain("�");
  expect(text).not.toContain(secret);
  expect(text).toMatch(/Findings: \[REDACTED\]\nVERDICT: BLOCK$/);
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

it.each([
  "routing",
  "ignored blob",
  "deleted blob",
  "renamed blob",
  "deleted file",
  "deleted database",
  "rewritten ledger row",
  "deleted ledger row",
  "user_version",
  "application_id",
  "mode",
  "directory rename",
  "symlink",
  "throw after edit",
])("fails closed on a protected storage change: %s", async (kind) => {
  await writeFile(join(cwd, ".gitignore"), ".agenthead/\n");
  await mkdir(join(cwd, ".agenthead/blobs"), { recursive: true });
  await writeFile(join(cwd, ".agenthead/routing.json"), "{}");
  await writeFile(join(cwd, ".agenthead/blobs/hidden"), "existing blob");
  // Close the caller-owned connection before destructive filesystem tampering.
  // Windows locks open SQLite files; the audit must still detect the same edits.
  const ownedStore = new EvidenceStore(cwd);
  const { adapter, calls } = fake();
  const original = adapter.run.bind(adapter);
  adapter.run = async (options) => {
    const result = await original(options);
    if (!options.prompt.startsWith("Implement")) return result;
    expect(options.prompt).toContain("Do not modify .agenthead/");
    const storage = join(cwd, ".agenthead");
    if (["deleted database", "directory rename", "symlink"].includes(kind))
      ownedStore.close();
    if (kind === "deleted file") await rm(join(storage, "routing.json"));
    else if (kind === "deleted blob") await rm(join(storage, "blobs/hidden"));
    else if (kind === "renamed blob")
      await rename(
        join(storage, "blobs/hidden"),
        join(storage, "blobs/renamed"),
      );
    else if (kind === "deleted database")
      await rm(join(storage, "agenthead.db"));
    else if (kind === "mode") await chmod(join(storage, "routing.json"), 0o444);
    else if (kind === "directory rename")
      await rename(storage, join(cwd, "moved-storage"));
    else if (kind === "symlink") {
      await rename(storage, join(cwd, "moved-storage"));
      await symlink("moved-storage", storage);
    } else if (
      kind === "rewritten ledger row" ||
      kind === "deleted ledger row" ||
      kind === "user_version" ||
      kind === "application_id"
    ) {
      const db = new Database(join(storage, "agenthead.db"));
      try {
        db.exec(
          kind === "user_version" || kind === "application_id"
            ? `PRAGMA ${kind} = 123`
            : kind === "rewritten ledger row"
              ? "UPDATE ledger SET text = 'tampered-private-content' WHERE id = (SELECT MIN(id) FROM ledger)"
              : "DELETE FROM ledger WHERE id = (SELECT MIN(id) FROM ledger)",
        );
      } finally {
        db.close();
      }
    } else {
      const path = kind === "ignored blob" ? "blobs/hidden" : "routing.json";
      await writeFile(join(storage, path), "tampered-private-content");
    }
    if (kind === "throw after edit") throw new Error("agent crashed");
    return result;
  };
  const summary = await runTask(
    { task: "Fix value", cwd },
    {
      store: ownedStore,
      adapters: [adapter],
      routeTask: () =>
        route().map((step) => ({
          ...step,
          model: step.role === "verify" ? "reviewer" : "author",
          fallbacks: [{ ...step, model: "fallback" }],
        })),
      routingConfig: {},
    },
  );
  ownedStore.close();
  expect(summary.status).toBe("failed");
  expect(summary.reason).toContain("protected .agenthead storage");
  expect(summary.attempts).toHaveLength(2);
  expect(calls).toHaveLength(2);
  expect(summary.attempts[1]!.error).toContain("protected .agenthead storage");
  expect(
    summary.changedFiles.some((path) => path.startsWith(".agenthead")),
  ).toBe(true);
  expect(summary.ledger.changes).toBe(0);
  expect(JSON.stringify(summary)).not.toContain("tampered-private-content");
});

it.each(["post-tool", "status", "stop", "all"])(
  "allows real AgentHead %s calls inside an implementer",
  async (command) => {
    const store = new EvidenceStore(cwd);
    store.put({
      id: "zz-existing-evidence",
      ...(command === "post-tool"
        ? { kind: "doc" as const, content: "existing output" }
        : {
            kind: "tool_output" as const,
            raw: Buffer.from("existing output"),
          }),
      source: { type: "command", command: "old check", exit_code: 0 },
      provenance: "executed",
      produced_by: "fixture",
      task_id: "hooks",
    });
    store.close();
    const { adapter } = fake();
    const original = adapter.run.bind(adapter);
    adapter.run = async (options) => {
      const result = await original(options);
      if (!options.prompt.startsWith("Implement")) return result;
      const cli = fileURLToPath(
        new URL("../../cli/bin/agenthead.js", import.meta.url),
      );
      const call = (args: string[], input = "{}") =>
        execFileSync(process.execPath, [cli, ...args], {
          cwd: options.cwd,
          env: {
            ...process.env,
            ...options.env,
            CLAUDE_PROJECT_DIR: options.cwd,
          },
          input,
          encoding: "utf8",
          stdio: ["pipe", "pipe", "pipe"],
        });
      if (command === "post-tool" || command === "all") {
        expect(
          call(
            ["hook", "post-tool"],
            JSON.stringify({
              hook_event_name: "PostToolUse",
              tool_name: "Bash",
              tool_input: { command: "npm test" },
              tool_response: { stdout: "new passing output" },
            }),
          ),
        ).toBe("");
      }
      if (command === "status" || command === "all")
        expect(call(["ledger", "status", "--task", "hooks"])).toContain(
          "Task hooks:",
        );
      if (command === "stop" || command === "all")
        expect(
          JSON.parse(call(["hook", "stop", "--task", "hooks"])).decision,
        ).toBe("block");
      // A derived graph cache may be created or rewritten freely.
      await writeFile(join(cwd, ".agenthead/graph.db"), "derived cache");
      return result;
    };
    const summary = await runTask(
      { task: "Fix value", cwd },
      {
        adapters: [adapter],
        routeTask: route,
        routingConfig: {},
        verificationMode: "self",
      },
    );
    expect(summary.status, summary.reason).toBe("ship");
    const reopened = new EvidenceStore(cwd);
    try {
      expect(reopened.get("zz-existing-evidence")?.produced_by).toBe("fixture");
      if (command === "post-tool" || command === "all")
        expect(reopened.search("new passing output")).toHaveLength(1);
    } finally {
      reopened.close();
    }
  },
);

it("continues verification and records a note for a stale nested gitfile", async () => {
  await mkdir(join(cwd, "ignored/nested"), { recursive: true });
  await writeFile(join(cwd, ".gitignore"), "ignored/\n");
  await writeFile(
    join(cwd, "ignored/nested/.git"),
    "gitdir: /missing/agenthead-git-dir\n",
  );
  await writeFile(join(cwd, "ignored/nested/input.txt"), "check input");
  const { adapter } = fake();
  const original = adapter.run.bind(adapter);
  adapter.run = async (options) => {
    if (options.prompt.startsWith("Independently")) {
      expect(
        await readFile(join(options.cwd, "ignored/nested/input.txt"), "utf8"),
      ).toBe("check input");
      await expect(
        readFile(join(options.cwd, "ignored/nested/.git")),
      ).rejects.toThrow();
    }
    return original(options);
  };
  const summary = await runTask(
    { task: "Fix value", cwd },
    {
      adapters: [adapter],
      routeTask: route,
      routingConfig: {},
      verificationMode: "self",
    },
  );
  expect(summary.status, summary.reason).toBe("ship");
  expect(summary.attempts[2]!.notes).toEqual([
    "Could not clone nested repository ignored/nested; copied files without .git.",
  ]);
  expect(await readFile(join(cwd, "ignored/nested/.git"), "utf8")).toContain(
    "gitdir:",
  );
});

it("rejects self-verification identities disguised by agent and model case", async () => {
  const { adapter, calls } = fake();
  const summary = await runTask(
    { task: "Fix value", cwd },
    {
      adapters: [adapter],
      routingConfig: {},
      routeTask: () =>
        route().map((step) =>
          step.role === "verify"
            ? { ...step, agent: "FAKE", model: "SAME-MODEL" }
            : step,
        ),
    },
  );
  expect(summary.status).toBe("failed");
  expect(calls).toHaveLength(0);
});

it("dispatches case-insensitive inventory and routed adapter names", async () => {
  const { adapter, calls } = fake();
  const summary = await runTask(
    { task: "Fix value", cwd },
    {
      adapters: [adapter],
      agents: [{ agent: "FAKE" }],
      routingConfig: {},
      routeTask: () =>
        route().map((step) => ({
          ...step,
          agent: "FaKe",
          model: step.role === "verify" ? "reviewer" : "author",
        })),
    },
  );
  expect(summary.status).toBe("ship");
  expect(calls).toHaveLength(3);
});

it("excludes large cache reads from the budget while retaining all usage fields", async () => {
  const { adapter } = fake();
  const original = adapter.run.bind(adapter);
  adapter.run = async (options) => ({
    ...(await original(options)),
    usage: {
      inputTokens: 927_587,
      cachedTokens: 920_000,
      cacheWriteTokens: 100,
      outputTokens: 20,
      reasoningTokens: 5,
    },
  });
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
  expect(summary.tokensUsed).toBe(3 * (7587 + 20));
  expect(summary.attempts).toHaveLength(3);
  for (const attempt of summary.attempts) {
    expect(attempt.tokens).toBe(927_607);
    expect(attempt.usage).toEqual({
      inputTokens: 927_587,
      cachedTokens: 920_000,
      cacheWriteTokens: 100,
      outputTokens: 20,
      reasoningTokens: 5,
    });
  }
});

it.each([undefined, { plan: 4100, implement: 5200, verify: 6300 }])(
  "uses role timeouts from routing with per-role option overrides: %j",
  async (overrides) => {
    const { adapter, calls } = fake();
    const summary = await runTask(
      { task: "Fix value", cwd, roleTimeoutsMs: overrides },
      {
        adapters: [adapter],
        routeTask: route,
        routingConfig: {
          roleTimeoutsMs: { plan: 1100, implement: 2200, verify: 3300 },
        },
        verificationMode: "self",
      },
    );
    expect(summary.status).toBe("ship");
    expect(calls.map((c) => c.timeoutMs)).toEqual(
      overrides ? [4100, 5200, 6300] : [1100, 2200, 3300],
    );
    expect(calls.map((c) => c.allowBash)).toEqual([false, false, true]);
  },
);

it("falls back immediately after a verifier timeout and skips it in later fix rounds", async () => {
  const { adapter, calls } = fake();
  const original = adapter.run.bind(adapter);
  let reviews = 0;
  adapter.run = async (options) => {
    const result = await original(options);
    if (options.model === "stalled")
      return { ...result, timedOut: true, finalMessage: "" };
    if (options.prompt.startsWith("Independently") && reviews++ === 0)
      return { ...result, finalMessage: "Needs another fix.\nVERDICT: BLOCK" };
    return result;
  };
  const summary = await runTask(
    { task: "Fix value", cwd, roleTimeoutsMs: { verify: 17 } },
    {
      adapters: [adapter],
      verificationMode: "self",
      routingConfig: {},
      routeTask: () =>
        route().map((step) =>
          step.role === "verify"
            ? {
                ...step,
                model: "stalled",
                fallbacks: [{ ...step, model: "backup" }],
              }
            : step,
        ),
    },
  );
  expect(summary.status).toBe("ship");
  expect(summary.fixRounds).toBe(1);
  const verifiers = calls.filter((c) => c.prompt.startsWith("Independently"));
  expect(verifiers.map((c) => c.model)).toEqual([
    "stalled",
    "backup",
    "backup",
  ]);
  expect(verifiers.every((c) => c.timeoutMs === 17)).toBe(true);
  expect(summary.attempts.find((a) => a.model === "stalled")).toMatchObject({
    error: "Agent timed out",
    verdict: "BLOCK",
  });
});

it.each([
  undefined,
  {},
  { "same-model": { input: 2, output: 4, cached: 0.5, cacheWrite: 3 } },
] as (PricingTable | undefined)[])(
  "includes cost only with complete model pricing: %j",
  async (pricing) => {
    const { adapter } = fake();
    const summary = await runTask(
      { task: "Fix value", cwd },
      {
        adapters: [adapter],
        routeTask: route,
        routingConfig: {},
        verificationMode: "self",
        pricing,
      },
    );
    if (pricing && "same-model" in pricing)
      expect(summary.cost).toBeCloseTo(
        (3 * (4 * 2 + 3 * 4 + 2 * 0.5 + 1 * 3)) / 1_000_000,
        12,
      );
    else expect(summary).not.toHaveProperty("cost");
  },
);

it.each([undefined, {}])(
  "keeps CLI reported estimates separate from cost without complete pricing: %j",
  async (pricing) => {
    const { adapter } = fake();
    const run = adapter.run.bind(adapter);
    adapter.run = async (options) => ({
      ...(await run(options)),
      costUsd: 1.23,
    });
    const summary = await runTask(
      { task: "Fix value", cwd },
      {
        adapters: [adapter],
        routeTask: route,
        routingConfig: {},
        verificationMode: "self",
        pricing,
      },
    );
    expect(summary.status).toBe("ship");
    expect(summary).not.toHaveProperty("cost");
    expect(summary.attempts).toHaveLength(3);
    expect(
      summary.attempts.every((attempt) => attempt.reportedCostUsd === 1.23),
    ).toBe(true);
  },
);

it("prices an all-Devin run from Devin's reported cost when there is no pricing table", async () => {
  const { adapter } = fake();
  const run = adapter.run.bind(adapter);
  const devin: AgentAdapter = {
    ...adapter,
    name: "devin-cli",
    run: async (options) => ({ ...(await run(options)), costUsd: 0.5 }),
  };
  const summary = await runTask(
    { task: "Fix value", cwd },
    {
      adapters: [devin],
      routeTask: () => route().map((r) => ({ ...r, agent: "devin-cli" })),
      routingConfig: {},
      verificationMode: "self",
    },
  );
  expect(summary.status).toBe("ship");
  expect(summary.cost).toBeCloseTo(1.5, 12);
});

it.each(["plan", "implement", "verify"] as const)(
  "cools down quota-limited agents across models in the same role after %s failure",
  async (failedRole) => {
    const calls: string[] = [];
    const adapters = ["limited", "author", "reviewer"].map(
      (name): AgentAdapter => ({
        name,
        async run(options) {
          const role = options.role!;
          calls.push(`${name}:${role}:${options.model}`);
          if (name === "limited")
            return {
              exitCode: 1,
              changedFiles: [],
              finalMessage: "",
              stdoutTail: "",
              stderrTail: '{"error":"usage_limit_reached"}',
              timedOut: false,
            };
          if (role === "implement")
            await writeFile(join(options.cwd, "value.txt"), "fixed");
          return {
            exitCode: 0,
            usage,
            changedFiles: [],
            stdoutTail: "",
            stderrTail: "",
            timedOut: false,
            finalMessage:
              role === "verify"
                ? 'Checked value.\nCHECK: {"command":"local check","exitCode":0,"output":"passed"}\nVERDICT: SHIP'
                : "Fix the value",
          };
        },
      }),
    );
    const summary = await runTask(
      { task: "Fix value", cwd, quotaCooldownMinutes: 7 },
      {
        adapters,
        routingConfig: {},
        routeTask: () =>
          (["plan", "implement", "verify"] as const).map((role) => {
            const base = {
              role,
              model: role === "verify" ? "review" : "write",
              effort: "high" as const,
              reason: "test",
            };
            const regular = {
              ...base,
              agent: role === "verify" ? "reviewer" : "author",
            };
            return role === failedRole
              ? {
                  ...base,
                  agent: "limited",
                  fallbacks: [
                    { ...base, agent: "limited", model: "second" },
                    regular,
                  ],
                }
              : {
                  ...regular,
                  fallbacks: [{ ...base, agent: "limited", model: "third" }],
                };
          }),
      },
    );
    expect(summary.status).toBe("ship");
    expect(calls.filter((call) => call.startsWith("limited:"))).toHaveLength(1);
    expect(summary.cooldowns).toEqual([
      {
        agent: "limited",
        role: failedRole,
        reason: "quota",
        until: expect.any(String),
      },
    ]);
    expect(Date.parse(summary.cooldowns[0]!.until)).toBeGreaterThan(
      Date.now() + 6 * 60_000,
    );
    expect(
      summary.attempts.find((attempt) => attempt.agent === "limited"),
    ).toMatchObject({
      quotaFailure: "quota",
      cooldownUntil: summary.cooldowns[0]!.until,
    });
  },
);

it("expires cooldowns within run state and never lets Devin verify via an injected route", async () => {
  let now = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => now);
  const calls: string[] = [];
  const adapters = ["limited", "author", "reviewer", "devin"].map(
    (name): AgentAdapter => ({
      name,
      async run(options) {
        calls.push(`${name}:${options.role}`);
        if (name === "limited" && options.role === "plan")
          return {
            exitCode: 1,
            changedFiles: [],
            finalMessage: "",
            stdoutTail: "",
            stderrTail: "rate limit exceeded",
            timedOut: false,
          };
        if (options.role === "plan") now += 61_000;
        if (options.role === "implement")
          await writeFile(join(options.cwd, "value.txt"), "fixed");
        return {
          exitCode: 0,
          usage,
          changedFiles: [],
          stdoutTail: "",
          stderrTail: "",
          timedOut: false,
          finalMessage:
            options.role === "verify"
              ? 'Checked.\nCHECK: {"command":"check","exitCode":0,"output":"pass"}\nVERDICT: SHIP'
              : "plan",
        };
      },
    }),
  );
  try {
    const summary = await runTask(
      { task: "Fix value", cwd, quotaCooldownMinutes: 1 },
      {
        adapters,
        routingConfig: {},
        routeTask: () =>
          (["plan", "implement", "verify"] as const).map((role) => ({
            role,
            agent: role === "verify" ? "devin" : "limited",
            model: role,
            effort: "high",
            reason: "test",
            fallbacks: [
              {
                agent: role === "verify" ? "reviewer" : "author",
                model: "fallback",
                effort: "high",
                reason: "test",
              },
            ],
          })),
      },
    );
    expect(summary.status).toBe("ship");
    expect(calls).toContain("limited:implement");
    expect(calls).not.toContain("devin:verify");
  } finally {
    vi.restoreAllMocks();
  }
});

it.each([false, true])(
  "a planner cooldown preserves verification in other roles (verifier fails=%s)",
  async (verifierFails) => {
    const calls: string[] = [];
    const adapters = ["limited", "author", "reviewer"].map(
      (name): AgentAdapter => ({
        name,
        async run(options) {
          const role = options.role!;
          calls.push(`${name}:${role}`);
          if (name === "limited" && role === "plan")
            throw new Error("Devin HTTP 429");
          if (name === "limited" && role === "verify" && verifierFails)
            throw new Error("review service unavailable");
          if (role === "implement")
            await writeFile(join(options.cwd, "value.txt"), "fixed");
          return {
            exitCode: 0,
            usage,
            changedFiles: [],
            stdoutTail: "",
            stderrTail: "",
            timedOut: false,
            finalMessage:
              role === "verify"
                ? 'Checked the value.\nCHECK: {"command":"check","exitCode":0,"output":"pass"}\nVERDICT: SHIP'
                : "plan",
          };
        },
      }),
    );
    const summary = await runTask(
      { task: "Fix value", cwd },
      {
        adapters,
        routingConfig: {},
        routeTask: () =>
          (["plan", "implement", "verify"] as const).map((role) => ({
            role,
            agent: role === "implement" ? "author" : "limited",
            model: role,
            effort: "high",
            reason: "test",
            fallbacks:
              role === "plan"
                ? [
                    {
                      agent: "author",
                      model: "plan",
                      effort: "high",
                      reason: "test",
                    },
                  ]
                : role === "verify" && verifierFails
                  ? [
                      {
                        agent: "reviewer",
                        model: "review",
                        effort: "high",
                        reason: "test",
                      },
                    ]
                  : [],
          })),
      },
    );
    expect(summary.status, summary.reason).toBe("ship");
    expect(calls).toContain("author:implement");
    expect(calls).toContain("limited:verify");
    if (verifierFails) expect(calls).toContain("reviewer:verify");
    expect(summary.cooldowns).toHaveLength(1);
    expect(summary.cooldowns[0]!.role).toBe("plan");
  },
);

it("preserves the real error when every verifier is cooling down after a blocked round", async () => {
  let checks = 0;
  const adapters = ["author", "limited", "reviewer"].map(
    (name): AgentAdapter => ({
      name,
      async run(options) {
        if (name === "limited") throw new Error("Devin HTTP 429");
        if (name === "reviewer") {
          if (checks++) throw new Error("review backend crashed");
          return {
            exitCode: 0,
            usage,
            changedFiles: [],
            stdoutTail: "",
            stderrTail: "",
            timedOut: false,
            finalMessage: "Needs fixing\nVERDICT: BLOCK",
          };
        }
        if (options.role === "implement")
          await writeFile(join(options.cwd, "value.txt"), `fixed ${checks}`);
        return {
          exitCode: 0,
          usage,
          changedFiles: [],
          stdoutTail: "",
          stderrTail: "",
          timedOut: false,
          finalMessage: "plan",
        };
      },
    }),
  );
  const summary = await runTask(
    { task: "Fix value", cwd },
    {
      adapters,
      routingConfig: {},
      routeTask: () =>
        (["plan", "implement", "verify"] as const).map((role) => ({
          role,
          agent: role === "verify" ? "limited" : "author",
          model: role,
          effort: "high",
          reason: "test",
          fallbacks:
            role === "verify"
              ? [
                  {
                    agent: "reviewer",
                    model: "review",
                    effort: "high",
                    reason: "test",
                  },
                ]
              : [],
        })),
    },
  );
  expect(summary.status).toBe("failed");
  expect(summary.reason).toContain("Devin HTTP 429");
  expect(summary.reason).toContain("review backend crashed");
  expect(summary.reason).not.toContain("no independent verifier");
  expect(summary.attempts.filter((a) => a.role === "implement")).toHaveLength(
    2,
  );
});

it.each([undefined, 100_000, 300_000])(
  "handles native cache-write overhead with budget %s and identifies the exceeding call",
  async (budgetTokens) => {
    const { adapter, calls } = fake();
    const original = adapter.run.bind(adapter);
    adapter.run = async (options) => ({
      ...(await original(options)),
      usage: {
        inputTokens: 900_000,
        cachedTokens: 680_000,
        cacheWriteTokens: 210_000,
        outputTokens: 22_000,
      },
    });
    const summary = await runTask(
      { task: "Fix value", cwd, budgetTokens },
      {
        adapters: [adapter],
        routeTask: route,
        routingConfig: {},
        verificationMode: "self",
      },
    );
    expect(summary.budgetTokens).toBe(budgetTokens ?? 2_000_000);
    expect(summary.plan).not.toBe("");
    if (budgetTokens === undefined) {
      expect(summary.status).toBe("ship");
      expect(summary.tokensUsed).toBe(3 * 242_000);
      expect(calls).toHaveLength(3);
    } else {
      expect(summary.status).toBe("budget");
      expect(summary.reason).toContain(
        budgetTokens === 100_000 ? "plan call" : "implement call",
      );
      expect(summary.reason).toContain("--budget-tokens");
      expect(summary.reason).toContain("round 0");
      expect(calls).toHaveLength(budgetTokens === 100_000 ? 1 : 2);
    }
  },
);

const localization: Localization = {
  files: [
    { file: "src/pricing.ts", score: 1, reasons: ["names `applyRounding`"] },
    { file: "src/api.ts", score: 0.5, reasons: ["imports src/pricing.ts"] },
  ],
  symbols: [
    {
      file: "src/pricing.ts",
      name: "applyRounding",
      qualifiedName: "applyRounding",
      kind: "function",
      line: 3,
      endLine: 9,
      score: 4,
      reasons: ["names `applyRounding`"],
    },
  ],
  lines: [
    {
      file: "src/pricing.ts",
      symbol: "applyRounding",
      startLine: 5,
      endLine: 6,
      reasons: ["stack frame at line 5"],
    },
  ],
  stale: [],
};

const localizeCases: [
  string,
  Pick<RunDependencies, "localize">,
  "graph" | undefined,
  boolean,
][] = [
  ["a provider", { localize: () => localization }, "graph", true],
  ["the option off", { localize: () => localization }, undefined, false],
  ["no provider", {}, "graph", false],
  [
    "a provider that finds nothing",
    { localize: () => undefined },
    "graph",
    false,
  ],
  [
    "a provider that throws",
    {
      localize: () => {
        throw new Error("graph unreadable");
      },
    },
    "graph",
    false,
  ],
];

it.each(localizeCases)(
  "gives the planner graph candidates only when asked and available (%s)",
  async (_, provider, option, expected) => {
    const { adapter, calls } = fake();
    const summary = await runTask(
      { task: "Fix value", cwd, ...(option ? { localize: option } : {}) },
      {
        adapters: [adapter],
        routeTask: route,
        routingConfig: {},
        verificationMode: "self",
        ...provider,
      },
    );
    expect(summary.status).toBe("ship");
    const plan = calls.find((call) => call.prompt.startsWith("Plan"))!;
    if (expected) {
      expect(plan.prompt).toContain(
        "Likely locations from AgentHead's code graph",
      );
      expect(plan.prompt).toContain("- src/pricing.ts (names `applyRounding`)");
      expect(plan.prompt).toContain(
        "- src/pricing.ts:3-9 applyRounding (names `applyRounding`)",
      );
      expect(plan.prompt).toContain(
        "- src/pricing.ts:5-6 in applyRounding (stack frame at line 5)",
      );
      expect(summary.localization).toEqual(localization);
    } else {
      expect(plan.prompt).not.toContain("Likely locations");
      expect(plan.prompt).toBe(
        "Plan this task in the current project. Inspect files as needed; do not modify any files. Return a concise implementation plan and checks to run.\n\nTask:\nFix value",
      );
      expect(summary.localization).toBeUndefined();
    }
  },
);

const roleOf = (prompt: string) =>
  prompt.startsWith("Plan")
    ? "plan"
    : /^(Implement|Fix the review)/.test(prompt)
      ? "implement"
      : "verify";
const spend = (tokens: number) => ({
  inputTokens: tokens - 10,
  outputTokens: 10,
  cachedTokens: 0,
  cacheWriteTokens: 0,
});

/** A fake whose calls cost the given counted tokens per role. */
function priced(
  tokens: Record<"plan" | "implement" | "verify", number>,
  change: (
    role: string,
    result: Awaited<ReturnType<AgentAdapter["run"]>>,
  ) => Awaited<ReturnType<AgentAdapter["run"]>> = (_, result) => result,
) {
  const { adapter, calls } = fake();
  const original = adapter.run.bind(adapter);
  adapter.run = async (options) => {
    const role = roleOf(options.prompt) as "plan" | "implement" | "verify";
    return change(role, {
      ...(await original(options)),
      usage: spend(tokens[role]),
    });
  };
  return { adapter, calls };
}
const selfRun = (
  options: Parameters<typeof runTask>[0],
  adapter: AgentAdapter,
) =>
  runTask(options, {
    adapters: [adapter],
    routeTask: route,
    routingConfig: {},
    verificationMode: "self",
  });

it("lets a plan that spent most of the budget go on to implement and review", async () => {
  // 85k of 100k, as on a SWE-bench instance: implement used to be refused.
  const { adapter, calls } = priced({
    plan: 85_000,
    implement: 20_000,
    verify: 20_000,
  });
  const summary = await selfRun(
    { task: "Fix value", cwd, budgetTokens: 100_000, implementReserve: 0.5 },
    adapter,
  );
  expect(summary.status).toBe("ship");
  expect(calls).toHaveLength(3);
  expect(summary.planOverdraft).toEqual({
    planTokens: 85_000,
    effectiveBudgetTokens: 135_000,
  });
  expect(summary.budgetTokens).toBe(100_000);
  expect(summary.tokensUsed).toBe(125_000);
  expect(summary.planChars).toBe(summary.plan.length);
});

it("keeps implement and review headroom even when the plan used the whole budget", async () => {
  const { adapter, calls } = priced({
    plan: 150_000,
    implement: 25_000,
    verify: 25_000,
  });
  const summary = await selfRun(
    { task: "Fix value", cwd, budgetTokens: 100_000, implementReserve: 0.5 },
    adapter,
  );
  expect(summary.status).toBe("ship");
  expect(calls).toHaveLength(3);
  expect(summary.planOverdraft?.effectiveBudgetTokens).toBe(200_000);
});

it("still stops a run whose implement and review overspend the reserve", async () => {
  const { adapter } = priced({
    plan: 85_000,
    implement: 40_000,
    verify: 40_000,
  });
  const summary = await selfRun(
    { task: "Fix value", cwd, budgetTokens: 100_000, implementReserve: 0.5 },
    adapter,
  );
  expect(summary.status).toBe("budget");
  expect(summary.reason).toContain("verify call");
  expect(summary.reason).toContain("165000/135000");
});

it("stops on the budget by default: the plan alone refuses implement, and nothing is raised", async () => {
  const { adapter, calls } = priced({
    plan: 99_999,
    implement: 20_000,
    verify: 20_000,
  });
  const summary = await selfRun(
    { task: "Fix value", cwd, budgetTokens: 100_000 },
    adapter,
  );
  expect(summary.status).toBe("budget");
  expect(summary.reason).toContain(
    "Token budget reached before implement call",
  );
  expect(calls).toHaveLength(1);
  expect(summary.planOverdraft).toBeUndefined();
});

it("changes nothing for a plan within its share", async () => {
  const { adapter } = priced({
    plan: 40_000,
    implement: 20_000,
    verify: 20_000,
  });
  const summary = await selfRun(
    { task: "Fix value", cwd, budgetTokens: 100_000, implementReserve: 0.5 },
    adapter,
  );
  expect(summary.status).toBe("ship");
  expect(summary.planOverdraft).toBeUndefined();
  // And the budget still binds: it was not raised.
  const { adapter: greedy } = priced({
    plan: 40_000,
    implement: 40_000,
    verify: 40_000,
  });
  const over = await selfRun(
    { task: "Fix value", cwd, budgetTokens: 100_000, implementReserve: 0.5 },
    greedy,
  );
  expect(over.status).toBe("budget");
  expect(over.reason).toContain("verify call");
});

it.each([-0.1, 0.95, Number.NaN])(
  "rejects implementReserve %s",
  async (reserve) => {
    const { adapter } = fake();
    await expect(
      selfRun({ task: "Fix value", cwd, implementReserve: reserve }, adapter),
    ).rejects.toThrow("implementReserve");
  },
);

it("does not call another planner after one used up its share, and implements without a plan", async () => {
  const { adapter, calls } = priced(
    { plan: 85_000, implement: 20_000, verify: 20_000 },
    (role, result) =>
      role === "plan" ? { ...result, exitCode: 1, finalMessage: "" } : result,
  );
  const summary = await runTask(
    { task: "Fix value", cwd, budgetTokens: 100_000, implementReserve: 0.5 },
    {
      adapters: [adapter],
      routeTask: () =>
        route().map((step) => ({
          ...step,
          fallbacks:
            step.role === "plan" ? [{ ...step, model: "second-planner" }] : [],
        })),
      routingConfig: {},
      verificationMode: "self",
    },
  );
  expect(summary.status).toBe("ship");
  expect(calls.filter((call) => call.prompt.startsWith("Plan"))).toHaveLength(
    1,
  );
  expect(calls).toHaveLength(3);
  expect(summary.plan).toBe("");
  expect(
    calls.find((call) => call.prompt.startsWith("Implement"))!.prompt,
  ).toContain("no plan");
});

it("records a call's output size, turns, usage source and timeout", async () => {
  const { adapter } = priced(
    { plan: 1_000, implement: 1_000, verify: 1_000 },
    (role, result) => ({
      ...result,
      ...(role === "plan" ? { turns: 7 } : {}),
      ...(role === "verify" ? { usageSource: "session-log" as const } : {}),
    }),
  );
  const summary = await selfRun({ task: "Fix value", cwd }, adapter);
  const [plan, implement, verify] = summary.attempts;
  expect(plan).toMatchObject({
    role: "plan",
    turns: 7,
    outputChars: "Fix the value.".length,
    usageSource: "reported",
    estimated: false,
  });
  expect(implement!.turns).toBeUndefined();
  expect(verify!.usageSource).toBe("session-log");
});

it("marks a timed-out call with no usage as an estimate", async () => {
  const { adapter } = priced(
    { plan: 1_000, implement: 1_000, verify: 1_000 },
    (role, result) =>
      role === "plan"
        ? { ...result, usage: undefined, exitCode: null, timedOut: true }
        : result,
  );
  const summary = await selfRun({ task: "Fix value", cwd }, adapter);
  expect(summary.status).toBe("failed");
  expect(summary.attempts[0]).toMatchObject({
    role: "plan",
    timedOut: true,
    estimated: true,
    usageSource: "estimated",
  });
  expect(summary.estimatedUsage).toBe(true);
});

const verifyBlocks = (
  role: string,
  result: Awaited<ReturnType<AgentAdapter["run"]>>,
) =>
  role === "verify"
    ? {
        ...result,
        finalMessage:
          'CHECK: {"command":"x","exitCode":1,"output":"no"}\nVERDICT: BLOCK',
      }
    : result;

it("reports a timed-out implement call that left a patch as unverified_patch, not failed", async () => {
  const { adapter, calls } = priced(
    { plan: 1_000, implement: 1_000, verify: 1_000 },
    (role, result) =>
      role === "implement"
        ? { ...result, exitCode: null, timedOut: true }
        : verifyBlocks(role, result),
  );
  const summary = await selfRun(
    { task: "Fix value", cwd, maxRounds: 0 },
    adapter,
  );
  expect(summary.status).toBe("unverified_patch");
  expect(summary.reason).toContain("timed out");
  expect(summary.changedFiles).toEqual(["value.txt"]);
  // Verification still ran, and was told the change may be incomplete.
  const review = calls.find((call) => call.prompt.startsWith("Independently"))!;
  expect(review.prompt).toContain("ran out of time");
  expect(summary.attempts.find((a) => a.role === "implement")).toMatchObject({
    timedOut: true,
  });
});

it("lets the verifier ship a timed-out patch it reviewed", async () => {
  const { adapter } = priced(
    { plan: 1_000, implement: 1_000, verify: 1_000 },
    (role, result) =>
      role === "implement"
        ? { ...result, exitCode: null, timedOut: true }
        : result,
  );
  const summary = await selfRun({ task: "Fix value", cwd }, adapter);
  expect(summary.status).toBe("ship");
  expect(summary.reason).toContain("possibly partial");
});

it("reports unverified_patch when time ran out before the verifier could answer", async () => {
  const { adapter } = priced(
    { plan: 1_000, implement: 1_000, verify: 1_000 },
    (role, result) =>
      role === "implement"
        ? { ...result, exitCode: null, timedOut: true }
        : role === "verify"
          ? { ...result, exitCode: null, timedOut: true, finalMessage: "" }
          : result,
  );
  const summary = await selfRun({ task: "Fix value", cwd }, adapter);
  expect(summary.status).toBe("unverified_patch");
});

it("still fails a timed-out implement call that changed nothing", async () => {
  const { adapter, calls } = priced(
    { plan: 1_000, implement: 1_000, verify: 1_000 },
    (role, result) =>
      role === "implement"
        ? { ...result, exitCode: null, timedOut: true }
        : result,
  );
  const original = adapter.run.bind(adapter);
  adapter.run = async (options) => {
    const result = await original(options);
    // Undo the fake's edit: the call timed out before writing anything.
    if (roleOf(options.prompt) === "implement")
      await writeFile(join(options.cwd, "value.txt"), "broken");
    return result;
  };
  const summary = await selfRun({ task: "Fix value", cwd }, adapter);
  expect(summary.status).toBe("failed");
  expect(calls.some((call) => call.prompt.startsWith("Independently"))).toBe(
    false,
  );
});

it("tries a fallback implementer after a timed-out one before settling for its patch", async () => {
  const { adapter, calls } = priced(
    { plan: 1_000, implement: 1_000, verify: 1_000 },
    (role, result) =>
      role === "implement" &&
      calls.filter((c) => c.role === "implement").length === 1
        ? { ...result, exitCode: null, timedOut: true }
        : result,
  );
  const summary = await runTask(
    { task: "Fix value", cwd },
    {
      adapters: [adapter],
      routeTask: () =>
        route().map((step) => ({
          ...step,
          fallbacks:
            step.role === "implement"
              ? [{ ...step, model: "backup-implementer" }]
              : [],
        })),
      routingConfig: {},
      verificationMode: "self",
    },
  );
  expect(summary.status).toBe("ship");
  expect(summary.reason).not.toContain("timed out");
  expect(
    calls.filter((c) => c.role === "implement").map((c) => c.model),
  ).toEqual(["same-model", "backup-implementer"]);
});

it("keeps a safety block as block even when the implementer had timed out with a patch", async () => {
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const { adapter } = priced(
    { plan: 1_000, implement: 1_000, verify: 1_000 },
    (role, result) =>
      role === "implement"
        ? { ...result, exitCode: null, timedOut: true }
        : result,
  );
  const original = adapter.run.bind(adapter);
  adapter.run = async (options) => {
    const result = await original(options);
    // The verifier moves a ref in the main checkout.
    if (roleOf(options.prompt) === "verify")
      git("update-ref", "refs/tags/verifier", "HEAD");
    return result;
  };
  const summary = await selfRun({ task: "Fix value", cwd }, adapter);
  expect(summary.status).toBe("block");
  expect(summary.reason).toContain("main checkout");
});

it("never spends past the budget by default, however much the plan used", async () => {
  const { adapter, calls } = priced({
    plan: 250_000,
    implement: 1_000,
    verify: 1_000,
  });
  const summary = await selfRun(
    { task: "Fix value", cwd, budgetTokens: 100_000 },
    adapter,
  );
  expect(summary.status).toBe("budget");
  expect(summary.reason).toContain("plan call");
  expect(calls).toHaveLength(1);
  expect(summary.planOverdraft).toBeUndefined();
});

it("an explicit reserve spends past the budget by the plan's overshoot", async () => {
  const { adapter, calls } = priced({
    plan: 250_000,
    implement: 1_000,
    verify: 1_000,
  });
  const summary = await selfRun(
    { task: "Fix value", cwd, budgetTokens: 100_000, implementReserve: 0.5 },
    adapter,
  );
  expect(summary.status).toBe("ship");
  expect(calls).toHaveLength(3);
  expect(summary.tokensUsed).toBe(252_000);
  expect(summary.tokensUsed).toBeGreaterThan(summary.budgetTokens);
});

it.each([false, true])(
  "refreshes implementation context only when opted in (%s), with no extra model call",
  async (enabled) => {
    const { adapter, calls } = fake();
    const repack = vi.fn((plan: string, iteration: number) => {
      expect(plan).toBe("Fix the value.");
      return {
        task: `Fix value\nRefreshed context ${iteration}`,
        shortTask: "Fix value\nRefreshed summary",
        evidence: {
          resolved: [],
          plan_unresolved: ["missingSymbol"],
          added: ["value.txt"],
          dropped: ["old.txt"],
          budget: 1000,
          usedTokens: 40,
          pinnedOverflow: 0,
        },
      };
    });
    const summary = await runTask(
      {
        task: "Fix value\nOriginal context",
        cwd,
        ...(enabled ? { repackAfterPlan: true, repackIterations: 2 } : {}),
      },
      {
        adapters: [adapter],
        routeTask: route,
        routingConfig: {},
        verificationMode: "self",
        repack,
      },
    );
    expect(summary.status).toBe("ship");
    expect(calls).toHaveLength(3);
    expect(repack).toHaveBeenCalledTimes(enabled ? 2 : 0);
    expect(calls[0]!.prompt).toContain("Original context");
    expect(calls[1]!.prompt).toContain(
      enabled ? "Refreshed context 2" : "Original context",
    );
    expect(calls[1]!.prompt.includes("Original context")).toBe(!enabled);
    if (enabled) {
      expect(summary.repacks).toHaveLength(2);
      const store = new EvidenceStore(cwd);
      try {
        const events = store
          .ledgerEntries(summary.taskId)
          .filter((entry) => entry.text?.includes('"event":"plan_repack"'));
        expect(events).toHaveLength(2);
        expect(JSON.parse(events[0]!.text!)).toMatchObject({
          iteration: 1,
          plan_unresolved: ["missingSymbol"],
          added: ["value.txt"],
          dropped: ["old.txt"],
        });
      } finally {
        store.close();
      }
    } else expect(summary.repacks).toBeUndefined();
  },
);

it("rejects repack settings before dispatch", async () => {
  const { adapter, calls } = fake();
  const deps = { adapters: [adapter] };
  await expect(
    runTask({ task: "Fix value", cwd, repackAfterPlan: true }, deps),
  ).rejects.toThrow("provider");
  await expect(
    runTask({ task: "Fix value", cwd, repackIterations: 0 }, deps),
  ).rejects.toThrow("whole number");
  await expect(
    runTask({ task: "Fix value", cwd, repackIterations: 1 }, deps),
  ).rejects.toThrow("requires repackAfterPlan");
  expect(calls).toHaveLength(0);
});

it("classifies and localizes the raw task while rendering context only for agents", async () => {
  const { adapter, calls } = fake();
  const routeTask = vi.fn(route);
  const localize = vi.fn(() => localization);
  await runTask(
    {
      task: "Fix value",
      agentTask: "Fix value\nContext: explain security audit",
      cwd,
      localize: "graph",
    },
    {
      adapters: [adapter],
      routeTask,
      localize,
      routingConfig: {},
      verificationMode: "self",
    },
  );
  expect(routeTask).toHaveBeenCalledWith(
    expect.objectContaining({ task: "Fix value", taskClass: "bug_fix" }),
    expect.anything(),
  );
  expect(localize).toHaveBeenCalledWith("Fix value");
  expect(calls[0]?.prompt).toContain("Context: explain security audit");
});

it.each([1, 2])(
  "falls back to one-shot context after repack failure on iteration %s",
  async (failedIteration) => {
    const { adapter, calls } = fake();
    const repack = vi.fn(async (_plan: string, iteration: number) => {
      if (iteration === failedIteration)
        throw new Error("retrieval failed AKIAABCDEFGHIJKLMNOP");
      return {
        task: "Temporary refreshed context",
        evidence: {
          resolved: [],
          plan_unresolved: [],
          added: [],
          dropped: [],
          budget: 1000,
          usedTokens: 0,
          pinnedOverflow: 0,
        },
      };
    });
    const summary = await runTask(
      {
        task: "Fix value",
        cwd,
        repackAfterPlan: true,
        repackIterations: 3,
        repackFallbackTask: "Fix value\nOne-shot context",
      },
      {
        adapters: [adapter],
        routeTask: route,
        routingConfig: {},
        verificationMode: "self",
        repack,
      },
    );
    expect(summary.status).toBe("ship");
    expect(calls).toHaveLength(3);
    expect(summary.tokensUsed).toBeGreaterThan(0);
    expect(calls[0]!.prompt).not.toContain("One-shot context");
    expect(calls[1]!.prompt).toContain("One-shot context");
    expect(calls[1]!.prompt).not.toContain("Temporary refreshed context");
    expect(summary.repackFallback).toEqual({
      iteration: failedIteration,
      reason: "retrieval failed [REDACTED:aws-access-key]",
    });
    expect(repack).toHaveBeenCalledTimes(failedIteration);
    const store = new EvidenceStore(cwd);
    try {
      const events = store
        .ledgerEntries(summary.taskId)
        .filter((entry) =>
          entry.text?.includes('"event":"plan_repack_fallback"'),
        );
      expect(events).toHaveLength(1);
      expect(JSON.parse(events[0]!.text!)).toMatchObject(
        summary.repackFallback!,
      );
    } finally {
      store.close();
    }
  },
);
