#!/usr/bin/env node
import { appendFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { spawnSync } from "node:child_process";
import process from "node:process";
import console from "node:console";

// Fake native CLIs for the real adapter/router integration tests; never a model call.
const args = process.argv.slice(2);
const name =
  basename(process.argv[1]) === "native-agent.mjs"
    ? args.shift()
    : basename(process.argv[1]);
if (name === "claude" && args[0] === "auth" && args[1] === "status") {
  console.log(JSON.stringify({ loggedIn: true }));
  process.exit(0);
}
if (name === "claude" && args.slice(-2).join(" ") === "sandbox status") {
  console.log(
    JSON.stringify({
      statusVersion: 3,
      supported: true,
      enabled: true,
      unavailableReason: null,
      strictMode: true,
      filesystemPolicy: "strict",
      autoAllowBashIfSandboxed: true,
    }),
  );
  process.exit(0);
}
let prompt = "";
process.stdin.setEncoding("utf8");
for await (const chunk of process.stdin) prompt += chunk;
const model =
  args[args.findIndex((arg) => arg === "-m" || arg === "--model") + 1];
const role = prompt.startsWith("Plan ")
  ? "plan"
  : prompt.startsWith("Independently ")
    ? "verify"
    : "implement";
appendFileSync(
  process.env.AGENTHEAD_TEST_CALLS,
  JSON.stringify({ name, model, role, args, prompt, cwd: process.cwd() }) +
    "\n",
);
let text = "Inspect result.txt, implement the task, and run the check.";
if (role === "implement") {
  writeFileSync(join(process.cwd(), "result.txt"), "ready\n");
  text = "Updated result.txt";
  if (model === "author-primary") process.exitCode = 1;
}
if (role === "verify") {
  const checked = spawnSync(
    process.execPath,
    [
      "-e",
      "const fs = require('node:fs'); const ok = fs.readFileSync('result.txt', 'utf8') === 'ready\\n'; console.log(ok ? 'passed' : 'expected ready'); process.exitCode = ok ? 0 : 1;",
    ],
    { encoding: "utf8" },
  );
  text = `The result matches the task.\nCHECK: ${JSON.stringify({ command: "node check-result", exitCode: checked.status, output: checked.stdout + checked.stderr })}\nVERDICT: ${checked.status === 0 ? "SHIP" : "BLOCK"}`;
}
const size = Number(
  process.env[
    role === "plan" ? "AGENTHEAD_TEST_PLAN_SIZE" : "AGENTHEAD_TEST_REVIEW_SIZE"
  ],
);
if (size && role === "plan") text = "p".repeat(size);
if (size && role === "verify") {
  const suffix =
    '\nCHECK: {"command":"node check-result","exitCode":0,"output":"passed"}\nVERDICT: SHIP';
  text = "r".repeat(size - suffix.length) + suffix;
}
if (process.env.AGENTHEAD_TEST_NO_ASSISTANT === role) text = undefined;
if (name === "codex") {
  if (text !== undefined)
    console.log(
      JSON.stringify({
        type: "item.completed",
        item: { type: "agent_message", text },
      }),
    );
  console.log(
    JSON.stringify({
      type: "turn.completed",
      usage: { input_tokens: 10, output_tokens: 5 },
    }),
  );
} else {
  console.log(
    JSON.stringify({
      type: "result",
      result: text,
      usage: { input_tokens: 10, output_tokens: 5 },
    }),
  );
}
