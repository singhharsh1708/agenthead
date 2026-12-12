import {
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  ExcludedPathError,
  OutsideProjectError,
  StoreSourceError,
  WorkspaceBoundary,
} from "@agenthead/core";
import {
  basename,
  dirname,
  join,
  posix,
  relative,
  resolve,
  sep,
} from "node:path";
import { changes, type Snapshot } from "./changes.js";
import {
  DEFAULT_PROTECTED_GLOBS,
  RUNNER_CONFIG_GLOBS,
  protectedMatcher,
} from "./repro.js";

export interface ProtectionSummary {
  allowTestEdits: boolean;
  blockedEdits: string[];
  allowedEdits: string[];
  configEdits: string[];
  addedTests: string[];
}

export interface ProtectionState {
  hash: string;
  mode: number;
  /** Only runner settings need content retained for review. */
  bytes?: Buffer;
  runnerArtifact?: boolean;
}
export type ProtectionSnapshot = Map<string, ProtectionState>;

export const SKIPPED_PROTECTION_DIRECTORIES = new Set([
  ".git",
  ".agenthead",
  "node_modules",
  ".venv",
  "venv",
  ".tox",
  ".nox",
  "site-packages",
  "__pycache__",
  "build",
  "dist",
  "target",
  ".mypy_cache",
  ".pytest_cache",
  ".ruff_cache",
  ".hypothesis",
  ".cache",
  "coverage",
  "htmlcov",
]);

const sha256 = (bytes: Buffer | string) =>
  createHash("sha256").update(bytes).digest("hex");

/** Compare hashes; only retained runner settings produce source diffs. */
export function protectionChanges(
  before: ProtectionSnapshot,
  after: ProtectionSnapshot,
) {
  const files = [...new Set([...before.keys(), ...after.keys()])].filter(
    (path) => {
      const old = before.get(path);
      const next = after.get(path);
      return old?.hash !== next?.hash || old?.mode !== next?.mode;
    },
  );
  const diff = files
    .map((path) => {
      const old = before.get(path);
      const next = after.get(path);
      if (old?.bytes !== undefined || next?.bytes !== undefined) {
        const retained = (state: ProtectionState | undefined): Snapshot =>
          state?.bytes === undefined
            ? new Map()
            : new Map([[path, { bytes: state.bytes, mode: state.mode }]]);
        return changes(retained(old), retained(next)).diff;
      }
      return `diff --git ${JSON.stringify("a/" + path)} ${JSON.stringify("b/" + path)}\nmode ${old?.mode.toString(8) ?? "absent"} -> ${next?.mode.toString(8) ?? "absent"}\nSHA256: ${old?.hash ?? "absent"} -> ${next?.hash ?? "deleted"}\n`;
    })
    .join("");
  return { files, diff };
}

const configMatches = protectedMatcher(RUNNER_CONFIG_GLOBS);
export const isRunnerConfig = (path: string): boolean => configMatches(path);

/** The index file of the repository holding `cwd`, including worktrees. */
function gitIndex(cwd: string): string | undefined {
  for (let dir = cwd; ; dir = dirname(dir)) {
    const path = join(dir, ".git");
    const git = lstatSync(path, { throwIfNoEntry: false });
    if (git?.isDirectory()) return join(path, "index");
    if (git) {
      if (!git.isFile()) return undefined;
      try {
        const gitdir = /^gitdir: ([^\r\n]+)/.exec(readFileSync(path, "utf8"));
        return gitdir
          ? join(resolve(dir, gitdir[1]!.trim()), "index")
          : undefined;
      } catch {
        return undefined;
      }
    }
    if (dirname(dir) === dir) return undefined;
  }
}

const trackedCache = new Map<string, { key: string; files: string[] }>();

/**
 * Files git tracks under `cwd`, relative to it; empty without git or a repo.
 * Starting git costs about 100 ms on Windows and runs around every agent call,
 * so the list is reused while the index file is unchanged.
 */
