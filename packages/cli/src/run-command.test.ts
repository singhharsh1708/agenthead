import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { EvidenceStore } from "@atelyohq/cortex-core";
import type { RunSummary } from "@atelyohq/cortex-conductor";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const bin = fileURLToPath(new URL("../bin/cortex.js", import.meta.url));
const fixture = fileURLToPath(
  new URL("../../conductor/test-fixtures/fake-agents.mjs", import.meta.url),
);
let project: string;
let tools: string;

beforeEach(() => {
  project = realpathSync(mkdtempSync(join(tmpdir(), "cortex-run-project-")));
  tools = mkdtempSync(join(tmpdir(), "cortex-run-agents-"));
  expect(spawnSync("git", ["init", "--quiet"], { cwd: project }).status).toBe(
    0,
  );
  writeFileSync(join(project, ".gitignore"), ".cortex/\n");
  writeFileSync(join(project, "existing.txt"), "pre-existing dirty file\n");
  copyFileSync(fixture, join(tools, "agents.mjs"));
  new EvidenceStore(project).close();
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
  rmSync(tools, { recursive: true, force: true });
});

interface Call {
  name: string;
  role: string;
  prompt: string;
  cwd: string;
  model: string;
  effort: string;
  timeoutMs: number;
  env: { CORTEX_TASK: string };
}

function invoke(args: string[], config: Record<string, unknown> = {}) {
  writeFileSync(join(tools, "config.json"), JSON.stringify(config));
  const child = spawnSync(
    process.execPath,
    [bin, "run", ...args, "--agents", join(tools, "agents.mjs"), "--json"],
    { cwd: project, encoding: "utf8", env: { PATH: process.env.PATH } },
  );
  return { code: child.status, stdout: child.stdout, stderr: child.stderr };
}

