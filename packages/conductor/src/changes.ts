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
} from "@atelyohq/cortex-core";

interface FileState {
  bytes: Buffer;
  mode: number;
}
export type Snapshot = Map<string, FileState>;

/** Audit storage separately from source evidence, including ignored entries.
 * Never follow symlinks or include database/blob contents in a source diff.
 */
export function snapshotStorage(cwd: string): Map<string, string> {
  const files = new Map<string, string>();
  const visit = (path: string) => {
    const absolute = join(cwd, path);
    const stat = lstatSync(absolute, { throwIfNoEntry: false });
    if (!stat) return;
    const content = stat.isSymbolicLink()
      ? readlinkSync(absolute)
      : stat.isFile()
        ? createHash("sha256").update(readFileSync(absolute)).digest("hex")
        : "";
    files.set(path, `${stat.mode}:${content}`);
    if (stat.isDirectory())
      for (const name of readdirSync(absolute)) visit(`${path}/${name}`);
  };
  visit(".cortex");
  return files;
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
    if (path === ".cortex" || path.startsWith(".cortex/")) continue;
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
