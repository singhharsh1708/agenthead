import { execFile, execFileSync, spawn } from "node:child_process";
import {
  appendFile,
  chmod,
  cp,
  mkdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { DEFAULT_BUDGET_TOKENS } from "@agenthead/conductor";
import { GraphStore } from "@agenthead/graph";
import {
  buildSwebenchReport,
  renderSwebenchMarkdown,
  type GradeStatus,
  type SwebenchRecord,
  type SwebenchReport,
} from "./swebench-report.js";
import {
  effectivePackSize,
  runTasks,
  type AgentAdapter,
  type Attempt,
  type Configuration,
  type RunConfig,
} from "./runner.js";
import {
  DEFAULT_PACK_ROLES,
  isRoutedAgent,
  toolPolicy,
  validateImageExec,
} from "./routing-config.js";
import type { Task } from "./tasks.js";

/** What an agent may see of an instance. The gold patch and tests are separate. */
export interface SwebenchInstance {
  instance_id: string;
  repo: string;
  base_commit: string;
  version: string;
  difficulty: string;
  problem_statement: string;
}

/** Present only for the oracle validation agents. */
export interface GoldInstance extends SwebenchInstance {
  patch: string;
}

export interface Selection {
  dataset: string;
  datasetSha256: string;
  seed: number | null;
  instances: SwebenchInstance[];
}

export interface GradeEntry {
  status: GradeStatus;
  resolved: boolean;
  infra_failure?: boolean;
  reason?: string;
}

export interface GradeOutput {
  runId: string;
  results: Record<string, GradeEntry>;
  counts: Record<string, number>;
}

export interface BuildOutput {
  instance_id: string;
  /** "cached" when the image already existed. */
  status: "built" | "cached";
  seconds: number;
}

export interface CanaryInfo {
  /** A token that exists only in grading-only data. */
  canary: string;
  /** The helper's cache directory and its grading area: agents must never read them. */
  home: string;
  grading: string;
}

/** The Python helper's operations. Replaced in tests; the real one shells out to uv. */
export interface SwebenchHelper {
  /** Fetch the public instance list and Dockerfiles; leaves no answers on disk. Idempotent. */
  setup(): Promise<void>;
  canary(): Promise<CanaryInfo>;
  select(options: {
    ids?: string[];
    sample?: number;
    seed?: number;
    repos?: string[];
    withGold?: boolean;
  }): Promise<Selection>;
  /**
   * Export one instance's base commit and make its fixture, in an owner-only
   * directory that holds one instance at a time. Fails if another instance's
   * files exist.
   */
  prepare(
    id: string,
  ): Promise<{ fixture: string; pristine: string; instanceDir: string }>;
  /** Fail closed unless no other instance's files exist on disk. */
  assertIsolated(id: string): Promise<void>;
  collect(options: {
    instanceId: string;
    workspace: string;
    model: string;
    out: string;
    canary?: string;
    denyPaths?: string[];
  }): Promise<{ patchBytes: number; empty: boolean; leaks: string[] }>;
  build(ids: string[]): Promise<BuildOutput[]>;
  grade(options: {
    predictions: string;
    runId: string;
    workers?: number;
    timeoutSeconds?: number;
    keepLogs?: boolean;
  }): Promise<GradeOutput>;
  clean(ids: string[]): Promise<void>;
  /** argv prefix that runs a command in an instance's image; the command follows. */
  execPrefix(instanceId: string): string[];
}

/**
 * What a SWE-bench attempt needs, which the generic routed defaults do not give:
 * the conductor's own token budget (a plan call alone can count 85k tokens, so
 * the routed default of 100k left nothing for implementation), and wall time
 * for multi-file changes (a 300 s implement call timed out on a real instance).
 */
export const SWEBENCH_ATTEMPT_TIMEOUT_MS = 3_600_000;
export const SWEBENCH_ROLE_TIMEOUTS_MS = {
  plan: 600_000,
  implement: 1_500_000,
  verify: 900_000,
} as const;

/** Routed runs only; each default gives way to a value the caller set. */
export function withSwebenchDefaults(config: RunConfig): RunConfig {
  if (!isRoutedAgent(config.agent)) return config;
  return {
    ...config,
    budgetTokens: config.budgetTokens ?? DEFAULT_BUDGET_TOKENS,
    attemptTimeoutMs: config.attemptTimeoutMs ?? SWEBENCH_ATTEMPT_TIMEOUT_MS,
    roleTimeoutsMs: { ...SWEBENCH_ROLE_TIMEOUTS_MS, ...config.roleTimeoutsMs },
  };
}

/** Shard `index` of `count`, both from one: every count-th selected instance. */
export interface Shard {
  index: number;
  count: number;
}

export function parseShard(value: string): Shard {
  const match = /^(\d+)\/(\d+)$/.exec(value.trim());
  const index = Number(match?.[1]);
  const count = Number(match?.[2]);
  if (
    !match ||
    !Number.isSafeInteger(count) ||
    count < 1 ||
    index < 1 ||
    index > count
  )
    throw new Error("--shard must be i/n with 1 <= i <= n, for example 2/5");
  return { index, count };
}

export const SWEBENCH_DIR = fileURLToPath(
  new URL("../swebench/", import.meta.url),
);

export class PythonHelper implements SwebenchHelper {
  readonly #uv: string;
  readonly #home: string[];
  readonly #dir: string;
  constructor(options: { uv?: string; home?: string; dir?: string } = {}) {
    this.#uv = options.uv ?? process.env.AGENTHEAD_BENCH_UV ?? "uv";
    this.#home = options.home ? ["--home", options.home] : [];
    this.#dir = options.dir ?? SWEBENCH_DIR;
  }

  execPrefix(instanceId: string): string[] {
    return [...this.#base(), "exec", "--instance", instanceId, "--"];
  }

  #base(): string[] {
    return [
      this.#uv,
      "run",
      "--quiet",
      "--project",
      this.#dir,
      "python",
      join(this.#dir, "swebench_cli.py"),
      ...this.#home,
    ];
  }

  /** Runs one command; stderr (progress) passes through, stdout's last line is JSON. */
  async #call<T>(args: string[]): Promise<T> {
    const [command, ...rest] = this.#base();
    const child = spawn(command!, [...rest, ...args], {
      stdio: ["ignore", "pipe", "inherit"],
    });
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });
    if (code !== 0)
      throw new Error(`swebench helper '${args[0]}' failed (exit ${code})`);
    const lines = Buffer.concat(chunks).toString("utf8").trim().split("\n");
    return JSON.parse(lines[lines.length - 1]!) as T;
  }

  setup() {
    return this.#call<unknown>(["setup"]).then(() => undefined);
  }
  canary() {
    return this.#call<CanaryInfo>(["canary"]);
  }
  select(options: Parameters<SwebenchHelper["select"]>[0]) {
    return this.#call<Selection>([
      "select",
      ...(options.ids ? ["--ids", ...options.ids] : []),
      ...(options.sample === undefined
        ? []
        : [
            "--sample",
            String(options.sample),
            "--seed",
            String(options.seed ?? 0),
          ]),
      ...(options.repos ? ["--repo", ...options.repos] : []),
      ...(options.withGold ? ["--with-gold"] : []),
    ]);
  }
  async prepare(id: string) {
    const made = await this.#call<
      Record<string, { fixture: string; pristine: string; instanceDir: string }>
    >(["prepare", id]);
    return made[id]!;
  }
  async assertIsolated(id: string) {
    await this.#call(["isolated", "--instance", id]);
  }
  collect(o: Parameters<SwebenchHelper["collect"]>[0]) {
    return this.#call<{ patchBytes: number; empty: boolean; leaks: string[] }>([
      "collect",
      "--instance",
      o.instanceId,
      "--workspace",
      o.workspace,
      "--model",
      o.model,
      "--out",
      o.out,
      ...(o.canary ? ["--canary", o.canary] : []),
      ...(o.denyPaths?.length ? ["--deny-path", ...o.denyPaths] : []),
    ]);
  }
  build(ids: string[]) {
    return this.#call<BuildOutput[]>(["build", ...ids]);
  }
  grade(o: Parameters<SwebenchHelper["grade"]>[0]) {
    return this.#call<GradeOutput>([
      "grade",
      "--predictions",
      o.predictions,
      "--run-id",
      o.runId,
      ...(o.workers === undefined ? [] : ["--workers", String(o.workers)]),
      ...(o.timeoutSeconds === undefined
        ? []
        : ["--timeout", String(o.timeoutSeconds)]),
      ...(o.keepLogs ? ["--keep-logs"] : []),
    ]);
  }
  async clean(ids: string[]) {
    await this.#call(["clean", ...ids]);
  }
}

