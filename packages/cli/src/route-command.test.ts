import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RoutingConfig, type RoutingDecision } from "@agenthead/core";
import { run } from "./cli.js";

let project: string;
beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), "agenthead-route-cli-"));
});
afterEach(() =>
  rmSync(project, { recursive: true, force: true, maxRetries: 10 }),
);

async function agenthead(args: string[]) {
  let stdout = "";
  let stderr = "";
  const code = await run(args, {
    cwd: project,
    stdin: Readable.from([]),
    stdout: {
      write: (chunk) => {
        stdout += chunk.toString();
      },
    },
    stderr: {
      write: (chunk) => {
        stderr += chunk.toString();
      },
    },
  });
  return { code, stdout, stderr };
}

function config(value: RoutingConfig | string) {
  mkdirSync(join(project, ".agenthead"), { recursive: true });
  writeFileSync(
    join(project, ".agenthead", "routing.json"),
    typeof value === "string" ? value : JSON.stringify(value),
  );
}

describe("agenthead route", () => {
  it("prints the class, role choices, reasons and fallbacks without initializing a store", async () => {
    const result = await agenthead(["route", "Implement CSV export"]);
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    for (const text of [
      "Task class: feature",
      "plan:",
      "implement:",
      "verify:",
      "claude-sonnet-5-5 / high",
      "gpt-6.2-astra / high",
      "code writing",
      "independent",
      "fallback:",
    ]) {
      expect(result.stdout).toContain(text);
    }
    expect(existsSync(join(project, ".agenthead"))).toBe(false);
  });

  it("prints machine-readable decisions with hints", async () => {
    const result = await agenthead([
      "route",
      "Implement CSV export",
      "--size",
      "tiny",
      "--risk",
      "high",
      "--json",
    ]);
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    const data = JSON.parse(result.stdout) as {
      taskClass: string;
      size: string;
      risk: string;
      plan: RoutingDecision[];
    };
    expect(data).toMatchObject({
      taskClass: "feature",
      size: "tiny",
      risk: "high",
    });
    expect(data.plan.map(({ role }) => role)).toEqual([
      "plan",
      "implement",
      "verify",
    ]);
    expect(data.plan[1]).toMatchObject({
      model: "gpt-6.2-astra",
      effort: "xhigh",
    });
    expect(data.plan[2]?.reason).toContain("independent");
  });

  it("uses project model and effort overrides and skips rate-limited agents", async () => {
    config({
      agents: [
        { agent: "claude-code", status: "rate_limited" },
        { agent: "local" },
      ],
      profiles: {
        coding: [
          { agent: "claude-code", model: "claude-sonnet-5-5", effort: "high" },
          { agent: "local", model: "custom-coder", effort: "high" },
        ],
        strongest: [
          { agent: "local", model: "custom-verifier", effort: "high" },
        ],
      },
    });
    const result = await agenthead(["route", "Implement export", "--json"]);
    expect(result.code).toBe(0);
    const data = JSON.parse(result.stdout);
    expect(data.source).toContain("project overrides");
    expect(data.plan[1]).toMatchObject({
      agent: "local",
      model: "custom-coder",
      effort: "high",
    });
    expect(data.plan[1].reason).toContain("Skipped claude-code: rate_limited");
    expect(data.plan[2].model).toBe("custom-verifier");
    expect(data.plan[2].reason).toContain(
      "same agent as implementer, different model",
    );
    expect(existsSync(join(project, ".agenthead", "agenthead.db"))).toBe(false);
  });

  it("explains rejected verifier overrides in text and JSON with case-insensitive identities", async () => {
    config({
      classes: {
        feature: {
          verify: [
            {
              agent: "CLAUDE-CODE",
              model: "CLAUDE-SONNET-5-5",
              effort: "high",
            },
          ],
        },
      },
    });
    const text = await agenthead(["route", "Implement export"]);
    expect(text.code).toBe(0);
    expect(text.stdout).toContain(
      "Rejected project verifier override CLAUDE-CODE/CLAUDE-SONNET-5-5",
    );
    const json = await agenthead(["route", "Implement export", "--json"]);
    expect(json.code).toBe(0);
    expect(JSON.parse(json.stdout).plan[2].reason).toContain(
      "Rejected project verifier override",
    );
  });

  it.each([
    ["route"],
    ["route", " "],
    ["route", "one", "two"],
    ["route", "Task", "--size", "huge"],
    ["route", "Task", "--risk", "critical"],
    ["route", "Task", "--unknown"],
  ])("reports usage errors for %j", async (...args) => {
    const result = await agenthead([...args, "--json"]);
    expect(result.code).toBe(2);
    expect(result.stdout).toBe("");
    expect(JSON.parse(result.stderr).error).toBeTruthy();
  });

  it("reports invalid project config and impossible verification as command errors", async () => {
    config("{");
    let result = await agenthead(["route", "Task", "--json"]);
    expect(result.code).toBe(1);
    expect(JSON.parse(result.stderr).error).toContain("valid JSON");
    config({ agents: [{ agent: "codex", models: ["gpt-6.1-sol"] }] });
    result = await agenthead(["route", "Task", "--json"]);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(JSON.parse(result.stderr).error).toContain(
      "No independent verifier available",
    );
  });
});

