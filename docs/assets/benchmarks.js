// Jekyll's source is docs/, so read sibling reports from the published commit.
// These exports also let the offline docs test exercise discovery and rendering.
const escape = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (character) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[character],
  );

const money = (value) =>
  Number.isFinite(value) ? `$${value.toFixed(4)}` : "n/a";
const change = (baseline, agenthead) => {
  if (
    !Number.isFinite(baseline) ||
    !Number.isFinite(agenthead) ||
    baseline === 0
  )
    return "n/a";
  const percent = (agenthead / baseline - 1) * 100;
  return `${percent > 0 ? "+" : ""}${percent.toFixed(1)}%`;
};
const success = (side) => `${side.successes}/${side.attempts}`;
const table = (headings, rows) =>
  `<div class="table-wrapper"><table><thead><tr>${headings
    .map((heading) => `<th scope="col">${escape(heading)}</th>`)
    .join("")}</tr></thead><tbody>${rows
    .map(
      (row) =>
        `<tr>${row.map((cell) => `<td>${escape(cell)}</td>`).join("")}</tr>`,
    )
    .join("")}</tbody></table></div>`;

async function json(url, request) {
  const response = await request(url);
  if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status}`);
  return response.json();
}

// Reports saved before the rename to AgentHead name the treatment arm "cortex";
// read that as "agenthead" so the saved files can stay as they were written.
const renameArm = (object) => {
  if (object && typeof object === "object" && "cortex" in object) {
    object.agenthead = object.cortex;
    delete object.cortex;
  }
};
function normalize(report) {
  for (const part of [report?.team, report?.single, report]) {
    renameArm(part?.summary);
    if (Array.isArray(part?.tasks)) part.tasks.forEach(renameArm);
  }
  return report;
}

const isReport = (report) =>
  typeof report?.config?.model === "string" &&
  report.summary?.baseline &&
  report.summary?.agenthead &&
  Array.isArray(report.tasks);
const isComparison = (report) => report?.kind === "routed-team-vs-single";

export async function loadReports(
  repository,
  revision,
  request = globalThis.fetch,
) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository) || !/^[\w.-]+$/.test(revision))
    throw new Error("Invalid repository or revision");
  const tree = await json(
    `https://api.github.com/repos/${repository}/git/trees/${revision}?recursive=1`,
    request,
  );
  if (tree.truncated)
    throw new Error("GitHub's report inventory was truncated");
  const files = new Set(
    tree.tree
      .filter((entry) => entry.type === "blob")
      .map((entry) => entry.path),
  );
  const paths = [...files]
    .filter((path) =>
      /^bench-results\/\d{4}-\d{2}-\d{2}(?:-[\w-]+)?\/.+\.json$/.test(path),
    )
    .sort();
  if (paths.length === 0) throw new Error("No committed reports found");
  return Promise.all(
    paths.map(async (path) => {
      const encoded = path.split("/").map(encodeURIComponent).join("/");
      const url = `https://raw.githubusercontent.com/${repository}/${revision}/${encoded}`;
      const report = normalize(await json(url, request));
      if (
        !(isComparison(report)
          ? isReport(report.team) &&
            isReport(report.single) &&
            report.team.config.agent === "team" &&
            report.single.config.agent === "single"
          : isReport(report))
      )
        throw new Error(`Invalid benchmark report: ${path}`);
      const markdown = path.replace(/\.json$/, ".md");
      return {
        path,
        url,
        markdownUrl: files.has(markdown) ? url.replace(/\.json$/, ".md") : null,
        report,
      };
    }),
  );
}

