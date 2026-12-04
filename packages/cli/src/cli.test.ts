import { spawn } from "node:child_process";
import fs, {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { EvidenceStore } from "@atelyohq/cortex-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { run } from "./cli.js";

const bin = fileURLToPath(new URL("../bin/cortex.js", import.meta.url));
const awsKey = "AKIA" + "FAKE".repeat(4);

interface Result {
  code: number | null;
  stdout: string;
  stderr: string;
  raw: Buffer;
}

let project: string;

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), "cortex-cli-"));
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
});

/**
 * Run the CLI in-process against the temp project, with `input` as stdin.
 * Most tests use this: it is the real code on a real store, without paying for
 * a Node start-up per call. The binary itself is covered at the end.
 */
async function cortex(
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

/** Run the built `bin/cortex.js` as a child process, as a user would. */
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
  const result = await cortex([...args, "--json"], input);
  expect(result.stderr).toBe("");
  expect(result.code).toBe(0);
  return JSON.parse(result.stdout) as T;
}

function write(name: string, content: string | Buffer): void {
  mkdirSync(dirname(join(project, name)), { recursive: true });
  writeFileSync(join(project, name), content);
}

describe("cortex init", () => {
  it("creates the store and is safe to repeat", async () => {
    const first = await cortex(["init"]);
    expect(first.code).toBe(0);
    expect(first.stdout).toContain("Initialized");
    expect(existsSync(join(project, ".cortex", "cortex.db"))).toBe(true);

    const second = await cortex(["init"]);
    expect(second.code).toBe(0);
    expect(second.stdout).toContain("Already initialized");
  });

  it("reports whether it created the store with --json", async () => {
    const first = await json(["init"]);
    expect(first.created).toBe(true);
    expect(first.path).toMatch(/\.cortex$/);
    expect((await json(["init"])).created).toBe(false);
  });

  it("rejects arguments", async () => {
    const result = await cortex(["init", "extra"]);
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
  ])("%s asks for cortex init and creates nothing", async (...args) => {
    write("a.txt", "hello");
    const result = await cortex(args);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("cortex init");
    expect(existsSync(join(project, ".cortex"))).toBe(false);
  });
});

describe("cortex ingest", () => {
  beforeEach(async () => {
    await cortex(["init"]);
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

    const recovered = await cortex(["recover", stored.handle]);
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
    expect((await cortex(["recover", explicit.handle])).stdout).toBe(log);
  });

  it("applies the secret filter to piped output", async () => {
    const stored = await json<{ handle: string; redacted: boolean }>(
      ["ingest", "-"],
      `token ${awsKey}\n`,
    );
    expect(stored.redacted).toBe(true);
    const recovered = await cortex(["recover", stored.handle]);
    expect(recovered.stdout).not.toContain(awsKey);
    const text = await cortex(["ingest", "-"], `token ${awsKey}\n`);
    expect(text.stdout).toContain("Secrets were redacted");
  });

  it("prints a readable summary without --json", async () => {
    const result = await cortex(["ingest", "-"], "hello\n");
    expect(result.code).toBe(0);
    expect(result.stdout).toMatch(/^Stored [\w-]+ \(tool_output, 6 bytes\)/);
    expect(result.stdout).toMatch(/cortex recover sha256:[a-f0-9]{64}:0:6/);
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
    const refused = await cortex(["ingest", "blob.bin"]);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain("not UTF-8 text");
    expect(refused.stderr).toContain("--kind tool_output");

    const stored = await json<{ handle: string }>([
      "ingest",
      "blob.bin",
      "--kind",
      "tool_output",
    ]);
    expect((await cortex(["recover", stored.handle])).raw.equals(bytes)).toBe(
      true,
    );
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
      const result = await cortex(args, input ?? "");
      expect(result.code, args.join(" ")).toBe(code);
      expect(result.stderr, args.join(" ")).toContain(message);
      expect(result.stdout).toBe("");
    }
  });

  it("refuses a file outside the project even through a symlink", async () => {
    const outside = mkdtempSync(join(tmpdir(), "cortex-outside-"));
    try {
      writeFileSync(join(outside, "private.txt"), "not yours");
      symlinkSync(join(outside, "private.txt"), join(project, "link.txt"));
      const result = await cortex(["ingest", "link.txt"]);
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("outside the project");
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("checks excluded, outside and symlinked paths before reading their bytes", async () => {
    const outside = mkdtempSync(join(tmpdir(), "cortex-outside-"));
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
        [".cortex/cortex.db", "inside the evidence store"],
      ]) {
        read.mockClear();
        const result = await cortex(["ingest", path!]);
        expect(result.code).toBe(1);
        expect(result.stderr).toContain(message);
        expect(result.stdout).toBe("");
        expect(read).not.toHaveBeenCalled();
      }
    } finally {
      read.mockRestore();
      syncBuiltinESMExports();
      rmSync(outside, { recursive: true, force: true });
    }
  });
});

