import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  approximateTokenCounter,
  EvidenceStore,
  tokenContentKind,
} from "@atelyohq/cortex-core";
import { GraphStore } from "@atelyohq/cortex-graph";
import { expect, it } from "vitest";
import { prepareContext } from "./context.js";

const coding = fileURLToPath(new URL("../tasks/coding/", import.meta.url));

// Without an index, oversized targets are omitted rather than arbitrary line excerpts.
// The indexed case must retain the original 8/10 coverage using real syntax outlines.
it.each([
  [false, 7],
  [true, 8],
] as const)(
  "includes coding targets offline (existing graph: %s, minimum: %s/10)",
  async (indexed, minimum) => {
    const results: { task: string; target: string; mode: string }[] = [];
    const tasks = readdirSync(coding, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .sort((a, b) => a.name.localeCompare(b.name));
    expect(tasks).toHaveLength(10);
    let hits = 0;
    for (const directory of tasks) {
      const taskDir = join(coding, directory.name);
      const task = JSON.parse(
        readFileSync(join(taskDir, "task.json"), "utf8"),
      ) as { id: string; prompt: string };
      const project = mkdtempSync(join(tmpdir(), "cortex-target-eval-"));
      const workspace = join(project, "workspace");
      // Only fixture files are visible to selection. Solution paths are labels;
      // their contents, checks and task IDs never enter the ranking prompt.
      cpSync(join(taskDir, "fixture"), workspace, { recursive: true });
      const store = new EvidenceStore(project);
      try {
        if (indexed) {
          const graph = new GraphStore(workspace);
          try {
            await graph.index();
          } finally {
            graph.close();
          }
        }
        const { pack } = await prepareContext(
          store,
          workspace,
          task,
          "cortex",
          "adaptive",
        );
        expect(pack?.noop).toBe(false);
        expect(pack!.pinnedOverflow).toBe(0);
        expect(pack!.usedTokens).toBeLessThanOrEqual(pack!.budget);
        expect(pack!.usedTokens).toBe(
          pack!.items.reduce(
            (sum, item) =>
              sum +
              (item.mode === "omitted"
                ? 0
                : approximateTokenCounter.count(
                    item.text,
                    tokenContentKind(store.get(item.id)!),
                  )),
            0,
          ),
        );
        expect(existsSync(join(workspace, ".cortex/graph.db"))).toBe(indexed);
        const targets = readdirSync(join(taskDir, "solution"), {
          recursive: true,
          withFileTypes: true,
        })
          .filter((entry) => entry.isFile())
          .map((entry) =>
            join(entry.parentPath, entry.name)
              .slice(join(taskDir, "solution").length + 1)
              .replaceAll("\\", "/"),
          );
        expect(targets.length).toBeGreaterThan(0);
        let found = true;
        for (const target of targets) {
          const item = pack!.items.find((item) => item.id === target);
          results.push({
            task: task.id,
            target,
            mode: item?.mode ?? "missing",
          });
          if (!item || item.mode === "omitted") found = false;
          else {
            if (item.mode === "full")
              expect(item.text.length).toBeGreaterThan(100);
            else expect(item.text).toContain("Tree-sitter outline");
            if (item.mode === "view")
              expect(store.recover(item.handle).toString("utf8")).toBe(
                readFileSync(join(workspace, target), "utf8"),
              );
          }
        }
        if (found) hits++;
      } finally {
        store.close();
        rmSync(project, { recursive: true, force: true });
      }
    }
    console.table(results);
    console.log(
      `Coding target coverage (${indexed ? "graph" : "no graph"}): ${hits}/10`,
    );
    expect(hits).toBeGreaterThanOrEqual(minimum);
  },
);