/** Arms that need no model, to validate the harness for free. */
export const ORACLE_AGENTS = ["gold", "empty", "touch"] as const;
export type OracleAgent = (typeof ORACLE_AGENTS)[number];
export const isOracleAgent = (agent: string): agent is OracleAgent =>
  (ORACLE_AGENTS as readonly string[]).includes(agent);

/**
 * gold applies the reference patch, empty changes nothing, touch adds one
 * unrelated file (so tests run and must fail). None calls a model or costs anything.
 */
export function oracleAgent(
  kind: OracleAgent,
  goldPatches: ReadonlyMap<string, string>,
): AgentAdapter {
  return {
    name: kind,
    async run(task, { workspace }) {
      if (kind === "gold") {
        const patch = goldPatches.get(task.id);
        if (patch === undefined)
          throw new Error(`No gold patch loaded for ${task.id}`);
        // Outside the workspace, so the patch itself is never part of the diff.
        const file = join(dirname(workspace), "gold.patch");
        await writeFile(file, patch);
        execFileSync("git", ["apply", "--whitespace=nowarn", file], {
          cwd: workspace,
          stdio: "pipe",
        });
      } else if (kind === "touch") {
        await writeFile(
          join(workspace, "AGENTHEAD_NOOP.txt"),
          "A file no test reads.\n",
        );
      }
      return { inputTokens: 0, cachedTokens: 0, outputTokens: 0 };
    },
  };
}

