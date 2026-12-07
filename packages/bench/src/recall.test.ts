import {
  cpSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  EvidenceStore,
  type ContextPack,
  type Localization,
} from "@agenthead/core";
import { GraphStore } from "@agenthead/graph";
import { describe, expect, it } from "vitest";
import { prepareContext } from "./context.js";
import {
  formatRecallReport,
  localizationRecall,
  meanRecall,
  packRecall,
  recallAtK,
  type RecallRow,
} from "./recall.js";

describe("recallAtK", () => {
  const ranked = ["a", "b", "c", "d", "e"];
  it("is the share of gold items among the first k", () => {
    expect(recallAtK(ranked, ["a"], 1)).toBe(1);
    expect(recallAtK(ranked, ["b"], 1)).toBe(0);
    expect(recallAtK(ranked, ["a", "c", "z"], 3)).toBeCloseTo(2 / 3);
    expect(recallAtK(ranked, ["a", "c", "z"], 99)).toBeCloseTo(2 / 3);
  });
  it("counts a repeated gold item once and has no value without gold", () => {
    expect(recallAtK(["a", "a", "b"], ["a", "b"], 2)).toBe(0.5);
    expect(recallAtK(ranked, [], 3)).toBeUndefined();
  });
  it("rejects a cutoff that is not a positive whole number", () => {
    for (const k of [0, -1, 1.5, Number.NaN])
      expect(() => recallAtK(ranked, ["a"], k)).toThrow(RangeError);
  });
});

const symbol = (file: string, name: string, qualifiedName = name) => ({
  file,
  name,
  qualifiedName,
  kind: "function",
  line: 1,
  endLine: 2,
  score: 1,
  reasons: [],
});
const localization: Localization = {
  files: ["w/a.ts", "w/b.ts", "w/c.ts", "w/d.ts"].map((file) => ({
    file,
    score: 1,
    reasons: [],
  })),
  symbols: [
    symbol("w/a.ts", "alpha"),
    symbol("w/b.ts", "run", "Job.run"),
    symbol("w/c.ts", "gamma"),
  ],
  lines: [],
  stale: [],
};

describe("localizationRecall", () => {
  it("reports file recall at 1, 3 and 5 and function recall at 5 and 10", () => {
    const recall = localizationRecall(
      localization,
      {
        files: ["b.ts", "d.ts"],
        functions: [
          { file: "b.ts", name: "Job.run" },
          { file: "c.ts", name: "gamma" },
          { file: "c.ts", name: "missing" },
        ],
      },
      { stripPrefix: "w/" },
    );
    expect(recall.files).toEqual({ "@1": 0, "@3": 0.5, "@5": 1 });
    expect(recall.functions["@5"]).toBeCloseTo(2 / 3);
    expect(recall.functions["@10"]).toBeCloseTo(2 / 3);
  });
  it("matches a function by its short name too, and by file", () => {
    const recall = localizationRecall(
      localization,
      {
        files: [],
        functions: [
          { file: "b.ts", name: "run" },
          { file: "a.ts", name: "run" },
        ],
      },
      { stripPrefix: "w/", cutoffs: { files: [1], functions: [1, 2] } },
    );
    expect(recall.files).toEqual({ "@1": undefined });
    // Only `alpha` is in the first symbol; `run` is second, and only in b.ts.
    expect(recall.functions).toEqual({ "@1": 0, "@2": 0.5 });
  });
  it("is zero, not undefined, when nothing was localized but gold exists", () => {
    expect(localizationRecall(undefined, { files: ["a.ts"] }).files["@1"]).toBe(
      0,
    );
  });
});

