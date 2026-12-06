import { symlinkSync } from "../../../test/helpers.js";
import {
  existsSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EvidenceStore } from "@agenthead/core";
import { GraphStore } from "@agenthead/graph";
import { afterEach, beforeEach, expect, it } from "vitest";
import { workspaceSelfTest } from "./doctor-probes.js";

let root: string;
beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), "agenthead-inspect-")));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true, maxRetries: 10 });
});
it("does not create missing storage during inspection", () => {
  expect(() => EvidenceStore.inspect(root)).toThrow();
  expect(() => new GraphStore(root, { readonly: true })).toThrow();
  expect(existsSync(join(root, ".agenthead"))).toBe(false);
});
it("reads schema and full integrity and rejects corrupt stores", () => {
  new EvidenceStore(root).close();
  expect(EvidenceStore.inspect(root)).toEqual({
    schemaVersion: 7,
    expectedSchemaVersion: 7,
    integrity: ["ok"],
  });
  writeFileSync(join(root, ".agenthead/agenthead.db"), "broken sqlite");
  expect(() => EvidenceStore.inspect(root)).toThrow();
});
it("reads uncheckpointed WAL data through read-only connections", async () => {
  writeFileSync(join(root, "math.ts"), "export const one = 1;\n");
  const store = new EvidenceStore(root);
  const graph = new GraphStore(root);
  try {
    await graph.index();
    expect(existsSync(join(root, ".agenthead/agenthead.db-wal"))).toBe(true);
    expect(existsSync(join(root, ".agenthead/graph.db-wal"))).toBe(true);
    expect(EvidenceStore.inspect(root)).toMatchObject({
      schemaVersion: 7,
      integrity: ["ok"],
    });
    const inspection = new GraphStore(root, { readonly: true });
    try {
      expect(inspection.freshness()).toEqual({
        files: 1,
        stale: [],
        filesWithErrors: [],
      });
    } finally {
      inspection.close();
    }
  } finally {
    graph.close();
    store.close();
  }
});
it("refuses redirected storage in the self-test", () => {
  symlinkSync(tmpdir(), join(root, ".agenthead"));
  expect(() => workspaceSelfTest(root)).toThrow();
});
it("finds added, changed and removed sources by hash without updating the graph", async () => {
  writeFileSync(join(root, "math.ts"), "export const one = 1;\n");
  const graph = new GraphStore(root);
  await graph.index();
  graph.close();
  const readonly = new GraphStore(root, { readonly: true });
  try {
    expect(readonly.freshness()).toEqual({
      files: 1,
      stale: [],
      filesWithErrors: [],
    });
    writeFileSync(join(root, "math.ts"), "export const one = 2;\n");
    expect(readonly.freshness().stale).toEqual(["math.ts"]);
    rmSync(join(root, "math.ts"));
    writeFileSync(join(root, "new.py"), "x = 1\n");
    expect(readonly.freshness().stale).toEqual(["math.ts", "new.py"]);
    expect(readonly.snapshot().map((entry) => entry.file)).toEqual(["math.ts"]);
  } finally {
    readonly.close();
  }
});
