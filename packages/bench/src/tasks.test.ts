import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { EvidenceStore } from "@atelyohq/cortex-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { prepareContext } from "./context.js";
import { checkWorkspace, loadTasks, type Task } from "./tasks.js";

const bundled = fileURLToPath(new URL("../tasks/dry-run/", import.meta.url));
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
    [
      "incident-summary",
      "Incident INC-204: checkout latency rose after the worker pool was reduced to two connections.\nRestore the pool to eight connections and keep exponential retry backoff enabled.\n",
    ],
    [
      "incident-trace",
      "2026-11-18T09:06:57.000Z INFO worker checkout queued request_id=request-0417 pool_active=2 pool_waiting=9 retry_attempt=0 backoff_ms=100\n",
    ],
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
    expect(await checkWorkspace(task, workspace)).toBe("failed");
    await writeFile(join(workspace, "answer.txt"), solutions.get(task.id)!);
    expect(await checkWorkspace(task, workspace)).toBe("passed");
  }
});

it("keeps the incident-trace answer only in the worker log", async () => {
  const trace = (await loadTasks(bundled)).find(
    (task) => task.id === "incident-trace",
  )!;
  const answer = (
    await readFile(join(bundled, "incident-trace", "expected.txt"), "utf8")
  ).trimEnd();
  const holders: string[] = [];
  for (const entry of await readdir(trace.fixture, {
    recursive: true,
    withFileTypes: true,
  })) {
    const path = join(entry.parentPath, entry.name);
    if (entry.isFile() && (await readFile(path, "utf8")).includes(answer))
      holders.push(relative(trace.fixture, path));
  }
  expect(holders).toEqual([join("logs", "worker.log")]);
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

async function writeTask(name: string, extra: object): Promise<void> {
  const task = join(scratch, name);
  await mkdir(task);
  await writeFile(
    join(task, "task.json"),
    JSON.stringify({
      id: name,
      group: "text",
      prompt: "Copy a file",
      fixture: ".",
      check: ["node", "-e", ""],
      ...extra,
    }),
  );
}

it("reads an optional per-task check timeout in seconds", async () => {
  await writeTask("quick", { checkTimeout: 2.5 });
  await writeTask("plain", {});
  const tasks = await loadTasks(scratch);
  expect(tasks.map((task) => task.checkTimeoutMs)).toEqual([undefined, 2500]);
});

it.each([0, -1, "5", null])("rejects check timeout %j", async (value) => {
  await writeTask("bad", { checkTimeout: value });
  await expect(loadTasks(scratch)).rejects.toThrow("checkTimeout");
});

it("kills a hanging check and everything it started after the timeout", async () => {
  const pidFile = join(scratch, "child.pid");
  const task: Task = {
    id: "hang",
    group: "text",
    prompt: "",
    fixture: scratch,
    check: ["sh", "-c", `sleep 60 & echo $! > "${pidFile}"; wait`],
  };
  const start = performance.now();
  expect(await checkWorkspace(task, scratch, 400)).toBe("timeout");
  expect(performance.now() - start).toBeLessThan(5000);
  const grandchild = Number(await readFile(pidFile, "utf8"));
  expect(grandchild).toBeGreaterThan(0);
  expect(() => process.kill(grandchild, 0)).toThrow(
    expect.objectContaining({ code: "ESRCH" }),
  );
});

it("runs checks without the Anthropic API key in their environment", async () => {
  const saved = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = "sk-ant-test-not-for-checks";
  try {
    const task: Task = {
      id: "env",
      group: "text",
      prompt: "",
      fixture: scratch,
      check: [
        "node",
        "-e",
        "process.exitCode = 'ANTHROPIC_API_KEY' in process.env || !process.env.PATH ? 1 : 0",
      ],
    };
    expect(await checkWorkspace(task, scratch)).toBe("passed");
  } finally {
    if (saved === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = saved;
  }
});

describe("coding tasks", () => {
  const coding = fileURLToPath(new URL("../tasks/coding/", import.meta.url));

  async function files(directory: string): Promise<string[]> {
    return (await readdir(directory, { recursive: true, withFileTypes: true }))
      .filter((entry) => entry.isFile())
      .map((entry) => relative(directory, join(entry.parentPath, entry.name)))
      .sort();
  }

  it("bundles 8 to 12 TypeScript and Python repositories", async () => {
    const tasks = await loadTasks(coding);
    expect(tasks.length).toBeGreaterThanOrEqual(8);
    expect(tasks.length).toBeLessThanOrEqual(12);
    expect(new Set(tasks.map((task) => task.group))).toEqual(
      new Set(["typescript", "python"]),
    );
  });

  // Every check runs real code: TypeScript through the repository's compiler, Python 3.
  it("fails each task as shipped, passes its reference solution and leaves no files", async () => {
    for (const task of await loadTasks(coding)) {
      const workspace = join(scratch, task.id);
      await cp(task.fixture, workspace, { recursive: true });
      const shipped = await files(workspace);
      expect(await checkWorkspace(task, workspace), task.id).toBe("failed");
      expect(await files(workspace), task.id).toEqual(shipped);
      await cp(join(task.fixture, "..", "solution"), workspace, {
        recursive: true,
      });
      expect(await checkWorkspace(task, workspace), task.id).toBe("passed");
      expect(await files(workspace), task.id).toEqual(shipped);
    }
  }, 120_000);

  it("gives Cortex more context than its default budget, so the pack must select", async () => {
    for (const task of await loadTasks(coding)) {
      const project = join(scratch, `${task.id}-pack`);
      const workspace = join(project, "workspace");
      await cp(task.fixture, workspace, { recursive: true });
      const store = new EvidenceStore(project);
      try {
        const { pack } = await prepareContext(
          store,
          workspace,
          task,
          "cortex",
          4000,
        );
        expect(pack?.noop, task.id).toBe(false);
        expect(pack?.omitted.length, task.id).toBeGreaterThan(0);
      } finally {
        store.close();
      }
    }
  });
});
