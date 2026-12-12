import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { expect, it } from "vitest";
import { recordToolCall } from "@agenthead/core";
import { stats } from "./commands.js";

it("summarizes only the selected local MCP run", async () => {
  const project = mkdtempSync(join(tmpdir(), "tool-stats-"));
  let stdout = "";
  try {
    for (const [run_id, tool, tokens_returned, error] of [
      ["one", "pack", 100, false],
      ["one", "recover", 200, false],
      ["one", "recover", 50, true],
      ["two", "pack", 999, false],
    ] as const)
      recordToolCall(project, {
        run_id,
        tool,
        tokens_returned,
        error,
        page: "first",
        latency_ms: 1,
      });
    await stats(["tools", "--run", "one", "--json"], {
      cwd: project,
      stdin: Readable.from([]),
      stdout: {
        write: (text) => {
          stdout += text;
        },
      },
      stderr: { write: () => {} },
    });
    expect(JSON.parse(stdout)).toMatchObject({
      run_id: "one",
      tools: {
        pack: { calls: 1, tokens_returned: 100 },
        recover: {
          calls: 2,
          errors: 1,
          tokens_returned: 250,
          tokens_per_call: 125,
        },
      },
    });
  } finally {
    rmSync(project, { recursive: true, force: true, maxRetries: 10 });
  }
});
