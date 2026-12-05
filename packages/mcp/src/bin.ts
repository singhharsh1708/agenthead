#!/usr/bin/env node
import { readFileSync, statSync } from "node:fs";
import process from "node:process";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { resolveProjectRoot } from "@agenthead/core";
import { lspOptionsFromEnv } from "@agenthead/graph/lsp";
import { createServer } from "./server.js";

const usage = "Usage: agenthead-mcp <project-root>  (or set AGENTHEAD_PROJECT)";

function projectRoot(): string {
  const [arg, ...extra] = process.argv.slice(2);
  const given = arg ?? process.env["AGENTHEAD_PROJECT"];
  if (!given || extra.length > 0 || arg?.startsWith("-")) {
    throw new Error(usage);
  }
  if (!statSync(given, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`Project root is not a directory: ${given}`);
  }
  return resolveProjectRoot(given);
}

if (process.argv.length === 3 && process.argv[2] === "--version") {
  const { version } = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  ) as { version: string };
  process.stdout.write(version + "\n");
  process.exit(0);
}

try {
  // Language servers only with AGENTHEAD_LSP=on: they can run project code.
  const agenthead = createServer(projectRoot(), { lsp: lspOptionsFromEnv() });
  // Stop the language servers, so their temporary directory goes too.
  let closing: Promise<void> | undefined;
  const shutdown = () => {
    closing ??= agenthead.close().finally(() => process.exit(0));
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  process.stdin.once("close", shutdown);
  await agenthead.server.connect(new StdioServerTransport());
} catch (error) {
  // stdout carries the protocol; report on stderr only.
  process.stderr.write(`agenthead-mcp: ${(error as Error).message}\n`);
  process.exit(1);
}
