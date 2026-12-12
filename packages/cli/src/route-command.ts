import {
  routeLearn,
  readLearning,
  learningTable,
} from "./route-learn-command.js";
import {
  classifyTask,
  DEFAULT_ROUTING_AGENTS,
  loadRoutingConfig,
  routeTask,
  type ChangeRisk,
  type ChangeSize,
} from "@agenthead/core";
import { emit, parse, UsageError, type Context } from "./context.js";

export async function route(args: string[], ctx: Context): Promise<void> {
  if (args[0] === "learn") return routeLearn(args.slice(1), ctx);
  const explain = args[0] === "explain";
  const { values, positionals } = parse(explain ? args.slice(1) : args, {
    size: { type: "string" },
    risk: { type: "string" },
  });
  const [task] = positionals;
  if (positionals.length !== 1 || !task?.trim()) {
    throw new UsageError(
      'agenthead route takes exactly one nonblank task: agenthead route "<task>"',
    );
  }
  if (
    values.size !== undefined &&
    !["tiny", "small", "medium", "large"].includes(values.size)
  ) {
    throw new UsageError("--size must be tiny, small, medium or large");
  }
  if (
    values.risk !== undefined &&
    !["low", "medium", "high"].includes(values.risk)
  ) {
    throw new UsageError("--risk must be low, medium or high");
  }
  const config = loadRoutingConfig(ctx.cwd);
  const classification = classifyTask(task);
  const plan = routeTask(
    {
      task,
      taskClass: classification.class,
      size: values.size as ChangeSize | undefined,
      risk: values.risk as ChangeRisk | undefined,
      agents: config.agents ?? DEFAULT_ROUTING_AGENTS,
    },
    config,
  );
  const source =
    Object.keys(config).length > 0
      ? "project overrides (.agenthead/routing.json)"
      : "defaults";
  const lines = [
    `Task class: ${classification.class} (confidence ${classification.confidence}); ${source}.`,
    ...classification.reasons.map((reason) => `  ${reason}`),
  ];
  const tag = (choice: { provider?: string; baseUrl?: string }) =>
    choice.provider
      ? ` [local: ${choice.provider}${choice.baseUrl ? ` at ${choice.baseUrl}` : ""}, $0]`
      : "";
  for (const {
    role,
    agent,
    model,
    effort,
    reason,
    fallbacks,
    ...rest
  } of plan) {
    lines.push(
      `${role}: ${agent} / ${model} / ${effort}${tag(rest)}`,
      `  ${reason}`,
    );
    if (fallbacks.length === 0) lines.push("  No further eligible fallback.");
    for (const fallback of fallbacks) {
      lines.push(
        `  fallback: ${fallback.agent} / ${fallback.model} / ${fallback.effort}${tag(fallback)}`,
        `    ${fallback.reason}`,
      );
    }
  }
  const localModels = [
    ...new Map(
      plan
        .flatMap((step) => [step, ...step.fallbacks])
        .filter((choice) => choice.provider)
        .map((choice) => [
          `${choice.provider}/${choice.baseUrl ?? ""}/${choice.model}`,
          {
            provider: choice.provider!,
            baseUrl: choice.baseUrl ?? null,
            model: choice.model,
          },
        ]),
    ).values(),
  ];
  if (localModels.length)
    lines.push(
      `Local models in this plan: ${localModels.map((m) => `${m.provider}/${m.model}`).join(", ")}. They run on this machine at no API cost; a local call that fails, times out or changes no files falls back to the next choice above. Check readiness with: ${localModels.map((m) => `agenthead local check ${m.model}${m.provider === "ollama" ? "" : ` --provider ${m.provider}`}`).join("; ")}`,
    );
  const learning = explain ? readLearning(ctx.cwd, config) : undefined;
  if (explain) {
    if (!learning)
      lines.push(
        "No learned evidence; choices use the policy and project preferences above.",
      );
    else {
      lines.push(
        learning.current
          ? "Learned evidence matches the current routing configuration."
          : "Historical evidence: routing.json has changed since learning; these data may no longer drive choices.",
      );
      const data = {
        ...learning,
        rows: learning.rows.filter(
          (row) => row.taskClass === classification.class,
        ),
      };
      lines.push(
        `Tolerance: ${learning.tolerance}; minimum samples: ${learning.minSamples}.`,
        learningTable(data),
      );
      lines.push(
        ...[...new Set(data.rows.flatMap((row) => row.sources))].map(
          (source) => `Report: ${source}`,
        ),
      );
      lines.push(...learning.warnings);
    }
  }
  emit(
    ctx,
    values.json,
    {
      taskClass: classification.class,
      confidence: classification.confidence,
      classificationReasons: classification.reasons,
      size: values.size ?? null,
      risk: values.risk ?? null,
      source,
      plan,
      ...(localModels.length ? { localModels } : {}),
      ...(explain ? { learning: learning ?? null } : {}),
    },
    lines.join("\n"),
  );
}
