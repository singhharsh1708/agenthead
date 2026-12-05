import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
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
      for (const task of run.report.tasks) expect(html).toContain(task.taskId);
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
    expect(html.match(/<section>/g)).toHaveLength(
      new Set(runs.map((run) => run.report.config.model)).size,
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
