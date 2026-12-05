export const packageName = "@atelyohq/cortex-conductor";
export { runParallel } from "./parallel.js";
export type {
  ParallelPart,
  ParallelOptions,
  ParallelPartResult,
  ParallelReport,
} from "./parallel.js";
export type {
  AgentName,
  AgentAdapter,
  AgentRunRequest,
  AgentRunResult,
} from "./agents.js";
export { createCommandAgent } from "./command-agent.js";
export { validateOwnership } from "./ownership.js";