const shellQuote = (word: string) =>
  /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;

/** The task text. No hints, no tests: only the issue, as a developer would get it. */
export function swebenchPrompt(
  instance: Pick<SwebenchInstance, "repo" | "problem_statement">,
  imageExec?: readonly string[],
): string {
  return [
    `You are working in a checkout of ${instance.repo}. Resolve the GitHub issue below by changing the source code in the current directory. Make the smallest correct change. Tests that check the fix are hidden, so do not rely on adding your own.`,
    ...(imageExec
      ? [
          `The project's dependencies are not installed on this machine, so do not run the project's code or tests with the local Python. To run them with your current changes, use: ${imageExec.map(shellQuote).join(" ")} <command> (for example ${imageExec.map(shellQuote).join(" ")} python -c 'print(1)'). It applies your changes to a copy of the project's own environment, with no network; nothing you do there is kept.`,
        ]
      : []),
    "",
    "Issue:",
    instance.problem_statement.trim(),
  ].join("\n");
}

/**
 * A small script that runs its arguments in an instance's image. Agents are told
 * its path, not the helper's command line: that line names the helper's home,
 * where grading data is unpacked, and a Bash rule that denies commands naming
 * that directory would then deny the helper too.
 */
export async function writeExecWrapper(
  directory: string,
  prefix: readonly string[],
): Promise<string> {
  await mkdir(directory, { recursive: true });
  const path = resolve(directory, "run-in-image");
  // The path becomes a Claude Code rule pattern, where these have a meaning.
  if (/[()*]/.test(path))
    throw new Error(`The exec wrapper path cannot contain ( ) or *: ${path}`);
  await writeFile(
    path,
    `#!/bin/sh\nexec ${prefix.map(shellQuote).join(" ")} "$@"\n`,
  );
  await chmod(path, 0o755);
  return path;
}

const execFileAsync = promisify(execFile);

/**
 * Model-free check, for a CI job before the paid run: build the first selected
 * instance's image if needed, then run `python -c "print(1)"` in it through the
 * same helper the agents are given, with the instance's checkout as the
 * workspace. Throws unless it prints 1.
 */
export async function imageExecCheck(options: {
  helper: SwebenchHelper;
  select: Parameters<SwebenchHelper["select"]>[0];
  shard?: Shard;
  /** Where to write the wrapper the verifier preflight runs (<dir>/exec/preflight). */
  outDir?: string;
  /**
   * Leave the prepared instance in place when the check passes, for a later step
   * that runs the wrapper (the wrapper applies the diff against the instance's
   * pristine export). The caller then runs {@link cleanExecCheck}. A failed check
   * always cleans up.
   */
  keep?: boolean;
  log?: (line: string) => void;
}): Promise<string> {
  const log = options.log ?? (() => undefined);
  const { helper } = options;
  await helper.setup();
  const selection = await helper.select(options.select);
  const shard = options.shard;
  const instance = (
    shard
      ? selection.instances.filter(
          (_, position) => position % shard.count === shard.index - 1,
        )
      : selection.instances
  )[0];
  if (!instance) throw new Error("No instance selected for the exec check");
  const id = instance.instance_id;
  let keep = false;
  try {
    log(`${id}: building the image, if it is not built`);
    await helper.build([id]);
    const prepared = await helper.prepare(id);
    const [command, ...rest] = [
      ...helper.execPrefix(id),
      "python",
      "-c",
      "print(1)",
    ];
    log(`${id}: running python in the image`);
    const { stdout } = await execFileAsync(command!, rest, {
      cwd: prepared.fixture,
      timeout: 300_000,
    }).catch((error: Error & { stderr?: string }) => {
      throw new Error(
        `Running python in the image of ${id} failed: ${error.message}${error.stderr ? `\n${error.stderr.slice(-400)}` : ""}`,
      );
    });
    if (stdout.trim() !== "1")
      throw new Error(
        `Running python in the image of ${id} printed '${stdout.trim().slice(0, 100)}', not 1`,
      );
    if (options.outDir) {
      const directory = join(options.outDir, "exec", "preflight");
      await writeExecWrapper(directory, helper.execPrefix(id));
      if (options.keep) {
        await writeFile(join(directory, "instance"), `${id}\n`);
        // The wrapper diffs the caller's directory against the instance's base
        // export, so a call through it must run in a copy of this checkout, as a
        // real attempt does, not in some other directory.
        await writeFile(join(directory, "fixture"), `${prepared.fixture}\n`);
      }
    }
    keep = options.keep === true && options.outDir !== undefined;
    return `Image exec check passed (${id}).${keep ? " The instance is kept for the wrapper; run swebench clean afterwards." : ""}`;
  } finally {
    if (!keep) await helper.clean([id]).catch(() => undefined);
  }
}

