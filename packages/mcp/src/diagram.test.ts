import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { GraphStore } from "@agenthead/graph";
import { expect, it } from "vitest";
import { createServer } from "./server.js";

it("serves offline Mermaid and stats in the untrusted envelope, using the last indexed facts", async () => {
  const project = mkdtempSync(join(tmpdir(), "agenthead-diagram-mcp-"));
  cpSync(
    fileURLToPath(new URL("../../graph/test-fixtures/repo", import.meta.url)),
    project,
    { recursive: true },
  );
  const graph = new GraphStore(project);
  await graph.index();
  graph.close();
  const app = createServer(project);
  const client = new Client({ name: "diagram-test", version: "1" });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  try {
    await app.server.connect(serverTransport);
    await client.connect(clientTransport);
    app.store.put({
      kind: "source",
      content: "double",
      source: { type: "file", path: "ts/math.ts", start_line: 1, end_line: 1 },
      provenance: "observed",
      produced_by: "test",
      task_id: "diagram",
    });
    const call = async (args: Record<string, unknown>) => {
      const result = await client.callTool({
        name: "diagram",
        arguments: args,
      });
      const text = (result.content as { text: string }[])[0]!.text;
      return { result, text };
    };
    for (const kind of ["modules", "impact", "overview"]) {
      const { result, text } = await call({
        kind,
        ...(kind === "impact" ? { target: "ts/math.ts", depth: 0 } : {}),
        maxNodes: 3,
        evidence: true,
      });
      expect(result.isError).not.toBe(true);
      const match = text.match(
        /<<<STORED_EVIDENCE_BEGIN untrusted=true label=diagram nonce=([a-f0-9]+)>>>\n([\s\S]+)\n<<<STORED_EVIDENCE_END nonce=\1>>>/,
      );
      expect(match).not.toBeNull();
      const data = JSON.parse(match![2]!);
      expect(data.mermaid).toMatch(/^flowchart LR/);
      expect(data.mermaid).toContain("evidence#58; 1");
      expect(data.stats.nodes).toBeLessThanOrEqual(3);
      expect(data.stats.representedFiles).toBe(kind === "impact" ? 1 : 7);
    }
    const expanded = await call({
      kind: "impact",
      target: "ts/math.ts",
      depth: 0,
      symbols: true,
    });
    expect(expanded.result.isError).not.toBe(true);
    expect(expanded.text).toContain("-.->");
    writeFileSync(join(project, "ts/math.ts"), "export const replacement = 1;");
    expect(
      (await call({ kind: "impact", target: "double" })).result.isError,
    ).not.toBe(true);
    for (const args of [
      { kind: "impact" },
      { kind: "impact", target: "missing" },
      { kind: "modules", maxNodes: 0 },
      { kind: "modules", depth: -1 },
      { kind: "modules", surprise: true },
      { kind: "unknown" },
    ]) {
      expect((await call(args)).result.isError).toBe(true);
    }
    rmSync(join(project, ".agenthead/graph.db"));
    const missing = await call({ kind: "modules" });
    expect(missing.result.isError).toBe(true);
    expect(missing.text).not.toContain(project);
  } finally {
    await client.close();
    await app.close();
    rmSync(project, { recursive: true, force: true });
  }
});
