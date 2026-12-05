import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EvidenceStore } from "@agenthead/core";
import { GraphStore } from "@agenthead/graph";
import { afterEach, beforeEach, expect, it } from "vitest";
import { workspaceSelfTest } from "./doctor-probes.js";

let root: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "agenthead-inspect-")));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});
it("does not create missing storage during inspection", () => {
  expect(() => EvidenceStore.inspect(root)).toThrow();
  expect(() => new GraphStore(root, { readonly: true })).toThrow();
  expect(existsSync(join(root, ".agenthead"))).toBe(false);
});
it("reads schema and full integrity and rejects corrupt stores", () => {
  new EvidenceStore(root).close();
  expect(EvidenceStore.inspect(root)).toEqual({
    schemaVersion: 6,
    expectedSchemaVersion: 6,
    integrity: ["ok"],
  });
  writeFileSync(join(root, ".agenthead/agenthead.db"), "broken sqlite");
  expect(() => EvidenceStore.inspect(root)).toThrow();
});
it("inspects uncheckpointed WAL data without changing project databases or sidecars", async () => {
  writeFileSync(join(root, "math.ts"), "export const one = 1;\n");
  const store = new EvidenceStore(root);
  const graph = new GraphStore(root);
  const snapshot = () =>
    Object.fromEntries(
      readdirSync(join(root, ".agenthead"), { withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => [
          entry.name,
          createHash("sha256")
            .update(readFileSync(join(root, ".agenthead", entry.name)))
            .digest("hex"),
        ]),
    );
  try {
    await graph.index();
    const before = snapshot();
    expect(before).toHaveProperty("agenthead.db-wal");
    expect(before).toHaveProperty("graph.db-wal");
    expect(EvidenceStore.inspect(root)).toMatchObject({
      schemaVersion: 6,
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
    expect(snapshot()).toEqual(before);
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
