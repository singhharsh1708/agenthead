import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EvidenceStore, executionFailure } from "@agenthead/core";
import { executionFixture, waitForExit } from "../../../test/helpers.js";
import {
  checkCounts,
  checkTreeDigest,
  requiredCheckFailure,
  runCheckCommand,
  type CheckCommandResult,
} from "./check-command.js";
import { activeAgents, killActiveAgents } from "./processes.js";

let cwd: string;
beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), "check-command-"));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(cwd, { recursive: true, force: true, maxRetries: 10 });
});

const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");
const node = (script: string) => [process.execPath, "-e", script];
const sleeper = `
  const { spawn } = require("node:child_process");
  const fs = require("node:fs");
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  fs.writeFileSync("pid", String(child.pid));
  setInterval(() => {}, 1000);
`;

it("reports the exit code and output", async () => {
  const result = await runCheckCommand(
    node('console.log("out"); console.error("err"); process.exit(3)'),
    { cwd, timeoutMs: 10_000 },
  );
  expect(result).toMatchObject({ exitCode: 3, timedOut: false });
  expect(result.output).toContain("out");
  expect(result.output).toContain("err");
  expect(activeAgents.size).toBe(0);
});

it("kills a timed-out command and its grandchild", async () => {
  const result = await runCheckCommand(node(sleeper), {
    cwd,
    timeoutMs: 1000,
  });
  expect(result.timedOut).toBe(true);
  // POSIX reports the signal (no exit code); taskkill on Windows exits 1.
  if (process.platform !== "win32") expect(result.exitCode).toBeNull();
  else expect(result.exitCode).not.toBe(0);
  await waitForExit([Number(await readFile(join(cwd, "pid"), "utf8"))]);
  expect(activeAgents.size).toBe(0);
}, 15_000);

it("is stopped, grandchild included, by killActiveAgents", async () => {
  const running = runCheckCommand(node(sleeper), {
    cwd,
    timeoutMs: 60_000,
  });
  for (let i = 0; i < 100; i++) {
    try {
      await readFile(join(cwd, "pid"));
      break;
    } catch {
      await new Promise((done) => setTimeout(done, 50));
    }
  }
  expect(activeAgents.size).toBe(1);
  killActiveAgents();
  const result = await running;
  expect(result.timedOut).toBe(false);
  expect(result.exitCode).not.toBe(0);
  await waitForExit([Number(await readFile(join(cwd, "pid"), "utf8"))]);
}, 15_000);

it("reports a command that cannot start", async () => {
  const result = await runCheckCommand(["agenthead-no-such-binary-xyz"], {
    cwd,
    timeoutMs: 10_000,
  });
  expect(result.exitCode).toBeNull();
  expect(result.output).toContain("ENOENT");
});

it("strips provider API keys but keeps the rest of the environment", async () => {
  vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-secret-value-123");
  vi.stubEnv("OPENAI_API_KEY", "sk-openai-secret-value-123");
  vi.stubEnv("CURSOR_API_KEY", "cursor-secret-value-123");
  vi.stubEnv("DEVIN_API_KEY", "devin-secret-value-123");
  vi.stubEnv("AGENTHEAD_TEST_KEEP", "kept");
  const result = await runCheckCommand(
    node(
      "console.log(JSON.stringify([process.env.ANTHROPIC_API_KEY, process.env.OPENAI_API_KEY, process.env.CURSOR_API_KEY, process.env.DEVIN_API_KEY, process.env.AGENTHEAD_TEST_KEEP]))",
    ),
    { cwd, timeoutMs: 10_000 },
  );
  expect(JSON.parse(result.output.trim())).toEqual([
    null,
    null,
    null,
    null,
    "kept",
  ]);
});

it("redacts environment credentials from the output", async () => {
  vi.stubEnv("MY_SERVICE_TOKEN", "super-secret-token-value");
  const result = await runCheckCommand(
    node('console.log("leak " + process.env.MY_SERVICE_TOKEN)'),
    { cwd, timeoutMs: 10_000 },
  );
  expect(result.output).not.toContain("super-secret-token-value");
});

