import {
  lstatSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  statSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  ExcludedPathError,
  OutsideProjectError,
  StorageSymlinkError,
  StoreSourceError,
} from "./errors.js";

export interface WorkspaceBoundaryOptions {
  /** Additional exclusions, matched against slash-separated project-relative paths. */
  excludedPaths?: readonly RegExp[];
}

interface WorkspacePath {
  absolutePath: string;
  /** The real location below the real project root, with symlinks followed. */
  relativePath: string;
  /** The normalized name the caller gave, relative to the project root. */
  requestedPath: string;
}

const defaultExclusions = [
  /(?:^|\/)\.env[^/]*(?:\/|$)/i,
  /(?:^|\/)[^/]*\.(?:pem|key|p12|pfx|jks)(?:\/|$)/i,
  /(?:^|\/)id_(?:rsa|dsa|ecdsa|ed25519)[^/]*(?:\/|$)/i,
  /(?:^|\/)(?:\.npmrc|\.netrc|_netrc|\.git-credentials)(?:\/|$)/i,
  /(?:^|\/)(?:\.pgpass|pgpass\.conf)(?:\/|$)/i,
  /(?:^|\/)\.kube\/config[^/]*(?:\/|$)/i,
  /(?:^|\/)\.docker\/config\.json(?:\/|$)/i,
  /(?:^|\/)[^/]*\.tfstate(?:\.[^/]*)?(?:\/|$)/i,
  /(?:^|\/)\.aws\/(?:config|credentials|sso|cli)[^/]*(?:\/|$)/i,
  /(?:^|\/)config\/secrets\.ya?ml[^/]*(?:\/|$)/i,
  /(?:^|\/)(?:\.?credentials(?:[._-][^/]*)?|[^/]+[-_.]credentials\.json|service[-_]account(?:[-_][^/]*)?\.json|client_secret[^/]*\.json)(?:\/|$)/i,
];

// The store's own database and blobs. Compared without case, as the project may
// sit on a case-insensitive filesystem.
const storeDirectory = ".agenthead";

const foldCase = (value: string) =>
  sep === "\\" ? value.toLowerCase() : value;

function isSymlink(path: string): boolean {
  try {
    return (
      lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() ?? false
    );
  } catch (error) {
    // An ancestor may have been replaced by a regular file since the source was indexed.
    if ((error as NodeJS.ErrnoException).code === "ENOTDIR") return false;
    throw error;
  }
}

export class WorkspaceBoundary {
  private readonly project: string;
  private readonly realProject: string;
  private readonly exclusions: RegExp[];

  constructor(project: string, options: WorkspaceBoundaryOptions = {}) {
    this.project = resolve(project);
    // The native call also returns each name in its stored letter case, so a
    // root given in another case on a case-insensitive filesystem still
    // matches the paths that tools such as language servers report.
    this.realProject = realpathSync.native(this.project);
    this.exclusions = [
      ...defaultExclusions,
      ...(options.excludedPaths ?? []).map(
        (re) => new RegExp(re.source, re.flags.replace(/[gy]/g, "")),
      ),
    ];
  }

  /**
   * The project root with symlinks resolved and names in their stored case,
   * pinned when the boundary was created.
   */
  get root(): string {
    return this.realProject;
  }

  /** Missing paths can still identify a source whose deletion makes evidence stale. */
  resolveSource(path: string): WorkspacePath {
    return this.resolvePath(path, true);
  }

  /** SQLite and the blob archive create files here. Refuse redirected storage. */
  resolveStorage(path: string): string {
    return this.resolvePath(path, false).absolutePath;
  }

  /** Read source bytes only after checking both the supplied and canonical paths. */
  readSource(path: string): Buffer {
    return readFileSync(this.resolveSource(path).absolutePath);
  }

  /**
   * Enumerate permitted regular files, once per canonical path. Directory
   * symlinks are not traversed, avoiding cycles and ambiguous alias exclusions.
   * Missing entries (including dangling links) are ignored; other I/O errors fail.
   */
  listSourceFiles(): string[] {
    if (realpathSync.native(this.realProject) !== this.realProject)
      throw new OutsideProjectError(this.project);
    const files = new Set<string>();
    const visit = (directory: string) => {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        try {
          const path = this.resolveSource(join(directory, entry.name));
          if (entry.isDirectory()) visit(path.absolutePath);
          else if (statSync(path.absolutePath).isFile())
            files.add(path.relativePath.split(sep).join("/"));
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
    };
    visit(this.realProject);
    return [...files].sort();
  }

  // Strip only the root prefix. Normalizing ".." before following the preceding
  // symlink would resolve a different file from the one the caller supplied.
  private fromRoot(path: string, requested: string): string {
    const native = sep === "\\" ? path.replaceAll("/", sep) : path;
    if (!isAbsolute(native)) return native;
    for (const root of [this.project, this.realProject]) {
      const prefix = root.endsWith(sep) ? root : root + sep;
      if (foldCase(native) === foldCase(root)) return "";
      if (foldCase(native).startsWith(foldCase(prefix))) {
        return native.slice(prefix.length);
      }
    }
    throw new OutsideProjectError(requested);
  }

  private checkExclusions(relativePath: string, requested: string): void {
    const portable = relativePath.split(sep).join("/");
    if (this.exclusions.some((rule) => rule.test(portable))) {
      throw new ExcludedPathError(requested);
    }
  }

  private resolvePath(path: string, source: boolean): WorkspacePath {
    const requested = this.fromRoot(path, path);
    const requestedPath = relative(
      this.realProject,
      resolve(this.realProject, requested),
    );
    if (
      !requestedPath ||
      requestedPath === ".." ||
      requestedPath.startsWith(".." + sep) ||
      isAbsolute(requestedPath) ||
      realpathSync.native(this.realProject) !== this.realProject
    )
      throw new OutsideProjectError(path);
    if (source) this.checkExclusions(requestedPath, path);

    let absolutePath = this.realProject;
    let linkCount = 0;
    const pending = requested.split(sep).reverse();
    while (pending.length) {
      const part = pending.pop()!;
      if (!part || part === ".") continue;
      if (part === "..") {
        if (absolutePath === this.realProject)
          throw new OutsideProjectError(path);
        absolutePath = dirname(absolutePath);
        continue;
      }
      const next = join(absolutePath, part);
      if (source) this.checkExclusions(relative(this.realProject, next), path);
      if (isSymlink(next)) {
        if (!source) throw new StorageSymlinkError(path);
        if (++linkCount > 40)
          throw new Error("Too many symbolic links in source path");
        const target = readlinkSync(next);
        if (isAbsolute(target)) absolutePath = this.realProject;
        pending.push(...this.fromRoot(target, path).split(sep).reverse());
      } else {
        absolutePath = next;
      }
    }
    if (absolutePath === this.realProject) throw new OutsideProjectError(path);
    // The lexical name identifies the source for markStale. It must still
    // identify this file when a parent segment follows a directory symlink.
    if (
      linkCount &&
      requested.split(sep).includes("..") &&
      this.resolvePath(requestedPath, source).absolutePath !== absolutePath
    ) {
      throw new Error(
        "Ambiguous source path traverses a symlink followed by ..",
      );
    }
    const relativePath = relative(this.realProject, absolutePath);
    if (source) {
      // Both names: a link into .agenthead is as much the store as the path itself.
      for (const name of [requestedPath, relativePath]) {
        if (name.split(sep)[0]!.toLowerCase() === storeDirectory) {
          throw new StoreSourceError(path);
        }
      }
    }
    return { absolutePath, relativePath, requestedPath };
  }
}
