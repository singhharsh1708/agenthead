import {
  classifyTask,
  DEFAULT_ROUTING_AGENTS,
  loadRoutingConfig,
  routeTask,
  type ChangeRisk,
  type ChangeSize,
} from "@singhharsh1708/cortex-core";
import { emit, parse, UsageError, type Context } from "./context.js";

export async function route(args: string[], ctx: Context): Promise<void> {
  const { values, positionals } = parse(args, {
    size: { type: "string" },
    risk: { type: "string" },
  });
  const [task] = positionals;
  if (positionals.length !== 1 || !task?.trim()) {
    throw new UsageError(
      'cortex route takes exactly one nonblank task: cortex route "<task>"',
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
      ? "project overrides (.cortex/routing.json)"
      : "defaults";
  const lines = [
    `Task class: ${classification.class} (confidence ${classification.confidence}); ${source}.`,
    ...classification.reasons.map((reason) => `  ${reason}`),
  ];
  for (const { role, agent, model, effort, reason, fallbacks } of plan) {
    lines.push(`${role}: ${agent} / ${model} / ${effort}`, `  ${reason}`);
    if (fallbacks.length === 0) lines.push("  No further eligible fallback.");
    for (const fallback of fallbacks) {
      lines.push(
        `  fallback: ${fallback.agent} / ${fallback.model} / ${fallback.effort}`,
        `    ${fallback.reason}`,
      );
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
    },
    lines.join("\n"),
  );
}
