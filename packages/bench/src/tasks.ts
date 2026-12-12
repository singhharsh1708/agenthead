import { agentLaunch } from "@agenthead/conductor";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  constants,
  existsSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import {
  copyFile,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  rm,
  stat,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { basename, delimiter, dirname, join, resolve, sep } from "node:path";
import { scrubOutputTail } from "@agenthead/conductor";
import { killProcessGroup } from "./processes.js";
import {
  applyHiddenTests,
  scoringDirectory,
  validateRepo,
  type MaterializedRepo,
  type RepoSpec,
} from "./repo.js";

interface TaskFields {
  /** Grading-only recall labels; never passed to agents or retrieval. */
  recallGold?: import("./recall.js").RecallGold;
  id: string;
  group: string;
  prompt: string;
  /** Run-private repository materialization; never passed to an agent. */
  materialized?: MaterializedRepo;
  /**
   * The check's argv. `{taskDir}` stands for the task's directory: every run
   * gets a private copy of the top-level files of the task's directory and of
   * its task set, outside the workspace, and the placeholder expands to it.
   */
  check: readonly string[];
  /** The manifest's directory, for a task loaded from a task set. */
  directory?: string;
  /** Packages the check imports by name; each run gets its own copy. */
  checkModules?: readonly string[];
  /** Per-task override of the check timeout, in milliseconds. */
  checkTimeoutMs?: number;
}

/** Exactly one source of workspace files. */
export type Task = TaskFields &
  ({ fixture: string; repo?: never } | { fixture?: never; repo: RepoSpec });

/** Default time a check command may run before it is killed. */
export const DEFAULT_CHECK_TIMEOUT_MS = 60_000;

export type CheckOutcome = "passed" | "failed" | "timeout";

export interface CheckReport {
  outcome: CheckOutcome;
  exitCode: number | null;
  wallTimeMs: number;
  /** Secret-filtered UTF-8 tails, each capped at 4 KiB. */
  stdoutTail: string;
  stderrTail: string;
}

/** Bound memory while streaming; scrub only after reassembling split secrets. */
class CheckTail {
  bytes = Buffer.alloc(0);
  truncated = false;
  append(chunk: Buffer): void {
    const bytes = Buffer.concat([this.bytes, chunk]);
    this.truncated ||= bytes.length > 4096;
    this.bytes = bytes.subarray(-4096);
  }
  text(): string {
    return scrubOutputTail(this.bytes, this.truncated, process.env);
  }
}

export function renderCheckLogs(label: string, report: CheckReport): string[] {
  return [
    label,
    "",
    ...["stdoutTail", "stderrTail"].flatMap((key) => [
      `${key}:`,
      "",
      ...report[key as "stdoutTail" | "stderrTail"]
        .split("\n")
        .map((line) => `    ${line}`),
      "",
    ]),
  ];
}

function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

async function loadTask(directory: string): Promise<Task> {
  const file = join(directory, "task.json");
  const contents = await readFile(file, "utf8");
  let manifest: Record<string, unknown> | null;
  try {
    manifest = JSON.parse(contents);
  } catch (cause) {
    throw new Error(`Invalid JSON in ${file}`, { cause });
  }
  const {
    id,
    group,
    prompt,
    fixture,
    repo,
    check,
    checkTimeout,
    checkModules,
  } = manifest ?? {};
  if (
    !nonempty(id) ||
    !nonempty(group) ||
    !nonempty(prompt) ||
    (fixture === undefined) === (repo === undefined) ||
    (fixture !== undefined && !nonempty(fixture)) ||
    !Array.isArray(check) ||
    !nonempty(check[0]) ||
    !check.every((arg: unknown) => typeof arg === "string")
  ) {
    throw new Error(
      `Invalid task in ${file}: expected id, group, prompt, exactly one of fixture or repo and check argv`,
    );
  }

  if (repo !== undefined) validateRepo(repo);

  if (
    checkTimeout !== undefined &&
    !(
      typeof checkTimeout === "number" &&
      Number.isFinite(checkTimeout) &&
      checkTimeout > 0 &&
      (repo === undefined || checkTimeout <= 1800)
    )
  ) {
    throw new Error(
      `Invalid task in ${file}: checkTimeout must be a positive number of seconds (repo tasks: at most 1800)`,
    );
  }
  const checkTimeoutMs =
    checkTimeout === undefined ? undefined : checkTimeout * 1000;
  if (
    checkModules !== undefined &&
    !(
      Array.isArray(checkModules) &&
      checkModules.every(
        (name: unknown) =>
          typeof name === "string" &&
          /^(@[a-z0-9._~-]+\/)?[a-z0-9._~-]+$/.test(name),
      )
    )
  ) {
    throw new Error(
      `Invalid task in ${file}: checkModules must list package names`,
    );
  }

  for (const name of checkModules ?? []) {
    try {
      packageRoot(name, dirname(directory));
    } catch (cause) {
      throw new Error(
        `Invalid task in ${file}: cannot find check module ${name}`,
        {
          cause,
        },
      );
    }
  }

  const source =
    repo !== undefined
      ? { repo: repo as RepoSpec }
      : { fixture: resolve(directory, fixture as string) };
  if (source.fixture && !(await stat(source.fixture)).isDirectory()) {
    throw new Error(`Task fixture must be a directory: ${source.fixture}`);
  }
  return {
    id,
    group,
    prompt,
    ...source,
    check: [...check],
    directory,
    ...(checkModules === undefined ? {} : { checkModules: [...checkModules] }),
    ...(checkTimeoutMs === undefined ? {} : { checkTimeoutMs }),
  };
}

export async function loadTasks(dir: string): Promise<Task[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const directories = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  if (directories.length === 0) {
    throw new Error(`No task directories found in ${dir}`);
  }
  const ids = new Set<string>();
  const tasks: Task[] = [];
  for (const directory of directories) {
    const task = await loadTask(resolve(dir, directory));
    if (ids.has(task.id)) throw new Error(`Duplicate task id: ${task.id}`);
    ids.add(task.id);
    tasks.push(task);
  }
  return tasks;
}

const activeChecks = new Set<ChildProcess>();
const activeCopies = new Set<string>();

/** Kill every running check, and everything it spawned, and remove their copies. */
export function killActiveChecks(): void {
  for (const child of activeChecks) killProcessGroup(child);
  for (const copy of activeCopies)
    rmSync(copy, { recursive: true, force: true, maxRetries: 10 });
  activeCopies.clear();
}

async function copyTopLevelFiles(from: string, to: string): Promise<void> {
  await mkdir(to, { recursive: true });
  for (const entry of await readdir(from)) {
    const path = join(from, entry);
    if ((await stat(path)).isFile()) await copyFile(path, join(to, entry));
  }
}

/** The directory of an installed package, resolved from `from` as Node would. */
function packageRoot(name: string, from: string): string {
  const require = createRequire(join(from, "noop.js"));
  let directory = dirname(require.resolve(name));
  for (;;) {
    const manifest = join(directory, "package.json");
    if (
      existsSync(manifest) &&
      JSON.parse(readFileSync(manifest, "utf8")).name === name
    )
      return directory;
    const parent = dirname(directory);
    if (parent === directory)
      throw new Error(`Cannot find the package directory of ${name}`);
    directory = parent;
  }
}

/** Copy-on-write clones where the filesystem has them, plain copies elsewhere. */
const cloned = { recursive: true, mode: constants.COPYFILE_FICLONE } as const;

/**
 * Throwaway copies for one check run, removed afterwards: the workspace, so
 * nothing the check process writes reaches the agent, and what the check may
 * use, away from the task set, so agent code that the check runs sees and
 * can change only the copies.
 */
async function copyForCheck(
  task: Task,
  workspace: string,
): Promise<{ root: string; cwd: string; taskDir?: string }> {
  if (task.repo && !task.materialized)
    throw new Error(`Repo task ${task.id} has not been materialized`);
  const root = task.repo
    ? await scoringDirectory(task.materialized!.cacheRoot)
    : await mkdtemp(join(tmpdir(), "agenthead-check-"));
  activeCopies.add(root);
  const cwd = join(root, "workspace");
  try {
    // Relative links stay relative, so none of them leads back to the workspace.
    await cp(workspace, cwd, { ...cloned, verbatimSymlinks: true });
    if (task.repo) await applyHiddenTests(task, cwd, root);
    if (!task.directory) return { root, cwd };
    const set = dirname(task.directory);
    const taskDir = join(root, "set", basename(task.directory));
    await copyTopLevelFiles(set, join(root, "set"));
    await copyTopLevelFiles(task.directory, taskDir);
    for (const name of task.checkModules ?? [])
      await cp(
        packageRoot(name, set),
        join(root, "node_modules", name),
        cloned,
      );
    return { root, cwd, taskDir };
  } catch (error) {
    activeCopies.delete(root);
    await rm(root, { recursive: true, force: true, maxRetries: 10 });
    throw error;
  }
}

function realOrSame(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
}

/** The task set, the repository holding it, and the fixture, in every spelling. */
export function taskPrivatePaths(task: Task): string[] {
  const roots = task.fixture ? [task.fixture] : [];
  if (task.materialized)
    roots.push(
      task.materialized.cacheRoot,
      dirname(task.materialized.cacheRoot),
    );
  if (task.directory) {
    let directory = dirname(task.directory);
    roots.push(directory);
    for (;;) {
      if (existsSync(join(directory, ".git"))) {
        // A repository at the home directory or the root says nothing specific.
        if (directory !== homedir() && dirname(directory) !== directory)
          roots.push(directory);
        break;
      }
      const parent = dirname(directory);
      if (parent === directory) break;
      directory = parent;
    }
  }
  return [
    ...new Set(roots.flatMap((root) => [resolve(root), realOrSame(root)])),
  ];
}

/** Whether the value names one of the paths, not merely a longer name starting with it. */
function mentions(value: string, paths: readonly string[]): boolean {
  return paths.some((path) => {
    for (
      let at = value.indexOf(path);
      at >= 0;
      at = value.indexOf(path, at + 1)
    ) {
      const next = value[at + path.length];
      if (next === undefined || /[\\/:;"'\s]/.test(next)) return true;
    }
    return false;
  });
}

/**
 * The parent's environment without provider API keys, the Codex login path,
 * or anything that says where the task set lives: npm's script variables, the working
 * directory variables, PATH entries and any other value naming those paths.
 */
export function checkEnvironment(
  task: Task,
  privatePaths: readonly string[] = [],
): NodeJS.ProcessEnv {
  const hidden = [
    ...taskPrivatePaths(task),
    ...privatePaths.flatMap((path) => [resolve(path), realOrSame(path)]),
  ];
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (
      value === undefined ||
      /^(ANTHROPIC_API_KEY|OPENAI_API_KEY|CODEX_API_KEY|DEVIN_API_KEY|CURSOR_API_KEY|CODEX_HOME)$/.test(
        name,
      ) ||
      /^(PWD|OLDPWD|INIT_CWD|_|TMPDIR|TMP|TEMP)$/.test(name) ||
      /^npm_/i.test(name)
    )
      continue;
    if (name.toUpperCase() === "PATH") {
      env[name] = value
        .split(delimiter)
        .filter((entry) => !mentions(entry, hidden))
        .join(delimiter);
    } else if (!mentions(value, hidden)) {
      env[name] = value;
    }
  }
  return env;
}

export async function checkWorkspace(
  task: Task,
  workspace: string,
  timeoutMs: number = task.checkTimeoutMs ?? DEFAULT_CHECK_TIMEOUT_MS,
  privatePaths: readonly string[] = [],
): Promise<CheckOutcome> {
  return (await checkWorkspaceReport(task, workspace, timeoutMs, privatePaths))
    .outcome;
}

export async function checkWorkspaceReport(
  task: Task,
  workspace: string,
  timeoutMs: number = task.checkTimeoutMs ?? DEFAULT_CHECK_TIMEOUT_MS,
  privatePaths: readonly string[] = [],
): Promise<CheckReport> {
  if (!task.check[0]) throw new Error(`Task ${task.id} has no check command`);
  if (!task.directory && task.check.some((arg) => arg.includes("{taskDir}")))
    throw new Error(`Task ${task.id} uses {taskDir} without a directory`);
  const copy = await copyForCheck(task, workspace);
  try {
    const [command, ...args] = task.check.map((arg) =>
      copy.taskDir ? arg.replaceAll("{taskDir}", () => copy.taskDir!) : arg,
    );
    const start = performance.now();
    const stdout = new CheckTail();
    const stderr = new CheckTail();
    // Diagnostics stay in reports, never in agent prompts. Checks write to a copy.
    const env = checkEnvironment(task, [...privatePaths, copy.root]);
    const launch = agentLaunch(
      command === "node" ? process.execPath : command!,
      args,
      env,
      copy.cwd,
    );
    const child = spawn(launch.command, launch.args, {
      ...launch.options,
      cwd: copy.cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    child.stdout.on("data", (chunk: Buffer) => stdout.append(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.append(chunk));
    activeChecks.add(child);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killProcessGroup(child);
    }, timeoutMs);
    try {
      const [code] = await once(child, "close");
      return {
        outcome: timedOut ? "timeout" : code === 0 ? "passed" : "failed",
        exitCode: code as number | null,
        wallTimeMs: performance.now() - start,
        stdoutTail: stdout.text(),
        stderrTail: stderr.text(),
      };
    } finally {
      clearTimeout(timer);
      killProcessGroup(child);
      activeChecks.delete(child);
    }
  } finally {
    activeCopies.delete(copy.root);
    await rm(copy.root, { recursive: true, force: true, maxRetries: 10 });
  }
}

/** A digest of every file, directory and link under `root`, in path order. */
export async function digestTree(root: string): Promise<string> {
  const hash = createHash("sha256");
  async function visit(directory: string, prefix: string): Promise<void> {
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const path = join(directory, entry.name);
      const name = `${prefix}${entry.name}`;
      if (entry.isSymbolicLink()) {
        hash.update(`link ${name}\0${await readlink(path)}\0`);
      } else if (entry.isDirectory()) {
        hash.update(`dir ${name}\0`);
        await visit(path, `${name}${sep}`);
      } else if (entry.isFile()) {
        const content = await readFile(path);
        hash.update(`file ${name}\0${content.length}\0`);
        hash.update(content);
      }
    }
  }
  await visit(root, "");
  return hash.digest("hex");
}

/** The directories holding these tasks' manifests, checks and fixtures. */
export function taskRoots(tasks: readonly Task[]): string[] {
  const roots = new Set<string>();
  for (const task of tasks) {
    if (task.directory) roots.add(dirname(task.directory));
    if (task.fixture) roots.add(task.fixture);
  }
  // A fixture inside a task set is already covered by the set.
  return [...roots].filter(
    (root) =>
      ![...roots].some(
        (other) => other !== root && root.startsWith(other + sep),
      ),
  );
}
