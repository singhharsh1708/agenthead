import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, rmSync } from "node:fs";
import {
  chmod,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  rm,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { activeAgents, killProcessGroup } from "./processes.js";
import type { Task } from "./tasks.js";

const activeCaches = new Set<string>();

/** Signal cleanup for run-private mirrors/worktrees. */
export function cleanupRepoCaches(): void {
  for (const root of activeCaches)
    rmSync(root, { recursive: true, force: true, maxRetries: 10 });
  activeCaches.clear();
}

const sha = /^[a-f0-9]{40}$/i;

export interface RepoSpec {
  url: string;
  baseCommit: string;
  treeSha?: string;
  fixCommit: string;
  testPaths: readonly string[];
  /** SHA-256 of the exact binary/full-index test diff (see repoTestPatch). */
  patchSha256: string;
}

export interface MaterializedRepo {
  cacheRoot: string;
  mirror: string;
  pristine: string;
  commit: string;
  tree: string;
}

export function validateRepo(value: unknown): asserts value is RepoSpec {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error(
      "repo must contain url, baseCommit, fixCommit, testPaths and patchSha256",
    );
  const repo = value as RepoSpec;
  if (
    typeof repo.url !== "string" ||
    !repo.url.trim() ||
    repo.url.startsWith("-") ||
    repo.url.includes("\0")
  )
    throw new Error("repo.url must be a nonempty repository URL or local path");
  for (const field of ["baseCommit", "fixCommit", "treeSha"] as const) {
    if (
      (field !== "treeSha" || repo[field] !== undefined) &&
      (typeof repo[field] !== "string" || !sha.test(repo[field]))
    )
      throw new Error(
        `repo.${field} must be a full 40-hex SHA (branches and tags are rejected)`,
      );
  }
  if (
    !Array.isArray(repo.testPaths) ||
    !repo.testPaths.length ||
    repo.testPaths.some(
      (path) =>
        typeof path !== "string" ||
        !path.trim() ||
        path.startsWith("/") ||
        path.startsWith(":") ||
        path.includes("\\") ||
        path.includes("\0") ||
        path.split("/").some((part) => ["", ".", "..", ".git"].includes(part)),
    )
  )
    throw new Error(
      "repo.testPaths must be nonempty relative paths or globs without traversal or Git pathspec magic",
    );
  if (
    typeof repo.patchSha256 !== "string" ||
    !/^[a-f0-9]{64}$/i.test(repo.patchSha256)
  )
    throw new Error("repo.patchSha256 must be a 64-hex SHA-256 hash");
}

/** Bounded Git operations; no shell, pager, hooks or external diff helpers. */
async function git(
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; offline?: boolean } = {},
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "git",
      [
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "gc.auto=0",
        "-c",
        "maintenance.auto=false",
        ...args,
      ],
      {
        cwd: options.cwd,
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: "0",
          ...(options.offline ? { GIT_NO_LAZY_FETCH: "1" } : {}),
          ...options.env,
        },
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    activeAgents.add(child);
    const chunks: Buffer[] = [];
    const errors: Buffer[] = [];
    let size = 0;
    let failure: Error | undefined;
    const stop = (message: string) => {
      failure ??= new Error(message);
      killProcessGroup(child);
    };
    const timer = setTimeout(() => stop("Git operation timed out"), 300_000);
    const collect = (target: Buffer[], chunk: Buffer) => {
      if (failure) return;
      size += chunk.length;
      if (size > 128 * 1024 * 1024) stop("Git operation exceeded output limit");
      else target.push(chunk);
    };
    child.stdout.on("data", (chunk: Buffer) => collect(chunks, chunk));
    child.stderr.on("data", (chunk: Buffer) => collect(errors, chunk));
    child.once("error", (error) => {
      failure = error;
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      activeAgents.delete(child);
      if (failure) reject(failure);
      else if (code !== 0)
        reject(
          new Error(
            `Git operation failed: ${Buffer.concat(errors).toString("utf8").slice(0, 4096)}`,
          ),
        );
      else resolve(Buffer.concat(chunks));
    });
  });
}

// Never put secrets in a predictable sibling of an agent's temporary workspace.
export const DEFAULT_BENCH_CACHE_DIR = join(
  homedir(),
  ".cache",
  "agenthead-bench",
);

export async function scoringDirectory(cacheRoot: string): Promise<string> {
  const root = await mkdtemp(join(cacheRoot, "score-"));
  await chmod(root, 0o700);
  return root;
}

/** Mirrors and pristine worktrees are shared by tasks/attempts within one run only. */
export class RepoCache {
  private readonly mirrors = new Map<string, Promise<string>>();
  private readonly trees = new Map<string, Promise<MaterializedRepo>>();
  private constructor(readonly root: string) {
    activeCaches.add(root);
  }