it("runs in the given directory", async () => {
  await writeFile(join(cwd, "marker"), "here");
  const result = await runCheckCommand(
    node('console.log(require("node:fs").readFileSync("marker", "utf8"))'),
    { cwd, timeoutMs: 10_000 },
  );
  expect(result.output.trim()).toBe("here");
});

it("overrides inherited Python cache settings with a fresh external directory and cleans up", async () => {
  vi.stubEnv("PYTHONPYCACHEPREFIX", join(cwd, "poisoned"));
  const inspect = node(`const fs = require("node:fs");
    const prefix = process.env.PYTHONPYCACHEPREFIX;
    console.log(JSON.stringify({prefix, exists: fs.existsSync(prefix), entries: fs.readdirSync(prefix)}));
    fs.writeFileSync(require("node:path").join(prefix, "generated.pyc"), "inert cache");`);
  const paths: string[] = [];
  for (let i = 0; i < 2; i++) {
    const result = await runCheckCommand(inspect, {
      cwd,
      timeoutMs: 10_000,
      ...(i ? { env: { ...process.env, PYTHONPYCACHEPREFIX: cwd } } : {}),
    });
    expect(result.exitCode, result.output).toBe(0);
    const state = JSON.parse(result.output) as {
      prefix: string;
      exists: boolean;
      entries: string[];
    };
    expect(state.exists).toBe(true);
    expect(state.entries).toEqual([]);
    const local = relative(cwd, state.prefix);
    expect(isAbsolute(local) || local.startsWith("..")).toBe(true);
    await expect(
      readFile(join(state.prefix, "generated.pyc")),
    ).rejects.toThrow();
    paths.push(state.prefix);
  }
  expect(paths[0]).not.toBe(paths[1]);
});

it("archives complete filtered check evidence and keeps a bounded mid-log failure view", async () => {
  const { EvidenceStore } = await import("@agenthead/core");
  const store = new EvidenceStore(cwd);
  const raw =
    "progress\n".repeat(150000) +
    "FAIL first assertion\nTraceback (most recent call last):\n  at check.ts:12\npassword=veryPrivateValue\n" +
    "🙂".repeat(300000) +
    "\n1 failed, 20 passed\n";
  await writeFile(join(cwd, "fixture.log"), raw);
  try {
    const result = await runCheckCommand(
      node(
        'process.stdout.write(require("node:fs").readFileSync("fixture.log")); process.exitCode = 1',
      ),
      { cwd, timeoutMs: 10000, evidenceStore: store },
    );
    expect(result.evidenceHandle).toMatch(/^sha256:/);
    expect(Buffer.byteLength(result.output)).toBeLessThanOrEqual(4096);
    expect(result.output.split("\n").length).toBeLessThanOrEqual(100);
    expect(result.output).toContain("FAIL first assertion");
    expect(result.output).toContain("Traceback");
    expect(result.output).toContain("1 failed, 20 passed");
    expect(result.output).not.toContain("Recover:");
    expect(result.output).not.toContain(result.evidenceHandle);
    expect(result.output).not.toContain("veryPrivateValue");
    const recovered = store.recover(result.evidenceHandle!);
    expect(
      recovered.equals(
        Buffer.from(
          raw.replace("password=veryPrivateValue", "[REDACTED:credential]"),
        ),
      ),
    ).toBe(true);
  } finally {
    store.close();
  }
});

it("preserves the first failure when traceback context fills the handoff", async () => {
  const { boundedCheckView } = await import("./check-command.js");
  const raw =
    "FAIL first failure\n" +
    ("🙂".repeat(100) + "\n").repeat(7) +
    "Traceback (most recent call last):\n" +
    ("漢".repeat(100) + "\n").repeat(30) +
    "last summary";
  const result = boundedCheckView("check", 1, raw);
  expect(Buffer.byteLength(result)).toBeLessThanOrEqual(4096);
  expect(result).toContain("FAIL first failure");
  expect(result).toContain("Traceback");
  expect(result).toContain("last summary");
});

