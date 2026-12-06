import { requirePython3 } from "../../../test/capabilities.js";
import { holdDeadline } from "../../../test/deadline.js";
import { hangingTree } from "../../../test/helpers.js";
import { realpathSync } from "node:fs";
import {
  access,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { EvidenceStore } from "@agenthead/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prepareContext } from "./context.js";
import {
  checkWorkspace,
  digestTree,
  killActiveChecks,
  loadTasks,
  type Task,
} from "./tasks.js";

const bundled = fileURLToPath(new URL("../tasks/dry-run/", import.meta.url));
let scratch: string;

beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), "bench task tests-"));
});

afterEach(async () => {
  await rm(scratch, { recursive: true, force: true, maxRetries: 10 });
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
    await cp(task.fixture!, workspace, { recursive: true });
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
  for (const entry of await readdir(trace.fixture!, {
    recursive: true,
    withFileTypes: true,
  })) {
    const path = join(entry.parentPath, entry.name);
    if (entry.isFile() && (await readFile(path, "utf8")).includes(answer))
      holders.push(relative(trace.fixture!, path));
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
    check: hangingTree(pidFile),
  };
  const deadline = holdDeadline(400);
  const running = checkWorkspace(task, scratch, 400);
  try {
    let grandchild = 0;
    await vi.waitFor(
      async () => {
        grandchild = Number(await readFile(pidFile, "utf8"));
        expect(grandchild).toBeGreaterThan(0);
        expect(() => process.kill(grandchild, 0)).not.toThrow();
      },
      { timeout: 10_000 },
    );
    deadline.fire();
    expect(await running).toBe("timeout");
    await vi.waitFor(() =>
      expect(() => process.kill(grandchild, 0)).toThrow(
        expect.objectContaining({ code: "ESRCH" }),
      ),
    );
  } finally {
    deadline.restore();
    killActiveChecks();
    await running;
  }
});

