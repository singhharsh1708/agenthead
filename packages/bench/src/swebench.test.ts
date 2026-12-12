import {
  access,
  chmod,
  cp,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  PythonHelper,
  reproCommandFor,
  visibleCheckCommandFor,
  gradeRunDir,
  cleanExecCheck,
  imageExecCheck,
  oracleAgent,
  parseShard,
  recordOf,
  reportFromRunDirs,
  runSwebench,
  startImageBuilds,
  swebenchPrompt,
  withSwebenchDefaults,
  writeExecWrapper,
  SWEBENCH_ATTEMPT_TIMEOUT_MS,
  SWEBENCH_ROLE_TIMEOUTS_MS,
  type AttemptLine,
  type SwebenchHelper,
} from "./swebench.js";
import type { Attempt, RunConfig } from "./runner.js";
import { fakeHelper, newCalls } from "./swebench-fake.js";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "swebench-test-"));
});
afterEach(() => rm(root, { recursive: true, force: true }));

const oracleConfig = (
  agent: "gold" | "empty" | "touch",
  extra: Partial<RunConfig> = {},
): RunConfig => ({
  agent,
  model: "oracle",
  budget: 1,
  permissions: "workspace-write",
  repeats: 1,
  rates: { input: 0, output: 0, cached: 0 },
  checkTimeoutMs: 60_000,
  contextBudget: "adaptive",
  ...extra,
});

const run = (
  helper: SwebenchHelper,
  agent: "gold" | "empty" | "touch",
  extra: Partial<Parameters<typeof runSwebench>[0]> = {},
  config: Partial<RunConfig> = {},
) =>
  runSwebench({
    outDir: join(root, "out"),
    helper,
    adapter: oracleAgent(agent, new Map()),
    config: oracleConfig(agent, config),
    arms: ["baseline", "agenthead"],
    label: agent,
    select: { ids: ["a__a-1", "b__b-2"] },
    ...extra,
  });

