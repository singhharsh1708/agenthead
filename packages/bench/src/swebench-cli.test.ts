import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AgentAdapter as NativeAdapter,
  RunOptions,
} from "@agenthead/conductor";
import { runCli } from "./cli.js";
import { fakeHelper, newCalls } from "./swebench-fake.js";

let root: string;
let out: ReturnType<typeof vi.spyOn>;
let written: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "swebench-cli-"));
  written = "";
  out = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    written += String(chunk);
    return true;
  });
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

const swebench = (args: string[], ids = ["a__a-1", "b__b-2"]) =>
  runCli(["swebench", ...args], {
    swebenchHelper: fakeHelper(root, ids, newCalls()),
  });

describe("agenthead-bench swebench run", () => {
  it("runs the gold validation agent on named instances and prints the report", async () => {
    await swebench([
      "run",
      "--agent",
      "gold",
      "--instances",
      "a__a-1,b__b-2",
      "--out-dir",
      join(root, "run"),
    ]);
    expect(written).toContain("# SWE-bench Verified");
    expect(written).toContain("| gold-oracle/baseline | 2 | 2 | 2 | 100.0% |");
    const files = await readdir(join(root, "run"));
    expect(files).toEqual(
      expect.arrayContaining(["attempts.jsonl", "report.json", "report.md"]),
    );
    const meta = JSON.parse(
      await readFile(join(root, "run", "run.json"), "utf8"),
    );
    expect(meta).toMatchObject({
      label: "gold-oracle",
      agent: "gold",
      arms: ["baseline", "agenthead"],
    });
    out.mockRestore();
  });

  it("an empty patch is unresolved", async () => {
    await swebench([
      "run",
      "--agent",
      "empty",
      "--instances",
      "a__a-1",
      "--arms",
      "baseline",
      "--label",
      "empty",
      "--out-dir",
      join(root, "run"),
    ]);
    expect(written).toContain("| empty/baseline | 1 | 1 | 0 | 0.0% |");
  });

  it("samples when no instances are named, with the seed passed to the helper", async () => {
    await swebench([
      "run",
      "--agent",
      "touch",
      "--sample",
      "2",
      "--seed",
      "9",
      "--arms",
      "agenthead",
      "--out-dir",
      join(root, "run"),
    ]);
    const meta = JSON.parse(
      await readFile(join(root, "run", "run.json"), "utf8"),
    );
    expect(meta.seed).toBe(9);
  });

  it("collects patches without grading, then grades and reports from the directory", async () => {
    const dir = join(root, "run");
    await swebench([
      "run",
      "--agent",
      "gold",
      "--instances",
      "a__a-1",
      "--no-grade",
      "--out-dir",
      dir,
    ]);
    expect(written).not.toContain("SWE-bench Verified");
    expect(await readdir(dir)).not.toContain("report.json");
    await swebench(["grade", "--out-dir", dir], ["a__a-1"]);
    expect(written).toContain("| gold-oracle/agenthead | 1 | 1 | 1 |");

    written = "";
    const merged = join(root, "merged.json");
    await swebench(["report", "--run-dir", dir, "--out", merged]);
    expect(written).toContain("# SWE-bench Verified");
    expect(JSON.parse(await readFile(merged, "utf8")).records).toHaveLength(2);
  });

  it("rejects what cannot work, before any work", async () => {
    const dir = ["--out-dir", join(root, "run")];
    await expect(
      swebench(["run", "--agent", "claude", "--budget-usd", "1", ...dir]),
    ).rejects.toThrow("swebench supports --agent team or single");
    await expect(swebench(["run", "--agent", "fake", ...dir])).rejects.toThrow(
      "swebench supports",
    );
    await expect(
      swebench(["run", "--agent", "gold", "--arms", "pack", ...dir]),
    ).rejects.toThrow("--arms must list baseline and/or agenthead");
    await expect(
      swebench(["run", "--agent", "gold", "--require-repro", ...dir]),
    ).rejects.toThrow("--require-repro needs --agent team");
    await expect(
      swebench(["run", "--agent", "gold", "--require-visible-check", ...dir]),
    ).rejects.toThrow("--require-visible-check needs --agent team or single");
    await expect(
      swebench(["run", "--agent", "gold", "--localize", "x", ...dir]),
    ).rejects.toThrow("--localize must be graph");
    await expect(swebench(["report"])).rejects.toThrow("--run-dir");
    await expect(swebench(["frobnicate"])).rejects.toThrow(
      "swebench run|grade|report",
    );
  });

  it("keeps swebench-only options and agents off the ordinary run command", async () => {
    await expect(runCli(["run", "--sample", "3"])).rejects.toThrow(
      "--sample applies only to the swebench command",
    );
    await expect(runCli(["run", "--agent", "gold"])).rejects.toThrow(
      "--agent gold applies only to the swebench command",
    );
    await expect(runCli(["run", "--localize", "graph"])).rejects.toThrow(
      "--localize applies only to the swebench command",
    );
  });

  it("documents itself in --help", async () => {
    await runCli(["--help"]);
    expect(written).toContain("agenthead-bench swebench run");
    expect(written).toContain("--require-repro");
  });
});

