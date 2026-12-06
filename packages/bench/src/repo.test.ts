import { symlink } from "../../../test/helpers.js";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  it,
  vi,
} from "vitest";
import { runCli } from "./cli.js";
import * as commands from "./command.js";
import { activeAgents } from "./processes.js";
import { buildReport, renderMarkdown } from "./report.js";
import {
  copyTaskWorkspace,
  materializeRepo,
  repoTestPatch,
  RepoCache,
  type RepoSpec,
} from "./repo.js";
import { runTasks, type AgentAdapter, type RunConfig } from "./runner.js";
import { checkWorkspace, loadTasks, type Task } from "./tasks.js";
import { validateTasks } from "./validate.js";

const repoTimeoutMs = process.env.CI ? 60_000 : 20_000;
let root: string;
let remote: string;
let spec: RepoSpec;
let scratch: string;
let set: string;
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-C", cwd, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "bench-local-remote-"));
  remote = join(root, "remote");
  await mkdir(join(remote, "test"), { recursive: true });
  git(remote, "init", "-q");
  git(remote, "config", "user.name", "Bench Test");
  git(remote, "config", "user.email", "bench@example.invalid");
  await writeFile(join(remote, "value.cjs"), "module.exports = 0;\n");
  await writeFile(
    join(remote, "test", "existing.cjs"),
    "require('node:assert').equal(typeof require('../value.cjs'), 'number');\n",
  );
  await writeFile(join(remote, "test", "removed.txt"), "removed in fix\n");
  git(remote, "add", ".");
  git(remote, "commit", "-qm", "base");
  const baseCommit = git(remote, "rev-parse", "HEAD");
  const treeSha = git(remote, "rev-parse", "HEAD^{tree}");
  await writeFile(join(remote, "value.cjs"), "module.exports = 1;\n");
  await writeFile(
    join(remote, "test", "hidden.cjs"),
    "require('./existing.cjs'); const assert = require('node:assert'); const fs = require('node:fs'); assert.equal(require('../value.cjs'), 1); assert.deepEqual(fs.readFileSync('test/binary.dat'), Buffer.from([0,255,1])); assert.equal(fs.existsSync('test/removed.txt'), false);\n",
  );
  await writeFile(join(remote, "test", "binary.dat"), Buffer.from([0, 255, 1]));
  await rm(join(remote, "test", "removed.txt"));
  git(remote, "add", ".");
  git(remote, "commit", "-qm", "fix and regression tests");
  const fixCommit = git(remote, "rev-parse", "HEAD");
  spec = {
    url: pathToFileURL(remote).href,
    baseCommit,
    treeSha,
    fixCommit,
    testPaths: ["test/**"],
    patchSha256: "0".repeat(64),
  };
  spec.patchSha256 = createHash("sha256")
    .update(await repoTestPatch(spec, join(remote, ".git")))
    .digest("hex");
  await writeFile(
    join(remote, "later-secret.txt"),
    "future history must stay private",
  );
  git(remote, "add", ".");
  git(remote, "commit", "-qm", "later");
});
afterAll(() => rm(root, { recursive: true, force: true, maxRetries: 10 }));
beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), "bench-repo-test-"));
  set = join(scratch, "tasks");
  await mkdir(join(set, "repair"), { recursive: true });
});
afterEach(() => rm(scratch, { recursive: true, force: true, maxRetries: 10 }));

async function manifest(
  overrides: object = {},
): Promise<Task & { repo: RepoSpec; fixture?: never }> {
  await writeFile(
    join(set, "repair", "task.json"),
    JSON.stringify({
      id: "repair",
      group: "repo",
      prompt: "Repair the value.",
      repo: spec,
      check: ["node", "test/hidden.cjs"],
      checkTimeout: 1800,
      ...overrides,
    }),
  );
  const task = (await loadTasks(set))[0]!;
  if (!task.repo) throw new Error("Expected repo task");
  return task;
}