describe("runSwebench with the validation agents", () => {
  it("grades gold patches as resolved, both arms, with no cost", async () => {
    const calls = newCalls();
    const report = await run(
      fakeHelper(root, ["a__a-1", "b__b-2"], calls),
      "gold",
    );
    expect(report!.records).toHaveLength(4);
    expect(
      report!.records.every((r) => r.resolved && r.status === "resolved"),
    ).toBe(true);
    expect(report!.records.every((r) => r.cost === 0)).toBe(true);
    expect(
      report!.series.map((s) => [s.series, s.resolved, s.attempts]),
    ).toEqual([
      ["gold/agenthead", 2, 2],
      ["gold/baseline", 2, 2],
    ]);
    expect(calls.prepare.sort()).toEqual(["a__a-1", "b__b-2"]);
    expect(calls.clean.sort()).toEqual(["a__a-1", "b__b-2"]);
    expect(calls.grade).toHaveLength(2);
  });

  it("grades an empty patch and an unrelated one as unresolved", async () => {
    const empty = await run(
      fakeHelper(root, ["a__a-1", "b__b-2"], newCalls()),
      "empty",
    );
    expect(empty!.records.map((r) => r.status)).toEqual(
      Array(4).fill("empty_patch"),
    );
    expect(empty!.records.some((r) => r.resolved)).toBe(false);

    await rm(join(root, "out"), { recursive: true });
    const touch = await run(
      fakeHelper(root, ["a__a-1", "b__b-2"], newCalls()),
      "touch",
    );
    expect(touch!.records.map((r) => r.status)).toEqual(
      Array(4).fill("unresolved"),
    );
  });

  it("writes one predictions file per arm and repeat, named by the harness model", async () => {
    await run(
      fakeHelper(root, ["a__a-1", "b__b-2"], newCalls()),
      "gold",
      {},
      { repeats: 2 },
    );
    expect((await readdir(join(root, "out", "predictions"))).sort()).toEqual([
      "gold-agenthead-r1.jsonl",
      "gold-agenthead-r2.jsonl",
      "gold-baseline-r1.jsonl",
      "gold-baseline-r2.jsonl",
    ]);
    const lines = (
      await readFile(
        join(root, "out", "predictions", "gold-baseline-r2.jsonl"),
        "utf8",
      )
    )
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(lines.map((l) => l.instance_id)).toEqual(["a__a-1", "b__b-2"]);
    expect(Object.keys(lines[0]).sort()).toEqual([
      "instance_id",
      "model_name_or_path",
      "model_patch",
    ]);
  });

  it("writes the report files and keeps every attempt for resuming", async () => {
    await run(fakeHelper(root, ["a__a-1", "b__b-2"], newCalls()), "gold");
    const files = (await readdir(join(root, "out"))).sort();
    expect(files).toEqual(
      expect.arrayContaining([
        "attempts.jsonl",
        "grade-gold-agenthead-r1.json",
        "records.json",
        "report.json",
        "report.md",
        "run.json",
      ]),
    );
    const meta = JSON.parse(
      await readFile(join(root, "out", "run.json"), "utf8"),
    );
    expect(meta).toMatchObject({
      label: "gold",
      agent: "gold",
      dataset: "fake/dataset",
      instanceIds: ["a__a-1", "b__b-2"],
    });
    expect(await readFile(join(root, "out", "report.md"), "utf8")).toContain(
      "SWE-bench Verified",
    );
  });

  it("resumes without redoing recorded instances", async () => {
    const first = newCalls();
    await run(fakeHelper(root, ["a__a-1", "b__b-2"], first), "gold");
    const second = newCalls();
    const report = await run(
      fakeHelper(root, ["a__a-1", "b__b-2"], second),
      "gold",
    );
    expect(second.prepare).toEqual([]);
    expect(second.collect).toEqual([]);
    expect(report!.records).toHaveLength(4);
    const tag = (await readFile(join(root, "out", "run.json"), "utf8")).match(
      /ah-\d+/,
    )![0];
    expect(second.grade[0]).toContain(tag);
    // Same run ids, so the harness's own cache keeps agreeing with the records.
    expect(second.grade.sort()).toEqual(first.grade.sort());
  });

  it("refuses to resume a directory that holds another run", async () => {
    await run(fakeHelper(root, ["a__a-1"], newCalls()), "gold", {
      select: { ids: ["a__a-1"] },
    });
    await expect(
      run(fakeHelper(root, ["a__a-1"], newCalls()), "gold", {
        label: "other",
        select: { ids: ["a__a-1"] },
      }),
    ).rejects.toThrow("holds run 'gold'");
  });

  it("collects patches and stops when grading is off, then grades the directory later", async () => {
    const calls = newCalls();
    const none = await run(
      fakeHelper(root, ["a__a-1", "b__b-2"], calls),
      "gold",
      { grade: false },
    );
    expect(none).toBeUndefined();
    expect(calls.grade).toEqual([]);
    expect(calls.build).toEqual([]);

    const report = await gradeRunDir({
      outDir: join(root, "out"),
      helper: fakeHelper(root, ["a__a-1", "b__b-2"], calls),
    });
    expect(report.records.filter((r) => r.resolved)).toHaveLength(4);
    expect(calls.build.sort()).toEqual(["a__a-1", "b__b-2"]);
  });

  it("indexes the pack arm's copy only, so the no-pack arm carries no AgentHead index", async () => {
    const report = await run(fakeHelper(root, ["a__a-1"], newCalls()), "gold", {
      localize: true,
      select: { ids: ["a__a-1"] },
    });
    expect(report!.records.every((r) => r.resolved)).toBe(true);
    const work = join(root, "work", "a__a-1");
    await expect(
      access(join(work, "fixture-graph", ".agenthead", "graph.db")),
    ).resolves.toBeUndefined();
    await expect(access(join(work, "fixture", ".agenthead"))).rejects.toThrow();
    const meta = JSON.parse(
      await readFile(join(root, "out", "run.json"), "utf8"),
    );
    expect(meta.localize).toBe(true);
  });

  it("sets up the public data before anything runs and hands the canary to every collect", async () => {
    const calls = newCalls();
    const seen: unknown[] = [];
    const helper = fakeHelper(root, ["a__a-1"], calls);
    const collect = helper.collect.bind(helper);
    helper.collect = async (options) => {
      seen.push([options.canary, options.denyPaths]);
      return collect(options);
    };
    await run(helper, "gold", { select: { ids: ["a__a-1"] } });
    expect(calls.setup).toEqual(["setup"]);
    expect(seen).toEqual([
      ["agenthead-canary-test", [join(root, "home")]],
      ["agenthead-canary-test", [join(root, "home")]],
    ]);
  });

  it("marks an attempt whose patch carries grading-only data as contaminated and counts it as unresolved", async () => {
    const helper = fakeHelper(root, ["a__a-1", "b__b-2"], newCalls());
    const collect = helper.collect.bind(helper);
    helper.collect = async (options) => {
      const result = await collect(options);
      return options.instanceId === "b__b-2"
        ? { ...result, leaks: ["agenthead-canary-test"] }
        : result;
    };
    const report = await run(helper, "gold", { arms: ["baseline"] });
    const leaked = report!.records.find((r) => r.instanceId === "b__b-2")!;
    // The harness said resolved; the report does not credit it.
    expect(leaked.resolved).toBe(true);
    expect(leaked.contaminated).toEqual([
      "the patch contains grading-only data (1)",
    ]);
    const series = report!.series[0]!;
    expect([series.attempts, series.contaminated, series.resolved]).toEqual([
      2, 1, 1,
    ]);
    expect(report!.suspect).toEqual(["gold/baseline"]);
    const markdown = await readFile(join(root, "out", "report.md"), "utf8");
    expect(markdown).toContain("SUSPECT: gold/baseline");
    expect(markdown).toContain("| gold/baseline | 1 | 0 | 0 |");
  });

  it("asserts isolation before every arm and stops when another instance's files exist", async () => {
    const calls = newCalls();
    await run(fakeHelper(root, ["a__a-1"], calls), "gold", {
      select: { ids: ["a__a-1"] },
    });
    expect(calls.isolated).toEqual(["a__a-1", "a__a-1"]);
    await rm(join(root, "out"), { recursive: true });
    const agents: string[] = [];
    const helper = fakeHelper(root, ["a__a-1"], newCalls());
    helper.assertIsolated = async () => {
      throw new Error("files of other instances exist");
    };
    const collect = helper.collect.bind(helper);
    helper.collect = async (options) => {
      agents.push(options.instanceId);
      return collect(options);
    };
    await expect(
      run(helper, "gold", { select: { ids: ["a__a-1"] } }),
    ).rejects.toThrow("files of other instances exist");
    // No attempt started, so nothing was collected.
    expect(agents).toEqual([]);
  });

  it("keeps attempt workspaces with the instance's other files", async () => {
    const seen: string[] = [];
    const helper = fakeHelper(root, ["a__a-1"], newCalls());
    const collect = helper.collect.bind(helper);
    helper.collect = async (options) => {
      seen.push(options.workspace);
      return collect(options);
    };
    await run(helper, "gold", {
      select: { ids: ["a__a-1"] },
      arms: ["baseline"],
    });
    expect(seen).toHaveLength(1);
    expect(
      seen[0]!.startsWith(join(root, "work", "a__a-1", "workspaces")),
    ).toBe(true);
  });

  it("resumes per arm, so a run that stopped between arms does not rerun the first", async () => {
    const first = newCalls();
    await run(fakeHelper(root, ["a__a-1"], first), "gold", {
      arms: ["baseline"],
      select: { ids: ["a__a-1"] },
    });
    const second = newCalls();
    const report = await run(fakeHelper(root, ["a__a-1"], second), "gold", {
      select: { ids: ["a__a-1"] },
    });
    expect(second.collect).toEqual(["a__a-1:gold-agenthead-r1"]);
    expect(report!.records).toHaveLength(2);
  });

  it("arms can be limited to one", async () => {
    const report = await run(fakeHelper(root, ["a__a-1"], newCalls()), "gold", {
      arms: ["agenthead"],
      select: { ids: ["a__a-1"] },
    });
    expect(report!.series.map((s) => s.series)).toEqual(["gold/agenthead"]);
  });

  it("stops before an instance once the run budget is spent", async () => {
    const lines: string[] = [];
    // The gold agent costs nothing, so a zero budget is spent from the start.
    const report = await run(
      fakeHelper(root, ["a__a-1", "b__b-2"], newCalls()),
      "gold",
      { log: (line) => lines.push(line) },
      { runBudget: 0 },
    );
    // Nothing ran, so there is nothing to grade and no report to build.
    expect(report).toBeUndefined();
    expect(lines.join("\n")).toContain("run budget was spent");
  });

  it("merges run directories into one report", async () => {
    await run(fakeHelper(root, ["a__a-1", "b__b-2"], newCalls()), "gold");
    const merged = await reportFromRunDirs([
      join(root, "out"),
      join(root, "out"),
    ]);
    expect(merged.records).toHaveLength(8);
    expect(merged.runs).toHaveLength(2);
  });

  it("carries each directory's early stop into the merged report's warnings", async () => {
    await run(fakeHelper(root, ["a__a-1"], newCalls()), "gold", {
      select: { ids: ["a__a-1"] },
    });
    const file = join(root, "out", "report.json");
    const saved = JSON.parse(await readFile(file, "utf8"));
    await writeFile(
      file,
      JSON.stringify({ ...saved, stopped: "The run budget was spent." }),
    );
    const merged = await reportFromRunDirs([join(root, "out")]);
    expect(merged.warnings).toEqual([
      "out stopped before every instance ran: The run budget was spent.",
    ]);
    // A directory with no report.json (a run that never graded) adds no notice.
    await rm(file);
    expect((await reportFromRunDirs([join(root, "out")])).warnings).toEqual([]);
  });
});

