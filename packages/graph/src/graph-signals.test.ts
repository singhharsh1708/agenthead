import { symlinkSync } from "../../../test/helpers.js";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { buildPack, type EvidenceRecord } from "@agenthead/core";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it } from "vitest";
import { GraphStore, loadGraphSignals } from "./index.js";

let project: string;
let graph: GraphStore | undefined;

beforeEach(() => {
  project = realpathSync.native(
    mkdtempSync(join(tmpdir(), "agenthead-graph-ranking-")),
  );
  cpSync(new URL("../test-fixtures/repo/", import.meta.url), project, {
    recursive: true,
  });
});
afterEach(() => {
  graph?.close();
  graph = undefined;
  rmSync(project, { recursive: true, force: true, maxRetries: 10 });
});
async function index() {
  graph = new GraphStore(project);
  await graph.index();
  return graph.signals();
}
function record(id: string, path: string): EvidenceRecord {
  const content = readFileSync(join(project, path), "utf8");
  return {
    id,
    kind: "source",
    content,
    content_hash: createHash("sha256").update(content).digest("hex"),
    blob_hash: null,
    source: {
      type: "file",
      path,
      start_line: 1,
      end_line: content.split("\n").length,
    },
    provenance: "observed",
    produced_by: "test",
    task_id: "ranking",
    extracted_at: "2026-01-01T00:00:00Z",
    stale: false,
  };
}

it("resolves named paths, basenames, locations and exact qualified symbols", async () => {
  const signals = await index();
  for (const name of [
    "ts/main.ts:12",
    "`main.ts`",
    ".\\ts\\main.ts",
    join(project, "ts/main.ts"),
  ])
    expect(signals.resolveTaskFiles(`Change ${name}`)).toEqual(["ts/main.ts"]);
  expect(signals.resolveTaskFiles("Refactor `Counter.run()`")).toEqual([
    "py/shop/helpers.py",
    "ts/math.ts",
  ]);
  expect(signals.resolveTaskFiles("Change math.tsx and unknownSymbol")).toEqual(
    [],
  );
});

it("uses shortest directed import distances and transitive reverse impact", async () => {
  const signals = await index();
  expect(signals.distance(["ts/main.ts"], "ts/main.ts")).toBe(0);
  expect(signals.distance(["ts/main.ts"], "ts/math.ts")).toBe(1);
  expect(signals.distance(["ts/view.tsx"], "ts/math.ts")).toBe(2);
  expect(signals.distance(["ts/view.tsx", "ts/main.ts"], "ts/math.ts")).toBe(1);
  expect(
    signals.distance([join(project, "ts/view.tsx")], ".\\ts\\math.ts"),
  ).toBe(2);
  expect(signals.distance(["ts/math.ts"], "ts/main.ts")).toBeUndefined();
  // Same-named definitions in unrelated languages do not create import edges.
  expect(
    signals.distance(["ts/math.ts"], "py/shop/helpers.py"),
  ).toBeUndefined();
  expect(signals.distance(["unknown.ts"], "ts/math.ts")).toBeUndefined();
  expect(signals.distance(["ts/main.ts"], "../outside.ts")).toBeUndefined();
  expect(signals.impacted(["ts/math.ts"])).toEqual([
    "ts/legacy.cjs",
    "ts/main.ts",
    "ts/math.ts",
    "ts/view.tsx",
  ]);
  expect(signals.impacted(["ts/main.ts"])).toEqual([
    "ts/main.ts",
    "ts/view.tsx",
  ]);
  expect(signals.impacted([])).toEqual([]);
  expect(signals.impacted(["ts/math.ts", "ts/main.ts", "ts/math.ts"])).toEqual(
    signals.impacted(["ts/main.ts", "ts/math.ts"]),
  );
});

it("terminates on cycles, ignores external imports and deduplicates edges", async () => {
  writeFileSync(
    join(project, "ts/a.ts"),
    'import "./b"; import "./b"; import "external";',
  );
  writeFileSync(join(project, "ts/b.ts"), 'export * from "./a";');
  const signals = await index();
  expect(signals.distance(["ts/a.ts"], "ts/b.ts")).toBe(1);
  expect(signals.distance(["ts/b.ts"], "ts/a.ts")).toBe(1);
  expect(signals.distance(["ts/a.ts"], "external")).toBeUndefined();
  expect(signals.impacted(["ts/a.ts"])).toEqual(["ts/a.ts", "ts/b.ts"]);
});

it("ranks a changed file's dependencies above unrelated evidence of the same kind", async () => {
  writeFileSync(join(project, "ts/unrelated.ts"), "export const spare = 1;\n");
  const graphSignals = await index();
  const candidates = [
    record("a-unrelated", "ts/unrelated.ts"),
    record("z-dependency", "ts/math.ts"),
  ];
  const options = {
    task: "Refactor main.ts",
    candidates,
    budget: 1,
    tokenCounter: { count: () => 1 },
  };
  expect(
    buildPack(options).items.find((item) => item.mode === "full")?.id,
  ).toBe("a-unrelated");
  const pack = buildPack({ ...options, graphSignals });
  expect(pack.items.find((item) => item.mode === "full")?.id).toBe(
    "z-dependency",
  );
  expect(
    buildPack({
      ...options,
      graphSignals,
      candidates: [...candidates].reverse(),
    }),
  ).toEqual(pack);
});

