import { URL } from "node:url";
import { describe, expect, it } from "vitest";
import {
  readReport,
  recomputeReport,
  taskPairedBootstrap,
} from "./compare.mjs";

const load = (name) =>
  readReport(new URL(`2026-12-05-cold/${name}.json`, import.meta.url));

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
