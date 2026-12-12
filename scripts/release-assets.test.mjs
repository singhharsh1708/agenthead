import { Buffer } from "node:buffer";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  assertReleasable,
  assetProblems,
  buildAssets,
  checkDirectory,
  expectedAssets,
  missingAssets,
  publicPackages,
  readManifests,
  sha256sums,
  sumsProblems,
  tagVersion,
  tarballName,
} from "./release-assets.mjs";

const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const temps = [];
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), "agenthead-release-"));
  temps.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of temps.splice(0))
    rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
});

/** A checkout with the six public packages at `version`, pinned to each other. */
function fakeCheckout(version) {
  const root = temp();
  for (const dir of publicPackages) {
    mkdirSync(join(root, "packages", dir), { recursive: true });
    writeFileSync(
      join(root, "packages", dir, "package.json"),
      JSON.stringify({
        name: `@agenthead/${dir}`,
        version,
        dependencies: dir === "cli" ? { "@agenthead/core": version } : {},
      }),
    );
  }
  return root;
}

/** Stands in for npm pack: one small tarball per package. */
const fakePack =
  (skip = []) =>
  (root, out) => {
    for (const manifest of readManifests(root))
      if (!skip.includes(manifest.name))
        writeFileSync(
          join(out, tarballName(manifest.name, manifest.version)),
          `tarball of ${manifest.name}`,
        );
  };

describe("release tags and asset names", () => {
  it("accepts only plain release tags", () => {
    expect(tagVersion("v0.3.0")).toBe("0.3.0");
    for (const bad of ["0.3.0", "v0.3", "v0.3.0+dev", "v0.3.0-rc.1", "v0.3.0 "])
      expect(() => tagVersion(bad)).toThrow("not a release tag");
  });

  it("names tarballs as npm pack does, and lists six plus SHA256SUMS", () => {
    expect(tarballName("@agenthead/cli", "0.3.0")).toBe(
      "agenthead-cli-0.3.0.tgz",
    );
    expect(expectedAssets("0.3.0")).toEqual([
      "agenthead-cli-0.3.0.tgz",
      "agenthead-conductor-0.3.0.tgz",
      "agenthead-core-0.3.0.tgz",
      "agenthead-graph-0.3.0.tgz",
      "agenthead-mcp-0.3.0.tgz",
      "agenthead-security-0.3.0.tgz",
      "SHA256SUMS",
    ]);
  });

  it("reports missing and unexpected assets, as v0.2.0 once had none", () => {
    expect(assetProblems("v0.2.0", [])).toHaveLength(7);
    expect(missingAssets("0.2.0", ["SHA256SUMS"])).toHaveLength(6);
    const all = expectedAssets("0.3.0");
    expect(assetProblems("v0.3.0", all)).toEqual([]);
    expect(assetProblems("v0.3.0", all.slice(1))).toEqual([
      "missing agenthead-cli-0.3.0.tgz",
    ]);
    expect(assetProblems("v0.3.0", [...all, "notes.txt"])).toEqual([
      "unexpected notes.txt",
    ]);
    expect(
      assetProblems(
        "v0.3.0",
        all.map((n) => n.replace("0.3.0", "0.2.0")),
      ),
    ).toHaveLength(12);
  });
});

describe("release version gate", () => {
  it("accepts a checkout set to the release version", () => {
    expect(
      assertReleasable("v0.4.0", readManifests(fakeCheckout("0.4.0"))),
    ).toBe("0.4.0");
  });

  it("refuses a +dev checkout and names every offending package", () => {
    const manifests = readManifests(fakeCheckout("0.3.0+dev"));
    expect(() => assertReleasable("v0.3.0", manifests)).toThrow(
      /@agenthead\/mcp is 0\.3\.0\+dev, but v0\.3\.0 needs 0\.3\.0/,
    );
  });

  it("refuses an internal dependency that is not pinned to the release", () => {
    const manifests = readManifests(fakeCheckout("0.4.0"));
    manifests[4].dependencies["@agenthead/core"] = "0.3.0";
    expect(() => assertReleasable("v0.4.0", manifests)).toThrow(
      "@agenthead/cli depends on @agenthead/core@0.3.0, not 0.4.0",
    );
  });
});