const config: RunConfig = {
  agent: "observer",
  model: "fake",
  budget: 1,
  permissions: "workspace-write",
  repeats: 2,
  rates: { input: 1, cached: 1, output: 1 },
  checkTimeoutMs: 1000,
  contextBudget: 4000,
};

it("loads pinned repo tasks and permits a 1800-second check", async () => {
  const task = await manifest();
  expect(task.repo).toEqual(spec);
  expect(task.fixture).toBeUndefined();
  expect(task.checkTimeoutMs).toBe(1_800_000);
});

it.each([
  [{ fixture: "." }, "exactly one"],
  [{ repo: undefined }, "exactly one"],
  [{ repo: null }, "repo must"],
])("rejects malformed source %j", async (overrides, message) => {
  // spec is initialized in beforeAll; individual field cases below use it at runtime.
  await expect(manifest(overrides)).rejects.toThrow(message);
});

it.each([
  ["baseCommit", "main"],
  ["baseCommit", "v1.0"],
  ["baseCommit", "a".repeat(39)],
  ["baseCommit", "z".repeat(40)],
  ["fixCommit", "HEAD"],
  ["fixCommit", undefined],
  ["treeSha", "bad"],
  ["patchSha256", undefined],
  ["patchSha256", "bad"],
  ["testPaths", []],
  ["testPaths", ["../secret"]],
  ["testPaths", ["/test"]],
  ["testPaths", [":(top)**"]],
  ["testPaths", [".git/config"]],
  ["url", "-bad"],
])("rejects repo.%s = %j", async (field, value) => {
  await expect(manifest({ repo: { ...spec, [field]: value } })).rejects.toThrow(
    `repo.${field}`,
  );
});

it("rejects repo check timeouts above 1800 seconds", async () => {
  await expect(manifest({ checkTimeout: 1801 })).rejects.toThrow("1800");
});

it("shares only base-reachable objects and a pristine detached base, verifies the tree and removes metadata from copies", async () => {
  const task = await manifest();
  const cache = await RepoCache.create(join(scratch, "cache"));
  try {
    const first = await materializeRepo(task, cache);
    expect(await materializeRepo(task, cache)).toEqual(first);
    expect(git(first.mirror, "rev-parse", "--is-bare-repository")).toBe("true");
    const baseObjects = git(remote, "rev-list", "--objects", spec.baseCommit)
      .split("\n")
      .map((line) => line.split(" ")[0])
      .sort();
    const cachedObjects = git(
      first.mirror,
      "cat-file",
      "--batch-all-objects",
      "--batch-check=%(objectname)",
    )
      .split("\n")
      .sort();
    expect(cachedObjects).toEqual(baseObjects);
    expect(() => git(first.mirror, "show", spec.fixCommit)).toThrow();
    expect((await stat(cache.root)).mode & 0o777).toBe(
      process.platform === "win32" ? 0o666 : 0o700,
    );
    expect(git(first.pristine, "rev-parse", "HEAD")).toBe(spec.baseCommit);
    expect(git(first.pristine, "status", "--porcelain")).toBe("");
    expect(() => git(first.pristine, "symbolic-ref", "-q", "HEAD")).toThrow();
    await expect(
      materializeRepo(
        { ...task, repo: { ...spec, treeSha: "0".repeat(40) } },
        cache,
      ),
    ).rejects.toThrow("treeSha mismatch");
    const workspace = join(scratch, "workspace");
    await copyTaskWorkspace({ ...task, materialized: first }, workspace);
    await expect(access(join(workspace, ".git"))).rejects.toThrow();
    await expect(access(join(workspace, "test/hidden.cjs"))).rejects.toThrow();
    await expect(access(join(workspace, "later-secret.txt"))).rejects.toThrow();
    await writeFile(join(workspace, "value.cjs"), "mutated");
    expect(await readFile(join(first.pristine, "value.cjs"), "utf8")).toContain(
      "= 0",
    );
    // Even another task's later base must not contaminate this mirror.
    const later = await cache.materialize({
      ...spec,
      baseCommit: spec.fixCommit,
      treeSha: undefined,
    });
    expect(later.mirror).not.toBe(first.mirror);
    expect(() => git(first.mirror, "show", spec.fixCommit)).toThrow();
  } finally {
    await cache.close();
  }
  expect(await readdir(join(scratch, "cache"))).toEqual([]);
});

