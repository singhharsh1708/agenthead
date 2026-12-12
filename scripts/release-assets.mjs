#!/usr/bin/env node
// Builds, checks and verifies the files a GitHub release carries: six
// agenthead-<package>-<version>.tgz tarballs and a SHA256SUMS file. The release
// workflow and scripts/backfill-release-assets.mjs both use it, so a release
// made by hand and one made by CI cannot drift apart.
//
//   node scripts/release-assets.mjs build <tag> --out <dir> [--root <checkout>]
//   node scripts/release-assets.mjs check-dir <tag> <dir>
//   node scripts/release-assets.mjs check-release <tag> [--repo <owner/name>]
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL, URL } from "node:url";

/** Workspace directories published to npm and attached to every release. */
export const publicPackages = [
  "core",
  "graph",
  "conductor",
  "security",
  "cli",
  "mcp",
];
export const sumsName = "SHA256SUMS";
const scope = "@agenthead/";

/** `v0.3.0` -> `0.3.0`. A tag must be a plain release, never a +dev or pre-release. */
export function tagVersion(tag) {
  const match = /^v(\d+\.\d+\.\d+)$/.exec(tag);
  if (!match)
    throw new Error(`Tag "${tag}" is not a release tag of the form vX.Y.Z`);
  return match[1];
}

/** `@agenthead/cli` at 0.3.0 -> `agenthead-cli-0.3.0.tgz`, as npm pack names it. */
export function tarballName(name, version) {
  return `${name.replace(/^@/, "").replace("/", "-")}-${version}.tgz`;
}

/** Every file a release must carry, tarballs sorted by name, then SHA256SUMS. */
export function expectedAssets(version) {
  return [
    ...publicPackages
      .map((dir) => tarballName(`${scope}${dir}`, version))
      .sort(),
    sumsName,
  ];
}

export function missingAssets(version, present) {
  const have = new Set(present);
  return expectedAssets(version).filter((name) => !have.has(name));
}

export function readManifests(root) {
  return publicPackages.map((dir) => {
    const path = join(root, "packages", dir, "package.json");
    if (!existsSync(path)) throw new Error(`Missing ${path}`);
    return JSON.parse(readFileSync(path, "utf8"));
  });
}

/**
 * The checkout at `tag` must already carry the release version everywhere:
 * main carries `<last release>+dev`, and a tag on a +dev commit would publish
 * tarballs whose names and `--version` disagree with the tag.
 */