it("learns from multiple reports, previews without writes, and explains evidence with stale-config detection", async () => {
  const report = {
    config: { agent: "codex", model: "cheap", effort: "high" },
    attempts: Array.from({ length: 3 }, (_, i) => ({
      taskId: "add-export",
      taskClass: "feature",
      passed: i !== 2,
      cost: 0.1,
    })),
  };
  writeFileSync(join(project, "bench.json"), JSON.stringify(report));
  writeFileSync(
    join(project, "bench2.json"),
    JSON.stringify({
      ...report,
      config: { ...report.config, model: "costly" },
      attempts: report.attempts.map((a) => ({ ...a, cost: 1 })),
    }),
  );
  const args = [
    "route",
    "learn",
    "--from",
    "bench.json",
    "--from",
    "bench2.json",
    "--min-samples",
    "3",
  ];
  const preview = await agenthead([...args, "--dry-run"]);
  expect(preview.code).toBe(0);
  expect(preview.stdout).toContain("USD/success");
  expect(preview.stdout).toContain("66.7%");
  expect(existsSync(join(project, ".agenthead"))).toBe(false);
  const learned = await agenthead([...args, "--json"]);
  expect(learned.code).toBe(0);
  expect(
    JSON.parse(learned.stdout).config.classes.feature.implement.map(
      (r: { model: string }) => r.model,
    ),
  ).toEqual(["cheap", "costly"]);
  expect(existsSync(join(project, ".agenthead", "agenthead.db"))).toBe(false);
  const explanation = await agenthead(["route", "explain", "Add export"]);
  expect(explanation.code).toBe(0);
  expect(explanation.stdout).toContain("matches the current");
  expect(explanation.stdout).toContain("Report:");
  expect(explanation.stdout).toContain("bench2.json");
  config({});
  expect(
    (await agenthead(["route", "explain", "Add export"])).stdout,
  ).toContain("Historical evidence");
});
it("explains policy defaults with no data and rejects learning usage errors", async () => {
  expect(
    (await agenthead(["route", "explain", "Add export"])).stdout,
  ).toContain("No learned evidence");
  for (const args of [
    ["route", "learn"],
    ["route", "learn", "--from", "x", "--tolerance", "2"],
    ["route", "learn", "--from", "x", "--min-samples", "0"],
  ])
    expect((await agenthead(args)).code).toBe(2);
});

it("skips bad input files with warnings, fails when all are bad, and backs up routing config", async () => {
  writeFileSync(join(project, "bad.json"), "{");
  writeFileSync(join(project, "invalid.json"), JSON.stringify({ config: {} }));
  writeFileSync(
    join(project, "good.json"),
    JSON.stringify({
      config: { agent: "codex", model: "m", effort: "high" },
      attempts: [
        { taskId: "feature", taskClass: "feature", passed: true, cost: 1 },
      ],
    }),
  );
  config({ roleTimeoutsMs: { verify: 12345 } });
  const configPath = join(project, ".agenthead", "routing.json");
  const original = readFileSync(configPath, "utf8");
  const args = [
    "route",
    "learn",
    "--from",
    "missing.json",
    "--from",
    "bad.json",
    "--from",
    "invalid.json",
  ];
  const bad = await agenthead(args);
  expect(bad.code).toBe(1);
  expect(bad.stderr).toContain("No valid --from reports");
  expect(readFileSync(configPath, "utf8")).toBe(original);
  const preview = await agenthead([
    ...args,
    "--from",
    "good.json",
    "--dry-run",
  ]);
  expect(preview.code).toBe(0);
  expect(preview.stderr).toContain("Warning: skipped");
  expect(existsSync(configPath + ".bak")).toBe(false);
  const result = await agenthead([
    ...args,
    "--from",
    "good.json",
    "--min-samples",
    "1",
    "--json",
  ]);
  expect(result.code).toBe(0);
  expect(result.stderr).toContain("missing.json");
  expect(result.stderr).toContain("bad.json");
  expect(result.stderr).toContain("invalid.json");
  expect(JSON.parse(result.stdout).warnings).toHaveLength(3);
  expect(readFileSync(configPath + ".bak", "utf8")).toBe(original);
  expect(
    JSON.parse(readFileSync(configPath, "utf8")).classes.feature.implement,
  ).toHaveLength(1);
});