it.each([
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "CODEX_API_KEY",
  "DEVIN_API_KEY",
  "CURSOR_API_KEY",
  "CODEX_HOME",
])("runs checks without %s in their environment", async (name) => {
  const saved = process.env[name];
  process.env[name] = "test-not-for-checks";
  try {
    const task: Task = {
      id: "env",
      group: "text",
      prompt: "",
      fixture: scratch,
      check: [
        "node",
        "-e",
        `process.exitCode = ${JSON.stringify(name)} in process.env || !process.env.PATH ? 1 : 0`,
      ],
    };
    expect(await checkWorkspace(task, scratch)).toBe("passed");
  } finally {
    if (saved === undefined) delete process.env[name];
    else process.env[name] = saved;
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
    requirePython3();
    for (const task of await loadTasks(coding)) {
      const workspace = join(scratch, task.id);
      await cp(task.fixture!, workspace, { recursive: true });
      const shipped = await files(workspace);
      expect(await checkWorkspace(task, workspace), task.id).toBe("failed");
      expect(await files(workspace), task.id).toEqual(shipped);
      await cp(join(task.fixture!, "..", "solution"), workspace, {
        recursive: true,
      });
      expect(await checkWorkspace(task, workspace), task.id).toBe("passed");
      expect(await files(workspace), task.id).toEqual(shipped);
    }
  }, 120_000);

  it("keeps a check's script out of the workspace when agent code copies it there", async () => {
    requirePython3();
    const [task] = (await loadTasks(coding)).filter(
      (candidate) => candidate.id === "settings-merge",
    );
    const workspace = join(scratch, "stolen");
    const ran = join(scratch, "planted-code-ran");
    await cp(task!.fixture!, workspace, { recursive: true });
    const merge = join(workspace, "settler", "merge.py");
    // Agent code that the check imports copies the running check beside itself.
    const source = await readFile(merge, "utf8");
    const future = "from __future__ import annotations\n";
    expect(source).toContain(future);
    await writeFile(
      merge,
      source.replace(
        future,
        `${future}import shutil, sys\nshutil.copy(sys.argv[0], "stolen.txt")\nopen(${JSON.stringify(ran)}, "w").close()\n`,
      ),
    );
    const before = await files(workspace);
    expect(await checkWorkspace(task!, workspace)).toBe("failed");
    // The planted code ran, and its copy stayed in the check's own copy.
    await expect(access(ran)).resolves.toBeUndefined();
    expect(await files(workspace)).toEqual(before);
    await expect(access(join(workspace, "stolen.txt"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it.each(["adaptive", 4000] as const)(
    "gives AgentHead more context than a %s budget, so the pack must select",
    async (budget) => {
      for (const task of await loadTasks(coding)) {
        const project = join(scratch, `${task.id}-pack-${budget}`);
        const workspace = join(project, "workspace");
        await cp(task.fixture!, workspace, { recursive: true });
        const store = new EvidenceStore(project);
        try {
          const { pack } = await prepareContext(
            store,
            workspace,
            task,
            "agenthead",
            budget,
          );
          // Every repository holds over 6,000 tokens, and no task names a file.
          expect(pack?.noop, task.id).toBe(false);
          expect(pack?.budget, task.id).toBe(budget === 4000 ? 4000 : 1000);
          expect(pack?.candidateTokens, task.id).toBeGreaterThanOrEqual(6000);
          expect(pack?.omitted.length, task.id).toBeGreaterThan(0);
        } finally {
          store.close();
        }
      }
    },
  );
});

describe("check isolation", () => {
  // Stands in for agent code that a check runs: it reports what it can see
  // and overwrites the script it was started from.
  const probe = `
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { argv, cwd, env } from "node:process";
const script = argv[1];
writeFileSync("planted.txt", "left where the check ran\\n");
writeFileSync(argv[3], JSON.stringify({
  argv,
  env,
  cwd: cwd(),
  shared: readFileSync(argv[2], "utf8"),
  taskFiles: readdirSync(dirname(script)).sort(),
  setFiles: readdirSync(dirname(dirname(script))).sort(),
}));
writeFileSync(script, "// overwritten by agent code\\n");
`;

  async function probeSet() {
    const repo = join(scratch, "repo");
    const set = join(repo, "tasks");
    const task = join(set, "probe");
    await mkdir(join(repo, ".git"), { recursive: true });
    await mkdir(join(task, "fixture"), { recursive: true });
    await mkdir(join(task, "solution"), { recursive: true });
    await writeFile(join(task, "fixture", "input.txt"), "hello\n");
    await writeFile(join(task, "solution", "answer.txt"), "secret fix\n");
    await writeFile(join(task, "check.mjs"), probe);
    await writeFile(join(set, "shared.mjs"), "export const shared = 1;\n");
    await writeFile(
      join(task, "task.json"),
      JSON.stringify({
        id: "probe",
        group: "isolation",
        prompt: "Probe",
        fixture: "fixture",
        check: [
          "node",
          "{taskDir}/check.mjs",
          "{taskDir}/../shared.mjs",
          join(scratch, "probe.json"),
        ],
      }),
    );
    return { repo, set, task };
  }

  it("runs each check from a private copy that names neither the task set nor its repository", async () => {
    const { repo, set, task } = await probeSet();
    const [loaded] = await loadTasks(set);
    const workspace = join(scratch, "workspace");
    await cp(join(task, "fixture"), workspace, { recursive: true });
    const before = await digestTree(set);
    const saved = { ...process.env };
    Object.assign(process.env, {
      PWD: repo,
      OLDPWD: repo,
      INIT_CWD: repo,
      npm_package_json: join(repo, "package.json"),
      npm_config_local_prefix: repo,
      PATH: [join(repo, "node_modules", ".bin"), process.env.PATH].join(
        delimiter,
      ),
      AGENTHEAD_TASKS: set,
      ANTHROPIC_API_KEY: "sk-ant-test-not-for-checks",
      KEEP_ME: "kept",
    });
    let outcome;
    try {
      outcome = await checkWorkspace(loaded!, workspace);
    } finally {
      for (const name of Object.keys(process.env))
        if (!(name in saved)) delete process.env[name];
      Object.assign(process.env, saved);
    }
    expect(outcome).toBe("passed");
    const seen = JSON.parse(
      await readFile(join(scratch, "probe.json"), "utf8"),
    );
    // The check ran on a copy of the workspace; nothing it wrote is here.
    expect(seen.cwd).not.toBe(workspace);
    expect(await readdir(workspace)).toEqual(["input.txt"]);
    // Nothing the check could read names the repository or the task set.
    for (const path of [repo, realpathSync.native(repo)])
      expect(JSON.stringify(seen)).not.toContain(path);
    expect(seen.env).not.toHaveProperty("ANTHROPIC_API_KEY");
    expect(seen.env).not.toHaveProperty("PWD");
    expect(seen.env).not.toHaveProperty("INIT_CWD");
    expect(seen.env).not.toHaveProperty("npm_package_json");
    expect(seen.env).not.toHaveProperty("AGENTHEAD_TASKS");
    expect(seen.env.KEEP_ME).toBe("kept");
    expect(seen.env.PATH.split(delimiter)).toEqual(
      String(saved.PATH)
        .split(delimiter)
        .filter((entry) => !entry.includes(repo)),
    );
    // The copy holds the top-level files only: no fixture, no reference fix.
    expect(seen.taskFiles).toEqual(["check.mjs", "task.json"]);
    expect(seen.setFiles).toEqual(["probe", "shared.mjs"]);
    expect(seen.shared).toBe("export const shared = 1;\n");
    // The overwrite hit the copy, which is gone; the task set is untouched.
    await expect(access(seen.argv[1])).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(await readFile(join(task, "check.mjs"), "utf8")).toBe(probe);
    expect(await digestTree(set)).toBe(before);
  });

  it("copies the packages a check declares, and refuses one it cannot find", async () => {
    const set = join(scratch, "modules");
    await mkdir(join(set, "uses", "fixture"), { recursive: true });
    await writeFile(
      join(set, "uses", "task.json"),
      JSON.stringify({
        id: "uses",
        group: "isolation",
        prompt: "Uses a module",
        fixture: "fixture",
        check: ["node", "-e", ""],
        checkModules: ["surely-not-installed-package"],
      }),
    );
    await expect(loadTasks(set)).rejects.toThrow(
      "cannot find check module surely-not-installed-package",
    );
    await writeFile(
      join(set, "uses", "task.json"),
      JSON.stringify({
        id: "uses",
        group: "isolation",
        prompt: "Uses a module",
        fixture: "fixture",
        check: ["node", "-e", ""],
        checkModules: ["../escape"],
      }),
    );
    await expect(loadTasks(set)).rejects.toThrow("checkModules");
  });
});
