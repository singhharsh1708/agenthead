import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { classifyTask, routeTask } from "@agenthead/core";
import {
  CommandAgentAdapter,
  type AgentAdapter,
  type RunOptions,
  type RunResult,
} from "./adapters.js";
import { owns, validateOwnership } from "./ownership.js";
import {
  runParallel,
  type ParallelOptions,
  type ParallelPart,
} from "./parallel.js";

let repo: string;
let seen: string[];
const git = (cwd: string, ...args: string[]) =>
  execFileSync(
    "git",
    ["-c", "commit.gpgSign=false", "-c", "core.hooksPath=/dev/null", ...args],
    { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  ).trim();
const write = (cwd: string, path: string, content = "worker\n") => {
  mkdirSync(dirname(join(cwd, path)), { recursive: true });
  writeFileSync(join(cwd, path), content);
};
const success = (): RunResult => ({
  exitCode: 0,
  changedFiles: [],
  stdoutTail: "",
  stderrTail: "",
  finalMessage: "",
  timedOut: false,
});
const part = (id: string, ownedPaths = [`${id}.txt`]): ParallelPart => ({
  id,
  prompt: `Implement ${id}`,
  ownedPaths,
});
function adapter(
  run: (request: RunOptions) => Promise<RunResult>,
): AgentAdapter {
  return {
    name: "fake",
    run: async (request) => {
      seen.push(request.cwd);
      return run(request);
    },
  };
}
function options(agent: AgentAdapter, concurrency = 3): ParallelOptions {
  return {
    cwd: repo,
    agents: [agent],
    route: {
      role: "implement",
      agent: agent.name,
      model: "fake-model",
      effort: "low",
      reason: "test",
      fallbacks: [],
    },
    concurrency,
  };
}
function clean(): void {
  expect(
    git(repo, "worktree", "list", "--porcelain").match(/^worktree /gm),
  ).toHaveLength(1);
  for (const path of seen) expect(existsSync(path), path).toBe(false);
  expect(existsSync(join(repo, ".git/agenthead-parallel.lock"))).toBe(false);
  expect(git(repo, "status", "--porcelain")).toBe("");
}
beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "agenthead-parallel-test-"));
  seen = [];
  git(repo, "init", "-b", "main");
  // Persist this setting: conductor intentionally strips GIT_* overrides.
  git(repo, "config", "core.autocrlf", "false");
  git(repo, "config", "user.name", "Fixture");
  git(repo, "config", "user.email", "fixture@example.invalid");
  write(repo, "seed.txt", "seed\n");
  git(repo, "add", ".");
  git(repo, "commit", "-m", "Initial");
});
afterEach(() => {
  for (const path of seen)
    rmSync(dirname(path), { recursive: true, force: true, maxRetries: 10 });
  rmSync(repo, { recursive: true, force: true, maxRetries: 10 });
});

describe("ownership", () => {
  it.each([
    ["src/**", "src/new.ts"],
    ["src/**/*.ts", "src/*.ts"],
    ["src/**/*.ts", "src/deep/new.*"],
    ["**/test?.[jt]s", "test1.ts"],
    ["src", "src/nested/**"],
    ["src/", "src/new.ts"],
    ["new/*.ts", "new/a*"],
    ["[!a]*.ts", "b.ts"],
    ["[a-z].ts", "[m-z].ts"],
  ])(
    "refuses intersecting patterns %s and %s before starting an agent",
    async (a, b) => {
      const run = vi.fn(async () => success());
      await expect(
        runParallel([part("a", [a]), part("b", [b])], options(adapter(run))),
      ).rejects.toThrow(/Overlapping ownership.*a.*b/);
      expect(run).not.toHaveBeenCalled();
      clean();
    },
  );
  it("accepts disjoint globs and uses the same semantics to check files", () => {
    validateOwnership([
      part("a", ["src/a*.ts"]),
      part("b", ["src/b*.ts"]),
      part("c", ["src/**/*.js"]),
    ]);
    expect(owns(["src/**/*.ts"], "src/a.ts")).toBe(true);
    expect(owns(["src/**/*.ts"], "src/deep/a.ts")).toBe(true);
    expect(owns(["src/*.ts"], "src/deep/a.ts")).toBe(false);
    expect(owns(["src"], "src-other/a.ts")).toBe(false);
    expect(owns(["**"], "../outside")).toBe(false);
    expect(owns(["[!a].ts"], "a.ts")).toBe(false);
    expect(owns(["[!a].ts"], "b.ts")).toBe(true);
    expect(owns(["src/"], "src/.hidden")).toBe(true);
  });
  it.each([
    "../a",
    "/a",
    "src/../a",
    ".git/config",
    "src//a",
    "{a,b}.ts",
    "src/**x",
    "src/[z-a]",
    "src/[a",
    "!a",
    "C:/a",
  ])("rejects invalid or unsupported ownership %s", (path) => {
    expect(() => validateOwnership([part("a", [path])])).toThrow();
  });
  it("refuses empty splits, duplicate ids and empty ownership", () => {
    expect(() => validateOwnership([])).toThrow(/at least one/);
    expect(() => validateOwnership([part("a"), part("a")])).toThrow(
      /duplicate/,
    );
    expect(() => validateOwnership([part("parser"), part("Parser")])).toThrow(
      /duplicate part id "Parser"/,
    );
    expect(() => validateOwnership([part("a", [])])).toThrow(/ownedPaths/);
  });
});

