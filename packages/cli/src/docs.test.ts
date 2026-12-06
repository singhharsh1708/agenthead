import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  adaptiveBudget,
  classifyTask,
  DEFAULT_ROUTING_AGENTS,
  DEFAULT_ROUTING_PROFILES,
  routeTask,
  type RoutingInput,
  type RoutingProfile,
  type RoutingTarget,
  type TaskClass,
} from "@agenthead/core";
import { describe, expect, it } from "vitest";
import type { Report } from "../../bench/src/report.js";
import { help } from "./cli.js";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const docs = join(root, "docs");
const read = (path: string) => readFileSync(path, "utf8");
const files = (directory: string): string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? files(path) : [path];
  });
const pages = files(docs).filter(
  (path) => path.endsWith(".md") && basename(path) !== "PUBLISHING.md",
);

function links(content: string): string[] {
  // Resolve Liquid in raw HTML asset URLs without a Jekyll dependency.
  const html = content.replace(
    /\{\{\s*'([^']+)'\s*\|\s*relative_url\s*\}\}/g,
    "$1",
  );
  return [
    ...content.matchAll(/\[[^\]]*\]\(([^)]+)\)/g),
    ...html.matchAll(/(?:href|src)="([^"]+)"/g),
  ].map((match) => match[1]!);
}