export function assertReleasable(tag, manifests) {
  const version = tagVersion(tag);
  const problems = [];
  for (const manifest of manifests) {
    if (manifest.version !== version)
      problems.push(
        `${manifest.name} is ${manifest.version}, but ${tag} needs ${version}`,
      );
    for (const [name, range] of Object.entries(manifest.dependencies ?? {}))
      if (name.startsWith(scope) && range !== version)
        problems.push(
          `${manifest.name} depends on ${name}@${range}, not ${version}`,
        );
  }
  if (problems.length > 0)
    throw new Error(
      `The ${tag} checkout is not at release version ${version}:\n  ` +
        problems.join("\n  ") +
        "\nSet every package to the release version (no +dev) before tagging.",
    );
  return version;
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** `shasum -a 256` format: "<hex>  <name>", sorted by name, trailing newline. */
export function sha256sums(files) {
  return [...files]
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .map(({ name, bytes }) => `${sha256(bytes)}  ${name}\n`)
    .join("");
}

/** Problems with a SHA256SUMS text against the tarballs it should describe. */
export function sumsProblems(text, tarballs) {
  const listed = new Map();
  for (const line of text.split("\n")) {
    if (line === "") continue;
    const match = /^([0-9a-f]{64}) {2}(\S+)$/.exec(line);
    if (!match) return [`${sumsName} has a malformed line: "${line}"`];
    listed.set(match[2], match[1]);
  }
  const problems = [];
  for (const { name, bytes } of tarballs) {
    if (!listed.has(name)) problems.push(`${sumsName} does not list ${name}`);
    else if (listed.get(name) !== sha256(bytes))
      problems.push(`${sumsName} has the wrong checksum for ${name}`);
  }
  for (const name of listed.keys())
    if (!tarballs.some((file) => file.name === name))
      problems.push(`${sumsName} lists ${name}, which is not in the release`);
  return problems;
}

/** Names missing from, or unexpected in, a release, for the check to report. */
export function assetProblems(tag, names) {
  const version = tagVersion(tag);
  const expected = new Set(expectedAssets(version));
  return [
    ...missingAssets(version, names).map((name) => `missing ${name}`),
    ...names
      .filter((name) => !expected.has(name))
      .map((name) => `unexpected ${name}`),
  ];
}

/** Check a directory holds exactly the expected files and honest checksums. */
export function checkDirectory(tag, dir) {
  const version = tagVersion(tag);
  const names = readdirSync(dir);
  const problems = assetProblems(tag, names);
  if (!names.includes(sumsName)) return problems;
  const tarballs = expectedAssets(version)
    .filter((name) => name !== sumsName && names.includes(name))
    .map((name) => ({ name, bytes: readFileSync(join(dir, name)) }));
  return [
    ...problems,
    ...sumsProblems(readFileSync(join(dir, sumsName), "utf8"), tarballs),
  ];
}

function npmPack(root, out) {
  const win = process.platform === "win32";
  execFileSync(
    win ? "npm.cmd" : "npm",
    [
      "pack",
      ...publicPackages.flatMap((dir) => ["--workspace", `packages/${dir}`]),
      "--pack-destination",
      out,
    ],
    { cwd: root, stdio: ["ignore", "inherit", "inherit"], shell: win },
  );
}

/**
 * Pack the six workspaces of the checkout at `root` into `outDir` and write
 * SHA256SUMS next to them. `pack` is injectable so tests need no npm. Throws
 * unless the result passes checkDirectory.
 */
export function buildAssets({ root, tag, outDir, pack = npmPack }) {
  assertReleasable(tag, readManifests(root));
  mkdirSync(outDir, { recursive: true });
  if (readdirSync(outDir).length > 0)
    throw new Error(`Output directory ${outDir} is not empty`);
  pack(root, outDir);
  const version = tagVersion(tag);
  const tarballs = expectedAssets(version)
    .filter((name) => name !== sumsName)
    .map((name) => {
      const path = join(outDir, name);
      if (!existsSync(path))
        throw new Error(`npm pack did not produce ${name}`);
      return { name, bytes: readFileSync(path) };
    });
  writeFileSync(join(outDir, sumsName), sha256sums(tarballs));
  const problems = checkDirectory(tag, outDir);
  if (problems.length > 0)
    throw new Error(`Release assets are wrong:\n  ${problems.join("\n  ")}`);
  return expectedAssets(version);
}

/** Asset names on a published release, from `gh`. */
function releaseAssetNames(tag, repo) {
  const out = execFileSync(
    "gh",
    [
      "release",
      "view",
      tag,
      ...(repo ? ["-R", repo] : []),
      "--json",
      "assets",
      "--jq",
      ".assets[].name",
    ],
    { encoding: "utf8" },
  );
  return out.split("\n").filter(Boolean);
}

function option(args, flag) {
  const at = args.indexOf(flag);
  return at >= 0 ? args[at + 1] : undefined;
}

function main(args) {
  const [command, tag] = args;
  const repoRoot = fileURLToPath(new URL("../", import.meta.url));
  if (command === "build") {
    const out = option(args, "--out");
    if (!tag || !out)
      throw new Error("Usage: build <tag> --out <dir> [--root <dir>]");
    const files = buildAssets({
      root: resolve(option(args, "--root") ?? repoRoot),
      tag,
      outDir: resolve(out),
    });
    process.stdout.write(`Built ${files.join(", ")}\n`);
  } else if (command === "check-dir") {
    const problems = checkDirectory(tag, resolve(args[2] ?? ""));
    if (problems.length > 0)
      throw new Error(`Release assets are wrong:\n  ${problems.join("\n  ")}`);
    process.stdout.write(`${tag}: all assets present, checksums match\n`);
  } else if (command === "check-release") {
    const problems = assetProblems(
      tag,
      releaseAssetNames(tag, option(args, "--repo")),
    );
    if (problems.length > 0)
      throw new Error(
        `Release ${tag} is incomplete:\n  ${problems.join("\n  ")}`,
      );
    process.stdout.write(
      `${tag}: all ${expectedAssets(tagVersion(tag)).length} assets attached\n`,
    );
  } else {
    throw new Error(
      "Usage: release-assets.mjs build|check-dir|check-release <tag> ...",
    );
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : error}\n`);
    process.exit(1);
  }
}
