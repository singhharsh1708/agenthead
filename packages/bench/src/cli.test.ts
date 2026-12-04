import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import type { Report } from "./report.js";

const exec = promisify(execFile);
const cli = fileURLToPath(new URL("../bin/cortex-bench.js", import.meta.url));
const tasks = fileURLToPath(new URL("../tasks/", import.meta.url));

it("runs the CLI with no credentials and reports every attempt at the selected prices", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "bench-cli-"));
  try {
    const rates = { input: 2, output: 4, cached: 1 };
    await writeFile(
      join(cwd, "pricing.json"),
      JSON.stringify({ local: rates }),
    );
    const { stdout } = await exec(
      process.execPath,
      [
        cli,
        "run",
        "--tasks",
        tasks,
        "--agent",
        "fake",
        "--repeats",
        "3",
        "--model",
        "local",
        "--pricing",
        "pricing.json",
        "--out",
        "report.json",
      ],
      {
        cwd,
        env: {
          PATH: dirname(process.execPath),
          SystemRoot: process.env.SystemRoot,
          TMPDIR: cwd,
          TEMP: cwd,
          TMP: cwd,
        },
      },
    );
    const report: Report = JSON.parse(
      await readFile(join(cwd, "report.json"), "utf8"),
    );
    expect(report.config).toEqual({
      model: "local",
      agent: "fake",
      repeats: 3,
      permissions: "workspace-write",
      budget: 1,
      rates,
    });
    expect(report.attempts).toHaveLength(15);
    expect(report.tasks).toHaveLength(5);
    expect(report.groups).toHaveLength(2);
    for (const task of report.tasks) {
      const repeats = report.attempts.filter(
        (attempt) => attempt.taskId === task.taskId,
      );
      expect(repeats.map((attempt) => attempt.repeat)).toEqual([1, 2, 3]);
      for (const attempt of repeats) {
        expect(attempt.wallTimeMs).toBeGreaterThan(0);
        const cost =
          ((attempt.inputTokens - attempt.cachedTokens) * rates.input +
            attempt.cachedTokens * rates.cached +
            attempt.outputTokens * rates.output) /
          1_000_000;
        expect(attempt.cost).toBe(cost);
      }
    }
    const totalCost = report.attempts.reduce(
      (sum, attempt) => sum + attempt.cost,
      0,
    );
    expect(report.summary).toEqual({
      attempts: 15,
      successes: 3,
      successRate: 0.2,
      totalCost,
      costPerSuccess: totalCost / 3,
    });
    expect(stdout).toContain("| Overall |  |  | 15 | 3 | 20% |");
    expect(stdout).toContain("| Group | numbers |  | 6 | 0 | 0% |");
    expect(stdout).toContain("n/a");
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