/**
 * Remove what `exec-check --keep` left: the prepared instance, and the record of
 * which one it was. Safe to run when nothing was kept.
 */
export async function cleanExecCheck(options: {
  helper: Pick<SwebenchHelper, "clean">;
  outDir: string;
}): Promise<string> {
  const record = join(options.outDir, "exec", "preflight", "instance");
  const id = (await readFile(record, "utf8").catch(() => "")).trim();
  if (!id) return "Nothing kept by the exec check.";
  await options.helper.clean([id]);
  await rm(record, { force: true });
  await rm(join(options.outDir, "exec", "preflight", "fixture"), {
    force: true,
  });
  return `Cleaned ${id}.`;
}

/**
 * The team verifier's repro command for an instance: run in the instance's
 * image with the agent's changes applied. The default runs the repro file as a
 * script; the images of django and sympy have no pytest. `{instance}` in a
 * custom template is replaced by the instance id.
 */
export function reproCommandFor(
  helper: Pick<SwebenchHelper, "execPrefix">,
  instanceId: string,
  template?: readonly string[],
): string[] {
  return template
    ? template.map((part) => part.replaceAll("{instance}", instanceId))
    : [...helper.execPrefix(instanceId), "python", "{file}"];
}

/** The visible repository suite, with no grading test names or gold patch. */
export function visibleCheckCommandFor(
  helper: Pick<SwebenchHelper, "execPrefix">,
  instance: SwebenchInstance,
): string[] {
  const command =
    instance.repo === "django/django"
      ? ["python", "tests/runtests.py", "--verbosity", "2"]
      : instance.repo === "sympy/sympy"
        ? ["python", "bin/test", "-v"]
        : ["python", "-m", "pytest", "-v", "-p", "no:cacheprovider"];
  return [...helper.execPrefix(instance.instance_id), ...command];
}

/** Never a test: the harness grades the patch, so the runner's own check only has to run. */
const PLACEHOLDER_CHECK = ["node", "-e", "process.exit(0)"] as const;

export const attemptModelName = (
  label: string,
  arm: Configuration,
  repeat: number,
) => `${label}-${arm}-r${repeat}`;

export interface AttemptLine {
  instanceId: string;
  repo: string;
  label: string;
  arm: Configuration;
  repeat: number;
  modelName: string;
  patchBytes: number;
  /** Opt-in executed-check policy, retained when grading later. */
  requiredChecks?: true;
  /** Why this attempt cannot count: it touched grading-only data. Empty when clean. */
  contaminated: string[];
  attempt: Attempt;
}

export interface SwebenchRunOptions {
  outDir: string;
  helper: SwebenchHelper;
  adapter: AgentAdapter;
  /** Run settings shared by every instance; per-instance repro and arms are set here. */
  config: RunConfig;
  arms: readonly Configuration[];
  /** Names the run in the report: agent and model, plus any switch under test. */
  label: string;
  select: {
    ids?: string[];
    sample?: number;
    seed?: number;
    repos?: string[];
  };
  /**
   * Run only this slice of the selection, so a seeded sample can be split over
   * jobs: shard i/n takes the selected instances at positions i-1, i-1+n, ...
   * Every shard of one run needs the same select options and label.
   */
  shard?: Shard;
  /** Rank the pack with graph localization; the index goes into the pack arm's copy only. */
  localize?: boolean;
  /** Have the team verifier's repro run in the instance image. Experimental. */
  requireRepro?: boolean;
  /** Replace the default repro command; `{instance}` is the instance id. */
  reproCommand?: readonly string[];
  /**
   * Tell the agents how to run code in that image, through a wrapper script. Off
   * by default. Claude Code's sandbox cannot reach Docker, so a routed Claude run
   * needs the verifier sandbox off (the workflow's `image_exec` does that).
   */
  imageExec?: boolean;
  /** Require the conductor to execute the visible suite before SHIP. Off by default. */
  requireVisibleCheck?: boolean;
  /** Collect patches and stop, grade later with `swebench grade`. */
  grade?: boolean;
  /** Keep the harness's run directories, which name tests, after grading. */
  keepGradingLogs?: boolean;
  buildWorkers?: number;
  gradeWorkers?: number;
  gradeTimeoutSeconds?: number;
  log?: (line: string) => void;
}

const readLines = async <T>(path: string): Promise<T[]> =>
  (await readFile(path, "utf8").catch(() => ""))
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as T);

/**
 * Build instance images in the background, a few at a time and in the order
 * given. Each instance's promise settles when its own build does.
 */