function trackedFiles(cwd: string): string[] {
  const index = gitIndex(cwd);
  const stat = index ? lstatSync(index, { throwIfNoEntry: false }) : undefined;
  const key = stat
    ? `${index}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}:${stat.ino}`
    : undefined;
  const cached = trackedCache.get(cwd);
  if (key && cached?.key === key) return cached.files;
  const result = spawnSync("git", ["ls-files", "-z"], {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  const files =
    result.status === 0 && typeof result.stdout === "string"
      ? result.stdout.split("\0").filter(Boolean)
      : [];
  if (key) trackedCache.set(cwd, { key, files });
  return files;
}

/** Include ignored project artifacts and link targets, without following links. */
export function protectionSnapshot(
  cwd: string,
  globs: readonly string[] = DEFAULT_PROTECTED_GLOBS,
): ProtectionSnapshot {
  const matches = protectedMatcher(globs);
  const files: ProtectionSnapshot = new Map();
  const boundary = new WorkspaceBoundary(cwd);
  const capture = (
    path: string,
    mode: number,
    config = isRunnerConfig(path),
  ) => {
    try {
      const bytes = boundary.readSource(path);
      files.set(path, {
        hash: sha256(bytes),
        mode,
        ...(config ? { bytes } : {}),
        runnerArtifact: isRunnerArtifact(path, mode),
      });
    } catch (error) {
      if (
        error instanceof ExcludedPathError ||
        error instanceof OutsideProjectError ||
        error instanceof StoreSourceError
      )
        return;
      throw error;
    }
  };
  let skippedFolder = false;
  const visit = (directory: string) => {
    for (const entry of readdirSync(join(cwd, directory), {
      withFileTypes: true,
    })) {
      if (
        entry.isDirectory() &&
        SKIPPED_PROTECTION_DIRECTORIES.has(entry.name)
      ) {
        if (entry.name !== ".git" && entry.name !== ".agenthead")
          skippedFolder = true;
        continue;
      }
      const path = directory ? `${directory}/${entry.name}` : entry.name;
      const absolute = join(cwd, path);
      const stat = lstatSync(absolute);
      if (stat.isSymbolicLink()) {
        if (isProtectedLink(cwd, path, matches))
          files.set(path, {
            hash: sha256(readlinkSync(absolute)),
            mode: stat.mode,
          });
      } else if (stat.isDirectory()) visit(path);
      else if (
        stat.isFile() &&
        (matches(path) ||
          isRunnerConfig(path) ||
          isRunnerArtifact(path, stat.mode))
      ) {
        capture(path, stat.mode);
      }
    }
  };
  visit("");
  // The walk skips folders by name (build, target, coverage, ...), but a repo
  // can track real tests there (Sphinx keeps fixtures under .../target/).
  // Tracked protected or runner files in skipped folders are captured too,
  // so editing or deleting them is seen like anywhere else.
  for (const path of skippedFolder ? trackedFiles(cwd) : []) {
    if (files.has(path)) continue;
    const segments = path.split("/");
    if (
      !segments
        .slice(0, -1)
        .some((part) => SKIPPED_PROTECTION_DIRECTORIES.has(part)) ||
      segments[0] === ".git" ||
      segments[0] === ".agenthead"
    )
      continue;
    if (!matches(path) && !isRunnerConfig(path)) continue;
    const stat = lstatSync(join(cwd, path), { throwIfNoEntry: false });
    if (!stat) continue; // Deleted: absent from this snapshot, so it shows as removed.
    if (stat.isSymbolicLink())
      files.set(path, {
        hash: sha256(readlinkSync(join(cwd, path))),
        mode: stat.mode,
      });
    else if (stat.isFile()) capture(path, stat.mode);
  }
  // Local files named by npm scripts are runner inputs even with unusual names.
  for (const [path, state] of [...files]) {
    if (basename(path) !== "package.json") continue;
    let scripts: unknown[];
    try {
      const value = JSON.parse(state.bytes!.toString("utf8")) as {
        scripts?: Record<string, unknown>;
      };
      scripts = Object.values(value.scripts ?? {});
    } catch {
      // Invalid package JSON is still captured as configuration for review.
      continue;
    }
    for (const script of scripts) {
      if (typeof script !== "string") continue;
      for (const token of script.match(
        /[\w./-]+\.[cm]?[jt]s|[\w./-]+\.(?:py|sh)/g,
      ) ?? []) {
        const local = posix.normalize(posix.join(posix.dirname(path), token));
        if (local === ".." || local.startsWith("../")) continue;
        const segments = local.split("/");
        if (segments.some((part) => SKIPPED_PROTECTION_DIRECTORIES.has(part)))
          continue;
        if (
          segments.slice(0, -1).some((_, index) =>
            lstatSync(join(cwd, ...segments.slice(0, index + 1)), {
              throwIfNoEntry: false,
            })?.isSymbolicLink(),
          )
        )
          continue;
        const stat = lstatSync(join(cwd, local), { throwIfNoEntry: false });
        if (stat?.isFile()) capture(local, stat.mode, true);
      }
    }
  }
  return files;
}

/** Resolve link chains, including dangling targets and linked parent directories. */
function linkDestination(path: string): string {
  let pending = resolve(path);
  for (let hops = 0; hops < 40; hops++) {
    const parts = pending.split(sep);
    let followed = false;
    for (let i = 1; i <= parts.length; i++) {
      const prefix = parts.slice(0, i).join(sep) || sep;
      if (!lstatSync(prefix, { throwIfNoEntry: false })?.isSymbolicLink())
        continue;
      pending = resolve(
        dirname(prefix),
        readlinkSync(prefix),
        ...parts.slice(i),
      );
      followed = true;
      break;
    }
    if (!followed) return pending;
  }
  return pending;
}

function isProtectedLink(
  cwd: string,
  path: string,
  matches: (path: string) => boolean,
): boolean {
  const protectedPath = (candidate: string, mode: number) =>
    matches(candidate) ||
    matches(`${candidate}/`) ||
    isRunnerConfig(candidate) ||
    isRunnerArtifact(candidate, mode);
  if (protectedPath(path, 0o120000)) return true;
  const target = linkDestination(join(cwd, path));
  const local = relative(realpathSync.native(cwd), target).split(sep).join("/");
  // Relative paths retain outside components, so e.g. ../other/tests/x.py is
  // still matched. Never follow links while walking the snapshot itself.
  const targetStat = lstatSync(target, { throwIfNoEntry: false });
  return protectedPath(local, targetStat?.mode ?? 0o120000);
}

/** Runner-named regular files must be executable or in a bin directory. */
export function isRunnerArtifact(path: string, mode = 0): boolean {
  if (
    /\.(?:pyc|pyo|pth)$|(?:^|\/)(?:sitecustomize|usercustomize)\.py$/i.test(
      path,
    )
  )
    return true;
  if ((mode & 0o170000) === 0o040000) return false;
  return (
    /(?:^|\/)(?:python(?:\d+(?:\.\d+)*)?|pytest|node|npm|npx)(?:\.(?:exe|cmd|bat))?$/i.test(
      path,
    ) &&
    (Boolean(mode & 0o111) ||
      /\.(?:exe|cmd|bat)$/i.test(path) ||
      isLink({ mode }) ||
      path.split("/").slice(0, -1).includes("bin"))
  );
}

export function isLink(state: { mode: number } | undefined): boolean {
  return state !== undefined && (state.mode & 0o170000) === 0o120000;
}
