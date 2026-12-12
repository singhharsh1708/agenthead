import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EvidenceStore, type RoutingRole } from "@agenthead/core";
import type { AgentAdapter } from "./adapters.js";
import {
  globToRegExp,
  isAssertionFailure,
  modelKey,
  protectedMatcher,
  specConflict,
} from "./repro.js";
import { runTask, type RunTaskOptions } from "./run.js";

describe("repro helpers", () => {
  it("matches protected globs", () => {
    const match = protectedMatcher([
      "**/*.test.*",
      "test/**",
      "tests/*.py",
      "**/test_*.py",
    ]);
    expect(match("a.test.ts")).toBe(true);
    expect(match("src/deep/a.test.ts")).toBe(true);
    expect(match("test/x/y.txt")).toBe(true);
    expect(match("tests/a.py")).toBe(true);
    expect(match("tests/sub/a.py")).toBe(false);
    expect(match("pkg/test_a.py")).toBe(true);
    expect(match("src/value.ts")).toBe(false);
    expect(globToRegExp("a?.txt").test("ab.txt")).toBe(true);
    expect(globToRegExp("a?.txt").test("a/.txt")).toBe(false);
  });

  const failing = (output: string, exitCode: number | null = 1) => ({
    command: "x",
    exitCode,
    timedOut: false,
    output,
  });

  it.each([
    [
      "node:assert",
      "AssertionError [ERR_ASSERTION]: Expected values to be strictly equal",
    ],
    [
      "vitest, with a load-error phrase inside the message",
      " FAIL  a.test.ts > a\nAssertionError: expected 'Unexpected token' to be 'x'",
    ],
    [
      "pytest assert line",
      ">       assert f() == 2\nE       assert 1 == 2\nE        +  where 1 = f()",
    ],
    ["pytest AssertionError", "E   AssertionError: boom"],
    ["jest", "expect(received).toBe(expected) // Object.is equality"],
    [
      "rust assert_eq",
      "thread 'x' panicked at src/lib.rs:1:\nassertion `left == right` failed",
    ],
    ["rust assert!", "thread 'x' panicked\nassertion failed: x == 1"],
    ["go", "--- FAIL: TestX (0.00s)\n    x_test.go:9: got 1, want 2"],
    ["unittest", "AssertionError: 1 != 2"],
  ])("accepts an assertion failure: %s", (_name, output) => {
    expect(isAssertionFailure(failing(output))).toBe(true);
  });

  it.each([
    [
      "pytest AttributeError under an echoed assert",
      ">       assert foo.bar == 1\nE       AttributeError: module 'foo' has no attribute 'bar'",
    ],
    [
      "pytest NameError under an echoed assert",
      ">       assert helper() == 1\nE       NameError: name 'helper' is not defined",
    ],
    [
      "ENOENT with assert in the path",
      "Error: ENOENT: no such file or directory, open '/work/assert/data.json'",
    ],
    ["a path with assert and no marker", "failed in /work/assert/run.sh"],
    ["ModuleNotFoundError", "E   ModuleNotFoundError: No module named 'x'"],
    ["ImportError", "E   ImportError: cannot import name 'y'"],
    ["SyntaxError", "SyntaxError: Unexpected token '}'"],
    ["Cannot find module", "Error: Cannot find module './x.js'"],
    [
      "ERR_MODULE_NOT_FOUND",
      "Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/x.mjs'",
    ],
    ["vite import", "Error: Failed to resolve import './x' from 'a.test.ts'"],
    ["TypeScript", "a.ts(1,2): error TS2304: Cannot find name 'x'."],
    ["go build failure", "FAIL\tpkg [build failed]"],
    ["no tests", "No test files found"],
  ])("rejects a load or setup error: %s", (_name, output) => {
    expect(isAssertionFailure(failing(output))).toBe(false);
  });

  it("needs a failing, finished run and honors a custom pattern", () => {
    expect(isAssertionFailure(failing("AssertionError", 0))).toBe(false);
    expect(isAssertionFailure(failing("AssertionError", null))).toBe(false);
    expect(
      isAssertionFailure({ ...failing("AssertionError"), timedOut: true }),
    ).toBe(false);
    expect(isAssertionFailure(failing("mismatch on line 3"), "mismatch")).toBe(
      true,
    );
    // A custom pattern does not excuse a load error.
    expect(
      isAssertionFailure(failing("SyntaxError: mismatch"), "mismatch"),
    ).toBe(false);
  });

  it.each([
    ["opus", "claude-opus"],
    ["claude-opus-5-5", "claude-opus"],
    ["Claude-Opus-5-5[1m]", "claude-opus"],
    ["anthropic/claude-opus-5-5-20261101", "claude-opus"],
    ["us.anthropic.claude-sonnet-5-5-v1:0", "claude-sonnet"],
    ["claude-haiku-5-5", "claude-haiku"],
    ["gpt-6.1-sol", "gpt-6.1-sol"],
    ["openai/gpt-6.1-sol-latest", "gpt-6.1-sol"],
  ])("normalizes model %s", (model, key) => {
    expect(modelKey(model)).toBe(key);
  });

  it("reads the escape hatch", () => {
    expect(specConflict("done\nSPEC_CONFLICT: test wants 2, task says 3")).toBe(
      "test wants 2, task says 3",
    );
    expect(specConflict("no conflict here")).toBeUndefined();
  });
});

