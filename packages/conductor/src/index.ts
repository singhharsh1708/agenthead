export {
  ClaudeAgentAdapter,
  CodexAgentAdapter,
  CursorAgentAdapter,
  CommandAgentAdapter,
  DEFAULT_TIMEOUT_MS,
  type AgentAdapter,
  type AdapterOptions,
  type CommandAdapterOptions,
  type RunOptions,
  type RunResult,
} from "./adapters.js";
export {
  agentRegistry,
  discoverAgents,
  findBinary,
  type AgentStatus,
  type DiscoveryOptions,
} from "./discovery.js";
export {
  renderPack,
  sentPack,
  renderTaskPrompt,
  type AgentContext,
} from "./agent-context.js";
export {
  activeAgents,
  killActiveAgents,
  killProcessGroup,
  startAgentProcess,
  executable,
} from "./processes.js";
export { copyCodexAuth, credentials, preserveAuth } from "./codex-auth.js";
export {
  object,
  parseCodexUsage,
  parseClaudeUsage,
  type TokenUsage,
} from "./usage.js";
export { scrubOutputTail } from "./output.js";

export const packageName = "@atelyohq/cortex-conductor";
export { runParallel } from "./parallel.js";
export type {
  ParallelPart,
  ParallelOptions,
  ParallelPartResult,
  ParallelReport,
} from "./parallel.js";
export { validateOwnership } from "./ownership.js";
