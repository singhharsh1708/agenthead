import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import { checkWorkspace, loadTasks } from "./tasks.js";

const bundled = fileURLToPath(new URL("../tasks/", import.meta.url));
let scratch: string;

beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), "bench task tests-"));
});

afterEach(async () => {
  await rm(scratch, { recursive: true, force: true });
});

it("checks each bundled task from its own working directory", async () => {
  const solutions = new Map([
    ["copy-note", "Meet at the old station.\nBring the blue notebook.\n"],
    ["max-integer", "-3\n"],
    ["sort-lines", "apple\npear\nplum\n"],
    ["sum-integers", "15\n"],
    ["unique-lines", "teak\ncedar\nmaple\n"],
  ]);
  const tasks = await loadTasks(bundled);
  expect(tasks.map((task) => task.id)).toEqual([...solutions.keys()]);
  for (const task of tasks) {
    const workspace = join(scratch, task.id);
    await cp(task.fixture, workspace, { recursive: true });
    expect(await checkWorkspace(task, workspace)).toBe(false);
    await writeFile(join(workspace, "answer.txt"), solutions.get(task.id)!);
    expect(await checkWorkspace(task, workspace)).toBe(true);
  }
});

it("rejects duplicate task ids before any attempts run", async () => {
  for (const name of ["first", "second"]) {
    await cp(join(bundled, "copy-note"), join(scratch, name), {
      recursive: true,
    });
  }
  await expect(loadTasks(scratch)).rejects.toThrow(
    "Duplicate task id: copy-note",
  );
});

it("requires a check command in the task manifest", async () => {
  const task = join(scratch, "unchecked");
  await mkdir(task);
  await writeFile(
    join(task, "task.json"),
    JSON.stringify({
      id: "unchecked",
      group: "text",
      prompt: "Copy a file",
      fixture: ".",
      check: [],
    }),
  );
  await expect(loadTasks(scratch)).rejects.toThrow("check argv");
});
