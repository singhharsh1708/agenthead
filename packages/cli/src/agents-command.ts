import { discoverAgents } from "@singhharsh1708/cortex-conductor";
import { emit, parse, UsageError, type Context } from "./context.js";

export async function agents(args: string[], ctx: Context): Promise<void> {
  const { values, positionals } = parse(args, {});
  if (positionals.length)
    throw new UsageError("cortex agents takes no arguments");
  const result = await discoverAgents({ cwd: ctx.cwd });
  emit(
    ctx,
    values.json,
    result,
    result
      .map(
        (agent) =>
          `${agent.id}: ${agent.status}${agent.binary ? ` (${agent.binary})` : ""}`,
      )
      .join("\n"),
  );
}
