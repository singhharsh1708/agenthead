import {
  executablePath,
  executionFixture,
  symlinkSync,
  writeNodeLauncher,
} from "../../../test/helpers.js";
import { spawn } from "node:child_process";
import fs, {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { approximateTokenCounter, EvidenceStore } from "@agenthead/core";
import { GraphStore } from "@agenthead/graph";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { run } from "./cli.js";

const bin = fileURLToPath(new URL("../bin/agenthead.js", import.meta.url));
const fakeServer = fileURLToPath(
  new URL("../../graph/test-fixtures/fake-lsp-server.mjs", import.meta.url),
);
const awsKey = "AKIA" + "FAKE".repeat(4);

interface Result {
  code: number | null;
  stdout: string;
  stderr: string;
  raw: Buffer;
}

let project: string;

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), "agenthead-cli-"));
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true, maxRetries: 10 });
});

/**
 * Run the CLI in-process against the temp project, with `input` as stdin.
 * Most tests use this: it is the real code on a real store, without paying for
 * a Node start-up per call. The binary itself is covered at the end.
 */
async function agenthead(
  args: string[],
  input?: string | Buffer,
  cwd = project,
): Promise<Result> {
  const out: Buffer[] = [];
  const err: Buffer[] = [];
  const stdin = Object.assign(
    Readable.from(input === undefined ? [] : [Buffer.from(input)]),
    { isTTY: false },
  );
  const code = await run(args, {
    cwd,
    stdin,
    stdout: { write: (chunk) => out.push(Buffer.from(chunk)) },
    stderr: { write: (chunk) => err.push(Buffer.from(chunk)) },
  });
  const raw = Buffer.concat(out);
  return {
    code,
    stdout: raw.toString("utf8"),
    stderr: Buffer.concat(err).toString("utf8"),
    raw,
  };
}

/** Run the built `bin/agenthead.js` as a child process, as a user would. */
function spawnBin(args: string[], input?: string): Promise<Result> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [bin, ...args], {
      cwd: project,
      env: { PATH: dirname(process.execPath) },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      const raw = Buffer.concat(out);
      resolve({
        code,
        stdout: raw.toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
        raw,
      });
    });
    child.stdin.end(input);
  });
}

async function json<T = Record<string, unknown>>(
  args: string[],
  input?: string | Buffer,
): Promise<T> {
  const result = await agenthead([...args, "--json"], input);
  expect(result.stderr).toBe("");
  expect(result.code).toBe(0);
  return JSON.parse(result.stdout) as T;
}

function write(name: string, content: string | Buffer): void {
  mkdirSync(dirname(join(project, name)), { recursive: true });
  writeFileSync(join(project, name), content);
}

describe("agenthead init", () => {
  it("creates the store and is safe to repeat", async () => {
    const first = await agenthead(["init"]);
    expect(first.code).toBe(0);
    expect(first.stdout).toContain("Initialized");
    expect(existsSync(join(project, ".agenthead", "agenthead.db"))).toBe(true);

    const second = await agenthead(["init"]);
    expect(second.code).toBe(0);
    expect(second.stdout).toContain("Already initialized");
  });

  it("reports whether it created the store with --json", async () => {
    const first = await json(["init"]);
    expect(first.created).toBe(true);
    expect(first.path).toMatch(/\.agenthead$/);
    expect((await json(["init"])).created).toBe(false);
  });

  it("rejects arguments", async () => {
    const result = await agenthead(["init", "extra"]);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("takes no arguments");
  });
});

describe("before init", () => {
  it.each([
    ["ingest", "a.txt"],
    ["pack", "--task", "x", "--budget", "10"],
    ["recover", `sha256:${"a".repeat(64)}:0:1`],
    ["stats"],
    ["decision", "list"],
    ["task", "add", "x"],
  ])("%s asks for agenthead init and creates nothing", async (...args) => {
    write("a.txt", "hello");
    const result = await agenthead(args);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("agenthead init");
    expect(existsSync(join(project, ".agenthead"))).toBe(false);
  });
});

describe("agenthead ingest", () => {
  beforeEach(async () => {
    await agenthead(["init"]);
  });

  it("stores a file as a source, redacts secrets and returns a recovery handle", async () => {
    write("src/app.ts", `const key = "${awsKey}";\nexport {};\n`);
    const stored = await json<{
      id: string;
      kind: string;
      handle: string;
      redacted: boolean;
    }>(["ingest", "src/app.ts"]);
    expect(stored.kind).toBe("source");
    expect(stored.redacted).toBe(true);

    const recovered = await agenthead(["recover", stored.handle]);
    expect(recovered.stdout).toContain("[REDACTED:aws-access-key]");
    expect(recovered.stdout).not.toContain(awsKey);
  });

  it("stores piped stdin as a tool_output, with or without '-'", async () => {
    const log = "npm test\n2 failed\n";
    const explicit = await json<{ kind: string; handle: string }>(
      ["ingest", "-"],
      log,
    );
    const implicit = await json<{ kind: string; handle: string }>(
      ["ingest"],
      log,
    );
    expect(explicit.kind).toBe("tool_output");
    expect(implicit.kind).toBe("tool_output");
    expect((await agenthead(["recover", explicit.handle])).stdout).toBe(log);
  });

  it("applies the secret filter to piped output", async () => {
    const stored = await json<{ handle: string; redacted: boolean }>(
      ["ingest", "-"],
      `token ${awsKey}\n`,
    );
    expect(stored.redacted).toBe(true);
    const recovered = await agenthead(["recover", stored.handle]);
    expect(recovered.stdout).not.toContain(awsKey);
    const text = await agenthead(["ingest", "-"], `token ${awsKey}\n`);
    expect(text.stdout).toContain("Secrets were redacted");
  });

  it("prints a readable summary without --json", async () => {
    const result = await agenthead(["ingest", "-"], "hello\n");
    expect(result.code).toBe(0);
    expect(result.stdout).toMatch(/^Stored [\w-]+ \(tool_output, 6 bytes\)/);
    expect(result.stdout).toMatch(/agenthead recover sha256:[a-f0-9]{64}:0:6/);
  });

  it("takes the kind from --kind", async () => {
    write("notes.md", "decided to use sqlite\n");
    expect(
      (await json(["ingest", "notes.md", "--kind", "decision"])).kind,
    ).toBe("decision");
    expect((await json(["ingest", "-", "--kind", "error"], "boom")).kind).toBe(
      "error",
    );
    const raw = await json(["ingest", "notes.md", "--kind", "tool_output"]);
    expect(raw.kind).toBe("tool_output");
  });

  it("archives a binary file only as raw bytes", async () => {
    const bytes = Buffer.from([0, 1, 2, 255, 254]);
    write("blob.bin", bytes);
    const refused = await agenthead(["ingest", "blob.bin"]);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain("not UTF-8 text");
    expect(refused.stderr).toContain("--kind tool_output");

    const stored = await json<{ handle: string }>([
      "ingest",
      "blob.bin",
      "--kind",
      "tool_output",
    ]);
    expect(
      (await agenthead(["recover", stored.handle])).raw.equals(bytes),
    ).toBe(true);
  });

  it("fails clearly on bad input", async () => {
    write("secrets/.env", "TOKEN=1\n");
    mkdirSync(join(project, "dir"));
    const cases: [string[], string | undefined, number, string][] = [
      [["ingest", "missing.txt"], undefined, 1, "File not found: missing.txt"],
      [["ingest", "dir"], undefined, 1, "is a directory"],
      [["ingest", "secrets/.env"], undefined, 1, "is excluded"],
      [["ingest", "../outside.txt"], undefined, 1, "outside.txt"],
      [["ingest", "-"], "", 1, "No input on stdin"],
      [["ingest", "a", "b"], undefined, 2, "takes one file"],
      [["ingest", "-", "--kind", "nope"], "x", 2, "Unknown --kind"],
    ];
    for (const [args, input, code, message] of cases) {
      const result = await agenthead(args, input ?? "");
      expect(result.code, args.join(" ")).toBe(code);
      expect(result.stderr, args.join(" ")).toContain(message);
      expect(result.stdout).toBe("");
    }
  });

  it("refuses a file outside the project even through a symlink", async () => {
    const outside = mkdtempSync(join(tmpdir(), "agenthead-outside-"));
    try {
      writeFileSync(join(outside, "private.txt"), "not yours");
      symlinkSync(join(outside, "private.txt"), join(project, "link.txt"));
      const result = await agenthead(["ingest", "link.txt"]);
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("outside the project");
    } finally {
      rmSync(outside, { recursive: true, force: true, maxRetries: 10 });
    }
  });

  it("checks excluded, outside and symlinked paths before reading their bytes", async () => {
    const outside = mkdtempSync(join(tmpdir(), "agenthead-outside-"));
    writeFileSync(join(outside, "private.bin"), Buffer.from([0, 255]));
    write(".env", Buffer.from([0, 255]));
    symlinkSync(join(outside, "private.bin"), join(project, "link.bin"));
    symlinkSync(join(project, ".env"), join(project, "env-link.bin"));
    const read = vi.spyOn(fs, "readFileSync");
    syncBuiltinESMExports();
    try {
      for (const [path, message] of [
        [join(outside, "private.bin"), "outside the project"],
        ["link.bin", "outside the project"],
        [".env", "is excluded"],
        ["env-link.bin", "is excluded"],
        [".agenthead/agenthead.db", "inside the evidence store"],
      ]) {
        read.mockClear();
        const result = await agenthead(["ingest", path!]);
        expect(result.code).toBe(1);
        expect(result.stderr).toContain(message);
        expect(result.stdout).toBe("");
        expect(read).not.toHaveBeenCalled();
      }
    } finally {
      read.mockRestore();
      syncBuiltinESMExports();
      rmSync(outside, { recursive: true, force: true, maxRetries: 10 });
    }
  });
});

interface PackJson {
  taskClass: string;
  outputStyle: string;
  budget: number;
  usedTokens: number;
  savedTokens: number;
  omitted: number;
  noop: boolean;
  noopReason?: string;
  candidateTokens: number;
  pinnedOverflow: number;
  skippedStale: number;
  items: {
    id: string;
    kind: string;
    mode: string;
    text?: string;
    handle?: string;
    tokens: number;
    source?: {
      type: "file";
      path: string;
      start_line: number;
      end_line: number;
    };
  }[];
}

