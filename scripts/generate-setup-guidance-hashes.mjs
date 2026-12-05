import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";
import { runInNewContext } from "node:vm";

const root = fileURLToPath(new URL("../", import.meta.url));
const skillPath = "packages/cli/src/claude-code-skill.ts";
const hashesPath = "packages/cli/src/setup-guidance-hashes.ts";
const git = (...args) =>
  execFileSync("git", args, { cwd: root, encoding: "utf8" });
const read = (path) =>
  readFileSync(new URL(path, new URL("../", import.meta.url)), "utf8");
const skillText = (source) => {
  const literal = /export const skill = (`[\s\S]*`);/.exec(source)?.[1];
  if (!literal) throw new Error("Cannot find the skill template literal");
  return runInNewContext(literal);
};

// Evaluate the exact guidance derivation used by setup, including its wrappers
// and whitespace, rather than maintaining a second copy of the replacements.
const instructions = read("packages/cli/src/setup-instructions.ts");
const derivation = instructions.slice(
  instructions.indexOf("// Keep guidance"),
  instructions.indexOf("/** Only"),
);
const render = (skill) => ({
  skill,
  ...runInNewContext(
    derivation.replace(/^export /gm, "") + "\n({ agentsSnippet, cursorRule });",
    { skill },
  ),
});
const current = render(skillText(read(skillPath)));
const hash = (text) => createHash("sha256").update(text).digest("hex");
// Conversion code can change too: retain hashes of rendered files we shipped,
// even when today's conversion would produce different bytes for an old skill.
const previous = runInNewContext(
  read(hashesPath).replace(/^export /gm, "") + "\npreviousGuidanceHashes;",
);
const hashes = Object.fromEntries(
  Object.keys(current).map((key) => [
    key,
    new Set([...previous[key], hash(current[key])]),
  ]),
);

// --follow covers predecessor paths; -m includes versions introduced by merges.
// Both sides of each raw diff cover every historical blob, including deletions.
const history = git(
  "log",
  "--full-history",
  "-m",
  "--follow",
  "--format=",
  "--raw",
  "--no-abbrev",
  "--",
  skillPath,
);
const blobs = new Set(
  [...history.matchAll(/^:\d+ \d+ ([a-f0-9]+) ([a-f0-9]+) /gm)]
    .flatMap((match) => [match[1], match[2]])
    .filter((hash) => !/^0+$/.test(hash)),
);
for (const blob of blobs) {
  const version = render(skillText(git("cat-file", "blob", blob)));
  for (const key of Object.keys(hashes)) {
    hashes[key].add(hash(version[key]));
  }
}

const entries = Object.entries(hashes).map(
  ([key, values]) =>
    `  ${key}: [\n${[...values]
      .sort()
      .map((hash) => `    "${hash}",`)
      .join("\n")}\n  ],`,
);
writeFileSync(
  new URL(`../${hashesPath}`, import.meta.url),
  "// Cumulative hashes of shipped guidance, including the current version.\n" +
    "// Historical skills include predecessor paths and merges; existing hashes are never dropped.\n" +
    "// Regenerate from a full checkout: node scripts/generate-setup-guidance-hashes.mjs\n" +
    `export const currentSkillHash =\n  "${hash(current.skill)}";\n\n` +
    `export const previousGuidanceHashes = {\n${entries.join("\n")}\n};\n`,
);
