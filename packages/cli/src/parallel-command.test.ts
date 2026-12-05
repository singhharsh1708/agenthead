import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, expect, it } from "vitest";
import { run } from "./cli.js";

let directory: string;
let repo: string;
let planFile: string;
function git(...args: string[]): string {
  return execFileSync(
    "git",
    ["-c", "commit.gpgSign=false", "-c", "core.hooksPath=/dev/null", ...args],
    { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  ).trim();
}
const worker = `
  const fs = require('node:fs');
  const path = require('node:path');
  let prompt = '';
  process.stdin.on('data', chunk => prompt += chunk);
  process.stdin.on('end', () => {
    if (!prompt.includes('File ownership') || process.env.CORTEX_MODEL !== 'fake-model' || process.env.CORTEX_EFFORT !== 'low') process.exit(7);
    fs.writeFileSync(path.basename(process.cwd()) + '.txt', 'fake implementation');
  });
`;
function plan(overrides: Record<string, unknown> = {}): void {
  writeFileSync(
    planFile,
    JSON.stringify({
      model: "fake-model",
      effort: "low",
      command: [process.execPath, "-e", worker],
      parts: ["a", "b", "c"].map((id) => ({
        id,
        prompt: `Implement ${id}`,
        ownedPaths: [`${id}.txt`],
      })),
      ...overrides,
    }),
  );
}
async function cortex(args: string[]) {
  let stdout = "";
  let stderr = "";
  const code = await run(args, {
    cwd: repo,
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
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "cortex-parallel-cli-"));
  repo = join(directory, "repo");
  planFile = join(directory, "plan.json");
  mkdirSync(repo);
  git("init", "-b", "main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  writeFileSync(join(repo, "seed.txt"), "seed");
  git("add", ".");
  git("commit", "-m", "Initial");
  plan();
});
afterEach(() => rmSync(directory, { recursive: true, force: true }));

it("registers cortex parallel and runs a three-part JSON plan with a fake executable", async () => {
  const result = await cortex(["parallel", planFile, "--json"]);
  expect(result.code).toBe(0);
  expect(result.stderr).toBe("");
  expect(JSON.parse(result.stdout)).toMatchObject({
    status: "merged",
    merged: ["a", "b", "c"],
    cleanupErrors: [],
  });
  for (const id of ["a", "b", "c"])
    expect(readFileSync(join(repo, `${id}.txt`), "utf8")).toBe(
      "fake implementation",
    );
  expect(
    git("worktree", "list", "--porcelain").match(/^worktree /gm),
  ).toHaveLength(1);
});
it("prints part failures and exits nonzero with a structured report", async () => {
  plan({
    command: [
      process.execPath,
      "-e",
      "process.stderr.write('fake error'); process.exit(4)",
    ],
  });
  const result = await cortex(["parallel", planFile, "--json"]);
  expect(result.code).toBe(1);
  const report = JSON.parse(result.stdout);
  expect(report.status).toBe("failed");
  expect(report.parts[0].error).toContain("fake error");
  expect(report.merged).toEqual([]);
  expect(JSON.parse(result.stderr).error).toContain("Parallel run failed");
  expect(existsSync(join(repo, "a.txt"))).toBe(false);
});
it("rejects an overlapping split as a usage error without changing the repository", async () => {
  plan({
    parts: [
      { id: "a", prompt: "a", ownedPaths: ["src/**"] },
      { id: "b", prompt: "b", ownedPaths: ["src/new.ts"] },
    ],
  });
  const result = await cortex(["parallel", planFile]);
  expect(result.code).toBe(2);
  expect(result.stderr).toContain("Overlapping ownership");
  expect(result.stdout).toBe("");
  expect(git("branch", "--list")).toBe("* main");
});
it.each([
  {},
  { model: "m", command: "shell command", parts: [] },
  { model: "m", command: ["node"], parts: [], concurrency: 0 },
  { model: "m", command: ["node"], parts: [], effort: "unsupported" },
  { model: "m", command: ["node"], parts: [], timeoutMs: 2 ** 31 },
  {
    model: "m",
    command: ["node"],
    parts: [{ id: "x", prompt: "x", ownedPaths: [42] }],
  },
])("rejects a malformed plan %j", async (value) => {
  writeFileSync(planFile, JSON.stringify(value));
  const result = await cortex(["parallel", planFile, "--json"]);
  expect(result.code).toBe(2);
  expect(JSON.parse(result.stderr).error).toBeTruthy();
});
it("rejects invalid JSON and missing plan arguments", async () => {
  writeFileSync(planFile, "{");
  expect((await cortex(["parallel", planFile])).stderr).toContain("valid JSON");
  expect((await cortex(["parallel"])).code).toBe(2);
});
it("includes the separate command in help", async () => {
  const result = await cortex(["parallel", "--help"]);
  expect(result.code).toBe(0);
  expect(result.stdout).toContain("parallel <plan.json>");
});
