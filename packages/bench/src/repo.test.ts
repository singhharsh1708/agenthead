import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

let root: string;
let remote: string;
let spec: RepoSpec;
let scratch: string;
let set: string;
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-C", cwd, ...args], {
    encoding: "utf8",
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
afterAll(() => rm(root, { recursive: true, force: true }));
beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), "bench-repo-test-"));
  set = join(scratch, "tasks");
  await mkdir(join(set, "repair"), { recursive: true });
});
afterEach(() => rm(scratch, { recursive: true, force: true }));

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

it("shares a blobless bare mirror and pristine detached base, verifies the tree and removes metadata from copies", async () => {
  const task = await manifest();
  const cache = await RepoCache.create(join(scratch, "cache"));
  try {
    const first = await materializeRepo(task, cache);
    expect(await materializeRepo(task, cache)).toEqual(first);
    expect(git(first.mirror, "rev-parse", "--is-bare-repository")).toBe("true");
    expect(
      git(first.mirror, "config", "remote.origin.partialclonefilter"),
    ).toBe("blob:none");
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
  } finally {
    await cache.close();
  }
  expect(await readdir(join(scratch, "cache"))).toEqual([]);
});

it("overlays hidden additions, deletions and binary tests only on check copies, replacing edited base tests", async () => {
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
});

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

it("validates fail-to-pass and rejects base passes, fix failures, timeouts and hash mismatches", async () => {
  const task = await manifest();
  const results = await validateTasks(
    [
      task,
      { ...task, id: "always-pass", check: ["node", "-e", ""] },
      { ...task, id: "always-fail", check: ["node", "-e", "process.exit(1)"] },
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
    { cacheDir: join(scratch, "cache") },
  );
  expect(results).toMatchObject([
    { valid: true, base: "failed", fix: "passed" },
    { valid: false, base: "passed", fix: "passed" },
    { valid: false, base: "failed", fix: "failed" },
    { valid: false, base: "timeout", fix: "timeout" },
    { valid: false, error: expect.stringContaining("hash mismatch") },
  ]);
});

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
    expect(output.mock.calls.map(([arg]) => String(arg)).join("")).toContain(
      "| repair | failed | passed | yes |",
    );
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
