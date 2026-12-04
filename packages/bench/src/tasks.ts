import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { readFile, readdir, stat } from "node:fs/promises";
import { join, resolve } from "node:path";

export interface Task {
  id: string;
  group: string;
  prompt: string;
  fixture: string;
  check: readonly string[];
  /** Per-task override of the check timeout, in milliseconds. */
  checkTimeoutMs?: number;
}

/** Default time a check command may run before it is killed. */
export const DEFAULT_CHECK_TIMEOUT_MS = 60_000;

export type CheckOutcome = "passed" | "failed" | "timeout";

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
  const { id, group, prompt, fixture, check, checkTimeout } = manifest ?? {};
  if (
    !nonempty(id) ||
    !nonempty(group) ||
    !nonempty(prompt) ||
    !nonempty(fixture) ||
    !Array.isArray(check) ||
    !nonempty(check[0]) ||
    !check.every((arg: unknown) => typeof arg === "string")
  ) {
    throw new Error(
      `Invalid task in ${file}: expected id, group, prompt, fixture and check argv`,
    );
  }

  if (
    checkTimeout !== undefined &&
    !(
      typeof checkTimeout === "number" &&
      Number.isFinite(checkTimeout) &&
      checkTimeout > 0
    )
  ) {
    throw new Error(
      `Invalid task in ${file}: checkTimeout must be a positive number of seconds`,
    );
  }
  const checkTimeoutMs =
    checkTimeout === undefined ? undefined : checkTimeout * 1000;

  const fixturePath = resolve(directory, fixture);
  if (!(await stat(fixturePath)).isDirectory()) {
    throw new Error(`Task fixture must be a directory: ${fixturePath}`);
  }
  return {
    id,
    group,
    prompt,
    fixture: fixturePath,
    check: check.map((arg: string) =>
      arg.replaceAll("{taskDir}", () => directory),
    ),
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

function killTree(child: ChildProcess): void {
  try {
    if (process.platform === "win32" || child.pid === undefined) {
      child.kill("SIGKILL");
    } else {
      // The check leads its own process group, so this reaches its children too.
      process.kill(-child.pid, "SIGKILL");
    }
  } catch {
    // Already gone.
  }
}

/** Kill every running check, and everything it spawned, right now. */
export function killActiveChecks(): void {
  for (const child of activeChecks) killTree(child);
}

export async function checkWorkspace(
  task: Task,
  workspace: string,
  timeoutMs: number = task.checkTimeoutMs ?? DEFAULT_CHECK_TIMEOUT_MS,
): Promise<CheckOutcome> {
  const [command, ...args] = task.check;
  if (!command) throw new Error(`Task ${task.id} has no check command`);
  // A check can run code a real agent wrote, so it never sees the API key.
  const env = { ...process.env };
  delete env.ANTHROPIC_API_KEY;
  const child = spawn(command === "node" ? process.execPath : command, args, {
    cwd: workspace,
    env,
    stdio: "ignore",
    detached: true,
  });
  activeChecks.add(child);
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    killTree(child);
  }, timeoutMs);
  try {
    const [code] = await once(child, "close");
    if (timedOut) return "timeout";
    return code === 0 ? "passed" : "failed";
  } finally {
    clearTimeout(timer);
    activeChecks.delete(child);
  }
}