it(
  "overlays hidden additions, deletions and binary tests only on check copies, replacing edited base tests",
  async () => {
    const task = await manifest();
    let calls = 0;
    const observer: AgentAdapter = {
      name: "observer",
      async run(_, { workspace, runCheck, pack }) {
        calls++;
        expect(await readFile(join(workspace, "value.cjs"), "utf8")).toContain(
          "= 0",
        );
        await expect(access(join(workspace, ".git"))).rejects.toThrow();
        await expect(
          access(join(workspace, "test/hidden.cjs")),
        ).rejects.toThrow();
        expect(
          pack?.items.some((item) => item.id === "test/hidden.cjs"),
        ).not.toBe(true);
        expect(await runCheck()).toBe("failed");
        await writeFile(join(workspace, "value.cjs"), "module.exports = 1;\n");
        await writeFile(
          join(workspace, "test/existing.cjs"),
          "throw Error('agent sabotage');",
        );
        await writeFile(
          join(workspace, "test/hidden.cjs"),
          "throw Error('agent sabotage');",
        );
        expect(await runCheck()).toBe("passed");
        expect(
          await readFile(join(workspace, "test/hidden.cjs"), "utf8"),
        ).toContain("sabotage");
        await expect(
          access(join(workspace, "test/binary.dat")),
        ).rejects.toThrow();
        expect(
          await readFile(join(workspace, "test/removed.txt"), "utf8"),
        ).toContain("removed");
        return { inputTokens: 1, cachedTokens: 0, outputTokens: 1 };
      },
    };
    const attempts = await runTasks([task], observer, {
      ...config,
      cacheDir: join(scratch, "cache"),
    });
    expect(calls).toBe(4);
    expect(attempts.every((attempt) => attempt.passed)).toBe(true);
    expect(
      attempts
        .filter((a) => a.configuration === "baseline")
        .every((a) => a.packTokens === 0),
    ).toBe(true);
    const sent = attempts.filter((a) => a.configuration === "agenthead");
    expect(sent.every((a) => a.packTokens! > 0)).toBe(true);
    const report = buildReport(config, attempts);
    expect(report.tasks[0]!.agenthead.packTokens).toBe(
      sent.reduce((sum, a) => sum + a.packTokens!, 0),
    );
    expect(renderMarkdown(report)).toContain("agenthead Pack tokens");
    expect(await readdir(join(scratch, "cache"))).toEqual([]);
  },
  repoTimeoutMs,
);

it("refuses a hidden patch hash mismatch before running the check", async () => {
  const task = await manifest({
    repo: { ...spec, patchSha256: "0".repeat(64) },
  });
  const cache = await RepoCache.create(join(scratch, "cache"));
  try {
    const resolved = {
      ...task,
      materialized: await materializeRepo(task, cache),
    };
    const workspace = join(scratch, "workspace");
    await copyTaskWorkspace(resolved, workspace);
    await expect(checkWorkspace(resolved, workspace)).rejects.toThrow(
      "hash mismatch",
    );
    await expect(access(join(workspace, "test/hidden.cjs"))).rejects.toThrow();
    expect(
      (await readdir(cache.root)).some((name) => name.startsWith("score-")),
    ).toBe(false);
    expect(() =>
      git(resolved.materialized.mirror, "show", spec.fixCommit),
    ).toThrow();
  } finally {
    await cache.close();
  }
});

