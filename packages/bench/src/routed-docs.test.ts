import { readFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expect, it } from "vitest";
import {
  buildReport,
  buildRoutedComparison,
  type RoutedComparison,
  type Report,
} from "./report.js";
import { parseBenchRouting } from "./routing-config.js";

const root = new URL("../../../", import.meta.url);
const benchmarks = (await import(
  pathToFileURL(fileURLToPath(new URL("docs/assets/benchmarks.js", root))).href
)) as {
  loadReports(
    repository: string,
    revision: string,
    request: (url: string) => Promise<unknown>,
  ): Promise<{ report: RoutedComparison }[]>;
  renderReports(runs: unknown[]): string;
};

it("discovers routed comparisons on the docs site without treating routing files as results", async () => {
  const old: Report = JSON.parse(
    await readFile(
      new URL("bench-results/2026-12-05/adaptive.json", root),
      "utf8",
    ),
  );
  const reports = await Promise.all(
    (["team", "single"] as const).map(async (agent) => {
      const routing = parseBenchRouting(
        JSON.parse(
          await readFile(
            new URL(`bench-results/routing/${agent}.json`, root),
            "utf8",
          ),
        ),
      );
      const pricing = Object.fromEntries(
        Object.values(routing).map((target) => [
          target.model,
          { input: 1, cached: 0, output: 2 },
        ]),
      );
      // Both reports must contain every model, including the team's cheap model.
      pricing["gpt-6.1-sol"] = { input: 1, cached: 0, output: 2 };
      pricing["gpt-6.2-astra"] = { input: 1, cached: 0, output: 2 };
      const config = {
        ...old.config,
        agent,
        routing,
        pricing,
        model: agent,
        stopOnPass: false,
      };
      const attempts = old.attempts.map((attempt) => ({
        ...attempt,
        taskFingerprint: "same-content",
        conductor: {
          status: "ship" as const,
          reason: "fake",
          fixRounds: 1,
          rounds: 2,
          tokensByRole: { plan: 10, implement: 20, verify: 30 },
          estimatedUsage: false,
          verification:
            agent === "single" ? ("self" as const) : ("independent" as const),
          calls: [],
        },
      }));
      return buildReport(config, attempts);
    }),
  );
  reports[1]!.summary.agenthead.costPerSuccess = "n/a";
  reports[1]!.summary.agenthead.successes = 0;
  reports[1]!.stopped = { plannedAttempts: 100, reason: "stopped <script>" };
  const comparison = buildRoutedComparison(reports[0]!, reports[1]!);
  const path = "bench-results/2026-12-06-team/comparison.json";
  const fetched: string[] = [];
  const runs = await benchmarks.loadReports(
    "singhharsh1708/agenthead",
    "main",
    async (url) => {
      fetched.push(url);
      return {
        ok: true,
        status: 200,
        json: async () =>
          new URL(url).hostname === "api.github.com"
            ? {
                truncated: false,
                tree: [
                  path,
                  path.replace(".json", ".md"),
                  "bench-results/routing/team.json",
                  "bench-results/routing/single.json",
                ].map((path) => ({ path, type: "blob" })),
              }
            : comparison,
      };
    },
  );
  expect(runs).toHaveLength(1);
  expect(fetched).toHaveLength(2);
  const html = benchmarks.renderReports(runs);
  for (const text of [
    "Routed team vs single model",
    "Team Estimated USD/success",
    "Single Success rate",
    "Single Wall time (ms)",
    "Team Rounds",
    "baseline",
    "agenthead",
    "self-verification",
    "gpt-6.1-sol",
    "gpt-6.2-astra",
    "n/a",
    "Stopped early (single)",
    "&lt;script&gt;",
    "Raw JSON",
    "Markdown report",
  ])
    expect(html).toContain(text);
  expect(html).not.toContain("<script>");
});

it("renders both committed routed comparisons, Codex and Claude, with their own routes", async () => {
  const directories = ["2026-12-06-routed", "2026-12-06-routed-claude"];
  const paths = directories.flatMap((directory) =>
    ["team", "single", "comparison"].map(
      (name) => `bench-results/${directory}/${name}.json`,
    ),
  );
  const runs = await benchmarks.loadReports(
    "singhharsh1708/agenthead",
    "main",
    async (url) => ({
      ok: true,
      status: 200,
      json: async () =>
        new URL(url).hostname === "api.github.com"
          ? {
              truncated: false,
              tree: paths.map((path) => ({ path, type: "blob" })),
            }
          : JSON.parse(
              await readFile(new URL(url.split("/main/")[1]!, root), "utf8"),
            ),
    }),
  );
  // Each directory holds the team and single reports and their comparison.
  expect(runs.filter((run) => run.report.kind)).toHaveLength(2);
  const html = benchmarks.renderReports(runs);
  expect(html.match(/Routed team vs single model/g)).toHaveLength(2);
  for (const text of [
    "plan=claude-code/claude-haiku-5-5/low",
    "implement=claude-code/claude-sonnet-5-5/high",
    "verify=claude-code/claude-opus-5-5/high",
    "plan=claude-code/claude-opus-5-5/high",
    "verify=codex/gpt-6.2-astra/high",
    "bench-results/2026-12-06-routed-claude/comparison.json",
    "bench-results/2026-12-06-routed/comparison.json",
    "8/10",
  ])
    expect(html).toContain(text);
});
