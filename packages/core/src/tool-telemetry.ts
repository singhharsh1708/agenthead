import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
} from "node:fs";
import { dirname } from "node:path";
import { WorkspaceBoundary } from "./workspace-boundary.js";

export interface ToolCall {
  run_id: string;
  tool: "pack" | "recover";
  /** Incoming continuation, or "first". No task text or evidence is logged. */
  page: string;
  tokens_returned: number;
  latency_ms: number;
  error: boolean;
}

const MAX_TELEMETRY_BYTES = 5 * 1024 * 1024;

/** Best effort: observability must never change the outcome of a tool call. */
export function recordToolCall(project: string, call: ToolCall): void {
  try {
    const boundary = new WorkspaceBoundary(project);
    const path = boundary.resolveStorage(".agenthead/telemetry.jsonl");
    const previous = boundary.resolveStorage(".agenthead/telemetry.jsonl.1");
    const line = JSON.stringify(call) + "\n";
    if (Buffer.byteLength(line) > MAX_TELEMETRY_BYTES) return;
    mkdirSync(dirname(path), { recursive: true });
    let size = 0;
    try {
      size = statSync(path).size;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    if (size + Buffer.byteLength(line) > MAX_TELEMETRY_BYTES)
      renameSync(path, previous);
    appendFileSync(path, line, { mode: 0o600 });
  } catch {
    // Read-only storage, rotation races or full disks cannot break evidence tools.
  }
}

export function readToolCalls(project: string, runId?: string): ToolCall[] {
  const boundary = new WorkspaceBoundary(project);
  const raw = [".agenthead/telemetry.jsonl.1", ".agenthead/telemetry.jsonl"]
    .map((file) => {
      try {
        return readFileSync(boundary.resolveStorage(file), "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
        throw error;
      }
    })
    .join("\n");
  return raw.split("\n").flatMap((line) => {
    try {
      const call = JSON.parse(line) as ToolCall;
      if (
        typeof call.run_id !== "string" ||
        !["pack", "recover"].includes(call.tool) ||
        typeof call.page !== "string" ||
        !Number.isSafeInteger(call.tokens_returned) ||
        call.tokens_returned < 0 ||
        !Number.isFinite(call.latency_ms) ||
        call.latency_ms < 0 ||
        typeof call.error !== "boolean"
      )
        return [];
      return runId === undefined || call.run_id === runId ? [call] : [];
    } catch {
      // An interrupted final append must not hide completed calls.
      return [];
    }
  });
}

export function summarizeToolCalls(calls: readonly ToolCall[]) {
  return Object.fromEntries(
    (["pack", "recover"] as const).map((tool) => {
      const rows = calls.filter((call) => call.tool === tool);
      const tokens = rows.reduce((sum, call) => sum + call.tokens_returned, 0);
      return [
        tool,
        {
          calls: rows.length,
          errors: rows.filter((call) => call.error).length,
          tokens_returned: tokens,
          tokens_per_call: rows.length ? tokens / rows.length : 0,
          latency_ms: rows.reduce((sum, call) => sum + call.latency_ms, 0),
        },
      ];
    }),
  );
}