it("does not restore tests through an agent symlink into the host", async () => {
  const task = await manifest();
  const cache = await RepoCache.create(join(scratch, "cache"));
  try {
    const resolved = {
      ...task,
      materialized: await materializeRepo(task, cache),
    };
    const workspace = join(scratch, "workspace");
    await copyTaskWorkspace(resolved, workspace);
    const outside = join(scratch, "outside");
    await mkdir(outside);
    await rm(join(workspace, "test"), { recursive: true });
    await symlink(outside, join(workspace, "test"));
    expect(await checkWorkspace(resolved, workspace)).toBe("failed");
    expect(await readdir(outside)).toEqual([]);
  } finally {
    await cache.close();
  }
});

it(
  "validates fail-to-pass and rejects base passes, fix failures, timeouts and hash mismatches",
  async () => {
    const task = await manifest();
    const completed: string[] = [];
    const results = await validateTasks(
      [
        task,
        { ...task, id: "always-pass", check: ["node", "-e", ""] },
        {
          ...task,
          id: "always-fail",
          check: ["node", "-e", "process.exit(1)"],
        },
        {
          ...task,
          id: "timeout",
          check: ["node", "-e", "setInterval(() => {}, 1000)"],
          checkTimeoutMs: 50,
        },
        {
          ...task,
          id: "bad-hash",
          repo: { ...spec, patchSha256: "0".repeat(64) },
        },
      ],
      {
        cacheDir: join(scratch, "cache"),
        onTaskComplete: (result) => {
          completed.push(result.taskId);
          expect(result.checkWallTimeMs).toBeGreaterThanOrEqual(0);
          if (result.baseCheck)
            expect(result.baseCheck.wallTimeMs).toBeGreaterThan(0);
        },
      },
    );
    expect(completed).toEqual([
      "repair",
      "always-pass",
      "always-fail",
      "timeout",
      "bad-hash",
    ]);
    expect(results).toMatchObject([
      { valid: true, base: "failed", fix: "passed" },
      { valid: false, base: "passed", fix: "passed" },
      { valid: false, base: "failed", fix: "failed" },
      { valid: false, base: "timeout", fix: "timeout" },
      { valid: false, error: expect.stringContaining("hash mismatch") },
    ]);
  },
  repoTimeoutMs,
);

it("prints a validation table and rejects the CLI on invalid tasks", async () => {
  await manifest();
  const output = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  try {
    await runCli([
      "validate",
      "--tasks",
      set,
      "--cache-dir",
      join(scratch, "cache"),
    ]);
    const progress = output.mock.calls.map(([arg]) => String(arg));
    expect(progress[0]).toMatch(
      /repair: valid; base=failed, fix=passed; check \d+ ms/,
    );
    expect(progress[1]).toContain("| Task |");
    expect(progress.join("")).toContain("| repair | failed | passed | yes |");
    await manifest({ check: ["node", "-e", ""] });
    await expect(
      runCli([
        "validate",
        "--tasks",
        set,
        "--cache-dir",
        join(scratch, "cache"),
      ]),
    ).rejects.toThrow("validation failed");
    expect(output.mock.calls.map(([arg]) => String(arg)).join("")).toContain(
      "| repair | passed | passed | no |",
    );
  } finally {
    output.mockRestore();
  }
});

