import { execFileSync } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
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

it.each([
  "routing",
  "ignored blob",
  "deleted file",
  "database",
  "mode",
  "directory rename",
  "symlink",
  "throw after edit",
])("fails closed on a protected storage change: %s", async (kind) => {
  await writeFile(join(cwd, ".gitignore"), ".cortex/\n");
  await mkdir(join(cwd, ".cortex/blobs"), { recursive: true });
  await writeFile(join(cwd, ".cortex/routing.json"), "{}");
  const { adapter, calls } = fake();
  const original = adapter.run.bind(adapter);
  adapter.run = async (options) => {
    const result = await original(options);
    if (!options.prompt.startsWith("Implement")) return result;
    expect(options.prompt).toContain("Do not modify .cortex/");
    const storage = join(cwd, ".cortex");
    if (kind === "deleted file") await rm(join(storage, "routing.json"));
    else if (kind === "mode") await chmod(join(storage, "routing.json"), 0o444);
    else if (kind === "directory rename")
      await rename(storage, join(cwd, "moved-storage"));
    else if (kind === "symlink") {
      await rename(storage, join(cwd, "moved-storage"));
      await symlink("moved-storage", storage);
    } else {
      const path =
        kind === "database"
          ? "cortex.db"
          : kind === "ignored blob"
            ? "blobs/hidden"
            : "routing.json";
      await writeFile(join(storage, path), "tampered-private-content");
    }
    if (kind === "throw after edit") throw new Error("agent crashed");
    return result;
  };
  const summary = await runTask(
    { task: "Fix value", cwd },
    {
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
  expect(summary.status).toBe("failed");
  expect(summary.reason).toContain("protected .cortex storage");
  expect(summary.attempts).toHaveLength(2);
  expect(calls).toHaveLength(2);
  expect(summary.attempts[1]!.error).toContain("protected .cortex storage");
  expect(summary.changedFiles.some((path) => path.startsWith(".cortex"))).toBe(
    true,
  );
  expect(summary.ledger.changes).toBe(0);
  expect(JSON.stringify(summary)).not.toContain("tampered-private-content");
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