describe("swebench run, shards", () => {
  const ids = ["a__a-1", "b__b-2", "c__c-3", "d__d-4"];
  const shard = (spec: string, dir: string, extra: string[] = []) =>
    runCli(
      [
        "swebench",
        "run",
        "--agent",
        "touch",
        "--sample",
        "4",
        "--seed",
        "3",
        "--shard",
        spec,
        "--arms",
        "baseline",
        "--label",
        "s",
        "--out-dir",
        dir,
        ...extra,
      ],
      { swebenchHelper: fakeHelper(root, ids, newCalls()) },
    );
  const instancesOf = async (dir: string) =>
    (await readFile(join(dir, "attempts.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line).instanceId as string);

  it("runs every n-th selected instance, and the shards together run each once", async () => {
    const dirs = [1, 2, 3].map((i) => join(root, `shard-${i}`));
    for (const [i, dir] of dirs.entries()) await shard(`${i + 1}/3`, dir);
    expect(await instancesOf(dirs[0]!)).toEqual(["a__a-1", "d__d-4"]);
    expect(await instancesOf(dirs[1]!)).toEqual(["b__b-2"]);
    expect(await instancesOf(dirs[2]!)).toEqual(["c__c-3"]);
    const meta = JSON.parse(await readFile(join(dirs[0]!, "run.json"), "utf8"));
    expect(meta).toMatchObject({
      shard: { index: 1, count: 3 },
      selected: 4,
      seed: 3,
    });
    written = "";
    await runCli([
      "swebench",
      "report",
      ...dirs.flatMap((dir) => ["--run-dir", dir]),
    ]);
    expect(written).toContain("| s/baseline | 4 | 4 |");
  });

  it("rejects a malformed shard, and a shard with nothing to run", async () => {
    for (const bad of ["0/3", "4/3", "1/0", "2", "a/b", "1/2/3"])
      await expect(shard(bad, join(root, "x"))).rejects.toThrow(
        "--shard must be i/n",
      );
    await expect(shard("5/5", join(root, "x"))).rejects.toThrow(
      "Shard 5/5 has no instances: 4 were selected",
    );
    await expect(runCli(["run", "--shard", "1/2"])).rejects.toThrow(
      "--shard applies only to the swebench command",
    );
  });
});

describe("swebench clean", () => {
  it("asks for --out-dir instead of failing on a missing value", async () => {
    await expect(runCli(["swebench", "clean"])).rejects.toThrow(
      "swebench clean requires --out-dir <dir>",
    );
  });
});

describe("swebench exec-check", () => {
  const check = (script: string, extra: string[] = []) =>
    runCli(["swebench", "exec-check", "--sample", "2", ...extra], {
      swebenchHelper: {
        ...fakeHelper(root, ["a__a-1", "b__b-2"], newCalls()),
        execPrefix: () => ["node", "-e", script, "--"],
      },
    });

  it("runs python in the shard's first instance image and reports it", async () => {
    await check("console.log(1)", ["--shard", "2/2"]);
    expect(written).toContain("Image exec check passed (b__b-2)");
  });

  it("writes the wrapper the verifier preflight runs when given an out dir", async () => {
    await check("console.log(1)", ["--out-dir", join(root, "pre")]);
    const text = await readFile(
      join(root, "pre", "exec", "preflight", "run-in-image"),
      "utf8",
    );
    expect(text).toContain('"$@"');
  });

  it("fails when the command in the image fails", async () => {
    await expect(check("process.exit(3)")).rejects.toThrow("failed");
  });
});

describe("swebench run with a routed team", () => {
  // The fake native agent: plans, fixes pkg/mod.py and approves. Each call costs
  // `perCall` counted tokens, and its options are kept to see the limits it got.
  function fakeNative(perCall = 100, name = "codex") {
    const calls: RunOptions[] = [];
    const adapter: NativeAdapter = {
      name,
      async run(options) {
        calls.push(options);
        const implement = /^(Implement the task|Fix the review)/m.test(
          options.prompt,
        );
        if (implement)
          await writeFile(join(options.cwd, "pkg", "mod.py"), "x = 2\n");
        return {
          exitCode: 0,
          usage: {
            inputTokens: perCall - 10,
            outputTokens: 10,
            cachedTokens: 0,
            cacheWriteTokens: 0,
          },
          changedFiles: [],
          timedOut: false,
          stdoutTail: "",
          stderrTail: "",
          finalMessage: /^Independently/m.test(options.prompt)
            ? 'CHECK: {"command":"t","exitCode":0,"output":"ok"}\nVERDICT: SHIP'
            : "A plan, or a change.",
        };
      },
    };
    return { adapter, calls };
  }
  const routing = join(process.cwd(), "bench-results/routing/team.json");
  async function team(
    extra: string[],
    native: ReturnType<typeof fakeNative>,
    ids = ["a__a-1"],
    price = 1,
  ) {
    const pricing = join(root, "pricing.json");
    await writeFile(
      pricing,
      JSON.stringify({
        "gpt-6.1-sol": { input: price, output: price, cached: 0 },
        "gpt-6.2-astra": { input: price, output: price, cached: 0 },
      }),
    );
    await runCli(
      [
        "swebench",
        "run",
        "--agent",
        "team",
        "--routing",
        routing,
        "--pricing",
        pricing,
        "--sample",
        String(ids.length),
        "--arms",
        "baseline",
        "--out-dir",
        join(root, "run"),
        ...extra,
      ],
      {
        swebenchHelper: fakeHelper(root, ids, newCalls()),
        conductorAdapters: [native.adapter],
      },
    );
    return JSON.parse(await readFile(join(root, "run", "run.json"), "utf8"));
  }

  it("defaults to the conductor's token budget and SWE-bench role timeouts", async () => {
    const native = fakeNative();
    const meta = await team([], native);
    expect(meta).toMatchObject({
      budgetTokens: 2_000_000,
      attemptTimeoutMs: 3_600_000,
      roleTimeoutsMs: { plan: 600_000, implement: 1_500_000, verify: 900_000 },
    });
    const limit = (role: string) =>
      native.calls.find((call) => call.role === role)!.timeoutMs;
    expect(limit("plan")).toBe(600_000);
    expect(limit("implement")).toBe(1_500_000);
    expect(limit("verify")).toBe(900_000);
    expect(written).toContain("| team-routed-team/baseline | 1 | 1 | 1 |");
  });

  it("takes the flags over the defaults, and bounds a call by the attempt's time", async () => {
    const native = fakeNative();
    const meta = await team(
      [
        "--budget-tokens",
        "5000",
        "--plan-timeout",
        "30",
        "--implement-timeout",
        "60.5",
        "--verify-timeout",
        "9999",
        "--attempt-timeout",
        "120",
      ],
      native,
    );
    expect(meta).toMatchObject({
      budgetTokens: 5000,
      attemptTimeoutMs: 120_000,
      roleTimeoutsMs: { plan: 30_000, implement: 60_500, verify: 9_999_000 },
    });
    const limit = (role: string) =>
      native.calls.find((call) => call.role === role)!.timeoutMs!;
    expect(limit("plan")).toBe(30_000);
    expect(limit("implement")).toBe(60_500);
    // Asked for 9999 s, but only the attempt's remaining 120 s exist.
    expect(limit("verify")).toBeLessThanOrEqual(120_000);
  });

  it("rejects bad timeouts, and timeouts for agents that have no roles", async () => {
    const native = fakeNative();
    for (const bad of ["0", "-5", "x", "", "3000000"])
      await expect(team(["--plan-timeout", bad], native)).rejects.toThrow(
        "--plan-timeout must be a positive number of seconds",
      );
    await expect(
      swebench(["run", "--agent", "gold", "--plan-timeout", "5"]),
    ).rejects.toThrow("require --agent team or single");
    await expect(runCli(["run", "--verify-timeout", "5"])).rejects.toThrow(
      "require --agent team or single",
    );
  });

  // The workflow passes --image-exec, which runs a bash wrapper: Linux and macOS only.
  it.skipIf(process.platform === "win32")(
    "accepts the command line the SWE-bench workflow runs, with the committed Claude routing and prices",
    async () => {
      const native = fakeNative(100, "claude");
      const root5 = ["a__a-1", "b__b-2", "c__c-3", "d__d-4", "e__e-5"];
      await runCli(
        [
          "swebench",
          "run",
          "--agent",
          "team",
          "--routing",
          join(process.cwd(), "bench-results/routing/claude-team.json"),
          "--pricing",
          join(process.cwd(), "bench-results/prices/claude-5-5.json"),
          "--sample",
          "5",
          "--seed",
          "3",
          "--repeats",
          "1",
          "--arms",
          "baseline,agenthead",
          "--shard",
          "2/5",
          "--budget-usd",
          "24",
          "--budget-tokens",
          "2000000",
          "--pack-layout",
          "ranked",
          "--pack-roles",
          "plan,implement",
          "--pack-size",
          "adaptive",
          "--reuse-session",
          "on",
          "--verifier-sandbox",
          "off",
          "--image-exec",
          "--label",
          "ci-claude-team",
          "--home",
          join(root, "home"),
          "--out-dir",
          join(root, "run"),
        ],
        {
          swebenchHelper: fakeHelper(root, root5, newCalls()),
          conductorAdapters: [native.adapter],
        },
      );
      const meta = JSON.parse(
        await readFile(join(root, "run", "run.json"), "utf8"),
      );
      expect(meta).toMatchObject({
        label: "ci-claude-team",
        instanceIds: ["b__b-2"],
        shard: { index: 2, count: 5 },
        runBudget: 24,
        budgetTokens: 2_000_000,
        packSize: "adaptive",
        reuseSession: true,
        promptOrder: "stable",
      });
      expect(written).toContain("| ci-claude-team/agenthead | 1 | 1 | 1 |");
      expect(written).toContain("| ci-claude-team/baseline | 1 | 1 | 1 |");
    },
  );

  describe.skipIf(process.platform === "win32")("--image-exec", () => {
    const claudeRouting = join(
      process.cwd(),
      "bench-results/routing/claude-team.json",
    );
    const claudePrices = join(
      process.cwd(),
      "bench-results/prices/claude-5-5.json",
    );
    const exec = (extra: string[], native: ReturnType<typeof fakeNative>) =>
      runCli(
        [
          "swebench",
          "run",
          "--agent",
          "team",
          "--routing",
          claudeRouting,
          "--pricing",
          claudePrices,
          "--instances",
          "a__a-1",
          "--arms",
          "baseline",
          "--image-exec",
          "--out-dir",
          join(root, "run"),
          ...extra,
        ],
        {
          swebenchHelper: fakeHelper(root, ["a__a-1"], newCalls()),
          conductorAdapters: [native.adapter],
        },
      );

    it("gives the plan, implement and verify prompts a wrapper outside the helper's home, and lets the implementer run Bash", async () => {
      const native = fakeNative(100, "claude");
      await exec(["--verifier-sandbox", "off"], native);
      const wrapper = join(root, "run", "exec", "a__a-1", "run-in-image");
      for (const call of native.calls)
        expect(call.prompt).toContain(`${wrapper} <command>`);
      const text = await readFile(wrapper, "utf8");
      expect(text).toBe('#!/bin/sh\nexec fake-exec a__a-1 -- "$@"\n');
      expect((await stat(wrapper)).mode & 0o111).not.toBe(0);
      const byRole = (role: string) =>
        native.calls.filter((call) => call.role === role);
      expect(byRole("plan").every((call) => !call.allowBash)).toBe(true);
      expect(byRole("implement").every((call) => call.allowBash)).toBe(true);
      expect(byRole("verify").every((call) => call.allowBash)).toBe(true);
      expect(native.calls.every((call) => call.verifierSandbox === "off")).toBe(
        true,
      );
      // Bash is limited to the wrapper, for the implementer and the verifier.
      for (const call of [...byRole("implement"), ...byRole("verify")])
        expect(call.bashAllow).toEqual([`${wrapper} *`]);
      // The run and its report say so.
      const meta = JSON.parse(
        await readFile(join(root, "run", "run.json"), "utf8"),
      );
      expect(meta.toolPolicy).toContain(
        "implementer and verifier Bash: the run-in-image wrapper plus Claude Code's built-in read-only commands only",
      );
      expect(meta.toolPolicy).toContain("curl, wget, pip");
      expect(meta.toolPolicy).toContain("not a sandbox");
      expect(written).toContain("**Tool policy**");
      expect(written).toContain("run-in-image wrapper");
    });

    it("refuses a routing with a Codex role, and puts no wrapper line in any prompt", async () => {
      const native = fakeNative(100, "codex");
      await writeFile(
        join(root, "p.json"),
        JSON.stringify({
          "gpt-6.1-sol": { input: 1, output: 1, cached: 0 },
          "gpt-6.2-astra": { input: 1, output: 1, cached: 0 },
        }),
      );
      await expect(
        runCli(
          [
            "swebench",
            "run",
            "--agent",
            "team",
            "--routing",
            join(process.cwd(), "bench-results/routing/team.json"),
            "--pricing",
            join(root, "p.json"),
            "--instances",
            "a__a-1",
            "--arms",
            "baseline",
            "--image-exec",
            "--verifier-sandbox",
            "off",
            "--out-dir",
            join(root, "run"),
          ],
          {
            swebenchHelper: fakeHelper(root, ["a__a-1"], newCalls()),
            conductorAdapters: [native.adapter],
          },
        ),
      ).rejects.toThrow("non-Claude roles");
      expect(native.calls).toHaveLength(0);
    });

    it("without --image-exec the run records the sandbox policy and no Bash for the implementer", async () => {
      const native = fakeNative(100, "claude");
      await runCli(
        [
          "swebench",
          "run",
          "--agent",
          "team",
          "--routing",
          claudeRouting,
          "--pricing",
          claudePrices,
          "--instances",
          "a__a-1",
          "--arms",
          "baseline",
          "--out-dir",
          join(root, "run"),
        ],
        {
          swebenchHelper: fakeHelper(root, ["a__a-1"], newCalls()),
          conductorAdapters: [native.adapter],
        },
      );
      const meta = JSON.parse(
        await readFile(join(root, "run", "run.json"), "utf8"),
      );
      expect(meta.toolPolicy).toContain("Claude Code sandbox");
      expect(native.calls.every((call) => call.bashAllow === undefined)).toBe(
        true,
      );
    });

    it("needs the verifier sandbox off for a Claude team, before any call", async () => {
      const native = fakeNative(100, "claude");
      await expect(exec([], native)).rejects.toThrow(
        "needs --verifier-sandbox off",
      );
      await expect(exec(["--verifier-sandbox", "on"], native)).rejects.toThrow(
        "needs --verifier-sandbox off",
      );
      expect(native.calls).toHaveLength(0);
    });

    it("does not change the implementer without --image-exec", async () => {
      const native = fakeNative(100, "claude");
      await runCli(
        [
          "swebench",
          "run",
          "--agent",
          "team",
          "--routing",
          claudeRouting,
          "--pricing",
          claudePrices,
          "--instances",
          "a__a-1",
          "--arms",
          "baseline",
          "--verifier-sandbox",
          "off",
          "--out-dir",
          join(root, "run"),
        ],
        {
          swebenchHelper: fakeHelper(root, ["a__a-1"], newCalls()),
          conductorAdapters: [native.adapter],
        },
      );
      expect(
        native.calls
          .filter((c) => c.role === "implement")
          .every((c) => !c.allowBash),
      ).toBe(true);
      expect(native.calls.some((c) => c.prompt.includes("run-in-image"))).toBe(
        false,
      );
    });
  });

  describe("cache-stable prompts, session reuse and pack size, end to end with a fake Claude", () => {
    // Plans, implements, blocks the first review and approves the second. Like
    // Claude Code it reports the whole conversation for a resumed session.
    function resumableClaude() {
      const calls: RunOptions[] = [];
      let reviews = 0;
      let turns = 0;
      const adapter: NativeAdapter = {
        name: "claude",
        resumable: true,
        async run(options) {
          calls.push(options);
          const implement = /^(Implement the task|Fix the review)/m.test(
            options.prompt,
          );
          if (implement)
            await writeFile(join(options.cwd, "pkg", "mod.py"), "x = 2\n");
          const verify = /^Independently/m.test(options.prompt);
          const block = verify && reviews++ === 0;
          const keeps = implement && options.keepSession;
          if (keeps) turns = options.resume ? turns + 1 : 1;
          const usage = {
            inputTokens: 1000,
            outputTokens: 10,
            cachedTokens: options.resume ? 800 : 200,
            cacheWriteTokens: options.resume ? 20 : 300,
          };
          return {
            exitCode: 0,
            usage,
            ...(keeps
              ? { session: { id: "fake-session", usage, costUsd: turns } }
              : {}),
            ...(options.resume
              ? {
                  resumed: true,
                  usageDifferenced: true as const,
                  resumeEvent: {
                    session_id: "fake-session",
                    total_cost_usd: 2,
                  },
                }
              : {}),
            changedFiles: [],
            timedOut: false,
            stdoutTail: "",
            stderrTail: "",
            finalMessage: verify
              ? `Inspected the change.\nCHECK: {"command":"t","exitCode":${block ? 1 : 0},"output":"x"}\nVERDICT: ${block ? "BLOCK" : "SHIP"}`
              : "A plan, or a change.",
          };
        },
      };
      return { adapter, calls };
    }
    const run = async (extra: string[]) => {
      const native = resumableClaude();
      await runCli(
        [
          "swebench",
          "run",
          "--agent",
          "team",
          "--routing",
          join(process.cwd(), "bench-results/routing/claude-team.json"),
          "--pricing",
          join(process.cwd(), "bench-results/prices/claude-5-5.json"),
          "--instances",
          "a__a-1",
          "--arms",
          "agenthead",
          "--max-rounds",
          "1",
          "--context-budget",
          "4000",
          "--out-dir",
          join(root, "run"),
          ...extra,
        ],
        {
          swebenchHelper: fakeHelper(root, ["a__a-1"], newCalls()),
          conductorAdapters: [native.adapter],
        },
      );
      const read = async (name: string) =>
        JSON.parse(await readFile(join(root, "run", name), "utf8"));
      return {
        native,
        meta: await read("run.json"),
        records: await read("records.json"),
        report: await read("report.json"),
      };
    };

    it("wires the defaults through: stable order, a resumed fix call, per-call cache tokens and the report's cache section", async () => {
      const { native, meta, records, report } = await run([]);
      expect(meta).toMatchObject({
        packSize: "adaptive",
        reuseSession: true,
        promptOrder: "stable",
      });
      const roles = native.calls.map((call) => call.role);
      expect(roles).toEqual([
        "plan",
        "implement",
        "verify",
        "implement",
        "verify",
      ]);
      const [plan, implement, , fix] = native.calls;
      expect(plan!.prompt.startsWith("Task:\n")).toBe(true);
      expect(implement!.keepSession).toBe(true);
      expect(fix!.resume).toMatchObject({ id: "fake-session" });
      for (const call of native.calls.filter((c) => c.role !== "implement")) {
        expect(call.resume).toBeUndefined();
        expect(call.keepSession).toBeUndefined();
      }
      const [record] = records;
      expect(record.calls).toHaveLength(5);
      expect(record.calls[0]).toMatchObject({
        role: "plan",
        inputTokens: 1000,
        cachedTokens: 200,
        cacheWriteTokens: 300,
        outputTokens: 10,
      });
      expect(record.calls[3]).toMatchObject({
        role: "implement",
        round: 1,
        cachedTokens: 800,
        session: { requested: true, resumed: true, differenced: true },
      });
      const series = report.series[0];
      expect(series.cache.cacheReadShare).toBeCloseTo(
        (200 + 200 + 800 + 200 + 200) / 5000,
        10,
      );
      expect(series.cache.cacheReadShareByCall.fix).toBeCloseTo(0.8, 10);
      expect(series.cache.cacheReadShareByCall.implement).toBeCloseTo(0.2, 10);
      expect(series.sessions).toMatchObject({
        fixCalls: 1,
        requested: 1,
        confirmed: 1,
        differenced: 1,
      });
      // The first resumed call's raw result event is kept in the run directory.
      const raw = JSON.parse(
        await readFile(join(root, "run", "resume-event.json"), "utf8"),
      );
      expect(raw).toMatchObject({
        role: "implement",
        event: { session_id: "fake-session", total_cost_usd: 2 },
      });
      expect(written).toContain("**Pack size** (");
      expect(written).toContain("uncalibrated first guesses");
      expect(written).toContain("## Cache and tokens per resolved");
      expect(written).toContain("Session reuse, requested and confirmed apart");
    });

    it("resumes a run directory from before these switches with fixed, off and legacy, not the new defaults", async () => {
      await mkdir(join(root, "run"), { recursive: true });
      await writeFile(
        join(root, "run", "run.json"),
        JSON.stringify({ label: "old", runTag: "ah-1" }),
      );
      const { native, meta } = await run(["--label", "old"]);
      expect(meta).toMatchObject({
        label: "old",
        packSize: "fixed",
        reuseSession: false,
        promptOrder: "legacy",
      });
      expect(native.calls.every((c) => !c.keepSession && !c.resume)).toBe(true);
      expect(native.calls[0]!.prompt.startsWith("Plan this task")).toBe(true);
    });

    it("sends only the first implement call a session to keep, and nothing is resumed, with --reuse-session off", async () => {
      const { native, meta, report } = await run(["--reuse-session", "off"]);
      expect(meta.reuseSession).toBe(false);
      expect(
        native.calls.every((call) => !call.keepSession && !call.resume),
      ).toBe(true);
      expect(report.series[0].sessions).toBeUndefined();
      // A fix call that is not resumed carries the whole prompt.
      expect(native.calls[3]!.prompt).toContain("Plan:");
    });

    it("records the pack size asked for and what it chose, with --pack-size", async () => {
      for (const size of ["fixed", "minimal"]) {
        await rm(join(root, "run"), { recursive: true, force: true });
        const { meta, records } = await run(["--pack-size", size]);
        expect(meta.packSize).toBe(size);
        expect(records[0].pack.size).toBe(size === "fixed" ? undefined : size);
        if (size === "minimal")
          expect(
            records[0].pack.stop ?? records[0].pack.decision,
          ).toBeDefined();
      }
      await rm(join(root, "run"), { recursive: true, force: true });
      await expect(run(["--pack-size", "tiny"])).rejects.toThrow(
        "--pack-size must be one of",
      );
    });
  });

  it("stops between attempts once the USD cap is spent, and says so in the report", async () => {
    // $1 per token (the rates are per million), 100 tokens a call, 3 calls:
    // one attempt costs $300, far past the cap.
    const native = fakeNative(100);
    await team(
      ["--budget-usd", "50", "--repeats", "2"],
      native,
      ["a__a-1", "b__b-2"],
      1_000_000,
    );
    const lines = (await readFile(join(root, "run", "attempts.jsonl"), "utf8"))
      .trim()
      .split("\n");
    expect(lines).toHaveLength(1);
    // The cap is checked between attempts: the one that started ran all its calls.
    expect(native.calls).toHaveLength(3);
    const report = JSON.parse(
      await readFile(join(root, "run", "report.json"), "utf8"),
    );
    expect(report.stopped).toContain("run budget was spent");
    expect(report.warnings.join("\n")).toContain("run budget was spent");
    expect(written).toContain(
      "**Warning:** The run stopped before every instance ran",
    );
  });
});