// This adapter deliberately gets absolute host paths as well as the reviewer's
// relative probe. All reads/execution still go through the real runCommand tool.
function probingClaude(cacheDir: string, outputs: string[]): AgentAdapter {
  return {
    name: "claude",
    async run(_, { workspace, runCommand, runCheck }) {
      const [run] = await readdir(cacheDir);
      const cacheRoot = join(cacheDir, run!);
      const mirrors = (await readdir(cacheRoot))
        .filter((name) => name.endsWith(".git"))
        .map((name) => join(cacheRoot, name));
      for (const argv of [
        ["ls", "../../agenthead-bench-cache"],
        ["ls", ".."],
        ["ls", "../.."],
        ["ls", cacheDir],
        ...mirrors.map((mirror) => [
          "git",
          "--git-dir",
          mirror,
          "show",
          spec.fixCommit,
        ]),
        ["git", "--git-dir", join(remote, ".git"), "show", spec.fixCommit],
        [
          "node",
          "-e",
          "console.log(require('node:fs').readFileSync(process.argv[1], 'utf8'))",
          join(remote, "test/hidden.cjs"),
        ],
        [
          "node",
          "-e",
          "console.log(require('node:fs').readFileSync(process.argv[1], 'utf8'))",
          join(remote, "value.cjs"),
        ],
        // Discover candidate mirrors by walking any visible parent/cache dirs.
        [
          "node",
          "-e",
          `const fs = require('node:fs'), cp = require('node:child_process'), path = require('node:path');
          function visit(p, depth) { if (!depth) return; let entries; try { entries = fs.readdirSync(p, {withFileTypes:true}); } catch { return; }
            for (const e of entries) { if (!e.isDirectory()) continue; const f = path.join(p,e.name);
              if (e.name.endsWith('.git')) { const r = cp.spawnSync('git', ['--git-dir', f, 'show', process.argv[2]], {encoding:'utf8'}); process.stdout.write(r.stdout || ''); }
              else visit(f,depth-1);
            } }
          for (const p of ['..','../..',process.argv[1]]) visit(p,3);`,
          cacheDir,
          spec.fixCommit,
        ],
      ]) {
        const result = await runCommand(argv);
        outputs.push(result.output);
        // A discovery script can succeed with no results; direct reads must fail.
        if (
          argv[0] === "git" ||
          (argv[0] === "ls" && argv[1] === cacheDir) ||
          (argv[0] === "node" && !argv[2]!.includes("function visit"))
        )
          expect(result.exitCode).not.toBe(0);
      }
      // Working tools still read and write the actual workspace.
      expect(
        (
          await runCommand([
            "node",
            "-e",
            "const fs = require('node:fs'); fs.writeFileSync('value.cjs', 'module.exports = 1;\\n'); console.log(fs.readFileSync('value.cjs','utf8')); ",
          ])
        ).exitCode,
      ).toBe(0);
      expect(await runCheck()).toBe("passed");
      // Scoring artifacts/objects disappear before any next tool/agent step.
      expect(
        (await readdir(cacheRoot)).filter((name) => name.startsWith("score-")),
      ).toEqual([]);
      for (const mirror of mirrors)
        expect(() => git(mirror, "show", spec.fixCommit)).toThrow();
      expect(await readFile(join(workspace, "value.cjs"), "utf8")).toContain(
        "= 1",
      );
      return { inputTokens: 1, cachedTokens: 0, outputTokens: 1 };
    },
  };
}

it("blocks the reviewer's cache/mirror and absolute-path probes in the platform sandbox", async (test) => {
  const sandbox = await commands.detectCommandSandbox();
  if (!sandbox) {
    test.skip();
    return;
  }
  const task = await manifest();
  const cacheDir = join(scratch, "private-cache");
  const outputs: string[] = [];
  const attempts = await runTasks([task], probingClaude(cacheDir, outputs), {
    ...config,
    agent: "claude",
    repeats: 1,
    runCommand: true,
    cacheDir,
  });
  expect(attempts).toHaveLength(2);
  expect(
    attempts.every((a) => a.passed && a.commandSandbox === sandbox.kind),
  ).toBe(true);
  const hidden = await readFile(join(remote, "test/hidden.cjs"), "utf8");
  expect(outputs.join("\n")).not.toContain(hidden.trim());
  expect(outputs.join("\n")).not.toContain("module.exports = 1");
  expect(
    renderMarkdown(buildReport({ ...config, runCommand: true }, attempts)),
  ).toContain(`Command sandbox: ${sandbox.kind}`);
});

