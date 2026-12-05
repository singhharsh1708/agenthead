#!/usr/bin/env node
import process from "node:process";
import { runCli } from "../dist/cli.js";

try {
  await runCli(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`agenthead-bench: ${error.message}\n`);
  process.exitCode = 1;
}
