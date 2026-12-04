import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile, readdir, stat } from "node:fs/promises";
import { join, resolve } from "node:path";

export interface Task {
  id: string;
  group: string;
  prompt: string;
  fixture: string;
  check: readonly string[];
}

function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

async function loadTask(directory: string): Promise<Task> {
  const file = join(directory, "task.json");
  const contents = await readFile(file, "utf8");
  let manifest: Partial<Record<keyof Task, unknown>> | null;
  try {
    manifest = JSON.parse(contents);
  } catch (cause) {
    throw new Error(`Invalid JSON in ${file}`, { cause });
  }
  const { id, group, prompt, fixture, check } = manifest ?? {};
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

export async function checkWorkspace(
  task: Task,
  workspace: string,
): Promise<boolean> {
  const [command, ...args] = task.check;
  if (!command) throw new Error(`Task ${task.id} has no check command`);
  const child = spawn(command === "node" ? process.execPath : command, args, {
    cwd: workspace,
    stdio: "ignore",
  });
  const [code] = await once(child, "close");
  return code === 0;
}
