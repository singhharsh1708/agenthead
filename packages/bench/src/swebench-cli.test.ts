import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runCli } from "./cli.js";
import { fakeHelper, newCalls } from "./swebench-fake.js";

let root: string;
let out: ReturnType<typeof vi.spyOn>;
let written: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "swebench-cli-"));
  written = "";
  out = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    written += String(chunk);
    return true;
  });
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

const swebench = (args: string[], ids = ["a__a-1", "b__b-2"]) =>
  runCli(["swebench", ...args], {
    swebenchHelper: fakeHelper(root, ids, newCalls()),
  });

describe("agenthead-bench swebench run", () => {
  it("runs the gold validation agent on named instances and prints the report", async () => {
    await swebench([
      "run",
      "--agent",
      "gold",
      "--instances",
      "a__a-1,b__b-2",
      "--out-dir",
      join(root, "run"),
    ]);
    expect(written).toContain("# SWE-bench Verified");
    expect(written).toContain("| gold-oracle/baseline | 2 | 2 | 2 | 100.0% |");
    const files = await readdir(join(root, "run"));
    expect(files).toEqual(
      expect.arrayContaining(["attempts.jsonl", "report.json", "report.md"]),
    );
    const meta = JSON.parse(
      await readFile(join(root, "run", "run.json"), "utf8"),
    );
    expect(meta).toMatchObject({
      label: "gold-oracle",
      agent: "gold",
      arms: ["baseline", "agenthead"],
    });
    out.mockRestore();
  });

  it("an empty patch is unresolved", async () => {
    await swebench([
      "run",
      "--agent",
      "empty",
      "--instances",
      "a__a-1",
      "--arms",
      "baseline",
      "--label",
      "empty",
      "--out-dir",
      join(root, "run"),
    ]);
    expect(written).toContain("| empty/baseline | 1 | 1 | 0 | 0.0% |");
  });

  it("samples when no instances are named, with the seed passed to the helper", async () => {
    await swebench([
      "run",
      "--agent",
      "touch",
      "--sample",
      "2",
      "--seed",
      "9",
      "--arms",
      "agenthead",
      "--out-dir",
      join(root, "run"),
    ]);
    const meta = JSON.parse(
      await readFile(join(root, "run", "run.json"), "utf8"),
    );
    expect(meta.seed).toBe(9);
  });

  it("collects patches without grading, then grades and reports from the directory", async () => {
    const dir = join(root, "run");
    await swebench([
      "run",
      "--agent",
      "gold",
      "--instances",
      "a__a-1",
      "--no-grade",
      "--out-dir",
      dir,
    ]);
    expect(written).not.toContain("SWE-bench Verified");
    expect(await readdir(dir)).not.toContain("report.json");
    await swebench(["grade", "--out-dir", dir], ["a__a-1"]);
    expect(written).toContain("| gold-oracle/agenthead | 1 | 1 | 1 |");

    written = "";
    const merged = join(root, "merged.json");
    await swebench(["report", "--run-dir", dir, "--out", merged]);
    expect(written).toContain("# SWE-bench Verified");
    expect(JSON.parse(await readFile(merged, "utf8")).records).toHaveLength(2);
  });

  it("rejects what cannot work, before any work", async () => {
    const dir = ["--out-dir", join(root, "run")];
    await expect(
      swebench(["run", "--agent", "claude", "--budget-usd", "1", ...dir]),
    ).rejects.toThrow("swebench supports --agent team or single");
    await expect(swebench(["run", "--agent", "fake", ...dir])).rejects.toThrow(
      "swebench supports",
    );
    await expect(
      swebench(["run", "--agent", "gold", "--arms", "pack", ...dir]),
    ).rejects.toThrow("--arms must list baseline and/or agenthead");
    await expect(
      swebench(["run", "--agent", "gold", "--require-repro", ...dir]),
    ).rejects.toThrow("--require-repro needs --agent team");
    await expect(
      swebench(["run", "--agent", "gold", "--localize", "x", ...dir]),
    ).rejects.toThrow("--localize must be graph");
    await expect(swebench(["report"])).rejects.toThrow("--run-dir");
    await expect(swebench(["frobnicate"])).rejects.toThrow(
      "swebench run|grade|report",
    );
  });

  it("keeps swebench-only options and agents off the ordinary run command", async () => {
    await expect(runCli(["run", "--sample", "3"])).rejects.toThrow(
      "--sample applies only to the swebench command",
    );
    await expect(runCli(["run", "--agent", "gold"])).rejects.toThrow(
      "--agent gold applies only to the swebench command",
    );
    await expect(runCli(["run", "--localize", "graph"])).rejects.toThrow(
      "--localize applies only to the swebench command",
    );
  });

  it("documents itself in --help", async () => {
    await runCli(["--help"]);
    expect(written).toContain("agenthead-bench swebench run");
    expect(written).toContain("--require-repro");
  });
});