it("ranks files impacted by a task-named symbol above unrelated mentions", async () => {
  writeFileSync(
    join(project, "ts/unrelated.ts"),
    "// Counter run\nexport const spare = 1;\n",
  );
  const graphSignals = await index();
  const options = {
    task: "Refactor Counter.run",
    candidates: [
      record("a-unrelated", "ts/unrelated.ts"),
      record("z-dependent", "ts/main.ts"),
    ],
    budget: 1,
    tokenCounter: { count: () => 1 },
  };
  expect(
    buildPack(options).items.find((item) => item.mode === "full")?.id,
  ).toBe("a-unrelated");
  expect(
    buildPack({ ...options, graphSignals }).items.find(
      (item) => item.mode === "full",
    )?.id,
  ).toBe("z-dependent");
});

it("ranks a nearer dependency above a farther dependency", async () => {
  const graphSignals = await index();
  const pack = buildPack({
    task: "Refactor view.tsx",
    candidates: [
      record("a-farther", "ts/math.ts"),
      record("z-nearer", "ts/main.ts"),
    ],
    budget: 1,
    tokenCounter: { count: () => 1 },
    graphSignals,
  });
  expect(pack.items.find((item) => item.mode === "full")?.id).toBe("z-nearer");
});

it("ranks a named file's dependency above an unrelated shared path word", async () => {
  writeFileSync(join(project, "entry.ts"), 'import "./near";\n');
  writeFileSync(join(project, "near.ts"), "export const near = 1;\n");
  writeFileSync(join(project, "ranking.ts"), "export const other = 1;\n");
  const graphSignals = await index();
  const options = {
    task: "Refactor entry.ts ranking",
    candidates: [
      record("a-unrelated", "ranking.ts"),
      record("z-dependency", "near.ts"),
    ],
    budget: 1,
    tokenCounter: { count: () => 1 },
  };
  expect(
    buildPack(options).items.find((item) => item.mode === "full")?.id,
  ).toBe("a-unrelated");
  const pack = buildPack({ ...options, graphSignals });
  expect(pack.items.find((item) => item.mode === "full")?.id).toBe(
    "z-dependency",
  );
  expect(
    buildPack({
      ...options,
      candidates: [...options.candidates].reverse(),
      graphSignals,
    }),
  ).toEqual(pack);
});

it("loads only an existing cache and detaches signals before closing it", async () => {
  expect(loadGraphSignals(project)).toBeUndefined();
  expect(existsSync(join(project, ".agenthead"))).toBe(false);
  await index();
  graph!.close();
  graph = undefined;
  const signals = loadGraphSignals(project)!;
  expect(signals.distance(["ts/view.tsx"], "ts/math.ts")).toBe(2);
  const restricted = loadGraphSignals(project, {
    excludedPaths: [/^ts\/math\.ts$/],
  })!;
  expect(restricted.resolveTaskFiles("Change math.ts")).toEqual([]);
  expect(restricted.distance(["ts/view.tsx"], "ts/math.ts")).toBeUndefined();
  expect(restricted.impacted(["ts/math.ts"])).toEqual([]);
});

it("rejects a symlinked graph cache", () => {
  const target = join(project, "target.db");
  writeFileSync(target, "unchanged");
  // Create .agenthead without creating graph.db.
  const store = new GraphStore(project);
  store.close();
  rmSync(join(project, ".agenthead/graph.db"));
  symlinkSync(target, join(project, ".agenthead/graph.db"));
  expect(loadGraphSignals(project)).toBeUndefined();
  expect(readFileSync(target, "utf8")).toBe("unchanged");
});

it.each([0, 2, 999])(
  "ignores unsupported schema version %s without changing the database",
  (version) => {
    const directory = join(project, ".agenthead");
    mkdirSync(directory);
    const path = join(directory, "graph.db");
    const db = new Database(path);
    try {
      db.exec(
        "CREATE TABLE sentinel (value TEXT); INSERT INTO sentinel VALUES ('unchanged')",
      );
      db.pragma(`user_version = ${version}`);
    } finally {
      db.close();
    }
    const before = readFileSync(path);
    const modified = statSync(path).mtimeMs;
    expect(loadGraphSignals(project)).toBeUndefined();
    expect(readFileSync(path)).toEqual(before);
    expect(statSync(path).mtimeMs).toBe(modified);
    expect(readdirSync(directory)).toEqual(["graph.db"]);
  },
);

it("reads a supported cache without changing its bytes or journal mode", async () => {
  await index();
  graph!.close();
  graph = undefined;
  const directory = join(project, ".agenthead");
  const path = join(directory, "graph.db");
  const db = new Database(path);
  try {
    db.pragma("journal_mode = DELETE");
  } finally {
    db.close();
  }
  const before = readFileSync(path);
  const modified = statSync(path).mtimeMs;
  expect(
    loadGraphSignals(project)!.distance(["ts/view.tsx"], "ts/math.ts"),
  ).toBe(2);
  expect(readFileSync(path)).toEqual(before);
  expect(statSync(path).mtimeMs).toBe(modified);
  expect(readdirSync(directory)).toEqual(["graph.db"]);
});

it.each(["text", "directory", "missing tables", "invalid JSON"])(
  "ignores graph open or snapshot read errors: %s",
  async (corruption) => {
    const path = join(project, ".agenthead/graph.db");
    if (corruption === "invalid JSON") {
      await index();
      graph!.close();
      graph = undefined;
    } else mkdirSync(join(project, ".agenthead"));
    if (corruption === "text") writeFileSync(path, "not a SQLite database");
    else if (corruption === "directory") mkdirSync(path);
    else {
      const db = new Database(path);
      try {
        if (corruption === "missing tables") db.pragma("user_version = 1");
        else db.exec("UPDATE graph_entries SET data = 'invalid JSON'");
      } finally {
        db.close();
      }
    }
    expect(loadGraphSignals(project)).toBeUndefined();
  },
);