let cwd: string;
const git = (...args: string[]) =>
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@localhost",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd, encoding: "utf8" },
  ).trim();

beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), "conductor-repro-"));
  await writeFile(join(cwd, "value.txt"), "broken");
  await mkdir(join(cwd, "test"));
  await writeFile(join(cwd, "test", "existing.test.js"), "// original\n");
  execFileSync("git", ["init", "--quiet"], { cwd });
  git("add", ".");
  git("commit", "--quiet", "-m", "fixture");
});
afterEach(async () => {
  await rm(cwd, { recursive: true, force: true, maxRetries: 10 });
});

const usage = {
  inputTokens: 7,
  outputTokens: 3,
  cachedTokens: 0,
  cacheWriteTokens: 0,
};
const reproSource = (expected: string) =>
  `import assert from "node:assert";\nimport { readFileSync } from "node:fs";\nassert.strictEqual(readFileSync("value.txt", "utf8"), ${JSON.stringify(expected)});\n`;

interface Script {
  /** Expected value in each repro draft, in order; the last one repeats. */
  drafts?: string[];
  /** A second repro.* file next to the first. */
  extraFile?: boolean;
  /** Syntax-broken draft instead of an assertion. */
  brokenDraft?: boolean;
  /** The verifier's verdict; SHIP by default. */
  verdict?: string;
  /** Implementer behavior per call, in order; the last one repeats. */
  implement?: ((root: string) => Promise<string | void>)[];
}

function fake(script: Script = {}) {
  const prompts: { kind: string; prompt: string; model: string }[] = [];
  let drafts = 0;
  let implementations = 0;
  const adapter: AgentAdapter = {
    name: "fake",
    async run(options) {
      const kind = options.prompt.startsWith("Plan")
        ? "plan"
        : options.prompt.startsWith("Independently write")
          ? "author"
          : options.prompt.startsWith("Independently review")
            ? "review"
            : "implement";
      prompts.push({ kind, prompt: options.prompt, model: options.model! });
      let message = "ok";
      if (kind === "author") {
        const directory = /as (\.agenthead\/verify\/[^/]+)\/repro/.exec(
          options.prompt,
        )![1]!;
        await mkdir(join(options.cwd, directory), { recursive: true });
        const expected =
          script.drafts?.[Math.min(drafts++, script.drafts.length - 1)] ??
          "fixed";
        await writeFile(
          join(options.cwd, directory, "repro.mjs"),
          script.brokenDraft ? "this is not (valid" : reproSource(expected),
        );
        if (script.extraFile)
          await writeFile(
            join(options.cwd, directory, "repro.other.mjs"),
            reproSource("fixed"),
          );
        message = "Checks that value.txt is fixed.";
      } else if (kind === "implement") {
        const steps = script.implement ?? [
          (root) => writeFile(join(root, "value.txt"), "fixed"),
        ];
        const step = steps[Math.min(implementations++, steps.length - 1)]!;
        message = (await step(options.cwd)) ?? "implemented";
      } else if (kind === "review") {
        message = `Reviewed.\nCHECK: {"command":"node repro","exitCode":0,"output":"pass"}\nVERDICT: ${script.verdict ?? "SHIP"}`;
      }
      return {
        exitCode: 0,
        usage,
        changedFiles: [],
        timedOut: false,
        stdoutTail: "",
        stderrTail: "",
        finalMessage: message,
      };
    },
  };
  return { adapter, prompts };
}

