import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EvidenceStore } from "@agenthead/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { packEvidence, planEvidence } from "./pack-adapter.js";

let root: string;
let store: EvidenceStore;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "plan-evidence-"));
  store = new EvidenceStore(root);
});
afterEach(() => {
  store.close();
  rmSync(root, { recursive: true, force: true });
});
function note(id: string, content: string, kind: "doc" | "error" = "doc") {
  return store.put({
    id,
    content,
    kind,
    source: { type: "command", command: "notes", exit_code: 0 },
    provenance: "observed",
    produced_by: "test",
    task_id: "test",
  });
}

it("does not retrieve and pin an unrelated error through common plan prose", () => {
  note(
    "unrelated",
    "Read the local function and update the score then run checks",
    "error",
  );
  const records = planEvidence(
    store,
    "zebra",
    "Read the local function. Update the score. Run checks.",
  );
  expect(records).toEqual([]);
  expect(
    packEvidence(
      store,
      records,
      "zebra",
      2000,
      undefined,
      false,
      "ranked",
      undefined,
      "Read the local function. Update the score. Run checks.",
    ).pinnedOverflow,
  ).toBe(0);
});

it("retrieves and pins an exact backticked evidence ID absent from FTS", () => {
  note("context-note", "specific guidance");
  expect(store.searchTask("context-note")).toEqual([]);
  const plan = "Use `context-note`";
  const records = planEvidence(store, "zebra", plan);
  expect(records.map((r) => r.id)).toEqual(["context-note"]);
  const pack = packEvidence(
    store,
    records,
    "zebra",
    2000,
    undefined,
    false,
    "ranked",
    undefined,
    plan,
  );
  expect(pack.positions).toContainEqual(
    expect.objectContaining({ id: "context-note", role: "pinned" }),
  );
});

it("bounds per-query results and the total pool", () => {
  for (let i = 0; i < 240; i++)
    note(`note-${i}`, `sharedWord group${Math.floor(i / 20)}Symbol`);
  expect(planEvidence(store, "sharedWord", "")).toHaveLength(20);
  const queries = Array.from({ length: 12 }, (_, i) => `group${i}Symbol`).join(
    " ",
  );
  expect(planEvidence(store, "sharedWord", queries)).toHaveLength(200);
});

it("checks each source once across searches and exact ID lookup and returns stale records for accounting", () => {
  writeFileSync(join(root, "source.ts"), "export const freshSymbol = 1;");
  store.put({
    id: "source-note",
    kind: "source",
    content: "export const freshSymbol = 1;",
    source: { type: "file", path: "source.ts", start_line: 1, end_line: 1 },
    provenance: "observed",
    produced_by: "test",
    task_id: "test",
  });
  writeFileSync(join(root, "source.ts"), "changed");
  const check = vi.spyOn(store, "markStale");
  expect(
    planEvidence(store, "freshSymbol", "Read freshSymbol() in `source-note`"),
  ).toEqual([expect.objectContaining({ id: "source-note", stale: true })]);
  expect(check).toHaveBeenCalledTimes(1);
});

it("does not expand retrieval through pass/fail or dotted product prose", () => {
  note("unrelated-error", "Check pass fail in Node js Vue js", "error");
  const graph = {
    resolveTaskFiles: () => ["unrelated.ts"],
    distance: () => undefined,
    impacted: () => [],
  };
  const plan = "Check pass/fail in Node.js and Vue.js.";
  const records = planEvidence(store, "zebra", plan, graph);
  expect(records).toEqual([]);
  const next = packEvidence(
    store,
    records,
    "zebra",
    20,
    graph,
    false,
    "ranked",
    undefined,
    plan,
  );
  expect(next.planRepack?.resolved).toEqual([]);
  expect(next.planRepack?.plan_unresolved).toEqual([]);
  expect(next.pinnedOverflow).toBe(0);
  expect(next.usedTokens).toBeLessThanOrEqual(20);
});
