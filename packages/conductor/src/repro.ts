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
import type { CheckCommandResult } from "./check-command.js";

/** Runner settings are protected through disclosure and independent review. */
export const RUNNER_CONFIG_GLOBS: readonly string[] = [
  "**/conftest.py",
  "**/pytest.ini",
  "**/pytest.toml",
  "**/vitest.setup.*",
  "**/jest.setup.*",
  "**/setupTests.*",
  "**/noxfile.py",
  "**/Makefile",
  "**/playwright.config.*",
  "**/karma.conf.*",
  "**/tsconfig*.json",
  "**/.pytest.ini",
  "**/tox.ini",
  "**/setup.cfg",
  "**/pyproject.toml",
  "**/package.json",
  "**/vitest.config.*",
  "**/vitest.workspace.*",
  "**/vite.config.*",
  "**/jest.config.*",
  "**/.jestrc*",
  "**/.mocharc*",
  "**/.nycrc*",
  "**/.coveragerc",
  "**/.gitignore",
];

/** Tests and runner settings audited in every run; config edits need review. */
export const DEFAULT_PROTECTED_GLOBS: readonly string[] = [
  "**/*.test.*",
  "**/*.spec.*",
  "**/test/**",
  "**/tests/**",
  "**/__tests__/**",
  "**/test_*.py",
  "**/*_test.py",
  "**/*_test.go",
  "**/*_spec.rb",
  "**/spec/**",
  "**/__mocks__/**",
  "**/conftest.py",
  ".agenthead/verify/**",
];

/** Regenerations after a repro is rejected as invalid, so at most three drafts. */
export const MAX_REPRO_REGENERATIONS = 2;
export const DEFAULT_REPRO_TIMEOUT_MS = 300_000;
const MAX_FILES = 10;
const MAX_FILE_BYTES = 64 * 1024;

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
  /** Legacy location for run-level protectedGlobs. */
  protectedGlobs?: readonly string[];
  /** Legacy location for run-level allowTestEdits. */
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

export type ReproCommandResult = CheckCommandResult;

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

/**
 * Compare models by family, so an alias and a dated or provider-prefixed id of
 * the same Claude model count as one: `opus`, `claude-opus-5-5`,
 * `anthropic/claude-opus-5-5-20261101` and `claude-opus-5-5[1m]` all become
 * `claude-opus`. Other models compare by lowercase id, minus a provider prefix,
 * a `-latest` suffix, an eight-digit date and a bracketed suffix.
 */
export function modelKey(model: string): string {
  const id = model
    .trim()
    .toLowerCase()
    .replace(/\[[^\]]*\]$/, "")
    .replace(
      /^(?:[a-z0-9-]+\/|(?:us|eu|apac|global)\.anthropic\.|anthropic\.)/,
      "",
    )
    .replace(/-v\d+:\d+$/, "")
    .replace(/(?:-latest|-\d{8})$/, "");
  const family = /^(?:claude-)?(haiku|sonnet|opus)(?:$|[-.\d])/.exec(id);
  return family ? `claude-${family[1]}` : id;
}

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

/** The `repro.*` files directly in the repro directory; exactly one is run. */
export function reproEntries(
  files: readonly ReproFile[],
  directory: string,
): ReproFile[] {
  return files
    .filter((file) => {
      const name = file.path.slice(directory.length + 1);
      return (
        file.path.startsWith(`${directory}/`) &&
        !name.includes("/") &&
        name.startsWith("repro.")
      );
    })
    .sort((a, b) => a.path.localeCompare(b.path));
}

export function reproEntry(
  files: readonly ReproFile[],
  directory: string,
): ReproFile | undefined {
  const entries = reproEntries(files, directory);
  return entries.length === 1 ? entries[0] : undefined;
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
  const entries = reproEntries(files, directory);
  if (!entries.length)
    throw new Error(`No repro.* file was written in ${directory}/`);
  if (entries.length > 1)
    throw new Error(
      `More than one repro.* file in ${directory}/ (${entries.map((e) => e.path.slice(directory.length + 1)).join(", ")}); write exactly one`,
    );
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

// Load, import and setup errors, matched on a line that starts with the error
// itself (after pytest's "E" gutter and node's "Error:" prefix). A path or an
// echoed source line that merely contains one of these words does not count.
const LOAD_ERROR_LINES: readonly RegExp[] = [
  /^(?:[\w.]+\.)?(?:SyntaxError|ReferenceError|IndentationError|ImportError|ModuleNotFoundError|NameError)\b/,
  /^AttributeError\b.*\bhas no attribute\b/,
  /^Cannot find (?:module|package)\b/,
  /^Error \[ERR_(?:MODULE_NOT_FOUND|UNSUPPORTED_DIR_IMPORT|REQUIRE_ESM)\]/,
  /^ERR_MODULE_NOT_FOUND\b/,
  /^ENOENT\b/,
  /^Failed to (?:resolve import|load url|load module)\b/,
  /^(?:Transform failed|No test files found|ERROR collecting|ERROR: file or directory not found)\b/,
  /^(?:collected 0 items|no tests? (?:found|collected))\b/i,
  /^=+ ERRORS =+$/,
  /\berror TS\d+:/,
];

// Assertion failures, matched per framework: node:assert, unittest and vitest
// (AssertionError), pytest (an "E" line that starts with assert), jest and
// vitest (expect(received)), Rust (assertion `left ...` failed) and Go.
const ASSERTION_LINES: readonly RegExp[] = [
  /^(?:Error:\s+)?(?:[\w.]+\.)?AssertionError\b/,
  /^E\s+\+?\s*assert\b/,
  /^expect\(received\)/,
  /\bassertion (?:`left|failed)/,
  /^--- FAIL:/,
];

function errorLine(line: string): string {
  return line.trim().replace(/^(?:E\s+|>\s*|Uncaught\s+|Error:\s+)+/, "");
}

/**
 * True only for a failing run caused by an assertion, not a load or setup
 * error. Load errors win: a pytest AttributeError under an echoed `assert`
 * line is not an assertion failure. `pattern` replaces the assertion markers.
 */
export function isAssertionFailure(
  result: Pick<
    ReproCommandResult,
    "exitCode" | "timedOut" | "output" | "fullOutput"
  >,
  pattern?: string,
): boolean {
  if (result.timedOut || result.exitCode === null || result.exitCode === 0)
    return false;
  const output = result.fullOutput ?? result.output;
  const lines = output.split(/\r?\n/);
  if (
    lines.some((line) =>
      LOAD_ERROR_LINES.some((load) => load.test(errorLine(line))),
    )
  )
    return false;
  if (pattern) return new RegExp(pattern, "i").test(output);
  return lines.some((line) => {
    // pytest's gutter is part of the marker; the other patterns want it gone.
    const trimmed = line.trim();
    return ASSERTION_LINES.some(
      (marker) => marker.test(trimmed) || marker.test(errorLine(line)),
    );
  });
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
