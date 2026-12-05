#!/usr/bin/env node
import { lstatSync, realpathSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import process from "node:process";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { lspOptionsFromEnv } from "@atelyohq/cortex-graph/lsp";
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
  const start = realpathSync(given);
  for (let root = start; ; root = dirname(root)) {
    // Let the store validate the nearest .cortex, including malformed entries
    // and links, rather than falling through to a different project's store.
    if (lstatSync(join(root, ".cortex"), { throwIfNoEntry: false }))
      return root;
    if (dirname(root) === root) return start;
  }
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
