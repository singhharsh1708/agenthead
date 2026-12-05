import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { skill } from "./claude-code-skill.js";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const json = (file: string) =>
  JSON.parse(readFileSync(resolve(root, file), "utf8"));

describe("Claude Code plugin packaging", () => {
  it("resolves the marketplace entry to the plugin and its bundled skill and server", () => {
    const marketplace = json(".claude-plugin/marketplace.json");
    expect(marketplace.name).toBe("agenthead-local");
    expect(marketplace.owner.name).toBe("singhharsh1708");
    expect(marketplace.plugins).toHaveLength(1);
    const entry = marketplace.plugins[0];
    const pluginRoot = resolve(root, entry.source);
    expect(pluginRoot).toBe(resolve(root));
    const plugin = JSON.parse(
      readFileSync(resolve(pluginRoot, ".claude-plugin/plugin.json"), "utf8"),
    );
    expect(plugin.name).toBe(entry.name);
    expect(plugin.version).toBe(entry.version);
    expect(plugin.mcpServers).toEqual({
      agenthead: { command: "agenthead-mcp", args: ["."] },
    });
    expect(existsSync(resolve(root, "packages/mcp/dist/bin.js"))).toBe(true);
    expect(
      readFileSync(
        resolve(pluginRoot, plugin.skills, "agenthead/SKILL.md"),
        "utf8",
      ),
    ).toBe(skill);
  });
});
