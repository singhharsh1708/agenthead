// stub until #91/#92 lands
export type AgentName = string;

export interface AgentRunRequest {
  prompt: string;
  cwd: string;
  model: string;
  effort?: string;
  timeoutMs?: number;
  env?: Record<string, string>;
}

export interface AgentRunResult {
  exitCode: number;
  usage?: { inputTokens: number; outputTokens: number };
  changedFiles: string[];
  stdoutTail: string;
  stderrTail: string;
}

export interface AgentAdapter {
  name: AgentName;
  available(): Promise<boolean>;
  run(r: AgentRunRequest): Promise<AgentRunResult>;
}