  static async create(directory = DEFAULT_BENCH_CACHE_DIR): Promise<RepoCache> {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const root = await mkdtemp(join(resolve(directory), "run-"));
    await chmod(root, 0o700);
    return new RepoCache(root);
  }

  private async mirror(url: string, baseCommit: string): Promise<string> {
    // Different bases must never accumulate each other's objects or refs.
    const key = JSON.stringify([url, baseCommit.toLowerCase()]);
    let mirror = this.mirrors.get(key);
    if (!mirror) {
      mirror = (async () => {
        const path = join(
          this.root,
          createHash("sha256").update(key).digest("hex") + ".git",
        );
        await git(["init", "--bare", path]);
        await fetchCommit(path, url, baseCommit, "base");
        // Discard any unreachable delta bases a server may include in its pack.
        await git(["--git-dir", path, "repack", "-Ad"]);
        await git(["--git-dir", path, "prune", "--expire=now"]);
        return path;
      })();
      this.mirrors.set(key, mirror);
    }
    return mirror;
  }

  materialize(repo: RepoSpec): Promise<MaterializedRepo> {
    validateRepo(repo);
    const key = JSON.stringify([
      repo.url,
      repo.baseCommit.toLowerCase(),
      repo.treeSha?.toLowerCase(),
    ]);
    let tree = this.trees.get(key);
    if (!tree) {
      tree = (async () => {
        const mirror = await this.mirror(repo.url, repo.baseCommit);
        const pristine = join(
          this.root,
          createHash("sha256").update(key).digest("hex"),
        );
        await git([
          "--git-dir",
          mirror,
          "worktree",
          "add",
          "--detach",
          pristine,
          repo.baseCommit,
        ]);
        const result = {
          cacheRoot: this.root,
          mirror,
          pristine,
          ...(await repoIdentity(pristine)),
        };
        if (result.commit !== repo.baseCommit.toLowerCase())
          throw new Error("Repository baseCommit mismatch");
        if (repo.treeSha && result.tree !== repo.treeSha.toLowerCase())
          throw new Error("Repository treeSha mismatch");
        return result;
      })();
      this.trees.set(key, tree);
    }
    return tree;
  }

  async close(): Promise<void> {
    await rm(this.root, { recursive: true, force: true, maxRetries: 10 });
    activeCaches.delete(this.root);
  }
}

async function fetchCommit(
  mirror: string,
  url: string,
  commit: string,
  ref: string,
): Promise<void> {
  // Fetch one explicit object graph, with no advertised branches, tags, local
  // clone hardlinks, alternates or lazy fetches that could import future history.
  await git([
    "--git-dir",
    mirror,
    "fetch",
    "--no-tags",
    "--no-recurse-submodules",
    "--no-write-fetch-head",
    "--",
    url,
    `${commit}:refs/heads/${ref}`,
  ]);
  const actual = (
    await git(["--git-dir", mirror, "rev-parse", `${commit}^{commit}`])
  )
    .toString()
    .trim();
  if (actual !== commit.toLowerCase())
    throw new Error("Repository pin must name a commit, not a tag object");
}

export async function repoIdentity(
  pristine: string,
): Promise<{ commit: string; tree: string }> {
  const lines = (
    await git(["-C", pristine, "rev-parse", "HEAD", "HEAD^{tree}"])
  )
    .toString()
    .trim()
    .split("\n");
  return { commit: lines[0]!, tree: lines[1]! };
}

export async function materializeRepo(
  task: Task,
  cache: RepoCache,
): Promise<MaterializedRepo> {
  if (!task.repo) throw new Error(`Task ${task.id} is not a repo task`);
  return cache.materialize(task.repo);
}

/** Only scoring/validation may call this, while agent commands are stopped. */
async function scoringRepo(task: Task, root: string): Promise<string> {
  if (!task.repo || !task.materialized)
    throw new Error(`Repo task ${task.id} has not been materialized`);
  const mirror = join(root, "scoring.git");
  await git(["init", "--bare", mirror]);
  await fetchCommit(
    mirror,
    task.materialized.mirror,
    task.repo.baseCommit,
    "base",
  );
  await fetchCommit(mirror, task.repo.url, task.repo.fixCommit, "fix");
  return mirror;
}

/** Attempts receive plain base files, never worktree metadata or hidden patches. */
export async function copyTaskWorkspace(
  task: Task,
  workspace: string,
): Promise<void> {
  const source = task.fixture ?? task.materialized?.pristine;
  if (!source)
    throw new Error(`Repo task ${task.id} has not been materialized`);
  await cp(source, workspace, {
    recursive: true,
    mode: constants.COPYFILE_FICLONE,
    // Preserve repo symlinks; never dereference them into the host or cache.
    ...(task.repo ? { verbatimSymlinks: true } : { dereference: true }),
    filter: (path) => !task.repo || path !== join(source, ".git"),
  });
  if (task.repo)
    await rm(join(workspace, ".git"), {
      recursive: true,
      force: true,
      maxRetries: 10,
    });
}