describe("packRecall", () => {
  const pack = {
    budget: 500,
    usedTokens: 321,
    items: [
      { id: "src/a.ts", mode: "full", text: "function alpha() {}", tokens: 5 },
      {
        id: "src/b.ts",
        mode: "view",
        text: "[outline]\n3: function beta()",
        handle: "sha256:" + "0".repeat(64) + ":0:1",
        tokens: 4,
      },
      { id: "src/c.ts", mode: "omitted", tokens: 0, handle: "h" },
    ],
  } as unknown as ContextPack;
  it("counts what the pack sends, in full or as a view, at its budget", () => {
    expect(
      packRecall(pack, { files: ["src/a.ts", "src/b.ts", "src/c.ts"] }),
    ).toEqual({
      files: 2 / 3,
      filesFull: 1 / 3,
      functions: undefined,
      budget: 500,
      usedTokens: 321,
    });
  });
  it("finds a gold function in full text, or by name in a view", () => {
    const found = packRecall(pack, {
      files: ["src/a.ts"],
      functions: [
        { file: "src/a.ts", name: "anything" },
        { file: "src/b.ts", name: "Mod.beta" },
        { file: "src/b.ts", name: "gamma" },
        { file: "src/c.ts", name: "delta" },
      ],
    });
    expect(found.functions).toBe(2 / 4);
  });
  it("maps item ids to paths", () => {
    expect(
      packRecall(
        pack,
        { files: ["a.ts"] },
        { pathOf: (id) => id.replace(/^src\//, "") },
      ).files,
    ).toBe(1);
  });
});

describe("report", () => {
  const row = (arm: string, files: number, localizationFiles?: number) =>
    ({
      id: `${arm}-${files}`,
      arm,
      pack: {
        files,
        filesFull: files / 2,
        functions: undefined,
        budget: 1,
        usedTokens: 1,
      },
      ...(localizationFiles === undefined
        ? {}
        : {
            localization: {
              files: { "@3": localizationFiles },
              functions: { "@5": undefined },
            },
          }),
    }) satisfies RecallRow;
  it("averages per arm and leaves an empty metric undefined", () => {
    const rows = [row("graph", 1, 1), row("graph", 0, 0.5), row("base", 1)];
    expect(meanRecall(rows.slice(0, 2))).toEqual({
      pack: { files: 0.5, filesFull: 0.25, functions: undefined },
      localization: {
        files: { "@3": 0.75 },
        functions: { "@5": undefined },
      },
    });
    expect(formatRecallReport(rows)).toBe(
      [
        "arm  pack-files  pack-files-full  pack-functions  localization",
        "graph  50%  25%  n/a  files@3=75% functions@5=n/a",
        "base  100%  50%  n/a  -",
      ].join("\n"),
    );
  });
});

// The bench's coding fixtures, with the solution's files as the gold, give an
// offline, deterministic comparison of ranking arms at one fixed pack size.
const coding = fileURLToPath(new URL("../tasks/coding/", import.meta.url));
const fixedBudget = 500;

describe("graph localization on the coding fixtures", () => {
  it("keeps gold file recall at a fixed pack size, and finds gold files in its own ranking", async () => {
    const rows: RecallRow[] = [];
    const tasks = readdirSync(coding, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    expect(tasks).toHaveLength(10);
    for (const name of tasks) {
      const taskDir = join(coding, name);
      const task = JSON.parse(
        readFileSync(join(taskDir, "task.json"), "utf8"),
      ) as { id: string; prompt: string };
      const files = readdirSync(join(taskDir, "solution"), {
        recursive: true,
        withFileTypes: true,
      })
        .filter((entry) => entry.isFile())
        .map((entry) =>
          join(entry.parentPath, entry.name)
            .slice(join(taskDir, "solution").length + 1)
            .replaceAll("\\", "/"),
        );
      for (const arm of ["baseline", "graph"] as const) {
        const project = mkdtempSync(join(tmpdir(), "agenthead-recall-"));
        const workspace = join(project, "workspace");
        cpSync(join(taskDir, "fixture"), workspace, { recursive: true });
        const store = new EvidenceStore(project);
        try {
          const index = new GraphStore(workspace);
          try {
            await index.index();
          } finally {
            index.close();
          }
          const { pack } = await prepareContext(
            store,
            workspace,
            task,
            "agenthead",
            fixedBudget,
            "workspace/",
            "ranked",
            arm === "graph" ? "graph" : undefined,
          );
          expect(pack!.noop).toBe(false);
          expect(pack!.budget).toBe(fixedBudget);
          expect(pack!.usedTokens).toBeLessThanOrEqual(fixedBudget);
          const applied =
            pack!.localization?.status === "applied"
              ? pack!.localization
              : undefined;
          expect(applied !== undefined).toBe(arm === "graph");
          rows.push({
            id: task.id,
            arm,
            pack: packRecall(pack!, { files }),
            ...(arm === "graph"
              ? {
                  localization: localizationRecall(
                    applied,
                    { files },
                    { stripPrefix: "workspace/" },
                  ),
                }
              : {}),
          });
        } finally {
          store.close();
          rmSync(project, { recursive: true, force: true, maxRetries: 10 });
        }
      }
    }
    console.log(
      `Recall at a fixed ${fixedBudget}-token pack (10 coding fixtures)\n${formatRecallReport(rows)}`,
    );
    const base = meanRecall(rows.filter((row) => row.arm === "baseline"));
    const graph = meanRecall(rows.filter((row) => row.arm === "graph"));
    // Localization is only meant to rescue files lexical ranking misses, so on
    // these tasks it must never send fewer gold files than ranking alone.
    for (const id of tasks)
      expect(
        rows.find((row) => row.arm === "graph" && row.id === id)!.pack.files!,
        id,
      ).toBeGreaterThanOrEqual(
        rows.find((row) => row.arm === "baseline" && row.id === id)!.pack
          .files!,
      );
    expect(graph.pack.files!).toBeGreaterThan(base.pack.files!);
    expect(graph.localization.files["@3"]!).toBeGreaterThanOrEqual(0.7);
    expect(graph.localization.files["@5"]!).toBeGreaterThanOrEqual(0.8);
    expect(graph.localization.functions["@5"]).toBeUndefined();
  }, 60_000);
});