describe("oracleAgent", () => {
  it("fails loudly when a gold patch is missing", async () => {
    const agent = oracleAgent("gold", new Map());
    await expect(
      agent.run({ id: "x", group: "g", prompt: "p" }, {
        workspace: root,
      } as never),
    ).rejects.toThrow("No gold patch loaded for x");
  });
});

describe("reproCommandFor", () => {
  const helper = { execPrefix: (id: string) => ["run-in", id, "--"] };

  it("runs the repro file as a script in the instance's image by default", () => {
    expect(reproCommandFor(helper, "a__a-1")).toEqual([
      "run-in",
      "a__a-1",
      "--",
      "python",
      "{file}",
    ]);
  });

  it("fills in the instance of a custom template and leaves {file} for the conductor", () => {
    expect(
      reproCommandFor(helper, "a__a-1", ["x", "{instance}", "{file}"]),
    ).toEqual(["x", "a__a-1", "{file}"]);
  });
});

describe("swebenchPrompt", () => {
  const instance = { repo: "a/b", problem_statement: "  The bug.  \n" };

  it("holds the issue and nothing from the evaluation", () => {
    const text = swebenchPrompt(instance);
    expect(text).toContain("checkout of a/b");
    expect(text.endsWith("Issue:\nThe bug.")).toBe(true);
    expect(text).not.toMatch(/FAIL_TO_PASS|hint/i);
  });

  it("explains how to run code in the image when asked", () => {
    expect(swebenchPrompt(instance, ["uv", "run", "a b", "--"])).toContain(
      "uv run 'a b' -- <command>",
    );
  });
});