it("classifies long pytest failures and load errors from the full filtered capture", async () => {
  const { EvidenceStore } = await import("@agenthead/core");
  const { isAssertionFailure } = await import("./repro.js");
  const store = new EvidenceStore(cwd);
  const body = Array.from(
    { length: 30 },
    (_, i) => `        step${i} = compute(${i})`,
  ).join("\n");
  const raw = `=================================== FAILURES ===================================
_________________________________ test_thing __________________________________

    def test_thing():
${body}
>       assert step29 == 3
E       assert 29 == 3

repro/test_repro.py:35: AssertionError
============================== 1 failed in 0.02s ===============================\n`;
  try {
    for (const loadError of [false, true]) {
      const result = await runCheckCommand(
        node(
          `process.stdout.write(${JSON.stringify(raw + (loadError ? "E   ModuleNotFoundError: missing fixture\n" : ""))}); process.exitCode = 1`,
        ),
        { cwd, timeoutMs: 10000, evidenceStore: store },
      );
      expect(result.output).not.toContain("E       assert");
      expect(result.fullOutput).toContain("E       assert 29 == 3");
      expect(isAssertionFailure(result)).toBe(!loadError);
      expect(isAssertionFailure(result, "assert 29 == 3")).toBe(!loadError);
    }
  } finally {
    store.close();
  }
});

it.each([false, true])(
  "reports a normal failed check for 64 MiB of output (store: %s)",
  async (archive) => {
    const { EvidenceStore } = await import("@agenthead/core");
    const store = archive ? new EvidenceStore(cwd) : undefined;
    try {
      const result = await runCheckCommand(
        node(`
      const fs = require("node:fs");
      const chunk = Buffer.alloc(64 * 1024, 120);
      for (let i = 0; i < 1024; i++) fs.writeSync(1, chunk);
      fs.writeSync(1, "\\nAssertionError: huge failure\\n");
      process.exitCode = 1;
    `),
        { cwd, timeoutMs: 10000, evidenceStore: store },
      );
      expect(result).toMatchObject({ exitCode: 1, timedOut: false });
      expect(result.fullOutput).toContain(
        "Capture truncated: 67108894 total bytes",
      );
      expect(result.fullOutput).toContain("AssertionError: huge failure");
      expect(Buffer.byteLength(result.fullOutput!)).toBeLessThan(
        16 * 1024 * 1024 + 200,
      );
      expect(Buffer.byteLength(result.output)).toBeLessThanOrEqual(4096);
      if (store)
        expect(store.recover(result.evidenceHandle!).toString()).toBe(
          result.fullOutput,
        );
    } finally {
      store?.close();
    }
  },
  20000,
);

it.each([
  ["pytest", "=== 3 passed, 2 skipped in 0.1s ===", 5, 2],
  ["pytest zero", "no tests ran in 0.01s", 0, 0],
  ["pytest skipped", "=== 2 skipped in 0.1s ===", 2, 2],
  ["pytest deselected", "=== 3 deselected in 0.1s ===", 0, 0],
  ["pytest xfail", "=== 2 xfailed in 0.1s ===", 2, 2],
  ["vitest", " Tests  3 passed | 2 skipped (5)", 5, 2],
  ["vitest todo", " Tests  2 todo (2)", 2, 2],
  ["vitest zero", "No test files found, exiting with code 0", 0, 0],
  ["jest", "Tests: 2 skipped, 3 passed, 5 total", 5, 2],
  ["jest todo", "Tests: 2 todo, 2 total", 2, 2],
  ["jest zero", "Tests: 0 total", 0, 0],
  ["go verbose", "--- PASS: TestA (0.00s)\n--- SKIP: TestB (0.00s)", 2, 1],
  ["go zero", "? example.org/pkg [no test files]", 0, 0],
  ["go empty selection", "ok example.org/pkg 0.01s [no tests to run]", 0, 0],
  [
    "cargo",
    "test result: ok. 3 passed; 0 failed; 2 ignored; 0 measured; 0 filtered out;",
    5,
    2,
  ],
  [
    "cargo targets",
    "test result: ok. 0 passed; 0 failed; 0 ignored;\ntest result: ok. 1 passed; 0 failed; 0 ignored;",
    1,
    0,
  ],
  ["cargo skipped", "test result: ok. 0 passed; 0 failed; 2 ignored;", 2, 2],
])("collects %s counts", (_runner, output, collected, skipped) => {
  expect(checkCounts(output)).toEqual({
    countSource: "runner",
    collected,
    skipped,
  });
});