interface PackJson {
  taskClass: string;
  budget: number;
  usedTokens: number;
  savedTokens: number;
  omitted: number;
  noop: boolean;
  pinnedOverflow: number;
  skippedStale: number;
  items: {
    id: string;
    kind: string;
    mode: string;
    text?: string;
    handle?: string;
    tokens: number;
  }[];
}

describe("cortex pack", () => {
  beforeEach(async () => {
    await cortex(["init"]);
  });

  it("prints the evidence that matches the task", async () => {
    write("auth.ts", "export function login() { return token; }\n");
    write("billing.ts", "export function invoice() { return total; }\n");
    await cortex(["ingest", "auth.ts"]);
    await cortex(["ingest", "billing.ts"]);
    await cortex(["ingest", "-"], "login failed: bad token\n");

    const result = await cortex([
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

  it("gives machine-readable output with --json", async () => {
    await cortex(["ingest", "-"], "login failed\n");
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
      noop: true,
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
    await cortex(["ingest", "-"], "login " + "a".repeat(40) + "\n"); // 12 tokens
    await cortex(["ingest", "-"], "login " + "b".repeat(400) + "\n"); // 102 tokens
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
    const text = await cortex(["pack", "--task", "login", "--budget", "20"]);
    expect(text.stdout).toMatch(
      /\[omitted over budget: [\w-]+; full text: cortex recover sha256:/,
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
    await cortex(["ingest", "-"], retries);
    await cortex(["ingest", "-"], unique);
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

    const viewed = await cortex(["recover", view!.handle!]);
    expect(viewed.stdout).toBe(retries);
    const left = await cortex(["recover", omitted!.handle!]);
    expect(left.stdout).toBe(unique);

    const stats = await json<StatsJson>(["stats"]);
    expect(stats.tokensSaved).toBe(pack.savedTokens);
    expect(stats).toMatchObject({ packs: 1, recoveries: 2 });
  });

  it("warns when pinned evidence alone exceeds the budget", async () => {
    await cortex(
      ["ingest", "-", "--kind", "error"],
      "login " + "x".repeat(400),
    );
    const result = await cortex(["pack", "--task", "login", "--budget", "10"]);
    expect(result.code).toBe(0);
    expect(result.stderr).toMatch(
      /warning: pinned evidence .* exceeds the budget by \d+ tokens/,
    );
    const pack = JSON.parse(
      (await cortex(["pack", "--task", "login", "--budget", "10", "--json"]))
        .stdout,
    ) as PackJson;
    expect(pack.pinnedOverflow).toBeGreaterThan(0);
  });

  it.each([1, 2])(
    "reports %i stale records on stderr in text mode",
    async (count) => {
      for (let i = 0; i < count; i++) {
        const file = `auth-${i}.ts`;
        write(file, "export const login = 1;\n");
        await cortex(["ingest", file]);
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
      const text = await cortex(["pack", "--task", "login", "--budget", "100"]);
      expect(text.code).toBe(0);
      expect(text.stdout).toContain("No evidence matched the task.");
      expect(text.stderr).toBe(
        `cortex: skipped ${count} stale evidence record${count === 1 ? "" : "s"}\n`,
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
    expect((await cortex(["recover", stored.handle])).raw).toEqual(bytes);
  });

  it("handles a task with no usable words and one with no matches", async () => {
    await cortex(["ingest", "-"], "something\n");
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
    await cortex(["ingest", "-"], "TypeError: x is undefined\n");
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
      [["pack", "--task", "x"], "--budget"],
      [["pack", "--task", "x", "--budget", "0"], "positive whole number"],
      [["pack", "--task", "x", "--budget", "1.5"], "positive whole number"],
      [["pack", "--task", "x", "--budget=-5"], "positive whole number"],
      [["pack", "--task", "x", "--budget", "ten"], "positive whole number"],
      [["pack", "--task", "x", "--budget", "5", "extra"], "takes no arguments"],
    ];
    for (const [args, message] of cases) {
      const result = await cortex(args);
      expect(result.code, args.join(" ")).toBe(2);
      expect(result.stderr, args.join(" ")).toContain(message);
    }
  });
});

describe("cortex recover", () => {
  beforeEach(async () => {
    await cortex(["init"]);
  });

  it("prints the original bytes", async () => {
    const original = "line one\nline two\n";
    const { handle } = await json<{ handle: string }>(["ingest"], original);
    const result = await cortex(["recover", handle]);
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
      const result = await cortex(["recover", handle]);
      expect(result.code, handle).toBe(2);
      expect(result.stderr).toContain("Invalid recovery handle");
    }
    expect((await cortex(["recover"])).code).toBe(2);
  });

  it("fails when the handle names nothing in this store", async () => {
    const missing = await cortex(["recover", `sha256:${"a".repeat(64)}:0:1`]);
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain("missing from the archive");

    const { handle } = await json<{ handle: string }>(["ingest"], "abc");
    const range = handle.replace(/:0:3$/, ":0:99");
    const outOfRange = await cortex(["recover", range]);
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

describe("cortex stats", () => {
  beforeEach(async () => {
    await cortex(["init"]);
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
    await cortex(["ingest", "a.ts"]);
    const { handle } = await json<{ handle: string }>(["ingest"], "login\n");
    await cortex(["ingest", "-", "--kind", "error"], "boom");
    await cortex(["recover", handle]);
    await cortex(["recover", handle]);
    await cortex(["pack", "--task", "login", "--budget", "50"]);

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
    await cortex(["ingest", "a.ts"]);
    write("a.ts", "export const login = 2;\n");
    await cortex(["pack", "--task", "login", "--budget", "50"]);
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
    expect((await cortex(["recover", handle])).code).toBe(0);
    expect(
      (await cortex(["recover", `sha256:${"a".repeat(64)}:0:1`])).code,
    ).toBe(1);
    appendFileSync(
      join(project, ".cortex", "cli-events.jsonl"),
      '{"type":"recover"}\n{"type":"recover"}\n',
    );
    const stats = await json<StatsJson>(["stats"]);
    expect(stats.recoveries).toBe(4);
    expect((await cortex(["stats"])).stdout).toMatch(/Recoveries:\s+4/);
  });

  it("sums the tokens saved by compressed views recorded in the ledger", async () => {
    const ledger = join(project, ".cortex", "cli-events.jsonl");
    const pack = { type: "pack", usedTokens: 10, omitted: 0 };
    appendFileSync(ledger, JSON.stringify({ ...pack, savedTokens: 30 }) + "\n");
    appendFileSync(ledger, '{"type":"pa'); // a torn line from a crashed run
    appendFileSync(ledger, "\n" + JSON.stringify({ ...pack, savedTokens: 12 }));
    const stats = await json<StatsJson>(["stats"]);
    expect(stats).toMatchObject({ packs: 2, tokensSaved: 42 });
  });

  it("prints a readable report", async () => {
    await cortex(["ingest"], "hello\n");
    const result = await cortex(["stats"]);
    expect(result.stdout).toMatch(/Store size:\s+\d+ bytes/);
    expect(result.stdout).toMatch(/Records:\s+1 \(0 stale\)/);
    expect(result.stdout).toMatch(/tool_output\s+1/);
    expect(result.stdout).toMatch(/Recoveries:\s+0/);
    expect(result.stdout).toMatch(/Tokens saved:\s+0/);
  });

  it("rejects arguments", async () => {
    expect((await cortex(["stats", "x"])).code).toBe(2);
  });

  it("does not follow a symlinked ledger", async () => {
    const target = join(project, "elsewhere.jsonl");
    writeFileSync(target, "");
    symlinkSync(target, join(project, ".cortex", "cli-events.jsonl"));
    const result = await cortex(["pack", "--task", "x", "--budget", "5"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("symbolic link");
    expect(readFileSync(target, "utf8")).toBe("");
  });
});

describe("cortex ledger", () => {
  beforeEach(async () => {
    await cortex(["init"]);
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
      produced_by: "cortex-cli",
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

    const text = await cortex(["ledger", "show", "--task", "t"]);
    expect(text.stdout).toContain("#4 check (executed) npm test exited 0");
    expect(text.stdout).toContain(`#5 claim (inferred) done [checks #4]`);
  });

  it("archives check output so it can be recovered", async () => {
    const check = await addCheck(1, "2 failed");
    const recovered = await cortex(["recover", check.evidence_handle!]);
    expect(recovered.stdout).toBe("2 failed");
    const text = await cortex(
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
    expect(text.stdout).toContain("Recover with: cortex recover sha256:");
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
    const outside = await cortex([
      "ledger",
      "add",
      "change",
      "--task",
      "t",
      "--diff-file",
      "../outside.diff",
    ]);
    expect(outside.code).toBe(1);
    const missing = await cortex([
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
    const text = await cortex(["ledger", "status", "--task", "t"]);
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
      (await cortex(["ledger", "status", "--task", "t"])).stdout,
    ).toContain("VERIFIED");

    await addCheck(1);
    const failed = await status();
    expect(failed.verified).toBe(false);
    expect(failed.checks).toMatchObject([{ exit_code: 1, passed: false }]);
    expect(failed.unverified_claims).toHaveLength(1);
    const text = await cortex(["ledger", "status", "--task", "t"]);
    expect(text.stdout).toContain("FAIL");
  });

  it("redacts secrets before storing", async () => {
    await add(["fact", "--text", `key ${awsKey}`]);
    await addCheck(0, `token ${awsKey}`, `deploy ${awsKey}`);
    const shown = await cortex(["ledger", "show", "--task", "t", "--json"]);
    expect(shown.stdout).not.toContain(awsKey);
    expect(shown.stdout).toContain("[REDACTED:aws-access-key]");
    const db = readFileSync(join(project, ".cortex", "cortex.db"));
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
    const result = await cortex(args);
    expect(result.code).toBe(2);
    expect(result.stderr).toMatch(message);
  });

  it("reports a refused entry as a command error", async () => {
    const result = await cortex([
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
      (await cortex(["ledger", "show", "--task", "none"])).stdout,
    ).toContain("No ledger entries");
    const bare = mkdtempSync(join(tmpdir(), "cortex-bare-"));
    try {
      const result = await cortex(
        ["ledger", "status", "--task", "t"],
        undefined,
        bare,
      );
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("cortex init");
    } finally {
      rmSync(bare, { recursive: true, force: true });
    }
  });

  it("is listed in the help", async () => {
    expect((await cortex(["--help"])).stdout).toContain("ledger status");
  });
});

describe("the command line", () => {
  it("prints help and exits 0", async () => {
    for (const args of [["--help"], ["help"], ["pack", "--help"]]) {
      const result = await cortex(args);
      expect(result.code).toBe(0);
      expect(result.stdout).toContain("Usage: cortex <command>");
      expect(result.stdout).toContain("The budget counts evidence text only");
      expect(result.stdout).toContain(
        "Binary evidence is not searchable or packed",
      );
    }
  });

  it("rejects a missing or unknown command", async () => {
    const none = await cortex([]);
    expect(none.code).toBe(2);
    expect(none.stderr).toContain("Missing command");
    const unknown = await cortex(["frobnicate"]);
    expect(unknown.code).toBe(2);
    expect(unknown.stderr).toContain('Unknown command "frobnicate"');
    // Prototype names are not commands.
    expect((await cortex(["constructor"])).code).toBe(2);
  });

  it("rejects an unknown option", async () => {
    await cortex(["init"]);
    const result = await cortex(["stats", "--bogus"]);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("--bogus");
  });

  it("reports errors as JSON on stderr with --json", async () => {
    const result = await cortex(["stats", "--json"]);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(JSON.parse(result.stderr)).toEqual({
      error: expect.stringContaining("cortex init"),
    });
    const usage = await cortex(["bogus", "--json"]);
    expect(usage.code).toBe(2);
    expect(JSON.parse(usage.stderr)).toHaveProperty("error");
  });
});

describe("the cortex binary", () => {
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
    expect(failed.stderr).toContain("cortex init");
    expect((await spawnBin(["nope"])).code).toBe(2);
    expect((await spawnBin(["init"], undefined)).code).toBe(0);
    const empty = await spawnBin(["ingest", "-"], "");
    expect(empty.code).toBe(1);
  });
});
