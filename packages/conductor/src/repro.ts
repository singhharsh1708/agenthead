import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { Snapshot } from "./changes.js";

/** Test files an implementer may not edit unless `allowTestEdits` is set. */
export const DEFAULT_PROTECTED_GLOBS: readonly string[] = [
  "**/*.test.*",
  "**/*.spec.*",
  "**/test/**",
  "**/tests/**",
  "**/__tests__/**",
  "**/test_*.py",
  "**/*_test.py",
  "**/*_test.go",
  ".agenthead/verify/**",
];

/** Regenerations after a repro is rejected as invalid, so at most three drafts. */
export const MAX_REPRO_REGENERATIONS = 2;
export const DEFAULT_REPRO_TIMEOUT_MS = 300_000;
const MAX_FILES = 10;
const MAX_FILE_BYTES = 64 * 1024;
const OUTPUT_BYTES = 64 * 1024;

export interface ReproOptions {
  /**
   * argv, run without a shell in a disposable copy of the project. `{file}` is
   * replaced with the repro file's path relative to the project directory.
   */
  command: readonly string[];
  /**
   * Optional whole-suite argv, run on the base copy and after the change. A
   * suite that passed on base must still pass.
   */
  regressionCommand?: readonly string[];
  /** Replaces DEFAULT_PROTECTED_GLOBS. Matched against project-relative paths. */
  protectedGlobs?: readonly string[];
  /** Permit edits to protected files; they are still recorded as evidence. */
  allowTestEdits?: boolean;
  /** Verifier model must differ from the implementer's (default true). */
  requireDistinctModel?: boolean;
  /** Per command, in milliseconds. */
  timeoutMs?: number;
  /**
   * JavaScript regular expression source that marks a failure as an assertion
   * failure. The default covers vitest, jest, node:test, pytest and Rust.
   */
  assertionPattern?: string;
}

export type ReproOutcome =
  | "verified"
  | "incomplete"
  | "repro_invalid"
  | "repro_failed_after"
  | "regression"
  | "blocked_protected_edit"
  | "spec_conflict";

export interface ReproCommandResult {
  command: string;
  exitCode: number | null;
  timedOut: boolean;
  output: string;
}

export interface ReproSummary {
  outcome: ReproOutcome;
  /** Git HEAD when the run started; "unborn" in an empty repository. */
  baseHead: string;
  /** Digest of the project files before implementation. */
  baseDigest: string;
  /** Digest of the project files when the repro last passed or failed after. */
  afterDigest?: string;
  reproPath?: string;
  /** Hash of every file in the repro, recoverable from the ledger fact. */
  reproHash?: string;
  /** Invalid drafts that were regenerated. */
  regenerations: number;
  author?: { agent: string; model: string };
  base?: { exitCode: number | null; assertionFailure: boolean };
  after?: { exitCode: number | null };
  regression?: { base: number | null; after?: number | null };
  protectedEdits?: string[];
  allowedProtectedEdits?: string[];
  specConflict?: string;
}

export interface ReproFile {
  /** Project-relative, forward slashes. */
  path: string;
  content: Buffer;
}

const sha256 = (value: Buffer | string) =>
  createHash("sha256").update(value).digest("hex");

/** Names a task's repro directory; never trusts the task ID as a path. */
export function reproDirectory(taskId: string): string {
  const safe = taskId.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "_");
  return `.agenthead/verify/${safe || "task"}`;
}

export function validateReproOptions(options: ReproOptions): void {
  const argv = (value: unknown, name: string, needFile: boolean) => {
    if (
      !Array.isArray(value) ||
      !value.length ||
      !value.every((part) => typeof part === "string" && part.length)
    )
      throw new TypeError(`${name} must be a non-empty array of strings`);
    if (needFile && !value.some((part: string) => part.includes("{file}")))
      throw new TypeError(`${name} must contain {file}`);
  };
  argv(options.command, "repro.command", true);
  if (options.regressionCommand !== undefined)
    argv(options.regressionCommand, "repro.regressionCommand", false);
  if (
    options.protectedGlobs !== undefined &&
    (!Array.isArray(options.protectedGlobs) ||
      !options.protectedGlobs.every(
        (glob) => typeof glob === "string" && glob.length,
      ))
  )
    throw new TypeError("repro.protectedGlobs must be an array of globs");
  if (
    options.timeoutMs !== undefined &&
    (!Number.isSafeInteger(options.timeoutMs) ||
      options.timeoutMs < 1 ||
      options.timeoutMs >= 2 ** 31)
  )
    throw new TypeError(
      "repro.timeoutMs must be a positive integer below 2^31",
    );
  if (options.assertionPattern !== undefined)
    new RegExp(options.assertionPattern);
}

