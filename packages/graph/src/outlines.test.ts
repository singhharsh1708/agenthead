import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { buildPack, EvidenceStore } from "@agenthead/core";
import { GraphStore, loadGraphSignals } from "./index.js";

const projects: string[] = [];
function project() {
  const path = mkdtempSync(join(tmpdir(), "agenthead-outlines-"));
  projects.push(path);
  mkdirSync(join(path, "src"));
  return path;
}
afterEach(() => {
  for (const path of projects.splice(0))
    rmSync(path, { recursive: true, force: true, maxRetries: 10 });
});
const hash = (text: string) => createHash("sha256").update(text).digest("hex");

it.each([
  [
    "api.ts",
    "export interface Options {\n  limit: number;\n  run(value: string): Promise<void>;\n}\nexport class Api {\n  async send<T>(value: T): Promise<T> {\n    const secretImplementation = 1;\n    return value;\n  }\n}\nexport const read = (id: string): string => { return id; };\n",
    [
      "export interface Options",
      "  2: limit: number",
      "run(value: string): Promise<void>",
      "export class Api",
      "  6: async send<T>(value: T): Promise<T>",
      "export const read = (id: string): string =>",
    ],
  ],
  [
    "view.tsx",
    "export function View({ title }: { title: string }) {\n  const secretImplementation = title;\n  return <h1>{title}</h1>;\n}\n",
    ["export function View({ title }: { title: string })"],
  ],
  [
    "api.js",
    "export class Api {\n  send(value) { return value + 1; }\n}\nexport const read = async (id) => id;\n",
    [
      "export class Api",
      "  2: send(value)",
      "export const read = async (id) =>",
    ],
  ],
  [
    "api.py",
    "class Api:\n    @staticmethod\n    def send(value: str) -> str:\n        secretImplementation = value\n        return value\n\ndef read(\n    value: str,\n) -> str:\n    return value\n",
    [
      "1: class Api:",
      "  3: @staticmethod def send(value: str) -> str:",
      "7: def read( value: str, ) -> str:",
    ],
  ],
])(
  "persists %s signatures and structure in a detached provider",
  async (file, content, signatures) => {
    const root = project();
    writeFileSync(join(root, "src", file), content);
    const graph = new GraphStore(root);
    try {
      await graph.index();
    } finally {
      graph.close();
    }
    const signals = loadGraphSignals(root)!;
    const outline = signals.outline!(`src/${file}`, hash(content))!;
    for (const signature of signatures) expect(outline).toContain(signature);
    expect(outline).not.toMatch(/secretImplementation|return|<h1>/);
    expect(
      signals.outline!(`src/${file}`, hash(content + "changed")),
    ).toBeUndefined();
    expect(signals.outline!("src/missing.ts", hash(content))).toBeUndefined();
  },
);

it("maps prefixed paths in task anchors, distances, changes and outlines", async () => {
  const root = project();
  const content =
    'import { helper } from "./helper.js";\nexport function start() { return helper(); }\n';
  writeFileSync(join(root, "src/main.ts"), content);
  writeFileSync(
    join(root, "src/helper.ts"),
    "export function helper() { return 1; }\n",
  );
  const graph = new GraphStore(root);
  try {
    await graph.index();
  } finally {
    graph.close();
  }
  const signals = loadGraphSignals(root, {
    mapPath: (path) => path.replace(/^fixture\//, ""),
  })!;
  expect(signals.resolveTaskFiles("Explain fixture/src/main.ts")).toEqual([
    "src/main.ts",
  ]);
  expect(
    signals.distance(["fixture/src/main.ts"], "fixture/src/helper.ts"),
  ).toBe(1);
  expect(signals.distance(["src/main.ts"], "src/helper.ts")).toBe(1);
  expect(signals.impacted(["fixture/src/helper.ts"])).toEqual([
    "src/helper.ts",
    "src/main.ts",
  ]);
  expect(signals.outline!("fixture/src/main.ts", hash(content))).toContain(
    "export function start()",
  );
  expect(
    signals.distance(["fixture/../outside.ts"], "src/main.ts"),
  ).toBeUndefined();
  expect(
    loadGraphSignals(root, {
      excludedPaths: [/helper/],
      mapPath: (path) => path.replace(/^fixture\//, ""),
    })!.outline!(
      "fixture/src/helper.ts",
      hash("export function helper() { return 1; }\n"),
    ),
  ).toBeUndefined();
});

it("packs recoverable outlines and fallback excerpts and validates outline hashes", async () => {
  const root = project();
  const content =
    "export function compute(value: number): number {\n" +
    Array.from({ length: 100 }, (_, n) => `  value += ${n};`).join("\n") +
    "\n  return value;\n}\n";
  writeFileSync(join(root, "src/math.ts"), content);
  writeFileSync(
    join(root, "src/filtered.ts"),
    content + "// password=veryPrivateValue\n",
  );
  const graph = new GraphStore(root);
  try {
    await graph.index();
  } finally {
    graph.close();
  }
  const store = new EvidenceStore(root);
  const metadata = {
    kind: "source",
    source: { type: "file", path: "src/math.ts", start_line: 1, end_line: 104 },
    provenance: "observed",
    produced_by: "test",
    task_id: "outline",
  } as const;
  try {
    const record = store.put({ ...metadata, content });
    const signals = loadGraphSignals(root)!;
    const options = {
      task: "Explain compute",
      candidates: [record],
      store,
      budget: 100,
      graphSignals: signals,
    };
    // A secondary file (one the task does not match) gets the outline.
    const pack = buildPack({ ...options, task: "Tidy logging" });
    expect(pack.items[0]).toMatchObject({
      mode: "view",
      text: expect.stringContaining(
        "export function compute(value: number): number",
      ),
    });
    expect(pack.items[0]).toHaveProperty(
      "text",
      expect.stringContaining("Tree-sitter outline"),
    );
    expect(pack.usedTokens).toBeLessThanOrEqual(100);
    expect(store.recover((pack.items[0] as { handle: string }).handle)).toEqual(
      Buffer.from(content),
    );
    expect(
      buildPack({ ...options, task: "Fix src/math.ts", budget: 1 }).items[0]
        ?.mode,
    ).toBe("full");
    expect(buildPack({ ...options, budget: 1 }).items[0]?.mode).toBe("omitted");
    const filtered = store.put({
      ...metadata,
      source: { ...metadata.source, path: "src/filtered.ts" },
      content: content + "// password=veryPrivateValue\n",
    });
    expect(filtered.content).toContain("[REDACTED:");
    expect(
      signals.outline!("src/filtered.ts", hash(filtered.content!)),
    ).toBeUndefined();
    const partial = store.put({ ...metadata, content: content.slice(0, 100) });
    expect(
      signals.outline!("src/math.ts", hash(partial.content!)),
    ).toBeUndefined();
    for (const graphSignals of [
      {
        ...signals,
        outline() {
          throw new Error("unavailable");
        },
      },
      undefined,
    ]) {
      const fallback = buildPack({ ...options, graphSignals });
      expect(fallback.items[0]).toMatchObject({
        mode: "view",
        text: expect.stringContaining("Source excerpt"),
      });
      expect(fallback.usedTokens).toBeLessThanOrEqual(options.budget);
      expect(
        store.recover((fallback.items[0] as { handle: string }).handle),
      ).toEqual(Buffer.from(content));
    }
  } finally {
    store.close();
  }
});