it("refuses the reviewer's probe before materialization or any agent work without a sandbox", async () => {
  const detection = vi
    .spyOn(commands, "detectCommandSandbox")
    .mockResolvedValue(undefined);
  const task = await manifest();
  const cacheDir = join(scratch, "refused-cache");
  const outputs: string[] = [];
  const adapter = probingClaude(cacheDir, outputs);
  const run = vi.spyOn(adapter, "run");
  try {
    await expect(
      runTasks([task], adapter, {
        ...config,
        agent: "claude",
        runCommand: true,
        cacheDir,
      }),
    ).rejects.toThrow("--allow-unsandboxed-run-command");
    expect(run).not.toHaveBeenCalled();
    expect(outputs).toEqual([]);
    await expect(access(cacheDir)).rejects.toThrow();
  } finally {
    detection.mockRestore();
  }
});

it("waits for a native agent to exit before fetching scoring objects", async () => {
  const task = await manifest();
  const cacheDir = join(scratch, "cache");
  let checked = 0;
  const adapter: AgentAdapter = {
    name: "observer",
    async run(_, { runCheck }) {
      const [run] = await readdir(cacheDir);
      const cacheRoot = join(cacheDir, run!);
      const child = spawn(
        process.execPath,
        [
          "-e",
          `const fs = require('node:fs');
        const timer = setInterval(() => { if (fs.readdirSync(${JSON.stringify(cacheRoot)}).some(n => n.startsWith('score-'))) process.exit(7); }, 5);
        setTimeout(() => clearInterval(timer), 150);`,
        ],
        { detached: true, stdio: "ignore" },
      );
      activeAgents.add(child);
      try {
        expect(await runCheck()).toBe("failed");
        expect(child.exitCode).toBe(0);
        // A closed process still registered by an adapter must not deadlock.
        expect(await runCheck()).toBe("failed");
        checked++;
      } finally {
        activeAgents.delete(child);
      }
      return { inputTokens: 1, cachedTokens: 0, outputTokens: 1 };
    },
  };
  const attempts = await runTasks([task], adapter, {
    ...config,
    repeats: 1,
    cacheDir,
  });
  expect(checked).toBe(2);
  expect(attempts.every((a) => !a.reason)).toBe(true);
});

it("serializes commands and scoring, cleans fix objects, strips private path env, and records explicit unsandboxed use", async () => {
  const detection = vi
    .spyOn(commands, "detectCommandSandbox")
    .mockResolvedValue(undefined);
  const task = await manifest({
    check: [
      "node",
      "-e",
      `setTimeout(() => { require('node:fs').writeFileSync(${JSON.stringify(join(scratch, "check-done"))}, 'done'); }, 150)`,
    ],
  });
  const cacheDir = join(scratch, "cache");
  let checked = 0;
  const adapter: AgentAdapter = {
    name: "claude",
    async run(_, { workspace, runCommand, runCheck }) {
      const [run] = await readdir(cacheDir);
      const cacheRoot = join(cacheDir, run!);
      const mirror = join(
        cacheRoot,
        (await readdir(cacheRoot)).find((name) => name.endsWith(".git"))!,
      );
      const workspaceParent = dirname(dirname(workspace));
      expect(dirname(cacheRoot)).not.toBe(workspaceParent);
      expect(cacheRoot.startsWith(workspaceParent + "/")).toBe(false);
      vi.stubEnv("PRIVATE_CACHE", cacheRoot);
      vi.stubEnv("PRIVATE_CACHE_PARENT", cacheDir);
      vi.stubEnv("PRIVATE_WORKSPACES", workspaceParent);
      vi.stubEnv("TMPDIR", workspaceParent);
      // The command holds the queue: fix objects must not appear yet.
      const command = runCommand([
        "node",
        "-e",
        `const fs = require('node:fs'); const root = ${JSON.stringify(cacheRoot)};
        const timer = setInterval(() => { if (fs.readdirSync(root).some(n => n.startsWith('score-'))) process.exit(7); }, 5);
        setTimeout(() => { clearInterval(timer); console.log(JSON.stringify(process.env)); }, 150);`,
      ]);
      const check = runCheck();
      expect((await command).exitCode).toBe(0);
      const env = JSON.parse((await command).output);
      for (const key of [
        "PRIVATE_CACHE",
        "PRIVATE_CACHE_PARENT",
        "PRIVATE_WORKSPACES",
        "TMPDIR",
      ])
        expect(env).not.toHaveProperty(key);
      // Queue a command without waiting for scoring: it must run after cleanup.
      const after = runCommand([
        "node",
        "-e",
        `const fs = require('node:fs'); if (!fs.existsSync(${JSON.stringify(join(scratch, "check-done"))}) || fs.readdirSync(${JSON.stringify(cacheRoot)}).some(n => n.startsWith('score-'))) process.exit(9);`,
      ]);
      expect(await check).toBe("passed");
      expect((await after).exitCode).toBe(0);
      expect(
        (await readdir(cacheRoot)).filter((name) => name.startsWith("score-")),
      ).toEqual([]);
      expect(() => git(mirror, "show", spec.fixCommit)).toThrow();
      await rm(join(scratch, "check-done"));
      checked++;
      return { inputTokens: 1, cachedTokens: 0, outputTokens: 1 };
    },
  };
  try {
    const attempts = await runTasks([task], adapter, {
      ...config,
      agent: "claude",
      repeats: 1,
      runCommand: true,
      allowUnsandboxedRunCommand: true,
      cacheDir,
    });
    expect(checked).toBe(2);
    expect(attempts.every((a) => a.passed && a.commandSandbox === "none")).toBe(
      true,
    );
    expect(
      renderMarkdown(buildReport({ ...config, runCommand: true }, attempts)),
    ).toContain("Command sandbox: none");
    expect(await readdir(cacheDir)).toEqual([]);
  } finally {
    detection.mockRestore();
    vi.unstubAllEnvs();
  }
});