/** `**` crosses directories, `*` and `?` stay within one path segment. */
export function globToRegExp(glob: string): RegExp {
  let source = "";
  for (let i = 0; i < glob.length; i++) {
    const char = glob[i]!;
    if (char === "*") {
      if (glob[i + 1] === "*") {
        i++;
        if (glob[i + 1] === "/") {
          i++;
          source += "(?:.*/)?";
        } else source += ".*";
      } else source += "[^/]*";
    } else if (char === "?") source += "[^/]";
    else source += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${source}$`);
}

export function protectedMatcher(
  globs: readonly string[],
): (path: string) => boolean {
  const patterns = globs.map(globToRegExp);
  return (path) => {
    const normal = path.replaceAll("\\", "/");
    return patterns.some((pattern) => pattern.test(normal));
  };
}

/** A stable digest of every captured project file, its mode and bytes. */
export function digestSnapshot(snapshot: Snapshot): string {
  const hash = createHash("sha256");
  for (const path of [...snapshot.keys()].sort()) {
    const state = snapshot.get(path)!;
    hash.update(`${path}\0${state.mode}\0${sha256(state.bytes)}\n`);
  }
  return hash.digest("hex");
}

export function reproHash(files: readonly ReproFile[]): string {
  const hash = createHash("sha256");
  for (const file of [...files].sort((a, b) => a.path.localeCompare(b.path)))
    hash.update(`${file.path}\0${sha256(file.content)}\n`);
  return hash.digest("hex");
}

/** The file the command runs: the first `repro.*` in the repro directory. */
export function reproEntry(
  files: readonly ReproFile[],
  directory: string,
): ReproFile | undefined {
  return [...files]
    .sort((a, b) => a.path.localeCompare(b.path))
    .find((file) => file.path.startsWith(`${directory}/repro.`));
}

/** Read the repro the verifier wrote. Anything but plain small files is refused. */
export function collectRepro(root: string, directory: string): ReproFile[] {
  const files: ReproFile[] = [];
  const walk = (path: string) => {
    const absolute = join(root, path);
    const stat = lstatSync(absolute, { throwIfNoEntry: false });
    if (!stat) return;
    if (stat.isSymbolicLink())
      throw new Error(`Repro contains a symbolic link: ${path}`);
    if (stat.isDirectory()) {
      for (const name of readdirSync(absolute).sort()) walk(`${path}/${name}`);
      return;
    }
    if (!stat.isFile()) throw new Error(`Repro contains a non-file: ${path}`);
    if (stat.size > MAX_FILE_BYTES)
      throw new Error(`Repro file ${path} exceeds ${MAX_FILE_BYTES} bytes`);
    files.push({ path, content: readFileSync(absolute) });
    if (files.length > MAX_FILES)
      throw new Error(`Repro has more than ${MAX_FILES} files`);
  };
  walk(directory);
  if (!reproEntry(files, directory))
    throw new Error(`No repro.* file was written in ${directory}/`);
  return files;
}

/** Replace the repro directory with exactly these bytes. */
export function writeRepro(
  root: string,
  directory: string,
  files: readonly ReproFile[],
): void {
  rmSync(join(root, directory), { recursive: true, force: true });
  for (const file of files) {
    const absolute = join(root, file.path);
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, file.content);
  }
}

export function renderCommand(argv: readonly string[], file: string): string[] {
  return argv.map((part) => part.replaceAll("{file}", file));
}

/** Run argv with no shell; exit status and combined output tail are kept. */
export function runCommand(
  argv: readonly string[],
  cwd: string,
  timeoutMs: number,
): Promise<ReproCommandResult> {
  const [binary, ...args] = argv;
  const command = argv.join(" ");
  return new Promise((done) => {
    execFile(
      binary!,
      args,
      {
        cwd,
        timeout: timeoutMs,
        killSignal: "SIGKILL",
        maxBuffer: 16 * 1024 * 1024,
        encoding: "utf8",
        env: process.env,
      },
      (error, stdout, stderr) => {
        const failure = error as
          (NodeJS.ErrnoException & { killed?: boolean; code?: unknown }) | null;
        const text = `${stdout ?? ""}${stderr ?? ""}`;
        const tail =
          text.length > OUTPUT_BYTES ? text.slice(-OUTPUT_BYTES) : text;
        done({
          command,
          exitCode: !failure
            ? 0
            : typeof failure.code === "number"
              ? failure.code
              : null,
          timedOut: Boolean(failure?.killed),
          output:
            failure && typeof failure.code === "string" && !text
              ? `${failure.code}: ${failure.message}`
              : tail,
        });
      },
    );
  });
}

// A run that cannot even load the test is not a demonstration of the bug.
const NOT_AN_ASSERTION =
  /SyntaxError|ReferenceError|Cannot find (?:module|package)|ERR_MODULE_NOT_FOUND|ModuleNotFoundError|ImportError|Failed to resolve import|Failed to load (?:url|module)|collection error|No test files found|no tests? (?:found|collected)|error TS\d+|Transform failed|Unexpected token/i;
const DEFAULT_ASSERTION =
  /AssertionError|AssertError|assertion (?:failed|`)|expect\(received\)|\bassert\b/i;

/** True only for a failing run caused by an assertion, not a load or setup error. */
export function isAssertionFailure(
  result: ReproCommandResult,
  pattern?: string,
): boolean {
  if (result.timedOut || result.exitCode === null || result.exitCode === 0)
    return false;
  if (NOT_AN_ASSERTION.test(result.output)) return false;
  return (pattern ? new RegExp(pattern, "i") : DEFAULT_ASSERTION).test(
    result.output,
  );
}

/** `SPEC_CONFLICT: reason` on its own line is the implementer's way out. */
export function specConflict(message: string): string | undefined {
  const match = /^SPEC_CONFLICT:[ \t]*(.*)$/m.exec(message);
  return match ? match[1]!.trim() || "no reason given" : undefined;
}

export function tail(text: string, bytes = 4000): string {
  return text.length > bytes ? `...${text.slice(-bytes)}` : text;
}

export { sha256 as reproSha256 };
