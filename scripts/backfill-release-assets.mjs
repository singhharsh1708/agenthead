#!/usr/bin/env node
// Build the release tarballs and SHA256SUMS for an existing tag, in a clean
// worktree, and print the `gh release upload` command. It never uploads.
//
//   node scripts/backfill-release-assets.mjs v0.2.0 [--out <dir>] [--repo <owner/name>]
//
// Run it from a checkout of this repository that has the tag (git fetch --tags).
// The tarballs are built from the tag's own sources with the helpers of the
// checkout you run it from, so it works for tags that predate the release workflow.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";
import { buildAssets, sumsName, tagVersion } from "./release-assets.mjs";

const args = process.argv.slice(2);
const tag = args[0];
const option = (flag) => {
  const at = args.indexOf(flag);
  return at >= 0 ? args[at + 1] : undefined;
};
const repo = option("--repo") ?? "singhharsh1708/agenthead";
const win = process.platform === "win32";
const here = fileURLToPath(new URL("../", import.meta.url));
const git = (...gitArgs) =>
  execFileSync("git", gitArgs, { cwd: here, encoding: "utf8" }).trim();

try {
  if (!tag || tag.startsWith("-"))
    throw new Error(
      "Usage: backfill-release-assets.mjs <tag> [--out <dir>] [--repo <owner/name>]",
    );
  const version = tagVersion(tag);
  try {
    git("rev-parse", "--verify", "--quiet", `refs/tags/${tag}^{commit}`);
  } catch {
    throw new Error(`No local tag ${tag}. Run: git fetch --tags`);
  }
  const out = resolve(option("--out") ?? `release-assets-${tag}`);
  const temp = realpathSync.native(
    mkdtempSync(join(tmpdir(), "agenthead-backfill-")),
  );
  const tree = join(temp, "src");
  try {
    git("worktree", "add", "--detach", tree, `refs/tags/${tag}`);
    process.stderr.write(`Installing ${tag} in a clean worktree...\n`);
    execFileSync(win ? "npm.cmd" : "npm", ["ci", "--ignore-scripts"], {
      cwd: tree,
      stdio: ["ignore", "inherit", "inherit"],
      shell: win,
    });
    const files = buildAssets({ root: tree, tag, outDir: out });
    process.stdout.write(
      `\nBuilt from ${tag} (${git("rev-parse", `refs/tags/${tag}^{commit}`)}) in ${out}\n\n`,
    );
    process.stdout.write(readFileSync(join(out, sumsName), "utf8"));
    const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
    process.stdout.write(
      `\nReview the files, then upload with:\n\n  gh release upload ${tag} ${files
        .map((name) => quote(join(out, name)))
        .join(" ")} -R ${repo}\n`,
    );
    process.stdout.write(`\nVersion ${version}; nothing was uploaded.\n`);
  } finally {
    try {
      git("worktree", "remove", "--force", tree);
    } catch {
      // The worktree may not have been created; the temp directory goes anyway.
    }
    rmSync(temp, { recursive: true, force: true, maxRetries: 10 });
    git("worktree", "prune");
  }
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : error}\n`);
  process.exit(1);
}
