import {
  appendFileSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  readToolCalls,
  recordToolCall,
  summarizeToolCalls,
} from "./tool-telemetry.js";

it("reads local completed calls, tolerates an interrupted append and filters runs", () => {
  const project = mkdtempSync(join(tmpdir(), "tool-telemetry-"));
  try {
    expect(readToolCalls(project)).toEqual([]);
    recordToolCall(project, {
      run_id: "one",
      tool: "pack",
      page: "first",
      tokens_returned: 123,
      latency_ms: 2,
      error: false,
    });
    recordToolCall(project, {
      run_id: "two",
      tool: "recover",
      page: "first",
      tokens_returned: 12,
      latency_ms: 1,
      error: true,
    });
    appendFileSync(
      join(project, ".agenthead/telemetry.jsonl"),
      '{"tool":"pack"}\n{"run_id":',
    );
    const calls = readToolCalls(project, "one");
    expect(calls).toHaveLength(1);
    expect(summarizeToolCalls(calls)).toMatchObject({
      pack: { calls: 1, errors: 0, tokens_returned: 123, tokens_per_call: 123 },
      recover: { calls: 0, tokens_per_call: 0 },
    });
  } finally {
    rmSync(project, { recursive: true, force: true, maxRetries: 10 });
  }
});

it("rotates at 5 MiB, keeps one previous file and reads both", () => {
  const project = mkdtempSync(join(tmpdir(), "tool-telemetry-"));
  const call = {
    run_id: "rotation",
    tool: "pack" as const,
    page: "first",
    tokens_returned: 1,
    latency_ms: 0,
    error: false,
  };
  try {
    recordToolCall(project, call);
    const path = join(project, ".agenthead/telemetry.jsonl");
    // Fill with harmless incomplete records; no need for thousands of calls.
    appendFileSync(path, " ".repeat(5 * 1024 * 1024 - statSync(path).size));
    recordToolCall(project, call);
    expect(statSync(path).size).toBeLessThan(1024);
    expect(statSync(path + ".1").size).toBe(5 * 1024 * 1024);
    expect(readToolCalls(project, "rotation")).toHaveLength(2);
    appendFileSync(path, " ".repeat(5 * 1024 * 1024 - statSync(path).size));
    recordToolCall(project, { ...call, run_id: "latest" });
    expect(readToolCalls(project, "rotation")).toHaveLength(1);
    expect(readToolCalls(project, "latest")).toHaveLength(1);
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});

it("ignores storage write failures", () => {
  const project = mkdtempSync(join(tmpdir(), "tool-telemetry-"));
  try {
    // A file blocks directory creation consistently, including privileged hosts.
    writeFileSync(join(project, ".agenthead"), "read only");
    expect(() =>
      recordToolCall(project, {
        run_id: "one",
        tool: "recover",
        page: "first",
        tokens_returned: 0,
        latency_ms: 0,
        error: false,
      }),
    ).not.toThrow();
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});
