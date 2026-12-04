#!/usr/bin/env node
import { realpathSync, statSync } from "node:fs";
import process from "node:process";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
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
  return realpathSync(given);
}

try {
  const { server, store } = createServer(projectRoot());
  process.once("SIGINT", () => process.exit(0));
  process.once("SIGTERM", () => process.exit(0));
  process.stdin.once("close", () => {
    store.close();
    process.exit(0);
  });
  await server.connect(new StdioServerTransport());
} catch (error) {
  // stdout carries the protocol; report on stderr only.
  process.stderr.write(`cortex-mcp: ${(error as Error).message}\n`);
  process.exit(1);
}