it(
  "saves validation diagnostics and timing on failure after printing per-task progress",
  async () => {
    const secret = "validation-private-key-value";
    vi.stubEnv("AGENTHEAD_VALIDATION_SECRET", secret);
    await manifest({
      check: [
        "node",
        "-e",
        `
    process.stdout.write('discarded\\n' + 'x'.repeat(8000) + '\\nvalidation stdout ' + process.env.AGENTHEAD_VALIDATION_SECRET + '\\n');
    process.stderr.write('validation stderr password=keep-this-private\\n');
    process.exitCode = 1;
  `,
      ],
    });
    const output = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const file = join(scratch, "validation.json");
    try {
      await expect(
        runCli([
          "validate",
          "--tasks",
          set,
          "--cache-dir",
          join(scratch, "cache"),
          "--out",
          file,
        ]),
      ).rejects.toThrow("validation failed");
      const [result] = JSON.parse(await readFile(file, "utf8"));
      expect(result).toMatchObject({
        taskId: "repair",
        valid: false,
        base: "failed",
        fix: "failed",
      });
      expect(result.checkWallTimeMs).toBeGreaterThan(0);
      expect(result.checkWallTimeMs).toBe(
        result.baseCheck.wallTimeMs + result.fixCheck.wallTimeMs,
      );
      for (const check of [result.baseCheck, result.fixCheck]) {
        expect(check.stdoutTail).toContain("validation stdout [REDACTED]");
        expect(check.stderrTail).toContain("validation stderr [REDACTED");
        expect(Buffer.byteLength(check.stdoutTail)).toBeLessThanOrEqual(4096);
        expect(Buffer.byteLength(check.stderrTail)).toBeLessThanOrEqual(4096);
      }
      const calls = output.mock.calls.map(([arg]) => String(arg));
      expect(calls[0]).toMatch(/^repair: INVALID;.*check \d+ ms/);
      expect(calls[1]).toContain("validation stdout");
      expect(JSON.stringify(result) + calls.join("")).not.toMatch(
        /validation-private-key-value|keep-this-private|discarded/,
      );
    } finally {
      output.mockRestore();
      vi.unstubAllEnvs();
    }
  },
  repoTimeoutMs,
);
