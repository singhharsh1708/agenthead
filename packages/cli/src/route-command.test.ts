import {
  existsSync,
  mkdirSync,
  mkdtempSync,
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
