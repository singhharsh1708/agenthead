import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { describe, expect, it } from "vitest";
import {
  llmsFullTxt,
  llmsTxt,
  navigation,
  pagePaths,
  pageUrl,
} from "./generate-llms.mjs";

const docs = join(fileURLToPath(new URL("..", import.meta.url)), "docs");
const committed = (name) => readFileSync(join(docs, name), "utf8");

describe("llms.txt", () => {
  it("is committed in step with the pages, so CI fails when a page is missing or stale", () => {
    expect(committed("llms.txt")).toBe(llmsTxt());
    expect(committed("llms-full.txt")).toBe(llmsFullTxt());
  });

  it("lists every documentation page with its URL", () => {
    const text = committed("llms.txt");
    for (const path of pagePaths())
      expect(text, path).toContain(`](${pageUrl(path)})`);
    expect(
      navigation()
        .flatMap((group) => group.pages)
        .sort(),
    ).toEqual(pagePaths());
  });

  it("links AGENT_SETUP.md and the MCP tool list for agents", () => {
    const text = committed("llms.txt");
    expect(text).toContain("/blob/main/AGENT_SETUP.md)");
    expect(text).toContain("/mcp.html)");
  });

  it("carries every page's title in llms-full.txt without Liquid or HTML wrappers", () => {
    const full = committed("llms-full.txt");
    for (const path of pagePaths())
      expect(full, path).toContain(`Source: ${pageUrl(path)}\n`);
    expect(full).not.toMatch(/\{%|\{\{|<script|<div/);
  });
});