describe("parallel worktrees", () => {
  it("accepts an implement decision from real routing with the native Claude adapter name", async () => {
    const task = "Implement CSV export";
    const route = routeTask({
      task,
      taskClass: classifyTask(task).class,
      agents: [{ agent: "claude-code" }, { agent: "codex" }],
    }).find((decision) => decision.role === "implement")!;
    expect(route.agent).toBe("claude-code");
    const run = vi.fn(async (request: RunOptions) => {
      write(request.cwd, "a.txt");
      return success();
    });
    const claude = { ...adapter(run), name: "claude" };
    const report = await runParallel([part("a")], {
      ...options(claude),
      route,
      timeoutMs: 1000,
      env: { AGENTHEAD_WORKER_TEST: "yes" },
    });
    expect(report.status).toBe("merged");
    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({
        model: route.model,
        effort: route.effort,
        permissions: "workspace-write",
        timeoutMs: 1000,
        env: { AGENTHEAD_WORKER_TEST: "yes" },
      }),
    );
    clean();
  });
  it("runs three agents concurrently from one snapshot and merges in plan order", async () => {
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    const branches: string[] = [];
    const initial = git(repo, "rev-parse", "HEAD");
    const fake = adapter(async (request) => {
      expect(request.model).toBe("fake-model");
      expect(request.effort).toBe("low");
      expect(request.prompt).toContain("File ownership");
      expect(git(request.cwd, "rev-parse", "HEAD")).toBe(initial);
      branches.push(git(request.cwd, "branch", "--show-current"));
      if (branches.length === 3) release();
      await barrier;
      const id = basename(request.cwd);
      write(request.cwd, `${id}.txt`, id);
      return success();
    });
    const report = await runParallel(
      [part("a"), part("b"), part("c")],
      options(fake),
    );
    expect(new Set(seen).size).toBe(3);
    expect(new Set(branches).size).toBe(3);
    expect(report.status).toBe("merged");
    expect(report.merged).toEqual(["a", "b", "c"]);
    expect(
      git(
        repo,
        "log",
        "--first-parent",
        "--format=%s",
        "--reverse",
        `${initial}..HEAD`,
      ).split("\n"),
    ).toEqual(report.parts.map((p) => `Merge ${p.branch}`));
    for (const id of ["a", "b", "c"])
      expect(readFileSync(join(repo, `${id}.txt`), "utf8")).toBe(id);
    expect(git(repo, "branch", "--list", "agenthead/parallel-*")).toBe("");
    expect(report.cleanupErrors).toEqual([]);
    clean();
  });
  it("merges the audited commit when a later agent rewrites another part's branch", async () => {
    const initial = git(repo, "rev-parse", "HEAD");
    let auditedCommit: string | undefined;
    let injectedCommit: string | undefined;
    const fake = adapter(async ({ cwd }) => {
      const id = basename(cwd);
      if (id === "b") {
        // With one worker, a has finished its audit and commit before b starts.
        const target = git(seen[0]!, "symbolic-ref", "HEAD");
        auditedCommit = git(cwd, "rev-parse", target);
        git(cwd, "reset", "--hard", auditedCommit);
        write(cwd, "injected.txt", "unaudited change\n");
        git(cwd, "add", ".");
        git(cwd, "commit", "-m", "Inject outside a's ownership");
        injectedCommit = git(cwd, "rev-parse", "HEAD");
        git(cwd, "update-ref", target, injectedCommit, auditedCommit);
        expect(git(seen[0]!, "rev-parse", "HEAD")).toBe(injectedCommit);
        git(cwd, "reset", "--hard", initial);
      }
      write(cwd, `${id}.txt`, id);
      return success();
    });
    const report = await runParallel([part("a"), part("b")], options(fake, 1));
    expect(report.status).toBe("merged");
    expect(report.parts[0]?.commit).toBe(auditedCommit);
    expect(report.merged).toEqual(["a", "b"]);
    expect(existsSync(join(repo, "injected.txt"))).toBe(false);
    expect(git(repo, "rev-list", "HEAD").split("\n")).not.toContain(
      injectedCommit,
    );
    for (const id of ["a", "b"])
      expect(readFileSync(join(repo, `${id}.txt`), "utf8")).toBe(id);
    expect(git(repo, "branch", "--list", "agenthead/parallel-*")).toBe("");
    expect(report.cleanupErrors).toEqual([]);
    clean();
  });
  it("respects the concurrency limit and selects each part's adapter", async () => {
    let active = 0;
    let maximum = 0;
    const run = async (request: RunOptions) => {
      active++;
      maximum = Math.max(maximum, active);
      await new Promise((resolve) => setTimeout(resolve, 20));
      write(request.cwd, `${basename(request.cwd)}.txt`);
      active--;
      return success();
    };
    const fake = adapter(run);
    const other = { ...adapter(run), name: "other" };
    const otherRun = vi.spyOn(other, "run");
    const opts = options(fake, 2);
    opts.agents = [fake, other];
    const report = await runParallel(
      [
        part("a"),
        part("b"),
        { ...part("c"), route: { ...opts.route, agent: "other" } },
      ],
      opts,
    );
    expect(report.status).toBe("merged");
    expect(maximum).toBe(2);
    expect(otherRun).toHaveBeenCalledOnce();
    clean();
  });
  it.each([
    "untracked",
    "ignored",
    "staged",
    "committed",
    "reverted",
    "renamed",
  ])(
    "rejects an out-of-scope %s edit even when the adapter omits it",
    async (kind) => {
      if (kind === "ignored") {
        write(repo, ".gitignore", "outside.txt\n");
        git(repo, "add", ".gitignore");
        git(repo, "commit", "-m", "Ignore fixture");
      }
      const initial = git(repo, "rev-parse", "HEAD");
      const fake = adapter(async ({ cwd }) => {
        write(cwd, "a.txt");
        if (kind === "renamed") git(cwd, "mv", "seed.txt", "moved.txt");
        else {
          write(cwd, "outside.txt");
          if (["staged", "committed", "reverted"].includes(kind))
            git(cwd, "add", ".");
          if (["committed", "reverted"].includes(kind))
            git(cwd, "commit", "-m", "Agent edit");
          if (kind === "reverted") {
            git(cwd, "rm", "outside.txt");
            git(cwd, "commit", "-m", "Undo outside");
          }
        }
        return success();
      });
      const report = await runParallel([part("a")], options(fake));
      expect(report.status).toBe("failed");
      expect(report.parts[0]?.error).toMatch(/outside its ownership/);
      expect(report.merged).toEqual([]);
      expect(git(repo, "rev-parse", "HEAD")).toBe(initial);
      const branch = report.parts[0]!.branch;
      if (["committed", "reverted"].includes(kind))
        expect(git(repo, "rev-parse", branch)).not.toBe(initial);
      else expect(git(repo, "branch", "--list", branch)).toBe("");
      clean();
    },
  );
  it("reports a merge conflict, aborts it, preserves earlier merges and stops", async () => {
    write(repo, "b.txt", "base\n");
    git(repo, "add", ".");
    git(repo, "commit", "-m", "Seed b");
    const fake = adapter(async ({ cwd }) => {
      const id = basename(cwd);
      write(cwd, `${id}.txt`, `worker ${id}\n`);
      if (id === "b") {
        write(repo, "b.txt", "concurrent base change\n");
        git(repo, "add", ".");
        git(repo, "commit", "-m", "Base advanced");
      }
      return success();
    });
    const report = await runParallel(
      [part("a"), part("b"), part("c")],
      options(fake),
    );
    expect(report.status).toBe("conflict");
    expect(report.merged).toEqual(["a"]);
    expect(report.conflict).toMatchObject({ partId: "b", files: ["b.txt"] });
    expect(report.parts.map((p) => p.status)).toEqual([
      "merged",
      "conflict",
      "ready",
    ]);
    expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("worker a\n");
    expect(readFileSync(join(repo, "b.txt"), "utf8")).toBe(
      "concurrent base change\n",
    );
    expect(existsSync(join(repo, "c.txt"))).toBe(false);
    expect(existsSync(join(repo, ".git/MERGE_HEAD"))).toBe(false);
    expect(git(repo, "branch", "--list", report.parts[0]!.branch)).toBe("");
    for (const p of report.parts.slice(1))
      expect(git(repo, "rev-parse", "--verify", p.branch)).toBe(p.commit);
    clean();
  });
  it("waits for running workers before cleanup when another throws", async () => {
    let settled = false;
    const fake = adapter(async ({ cwd }) => {
      if (basename(cwd) === "a") throw new Error("fake crash");
      await new Promise((resolve) => setTimeout(resolve, 25));
      expect(existsSync(cwd)).toBe(true);
      write(cwd, "b.txt");
      settled = true;
      return success();
    });
    const report = await runParallel([part("a"), part("b")], options(fake));
    expect(settled).toBe(true);
    expect(report.parts[0]?.error).toBe("fake crash");
    expect(report.merged).toEqual([]);
    expect(git(repo, "branch", "--list", report.parts[0]!.branch)).toBe("");
    expect(git(repo, "rev-parse", report.parts[1]!.branch)).not.toBe(
      report.baseCommit,
    );
    clean();
  });
  it("rejects nonzero exits and releases the repository lock for a later run", async () => {
    const failed = await runParallel(
      [part("a")],
      options(
        adapter(async () => ({
          ...success(),
          exitCode: 9,
          stderrTail: "fake failure",
        })),
      ),
    );
    expect(failed.parts[0]?.error).toContain("exited 9: fake failure");
    expect(git(repo, "branch", "--list", "agenthead/parallel-*")).toBe("");
    clean();
    const passed = await runParallel(
      [part("a")],
      options(
        adapter(async ({ cwd }) => {
          write(cwd, "a.txt");
          return success();
        }),
      ),
    );
    expect(passed.status).toBe("merged");
    clean();
  });
  it.each([
    {
      exitCode: null,
      timedOut: false,
      error: "could not start or was terminated",
    },
    { exitCode: 0, timedOut: true, error: "timed out" },
  ])(
    "rejects a native adapter failure %j without merging edits",
    async ({ exitCode, timedOut, error }) => {
      const initial = git(repo, "rev-parse", "HEAD");
      const report = await runParallel(
        [part("a")],
        options(
          adapter(async ({ cwd }) => {
            write(cwd, "a.txt");
            return { ...success(), exitCode, timedOut };
          }),
        ),
      );
      expect(report.status).toBe("failed");
      expect(report.parts[0]?.error).toContain(error);
      expect(report.merged).toEqual([]);
      expect(git(repo, "rev-parse", "HEAD")).toBe(initial);
      expect(git(repo, "branch", "--list", "agenthead/parallel-*")).toBe("");
      clean();
    },
  );
  it("rejects dirty bases and releases its lock without creating worktrees", async () => {
    write(repo, "dirty.txt");
    const fake = adapter(async () => success());
    await expect(runParallel([part("a")], options(fake))).rejects.toThrow(
      /clean base/,
    );
    expect(seen).toEqual([]);
    rmSync(join(repo, "dirty.txt"));
    clean();
  });
  it("preserves an existing empty merge instead of aborting it", async () => {
    git(repo, "checkout", "-b", "empty");
    git(repo, "commit", "--allow-empty", "-m", "Empty branch");
    git(repo, "checkout", "main");
    git(repo, "merge", "--no-ff", "--no-commit", "empty");
    expect(git(repo, "status", "--porcelain")).toBe("");
    const fake = adapter(async () => success());
    await expect(runParallel([part("a")], options(fake))).rejects.toThrow(
      /in-progress Git operation/,
    );
    expect(seen).toEqual([]);
    expect(existsSync(join(repo, ".git/MERGE_HEAD"))).toBe(true);
    git(repo, "merge", "--abort");
    clean();
  });
  it("refuses concurrent conductor runs in the same repository", async () => {
    let started!: () => void;
    let release!: () => void;
    const running = new Promise<void>((resolve) => {
      started = resolve;
    });
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fake = adapter(async () => {
      started();
      await barrier;
      return success();
    });
    const first = runParallel([part("a")], options(fake));
    await running;
    try {
      await expect(runParallel([part("b")], options(fake))).rejects.toThrow(
        /repository lock/,
      );
    } finally {
      release();
    }
    expect((await first).status).toBe("merged");
    clean();
  });
  it("kills a timed out local executable and cleans up its worktree", async () => {
    const command = new CommandAgentAdapter({
      command: [process.execPath, "-e", "setInterval(() => {}, 1000)"],
    });
    const original = command.run.bind(command);
    command.run = (r) => {
      seen.push(r.cwd);
      return original(r);
    };
    const report = await runParallel([part("a")], {
      ...options(command),
      timeoutMs: 100,
    });
    expect(report.status).toBe("failed");
    expect(report.parts[0]?.agentResult?.timedOut).toBe(true);
    expect(report.parts[0]?.error).toContain("timed out");
    expect(git(repo, "branch", "--list", "agenthead/parallel-*")).toBe("");
    clean();
  });
});
