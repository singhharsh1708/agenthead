import { expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { type EvidenceRecord } from "@agenthead/core";
import { comparePlanRepacking, formatRepackReport } from "./repack.js";

function source(path: string, content: string): EvidenceRecord {
  return {
    id: path,
    kind: "source",
    content,
    content_hash: createHash("sha256").update(content).digest("hex"),
    blob_hash: null,
    source: { type: "file", path, start_line: 1, end_line: 1 },
    extracted_at: "2026-01-01T00:00:00Z",
    stale: false,
    provenance: "observed",
    produced_by: "test",
    task_id: "test",
  };
}

it("compares paired recall, checked success, resolve rate and billed tokens on the same repeats", async () => {
  const candidates = [
    source("alpha.ts", "alpha".repeat(8)),
    source("beta.ts", "function betaSymbol() { return 1; }".padEnd(40)),
  ];
  const options = {
    task: "alpha",
    candidates,
    budget: 40,
    tokenCounter: { count: (text: string) => text.length },
    graphSignals: {
      resolveTaskFiles: (query: string) =>
        query === "betaSymbol" ? ["beta.ts"] : [],
      distance: () => undefined,
      impacted: () => [],
    },
  };
  const evaluate = vi.fn(
    async ({ pack }: { pack: { items: { id: string; mode: string }[] } }) => ({
      success: pack.items.some(
        (item) => item.id === "beta.ts" && item.mode === "full",
      ),
      billedTokens: 123,
    }),
  );
  const rows = await comparePlanRepacking(
    [1, 2, 3].map((repeat) => ({
      id: "task",
      repeat,
      plan: "Edit betaSymbol() and `missingSymbol`",
      options,
      gold: {
        files: ["beta.ts"],
        functions: [{ file: "beta.ts", name: "betaSymbol" }],
      },
    })),
    evaluate,
  );
  expect(rows).toHaveLength(6);
  expect(evaluate).toHaveBeenCalledTimes(6);
  expect(
    rows
      .filter((row) => row.arm === "one-shot")
      .every(
        (row) =>
          row.recall.files === 0 && row.recall.functions === 0 && !row.success,
      ),
  ).toBe(true);
  expect(
    rows
      .filter((row) => row.arm === "two-stage")
      .every(
        (row) =>
          row.recall.files === 1 &&
          row.recall.functions === 1 &&
          row.success &&
          row.resolveRate === 0.5 &&
          row.recall.budget === 40,
      ),
  ).toBe(true);
  expect(evaluate.mock.calls[0]![0]).not.toHaveProperty("gold");
  expect(formatRepackReport(rows)).toContain(
    "two-stage  3  100.0%  100.0%  100.0%  50.0%  369",
  );
  expect(formatRepackReport(rows)).toContain(
    "one-shot  3  0.0%  0.0%  0.0%  n/a  369",
  );
});

it("rejects invalid billed token values", async () => {
  await expect(
    comparePlanRepacking(
      [
        {
          id: "task",
          repeat: 1,
          plan: "",
          options: { task: "task", candidates: [], budget: 1 },
          gold: { files: [] },
        },
      ],
      async () => ({ success: true, billedTokens: -1 }),
    ),
  ).rejects.toThrow("billedTokens");
});
