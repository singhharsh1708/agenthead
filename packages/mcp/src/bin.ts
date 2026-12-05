#!/usr/bin/env node
import { statSync } from "node:fs";
import process from "node:process";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { resolveProjectRoot } from "@singhharsh1708/cortex-core";
import { lspOptionsFromEnv } from "@singhharsh1708/cortex-graph/lsp";
import { createServer } from "./server.js";

const usage = "Usage: cortex-mcp <project-root>  (or set CORTEX_PROJECT)";

function projectRoot(): string {
  const [arg, ...extra] = process.argv.slice(2);
  const given = arg ?? process.env["CORTEX_PROJECT"];
  if (!given || extra.length > 0 || arg?.startsWith("-")) {
    throw new Error(usage);
  }
  if (!statSync(given, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`Project root is not a directory: ${given}`);
  }
  return resolveProjectRoot(given);
}

try {
  // Language servers only with CORTEX_LSP=on: they can run project code.
  const cortex = createServer(projectRoot(), { lsp: lspOptionsFromEnv() });
  // Stop the language servers, so their temporary directory goes too.
  let closing: Promise<void> | undefined;
  const shutdown = () => {
    closing ??= cortex.close().finally(() => process.exit(0));
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  process.stdin.once("close", shutdown);
  await cortex.server.connect(new StdioServerTransport());
} catch (error) {
  // stdout carries the protocol; report on stderr only.
  process.stderr.write(`cortex-mcp: ${(error as Error).message}\n`);
  process.exit(1);
}
