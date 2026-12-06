import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  approximateTokenCounter,
  CompressorRegistry,
  EvidenceStore,
  tokenContentKind,
} from "./index.js";

const metadata = {
  source: { type: "command", command: "task runner", exit_code: 1 },
  provenance: "executed",
  produced_by: "runner",
  task_id: "compression",
} as const;

function fixture(name: string): Buffer {
  return readFileSync(
    new URL(`./compressors/fixtures/${name}`, import.meta.url),
  );
}

describe("compressor registry", () => {
  it("keeps a conservative mixed-format fallback and counts UTF-8 bytes", () => {
    const code = "const value = 123;\n".repeat(100);
    const oldEstimate = Math.ceil(code.length / 4);
    expect(approximateTokenCounter.count(code) / oldEstimate).toBeCloseTo(
      4 / 3,
      2,
    );
    expect(approximateTokenCounter.count("café 🍎")).toBe(4);
    expect(approximateTokenCounter.count("界".repeat(30))).toBe(30);
  });
  it("tracks frozen real tokenizer counts separately for code and prose", () => {
    const corpus = JSON.parse(fixture("token-calibration.json").toString()) as {
      samples: { kind: "code" | "prose"; text: string; tokens: number }[];
    };
    for (const kind of ["code", "prose"] as const) {
      const samples = corpus.samples.filter((sample) => sample.kind === kind);
      const actual = samples.reduce((sum, sample) => sum + sample.tokens, 0);
      const estimate = samples.reduce(
        (sum, sample) => sum + approximateTokenCounter.count(sample.text, kind),
        0,
      );
      // Independently calibrated corpus totals stay conservative and within 10%.
      expect(estimate).toBeGreaterThanOrEqual(actual);
      expect(estimate / actual).toBeLessThan(1.1);
      const previous = samples.reduce(
        (sum, sample) => sum + approximateTokenCounter.count(sample.text),
        0,
      );
      expect(Math.abs(estimate - actual)).toBeLessThan(
        Math.abs(previous - actual),
      );
    }
  });

  it("selects code and prose rates from evidence metadata", () => {
    const record = {
      kind: "source",
      source: { type: "file", path: "src/a.ts" },
    } as Parameters<typeof tokenContentKind>[0];
    expect(tokenContentKind(record)).toBe("code");
    expect(
      tokenContentKind({
        ...record,
        source: {
          ...record.source,
          type: "file",
          path: "README.md",
          start_line: 1,
          end_line: 1,
        },
      }),
    ).toBe("prose");
    expect(tokenContentKind({ ...record, kind: "doc" })).toBe("prose");
    expect(
      tokenContentKind({ ...record, kind: "tool_output" }),
    ).toBeUndefined();
  });
  let project: string;
  let store: EvidenceStore;
  let registry: CompressorRegistry;
  beforeEach(() => {
    project = mkdtempSync(join(tmpdir(), "agenthead-compression-"));
    store = new EvidenceStore(project);
    registry = new CompressorRegistry(store);
  });
  afterEach(() => {
    store.close();
    rmSync(project, { recursive: true, force: true, maxRetries: 10 });
  });

  it.each([
    [
      "duplicates",
      "worker-retry.txt",
      "Socket closed before handshake completed",
    ],
    ["logs", "npm-install.log.txt", "fatal error: catalog_types.h"],
    ["logs", "node-stack.txt", "RangeError: Maximum call stack size exceeded"],
    [
      "logs",
      "python-stack.txt",
      "RecursionError: maximum recursion depth exceeded",
    ],
    [
      "test-output",
      "vitest.txt",
      "AssertionError: expected 'Muller' to be 'Müller'",
    ],
    ["test-output", "pytest.txt", "1 failed, 23 passed in 0.31s"],
    ["diffs", "large-diff.txt", "@@ -24,17 +24,17 @@"],
  ])("round-trips %s evidence from %s", (name, file, diagnostic) => {
    const raw = fixture(file);
    const record = store.put({ ...metadata, kind: "tool_output", raw });
    const compressor = registry.compressors.find((entry) =>
      entry.applies(record),
    )!;
    expect(compressor.name).toBe(name);
    const result = registry.compress(record);
    expect(result).toEqual(compressor.compress(record));
    expect(result.view).toContain(diagnostic);
    expect(result.view.length).toBeLessThan(raw.toString().length);
    expect(result.savedTokens).toBe(
      approximateTokenCounter.count(raw.toString()) -
        approximateTokenCounter.count(result.view),
    );
    expect(result.savedTokens).toBeGreaterThan(0);
    expect(
      store.recover(result.handle, { compressor: name, taskId: "round-trip" }),
    ).toEqual(raw);
    expect(store.recoveryStats()).toEqual({
      byCompressor: [{ compressor: name, count: 1 }],
      byTask: [{ taskId: "round-trip", count: 1 }],
    });
    expect(store.get(record.id)).toEqual(record);
  });

  it("keeps the original when no format can shorten it", () => {
    const content = "\uFEFFRésumé\r\nNo changes.\r\n";
    const record = store.put({ ...metadata, kind: "doc", content });
    for (const compressor of registry.compressors) {
      const { view, handle, savedTokens } = compressor.compress(record);
      expect(view).toBe(content);
      expect(savedTokens).toBe(0);
      expect(store.recover(handle)).toEqual(Buffer.from(content));
    }
  });

  it("uses the supplied token counter and the store's filtered text", () => {
    const record = store.put({
      ...metadata,
      kind: "test_result",
      content:
        "✓ detailed passing test name 10ms\n".repeat(3) +
        "password=veryPrivateValue\n",
    });
    const counter = { count: (text: string) => text.length };
    const { view, handle, savedTokens } = new CompressorRegistry(
      store,
      counter,
    ).compress({ ...record, kind: "doc", content: "caller-side edits" });
    expect(view).toContain("[3 passing lines]");
    expect(view).toContain("[REDACTED:credential]");
    expect(savedTokens).toBe(record.content!.length - view.length);
    expect(store.recover(handle)).toEqual(Buffer.from(record.content!));
    expect(approximateTokenCounter.count("12345")).toBe(2);
    expect(approximateTokenCounter.count("")).toBe(0);
  });

  it("preserves a patch embedded in a failed assertion", () => {
    const tests = fixture("vitest.txt").toString();
    const patch = fixture("large-diff.txt").toString();
    const raw = Buffer.from(tests.replace("Expected:", patch + "Expected:"));
    const record = store.put({ ...metadata, kind: "tool_output", raw });
    const result = registry.compress(record);
    expect(result.view).toContain(patch);
    expect(result.view.length).toBeLessThan(raw.toString().length);
    expect(store.recover(result.handle)).toEqual(raw);
  });

  it.each([Buffer.from([0xff]), Buffer.from("ab\0cd")])(
    "declines non-text evidence",
    (raw) => {
      const record = store.put({ ...metadata, kind: "tool_output", raw });
      expect(
        registry.compressors.some((compressor) => compressor.applies(record)),
      ).toBe(false);
      expect(() => registry.compress(record)).toThrow("UTF-8 text");
    },
  );
});
