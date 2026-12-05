import { appendFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import process from "node:process";
import { URL } from "node:url";

// Copied to a temporary tools directory by the CLI tests. No real agents or APIs.
const config = JSON.parse(
  readFileSync(new URL("./config.json", import.meta.url), "utf8"),
);
const record = (event) =>
  appendFileSync(
    new URL("./calls.jsonl", import.meta.url),
    JSON.stringify(event) + "\n",
  );
let implementations = 0;

export function routeTask(input) {
  record({ route: input });
  const step = (role, agent) => ({
    role,
    agent,
    model: `${agent}-model`,
    effort: role === "verify" ? "high" : "low",
    reason: "fake route",
  });
  return [
    { ...step("plan", "worker"), fallbacks: [step("plan", "backup")] },
    {
      ...step("implement", "worker"),
      fallbacks: [step("implement", "backup")],
    },
    {
      ...step("verify", "worker"),
      fallbacks: [step("verify", "reviewer"), step("verify", "reviewer2")],
    },
  ];
}

export const agents = ["worker", "backup", "reviewer", "reviewer2"].map(
  (agent) => ({
    agent,
    status:
      config.unavailable === agent || (config.noVerifier && agent !== "worker")
        ? "unavailable"
        : "available",
  }),
);

export const adapters = ["worker", "backup", "reviewer", "reviewer2"].map(
  (name) => ({
    name,
    async run(request) {
      const role = request.prompt.startsWith("Plan ")
        ? "plan"
        : request.prompt.startsWith("Independently ")
          ? "verify"
          : "implement";
      record({ name, role, ...request });
      const result = {
        exitCode: 0,
        usage: {
          inputTokens: 50,
          outputTokens: 50,
          cachedTokens: 0,
          cacheWriteTokens: 0,
        },
        timedOut: false,
        changedFiles: [],
        finalMessage:
          "Inspect result.txt, implement the task, and run the check.",
        stderrTail: "",
      };
      if (role === "plan" && config.planTokens)
        result.usage.inputTokens = config.planTokens;
      if (role === "implement") {
        implementations++;
        const broken =
          config.blockForever || (config.blockFirst && implementations === 1);
        if (!config.noChange)
          writeFileSync(
            join(request.cwd, "result.txt"),
            broken ? "broken\n" : "ready\n",
          );
        result.changedFiles = ["result.txt"];
        result.finalMessage = "Updated result.txt";
        if (config.implementTokens)
          result.usage.inputTokens = config.implementTokens;
        if (config.missingUsage) delete result.usage;
        if (config.workerTimeout && name === "worker") result.timedOut = true;
        if (config.workerSignal && name === "worker") result.exitCode = null;
        if (config.workerFailure && name === "worker") {
          result.exitCode = 1;
          result.stderrTail = "worker failed after editing";
        }
        if (config.workerThrow && name === "worker")
          throw new Error("worker launch failed");
      }
      if (role === "verify") {
        if (config.commitAndPush) {
          const git = (...args) =>
            spawnSync("git", args, { cwd: request.cwd, encoding: "utf8" });
          git("add", ".");
          const committed = git(
            "-c",
            "user.name=Verifier",
            "-c",
            "user.email=verifier@example.invalid",
            "commit",
            "-qm",
            "verifier commit",
          );
          const pushed = git("push", "origin", "HEAD:refs/heads/verifier-push");
          record({
            committed: committed.status,
            pushed: pushed.status,
            remotes: git("remote", "-v").stdout,
            pushUrls: git("config", "--get-regexp", "^remote\\..*\\.pushurl$")
              .stdout,
          });
        }
        if (config.mutateReviewer && name === "reviewer")
          writeFileSync(
            join(request.cwd, "reviewer-edit.txt"),
            "unwanted edit\n",
          );
        const script =
          "const fs = require('node:fs'); const ok = fs.readFileSync('result.txt', 'utf8') === 'ready\\n'; console.log(ok ? 'passed' : 'expected ready'); process.exitCode = ok ? 0 : 1;";
        const checked = spawnSync(process.execPath, ["-e", script], {
          cwd: request.cwd,
          encoding: "utf8",
        });
        if (config.mutateReviewer && name === "reviewer") {
          writeFileSync(join(request.cwd, "result.txt"), "verifier edit\n");
          rmSync(join(request.cwd, "existing.txt"));
        }
        const check = {
          command: "node check-result",
          exitCode: checked.status,
          output: checked.stdout + checked.stderr,
        };
        const verdict =
          checked.status === 0 || config.falseShip ? "SHIP" : "BLOCK";
        result.finalMessage = `${checked.status === 0 ? "The result matches the task." : "Fix result.txt: expected ready."}\nCHECK: ${JSON.stringify(check)}\nVERDICT: ${verdict}`;
        if (config.missingVerdict)
          result.finalMessage = "The result matches the task.";
        if (config.invalidVerdict)
          result.finalMessage = "The result matches the task.\nVERDICT: MAYBE";
        if (config.malformed && name === "reviewer")
          result.finalMessage += "\ntrailing text";
        if (config.noChecks)
          result.finalMessage = "No commands were run.\nVERDICT: SHIP";
        if (config.reviewerFailure && name === "reviewer") result.exitCode = 1;
        if (config.verifyTokens) result.usage.inputTokens = config.verifyTokens;
      }
      result.stdoutTail = "diagnostics only";
      if (config.missingFinalMessage === role) delete result.finalMessage;
      return result;
    },
  }),
);
