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
const change = (baseline, cortex) => {
  if (!Number.isFinite(baseline) || !Number.isFinite(cortex) || baseline === 0)
    return "n/a";
  const percent = (cortex / baseline - 1) * 100;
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
      const report = await json(url, request);
      if (
        typeof report.config?.model !== "string" ||
        !report.summary?.baseline ||
        !report.summary?.cortex ||
        !Array.isArray(report.tasks)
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
  const models = [
    ...new Set(runs.map(({ report }) => report.config.model)),
  ].sort();
  return models
    .map((model) => {
      const matching = runs.filter(
        ({ report }) => report.config.model === model,
      );
      const summary = table(
        [
          "Run / context budget / repeats",
          "Cache / loop settings",
          "Success baseline",
          "Success Cortex",
          "Baseline USD/success",
          "Cortex USD/success",
          "Cost change",
          "Total USD",
        ],
        matching.map(({ path, report: { config, summary, costBasis } }) => {
          const { baseline, cortex } = summary;
          const basis = costBasis === "estimated" ? " (estimated USD)" : "";
          return [
            `${path.slice("bench-results/".length)} / ${config.contextBudget} / ${config.repeats}${basis}`,
            `${config.coldCache === true ? "cold task cache" : config.coldCache === false ? "warm repeats" : "legacy cache defaults"}; stop-on-pass=${config.stopOnPass ?? false}; edit-tool=${config.editTool ?? false}; prefix-cache=${config.prefixCache ?? false}`,
            success(baseline),
            success(cortex),
            money(baseline.costPerSuccess),
            money(cortex.costPerSuccess),
            change(baseline.costPerSuccess, cortex.costPerSuccess),
            money(baseline.totalCost + cortex.totalCost),
          ];
        }),
      );
      const details = matching
        .map(({ path, url, markdownUrl, report }) => {
          const { baseline, cortex } = report.summary;
          const metrics = table(
            ["Metric", "Baseline", "Cortex", "Change"],
            [
              ["Input tokens", baseline.inputTokens, cortex.inputTokens],
              ["Output tokens", baseline.outputTokens, cortex.outputTokens],
              ["Cache-read tokens", baseline.cachedTokens, cortex.cachedTokens],
              [
                "Cache-write tokens",
                baseline.cacheWriteTokens,
                cortex.cacheWriteTokens,
              ],
              ["Wall time (ms)", baseline.wallTimeMs, cortex.wallTimeMs],
              ["Recoveries", baseline.recoveries, cortex.recoveries],
              [
                "Noop attempts",
                baseline.noopAttempts ?? 0,
                cortex.noopAttempts ?? 0,
              ],
              [
                "Unreported cost (USD)",
                baseline.unreportedCost ?? 0,
                cortex.unreportedCost ?? 0,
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
              "Success Cortex",
              "Baseline USD/success",
              "Cortex USD/success",
              "Cost change",
              "Cortex recoveries",
            ],
            report.tasks.map(({ taskId, group, baseline, cortex }) => [
              taskId,
              group,
              success(baseline),
              success(cortex),
              money(baseline.costPerSuccess),
              money(cortex.costPerSuccess),
              change(baseline.costPerSuccess, cortex.costPerSuccess),
              cortex.recoveries,
            ]),
          );
          const stopped = report.stopped
            ? `<p><strong>Stopped early:</strong> ${escape(report.stopped.reason)} (planned attempts: ${escape(report.stopped.plannedAttempts)})</p>`
            : "";
          const estimated =
            report.costBasis === "estimated" ? " (estimated USD)" : "";
          return `<details><summary>${escape(path)} — per-task results and metrics${estimated}</summary>
            <p><a href="${escape(url)}">Raw JSON</a>${markdownUrl ? ` · <a href="${escape(markdownUrl)}">Markdown report</a>` : ""}</p>
            ${stopped}${metrics}${tasks}</details>`;
        })
        .join("");
      return `<section><h3>${escape(model)}</h3>${summary}${details}</section>`;
    })
    .join("");
}

export async function mountBenchmarks(document, request = globalThis.fetch) {
  const results = document.querySelector("#benchmark-results");
  const status = document.querySelector("#benchmark-status");
  if (!results || !status) return;
  try {
    const { repository, revision } = results.dataset;
    const runs = await loadReports(repository, revision, request);
    results.innerHTML = renderReports(runs);
    status.textContent = `Loaded ${runs.length} committed reports at ${revision}. Changes compare Cortex with baseline; negative means less. See the cold-cache intervals and historical caching caveats on this page.`;
  } catch {
    status.textContent =
      "Could not load committed reports from GitHub (unavailable or rate-limited). Showing the historical 2026-12-05 snapshot; follow the raw-results links for newer runs.";
  }
}

if (globalThis.document) void mountBenchmarks(globalThis.document);