/** These exact flags define the manifest's patchSha256, independently of Git config. */
export async function repoTestPatch(
  repo: RepoSpec,
  mirror: string,
  offline = false,
): Promise<Buffer> {
  return git(
    [
      "--git-dir",
      mirror,
      "diff",
      "--binary",
      "--full-index",
      "--no-ext-diff",
      "--no-textconv",
      "--no-renames",
      "--src-prefix=a/",
      "--dst-prefix=b/",
      "--no-color",
      "--no-relative",
      "--unified=3",
      "--inter-hunk-context=0",
      "--diff-algorithm=myers",
      "--no-indent-heuristic",
      repo.baseCommit,
      repo.fixCommit,
      "--",
      ...repo.testPaths,
    ],
    { offline },
  );
}

/** Remove a selected test safely even if an agent replaced its parent with a symlink. */
async function removeTestPath(cwd: string, path: string): Promise<void> {
  const parts = path.split("/");
  for (let i = 1; i <= parts.length; i++) {
    const target = join(cwd, ...parts.slice(0, i));
    try {
      const info = await lstat(target);
      if (i === parts.length || info.isSymbolicLink() || !info.isDirectory()) {
        await rm(target, { recursive: true, force: true, maxRetries: 10 });
        return;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
  }
}

/** Called only on a private check copy. No hidden bytes enter an attempt. */
export async function applyHiddenTests(
  task: Task,
  cwd: string,
  root: string,
): Promise<void> {
  if (!task.repo || !task.materialized)
    throw new Error(`Repo task ${task.id} has not been materialized`);
  const { repo } = task;
  const mirror = await scoringRepo(task, root);
  const patch = await repoTestPatch(repo, mirror, true);
  if (
    createHash("sha256").update(patch).digest("hex") !==
    repo.patchSha256.toLowerCase()
  )
    throw new Error(`Hidden test patch hash mismatch for ${task.id}`);
  // A private index keeps checkout bookkeeping out of the shared bare mirror.
  const env = { GIT_INDEX_FILE: join(root, "index"), GIT_NO_LAZY_FETCH: "1" };
  const paths = new Set<string>();
  let basePaths: string[] = [];
  for (const commit of [repo.baseCommit, repo.fixCommit]) {
    await git(["--git-dir", mirror, "read-tree", commit], { env });
    const files = await git(
      ["--git-dir", mirror, "ls-files", "-z", "--", ...repo.testPaths],
      { env },
    );
    const listed = files.toString().split("\0").filter(Boolean);
    for (const path of listed) paths.add(path);
    if (commit === repo.baseCommit) basePaths = listed;
  }
  for (const path of paths) await removeTestPath(cwd, path);
  // Restore every tracked base test, including unchanged tests edited by an agent.
  await git(["--git-dir", mirror, "read-tree", repo.baseCommit], { env });
  if (basePaths.length) {
    const pathsFile = join(root, "test-paths");
    await writeFile(pathsFile, basePaths.join("\0") + "\0");
    await git(
      [
        "--git-dir",
        mirror,
        "--work-tree",
        cwd,
        "restore",
        "--worktree",
        `--source=${repo.baseCommit}`,
        `--pathspec-from-file=${pathsFile}`,
        "--pathspec-file-nul",
      ],
      { env: { ...env, GIT_LITERAL_PATHSPECS: "1" } },
    );
  }
  if (patch.length) {
    const file = join(root, "hidden-tests.patch");
    await writeFile(file, patch);
    await git(
      [
        "--git-dir",
        mirror,
        "--work-tree",
        cwd,
        "-c",
        "core.bare=false",
        "apply",
        "--binary",
        "--",
        file,
      ],
      { cwd, env, offline: true },
    );
  }
}

/** Validation starts from the fix tree but uses exactly the scoring overlay. */
export async function copyFixWorkspace(
  task: Task,
  cache: RepoCache,
  workspace: string,
): Promise<void> {
  if (!task.repo) throw new Error("Expected repo task");
  const root = await scoringDirectory(cache.root);
  try {
    const mirror = await scoringRepo(task, root);
    const pristine = join(root, "fix");
    await git([
      "--git-dir",
      mirror,
      "worktree",
      "add",
      "--detach",
      pristine,
      task.repo.fixCommit,
    ]);
    await copyTaskWorkspace(
      { ...task, materialized: { ...task.materialized!, pristine } },
      workspace,
    );
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10 });
  }
}