export function startImageBuilds(
  helper: Pick<SwebenchHelper, "build">,
  ids: readonly string[],
  workers: number,
  log: (line: string) => void = () => undefined,
): Map<string, Promise<void>> {
  let running = 0;
  const waiting: (() => void)[] = [];
  const builds = new Map<string, Promise<void>>();
  for (const id of ids) {
    const build = (async () => {
      if (running >= Math.max(1, workers))
        await new Promise<void>((resume) => waiting.push(resume));
      running++;
      try {
        log(`building image for ${id}`);
        await helper.build([id]);
      } finally {
        running--;
        waiting.shift()?.();
      }
    })();
    // Whoever needs the image sees the failure; nobody else should crash on it.
    build.catch(() => undefined);
    builds.set(id, build);
  }
  return builds;
}

/**
 * A copy of the checkout with the code graph indexed, for the pack arm. The
 * no-pack arm keeps the plain checkout, so it carries no AgentHead index.
 */
async function indexedCopy(fixture: string): Promise<string> {
  const copy = join(dirname(fixture), "fixture-graph");
  await rm(copy, { recursive: true, force: true });
  await cp(fixture, copy, { recursive: true, verbatimSymlinks: true });
  const graph = new GraphStore(copy);
  try {
    await graph.index();
  } finally {
    graph.close();
  }
  return copy;
}

