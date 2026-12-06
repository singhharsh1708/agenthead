import { symlinkSync } from "../../../test/helpers.js";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ExcludedPathError,
  OutsideProjectError,
  StorageSymlinkError,
} from "./errors.js";
import { WorkspaceBoundary } from "./workspace-boundary.js";

describe("workspace boundary", () => {
  let temp: string,
    project: string,
    outside: string,
    boundary: WorkspaceBoundary;
  beforeEach(() => {
    temp = mkdtempSync(join(tmpdir(), "agenthead-boundary-"));
    project = join(temp, "root");
    outside = join(temp, "root-backup");
    mkdirSync(project);
    mkdirSync(outside);
    boundary = new WorkspaceBoundary(project);
  });
  afterEach(() =>
    rmSync(temp, { recursive: true, force: true, maxRetries: 10 }),
  );

  it.each([
    ".env",
    "app/.env.production.local",
    ".ENVEXAMPLE",
    "tls/server.pem",
    "server.KEY",
    "keys/id_rsa.pub",
    "id_ed25519",
    "config/.npmrc",
    ".netrc",
    ".aws/credentials",
    ".credentials",
    "credentials.json",
    "secrets/gcp-credentials.json",
    "service-account.json",
    "application_default_credentials.json",
    ".pgpass",
    "home/.PGPASS",
    ".kube/config",
    "deploy/.kube/config",
    ".kube/config.bak",
    ".docker/config.json",
    "ci/.docker/config.json",
    "terraform.tfstate",
    "infra/prod.tfstate",
    "terraform.tfstate.backup",
    "infra/terraform.tfstate.1700000000.backup",
    ".aws/config",
    "dev/.aws/config",
    ".aws/credentials",
    ".aws/sso/cache/token.json",
    "config/secrets.yml",
    "app/config/secrets.yaml",
    "config/secrets.yml.enc",
  ])("excludes %s even before the file exists", (path) => {
    expect(() => boundary.resolveSource(path)).toThrow(ExcludedPathError);
  });

  it.each([
    "kube/config",
    "src/.kube/cache/discovery.json",
    ".docker/Dockerfile",
    "docs/config.json",
    "terraform.tfvars",
    "tfstate.md",
    "aws/config",
    ".aws-notes.md",
    "config/secrets-policy.md",
    "config/secrets/README.md",
    "src/pgpass-reader.ts",
  ])("still allows %s", (path) => {
    expect(() => boundary.resolveSource(path)).not.toThrow();
  });

  it("checks excluded aliases, intermediate links and their canonical targets", () => {
    writeFileSync(join(project, "notes"), "");
    symlinkSync("notes", join(project, ".env.example"));
    symlinkSync(".env.example", join(project, "example"));
    symlinkSync(".env.missing", join(project, "missing"));
    for (const name of [".env.example", "example", "missing"]) {
      expect(() => boundary.resolveSource(name)).toThrow(ExcludedPathError);
    }
  });

  it("refuses a plainly named link to an existing excluded file", () => {
    mkdirSync(join(project, "keys"));
    writeFileSync(join(project, ".env"), "TOKEN=1");
    writeFileSync(join(project, "keys", "id_rsa"), "key");
    symlinkSync(".env", join(project, "notes.txt"));
    symlinkSync(join(project, ".env"), join(project, "absolute.txt"));
    symlinkSync(join("keys", "id_rsa"), join(project, "nested.txt"));
    symlinkSync("keys", join(project, "docs"));
    for (const name of [
      "notes.txt",
      "absolute.txt",
      "nested.txt",
      "docs/id_rsa",
    ]) {
      expect(() => boundary.resolveSource(name)).toThrow(ExcludedPathError);
    }
  });

  it("applies extra relative-path exclusions to both requested and resolved names", () => {
    const custom = new WorkspaceBoundary(project, {
      excludedPaths: [/^alias\/config\.json$/g, /^internal\/private\.txt$/],
    });
    mkdirSync(join(project, "internal"));
    symlinkSync("internal", join(project, "alias"));
    for (const path of ["alias/config.json", "alias/private.txt", ".npmrc"]) {
      expect(() => custom.resolveSource(path)).toThrow(ExcludedPathError);
      expect(() => custom.resolveSource(path)).toThrow(ExcludedPathError);
    }
    expect(custom.resolveSource("app/internal/private.txt").relativePath).toBe(
      join("app", "internal", "private.txt"),
    );
  });

  it("refuses traversal, outside links and dangling links to an outside destination", () => {
    symlinkSync(outside, join(project, "ext"));
    symlinkSync(join(outside, "absent"), join(project, "dangling"));
    for (const path of [
      ".",
      "..",
      outside,
      "../root-backup/gone",
      "ext",
      "ext/../file",
      "ext/absent",
      "dangling",
    ]) {
      expect(() => boundary.resolveSource(path)).toThrow(OutsideProjectError);
    }
  });

  it("refuses paths where .. after a symlink would identify a different source", () => {
    mkdirSync(join(project, "a", "b"), { recursive: true });
    symlinkSync(join(project, "a", "b"), join(project, "alias"));
    expect(() => boundary.resolveSource("alias/../file")).toThrow(
      "Ambiguous source path",
    );
    expect(boundary.resolveSource("a/../file").relativePath).toBe("file");
    symlinkSync(".", join(project, "here"));
    expect(() => boundary.resolveSource("here/../file")).toThrow(
      OutsideProjectError,
    );
  });

  it("names a source by its real path and keeps the requested one", () => {
    mkdirSync(join(project, "pkg"));
    symlinkSync("pkg", join(project, "dir"));
    symlinkSync(join("dir", "file.ts"), join(project, "link.ts"));
    expect(boundary.resolveSource("link.ts")).toMatchObject({
      relativePath: join("pkg", "file.ts"),
      requestedPath: "link.ts",
    });
    expect(boundary.resolveSource("./dir/file.ts")).toMatchObject({
      relativePath: join("pkg", "file.ts"),
      requestedPath: join("dir", "file.ts"),
    });
  });

  it("pins the canonical project when opened through a symlink", () => {
    const alias = join(temp, "alias");
    symlinkSync(project, alias);
    const pinned = new WorkspaceBoundary(alias);
    rmSync(alias);
    symlinkSync(outside, alias);
    expect(pinned.root).toBe(realpathSync.native(project));
    expect(pinned.resolveSource(join(alias, "file"))).toEqual({
      absolutePath: join(realpathSync.native(project), "file"),
      relativePath: "file",
      requestedPath: "file",
    });
  });

  it("names the root in its stored case when given another case", (ctx) => {
    // Only a case-insensitive filesystem, as on macOS and Windows, finds it.
    if (!existsSync(join(temp, "ROOT"))) ctx.skip();
    writeFileSync(join(project, "file.ts"), "");
    const boundary = new WorkspaceBoundary(join(temp, "ROOT"));
    expect(boundary.root).toBe(realpathSync.native(project));
    expect(basename(boundary.root)).toBe("root");
    // A language server reports paths in the stored case; they are inside.
    expect(
      boundary.resolveSource(join(boundary.root, "file.ts")).relativePath,
    ).toBe("file.ts");
    expect(boundary.listSourceFiles()).toEqual(["file.ts"]);
  });

  it("allows missing storage paths and refuses redirected directories and leaves", () => {
    expect(boundary.resolveStorage(".agenthead/blobs/new")).toBe(
      join(realpathSync.native(project), ".agenthead", "blobs", "new"),
    );
    symlinkSync(outside, join(project, ".agenthead"));
    symlinkSync("missing", join(project, "leaf"));
    for (const path of [".agenthead/blobs/new", "leaf"]) {
      expect(() => boundary.resolveStorage(path)).toThrow(StorageSymlinkError);
    }
  });

  it("reads and enumerates sources through the same exclusions and canonical paths", () => {
    mkdirSync(join(project, "src"));
    mkdirSync(join(project, ".env.private"));
    mkdirSync(join(project, ".agenthead"));
    writeFileSync(join(project, "src", "code.ts"), "export const x = 1;");
    writeFileSync(join(project, ".env.private", "hidden.ts"), "private");
    writeFileSync(join(project, ".agenthead", "cache.ts"), "cache");
    writeFileSync(join(outside, "outside.ts"), "outside");
    symlinkSync("src/code.ts", join(project, "alias.ts"));
    symlinkSync("src", join(project, "directory-alias"));
    symlinkSync(".", join(project, "loop"));
    symlinkSync(outside, join(project, "outside"));
    symlinkSync("missing.ts", join(project, "dangling.ts"));
    expect(boundary.listSourceFiles()).toEqual(["src/code.ts"]);
    expect(boundary.readSource("alias.ts").toString()).toBe(
      "export const x = 1;",
    );
    expect(() => boundary.readSource(".env.private/hidden.ts")).toThrow(
      ExcludedPathError,
    );
    expect(() => boundary.readSource("outside/outside.ts")).toThrow(
      OutsideProjectError,
    );
    const custom = new WorkspaceBoundary(project, {
      excludedPaths: [/^src\//g],
    });
    expect(custom.listSourceFiles()).toEqual([]);
    expect(custom.listSourceFiles()).toEqual([]);
  });
});
