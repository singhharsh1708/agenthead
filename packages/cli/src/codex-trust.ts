import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { codexProjectTrusted } from "./setup-toml.js";

export function codexHome(): string {
  return process.env.CODEX_HOME || join(homedir(), ".codex");
}

export function codexTrust(root: string): boolean | null {
  try {
    return codexProjectTrusted(
      readFileSync(join(codexHome(), "config.toml"), "utf8"),
      root,
    );
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? false : null;
  }
}

export function trustInstruction(root: string): string {
  return `In ${join(codexHome(), "config.toml")}, set trust_level = "trusted" under [projects.${JSON.stringify(root)}]; or open codex in ${JSON.stringify(root)} and approve project trust.`;
}
