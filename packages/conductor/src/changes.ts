import { execFileSync } from "node:child_process";
import { isUtf8 } from "node:buffer";
import {
  lstatSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  statSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import {
  ExcludedPathError,
  OutsideProjectError,
  StoreSourceError,
  WorkspaceBoundary,
  snapshotEvidenceRows,
  type EvidenceRowsSnapshot,
} from "@agenthead/core";

interface FileState {
  bytes: Buffer;
  mode: number;
}
export type Snapshot = Map<string, FileState>;

/** Git metadata is not part of the worktree file snapshot. Include symbolic
 * targets as well as object IDs so switching branches at the same SHA is seen.
 */
export function snapshotGitRefs(cwd: string): {
  head: string;
  refs: string;
} {
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      timeout: 5000,
      maxBuffer: 16 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
  let head: string;
  try {
    head = git("rev-parse", "--verify", "--quiet", "HEAD").trim();
  } catch (error) {
    // An unborn HEAD is valid; any other audit failure must stop verification.
    if ((error as { status?: number }).status !== 1) throw error;
    head = "unborn";
  }
  try {
    head += `\n${git("symbolic-ref", "--quiet", "HEAD").trim()}`;
  } catch (error) {
    if ((error as { status?: number }).status !== 1) throw error;
    if (head === "unborn") throw error;
    // Detached HEAD: the SHA above fully identifies it.
  }
  return {
    head,
    refs: git(
      "for-each-ref",
      "--sort=refname",
      "--format=%(refname)%00%(objectname)%00%(symref)",
    ),
  };
}

interface StorageSnapshot {
  files: Map<string, string>;
  database?: EvidenceRowsSnapshot;
  eventSizes: Record<string, number>;
}

const eventLogs = new Set([
  ".agenthead/cli-events.jsonl",
  ".agenthead/telemetry.jsonl",
]);

/** Audit ignored storage too, without following links or diffing private data. */
export function snapshotStorage(
  cwd: string,
  baseline?: StorageSnapshot,
): StorageSnapshot {
  const files = new Map<string, string>();
  const eventSizes: Record<string, number> = {};
  const visit = (path: string) => {
    const absolute = join(cwd, path);
    const stat = lstatSync(absolute, { throwIfNoEntry: false });
    if (!stat) return;
    if (path === ".agenthead" && !stat.isDirectory())
      throw new Error("Not a storage directory: .agenthead");
    if (/^\.agenthead\/graph\.db[^/]*$/.test(path)) return;
    if (/^\.agenthead\/agenthead\.db(?:-wal|-shm)?$/.test(path)) {
      if (!stat.isFile())
        throw new Error(`Not a regular storage file: ${path}`);
      return;
    }
    let content = "";
    if (stat.isSymbolicLink()) content = readlinkSync(absolute);
    else if (stat.isFile()) {
      let bytes = readFileSync(absolute);
      if (eventLogs.has(path)) {
        eventSizes[path] = bytes.length;
        // Compare the old prefix's hash; additions alone may change this file.
        bytes = bytes.subarray(0, baseline?.eventSizes[path]);
      }
      content = createHash("sha256").update(bytes).digest("hex");
    }
    files.set(path, `${stat.mode}:${content}`);
    if (stat.isDirectory())
      for (const name of readdirSync(absolute)) visit(`${path}/${name}`);
  };
  visit(".agenthead");
  return {
    files,
    eventSizes,
    database: lstatSync(join(cwd, ".agenthead/agenthead.db"), {
      throwIfNoEntry: false,
    })
      ? snapshotEvidenceRows(
          join(cwd, ".agenthead/agenthead.db"),
          baseline?.database,
        )
      : undefined,
  };
}

/** Allow AgentHead appends and explicit mutable fields; protect all other state. */
export function storageChanges(cwd: string, before: StorageSnapshot): string[] {
  const after = snapshotStorage(cwd, before);
  const telemetry = ".agenthead/telemetry.jsonl";
  const previous = telemetry + ".1";
  const previousStat = lstatSync(join(cwd, previous), {
    throwIfNoEntry: false,
  });
  const currentStat = lstatSync(join(cwd, telemetry), {
    throwIfNoEntry: false,
  });
  const previousSize = before.eventSizes[telemetry];
  // Rotation may replace the backup and reset the active log only if the old
  // active prefix survives byte for byte, with its original file permissions.
  const rotated =
    previousStat?.isFile() &&
    currentStat?.isFile() &&
    currentStat.mode === previousStat.mode &&
    (previousSize === undefined
      ? !before.files.has(telemetry) && !before.files.has(previous)
      : previousStat.size >= previousSize &&
        `${previousStat.mode}:${createHash("sha256")
          .update(readFileSync(join(cwd, previous)).subarray(0, previousSize))
          .digest("hex")}` === before.files.get(telemetry));
  const paths = [
    ...new Set([...before.files.keys(), ...after.files.keys()]),
  ].filter((path) => {
    if (rotated && (path === telemetry || path === previous)) return false;
    if (eventLogs.has(path) && after.eventSizes[path] !== undefined) {
      if (!before.files.has(path)) return false;
      if (
        before.eventSizes[path] !== undefined &&
        after.eventSizes[path]! < before.eventSizes[path]!
      )
        return true;
    }
    if (
      (path === ".agenthead" ||
        path === ".agenthead/blobs" ||
        path.startsWith(".agenthead/blobs/")) &&
      !before.files.has(path)
    )
      return false;
    return before.files.get(path) !== after.files.get(path);
  });
  const rows = after.database;
  if (
    before.database &&
    (!rows ||
      rows.schema !== before.database.schema ||
      [...before.database.tables].some(
        ([name, table]) => rows.tables.get(name)?.hash !== table.hash,
      ))
  )
    paths.push(".agenthead/agenthead.db");
  return paths;
}

/** Capture actual worktree bytes, including staged and untracked files. */
export function snapshot(cwd: string): Snapshot {
  const paths = execFileSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
    {
      cwd,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const boundary = new WorkspaceBoundary(cwd);
  const files: Snapshot = new Map();
  for (const path of new Set(paths.split("\0").filter(Boolean))) {
    if (path === ".agenthead" || path.startsWith(".agenthead/")) continue;
    try {
      const { absolutePath } = boundary.resolveSource(path);
      const stat = statSync(absolutePath);
      if (stat.isFile()) {
        files.set(path, {
          bytes: readFileSync(absolutePath),
          mode: stat.mode & 0o777,
        });
      }
    } catch (error) {
      if (
        error instanceof ExcludedPathError ||
        error instanceof OutsideProjectError ||
        error instanceof StoreSourceError ||
        ["ENOENT", "ENOTDIR"].includes(
          (error as NodeJS.ErrnoException).code ?? "",
        )
      )
        continue;
      throw error;
    }
  }
  return files;
}

function lines(bytes: Buffer | undefined, prefix: string): string[] {
  if (!bytes?.length) return [];
  const text = bytes.toString("utf8");
  const parts = text.split("\n");
  if (text.endsWith("\n")) parts.pop();
  const result = parts.map((line) => prefix + line);
  if (!text.endsWith("\n")) result.push("\\ No newline at end of file");
  return result;
}

const hash = (bytes: Buffer | undefined) =>
  bytes ? createHash("sha256").update(bytes).digest("hex") : "absent";

/** A full-file unified diff avoids attributing pre-existing dirty files to a run. */
export function changes(
  before: Snapshot,
  after: Snapshot,
): { files: string[]; diff: string } {
  const files: string[] = [];
  const diff: string[] = [];
  for (const path of new Set([...before.keys(), ...after.keys()])) {
    const old = before.get(path);
    const next = after.get(path);
    if (
      old?.mode === next?.mode &&
      old?.bytes.equals(next?.bytes ?? Buffer.alloc(0))
    )
      continue;
    files.push(path);
    diff.push(
      `diff --git ${JSON.stringify("a/" + path)} ${JSON.stringify("b/" + path)}`,
    );
    if (old?.mode !== next?.mode)
      diff.push(
        `mode ${old?.mode.toString(8) ?? "absent"} -> ${next?.mode.toString(8) ?? "absent"}`,
      );
    if (
      [old, next].some(
        (state) => state && (!isUtf8(state.bytes) || state.bytes.includes(0)),
      )
    ) {
      diff.push(`Binary content: ${hash(old?.bytes)} -> ${hash(next?.bytes)}`);
    } else {
      const removed = lines(old?.bytes, "-");
      const added = lines(next?.bytes, "+");
      const count = (rows: string[]) =>
        rows.filter((line) => !line.startsWith("\\")).length;
      diff.push(
        `--- ${old ? JSON.stringify("a/" + path) : "/dev/null"}`,
        `+++ ${next ? JSON.stringify("b/" + path) : "/dev/null"}`,
        `@@ -${removed.length ? 1 : 0},${count(removed)} +${added.length ? 1 : 0},${count(added)} @@`,
        ...removed,
        ...added,
      );
    }
  }
  return { files, diff: diff.length ? diff.join("\n") + "\n" : "" };
}