const routeWith =
  (
    models: Record<RoutingRole, string> = {
      plan: "planner-model",
      implement: "implementer-model",
      verify: "verifier-model",
    },
  ) =>
  () =>
    (["plan", "implement", "verify"] as RoutingRole[]).map((role) => ({
      role,
      agent: "fake",
      model: models[role],
      effort: "high" as const,
      reason: "test",
      fallbacks: [],
    }));

const repro = (extra: Partial<NonNullable<RunTaskOptions["repro"]>> = {}) => ({
  command: [process.execPath, "{file}"],
  ...extra,
});

async function run(
  script: Script,
  options: Partial<RunTaskOptions> = {},
  models?: Record<RoutingRole, string>,
) {
  const { adapter, prompts } = fake(script);
  const store = new EvidenceStore(cwd);
  try {
    const summary = await runTask(
      { task: "Fix value", cwd, repro: repro(), ...options },
      {
        adapters: [adapter],
        routeTask: routeWith(models),
        routingConfig: {},
        store,
      },
    );
    return { summary, prompts, entries: store.ledgerEntries(summary.taskId) };
  } finally {
    store.close();
  }
}

describe("runTask with a required repro", () => {
  it("ships when the repro fails on base and passes after the change", async () => {
    const { summary, prompts, entries } = await run({});
    expect(summary.status).toBe("ship");
    expect(summary.reason).toContain("failed on base and passes after");
    expect(summary.repro).toMatchObject({
      outcome: "verified",
      regenerations: 0,
      author: { agent: "fake", model: "verifier-model" },
      base: { assertionFailure: true },
      after: { exitCode: 0 },
    });
    expect(summary.repro!.base!.exitCode).not.toBe(0);
    expect(summary.repro!.reproHash).toMatch(/^[0-9a-f]{64}$/);
    expect(summary.repro!.baseDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(summary.repro!.afterDigest).not.toBe(summary.repro!.baseDigest);
    expect(summary.repro!.baseHead).toBe(git("rev-parse", "HEAD"));
    expect(summary.attempts.filter((a) => a.purpose === "repro")).toHaveLength(
      1,
    );
    // The author and the implementer are different models.
    const author = prompts.find((p) => p.kind === "author")!;
    const implement = prompts.find((p) => p.kind === "implement")!;
    expect(author.model).not.toBe(implement.model);
    expect(implement.prompt).toContain("SPEC_CONFLICT");
    expect(implement.prompt).toContain("assert.strictEqual");
    // The ledger holds the base failure, the after pass and the repro bytes.
    const checks = entries.filter(
      (entry) => entry.kind === "check" && entry.provenance === "executed",
    );
    expect(checks.map((c) => c.exit_code === 0)).toEqual([false, true]);
    expect(checks[0]!.text).toContain("repro on base");
    expect(checks[1]!.text).toContain("repro after the change");
    const fact = entries.find((entry) =>
      entry.text?.includes('"event":"repro"'),
    );
    const recorded = JSON.parse(fact!.text!) as {
      files: { content: string; sha256: string }[];
    };
    expect(recorded.files[0]!.content).toBe(reproSource("fixed"));
    expect(summary.ledger.verified).toBe(true);
    // The project keeps a copy of the repro for evidence.
    expect(await readFile(join(cwd, summary.repro!.reproPath!), "utf8")).toBe(
      reproSource("fixed"),
    );
  });

  it("rejects a repro that already passes on base, then accepts a regenerated one", async () => {
    const { summary, prompts, entries } = await run({
      drafts: ["broken", "fixed"],
    });
    expect(summary.status).toBe("ship");
    expect(summary.repro).toMatchObject({
      outcome: "verified",
      regenerations: 1,
    });
    const retry = prompts.filter((p) => p.kind === "author")[1]!;
    expect(retry.prompt).toContain("passed on the base project");
    expect(
      entries.filter((entry) => entry.text?.startsWith("repro_invalid")),
    ).toHaveLength(1);
  });

  it("stops with repro_invalid when every draft passes on base", async () => {
    const { summary, prompts } = await run({ drafts: ["broken"] });
    expect(summary.status).toBe("block");
    expect(summary.reason).toMatch(/^repro_invalid: /);
    expect(summary.reason).toContain("passed on the base project");
    expect(summary.repro).toMatchObject({
      outcome: "repro_invalid",
      regenerations: 3,
    });
    expect(prompts.filter((p) => p.kind === "author")).toHaveLength(3);
    expect(prompts.some((p) => p.kind === "implement")).toBe(false);
  });

  it("rejects a draft that fails on base without an assertion", async () => {
    const { summary } = await run({ brokenDraft: true });
    expect(summary.status).toBe("block");
    expect(summary.reason).toContain("without an assertion failure");
    expect(summary.repro!.outcome).toBe("repro_invalid");
  });

  it("rejects a change after which the repro still fails", async () => {
    const { summary, prompts } = await run(
      {
        implement: [
          (root) => writeFile(join(root, "value.txt"), "still wrong"),
        ],
      },
      { maxRounds: 0 },
    );
    expect(summary.status).toBe("block");
    expect(summary.reason).toMatch(/^repro_failed_after: /);
    expect(summary.repro).toMatchObject({
      outcome: "repro_failed_after",
      after: { exitCode: 1 },
    });
    // The independent reviewer is never asked to bless it.
    expect(prompts.some((p) => p.kind === "review")).toBe(false);
  });

  it("sends a failing repro back to the implementer as a fix round", async () => {
    const { summary, prompts } = await run({
      implement: [
        (root) => writeFile(join(root, "value.txt"), "still wrong"),
        (root) => writeFile(join(root, "value.txt"), "fixed"),
      ],
    });
    expect(summary.status).toBe("ship");
    expect(summary.fixRounds).toBe(1);
    expect(prompts.filter((p) => p.kind === "implement")[1]!.prompt).toContain(
      "still fails after the change",
    );
  });

  it("blocks an implementer that edits a protected test", async () => {
    const { summary, entries, prompts } = await run({
      implement: [
        async (root) => {
          await writeFile(join(root, "value.txt"), "fixed");
          await writeFile(
            join(root, "test", "existing.test.js"),
            "// weakened\n",
          );
        },
      ],
    });
    expect(summary.status).toBe("block");
    expect(summary.reason).toMatch(/^blocked_protected_edit: /);
    expect(summary.reason).toContain("test/existing.test.js");
    expect(summary.reason).toContain("--allow-test-edits");
    expect(summary.repro).toMatchObject({
      outcome: "blocked_protected_edit",
      protectedEdits: ["test/existing.test.js"],
    });
    expect(prompts.some((p) => p.kind === "review")).toBe(false);
    const evidence = entries.find((entry) =>
      entry.text?.includes("blocked_protected_edit"),
    );
    expect(JSON.parse(evidence!.text!)).toMatchObject({
      files: [{ path: "test/existing.test.js", after: expect.any(String) }],
    });
  });

  it("blocks deleting a protected test but allows adding a new one", async () => {
    const deleted = await run({
      implement: [
        async (root) => {
          await writeFile(join(root, "value.txt"), "fixed");
          await rm(join(root, "test", "existing.test.js"));
        },
      ],
    });
    expect(deleted.summary.reason).toMatch(/^blocked_protected_edit: /);
    expect(
      deleted.entries.find((e) => e.text?.includes("blocked_protected_edit"))!
        .text,
    ).toContain('"after":"deleted"');
    git("checkout", "--", ".");
    await writeFile(join(cwd, "value.txt"), "broken");
    const added = await run({
      implement: [
        async (root) => {
          await writeFile(join(root, "value.txt"), "fixed");
          await writeFile(join(root, "test", "new.test.js"), "// new\n");
        },
      ],
    });
    expect(added.summary.status).toBe("ship");
  });

  it("records protected edits as evidence under allowTestEdits", async () => {
    const { summary, entries } = await run(
      {
        implement: [
          async (root) => {
            await writeFile(join(root, "value.txt"), "fixed");
            await writeFile(
              join(root, "test", "existing.test.js"),
              "// edited\n",
            );
          },
        ],
      },
      { repro: repro({ allowTestEdits: true }) },
    );
    expect(summary.status).toBe("ship");
    expect(summary.repro).toMatchObject({
      outcome: "verified",
      allowedProtectedEdits: ["test/existing.test.js"],
    });
    expect(
      entries.some((entry) => entry.text?.includes("protected_edit_allowed")),
    ).toBe(true);
  });

  it("honors configured protected globs", async () => {
    const { summary } = await run(
      {
        implement: [
          async (root) => {
            await writeFile(join(root, "value.txt"), "fixed");
            await writeFile(
              join(root, "test", "existing.test.js"),
              "// edited\n",
            );
          },
        ],
      },
      { repro: repro({ protectedGlobs: ["value.*"] }) },
    );
    // The test directory is no longer protected, but value.txt is.
    expect(summary.status).toBe("block");
    expect(summary.repro!.protectedEdits).toEqual(["value.txt"]);
  });

  it("stops on spec_conflict without running the reviewer", async () => {
    const { summary, prompts } = await run({
      implement: [async () => "SPEC_CONFLICT: the test wants the opposite"],
    });
    expect(summary.status).toBe("block");
    expect(summary.reason).toBe(
      "spec_conflict: the implementer says the repro contradicts the task: the test wants the opposite",
    );
    expect(summary.repro!.outcome).toBe("spec_conflict");
    expect(prompts.some((p) => p.kind === "review")).toBe(false);
  });

  it("fails a run whose implementer edits the repro in the project", async () => {
    const { summary } = await run({
      implement: [
        async (root) => {
          await writeFile(join(root, "value.txt"), "fixed");
          const directory = join(root, ".agenthead", "verify");
          const [task] = (await import("node:fs")).readdirSync(directory);
          await writeFile(join(directory, task!, "repro.mjs"), "// passes\n");
        },
      ],
    });
    expect(summary.status).toBe("failed");
    expect(summary.reason).toContain("protected .agenthead storage");
  });

  it("requires a verifier model different from the implementer", async () => {
    // Different agents running the same model: independent by agent, not by model.
    const shared = () =>
      (["plan", "implement", "verify"] as RoutingRole[]).map((role) => ({
        role,
        agent: role === "verify" ? "second" : "fake",
        model: "one-model",
        effort: "high" as const,
        reason: "test",
        fallbacks: [],
      }));
    const attempt = async (
      extra: Partial<NonNullable<RunTaskOptions["repro"]>>,
    ) => {
      const first = fake();
      const second = fake();
      const store = new EvidenceStore(cwd);
      try {
        return await runTask(
          { task: "Fix value", cwd, repro: repro(extra) },
          {
            adapters: [first.adapter, { ...second.adapter, name: "second" }],
            routeTask: shared,
            routingConfig: {},
            store,
          },
        );
      } finally {
        store.close();
      }
    };
    const strict = await attempt({});
    expect(strict.status).toBe("failed");
    expect(strict.reason).toContain("different agent/model verifier");
    const relaxed = await attempt({ requireDistinctModel: false });
    expect(relaxed.status).toBe("ship");
  });

  it("fails the gate on a suite that regresses", async () => {
    const suite = join(cwd, "suite.mjs");
    await writeFile(
      suite,
      'import { readFileSync } from "node:fs";\nprocess.exit(readFileSync("value.txt", "utf8") === "fixed" ? 1 : 0);\n',
    );
    git("add", ".");
    git("commit", "--quiet", "-m", "suite");
    const { summary } = await run(
      {},
      {
        maxRounds: 0,
        repro: repro({ regressionCommand: [process.execPath, "suite.mjs"] }),
      },
    );
    expect(summary.status).toBe("block");
    expect(summary.reason).toMatch(/^regression: /);
    expect(summary.repro!.regression).toEqual({ base: 0, after: 1 });
  });

  it("rejects a draft with more than one repro file", async () => {
    const { summary } = await run({ extraFile: true });
    expect(summary.status).toBe("block");
    expect(summary.reason).toContain("More than one repro.* file");
    expect(summary.repro!.outcome).toBe("repro_invalid");
  });

  it("removes a stale repro directory before the base suite runs", async () => {
    const stale = join(cwd, ".agenthead", "verify", "stale-task");
    await mkdir(stale, { recursive: true });
    await writeFile(join(stale, "repro.mjs"), "// left over\n");
    await writeFile(
      join(cwd, "suite.mjs"),
      'import { existsSync } from "node:fs";\nprocess.exit(existsSync(".agenthead/verify/stale-task") ? 1 : 0);\n',
    );
    const { summary } = await run(
      {},
      {
        taskId: "stale-task",
        repro: repro({ regressionCommand: [process.execPath, "suite.mjs"] }),
      },
    );
    // With the stale file in the base copy the suite would fail there and the
    // comparison would be skipped.
    expect(summary.repro!.regression).toEqual({ base: 0, after: 0 });
    expect(summary.status).toBe("ship");
  });

  it("leaves the repro in the project only after a SHIP", async () => {
    const directory = join(cwd, ".agenthead", "verify");
    const shipped = await run({}, { taskId: "kept" });
    expect(shipped.summary.status).toBe("ship");
    await readFile(join(directory, "kept", "repro.mjs"), "utf8");
    await writeFile(join(cwd, "value.txt"), "broken");
    const blocked = await run(
      {
        implement: [
          (root) => writeFile(join(root, "value.txt"), "still wrong"),
        ],
      },
      { taskId: "dropped", maxRounds: 0 },
    );
    expect(blocked.summary.status).toBe("block");
    await expect(
      readFile(join(directory, "dropped", "repro.mjs"), "utf8"),
    ).rejects.toThrow();
    // The repro is still recoverable from the ledger.
    expect(
      blocked.entries.some((entry) => entry.text?.includes('"event":"repro"')),
    ).toBe(true);
  });

  it("lets an implementer keep editing a test file it created in this run", async () => {
    const { summary } = await run({
      implement: [
        async (root) => {
          await writeFile(join(root, "value.txt"), "still wrong");
          await writeFile(join(root, "test", "mine.test.js"), "// v1\n");
        },
        async (root) => {
          await writeFile(join(root, "value.txt"), "fixed");
          await writeFile(join(root, "test", "mine.test.js"), "// v2\n");
        },
      ],
    });
    expect(summary.status).toBe("ship");
    expect(summary.fixRounds).toBe(1);
    expect(summary.repro!.protectedEdits).toBeUndefined();
  });

  it("treats a model alias as the implementer's model", async () => {
    const { summary } = await run(
      {},
      {},
      {
        plan: "planner-model",
        implement: "opus",
        verify: "anthropic/claude-opus-5-5-20261101",
      },
    );
    expect(summary.status).toBe("failed");
    expect(summary.reason).toContain("different agent/model verifier");
  });

  it("rejects invalid options and self-verification", async () => {
    const { adapter } = fake();
    const deps = {
      adapters: [adapter],
      routeTask: routeWith(),
      routingConfig: {},
    };
    await expect(
      runTask(
        { task: "x", cwd, repro: { command: [process.execPath, "nofile"] } },
        deps,
      ),
    ).rejects.toThrow("{file}");
    await expect(
      runTask(
        { task: "x", cwd, repro: repro() },
        { ...deps, verificationMode: "self" },
      ),
    ).rejects.toThrow("independent verification");
  });

  it("does not let a passing repro run stand in for a required check that never ran", async () => {
    // The repro runs as an executor check and passes, then the verifier blocks
    // before the conductor gets to the required check.
    const { summary, entries } = await run(
      { verdict: "BLOCK" },
      { requiredChecks: [[process.execPath, "-e", 'console.log("1 passed")']] },
    );
    expect(summary.status).toBe("block");
    // Only the repro ran; the required check never did.
    expect(entries.filter((e) => e.text?.includes("required check"))).toEqual(
      [],
    );
    expect(summary.ledger.verified).toBe(false);
    expect(summary.ledger.reasons.join("\n")).toContain(
      "has no passing conductor run",
    );
    const store = new EvidenceStore(cwd);
    try {
      // The repro alone would satisfy the strict rule.
      expect(
        store.taskStatus(summary.taskId, { requireExecutor: true }).verified,
      ).toBe(true);
    } finally {
      store.close();
    }
  });

  it("leaves runs without repro unchanged", async () => {
    const { summary, prompts } = await run({}, { repro: undefined });
    expect(summary.status).toBe("ship");
    expect(summary.repro).toBeUndefined();
    expect(prompts.map((p) => p.kind)).toEqual(["plan", "implement", "review"]);
    expect(summary.attempts.some((a) => a.purpose)).toBe(false);
  });
});