describe.skipIf(process.platform === "win32")("imageExecCheck", () => {
  async function script(body: string) {
    const path = join(root, "fake-exec.sh");
    await writeFile(path, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    return path;
  }
  const withExec = (calls: ReturnType<typeof newCalls>, path: string) => ({
    ...fakeHelper(root, ["a__a-1", "b__b-2"], calls),
    execPrefix: (id: string) => [path, id, "--"],
  });

  it("builds the shard's first instance, runs python in its image and cleans up", async () => {
    const calls = newCalls();
    const path = await script(
      '[ "$1" = b__b-2 ] && [ "$3" = python ] && [ "$4" = -c ] && echo 1',
    );
    const message = await imageExecCheck({
      helper: withExec(calls, path),
      select: { sample: 2, seed: 0 },
      shard: { index: 2, count: 2 },
    });
    expect(message).toContain("b__b-2");
    expect(calls.build).toEqual(["b__b-2"]);
    expect(calls.prepare).toEqual(["b__b-2"]);
    expect(calls.clean).toEqual(["b__b-2"]);
  });

  it("fails, and still cleans up, when the command fails or prints something else", async () => {
    for (const [body, error] of [
      ["echo no image >&2; exit 3", "failed"],
      ["echo 2", "printed '2', not 1"],
    ] as const) {
      const calls = newCalls();
      await expect(
        imageExecCheck({
          helper: withExec(calls, await script(body)),
          select: { ids: ["a__a-1"] },
        }),
      ).rejects.toThrow(error);
      expect(calls.clean).toEqual(["a__a-1"]);
    }
  });

  it("fails when nothing is selected", async () => {
    await expect(
      imageExecCheck({
        helper: withExec(newCalls(), await script("echo 1")),
        select: { ids: [] },
      }),
    ).rejects.toThrow("No instance selected");
  });
});

describe.skipIf(process.platform === "win32")(
  "exec-check, preflight and clean in order",
  () => {
    /**
     * A helper whose instance exists only between prepare and clean, like the real
     * one, and whose exec fails unless it does (the real one needs the pristine
     * export), as the preflight's wrapper call does.
     */
    function stateful() {
      const base = fakeHelper(root, ["a__a-1", "b__b-2"], newCalls());
      const dir = (id: string) => join(root, "work", id);
      const helper: SwebenchHelper = {
        ...base,
        async clean(ids) {
          for (const id of ids)
            await rm(dir(id), { recursive: true, force: true });
        },
        async assertIsolated(id) {
          const others = (
            await readdir(join(root, "work")).catch(() => [])
          ).filter((name) => name !== id);
          if (others.length) throw new Error("files of other instances exist");
        },
        execPrefix: (id) => [
          process.execPath,
          "-e",
          // The real helper diffs the working directory against the instance's
          // export, so a directory that is not a copy of its checkout fails.
          `const fs = require("node:fs"); if (!fs.existsSync(${JSON.stringify(dir(id))})) { console.error("no pristine export"); process.exit(4); } if (!fs.existsSync("pkg/mod.py")) { console.error("corrupt patch"); process.exit(5); } console.log(1)`,
          "--",
        ],
      };
      return { helper, dir };
    }
    const runWrapper = async (wrapper: string, cwd: string) => {
      const { execFile } = await import("node:child_process");
      return new Promise<number>((resolve) =>
        execFile(wrapper, ["python", "-c", "print(1)"], { cwd }, (error) =>
          resolve(error ? ((error as { code?: number }).code ?? 1) : 0),
        ),
      );
    };

    it("runs the wrapper while the instance exists, and leaves nothing after the clean", async () => {
      const { helper, dir } = stateful();
      const out = join(root, "out");
      const message = await imageExecCheck({
        helper,
        select: { ids: ["a__a-1"] },
        outDir: out,
        keep: true,
      });
      expect(message).toContain("kept");
      // The preflight's wrapper call works because the instance is still there...
      const wrapper = join(out, "exec", "preflight", "run-in-image");
      // The checkout to run it in is recorded beside the wrapper.
      const fixture = (
        await readFile(join(out, "exec", "preflight", "fixture"), "utf8")
      ).trim();
      expect(fixture).toBe(dir("a__a-1") + "/fixture");
      // The preflight runs in a copy of it, as an attempt's workspace is.
      const copy = join(root, "copy");
      await cp(fixture, copy, { recursive: true });
      expect(await runWrapper(wrapper, copy)).toBe(0);
      // Any other working directory is the CI failure: an invalid patch.
      expect(await runWrapper(wrapper, await mkdtemp(join(root, "x-")))).toBe(
        5,
      );
      // ...and the run could not start another instance yet.
      await expect(helper.assertIsolated("b__b-2")).rejects.toThrow("other");
      expect(await cleanExecCheck({ helper, outDir: out })).toBe(
        "Cleaned a__a-1.",
      );
      // Nothing is left: no instance, no record, and the run's isolation check passes.
      await expect(access(dir("a__a-1"))).rejects.toThrow();
      await expect(
        access(join(out, "exec", "preflight", "instance")),
      ).rejects.toThrow();
      await expect(
        access(join(out, "exec", "preflight", "fixture")),
      ).rejects.toThrow();
      await helper.assertIsolated("b__b-2");
      expect(await runWrapper(wrapper, copy)).toBe(4);
      expect(await cleanExecCheck({ helper, outDir: out })).toContain(
        "Nothing",
      );
    });

    it("cleans itself without --keep, and when the check fails", async () => {
      for (const keep of [false, true]) {
        const { helper, dir } = stateful();
        const out = join(root, `out-${keep}`);
        await imageExecCheck({
          helper: keep
            ? {
                ...helper,
                execPrefix: () => [
                  process.execPath,
                  "-e",
                  "process.exit(3)",
                  "--",
                ],
              }
            : helper,
          select: { ids: ["a__a-1"] },
          outDir: out,
          keep,
        }).catch(() => undefined);
        await expect(access(dir("a__a-1"))).rejects.toThrow();
        expect(await cleanExecCheck({ helper, outDir: out })).toContain(
          "Nothing",
        );
      }
    });
  },
);

describe.skipIf(process.platform === "win32")("writeExecWrapper", () => {
  it("writes an executable script that runs its arguments after the helper's prefix, quoting each word", async () => {
    const path = await writeExecWrapper(join(root, "w"), [
      "uv",
      "run",
      "a b",
      "--",
    ]);
    expect(await readFile(path, "utf8")).toBe(
      "#!/bin/sh\nexec uv run 'a b' -- \"$@\"\n",
    );
    expect((await stat(path)).mode & 0o111).not.toBe(0);
  });
});

describe("recordOf", () => {
  const attempt = (extra: Partial<Attempt> = {}) =>
    ({
      cost: 1.5,
      inputTokens: 10,
      cachedTokens: 5,
      cacheWriteTokens: 1,
      outputTokens: 2,
      wallTimeMs: 99,
      ...extra,
    }) as Attempt;
  const line = (a: Attempt): AttemptLine => ({
    instanceId: "a__a-1",
    repo: "a/a",
    label: "team",
    arm: "agenthead",
    repeat: 1,
    modelName: "team-agenthead-r1",
    patchBytes: 5,
    contaminated: [],
    attempt: a,
  });
  const resolved = { status: "resolved" as const, resolved: true };

  it("takes the verdict from the harness and the numbers from the attempt", () => {
    expect(recordOf(line(attempt()), resolved)).toMatchObject({
      resolved: true,
      verifiedSuccess: true,
      cost: 1.5,
      outputTokens: 2,
    });
  });

  it("is not a verified success unless the conductor shipped it", () => {
    const blocked = attempt({
      conductor: {
        status: "block",
        calls: [],
      } as unknown as Attempt["conductor"],
    });
    expect(recordOf(line(blocked), resolved)).toMatchObject({
      resolved: true,
      verifiedSuccess: false,
    });
    const shipped = attempt({
      conductor: {
        status: "ship",
        calls: [],
      } as unknown as Attempt["conductor"],
    });
    expect(recordOf(line(shipped), resolved).verifiedSuccess).toBe(true);
  });

  it("needs a verified repro when one was required", () => {
    const base = { status: "ship", calls: [] } as const;
    const bad = attempt({
      conductor: { ...base, repro: { outcome: "repro_invalid" } } as never,
    });
    const good = attempt({
      conductor: { ...base, repro: { outcome: "verified" } } as never,
    });
    expect(recordOf(line(bad), resolved).verifiedSuccess).toBe(false);
    expect(recordOf(line(good), resolved).verifiedSuccess).toBe(true);
  });

  it("carries contamination through to the record", () => {
    expect(
      recordOf(
        { ...line(attempt()), contaminated: ["canary in output"] },
        resolved,
      ),
    ).toMatchObject({ contaminated: ["canary in output"] });
    expect(recordOf(line(attempt()), resolved).contaminated).toBeUndefined();
  });

  it("never verifies an unresolved attempt and carries failure notes", () => {
    const failed = attempt({ error: "timed out" });
    expect(
      recordOf(line(failed), {
        status: "error",
        resolved: false,
        infra_failure: true,
      }),
    ).toMatchObject({
      resolved: false,
      verifiedSuccess: false,
      infraFailure: true,
      attemptError: "timed out",
    });
  });
});

describe("startImageBuilds", () => {
  it("builds at most `workers` at a time, in order", async () => {
    let running = 0;
    let peak = 0;
    const order: string[] = [];
    const builds = startImageBuilds(
      {
        async build([id]) {
          running++;
          peak = Math.max(peak, running);
          order.push(id!);
          await new Promise((resolve) => setTimeout(resolve, 5));
          running--;
          return [];
        },
      },
      ["a", "b", "c", "d"],
      2,
    );
    await Promise.all(builds.values());
    expect(peak).toBe(2);
    expect(order).toEqual(["a", "b", "c", "d"]);
  });

  it("reports a failed build to whoever awaits it, and still builds the rest", async () => {
    const builds = startImageBuilds(
      {
        async build([id]) {
          if (id === "b") throw new Error("no image");
          return [];
        },
      },
      ["a", "b", "c"],
      1,
    );
    await expect(builds.get("b")).rejects.toThrow("no image");
    await expect(builds.get("c")).resolves.toBeUndefined();
  });
});

describe("PythonHelper", () => {
  it.skipIf(process.platform === "win32")(
    "calls uv with the project, script and home, and reads the last stdout line as JSON",
    async () => {
      const log = join(root, "args.txt");
      const uv = join(root, "uv");
      await writeFile(
        uv,
        `#!/bin/sh\nprintf '%s\\n' "$@" > '${log}'\necho progress >&2\necho '{"dataset":"d","datasetSha256":"s","seed":5,"instances":[]}'\n`,
      );
      await chmod(uv, 0o755);
      const helper = new PythonHelper({
        uv,
        home: join(root, "home"),
        dir: join(root, "proj"),
      });
      const selection = await helper.select({
        sample: 3,
        seed: 5,
        repos: ["a/b"],
      });
      expect(selection.seed).toBe(5);
      expect((await readFile(log, "utf8")).trim().split("\n")).toEqual([
        "run",
        "--quiet",
        "--project",
        join(root, "proj"),
        "python",
        join(root, "proj", "swebench_cli.py"),
        "--home",
        join(root, "home"),
        "select",
        "--sample",
        "3",
        "--seed",
        "5",
        "--repo",
        "a/b",
      ]);
      expect(helper.execPrefix("x__y-1").slice(-4)).toEqual([
        "exec",
        "--instance",
        "x__y-1",
        "--",
      ]);
    },
  );

  it.skipIf(process.platform === "win32")(
    "fails with the command name when the helper exits non-zero",
    async () => {
      const uv = join(root, "uv");
      await writeFile(uv, "#!/bin/sh\nexit 3\n");
      await chmod(uv, 0o755);
      await expect(
        new PythonHelper({ uv, dir: root }).grade({
          predictions: "p",
          runId: "r",
        }),
      ).rejects.toThrow("'grade' failed (exit 3)");
    },
  );
});

describe("withSwebenchDefaults", () => {
  const routed = (extra: Partial<RunConfig> = {}): RunConfig => ({
    ...oracleConfig("gold"),
    agent: "team",
    ...extra,
  });

  it("gives a routed run the conductor's token budget and the SWE-bench timeouts", () => {
    expect(withSwebenchDefaults(routed())).toMatchObject({
      budgetTokens: 2_000_000,
      attemptTimeoutMs: SWEBENCH_ATTEMPT_TIMEOUT_MS,
      roleTimeoutsMs: SWEBENCH_ROLE_TIMEOUTS_MS,
    });
    expect(SWEBENCH_ATTEMPT_TIMEOUT_MS).toBe(3_600_000);
    expect(SWEBENCH_ROLE_TIMEOUTS_MS).toEqual({
      plan: 600_000,
      implement: 1_500_000,
      verify: 900_000,
    });
  });

  it("gives way to what the caller set, role by role", () => {
    expect(
      withSwebenchDefaults(
        routed({
          budgetTokens: 50_000,
          attemptTimeoutMs: 900_000,
          roleTimeoutsMs: { plan: 5_000 },
        }),
      ),
    ).toMatchObject({
      budgetTokens: 50_000,
      attemptTimeoutMs: 900_000,
      roleTimeoutsMs: { plan: 5_000, implement: 1_500_000, verify: 900_000 },
    });
  });

  it("leaves the validation agents alone", () => {
    const gold = oracleConfig("gold");
    expect(withSwebenchDefaults(gold)).toBe(gold);
  });
});

describe("parseShard", () => {
  it("reads i/n from one", () => {
    expect(parseShard("1/1")).toEqual({ index: 1, count: 1 });
    expect(parseShard(" 3/5 ")).toEqual({ index: 3, count: 5 });
  });
  it.each(["0/1", "2/1", "1/0", "1", "1/", "/2", "1.5/2", "a/2", "1/2/3"])(
    "rejects %s",
    (value) => {
      expect(() => parseShard(value)).toThrow("--shard must be i/n");
    },
  );
});

describe("recordOf, run health", () => {
  const base = {
    cost: 1,
    inputTokens: 1,
    cachedTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 1,
    wallTimeMs: 1,
  };
  const line = (attempt: Partial<Attempt>): AttemptLine => ({
    instanceId: "a__a-1",
    repo: "a/a",
    label: "team",
    arm: "agenthead",
    repeat: 1,
    modelName: "team-agenthead-r1",
    patchBytes: 5,
    contaminated: [],
    attempt: { ...base, ...attempt } as Attempt,
  });
  const resolved = { status: "resolved" as const, resolved: true };
  const conductor = (extra: object) =>
    ({
      status: "ship",
      tokensByRole: { plan: 85_000, implement: 10, verify: 10 },
      planChars: 1200,
      calls: [
        {
          role: "plan",
          round: 0,
          tokens: 85_000,
          turns: 14,
          outputChars: 1200,
        },
        {
          role: "implement",
          round: 0,
          tokens: 10,
          timedOut: true,
          usageSource: "estimated",
        },
      ],
      ...extra,
    }) as unknown as Attempt["conductor"];

  it("preserves legacy verified success and requires executed SHIP only when opted in", () => {
    expect(
      recordOf(
        line({ conductor: conductor({ checkPolicy: "reported_only" }) }),
        resolved,
      ).verifiedSuccess,
    ).toBe(true);
    expect(recordOf(line({}), resolved).verifiedSuccess).toBe(true);
    for (const status of ["ship", "unverified"]) {
      const attempt = {
        ...line({ conductor: conductor({ status, checkPolicy: "executed" }) }),
        requiredChecks: true as const,
      };
      expect(recordOf(attempt, resolved)).toMatchObject({
        requiredChecks: true,
        verifiedSuccess: status === "ship",
      });
    }
    expect(
      recordOf(
        {
          ...line({ conductor: conductor({ checkPolicy: "reported_only" }) }),
          requiredChecks: true,
        },
        resolved,
      ).verifiedSuccess,
    ).toBe(false);
  });

  it("marks a budget stop, and a resolved patch from one is still not a verified success", () => {
    const record = recordOf(
      line({
        reason: "budget",
        conductor: conductor({ status: "budget" }),
      }),
      resolved,
    );
    expect(record).toMatchObject({
      resolved: true,
      verifiedSuccess: false,
      stoppedOnBudget: true,
      conductorStatus: "budget",
    });
    expect(recordOf(line({}), resolved).stoppedOnBudget).toBeUndefined();
  });

  it("carries the unverified patch, the cost flags, role tokens and per-call detail", () => {
    const record = recordOf(
      line({
        reason: "timeout",
        costEstimated: true,
        costLowerBound: true,
        conductor: conductor({ status: "unverified_patch" }),
      }),
      resolved,
    );
    expect(record).toMatchObject({
      unverifiedPatch: true,
      costEstimated: true,
      costLowerBound: true,
      verifiedSuccess: false,
      tokensByRole: { plan: 85_000, implement: 10, verify: 10 },
      planChars: 1200,
      calls: [
        {
          role: "plan",
          round: 0,
          tokens: 85_000,
          turns: 14,
          outputChars: 1200,
        },
        {
          role: "implement",
          round: 0,
          tokens: 10,
          timedOut: true,
          usageSource: "estimated",
        },
      ],
    });
  });

  it("carries each call's cache reads and writes and its session reuse, and leaves older lines alone", () => {
    const usage = {
      inputTokens: 1000,
      cachedTokens: 600,
      cacheWriteTokens: 100,
      outputTokens: 50,
    };
    const record = recordOf(
      line({
        conductor: {
          status: "ship",
          tokensByRole: { plan: 1, implement: 1, verify: 1 },
          calls: [
            { role: "plan", round: 0, tokens: 1050, usage },
            {
              role: "implement",
              round: 1,
              tokens: 1050,
              usage,
              session: { requested: true, resumed: true, differenced: true },
              usageLowerBound: true,
            },
            { role: "verify", round: 0, tokens: 5 },
          ],
        } as unknown as Attempt["conductor"],
      }),
      resolved,
    );
    expect(record.calls![0]).toMatchObject({
      inputTokens: 1000,
      cachedTokens: 600,
      cacheWriteTokens: 100,
      outputTokens: 50,
    });
    expect(record.calls![1]).toMatchObject({
      session: { requested: true, resumed: true, differenced: true },
      usageLowerBound: true,
    });
    expect(record.calls![2]).not.toHaveProperty("inputTokens");
  });

  it("carries the pack record, and nothing when there is none", () => {
    const pack = {
      budgetMode: "adaptive",
      decision: "pack",
      items: [{ path: "a.py", mode: "full", tokens: 5, position: 0 }],
      omitted: ["b.py"],
    } as never;
    expect(recordOf(line({ pack }), resolved).pack).toBe(pack);
    expect("pack" in recordOf(line({}), resolved)).toBe(false);
  });

  it("holds no gold or test data: the record's keys are the attempt's own", () => {
    const record = recordOf(line({ conductor: conductor({}) }), resolved);
    expect(JSON.stringify(record)).not.toMatch(/gold|FAIL_TO_PASS|test_patch/i);
  });
});

it.each([
  ["django/django", ["python", "tests/runtests.py", "--verbosity", "2"]],
  ["sympy/sympy", ["python", "bin/test", "-v"]],
  ["pallets/flask", ["python", "-m", "pytest", "-v", "-p", "no:cacheprovider"]],
])("requires the visible %s suite without grading selectors", (repo, argv) => {
  const command = visibleCheckCommandFor(
    { execPrefix: (id) => ["image", id, "--"] },
    { instance_id: "example-1", repo } as never,
  );
  expect(command).toEqual(["image", "example-1", "--", ...argv]);
});

it("passes each instance's visible check to attempts and records the policy", async () => {
  const helper = fakeHelper(root, ["a__a-1", "b__b-2"], newCalls());
  const adapter = oracleAgent("empty", new Map());
  const seen: unknown[] = [];
  await run(helper, "empty", {
    config: oracleConfig("empty", { agent: "observer" }),
    requireVisibleCheck: true,
    grade: false,
    adapter: {
      name: "observer",
      async run(task, context) {
        seen.push(context.config.requiredChecks);
        return adapter.run(task, context);
      },
    },
  });
  expect(seen).toEqual([
    ...Array(2).fill([
      [
        "fake-exec",
        "a__a-1",
        "--",
        "python",
        "-m",
        "pytest",
        "-v",
        "-p",
        "no:cacheprovider",
      ],
    ]),
    ...Array(2).fill([
      [
        "fake-exec",
        "b__b-2",
        "--",
        "python",
        "-m",
        "pytest",
        "-v",
        "-p",
        "no:cacheprovider",
      ],
    ]),
  ]);
  expect(
    JSON.parse(await readFile(join(root, "out", "run.json"), "utf8")),
  ).toMatchObject({
    requireVisibleCheck: true,
    label: "empty-required-checks",
  });
  const lines = (await readFile(join(root, "out", "attempts.jsonl"), "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as AttemptLine);
  expect(lines).toHaveLength(4);
  expect(
    lines.every(
      (line) => line.label === "empty-required-checks" && line.requiredChecks,
    ),
  ).toBe(true);
  // A changed policy cannot silently resume the same directory and mix measurements.
  await expect(run(helper, "empty", { grade: false })).rejects.toThrow(
    "use another --out-dir",
  );
});