/** Run arms on SWE-bench instances, one instance at a time, and grade the patches. */
export async function runSwebench(
  options: SwebenchRunOptions,
): Promise<SwebenchReport | undefined> {
  const { helper, outDir } = options;
  // Keep opt-in measurements apart even when callers reuse their usual label.
  const label = options.requireVisibleCheck
    ? `${options.label}-required-checks`
    : options.label;
  let config = withSwebenchDefaults(options.config);
  const log = options.log ?? (() => undefined);
  const oracle = isOracleAgent(config.agent);
  if (options.imageExec && isRoutedAgent(config.agent))
    validateImageExec(config);
  await mkdir(join(outDir, "predictions"), { recursive: true });
  // Before any agent starts: the public instance list and Dockerfiles, nothing else.
  await helper.setup();
  const guard = await helper.canary();
  const leakGuard = { canary: guard.canary, paths: [guard.home] };
  const selection = await helper.select({
    ...options.select,
    withGold: config.agent === "gold",
  });
  if (selection.instances.length === 0)
    throw new Error("No instances selected");
  const shard = options.shard;
  const instances = shard
    ? selection.instances.filter(
        (_, position) => position % shard.count === shard.index - 1,
      )
    : selection.instances;
  if (instances.length === 0)
    throw new Error(
      `Shard ${shard!.index}/${shard!.count} has no instances: ${selection.instances.length} were selected`,
    );
  // A rerun in the same directory resumes, so it keeps the run tag that names its grades.
  const runPath = join(outDir, "run.json");
  const previous = JSON.parse(
    await readFile(runPath, "utf8").catch(() => "{}"),
  ) as { runTag?: string; label?: string; packSize?: string };
  if (previous.label !== undefined && previous.label !== label)
    throw new Error(
      `${outDir} holds run '${previous.label}', not '${label}'; use another --out-dir`,
    );
  if (previous.label !== undefined && previous.packSize === undefined) {
    // A run directory from before pack size, session reuse and prompt order
    // existed: its attempts ran fixed, fresh and legacy, so the rest do too.
    log(
      `${outDir} predates --pack-size, --reuse-session and --prompt-order: resuming it with fixed, off and legacy`,
    );
    config = {
      ...config,
      packSize: "fixed",
      ...(isRoutedAgent(config.agent)
        ? { reuseSession: false, promptOrder: "legacy" as const }
        : {}),
    };
  }
  const runTag =
    previous.runTag ??
    `ah-${new Date().toISOString().replace(/\D/g, "").slice(0, 14)}`;
  await writeFile(
    runPath,
    JSON.stringify(
      {
        label,
        runTag,
        agent: config.agent,
        model: config.model,
        arms: options.arms,
        repeats: config.repeats,
        dataset: selection.dataset,
        datasetSha256: selection.datasetSha256,
        seed: selection.seed,
        instanceIds: instances.map((i) => i.instance_id),
        localize: options.localize ?? false,
        requireRepro: options.requireRepro ?? false,
        imageExec: options.imageExec ?? false,
        requireVisibleCheck: options.requireVisibleCheck ?? false,
        ...(isRoutedAgent(config.agent)
          ? {
              toolPolicy: toolPolicy({
                verifierSandbox: config.verifierSandbox,
                imageExec: options.imageExec ?? false,
              }),
            }
          : {}),
        packLayout: config.packLayout ?? "ranked",
        packSize: effectivePackSize(config),
        ...(isRoutedAgent(config.agent)
          ? {
              packRoles: config.packRoles ?? DEFAULT_PACK_ROLES,
              verifierSandbox: config.verifierSandbox ?? "on",
              reuseSession: config.reuseSession ?? true,
              promptOrder: config.promptOrder ?? "stable",
            }
          : {}),
        contextBudget: config.contextBudget,
        routing: config.routing,
        budgetTokens: config.budgetTokens,
        maxRounds: config.maxRounds,
        attemptTimeoutMs: config.attemptTimeoutMs,
        roleTimeoutsMs: config.roleTimeoutsMs,
        runBudget: config.runBudget,
        shard: shard ?? null,
        selected: selection.instances.length,
      },
      null,
      2,
    ) + "\n",
  );
  const attemptsPath = join(outDir, "attempts.jsonl");
  const done = await readLines<AttemptLine>(attemptsPath);

  // Images take minutes each and agents wait on a model, so build while they run.
  const builds =
    options.grade !== false ||
    options.requireRepro ||
    options.imageExec ||
    options.requireVisibleCheck
      ? startImageBuilds(
          helper,
          instances.map((i) => i.instance_id),
          options.buildWorkers ?? 2,
          log,
        )
      : new Map<string, Promise<void>>();

  const goldPatches = new Map<string, string>(
    config.agent === "gold"
      ? (instances as GoldInstance[]).map((i) => [i.instance_id, i.patch])
      : [],
  );
  const adapter = oracle
    ? oracleAgent(config.agent as OracleAgent, goldPatches)
    : options.adapter;
  let spent = done.reduce((sum, line) => sum + line.attempt.cost, 0);
  let stopped: string | undefined;
  const have = (id: string, arm: Configuration) =>
    done.filter((line) => line.instanceId === id && line.arm === arm).length;

  for (const instance of instances) {
    const id = instance.instance_id;
    const pending = options.arms.filter(
      (arm) => have(id, arm) < config.repeats,
    );
    if (pending.length === 0) {
      log(`${id}: already recorded, skipping`);
      continue;
    }
    if (config.runBudget !== undefined && spent >= config.runBudget) {
      stopped = "The run budget was spent.";
      break;
    }
    if (
      options.requireRepro ||
      options.imageExec ||
      options.requireVisibleCheck
    )
      await builds.get(id);
    const prepared = await helper.prepare(id);
    // The agents get a wrapper outside the helper's home, not the helper's command line.
    const imageExec = options.imageExec
      ? [
          await writeExecWrapper(
            join(options.outDir, "exec", id),
            helper.execPrefix(id),
          ),
        ]
      : undefined;
    const reproCommand = options.requireRepro
      ? reproCommandFor(helper, id, options.reproCommand)
      : undefined;
    const patches = new Map<string, { bytes: number; leaks: string[] }>();
    let reason: string | undefined;
    try {
      for (const arm of pending) {
        if (config.runBudget !== undefined && spent >= config.runBudget) {
          reason = "The run budget was spent.";
          break;
        }
        // Only this instance's files may exist: a later base holds earlier fixes.
        await helper.assertIsolated(id);
        log(`${id}: running ${arm} x${config.repeats}`);
        const task: Task = {
          id,
          group: instance.repo,
          prompt: swebenchPrompt(instance, imageExec),
          fixture:
            options.localize && arm === "agenthead"
              ? await indexedCopy(prepared.fixture)
              : prepared.fixture,
          check: [...PLACEHOLDER_CHECK],
        };
        const attempts = await runTasks([task], adapter, {
          ...config,
          // The wrapper is the only command an agent's Bash may run, and the
          // implementer gets Bash for it.
          ...(imageExec && isRoutedAgent(config.agent)
            ? { implementerBash: true, bashAllow: [`${imageExec[0]} *`] }
            : {}),
          configurations: [arm],
          leakGuard,
          resumeEventPath: join(outDir, "resume-event.json"),
          // Attempt workspaces live with the instance's other files, and go with them.
          workspaceRoot: join(prepared.instanceDir, "workspaces"),
          ...(options.localize && arm === "agenthead"
            ? { localize: "graph" as const }
            : {}),
          ...(reproCommand ? { repro: { command: reproCommand } } : {}),
          ...(options.requireVisibleCheck
            ? { requiredChecks: [visibleCheckCommandFor(helper, instance)] }
            : {}),
          ...(config.runBudget === undefined
            ? {}
            : { runBudget: Math.max(0, config.runBudget - spent) }),
          onStop: (why) => {
            reason = why;
            config.onStop?.(why);
          },
          onWorkspace: async ({ configuration, repeat, workspace }) => {
            const model = attemptModelName(label, configuration, repeat);
            const collected = await helper.collect({
              instanceId: id,
              workspace,
              model,
              out: join(outDir, "predictions", `${model}.jsonl`),
              canary: guard.canary,
              denyPaths: leakGuard.paths,
            });
            patches.set(model, {
              bytes: collected.patchBytes,
              leaks: collected.leaks,
            });
          },
        });
        for (const attempt of attempts) {
          const modelName = attemptModelName(
            label,
            attempt.configuration,
            attempt.repeat,
          );
          spent += attempt.cost;
          const patch = patches.get(modelName);
          const line: AttemptLine = {
            instanceId: id,
            repo: instance.repo,
            label,
            arm: attempt.configuration,
            repeat: attempt.repeat,
            modelName,
            ...(options.requireVisibleCheck
              ? { requiredChecks: true as const }
              : {}),
            patchBytes: patch?.bytes ?? 0,
            contaminated: [
              ...(patch?.leaks.length
                ? [
                    `the patch contains grading-only data (${patch.leaks.length})`,
                  ]
                : []),
              ...(attempt.conductor?.contamination ?? []),
            ],
            attempt,
          };
          await appendFile(attemptsPath, JSON.stringify(line) + "\n");
          done.push(line);
        }
        if (reason) break;
      }
    } finally {
      await helper.clean([id]).catch(() => undefined);
    }
    if (reason) {
      stopped = reason;
      break;
    }
  }
  if (stopped) log(`stopped before every instance ran: ${stopped}`);
  if (options.grade === false || done.length === 0) return undefined;
  return gradeRun({ ...options, log }, builds, done, runTag, stopped);
}