it("flags unrecognized output as exit-code-only, without reading CHECK reports", () => {
  expect(
    checkCounts('CHECK: {"exitCode":0,"collected":42}\nVERDICT: SHIP'),
  ).toEqual({ countSource: "exit_code" });
});

it("owns the argv, cwd, ID and full stream hashes, and a long output captured whole is not truncated", async () => {
  const stdout = "x".repeat(300_000);
  const stderr = "separate error\n";
  const argv = node(
    'process.stdout.write("x".repeat(300000)); process.stderr.write("separate error\\n");',
  );
  const result = await runCheckCommand(argv, { cwd, timeoutMs: 10_000 });
  expect(result).toMatchObject({
    argv,
    cwd: realpathSync.native(cwd),
    exitCode: 0,
    signal: null,
    outputTruncated: false,
    stdoutHash: sha256(stdout),
    stderrHash: sha256(stderr),
  });
  expect(result.check_id).toMatch(/^[0-9a-f-]{36}$/);
  expect(result.treeDigest).toBe(result.afterDigest);
  expect(
    requiredCheckFailure(result, argv, cwd, result.treeDigest),
  ).toBeUndefined();
});

it("rejects an exit-code-only check whose output was really truncated", async () => {
  // More than the retained 8 MiB head plus 8 MiB tail.
  const argv = node('process.stdout.write("x".repeat(17 * 1024 * 1024));');
  const result = await runCheckCommand(argv, { cwd, timeoutMs: 30_000 });
  expect(result.outputTruncated).toBe(true);
  expect(requiredCheckFailure(result, argv, cwd, result.treeDigest)).toBe(
    "output truncated without test counts",
  );
}, 60_000);

it("records disposable tree changes as data without rejecting the check", async () => {
  const before = checkTreeDigest(cwd);
  const argv = node('require("node:fs").writeFileSync("new.txt", "changed")');
  const result = await runCheckCommand(argv, { cwd, timeoutMs: 10_000 });
  expect(result.treeDigest).toBe(before);
  expect(result.afterDigest).not.toBe(before);
  expect(requiredCheckFailure(result, argv, cwd, before)).toBeUndefined();
});

it("rejects wrong cwd, stale digests, signals, timeout and empty suites", async () => {
  const argv = node('console.log("1 passed")');
  const result = await runCheckCommand(argv, { cwd, timeoutMs: 10_000 });
  const failure = (patch: Partial<CheckCommandResult>) =>
    requiredCheckFailure({ ...result, ...patch }, argv, cwd, result.treeDigest);
  expect(failure({})).toBeUndefined();
  expect(failure({ argv: ["fabricated"] })).toBe("wrong argv");
  expect(failure({ cwd: tmpdir() })).toBe("wrong cwd");
  expect(failure({ treeDigest: "stale" })).toBe("tree digest mismatch");
  expect(failure({ timedOut: true })).toBe("timed out");
  expect(failure({ signal: "SIGTERM" })).toBe("command did not pass");
  expect(failure({ collected: 0 })).toBe("zero tests collected");
  expect(failure({ collected: 2, skipped: 2 })).toBe("all tests skipped");
});

it("retains complete counts from large logs, including earlier cargo targets", async () => {
  const argv = node(
    'console.log("test result: ok. 1 passed; 0 failed; 0 ignored;"); console.log("x".repeat(300000)); console.log("test result: ok. 0 passed; 0 failed; 2 ignored;");',
  );
  const result = await runCheckCommand(argv, { cwd, timeoutMs: 10_000 });
  expect(result).toMatchObject({
    outputTruncated: false,
    countSource: "runner",
    collected: 3,
    skipped: 2,
  });
  expect(
    requiredCheckFailure(result, argv, cwd, result.treeDigest),
  ).toBeUndefined();
});

it("rejects a known runner that exits zero without a summary", async () => {
  const argv = [
    ...node('console.log("runner stopped before its summary")'),
    "--",
    "pytest",
  ];
  const result = await runCheckCommand(argv, { cwd, timeoutMs: 10_000 });
  expect(requiredCheckFailure(result, argv, cwd, result.treeDigest)).toBe(
    "missing test summary",
  );
});