describe("SHA256SUMS", () => {
  const file = (name, text) => ({ name, bytes: Buffer.from(text) });

  it("uses shasum -a 256 format, sorted by name", () => {
    expect(sha256sums([file("b.tgz", "abc"), file("a.tgz", "")])).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855  a.tgz\n" +
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad  b.tgz\n",
    );
  });

  it("flags a missing line, a wrong checksum, an extra line and junk", () => {
    const files = [file("a.tgz", "one"), file("b.tgz", "two")];
    const good = sha256sums(files);
    expect(sumsProblems(good, files)).toEqual([]);
    expect(sumsProblems(good.split("\n")[0] + "\n", files)).toEqual([
      "SHA256SUMS does not list b.tgz",
    ]);
    expect(sumsProblems(good, [file("a.tgz", "changed"), files[1]])).toEqual([
      "SHA256SUMS has the wrong checksum for a.tgz",
    ]);
    expect(sumsProblems(good, [files[0]])).toEqual([
      "SHA256SUMS lists b.tgz, which is not in the release",
    ]);
    expect(sumsProblems("not a checksum\n", files)[0]).toContain("malformed");
  });
});

describe("buildAssets", () => {
  it("writes six tarballs and a SHA256SUMS that passes the directory check", () => {
    const out = join(temp(), "out");
    const names = buildAssets({
      root: fakeCheckout("0.4.0"),
      tag: "v0.4.0",
      outDir: out,
      pack: fakePack(),
    });
    expect(names).toEqual(expectedAssets("0.4.0"));
    expect(readdirSync(out).sort()).toEqual([...names].sort());
    expect(checkDirectory("v0.4.0", out)).toEqual([]);
    expect(
      readFileSync(join(out, "SHA256SUMS"), "utf8").split("\n"),
    ).toHaveLength(7);
  });

  it("fails the release when a tarball is missing", () => {
    expect(() =>
      buildAssets({
        root: fakeCheckout("0.4.0"),
        tag: "v0.4.0",
        outDir: join(temp(), "out"),
        pack: fakePack(["@agenthead/mcp"]),
      }),
    ).toThrow("npm pack did not produce agenthead-mcp-0.4.0.tgz");
  });

  it("refuses a +dev checkout before packing anything", () => {
    let packed = false;
    expect(() =>
      buildAssets({
        root: fakeCheckout("0.4.0+dev"),
        tag: "v0.4.0",
        outDir: join(temp(), "out"),
        pack: () => (packed = true),
      }),
    ).toThrow("not at release version 0.4.0");
    expect(packed).toBe(false);
  });

  it("refuses a non-empty output directory, so stale files never ship", () => {
    const out = temp();
    writeFileSync(join(out, "old.tgz"), "x");
    expect(() =>
      buildAssets({
        root: fakeCheckout("0.4.0"),
        tag: "v0.4.0",
        outDir: out,
        pack: fakePack(),
      }),
    ).toThrow("is not empty");
  });

  it("detects a tampered tarball in a built directory", () => {
    const out = join(temp(), "out");
    buildAssets({
      root: fakeCheckout("0.4.0"),
      tag: "v0.4.0",
      outDir: out,
      pack: fakePack(),
    });
    writeFileSync(join(out, "agenthead-core-0.4.0.tgz"), "tampered");
    expect(checkDirectory("v0.4.0", out)).toEqual([
      "SHA256SUMS has the wrong checksum for agenthead-core-0.4.0.tgz",
    ]);
  });
});

describe("this repository", () => {
  const manifests = [
    ...readManifests(repoRoot),
    JSON.parse(
      readFileSync(join(repoRoot, "packages/bench/package.json"), "utf8"),
    ),
    JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")),
  ];
  const base = (version) => version.replace(/\+.*$/, "");

  it("gives every package the same version, either X.Y.Z or X.Y.Z+dev", () => {
    const versions = new Set(manifests.map((m) => m.version));
    expect([...versions]).toHaveLength(1);
    expect([...versions][0]).toMatch(/^\d+\.\d+\.\d+(\+dev)?$/);
  });

  it("pins internal dependencies to that version without the +dev marker", () => {
    const { version } = manifests[0];
    for (const manifest of manifests)
      for (const [name, range] of Object.entries(manifest.dependencies ?? {}))
        if (name.startsWith("@agenthead/"))
          expect(range, `${manifest.name} -> ${name}`).toBe(base(version));
  });

  it("is attached by the release workflow, which builds then verifies", () => {
    const workflow = readFileSync(
      join(repoRoot, ".github/workflows/release.yml"),
      "utf8",
    );
    for (const step of [
      "release-assets.mjs build",
      "gh release upload",
      "release-assets.mjs check-release",
    ])
      expect(workflow).toContain(step);
    expect(workflow.indexOf("gh release upload")).toBeLessThan(
      workflow.indexOf("release-assets.mjs check-release"),
    );
  });
});