/** Grade every (arm, repeat) predictions file and write results, report.json and report.md. */
async function gradeRun(
  options: Pick<
    SwebenchRunOptions,
    | "outDir"
    | "helper"
    | "gradeWorkers"
    | "gradeTimeoutSeconds"
    | "keepGradingLogs"
    | "log"
  >,
  builds: ReadonlyMap<string, Promise<void>>,
  lines: readonly AttemptLine[],
  runTag: string,
  stopped?: string,
): Promise<SwebenchReport> {
  const log = options.log ?? (() => undefined);
  for (const [id, build] of builds)
    if (lines.some((line) => line.instanceId === id)) await build;
  const sets = new Map<string, AttemptLine[]>();
  for (const line of lines)
    sets.set(line.modelName, [...(sets.get(line.modelName) ?? []), line]);
  const records: SwebenchRecord[] = [];
  for (const [modelName, group] of sets) {
    log(`grading ${modelName} (${group.length} patches)`);
    const graded = await options.helper.grade({
      predictions: join(options.outDir, "predictions", `${modelName}.jsonl`),
      runId: `${runTag}-${modelName}`,
      workers: options.gradeWorkers,
      timeoutSeconds: options.gradeTimeoutSeconds,
      keepLogs: options.keepGradingLogs,
    });
    await writeFile(
      join(options.outDir, `grade-${modelName}.json`),
      JSON.stringify(graded, null, 2) + "\n",
    );
    for (const line of group) {
      const entry = graded.results[line.instanceId] ?? {
        status: "error" as const,
        resolved: false,
        reason: "not graded",
      };
      records.push(recordOf(line, entry));
    }
  }
  const run = JSON.parse(
    await readFile(join(options.outDir, "run.json"), "utf8"),
  ) as unknown;
  const report = buildSwebenchReport(
    records,
    [run],
    stopped ? [`The run stopped before every instance ran: ${stopped}`] : [],
  );
  await writeFile(
    join(options.outDir, "records.json"),
    JSON.stringify(records, null, 2) + "\n",
  );
  await writeFile(
    join(options.outDir, "report.json"),
    JSON.stringify({ ...report, ...(stopped ? { stopped } : {}) }, null, 2) +
      "\n",
  );
  await writeFile(
    join(options.outDir, "report.md"),
    renderSwebenchMarkdown(report),
  );
  return report;
}

