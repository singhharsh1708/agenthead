import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { EvidenceStore, type RoutingRole } from "@agenthead/core";
import { expect, it } from "vitest";
import { initScope } from "@agenthead/security";
import type { AgentAdapter } from "./adapters.js";
import { runTask } from "./run.js";

const cli = fileURLToPath(
  new URL("../../cli/bin/agenthead.js", import.meta.url),
);
const mcp = fileURLToPath(new URL("../../mcp/dist/bin.js", import.meta.url));

function unenvelope<T>(text: string): T {
  const body =
    /<<<STORED_EVIDENCE_BEGIN[^\n]*>>>\n([\s\S]*)\n<<<STORED_EVIDENCE_END/.exec(
      text,
    );
  expect(body, text).not.toBeNull();
  return JSON.parse(body![1]!) as T;
}

it("ships after every CLI subcommand and every advertised MCP tool runs between storage snapshots", async () => {
  const root = await mkdtemp(join(tmpdir(), "agenthead-storage-commands-"));
  const cwd = join(root, "project");
  const tools = join(root, "tools");
  await mkdir(cwd);
  await mkdir(tools);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd, stdio: "pipe" });
  try {
    git("init", "--quiet");
    git("config", "user.name", "Fixture");
    git("config", "user.email", "fixture@example.invalid");
    await writeFile(join(cwd, ".gitignore"), ".agenthead/\n");
    await writeFile(
      join(cwd, "main.ts"),
      "export function answer() { return 42; }\nanswer();\n",
    );
    for (const name of ["cli", "mcp"])
      await writeFile(join(cwd, `${name}.txt`), `${name} original evidence\n`);
    git("add", ".");
    git("-c", "commit.gpgsign=false", "commit", "--quiet", "-m", "fixture");

    const store = new EvidenceStore(cwd);
    const sources = ["cli", "mcp"].map((name) =>
      store.put({
        kind: "source",
        content: `${name} original evidence`,
        source: {
          type: "file",
          path: `${name}.txt`,
          start_line: 1,
          end_line: 1,
        },
        provenance: "observed",
        produced_by: "fixture",
        task_id: "coverage",
      }),
    );
    const decision = store.memory.addDecision({
      title: "Original decision",
      links: sources.map(({ id }) => id),
    });
    const task = store.memory.addTask({
      title: "Original task",
      links: [sources[0]!.id],
    });
    store.close();
    initScope(cwd);
    const oldEvents =
      '{"type":"pack","usedTokens":1,"savedTokens":0,"omitted":0}\n';
    await writeFile(join(cwd, ".agenthead/cli-events.jsonl"), oldEvents);
    await copyFile(
      new URL("../test-fixtures/fake-agents.mjs", import.meta.url),
      join(tools, "agents.mjs"),
    );
    await writeFile(join(tools, "config.json"), "{}");
    await writeFile(
      join(tools, "bench.json"),
      JSON.stringify({ config: {}, attempts: [] }),
    );
    const parallelPlan = join(tools, "parallel.json");
    await writeFile(
      parallelPlan,
      JSON.stringify({
        model: "fake",
        command: [
          process.execPath,
          "-e",
          "process.stdin.resume(); process.stdin.on('end', () => require('node:fs').writeFileSync('parallel.txt', 'ready'))",
        ],
        parts: [
          {
            id: "coverage",
            prompt: "Create parallel.txt",
            ownedPaths: ["parallel.txt"],
          },
        ],
      }),
    );

    const cliCalls = new Set<string>();
    const toolCalls = new Set<string>();
    const adapter: AgentAdapter = {
      name: "fake",
      async run(options) {
        let finalMessage = "Exercise all AgentHead operations.";
        if (options.prompt.startsWith("Implement")) {
          const env = {
            ...process.env,
            ...options.env,
            AGENTHEAD_LSP: "off",
            CLAUDE_PROJECT_DIR: options.cwd,
          };
          const call = (args: string[], input = "", acceptedCodes = [0]) => {
            const grouped =
              [
                "ledger",
                "security",
                "decision",
                "task",
                "links",
                "graph",
                "diagram",
                "setup",
                "hook",
                "local",
              ].includes(args[0]!) ||
              (args[0] === "route" &&
                ["learn", "explain"].includes(args[1]!)) ||
              (args[0] === "stats" && args[1] === "tools");
            cliCalls.add(args.slice(0, grouped ? 2 : 1).join(" "));
            const result = spawnSync(
              process.execPath,
              [cli, ...args, "--json"],
              {
                cwd: options.cwd,
                env: args[0] === "security" ? { ...env, PATH: "" } : env,
                input,
                encoding: "utf8",
                stdio: ["pipe", "pipe", "pipe"],
              },
            );
            expect(result.error).toBeUndefined();
            expect(acceptedCodes, result.stderr || result.stdout).toContain(
              result.status,
            );
            return result.stdout;
          };
          // Parallel needs a clean base; its plan and fake adapters live outside it.
          expect(JSON.parse(call(["parallel", parallelPlan])).status).toBe(
            "merged",
          );
          expect(
            JSON.parse(
              call([
                "run",
                "Make result.txt ready",
                "--agents",
                join(tools, "agents.mjs"),
              ]),
            ).status,
          ).toBe("ship");
          expect(JSON.parse(call(["init"])).created).toBe(false);
          const ingested = JSON.parse(
            call(["ingest", "-"], "AgentHead command coverage evidence\n"),
          ) as { id: string; handle: string };
          expect(call(["recover", ingested.handle])).toContain(
            "AgentHead command coverage evidence",
          );
          call(["pack", "--task", "coverage evidence", "--budget", "1000"]);
          call(["stats"]);
          call(["stats", "tools", "--run", "coverage"]);
          call(["agents"]);
          // Nothing listens on port 9: each local command reports the server down and exits 1.
          for (const action of ["list", "check qwen3:1.7b", "warm qwen3:1.7b"])
            call(
              ["local", ...action.split(" "), "--url", "http://127.0.0.1:9"],
              "",
              [1],
            );
          call(["route", "Fix a parser"]);
          call(["route", "explain", "Fix a parser"]);
          call([
            "route",
            "learn",
            "--from",
            join(tools, "bench.json"),
            "--dry-run",
          ]);
          call(["security", "scope", "init"]);
          call(["security", "scope", "show"]);
          call(["security", "scan"]);
          call(["security", "findings"]);
          call(["security", "sbom"], "", [2]);
          call(
            [
              "security",
              "verify-artifact",
              "main.ts",
              "--bundle",
              "cli.txt",
              "--identity",
              "fixture@example.invalid",
              "--issuer",
              "https://issuer.example.invalid",
            ],
            "",
            [2],
          );
          call(["security", "show", "missing-finding"], "", [2]);
          call(["security", "ingest", "missing.sarif"], "", [1]);
          call(
            ["security", "suppress", "missing-finding", "--reason", "fixture"],
            "",
            [1],
          );
          call(["security", "audit"]);
          call(["security", "approve", "security-missing"], "", [3]);
          call(["security", "deny", "security-missing"], "", [2]);
          expect(() => call(["security", "fix", "missing-finding"])).toThrow();
          call([
            "ledger",
            "add",
            "fact",
            "--task",
            "coverage",
            "--text",
            "Observed the fixture",
          ]);
          call([
            "ledger",
            "add",
            "inference",
            "--task",
            "coverage",
            "--text",
            "The fixture needs a change",
          ]);
          call(
            [
              "ledger",
              "add",
              "change",
              "--task",
              "coverage",
              "--diff-file",
              "-",
            ],
            "-old\n+new\n",
          );
          const check = JSON.parse(
            call(
              [
                "ledger",
                "add",
                "check",
                "--task",
                "coverage",
                "--command",
                "fixture check",
                "--exit-code",
                "0",
                "--output-file",
                "-",
              ],
              "passed",
            ),
          ) as { id: number };
          call([
            "ledger",
            "add",
            "claim",
            "--task",
            "coverage",
            "--text",
            "Fixture passed",
            "--check",
            String(check.id),
          ]);
          call(["ledger", "show", "--task", "coverage"]);
          expect(
            JSON.parse(
              call(["ledger", "status", "--task", "coverage", "--require"]),
            ).verified,
          ).toBe(true);
          const added = JSON.parse(
            call([
              "decision",
              "add",
              "Updated decision",
              "--supersedes",
              decision.id,
              "--link",
              ingested.id,
            ]),
          ) as { id: string };
          call(["decision", "list"]);
          call(["decision", "show", added.id]);
          call(["task", "add", "New CLI task", "--link", ingested.id]);
          call(["task", "list"]);
          const updated = JSON.parse(
            call([
              "task",
              "update",
              task.id,
              "--title",
              "CLI updated task",
              "--status",
              "in_progress",
              "--notes",
              "CLI notes",
              "--link",
              ingested.id,
            ]),
          );
          expect(updated).toMatchObject({
            id: task.id,
            title: "CLI updated task",
            status: "in_progress",
            notes: "CLI notes",
            created_at: task.created_at,
          });
          expect(updated.links).toContain(ingested.id);
          call(["links", "citing", sources[0]!.id]);
          await writeFile(
            join(options.cwd, "cli.txt"),
            "changed by implementer\n",
          );
          expect(JSON.parse(call(["links", "stale"]))).toContainEqual(
            expect.objectContaining({
              evidence: sources[0]!.id,
              reason: "stale",
            }),
          );
          call(["graph", "index"]);
          expect(
            JSON.parse(call(["localize", "--task", "answer"])),
          ).toMatchObject({
            files: expect.any(Array),
          });
          for (const kind of ["modules", "impact", "overview"]) {
            const data = JSON.parse(
              call([
                "diagram",
                kind,
                ...(kind === "impact" ? ["answer", "--depth", "0"] : []),
                "--evidence",
              ]),
            );
            expect(data.output).toMatch(/^flowchart LR/);
            expect(data.stats.representedFiles).toBeGreaterThan(0);
          }
          for (const command of ["definitions", "references"])
            expect(JSON.parse(call([command, "main.ts:2:1"]))).toMatchObject({
              source: "graph",
              reason: "disabled",
            });
          for (const target of ["claude-code", "codex", "cursor", "generic"])
            call(["setup", target]);
          expect(
            JSON.parse(call(["setup", "auto", "--dry-run"], "", [0, 2])).dryRun,
          ).toBe(true);
          expect(
            JSON.parse(call(["start", "--dry-run"], "", [0, 2])).phase,
          ).toBe("preview");
          // The outer harness need not install either binary on PATH. Doctor
          // must still return a complete report, including actionable failures.
          const diagnosed = JSON.parse(call(["doctor"], "", [0, 1, 2]));
          expect(diagnosed.schemaVersion).toBe(1);
          expect(
            diagnosed.checks.find(
              (check: { id: string }) => check.id === "store",
            ).status,
          ).toBe("ok");
          call(
            ["hook", "post-tool"],
            JSON.stringify({
              hook_event_name: "PostToolUse",
              tool_name: "Bash",
              tool_input: { command: "fixture check" },
              tool_response: { stdout: "passed" },
            }),
          );
          call(["hook", "stop", "--task", "coverage"], "{}");
          // A new CLI entry in help must be added to this exercise too.
          const help = execFileSync(process.execPath, [cli, "--help"], {
            cwd,
            env,
            encoding: "utf8",
          });
          const documented = [
            ...help
              .replace("hook post-tool | stop", "hook post-tool\n  hook stop")
              .matchAll(/^ {2}([a-z][a-z-]*)(?: ([a-z][a-z-]*))?/gm),
          ].map((match) => (match[2] ? `${match[1]} ${match[2]}` : match[1]!));
          expect([...cliCalls].sort()).toEqual([...new Set(documented)].sort());

          const client = new Client({
            name: "storage-audit-test",
            version: "0.0.0",
          });
          try {
            await client.connect(
              new StdioClientTransport({
                command: process.execPath,
                args: [mcp, options.cwd],
                env: { ...options.env, PATH: "", AGENTHEAD_LSP: "off" },
                stderr: "pipe",
              }),
            );
            const tool = async (
              name: string,
              args: Record<string, unknown> = {},
            ) => {
              toolCalls.add(name);
              const reply = await client.callTool({ name, arguments: args });
              expect(
                reply.isError,
                `${name}: ${JSON.stringify(reply)}`,
              ).not.toBe(true);
              return (reply.content as { text: string }[])
                .map(({ text }) => text)
                .join("\n");
            };
            const record = JSON.parse(
              await tool("ingest", {
                kind: "doc",
                content: "MCP coverage evidence",
                source: { type: "url", url: "https://example.org/fixture" },
                provenance: "observed",
              }),
            ) as { id: string; handle: string };
            await tool("search", { query: "coverage" });
            await tool("recover", { handle: record.handle });
            await tool("pack", {
              task: "coverage",
              budget: 1000,
              ids: [record.id],
            });
            await tool("stats");
            expect(
              unenvelope(
                await tool("diagram", { kind: "modules", evidence: true }),
              ),
            ).toMatchObject({
              mermaid: expect.stringMatching(/^flowchart LR/),
              stats: { representedFiles: expect.any(Number) },
            });
            await tool("security_scope");
            await tool("security_show", { id: "unknown" });
            await tool("security_findings");
            await tool("security_scan");
            await tool("ledger_record", {
              kind: "fact",
              task_id: "coverage",
              text: "MCP observed the fixture",
            });
            await tool("ledger_status", { task_id: "coverage" });
            await tool("decision_add", {
              title: "MCP decision",
              links: [record.id],
            });
            await tool("decision_list");
            await tool("decision_show", { id: decision.id });
            await tool("task_add", { title: "MCP task", links: [record.id] });
            await tool("task_list");
            const updatedTask = unenvelope<{
              id: string;
              title: string;
              status: string;
              notes: string;
              created_at: string;
              links: string[];
            }>(
              await tool("task_update", {
                id: task.id,
                title: "MCP updated task",
                status: "done",
                notes: "MCP notes",
                links: [record.id],
              }),
            );
            expect(updatedTask).toMatchObject({
              id: task.id,
              title: "MCP updated task",
              status: "done",
              notes: "MCP notes",
              created_at: task.created_at,
            });
            expect(updatedTask.links).toContain(record.id);
            await tool("links_citing", { evidence_id: sources[1]!.id });
            await writeFile(
              join(options.cwd, "mcp.txt"),
              "changed by implementer\n",
            );
            expect(unenvelope(await tool("links_stale"))).toContainEqual(
              expect.objectContaining({
                evidence: sources[1]!.id,
                reason: "stale",
              }),
            );
            expect(
              unenvelope(await tool("localize", { task: "answer" })),
            ).toMatchObject({
              status: expect.stringMatching(/^(ok|fallback)$/),
            });
            for (const command of ["definitions", "references"])
              expect(
                unenvelope(
                  await tool(command, { file: "main.ts", line: 2, column: 1 }),
                ),
              ).toMatchObject({ source: "graph", reason: "disabled" });
            // Future MCP tools must be exercised, rather than silently omitted.
            expect([...toolCalls].sort()).toEqual(
              (await client.listTools()).tools.map(({ name }) => name).sort(),
            );
          } finally {
            await client.close();
          }
        } else if (options.prompt.startsWith("Independently")) {
          const output = execFileSync(
            process.execPath,
            [
              "-e",
              "const fs = require('node:fs'); if (fs.readFileSync('result.txt', 'utf8') !== 'ready\\n') process.exit(1); console.log('passed');",
            ],
            { cwd: options.cwd, encoding: "utf8" },
          );
          finalMessage = `All AgentHead operations completed.\nCHECK: ${JSON.stringify({ command: "node fixture check", exitCode: 0, output })}\nVERDICT: SHIP`;
        }
        return {
          exitCode: 0,
          timedOut: false,
          changedFiles: [],
          stdoutTail: "",
          stderrTail: "",
          finalMessage,
          usage: {
            inputTokens: 10,
            outputTokens: 10,
            cachedTokens: 0,
            cacheWriteTokens: 0,
          },
        };
      },
    };
    const summary = await runTask(
      { task: "Exercise AgentHead commands", cwd, maxRounds: 0 },
      {
        adapters: [adapter],
        routingConfig: {},
        routeTask: () =>
          (["plan", "implement", "verify"] as RoutingRole[]).map((role) => ({
            role,
            agent: "fake",
            model: role === "verify" ? "reviewer" : "author",
            effort: "low",
            reason: "fixture",
            fallbacks: [],
          })),
      },
    );
    expect(summary.status, JSON.stringify(summary)).toBe("ship");
    expect(summary.attempts).toHaveLength(3);
    expect(
      (
        await readFile(join(cwd, ".agenthead/cli-events.jsonl"), "utf8")
      ).startsWith(oldEvents),
    ).toBe(true);
    const reopened = new EvidenceStore(cwd);
    try {
      for (const source of sources)
        expect(reopened.get(source.id)?.stale).toBe(true);
      expect(reopened.memory.getTask(task.id)).toMatchObject({
        title: "MCP updated task",
        status: "done",
        created_at: task.created_at,
      });
    } finally {
      reopened.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10 });
  }
  // Runs every CLI subcommand and MCP tool; slow Windows runners took over 30 s.
}, 120_000);