describe("documentation site", () => {
  it("builds from its own layouts on GitHub Pages and makes every page reachable from README", () => {
    const config = read(join(docs, "_config.yml"));
    // No remote theme: the local layouts are the whole site.
    expect(config).not.toMatch(/remote_theme|jekyll-remote-theme/);
    expect(config).toMatch(/^ {6}layout: default$/m);
    expect(config).toContain("baseurl: /agenthead");
    for (const layout of ["default", "home"])
      expect(existsSync(join(docs, "_layouts", `${layout}.html`))).toBe(true);
    // The home layout hands off to the local default layout.
    expect(read(join(docs, "_layouts/home.html"))).toMatch(
      /^---\nlayout: default\n---/,
    );
    expect(read(join(docs, "index.md"))).toMatch(/^layout: home$/m);
    const reachable = new Set<string>();
    const visit = (page: string) => {
      if (reachable.has(page)) return;
      reachable.add(page);
      for (const link of links(read(page))) {
        if (/^[a-z]+:|^\//i.test(link)) continue;
        const target = resolve(dirname(page), link.split(/[?#]/)[0]!);
        if (pages.includes(target)) visit(target);
      }
    };
    visit(join(root, "README.md"));
    const orders: number[] = [];
    for (const page of pages) {
      const frontMatter = read(page).match(/^---\n([\s\S]*?)\n---\n/)?.[1];
      expect(frontMatter, relative(root, page)).toMatch(/^title: .+/m);
      const order = frontMatter?.match(/^nav_order: (\d+)$/m)?.[1];
      expect(order, relative(root, page)).toBeDefined();
      orders.push(Number(order));
      expect(reachable, relative(root, page)).toContain(page);
    }
    expect(new Set(orders).size).toBe(pages.length);
  });

  it("lists every page once in navigation.yml, which drives the sidebar and previous/next links", () => {
    const listed = [
      ...read(join(docs, "_data/navigation.yml")).matchAll(/^ {4}- (\S+)$/gm),
    ].map((match) => match[1]!);
    expect(new Set(listed).size).toBe(listed.length);
    expect(listed.sort()).toEqual(
      pages.map((page) => relative(docs, page).replaceAll("\\", "/")).sort(),
    );
  });

  it("resolves README, site, asset and GitHub repository links offline", () => {
    for (const page of [join(root, "README.md"), ...pages]) {
      const content = read(page);
      // GitHub renders Liquid literally in Markdown links; Pages rewrites .md links.
      expect(content, relative(root, page)).not.toMatch(
        /\]\([^)]*\brelative_url\b[^)]*\)/,
      );
      for (const link of links(content)) {
        const target = link.split(/[?#]/)[0]!;
        if (!target) continue;
        let path: string;
        const repositoryPath = target.match(
          /^https:\/\/github\.com\/singhharsh1708\/agenthead\/(?:blob|tree)\/main\/(.+)$/,
        )?.[1];
        if (repositoryPath) path = join(root, repositoryPath);
        else if (/^[a-z]+:/i.test(target)) continue;
        else if (target.startsWith("/")) {
          path = join(docs, target.replace(/\.html$/, ".md"));
        } else path = resolve(dirname(page), target);
        expect(existsSync(path), `${relative(root, page)} -> ${link}`).toBe(
          true,
        );
      }
    }
  });

  it("documents every CLI command and exactly the registered MCP tools", () => {
    // Include subcommands and expand alternatives such as "hook post-tool | stop".
    const commands = [
      ...help.matchAll(
        /^ {2}([a-z][a-z_-]*)(?: ([a-z][a-z_-]*(?: \| [a-z][a-z_-]*)*))?/gm,
      ),
    ].flatMap(([, command, subcommands]) =>
      subcommands
        ? subcommands
            .split(" | ")
            .map((subcommand) => `${command} ${subcommand}`)
        : [command!],
    );
    const cli = read(join(docs, "cli.md"));
    for (const command of new Set(commands))
      expect(cli).toMatch(new RegExp(`\\bagenthead ${command}\\b`));
    const documented = [
      ...cli.matchAll(/(?:^|\| `)agenthead ([a-z]+)\b/gm),
    ].map((match) => match[1]!);
    expect([...new Set(documented)].sort()).toEqual(
      [...new Set(commands.map((command) => command.split(" ")[0]!))].sort(),
    );
    const registered = [
      ...read(join(root, "packages/mcp/src/server.ts")).matchAll(
        /server\.registerTool\(\s*"([^"]+)"/g,
      ),
    ].map((match) => match[1]!);
    const tools = [
      ...read(join(docs, "mcp.md")).matchAll(/^\| `([^`]+)`\s+\|/gm),
    ].map((match) => match[1]!);
    expect(tools.sort()).toEqual(registered.sort());
  });
});

type Request = (url: string) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;
interface Run {
  path: string;
  url: string;
  markdownUrl: string | null;
  report: Report;
}
interface BenchmarkPage {
  loadReports(
    repository: string,
    revision: string,
    request: Request,
  ): Promise<Run[]>;
  renderReports(runs: Run[]): string;
  mountBenchmarks(document: unknown, request: Request): Promise<void>;
}
const benchmarks: BenchmarkPage = await import(
  pathToFileURL(join(docs, "assets/benchmarks.js")).href
);
const revision = "a".repeat(40);
const repository = "singhharsh1708/agenthead";
const reportFiles = files(join(root, "bench-results")).map((path) =>
  relative(root, path).replaceAll("\\", "/"),
);
// Reports live in dated folders; other JSON (such as price tables) is not a report.
const reportPaths = reportFiles.filter((path) =>
  /^bench-results\/\d{4}-\d{2}-\d{2}(?:-[^/]+)?\/[^/]+\.json$/.test(path),
);
const fixture = (path: string): Report => JSON.parse(read(join(root, path)));

function requestFor(
  reports: Record<string, Report>,
  calls: string[] = [],
): Request {
  return async (url) => {
    calls.push(url);
    if (url.startsWith("https://api.github.com/"))
      return {
        ok: true,
        status: 200,
        json: async () => ({
          truncated: false,
          tree: [...new Set([...reportFiles, ...Object.keys(reports)])].map(
            (path) => ({ type: "blob", path }),
          ),
        }),
      };
    const path = decodeURI(
      new URL(url).pathname.split(`/${revision}/`)[1] ?? "",
    );
    return {
      ok: Object.hasOwn(reports, path),
      status: Object.hasOwn(reports, path) ? 200 : 404,
      json: async () => reports[path],
    };
  };
}

describe("benchmark page data", () => {
  it("reads historical and cold-cache reports and renders their measured totals, tasks and sources", async () => {
    const calls: string[] = [];
    const runs = await benchmarks.loadReports(
      repository,
      revision,
      requestFor(
        Object.fromEntries(reportPaths.map((path) => [path, fixture(path)])),
        calls,
      ),
    );
    expect(runs.map((run) => run.path)).toEqual(
      expect.arrayContaining([
        "bench-results/2026-12-05/adaptive.json",
        "bench-results/2026-12-05/pilot.json",
        "bench-results/2026-12-05-cold/cold-default.json",
        "bench-results/2026-12-05-cold/cold-loop-3x.json",
        "bench-results/2026-12-05-cold/cold-loop-5x.json",
      ]),
    );
    expect(runs).toHaveLength(reportPaths.length);
    expect(calls[0]).toContain(`/git/trees/${revision}?recursive=1`);
    expect(
      calls
        .slice(1)
        .every((url) => url.includes(`/${revision}/bench-results/`)),
    ).toBe(true);
    const html = benchmarks.renderReports(runs);
    for (const text of [
      "$0.0247",
      "$0.0377",
      "$0.0202",
      "$0.0180",
      "+52.6%",
      "-11.1%",
      "-4.0%",
      "-15.9%",
      "-7.3%",
      "50/50",
      "cold task cache; stop-on-pass=true; edit-tool=true; prefix-cache=false",
      "(estimated USD)",
      "gpt-6.1-sol",
      "30/30",
      "Raw JSON",
      "Markdown report",
    ])
      expect(html).toContain(text);
    for (const run of runs) {
      expect(html).toContain(run.url);
      // A routed comparison embeds its team and single reports.
      const embedded = run.report as unknown as {
        kind?: string;
        team: Report;
        single: Report;
      };
      for (const { tasks } of embedded.kind
        ? [embedded.team, embedded.single]
        : [run.report])
        for (const task of tasks) expect(html).toContain(task.taskId);
    }
    // Estimated (subscription) costs are labelled in the summary row and the
    // details heading, and metered runs are never labelled.
    const estimated = runs.filter(
      (run) => (run.report as { costBasis?: string }).costBasis === "estimated",
    );
    expect(estimated.length).toBeGreaterThan(0);
    expect(html.split("(estimated USD)").length - 1).toBe(estimated.length * 2);
    expect(
      benchmarks.renderReports(runs.filter((run) => !estimated.includes(run))),
    ).not.toContain("(estimated USD)");
    const page = read(join(docs, "benchmarks.md"));
    expect(page).toContain(
      "Most of the adaptive run's -11% comes from prompt caching across repeats.",
    );
    expect(page).toContain("1.3% cheaper (95% CI -6.0% to +3.7%");
  });

  it("discovers future models without an inventory, escapes report text and keeps stops/failures visible", async () => {
    const report = fixture("bench-results/2026-12-05/adaptive.json");
    report.config = { ...report.config, model: '<img src=x onerror="bad()">' };
    // The saved report predates the rename and still names the arm "cortex".
    const saved = report.summary as unknown as Record<
      string,
      Record<string, unknown>
    >;
    saved.cortex!.costPerSuccess = "n/a";
    saved.cortex!.successes = 0;
    report.stopped = {
      reason: "Budget exhausted <script>",
      plannedAttempts: 60,
    };
    const runs = await benchmarks.loadReports(
      repository,
      revision,
      requestFor({
        ...Object.fromEntries(reportPaths.map((path) => [path, fixture(path)])),
        "bench-results/2026-12-06/new-model.json": report,
      }),
    );
    const html = benchmarks.renderReports(runs);
    // One section per model label, plus one per routed comparison.
    const label = ({ config }: Report) =>
      config.agent === "team" || config.agent === "single"
        ? `${config.agent} ${config.model}`
        : config.model;
    const comparisons = runs.filter(
      (run) => (run.report as { kind?: string }).kind,
    );
    expect(html.match(/<section>/g)).toHaveLength(
      new Set(
        runs
          .filter((run) => !comparisons.includes(run))
          .map((run) => label(run.report)),
      ).size + comparisons.length,
    );
    expect(html).toContain("2026-12-06/new-model.json");
    expect(html).toContain("&lt;img src=x onerror=&quot;bad()&quot;&gt;");
    expect(html).not.toContain("<img");
    expect(html).toContain("Stopped early:");
    expect(html).toContain("Budget exhausted &lt;script&gt;");
    expect(html).toContain("<td>0/30</td>");
    expect(html).toContain("<td>n/a</td>");
  });

  it("retains and labels the historical fallback when GitHub cannot return complete data", async () => {
    const results = {
      dataset: { repository, revision },
      innerHTML: "historical snapshot",
    };
    const status = { textContent: "loading" };
    const document = {
      querySelector: (selector: string) =>
        selector === "#benchmark-results" ? results : status,
    };
    for (const request of [
      async () => {
        throw new Error("offline");
      },
      async () => ({ ok: false, status: 403, json: async () => ({}) }),
      async () => ({
        ok: true,
        status: 200,
        json: async () => ({ truncated: true }),
      }),
      requestFor({}),
    ]) {
      await benchmarks.mountBenchmarks(document, request);
      expect(results.innerHTML).toBe("historical snapshot");
      expect(status.textContent).toContain("Could not load committed reports");
      expect(status.textContent).toContain("historical 2026-12-05 snapshot");
    }
  });

  it("replaces the snapshot after successful loading", async () => {
    const results = {
      dataset: { repository, revision },
      innerHTML: "snapshot",
    };
    const status = { textContent: "loading" };
    await benchmarks.mountBenchmarks(
      {
        querySelector: (selector: string) =>
          selector === "#benchmark-results" ? results : status,
      },
      requestFor(
        Object.fromEntries(reportPaths.map((path) => [path, fixture(path)])),
      ),
    );
    expect(results.innerHTML).toContain("claude-sonnet-5-5");
    expect(status.textContent).toContain(
      `Loaded ${reportPaths.length} committed reports at ${revision}`,
    );
  });
});

// The figures' _data files are flat lists of maps with scalar values.
const dataList = (file: string): Record<string, string>[] =>
  read(join(docs, "_data", file))
    .split(/^- /m)
    .slice(1)
    .map((block) =>
      Object.fromEntries(
        [...block.matchAll(/^\s*(\w+): "?(.*?)"?$/gm)].map((match) => [
          match[1]!,
          match[2]!,
        ]),
      ),
    );
const signed = (value: string) => `${Number(value) > 0 ? "+" : ""}${value}%`;

describe("figure data", () => {
  it("takes the benchmark figures' costs, wall times and changes from the report summaries", () => {
    const runs = dataList("intervals.yml");
    expect(runs.map((run) => run.name)).toEqual([
      "cold-default",
      "cold-loop-3x",
      "cold-loop-5x",
      "Codex gpt-6.1-sol",
    ]);
    const percent = (after: number, before: number) => {
      const value = (after / before - 1) * 100;
      return `${value > 0 ? "+" : ""}${value.toFixed(1)}%`;
    };
    for (const run of runs) {
      const report = JSON.parse(read(join(root, "bench-results", run.source!)));
      const { baseline, agenthead = report.summary.cortex } = report.summary;
      expect(run.basis, run.name).toBe(
        report.costBasis === "estimated" ? "estimated" : "measured",
      );
      expect(Number(run.attempts)).toBe(baseline.attempts);
      expect(Number(run.cost_baseline)).toBeCloseTo(baseline.costPerSuccess, 4);
      expect(Number(run.cost_agenthead)).toBeCloseTo(
        agenthead.costPerSuccess,
        4,
      );
      expect(Number(run.wall_baseline)).toBeCloseTo(
        baseline.wallTimeMs / baseline.attempts / 1000,
        1,
      );
      expect(Number(run.wall_agenthead)).toBeCloseTo(
        agenthead.wallTimeMs / agenthead.attempts / 1000,
        1,
      );
      expect(run.change).toBe(
        percent(agenthead.costPerSuccess, baseline.costPerSuccess),
      );
      expect(`${run.estimate}%`).toBe(run.change);
      expect(run.wall).toBe(percent(agenthead.wallTimeMs, baseline.wallTimeMs));
      // Every published interval crosses zero, as the captions say.
      expect(Number(run.low)).toBeLessThan(0);
      expect(Number(run.high)).toBeGreaterThan(0);
      expect(run.interval).toBe(`${run.low}% to +${run.high}%`);
    }
  });

  it("keeps the routed team figure's numbers consistent with its captions", () => {
    const rows = dataList("routed.yml");
    expect(
      rows.map((row) => `${row.vendor} ${row.group}: ${row.name}`),
    ).toEqual([
      "Codex team: Baseline context",
      "Codex team: With AgentHead packs",
      "Claude team: Baseline context",
      "Claude team: With AgentHead packs",
      "Codex packs: Team",
      "Codex packs: Single model",
      "Claude packs: Team",
      "Claude packs: Single model",
    ]);
    for (const row of rows) {
      const [estimate, low, high] = [row.estimate, row.low, row.high].map(
        Number,
      );
      expect(row.change, row.name).toBe(signed(row.estimate!));
      expect(row.interval, row.name).toBe(
        `${signed(row.low!)} to ${signed(row.high!)}`,
      );
      expect(low).toBeLessThan(estimate!);
      expect(estimate).toBeLessThan(high!);
      // The rounded costs reproduce the change to within their rounding.
      const change = (Number(row.cost_a) / Number(row.cost_b) - 1) * 100;
      expect(Math.abs(change - estimate!), row.name).toBeLessThan(0.15);
      // As the captions say: the team intervals exclude zero and the pack
      // intervals cross it.
      if (row.group === "team") expect(high).toBeLessThan(0);
      else {
        expect(low).toBeLessThan(0);
        expect(high).toBeGreaterThan(0);
      }
    }
    // Both groups describe the same four costs per success, for each run.
    for (const vendor of ["Codex", "Claude"]) {
      const [baseline, packs, team, single] = [
        ...rows.filter((row) => row.vendor === vendor && row.group === "team"),
        ...rows.filter((row) => row.vendor === vendor && row.group === "packs"),
      ];
      expect([baseline!.cost_a, packs!.cost_a], vendor).toEqual([
        team!.cost_b,
        team!.cost_a,
      ]);
      expect([baseline!.cost_b, packs!.cost_b], vendor).toEqual([
        single!.cost_b,
        single!.cost_a,
      ]);
    }
  });

  // Each run's reports, its routing files and the attempts it should hold.
  const runs = {
    Codex: {
      directory: "2026-12-06-routed",
      routing: { team: "team", single: "single" },
      passed: { team: 20, single: 20 },
      sentence: (team: string, single: string) =>
        `fix rounds than the single model: ${team} against ${single}.`,
    },
    Claude: {
      directory: "2026-12-06-routed-claude",
      routing: { team: "claude-team", single: "claude-single" },
      passed: { team: 20, single: 18 },
      sentence: (team: string, single: string) =>
        `The Claude team needed ${team} against ${single}.`,
    },
  } as const;
  it("recomputes the routed team figure from the committed Codex and Claude reports", async () => {
    interface Side {
      attempts: number;
      successes: number;
      totalCost: number;
      costPerSuccess: number;
      wallTimeMs: number;
    }
    interface Recomputed {
      summary: Record<"baseline" | "agenthead", Side>;
      tasks: ({ taskId: string } & Record<"baseline" | "agenthead", Side>)[];
    }
    interface RoutedReport {
      config: { routing: unknown };
      summary: Record<"baseline" | "agenthead", { fixRounds?: number }>;
      attempts: {
        passed: boolean;
        configuration: string;
        reason?: string;
        error?: string;
        conductor?: { calls?: { downgradeReason?: string }[] };
      }[];
    }
    const bench: {
      readReport(file: string): RoutedReport;
      recomputeReport(report: RoutedReport): Recomputed;
      taskPairedBootstrap(
        tasks: Record<"baseline" | "agenthead", Side>[],
      ): [number, number] | null;
    } = await import(
      pathToFileURL(join(root, "bench-results/compare.mjs")).href
    );
    const percent = (value: number) =>
      `${value >= 0 ? "+" : "-"}${Math.abs(value).toFixed(1)}%`;
    const page = read(join(docs, "benchmarks.md")).replace(/\s+/g, " ");
    const rows = dataList("routed.yml");
    for (const [vendor, run] of Object.entries(runs)) {
      const [team, single, comparisonJson] = [
        "team",
        "single",
        "comparison",
      ].map((name) =>
        join(root, `bench-results/${run.directory}/${name}.json`),
      );
      const reports = {
        team: bench.readReport(team!),
        single: bench.readReport(single!),
      };
      const comparison = JSON.parse(read(comparisonJson!));
      expect(comparison.kind).toBe("routed-team-vs-single");
      expect(comparison.team.summary).toEqual(reports.team.summary);
      expect(comparison.single.summary).toEqual(reports.single.summary);
      // The captions name the shipped routing files' models and efforts.
      for (const side of ["team", "single"] as const)
        expect(reports[side].config.routing, `${vendor} ${side}`).toEqual(
          JSON.parse(
            read(join(root, `bench-results/routing/${run.routing[side]}.json`)),
          ),
        );
      // Every team attempt passed; the Claude single model's two failures
      // are baseline-context attempts the conductor rejected for a plan agent
      // that modified files, so the hidden check never ran. No verifier SHIP
      // was downgraded in either run.
      for (const side of ["team", "single"] as const) {
        const { attempts } = reports[side];
        expect(attempts, `${vendor} ${side}`).toHaveLength(20);
        expect(attempts.filter((attempt) => attempt.passed)).toHaveLength(
          run.passed[side],
        );
        expect(
          attempts
            .flatMap((attempt) => attempt.conductor?.calls ?? [])
            .filter((call) => call.downgradeReason),
        ).toHaveLength(0);
        for (const attempt of attempts.filter((attempt) => !attempt.passed))
          expect(attempt).toMatchObject({
            configuration: "baseline",
            reason: "agent_error",
            error: expect.stringContaining("plan agent modified files"),
          });
      }
      // benchmarks.md quotes the fix rounds (baseline and AgentHead context).
      const rounds = (report: RoutedReport) =>
        `${report.summary.baseline.fixRounds} and ${report.summary.agenthead.fixRounds}`;
      expect(page).toContain(
        run.sentence(rounds(reports.team), rounds(reports.single)),
      );
      const recomputed = {
        team: bench.recomputeReport(reports.team),
        single: bench.recomputeReport(reports.single),
      };
      for (const row of rows.filter((row) => row.vendor === vendor)) {
        let a: Side;
        let b: Side;
        let pairs: Record<"baseline" | "agenthead", Side>[];
        if (row.group === "team") {
          const context = row.context as "baseline" | "agenthead";
          a = recomputed.team.summary[context];
          b = recomputed.single.summary[context];
          // Tasks in the team report's tasks[] order, each paired with the
          // same task for the single model; "agenthead" is the team here.
          pairs = recomputed.team.tasks.map((task) => ({
            agenthead: task[context],
            baseline: recomputed.single.tasks.find(
              (other) => other.taskId === task.taskId,
            )![context],
          }));
          const wall = (a.wallTimeMs / b.wallTimeMs - 1) * 100;
          expect(`${wall > 0 ? "+" : ""}${Math.round(wall)}%`).toBe(row.wall);
        } else {
          const side = recomputed[row.side as "team" | "single"];
          [a, b, pairs] = [
            side.summary.agenthead,
            side.summary.baseline,
            side.tasks,
          ];
        }
        const name = `${vendor} ${row.name}`;
        expect(row.source, name).toMatch(new RegExp(`^${run.directory}/`));
        expect(Number(row.cost_a), name).toBeCloseTo(a.costPerSuccess, 3);
        expect(Number(row.cost_b), name).toBeCloseTo(b.costPerSuccess, 3);
        expect(row.change, name).toBe(
          percent((a.costPerSuccess / b.costPerSuccess - 1) * 100),
        );
        const interval = bench.taskPairedBootstrap(pairs);
        expect(interval, name).not.toBeNull();
        expect(row.interval, name).toBe(interval!.map(percent).join(" to "));
      }
    }
  });

  it("recomputes the Claude team-vs-single figures offline, as the saved script does", () => {
    const output = execFileSync(
      process.execPath,
      [join(root, "bench-results/2026-12-06-routed-claude/team-vs-single.mjs")],
      { encoding: "utf8" },
    );
    expect(output).toContain(
      "baseline: team vs single cost/success -48.4% (95% CI -59.5% to -37.7%), wall time -13.6%, successes 10/10 vs 8/10",
    );
    expect(output).toContain(
      "agenthead: team vs single cost/success -44.6% (95% CI -52.7% to -31.7%), wall time -29.0%, successes 10/10 vs 10/10",
    );
  });

  it("draws the routing figure from the shipped defaults, checked through routeTask", () => {
    const rules: {
      profile: RoutingProfile;
      classes: TaskClass[];
      hints: string[];
      targets: RoutingTarget[];
    }[] = JSON.parse(read(join(docs, "_data/routing.json")));
    // The figure lists rules in the order routeTask checks them.
    expect(rules.map((rule) => rule.profile)).toEqual([
      "strongest",
      "small",
      "coding",
    ]);
    expect(rules.flatMap((rule) => rule.classes).sort()).toEqual([
      "architecture",
      "bug_fix",
      "feature",
      "learning",
      "question",
      "refactor",
      "security_review",
    ]);
    const route = (input: Partial<RoutingInput>) =>
      routeTask({
        task: "Change the parser",
        taskClass: "feature",
        agents: DEFAULT_ROUTING_AGENTS,
        ...input,
      });
    const implementer = (input: Partial<RoutingInput>) => {
      const { agent, model, effort } = route(input)[1]!;
      return { agent, model, effort };
    };
    // Each hint in the figure is one input on an otherwise ordinary feature.
    const hints: Record<string, Partial<RoutingInput>[]> = {
      "high risk": [{ risk: "high" }],
      "large change": [{ size: "large" }],
      "tiny or small change": [{ size: "tiny" }, { size: "small" }],
      "typo or format fix": [
        { task: "Fix a typo in the help text" },
        { task: "Reformat the parser" },
      ],
      "other code writing": [{}],
    };
    for (const rule of rules) {
      expect(rule.targets).toEqual(DEFAULT_ROUTING_PROFILES[rule.profile]);
      for (const taskClass of rule.classes)
        expect(implementer({ taskClass }), taskClass).toEqual(rule.targets[0]);
      for (const hint of rule.hints) {
        expect(hints[hint], hint).toBeDefined();
        for (const input of hints[hint]!)
          expect(implementer(input), hint).toEqual(rule.targets[0]);
      }
    }
    // The caption: first match wins, and small yields to a medium size or risk.
    expect(implementer({ taskClass: "question", risk: "high" })).toEqual(
      rules[0]!.targets[0],
    );
    expect(implementer({ size: "tiny", risk: "medium" })).toEqual(
      rules[2]!.targets[0],
    );
    // The verify band: medium or high effort, never the implementer's pair.
    for (const taskClass of rules.flatMap((rule) => rule.classes)) {
      const [, author, verifier] = route({ taskClass });
      expect(["medium", "high"]).toContain(verifier!.effort);
      expect(`${verifier!.agent}/${verifier!.model}`).not.toBe(
        `${author!.agent}/${author!.model}`,
      );
    }
  });

  it("keeps the playground's route and context tabs to the shipped defaults", () => {
    const html = read(join(docs, "_includes/playground.html")).replace(
      /\s+/g,
      " ",
    );
    // Route: the roles and agents agenthead route prints for the task.
    const task = html.match(/agenthead route "([^"]+)"/)?.[1];
    expect(task).toBeDefined();
    const shown = [
      ...html.matchAll(/<dt>([^<]+)<\/dt> <dd>([^<]+)<\/dd>/g),
    ].map((match) => `${match[1]}: ${match[2]}`);
    const roles = {
      plan: "Planner",
      implement: "Implementer",
      verify: "Independent reviewer",
    };
    const agents: Record<string, string> = {
      "claude-code": "Claude Code",
      codex: "Codex",
    };
    expect(shown).toEqual(
      routeTask({
        task: task!,
        taskClass: classifyTask(task!).class,
        agents: DEFAULT_ROUTING_AGENTS,
      }).map(({ role, agent }) => `${roles[role]}: ${agents[agent]}`),
    );
    // Context: the packed size is the default budget for the original size.
    const tokens = (label: string) =>
      Number(
        html
          .match(
            new RegExp(`${label} ?</span ?> ?<span[^>]*>([\\d,]+) tokens`),
          )?.[1]
          ?.replaceAll(",", ""),
      );
    const original = tokens("Original context");
    expect(original).toBeGreaterThan(0);
    expect(tokens("Packed context")).toBe(adaptiveBudget(original));
  });
});

describe("launch pages", () => {
  const data = (name: string) => JSON.parse(read(join(docs, "_data", name)));
  const page = (name: string) => read(join(docs, name));

  it("keeps the before/after block to its recorded transcript", () => {
    const yml = read(join(docs, "_data/before_after.yml"));
    const field = (name: string) =>
      yml.match(new RegExp(`^ *${name}: "?([^"\n]+)"?$`, "m"))?.[1];
    const tokens = [...yml.matchAll(/^ {4}tokens: (\d+)$/gm)].map((m) =>
      Number(m[1]),
    );
    const total = Number(field("total_tokens"));
    const used = Number(field("tokens_used"));
    expect(tokens).toHaveLength(Number(field("file_count")));
    expect(tokens.reduce((a, b) => a + b, 0)).toBe(total);
    expect(field("total_display")).toBe(total.toLocaleString("en-US"));
    expect(Number(field("fewer_tokens_percent"))).toBe(
      Math.round((1 - used / total) * 100),
    );
    expect(Number(field("omitted_files"))).toBe(tokens.length - 1);
    // The transcript repeats the numbers and shows the recovery matching.
    expect(yml).toContain(`  ${String(total).padStart(6)} total`);
    expect(yml).toContain(`Used ${used} of ${field("budget")} tokens`);
    const sha = field("sha256")!;
    expect(
      yml.match(new RegExp(`${sha} (?:recovered\\.js|test/test\\.js)`, "g")),
    ).toHaveLength(2);
    expect(yml).toContain("byte-exact");
    // Every claim on the page that restates a benchmark number matches the data.
    const block = read(join(docs, "_includes/before-after.html"));
    expect(block).toContain("−4% to −16%");
    expect(block).toContain("53% more");
  });

  it("quotes verifier text exactly as the committed reports hold it", () => {
    const { cases, notDefects } = data("verifier_catches.json");
    const md = page("verifier-catches.md");
    interface Call {
      role: string;
      verdict: string;
      reviewerVerdict: string;
      finalMessage: string;
    }
    interface Attempt {
      taskId: string;
      configuration: string;
      conductor: { calls: Call[]; status: string; verification: string };
    }
    const reports: Record<string, { attempts: Attempt[] }> = {};
    const verify = (run: string, attempt: number, round: number) => {
      reports[run] ??= JSON.parse(
        read(join(root, `bench-results/${run}/team.json`)),
      );
      const found = reports[run]!.attempts[attempt]!;
      const calls = found.conductor.calls.filter(
        (call) => call.role === "verify",
      );
      return { attempt: found, call: calls[round]! };
    };
    for (const entry of [...cases, ...notDefects]) {
      const { attempt } = verify(entry.run, entry.attempt, 0);
      expect(attempt.taskId, entry.id).toBe(entry.task);
      expect(attempt.configuration, entry.id).toBe(entry.config);
      const parts = [entry.block, entry.outcome, entry.later, entry.last, entry]
        .filter((part) => part?.fragments)
        .map((part) => part);
      for (const part of parts) {
        const { call } = verify(entry.run, entry.attempt, part.round);
        for (const fragment of part.fragments as string[]) {
          expect(call.finalMessage, `${entry.id} r${part.round}`).toContain(
            fragment,
          );
          expect(md, entry.id).toContain(fragment);
        }
        if (part.verdict) expect(call.reviewerVerdict).toBe(part.verdict);
      }
      if (entry.check) {
        const { call } = verify(entry.run, entry.attempt, entry.check.round);
        const checks = (call.finalMessage as string)
          .split("\n")
          .filter((line) => line.startsWith("CHECK: "))
          .map((line) => JSON.parse(line.slice(7)));
        expect(
          checks.some(
            (check) =>
              check.command === entry.check.command &&
              check.output.includes(entry.check.output) &&
              check.exitCode === entry.check.exitCode,
          ),
          entry.id,
        ).toBe(true);
      }
    }
    // Only independent (team) verifiers are counted, and the tally is recomputed.
    for (const [vendor, run] of [
      ["Codex", "2026-12-06-routed"],
      ["Claude", "2026-12-06-routed-claude"],
    ] as const) {
      const { attempts } = JSON.parse(
        read(join(root, `bench-results/${run}/team.json`)),
      );
      let withBlock = 0;
      let verdicts = 0;
      let shipped = 0;
      let ended = 0;
      for (const attempt of attempts) {
        expect(attempt.conductor.verification).toBe("independent");
        const blocks = attempt.conductor.calls.filter(
          (call: { role: string; verdict: string }) =>
            call.role === "verify" && call.verdict === "BLOCK",
        ).length;
        if (!blocks) continue;
        withBlock++;
        verdicts += blocks;
        if (attempt.conductor.status === "ship") shipped++;
        else ended++;
      }
      expect(md.replace(/\s+/g, " ")).toContain(
        `| ${vendor} | ${attempts.length} | ${withBlock} | ${verdicts} | ${shipped} | ${ended} |`,
      );
    }
  });

  it("states the same limits on the home page, in the README and on the loses page", () => {
    const landing = read(join(docs, "_includes/landing.html"));
    const loses = page("where-agenthead-loses.md");
    const readme = read(join(root, "README.md"));
    for (const text of [landing, loses, readme])
      for (const word of ["TypeScript, JavaScript and Python"])
        expect(text.replace(/\s+/g, " ")).toContain(word);
    expect(landing).toContain("where-agenthead-loses.html");
    expect(readme).toContain("docs/where-agenthead-loses.md");
    // Windows: the loses page repeats the install page's statement.
    const noToolchain = "needs no C++ toolchain on any Node version";
    expect(page("install.md").replace(/\s+/g, " ")).toContain(noToolchain);
    expect(loses.replace(/\s+/g, " ")).toContain(noToolchain);
    // The loses page's headline numbers come from the committed README table.
    for (const number of ["+58.9%", "+36.0%", "-44.5%", "-48.4%", "-11.9%"])
      expect(readme + page("benchmarks.md")).toContain(number);
  });

  it("links the new pages from the FAQ and the menus", () => {
    const faq = page("faq.md");
    expect(faq).toContain("where-agenthead-loses.md");
    expect(faq).toContain("comparison.md");
    const menus = read(join(docs, "_data/menus.yml"));
    for (const url of [
      "/verifier-catches.html",
      "/where-agenthead-loses.html",
      "/comparison.html",
    ])
      expect(menus).toContain(`url: ${url}`);
  });
});
