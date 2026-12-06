import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import { GraphStore } from "@agenthead/graph";
import { EvidenceStore } from "@agenthead/core";
import { run } from "./cli.js";

let project: string;
beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), "agenthead-diagram-cli-"));
});
afterEach(() => {
  rmSync(project, { recursive: true, force: true });
});
async function invoke(args: string[]) {
  let stdout = "";
  let stderr = "";
  const code = await run(["diagram", ...args], {
    cwd: project,
    stdin: Readable.from([]),
    stdout: {
      write: (chunk) => {
        stdout += chunk;
      },
    },
    stderr: {
      write: (chunk) => {
        stderr += chunk;
      },
    },
  });
  return { code, stdout, stderr };
}
async function index() {
  cpSync(
    fileURLToPath(new URL("../../graph/test-fixtures/repo", import.meta.url)),
    project,
    { recursive: true },
  );
  const graph = new GraphStore(project);
  try {
    await graph.index();
  } finally {
    graph.close();
  }
}
it("runs all diagram kinds and formats through the CLI, writes output and returns JSON", async () => {
  await index();
  for (const [kind, format, prefix] of [
    ["modules", "mermaid", "flowchart LR"],
    ["overview", "svg", "<svg"],
    ["impact", "html", "<!doctype html>"],
  ]) {
    const result = await invoke([
      kind!,
      ...(kind === "impact" ? ["ts/math.ts"] : []),
      "--format",
      format!,
      "--max-nodes",
      "3",
      "--depth",
      "1",
    ]);
    expect(result, result.stderr).toMatchObject({ code: 0, stderr: "" });
    expect(result.stdout).toMatch(new RegExp(`^${prefix}`));
  }
  const out = "diagram.svg";
  const result = await invoke([
    "modules",
    "--format",
    "svg",
    "--out",
    out,
    "--json",
  ]);
  const data = JSON.parse(result.stdout);
  expect(result.code).toBe(0);
  expect(data.stats.nodes).toBe(7);
  expect(readFileSync(join(project, out), "utf8")).toBe(data.output);
  expect(existsSync(join(project, ".agenthead/agenthead.db"))).toBe(false);
  writeFileSync(join(project, "ts/math.ts"), "export const replacement = 1;");
  expect((await invoke(["impact", "double", "--depth", "0"])).code).toBe(0);
  expect((await invoke(["impact", "replacement"])).code).toBe(1);
});
it("includes optional core evidence annotations", async () => {
  await index();
  const store = new EvidenceStore(project);
  store.put({
    kind: "source",
    content: "double",
    source: { type: "file", path: "ts/math.ts", start_line: 1, end_line: 1 },
    provenance: "observed",
    produced_by: "test",
    task_id: "diagram",
  });
  store.close();
  const result = await invoke(["modules", "--evidence", "--json"]);
  expect(result.code).toBe(0);
  expect(
    JSON.parse(result.stdout).nodes.find(
      (node: { label: string }) => node.label === "math.ts",
    ).evidence.count,
  ).toBe(1);
});
it.each([
  [],
  ["bad"],
  ["impact"],
  ["modules", "extra"],
  ["modules", "--format", "png"],
  ["modules", "--depth", "-1"],
  ["modules", "--depth", "1.2"],
  ["modules", "--depth", ""],
  ["modules", "--max-nodes", "0"],
  ["overview", "--max-nodes", "10001"],
  ["modules", "--wat"],
])("rejects invalid CLI arguments %j", async (...args) => {
  const result = await invoke(args);
  expect(result.code).toBe(2);
  expect(result.stderr).toContain("agenthead:");
});
it("reports a missing graph without creating a cache", async () => {
  expect((await invoke(["modules"])).code).toBe(1);
  expect(existsSync(join(project, ".agenthead"))).toBe(false);
});

it("includes impact declarations only with --symbols", async () => {
  await index();
  const collapsed = JSON.parse(
    (await invoke(["impact", "ts/math.ts", "--json"])).stdout,
  );
  expect(
    collapsed.nodes.every((node: { kind: string }) => node.kind === "file"),
  ).toBe(true);
  const expanded = JSON.parse(
    (await invoke(["impact", "ts/math.ts", "--symbols", "--json"])).stdout,
  );
  expect(
    expanded.nodes.some((node: { kind: string }) => node.kind === "symbol"),
  ).toBe(true);
});