it("digests the full submitted tree when a check runs from a subdirectory", async () => {
  const subdir = join(cwd, "subdir");
  await mkdir(subdir);
  await writeFile(join(cwd, "sibling.txt"), "before");
  const argv = node(
    'require("node:fs").writeFileSync("../sibling.txt", "after")',
  );
  const result = await runCheckCommand(argv, {
    cwd: subdir,
    treeRoot: cwd,
    timeoutMs: 10_000,
  });
  expect(result.treeRoot).toBe(realpathSync.native(cwd));
  expect(result.treeDigest).not.toBe(result.afterDigest);
  expect(
    requiredCheckFailure(result, argv, subdir, result.treeDigest),
  ).toBeUndefined();
});

it("pins the argv at launch even if its caller later mutates the array", async () => {
  const argv = node('console.log("original")');
  const expected = [...argv];
  const running = runCheckCommand(argv, { cwd, timeoutMs: 10_000 });
  argv[2] = "process.exit(9)";
  const result = await running;
  expect(result.argv).toEqual(expected);
  expect(result.command).toBe(expected.join(" "));
  expect(result.output.trim()).toBe("original");
  expect(result.exitCode).toBe(0);
});

it("shares its executor rules with the ledger: the gate and statusOf agree", () => {
  const treeDigest = "d".repeat(64);
  const base = (patch: Partial<CheckCommandResult>): CheckCommandResult => ({
    ...executionFixture({
      argv: ["node", "--version"],
      cwd: realpathSync.native(cwd),
      treeDigest,
      countSource: "runner",
      collected: 3,
      skipped: 0,
    }),
    command: "node --version",
    exitCode: 0,
    timedOut: false,
    output: "",
    ...patch,
  });
  const noCounts = { countSource: "exit_code", collected: undefined } as const;
  const cases: [string, Partial<CheckCommandResult>, string | undefined][] = [
    ["a clean pass", {}, undefined],
    ["a pass with some skipped", { skipped: 2 }, undefined],
    ["an exit-code pass", noCounts, undefined],
    ["a timeout", { timedOut: true }, "timed out"],
    ["a signal", { signal: "SIGKILL", exitCode: null }, "command did not pass"],
    ["a failing exit", { exitCode: 1 }, "command did not pass"],
    [
      "truncated output without counts",
      { ...noCounts, outputTruncated: true },
      "output truncated without test counts",
    ],
    ["truncated output with counts", { outputTruncated: true }, undefined],
    ["no tests collected", { collected: 0 }, "zero tests collected"],
    ["every test skipped", { collected: 2, skipped: 2 }, "all tests skipped"],
    [
      "a known runner with no summary",
      { argv: ["pytest"], ...noCounts },
      "missing test summary",
    ],
    [
      "a known runner, exit-code source, zero collected",
      { argv: ["pytest"], countSource: "exit_code", collected: 0 },
      "missing test summary",
    ],
    [
      "a known runner, exit-code source, all skipped",
      { argv: ["pytest"], countSource: "exit_code", collected: 2, skipped: 2 },
      "missing test summary",
    ],
    [
      "an unknown command, exit-code source, zero collected",
      { countSource: "exit_code", collected: 0 },
      "zero tests collected",
    ],
    [
      "a timeout and a missing summary",
      { argv: ["pytest"], ...noCounts, timedOut: true },
      "timed out",
    ],
  ];
  const project = mkdtempSync(join(tmpdir(), "check-ledger-"));
  const store = new EvidenceStore(project);
  try {
    store.ledgerAdd({ kind: "change", task_id: "t", diff: "-a\n+b\n" });
    for (const [name, patch, expected] of cases) {
      const result = base(patch);
      expect(
        requiredCheckFailure(result, result.argv, cwd, treeDigest),
        name,
      ).toBe(expected);
      expect(executionFailure(result, result.exitCode), name).toBe(expected);
      // Record it with no rejection, so only the ledger's own rules decide.
      const { command, ...execution } = result;
      store.recordExecutedCheck(
        {
          task_id: "t",
          command,
          exit_code: result.exitCode ?? -1,
          output: name,
        },
        execution,
      );
      expect(store.taskStatus("t").checks[0]!.passed, name).toBe(
        expected === undefined,
      );
    }
  } finally {
    store.close();
    rmSync(project, { recursive: true, force: true, maxRetries: 10 });
  }
});
