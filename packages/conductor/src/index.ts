export const packageName = "@atelyohq/cortex-conductor";
export {
  runTask,
  DEFAULT_BUDGET_TOKENS,
  DEFAULT_MAX_ROUNDS,
  DEFAULT_TIMEOUT_MS,
} from "./run.js";
export type {
  RunOptions,
  RunDependencies,
  RunSummary,
  RunAttempt,
} from "./run.js";
export type {
  AgentName,
  AgentAdapter,
  AgentRunRequest,
  AgentRunResult,
} from "./agents.js";