/** A graded attempt: the harness verdict joined to the runner's telemetry. */
export function recordOf(line: AttemptLine, entry: GradeEntry): SwebenchRecord {
  const { attempt } = line;
  const conductor = attempt.conductor;
  const verifiedByConductor =
    conductor === undefined ||
    (conductor.status === "ship" &&
      (conductor.repro === undefined ||
        conductor.repro.outcome === "verified"));
  const contaminated = line.contaminated ?? [];
  return {
    instanceId: line.instanceId,
    repo: line.repo,
    label: line.label,
    arm: line.arm,
    repeat: line.repeat,
    status: entry.status,
    resolved: entry.resolved,
    ...(line.requiredChecks ? { requiredChecks: true as const } : {}),
    verifiedSuccess:
      entry.resolved &&
      verifiedByConductor &&
      (!line.requiredChecks || conductor?.checkPolicy === "executed"),
    cost: attempt.cost,
    inputTokens: attempt.inputTokens,
    cachedTokens: attempt.cachedTokens,
    cacheWriteTokens: attempt.cacheWriteTokens,
    ...(attempt.cacheWriteTokensByTtl
      ? { cacheWriteTokensByTtl: attempt.cacheWriteTokensByTtl }
      : {}),
    uncachedInputTokens:
      attempt.inputTokens - attempt.cachedTokens - attempt.cacheWriteTokens,
    outputTokens: attempt.outputTokens,
    wallTimeMs: attempt.wallTimeMs,
    ...(entry.infra_failure ? { infraFailure: true } : {}),
    ...(contaminated.length ? { contaminated } : {}),
    ...(attempt.error ? { attemptError: attempt.error } : {}),
    ...(attempt.reason === "budget" || conductor?.status === "budget"
      ? { stoppedOnBudget: true }
      : {}),
    ...(conductor?.status === "unverified_patch"
      ? { unverifiedPatch: true }
      : {}),
    ...(attempt.costEstimated ? { costEstimated: true } : {}),
    ...(attempt.costLowerBound ? { costLowerBound: true } : {}),
    ...(conductor
      ? {
          conductorStatus: conductor.status,
          tokensByRole: conductor.tokensByRole,
          ...(conductor.planChars === undefined
            ? {}
            : { planChars: conductor.planChars }),
          ...(conductor.planOverdraft
            ? { planOverdraft: conductor.planOverdraft }
            : {}),
          calls: conductor.calls.map((call) => ({
            ...(call.usageMetadata
              ? { usageMetadata: call.usageMetadata }
              : {}),
            ...(call.promptFingerprint
              ? { promptFingerprint: call.promptFingerprint }
              : {}),
            ...(call.costLowerBound ? { costLowerBound: true as const } : {}),
            ...(call.reportedCostUsd === undefined
              ? {}
              : { reportedCostUsd: call.reportedCostUsd }),
            role: call.role,
            round: call.round,
            tokens: call.tokens,
            // Per-call cache reads and writes; lines from older runs lack them.
            ...(call.usage
              ? {
                  inputTokens: call.usage.inputTokens,
                  cachedTokens: call.usage.cachedTokens,
                  cacheWriteTokens: call.usage.cacheWriteTokens,
                  ...(call.usage.cacheWriteTokensByTtl
                    ? {
                        cacheWriteTokensByTtl: call.usage.cacheWriteTokensByTtl,
                      }
                    : {}),
                  uncachedInputTokens:
                    call.usage.inputTokens -
                    call.usage.cachedTokens -
                    call.usage.cacheWriteTokens,
                  outputTokens: call.usage.outputTokens,
                }
              : {}),
            ...(call.session
              ? {
                  session: {
                    requested: true as const,
                    resumed: call.session.resumed,
                    ...(call.session.differenced
                      ? { differenced: true as const }
                      : {}),
                    ...(call.session.fresh
                      ? { fresh: call.session.fresh }
                      : {}),
                  },
                }
              : {}),
            ...(call.usageLowerBound ? { usageLowerBound: true as const } : {}),
            ...(call.turns === undefined ? {} : { turns: call.turns }),
            ...(call.outputChars === undefined
              ? {}
              : { outputChars: call.outputChars }),
            ...(call.timedOut ? { timedOut: true as const } : {}),
            ...(call.usageSource ? { usageSource: call.usageSource } : {}),
            ...(call.provider
              ? {
                  provider: call.provider,
                  ...(call.local ? { local: call.local } : {}),
                  ...(call.equivalentCost === undefined
                    ? {}
                    : { equivalentCost: call.equivalentCost }),
                  ...(call.localFailure
                    ? { localFailure: call.localFailure }
                    : {}),
                }
              : {}),
          })),
        }
      : {}),
    ...(attempt.pack ? { pack: attempt.pack } : {}),
  };
}

/** Grade a finished or interrupted run directory again, or for the first time (--no-grade). */
export async function gradeRunDir(options: {
  outDir: string;
  helper: SwebenchHelper;
  gradeWorkers?: number;
  gradeTimeoutSeconds?: number;
  keepGradingLogs?: boolean;
  buildWorkers?: number;
  log?: (line: string) => void;
}): Promise<SwebenchReport> {
  const lines = await readLines<AttemptLine>(
    join(options.outDir, "attempts.jsonl"),
  );
  if (lines.length === 0) throw new Error(`No attempts in ${options.outDir}`);
  const run = JSON.parse(
    await readFile(join(options.outDir, "run.json"), "utf8"),
  ) as { runTag: string };
  const builds = startImageBuilds(
    options.helper,
    [...new Set(lines.map((line) => line.instanceId))],
    options.buildWorkers ?? 2,
    options.log,
  );
  return gradeRun(options, builds, lines, run.runTag);
}

/** Merge the records of several run directories into one report. */
export async function reportFromRunDirs(
  dirs: readonly string[],
): Promise<SwebenchReport> {
  const records: SwebenchRecord[] = [];
  const runs: unknown[] = [];
  const notices: string[] = [];
  for (const dir of dirs) {
    records.push(
      ...JSON.parse(await readFile(join(dir, "records.json"), "utf8")),
    );
    runs.push(JSON.parse(await readFile(join(dir, "run.json"), "utf8")));
    // Each run directory's own report says whether it stopped early, such as on its USD cap.
    const stopped = (
      JSON.parse(
        await readFile(join(dir, "report.json"), "utf8").catch(() => "{}"),
      ) as { stopped?: string }
    ).stopped;
    if (stopped)
      notices.push(
        `${dir.split(/[\\/]/).filter(Boolean).at(-1)} stopped before every instance ran: ${stopped}`,
      );
  }
  return buildSwebenchReport(records, runs, notices);
}
