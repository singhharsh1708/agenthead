import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { skill } from "./claude-code-skill.js";
import { agentsSnippet, cursorRule } from "./setup-instructions.js";
import {
  currentSkillHash,
  previousGuidanceHashes,
} from "./setup-guidance-hashes.js";

const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const current = { skill, agentsSnippet, cursorRule };
const keys = ["skill", "agentsSnippet", "cursorRule"] as const;
const hashesPath = "packages/cli/src/setup-guidance-hashes.ts";
const script = "scripts/generate-setup-guidance-hashes.mjs";

describe("setup guidance hashes", () => {
  // No git history: CI can run this from a shallow checkout or source archive.
  it("pins the current skill; regenerate hashes whenever the skill changes", () => {
    expect(hash(skill), `Run node ${script}`).toBe(currentSkillHash);
  });

  it.each(keys)("ships the current %s hash for future upgrades", (key) => {
    expect(previousGuidanceHashes[key], `Run node ${script}`).toContain(
      hash(current[key]),
    );
  });

  it("merges hashes across skill and conversion changes without relying on checkout history", () => {
    const directory = mkdtempSync(join(tmpdir(), "agenthead-guidance-hashes-"));
    const root = fileURLToPath(new URL("../../../", import.meta.url));
    const read = (path: string) => readFileSync(join(directory, path), "utf8");
    const write = (path: string, text: string) => {
      mkdirSync(dirname(join(directory, path)), { recursive: true });
      writeFileSync(join(directory, path), text);
    };
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: directory, stdio: "pipe" });
    try {
      for (const path of [
        script,
        hashesPath,
        "packages/cli/src/claude-code-skill.ts",
        "packages/cli/src/setup-instructions.ts",
      ])
        write(path, readFileSync(join(root, path), "utf8"));
      // This independent repo has no historical skill blobs. Only the shipped
      // list can preserve old renderings, just as with missing shallow history.
      git("init", "--quiet");
      git(
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.invalid",
        "-c",
        "commit.gpgsign=false",
        "-c",
        "core.hooksPath=.git/no-hooks",
        "commit",
        "--allow-empty",
        "--quiet",
        "-m",
        "Fixture",
      );
      const oldAgents = hash("Previously shipped AGENTS conversion");
      const oldCursor = hash("Previously shipped Cursor conversion");
      write(
        hashesPath,
        read(hashesPath)
          .replace("agentsSnippet: [", `agentsSnippet: [\n    "${oldAgents}",`)
          .replace("cursorRule: [", `cursorRule: [\n    "${oldCursor}",`),
      );
      const skillPath = "packages/cli/src/claude-code-skill.ts";
      write(
        skillPath,
        read(skillPath).replace(
          "refuses text that looks like either.",
          "refuses text that looks like either. Fixture update.",
        ),
      );
      const instructionsPath = "packages/cli/src/setup-instructions.ts";
      write(
        instructionsPath,
        read(instructionsPath).replace(
          "Use the tools from the MCP server",
          "Use project tools from the MCP server",
        ),
      );
      const regenerate = () =>
        execFileSync(process.execPath, [script], {
          cwd: directory,
          stdio: "pipe",
        });
      regenerate();
      const generated = read(hashesPath);
      const result = runInNewContext(
        generated.replace(/^export /gm, "") +
          "\n({ currentSkillHash, previousGuidanceHashes });",
      ) as {
        currentSkillHash: string;
        previousGuidanceHashes: Record<(typeof keys)[number], string[]>;
      };
      expect(result.currentSkillHash).toBe(
        hash(
          skill.replace(
            "refuses text that looks like either.",
            "refuses text that looks like either. Fixture update.",
          ),
        ),
      );
      for (const key of keys) {
        expect(result.previousGuidanceHashes[key]).toEqual(
          expect.arrayContaining(previousGuidanceHashes[key]),
        );
        expect(result.previousGuidanceHashes[key].length).toBeGreaterThan(
          previousGuidanceHashes[key].length,
        );
      }
      expect(result.previousGuidanceHashes.agentsSnippet).toContain(oldAgents);
      expect(result.previousGuidanceHashes.cursorRule).toContain(oldCursor);
      regenerate();
      expect(read(hashesPath)).toBe(generated);
    } finally {
      rmSync(directory, { recursive: true, force: true, maxRetries: 10 });
    }
  });
});
