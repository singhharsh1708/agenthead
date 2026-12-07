import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { approximateTokenCounter, EvidenceStore } from "@agenthead/core";
import { GraphStore } from "@agenthead/graph";
import { expect, it } from "vitest";
import { prepareContext } from "./context.js";

it("uses an existing workspace graph with evidence paths prefixed by workspace/", async () => {
  const project = mkdtempSync(join(tmpdir(), "agenthead-bench-graph-"));
  const workspace = join(project, "workspace");
  mkdirSync(join(workspace, "src"), { recursive: true });
  const entry =
    'import { helper } from "./z-helper.js";\nexport const start = helper;\n';
  const helper = "export const helper = 1;\n";
  writeFileSync(join(workspace, "src/entry.ts"), entry);
  writeFileSync(
    join(workspace, "src/a-unrelated.ts"),
    "export const unused = 0;\n",
  );
  writeFileSync(join(workspace, "src/z-helper.ts"), helper);
  const task = { id: "graph", prompt: "Refactor src/entry.ts" };
  const budget =
    approximateTokenCounter.count(entry) +
    approximateTokenCounter.count(helper);
  async function prepare(
    configuration: "agenthead" | "baseline" = "agenthead",
  ) {
    const store = new EvidenceStore(project);
    try {
      return await prepareContext(
        store,
        workspace,
        task,
        configuration,
        budget,
      );
    } finally {
      store.close();
      rmSync(join(project, ".agenthead"), {
        recursive: true,
        force: true,
        maxRetries: 10,
      });
    }
  }
  try {
    const without = await prepare();
    expect(
      without.pack?.items.find((item) => item.id === "src/z-helper.ts")?.mode,
    ).toBe("omitted");
    expect(existsSync(join(workspace, ".agenthead/graph.db"))).toBe(false);
    const graph = new GraphStore(workspace);
    try {
      await graph.index();
    } finally {
      graph.close();
    }
    const withGraph = await prepare();
    expect(
      withGraph.pack?.items.find((item) => item.id === "src/z-helper.ts")?.mode,
    ).toBe("full");
    expect(withGraph.pack?.usedTokens).toBeLessThanOrEqual(budget);
    expect((await prepare("baseline")).pack).toBeUndefined();
  } finally {
    rmSync(project, { recursive: true, force: true, maxRetries: 10 });
  }
});

it("keeps the named worker log from the incident fixture at 35,000 calibrated tokens", async () => {
  const project = mkdtempSync(join(tmpdir(), "agenthead-incident-pack-"));
  const workspace = join(project, "workspace");
  cpSync(
    new URL("../tasks/dry-run/incident-summary/fixture/", import.meta.url),
    workspace,
    {
      recursive: true,
    },
  );
  const store = new EvidenceStore(project);
  try {
    const task = JSON.parse(
      readFileSync(
        new URL("../tasks/dry-run/incident-trace/task.json", import.meta.url),
        "utf8",
      ),
    ) as { id: string; prompt: string };
    const { pack } = await prepareContext(
      store,
      workspace,
      task,
      "agenthead",
      35_000,
    );
    expect(pack?.noop).toBe(false);
    expect(pack?.usedTokens).toBeLessThanOrEqual(35_000);
    expect(
      pack?.items.find((item) => item.id === "logs/worker.log"),
    ).toMatchObject({
      mode: "full",
      text: expect.stringContaining("request_id=request-0417"),
    });
    expect(
      pack?.items.find((item) => item.id === "logs/gateway.log")?.mode,
    ).not.toBe("full");
  } finally {
    store.close();
    rmSync(project, { recursive: true, force: true, maxRetries: 10 });
  }
});

it("passes the pack layout to the AgentHead pack and leaves baseline alone", async () => {
  const project = mkdtempSync(join(tmpdir(), "agenthead-bench-layout-"));
  const workspace = join(project, "workspace");
  mkdirSync(workspace, { recursive: true });
  for (const name of ["a", "b", "c", "d", "e"])
    writeFileSync(join(workspace, `${name}.md`), `retry budget ${name}\n`);
  const task = { id: "layout", prompt: "retry budget" };
  const prepare = async (
    layout?: "ranked" | "edges" | "descending",
    configuration: "agenthead" | "baseline" = "agenthead",
  ) => {
    // The evidence ids are paths, so each preparation needs its own store.
    const store = new EvidenceStore(project);
    try {
      return await prepareContext(
        store,
        workspace,
        task,
        configuration,
        5_000,
        undefined,
        layout,
      );
    } finally {
      store.close();
      rmSync(join(project, ".agenthead"), { recursive: true, force: true });
    }
  };
  try {
    const ranked = await prepare();
    const edges = await prepare("edges");
    expect(ranked.pack?.layout).toBe("ranked");
    expect(edges.pack?.layout).toBe("edges");
    // The same contents in a different order, which the input shows.
    expect(edges.pack?.items.map((item) => item.id).sort()).toEqual(
      ranked.pack?.items.map((item) => item.id).sort(),
    );
    expect(edges.pack?.items.map((item) => item.id)).not.toEqual(
      ranked.pack?.items.map((item) => item.id),
    );
    const descending = await prepare("descending");
    expect(descending.pack?.layout).toBe("descending");
    expect(descending.pack?.items.map((item) => item.id)).toEqual(
      descending.pack?.positions.map((entry) => entry.id),
    );
    expect((await prepare("edges", "baseline")).pack).toBeUndefined();
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});