describe("agenthead pack", () => {
  beforeEach(async () => {
    await agenthead(["init"]);
  });

  it.each([false, true])(
    "uses dependency ranking only with an existing graph (indexed=%s)",
    async (indexed) => {
      write("entry.ts", 'import "./near";\n');
      const sources = [
        {
          id: "a-unrelated",
          path: "ranking.ts",
          content: "// ranking\nexport const other = 1;\n",
        },
        {
          id: "z-dependency",
          path: "near.ts",
          content: "// ranking\nexport const near = 1;\n",
        },
      ];
      const store = new EvidenceStore(project);
      try {
        for (const source of sources) {
          write(source.path, source.content);
          store.put({
            id: source.id,
            kind: "source",
            content: source.content,
            source: {
              type: "file",
              path: source.path,
              start_line: 1,
              end_line: 2,
            },
            provenance: "observed",
            produced_by: "test",
            task_id: "ranking",
            extracted_at: "2026-01-01T00:00:00Z",
          });
        }
      } finally {
        store.close();
      }
      if (indexed) {
        const graph = new GraphStore(project);
        try {
          await graph.index();
        } finally {
          graph.close();
        }
      }
      const budget = approximateTokenCounter.count(sources[1]!.content);
      const pack = await json<PackJson>([
        "pack",
        "--task",
        "Refactor entry.ts ranking",
        "--budget",
        String(budget),
      ]);
      expect(
        pack.items
          .filter((item) => item.mode === "full")
          .map((item) => item.id),
      ).toEqual([indexed ? "z-dependency" : "a-unrelated"]);
      expect(pack.omitted).toBe(1);
      expect(pack.usedTokens).toBeLessThanOrEqual(budget);
      expect(existsSync(join(project, ".agenthead/graph.db"))).toBe(indexed);
    },
  );

  it.each(["text", "directory", "outside symlink"])(
    "packs without graph scoring when graph.db is %s",
    async (corruption) => {
      write("ranking.ts", "export const ranking = 1;\n");
      write("other.ts", "export const ranking = 2;\n");
      await agenthead(["ingest", "ranking.ts"]);
      await agenthead(["ingest", "other.ts"]);
      const args = [
        "pack",
        "--task",
        "Refactor entry.ts ranking",
        "--budget",
        "8",
      ];
      const fallback = await json<PackJson>(args);
      expect(fallback.noop).toBe(false);
      expect(fallback.items).toHaveLength(2);
      const path = join(project, ".agenthead/graph.db");
      const outside = mkdtempSync(
        join(tmpdir(), "agenthead-cli-graph-target-"),
      );
      const target = join(outside, "graph.db");
      try {
        if (corruption === "directory") mkdirSync(path);
        else if (corruption === "outside symlink") {
          writeFileSync(target, "unchanged");
          symlinkSync(target, path);
        } else writeFileSync(path, "not a SQLite database");
        expect(await json<PackJson>(args)).toEqual(fallback);
        if (corruption === "outside symlink")
          expect(readFileSync(target, "utf8")).toBe("unchanged");
      } finally {
        rmSync(outside, { recursive: true, force: true, maxRetries: 10 });
      }
    },
  );

  it("prints the evidence that matches the task", async () => {
    write("auth.ts", "export function login() { return token; }\n");
    write("billing.ts", "export function invoice() { return total; }\n");
    await agenthead(["ingest", "auth.ts"]);
    await agenthead(["ingest", "billing.ts"]);
    await agenthead(["ingest", "-"], "login failed: bad token\n");

    const result = await agenthead([
      "pack",
      "--task",
      "fix the login bug",
      "--budget",
      "500",
    ]);
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("function login()");
    expect(result.stdout).toContain("login failed: bad token");
    expect(result.stdout).not.toContain("invoice");
    expect(result.stdout).toMatch(/Used \d+ of 500 tokens; task class bug_fix/);
  });

  it("prints no pack without --budget when the matching files are small", async () => {
    write("auth.ts", "export function login() { return token; }\n");
    await agenthead(["ingest", "auth.ts"]);
    const task = "fix the login bug";
    const result = await agenthead(["pack", "--task", task]);
    expect(result.code).toBe(0);
    expect(result.stdout).toMatch(
      /^No pack: the matching files hold \d+ tokens, under the 6000-token threshold, so read them directly, or pass --budget to pack them anyway\.\nTask class bug_fix; output style concise\.\n$/,
    );
    const pack = await json<PackJson>(["pack", "--task", task]);
    expect(pack).toMatchObject({
      noop: true,
      noopReason: "small",
      budget: 1000,
      usedTokens: 0,
      omitted: 0,
      items: [],
    });
    expect(pack.candidateTokens).toBeGreaterThan(0);
    const forced = await json<PackJson>([
      "pack",
      "--task",
      task,
      "--budget",
      "500",
    ]);
    expect(forced).toMatchObject({ noop: false, budget: 500 });
    expect(forced).not.toHaveProperty("noopReason");
    expect(forced.items).toHaveLength(1);
  });

  it("packs small evidence without --budget when some of it is not a file", async () => {
    write("auth.ts", "export function login() { return token; }\n");
    await agenthead(["ingest", "auth.ts"]);
    await agenthead(["ingest", "-"], "login failed: bad token\n");
    const task = "fix the login bug";
    const pack = await json<PackJson>(["pack", "--task", task]);
    expect(pack).toMatchObject({ noop: false, budget: 1000, omitted: 0 });
    expect(pack.items.map((item) => item.kind).sort()).toEqual([
      "source",
      "tool_output",
    ]);
    expect((await agenthead(["pack", "--task", task])).stdout).toMatch(
      /Used \d+ of 1000 tokens; task class bug_fix/,
    );
  });

  it("prints no pack without --budget when the task names the files it would keep", async () => {
    write("auth.ts", "export function login() { return token; }\n");
    write("notes.md", "Notes on the login flow and its history.\n".repeat(700));
    await agenthead(["ingest", "auth.ts"]);
    await agenthead(["ingest", "notes.md"]);
    const pack = await json<PackJson>([
      "pack",
      "--task",
      "fix login in auth.ts",
    ]);
    expect(pack).toMatchObject({
      noop: true,
      noopReason: "named_files",
      items: [],
    });
    expect(pack.candidateTokens).toBeGreaterThanOrEqual(6000);
    expect(
      (await agenthead(["pack", "--task", "fix login in auth.ts"])).stdout,
    ).toContain(
      "No pack: all AgentHead would keep in full is files the task names",
    );
    // Without the file name, the same evidence is packed within 1,000 tokens.
    const packed = await json<PackJson>(["pack", "--task", "fix login"]);
    expect(packed).toMatchObject({ noop: false, budget: 1000 });
    expect(packed.usedTokens).toBeLessThanOrEqual(1000);
  });

  it("gives machine-readable output with --json", async () => {
    await agenthead(["ingest", "-"], "login failed\n");
    const pack = await json<PackJson>([
      "pack",
      "--task",
      "fix login",
      "--budget",
      "100",
    ]);
    expect(pack).toMatchObject({
      taskClass: "bug_fix",
      budget: 100,
      omitted: 0,
      // The one match fits, so it is sent in full: a pack, not a noop.
      noop: false,
      skippedStale: 0,
    });
    expect(pack.usedTokens).toBeGreaterThan(0);
    expect(pack.items).toHaveLength(1);
    expect(pack.items[0]).toMatchObject({
      kind: "tool_output",
      mode: "full",
      text: "login failed\n",
    });
  });

  it("keeps within the budget and lists what it left out", async () => {
    await agenthead(["ingest", "-"], "login " + "a".repeat(40) + "\n"); // 12 tokens
    await agenthead(["ingest", "-"], "login " + "b".repeat(400) + "\n"); // 102 tokens
    const pack = await json<PackJson>([
      "pack",
      "--task",
      "login",
      "--budget",
      "20",
    ]);
    expect(pack.usedTokens).toBeLessThanOrEqual(20);
    expect(pack.omitted).toBe(1);
    expect(pack.noop).toBe(false);
    expect(pack.items.map((item) => item.mode).sort()).toEqual([
      "full",
      "omitted",
    ]);
    const text = await agenthead(["pack", "--task", "login", "--budget", "20"]);
    expect(text.stdout.trimEnd()).toMatch(
      /\[omitted over budget: [\w-]+; full text: agenthead recover sha256:/,
    );
    expect(text.stdout).not.toContain("b".repeat(400));
  });

  it("recovers the original behind a view or an omitted handle", async () => {
    // A retry loop folds into a short view; unique text cannot be compressed.
    const retries = "worker: connection refused, retrying\n".repeat(300);
    const unique = Array.from(
      { length: 150 },
      (_, i) => `row ${i} deploy ${i * 7919}\n`,
    ).join("");
    await agenthead(["ingest", "-"], retries);
    await agenthead(["ingest", "-"], unique);
    const pack = await json<PackJson>([
      "pack",
      "--task",
      "worker deploy",
      "--budget",
      "150",
    ]);
    expect(pack.usedTokens).toBeLessThanOrEqual(150);
    const view = pack.items.find((item) => item.mode === "view");
    const omitted = pack.items.find((item) => item.mode === "omitted");
    expect(view).toBeDefined();
    expect(omitted).toBeDefined();
    expect(pack.savedTokens).toBeGreaterThan(0);
    expect(pack.omitted).toBe(1);

    const viewed = await agenthead(["recover", view!.handle!]);
    expect(viewed.stdout).toBe(retries);
    const left = await agenthead(["recover", omitted!.handle!]);
    expect(left.stdout).toBe(unique);

    const stats = await json<StatsJson>(["stats"]);
    expect(stats.tokensSaved).toBe(pack.savedTokens);
    expect(stats).toMatchObject({ packs: 1, recoveries: 2 });
  });

  it.each(["README.md", "-"])(
    "keeps an oversized doc ingested from %s within the pack budget",
    async (target) => {
      const content = Array.from(
        { length: 100 },
        (_, i) =>
          `Section ${i}: The origin callback must return false to disable CORS headers.\n`,
      ).join("");
      write("README.md", content);
      const stored = await json<{ id: string; kind: string; handle: string }>(
        ["ingest", target, "--kind", "doc"],
        target === "-" ? content : undefined,
      );
      expect(stored.kind).toBe("doc");
      const args = [
        "pack",
        "--task",
        "When the origin callback returns false, answer 403",
        "--budget",
        "1500",
      ];
      const pack = await json<PackJson>(args);
      expect(pack.candidateTokens).toBeGreaterThan(1500);
      expect(pack.usedTokens).toBeGreaterThan(0);
      expect(pack.usedTokens).toBeLessThanOrEqual(1500);
      expect(pack.pinnedOverflow).toBe(0);
      expect(pack.items).toHaveLength(1);
      expect(pack.items[0]).toMatchObject({
        id: stored.id,
        kind: "doc",
        mode: "view",
        handle: stored.handle,
      });
      const text = await agenthead(args);
      expect(text.code).toBe(0);
      expect(text.stderr).toBe("");
      expect(text.stdout).toContain("compressed view");
      expect((await agenthead(["recover", stored.handle])).stdout).toBe(
        content,
      );
    },
  );

  it("warns when pinned evidence alone exceeds the budget", async () => {
    await agenthead(
      ["ingest", "-", "--kind", "error"],
      "login " + "x".repeat(400),
    );
    const result = await agenthead([
      "pack",
      "--task",
      "login",
      "--budget",
      "10",
    ]);
    expect(result.code).toBe(0);
    expect(result.stderr).toMatch(
      /warning: pinned evidence .* exceeds the budget by \d+ tokens/,
    );
    const pack = JSON.parse(
      (await agenthead(["pack", "--task", "login", "--budget", "10", "--json"]))
        .stdout,
    ) as PackJson;
    expect(pack.pinnedOverflow).toBeGreaterThan(0);
  });

  it("prints pinned failures and exact source ranges first with --edit-context", async () => {
    write("cache.ts", "export const cache = 2;\n");
    await agenthead(["ingest", "cache.ts"]);
    const failure = "FAIL cache: expected 3, received 2\n";
    await agenthead(["ingest", "-", "--kind", "test_result"], failure);
    const args = [
      "pack",
      "--task",
      "Fix cache.ts",
      "--budget",
      "1000",
      "--edit-context",
    ];
    const pack = await json<PackJson>(args);
    expect(pack).toMatchObject({
      taskClass: "bug_fix",
      outputStyle: "concise",
      noop: false,
    });
    expect(pack.items[0]).toMatchObject({
      kind: "test_result",
      text: failure,
      mode: "full",
    });
    expect(pack.items[1]).toMatchObject({
      kind: "source",
      mode: "full",
      source: { type: "file", path: "cache.ts", start_line: 1, end_line: 1 },
    });
    const result = await agenthead(args);
    expect(result.code).toBe(0);
    expect(result.stdout.indexOf(failure)).toBeLessThan(
      result.stdout.indexOf("likely edit: cache.ts:1-1"),
    );
    expect(result.stdout.split(failure)).toHaveLength(2);
    expect(result.stdout).toContain("output style concise");
    const defaultPack = await json<PackJson>(args.slice(0, -1));
    for (const item of defaultPack.items)
      expect(item).not.toHaveProperty("source");
  });

  it("lays the pack out at the edges and ends on the task with --layout edges", async () => {
    for (const name of ["a", "b", "c", "d", "e"]) {
      write(`${name}.md`, `# ${name}\nretry budget notes ${name}\n`);
      await agenthead(["ingest", `${name}.md`]);
    }
    const args = ["pack", "--task", "retry budget", "--budget", "5000"];
    const edges = await json<
      PackJson & {
        layout: string;
        positions: { id: string; position: number }[];
        task: string;
        recite?: string;
      }
    >([...args, "--layout", "edges"]);
    expect(edges.layout).toBe("edges");
    expect(edges.task).toBe("retry budget");
    expect(edges.positions.map((entry) => entry.id)).toEqual(
      edges.items.map((item) => item.id),
    );
    expect(edges).not.toHaveProperty("recite");
    const text = await agenthead([...args, "--layout", "edges", "--recite"]);
    expect(text.code).toBe(0);
    expect(text.stdout.trimEnd()).toMatch(
      /\n## Task\nretry budget\n\nBefore you act, .*$/,
    );
    // The default layout prints and returns what it always did.
    const ranked = await json<PackJson>(args);
    expect(ranked).not.toHaveProperty("layout");
    expect(ranked).not.toHaveProperty("positions");
    expect((await agenthead(args)).stdout).not.toContain("## Task");
    const control = await json<
      PackJson & { layout: string; task: string; positions: unknown[] }
    >([...args, "--layout", "descending"]);
    expect(control).toMatchObject({
      layout: "descending",
      task: "retry budget",
    });
    expect(control.positions).toHaveLength(control.items.length);
    expect(
      (await agenthead([...args, "--layout", "descending"])).stdout.trimEnd(),
    ).toMatch(/\n## Task\nretry budget$/);
    for (const bad of ["middle", ""]) {
      const result = await agenthead([...args, "--layout", bad]);
      expect(result.code).toBe(2);
      expect(result.stderr).toContain(
        "--layout must be ranked, edges or descending",
      );
    }
  });

  it.each([1, 2])(
    "reports %i stale records on stderr in text mode",
    async (count) => {
      for (let i = 0; i < count; i++) {
        const file = `auth-${i}.ts`;
        write(file, "export const login = 1;\n");
        await agenthead(["ingest", file]);
        write(file, "export const login = 2;\n");
      }
      const pack = await json<PackJson>([
        "pack",
        "--task",
        "login",
        "--budget",
        "100",
      ]);
      expect(pack.items).toEqual([]);
      expect(pack.skippedStale).toBe(count);
      const text = await agenthead([
        "pack",
        "--task",
        "login",
        "--budget",
        "100",
      ]);
      expect(text.code).toBe(0);
      expect(text.stdout).toContain("No evidence matched the task.");
      expect(text.stderr).toBe(
        `agenthead: skipped ${count} stale evidence record${count === 1 ? "" : "s"}\n`,
      );
    },
  );

  it("keeps binary evidence out of search and packs, with recovery by handle", async () => {
    const bytes = Buffer.concat([
      Buffer.from("binaryneedle"),
      Buffer.from([0, 255]),
    ]);
    const stored = await json<{ handle: string }>(["ingest", "-"], bytes);
    const store = new EvidenceStore(project);
    try {
      expect(store.search("binaryneedle")).toEqual([]);
      expect(store.searchRaw("binaryneedle")).toEqual([]);
    } finally {
      store.close();
    }
    const pack = await json<PackJson>([
      "pack",
      "--task",
      "binaryneedle",
      "--budget",
      "100",
    ]);
    expect(pack.items).toEqual([]);
    expect((await agenthead(["recover", stored.handle])).raw).toEqual(bytes);
  });

  it("handles a task with no usable words and one with no matches", async () => {
    await agenthead(["ingest", "-"], "something\n");
    for (const task of ["?!", "unrelated words"]) {
      const pack = await json<PackJson>([
        "pack",
        "--task",
        task,
        "--budget",
        "10",
      ]);
      expect(pack.items).toEqual([]);
    }
  });

  it("treats punctuation in the task as plain text", async () => {
    await agenthead(["ingest", "-"], "TypeError: x is undefined\n");
    const pack = await json<PackJson>([
      "pack",
      "--task",
      'fix "TypeError" AND (NEAR* OR x:',
      "--budget",
      "50",
    ]);
    expect(pack.items).toHaveLength(1);
  });

  it("rejects missing or invalid options", async () => {
    const cases: [string[], string][] = [
      [["pack", "--budget", "10"], "--task"],
      [["pack", "--task", "  ", "--budget", "10"], "--task"],
      [["pack", "--task", "x", "--budget", "0"], "positive whole number"],
      [["pack", "--task", "x", "--budget", "1.5"], "positive whole number"],
      [["pack", "--task", "x", "--budget=-5"], "positive whole number"],
      [["pack", "--task", "x", "--budget", "ten"], "positive whole number"],
      [["pack", "--task", "x", "--budget", "5", "extra"], "takes no arguments"],
    ];
    for (const [args, message] of cases) {
      const result = await agenthead(args);
      expect(result.code, args.join(" ")).toBe(2);
      expect(result.stderr, args.join(" ")).toContain(message);
    }
  });
});

describe("agenthead recover", () => {
  beforeEach(async () => {
    await agenthead(["init"]);
  });

  it("prints the original bytes", async () => {
    const original = "line one\nline two\n";
    const { handle } = await json<{ handle: string }>(["ingest"], original);
    const result = await agenthead(["recover", handle]);
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(original);
  });

  it("describes the recovered text with --json", async () => {
    const { handle } = await json<{ handle: string }>(["ingest"], "héllo\n");
    expect(await json(["recover", handle])).toEqual({
      handle,
      bytes: 7,
      encoding: "utf8",
      content: "héllo\n",
    });
  });

  it("returns binary content as base64 with --json", async () => {
    const { handle } = await json<{ handle: string }>(
      ["ingest", "--kind", "tool_output"],
      Buffer.from([0, 255, 1]),
    );
    expect(await json(["recover", handle])).toMatchObject({
      encoding: "base64",
      content: Buffer.from([0, 255, 1]).toString("base64"),
    });
  });

  it("rejects a malformed handle as a usage error", async () => {
    for (const handle of [
      "nope",
      "sha256:abc:0:1",
      `sha256:${"a".repeat(64)}:5`,
    ]) {
      const result = await agenthead(["recover", handle]);
      expect(result.code, handle).toBe(2);
      expect(result.stderr).toContain("Invalid recovery handle");
    }
    expect((await agenthead(["recover"])).code).toBe(2);
  });

  it("fails when the handle names nothing in this store", async () => {
    const missing = await agenthead([
      "recover",
      `sha256:${"a".repeat(64)}:0:1`,
    ]);
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain("missing from the archive");

    const { handle } = await json<{ handle: string }>(["ingest"], "abc");
    const range = handle.replace(/:0:3$/, ":0:99");
    const outOfRange = await agenthead(["recover", range]);
    expect(outOfRange.code).toBe(1);
    expect(outOfRange.stderr).toContain("Invalid recovery byte range");
  });
});

interface StatsJson {
  sizeBytes: number;
  records: { total: number; stale: number; byKind: Record<string, number> };
  packs: number;
  recoveries: number;
  tokensSaved: number;
}

describe("agenthead stats", () => {
  beforeEach(async () => {
    await agenthead(["init"]);
  });

  it("reports an empty store", async () => {
    const stats = await json<StatsJson>(["stats"]);
    expect(stats.records.total).toBe(0);
    expect(stats.records.byKind.source).toBe(0);
    expect(stats).toMatchObject({ packs: 0, recoveries: 0, tokensSaved: 0 });
    expect(stats.sizeBytes).toBeGreaterThan(0);
  });

  it("counts records by kind, packs and recoveries", async () => {
    write("a.ts", "export const login = 1;\n");
    await agenthead(["ingest", "a.ts"]);
    const { handle } = await json<{ handle: string }>(["ingest"], "login\n");
    await agenthead(["ingest", "-", "--kind", "error"], "boom");
    await agenthead(["recover", handle]);
    await agenthead(["recover", handle]);
    await agenthead(["pack", "--task", "login", "--budget", "50"]);

    const stats = await json<StatsJson>(["stats"]);
    expect(stats.records.total).toBe(3);
    expect(stats.records.byKind).toMatchObject({
      source: 1,
      tool_output: 1,
      error: 1,
      doc: 0,
    });
    expect(stats).toMatchObject({ packs: 1, recoveries: 2, tokensSaved: 0 });
  });

  it("counts stale records", async () => {
    write("a.ts", "export const login = 1;\n");
    await agenthead(["ingest", "a.ts"]);
    write("a.ts", "export const login = 2;\n");
    await agenthead(["pack", "--task", "login", "--budget", "50"]);
    expect((await json<StatsJson>(["stats"])).records.stale).toBe(1);
  });

  it("counts core recoveries across clients and failures, ignoring old CLI ledger entries", async () => {
    const { handle } = await json<{ handle: string }>(["ingest"], "hello\n");
    const store = new EvidenceStore(project);
    try {
      store.recover(handle, { taskId: "sdk" });
      expect(() => store.recover("bad-handle")).toThrow();
    } finally {
      store.close();
    }
    expect((await agenthead(["recover", handle])).code).toBe(0);
    expect(
      (await agenthead(["recover", `sha256:${"a".repeat(64)}:0:1`])).code,
    ).toBe(1);
    appendFileSync(
      join(project, ".agenthead", "cli-events.jsonl"),
      '{"type":"recover"}\n{"type":"recover"}\n',
    );
    const stats = await json<StatsJson>(["stats"]);
    expect(stats.recoveries).toBe(4);
    expect((await agenthead(["stats"])).stdout).toMatch(/Recoveries:\s+4/);
  });

  it("sums the tokens saved by compressed views recorded in the ledger", async () => {
    const ledger = join(project, ".agenthead", "cli-events.jsonl");
    const pack = { type: "pack", usedTokens: 10, omitted: 0 };
    appendFileSync(ledger, JSON.stringify({ ...pack, savedTokens: 30 }) + "\n");
    appendFileSync(ledger, '{"type":"pa'); // a torn line from a crashed run
    appendFileSync(ledger, "\n" + JSON.stringify({ ...pack, savedTokens: 12 }));
    const stats = await json<StatsJson>(["stats"]);
    expect(stats).toMatchObject({ packs: 2, tokensSaved: 42 });
  });

  it("prints a readable report", async () => {
    await agenthead(["ingest"], "hello\n");
    const result = await agenthead(["stats"]);
    expect(result.stdout).toMatch(/Store size:\s+\d+ bytes/);
    expect(result.stdout).toMatch(/Records:\s+1 \(0 stale\)/);
    expect(result.stdout).toMatch(/tool_output\s+1/);
    expect(result.stdout).toMatch(/Recoveries:\s+0/);
    expect(result.stdout).toMatch(/Tokens saved:\s+0/);
  });

  it("rejects arguments", async () => {
    expect((await agenthead(["stats", "x"])).code).toBe(2);
  });

  it("does not follow a symlinked ledger", async () => {
    const target = join(project, "elsewhere.jsonl");
    writeFileSync(target, "");
    symlinkSync(target, join(project, ".agenthead", "cli-events.jsonl"));
    const result = await agenthead(["pack", "--task", "x", "--budget", "5"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("symbolic link");
    expect(readFileSync(target, "utf8")).toBe("");
  });
});

describe("agenthead ledger", () => {
  beforeEach(async () => {
    await agenthead(["init"]);
  });

  interface Entry {
    id: number;
    kind: string;
    provenance: string;
    produced_by: string;
    check_ids: number[];
    evidence_handle: string | null;
    output_hash: string | null;
    command: string | null;
    diff: string | null;
  }
  interface Status {
    task_id: string;
    verified: boolean;
    reasons: string[];
    checks: { command: string; exit_code: number; passed: boolean }[];
    unverified_claims: { id: number; text: string }[];
  }

  const add = (args: string[], input?: string) =>
    json<Entry>(["ledger", "add", ...args, "--task", "t"], input);
  const addCheck = (code: number, output = "out", command = "npm test") =>
    add(
      [
        "check",
        "--command",
        command,
        "--exit-code",
        String(code),
        "--output-file",
        "-",
      ],
      output,
    );
  const addChange = (diff = "-a\n+b\n") =>
    add(["change", "--diff-file", "-"], diff);
  const status = () => json<Status>(["ledger", "status", "--task", "t"]);

  it("records each kind and lists them in order with show", async () => {
    const fact = await add(["fact", "--text", "uses sqlite"]);
    await add(["inference", "--text", "so wal is on"]);
    const change = await addChange();
    const check = await addCheck(0, "42 passed");
    await add(["claim", "--text", "done", "--check", String(check.id)]);
    expect(fact).toMatchObject({
      kind: "fact",
      provenance: "observed",
      produced_by: "agenthead-cli",
    });
    expect(change).toMatchObject({ kind: "change", diff: "-a\n+b\n" });
    expect(check).toMatchObject({ kind: "check", provenance: "executed" });

    const shown = await json<Entry[]>(["ledger", "show", "--task", "t"]);
    expect(shown.map((e) => e.kind)).toEqual([
      "fact",
      "inference",
      "change",
      "check",
      "claim",
    ]);
    expect(shown[4]!.check_ids).toEqual([check.id]);

    const text = await agenthead(["ledger", "show", "--task", "t"]);
    expect(text.stdout).toContain("#4 check (executed) npm test exited 0");
    expect(text.stdout).toContain(`#5 claim (inferred) done [checks #4]`);
  });

  it("archives check output so it can be recovered", async () => {
    const check = await addCheck(1, "2 failed");
    const recovered = await agenthead(["recover", check.evidence_handle!]);
    expect(recovered.stdout).toBe("2 failed");
    const text = await agenthead(
      [
        "ledger",
        "add",
        "check",
        "--task",
        "t",
        "--command",
        "x",
        "--exit-code",
        "0",
        "--output-file",
        "-",
      ],
      "ok",
    );
    expect(text.stdout).toContain("Recover with: agenthead recover sha256:");
  });

  it("reads a diff and output from files inside the project", async () => {
    write("fix.diff", "-x\n+y\n");
    write("out.txt", "all green");
    const change = await add(["change", "--diff-file", "fix.diff"]);
    const check = await add([
      "check",
      "--command",
      "npm test",
      "--exit-code",
      "0",
      "--output-file",
      "out.txt",
    ]);
    expect(change.diff).toBe("-x\n+y\n");
    expect(check.output_hash).toMatch(/^[a-f0-9]{64}$/);
    const outside = await agenthead([
      "ledger",
      "add",
      "change",
      "--task",
      "t",
      "--diff-file",
      "../outside.diff",
    ]);
    expect(outside.code).toBe(1);
    const missing = await agenthead([
      "ledger",
      "add",
      "change",
      "--task",
      "t",
      "--diff-file",
      "nope.diff",
    ]);
    expect(missing.stderr).toContain("File not found");
  });

  it("takes a hash instead of the bytes", async () => {
    const hash = "c".repeat(64);
    const handle = `sha256:${hash}:0:9`;
    const check = await add([
      "check",
      "--command",
      "npm test",
      "--exit-code",
      "0",
      "--output-hash",
      hash,
      "--handle",
      handle,
    ]);
    expect(check).toMatchObject({ output_hash: hash, evidence_handle: handle });
    const change = await add([
      "change",
      "--diff-hash",
      hash,
      "--handle",
      handle,
    ]);
    expect(change.evidence_handle).toBe(handle);
  });

  it("reports a 'done' claim with no passing check as unverified", async () => {
    await addChange();
    await add(["claim", "--text", "the task is done"]);
    const result = await status();
    expect(result.verified).toBe(false);
    expect(result.unverified_claims.map((c) => c.text)).toEqual([
      "the task is done",
    ]);
    const text = await agenthead(["ledger", "status", "--task", "t"]);
    expect(text.code).toBe(0);
    expect(text.stdout).toContain("Task t: NOT VERIFIED");
    expect(text.stdout).toContain("Unverified claims:");
    expect(text.stdout).toContain("the task is done");
  });

  it("verifies after a change and a passing check, and not after a later failure", async () => {
    await addChange();
    const passed = await addCheck(0);
    await add(["claim", "--text", "done", "--check", String(passed.id)]);
    const ok = await status();
    expect(ok).toMatchObject({ verified: true, unverified_claims: [] });
    expect(
      (await agenthead(["ledger", "status", "--task", "t"])).stdout,
    ).toContain("VERIFIED");

    await addCheck(1);
    const failed = await status();
    expect(failed.verified).toBe(false);
    expect(failed.checks).toMatchObject([{ exit_code: 1, passed: false }]);
    expect(failed.unverified_claims).toHaveLength(1);
    const text = await agenthead(["ledger", "status", "--task", "t"]);
    expect(text.stdout).toContain("FAIL");
  });

  it("exits 0 from status by default and 1 with --require until verified", async () => {
    const bare = await agenthead(["ledger", "status", "--task", "t"]);
    expect(bare.code).toBe(0);
    const unmet = await agenthead([
      "ledger",
      "status",
      "--task",
      "t",
      "--require",
    ]);
    expect(unmet.code).toBe(1);
    expect(unmet.stdout).toContain("Task t: NOT VERIFIED");
    expect(unmet.stderr).toContain("Task t is not verified");
    const asJson = await agenthead([
      "ledger",
      "status",
      "--task",
      "t",
      "--require",
      "--json",
    ]);
    expect(asJson.code).toBe(1);
    expect(JSON.parse(asJson.stdout)).toMatchObject({ verified: false });

    await addChange();
    await addCheck(0);
    const met = await agenthead([
      "ledger",
      "status",
      "--task",
      "t",
      "--require",
    ]);
    expect(met.code).toBe(0);
    expect(met.stdout).toContain("Task t: VERIFIED");
    expect(met.stderr).toBe("");

    await addCheck(1);
    const failed = await agenthead([
      "ledger",
      "status",
      "--task",
      "t",
      "--require",
    ]);
    expect(failed.code).toBe(1);
    expect((await agenthead(["ledger", "status", "--task", "t"])).code).toBe(0);
  });

  it("counts only conductor-executed checks with --require-executed", async () => {
    const gate = (flag: string) =>
      agenthead(["ledger", "status", "--task", "t", flag]);
    await addChange();
    // The documented manual recipe: attested by the caller, no executor metadata.
    await addCheck(0);
    expect((await gate("--require")).code).toBe(0);
    const attested = await gate("--require-executed");
    expect(attested.code).toBe(1);
    expect(attested.stdout).toContain("Task t: NOT VERIFIED");
    expect(attested.stdout).toContain("no executor-run check recorded");
    expect(attested.stderr).toContain("not verified by executor-run checks");
    // Without the flag, status still exits 0.
    expect((await agenthead(["ledger", "status", "--task", "t"])).code).toBe(0);

    // The conductor's own run carries executor metadata.
    const store = new EvidenceStore(project);
    try {
      store.recordExecutedCheck(
        { task_id: "t", command: "npm test", exit_code: 0, output: "ok" },
        executionFixture(),
      );
    } finally {
      store.close();
    }
    const executed = await gate("--require-executed");
    expect(executed.code).toBe(0);
    expect(executed.stdout).toContain("Task t: VERIFIED");

    // A later caller-recorded pass cannot replace a failing executor run.
    const failing = new EvidenceStore(project);
    try {
      failing.recordExecutedCheck(
        { task_id: "t", command: "npm test", exit_code: 1, output: "failed" },
        executionFixture({ exitCode: 1 }),
      );
    } finally {
      failing.close();
    }
    await addCheck(0);
    expect((await gate("--require")).code).toBe(0);
    expect((await gate("--require-executed")).code).toBe(1);
  });

  it("redacts secrets before storing", async () => {
    await add(["fact", "--text", `key ${awsKey}`]);
    await addCheck(0, `token ${awsKey}`, `deploy ${awsKey}`);
    const shown = await agenthead(["ledger", "show", "--task", "t", "--json"]);
    expect(shown.stdout).not.toContain(awsKey);
    expect(shown.stdout).toContain("[REDACTED:aws-access-key]");
    const db = readFileSync(join(project, ".agenthead", "agenthead.db"));
    expect(db.includes(awsKey)).toBe(false);
  });

  it.each([
    [["ledger"], /Missing ledger subcommand/],
    [["ledger", "nope"], /Unknown ledger subcommand/],
    [["ledger", "add"], /takes one kind/],
    [["ledger", "add", "wish", "--task", "t"], /Unknown ledger kind/],
    [["ledger", "add", "fact", "--text", "x"], /--task <id> is required/],
    [["ledger", "add", "fact", "--task", "t"], /--text is required/],
    [
      [
        "ledger",
        "add",
        "fact",
        "--task",
        "t",
        "--text",
        "x",
        "--command",
        "ls",
      ],
      /does not apply to a fact/,
    ],
    [
      [
        "ledger",
        "add",
        "fact",
        "--task",
        "t",
        "--text",
        "x",
        "--provenance",
        "guess",
      ],
      /Unknown --provenance/,
    ],
    [
      [
        "ledger",
        "add",
        "claim",
        "--task",
        "t",
        "--text",
        "x",
        "--check",
        "abc",
      ],
      /ledger entry number/,
    ],
    [["ledger", "add", "change", "--task", "t"], /needs --diff-file/],
    [
      [
        "ledger",
        "add",
        "change",
        "--task",
        "t",
        "--diff-file",
        "a",
        "--diff-hash",
        "b",
      ],
      /not both/,
    ],
    [
      ["ledger", "add", "check", "--task", "t", "--exit-code", "0"],
      /--command is required/,
    ],
    [
      ["ledger", "add", "check", "--task", "t", "--command", "x"],
      /--exit-code/,
    ],
    [
      [
        "ledger",
        "add",
        "check",
        "--task",
        "t",
        "--command",
        "x",
        "--exit-code",
        "0",
      ],
      /needs --output-file/,
    ],
    [["ledger", "show"], /--task <id> is required/],
    [["ledger", "status", "extra", "--task", "t"], /takes no arguments/],
  ])("rejects bad usage %#", async (args, message) => {
    const result = await agenthead(args);
    expect(result.code).toBe(2);
    expect(result.stderr).toMatch(message);
  });

  it("reports a refused entry as a command error", async () => {
    const result = await agenthead([
      "ledger",
      "add",
      "claim",
      "--task",
      "t",
      "--text",
      "x",
      "--check",
      "99",
    ]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("not a check");
  });

  it("needs a store, and shows an empty task", async () => {
    expect(
      (await agenthead(["ledger", "show", "--task", "none"])).stdout,
    ).toContain("No ledger entries");
    const bare = mkdtempSync(join(tmpdir(), "agenthead-bare-"));
    try {
      const result = await agenthead(
        ["ledger", "status", "--task", "t"],
        undefined,
        bare,
      );
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("agenthead init");
    } finally {
      rmSync(bare, { recursive: true, force: true, maxRetries: 10 });
    }
  });

  it("is listed in the help", async () => {
    const help = (await agenthead(["--help"])).stdout;
    expect(help).toContain("ledger status");
    expect(help).toContain("--require");
  });
});

describe("agenthead decision and agenthead task", () => {
  beforeEach(async () => {
    await agenthead(["init"]);
  });

  interface DecisionJson {
    id: string;
    title: string;
    body: string;
    status: string;
    supersedes: string | null;
    superseded_by: string | null;
    links: string[];
    created_at: string;
  }
  interface TaskJson {
    id: string;
    title: string;
    status: string;
    notes: string;
    links: string[];
    created_at: string;
    updated_at: string;
  }

  /** Every file under .agenthead, the live WAL included. */
  function storeBytes(root = project): string {
    const agentheadDir = join(root, ".agenthead");
    return fs
      .readdirSync(agentheadDir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) =>
        readFileSync(join(entry.parentPath, entry.name), "latin1"),
      )
      .join("\n");
  }

  it("records, lists and shows decisions with their evidence links", async () => {
    const { id: evidence } = await json<{ id: string }>(
      ["ingest", "-"],
      "sqlite: one file, no server\n",
    );
    const first = await json<DecisionJson>([
      "decision",
      "add",
      "Use SQLite",
      "--body",
      "One file per project.\nNo server.",
      "--link",
      evidence,
    ]);
    expect(first).toMatchObject({
      id: "D1",
      title: "Use SQLite",
      body: "One file per project.\nNo server.",
      status: "accepted",
      supersedes: null,
      links: [evidence],
    });
    const second = await agenthead([
      "decision",
      "add",
      "Use SQLite with WAL",
      "--supersedes",
      "D1",
      "--status",
      "proposed",
    ]);
    expect(second.code).toBe(0);
    expect(second.stdout).toBe(
      "Recorded D2 [proposed] Use SQLite with WAL\nSupersedes: D1\n",
    );

    expect((await agenthead(["decision", "list"])).stdout).toBe(
      "D1 [superseded] Use SQLite\nD2 [proposed] Use SQLite with WAL\n",
    );
    expect(
      await json<DecisionJson[]>([
        "decision",
        "list",
        "--status",
        "superseded",
      ]),
    ).toEqual([{ ...first, status: "superseded", superseded_by: "D2" }]);
    expect(await json(["decision", "list", "--status", "rejected"])).toEqual(
      [],
    );
    expect((await agenthead(["decision", "show", "d1"])).stdout).toBe(
      [
        "D1 [superseded] Use SQLite",
        "Superseded by: D2",
        `Links: ${evidence}`,
        `Recorded: ${first.created_at}`,
        "",
        "One file per project.\nNo server.",
        "",
      ].join("\n"),
    );
    expect(await json(["decision", "show", "D2"])).toMatchObject({
      id: "D2",
      supersedes: "D1",
    });
  });

  it("adds, lists and updates tasks", async () => {
    const added = await json<TaskJson>([
      "task",
      "add",
      "Write the migration",
      "--notes",
      "Draft first.\nThen test.",
    ]);
    expect(added).toMatchObject({
      id: "T1",
      status: "open",
      notes: "Draft first.\nThen test.",
      links: [],
    });
    const { id: evidence } = await json<{ id: string }>(
      ["ingest", "-"],
      "42 passed\n",
    );
    const updated = await json<TaskJson>([
      "task",
      "update",
      "T1",
      "--status",
      "done",
      "--notes",
      "Landed.",
      "--link",
      evidence,
    ]);
    expect(updated).toMatchObject({
      id: "T1",
      title: "Write the migration",
      status: "done",
      notes: "Landed.",
      links: [evidence],
      created_at: added.created_at,
    });
    const renamed = await agenthead([
      "task",
      "update",
      "t1",
      "--title",
      "Write migration 4",
    ]);
    expect(renamed.stdout).toMatch(/^Updated T1 \[done\] Write migration 4\n/);
    expect(
      (
        await agenthead([
          "task",
          "add",
          "Wait for review",
          "--status",
          "blocked",
        ])
      ).code,
    ).toBe(0);

    const tasks = await json<TaskJson[]>(["task", "list"]);
    expect(tasks.map(({ id, status }) => [id, status])).toEqual([
      ["T1", "done"],
      ["T2", "blocked"],
    ]);
    expect((await agenthead(["task", "list"])).stdout).toBe(
      [
        "T1 [done] Write migration 4",
        `  Links: ${evidence}`,
        `  Updated: ${tasks[0]!.updated_at}`,
        "  Landed.",
        "",
        "T2 [blocked] Wait for review",
        `  Updated: ${tasks[1]!.updated_at}`,
        "",
      ].join("\n"),
    );
    expect(await json(["task", "list", "--status", "done"])).toEqual([
      tasks[0],
    ]);
    expect((await agenthead(["task", "list", "--status", "open"])).stdout).toBe(
      "No tasks recorded.\n",
    );
  });

  it("shares memory with the core API", async () => {
    await agenthead(["decision", "add", "From the CLI"]);
    const store = new EvidenceStore(project);
    try {
      expect(store.memory.getDecision("D1")?.title).toBe("From the CLI");
      store.memory.addTask({ title: "From the API", notes: "Seen by all." });
    } finally {
      store.close();
    }
    expect((await json<TaskJson[]>(["task", "list"]))[0]).toMatchObject({
      id: "T1",
      title: "From the API",
      notes: "Seen by all.",
    });
  });

  it("refuses credentials and model reasoning without echoing or storing them", async () => {
    const cases = [
      ["decision", "add", `Rotate ${awsKey}`],
      ["decision", "add", "Rotate", "--body", `key=${awsKey}`],
      ["task", "add", "Rotate", "--notes", `token ${awsKey}`],
      ["decision", "add", "Cache", "--body", "<thinking>maybe</thinking>"],
      ["task", "add", "Cache", "--notes", "Thought: add a cache"],
    ];
    for (const args of cases) {
      const result = await agenthead(args);
      expect(result.code, args.join(" ")).toBe(1);
      expect(result.stderr).toMatch(
        /^agenthead: Refusing to store (title|body|notes): it looks like (a credential|model reasoning)/,
      );
      expect(result.stderr).not.toContain(awsKey);
      expect(result.stdout).toBe("");
    }
    await agenthead(["task", "add", "Rotate keys"]);
    const update = await agenthead(["task", "update", "T1", "--notes", awsKey]);
    expect(update.code).toBe(1);
    expect(update.stderr).not.toContain(awsKey);
    expect(await json(["decision", "list"])).toEqual([]);
    expect((await json<TaskJson[]>(["task", "list"]))[0]!.notes).toBe("");
    expect(storeBytes()).not.toContain(awsKey);
  });

  it("keeps each project's memory to itself, including through a symlinked root", async () => {
    await agenthead(["decision", "add", "Only in the first project"]);
    await agenthead(["task", "add", "First project task"]);
    const other = mkdtempSync(join(tmpdir(), "agenthead-other-"));
    try {
      // The second project holds a link to the first; its memory stays its own.
      const link = join(other, "first");
      symlinkSync(project, link);
      expect((await agenthead(["init"], undefined, other)).code).toBe(0);
      for (const group of ["decision", "task"]) {
        const listed = await agenthead(
          [group, "list", "--json"],
          undefined,
          other,
        );
        expect(listed.stdout).toBe("[]\n");
      }
      expect(
        (await agenthead(["decision", "show", "D1"], undefined, other)).code,
      ).toBe(1);
      expect(
        (
          await agenthead(
            ["task", "update", "T1", "--status", "done"],
            undefined,
            other,
          )
        ).code,
      ).toBe(1);
      expect(storeBytes(other)).not.toContain("Only in the first project");

      // Opened through the link, the first project is itself.
      const viaLink = await agenthead(["decision", "list"], undefined, link);
      expect(viaLink.stdout).toBe("D1 [accepted] Only in the first project\n");
      await agenthead(
        ["task", "update", "T1", "--status", "done"],
        undefined,
        link,
      );
      expect((await json<TaskJson[]>(["task", "list"]))[0]!.status).toBe(
        "done",
      );
    } finally {
      rmSync(other, { recursive: true, force: true, maxRetries: 10 });
    }
  });

  it("refuses a .agenthead directory that links to another project's store", async () => {
    await agenthead(["decision", "add", "Private to this project"]);
    const thief = mkdtempSync(join(tmpdir(), "agenthead-thief-"));
    try {
      symlinkSync(join(project, ".agenthead"), join(thief, ".agenthead"));
      for (const args of [
        ["decision", "list"],
        ["task", "add", "Intruder"],
      ]) {
        const result = await agenthead(args, undefined, thief);
        expect(result.code).toBe(1);
        expect(result.stderr).toContain("symbolic link");
        expect(result.stdout).toBe("");
      }
    } finally {
      rmSync(thief, { recursive: true, force: true, maxRetries: 10 });
    }
    expect(await json(["task", "list"])).toEqual([]);
  });

  it.each([
    [["decision"], /Missing decision subcommand: add, list, show/],
    [["decision", "remove", "D1"], /Unknown decision subcommand "remove"/],
    [["decision", "add"], /takes one quoted title/],
    [["decision", "add", "a", "b"], /takes one quoted title/],
    [["decision", "add", "  "], /takes one quoted title/],
    [["decision", "add", "x", "--status", "superseded"], /Unknown --status/],
    [["decision", "add", "x", "--supersedes", "1"], /Invalid decision id "1"/],
    [["decision", "add", "x", "--reasoning", "y"], /--reasoning/],
    [["decision", "list", "extra"], /takes no arguments/],
    [["decision", "list", "--status", "open"], /Unknown --status "open"/],
    [["decision", "show"], /Give one decision id/],
    [["decision", "show", "T1"], /Invalid decision id "T1"/],
    [["task", "--json"], /Missing task subcommand: add, list, update/],
    [["task", "add", "x", "--status", "finished"], /Unknown --status/],
    [["task", "add", "x", "--body", "y"], /--body/],
    [["task", "update", "T1"], /Nothing to update/],
    [["task", "update", "--status", "done"], /Give one task id/],
    [["task", "update", "D1", "--status", "done"], /Invalid task id "D1"/],
    [["task", "list", "--status", "superseded"], /Unknown --status/],
    [["decision", "show", "D1234567890123456"], /Invalid decision id/],
    [["decision", "add", "x", "--supersedes", "D1234567890123456"], /Invalid/],
    [
      ["task", "update", "T1234567890123456", "--status", "done"],
      /Invalid task/,
    ],
  ])("rejects bad usage %#", async (args, message) => {
    const result = await agenthead(args);
    expect(result.code).toBe(2);
    expect(result.stderr).toMatch(message);
    expect(result.stdout).toBe("");
  });

  it("reports ids and text the project cannot take as command errors", async () => {
    await agenthead(["decision", "add", "First"]);
    await agenthead(["decision", "add", "Second", "--supersedes", "D1"]);
    for (const [args, message] of [
      [["decision", "show", "D9"], 'No decision "D9" in this project'],
      [["decision", "add", "x", "--supersedes", "D9"], 'No decision "D9"'],
      [["decision", "add", "x", "--supersedes", "D1"], "already superseded"],
      [["decision", "add", "x", "--link", "nope"], 'No evidence "nope"'],
      [["task", "update", "T9", "--status", "done"], 'No task "T9"'],
      [["task", "add", "x".repeat(201)], "longer than 200 characters"],
      [["task", "add", "x", "--notes", "a\u0007b"], "control characters"],
    ] as const) {
      const result = await agenthead([...args]);
      expect(result.code, args.join(" ")).toBe(1);
      expect(result.stderr).toContain(message);
    }
    expect((await json<DecisionJson[]>(["decision", "list"])).length).toBe(2);
    expect(await json(["task", "list"])).toEqual([]);
  });

  it("lists what links to evidence and which links are stale", async () => {
    write("schema.sql", "CREATE TABLE a (b);\n");
    const { id: file } = await json<{ id: string }>(["ingest", "schema.sql"]);
    const { id: log } = await json<{ id: string }>(["ingest", "-"], "ok\n");
    await agenthead(["decision", "add", "Keep one table", "--link", file]);
    await agenthead(["task", "add", "Index it", "--link", log, "--link", file]);
    await agenthead(["task", "add", "Unrelated", "--link", log]);

    expect((await agenthead(["links", "citing", file])).stdout).toBe(
      "D1 [accepted] Keep one table\nT1 [open] Index it\n",
    );
    const citing = await json<{ decisions: DecisionJson[]; tasks: TaskJson[] }>(
      ["links", "citing", log],
    );
    expect(citing.decisions).toEqual([]);
    expect(citing.tasks.map(({ id }) => id)).toEqual(["T1", "T2"]);
    expect(citing.tasks[0]).toMatchObject({ links: [log, file] });
    const { id: lone } = await json<{ id: string }>(["ingest", "-"], "lone\n");
    expect((await agenthead(["links", "citing", lone])).stdout).toBe(
      "No decision or task links to this evidence.\n",
    );

    expect((await agenthead(["links", "stale"])).stdout).toBe(
      "No links to stale or missing evidence.\n",
    );
    write("schema.sql", "CREATE TABLE a (c);\n");
    expect((await agenthead(["links", "stale"])).stdout).toBe(
      `D1 -> ${file} [stale]\nT1 -> ${file} [stale]\n`,
    );
    expect(await json(["links", "stale"])).toEqual([
      { record: "D1", evidence: file, reason: "stale" },
      { record: "T1", evidence: file, reason: "stale" },
    ]);
  });

  it("rejects malformed links commands", async () => {
    for (const [args, code, message] of [
      [["links"], 2, "Missing links subcommand: citing, stale"],
      [["links", "cited"], 2, 'Unknown links subcommand "cited"'],
      [["links", "citing"], 2, "Give one evidence id"],
      [["links", "citing", "a", "b"], 2, "Give one evidence id"],
      [
        ["links", "stale", "now"],
        2,
        "agenthead links stale takes no arguments",
      ],
      [["links", "citing", "nope"], 1, 'No evidence "nope" in this project'],
    ] as const) {
      const result = await agenthead([...args]);
      expect(result.code, args.join(" ")).toBe(code);
      expect(result.stderr).toContain(message);
    }
  });

  it("is listed in the help", async () => {
    const { stdout } = await agenthead(["--help"]);
    for (const usage of [
      "decision add",
      "decision show",
      "task update",
      "links citing",
      "links stale",
    ]) {
      expect(stdout).toContain(usage);
    }
    expect(stdout).toContain("never store credentials or model");
  });
});

describe("agenthead graph, definitions and references", () => {
  beforeEach(() => {
    write(
      "math.ts",
      "export function double(n: number) {\n  return n * 2;\n}\n",
    );
    write(
      "main.ts",
      'import { double } from "./math";\nconsole.log(double(2));\n',
    );
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });
  // `double` is declared at math.ts 1:17 and called at main.ts 2:13.
  const usage = "main.ts:2:13";
  const at = (file: string, line: number, column: number) => ({
    file,
    line,
    column,
    endLine: line,
    endColumn: column + 6,
  });
  const graphSource =
    "Source: graph name matches (language servers are off; AGENTHEAD_LSP=on turns them on)";

  it("indexes the code graph without a store and reports what changed", async () => {
    expect(await json(["graph", "index"])).toMatchObject({
      totalFiles: 2,
      parsedFiles: 2,
      reusedFiles: 0,
      changes: { added: ["main.ts", "math.ts"], changed: [], removed: [] },
    });
    expect(existsSync(join(project, ".agenthead/graph.db"))).toBe(true);
    expect(existsSync(join(project, ".agenthead/agenthead.db"))).toBe(false);
    write("broken.py", Buffer.from("# café\n", "latin1"));
    expect((await agenthead(["graph", "index"])).stdout).toBe(
      "Indexed 3 files: 0 parsed, 2 reused, 0 removed.\n" +
        "Files with errors: broken.py\n",
    );
  });

  it("answers from the graph, updated first, by default", async () => {
    vi.stubEnv("AGENTHEAD_LSP", "");
    expect(await json(["definitions", usage])).toEqual({
      source: "graph",
      reason: "disabled",
      locations: [at("math.ts", 1, 17)],
    });
    expect(await json(["references", "math.ts:1:17"])).toEqual({
      source: "graph",
      reason: "disabled",
      locations: [at("main.ts", 2, 13)],
    });
    write("math.ts", "// moved\n" + readFileSync(join(project, "math.ts")));
    expect((await agenthead(["definitions", usage])).stdout).toBe(
      `math.ts:2:17\n${graphSource}\n`,
    );
    expect((await agenthead(["references", "main.ts:1:1"])).stdout).toBe(
      `No references found.\n${graphSource}\n`,
    );
  });

  it("asks a language server on PATH only with AGENTHEAD_LSP=on", async () => {
    const tools = mkdtempSync(join(tmpdir(), "agenthead-cli-tools-"));
    try {
      const log = join(tools, "server.log");
      const responses = join(tools, "responses.json");
      writeFileSync(
        responses,
        JSON.stringify({
          definition: [
            {
              uri: "ROOT/math.ts",
              range: {
                start: { line: 0, character: 16 },
                end: { line: 0, character: 22 },
              },
            },
          ],
        }),
      );
      const script = executablePath(join(tools, "typescript-language-server"));
      writeNodeLauncher(script, fakeServer, ["ok", log, responses]);
      chmodSync(script, 0o755);
      const received = () =>
        readFileSync(log, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as Record<string, unknown>);
      vi.stubEnv("PATH", tools);
      // Off by default: the server on PATH is never started.
      vi.stubEnv("AGENTHEAD_LSP", "");
      expect(await json(["definitions", usage])).toMatchObject({
        source: "graph",
        reason: "disabled",
      });
      expect(existsSync(log)).toBe(false);
      vi.stubEnv("AGENTHEAD_LSP", "on");
      expect(await json(["definitions", usage])).toEqual({
        source: "lsp",
        locations: [at("math.ts", 1, 17)],
      });
      expect((await agenthead(["definitions", usage])).stdout).toBe(
        "math.ts:1:17\nSource: language server\n",
      );
      // Each run stopped its server, which removed its temporary directory.
      const starts = received().filter((line) => "pid" in line);
      expect(starts).toHaveLength(2);
      for (const { tmpdir: temporary } of starts)
        expect(existsSync(temporary as string)).toBe(false);
      vi.stubEnv("AGENTHEAD_LSP", "off");
      expect(await json(["definitions", usage])).toEqual({
        source: "graph",
        reason: "disabled",
        locations: [at("math.ts", 1, 17)],
      });
      expect(received().filter((line) => "pid" in line)).toHaveLength(2);
      // On, but with no server on PATH.
      vi.stubEnv("AGENTHEAD_LSP", "on");
      vi.stubEnv("PATH", "");
      expect((await agenthead(["definitions", usage])).stdout).toBe(
        "math.ts:1:17\nSource: graph name matches (no language server was available)\n",
      );
      vi.stubEnv("AGENTHEAD_LSP", "yes");
      const refused = await agenthead(["definitions", usage]);
      expect(refused.code).toBe(1);
      expect(refused.stderr).toContain("AGENTHEAD_LSP must be on or off");
    } finally {
      rmSync(tools, { recursive: true, force: true, maxRetries: 10 });
    }
  });

  it("rejects malformed positions and subcommands as usage errors", async () => {
    for (const args of [
      ["definitions"],
      ["definitions", "main.ts"],
      ["definitions", "main.ts:2"],
      ["definitions", "main.ts:0:1"],
      ["references", "main.ts:2:x"],
      ["references", "main.ts:1:2147483648"],
      ["references", usage, "math.ts:1:17"],
      ["graph"],
      ["graph", "rebuild"],
      ["graph", "index", "now"],
    ]) {
      const result = await agenthead(args);
      expect(result.code, args.join(" ")).toBe(2);
    }
    const outside = await agenthead(["definitions", "../outside.ts:1:1"]);
    expect(outside.code).toBe(1);
    expect(outside.stderr).toContain("outside the project");
  });

  it("is listed in the help", async () => {
    const { stdout } = await agenthead(["--help"]);
    for (const usage of [
      "graph index",
      "definitions <file>",
      "AGENTHEAD_LSP=on",
    ])
      expect(stdout).toContain(usage);
  });
});

describe("agenthead localize and pack --localize", () => {
  const task = "route sends the wrong answer";
  beforeEach(async () => {
    write(
      "router.ts",
      'import { validate } from "./validate";\nexport const route = () => validate();\n',
    );
    write("validate.ts", "export const validate = () => 1;\n");
    await agenthead(["init"]);
    await agenthead(["ingest", "router.ts"]);
    await agenthead(["ingest", "validate.ts"]);
  });
  const index = async () => {
    const graph = new GraphStore(project);
    try {
      await graph.index();
    } finally {
      graph.close();
    }
  };

  it("ranks files, symbols and lines from the existing graph", async () => {
    await index();
    const found = await json<{
      files: { file: string; score: number; reasons: string[] }[];
      symbols: { qualifiedName: string }[];
      stale: string[];
    }>(["localize", "--task", task]);
    expect(found.files.map((file) => file.file)).toEqual([
      "router.ts",
      "validate.ts",
    ]);
    expect(found.files[0]!.reasons).toEqual(["name words match `route`"]);
    expect(found.symbols[0]!.qualifiedName).toBe("route");
    expect(
      (
        await json<{ files: unknown[] }>([
          "localize",
          "--task",
          task,
          "--loc-files",
          "1",
        ])
      ).files,
    ).toHaveLength(1);
    const text = await agenthead(["localize", "--task", task]);
    expect(text.stdout).toContain("Files:\n  router.ts");
    expect(text.stdout).toContain("route (function)");
  });

  it("exits 1 with a hint when the graph is missing or stale", async () => {
    const none = await agenthead(["localize", "--task", task]);
    expect(none.code).toBe(1);
    expect(none.stderr).toContain("no readable code graph");
    expect(none.stderr).toContain("agenthead graph index");
    await index();
    write("router.ts", "export const route = 2;\n");
    write("validate.ts", "export const validate = 2;\n");
    const stale = await agenthead(["localize", "--task", task]);
    expect(stale.code).toBe(1);
    expect(stale.stderr).toContain("no longer matches the files on disk");
  });

  it("composes with --layout edges: localization ranks, the layout orders and ends on the task", async () => {
    await index();
    const base = [
      "pack",
      "--task",
      task,
      "--budget",
      "20",
      "--layout",
      "edges",
    ];
    const plain = await json<{ localization?: unknown; positions: unknown[] }>(
      base,
    );
    expect(plain.localization).toBeUndefined();
    const both = await json<{
      localization: { status: string };
      layout: string;
      positions: unknown[];
      task: string;
    }>([...base, "--localize", "graph"]);
    expect(both).toMatchObject({
      layout: "edges",
      task,
      localization: { status: "applied" },
    });
    expect(both.positions.length).toBeGreaterThan(0);
    const text = await agenthead([...base, "--localize", "graph"]);
    expect(text.stdout).toContain("Graph localization:");
    expect(text.stdout.trimEnd().endsWith(task)).toBe(true);
  });

  it("validates its options", async () => {
    for (const args of [
      ["localize"],
      ["localize", "--task", "x", "--loc-files", "0"],
      ["localize", "--task", "x", "extra"],
      ["pack", "--task", "x", "--localize", "vector"],
      ["pack", "--task", "x", "--loc-files", "3"],
      ["pack", "--task", "x", "--localize", "graph", "--loc-symbols", "-1"],
    ]) {
      const result = await agenthead(args);
      expect(result.code, args.join(" ")).toBe(2);
    }
  });

  it("packs as before unless --localize graph is given, and reports a fallback", async () => {
    // Too small for both files, so the pack must rank them.
    const base = ["pack", "--task", task, "--budget", "20"];
    const plain = await json<{ items: unknown[]; localization?: unknown }>(
      base,
    );
    expect(plain.localization).toBeUndefined();
    const missing = await agenthead([...base, "--localize", "graph"]);
    expect(missing.code).toBe(0);
    expect(missing.stderr).toContain(
      "fell back to ordinary ranking (no_graph)",
    );
    expect(missing.stdout).not.toContain("Graph localization");
    const fallback = await json<{ items: unknown[]; localization: unknown }>([
      ...base,
      "--localize",
      "graph",
    ]);
    expect(fallback.localization).toEqual({
      mode: "graph",
      status: "fallback",
      reason: "no_graph",
    });
    expect(fallback.items).toEqual(plain.items);
    await index();
    const applied = await json<{
      localization: { status: string; files: { file: string }[] };
    }>([...base, "--localize", "graph", "--loc-files", "1"]);
    expect(applied.localization).toMatchObject({ status: "applied" });
    expect(applied.localization.files).toHaveLength(1);
    const text = await agenthead([...base, "--localize", "graph"]);
    expect(text.stdout).toContain(
      "Graph localization:\n  router.ts (name words match `route`; text matches task)\n  validate.ts (imported by router.ts)",
    );
  });
});

describe("the command line", () => {
  it("aligns the setup cursor help description at column 43", async () => {
    const { stdout } = await agenthead(["--help"]);
    const line = stdout
      .split("\n")
      .find((line) => line.startsWith("  setup cursor"))!;
    expect(line.indexOf("Merge")).toBe(42);
  });

  it("prints help and exits 0", async () => {
    for (const args of [["--help"], ["help"], ["pack", "--help"]]) {
      const result = await agenthead(args);
      expect(result.code).toBe(0);
      expect(result.stdout).toContain("Usage: agenthead <command>");
      expect(result.stdout).toContain("The budget counts evidence text only");
      expect(result.stdout).toContain(
        "Binary evidence is not searchable or packed",
      );
    }
  });

  it("rejects a missing or unknown command", async () => {
    const none = await agenthead([]);
    expect(none.code).toBe(2);
    expect(none.stderr).toContain("Missing command");
    const unknown = await agenthead(["frobnicate"]);
    expect(unknown.code).toBe(2);
    expect(unknown.stderr).toContain('Unknown command "frobnicate"');
    // Prototype names are not commands.
    expect((await agenthead(["constructor"])).code).toBe(2);
  });

  it("rejects an unknown option", async () => {
    await agenthead(["init"]);
    const result = await agenthead(["stats", "--bogus"]);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("--bogus");
  });

  it("reports errors as JSON on stderr with --json", async () => {
    const result = await agenthead(["stats", "--json"]);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(JSON.parse(result.stderr)).toEqual({
      error: expect.stringContaining("agenthead init"),
    });
    const usage = await agenthead(["bogus", "--json"]);
    expect(usage.code).toBe(2);
    expect(JSON.parse(usage.stderr)).toHaveProperty("error");
  });
});

describe("the agenthead binary", () => {
  it("runs every command as a child process", async () => {
    expect((await spawnBin(["init"])).code).toBe(0);
    const stored = await spawnBin(["ingest", "--json"], `log ${awsKey}\n`);
    expect(stored.code).toBe(0);
    const { handle } = JSON.parse(stored.stdout) as { handle: string };

    const pack = await spawnBin(["pack", "--task", "log", "--budget", "50"]);
    expect(pack.code).toBe(0);
    expect(pack.stdout).toContain("[REDACTED:aws-access-key]");

    const recovered = await spawnBin(["recover", handle]);
    expect(recovered.code).toBe(0);
    expect(recovered.stdout).not.toContain(awsKey);

    const stats = await spawnBin(["stats", "--json"]);
    expect(JSON.parse(stats.stdout)).toMatchObject({
      packs: 1,
      recoveries: 1,
      records: { total: 1 },
    });
  });

  it("exits non-zero and writes errors to stderr", async () => {
    const failed = await spawnBin(["stats"]);
    expect(failed.code).toBe(1);
    expect(failed.stdout).toBe("");
    expect(failed.stderr).toContain("agenthead init");
    expect((await spawnBin(["nope"])).code).toBe(2);
    expect((await spawnBin(["init"], undefined)).code).toBe(0);
    const empty = await spawnBin(["ingest", "-"], "");
    expect(empty.code).toBe(1);
  });

  it("indexes and answers definitions as a child process", async () => {
    write("math.ts", "export const double = (n: number) => n * 2;\n");
    expect((await spawnBin(["graph", "index"])).stdout).toBe(
      "Indexed 1 file: 1 parsed, 0 reused, 0 removed.\n",
    );
    // AGENTHEAD_LSP is unset here: no language server starts.
    const found = await spawnBin(["definitions", "math.ts:1:14"]);
    expect([found.code, found.stdout]).toEqual([
      0,
      "math.ts:1:14\nSource: graph name matches (language servers are off; AGENTHEAD_LSP=on turns them on)\n",
    ]);
  });

  it("records and reads decisions and tasks as a child process", async () => {
    expect((await spawnBin(["init"])).code).toBe(0);
    const added = await spawnBin([
      "decision",
      "add",
      "Ship it",
      "--body",
      "The checks pass.",
    ]);
    expect(added.code).toBe(0);
    const shown = await spawnBin(["decision", "show", "D1", "--json"]);
    expect(JSON.parse(shown.stdout)).toMatchObject({
      id: "D1",
      body: "The checks pass.",
    });
    expect((await spawnBin(["task", "add", "Release"])).code).toBe(0);
    const updated = await spawnBin([
      "task",
      "update",
      "T1",
      "--status",
      "done",
    ]);
    expect(updated.stdout).toMatch(/^Updated T1 \[done\] Release\n/);
    const refused = await spawnBin(["task", "add", `key ${awsKey}`]);
    expect(refused.code).toBe(1);
    expect(refused.stderr).not.toContain(awsKey);
  });
});

it("reproduces plan retrieval from a query file, including symbols outside task matches", async () => {
  await agenthead(["init"]);
  writeFileSync(join(project, "alpha.ts"), "export const alpha = 1;\n");
  writeFileSync(
    join(project, "beta.ts"),
    "export function betaSymbol() { return 2; }\n",
  );
  writeFileSync(
    join(project, "plan.md"),
    "Change betaSymbol() in `beta.ts` and `missingSymbol`.\n",
  );
  await agenthead(["ingest", "alpha.ts"]);
  await agenthead(["ingest", "beta.ts"]);
  const graph = new GraphStore(project);
  try {
    await graph.index();
  } finally {
    graph.close();
  }
  const original = JSON.parse(
    (await agenthead(["pack", "--task", "alpha", "--budget", "1000", "--json"]))
      .stdout,
  );
  expect(
    original.items.some((item: { text?: string }) =>
      item.text?.includes("betaSymbol"),
    ),
  ).toBe(false);
  const result = await agenthead([
    "pack",
    "--task",
    "alpha",
    "--query-file",
    "plan.md",
    "--budget",
    "1000",
    "--json",
  ]);
  expect(result.code).toBe(0);
  const packed = JSON.parse(result.stdout);
  expect(
    packed.items.some((item: { text?: string }) =>
      item.text?.includes("betaSymbol"),
    ),
  ).toBe(true);
  expect(packed.planRepack).toMatchObject({
    plan_unresolved: ["missingSymbol"],
    budget: 1000,
  });
  expect(packed.planRepack.resolved).toContainEqual({
    name: "betaSymbol",
    files: ["beta.ts"],
  });
  const repeated = await agenthead([
    "pack",
    "--task",
    "alpha",
    "--query-file",
    "plan.md",
    "--budget",
    "1000",
    "--json",
  ]);
  expect(JSON.parse(repeated.stdout).items).toEqual(packed.items);
  const evidence = new EvidenceStore(project);
  try {
    expect(evidence.ledgerEntries("plan-repack")).toHaveLength(2);
  } finally {
    evidence.close();
  }
  const onlyFile = await agenthead([
    "pack",
    "--query-file",
    "plan.md",
    "--json",
  ]);
  expect(onlyFile.code).toBe(0);
  expect(JSON.parse(onlyFile.stdout).noop).toBe(false);
});

it("rejects empty and missing query files and invalid repack options before agents", async () => {
  writeFileSync(join(project, "empty.md"), "\n");
  for (const args of [
    ["pack", "--query-file", "empty.md"],
    ["pack", "--query-file", "absent.md"],
    ["run", "task", "--repack-iterations", "1"],
    ["run", "task", "--repack-after-plan", "--repack-iterations", "0"],
    ["run", "task", "--repack-after-plan", "--repack-iterations", "1.5"],
  ])
    expect((await agenthead(args)).code).not.toBe(0);
});

it("redacts query-file plans before resolution and JSON output", async () => {
  await agenthead(["init"]);
  writeFileSync(
    join(project, "plan.md"),
    `Inspect \`${awsKey}\` and \`missingSymbol\`, e.g. then run checks.`,
  );
  const packed = await agenthead(["pack", "--query-file", "plan.md", "--json"]);
  expect(packed.code).toBe(0);
  expect(packed.stdout + packed.stderr).not.toContain(awsKey);
  expect(JSON.parse(packed.stdout).planRepack.plan_unresolved).not.toContain(
    "e.g",
  );
  const store = new EvidenceStore(project);
  try {
    expect(JSON.stringify(store.ledgerEntries("plan-repack"))).not.toContain(
      awsKey,
    );
  } finally {
    store.close();
  }
});

it("includes an exact evidence ID through the real query-file store path", async () => {
  await agenthead(["init"]);
  const store = new EvidenceStore(project);
  try {
    store.put({
      id: "context-note",
      kind: "doc",
      content: "specific guidance",
      source: { type: "command", command: "notes", exit_code: 0 },
      provenance: "observed",
      produced_by: "test",
      task_id: "test",
    });
    expect(store.searchTask("context-note")).toEqual([]);
  } finally {
    store.close();
  }
  writeFileSync(join(project, "plan.md"), "Use `context-note`");
  const packed = await agenthead([
    "pack",
    "--query-file",
    "plan.md",
    "--budget",
    "1000",
    "--json",
  ]);
  expect(packed.code).toBe(0);
  const result = JSON.parse(packed.stdout);
  expect(result.items).toContainEqual(
    expect.objectContaining({ id: "context-note", mode: "full" }),
  );
  expect(result.planRepack.added).toContain("context-note");
});

it("counts stale query-file candidates including exact ID references", async () => {
  await agenthead(["init"]);
  writeFileSync(join(project, "source.ts"), "export const oldSymbol = 1;");
  await agenthead(["ingest", "source.ts"]);
  writeFileSync(join(project, "source.ts"), "changed");
  writeFileSync(join(project, "plan.md"), "Edit `source.ts` and oldSymbol()");
  const packed = await agenthead(["pack", "--query-file", "plan.md", "--json"]);
  expect(packed.code).toBe(0);
  expect(JSON.parse(packed.stdout).skippedStale).toBe(1);
  expect(JSON.parse(packed.stdout).items).toEqual([]);
});

it("shows the filtered plan in edges layout when query-file has no task", async () => {
  await agenthead(["init"]);
  writeFileSync(join(project, "beta.ts"), "export const betaSymbol = 1;");
  await agenthead(["ingest", "beta.ts"]);
  writeFileSync(
    join(project, "plan.md"),
    "Edit `beta.ts` then check AKIAABCDEFGHIJKLMNOP.",
  );
  const result = await agenthead([
    "pack",
    "--query-file",
    "plan.md",
    "--layout",
    "edges",
    "--budget",
    "1000",
  ]);
  expect(result.code).toBe(0);
  expect(result.stdout).toContain(
    "## Plan\nEdit `beta.ts` then check [REDACTED:aws-access-key].",
  );
  expect(result.stdout).not.toContain("## Task");
  expect(result.stdout).not.toContain("AKIAABCDEFGHIJKLMNOP");
});

it("redacts graph-resolved secret filenames from query-file reports and localization", async () => {
  await agenthead(["init"]);
  const token = "AKIAABCDEFGHIJKLMNOP";
  const filename = `${token}.ts`;
  writeFileSync(
    join(project, filename),
    "export function privateSymbol() { return 1; }\n",
  );
  await agenthead(["ingest", filename]);
  writeFileSync(
    join(project, "plan.md"),
    "Edit privateSymbol() then run checks.",
  );
  const graph = new GraphStore(project);
  try {
    await graph.index();
  } finally {
    graph.close();
  }
  const result = await agenthead([
    "pack",
    "--query-file",
    "plan.md",
    "--layout",
    "edges",
    "--localize",
    "graph",
    "--budget",
    "1000",
    "--json",
  ]);
  expect(result.code).toBe(0);
  // Case-insensitive: localization reasons split and lowercase path words.
  expect(result.stdout.toLowerCase()).not.toContain(token.toLowerCase());
  const packed = JSON.parse(result.stdout);
  expect(packed.planRepack.resolved).toContainEqual({
    name: "privateSymbol",
    files: ["[REDACTED:aws-access-key].ts"],
  });
  expect(packed.localization.status).toBe("applied");
  expect(packed.planRepack.localization).toEqual(packed.localization);
  const store = new EvidenceStore(project);
  try {
    expect(
      JSON.stringify(store.ledgerEntries("plan-repack")).toLowerCase(),
    ).not.toContain(token.toLowerCase());
  } finally {
    store.close();
  }
});