function run(config: Record<string, unknown> = {}, args: string[] = []) {
  const result = invoke(["Make result.txt ready", ...args], config);
  expect(result.stderr).toBe("");
  const summary = JSON.parse(result.stdout) as RunSummary;
  expect(result.code).toBe(summary.status === "ship" ? 0 : 1);
  const events = readFileSync(join(tools, "calls.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  const calls = events.filter((event) => event.role) as Call[];
  // Every scenario checks independence, including fallback implementers.
  const implementers = new Set(
    calls.filter((call) => call.role === "implement").map((call) => call.name),
  );
  for (const call of calls.filter((call) => call.role === "verify"))
    expect(implementers.has(call.name)).toBe(false);
  return { summary, calls, events };
}

function entries(taskId: string) {
  const store = new EvidenceStore(project);
  try {
    return store.ledgerEntries(taskId);
  } finally {
    store.close();
  }
}

describe("cortex run end to end with fake adapters", () => {
  it("plans, implements, independently ships, and persists the actual changes and checks", () => {
    const { summary, calls } = run();
    expect(summary).toMatchObject({
      status: "ship",
      fixRounds: 0,
      tokensUsed: 300,
      estimatedUsage: false,
      changedFiles: ["result.txt"],
      ledger: { verified: true, changes: 1 },
    });
    expect(calls.map((call) => [call.role, call.name])).toEqual([
      ["plan", "worker"],
      ["implement", "worker"],
      ["verify", "reviewer"],
    ]);
    expect(calls[1]!.prompt).toContain(summary.plan);
    for (const call of calls)
      expect(call).toMatchObject({
        cwd: project,
        model: `${call.name}-model`,
        effort: "low",
        timeoutMs: 600_000,
        env: { CORTEX_TASK: summary.taskId },
      });
    const ledger = entries(summary.taskId);
    expect(ledger.find((entry) => entry.kind === "change")?.diff).toContain(
      "+ready",
    );
    expect(ledger.find((entry) => entry.kind === "change")?.diff).not.toContain(
      "existing.txt",
    );
    const check = ledger.find(
      (entry) => entry.command === "node check-result",
    )!;
    expect(check).toMatchObject({
      provenance: "executed",
      produced_by: "reviewer",
      exit_code: 0,
    });
    const store = new EvidenceStore(project);
    try {
      expect(store.recover(check.evidence_handle!).toString()).toBe("passed\n");
    } finally {
      store.close();
    }
  });

  it("feeds BLOCK findings to a fix and starts a fresh verification after that change", () => {
    const { summary, calls } = run({ blockFirst: true });
    expect(summary).toMatchObject({
      status: "ship",
      fixRounds: 1,
      tokensUsed: 500,
      ledger: { verified: true, changes: 2 },
    });
    expect(calls.map((call) => call.role)).toEqual([
      "plan",
      "implement",
      "verify",
      "implement",
      "verify",
    ]);
    expect(calls[3]!.prompt).toContain("Fix result.txt: expected ready.");
    expect(calls[2]!.prompt).toContain("fresh review");
    expect(calls[4]!.prompt).toContain("fresh review");
    expect(calls[4]!.prompt).not.toContain("Verifier findings:");
    expect(summary.ledger.checks.every((check) => check.passed)).toBe(true);
    expect(
      entries(summary.taskId)
        .filter((entry) => entry.kind === "check")
        .map((entry) => entry.exit_code),
    ).toEqual([1, 1, 0, 0]);
  });

  it.each([0, 1, 2])("stops after %i configured fix rounds", (maxRounds) => {
    const { summary, calls } = run({ blockForever: true }, [
      "--max-rounds",
      String(maxRounds),
    ]);
    expect(summary).toMatchObject({
      status: "block",
      fixRounds: maxRounds,
      ledger: { verified: false },
    });
    expect(calls.filter((call) => call.role === "implement")).toHaveLength(
      maxRounds + 1,
    );
    expect(calls.filter((call) => call.role === "verify")).toHaveLength(
      maxRounds + 1,
    );
  });

  it("stops at the token budget and keeps changes from the over-budget call", () => {
    const { summary, calls } = run({ implementTokens: 2500 }, [
      "--budget-tokens",
      "2000",
    ]);
    expect(summary).toMatchObject({
      status: "budget",
      tokensUsed: 2650,
      changedFiles: ["result.txt"],
      ledger: { verified: false, changes: 1 },
    });
    expect(calls.map((call) => call.role)).toEqual(["plan", "implement"]);
  });

  it("does not dispatch when the estimated prompt would consume the remaining budget", () => {
    const { summary, calls } = run({}, ["--budget-tokens", "1"]);
    expect(summary).toMatchObject({
      status: "budget",
      tokensUsed: 0,
      changedFiles: [],
    });
    expect(calls).toEqual([]);
  });

  it.each([
    { workerFailure: true },
    { workerThrow: true },
    { unavailable: "worker" },
  ])("falls back on implementer failure or unavailability: %j", (config) => {
    const { summary, calls, events } = run(config);
    expect(summary.status).toBe("ship");
    expect(calls.findLast((call) => call.role === "implement")?.name).toBe(
      "backup",
    );
    if ("unavailable" in config)
      expect(events[0].route.available).not.toContain("worker");
    else
      expect(
        entries(summary.taskId).some((entry) =>
          entry.text?.includes("implement fallback"),
        ),
      ).toBe(true);
  });

  it.each([
    { malformed: true },
    { reviewerFailure: true },
    { mutateReviewer: true },
  ])(
    "falls back to an independent verifier on invalid review: %j",
    (config) => {
      const { summary, calls } = run(config);
      expect(summary.status).toBe("ship");
      expect(
        calls.filter((call) => call.role === "verify").map((call) => call.name),
      ).toEqual(["reviewer", "reviewer2"]);
    },
  );

  it.each([{ noChecks: true }, { falseShip: true, blockForever: true }])(
    "blocks SHIP without passing checks: %j",
    (config) => {
      expect(run(config, ["--max-rounds", "0"]).summary).toMatchObject({
        status: "block",
        ledger: { verified: false },
      });
    },
  );

  it("refuses to implement when no different verifier is available", () => {
    const { summary, calls } = run({ noVerifier: true });
    expect(summary).toMatchObject({ status: "failed", changedFiles: [] });
    expect(calls).toEqual([]);
  });

  it("labels usage estimates when an adapter omits usage", () => {
    expect(run({ missingUsage: true }).summary).toMatchObject({
      status: "ship",
      estimatedUsage: true,
    });
  });

  it("records checks even when the verifier exceeds the token budget", () => {
    const { summary } = run({ verifyTokens: 2500 }, [
      "--budget-tokens",
      "2000",
    ]);
    expect(summary.status).toBe("budget");
    expect(
      entries(summary.taskId).find(
        (entry) => entry.command === "node check-result",
      ),
    ).toMatchObject({ exit_code: 0 });
  });

  it("requires a captured change before accepting SHIP", () => {
    writeFileSync(join(project, "result.txt"), "ready\n");
    const { summary } = run({ noChange: true }, ["--max-rounds", "0"]);
    expect(summary).toMatchObject({
      status: "block",
      ledger: { verified: false, changes: 0 },
    });
    expect(summary.findings).toContain("no change recorded");
  });

  it.each([
    [],
    [""],
    ["one", "two"],
    ["task", "--max-rounds", "3"],
    ["task", "--max-rounds", "-1"],
    ["task", "--budget-tokens", "0"],
    ["task", "--budget-tokens", "1.5"],
    ["task", "--budget-tokens", "9007199254740992"],
  ])("rejects invalid arguments %j", (...args) => {
    const result = invoke(args);
    expect(result.code).toBe(2);
    expect(JSON.parse(result.stderr)).toHaveProperty("error");
  });
});