export function renderReports(runs) {
  const comparisons = runs.filter(({ report }) => isComparison(report));
  runs = runs.filter(({ report }) => !isComparison(report));
  const modelLabel = (config) =>
    config.agent === "team"
      ? `Routed team (${config.model})`
      : config.agent === "single"
        ? `Single, self-verification (${config.model})`
        : config.model;
  const models = [
    ...new Set(runs.map(({ report }) => modelLabel(report.config))),
  ].sort();
  const ordinary = models
    .map((model) => {
      const matching = runs.filter(
        ({ report }) => modelLabel(report.config) === model,
      );
      const summary = table(
        [
          "Run / context budget / repeats",
          "Cache / loop settings",
          "Success baseline",
          "Success AgentHead",
          "Baseline USD/success",
          "AgentHead USD/success",
          "Cost change",
          "Total USD",
        ],
        matching.map(({ path, report: { config, summary, costBasis } }) => {
          const { baseline, agenthead } = summary;
          const basis = costBasis === "estimated" ? " (estimated USD)" : "";
          return [
            `${path.slice("bench-results/".length)} / ${config.contextBudget} / ${config.repeats}${basis}`,
            `${config.coldCache === true ? "cold task cache" : config.coldCache === false ? "warm repeats" : "legacy cache defaults"}; stop-on-pass=${config.stopOnPass ?? false}; edit-tool=${config.editTool ?? false}; prefix-cache=${config.prefixCache ?? false}`,
            success(baseline),
            success(agenthead),
            money(baseline.costPerSuccess),
            money(agenthead.costPerSuccess),
            change(baseline.costPerSuccess, agenthead.costPerSuccess),
            money(baseline.totalCost + agenthead.totalCost),
          ];
        }),
      );
      const details = matching
        .map(({ path, url, markdownUrl, report }) => {
          const { baseline, agenthead } = report.summary;
          const metrics = table(
            ["Metric", "Baseline", "AgentHead", "Change"],
            [
              ["Input tokens", baseline.inputTokens, agenthead.inputTokens],
              ["Output tokens", baseline.outputTokens, agenthead.outputTokens],
              [
                "Cache-read tokens",
                baseline.cachedTokens,
                agenthead.cachedTokens,
              ],
              [
                "Cache-write tokens",
                baseline.cacheWriteTokens,
                agenthead.cacheWriteTokens,
              ],
              ["Wall time (ms)", baseline.wallTimeMs, agenthead.wallTimeMs],
              ["Recoveries", baseline.recoveries, agenthead.recoveries],
              [
                "Noop attempts",
                baseline.noopAttempts ?? 0,
                agenthead.noopAttempts ?? 0,
              ],
              [
                "Unreported cost (USD)",
                baseline.unreportedCost ?? 0,
                agenthead.unreportedCost ?? 0,
              ],
            ].map(([name, before, after]) => [
              name,
              before,
              after,
              change(before, after),
            ]),
          );
          const tasks = table(
            [
              "Task",
              "Group",
              "Success baseline",
              "Success AgentHead",
              "Baseline USD/success",
              "AgentHead USD/success",
              "Cost change",
              "AgentHead recoveries",
            ],
            report.tasks.map(({ taskId, group, baseline, agenthead }) => [
              taskId,
              group,
              success(baseline),
              success(agenthead),
              money(baseline.costPerSuccess),
              money(agenthead.costPerSuccess),
              change(baseline.costPerSuccess, agenthead.costPerSuccess),
              agenthead.recoveries,
            ]),
          );
          const stopped = report.stopped
            ? `<p><strong>Stopped early:</strong> ${escape(report.stopped.reason)} (planned attempts: ${escape(report.stopped.plannedAttempts)})</p>`
            : "";
          const estimated =
            report.costBasis === "estimated" ? " (estimated USD)" : "";
          return `<details><summary>${escape(path)} — per-task results and metrics${estimated}</summary>
            <p><a href="${escape(url)}">Raw JSON</a>${markdownUrl ? ` / <a href="${escape(markdownUrl)}">Markdown report</a>` : ""}</p>
            ${stopped}${metrics}${tasks}</details>`;
        })
        .join("");
      return `<section><h3>${escape(model)}</h3>${summary}${details}</section>`;
    })
    .join("");
  return ordinary + comparisons.map(renderRoutedComparison).join("");
}

function renderRoutedComparison({ path, url, markdownUrl, report }) {
  const headings = [
    "Success / attempts",
    "Success rate",
    "Estimated USD/success",
    "Wall time (ms)",
    "Mean wall time (ms)",
    "Rounds",
    "Fix rounds",
  ];
  const values = (metrics) => [
    success(metrics),
    `${(metrics.successRate * 100).toFixed(1)}%`,
    money(metrics.costPerSuccess),
    metrics.wallTimeMs,
    metrics.attempts
      ? (metrics.wallTimeMs / metrics.attempts).toFixed(1)
      : "n/a",
    metrics.rounds ?? 0,
    metrics.fixRounds ?? 0,
  ];
  const rows = [];
  for (const context of ["baseline", "agenthead"]) {
    rows.push([
      "Overall",
      context,
      ...values(report.team.summary[context]),
      ...values(report.single.summary[context]),
    ]);
    for (const task of report.team.tasks) {
      const single = report.single.tasks.find(
        (entry) => entry.taskId === task.taskId && entry.group === task.group,
      );
      if (single)
        rows.push([
          `${task.group}/${task.taskId}`,
          context,
          ...values(task[context]),
          ...values(single[context]),
        ]);
    }
  }
  const routes = ["team", "single"]
    .map(
      (side) =>
        `<p>${escape(side)}: ${escape(
          ["plan", "implement", "verify"]
            .map((role) => {
              const target = report[side].config.routing?.[role];
              return `${role}=${target?.agent}/${target?.model}/${target?.effort}`;
            })
            .join(", "),
        )}</p>`,
    )
    .join("");
  const stops = ["team", "single"]
    .map((side) =>
      report[side].stopped
        ? `<p><strong>Stopped early (${side}):</strong> ${escape(report[side].stopped.reason)} (planned attempts: ${escape(report[side].stopped.plannedAttempts)})</p>`
        : "",
    )
    .join("");
  return `<section><h3>Routed team vs single model</h3><p>${escape(path)} / estimated USD</p>
    <p><a href="${escape(url)}">Raw JSON</a>${markdownUrl ? ` / <a href="${escape(markdownUrl)}">Markdown report</a>` : ""}</p>
    <p>Single uses self-verification by the same model in a separate fresh call. Team uses an independent agent/model. Hidden isolated checks decide success. Cost includes failed attempts; subscription costs are estimated API equivalents. Missing token usage is estimated from visible text and may undercount tool traffic.</p>
    ${routes}${stops}${table(["Scope", "Context", ...headings.map((heading) => `Team ${heading}`), ...headings.map((heading) => `Single ${heading}`)], rows)}</section>`;
}

export async function mountBenchmarks(document, request = globalThis.fetch) {
  const results = document.querySelector("#benchmark-results");
  const status = document.querySelector("#benchmark-status");
  if (!results || !status) return;
  try {
    const { repository, revision } = results.dataset;
    const runs = await loadReports(repository, revision, request);
    results.innerHTML = renderReports(runs);
    status.textContent = `Loaded ${runs.length} committed reports at ${revision}. Within ordinary reports, changes compare AgentHead with baseline; negative means less. Routed comparisons keep team and single side by side within each context configuration. See the cold-cache intervals and historical caching caveats on this page.`;
  } catch {
    status.textContent =
      "Could not load committed reports from GitHub (unavailable or rate-limited). Showing the historical 2026-12-05 snapshot; follow the raw-results links for newer runs.";
  }
}

if (globalThis.document) void mountBenchmarks(globalThis.document);
