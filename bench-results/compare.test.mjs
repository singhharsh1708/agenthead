import { URL } from "node:url";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { describe, expect, it, vi } from "vitest";
import {
  printReport,
  readReport,
  recomputeReport,
  taskPairedBootstrap,
} from "./compare.mjs";

const load = (name) =>
  readReport(new URL(`2026-12-05-cold/${name}.json`, import.meta.url));

function routedReport() {
  const report = load("cold-default");
  report.config.agent = "team";
  for (const side of ["baseline", "agenthead"]) {
    const attempts = report.attempts.filter((a) => a.configuration === side);
    for (const attempt of attempts)
      attempt.conductor = {
        status: "ship",
        calls: [
          { role: "verify", verdict: "BLOCK" },
          { role: "verify", verdict: "SHIP" },
        ],
      };
    attempts[0].conductor = {
      status: "block",
      calls: Array.from({ length: 3 }, () => ({
        role: "verify",
        verdict: "BLOCK",
      })),
    };
  }
  return report;
}

describe("routed report metrics", () => {
  it("recomputes final BLOCK disagreements from old JSON with no findings or new aggregates", () => {
    const { summary, tasks } = recomputeReport(routedReport());
    for (const side of ["baseline", "agenthead"]) {
      expect(summary[side].checksPassedWhileBlocked).toBe(1);
      expect(
        tasks.reduce(
          (sum, task) => sum + task[side].checksPassedWhileBlocked,
          0,
        ),
      ).toBe(1);
    }
    expect(
      recomputeReport(load("cold-default")).summary.baseline,
    ).not.toHaveProperty("checksPassedWhileBlocked");
  });

  it("checks new saved disagreement totals at summary and task levels", () => {
    const report = routedReport();
    report.summary.baseline.checksPassedWhileBlocked = 1;
    report.summary.agenthead.checksPassedWhileBlocked = 1;
    expect(() => recomputeReport(report)).not.toThrow();
    report.summary.baseline.checksPassedWhileBlocked = 2;
    expect(() => recomputeReport(report)).toThrow(
      "summary.baseline.checksPassedWhileBlocked",
    );
    report.summary.baseline.checksPassedWhileBlocked = 1;
    report.tasks[0].baseline.checksPassedWhileBlocked = 99;
    expect(() => recomputeReport(report)).toThrow(
      `tasks[${report.tasks[0].taskId}].baseline.checksPassedWhileBlocked`,
    );
  });

  it("prints disagreements only when conductor data is present", () => {
    const directory = mkdtempSync(join(tmpdir(), "bench-compare-"));
    const output = [];
    const spy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation((chunk) => {
        output.push(String(chunk));
        return true;
      });
    try {
      const path = join(directory, "report.json");
      writeFileSync(path, JSON.stringify(routedReport()));
      printReport(path);
      expect(output.join("")).toContain(
        "checks passed while BLOCK  baseline 1/30  agenthead 1/30",
      );
      output.length = 0;
      writeFileSync(path, JSON.stringify(load("cold-default")));
      printReport(path);
      expect(output.join("")).not.toContain("checks passed while BLOCK");
    } finally {
      spy.mockRestore();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe("task-paired bootstrap", () => {
  it("keeps task pairs together and includes failure costs in the ratio of pooled costs per success", () => {
    const metrics = (totalCost, successes, attempts) => ({
      totalCost,
      successes,
      attempts,
    });
    const tasks = [
      { baseline: metrics(20, 1, 3), agenthead: metrics(20, 2, 3) },
      { baseline: metrics(200, 2, 5), agenthead: metrics(200, 4, 5) },
    ];
    // Whichever tasks are drawn, AgentHead has twice the successes for the same cost.
    expect(taskPairedBootstrap(tasks)).toEqual([-50, -50]);
  });

  it.each([
    ["cold-default", "-4.0", ["-10.9", "3.9"], 33, 6],
    ["cold-loop-3x", "-15.9", ["-31.2", "1.0"], 29, 7],
    ["cold-loop-5x", "-7.3", ["-15.7", "2.4"], 53, 8],
  ])(
    "recomputes %s and pins the deterministic interval",
    (name, change, interval, recoveries, cheaper) => {
      const report = load(name);
      const { summary, tasks } = recomputeReport(report);
      const { baseline, agenthead } = summary;
      expect(
        (
          (agenthead.costPerSuccess / baseline.costPerSuccess - 1) *
          100
        ).toFixed(1),
      ).toBe(change);
      const ci = taskPairedBootstrap(tasks);
      expect(ci.map((value) => value.toFixed(1))).toEqual(interval);
      expect(taskPairedBootstrap(tasks)).toEqual(ci);
      expect(agenthead.recoveries).toBe(recoveries);
      expect(
        tasks.filter(
          (task) =>
            task.agenthead.costPerSuccess < task.baseline.costPerSuccess,
        ),
      ).toHaveLength(cheaper);
      expect(baseline.successes).toBe(10 * report.config.repeats);
      expect(agenthead.successes).toBe(baseline.successes);
    },
  );

  it("rejects mismatched saved totals", () => {
    const report = load("cold-default");
    report.summary.agenthead.totalCost += 1;
    expect(() => recomputeReport(report)).toThrow(
      "summary.agenthead.totalCost",
    );
  });

  it("does not silently drop resamples with undefined cost per success", () => {
    expect(
      taskPairedBootstrap([
        {
          baseline: { attempts: 1, successes: 1, totalCost: 1 },
          agenthead: { attempts: 1, successes: 0, totalCost: 1 },
        },
      ]),
    ).toBeNull();
    expect(() =>
      taskPairedBootstrap([
        { baseline: { attempts: 1 }, agenthead: { attempts: 0 } },
      ]),
    ).toThrow("both configurations");
  });
});
